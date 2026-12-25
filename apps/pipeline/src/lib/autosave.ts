import { ApiError } from "./api.ts";

export type SaveStatus = "saved" | "saving" | "offline" | "conflict" | "error";

interface Versioned {
  readonly version: number;
}
interface Options<T extends Versioned, Patch extends object> {
  readonly initial: T;
  readonly save: (patch: Patch & { expectedVersion: number }) => Promise<T>;
  readonly load: () => Promise<T>;
  readonly onSaved?: (value: T) => void;
  readonly delay?: number;
}

export interface Snapshot<T> {
  /** The latest saved value with unsaved edits on top. */
  readonly value: T;
  readonly status: SaveStatus;
  readonly error: string | null;
}

const RETRY_DELAYS = [2000, 5000, 15_000, 30_000];

/**
 * Saves edits in order, one request at a time. Unsaved text is never dropped:
 * failures keep it and retry, and a conflict waits for the owner to choose.
 */
export class Autosaver<
  T extends Versioned,
  Patch extends object = Partial<Omit<T, "version">>,
> {
  private saved: T;
  private pending: Partial<Patch> = {};
  private sending: Partial<Patch> = {};
  private status: SaveStatus = "saved";
  private error: string | null = null;
  private active: Promise<boolean> | null = null;
  private resolving = false;
  private failures = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private snapshot: Snapshot<T>;
  private readonly listeners = new Set<() => void>();
  private readonly options: Options<T, Patch>;

  constructor(options: Options<T, Patch>) {
    this.options = options;
    this.saved = options.initial;
    this.snapshot = { value: this.saved, status: "saved", error: null };
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  readonly getSnapshot = () => this.snapshot;

  get isDirty() {
    return (
      this.active !== null ||
      Object.keys(this.pending).length + Object.keys(this.sending).length > 0
    );
  }
  get isIdle() {
    return !this.isDirty && this.listeners.size === 0;
  }

  edit(patch: Partial<Patch>) {
    this.pending = { ...this.pending, ...patch };
    if (this.status !== "conflict") {
      this.status = "saving";
      this.schedule(this.options.delay ?? 700);
    }
    this.publish();
  }

  /** Takes in a newer copy from the server unless there are unsaved edits. */
  receive(value: T) {
    if (value === this.saved || this.active) {
      return;
    }
    // With edits pending, keep the old version so the save reports a conflict
    // instead of silently replacing someone else's writing.
    if (this.isDirty && value.version !== this.saved.version) {
      return;
    }
    if (value.version >= this.saved.version) {
      this.saved = value;
      this.publish();
    }
  }

  /**
   * Saves everything, including edits made on the way, and says whether it all
   * landed. False means the text is still here and not on the server.
   */
  flush(): Promise<boolean> {
    clearTimeout(this.timer);
    if (this.active) {
      return this.active;
    }
    if (this.status === "conflict" || !this.hasPending) {
      return Promise.resolve(!this.hasPending);
    }
    this.active = this.drain();
    return this.active;
  }

  private get hasPending() {
    return Object.keys(this.pending).length > 0;
  }

  private async drain(): Promise<boolean> {
    while (this.hasPending) {
      this.sending = this.pending;
      this.pending = {};
      this.status = "saving";
      this.publish();
      try {
        this.saved = await this.options.save({
          ...(this.sending as Patch),
          expectedVersion: this.saved.version,
        });
      } catch (error) {
        this.pending = { ...this.sending, ...this.pending };
        this.sending = {};
        this.active = null;
        this.fail(error);
        this.publish();
        return false;
      }
      this.sending = {};
      this.failures = 0;
      this.error = null;
      this.options.onSaved?.(this.saved);
    }
    // Cleared in the same step as the last check, so no edit falls between.
    this.active = null;
    this.status = "saved";
    this.publish();
    return true;
  }

  /** Settles a conflict by keeping this text or taking the saved one. */
  async resolve(choice: "mine" | "theirs") {
    // The first choice stands. A second one could undo half of it.
    if (this.resolving || this.status !== "conflict") {
      return;
    }
    this.resolving = true;
    try {
      const latest = await this.options.load();
      this.saved = latest;
      this.status = "saved";
      this.error = null;
      if (choice === "theirs") {
        this.pending = {};
        this.options.onSaved?.(latest);
      }
      this.publish();
    } finally {
      this.resolving = false;
    }
    await this.flush();
  }

  private fail(error: unknown) {
    const known = error instanceof ApiError ? error : null;
    if (known?.code === "version_conflict") {
      this.status = "conflict";
      return;
    }
    const temporary = !known || known.status === 0 || known.status >= 500;
    this.status = temporary ? "offline" : "error";
    this.error = known?.message ?? "Something went wrong";
    if (temporary || known?.status === 401) {
      this.schedule(
        RETRY_DELAYS[Math.min(this.failures, RETRY_DELAYS.length - 1)]!
      );
      this.failures += 1;
    }
  }

  private schedule(delay: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.flush();
    }, delay);
  }

  private publish() {
    this.snapshot = {
      value: { ...this.saved, ...this.sending, ...this.pending },
      status: this.status,
      error: this.error,
    };
    for (const listener of this.listeners) {
      listener();
    }
  }
}
