import { Effect } from "effect";
import { SqlClient } from "effect/sql";

const dollarQuote = (value: string, label: string): string => {
  let index = 0;
  let delimiter = `$delulu_${label}_${index}$`;
  while (value.includes(delimiter)) {
    index += 1;
    delimiter = `$delulu_${label}_${index}$`;
  }
  return `${delimiter}${value}${delimiter}`;
};

/** Executes a trusted migration script on the caller's transaction connection. */
export const executeSqlScript = Effect.fn("executeSqlScript")(function* (
  script: string
) {
  if (script.trim().length === 0) {
    return;
  }
  const sql = yield* SqlClient.SqlClient;
  // The wire protocol accepts one statement. PostgreSQL parses the complete
  // script inside EXECUTE, retaining quoted function bodies and DO blocks.
  const body = `BEGIN EXECUTE ${dollarQuote(script, "sql")}; END`;
  yield* sql.unsafe(`DO ${dollarQuote(body, "block")}`);
});
