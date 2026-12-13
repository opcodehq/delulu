import { Effect, Schema } from "effect";
import type { DomainRegistry } from "./brand-domains";
import { sha256Hex } from "./crypto";

const domainBindings = Schema.fromJsonString(
  Schema.Struct({
    zoneId: Schema.String,
    reservedRoots: Schema.Array(Schema.String),
    target: Schema.String,
    hostnameIds: Schema.Record(Schema.String, Schema.String),
  })
);

export const domainRegistry = (bindings: string) =>
  Schema.decodeUnknownEffect(domainBindings)(bindings).pipe(
    Effect.mapError(() => new Error("Invalid brand domain configuration")),
    Effect.map((config) => ({
      ...config,
      hostnameIds: new Map(Object.entries(config.hostnameIds)),
    }))
  );

export const domainSnapshot = (
  registry: DomainRegistry,
  hostname: string,
  claimId: string,
  brand: { id: string; publicSlug: string; revision: number }
) =>
  sha256Hex(
    JSON.stringify([
      registry.zoneId,
      registry.target,
      registry.hostnameIds.get(hostname),
      hostname,
      claimId,
      brand.id,
      brand.publicSlug,
      brand.revision,
    ])
  );
