// Conjuntos de dados dos relatórios gerenciais. Usados pelas rotas JSON e pela geração de arquivos.
import { query } from "./db.js";
import { FIM, INI } from "./util.js";

const STATUS = {
  PLANEJADO: "Planejado", CONFIRMADO: "Confirmado", REALIZADO: "Realizado", CANCELADO: "Cancelado",
  AGENDADO: "Agendado", EM_ATENDIMENTO: "Em atendimento", NAO_REALIZADO: "Não realizado",
  FUNCIONARIO: "Funcionário", VOLUNTARIO: "Voluntário", EXTERNO: "Externo",
};
export const rotulo = (valor) => STATUS[valor] ?? valor;

const col = (chave, titulo, extra = {}) => ({ chave, titulo, ...extra });

export const RELATORIOS = {
  eventos: {
    titulo: "Relatório de eventos",
    colunas: [
      col("titulo", "Evento", { peso: 28 }), col("tipo_nome", "Categoria", { peso: 14 }), col("local", "Local", { peso: 16 }),
      col("inicio", "Início", { tipo: "datahora", peso: 15 }), col("fim", "Término", { tipo: "datahora", peso: 15 }),
      col("status", "Situação", { tipo: "rotulo", peso: 11 }), col("participantes", "Participantes", { tipo: "numero", peso: 11 }),
      col("evento_id", "Código do evento", { opcional: true, tipo: "numero" }), col("tipo_codigo", "Código da categoria", { opcional: true }),
    ],
  },
  atendimentos: {
    titulo: "Atendimentos por período e situação",
    colunas: [
      col("inicio", "Data", { tipo: "datahora", peso: 15 }), col("idoso_nome", "Idoso", { peso: 24 }), col("atendimento", "Atendimento", { peso: 20 }),
      col("profissional_nome", "Profissional", { peso: 22 }), col("origem", "Origem", { peso: 14 }), col("status", "Situação", { tipo: "rotulo", peso: 12 }),
      col("fim", "Término", { tipo: "datahora", opcional: true }), col("agendamento_id", "Código do agendamento", { opcional: true, tipo: "numero" }),
      col("idoso_id", "Código do idoso", { opcional: true, tipo: "numero" }), col("profissional_id", "Código do profissional", { opcional: true, tipo: "numero" }),
    ],
  },
  "pessoas-tarefas": {
    titulo: "Pessoas e tarefas",
    colunas: [
      col("nome", "Pessoa", { peso: 26 }), col("vinculo", "Vínculo", { tipo: "rotulo", peso: 12 }), col("cargo", "Cargo", { peso: 16 }),
      col("pendentes", "Pendentes", { tipo: "numero", peso: 9 }), col("em_andamento", "Em andamento", { tipo: "numero", peso: 10 }),
      col("concluidas", "Concluídas", { tipo: "numero", peso: 10 }), col("canceladas", "Canceladas", { tipo: "numero", peso: 10 }),
      col("atrasadas", "Atrasadas", { tipo: "numero", peso: 9 }), col("total", "Total", { tipo: "numero", peso: 7 }),
      col("dias_presenca", "Dias de presença", { tipo: "numero", peso: 10 }), col("horas_presenca", "Horas de presença", { tipo: "numero", peso: 10 }),
      col("ativo", "Ativo", { tipo: "sim_nao", opcional: true }), col("profissional_id", "Código do profissional", { opcional: true, tipo: "numero" }),
    ],
  },
  indicadores: {
    titulo: "Indicadores do período",
    colunas: [
      col("nome", "Indicador", { peso: 24 }), col("modulo_codigo", "Módulo", { peso: 11 }), col("valor", "Valor", { tipo: "numero", peso: 9 }),
      col("definicao", "Definição", { peso: 34 }), col("fontes", "Fontes", { tipo: "lista", peso: 22 }), col("regra_periodo", "Regra de período", { peso: 24 }),
      col("codigo", "Código", { opcional: true }), col("inicio", "Período (início)", { tipo: "datahora", opcional: true }), col("fim", "Período (fim)", { tipo: "datahora", opcional: true }),
    ],
  },
};

export const COLUNAS_INDICADORES = RELATORIOS.indicadores.colunas;

function montarFiltro(condicoes) {
  const params = [];
  const where = [];
  for (const [sql, valor] of condicoes) {
    if (valor === undefined || valor === null || valor === "") continue;
    params.push(valor);
    where.push(sql.replaceAll("?", `$${params.length}`));
  }
  return { params, where: where.length ? `WHERE ${where.join(" AND ")}` : "" };
}

export async function dadosEventos(f) {
  const { params, where } = montarFiltro([
    [`fim >= ${INI("?")}`, f.inicio], [`inicio < ${FIM("?")}`, f.fim], ["status = ?", f.status], ["tipo_codigo = ?", f.categoria],
  ]);
  return (await query(`SELECT * FROM grupo5.vw_relatorio_eventos ${where} ORDER BY inicio DESC`, params)).rows;
}

export async function dadosAtendimentos(f) {
  const { params, where } = montarFiltro([
    [`inicio >= ${INI("?")}`, f.inicio], [`inicio < ${FIM("?")}`, f.fim], ["status = ?", f.status], ["origem = ?", f.origem],
  ]);
  return (await query(`SELECT * FROM grupo5.vw_relatorio_atendimentos ${where} ORDER BY inicio DESC`, params)).rows;
}

export async function dadosPessoasTarefas(f) {
  return (await query(`SELECT * FROM grupo5.relatorio_pessoas_tarefas(${INI("$1")}, ${FIM("$2")})`, [f.inicio, f.fim])).rows;
}

export const BUSCAR = { eventos: dadosEventos, atendimentos: dadosAtendimentos, "pessoas-tarefas": dadosPessoasTarefas };

export async function indicadoresCongelados(exportacaoId) {
  return (await query(
    `SELECT d.codigo, d.nome, d.modulo_codigo, ei.valor, ei.inicio, ei.fim, d.definicao, d.fontes, d.regra_periodo
       FROM grupo1.exportacao_indicadores ei JOIN grupo1.definicoes_indicador d ON d.id = ei.indicador_id
      WHERE ei.exportacao_id = $1 ORDER BY d.modulo_codigo, d.codigo`, [exportacaoId])).rows;
}

// Colunas do arquivo: as escolhidas em `campos` (na ordem pedida) ou as padrão do relatório.
export function escolherColunas(relatorio, campos) {
  const todas = RELATORIOS[relatorio].colunas;
  if (!campos?.length) return todas.filter((c) => !c.opcional);
  const porChave = new Map(todas.map((c) => [c.chave, c]));
  const invalidos = campos.filter((c) => !porChave.has(c));
  if (invalidos.length) return { invalidos, validos: [...porChave.keys()] };
  return [...new Set(campos)].map((c) => porChave.get(c));
}
