import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";

// Central registry for forward-only schema changes; shared by every API module.
const migrations = [
  {
    name: "grupo5_eventos",
    path: fileURLToPath(new URL("../../sql/grupo5_eventos.sql", import.meta.url)),
  },
  {
    name: "grupo5_relatorios",
    path: fileURLToPath(new URL("../../sql/grupo5_relatorios.sql", import.meta.url)),
  },
];

function withoutTransactionBoundaries(sql, name) {
  const begin = /^[\t ]*BEGIN[\t ]*;[\t ]*$/gim;
  const commit = /^[\t ]*COMMIT[\t ]*;[\t ]*$/gim;
  if ([...sql.matchAll(begin)].length !== 1 || [...sql.matchAll(commit)].length !== 1) {
    throw new Error(`Migração ${name} deve conter exatamente um BEGIN e um COMMIT externos.`);
  }
  return sql
    .replace(/^[\t ]*BEGIN[\t ]*;[\t ]*\r?\n/im, "")
    .replace(/^[\t ]*COMMIT[\t ]*;[\t ]*$/im, "");
}

export async function runMigrations(connectionString) {
  const scripts = await Promise.all(migrations.map(async (migration) => {
    const sql = await readFile(migration.path, "utf8");
    return {
      name: migration.name,
      sql: withoutTransactionBoundaries(sql, migration.name),
      checksum: createHash("sha256").update(sql).digest("hex"),
    };
  }));
  const client = new pg.Client({ connectionString });
  await client.connect();
  let transactionOpen = false;

  try {
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("SELECT pg_advisory_xact_lock(hashtext('sislar:database:schema-migrations:v1'))");
    await client.query(`
      CREATE TABLE IF NOT EXISTS public.sislar_schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    for (const migration of scripts) {
      const { rows } = await client.query(
        "SELECT checksum FROM public.sislar_schema_migrations WHERE name = $1",
        [migration.name],
      );
      if (rows[0]?.checksum === migration.checksum) continue;

      await client.query(migration.sql);
      await client.query(
        `INSERT INTO public.sislar_schema_migrations (name, checksum)
         VALUES ($1, $2)
         ON CONFLICT (name) DO UPDATE
         SET checksum = EXCLUDED.checksum, applied_at = now()`,
        [migration.name, migration.checksum],
      );
      console.log(`Migração de banco aplicada: ${migration.name}.`);
    }
    await client.query("COMMIT");
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], "Falha ao aplicar e reverter migrações do banco.");
      }
    }
    throw error;
  } finally {
    await client.end();
  }
}
