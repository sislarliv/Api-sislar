// Geração dos arquivos exportados: PDF, Excel (XLSX), CSV e JSON. Funções puras: recebem dados, devolvem Buffer.
import ExcelJS from "exceljs";
import PDFDocument from "pdfkit";
import { rotulo } from "./dados.js";

const COR = { primaria: "1F3A5F", faixa: "F3F6FA", borda: "D5DCE6", texto: "1A2433", suave: "667085" };

export function formatarValor(valor, coluna, fuso) {
  if (valor === null || valor === undefined) return "";
  switch (coluna.tipo) {
    case "datahora":
      return new Date(valor).toLocaleString("pt-BR", { timeZone: fuso, day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" }).replace(",", "");
    case "rotulo": return rotulo(valor);
    case "sim_nao": return valor ? "Sim" : "Não";
    case "lista": return Array.isArray(valor) ? valor.join("; ") : typeof valor === "object" ? JSON.stringify(valor) : String(valor);
    case "numero": return typeof valor === "number" ? valor.toLocaleString("pt-BR", { maximumFractionDigits: 4 }) : String(valor);
    default: return typeof valor === "object" ? JSON.stringify(valor) : String(valor);
  }
}

const dataBr = (iso) => iso.split("-").reverse().join("/");
export const periodoTexto = (m) => `${dataBr(m.inicio)} a ${dataBr(m.fim)}`;

function linhasTexto(colunas, linhas, fuso) {
  return linhas.map((linha) => colunas.map((c) => formatarValor(linha[c.chave], c, fuso)));
}

// ---------- CSV (separador ; e BOM, para abrir direto no Excel em pt-BR) ----------
const celulaCsv = (t) => (/[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t);
export function gerarCsv({ colunas, linhas, fuso }) {
  const cabecalho = colunas.map((c) => celulaCsv(c.titulo)).join(";");
  const corpo = linhasTexto(colunas, linhas, fuso).map((l) => l.map(celulaCsv).join(";"));
  return Buffer.from(`\ufeff${[cabecalho, ...corpo].join("\r\n")}\r\n`, "utf8");
}

// ---------- JSON ----------
export function gerarJson({ meta, colunas, linhas, indicadores }) {
  return Buffer.from(JSON.stringify({ ...meta, colunas: colunas.map((c) => c.titulo), dados: linhas, indicadores }, null, 2), "utf8");
}

// ---------- XLSX ----------
function larguraColuna(coluna, textos) {
  const maior = Math.max(coluna.titulo.length, ...textos.slice(0, 200).map((t) => t.length));
  return Math.min(Math.max(maior + 2, 10), 60);
}

function planilha(wb, nome, { titulo, linhaMeta, colunas, linhas, fuso }) {
  const ws = wb.addWorksheet(nome, { views: [{ state: "frozen", ySplit: 5 }] });
  const ultima = Math.max(colunas.length, 4);
  ws.mergeCells(1, 1, 1, ultima);
  ws.getCell(1, 1).value = titulo;
  ws.getCell(1, 1).font = { bold: true, size: 14, color: { argb: `FF${COR.primaria}` } };
  ws.mergeCells(2, 1, 2, ultima);
  ws.getCell(2, 1).value = linhaMeta[0];
  ws.mergeCells(3, 1, 3, ultima);
  ws.getCell(3, 1).value = linhaMeta[1];
  [2, 3].forEach((r) => { ws.getCell(r, 1).font = { size: 10, color: { argb: `FF${COR.suave}` } }; });
  const cab = ws.getRow(5);
  colunas.forEach((c, i) => {
    const cel = cab.getCell(i + 1);
    cel.value = c.titulo;
    cel.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cel.fill = { type: "pattern", pattern: "solid", fgColor: { argb: `FF${COR.primaria}` } };
    cel.alignment = { vertical: "middle", wrapText: true };
  });
  cab.height = 22;
  const textos = linhasTexto(colunas, linhas, fuso);
  linhas.forEach((linha, r) => {
    const row = ws.getRow(6 + r);
    colunas.forEach((c, i) => {
      const cel = row.getCell(i + 1);
      const bruto = linha[c.chave];
      if (c.tipo === "numero" && typeof bruto === "number") {
        cel.value = bruto;
        cel.numFmt = Number.isInteger(bruto) ? "#,##0" : "#,##0.00##";
        cel.alignment = { horizontal: "right", vertical: "top" };
      } else {
        cel.value = textos[r][i];
        cel.alignment = { vertical: "top", wrapText: true };
      }
      cel.border = { bottom: { style: "thin", color: { argb: `FF${COR.borda}` } } };
    });
  });
  if (!linhas.length) {
    ws.mergeCells(6, 1, 6, ultima);
    ws.getCell(6, 1).value = "Nenhum registro no período.";
    ws.getCell(6, 1).font = { italic: true, color: { argb: `FF${COR.suave}` } };
  } else {
    ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5, column: colunas.length } };
  }
  colunas.forEach((c, i) => { ws.getColumn(i + 1).width = larguraColuna(c, textos.map((l) => l[i])); });
  return ws;
}

export async function gerarXlsx({ meta, colunas, linhas, indicadores, colunasIndicadores, fuso }) {
  const wb = new ExcelJS.Workbook();
  wb.creator = "SISLAR";
  wb.created = new Date(meta.geradoEm);
  wb.title = meta.titulo;
  const linhaMeta = [`Período: ${periodoTexto(meta)}${meta.filtrosTexto ? ` · ${meta.filtrosTexto}` : ""}`, `Gerado em ${meta.geradoEmTexto} por ${meta.geradoPor} · ${linhas.length} registro(s)`];
  planilha(wb, "Relatório", { titulo: `SISLAR · ${meta.titulo}`, linhaMeta, colunas, linhas, fuso });
  if (indicadores) {
    planilha(wb, "Indicadores", {
      titulo: "SISLAR · Indicadores do período (valores congelados nesta exportação)",
      linhaMeta: [`Período: ${periodoTexto(meta)}`, "Cada valor acompanha a definição, as fontes e a regra de período usadas no cálculo."],
      colunas: colunasIndicadores, linhas: indicadores, fuso,
    });
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// ---------- PDF ----------
const MARGEM = 36;
const RODAPE = 30;

function pesos(colunas, textos, larguraTotal) {
  const base = colunas.map((c, i) => {
    const media = textos.length ? textos.slice(0, 150).reduce((s, l) => s + l[i].length, 0) / Math.min(textos.length, 150) : 0;
    return Math.min(Math.max(c.peso ?? 0, Math.min(Math.max(c.titulo.length, media), 40), 6), 45);
  });
  const soma = base.reduce((a, b) => a + b, 0);
  return base.map((p) => (p / soma) * larguraTotal);
}

function tabela(doc, colunas, linhas, fuso) {
  const largura = doc.page.width - MARGEM * 2;
  const textos = linhasTexto(colunas, linhas, fuso);
  const larguras = pesos(colunas, textos, largura);
  const pad = 4;
  const limite = () => doc.page.height - MARGEM - RODAPE;

  const cabecalho = () => {
    doc.font("Helvetica-Bold").fontSize(8);
    const altura = Math.max(...colunas.map((c, i) => doc.heightOfString(c.titulo, { width: larguras[i] - pad * 2 }))) + pad * 2;
    const y = doc.y;
    doc.save().rect(MARGEM, y, largura, altura).fill(`#${COR.primaria}`).restore();
    let x = MARGEM;
    colunas.forEach((c, i) => {
      doc.fillColor("#FFFFFF").text(c.titulo, x + pad, y + pad, { width: larguras[i] - pad * 2, align: c.tipo === "numero" ? "right" : "left" });
      x += larguras[i];
    });
    doc.y = y + altura;
  };

  cabecalho();
  doc.font("Helvetica").fontSize(8);
  if (!linhas.length) {
    doc.fillColor(`#${COR.suave}`).text("Nenhum registro no período.", MARGEM + pad, doc.y + 6);
    doc.moveDown(1);
    return;
  }
  textos.forEach((linha, r) => {
    doc.font("Helvetica").fontSize(8);
    const alturas = linha.map((t, i) => doc.heightOfString(t || " ", { width: larguras[i] - pad * 2 }));
    const altura = Math.min(Math.max(...alturas) + pad * 2, limite() - MARGEM - 40);
    if (doc.y + altura > limite()) {
      doc.addPage();
      cabecalho();
      doc.font("Helvetica").fontSize(8);
    }
    const y = doc.y;
    if (r % 2 === 1) doc.save().rect(MARGEM, y, largura, altura).fill(`#${COR.faixa}`).restore();
    let x = MARGEM;
    linha.forEach((t, i) => {
      doc.fillColor(`#${COR.texto}`).text(t, x + pad, y + pad, { width: larguras[i] - pad * 2, height: altura - pad * 2, align: colunas[i].tipo === "numero" ? "right" : "left", ellipsis: true });
      x += larguras[i];
    });
    doc.save().moveTo(MARGEM, y + altura).lineTo(MARGEM + largura, y + altura).lineWidth(0.4).stroke(`#${COR.borda}`).restore();
    doc.y = y + altura;
  });
}

export function gerarPdf({ meta, colunas, linhas, indicadores, colunasIndicadores, fuso }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4", layout: "landscape", margin: MARGEM, bufferPages: true,
      info: { Title: meta.titulo, Author: "SISLAR", Subject: `Período ${periodoTexto(meta)}`, Creator: "SISLAR" },
    });
    const partes = [];
    doc.on("data", (p) => partes.push(p));
    doc.on("end", () => resolve(Buffer.concat(partes)));
    doc.on("error", reject);

    try {
      doc.fillColor(`#${COR.suave}`).font("Helvetica-Bold").fontSize(8).text("SISLAR · LAR DO IRMÃO VELHO · RELATÓRIO GERENCIAL", MARGEM, MARGEM);
      doc.moveDown(0.3).fillColor(`#${COR.primaria}`).fontSize(18).text(meta.titulo);
      doc.moveDown(0.3).font("Helvetica").fontSize(9).fillColor(`#${COR.texto}`)
        .text(`Período: ${periodoTexto(meta)}${meta.filtrosTexto ? `  ·  ${meta.filtrosTexto}` : ""}`)
        .text(`Gerado em ${meta.geradoEmTexto} por ${meta.geradoPor}  ·  ${linhas.length} registro(s)`);
      doc.moveDown(0.8);
      tabela(doc, colunas, linhas, fuso);

      if (indicadores) {
        if (doc.y + 120 > doc.page.height - MARGEM - RODAPE) doc.addPage(); else doc.moveDown(1.2);
        const larguraUtil = doc.page.width - MARGEM * 2;
        doc.font("Helvetica-Bold").fontSize(12).fillColor(`#${COR.primaria}`).text("Indicadores do período", MARGEM, doc.y, { width: larguraUtil });
        doc.font("Helvetica").fontSize(8).fillColor(`#${COR.suave}`).text("Valores congelados nesta exportação, com a definição, as fontes e a regra de período de cada indicador.", MARGEM, doc.y, { width: larguraUtil });
        doc.moveDown(0.5);
        doc.x = MARGEM;
        tabela(doc, colunasIndicadores, indicadores, fuso);
      }

      const total = doc.bufferedPageRange().count;
      for (let i = 0; i < total; i += 1) {
        doc.switchToPage(i);
        doc.page.margins.bottom = 0;
        doc.font("Helvetica").fontSize(7).fillColor(`#${COR.suave}`);
        doc.text(`SISLAR · ${meta.titulo} · ${periodoTexto(meta)}`, MARGEM, doc.page.height - 24, { width: 500, lineBreak: false });
        doc.text(`Página ${i + 1} de ${total}`, doc.page.width - MARGEM - 100, doc.page.height - 24, { width: 100, align: "right", lineBreak: false });
      }
      doc.end();
    } catch (erro) {
      reject(erro);
    }
  });
}

export const FORMATOS = {
  PDF: { ext: "pdf", mime: "application/pdf" },
  XLSX: { ext: "xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
  CSV: { ext: "csv", mime: "text/csv; charset=utf-8" },
  JSON: { ext: "json", mime: "application/json; charset=utf-8" },
};
