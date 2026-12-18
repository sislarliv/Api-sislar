import pg from "pg";
import { config } from "../config.js";
import { disconnect } from "./prisma.js";
import { resetDatabase, waitForDatabase } from "./reset.js";
import { seed } from "./seed.js";
import { ensureGrupo5Schema } from "./ensureGrupo5.js";

/**
 * Prepara um banco novo e aplica as migrações do Grupo 5 em bancos existentes.
 * AUTO_SETUP=false desativa apenas a criação do schema base e a carga inicial.
 */
export async function ensureDatabaseReady() {
  if (config.env === "test") return;
  if (process.env.AUTO_SETUP === "false" && process.env.AUTO_MIGRATE_GRUPO5 === "false") return;
  await waitForDatabase(config.databaseUrl, 10);
  if (process.env.AUTO_SETUP !== "false") {
    const client = new pg.Client({ connectionString: config.databaseUrl });
    await client.connect();
    let empty = true;
    try {
      const { rows } = await client.query("SELECT to_regclass('public.users') IS NOT NULL AS has_users");
      if (rows[0]?.has_users) {
        const count = await client.query("SELECT count(*)::int AS n FROM public.users");
        empty = count.rows[0].n === 0;
      }
    } finally {
      await client.end();
    }
    if (empty) {
      console.log("Banco vazio: criando tabelas e dados iniciais (db:setup automático)...");
      await resetDatabase(config.databaseUrl);
      await seed();
      await disconnect();
      console.log("Banco sislar pronto.");
    }
  }

  if (process.env.AUTO_MIGRATE_GRUPO5 !== "false") {
    await ensureGrupo5Schema(config.databaseUrl);
  }
}
