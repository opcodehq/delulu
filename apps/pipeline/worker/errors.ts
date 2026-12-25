/** A failure with a message that is safe and useful to show the caller. */
export class PipelineError extends Error {
  readonly status: 400 | 401 | 403 | 404 | 409 | 422 | 502;
  readonly code: string;
  constructor(
    status: PipelineError["status"],
    code: string,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = "PipelineError";
    this.status = status;
    this.code = code;
  }
}

export const forbidden = (message: string) =>
  new PipelineError(403, "forbidden", message);

export const notFound = (what: string) =>
  new PipelineError(404, "not_found", `${what} was not found`);

export const versionConflict = (what: string) =>
  new PipelineError(
    409,
    "version_conflict",
    `This ${what} changed since you loaded it. Read it again before saving.`
  );
