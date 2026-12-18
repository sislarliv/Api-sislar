// US-125 / US-127 / US-128: exportações com geração de arquivo (PDF, Excel, CSV, JSON) e download.
import { Router } from "express";
import { HttpError } from "../lib/httpError.js";
import { offset, pageMeta, pageSchema } from "../lib/paging.js";
import { query } from "./db.js";
import { COLUNAS_EXPORTACAO, enviarArquivo, exportar, lerArquivo } from "./exportar.js";
import * as S from "./schemas.js";
import { h, idParam, modulosVisiveis, parse, usuarioAtual } from "./util.js";

const comLink = (exp) => ({ ...exp, download: exp.status === "CONCLUIDA" ? `/api/exportacoes/${exp.id}/download` : null });

export function exportacoesRouter({ requirePerm }) {
  const router = Router();
  const exportar_ = requirePerm("relatorio.export");

  // Gera o arquivo na hora. Com ?baixar=true a resposta já é o arquivo; sem ele, devolve o registro com o link de download.
  router.post("/", exportar_, h(async (req, res) => {
    const b = parse(S.exportacaoCriar, "body", req);
    const { baixar } = parse(S.baixarFiltro, "query", req);
    const me = usuarioAtual(req);
    if (b.relatorioSalvoId) {
      const salvo = await query("SELECT 1 FROM grupo5.relatorios_salvos WHERE id = $1 AND usuario_id = $2", [b.relatorioSalvoId, me.id]);
      if (!salvo.rows[0]) throw new HttpError(404, "Relatório salvo não encontrado.");
    }
    const r = await exportar({ me, modulos: modulosVisiveis(req), ...b });
    if (baixar === "true") {
      enviarArquivo(res, { buffer: r.buffer, nome: r.arquivo.nome, mime: r.arquivo.mime }, r.exportacao.id);
      return;
    }
    res.status(201).json({ ...comLink(r.exportacao), arquivo: { nome: r.arquivo.nome, mime: r.arquivo.mime, tamanho: r.arquivo.tamanho, sha256: r.arquivo.sha256 } });
  }));

  router.get("/", exportar_, h(async (req, res) => {
    const f = parse(pageSchema, "query", req);
    const me = usuarioAtual(req);
    const total = (await query("SELECT count(*) AS n FROM grupo5.exportacoes WHERE usuario_id = $1", [me.id])).rows[0].n;
    const { rows } = await query(
      `SELECT ${COLUNAS_EXPORTACAO} FROM grupo5.exportacoes WHERE usuario_id = $1 ORDER BY solicitada_em DESC, id DESC LIMIT ${f.limit} OFFSET ${offset(f.page, f.limit)}`, [me.id]);
    res.json({ data: rows.map(comLink), meta: pageMeta(f.page, f.limit, total) });
  }));

  router.get("/:id", exportar_, h(async (req, res) => {
    const me = usuarioAtual(req);
    const id = idParam(req);
    const exp = (await query(
      `SELECT e.${COLUNAS_EXPORTACAO.split(", ").join(", e.")}, a.nome_original AS arquivo_nome, a.tamanho_bytes AS arquivo_tamanho, a.mime_type AS arquivo_mime
         FROM grupo5.exportacoes e LEFT JOIN grupo5.arquivos a ON a.id = e.arquivo_id WHERE e.id = $1 AND e.usuario_id = $2`, [id, me.id])).rows[0];
    if (!exp) throw new HttpError(404, "Exportação não encontrada.");
    // US-128: o valor congelado vem com a definição e a regra de período do indicador.
    const indicadores = (await query(
      `SELECT d.codigo, d.nome, d.modulo_codigo, d.definicao, d.fontes, d.regra_periodo, ei.inicio, ei.fim, ei.valor
         FROM grupo5.exportacao_indicadores ei JOIN grupo5.definicoes_indicador d ON d.id = ei.indicador_id
        WHERE ei.exportacao_id = $1 ORDER BY d.codigo`, [id])).rows;
    res.json({ ...comLink(exp), indicadores });
  }));

  router.get("/:id/download", exportar_, h(async (req, res) => {
    const me = usuarioAtual(req);
    const id = idParam(req);
    enviarArquivo(res, await lerArquivo(id, me), id);
  }));

  return router;
}
