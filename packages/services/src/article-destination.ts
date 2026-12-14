import type {
  ArticlePublicationOptions,
  CmsProvider,
} from "@delulu/core/domain/article";
import type { ArticleDocument } from "@delulu/core/domain/content";
import type { Effect } from "effect";
import type { CmsRequestError } from "./cms-http";

/**
 * The per-provider seam used by the article service. Each CMS client module
 * exports one value of this shape; the service owns storage, authorization,
 * quota, lifecycle and outcome persistence for all of them.
 */

/** The selected revision prepared for a provider request. */
export interface DestinationContent {
  readonly title: string;
  readonly summary: string | undefined;
  readonly document: ArticleDocument;
  /** Rendered with resolved workspace asset URLs. */
  readonly html: string;
  readonly resolveAsset: (mediaId: string) => string | undefined;
  readonly featuredImage: {
    readonly url: string;
    readonly altText: string | undefined;
  } | null;
}

/** The authored fields checked against provider limits. */
export interface ValidatedContent {
  readonly title: string;
  readonly summary?: string | undefined;
  readonly document: ArticleDocument;
}

export interface DestinationConnection {
  readonly provider: CmsProvider;
  readonly siteUrl: string;
  readonly siteId: string | null;
  readonly settings: unknown;
  /** Decrypted connection credential in the provider's stored format. */
  readonly credential: string;
}

export interface DestinationPublishInput {
  readonly connection: DestinationConnection;
  readonly operation: "create" | "update";
  /** Existing remote identity: the target of an update, or a create's persisted checkpoint. */
  readonly remoteId: string | null;
  readonly remoteLiveId: string | null;
  readonly options: ArticlePublicationOptions;
  readonly content: DestinationContent;
  /** Recheck the claim and grant immediately before each remote mutation. */
  readonly beforeWrite: Effect.Effect<void, CmsRequestError>;
  /** Durably records an intermediate remote identity before a later provider write. */
  readonly checkpoint: (
    remoteId: string
  ) => Effect.Effect<void, CmsRequestError>;
}

export interface DestinationReceipt {
  readonly remoteId: string;
  readonly remoteUrl: string | null;
  readonly remoteLiveId: string | null;
  /** Whether the receipt confirms the selected content, options and publication state. */
  readonly statusMatches: boolean;
}

export interface DestinationVerifyInput {
  /** Only an update can target a draft attached to an existing live post. */
  readonly operation?: DestinationPublishInput["operation"];
  readonly connection: DestinationConnection;
  readonly remoteId: string;
  readonly options: ArticlePublicationOptions;
  readonly content: DestinationContent;
}

export interface DestinationVerification {
  readonly matches: boolean;
  readonly remoteUrl: string | null;
  readonly remoteLiveId: string | null;
}

export interface ArticleDestination {
  /** Human provider name used in messages. */
  readonly label: string;
  /** Describes the identifier a user enters to reconcile an uncertain outcome. */
  readonly remoteIdHint: string;
  /** Returns the canonical remote identifier, or null when it has the wrong shape. */
  readonly normalizeRemoteId: (value: string) => string | null;
  /** Provider limits checked when a revision is selected and again before execution. */
  readonly validate: (
    content: ValidatedContent,
    options: ArticlePublicationOptions
  ) => string | null;
  readonly publish: (
    input: DestinationPublishInput
  ) => Effect.Effect<DestinationReceipt, CmsRequestError>;
  readonly verify: (
    input: DestinationVerifyInput
  ) => Effect.Effect<DestinationVerification, CmsRequestError>;
}

const trailingSlash = /\/+$/;
const nonSlug = /[^a-z0-9]+/g;
const edgeHyphens = /^-+|-+$/g;
const diacritics = /\p{Diacritic}/gu;

/** A deterministic URL slug derived from a title when the author did not choose one. */
export const slugify = (title: string): string =>
  title
    .normalize("NFKD")
    .replace(diacritics, "")
    .toLowerCase()
    .replace(nonSlug, "-")
    .replace(edgeHyphens, "")
    .slice(0, 100)
    .replace(edgeHyphens, "") || "article";

/** Joins a site origin and path segments into a public HTTPS URL, or null when unsafe. */
export const publicUrl = (
  base: string,
  ...segments: readonly string[]
): string | null => {
  try {
    const url = new URL(
      `${base.replace(trailingSlash, "")}/${segments.map(encodeURIComponent).join("/")}`
    );
    return url.protocol === "https:" && !url.username && !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
};

export const optionsStatus = (
  options: ArticlePublicationOptions
): "draft" | "published" =>
  options.status === "draft" ? "draft" : "published";

/** Bounded provider-authored detail for a confirmed rejection. Never includes request data. */
export const providerDetail = (message: string | undefined): string =>
  message ? ` ${message.slice(0, 200)}` : "";
