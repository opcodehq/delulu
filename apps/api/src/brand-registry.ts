import { Effect, Schema } from "effect";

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
