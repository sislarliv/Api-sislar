// US-100 (pessoas e tarefas), relatórios gerenciais, relatórios manuais (tela "Criar relatório") e US-126 (salvos).
import { Router } from "express";
import { HttpError } from "../lib/httpError.js";
import { offset, pageMeta } from "../lib/paging.js";
import { query, tx } from "./db.js";
import * as S from "./schemas.js";
import { dadosAtendimentos, dadosEventos, dadosPessoasTarefas } from "./dados.js";
import { enviarArquivo, exportar } from "./exportar.js";
import { exigir, h, idParam, parse, usuarioG1 } from "./util.js";

const MANUAL = `
  SELECT m.id, m.titulo, m.categoria, m.referencia_inicio, m.referencia_fim, m.conteudo, m.observacoes,
         m.criado_em, m.criado_por, pc.nome AS criado_por_nome, m.atualizado_em, m.atualizado_por, pa.nome AS atualizado_por_nome
    FROM grupo5.relatorios_manuais m
    JOIN grupo1.usuarios uc ON uc.id = m.criado_por JOIN grupo1.pessoas pc ON pc.id = uc.pessoa_id
    JOIN grupo1.usuarios ua ON ua.id = m.atualizado_por JOIN grupo1.pessoas pa ON pa.id = ua.pessoa_id`;

export function relatoriosRouter({ requirePerm }) {
  const router = Router();
  const gerar = requirePerm("relatorio.generate", "modulo.relatorios");

  // json: consulta na tela. pdf/xlsx/csv: gera o arquivo, registra a exportação e devolve o download.
  // Arquivos exigem relatorio.export e um período fechado (inicio e fim).
  async function responder(req, res, relatorio, f, buscar) {
    if (f.formato === "json") {
      const rows = await buscar(f);
      res.json({ relatorio, filtros: f, geradoEm: new Date().toISOString(), total: rows.length, data: rows });
      return;
    }
    exigir(req, "relatorio.export");
    if (!f.inicio || !f.fim) throw new HttpError(422, "Dados inválidos", [{ path: "inicio", message: "Informe inicio e fim para exportar em arquivo." }]);
    const me = await usuarioG1(req);
    const { formato, inicio, fim, ...filtros } = f;
    const r = await exportar({ me, relatorio, formato: formato.toUpperCase(), inicio, fim, filtros });
    enviarArquivo(res, { buffer: r.buffer, nome: r.arquivo.nome, mime: r.arquivo.mime }, r.exportacao.id);
  }

  router.get("/eventos", gerar, h(async (req, res) => responder(req, res, "eventos", parse(S.relEventosFiltro, "query", req), dadosEventos)));
  router.get("/atendimentos", gerar, h(async (req, res) => responder(req, res, "atendimentos", parse(S.relAtendimentosFiltro, "query", req), dadosAtendimentos)));

  router.get("/pessoas-tarefas", gerar, h(async (req, res) => {
    const f = parse(S.relPessoasFiltro, "query", req);
    if (f.formato !== "json") { await responder(req, res, "pessoas-tarefas", f, dadosPessoasTarefas); return; }
    const rows = await dadosPessoasTarefas(f);
    const ativos = (await query("SELECT vinculo, ativos FROM grupo5.vw_pessoas_ativas_por_vinculo ORDER BY vinculo")).rows;
    res.json({ relatorio: "pessoas-tarefas", filtros: f, ativosPorVinculo: ativos, geradoEm: new Date().toISOString(), total: rows.length, data: rows });
  }));

  // ---- Relatórios manuais ----
  router.get("/manuais", gerar, h(async (req, res) => {
    const f = parse(S.manualFiltro, "query", req);
    const params = [];
    const where = [];
    if (f.categoria) { params.push(f.categoria); where.push(`m.categoria = $${params.length}`); }
    if (f.q) { params.push(`%${f.q}%`); where.push(`(m.titulo ILIKE $${params.length} OR m.conteudo ILIKE $${params.length})`); }
    const filtro = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = (await query(`SELECT count(*) AS n FROM grupo5.relatorios_manuais m ${filtro}`, params)).rows[0].n;
    const { rows } = await query(`${MANUAL} ${filtro} ORDER BY m.atualizado_em DESC LIMIT ${f.limit} OFFSET ${offset(f.page, f.limit)}`, params);
    res.json({ data: rows, meta: pageMeta(f.page, f.limit, total) });
  }));

  router.post("/manuais", requirePerm("relatorio.manage"), h(async (req, res) => {
    const b = parse(S.manualCriar, "body", req);
    const me = await usuarioG1(req);
    const id = await tx(me.id, async (client) => (await query(
      `INSERT INTO grupo5.relatorios_manuais (titulo, categoria, referencia_inicio, referencia_fim, conteudo, observacoes, criado_por, atualizado_por)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $7) RETURNING id`,
      [b.titulo, b.categoria, b.referenciaInicio ?? null, b.referenciaFim ?? null, b.conteudo, b.observacoes ?? null, me.id], client)).rows[0].id, "Relatório manual");
    res.status(201).json((await query(`${MANUAL} WHERE m.id = $1`, [id])).rows[0]);
  }));

  router.get("/manuais/:id", gerar, h(async (req, res) => {
    const { rows } = await query(`${MANUAL} WHERE m.id = $1`, [idParam(req)]);
    if (!rows[0]) throw new HttpError(404, "Relatório não encontrado.");
    res.json(rows[0]);
  }));

  router.patch("/manuais/:id", requirePerm("relatorio.manage"), h(async (req, res) => {
    const id = idParam(req);
    const b = parse(S.manualAtualizar, "body", req);
    const me = await usuarioG1(req);
    await tx(me.id, async (client) => {
      const atual = (await query("SELECT * FROM grupo5.relatorios_manuais WHERE id = $1 FOR UPDATE", [id], client)).rows[0];
      if (!atual) throw new HttpError(404, "Relatório não encontrado.");
      const ini = "referenciaInicio" in b ? b.referenciaInicio : atual.referencia_inicio;
      const fim = "referenciaFim" in b ? b.referenciaFim : atual.referencia_fim;
      if ((ini == null) !== (fim == null)) throw new HttpError(422, "Dados inválidos", [{ path: "referenciaFim", message: "Informe as duas datas do período ou deixe ambas vazias." }]);
      if (ini && fim < ini) throw new HttpError(422, "Dados inválidos", [{ path: "referenciaFim", message: "A data final deve ser igual ou posterior à inicial." }]);
      await query(
        `UPDATE grupo5.relatorios_manuais SET titulo = $2, categoria = $3, referencia_inicio = $4, referencia_fim = $5,
                conteudo = $6, observacoes = $7, atualizado_por = $8 WHERE id = $1`,
        [id, b.titulo ?? atual.titulo, b.categoria ?? atual.categoria, ini ?? null, fim ?? null, b.conteudo ?? atual.conteudo,
          "observacoes" in b ? b.observacoes : atual.observacoes, me.id], client);
    }, "Edição de relatório manual");
    res.json((await query(`${MANUAL} WHERE m.id = $1`, [id])).rows[0]);
  }));

  router.delete("/manuais/:id", requirePerm("relatorio.manage"), h(async (req, res) => {
    const me = await usuarioG1(req);
    const r = await tx(me.id, (client) => query("DELETE FROM grupo5.relatorios_manuais WHERE id = $1 RETURNING id", [idParam(req)], client), "Exclusão de relatório manual");
    if (!r.rows[0]) throw new HttpError(404, "Relatório não encontrado.");
    res.status(204).end();
  }));

  // ---- US-126: filtros e relatórios recorrentes (grupo1.relatorios_salvos), sempre do próprio usuário ----
  router.get("/salvos", gerar, h(async (req, res) => {
    const me = await usuarioG1(req);
    const { rows } = await query(
      `SELECT id, nome, modulo_codigo, tipo_relatorio, filtros, campos, periodicidade_cron, criado_em
         FROM grupo1.relatorios_salvos WHERE usuario_id = $1 ORDER BY nome`, [me.id]);
    res.json({ data: rows });
  }));

  router.post("/salvos", requirePerm("relatorio.manage"), h(async (req, res) => {
    const b = parse(S.salvoCriar, "body", req);
    const me = await usuarioG1(req);
    const { rows } = await tx(me.id, (client) => query(
      `INSERT INTO grupo1.relatorios_salvos (usuario_id, nome, modulo_codigo, tipo_relatorio, filtros, campos, periodicidade_cron)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
       RETURNING id, nome, modulo_codigo, tipo_relatorio, filtros, campos, periodicidade_cron, criado_em`,
      [me.id, b.nome, b.moduloCodigo, b.tipoRelatorio, JSON.stringify(b.filtros), JSON.stringify(b.campos), b.periodicidadeCron ?? null], client), "Relatório salvo");
    res.status(201).json(rows[0]);
  }));

  router.patch("/salvos/:id", requirePerm("relatorio.manage"), h(async (req, res) => {
    const b = parse(S.salvoAtualizar, "body", req);
    const me = await usuarioG1(req);
    const { rows } = await tx(me.id, (client) => query(
      `UPDATE grupo1.relatorios_salvos SET nome = coalesce($3, nome), modulo_codigo = coalesce($4, modulo_codigo),
              tipo_relatorio = coalesce($5, tipo_relatorio), filtros = coalesce($6::jsonb, filtros), campos = coalesce($7::jsonb, campos),
              periodicidade_cron = CASE WHEN $9 THEN $8 ELSE periodicidade_cron END
        WHERE id = $1 AND usuario_id = $2
        RETURNING id, nome, modulo_codigo, tipo_relatorio, filtros, campos, periodicidade_cron, criado_em`,
      [idParam(req), me.id, b.nome ?? null, b.moduloCodigo ?? null, b.tipoRelatorio ?? null,
        b.filtros ? JSON.stringify(b.filtros) : null, b.campos ? JSON.stringify(b.campos) : null, b.periodicidadeCron ?? null, "periodicidadeCron" in b], client), "Edição de relatório salvo");
    if (!rows[0]) throw new HttpError(404, "Relatório salvo não encontrado.");
    res.json(rows[0]);
  }));

  router.delete("/salvos/:id", requirePerm("relatorio.manage"), h(async (req, res) => {
    const me = await usuarioG1(req);
    const r = await tx(me.id, (client) => query("DELETE FROM grupo1.relatorios_salvos WHERE id = $1 AND usuario_id = $2 RETURNING id", [idParam(req), me.id], client), "Exclusão de relatório salvo");
    if (!r.rows[0]) throw new HttpError(404, "Relatório salvo não encontrado.");
    res.status(204).end();
  }));

  return router;
}
