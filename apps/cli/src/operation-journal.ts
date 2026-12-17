import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";
import { CliError } from "./cli-error.js";

interface OperationRecord {
  readonly command: string;
  readonly fingerprint: string;
  readonly altTextHash?: string;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly resourceId?: string;
  readonly stagedUploads?: Readonly<Record<string, string>>;
  readonly uploads?: Readonly<Record<string, string>>;
  readonly createdAt: number;
}

export type PreparedOperation = OperationRecord & {
  readonly replayed: boolean;
};

const MAX_RECORDS = 100;
const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;

export const journalPath = () =>
  join(homedir(), ".config", "delulu", "operations.json");

const readJournal = async (): Promise<readonly OperationRecord[]> => {
  try {
    return JSON.parse(
      await readFile(journalPath(), "utf8")
    ) as OperationRecord[];
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw cause;
  }
};

const writeJournal = async (records: readonly OperationRecord[]) => {
  const path = journalPath();
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(
    temporaryPath,
    `${JSON.stringify(records.slice(0, MAX_RECORDS), null, 2)}\n`,
    {
      mode: 0o600,
    }
  );
  await rename(temporaryPath, path);
  await chmod(path, 0o600);
};

const acquireLock = async () => {
  const path = journalPath();
  await mkdir(dirname(path), { recursive: true });
  return lockfile.lock(path, {
    realpath: false,
    stale: 30_000,
    update: 10_000,
    retries: { retries: 80, factor: 1, minTimeout: 25, maxTimeout: 25 },
  });
};

let localUpdate = Promise.resolve();

const updateJournal = async <T>(
  update: (records: readonly OperationRecord[]) => Promise<{
    readonly records: readonly OperationRecord[];
    readonly value: T;
  }>
) => {
  const previous = localUpdate;
  let releaseLocal: () => void = () => undefined;
  localUpdate = new Promise<void>((resolve) => {
    releaseLocal = resolve;
  });
  await previous;
  let releaseLock: undefined | (() => Promise<void>);
  try {
    releaseLock = await acquireLock();
    const result = await update(await readJournal());
    await writeJournal(result.records);
    return result.value;
  } finally {
    await releaseLock?.();
    releaseLocal();
  }
};

export const operationFingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Keep the original lookup key so an upgrade cannot duplicate an accepted
// post. Older records cannot prove which descriptions an upload used.
function replay(record: OperationRecord, altTexts?: readonly string[]) {
  if (
    record.altTextHash !==
    (altTexts ? operationFingerprint(altTexts) : undefined)
  ) {
    throw new CliError({
      code: "MEDIA_DESCRIPTION_CONFLICT",
      message:
        "The previous operation used different or unverified alt text. Check the post before using --new for a separate operation.",
      exitCode: 2,
      details: {
        operationId: record.operationId,
        resourceId: record.resourceId,
      },
    });
  }
  return { ...record, replayed: true as const };
}

export const findOperation = async (input: {
  readonly command: string;
  readonly fingerprintValue: unknown;
  readonly altTexts?: readonly string[];
  readonly forceNew?: boolean;
  readonly now?: number;
}) => {
  if (input.forceNew) {
    return undefined;
  }
  const now = input.now ?? Date.now();
  const fingerprint = operationFingerprint(input.fingerprintValue);
  const existing = (await readJournal()).find(
    (record) =>
      now - record.createdAt <= REPLAY_WINDOW_MS &&
      record.command === input.command &&
      record.fingerprint === fingerprint
  );
  return existing ? replay(existing, input.altTexts) : undefined;
};

export const prepareOperation = async (input: {
  readonly command: string;
  readonly fingerprintValue: unknown;
  readonly altTexts?: readonly string[];
  readonly forceNew?: boolean;
  readonly idempotencyKey?: string;
  readonly now?: number;
}) => {
  const now = input.now ?? Date.now();
  const fingerprint = operationFingerprint(input.fingerprintValue);
  return updateJournal<PreparedOperation>(async (journal) => {
    const records = journal.filter(
      (record) => now - record.createdAt <= REPLAY_WINDOW_MS
    );
    const existing = input.forceNew
      ? undefined
      : records.find(
          (record) =>
            record.command === input.command &&
            record.fingerprint === fingerprint
        );
    if (existing) {
      return {
        records,
        value: replay(existing, input.altTexts),
      };
    }
    const operationId = `op_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const record: OperationRecord = {
      command: input.command,
      fingerprint,
      ...(input.altTexts
        ? { altTextHash: operationFingerprint(input.altTexts) }
        : {}),
      idempotencyKey: input.idempotencyKey ?? operationId,
      operationId,
      createdAt: now,
    };
    return {
      records: [record, ...records],
      value: { ...record, replayed: false as const },
    };
  });
};

export const completeOperation = async (
  operationId: string,
  resourceId: string
) => {
  await updateJournal(async (records) => ({
    records: records.map((record) =>
      record.operationId === operationId ? { ...record, resourceId } : record
    ),
    value: undefined,
  }));
};

// Only the first accepted PUT for a slot may become part of the submission.
// Keep network calls outside the journal lock, including on concurrent retries.
async function checkpointUpload(
  operationId: string,
  slot: string,
  mediaId: string,
  ready: boolean
) {
  return updateJournal(async (records) => {
    const current = records.find(
      (record) => record.operationId === operationId
    );
    if (!current) {
      throw new Error(
        "Operation expired while uploading media. Check the post before starting a new submission."
      );
    }
    const saved = current.uploads?.[slot];
    if (saved) {
      return { records, value: saved };
    }
    const value = current.stagedUploads?.[slot] ?? mediaId;
    if (ready && value !== mediaId) {
      throw new Error("The media reservation changed before completion.");
    }
    const stagedUploads = { ...current.stagedUploads };
    if (ready) {
      delete stagedUploads[slot];
    } else {
      stagedUploads[slot] = value;
    }
    const updated = {
      ...current,
      stagedUploads,
      uploads: ready ? { ...current.uploads, [slot]: value } : current.uploads,
    };
    return {
      records: records.map((record) => (record === current ? updated : record)),
      value,
    };
  });
}

export async function prepareLocalUpload(
  operation: PreparedOperation,
  slot: string,
  upload: () => Promise<string>,
  complete: (mediaId: string) => Promise<void>
) {
  const saved = operation.uploads?.[slot];
  if (saved) {
    return saved;
  }
  const id =
    operation.stagedUploads?.[slot] ??
    (await checkpointUpload(
      operation.operationId,
      slot,
      await upload(),
      false
    ));
  await complete(id);
  return checkpointUpload(operation.operationId, slot, id, true);
}
