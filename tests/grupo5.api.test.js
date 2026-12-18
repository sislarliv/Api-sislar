// Testes do Grupo 5 (eventos, calendário, dashboard, relatórios, exportações e IA).
// Exigem um banco descartável com sql/schema.sql + sql/grupo5_eventos.sql + sql/grupo5_relatorios.sql aplicados
// (grupo2/grupo3 são opcionais: sem eles os indicadores deles ficam "indisponíveis"):
//   G5_TEST_DATABASE_URL=postgres://... node --test tests/grupo5.api.test.js
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import express from "express";
import request from "supertest";
import { createPool, setPool } from "../src/grupo5/db.js";
import { createGrupo5Router } from "../src/grupo5/router.js";

const url = process.env.G5_TEST_DATABASE_URL;
const storageDir = url ? mkdtempSync(path.join(tmpdir(), "g5-arquivos-")) : null;
if (storageDir) process.env.G5_STORAGE_DIR = storageDir;
const sufixo = Date.now().toString(36);
const U = `g5t${sufixo}`;   // usuário ativo (responsável)
const U2 = `g5i${sufixo}`;  // usuário inativo
const PAC = `g5p${sufixo}`; // idoso (public.patients)
const MODULO_TESTE = `g5-test-${sufixo}`;
const diaTeste = new Date(Date.UTC(2000, 0, 1) + (Math.floor(Date.now() / 1000) % 30000) * 86400000);
const inicioTeste = diaTeste.toISOString().slice(0, 10);
const fimTeste = new Date(diaTeste.getTime() + 86400000).toISOString().slice(0, 10);
const P = `inicio=${inicioTeste}&fim=${fimTeste}`;
const bin = (res, cb) => { const p = []; res.on("data", (c) => p.push(c)); res.on("end", () => cb(null, Buffer.concat(p))); };
const PERMS = ["modulo.dashboard", "modulo.relatorios", "relatorio.generate", "relatorio.export", "relatorio.manage", "ia.view", "ia.feedback",
  "usuarios.manage", "modulo.idosos", "modulo.visitas", "modulo.emergencias", "evento.view", "evento.manage", "evento.participantes.view", "evento.participantes.manage"];
const usuarios = {
  gestor: { id: U, name: `Ana ${sufixo}`, email: `${U}@teste.local`, permissions: PERMS },
  leitor: { id: U, name: `Ana ${sufixo}`, email: `${U}@teste.local`, permissions: ["evento.view", "modulo.dashboard"] },
};

function montar() {
  const requireAuth = (req, res, next) => {
    const user = usuarios[req.headers["x-user"]];
    if (!user) { res.status(401).json({ error: { message: "Não autenticado." } }); return; }
    req.user = user; next();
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
  let pool; let api; let id; let pid; let salvo; let insightId;
  const as = (w) => ({ "x-user": w });
  const corpo = (o = {}) => ({
    titulo: "Tarde de convivência", descricao: "Música e lanche.", local: "Salão",
    inicio: "2026-12-19T14:00:00-03:00", fim: "2026-12-19T16:00:00-03:00",
    status: "PLANEJADO", categoria: "CONVIVENCIA", responsavelIds: [U], papeisPermitidos: ["IDOSO"],
    capacidade: 2, programacao: [{ horario: "14:00", titulo: "Acolhida" }], ...o,
  });

  before(async () => {
    pool = createPool(url);
    setPool(pool);
    api = request(montar());
    await pool.query(`INSERT INTO public.users (id, name, email, password_hash, role_label, sector) VALUES ($1, $2, $3, repeat('x', 30), 'Enfermeira', 'Saúde')`,
      [U, `Ana ${sufixo}`, `${U}@teste.local`]);
    await pool.query(`INSERT INTO public.users (id, name, email, password_hash, role_label, sector, active) VALUES ($1, 'Inativo', $2, repeat('x', 30), 'Voluntário', 'Social', false)`,
      [U2, `${U2}@teste.local`]);
    await pool.query(`INSERT INTO public.patients (id, code, name, treatment, sex, birth_date, admission_date, wing, room, bed, status)
                      VALUES ($1, $1, $2, 'Sra.', 'F', '1940-01-01', '2020-01-01', 'A', '1', '1', 'estavel')`, [PAC, `Idoso ${sufixo}`]);
  });

  after(async () => {
    try {
      await pool.query("DELETE FROM grupo5.eventos WHERE criado_por = $1", [U]);
      await pool.query("DELETE FROM grupo5.relatorios_manuais WHERE criado_por = $1", [U]);
      await pool.query("DELETE FROM grupo5.relatorios_salvos WHERE usuario_id = $1", [U]);
      await pool.query("DELETE FROM grupo5.exportacoes WHERE usuario_id = $1", [U]);
      await pool.query("DELETE FROM grupo5.arquivos WHERE enviado_por = $1", [U]);
      await pool.query("DELETE FROM grupo5.insights_ia WHERE solicitado_por = $1", [U]);
      await pool.query("DELETE FROM grupo5.politicas_ia WHERE aprovado_por = $1", [U]);
      await pool.query("DELETE FROM grupo5.indicador_valores WHERE calculado_por = $1", [U]);
      await pool.query("DELETE FROM public.visits WHERE patient_id = $1", [PAC]);
      await pool.query("DELETE FROM public.patients WHERE id = $1", [PAC]);
      await pool.query("DELETE FROM public.users WHERE id = ANY($1)", [[U, U2]]);
    } finally {
      try {
        await pool.end();
      } finally {
        if (storageDir) rmSync(storageDir, { recursive: true, force: true });
      }
    }
  });

  it("GET /categorias -> 200 com 5 categorias", async () => {
    const r = await api.get("/api/eventos/categorias").set(as("leitor"));
    assert.equal(r.status, 200); assert.equal(r.body.data.length, 5);
  });
  it("GET /eventos vazio -> 200", async () => {
    const r = await api.get("/api/eventos").set(as("leitor"));
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.ok(Array.isArray(r.body.data));
  });
  it("POST /eventos válido (responsável em texto) -> 201 com responsável em texto", async () => {
    const r = await api.post("/api/eventos").set(as("gestor")).send(corpo());
    assert.equal(r.status, 201, JSON.stringify(r.body));
    id = r.body.id;
    assert.equal(r.body.responsaveis[0].id, U); assert.equal(r.body.responsaveis[0].nome, `Ana ${sufixo}`);
    assert.equal(r.body.categoria, "CONVIVENCIA");
  });
  it("POST sem permissão -> 403", async () => {
    assert.equal((await api.post("/api/eventos").set(as("leitor")).send(corpo())).status, 403);
  });
  it("POST sem login -> 401", async () => {
    assert.equal((await api.post("/api/eventos").send(corpo())).status, 401);
  });
  it("POST responsável inexistente -> 422 citando o id", async () => {
    const r = await api.post("/api/eventos").set(as("gestor")).send(corpo({ responsavelIds: ["nao-existe"] }));
    assert.equal(r.status, 422); assert.match(JSON.stringify(r.body), /nao-existe/);
  });
  it("POST responsável inativo -> 422", async () => {
    assert.equal((await api.post("/api/eventos").set(as("gestor")).send(corpo({ responsavelIds: [U2] }))).status, 422);
  });
  it("POST fim antes do início -> 422", async () => {
    assert.equal((await api.post("/api/eventos").set(as("gestor")).send(corpo({ fim: "2026-12-19T13:00:00-03:00" }))).status, 422);
  });
  it("POST CANCELADO sem motivo -> 422", async () => {
    assert.equal((await api.post("/api/eventos").set(as("gestor")).send(corpo({ status: "CANCELADO" }))).status, 422);
  });
  it("POST categoria inexistente -> 422", async () => {
    assert.equal((await api.post("/api/eventos").set(as("gestor")).send(corpo({ categoria: "XYZ" }))).status, 422);
  });
  it("POST JSON quebrado -> 400", async () => {
    const r = await api.post("/api/eventos").set(as("gestor")).set("Content-Type", "application/json").send('{"titulo": g2u00}');
    assert.equal(r.status, 400);
  });
  it("GET /eventos lista o criado, GET /:id traz programação e histórico", async () => {
    const l = await api.get("/api/eventos").set(as("leitor"));
    assert.ok(l.body.data.some((e) => e.id === id));
    const d = await api.get(`/api/eventos/${id}`).set(as("leitor"));
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.programacao[0].horario, "14:00"); assert.equal(d.body.historico[0].acao, "CRIACAO");
  });
  it("GET /:id inexistente -> 404", async () => {
    assert.equal((await api.get("/api/eventos/999999").set(as("leitor"))).status, 404);
  });
  it("PATCH muda título e status", async () => {
    const r = await api.patch(`/api/eventos/${id}`).set(as("gestor")).send({ titulo: "Novo título", status: "CONFIRMADO" });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.titulo, "Novo título"); assert.equal(r.body.status, "CONFIRMADO");
  });
  it("Calendário traz o evento e as visitas (se o perfil vê visitas)", async () => {
    await pool.query(`INSERT INTO public.visits (patient_id, visitor_name, relation, visit_type, status, visit_start_at, visit_end_at, created_by)
                      VALUES ($1, 'Maria Visita', 'Filho(a)', 'agendada', 'agendada', '2026-12-20T10:00:00-03:00', '2026-12-20T11:00:00-03:00', $2)`, [PAC, U]);
    let r = await api.get("/api/calendario?inicio=2026-12-01&fim=2026-12-31").set(as("gestor"));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(r.body.data.some((e) => e.origem === "EVENTO" && e.origem_id === String(id)));
    assert.ok(r.body.data.some((e) => e.origem === "VISITA" && e.idoso_id === PAC));
    r = await api.get(`/api/calendario?inicio=2026-12-01&fim=2026-12-31&origens=EVENTO`).set(as("leitor"));
    assert.ok(r.body.data.length >= 1 && r.body.data.every((e) => e.origem === "EVENTO"));
    r = await api.get("/api/calendario?inicio=2026-12-01&fim=2026-12-31").set(as("leitor"));
    assert.ok(r.body.data.every((e) => e.origem !== "VISITA"), "leitor sem modulo.visitas não vê visitas");
  });
  // participantes
  it("Inscrever idoso (p01) -> 201", async () => {
    const r = await api.post(`/api/eventos/${id}/participantes`).set(as("gestor")).send({ papel: "IDOSO", referenciaId: PAC });
    assert.equal(r.status, 201, JSON.stringify(r.body)); assert.equal(r.body.nome, `Idoso ${sufixo}`); pid = r.body.id;
  });
  it("Papel não permitido (CONVIDADO) -> 422", async () => {
    assert.equal((await api.post(`/api/eventos/${id}/participantes`).set(as("gestor")).send({ papel: "CONVIDADO", nome: "João" })).status, 422);
  });
  it("Idoso inexistente -> 422", async () => {
    assert.equal((await api.post(`/api/eventos/${id}/participantes`).set(as("gestor")).send({ papel: "IDOSO", referenciaId: "zzz" })).status, 422);
  });
  it("Listar participantes", async () => {
    const r = await api.get(`/api/eventos/${id}/participantes`).set(as("gestor"));
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.ok(r.body.data.some((e) => String(e.id ?? e.origemId ?? "").length));
  });
  it("PATCH presença e DELETE (cancela, preserva histórico)", async () => {
    const p = await api.patch(`/api/eventos/${id}/participantes/${pid}`).set(as("gestor")).send({ status: "PRESENTE" });
    assert.equal(p.status, 200, JSON.stringify(p.body)); assert.equal(p.body.status, "PRESENTE");
    assert.equal((await api.delete(`/api/eventos/${id}/participantes/${pid}`).set(as("gestor"))).status, 204);
  });


  it("dashboard geral", async () => { const r = await api.get("/api/dashboard/geral").set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body)); assert.ok(r.body.data.length>0); });
  it("dashboard geral leitor (poucos módulos)", async () => { const r = await api.get("/api/dashboard/geral").set(as("leitor")); assert.equal(r.status,200,JSON.stringify(r.body)); });
  it("dashboard periodo", async () => { const r = await api.get("/api/dashboard/periodo?"+P).set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body)); const i=r.body.data.find(x=>x.indicador_codigo==="IDOSOS_ATIVOS"); assert.ok(i, "IDOSOS_ATIVOS"); });
  it("indicadores", async () => { const r = await api.get("/api/dashboard/indicadores").set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body)); assert.equal(r.body.data.length,26); });
  it("atualizar indicadores + historico", async () => {
    let r = await api.post("/api/dashboard/indicadores/atualizar").set(as("gestor")).send({inicio:"2026-01-01",fim:"2026-12-31"}); assert.equal(r.status,200,JSON.stringify(r.body));
    r = await api.get("/api/dashboard/indicadores/IDOSOS_ATIVOS/historico").set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body)); assert.ok(r.body.data.length>=1);
    r = await api.get("/api/dashboard/indicadores/NAO_EXISTE/historico").set(as("gestor")); assert.equal(r.status,404);
    r = await api.get("/api/dashboard/geral").set(as("gestor")); assert.ok(r.body.data.some(x=>x.valor!==null));
  });
  it("relatorios eventos/atendimentos/pessoas-tarefas json", async () => {
    for (const n of ["eventos","atendimentos","pessoas-tarefas"]) { const r = await api.get(`/api/relatorios/${n}?${P}`).set(as("gestor")); assert.equal(r.status,200,n+JSON.stringify(r.body)); }
  });
  it("manuais CRUD", async () => {
    let r = await api.post("/api/relatorios/manuais").set(as("gestor")).send({titulo:"Rel teste",categoria:"eventos",conteudo:"texto"}); assert.equal(r.status,201,JSON.stringify(r.body)); assert.equal(r.body.criado_por_nome,`Ana ${sufixo}`); const eid=r.body.id;
    r = await api.get("/api/relatorios/manuais").set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body)); assert.ok(r.body.data.some((m) => m.id === eid));
    r = await api.patch(`/api/relatorios/manuais/${eid}`).set(as("gestor")).send({titulo:"Novo título"}); assert.equal(r.status,200,JSON.stringify(r.body)); assert.equal(r.body.titulo,"Novo título");
    r = await api.get(`/api/relatorios/manuais/${eid}`).set(as("gestor")); assert.equal(r.status,200);
    r = await api.delete(`/api/relatorios/manuais/${eid}`).set(as("gestor")); assert.equal(r.status,204);
  });
  it("salvos CRUD", async () => {
    let r = await api.post("/api/relatorios/salvos").set(as("gestor")).send({nome:"Meu",moduloCodigo:"eventos",tipoRelatorio:"eventos",filtros:{},campos:[]}); assert.equal(r.status,201,JSON.stringify(r.body)); salvo=r.body.id;
    r = await api.get("/api/relatorios/salvos").set(as("gestor")); assert.equal(r.body.data.length,1);
    r = await api.patch(`/api/relatorios/salvos/${salvo}`).set(as("gestor")).send({nome:"Meu2"}); assert.equal(r.status,200,JSON.stringify(r.body));
  });
  it("exportações PDF/XLSX/CSV/JSON via relatório", async () => {
    for (const [fmt, mag] of [["pdf","%PDF"],["xlsx","PK"],["csv",null],["json",null]]) {
      const r = await api.get(`/api/relatorios/eventos?${P}&formato=${fmt}`).set(as("gestor")).buffer(true).parse(bin);
      assert.equal(r.status,200,fmt+" "+r.body.toString().slice(0,300)); if (mag) assert.equal(r.body.subarray(0,mag.length).toString(),mag); 
    }
  });
  it("POST /exportacoes + get + download + lista", async () => {
    let r = await api.post("/api/exportacoes").set(as("gestor")).send({relatorio:"indicadores",formato:"CSV",inicio:"2026-01-01",fim:"2026-12-31",relatorioSalvoId:salvo}); assert.equal(r.status,201,JSON.stringify(r.body)); const eid=r.body.id;
    r = await api.get(`/api/exportacoes/${eid}`).set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body)); assert.ok(r.body.indicadores.length>0);
    r = await api.get(`/api/exportacoes/${eid}/download`).set(as("gestor")).buffer(true).parse(bin); assert.equal(r.status,200,r.body.toString().slice(0,200));
    r = await api.get("/api/exportacoes").set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body)); assert.ok(r.body.data.length >= 1);
    r = await api.post("/api/exportacoes").set(as("gestor")).send({relatorio:"pessoas-tarefas",formato:"XLSX",inicio:"2026-01-01",fim:"2026-12-31"}); assert.equal(r.status,201,JSON.stringify(r.body));
  });
  it("IA: tendências, autorizados, políticas, insights, feedback", async () => {
    let r = await api.get("/api/ia/tendencias").set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body));
    r = await api.get("/api/ia/indicadores-autorizados").set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body)); assert.equal(r.body.data.length,0);
    r = await api.put("/api/ia/politicas").set(as("gestor")).send({moduloCodigo:MODULO_TESTE,recurso:"indicadores",permitido:true,camposPermitidos:[],mascaramento:{}}); assert.equal(r.status,200,JSON.stringify(r.body));
    r = await api.get("/api/ia/politicas").set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body)); assert.equal(r.body.data.find((p) => p.modulo_codigo === MODULO_TESTE)?.aprovado_por_nome,`Ana ${sufixo}`);
    r = await api.get("/api/ia/insights").set(as("gestor")); assert.equal(r.status,200,JSON.stringify(r.body));
    insightId = (await pool.query("INSERT INTO grupo5.insights_ia (solicitado_por,tipo,resposta,modelo,periodo_inicio,periodo_fim,fontes_autorizadas,politicas_aplicadas) VALUES ($1,'RESUMO','r','m',now()-interval '1 day',now(),'[]','[]') RETURNING id", [U])).rows[0].id;
    r = await api.put(`/api/ia/insights/${insightId}/feedback`).set(as("gestor")).send({util:true}); assert.equal(r.status,200,JSON.stringify(r.body));
    r = await api.get("/api/ia/insights").set(as("gestor")); assert.equal(r.body.data[0].uteis,1);
  });
  it("sem permissão → 403 / sem login → 401", async () => {
    assert.equal((await api.get("/api/ia/tendencias").set(as("leitor"))).status,403);
    assert.equal((await api.get("/api/dashboard/geral")).status,401);
  });


});
