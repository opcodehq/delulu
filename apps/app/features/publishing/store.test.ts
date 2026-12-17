import { beforeEach, describe, expect, it } from "vitest";
import { draftStorageKey, useStore } from "@/features/publishing/store";

const key = draftStorageKey("author", "workspace_a");
const values = new Map<string, string>();
const storage: Storage = {
  get length() {
    return values.size;
  },
  clear: () => values.clear(),
  getItem: (key) => values.get(key) ?? null,
  key: (index) => [...values.keys()][index] ?? null,
  removeItem: (key) => values.delete(key),
  setItem: (key, value) => values.set(key, value),
};

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: storage,
});

describe("post draft persistence", () => {
  beforeEach(() => {
    useStore.getState().reset();
    localStorage.clear();
  });

  it("never adopts an unowned browser draft or shares a draft with another user", () => {
    const unowned = JSON.stringify({
      version: 1,
      draft: { ...useStore.getState(), time: "02:00" },
    });
    localStorage.setItem("post-storage", unowned);
    useStore.persist.rehydrate(key);
    expect(useStore.getState().time).toBe("00:00");
    useStore.setState({
      time: "03:00",
      draftVersion: 3,
      selectedPublicationStatus: "scheduled",
    });
    useStore.persist.rehydrate(draftStorageKey("another", "workspace_a"));
    expect(useStore.getState().time).toBe("00:00");
    expect(useStore.getState().draftVersion).toBeUndefined();
    expect(useStore.getState().selectedPublicationStatus).toBeUndefined();
    useStore.persist.rehydrate(key);
    expect(useStore.getState().time).toBe("03:00");
    expect(localStorage.getItem("post-storage")).toBe(unowned);
  });

  it("isolates late upload results and unlocks after the current batch fails", async () => {
    const { withMediaUpload, reset } = useStore.getState();
    let resume!: () => void;
    const wait = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const stale = withMediaUpload(async (isCurrent) => {
      await wait;
      expect(isCurrent()).toBe(false);
    });
    expect(useStore.getState().isMediaUploading).toBe(true);
    reset();
    expect(useStore.getState().isMediaUploading).toBe(false);
    await expect(
      withMediaUpload(async (isCurrent) => {
        resume();
        await stale;
        expect(isCurrent()).toBe(true);
        expect(useStore.getState().isMediaUploading).toBe(true);
        throw new Error("upload failed");
      })
    ).rejects.toThrow("upload failed");
    expect(useStore.getState().isMediaUploading).toBe(false);
  });

  it("migrates a legacy draft and resets transient upload state", async () => {
    const scheduledTime = "2026-07-15T08:30:00.000Z";
    const state = useStore.getState();
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 0,
        state: {
          ...state,
          date: scheduledTime,
          post: { ...state.post, scheduledTime },
          isMediaUploading: true,
        },
      })
    );

    useStore.persist.rehydrate(key);

    const restored = useStore.getState();
    expect(restored.date).toBeInstanceOf(Date);
    expect(restored.post.scheduledTime).toBeInstanceOf(Date);
    expect(restored.isMediaUploading).toBe(false);
    expect(JSON.parse(localStorage.getItem(key) ?? "{}").version).toBe(1);
  });

  it("falls back to a clean draft for malformed storage", async () => {
    localStorage.setItem(key, "not-json");
    useStore.persist.rehydrate(key);
    expect(useStore.getState().post.content[0]?.text).toBe("");
    expect(useStore.getState().isMediaUploading).toBe(false);
  });

  it("discards incompatible nested editor data and invalid dates", async () => {
    localStorage.setItem(
      key,
      JSON.stringify({
        version: 1,
        draft: {
          date: "not-a-date",
          post: { content: "invalid", alternativeContent: [] },
        },
      })
    );

    useStore.persist.rehydrate(key);

    expect(useStore.getState().date).toBeUndefined();
    expect(useStore.getState().post.content[0]?.text).toBe("");
  });
});

describe("post graph hydration", () => {
  beforeEach(() => {
    useStore.getState().reset();
  });

  it("hydrates the editable revision plan and preserves metadata with its concurrency version", () => {
    useStore.getState().loadPost(
      {
        id: "post_revision_test",
        workspaceId: "workspace_test",
        draftVersion: 4,
        status: "scheduled",
        groups: [
          {
            id: "post_group_draft",
            isDefault: true,
            segments: [
              {
                text: "Draft caption",
                title: "Draft title",
                tags: ["launch"],
                delayMinutes: 2,
                media: [],
              },
            ],
          },
        ],
        targets: [
          {
            connectionId: "connection_old",
            groupId: "post_group_selected",
            scheduledAt: null,
            settings: {
              platform: "THREADS",
              values: { replyControl: "everyone" },
            },
            attempts: 1,
            status: "published",
          },
        ],
        draftTargets: [
          {
            connectionId: "connection_draft",
            groupId: "post_group_draft",
            scheduledAt: null,
            settings: {
              platform: "THREADS",
              values: { replyControl: "following" },
            },
          },
        ],
      },
      new Map()
    );
    const state = useStore.getState();
    expect(state.draftVersion).toBe(4);
    expect(state.publicationStarted).toBe(true);
    expect(state.selectedSocialProviders.map((item) => item.socialId)).toEqual([
      "connection_draft",
    ]);
    expect(state.post.content[0]).toMatchObject({
      text: "Draft caption",
      title: "Draft title",
      tags: ["launch"],
      delayMinutes: 2,
    });
    expect(state.providerSettings.connection_draft?.settings).toMatchObject({
      replyControl: "following",
    });
  });

  it("restores ordered default and connection-specific thread content", () => {
    useStore.getState().loadPost(
      {
        id: "post_thread",
        workspaceId: "workspace_test",
        groups: [
          {
            id: "post_group_default",
            isDefault: true,
            segments: [
              { text: "Default one", media: [] },
              { text: "Default two", media: [] },
            ],
          },
          {
            id: "post_group_threads",
            isDefault: false,
            segments: [
              { text: "Threads one", media: [] },
              { text: "Threads two", media: [] },
            ],
          },
        ],
        targets: [
          {
            connectionId: "connection_threads",
            groupId: "post_group_threads",
            scheduledAt: null,
            settings: {
              platform: "THREADS",
              values: { replyControl: "everyone" },
            },
          },
        ],
      },
      new Map(),
      [
        {
          id: "connection_threads",
          platform: "THREADS",
          displayName: "Product Notes",
          username: "product-notes",
          profileId: "profile_threads",
        },
      ]
    );

    const state = useStore.getState();
    expect(state.post.content.map((item) => item.text)).toEqual([
      "Default one",
      "Default two",
    ]);
    expect(
      state.post.alternativeContent[0]?.content.map((item) => item.text)
    ).toEqual(["Threads one", "Threads two"]);
    expect(state.selectedSocialProviders).toEqual([
      {
        socialId: "connection_threads",
        name: "Product Notes",
        socialType: "THREADS",
      },
    ]);
  });
});
