import type {
  FullPostType,
  ProviderSetting,
  SocialProviderType,
} from "@delulu/core/publishing/post";
import { useAtomValue } from "@effect/atom-react";
import { Exit, Predicate, Schema } from "effect";
import { Atom } from "effect/reactivity";
import type { NodePositions } from "@/features/automations/flow-builder/hooks/use-automation-state";
import type {
  AutomationStep,
  Note,
  TriggerStep,
} from "@/features/automations/flow-builder/utils/flow-types";
import {
  type EditorMediaDetail,
  hydrateEditorMedia,
} from "@/features/publishing/editor-media";
import { appRegistry } from "@/shell/state/resources";

export interface InlineAutomationConfig {
  templateSlug: string;
  socialProviderId: string;
  name: string;
  triggers: TriggerStep[];
  steps: AutomationStep[];
  notes: Note[];
  nodePositions: NodePositions;
  isActive: boolean;
  /** Set when editing an existing automation — triggers update instead of create */
  existingAutomationId?: string;
}

// Define the store's state types
interface PostEditorTarget {
  readonly connectionId: string;
  readonly groupId: string;
  readonly scheduledAt: string | null;
  readonly attempts?: number;
  readonly status?: string;
  readonly settings: {
    readonly platform: ProviderSetting["type"];
    readonly values: ProviderSetting["settings"];
  };
}

interface PostState {
  draftVersion?: number;
  selectedPublicationStatus?: string;
  publicationStarted: boolean;
  date: Date | undefined;
  time: string | null;
  post: FullPostType;
  selectedSocialProviders: SocialProviderType[];
  shouldReset: boolean;
  // Provider-specific settings (socialProviderId -> settings)
  providerSettings: Record<string, ProviderSetting>;
  // Media upload state
  isMediaUploading: boolean;
  // Inline automation configs (keyed by socialProviderId)
  automationConfigs: Record<string, InlineAutomationConfig>;
}

// Define the store's actions
interface PostActions {
  setShouldReset: (shouldReset: boolean) => void;
  setDateAlongWithTime: (date: Date | undefined) => void;
  setTime: (time: string | null) => void;
  setPost: (
    post: FullPostType | ((currentPost: FullPostType) => FullPostType)
  ) => void;
  setSelectedSocialProviders: (providers: SocialProviderType[]) => void;
  setProviderSettings: (providerId: string, setting: ProviderSetting) => void;
  getProviderSettings: (providerId: string) => ProviderSetting | undefined;
  withMediaUpload: (
    run: (isCurrent: () => boolean) => Promise<void>
  ) => Promise<void>;
  setAutomationConfig: (
    providerId: string,
    config: InlineAutomationConfig | null
  ) => void;
  loadPost: (
    postData: {
      id: string;
      workspaceId: string;
      groups: readonly {
        readonly id: string;
        readonly isDefault: boolean;
        readonly segments: readonly {
          readonly text: string;
          readonly title?: string;
          readonly tags?: readonly string[];
          readonly delayMinutes?: number;
          readonly media: readonly {
            readonly id: string;
            readonly altText?: string;
            readonly thumbnailMediaId?: string;
            readonly thumbnailTimestamp?: number;
          }[];
        }[];
      }[];
      draftVersion?: number;
      status?: string;
      targets: readonly PostEditorTarget[];
      draftTargets?: readonly PostEditorTarget[];
    },
    mediaById: ReadonlyMap<string, EditorMediaDetail>,
    connections?: readonly {
      readonly id: string;
      readonly platform: string;
      readonly displayName: string | null;
      readonly username: string | null;
      readonly profileId: string;
    }[]
  ) => void;
  cleanupDeletedProviders: (validProviderIds: string[]) => void;
  reset: () => void;
}

const initialState: PostState = {
  draftVersion: undefined,
  selectedPublicationStatus: undefined,
  publicationStarted: false,
  date: undefined,
  time: "00:00",
  shouldReset: false,
  post: {
    id: "",
    content: [
      {
        title: "",
        text: "",
        media: [],
        name: "DEFAULT",
        order: 0,
        tags: [],
      },
    ],
    alternativeContent: [],
    scheduledTime: undefined,
    orgId: "",
  },
  selectedSocialProviders: [],
  // Provider-specific settings
  providerSettings: {},
  // Media upload state defaults
  isMediaUploading: false,
  // Inline automation configs
  automationConfigs: {},
};

// The old shared "post-storage" entry has no reliable owner. Leave it untouched.
export const draftStorageKey = (userId: string, workspaceId: string) =>
  `post-storage:${JSON.stringify([userId, workspaceId])}`;
let activeDraftKey: string | null = null;
type PersistedPostState = Omit<PostState, "isMediaUploading">;
const { isMediaUploading: initialUploadState, ...initialDraftState } =
  initialState;
const postStateAtom = Atom.make<PersistedPostState>(initialDraftState).pipe(
  Atom.keepAlive
);
const mediaUploadingAtom = Atom.make(initialUploadState).pipe(Atom.keepAlive);

const persistedEnvelope = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({ state: Schema.Unknown, version: Schema.Number }),
    Schema.Struct({ draft: Schema.Unknown, version: Schema.Literal(1) }),
  ])
);

const isPersistedDraft = (value: unknown): value is Partial<PostState> =>
  Predicate.isObject(value) &&
  (value.time === undefined ||
    value.time === null ||
    Predicate.isString(value.time)) &&
  (value.selectedSocialProviders === undefined ||
    Array.isArray(value.selectedSocialProviders)) &&
  (value.providerSettings === undefined ||
    Predicate.isObject(value.providerSettings)) &&
  (value.automationConfigs === undefined ||
    Predicate.isObject(value.automationConfigs)) &&
  (value.post === undefined ||
    (Predicate.isObject(value.post) &&
      Array.isArray(value.post.content) &&
      Array.isArray(value.post.alternativeContent)));

const restoreDate = (value: unknown): Date | undefined => {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? undefined : value;
  }
  if (!Predicate.isString(value)) {
    return undefined;
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

const persistState = (state: PostState): void => {
  if (!activeDraftKey || typeof localStorage === "undefined") {
    return;
  }
  const { isMediaUploading: _, ...draft } = state;
  localStorage.setItem(activeDraftKey, JSON.stringify({ version: 1, draft }));
};

const getState = (): PostState => ({
  ...appRegistry.get(postStateAtom),
  isMediaUploading: appRegistry.get(mediaUploadingAtom),
});

const setState = (
  update:
    | Partial<PostState>
    | ((state: PostState) => Partial<PostState> | PostState)
): void => {
  const current = getState();
  const patch = typeof update === "function" ? update(current) : update;
  const next = { ...current, ...patch };
  const { isMediaUploading, ...draft } = next;
  Atom.batch(() => {
    appRegistry.set(postStateAtom, draft);
    appRegistry.set(mediaUploadingAtom, isMediaUploading);
  });
  persistState(next);
};

// Each draft owns its pending batches. Old completions must neither write to
// the replacement draft nor release its toolbar while it is uploading.
let draftUploads = { pending: 0 };

function replaceDraft(draft: Partial<PostState>) {
  draftUploads = { pending: 0 };
  setState({ ...draft, isMediaUploading: false });
}

const actions: PostActions = {
  setShouldReset: (shouldReset) => setState({ shouldReset }),
  setDateAlongWithTime: (date) => setState({ date }),
  setTime: (time) => setState({ time }),
  setPost: (post) =>
    setState((state) => ({
      post: typeof post === "function" ? post(state.post) : post,
    })),
  setSelectedSocialProviders: (selectedSocialProviders) =>
    setState({ selectedSocialProviders }),
  setProviderSettings: (providerId, setting) =>
    setState((state) => ({
      providerSettings: { ...state.providerSettings, [providerId]: setting },
    })),
  getProviderSettings: (providerId) => getState().providerSettings[providerId],
  withMediaUpload: async (run) => {
    const uploads = draftUploads;
    const isCurrent = () => uploads === draftUploads;
    uploads.pending++;
    appRegistry.set(mediaUploadingAtom, true);
    try {
      await run(isCurrent);
    } finally {
      uploads.pending--;
      if (isCurrent() && uploads.pending === 0) {
        appRegistry.set(mediaUploadingAtom, false);
      }
    }
  },
  setAutomationConfig: (providerId, config) =>
    setState((state) => {
      if (config === null) {
        const { [providerId]: _, ...automationConfigs } =
          state.automationConfigs;
        return { automationConfigs };
      }
      return {
        automationConfigs: {
          ...state.automationConfigs,
          [providerId]: config,
        },
      };
    }),
  loadPost: (postData, mediaById, connections = []) => {
    const targets = postData.draftTargets ?? postData.targets;
    const defaultGroup =
      postData.groups.find((group) => group.isDefault) ?? postData.groups[0];
    const groupById = new Map(
      postData.groups.map((group) => [group.id, group])
    );
    const hydrateGroup = (
      group: (typeof postData.groups)[number] | undefined,
      name: string,
      socialId?: string
    ) =>
      (group?.segments ?? []).map((segment, order) => ({
        title: segment.title ?? "",
        delayMinutes: segment.delayMinutes,
        text: segment.text,
        media: hydrateEditorMedia(segment.media, mediaById),
        name: order === 0 ? name : `PART_${order + 1}`,
        order,
        tags: [...(segment.tags ?? [])],
        socialId,
      }));
    const scheduledAt =
      targets.find((target) => target.scheduledAt)?.scheduledAt ?? null;
    const scheduledDate = scheduledAt ? new Date(scheduledAt) : undefined;
    const providerSettings: Record<string, ProviderSetting> = {};
    const connectionById = new Map(
      connections.map((connection) => [connection.id, connection])
    );
    const socialProviderFor = (target: (typeof postData.targets)[number]) => {
      const connection = connectionById.get(target.connectionId);
      return {
        socialId: target.connectionId,
        name:
          connection?.displayName ??
          connection?.username ??
          connection?.profileId ??
          target.connectionId,
        socialType: target.settings.platform,
      };
    };
    for (const target of targets) {
      providerSettings[target.connectionId] = {
        socialProviderId: target.connectionId,
        type: target.settings.platform,
        settings: target.settings.values,
      } as ProviderSetting;
    }
    const selectedSocialProviders = targets.map(socialProviderFor);
    const alternativeContent = targets.flatMap((target) => {
      const group = groupById.get(target.groupId);
      if (!group || group.id === defaultGroup?.id) {
        return [];
      }
      const socialProvider = socialProviderFor(target);
      return [
        {
          socialProvider,
          content: hydrateGroup(
            group,
            socialProvider.name,
            target.connectionId
          ),
        },
      ];
    });
    replaceDraft({
      draftVersion: postData.draftVersion,
      selectedPublicationStatus: postData.status,
      publicationStarted: postData.targets.some(
        (target) =>
          (target.attempts ?? 0) > 0 ||
          target.status === "published" ||
          target.status === "publishing"
      ),
      post: {
        id: postData.id,
        content: hydrateGroup(defaultGroup, "DEFAULT"),
        alternativeContent,
        scheduledTime: scheduledDate,
        orgId: postData.workspaceId,
      },
      selectedSocialProviders,
      date: scheduledDate,
      time: scheduledDate
        ? `${scheduledDate.getHours().toString().padStart(2, "0")}:${scheduledDate.getMinutes().toString().padStart(2, "0")}`
        : "00:00",
      providerSettings,
    });
  },
  cleanupDeletedProviders: (validProviderIds) => {
    const validIds = new Set(validProviderIds);
    setState((state) => ({
      selectedSocialProviders: state.selectedSocialProviders.filter(
        (provider) => validIds.has(provider.socialId)
      ),
      post: {
        ...state.post,
        alternativeContent: state.post.alternativeContent.filter((content) =>
          validIds.has(content.socialProvider.socialId)
        ),
      },
      providerSettings: Object.fromEntries(
        Object.entries(state.providerSettings).filter(([providerId]) =>
          validIds.has(providerId)
        )
      ),
    }));
  },
  reset: () => replaceDraft(initialState),
};

export interface PostEditorCommands {
  readonly applyDraftHandoff: (draft: string) => void;
}

export const postEditorCommands: PostEditorCommands = {
  applyDraftHandoff: (draft) =>
    replaceDraft({
      ...initialState,
      post: {
        ...initialState.post,
        content: initialState.post.content.map((item, index) =>
          index === 0 ? { ...item, text: draft } : item
        ),
      },
    }),
};

type StoreValue = PostState & PostActions;
interface StoreHook {
  <T = StoreValue>(selector?: (state: StoreValue) => T): T;
  getState: () => StoreValue;
  setState: typeof setState;
  persist: { rehydrate: (key: string) => void };
}

export const useStore: StoreHook = (<T>(
  selector: (state: StoreValue) => T = (state) => state as T
): T => {
  const draft = useAtomValue(postStateAtom);
  const isMediaUploading = useAtomValue(mediaUploadingAtom);
  return selector({ ...draft, isMediaUploading, ...actions });
}) as StoreHook;

useStore.getState = () => ({ ...getState(), ...actions });
useStore.setState = setState;
useStore.persist = {
  rehydrate: (key) => {
    activeDraftKey = key;
    if (typeof localStorage === "undefined") {
      return;
    }
    const raw = localStorage.getItem(key);
    if (!raw) {
      replaceDraft(initialState);
      return;
    }
    const decoded = Schema.decodeUnknownExit(persistedEnvelope)(raw);
    if (!Exit.isSuccess(decoded)) {
      replaceDraft(initialState);
      return;
    }
    const candidate =
      "draft" in decoded.value ? decoded.value.draft : decoded.value.state;
    if (!isPersistedDraft(candidate)) {
      replaceDraft(initialState);
      return;
    }
    const restored = candidate;
    const date = restoreDate(restored.date);
    const scheduledTime = restoreDate(restored.post?.scheduledTime);
    replaceDraft({
      ...initialState,
      ...restored,
      date,
      post: restored.post
        ? { ...restored.post, scheduledTime }
        : initialState.post,
    });
  },
};

// Stable selectors
const postAtom = Atom.map(postStateAtom, (state) => state.post);
const dateTimeAtom = Atom.map(postStateAtom, (state) => ({
  date: state.date,
  time: state.time,
}));
const selectedProvidersAtom = Atom.map(
  postStateAtom,
  (state) => state.selectedSocialProviders
);
const alternativeContentAtom = Atom.map(
  postStateAtom,
  (state) => state.post.alternativeContent
);

export const usePost = () => useAtomValue(postAtom);
export const useAlternativeContent = () => useAtomValue(alternativeContentAtom);
export const useDateTime = () => useAtomValue(dateTimeAtom);
export const useSelectedSocialProviders = () =>
  useAtomValue(selectedProvidersAtom);
export const useIsMediaUploading = () => useAtomValue(mediaUploadingAtom);
export const useAutomationConfig = (providerId: string) =>
  useStore((state) => state.automationConfigs[providerId] ?? null);
// Stable function that gets state directly without React hooks
// Action creators with proper typing
export const postActions = {
  addSocialProvider: (provider: SocialProviderType) =>
    useStore.setState((state) => ({
      selectedSocialProviders: [...state.selectedSocialProviders, provider],
    })),
  removeSocialProvider: (socialId: string) =>
    useStore.setState((state) => {
      const { [socialId]: _ps, ...restProviderSettings } =
        state.providerSettings;
      const { [socialId]: _ac, ...restAutomationConfigs } =
        state.automationConfigs;
      return {
        selectedSocialProviders: state.selectedSocialProviders.filter(
          (provider) => provider.socialId !== socialId
        ),
        post: {
          ...state.post,
          alternativeContent: state.post.alternativeContent.filter(
            (content) => content.socialProvider.socialId !== socialId
          ),
        },
        providerSettings: restProviderSettings,
        automationConfigs: restAutomationConfigs,
      };
    }),
  updatePost: (updates: Partial<FullPostType>) =>
    useStore.setState((state) => ({
      post: { ...state.post, ...updates },
    })),
};
