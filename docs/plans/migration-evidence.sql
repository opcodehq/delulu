-- Run in a fresh session with the migration runner's search path.
-- Export only the result sets. No customer records or credentials are needed.
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
-- Fail if a policy would hide any part of the journal from this role.
SET LOCAL row_security = off;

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
  AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
ORDER BY n.nspname, c.relname, k.conname;

-- Partial unique indexes enforce channel delivery invariants independently
-- of table constraints. Include predicates and incomplete index builds.
SELECT n.nspname AS schema_name, c.relname AS table_name, idx.relname AS index_name,
       i.indisvalid, i.indisready, pg_catalog.pg_get_indexdef(i.indexrelid) AS definition
FROM pg_catalog.pg_index AS i
JOIN pg_catalog.pg_class AS c ON c.oid = i.indrelid
JOIN pg_catalog.pg_class AS idx ON idx.oid = i.indexrelid
JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
WHERE n.nspname = ANY(current_schemas(false))
  AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
ORDER BY n.nspname, c.relname, idx.relname;

ROLLBACK;
