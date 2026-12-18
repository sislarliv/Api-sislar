import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { config } from "../config.js";

const schemaPath = fileURLToPath(new URL("../../sql/schema.sql", import.meta.url));
const grupo2Path = fileURLToPath(new URL("../../sql/grupo2.sql", import.meta.url));
const migrationPath = fileURLToPath(new URL("../../sql/migracao.sql", import.meta.url));
const grupo3Path = fileURLToPath(new URL("../../sql/grupo3.sql", import.meta.url));

export function databaseName(connectionString = config.databaseUrl) {
  const name = new URL(connectionString).pathname.replace(/^\//, "");
  if (!/^[a-z0-9_]+$/.test(name)) {
    throw new Error("Nome de banco inválido.");
  }
  return name;
}

export async function waitForDatabase(connectionString = config.databaseUrl, attempts = 30) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const client = new pg.Client({ connectionString });
    try {
      await client.connect();
      await client.query("SELECT 1");
      await client.end();
      return;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
  const url = new URL(connectionString);
  const target = `${url.hostname}${url.port ? `:${url.port}` : ""}/${url.pathname.replace(/^\/+/, "")}`;
  throw new Error(`PostgreSQL indisponível em ${target}. ${lastError?.message || ""}`.trim());
}

export async function ensureDatabase(connectionString = config.databaseUrl) {
  const name = databaseName(connectionString);
  const adminUrl = new URL(connectionString);
  adminUrl.pathname = "/postgres";
  const client = new pg.Client({ connectionString: adminUrl.toString() });
  await client.connect();
  const exists = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
  if (!exists.rowCount) {
    await client.query(`CREATE DATABASE ${name}`);
  }
  await client.end();
}

export async function resetDatabase(connectionString = config.databaseUrl) {
  const name = databaseName(connectionString);
  if (config.env === "test" && name !== "sislar_test") {
    throw new Error("Os testes só recriam o banco sislar_test.");
  }
  if (config.env !== "test" && name === "sislar_test") {
    throw new Error("db:setup não altera sislar_test.");
  }
  const client = new pg.Client({ connectionString });
  await client.connect();
  await client.query("DROP SCHEMA IF EXISTS grupo3 CASCADE");
  await client.query("DROP SCHEMA IF EXISTS grupo2 CASCADE");
  await client.query("DROP SCHEMA IF EXISTS public CASCADE");
  await client.query("CREATE SCHEMA public");
  const schema = await readFile(schemaPath, "utf8");
  const grupo2 = await readFile(grupo2Path, "utf8");
  const migration = await readFile(migrationPath, "utf8");
  const grupo3 = await readFile(grupo3Path, "utf8");
  await client.query(schema);
  await client.query(grupo2);
  await client.query(migration);
  await client.query(grupo3);
  await client.end();
}
