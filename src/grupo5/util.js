import { HttpError } from "../lib/httpError.js";
import { formatZod } from "../middleware/validate.js";
import { query } from "./db.js";

// Converte erros do PostgreSQL em respostas HTTP com a mensagem das regras do banco.
export function pgToHttp(error) {
  if (error instanceof HttpError) return error;
  const code = error?.code;
  if (code === "P0001") return new HttpError(422, error.message);
  if (code === "23505") return new HttpError(409, "Registro duplicado.");
  if (code === "23503") return new HttpError(422, "Referência inexistente ou em uso.");
  if (["23514", "23502", "22P02", "22007", "22008", "22003", "22023"].includes(code)) {
    return new HttpError(422, code === "23514" ? "Dados fora das regras do cadastro." : "Dados inválidos.");
  }
  if (code === "42501") return new HttpError(500, "O usuário do banco não tem permissão sobre os objetos do grupo5 (GRANT EXECUTE).");
  return error;
}

export function h(fn) {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch((error) => next(pgToHttp(error)));
  };
}

export function parse(schema, source, req) {
  const parsed = schema.safeParse(req[source]);
  if (!parsed.success) throw new HttpError(422, "Dados inválidos", formatZod(parsed.error));
  return parsed.data;
}

export function idParam(req, name = "id") {
  const value = Number(req.params[name]);
  if (!Number.isSafeInteger(value) || value <= 0) throw new HttpError(422, "Identificador inválido.");
  return value;
}

// O login da API usa public.users (UUID); o modelo do grupo5 usa grupo1.usuarios (bigint).
// A ligação é o e-mail. Sem cadastro no modelo integrado, não há como aplicar as permissões do banco.
export async function usuarioG1(req) {
  if (req.usuarioG1) return req.usuarioG1;
  const email = String(req.user?.email ?? "").toLowerCase();
  const { rows } = await query(
    `SELECT u.id, pe.nome FROM grupo1.usuarios u JOIN grupo1.pessoas pe ON pe.id = u.pessoa_id
      WHERE lower(u.email) = $1 AND u.status = 'ATIVO'`,
    [email],
  );
  if (!rows[0]) throw new HttpError(403, "Usuário sem cadastro ativo no modelo integrado (grupo1.usuarios).");
  req.usuarioG1 = rows[0];
  return rows[0];
}

export function exigir(req, ...codes) {
  if (!codes.some((code) => req.user?.permissions?.includes(code))) {
    throw new HttpError(403, "Você não tem autorização para esta ação.");
  }
}

const csvCell = (value) => {
  if (value == null) return "";
  const text = value instanceof Date ? value.toISOString() : typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[";\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export function toCsv(rows) {
  if (!rows.length) return "\ufeff";
  const columns = Object.keys(rows[0]);
  const lines = [columns.join(";"), ...rows.map((row) => columns.map((column) => csvCell(row[column])).join(";"))];
  return `\ufeff${lines.join("\r\n")}\r\n`;
}

export function enviarCsv(res, nome, rows) {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${nome}.csv"`);
  res.send(toCsv(rows));
}

// Intervalo de datas (AAAA-MM-DD, fim inclusivo) no fuso institucional, como timestamptz [inicio, fim).
export const INI = (n) => `(${n}::date)::timestamp AT TIME ZONE grupo5.fuso()`;
export const FIM = (n) => `((${n}::date) + 1)::timestamp AT TIME ZONE grupo5.fuso()`;
