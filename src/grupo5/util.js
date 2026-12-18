import { HttpError } from "../lib/httpError.js";
import { formatZod } from "../middleware/validate.js";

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
  if (code === "42501") return new HttpError(500, "O usuário do banco não tem permissão sobre os objetos do grupo5 (GRANT USAGE/EXECUTE).");
  // Banco sem o modelo integrado: schema, tabela, função ou coluna ausente (3F000, 42P01, 42883, 42703).
  // Sem este caso, o erro cai no 500 genérico e ninguém descobre que falta aplicar sql/grupo5_eventos.sql e sql/grupo5_relatorios.sql.
  if (["3F000", "42P01", "42883", "42703"].includes(code)) {
    console.error(`[grupo5] esquema do banco incompleto (${code}): ${error.message}`);
    return new HttpError(500, "Banco de dados sem o esquema do grupo 5. Aplique sql/grupo5_eventos.sql e sql/grupo5_relatorios.sql no banco da API.");
  }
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

// O usuário logado (public.users) é o próprio responsável pelas ações do grupo 5: não há mais cadastro paralelo.
export function usuarioAtual(req) {
  if (!req.user?.id) throw new HttpError(401, "Sessão inválida ou expirada.");
  return { id: req.user.id, nome: req.user.name ?? req.user.email ?? req.user.id };
}

// Módulos dos indicadores que o perfil do usuário pode ver (dashboard, exportação e IA respeitam o perfil).
const MODULO_PERMISSOES = {
  idosos: ["modulo.idosos"],
  agenda: ["modulo.agenda", "agenda.visualizar"],
  visitas: ["modulo.visitas"],
  farmacia: ["modulo.farmacia"],
  estoque: ["modulo.estoque"],
  emergencia: ["modulo.emergencias"],
  tarefas: ["tarefas.visualizar", "modulo.funcionarios"],
};

export function modulosVisiveis(req) {
  const permissoes = req.user?.permissions ?? [];
  return Object.entries(MODULO_PERMISSOES)
    .filter(([, codigos]) => codigos.some((c) => permissoes.includes(c)))
    .map(([modulo]) => modulo);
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
