import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";

interface OperationRecord {
  readonly command: string;
  readonly fingerprint: string;
  readonly idempotencyKey: string;
  readonly operationId: string;
  readonly resourceId?: string;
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

export const findOperation = async (input: {
  readonly command: string;
  readonly fingerprintValue: unknown;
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
  return existing ? { ...existing, replayed: true as const } : undefined;
};

export const prepareOperation = async (input: {
  readonly command: string;
  readonly fingerprintValue: unknown;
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
        value: { ...existing, replayed: true as const },
      };
    }
    const operationId = `op_${randomUUID().replaceAll("-", "").slice(0, 16)}`;
    const record: OperationRecord = {
      command: input.command,
      fingerprint,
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

// The server fingerprints the whole post, including the group and attachment IDs.
// Derive the group from the submission key even when retrying from a fresh journal.
export function submissionGroupId(workspaceId: string, key: string) {
  const digest = createHash("sha256")
    .update(JSON.stringify([workspaceId, key]))
    .digest("base64url");
  return "post_group_" + digest.slice(0, 12);
}

export async function prepareLocalUpload(
  operation: PreparedOperation,
  slot: string,
  upload: () => Promise<string>
) {
  const saved = operation.uploads?.[slot];
  if (saved) {
    return saved;
  }
  const mediaId = await upload();
  // Never hold the journal lock across a network call. Concurrent retries
  // must all send the first completed ID for this attachment.
  return updateJournal(async (records) => {
    const current = records.find(
      (record) => record.operationId === operation.operationId
    );
    if (!current) {
      throw new Error(
        "Operation expired while uploading media. Check the post before starting a new submission."
      );
    }
    const value = current.uploads?.[slot] ?? mediaId;
    return {
      records: records.map((record) =>
        record === current
          ? { ...record, uploads: { ...record.uploads, [slot]: value } }
          : record
      ),
      value,
    };
  });
}
