// US-125 / US-127 / US-128: gera o arquivo (PDF, XLSX, CSV ou JSON), guarda em grupo5.arquivos
// e conclui a linha de grupo5.exportacoes. O arquivo vai para o disco em G5_STORAGE_DIR (padrão: ./uploads).
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HttpError } from "../lib/httpError.js";
import { FORMATOS, gerarCsv, gerarJson, gerarPdf, gerarXlsx } from "./arquivos.js";
import { BUSCAR, COLUNAS_INDICADORES, RELATORIOS, escolherColunas, indicadoresCongelados, rotulo } from "./dados.js";
import { query, tx } from "./db.js";
import { FIM, INI } from "./util.js";

export const COLUNAS_EXPORTACAO = "id, relatorio_salvo_id, modulo_codigo, formato, filtros, campos_autorizados, status, solicitada_em, concluida_em, arquivo_id, erro_codigo";
export const LIMITE_LINHAS = { PDF: 5000, XLSX: 100000, CSV: 100000, JSON: 100000 };

const raiz = () => path.resolve(process.env.G5_STORAGE_DIR ?? fileURLToPath(new URL("../../uploads", import.meta.url)));
const FILTROS_POR_RELATORIO = { eventos: ["status", "categoria"], atendimentos: ["status", "origem"], "pessoas-tarefas": [], indicadores: [] };

function filtrosTexto(filtros) {
  const partes = [];
  if (filtros.status) partes.push(`Situação: ${rotulo(filtros.status)}`);
  if (filtros.categoria) partes.push(`Categoria: ${filtros.categoria}`);
  if (filtros.origem) partes.push(`Origem: ${filtros.origem}`);
  return partes.join(" · ");
}

function resolverCaminho(chave) {
  const base = raiz();
  const completo = path.resolve(base, chave);
  if (!completo.startsWith(base + path.sep)) throw new HttpError(500, "Caminho de arquivo inválido.");
  return completo;
}

export async function exportar({ me, modulos = [], relatorio, formato, inicio, fim, filtros = {}, campos = [], relatorioSalvoId = null, moduloCodigo = "relatorios" }) {
  const cfg = RELATORIOS[relatorio];
  const fmt = FORMATOS[formato];
  if (!cfg || !fmt) throw new HttpError(422, "Dados inválidos", [{ path: "relatorio", message: "Relatório ou formato desconhecido." }]);

  const colunas = escolherColunas(relatorio, campos);
  if (colunas.invalidos) {
    throw new HttpError(422, "Dados inválidos", [{ path: "campos", message: `Campos inexistentes: ${colunas.invalidos.join(", ")}. Disponíveis: ${colunas.validos.join(", ")}.` }]);
  }
  const filtrosValidos = Object.fromEntries(Object.entries(filtros).filter(([k, v]) => FILTROS_POR_RELATORIO[relatorio].includes(k) && v));
  const consulta = relatorio === "indicadores" ? null : await BUSCAR[relatorio]({ inicio, fim, ...filtrosValidos });
  if (consulta && consulta.length > LIMITE_LINHAS[formato]) {
    throw new HttpError(422, `O relatório tem ${consulta.length} linhas e o limite para ${formato} é ${LIMITE_LINHAS[formato]}. Reduza o período ou use Excel.`);
  }

  // 1) registra a exportação já em processamento e congela os indicadores do período.
  const registro = await tx(me.id, async (client) => {
    const { rows } = await query(
      `INSERT INTO grupo5.exportacoes (usuario_id, relatorio_salvo_id, modulo_codigo, formato, filtros, campos_autorizados, status)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, 'PROCESSANDO') RETURNING ${COLUNAS_EXPORTACAO}`,
      [me.id, relatorioSalvoId, moduloCodigo, formato, JSON.stringify({ ...filtrosValidos, relatorio, periodo: { inicio, fim } }),
        JSON.stringify(colunas.map((c) => c.chave))], client);
    const congelados = (await query(`SELECT grupo5.registrar_indicadores_exportacao($1, ${INI("$2")}, ${FIM("$3")}, $4::text[]) AS n`, [rows[0].id, inicio, fim, modulos], client)).rows[0].n;
    return { exportacao: rows[0], congelados };
  }, "Registro de exportação");

  const exportacaoId = registro.exportacao.id;
  let caminho = null;
  try {
    const fuso = (await query("SELECT grupo5.fuso() AS f")).rows[0].f;
    const indicadores = await indicadoresCongelados(exportacaoId);
    const agora = new Date();
    const meta = {
      relatorio, titulo: cfg.titulo, inicio, fim, geradoEm: agora.toISOString(), geradoPor: me.nome, exportacaoId,
      geradoEmTexto: agora.toLocaleString("pt-BR", { timeZone: fuso, dateStyle: "short", timeStyle: "short" }).replace(",", " às"),
      filtrosTexto: filtrosTexto(filtrosValidos),
    };
    const linhas = consulta ?? indicadores;
    const entrada = { meta, colunas, linhas, fuso, indicadores: consulta ? indicadores : null, colunasIndicadores: COLUNAS_INDICADORES.filter((c) => !c.opcional) };

    const buffer = formato === "PDF" ? await gerarPdf(entrada)
      : formato === "XLSX" ? await gerarXlsx(entrada)
        : formato === "CSV" ? gerarCsv(entrada) : gerarJson(entrada);

    const chave = `exportacoes/${agora.getUTCFullYear()}/${randomUUID()}.${fmt.ext}`;
    caminho = resolverCaminho(chave);
    await mkdir(path.dirname(caminho), { recursive: true });
    await writeFile(caminho, buffer);
    const nome = `${relatorio}_${inicio}_a_${fim}.${fmt.ext}`;
    const sha256 = createHash("sha256").update(buffer).digest("hex");

    // 2) guarda o arquivo e conclui a exportação.
    const concluida = await tx(me.id, async (client) => {
      const arquivo = (await query(
        `INSERT INTO grupo5.arquivos (nome_original, chave_armazenamento, mime_type, tamanho_bytes, sha256, enviado_por, classificacao)
         VALUES ($1, $2, $3, $4, $5, $6, 'RESTRITO') RETURNING id`,
        [nome, chave, fmt.mime.split(";")[0], buffer.length, sha256, me.id], client)).rows[0];
      return (await query(
        `UPDATE grupo5.exportacoes SET status = 'CONCLUIDA', arquivo_id = $2, concluida_em = now() WHERE id = $1 RETURNING ${COLUNAS_EXPORTACAO}`,
        [exportacaoId, arquivo.id], client)).rows[0];
    }, "Conclusão de exportação");

    return {
      exportacao: { ...concluida, indicadores_congelados: registro.congelados, linhas: linhas.length },
      arquivo: { nome, mime: fmt.mime, tamanho: buffer.length, sha256 },
      buffer,
    };
  } catch (erro) {
    if (caminho) await rm(caminho, { force: true }).catch(() => {});
    await tx(me.id, (client) => query("UPDATE grupo5.exportacoes SET status = 'FALHA', erro_codigo = 'GERACAO_ARQUIVO' WHERE id = $1", [exportacaoId], client), "Falha de exportação").catch(() => {});
    console.error("Falha ao gerar exportação", exportacaoId, erro);
    throw new HttpError(500, `Não foi possível gerar o arquivo. A exportação ${exportacaoId} foi registrada como falha.`);
  }
}

export async function lerArquivo(exportacaoId, me) {
  const { rows } = await query(
    `SELECT e.status, a.nome_original, a.chave_armazenamento, a.mime_type, a.sha256, a.descartado_em
       FROM grupo5.exportacoes e LEFT JOIN grupo5.arquivos a ON a.id = e.arquivo_id
      WHERE e.id = $1 AND e.usuario_id = $2`, [exportacaoId, me.id]);
  const r = rows[0];
  if (!r) throw new HttpError(404, "Exportação não encontrada.");
  if (r.status !== "CONCLUIDA") throw new HttpError(409, `A exportação está ${r.status.toLowerCase()} e ainda não tem arquivo.`);
  if (r.descartado_em) throw new HttpError(410, "O arquivo desta exportação foi descartado.");
  let buffer;
  try {
    buffer = await readFile(resolverCaminho(r.chave_armazenamento));
  } catch {
    throw new HttpError(410, "O arquivo não está mais disponível no armazenamento. Gere a exportação novamente.");
  }
  if (createHash("sha256").update(buffer).digest("hex") !== r.sha256) throw new HttpError(500, "O arquivo armazenado não confere com o registro (sha256).");
  return { buffer, nome: r.nome_original, mime: r.mime_type };
}

export function enviarArquivo(res, { buffer, nome, mime }, exportacaoId) {
  res.setHeader("Content-Type", mime.startsWith("text/") ? `${mime}; charset=utf-8` : mime);
  res.setHeader("Content-Disposition", `attachment; filename="${nome}"; filename*=UTF-8''${encodeURIComponent(nome)}`);
  res.setHeader("Content-Length", buffer.length);
  res.setHeader("Cache-Control", "private, no-store");
  if (exportacaoId) res.setHeader("X-Exportacao-Id", String(exportacaoId));
  res.send(buffer);
}
