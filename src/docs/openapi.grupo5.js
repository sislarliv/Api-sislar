// OpenAPI do Grupo 5 — Eventos, calendário, dashboard, relatórios, exportações e camada de IA. Juntado em openapi.js.

const dia = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", example: "2026-12-15" };
const dataHora = { type: "string", format: "date-time", example: "2026-12-19T14:00:00-03:00" };
const bigint = { type: "integer", minimum: 1 };
const obj = { type: "object", additionalProperties: true };
const lista = { type: "object", properties: { data: { type: "array", items: obj }, meta: obj } };
const statusEvento = { type: "string", enum: ["PLANEJADO", "CONFIRMADO", "REALIZADO", "CANCELADO"] };
const papel = { type: "string", enum: ["IDOSO", "FUNCIONARIO", "VOLUNTARIO", "CONVIDADO"] };
const categoriaManual = { type: "string", enum: ["assistencial", "atendimentos", "farmacia", "estoque", "visitas", "eventos", "equipe", "institucional"] };
const programacao = { type: "array", items: { type: "object", required: ["horario", "titulo"], properties: { horario: { type: "string", example: "14:00" }, titulo: { type: "string" } } } };

const path = (name) => ({ name, in: "path", required: true, schema: bigint });
const q = (name, schema, description) => ({ name, in: "query", required: false, schema, ...(description ? { description } : {}) });
const qr = (name, schema, description) => ({ ...q(name, schema, description), required: true });
const pagina = [q("page", { type: "integer", minimum: 1, default: 1 }), q("limit", { type: "integer", minimum: 1, maximum: 100, default: 20 })];

function op(tag, summary, perm, extras = {}) {
  const status = String(extras.status || 200);
  const operation = {
    tags: [tag],
    summary,
    description: `Permissão: \`${perm}\`.${extras.nota ? ` ${extras.nota}` : ""} Exige login (Bearer).`,
    security: [{ bearerAuth: [] }],
    responses: {
      [status]: status === "204"
        ? { description: "Sem conteúdo." }
        : { description: status === "201" ? "Criado." : "Sucesso.", content: extras.csv
          ? { "application/json": { schema: extras.schema || lista }, "text/csv": { schema: { type: "string" } },
            "application/pdf": { schema: { type: "string", format: "binary" } },
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": { schema: { type: "string", format: "binary" } } }
          : extras.binary ? { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
          : { "application/json": { schema: extras.schema || obj } } },
      401: { $ref: "#/components/responses/NaoAutenticado" },
      403: { $ref: "#/components/responses/SemPermissao" },
      422: { $ref: "#/components/responses/Invalido" },
    },
  };
  if (extras.params || extras.query) operation.parameters = [...(extras.params || []), ...(extras.query || [])];
  if (extras.body) operation.requestBody = { required: true, content: { "application/json": { schema: extras.body } } };
  if (extras.notFound) operation.responses[404] = { $ref: "#/components/responses/NaoEncontrado" };
  return operation;
}

const E = "G5 · Eventos";
const C = "G5 · Calendário";
const D = "G5 · Dashboard";
const R = "G5 · Relatórios";
const X = "G5 · Exportações";
const I = "G5 · Insights";

const eventoCampos = {
  titulo: { type: "string", minLength: 3, maxLength: 200 },
  descricao: { type: "string" },
  local: { type: "string" },
  inicio: dataHora,
  fim: dataHora,
  status: statusEvento,
  categoria: { type: "string", enum: ["CONVIVENCIA", "COMEMORACAO", "CULTURA", "SAUDE", "INSTITUCIONAL"], description: "Aceita minúsculas." },
  responsavelIds: { type: "array", minItems: 1, maxItems: 20, items: { type: "string", example: "g2u00" }, description: "IDs de texto dos usuários ativos (`id` de `GET /api/usuarios`)." },
  papeisPermitidos: { type: "array", items: papel },
  capacidade: { type: "integer", minimum: 1, nullable: true },
  motivoCancelamento: { type: "string", description: "Obrigatório quando o status é CANCELADO." },
  programacao,
};
const periodoQuery = [qr("inicio", dia), qr("fim", dia, "Inclusivo.")];
const formato = q("formato", { type: "string", enum: ["json", "csv", "xlsx", "pdf"], default: "json" }, "`csv`, `xlsx` e `pdf` geram o arquivo, registram a exportação e devolvem o download. Exigem `relatorio.export` e `inicio`/`fim`.");
const manualCampos = {
  titulo: { type: "string", minLength: 3, maxLength: 200 },
  categoria: categoriaManual,
  referenciaInicio: { ...dia, nullable: true },
  referenciaFim: { ...dia, nullable: true, description: "Informe as duas datas do período ou deixe ambas vazias." },
  conteudo: { type: "string", maxLength: 12000 },
  observacoes: { type: "string", nullable: true },
};

export const pathsGrupo5 = {
  "/api/eventos/categorias": { get: op(E, "Listar categorias de evento", "evento.view") },
  "/api/eventos": {
    get: op(E, "Listar eventos", "evento.view", {
      schema: lista,
      query: [q("q", { type: "string" }, "Título, descrição ou local."), q("inicio", dia), q("fim", dia), q("status", statusEvento), q("categoria", { type: "string" }), ...pagina],
    }),
    post: op(E, "Criar evento", "evento.manage", {
      status: 201,
      body: { type: "object", required: ["titulo", "descricao", "local", "inicio", "fim", "categoria", "responsavelIds"], properties: eventoCampos },
    }),
  },
  "/api/eventos/{id}": {
    get: op(E, "Detalhar evento", "evento.view", { params: [path("id")], notFound: true, nota: "Inclui programação e histórico de alterações (auditoria)." }),
    patch: op(E, "Atualizar evento", "evento.manage", {
      params: [path("id")], notFound: true,
      body: { type: "object", properties: eventoCampos },
      nota: "Reduzir a capacidade abaixo dos inscritos e cancelar sem motivo são recusados pelo banco (422).",
    }),
  },
  "/api/eventos/{id}/participantes": {
    get: op(E, "Listar participantes", "evento.participantes.view", { params: [path("id")], notFound: true, schema: lista }),
    post: op(E, "Inscrever participante", "evento.participantes.manage", {
      status: 201, params: [path("id")], notFound: true,
      body: { type: "object", required: ["papel"], properties: { papel, referenciaId: { type: "string", example: "p01", description: "IDOSO: id do idoso (GET /api/idosos). FUNCIONARIO/VOLUNTARIO: id do usuário (GET /api/usuarios, ex.: g2u00). Omitir para CONVIDADO." }, nome: { type: "string", description: "Obrigatório só para CONVIDADO." }, observacoes: { type: "string" } } },
      nota: "Papel não permitido, pessoa inexistente/inativa, inscrição repetida e capacidade esgotada são recusados (422).",
    }),
  },
  "/api/eventos/{id}/participantes/{participanteId}": {
    patch: op(E, "Atualizar presença ou observação", "evento.participantes.manage", {
      params: [path("id"), path("participanteId")], notFound: true,
      body: { type: "object", properties: { status: { type: "string", enum: ["INSCRITO", "PRESENTE", "AUSENTE", "CANCELADO"] }, observacoes: { type: "string", nullable: true } } },
    }),
    delete: op(E, "Cancelar inscrição", "evento.participantes.manage", { status: 204, params: [path("id"), path("participanteId")], notFound: true, nota: "Marca como CANCELADO; o histórico é preservado." }),
  },
  "/api/calendario": {
    get: op(C, "Calendário institucional", "evento.view", {
      schema: lista,
      query: [...periodoQuery, q("origens", { type: "string" }, "Lista separada por vírgula: EVENTO, VISITA."), q("idosoId", { type: "string", example: "p01" }), q("profissionalId", { type: "string" }), q("status", { type: "string" })],
      nota: "Consolida eventos e visitas (estas só para quem tem acesso ao módulo de visitas). `idosoId` filtra as visitas de um idoso. Período máximo de 366 dias.",
    }),
  },
  "/api/dashboard/geral": { get: op(D, "Último valor gravado de cada indicador", "modulo.dashboard", { schema: lista }) },
  "/api/dashboard/periodo": {
    get: op(D, "Indicadores calculados para um período", "modulo.dashboard", {
      schema: obj,
      query: [q("inicio", dia, "Padrão: 30 dias atrás."), q("fim", dia, "Padrão: hoje. Inclusivo.")],
    }),
  },
  "/api/dashboard/indicadores": { get: op(D, "Definição, fontes e regra de período de cada indicador", "modulo.dashboard", { schema: lista }) },
  "/api/dashboard/indicadores/{codigo}/historico": {
    get: op(D, "Histórico gravado de um indicador", "modulo.dashboard", {
      params: [{ name: "codigo", in: "path", required: true, schema: { type: "string", example: "IDOSOS_ATIVOS" } }], notFound: true,
      query: [q("limit", { type: "integer", minimum: 1, maximum: 200, default: 30 })],
    }),
  },
  "/api/dashboard/indicadores/atualizar": {
    post: op(D, "Calcular e gravar os indicadores do período", "relatorio.manage", {
      body: { type: "object", required: ["inicio", "fim"], properties: { inicio: dia, fim: dia } },
    }),
  },
  "/api/relatorios/eventos": { get: op(R, "Relatório de eventos", "relatorio.generate ou modulo.relatorios", { csv: true, query: [q("inicio", dia), q("fim", dia), q("status", statusEvento), q("categoria", { type: "string" }), formato] }) },
  "/api/relatorios/atendimentos": {
    get: op(R, "Relatório de atendimentos por período e situação", "relatorio.generate ou modulo.relatorios", {
      csv: true,
      query: [q("inicio", dia), q("fim", dia), q("status", { type: "string", enum: ["AGENDADO", "CONFIRMADO", "EM_ATENDIMENTO", "REALIZADO", "NAO_REALIZADO", "CANCELADO"] }), q("origem", { type: "string" }), formato],
    }),
  },
  "/api/relatorios/pessoas-tarefas": { get: op(R, "Relatório de pessoas e tarefas", "relatorio.generate ou modulo.relatorios", { csv: true, query: [...periodoQuery, formato] }) },
  "/api/relatorios/manuais": {
    get: op(R, "Listar relatórios manuais", "relatorio.generate ou modulo.relatorios", { schema: lista, query: [q("categoria", categoriaManual), q("q", { type: "string" }), ...pagina] }),
    post: op(R, "Criar relatório manual", "relatorio.manage", { status: 201, body: { type: "object", required: ["titulo", "categoria", "conteudo"], properties: manualCampos } }),
  },
  "/api/relatorios/manuais/{id}": {
    get: op(R, "Detalhar relatório manual", "relatorio.generate ou modulo.relatorios", { params: [path("id")], notFound: true }),
    patch: op(R, "Atualizar relatório manual", "relatorio.manage", { params: [path("id")], notFound: true, body: { type: "object", properties: manualCampos } }),
    delete: op(R, "Excluir relatório manual", "relatorio.manage", { status: 204, params: [path("id")], notFound: true }),
  },
  "/api/relatorios/salvos": {
    get: op(R, "Listar meus relatórios salvos", "relatorio.generate ou modulo.relatorios", { schema: lista }),
    post: op(R, "Salvar filtros de relatório", "relatorio.manage", {
      status: 201,
      body: { type: "object", required: ["nome", "moduloCodigo", "tipoRelatorio"], properties: { nome: { type: "string" }, moduloCodigo: { type: "string", example: "relatorios" }, tipoRelatorio: { type: "string" }, filtros: obj, campos: { type: "array", items: {} }, periodicidadeCron: { type: "string", nullable: true } } },
    }),
  },
  "/api/relatorios/salvos/{id}": {
    patch: op(R, "Atualizar relatório salvo", "relatorio.manage", { params: [path("id")], notFound: true, body: obj }),
    delete: op(R, "Excluir relatório salvo", "relatorio.manage", { status: 204, params: [path("id")], notFound: true }),
  },
  "/api/exportacoes": {
    get: op(X, "Listar minhas exportações", "relatorio.export", { schema: lista, query: pagina }),
    post: op(X, "Gerar arquivo (PDF, Excel, CSV ou JSON)", "relatorio.export", {
      status: 201,
      query: [q("baixar", { type: "string", enum: ["true", "false"], default: "false" }, "`true` devolve o arquivo na própria resposta, em vez do registro com o link de download.")],
      nota: "Gera o arquivo na hora, guarda em `grupo5.arquivos` (classificação RESTRITO, com sha256), conclui a exportação e congela os indicadores do período. Excel e PDF trazem também a seção de indicadores com definição, fontes e regra de período.",
      body: { type: "object", required: ["formato", "inicio", "fim"], properties: {
        formato: { type: "string", enum: ["PDF", "XLSX", "CSV", "JSON"] },
        relatorio: { type: "string", enum: ["indicadores", "eventos", "atendimentos", "pessoas-tarefas"], default: "indicadores" },
        inicio: dia, fim: dia,
        filtros: { type: "object", properties: { status: { type: "string" }, categoria: { type: "string" }, origem: { type: "string" } }, description: "Eventos: status e categoria. Atendimentos: status e origem." },
        campos: { type: "array", items: { type: "string" }, description: "Chaves das colunas, na ordem desejada (ex.: `idoso_nome`, `status`). Vazio usa as colunas padrão." },
        relatorioSalvoId: bigint, moduloCodigo: { type: "string", default: "relatorios" },
      } },
    }),
  },
  "/api/exportacoes/{id}": { get: op(X, "Detalhar exportação com indicadores e definições", "relatorio.export", { params: [path("id")], notFound: true }) },
  "/api/exportacoes/{id}/download": {
    get: op(X, "Baixar o arquivo da exportação", "relatorio.export", {
      params: [path("id")], notFound: true, binary: true,
      nota: "Só o dono baixa. Confere o sha256 antes de enviar. 409 se ainda não concluída; 410 se o arquivo foi descartado ou não está mais no armazenamento.",
    }),
  },
  "/api/ia/tendencias": { get: op(I, "Tendências dos indicadores", "ia.view", { schema: lista, query: [q("apenasAnormais", { type: "string", enum: ["true", "false"], default: "false" })], nota: "Análise estatística, não decisão automática." }) },
  "/api/ia/indicadores-autorizados": { get: op(I, "Indicadores liberados para a camada de IA", "ia.view", { schema: lista }) },
  "/api/ia/insights": { get: op(I, "Meus insights com contagem de feedback", "ia.view", { schema: lista, query: [q("tipo", { type: "string", enum: ["RESUMO", "TENDENCIA", "PERGUNTA"] }), ...pagina] }) },
  "/api/ia/insights/{id}/feedback": {
    put: op(I, "Registrar feedback (útil ou não)", "ia.feedback", { params: [path("id")], notFound: true, body: { type: "object", required: ["util"], properties: { util: { type: "boolean" }, observacao: { type: "string", nullable: true } } } }),
  },
  "/api/ia/politicas": {
    get: op(I, "Listar políticas de dados da IA", "usuarios.manage", { schema: lista }),
    put: op(I, "Criar ou atualizar política de dados da IA", "usuarios.manage", {
      body: { type: "object", required: ["moduloCodigo", "recurso", "permitido"], properties: { moduloCodigo: { type: "string", example: "idosos" }, recurso: { type: "string", example: "indicadores" }, permitido: { type: "boolean" }, camposPermitidos: { type: "array", items: { type: "string" } }, mascaramento: obj } },
    }),
  },
};

export const tagsGrupo5 = [
  { name: E, description: "US-097, US-098. Eventos institucionais, responsáveis, programação e participantes. Tabelas `grupo5.eventos`, `grupo5.evento_*`; responsáveis e funcionários vêm de `public.users`, idosos de `public.patients`." },
  { name: C, description: "US-099. Calendário consolidado (eventos, atendimentos, visitas, escalas e tarefas), filtrado pelas permissões do usuário." },
  { name: D, description: "US-119 a US-124, US-128. Indicadores calculados por `grupo5.calcular_indicador`, com definição e fontes." },
  { name: R, description: "US-100, US-125, US-126. Relatórios gerenciais, relatórios manuais e filtros salvos." },
  { name: X, description: "US-125, US-127, US-128. Geração de PDF, Excel, CSV e JSON, registro da exportação e valores congelados dos indicadores." },
  { name: I, description: "AI-002 a AI-005. Tendências, indicadores autorizados, feedback e política de dados. Não gera resumos nem respostas." },
];
