import { pathToFileURL } from "node:url";
import { makePostgresTypes } from "@delulu/db/postgres-types";
import { PgClient } from "@effect/sql-pg";
import { Effect, String as EffectString, Redacted } from "effect";
import type { SqlClient } from "effect/sql";
import { isSqlError } from "effect/sql/SqlError";
import {
  launchRecoveryCampaign,
  RECOVERY_CAMPAIGN,
  recoveryCampaignEmailApproval,
  recoveryCampaignPreview,
} from "./campaign";

type RecoveryCampaignCommand =
  | { readonly mode: "help" }
  | { readonly mode: "preview" }
  | {
      readonly mode: "execute";
      readonly confirmation: string;
      readonly emailApproval: string;
    };

const parseRecoveryCampaignCommand = (
  args: readonly string[]
): RecoveryCampaignCommand => {
  if (args.includes("--help") || args.includes("-h")) {
    return { mode: "help" };
  }
  const execute = args.includes("--execute");
  const confirmation = args
    .find((arg) => arg.startsWith("--confirm="))
    ?.slice("--confirm=".length);
  const emailApproval = args
    .find((arg) => arg.startsWith("--approve-email="))
    ?.slice("--approve-email=".length);
  if (!execute) {
    if (confirmation || emailApproval) {
      throw new Error(
        "--confirm and --approve-email can only be used together with --execute"
      );
    }
    return { mode: "preview" };
  }
  if (confirmation !== RECOVERY_CAMPAIGN.id) {
    throw new Error(`Execution requires --confirm=${RECOVERY_CAMPAIGN.id}`);
  }
  if (!emailApproval) {
    throw new Error(
      "Execution requires --approve-email=<approval from the latest preview>"
    );
  }
  return { mode: "execute", confirmation, emailApproval };
};

const validateRecoveryCampaignDatabaseUrl = (rawUrl: string): URL => {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("PRODUCTION_DATABASE_URL is not a valid URL");
  }
  if (!(parsed.protocol === "postgres:" || parsed.protocol === "postgresql:")) {
    throw new Error("PRODUCTION_DATABASE_URL must use PostgreSQL");
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "0.0.0.0" ||
    host.endsWith(".local")
  ) {
    throw new Error("The recovery campaign cannot target a local database");
  }
  if (parsed.pathname === "/" || parsed.pathname.length < 2) {
    throw new Error("PRODUCTION_DATABASE_URL must name a database");
  }
  const sslMode = parsed.searchParams.get("sslmode");
  if (sslMode && !["require", "verify-ca", "verify-full"].includes(sslMode)) {
    throw new Error(
      "PRODUCTION_DATABASE_URL must use sslmode=require, verify-ca, or verify-full"
    );
  }
  return parsed;
};

const validateBookingUrl = (rawUrl: string): string => {
  const confirmedBookingUrl = "https://cal.com/swaraj";
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("RECOVERY_CAMPAIGN_BOOKING_URL is not a valid URL");
  }
  if (parsed.toString() !== confirmedBookingUrl) {
    throw new Error(
      `RECOVERY_CAMPAIGN_BOOKING_URL must be exactly ${confirmedBookingUrl}`
    );
  }
  return confirmedBookingUrl;
};

const run = async () => {
  const command = parseRecoveryCampaignCommand(process.argv.slice(2));
  if (command.mode === "help") {
    console.log(`Email migration recovery campaign

Preview:
  PRODUCTION_DATABASE_URL='postgres://...?sslmode=require' \\
  RECOVERY_CAMPAIGN_BOOKING_URL='https://cal.com/swaraj' \\
  pnpm campaign:recovery

Execute:
  PRODUCTION_DATABASE_URL='postgres://...?sslmode=require' \\
  DODO_PAYMENTS_API_KEY=... \\
  DODO_PAYMENTS_ENVIRONMENT=live_mode \\
  RECOVERY_CAMPAIGN_BOOKING_URL='https://cal.com/swaraj' \\
  pnpm campaign:recovery -- --execute --confirm=${RECOVERY_CAMPAIGN.id} \\
    --approve-email=<approval from preview>`);
    return;
  }
  const rawDatabaseUrl = process.env.PRODUCTION_DATABASE_URL;
  if (!rawDatabaseUrl) {
    throw new Error(
      "PRODUCTION_DATABASE_URL is required. Run `pnpm campaign:recovery -- --help` for the exact command."
    );
  }
  const databaseUrl = validateRecoveryCampaignDatabaseUrl(rawDatabaseUrl);
  const databaseTarget = `${databaseUrl.hostname}:${databaseUrl.port || "5432"}`;
  databaseUrl.searchParams.delete("sslmode");
  databaseUrl.searchParams.delete("sslrootcert");
  databaseUrl.searchParams.delete("sslcert");
  databaseUrl.searchParams.delete("sslkey");
  const PostgresLive = PgClient.layer({
    types: makePostgresTypes(),
    url: Redacted.make(databaseUrl.toString()),
    connectTimeout: "5 seconds",
    ssl: {
      rejectUnauthorized: true,
      servername: databaseUrl.hostname,
    },
    transformQueryNames: EffectString.camelToSnake,
    transformResultNames: EffectString.snakeToCamel,
    transformJson: false,
  });
  const runWithDatabase = async <A, E>(
    effect: Effect.Effect<A, E, SqlClient.SqlClient>
  ) => {
    try {
      return await Effect.runPromise(effect.pipe(Effect.provide(PostgresLive)));
    } catch (error) {
      if (!isSqlError(error) || error.reason.operation !== "connect") {
        throw error;
      }
      const cause = error.reason.cause;
      const reason = cause instanceof Error ? cause.message : error.message;
      throw new Error(
        `Cannot connect to the production PostgreSQL database at ${databaseTarget}: ${reason}\n` +
          "Verify PRODUCTION_DATABASE_URL credentials and confirm your network or IP allowlist permits a direct database connection."
      );
    }
  };

  const rawBookingUrl = process.env.RECOVERY_CAMPAIGN_BOOKING_URL;
  if (!rawBookingUrl) {
    throw new Error("RECOVERY_CAMPAIGN_BOOKING_URL is required");
  }
  const bookingUrl = validateBookingUrl(rawBookingUrl);
  const emailApproval = await recoveryCampaignEmailApproval(bookingUrl);

  if (command.mode === "preview") {
    const preview = await runWithDatabase(recoveryCampaignPreview());
    console.log(
      JSON.stringify(
        { mode: command.mode, email: emailApproval, audience: preview },
        null,
        2
      )
    );
    return;
  }

  if (command.emailApproval !== emailApproval.approval) {
    throw new Error(
      "The email content or booking URL changed after approval. Run preview again and confirm the new --approve-email value."
    );
  }
  if (process.env.DODO_PAYMENTS_ENVIRONMENT !== "live_mode") {
    throw new Error(
      "DODO_PAYMENTS_ENVIRONMENT must be live_mode for execution"
    );
  }
  const apiKey = process.env.DODO_PAYMENTS_API_KEY;
  if (!apiKey) {
    throw new Error("DODO_PAYMENTS_API_KEY is required for execution");
  }
  const launch = await runWithDatabase(
    launchRecoveryCampaign({
      apiKey,
      bookingUrl,
      environment: "live_mode",
    })
  );
  console.log(JSON.stringify({ mode: command.mode, ...launch }, null, 2));
};

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  run().catch((error) => {
    console.error(
      error instanceof Error ? error.message : "Recovery campaign failed"
    );
    process.exitCode = 1;
  });
}
