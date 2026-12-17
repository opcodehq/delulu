/**
 * REST API client — wraps the Delulu public API.
 */
import {
  type ApiClient,
  applyPublishingOptions,
  articleCommands,
  type BlueskyCard,
  type BlueskyLink,
  channelCommands,
  createApiClient,
  type EffectRunner,
  getDelivery,
  type LinkedInPostOptions,
  makeComposerPostWrite,
  makePostEdit,
  matchesInsightSelection,
  type PinterestPostOptions,
  type PostSegmentEdit,
  pinBlueskyPost,
  previewPostReview,
  resolveWorkspaceAccounts,
  runEffect,
  type SimplePostSegment,
  storySettings,
  submissionGroupId,
  type ThreadsPostOptions,
  type TikTokPostOptions,
  type TwitterPostOptions,
  webhookCommands,
  type YouTubePostOptions,
} from "@delulu/client";

// This module is bundled for Node. Tool registrations cannot load raw workspace TypeScript.
export {
  linkedInAudiences,
  linkedInPollDurations,
  linkedInPollLimits,
  promotionContentValues,
  threadsReplyChoices,
  tikTokPrivacyValues,
  twitterReplyChoices,
  xPollLimits,
} from "@delulu/client";

const TRAILING_SLASH = /\/$/;

function checkedPost<T extends { id: string; workspaceId: string }>(
  post: T,
  workspaceId: string,
  id?: string
): T {
  if (
    post.workspaceId !== workspaceId ||
    (id !== undefined && post.id !== id)
  ) {
    throw new Error("Post does not match the request.");
  }
  return post;
}

interface HostedGrant {
  readonly workspaceId: string | null;
  readonly signal: AbortSignal;
}
export class DeluluApiClient {
  private readonly hosted?: HostedGrant;
  private readonly run: EffectRunner["run"];
  private readonly client: ApiClient;
  private workspaceId: string | undefined;

  constructor(
    baseUrl: string,
    token: string | (() => string | Promise<string>),
    context?: HostedGrant | { readonly signal: AbortSignal }
  ) {
    this.hosted = context && "workspaceId" in context ? context : undefined;
    this.run = (effect) => runEffect(effect, context?.signal);
    const resolvedBaseUrl = baseUrl.replace(TRAILING_SLASH, "");
    const getToken = typeof token === "function" ? token : () => token;
    this.client = createApiClient({
      baseUrl: resolvedBaseUrl,
      getToken,
    });
  }

  private async resolveWorkspaceId(requested?: string) {
    if (this.hosted?.workspaceId) {
      if (requested !== undefined && requested !== this.hosted.workspaceId) {
        throw new Error("Workspace does not match the OAuth grant");
      }
      return this.hosted.workspaceId;
    }
    if (requested) {
      return requested;
    }
    if (this.workspaceId) {
      return this.workspaceId;
    }
    const configured = this.hosted
      ? undefined
      : process.env.DELULU_WORKSPACE_ID;
    if (configured) {
      this.workspaceId = configured;
      return configured;
    }
    const memberships = await this.run(this.client.me.workspaces());
    if (memberships.data.length !== 1) {
      throw new Error(
        "Multiple workspaces are available. Pass workspaceId explicitly."
      );
    }
    this.workspaceId = memberships.data[0]?.workspaceId;
    if (!this.workspaceId) {
      throw new Error("No workspace is available for this account.");
    }
    return this.workspaceId;
  }

  async listWorkspaces() {
    return this.run(this.client.me.workspaces());
  }

  async getInstanceCapabilities() {
    return this.run(this.client.instance.capabilities());
  }

  async getSetupStatus(workspaceId?: string) {
    const resolved = await this.resolveWorkspaceId(workspaceId);
    const [instance, setup] = await Promise.all([
      this.getInstanceCapabilities(),
      this.run(this.client.me.setup({ params: { workspaceId: resolved } })),
    ]);
    return { instance, setup };
  }

  async channels(workspaceId?: string) {
    return channelCommands(
      this.client,
      this.run,
      await this.resolveWorkspaceId(workspaceId)
    );
  }

  async articles(workspaceId?: string) {
    return articleCommands(
      this.client,
      this.run,
      await this.resolveWorkspaceId(workspaceId)
    );
  }

  // Posts
  async listPosts(params?: {
    status?: string;
    limit?: number;
    cursor?: string;
    workspaceId?: string;
  }) {
    const cursor = params?.cursor ?? "0";
    const offset = Number(cursor);
    const limit = params?.limit ?? 20;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      String(offset) !== cursor
    ) {
      throw new Error("Expected a non-negative decimal pagination cursor.");
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new Error("Expected a page size between 1 and 100.");
    }
    const workspaceId = await this.resolveWorkspaceId(params?.workspaceId);
    const status = params?.status;
    const page = await this.run(
      this.client.posts.list({
        params: { workspaceId },
        query: { ...(status ? { status } : {}), limit, offset },
      })
    );
    const next = offset + page.data.length;
    if (
      page.offset !== offset ||
      page.limit !== limit ||
      page.data.length > limit ||
      !Number.isSafeInteger(page.total) ||
      page.total < 0 ||
      (page.data.length > 0 && next > page.total) ||
      page.data.some(
        (post) =>
          post.workspaceId !== workspaceId ||
          (status !== undefined && post.status !== status)
      )
    ) {
      throw new Error("Post page does not match the request.");
    }
    return {
      ...page,
      nextCursor: next > offset && next < page.total ? String(next) : null,
    };
  }

  async getPost(id: string, requested?: string) {
    const workspaceId = await this.resolveWorkspaceId(requested);
    const post = await this.run(
      this.client.posts.get({ params: { workspaceId, id } })
    );
    return checkedPost(post, workspaceId, id);
  }

  async getDelivery(input: {
    workspaceId?: string;
    postId: string;
    revisionId: string;
    targetId: string;
    includeMetrics: boolean;
  }) {
    const workspaceId = await this.resolveWorkspaceId(input.workspaceId);
    return getDelivery(
      this.client,
      this.run,
      {
        workspaceId,
        postId: input.postId,
        revisionId: input.revisionId,
        targetId: input.targetId,
      },
      input.includeMetrics
    );
  }

  async getPostReview(postId: string, requested?: string) {
    const workspaceId = await this.resolveWorkspaceId(requested);
    const review = await this.run(
      this.client.reviews.getForPost({ params: { workspaceId, postId } })
    );
    if (review !== null && review.postId !== postId) {
      throw new Error("Review does not match the requested post.");
    }
    return review;
  }

  async previewPostReview(
    postId: string,
    requested?: string,
    expectedRevisionId?: string
  ) {
    const workspaceId = await this.resolveWorkspaceId(requested);
    const preview = await previewPostReview(
      this.client,
      this.run,
      { workspaceId, postId },
      expectedRevisionId
    );
    if (!preview) {
      throw new Error(
        "No matching pending review. Refresh the review before previewing."
      );
    }
    return preview;
  }

  async createPost(
    data: McpPostInput & {
      idempotencyKey?: string;
      submitForReview?: true;
      story?: boolean;
      workspaceId?: string;
      intent?: "draft" | "schedule" | "publish_now";
    }
  ) {
    const workspaceId = await this.resolveWorkspaceId(data.workspaceId);
    const connections = await this.selectedConnections(
      workspaceId,
      data.socialProviderIds
    );
    if (
      data.story &&
      (!connections.length ||
        data.content.length !== 1 ||
        data.content[0].text.trim() ||
        data.content[0].media?.length !== 1 ||
        data.content[0].media[0]?.thumbnailTimestamp !== undefined ||
        data.content[0].media[0]?.thumbnailMediaId !== undefined ||
        data.linkedin ||
        data.tiktok ||
        data.youtube ||
        data.privacyStatus ||
        data.snapchatLocale !== undefined ||
        data.pinterest ||
        data.blueskyCard ||
        data.blueskyReference ||
        data.farcasterChannel !== undefined ||
        data.blueskyLanguages ||
        data.threads ||
        data.x)
    ) {
      throw new Error(
        "A Story requires a selected account and one image or video without text, privacy overrides or channel options"
      );
    }
    const payload = makeComposerPostWrite({
      ...(data.idempotencyKey
        ? {
            idempotencyKey: data.idempotencyKey,
            defaultGroupId: await submissionGroupId(
              workspaceId,
              data.idempotencyKey
            ),
          }
        : {}),
      source: "api",
      segments: data.content,
      connections: data.story
        ? connections.map(({ id, platform }) => ({
            id,
            platform,
            settings: storySettings(platform),
          }))
        : applyPublishingOptions(connections, {
            ...data,
            privacy: data.privacyStatus,
            blueskyReference: await pinBlueskyPost(
              this.client,
              this.run,
              workspaceId,
              connections,
              data.blueskyReference
            ),
          }),
      scheduledAt:
        data.status === "SCHEDULED" && data.scheduledAt
          ? new Date(data.scheduledAt * 1000).toISOString()
          : null,
      privacy: data.privacyStatus,
      intent: data.intent,
    });
    const post = await this.run(
      this.client.posts.create({
        params: { workspaceId },
        payload: data.submitForReview
          ? { ...payload, submitForReview: true }
          : payload,
      })
    );
    return checkedPost(post, workspaceId);
  }

  async updatePost(
    id: string,
    data: Partial<Omit<McpPostInput, "content">> & {
      content?: readonly PostSegmentEdit[];
      workspaceId?: string;
    }
  ) {
    const workspaceId = await this.resolveWorkspaceId(data.workspaceId);
    const current = await this.getPost(id, workspaceId);
    const targets = current.draftTargets ?? current.targets;
    const connectionIds =
      data.socialProviderIds ?? targets.map((target) => target.connectionId);
    if (data.status === "SCHEDULED" && data.scheduledAt === undefined) {
      throw new Error("Provide scheduledAt when scheduling a post");
    }
    if (data.status === "SAVED" && data.scheduledAt !== undefined) {
      throw new Error("Remove scheduledAt when moving a post to drafts");
    }
    const connections = await this.selectedConnections(
      workspaceId,
      connectionIds
    );
    const payload = makePostEdit(current, {
      connections,
      blueskyCard: data.blueskyCard,
      blueskyReference: await pinBlueskyPost(
        this.client,
        this.run,
        workspaceId,
        connections,
        data.blueskyReference
      ),
      content: data.content,
      privacy: data.privacyStatus,
      snapchatLocale: data.snapchatLocale,
      pinterest: data.pinterest,
      linkedin: data.linkedin,
      tiktok: data.tiktok,
      youtube: data.youtube,
      farcasterChannel: data.farcasterChannel,
      blueskyLanguages: data.blueskyLanguages,
      threads: data.threads,
      x: data.x,
      scheduledAt:
        data.status === "SAVED"
          ? null
          : data.scheduledAt === undefined
            ? undefined
            : new Date(data.scheduledAt * 1000).toISOString(),
    });
    const post = await this.run(
      this.client.posts.update({ params: { workspaceId, id }, payload })
    );
    return checkedPost(post, workspaceId, id);
  }

  async deletePost(id: string, workspaceId?: string) {
    const resolvedWorkspaceId = await this.resolveWorkspaceId(workspaceId);
    return this.run(
      this.client.posts.remove({
        params: { workspaceId: resolvedWorkspaceId, id },
      })
    );
  }

  // Accounts
  async publishPostNow(id: string, workspaceId?: string) {
    const resolvedWorkspaceId = await this.resolveWorkspaceId(workspaceId);
    const post = await this.run(
      this.client.posts.publishNow({
        params: { workspaceId: resolvedWorkspaceId, id },
      })
    );
    return checkedPost(post, resolvedWorkspaceId, id);
  }

  async listAccounts(workspaceId?: string, limit?: number, offset?: number) {
    const resolvedWorkspaceId = await this.resolveWorkspaceId(workspaceId);
    return this.run(
      this.client.connections.list({
        params: { workspaceId: resolvedWorkspaceId },
        query: {
          ...(limit === undefined ? {} : { limit }),
          ...(offset === undefined ? {} : { offset }),
        },
      })
    );
  }

  async pinterestDestinations(
    id: string,
    query: { boardId?: string; bookmark?: string },
    workspaceId?: string
  ) {
    const resolved = await this.resolveWorkspaceId(workspaceId);
    return this.run(
      this.client.connections.pinterestDestinations({
        params: { workspaceId: resolved, id },
        query,
      })
    );
  }
  async tiktokCreatorInfo(id: string, workspaceId?: string) {
    const resolved = await this.resolveWorkspaceId(workspaceId);
    return this.run(
      this.client.connections.tiktokCreatorInfo({
        params: { workspaceId: resolved, id },
      })
    );
  }
  async youtubeCategories(
    id: string,
    regionCode: string,
    workspaceId?: string
  ) {
    const resolved = await this.resolveWorkspaceId(workspaceId);
    return this.run(
      this.client.connections.youtubeCategories({
        params: { workspaceId: resolved, id },
        query: { regionCode },
      })
    );
  }

  async getAccount(id: string, workspaceId?: string) {
    const [account] = await this.selectedConnections(
      await this.resolveWorkspaceId(workspaceId),
      [id]
    );
    return account;
  }

  async connectAccount(
    platform: string,
    options: {
      workspaceId?: string;
      includeInsights?: boolean;
      includeAutomations?: boolean;
    } = {}
  ) {
    const workspaceId = await this.resolveWorkspaceId(options.workspaceId);
    return this.run(
      this.client.connections.mint({
        params: { workspaceId, platform },
        payload: {
          includeInsights: options.includeInsights,
          includeAutomations: options.includeAutomations,
          client: "mcp",
        },
      })
    );
  }

  async createCheckout(input: {
    workspaceId?: string;
    plan: "ECHO" | "VIBE";
    interval: "MONTHLY" | "YEARLY";
    currency: "USD" | "INR";
  }) {
    const workspaceId = await this.resolveWorkspaceId(input.workspaceId);
    return this.run(
      this.client.billing.checkout({
        params: { workspaceId },
        payload: {
          plan: input.plan,
          interval: input.interval,
          currency: input.currency,
        },
      })
    );
  }

  async listMedia(input: {
    workspaceId?: string;
    limit: number;
    offset: number;
  }) {
    const workspaceId = await this.resolveWorkspaceId(input.workspaceId);
    return this.run(
      this.client.media.list({
        params: { workspaceId },
        query: { limit: input.limit, offset: input.offset },
      })
    );
  }

  async getMedia(mediaId: string, requested?: string) {
    const workspaceId = await this.resolveWorkspaceId(requested);
    const item = await this.run(
      this.client.media.get({ params: { workspaceId, id: mediaId } })
    );
    if (item.id !== mediaId) {
      throw new Error("Unexpected media ID in lookup response");
    }
    return item;
  }

  async importMedia(input: {
    workspaceId?: string;
    url: string;
    filename?: string;
    altText?: string;
    idempotencyKey?: string;
  }) {
    const workspaceId = await this.resolveWorkspaceId(input.workspaceId);
    return this.run(
      this.client.media.import({
        params: { workspaceId },
        payload: {
          url: input.url,
          filename: input.filename,
          altText: input.altText,
          idempotencyKey: input.idempotencyKey,
        },
      })
    );
  }

  async createMediaUpload(input: {
    workspaceId?: string;
    filename: string;
    contentType: string;
    sizeBytes: number;
    altText?: string;
  }) {
    const workspaceId = await this.resolveWorkspaceId(input.workspaceId);
    const uploads = await this.run(
      this.client.media.uploads({
        params: { workspaceId },
        payload: [
          {
            filename: input.filename,
            contentType: input.contentType,
            sizeBytes: input.sizeBytes,
            altText: input.altText,
          },
        ],
      })
    );
    return { workspaceId, upload: uploads[0] };
  }

  async completeMediaUpload(requested: string, mediaId: string) {
    const workspaceId = await this.resolveWorkspaceId(requested);
    return this.run(
      this.client.media.complete({
        params: { workspaceId },
        payload: [{ mediaId }],
      })
    );
  }

  async webhooks(eventType: string, workspaceId?: string) {
    return webhookCommands(
      this.client,
      this.run,
      await this.resolveWorkspaceId(workspaceId),
      eventType
    );
  }

  // Stats
  async getInsights(input: {
    connectionId: string;
    windowDays: number;
    workspaceId?: string;
  }) {
    const workspaceId = await this.resolveWorkspaceId(input.workspaceId);
    const report = await this.run(
      this.client.analytics.insights({
        params: { workspaceId, connectionId: input.connectionId },
        query: { windowDays: input.windowDays },
      })
    );
    if (
      !matchesInsightSelection(
        report,
        workspaceId,
        input.connectionId,
        input.windowDays
      )
    ) {
      throw new Error(
        "The analytics report does not match the requested workspace, account and period."
      );
    }
    return report;
  }

  async getUsage(requestedWorkspaceId?: string) {
    const workspaceId = await this.resolveWorkspaceId(requestedWorkspaceId);
    return this.run(this.client.billing.usage({ params: { workspaceId } }));
  }

  async getSubscription(requestedWorkspaceId?: string) {
    const workspaceId = await this.resolveWorkspaceId(requestedWorkspaceId);
    return this.run(
      this.client.billing.subscription({ params: { workspaceId } })
    );
  }

  private async selectedConnections(
    workspaceId: string,
    connectionIds: readonly string[]
  ) {
    return resolveWorkspaceAccounts(
      (query) =>
        this.run(
          this.client.connections.list({ params: { workspaceId }, query })
        ),
      connectionIds
    );
  }
}

interface McpPostInput {
  readonly content: readonly SimplePostSegment[];
  readonly snapchatLocale?: string;
  readonly pinterest?: PinterestPostOptions;
  readonly linkedin?: LinkedInPostOptions;
  readonly tiktok?: TikTokPostOptions;
  readonly youtube?: YouTubePostOptions;
  readonly socialProviderIds: readonly string[];
  readonly status: "SAVED" | "SCHEDULED";
  readonly scheduledAt?: number;
  readonly privacyStatus?: string;
  readonly blueskyCard?: BlueskyCard | null;
  readonly blueskyReference?: BlueskyLink | null;
  readonly farcasterChannel?: string | null;
  readonly blueskyLanguages?: readonly string[];
  readonly threads?: ThreadsPostOptions;
  readonly x?: TwitterPostOptions;
}
