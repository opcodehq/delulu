import type { MediaType, SocialType } from "@delulu/core/publishing/post";
import { RegistryContext } from "@effect/atom-react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ContentModule } from "@/features/publishing/editor/content-module";
import { MediaUploader } from "@/features/publishing/editor/media-uploader";
import { useStore } from "@/features/publishing/store";
import { appRegistry } from "@/shell/state/resources";

const ADD_MEDIA = /^Add media\./;

vi.mock("@/features/publishing/use-media-storage", () => ({
  useMediaStorage: () => ({ uploadAndSaveMedia: vi.fn() }),
}));
vi.mock("@/features/publishing/use-media-url", () => ({
  useMediaUrl: (_key?: string, url?: string) => url ?? "",
}));
// The library dialog fetches workspace media; it is not under test here.
vi.mock("@/features/publishing/editor/media-selection-dialog", () => ({
  MediaSelectionDialog: () => null,
}));

function setMedia(media: MediaType[]) {
  const { post } = useStore.getState();
  useStore.setState({
    post: {
      ...post,
      content: [
        {
          id: "",
          order: 0,
          name: "DEFAULT",
          text: "",
          media,
          tags: [],
          socialId: "global",
        },
      ],
    },
  });
}

function renderTile(socialType: SocialType, media: MediaType[]) {
  setMedia(media);
  render(
    <RegistryContext.Provider value={appRegistry}>
      <MediaUploader
        orderId={0}
        socialId="global"
        socialType={socialType}
        variant="tile"
      />
    </RegistryContext.Provider>
  );
}

afterEach(() => {
  cleanup();
  useStore.getState().reset();
});

describe("MediaUploader tile", () => {
  it("keeps add controls after the first photo of a TikTok carousel", () => {
    renderTile("TIKTOK", [
      {
        id: "media_photo",
        mediaType: "IMAGE",
        bucketKey: "photo.jpg",
        url: "https://media.example.com/photo.jpg",
      },
    ]);

    expect(screen.getByRole("button", { name: ADD_MEDIA })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose existing media from library" })
    ).toBeTruthy();
  });

  it("hides add controls once the platform's media limit is reached", () => {
    // TikTok takes one video or a photo carousel, never both.
    renderTile("TIKTOK", [
      {
        id: "media_video",
        mediaType: "VIDEO",
        bucketKey: "video.mp4",
        url: "https://media.example.com/video.mp4",
      },
    ]);

    expect(screen.queryByRole("button", { name: ADD_MEDIA })).toBeNull();
  });
});

describe("video-first posts", () => {
  function renderPost(socialType: SocialType, mixed: boolean) {
    useStore.setState({
      selectedSocialProviders: [
        { socialType, socialId: "account", name: "Account" },
      ],
    });
    setMedia([
      {
        id: "clip",
        mediaType: "VIDEO",
        bucketKey: "clip.mp4",
        url: "https://media.example.com/clip.mp4",
      },
      ...(mixed
        ? [
            {
              id: "photo",
              mediaType: "IMAGE" as const,
              bucketKey: "photo.jpg",
              url: "https://media.example.com/photo.jpg",
            },
          ]
        : []),
    ]);
    render(
      <RegistryContext.Provider value={appRegistry}>
        <ContentModule socialId="global" socialType="DEFAULT" />
      </RegistryContext.Provider>
    );
  }
  it("keeps Reel thumbnail controls while allowing another attachment", () => {
    renderPost("INSTAGRAM", false);
    expect(screen.getByRole("button", { name: "Thumbnail" })).toBeTruthy();
    expect(screen.getByRole("button", { name: ADD_MEDIA })).toBeTruthy();
  });
  it("allows adding a second attachment to a Threads video", () => {
    renderPost("THREADS", false);
    expect(screen.getByRole("button", { name: ADD_MEDIA })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove media" })).toBeTruthy();
  });
  it.each([
    "THREADS",
    "INSTAGRAM",
  ] as const)("shows every attachment and add controls on %s", (socialType) => {
    renderPost(socialType, true);
    expect(
      screen.getAllByRole("button", { name: "Remove media" })
    ).toHaveLength(2);
    expect(screen.getByRole("button", { name: ADD_MEDIA })).toBeTruthy();
  });
});
