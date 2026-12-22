import { config } from "../config.js";
import { waitForDatabase } from "./reset.js";
import { runMigrations } from "./migrations.js";

/**
 * Confirma a disponibilidade do PostgreSQL e aplica migrações pendentes.
 * Nunca cria, recria ou limpa schemas com dados existentes.
 */
export async function ensureDatabaseReady() {
  if (config.env === "test") return;
  await waitForDatabase(config.databaseUrl, 10);
  if (config.autoMigrations) await runMigrations(config.databaseUrl);
}
