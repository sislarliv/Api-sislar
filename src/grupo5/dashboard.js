// US-119..US-124 (dashboard e indicadores) e US-128 (origem do indicador).
import { Router } from "express";
import { HttpError } from "../lib/httpError.js";
import { query } from "./db.js";
import * as S from "./schemas.js";
import { FIM, INI, h, parse, usuarioG1 } from "./util.js";

const hoje = () => query("SELECT to_char((now() AT TIME ZONE grupo5.fuso())::date, 'YYYY-MM-DD') AS d, to_char(((now() AT TIME ZONE grupo5.fuso())::date - 29), 'YYYY-MM-DD') AS d30");

export function dashboardRouter({ requirePerm }) {
  const router = Router();
  const ver = requirePerm("modulo.dashboard");

  // Último valor calculado e gravado de cada indicador que o perfil pode ver.
  router.get("/geral", ver, h(async (req, res) => {
    const me = await usuarioG1(req);
    const { rows } = await query(
      `SELECT dashboard_indicador_id, grupo_exibicao, titulo, modulo_codigo, tipo_visual, periodo_padrao, ordem,
              indicador_codigo, versao, indicador_nome, definicao, fontes, regra_periodo,
              valor, detalhes, periodo_inicio, periodo_fim, calculado_em
         FROM grupo5.dashboard_do_usuario($1)`, [me.id]);
    res.json({ data: rows });
  }));

  // Período livre (7/30/90 dias ou personalizado): calcula na hora. Padrão: últimos 30 dias.
  router.get("/periodo", ver, h(async (req, res) => {
    const base = (await hoje()).rows[0];
    const f = parse(S.periodo, "query", { query: { inicio: req.query.inicio ?? base.d30, fim: req.query.fim ?? base.d } });
    const me = await usuarioG1(req);
    const { rows } = await query(
      `SELECT * FROM grupo5.dashboard_periodo($1, ${INI("$2")}, ${FIM("$3")})`, [me.id, f.inicio, f.fim]);
    res.json({ periodo: { inicio: f.inicio, fim: f.fim }, data: rows });
  }));

  // US-128: definição, fontes e regra de período de cada indicador.
  router.get("/indicadores", ver, h(async (_req, res) => {
    const { rows } = await query(
      `SELECT d.id AS definicao_id, d.codigo, d.versao, d.nome, d.modulo_codigo, d.definicao, d.fontes, d.regra_periodo,
              di.grupo_exibicao, di.titulo, di.tipo_visual, di.periodo_padrao, di.ordem, coalesce(di.ativo, false) AS no_dashboard
         FROM (SELECT DISTINCT ON (codigo) * FROM grupo1.definicoes_indicador WHERE ativo ORDER BY codigo, versao DESC) d
         LEFT JOIN grupo5.dashboard_indicadores di ON di.indicador_codigo = d.codigo
        ORDER BY di.ordem NULLS LAST, d.codigo`);
    res.json({ data: rows });
  }));

  router.get("/indicadores/:codigo/historico", ver, h(async (req, res) => {
    const { limit } = parse(S.historicoFiltro, "query", req);
    const codigo = String(req.params.codigo).toUpperCase();
    const def = await query("SELECT 1 FROM grupo1.definicoes_indicador WHERE codigo = $1 LIMIT 1", [codigo]);
    if (!def.rows[0]) throw new HttpError(404, "Indicador não encontrado.");
    const { rows } = await query(
      `SELECT v.inicio, v.fim, v.valor, v.detalhes, v.calculado_em, d.versao
         FROM grupo5.indicador_valores v JOIN grupo1.definicoes_indicador d ON d.id = v.indicador_id
        WHERE d.codigo = $1 ORDER BY v.fim DESC, v.calculado_em DESC LIMIT $2`, [codigo, limit]);
    res.json({ codigo, data: rows });
  }));

  // Calcula e grava o histórico de todos os indicadores ativos para o período.
  router.post("/indicadores/atualizar", requirePerm("relatorio.manage"), h(async (req, res) => {
    const f = parse(S.periodo, "body", req);
    const me = await usuarioG1(req);
    const { rows } = await query(
      `SELECT grupo5.atualizar_indicadores(${INI("$1")}, ${FIM("$2")}, $3) AS gravados`, [f.inicio, f.fim, me.id]);
    res.json({ periodo: f, gravados: rows[0].gravados });
  }));

  return router;
}
