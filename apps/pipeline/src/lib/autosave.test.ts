import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./api.ts";
import { Autosaver } from "./autosave.ts";

interface Page {
  version: number;
  title: string;
  body: string;
}
const page = (value: Partial<Page> = {}): Page => ({
  version: 1,
  title: "Title",
  body: "",
  ...value,
});
const conflict = () => new ApiError(409, "version_conflict", "Changed");

const setup = () => {
  let server = page();
  const save = vi.fn(
    async ({
      expectedVersion,
      ...patch
    }: Partial<Page> & { expectedVersion: number }) => {
      if (expectedVersion !== server.version) {
        throw conflict();
      }
      server = { ...server, ...patch, version: server.version + 1 };
      return server;
    }
  );
  const saver = new Autosaver<Page>({
    initial: server,
    save,
    load: async () => server,
  });
  return {
    saver,
    save,
    server: () => server,
    changeElsewhere: (patch: Partial<Page>) => {
      server = { ...server, ...patch, version: server.version + 1 };
      return server;
    },
  };
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Autosaver", () => {
  it("saves once typing pauses", async () => {
    const { saver, save, server } = setup();
    saver.edit({ body: "a" });
    saver.edit({ body: "ab" });
    expect(saver.getSnapshot()).toMatchObject({
      status: "saving",
      value: { body: "ab" },
    });
    await vi.advanceTimersByTimeAsync(700);
    expect(save).toHaveBeenCalledTimes(1);
    expect(server().body).toBe("ab");
    expect(saver.getSnapshot().status).toBe("saved");
  });

  it("sends edits made during a save afterwards, with the new version", async () => {
    const { saver, save, server } = setup();
    saver.edit({ body: "a" });
    const saving = saver.flush();
    saver.edit({ body: "ab" });
    saver.edit({ title: "New" });
    await saving;
    await vi.advanceTimersByTimeAsync(700);
    expect(save.mock.calls.map(([patch]) => patch.expectedVersion)).toEqual([
      1, 2,
    ]);
    expect(server()).toMatchObject({ body: "ab", title: "New" });
  });

  it("keeps text through an outage and saves it later", async () => {
    const { saver, save, server } = setup();
    save.mockRejectedValueOnce(new ApiError(0, "offline", "Offline"));
    saver.edit({ body: "precious" });
    await vi.advanceTimersByTimeAsync(700);
    expect(saver.getSnapshot()).toMatchObject({
      status: "offline",
      value: { body: "precious" },
    });
    await vi.advanceTimersByTimeAsync(2000);
    expect(server().body).toBe("precious");
    expect(saver.getSnapshot().status).toBe("saved");
  });

  it("stops at a conflict and keeps later typing until the owner chooses", async () => {
    const { saver, save, server, changeElsewhere } = setup();
    saver.edit({ body: "mine" });
    saver.receive(changeElsewhere({ body: "theirs" }));
    await vi.advanceTimersByTimeAsync(700);
    saver.edit({ body: "mine, more" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(save).toHaveBeenCalledTimes(1);
    expect(server().body).toBe("theirs");
    expect(saver.getSnapshot()).toMatchObject({
      status: "conflict",
      value: { body: "mine, more" },
    });
    await saver.resolve("mine");
    expect(server().body).toBe("mine, more");
  });

  it("can take the other version", async () => {
    const { saver, server, changeElsewhere } = setup();
    changeElsewhere({ body: "theirs" });
    saver.edit({ body: "mine" });
    await vi.advanceTimersByTimeAsync(700);
    await saver.resolve("theirs");
    expect(saver.getSnapshot()).toMatchObject({
      status: "saved",
      value: { body: "theirs" },
    });
    expect(server().body).toBe("theirs");
  });

  it("shows updates from elsewhere when nothing is unsaved", () => {
    const { saver, changeElsewhere } = setup();
    saver.receive(changeElsewhere({ body: "from the agent" }));
    expect(saver.getSnapshot().value.body).toBe("from the agent");
    saver.receive(page({ body: "older" }));
    expect(saver.getSnapshot().value.body).toBe("from the agent");
  });

  it("waits for the save under way, and anything typed during it", async () => {
    const { saver, server } = setup();
    saver.edit({ body: "a" });
    saver.flush();
    saver.edit({ body: "ab" });
    expect(await saver.flush()).toBe(true);
    expect(server().body).toBe("ab");
    expect(saver.isDirty).toBe(false);
  });

  it("says when the text did not reach the server", async () => {
    const { saver, save, changeElsewhere } = setup();
    expect(await saver.flush()).toBe(true);
    save.mockRejectedValueOnce(new ApiError(0, "offline", "Offline"));
    saver.edit({ body: "mine" });
    expect(await saver.flush()).toBe(false);
    changeElsewhere({ body: "theirs" });
    expect(await saver.flush()).toBe(false);
    // Still in conflict, so asking again does not make it saved.
    expect(await saver.flush()).toBe(false);
    expect(saver.getSnapshot()).toMatchObject({
      status: "conflict",
      value: { body: "mine" },
    });
  });

  it("keeps the first of two hasty choices", async () => {
    const { saver, server, changeElsewhere } = setup();
    changeElsewhere({ body: "theirs" });
    saver.edit({ body: "mine" });
    await vi.advanceTimersByTimeAsync(700);
    await Promise.all([saver.resolve("mine"), saver.resolve("theirs")]);
    expect(server().body).toBe("mine");
    expect(saver.getSnapshot().value.body).toBe("mine");
  });
});
