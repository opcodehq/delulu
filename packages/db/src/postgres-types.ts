import { PgTypes } from "@effect/sql-pg";
import { Result } from "effect";

const TSVECTOR_OID = 3614;

/** Retains database-owned search vectors as opaque binary values. */
export const makePostgresTypes = (): PgTypes.Registry => {
  const types = PgTypes.makeRegistry();
  // Generated search_text columns occur in SELECT/RETURNING *, but domain
  // models omit them. Keep their bytes without interpreting them as UTF-8.
  types.register<Uint8Array>(TSVECTOR_OID, {
    encode: (value) => PgTypes.encode(value, PgTypes.OID.bytea),
    decode: (bytes) => Result.succeed(bytes.slice()),
  });
  return types;
};
