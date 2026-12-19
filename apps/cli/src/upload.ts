import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { ApiClient } from "@delulu/client";
import { runEffect } from "@delulu/client";

import {
  type PreparedOperation,
  prepareLocalUpload,
} from "./operation-journal.js";

const mimeForPath = (path: string) => {
  const extension = extname(path).toLowerCase();
  const values: Record<string, string> = {
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".png": "image/png",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".mp4": "video/mp4",
    ".mov": "video/quicktime",
    ".webm": "video/webm",
  };
  const contentType = values[extension];
  if (!contentType) {
    throw new Error(`Unsupported media extension: ${extension || "(none)"}`);
  }
  return contentType;
};

const stageLocalMedia = async (input: {
  client: ApiClient;
  workspaceId: string;
  path: string;
  altText?: string;
}) => {
  const file = await stat(input.path);
  if (!file.isFile()) {
    throw new Error("Media path must be a regular file");
  }
  const contentType = mimeForPath(input.path);
  const [upload] = await runEffect(
    input.client.media.uploads({
      params: { workspaceId: input.workspaceId },
      payload: [
        {
          filename: basename(input.path),
          contentType,
          sizeBytes: file.size,
          ...(input.altText === undefined ? {} : { altText: input.altText }),
        },
      ],
    })
  );
  if (!upload?.mediaId) {
    throw new Error("Missing media upload reservation");
  }
  const response = await fetch(upload.uploadUrl, {
    redirect: "manual",
    credentials: "omit",
    method: "PUT",
    headers: {
      ...upload.uploadHeaders,
      "content-type": contentType,
      "content-length": String(file.size),
    },
    body: createReadStream(input.path) as unknown as BodyInit,
    duplex: "half",
  } as RequestInit & { duplex: "half" });
  if (!response.ok) {
    throw new Error(`Upload failed with status ${response.status}`);
  }
  return upload.mediaId;
};

export const addMedia = async (input: {
  readonly client: ApiClient;
  readonly workspaceId: string;
  readonly source: string;
  readonly altText?: string;
  readonly operation: PreparedOperation;
  readonly slot?: `media:${number}` | "cover";
}) => {
  if (input.source.startsWith("media_")) {
    return input.source;
  }
  const slot = input.slot ?? "upload";
  if (input.source.startsWith("https://")) {
    const imported = await runEffect(
      input.client.media.import({
        params: { workspaceId: input.workspaceId },
        payload: {
          url: input.source,
          ...(input.altText === undefined ? {} : { altText: input.altText }),
          idempotencyKey: input.slot
            ? input.operation.idempotencyKey + ":" + slot
            : input.operation.idempotencyKey,
        },
      })
    );
    return imported.id;
  }
  return prepareLocalUpload(
    input.operation,
    slot,
    () =>
      stageLocalMedia({
        client: input.client,
        workspaceId: input.workspaceId,
        path: input.source,
        altText: input.altText,
      }),
    async (mediaId) => {
      const completed = await runEffect(
        input.client.media.complete({
          params: { workspaceId: input.workspaceId },
          payload: [{ mediaId }],
        })
      );
      if (
        completed.length !== 1 ||
        completed[0]?.id !== mediaId ||
        completed[0].status !== "ready"
      ) {
        throw new Error("Could not verify media completion for " + mediaId);
      }
    }
  );
};
