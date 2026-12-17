// Testes do módulo Grupo 5. Exigem o modelo integrado (grupo1 + grupo5) restaurado em um banco descartável:
//   G5_TEST_DATABASE_URL=postgres://... node --test tests/grupo5.api.test.js
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { after, before, describe, it } from "node:test";
import express from "express";
import request from "supertest";
import { createPool, setPool } from "../src/grupo5/db.js";
import { createGrupo5Router } from "../src/grupo5/router.js";

const url = process.env.G5_TEST_DATABASE_URL;
const armazenamento = mkdtempSync(path.join(tmpdir(), "g5-arquivos-"));
process.env.G5_STORAGE_DIR = armazenamento;
const binario = (res, cb) => { const partes = []; res.on("data", (p) => partes.push(p)); res.on("end", () => cb(null, Buffer.concat(partes))); };
const sufixo = Date.now().toString(36);
const G5_PERMS = ["evento.view", "evento.manage", "evento.participantes.view", "evento.participantes.manage", "modulo.dashboard", "modulo.relatorios",
  "relatorio.generate", "relatorio.export", "relatorio.manage", "ia.view", "ia.feedback", "usuarios.manage"];
const usuarios = {
  gestor: { email: `g5.gestor.${sufixo}@teste.local`, permissions: G5_PERMS },
  leitor: { email: `g5.leitor.${sufixo}@teste.local`, permissions: ["evento.view", "evento.participantes.view", "modulo.dashboard", "relatorio.generate"] },
  semcadastro: { email: `g5.nao-existe.${sufixo}@teste.local`, permissions: G5_PERMS },
};

function montar() {
  const requireAuth = (req, res, next) => {
    const user = usuarios[req.headers["x-user"]];
    if (!user) { res.status(401).json({ error: { message: "Não autenticado." } }); return; }
    req.user = user;
    next();
  };
  const requirePerm = (...codes) => (req, res, next) => {
    if (!codes.some((c) => req.user.permissions.includes(c))) { res.status(403).json({ error: { message: "Você não tem autorização para esta ação." } }); return; }
    next();
  };
  const app = express();
  app.use(express.json());
  app.use("/api", createGrupo5Router({ requireAuth, requirePerm }));
  app.use((err, _req, res, _next) => {
    if (err.status) { res.status(err.status).json({ error: { message: err.message, details: err.details ?? null } }); return; }
    console.error(err);
    res.status(500).json({ error: { message: "Erro interno do servidor." } });
  });
  return app;
}

describe("Grupo 5", { skip: !url && "defina G5_TEST_DATABASE_URL" }, () => {
  let pool; let app; const f = {};
  const as = (who) => ({ "x-user": who });
  const agora = Date.now();
  const iso = (dias, hora = 14) => { const d = new Date(agora + dias * 86400000); d.setUTCHours(hora, 0, 0, 0); return d.toISOString(); };
  const dia = (dias) => iso(dias).slice(0, 10);

  before(async () => {
    pool = createPool(url);
    setPool(pool);
    app = montar();
    const c = await pool.connect();
    try {
      await c.query("BEGIN");
      const pessoa = async (nome) => (await c.query("INSERT INTO grupo1.pessoas (nome) VALUES ($1) RETURNING id", [`${nome} ${sufixo}`])).rows[0].id;
      const usuario = async (nome, email) => {
        const pe = await pessoa(nome);
        const u = (await c.query("INSERT INTO grupo1.usuarios (pessoa_id, email, senha_hash) VALUES ($1, $2, repeat('x', 30)) RETURNING id", [pe, email])).rows[0];
        return { pessoa: pe, id: u.id };
      };
      f.gestor = await usuario("Gestor G5", usuarios.gestor.email);
      f.leitor = await usuario("Leitor G5", usuarios.leitor.email);
      const perfil = (await c.query("INSERT INTO grupo1.perfis (nome) VALUES ($1) RETURNING id", [`G5 ${sufixo}`])).rows[0].id;
      await c.query(
        `INSERT INTO grupo1.perfil_permissoes (perfil_id, permissao_id)
         SELECT $1, id FROM grupo1.permissoes WHERE recurso = '*' AND acao IN ('visualizar', 'exportar')`, [perfil]);
      await c.query("INSERT INTO grupo1.usuario_perfis (usuario_id, perfil_id) VALUES ($1, $3), ($2, $3)", [f.gestor.id, f.leitor.id, perfil]);
      const prof = await pessoa("Profissional G5");
      f.prof = (await c.query("INSERT INTO grupo1.profissionais (pessoa_id, vinculo, cargo) VALUES ($1, 'FUNCIONARIO', 'Assistente') RETURNING id", [prof])).rows[0].id;
      f.idosoPessoa = await pessoa("Idoso G5");
      f.idoso = (await c.query("INSERT INTO grupo1.idosos (pessoa_id, matricula, admitido_em, criado_por) VALUES ($1, $2, '2025-01-10', $3) RETURNING id", [f.idosoPessoa, `G5-${sufixo}`, f.gestor.id])).rows[0].id;
      f.convidado = await pessoa("Convidado G5");
      f.voluntario = await pessoa("Voluntario G5");
      await c.query(
        `INSERT INTO grupo1.agendamentos (idoso_id, profissional_id, servico_id, inicio, fim, local, status, criado_por)
         VALUES ($1, $2, 1, $3, $4, 'Consultório', 'REALIZADO', $5)`, [f.idoso, f.prof, iso(-3, 13), iso(-3, 14), f.gestor.id]);
      f.insight = (await c.query(
        `INSERT INTO grupo1.insights_ia (solicitado_por, tipo, resposta, modelo, periodo_inicio, periodo_fim, fontes_autorizadas, politicas_aplicadas)
         VALUES ($1, 'RESUMO', 'Resumo de teste', 'teste', $2, $3, '[]', '[]') RETURNING id`, [f.gestor.id, iso(-30), iso(0)])).rows[0].id;
      await c.query("COMMIT");
    } catch (error) { await c.query("ROLLBACK"); throw error; } finally { c.release(); }
  });
  after(async () => { await pool.end(); rmSync(armazenamento, { recursive: true, force: true }); });

  const novoEvento = (extra = {}) => ({
    titulo: `Tarde musical ${sufixo}`, descricao: "Encontro de convivência.", local: "Salão", inicio: iso(2), fim: iso(2, 16),
    categoria: "convivencia", responsavelIds: [f.prof], programacao: [{ horario: "14:00", titulo: "Acolhida" }, { horario: "15:00", titulo: "Música" }], ...extra,
  });

  describe("autenticação e permissões", () => {
    it("recusa sem sessão", async () => assert.equal((await request(app).get("/api/eventos")).status, 401));
    it("recusa quem não tem a permissão da ação", async () => {
      assert.equal((await request(app).post("/api/eventos").set(as("leitor")).send(novoEvento())).status, 403);
      assert.equal((await request(app).get("/api/eventos").set(as("leitor"))).status, 200);
    });
    it("recusa usuário sem cadastro no modelo integrado", async () => {
      const r = await request(app).get("/api/dashboard/geral").set(as("semcadastro"));
      assert.equal(r.status, 403);
      assert.match(r.body.error.message, /grupo1\.usuarios/);
    });
  });

  describe("eventos (US-097/098)", () => {
    it("lista as categorias do front", async () => {
      const r = await request(app).get("/api/eventos/categorias").set(as("gestor"));
      assert.deepEqual(r.body.data.map((c) => c.codigo).sort(), ["COMEMORACAO", "CONVIVENCIA", "CULTURA", "INSTITUCIONAL", "SAUDE"]);
    });
    it("valida os campos obrigatórios", async () => {
      const send = (body) => request(app).post("/api/eventos").set(as("gestor")).send(body);
      assert.equal((await send(novoEvento({ fim: iso(1) }))).status, 422);
      assert.equal((await send(novoEvento({ responsavelIds: [] }))).status, 422);
      assert.equal((await send(novoEvento({ categoria: "NAOEXISTE" }))).status, 422);
      assert.equal((await send(novoEvento({ responsavelIds: [999999999] }))).status, 422);
      assert.equal((await send(novoEvento({ status: "CANCELADO" }))).status, 422);
    });
    it("cria, detalha e audita o evento", async () => {
      const c = await request(app).post("/api/eventos").set(as("gestor")).send(novoEvento({ capacidade: 2, papeisPermitidos: ["IDOSO", "VOLUNTARIO"] }));
      assert.equal(c.status, 201, JSON.stringify(c.body));
      assert.equal(c.body.categoria, "CONVIVENCIA");
      assert.equal(c.body.responsaveis[0].id, f.prof);
      f.evento = c.body.id;
      const d = await request(app).get(`/api/eventos/${f.evento}`).set(as("leitor"));
      assert.equal(d.status, 200);
      assert.deepEqual(d.body.programacao.map((p) => p.horario), ["14:00", "15:00"]);
      assert.ok(d.body.historico.length >= 1, "o histórico vem da auditoria");
      assert.equal(d.body.historico[0].usuario_id, f.gestor.id);
    });
    it("filtra a lista", async () => {
      const a = await request(app).get(`/api/eventos?q=${sufixo}&categoria=convivencia&status=planejado&inicio=${dia(1)}&fim=${dia(3)}`).set(as("gestor"));
      assert.equal(a.status, 200);
      assert.equal(a.body.meta.total, 1);
      const b = await request(app).get(`/api/eventos?q=${sufixo}&categoria=cultura`).set(as("gestor"));
      assert.equal(b.body.meta.total, 0);
    });
    it("aplica papéis permitidos e capacidade aos participantes", async () => {
      const add = (pessoaId, papel) => request(app).post(`/api/eventos/${f.evento}/participantes`).set(as("gestor")).send({ pessoaId, papel });
      assert.equal((await add(f.idosoPessoa, "IDOSO")).status, 201);
      const papel = await add(f.convidado, "CONVIDADO");
      assert.equal(papel.status, 422);
      assert.match(papel.body.error.message, /nao aceita participantes/);
      assert.equal((await add(f.voluntario, "VOLUNTARIO")).status, 201);
      const cheio = await add(f.gestor.pessoa, "VOLUNTARIO");
      assert.equal(cheio.status, 422);
      assert.match(cheio.body.error.message, /capacidade/);
      const lista = await request(app).get(`/api/eventos/${f.evento}/participantes`).set(as("leitor"));
      assert.equal(lista.body.data.length, 2);
    });
    it("atualiza e cancela inscrição sem apagar o histórico", async () => {
      const p = await request(app).patch(`/api/eventos/${f.evento}/participantes/${f.idosoPessoa}`).set(as("gestor")).send({ status: "PRESENTE" });
      assert.equal(p.body.status, "PRESENTE");
      assert.equal((await request(app).delete(`/api/eventos/${f.evento}/participantes/${f.voluntario}`).set(as("gestor"))).status, 204);
      const lista = await request(app).get(`/api/eventos/${f.evento}/participantes`).set(as("gestor"));
      assert.equal(lista.body.data.find((x) => x.pessoa_id === f.voluntario).status, "CANCELADO");
    });
    it("recusa inscrição duplicada e deixa reinscrever quem cancelou", async () => {
      const url = `/api/eventos/${f.evento}/participantes`;
      const de_novo = await request(app).post(url).set(as("gestor")).send({ pessoaId: f.idosoPessoa, papel: "IDOSO" });
      assert.equal(de_novo.status, 409);
      const volta = await request(app).post(url).set(as("gestor")).send({ pessoaId: f.voluntario, papel: "VOLUNTARIO" });
      assert.equal(volta.status, 201);
      assert.equal(volta.body.status, "INSCRITO");
      const dup = await request(app).post(url).set(as("gestor")).send({ pessoaId: f.voluntario, papel: "VOLUNTARIO" });
      assert.equal(dup.status, 409);
    });
    it("não deixa reduzir a capacidade abaixo do que já está inscrito", async () => {
      await request(app).post(`/api/eventos/${f.evento}/participantes`).set(as("gestor")).send({ pessoaId: f.voluntario, papel: "VOLUNTARIO" });
      const r = await request(app).patch(`/api/eventos/${f.evento}`).set(as("gestor")).send({ capacidade: 1 });
      assert.equal(r.status, 422);
    });
    it("exige motivo para cancelar e grava a mudança", async () => {
      const sem = await request(app).patch(`/api/eventos/${f.evento}`).set(as("gestor")).send({ status: "CANCELADO" });
      assert.equal(sem.status, 422);
      const com = await request(app).patch(`/api/eventos/${f.evento}`).set(as("gestor")).send({ status: "CANCELADO", motivoCancelamento: "Chuva forte" });
      assert.equal(com.status, 200, JSON.stringify(com.body));
      assert.equal(com.body.status, "CANCELADO");
      assert.equal(com.body.motivo_cancelamento, "Chuva forte");
    });
    it("devolve 404 para evento inexistente", async () => assert.equal((await request(app).get("/api/eventos/999999999").set(as("gestor"))).status, 404));
  });

  describe("calendário (US-099)", () => {
    it("mostra eventos e atendimentos autorizados, com filtros", async () => {
      const r = await request(app).get(`/api/calendario?inicio=${dia(-10)}&fim=${dia(10)}`).set(as("gestor"));
      assert.equal(r.status, 200);
      const origens = new Set(r.body.data.map((x) => x.origem));
      assert.ok(origens.has("EVENTO") && origens.has("ATENDIMENTO"), [...origens].join());
      const so = await request(app).get(`/api/calendario?inicio=${dia(-10)}&fim=${dia(10)}&origens=EVENTO`).set(as("gestor"));
      assert.ok(so.body.data.length >= 1 && so.body.data.every((x) => x.origem === "EVENTO"));
      assert.equal((await request(app).get(`/api/calendario?inicio=${dia(10)}&fim=${dia(-10)}`).set(as("gestor"))).status, 422);
    });
  });

  describe("dashboard (US-119..124, 128)", () => {
    it("calcula o período na hora, respeitando permissões", async () => {
      const r = await request(app).get(`/api/dashboard/periodo?inicio=${dia(-30)}&fim=${dia(0)}`).set(as("gestor"));
      assert.equal(r.status, 200);
      assert.equal(r.body.data.length, 26);
      const idosos = r.body.data.find((x) => x.indicador_codigo === "IDOSOS_ATIVOS");
      assert.ok(idosos.valor >= 1);
      const realizados = r.body.data.find((x) => x.indicador_codigo === "ATENDIMENTOS_REALIZADOS");
      assert.ok(realizados.valor >= 1);
      assert.equal((await request(app).get(`/api/dashboard/periodo?inicio=${dia(0)}&fim=${dia(-30)}`).set(as("gestor"))).status, 422);
    });
    it("grava o histórico e o expõe no dashboard geral e por indicador", async () => {
      assert.equal((await request(app).post("/api/dashboard/indicadores/atualizar").set(as("leitor")).send({ inicio: dia(-30), fim: dia(0) })).status, 403);
      const at = await request(app).post("/api/dashboard/indicadores/atualizar").set(as("gestor")).send({ inicio: dia(-30), fim: dia(0) });
      assert.equal(at.status, 200);
      assert.equal(at.body.gravados, 26);
      const g = await request(app).get("/api/dashboard/geral").set(as("gestor"));
      assert.equal(g.body.data.length, 26);
      assert.ok(g.body.data.every((x) => x.valor !== null));
      const hist = await request(app).get("/api/dashboard/indicadores/idosos_ativos/historico").set(as("gestor"));
      assert.equal(hist.status, 200);
      assert.ok(hist.body.data.length >= 1);
      assert.equal((await request(app).get("/api/dashboard/indicadores/NAO_EXISTE/historico").set(as("gestor"))).status, 404);
    });
    it("documenta a origem de cada indicador (US-128)", async () => {
      const r = await request(app).get("/api/dashboard/indicadores").set(as("leitor"));
      assert.equal(r.body.data.length, 26);
      for (const i of r.body.data) assert.ok(i.definicao && i.fontes && i.regra_periodo, i.codigo);
    });
  });

  describe("relatórios (US-100, 125, 126)", () => {
    it("gera os relatórios gerenciais", async () => {
      const ev = await request(app).get(`/api/relatorios/eventos?inicio=${dia(-5)}&fim=${dia(10)}`).set(as("gestor"));
      assert.equal(ev.status, 200);
      assert.ok(ev.body.geradoEm && ev.body.total >= 1);
      const at = await request(app).get(`/api/relatorios/atendimentos?inicio=${dia(-10)}&fim=${dia(0)}&status=realizado`).set(as("gestor"));
      assert.ok(at.body.data.some((x) => x.idoso_id === f.idoso && x.origem === "MEDICINA"));
      const pt = await request(app).get(`/api/relatorios/pessoas-tarefas?inicio=${dia(-30)}&fim=${dia(0)}`).set(as("gestor"));
      assert.ok(pt.body.data.some((x) => x.profissional_id === f.prof));
      assert.ok(pt.body.ativosPorVinculo.some((x) => x.vinculo === "FUNCIONARIO"));
    });
    it("exporta CSV só com permissão de exportação", async () => {
      const csv = await request(app).get(`/api/relatorios/eventos?inicio=${dia(-5)}&fim=${dia(10)}&formato=csv`).set(as("gestor"));
      assert.equal(csv.status, 200);
      assert.match(csv.headers["content-type"], /text\/csv/);
      assert.match(csv.text, /Evento;Categoria/);
      assert.equal((await request(app).get(`/api/relatorios/eventos?inicio=${dia(-5)}&fim=${dia(10)}&formato=csv`).set(as("leitor"))).status, 403);
    });
    it("mantém relatórios manuais e valida o período", async () => {
      const base = { titulo: `Relatório mensal ${sufixo}`, categoria: "institucional", conteudo: "Texto do relatório." };
      const send = (b) => request(app).post("/api/relatorios/manuais").set(as("gestor")).send(b);
      assert.equal((await send({ ...base, referenciaInicio: dia(-5) })).status, 422);
      assert.equal((await send({ ...base, referenciaInicio: dia(-1), referenciaFim: dia(-5) })).status, 422);
      assert.equal((await send({ ...base, categoria: "outra" })).status, 422);
      const ok = await send({ ...base, referenciaInicio: dia(-5), referenciaFim: dia(-1) });
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
      assert.equal(ok.body.criado_por_nome, `Gestor G5 ${sufixo}`);
      const up = await request(app).patch(`/api/relatorios/manuais/${ok.body.id}`).set(as("gestor")).send({ observacoes: "Revisado" });
      assert.equal(up.body.observacoes, "Revisado");
      assert.equal((await request(app).patch(`/api/relatorios/manuais/${ok.body.id}`).set(as("gestor")).send({ referenciaFim: null })).status, 422);
      assert.equal((await request(app).get("/api/relatorios/manuais?categoria=institucional").set(as("leitor"))).body.data.length >= 1, true);
      assert.equal((await request(app).delete(`/api/relatorios/manuais/${ok.body.id}`).set(as("gestor"))).status, 204);
      assert.equal((await request(app).get(`/api/relatorios/manuais/${ok.body.id}`).set(as("gestor"))).status, 404);
    });
    it("salva filtros recorrentes por usuário", async () => {
      const body = { nome: `Mensal ${sufixo}`, moduloCodigo: "relatorios", tipoRelatorio: "atendimentos", filtros: { status: "REALIZADO" }, campos: ["data", "idoso"], periodicidadeCron: "0 8 1 * *" };
      const c = await request(app).post("/api/relatorios/salvos").set(as("gestor")).send(body);
      assert.equal(c.status, 201, JSON.stringify(c.body));
      assert.equal((await request(app).post("/api/relatorios/salvos").set(as("gestor")).send(body)).status, 409);
      assert.equal((await request(app).get("/api/relatorios/salvos").set(as("gestor"))).body.data.length, 1);
      assert.equal((await request(app).get("/api/relatorios/salvos").set(as("leitor"))).body.data.length, 0);
      assert.equal((await request(app).delete(`/api/relatorios/salvos/${c.body.id}`).set(as("leitor"))).status, 403);
      assert.equal((await request(app).delete(`/api/relatorios/salvos/${c.body.id}`).set(as("gestor"))).status, 204);
    });
  });

  describe("exportações com arquivo (US-125/127/128)", () => {
    const planilha = async (buffer) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buffer); return wb; };
    const baixar = (id, quem = "gestor") => request(app).get(`/api/exportacoes/${id}/download`).set(as(quem)).buffer(true).parse(binario);

    it("gera Excel com o relatório e a aba de indicadores, e registra o arquivo", async () => {
      const c = await request(app).post("/api/exportacoes").set(as("gestor"))
        .send({ relatorio: "atendimentos", formato: "xlsx", inicio: dia(-10), fim: dia(0), filtros: { status: "realizado" } });
      assert.equal(c.status, 201, JSON.stringify(c.body));
      assert.equal(c.body.status, "CONCLUIDA");
      assert.ok(c.body.indicadores_congelados > 0 && c.body.arquivo_id && c.body.concluida_em);
      assert.equal(c.body.download, `/api/exportacoes/${c.body.id}/download`);
      const d = await baixar(c.body.id);
      assert.equal(d.status, 200);
      assert.match(d.headers["content-type"], /spreadsheetml/);
      assert.match(d.headers["content-disposition"], /atendimentos_.*\.xlsx/);
      const wb = await planilha(d.body);
      assert.deepEqual(wb.worksheets.map((w) => w.name), ["Relatório", "Indicadores"]);
      const aba = wb.getWorksheet("Relatório");
      assert.deepEqual(aba.getRow(5).values.slice(1), ["Data", "Idoso", "Atendimento", "Profissional", "Origem", "Situação"]);
      const linhas = [];
      aba.eachRow((row, n) => { if (n >= 6) linhas.push(row.values.slice(1)); });
      const minha = linhas.find((l) => l[1] === `Idoso G5 ${sufixo}`);
      assert.ok(minha, "o atendimento do idoso de teste está na planilha");
      assert.equal(minha[5], "Realizado");
      assert.ok(linhas.every((l) => l[5] === "Realizado"), "o filtro de situação foi aplicado");
      assert.equal(wb.getWorksheet("Indicadores").rowCount - 5, c.body.indicadores_congelados);
      const reg = await pool.query("SELECT a.sha256, a.tamanho_bytes, a.classificacao FROM grupo1.arquivos a WHERE a.id = $1", [c.body.arquivo_id]);
      assert.equal(reg.rows[0].sha256, createHash("sha256").update(d.body).digest("hex"));
      assert.equal(Number(reg.rows[0].tamanho_bytes), d.body.length);
      assert.equal(reg.rows[0].classificacao, "RESTRITO");
      const det = await request(app).get(`/api/exportacoes/${c.body.id}`).set(as("gestor"));
      assert.equal(det.body.arquivo_nome, c.body.arquivo.nome);
      assert.equal(det.body.indicadores.length, c.body.indicadores_congelados);
    });

    it("gera PDF válido com várias páginas quando a tabela é grande", async () => {
      const pdf = await request(app).get(`/api/relatorios/atendimentos?inicio=${dia(-10)}&fim=${dia(0)}&formato=pdf`).set(as("gestor")).buffer(true).parse(binario);
      assert.equal(pdf.status, 200);
      assert.equal(pdf.headers["content-type"], "application/pdf");
      assert.ok(pdf.headers["x-exportacao-id"]);
      assert.equal(pdf.body.subarray(0, 5).toString(), "%PDF-");
      assert.match(pdf.body.subarray(-16).toString(), /%%EOF/);
      assert.ok(pdf.body.length > 2000);
      f.pdf = pdf.body;
    });

    it("usa só os campos pedidos e aceita CSV e JSON", async () => {
      const x = await request(app).post("/api/exportacoes?baixar=true").set(as("gestor"))
        .send({ relatorio: "eventos", formato: "XLSX", inicio: dia(-5), fim: dia(10), campos: ["titulo", "status"] }).buffer(true).parse(binario);
      assert.equal(x.status, 200);
      const aba = (await planilha(x.body)).getWorksheet("Relatório");
      assert.deepEqual(aba.getRow(5).values.slice(1), ["Evento", "Situação"]);
      const csv = await request(app).post("/api/exportacoes?baixar=true").set(as("gestor")).send({ relatorio: "pessoas-tarefas", formato: "csv", inicio: dia(-30), fim: dia(0) });
      assert.match(csv.headers["content-type"], /text\/csv/);
      assert.match(csv.text, /^\ufeffPessoa;Vínculo;Cargo;Pendentes/);
      const json = await request(app).post("/api/exportacoes").set(as("gestor")).send({ relatorio: "indicadores", formato: "JSON", inicio: dia(-30), fim: dia(0) });
      const dl = await baixar(json.body.id);
      const corpo = JSON.parse(dl.body.toString());
      assert.equal(corpo.relatorio, "indicadores");
      assert.equal(corpo.dados.length, json.body.indicadores_congelados);
      assert.ok(corpo.dados.every((i) => i.definicao && i.regra_periodo));
    });

    it("recusa pedidos inválidos", async () => {
      const post = (b, quem = "gestor") => request(app).post("/api/exportacoes").set(as(quem)).send({ inicio: dia(-5), fim: dia(0), formato: "PDF", ...b });
      assert.equal((await post({ formato: "DOC" })).status, 422);
      assert.equal((await post({ relatorio: "inexistente" })).status, 422);
      const campos = await post({ relatorio: "eventos", campos: ["senha"] });
      assert.equal(campos.status, 422);
      assert.match(JSON.stringify(campos.body), /Campos inexistentes/);
      assert.equal((await post({ fim: dia(-9) })).status, 422);
      assert.equal((await post({}, "leitor")).status, 403);
      assert.equal((await request(app).get(`/api/relatorios/eventos?formato=pdf`).set(as("gestor"))).status, 422);
    });

    it("só o dono baixa o arquivo, e arquivo sumido ou adulterado é detectado", async () => {
      const c = await request(app).post("/api/exportacoes").set(as("gestor")).send({ relatorio: "eventos", formato: "CSV", inicio: dia(-5), fim: dia(10) });
      assert.equal((await baixar(c.body.id, "leitor")).status, 403);
      const outra = await pool.query("SELECT id FROM grupo1.exportacoes WHERE usuario_id <> $1 LIMIT 1", [f.gestor.id]);
      if (outra.rows[0]) assert.equal((await baixar(outra.rows[0].id)).status, 404);
      const chave = (await pool.query("SELECT a.chave_armazenamento k FROM grupo1.arquivos a WHERE id = $1", [c.body.arquivo_id])).rows[0].k;
      const { writeFileSync, rmSync: rm } = await import("node:fs");
      const caminho = path.join(armazenamento, chave);
      writeFileSync(caminho, "adulterado");
      assert.equal((await baixar(c.body.id)).status, 500);
      rm(caminho);
      assert.equal((await baixar(c.body.id)).status, 410);
    });

    it("lista as exportações do usuário com o link de download", async () => {
      const r = await request(app).get("/api/exportacoes").set(as("gestor"));
      assert.ok(r.body.data.length >= 4);
      assert.ok(r.body.data.filter((e) => e.status === "CONCLUIDA").every((e) => e.download));
    });
  });

  describe("camada de IA (AI-002..005)", () => {
    it("só expõe indicadores com política aprovada", async () => {
      const politica = (permitido) => request(app).put("/api/ia/politicas").set(as("gestor")).send({ moduloCodigo: "idosos", recurso: "indicadores", permitido });
      assert.equal((await politica(false)).status, 200);
      const antes = await request(app).get("/api/ia/indicadores-autorizados").set(as("gestor"));
      assert.equal(antes.body.data.filter((x) => x.modulo_codigo === "idosos").length, 0);
      assert.equal((await request(app).put("/api/ia/politicas").set(as("leitor")).send({ moduloCodigo: "idosos", recurso: "indicadores", permitido: true })).status, 403);
      const p = await request(app).put("/api/ia/politicas").set(as("gestor")).send({ moduloCodigo: "idosos", recurso: "indicadores", permitido: true, camposPermitidos: ["valor"], mascaramento: { pessoa: "omitir" } });
      assert.equal(p.status, 200, JSON.stringify(p.body));
      const depois = await request(app).get("/api/ia/indicadores-autorizados").set(as("gestor"));
      assert.ok(depois.body.data.some((x) => x.modulo_codigo === "idosos"));
      assert.ok((await request(app).get("/api/ia/politicas").set(as("gestor"))).body.data.length >= 1);
    });
    it("lista tendências com o aviso de insight estatístico", async () => {
      const r = await request(app).get("/api/ia/tendencias?apenasAnormais=true").set(as("gestor"));
      assert.equal(r.status, 200);
      assert.ok(Array.isArray(r.body.data));
    });
    it("registra feedback sem alterar o insight", async () => {
      const antes = await request(app).get("/api/ia/insights").set(as("gestor"));
      const ins = antes.body.data.find((x) => x.id === f.insight);
      assert.equal(ins.uteis, 0);
      const r = await request(app).put(`/api/ia/insights/${f.insight}/feedback`).set(as("gestor")).send({ util: true, observacao: "Ajudou" });
      assert.equal(r.status, 200);
      await request(app).put(`/api/ia/insights/${f.insight}/feedback`).set(as("gestor")).send({ util: false });
      const depois = (await request(app).get("/api/ia/insights").set(as("gestor"))).body.data.find((x) => x.id === f.insight);
      assert.equal(depois.uteis, 0);
      assert.equal(depois.nao_uteis, 1);
      assert.equal(depois.resposta, "Resumo de teste");
      assert.equal((await request(app).put(`/api/ia/insights/${f.insight}/feedback`).set(as("leitor")).send({ util: true })).status, 403);
    });
  });
});
