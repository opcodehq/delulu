import { verifyToken } from "@clerk/backend";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { SORTED_LIMITS } from "@delulu/payments/product-ids";
import { IdentityService, TranscriptionService } from "@delulu/services";
import { PgClient } from "@effect/sql-pg";
import {
  String as EffectString,
  Layer,
  ManagedRuntime,
  Redacted,
} from "effect";
import Groq from "groq-sdk";
import { Resource } from "sst";
import { resolveInstagramMedia } from "./instagram-resolver";
import { getTranscriptionDatabaseUrl } from "./transcription-database";
import {
  downloadTranscriptionMedia,
  TranscriptionMediaError,
} from "./transcription-media";
import {
  parseTranscriptionRequest,
  TranscriptionInputError,
} from "./transcription-request";

const Pg = PgClient.layer({
  types: makePostgresTypes(),
  url: Redacted.make(getTranscriptionDatabaseUrl()),
  maxConnections: 3,
  transformQueryNames: EffectString.camelToSnake,
  transformResultNames: EffectString.snakeToCamel,
  transformJson: true,
});
const TranscriptionRuntime = ManagedRuntime.make(
  Layer.mergeAll(IdentityService.layer, TranscriptionService.layer).pipe(
    Layer.provideMerge(Pg),
    Layer.orDie
  )
);

// ============================================================================
// Types
// ============================================================================

interface LambdaEvent {
  requestContext: { http: { method: string } };
  headers: Record<string, string>;
  body?: string;
  isBase64Encoded?: boolean;
}

// ============================================================================
// Response helper (CORS handled by SST Function URL config)
// ============================================================================

const RESPONSE_HEADERS = {
  "Content-Type": "application/json",
};

function jsonResponse(statusCode: number, body: Record<string, unknown>) {
  return {
    statusCode,
    headers: RESPONSE_HEADERS,
    body: JSON.stringify(body),
  };
}

// ============================================================================
// Handler
// ============================================================================

export async function handler(event: LambdaEvent) {
  const method = event.requestContext.http.method;

  if (method !== "POST") {
    return jsonResponse(405, { error: "Method not allowed" });
  }

  try {
    // 1. Extract and verify JWT
    const authHeader =
      event.headers.authorization || event.headers.Authorization;
    if (!authHeader?.startsWith("Bearer ")) {
      return jsonResponse(401, {
        error: "Missing or invalid Authorization header",
      });
    }

    const token = authHeader.slice(7);
    let clerkUserId: string;

    try {
      const payload = await verifyToken(token, {
        secretKey: Resource.CLERK_SECRET_KEY.value,
      });
      clerkUserId = payload.sub;
    } catch {
      return jsonResponse(401, { error: "Invalid or expired token" });
    }

    await TranscriptionRuntime.runPromise(
      IdentityService.use((service) => service.resolve({ sub: clerkUserId }))
    );

    // 2. Parse request body
    let body: ReturnType<typeof parseTranscriptionRequest>;
    try {
      const raw = event.isBase64Encoded
        ? Buffer.from(event.body || "", "base64").toString("utf8")
        : event.body || "{}";
      body = parseTranscriptionRequest(JSON.parse(raw));
    } catch (error) {
      return jsonResponse(400, {
        error:
          error instanceof TranscriptionInputError
            ? error.message
            : "Invalid JSON body",
      });
    }

    // 4. Check for cached transcription
    const cached = await TranscriptionRuntime.runPromise(
      TranscriptionService.use((service) =>
        service.getByReelId({
          externalUserId: clerkUserId,
          reelId: body.reelId,
        })
      )
    );

    if (cached) {
      // Cross-user cache hit: create a record for this user and count against their quota
      if (!cached.isOwnCache) {
        const claimed = await TranscriptionRuntime.runPromise(
          TranscriptionService.use((service) =>
            service.createAndIncrement({
              externalUserId: clerkUserId,
              reelId: body.reelId,
              reelUrl: body.reelUrl,
              text: cached.text,
              altText: cached.altText,
              language: cached.language ?? "unknown",
              durationSeconds: cached.durationSeconds ?? 0,
            })
          )
        );
        if (!claimed.record) {
          return jsonResponse(402, {
            error: claimed.usage.isSortedActive
              ? "hard_limit_reached"
              : "quota_exceeded",
            used: claimed.usage.used,
            limit: claimed.usage.isSortedActive
              ? SORTED_LIMITS.PAID_TRANSCRIPTION_HARD_LIMIT
              : claimed.usage.limit,
          });
        }
      }
      return jsonResponse(200, {
        text: cached.text,
        altText: cached.altText,
        language: cached.language,
        durationSeconds: cached.durationSeconds,
        cached: true,
      });
    }

    // 5. Check quota
    const usage = await TranscriptionRuntime.runPromise(
      TranscriptionService.use((service) => service.usage(clerkUserId))
    );

    if (usage.used >= usage.limit && !usage.isSortedActive) {
      return jsonResponse(402, {
        error: "quota_exceeded",
        message: "Free transcription limit reached. Upgrade to continue.",
        used: usage.used,
        limit: usage.limit,
      });
    }

    // 5b. Hard limit for paid users (safety cap)
    if (
      usage.isSortedActive &&
      usage.used >= SORTED_LIMITS.PAID_TRANSCRIPTION_HARD_LIMIT
    ) {
      return jsonResponse(402, {
        error: "hard_limit_reached",
        message:
          "Monthly transcription limit (1,000) reached. Contact support@delulu.social for higher limits.",
        used: usage.used,
        limit: SORTED_LIMITS.PAID_TRANSCRIPTION_HARD_LIMIT,
      });
    }

    // Resolve only after authentication, cache lookup and quota checks.
    const videoUrl =
      body.videoUrl ?? (await resolveInstagramMedia(body.reelUrl));
    const videoFile = await downloadTranscriptionMedia(videoUrl);
    const groq = new Groq({ apiKey: Resource.GROQ_API_KEY.value });

    console.log("[Transcription] Calling Groq Whisper API...");
    const whisperResponse = await groq.audio.transcriptions.create(
      {
        model: "whisper-large-v3",
        file: videoFile,
        response_format: "verbose_json",
      },
      { timeout: 60_000, maxRetries: 0 }
    );

    const text = whisperResponse.text;
    const language =
      (whisperResponse as { language?: string }).language ?? "unknown";
    const durationSeconds =
      (whisperResponse as { duration?: number }).duration ?? 0;

    console.log(
      `[Transcription] Whisper returned: ${text.length} chars, language=${language}, duration=${durationSeconds}s`
    );

    // 7b. If Hindi, transliterate Devanagari → Roman script via Groq LLM
    let altText: string | undefined;
    if (language.toLowerCase() === "hindi") {
      try {
        console.log(
          "[Transcription] Hindi detected — transliterating to Roman script..."
        );
        const transliteration = await groq.chat.completions.create(
          {
            model: "llama-3.3-70b-versatile",
            messages: [
              {
                role: "system",
                content:
                  "You are a transliterator. Convert Hindi (Devanagari script) text to Roman/Latin script (Hinglish). Keep any English words as-is. Only output the transliterated text, nothing else.",
              },
              { role: "user", content: text },
            ],
            temperature: 0,
            max_tokens: 2048,
          },
          { timeout: 15_000, maxRetries: 0 }
        );
        altText = transliteration.choices[0]?.message?.content?.trim();
        console.log(
          `[Transcription] Transliteration: ${altText?.length ?? 0} chars`
        );
      } catch (e) {
        console.error("[Transcription] Transliteration failed (non-fatal):", e);
      }
    }

    // 8. Store transcription in Postgres
    const claimed = await TranscriptionRuntime.runPromise(
      TranscriptionService.use((service) =>
        service.createAndIncrement({
          externalUserId: clerkUserId,
          reelId: body.reelId,
          reelUrl: body.reelUrl,
          text,
          altText,
          language,
          durationSeconds,
        })
      )
    );
    if (!claimed.record) {
      return jsonResponse(402, {
        error: claimed.usage.isSortedActive
          ? "hard_limit_reached"
          : "quota_exceeded",
        used: claimed.usage.used,
        limit: claimed.usage.isSortedActive
          ? SORTED_LIMITS.PAID_TRANSCRIPTION_HARD_LIMIT
          : claimed.usage.limit,
      });
    }

    // 10. Log to Dodo Payments metering (fire-and-forget)
    if (usage.isSortedActive && usage.dodoCustomerId) {
      try {
        const isProduction = process.env.ENVIRONMENT === "production";
        const dodoBaseUrl = isProduction
          ? "https://api.dodopayments.com"
          : "https://test.dodopayments.com";
        await fetch(`${dodoBaseUrl}/events/ingest`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${Resource.DODO_PAYMENTS_API_KEY.value}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            events: [
              {
                event_id: `transcription_${body.reelId}_${Date.now()}`,
                customer_id: usage.dodoCustomerId,
                event_name: "transcription.usage",
                timestamp: new Date().toISOString(),
                metadata: {
                  duration_seconds: durationSeconds,
                  reel_id: body.reelId,
                },
              },
            ],
          }),
        });
      } catch (e) {
        console.error("[Transcription] Failed to log to Dodo metering:", e);
      }
    }

    // 11. Return result
    return jsonResponse(200, {
      text,
      altText,
      language,
      durationSeconds,
      cached: false,
    });
  } catch (error) {
    if (error instanceof TranscriptionMediaError) {
      return jsonResponse(error.statusCode, { error: error.message });
    }
    if (
      error instanceof Error &&
      ["TimeoutError", "AbortError"].includes(error.name)
    ) {
      return jsonResponse(504, {
        error: "Transcription timed out. Try again later",
      });
    }
    // Avoid logging provider errors containing signed media URLs or request bodies.
    console.error(
      "[Transcription] Unexpected error:",
      error instanceof Error ? error.name : "unknown"
    );
    return jsonResponse(500, { error: "Internal server error" });
  }
}
