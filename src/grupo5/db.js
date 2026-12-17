// Acesso ao banco do Grupo 5 (schema grupo5 + tabelas public.users e public.patients da API).
// Usa o driver pg direto: os objetos do grupo5 (views, funções) não existem no modelo Prisma.
import pg from "pg";
import { config } from "../config.js";

// bigint/numeric chegam como número; date chega como "AAAA-MM-DD" (sem deslocar fuso).
const types = {
  getTypeParser(oid, format) {
    if (oid === 20 || oid === 1700) return (value) => Number(value);
    if (oid === 1082) return (value) => value;
    return pg.types.getTypeParser(oid, format);
  },
};

let pool = null;

export function createPool(connectionString = config.databaseUrl) {
  return new pg.Pool({ connectionString, max: 5, types });
}

export function getPool() {
  if (!pool) pool = createPool();
  return pool;
}

export function setPool(custom) {
  pool = custom;
}

export async function closePool() {
  if (pool) await pool.end();
  pool = null;
}

export async function query(text, params = [], client = null) {
  return (client ?? getPool()).query(text, params);
}

// Transação com usuário e motivo de auditoria (app.usuario_id / app.motivo).
export async function tx(usuarioId, fn, motivo = "") {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.usuario_id', $1, true), set_config('app.motivo', $2, true)", [String(usuarioId ?? ""), motivo]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
