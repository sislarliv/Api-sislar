import { z } from "zod";
import { pageSchema } from "../lib/paging.js";

export const dia = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use o formato AAAA-MM-DD.").refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), "Data inválida.");
const dataHora = z.string().datetime({ offset: true });
const id = z.coerce.number().int().positive();
// Responsáveis são usuários da API (public.users), cujo id é texto (ex.: "g2u00"), igual ao de GET /api/usuarios.
const usuarioId = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, "Identificador de usuário inválido.");
const lista = (item) => z.preprocess((v) => (typeof v === "string" ? v.split(",").map((s) => s.trim()).filter(Boolean) : v), z.array(item));

export const STATUS_EVENTO = ["PLANEJADO", "CONFIRMADO", "REALIZADO", "CANCELADO"];
export const PAPEIS = ["IDOSO", "FUNCIONARIO", "VOLUNTARIO", "CONVIDADO"];
const upper = (schema) => z.preprocess((v) => (typeof v === "string" ? v.trim().toUpperCase() : v), schema);

export const programacaoItem = z.object({
  horario: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM."),
  titulo: z.string().trim().min(1).max(200),
});

export const eventoCriar = z.object({
  titulo: z.string().trim().min(3).max(200),
  descricao: z.string().trim().min(1).max(4000),
  local: z.string().trim().min(1).max(300),
  inicio: dataHora,
  fim: dataHora,
  status: upper(z.enum(STATUS_EVENTO)).default("PLANEJADO"),
  categoria: upper(z.string().min(1).max(40)),
  responsavelIds: z.array(usuarioId).min(1, "Informe ao menos um responsável.").max(20),
  papeisPermitidos: z.array(upper(z.enum(PAPEIS))).min(1).default(PAPEIS),
  capacidade: z.number().int().positive().nullable().optional(),
  motivoCancelamento: z.string().trim().min(3).max(1000).optional(),
  programacao: z.array(programacaoItem).max(50).default([]),
}).refine((v) => Date.parse(v.fim) > Date.parse(v.inicio), { path: ["fim"], message: "O término deve ser depois do início." })
  .refine((v) => v.status !== "CANCELADO" || v.motivoCancelamento, { path: ["motivoCancelamento"], message: "Evento cancelado exige motivo." });

export const eventoAtualizar = z.object({
  titulo: z.string().trim().min(3).max(200),
  descricao: z.string().trim().min(1).max(4000),
  local: z.string().trim().min(1).max(300),
  inicio: dataHora,
  fim: dataHora,
  status: upper(z.enum(STATUS_EVENTO)),
  categoria: upper(z.string().min(1).max(40)),
  responsavelIds: z.array(usuarioId).min(1).max(20),
  papeisPermitidos: z.array(upper(z.enum(PAPEIS))).min(1),
  capacidade: z.number().int().positive().nullable(),
  motivoCancelamento: z.string().trim().min(3).max(1000),
  programacao: z.array(programacaoItem).max(50),
}).partial().refine((v) => Object.keys(v).length > 0, "Informe ao menos um campo.");

export const eventoFiltro = pageSchema.extend({
  q: z.string().trim().max(120).optional(),
  inicio: dia.optional(),
  fim: dia.optional(),
  status: upper(z.enum(STATUS_EVENTO)).optional(),
  categoria: upper(z.string().max(40)).optional(),
});

// IDOSO -> referenciaId = id do idoso (GET /api/idosos, ex.: "p01"); FUNCIONARIO/VOLUNTARIO -> id do usuário (ex.: "g2u00");
// CONVIDADO -> sem referenciaId, só o nome.
export const participanteCriar = z.object({
  papel: upper(z.enum(PAPEIS)),
  referenciaId: usuarioId.optional(),
  nome: z.string().trim().min(2).max(200).optional(),
  observacoes: z.string().trim().max(500).optional(),
}).superRefine((v, ctx) => {
  if (v.papel === "CONVIDADO") {
    if (!v.nome) ctx.addIssue({ code: "custom", path: ["nome"], message: "Informe o nome do convidado." });
  } else if (!v.referenciaId) {
    ctx.addIssue({ code: "custom", path: ["referenciaId"], message: "Informe o id da pessoa (idoso ou usuário)." });
  }
});
export const participanteAtualizar = z.object({
  status: upper(z.enum(["INSCRITO", "PRESENTE", "AUSENTE", "CANCELADO"])).optional(),
  observacoes: z.string().trim().max(500).nullable().optional(),
}).refine((v) => Object.keys(v).length > 0, "Informe ao menos um campo.");

export const calendarioFiltro = z.object({
  inicio: dia,
  fim: dia,
  origens: lista(upper(z.enum(["EVENTO", "ATENDIMENTO", "VISITA", "ESCALA", "TAREFA"]))).optional(),
  idosoId: z.string().trim().min(1).max(64).optional(),
  profissionalId: z.string().trim().min(1).max(64).optional(),
  status: lista(upper(z.string().max(30))).optional(),
}).refine((v) => v.fim >= v.inicio, { path: ["fim"], message: "O fim deve ser igual ou depois do início." })
  .refine((v) => Date.parse(v.fim) - Date.parse(v.inicio) <= 366 * 86400000, { path: ["fim"], message: "O período máximo é de 366 dias." });

export const periodo = z.object({ inicio: dia, fim: dia })
  .refine((v) => v.fim >= v.inicio, { path: ["fim"], message: "O fim deve ser igual ou depois do início." })
  .refine((v) => Date.parse(v.fim) - Date.parse(v.inicio) <= 366 * 86400000, { path: ["fim"], message: "O período máximo é de 366 dias." });
export const periodoOpcional = z.object({ inicio: dia.optional(), fim: dia.optional() })
  .refine((v) => !v.inicio || !v.fim || v.fim >= v.inicio, { path: ["fim"], message: "O fim deve ser igual ou depois do início." });

export const formatoCsv = z.object({ formato: z.preprocess((v) => (typeof v === "string" ? v.toLowerCase() : v), z.enum(["json", "csv", "xlsx", "pdf"])).default("json") });

export const relEventosFiltro = periodoOpcional.and(formatoCsv).and(z.object({
  status: upper(z.enum(STATUS_EVENTO)).optional(), categoria: upper(z.string().max(40)).optional(),
}));
export const STATUS_AGENDAMENTO = ["AGENDADO", "CONFIRMADO", "EM_ATENDIMENTO", "REALIZADO", "NAO_REALIZADO", "CANCELADO"];
export const relAtendimentosFiltro = periodoOpcional.and(formatoCsv).and(z.object({
  status: upper(z.enum(STATUS_AGENDAMENTO)).optional(), origem: z.string().trim().max(80).optional(),
}));
export const relPessoasFiltro = periodo.and(formatoCsv);

export const CATEGORIAS_MANUAL = ["assistencial", "atendimentos", "farmacia", "estoque", "visitas", "eventos", "equipe", "institucional"];
const manualBase = {
  titulo: z.string().trim().min(3).max(200),
  categoria: z.enum(CATEGORIAS_MANUAL),
  referenciaInicio: dia.nullable().optional(),
  referenciaFim: dia.nullable().optional(),
  conteudo: z.string().trim().min(1).max(12000),
  observacoes: z.string().trim().max(4000).nullable().optional(),
};
const periodoManual = (v) => (v.referenciaInicio == null) === (v.referenciaFim == null);
const msgPeriodo = { path: ["referenciaFim"], message: "Informe as duas datas do período ou deixe ambas vazias." };
export const manualCriar = z.object(manualBase).refine(periodoManual, msgPeriodo)
  .refine((v) => !v.referenciaInicio || v.referenciaFim >= v.referenciaInicio, { path: ["referenciaFim"], message: "A data final deve ser igual ou posterior à inicial." });
export const manualAtualizar = z.object(manualBase).partial().refine((v) => Object.keys(v).length > 0, "Informe ao menos um campo.");
export const manualFiltro = pageSchema.extend({ categoria: z.enum(CATEGORIAS_MANUAL).optional(), q: z.string().trim().max(120).optional() });

export const salvoCriar = z.object({
  nome: z.string().trim().min(3).max(120),
  moduloCodigo: z.string().trim().min(1).max(40),
  tipoRelatorio: z.string().trim().min(1).max(80),
  filtros: z.record(z.any()).default({}),
  campos: z.union([z.array(z.any()), z.record(z.any())]).default([]),
  periodicidadeCron: z.string().trim().max(60).nullable().optional(),
});
export const salvoAtualizar = salvoCriar.partial().refine((v) => Object.keys(v).length > 0, "Informe ao menos um campo.");

export const RELATORIOS_EXPORTAVEIS = ["indicadores", "eventos", "atendimentos", "pessoas-tarefas"];
export const exportacaoCriar = z.object({
  moduloCodigo: z.string().trim().min(1).max(40).default("relatorios"),
  relatorio: z.preprocess((v) => (typeof v === "string" ? v.toLowerCase() : v), z.enum(RELATORIOS_EXPORTAVEIS)).default("indicadores"),
  formato: upper(z.enum(["PDF", "CSV", "XLSX", "JSON"])),
  inicio: dia,
  fim: dia,
  relatorioSalvoId: id.optional(),
  filtros: z.object({ status: upper(z.string().max(30)).optional(), categoria: upper(z.string().max(40)).optional(), origem: z.string().trim().max(80).optional() }).default({}),
  campos: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
}).refine((v) => v.fim >= v.inicio, { path: ["fim"], message: "O fim deve ser igual ou depois do início." });
export const baixarFiltro = z.object({ baixar: z.enum(["true", "false"]).default("false") });

export const historicoFiltro = z.object({ limit: z.coerce.number().int().min(1).max(200).default(30) });
export const tendenciaFiltro = z.object({ apenasAnormais: z.enum(["true", "false"]).default("false") });
export const insightFiltro = pageSchema.extend({ tipo: upper(z.enum(["RESUMO", "TENDENCIA", "PERGUNTA"])).optional() });
export const feedbackCorpo = z.object({ util: z.boolean(), observacao: z.string().trim().max(1000).nullable().optional() });
export const politicaCorpo = z.object({
  moduloCodigo: z.string().trim().min(1).max(40),
  recurso: z.string().trim().min(1).max(60),
  permitido: z.boolean(),
  camposPermitidos: z.array(z.string()).default([]),
  mascaramento: z.record(z.any()).default({}),
});
export { id as idSchema };
