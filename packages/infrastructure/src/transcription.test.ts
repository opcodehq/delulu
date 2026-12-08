import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  resolve: vi.fn(),
  download: vi.fn(),
  transcribe: vi.fn(),
  identity: vi.fn(),
  cache: vi.fn(),
  usage: vi.fn(),
  create: vi.fn(),
}));

vi.mock("@clerk/backend", () => ({ verifyToken: mocks.verifyToken }));
vi.mock("./instagram-resolver", () => ({
  resolveInstagramMedia: mocks.resolve,
}));
vi.mock("./transcription-media", async (original) => ({
  ...(await original<typeof import("./transcription-media")>()),
  downloadTranscriptionMedia: mocks.download,
}));
vi.mock("groq-sdk", () => ({
  default: class {
    audio = { transcriptions: { create: mocks.transcribe } };
  },
}));
vi.mock("sst", () => ({
  Resource: {
    CLERK_SECRET_KEY: { value: "test" },
    GROQ_API_KEY: { value: "test" },
  },
}));
vi.mock("./transcription-database", () => ({
  getTranscriptionDatabaseUrl: () => "postgres://unused",
}));
vi.mock("@effect/sql-pg", () => ({ PgClient: { layer: () => ({}) } }));
vi.mock("@delulu/db/postgres-types", () => ({ makePostgresTypes: () => ({}) }));
vi.mock("effect", () => ({
  String: { camelToSnake: vi.fn(), snakeToCamel: vi.fn() },
  Redacted: { make: (value: unknown) => value },
  Layer: {
    mergeAll: () => ({ pipe: () => ({}) }),
    provideMerge: () => ({}),
    orDie: () => ({}),
  },
  ManagedRuntime: {
    make: () => ({ runPromise: (value: unknown) => Promise.resolve(value) }),
  },
}));
vi.mock("@delulu/payments/product-ids", () => ({
  SORTED_LIMITS: { PAID_TRANSCRIPTION_HARD_LIMIT: 1000 },
}));
vi.mock("@delulu/services", () => ({
  IdentityService: {
    layer: {},
    use: (callback: (service: unknown) => unknown) =>
      callback({ resolve: mocks.identity }),
  },
  TranscriptionService: {
    layer: {},
    use: (callback: (service: unknown) => unknown) =>
      callback({
        getByReelId: mocks.cache,
        usage: mocks.usage,
        createAndIncrement: mocks.create,
      }),
  },
}));

import { handler } from "./transcription";
import { TranscriptionMediaError } from "./transcription-media";

function event(body: unknown, token = "Bearer session") {
  return {
    requestContext: { http: { method: "POST" } },
    headers: { authorization: token },
    body: JSON.stringify(body),
  };
}

describe("link transcription acceptance", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.verifyToken.mockResolvedValue({ sub: "user-1" });
    mocks.usage.mockResolvedValue({ used: 0, limit: 5, isSortedActive: false });
    mocks.create.mockResolvedValue({ record: { id: "record-1" } });
    mocks.resolve.mockResolvedValue("https://video.cdninstagram.com/clip.mp4");
    mocks.download.mockResolvedValue(new File(["video"], "reel.mp4"));
    mocks.transcribe.mockResolvedValue({
      text: "Spoken words",
      language: "english",
      duration: 10,
    });
  });

  it("transcribes a pasted link and stores it under the authenticated user", async () => {
    const response = await handler(
      event({ url: "https://instagram.com/reel/abc/?igsh=tracking" })
    );
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({
      text: "Spoken words",
      cached: false,
    });
    expect(mocks.resolve).toHaveBeenCalledWith(
      "https://www.instagram.com/reel/abc/"
    );
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        externalUserId: "user-1",
        reelId: "abc",
        text: "Spoken words",
      })
    );
  });

  it("keeps the extension's direct-media path working without resolving again", async () => {
    const response = await handler(
      event({
        reelUrl: "https://www.instagram.com/reel/abc/",
        reelId: "abc",
        videoUrl: "https://video.cdninstagram.com/clip.mp4",
      })
    );
    expect(response.statusCode).toBe(200);
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.download).toHaveBeenCalledOnce();
  });

  it("returns cached text without invoking the resolver or provider", async () => {
    mocks.cache.mockResolvedValue({ text: "Cached words", isOwnCache: true });
    const response = await handler(
      event({ url: "https://instagram.com/reel/abc/" })
    );
    expect(JSON.parse(response.body)).toMatchObject({
      text: "Cached words",
      cached: true,
    });
    expect(mocks.resolve).not.toHaveBeenCalled();
    expect(mocks.transcribe).not.toHaveBeenCalled();
  });

  it("rejects unauthorized users before any downloads", async () => {
    mocks.verifyToken.mockRejectedValue(new Error("expired"));
    expect(
      (await handler(event({ url: "https://instagram.com/reel/abc/" })))
        .statusCode
    ).toBe(401);
    expect(mocks.cache).not.toHaveBeenCalled();
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it("checks quotas before resolving a link", async () => {
    mocks.usage.mockResolvedValue({ used: 5, limit: 5, isSortedActive: false });
    expect(
      (await handler(event({ url: "https://instagram.com/reel/abc/" })))
        .statusCode
    ).toBe(402);
    expect(mocks.resolve).not.toHaveBeenCalled();
  });

  it("returns malformed input as 400, including base64 bodies", async () => {
    expect((await handler(event(null))).statusCode).toBe(400);
    const input = event({});
    input.body = "{";
    expect((await handler(input)).statusCode).toBe(400);
    const encoded = {
      ...event({}),
      isBase64Encoded: true,
      body: Buffer.from(
        JSON.stringify({ url: "https://instagram.com/reel/abc/" })
      ).toString("base64"),
    };
    expect((await handler(encoded)).statusCode).toBe(200);
  });

  it("reports blocked access without charging or transcribing", async () => {
    mocks.resolve.mockRejectedValue(
      new TranscriptionMediaError(422, "Instagram requires login")
    );
    expect(
      (await handler(event({ url: "https://instagram.com/reel/abc/" })))
        .statusCode
    ).toBe(422);
    expect(mocks.transcribe).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
