-- Run in a fresh session with the migration runner's search path.
-- Export only the result sets. No customer records or credentials are needed.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

SELECT n.nspname AS journal_schema, j.migration_id, j.name
FROM effect_sql_migrations AS j
JOIN pg_catalog.pg_class AS c ON c.oid = j.tableoid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
ORDER BY j.migration_id;

-- Include all visible application relations so an unfamiliar migration
-- name or an unexpected table can be investigated without guessing its ID.
SELECT n.nspname AS schema_name, c.relname AS relation_name, c.relkind,
       a.attname AS column_name, pg_catalog.format_type(a.atttypid, a.atttypmod) AS data_type,
       a.attnotnull AS required
FROM pg_catalog.pg_class AS c
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
WHERE n.nspname = ANY(current_schemas(false))
  AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
  AND c.relkind IN ('r', 'p', 'v', 'm')
  AND a.attnum > 0 AND NOT a.attisdropped
ORDER BY n.nspname, c.relname, a.attnum;

SELECT n.nspname AS schema_name, c.relname AS table_name, k.conname,
       k.convalidated, pg_catalog.pg_get_constraintdef(k.oid) AS definition
FROM pg_catalog.pg_constraint AS k
JOIN pg_catalog.pg_class AS c ON c.oid = k.conrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = ANY(current_schemas(false))
  AND (c.relname, k.conname) IN (
    ('channel_connections', 'channel_connections_provider_check'),
    ('message_deliveries', 'message_deliveries_recipient_check')
  )
ORDER BY n.nspname, c.relname, k.conname;

ROLLBACK;
