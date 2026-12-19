import { Redacted, Schema } from "effect";
import { readBoundedJson } from "./bounded-json";

export interface DomainPolicy {
  readonly zoneId: string;
  readonly target: string;
  readonly reservedRoots: readonly string[];
}
export interface DomainCheck extends DomainPolicy {
  readonly hostnameId: string;
  readonly token: Redacted.Redacted<string>;
}
const nonAsciiHost = /[^a-zA-Z0-9.-]/;
const trailingDot = /\.$/;
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const suffix = /^[a-z]{2,63}$/;
function asciiName(value: string) {
  const parts = value.split(".");
  return (
    parts.length >= 2 &&
    value.length <= 253 &&
    parts.every((part) => label.test(part)) &&
    suffix.test(parts.at(-1)!)
  );
}

// Only direct CNAME subdomains are supported. Never parse a URL, port or
// forwarded host here. Leave space for the ownership record prefix.
export function brandHostname(value: string, policy: DomainPolicy) {
  const name = value.toLowerCase();
  const roots = policy.reservedRoots;
  if (
    value.length > 245 ||
    nonAsciiHost.test(value) ||
    !asciiName(name) ||
    name.split(".").length < 3 ||
    !asciiName(policy.target) ||
    !roots.length ||
    !roots.every(asciiName) ||
    [
      ...roots,
      policy.target,
      "localhost",
      "local",
      "internal",
      "invalid",
      "onion",
    ].some((root) => name === root || name.endsWith("." + root))
  ) {
    return null;
  }
  return name;
}

const dnsResult = Schema.Struct({
  Status: Schema.Int,
  TC: Schema.Boolean,
  Answer: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.String,
        type: Schema.Int,
        data: Schema.String,
      })
    )
  ),
});
const hostnameResult = Schema.Struct({
  success: Schema.Literal(true),
  result: Schema.Struct({
    id: Schema.String,
    hostname: Schema.String,
    status: Schema.String,
    ssl: Schema.optional(
      Schema.Struct({
        status: Schema.optional(Schema.String),
        wildcard: Schema.optional(Schema.Boolean),
      })
    ),
  }),
});
const canonical = (name: string) => name.toLowerCase().replace(trailingDot, "");
async function lookup(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal
) {
  const res = await fetch(url, {
    headers,
    redirect: "manual",
    signal,
    cache: "no-store",
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error("Lookup failed");
  }
  return readBoundedJson(res, 65_536);
}
async function record(
  name: string,
  type: "TXT" | "CNAME",
  signal: AbortSignal
) {
  const url = new URL("https://cloudflare-dns.com/dns-query");
  url.searchParams.set("name", name);
  url.searchParams.set("type", type);
  const result = Schema.decodeUnknownSync(dnsResult)(
    await lookup(url, { accept: "application/dns-json" }, signal)
  );
  if (result.TC || ![0, 3].includes(result.Status)) {
    throw new Error("Incomplete DNS response");
  }
  if (result.Status === 3) {
    return null;
  }
  const records = result.Answer?.filter(
    (item) =>
      canonical(item.name) === name && item.type === (type === "TXT" ? 16 : 5)
  );
  return records?.length === 1 ? records[0]!.data : null;
}

const zonePattern = /^[0-9a-f]{32}$/;
const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
export async function inspectDomain(
  config: DomainCheck,
  hostname: string,
  proof: string,
  signal?: AbortSignal
) {
  try {
    if (
      brandHostname(hostname, config) !== hostname ||
      !zonePattern.test(config.zoneId) ||
      !idPattern.test(config.hostnameId)
    ) {
      throw new Error("Invalid domain configuration");
    }
    const timeout = AbortSignal.timeout(8000);
    const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const url = new URL(
      "https://api.cloudflare.com/client/v4/zones/" +
        config.zoneId +
        "/custom_hostnames/" +
        config.hostnameId
    );
    const [txt, cname, details] = await Promise.all([
      record("_delulu." + hostname, "TXT", abort),
      record(hostname, "CNAME", abort),
      lookup(
        url,
        { authorization: "Bearer " + Redacted.value(config.token) },
        abort
      ),
    ]);
    const { result } = Schema.decodeUnknownSync(hostnameResult)(details);
    if (
      result.id !== config.hostnameId ||
      result.hostname !== hostname ||
      result.ssl?.wildcard
    ) {
      throw new Error("Wrong hostname");
    }
    return {
      ownership: txt === JSON.stringify(proof),
      routing: cname !== null && canonical(cname) === config.target,
      hostnameActive: result.status === "active",
      certificateActive: result.ssl?.status === "active",
    };
  } catch {
    throw new Error("Domain check unavailable");
  }
}
