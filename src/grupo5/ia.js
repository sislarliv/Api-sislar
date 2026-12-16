// AI-002..AI-005: camada de apoio. Leitura de tendências e indicadores autorizados, feedback sobre insights
// e política de dados. A geração de resumos e respostas (AI-001/AI-003) não faz parte do esquema do Grupo 5.
import { Router } from "express";
import { HttpError } from "../lib/httpError.js";
import { offset, pageMeta } from "../lib/paging.js";
import { query, tx } from "./db.js";
import * as S from "./schemas.js";
import { h, idParam, parse, usuarioG1 } from "./util.js";

// O usuário só vê indicadores de módulos em que tem permissão de dashboard/visualizar (regra do grupo1).
const PODE_VER = `(grupo1.possui_permissao($1, modulo_codigo, 'dashboard', 'visualizar') OR grupo1.possui_permissao($1, modulo_codigo, '*', 'visualizar'))`;

export function iaRouter({ requirePerm }) {
  const router = Router();
  const ver = requirePerm("ia.view");

  // AI-002: tendência estatística, sempre acompanhada do aviso de que não é decisão automática.
  router.get("/tendencias", ver, h(async (req, res) => {
    const f = parse(S.tendenciaFiltro, "query", req);
    const me = await usuarioG1(req);
    const { rows } = await query(
      `SELECT * FROM grupo5.vw_tendencia_indicadores WHERE ${PODE_VER} AND ($2::boolean IS FALSE OR anormal) ORDER BY anormal DESC, indicador_codigo`,
      [me.id, f.apenasAnormais === "true"]);
    res.json({ data: rows });
  }));

  // AI-003/AI-004: somente módulos liberados em grupo1.politicas_ia.
  router.get("/indicadores-autorizados", ver, h(async (req, res) => {
    const me = await usuarioG1(req);
    const { rows } = await query(`SELECT * FROM grupo5.vw_indicadores_autorizados_ia WHERE ${PODE_VER} ORDER BY modulo_codigo, indicador_codigo`, [me.id]);
    res.json({ data: rows });
  }));

  // Insights do próprio usuário, com contagem de feedback (AI-005) e o voto dele.
  router.get("/insights", ver, h(async (req, res) => {
    const f = parse(S.insightFiltro, "query", req);
    const me = await usuarioG1(req);
    const params = [me.id];
    let tipo = "";
    if (f.tipo) { params.push(f.tipo); tipo = `AND i.tipo = $${params.length}`; }
    const total = (await query(`SELECT count(*) AS n FROM grupo1.insights_ia i WHERE i.solicitado_por = $1 ${tipo}`, params)).rows[0].n;
    const { rows } = await query(
      `SELECT i.id, i.tipo, i.pergunta, i.resposta, i.modelo, i.periodo_inicio, i.periodo_fim, i.fontes_autorizadas, i.politicas_aplicadas, i.gerado_em,
              v.uteis, v.nao_uteis, mf.util AS meu_feedback, mf.observacao AS minha_observacao
         FROM grupo1.insights_ia i
         JOIN grupo5.vw_insights_feedback v ON v.insight_id = i.id
         LEFT JOIN grupo1.insight_feedback mf ON mf.insight_id = i.id AND mf.usuario_id = $1
        WHERE i.solicitado_por = $1 ${tipo}
        ORDER BY i.gerado_em DESC LIMIT ${f.limit} OFFSET ${offset(f.page, f.limit)}`, params);
    res.json({ data: rows, meta: pageMeta(f.page, f.limit, total) });
  }));

  // AI-005: útil / não útil + observação, sem alterar o insight.
  router.put("/insights/:id/feedback", requirePerm("ia.feedback"), h(async (req, res) => {
    const id = idParam(req);
    const b = parse(S.feedbackCorpo, "body", req);
    const me = await usuarioG1(req);
    const dono = await query("SELECT 1 FROM grupo1.insights_ia WHERE id = $1 AND solicitado_por = $2", [id, me.id]);
    if (!dono.rows[0]) throw new HttpError(404, "Insight não encontrado.");
    const { rows } = await tx(me.id, (client) => query(
      `INSERT INTO grupo1.insight_feedback (insight_id, usuario_id, util, observacao) VALUES ($1, $2, $3, $4)
       ON CONFLICT (insight_id, usuario_id) DO UPDATE SET util = EXCLUDED.util, observacao = EXCLUDED.observacao
       RETURNING insight_id, util, observacao, criado_em`, [id, me.id, b.util, b.observacao ?? null], client), "Feedback de insight");
    res.json(rows[0]);
  }));

  // AI-004: política de dados da camada de IA (somente administração de usuários).
  router.get("/politicas", requirePerm("usuarios.manage"), h(async (_req, res) => {
    const { rows } = await query(
      `SELECT p.id, p.modulo_codigo, p.recurso, p.permitido, p.campos_permitidos, p.mascaramento, p.aprovado_em, pe.nome AS aprovado_por_nome
         FROM grupo1.politicas_ia p JOIN grupo1.usuarios u ON u.id = p.aprovado_por JOIN grupo1.pessoas pe ON pe.id = u.pessoa_id
        ORDER BY p.modulo_codigo, p.recurso`);
    res.json({ data: rows });
  }));

  router.put("/politicas", requirePerm("usuarios.manage"), h(async (req, res) => {
    const b = parse(S.politicaCorpo, "body", req);
    const me = await usuarioG1(req);
    const { rows } = await tx(me.id, (client) => query(
      `INSERT INTO grupo1.politicas_ia (modulo_codigo, recurso, permitido, campos_permitidos, mascaramento, aprovado_por, aprovado_em)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, now())
       ON CONFLICT (modulo_codigo, recurso) DO UPDATE SET permitido = EXCLUDED.permitido, campos_permitidos = EXCLUDED.campos_permitidos,
              mascaramento = EXCLUDED.mascaramento, aprovado_por = EXCLUDED.aprovado_por, aprovado_em = now()
       RETURNING id, modulo_codigo, recurso, permitido, campos_permitidos, mascaramento, aprovado_em`,
      [b.moduloCodigo, b.recurso, b.permitido, JSON.stringify(b.camposPermitidos), JSON.stringify(b.mascaramento), me.id], client), "Política de IA");
    res.json(rows[0]);
  }));

  return router;
}
