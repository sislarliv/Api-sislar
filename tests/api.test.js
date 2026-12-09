import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import request from "supertest";
import { app } from "../src/app.js";
import { prisma } from "../src/db/prisma.js";
import { prepare, shutdown } from "./prepare.js";

const password = "Sislar@2026";

async function token(email, senha = password) {
  const response = await request(app).post("/api/auth/login").send({ email, password: senha });
  assert.equal(response.status, 200);
  return response.body.token;
}

function auth(value) {
  return { Authorization: `Bearer ${value}` };
}

before(async () => {
  await prepare();
});

after(async () => {
  await shutdown();
});

describe("autenticação", () => {
  it("responde saúde do banco", async () => {
    const response = await request(app).get("/api/health");
    assert.equal(response.status, 200);
    assert.equal(response.body.database, "up");
  });

  it("publica a documentação OpenAPI", async () => {
    const spec = await request(app).get("/api/openapi.json");
    const docs = await request(app).get("/api/docs/");
    assert.equal(spec.status, 200);
    assert.equal(spec.body.openapi, "3.0.3");
    assert.equal(spec.body.paths["/api/auth/login"].post.summary, "Entrar");
    assert.equal(spec.body.paths["/api/visitas/{id}/saida"].patch.summary, "Registrar saída da visita");
    assert.equal(docs.status, 200);
    assert.match(docs.headers["content-type"], /html/);
    assert.match(docs.text, /SISLAR API/);
  });

  it("rejeita JSON quebrado", async () => {
    const response = await request(app).post("/api/auth/login").set("Content-Type", "application/json").send("{");
    assert.equal(response.status, 400);
  });

  it("rejeita e-mail vazio e senha vazia", async () => {
    const response = await request(app).post("/api/auth/login").send({ email: "nao-e-email", password: "" });
    assert.equal(response.status, 422);
  });

  it("não revela se o e-mail existe", async () => {
    const unknown = await request(app).post("/api/auth/login").send({ email: "ninguem@lardoirmaovelho.example", password: "senha-qualquer" });
    const wrong = await request(app).post("/api/auth/login").send({ email: "marta.lima@lardoirmaovelho.example", password: "errada" });
    assert.equal(unknown.status, 401);
    assert.equal(wrong.status, 401);
    assert.equal(unknown.body.error.message, wrong.body.error.message);
  });

  it("entra e devolve o perfil sem a senha", async () => {
    const response = await request(app).post("/api/auth/login").send({ email: "marta.lima@lardoirmaovelho.example", password });
    assert.equal(response.status, 200);
    assert.equal(response.body.user.passwordHash, undefined);
    assert.ok(response.body.user.permissions.includes("usuarios.manage"));
    const me = await request(app).get("/api/auth/eu").set(auth(response.body.token));
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, "marta.lima@lardoirmaovelho.example");
  });

  it("recusa rota sem token", async () => {
    const response = await request(app).get("/api/prontuarios");
    assert.equal(response.status, 401);
  });

  it("redefine a senha uma única vez", async () => {
    const asked = await request(app).post("/api/auth/recuperar-senha").send({ email: "helena.duarte@lardoirmaovelho.example" });
    assert.equal(asked.status, 200);
    assert.ok(asked.body.resetToken);
    const next = "NovaSenha@1";
    const changed = await request(app).post("/api/auth/redefinir-senha").send({ token: asked.body.resetToken, password: next });
    assert.equal(changed.status, 200);
    const again = await request(app).post("/api/auth/redefinir-senha").send({ token: asked.body.resetToken, password: "OutraSenha@2" });
    assert.equal(again.status, 400);
    const login = await request(app).post("/api/auth/login").send({ email: "helena.duarte@lardoirmaovelho.example", password: next });
    assert.equal(login.status, 200);
    const restored = await request(app).patch("/api/perfil/senha").set(auth(login.body.token)).send({ currentPassword: next, password });
    assert.equal(restored.status, 200);
  });

  it("não confirma e-mail desconhecido na recuperação", async () => {
    const response = await request(app).post("/api/auth/recuperar-senha").send({ email: "ausente@lardoirmaovelho.example" });
    assert.equal(response.status, 200);
    assert.equal(response.body.resetToken, undefined);
  });
});

describe("visitas", () => {
  it("lista visitas pela rota dedicada com autenticação", async () => {
    const admin = await token("marta.lima@lardoirmaovelho.example");
    const response = await request(app).get("/api/visitas").set(auth(admin));
    assert.equal(response.status, 200);
    assert.ok(Array.isArray(response.body.data));
  });

  it("permite à recepção cadastrar e consultar visitantes", async () => {
    const recepcao = await token("aline.barros@lardoirmaovelho.example");
    const created = await request(app)
      .post("/api/visitas/visitantes")
      .set(auth(recepcao))
      .send({
        name: "Visitante de Teste",
        phone: "+55 11 99999-0101",
        email: "VISITANTE.TESTE@example.com",
      });

    assert.equal(created.status, 201);
    assert.equal(created.body.name, "Visitante de Teste");
    assert.equal(created.body.phone, "+55 11 99999-0101");
    assert.equal(created.body.email, "visitante.teste@example.com");
    assert.equal(created.body.document, null);

    const list = await request(app)
      .get("/api/visitas/visitantes?q=Visitante%20de%20Teste")
      .set(auth(recepcao));
    assert.equal(list.status, 200);
    assert.ok(list.body.data.some((visitor) => visitor.id === created.body.id));
  });

  it("valida os dados e restringe o cadastro a usuários autorizados", async () => {
    const recepcao = await token("aline.barros@lardoirmaovelho.example");
    const invalid = await request(app)
      .post("/api/visitas/visitantes")
      .set(auth(recepcao))
      .send({ name: "Visitante sem telefone" });
    assert.equal(invalid.status, 422);

    const voluntario = await token("helena.duarte@lardoirmaovelho.example");
    const forbidden = await request(app)
      .get("/api/visitas/visitantes")
      .set(auth(voluntario));
    assert.equal(forbidden.status, 403);
  });

  it("agenda visita vinculando visitante e idoso sem registrar entrada", async () => {
    const recepcao = await token("aline.barros@lardoirmaovelho.example");
    const visitor = await request(app)
      .post("/api/visitas/visitantes")
      .set(auth(recepcao))
      .send({ name: "Visitante para Agendamento", phone: "11988887777" });
    assert.equal(visitor.status, 201);

    const response = await request(app)
      .post("/api/visitas/agendamentos")
      .set(auth(recepcao))
      .send({
        visitType: "individual",
        visitorId: visitor.body.id,
        patientId: "p01",
        scheduledAt: "2026-12-10T14:30:00-03:00",
        peopleCount: 2,
        notes: "Agendamento de teste",
      });

    assert.equal(response.status, 201);
    assert.equal(response.body.visitType, "individual");
    assert.equal(response.body.status, "pendente");
    assert.equal(response.body.visitorId, visitor.body.id);
    assert.equal(response.body.patientId, "p01");
    assert.equal(response.body.visitorName, "Visitante para Agendamento");
    assert.equal(response.body.peopleCount, 2);
    assert.equal(response.body.notes, "Agendamento de teste");
    assert.equal(response.body.arrivedAt, null);
    assert.equal(response.body.scheduledAt, "2026-12-10T17:30:00.000Z");

    const list = await request(app)
      .get("/api/visitas/agendamentos?page=1&limit=20")
      .set(auth(recepcao));
    assert.equal(list.status, 200);
    const listedVisit = list.body.data.find((visit) => visit.id === response.body.id);
    assert.equal(listedVisit.visitor.name, "Visitante para Agendamento");
    assert.equal(listedVisit.patient.id, "p01");
    assert.ok(listedVisit.patient.name);
  });

  it("recusa agendamento com visitante ou idoso inexistente e saída antes da entrada", async () => {
    const recepcao = await token("aline.barros@lardoirmaovelho.example");
    const visitor = await request(app)
      .post("/api/visitas/visitantes")
      .set(auth(recepcao))
      .send({ name: "Visitante para Validação", phone: "11988886666" });
    assert.equal(visitor.status, 201);

    const missingPatient = await request(app)
      .post("/api/visitas/agendamentos")
      .set(auth(recepcao))
      .send({
        visitType: "individual",
        visitorId: visitor.body.id,
        patientId: "idoso-inexistente",
        scheduledAt: "2026-12-10T14:30:00-03:00",
        peopleCount: 1,
      });
    assert.equal(missingPatient.status, 404);

    const scheduled = await request(app)
      .post("/api/visitas/agendamentos")
      .set(auth(recepcao))
      .send({
        visitType: "individual",
        visitorId: visitor.body.id,
        patientId: "p01",
        scheduledAt: "2026-12-10T14:30:00-03:00",
        peopleCount: 1,
      });
    assert.equal(scheduled.status, 201);

    const exit = await request(app)
      .patch(`/api/visitas/${scheduled.body.id}/saida`)
      .set(auth(recepcao));
    assert.equal(exit.status, 409);
  });

  it("registra e identifica visita geral sem vínculo a idoso", async () => {
    const recepcao = await token("aline.barros@lardoirmaovelho.example");
    const visitor = await request(app)
      .post("/api/visitas/visitantes")
      .set(auth(recepcao))
      .send({ name: "Visitante Geral", phone: "11988885555" });
    assert.equal(visitor.status, 201);

    const response = await request(app)
      .post("/api/visitas/gerais")
      .set(auth(recepcao))
      .send({ visitorId: visitor.body.id, notes: "Visita à instituição" });

    assert.equal(response.status, 201);
    assert.equal(response.body.visitType, "geral");
    assert.equal(response.body.patientId, null);
    assert.equal(response.body.visitorId, visitor.body.id);
    assert.equal(response.body.peopleCount, 1);
    assert.ok(response.body.arrivedAt);

    const listed = await request(app)
      .get("/api/visitas")
      .set(auth(recepcao));
    const generalVisit = listed.body.data.find((visit) => visit.id === response.body.id);
    assert.equal(generalVisit.visitType, "geral");
    assert.equal(generalVisit.patientId, null);
    assert.equal(generalVisit.status, "em_andamento");

    const exit = await request(app)
      .patch(`/api/visitas/${response.body.id}/saida`)
      .set(auth(recepcao));
    assert.equal(exit.status, 200);
    assert.equal(exit.body.status, "realizada");
    assert.ok(exit.body.leftAt);
  });

  it("controla status de agendamentos e audita cada transição", async () => {
    const recepcao = await token("aline.barros@lardoirmaovelho.example");
    const visitor = await request(app)
      .post("/api/visitas/visitantes")
      .set(auth(recepcao))
      .send({ name: "Visitante Status", phone: "11988884444" });
    assert.equal(visitor.status, 201);

    async function schedule() {
      return request(app)
        .post("/api/visitas/agendamentos")
        .set(auth(recepcao))
        .send({
          visitType: "individual",
          visitorId: visitor.body.id,
          patientId: "p01",
          scheduledAt: "2026-12-10T14:30:00-03:00",
          peopleCount: 1,
        });
    }

    const pendingApproval = await schedule();
    assert.equal(pendingApproval.status, 201);
    const approved = await request(app)
      .patch(`/api/visitas/agendamentos/${pendingApproval.body.id}/aprovar`)
      .set(auth(recepcao));
    assert.equal(approved.status, 200);
    assert.equal(approved.body.status, "aprovada");

    const approvalAudit = await prisma.audit_log.findFirst({
      where: { entity: "visita", entity_id: pendingApproval.body.id, action: "aprovar" },
    });
    assert.deepEqual(approvalAudit.payload, { statusAnterior: "pendente", statusNovo: "aprovada" });

    const cancelApproved = await request(app)
      .patch(`/api/visitas/agendamentos/${pendingApproval.body.id}/cancelar`)
      .set(auth(recepcao));
    assert.equal(cancelApproved.status, 409);

    const pendingRejection = await schedule();
    const rejected = await request(app)
      .patch(`/api/visitas/agendamentos/${pendingRejection.body.id}/recusar`)
      .set(auth(recepcao));
    assert.equal(rejected.status, 200);
    assert.equal(rejected.body.status, "recusada");

    const pendingCancellation = await schedule();
    const cancelled = await request(app)
      .patch(`/api/visitas/agendamentos/${pendingCancellation.body.id}/cancelar`)
      .set(auth(recepcao));
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.status, "cancelada");

    const repeatedApproval = await request(app)
      .patch(`/api/visitas/agendamentos/${pendingCancellation.body.id}/aprovar`)
      .set(auth(recepcao));
    assert.equal(repeatedApproval.status, 409);
  });
});

describe("usuários e permissões", () => {
  it("voluntário não abre prontuário", async () => {
    const voluntario = await token("helena.duarte@lardoirmaovelho.example");
    const response = await request(app).get("/api/prontuarios").set(auth(voluntario));
    assert.equal(response.status, 403);
  });

  it("bloqueia o próprio acesso e rejeita e-mail duplicado", async () => {
    const admin = await token("marta.lima@lardoirmaovelho.example");
    const self = await request(app).patch("/api/usuarios/s01").set(auth(admin)).send({ active: false });
    assert.equal(self.status, 422);
    const created = await request(app).post("/api/usuarios").set(auth(admin)).send({
      name: "Usuário de Teste",
      email: "teste.bloqueio@lardoirmaovelho.example",
      password: "Teste@123",
      roleLabel: "Apoio",
      sector: "Administração",
      profiles: ["recepcao"],
    });
    assert.equal(created.status, 201);
    const duplicate = await request(app).post("/api/usuarios").set(auth(admin)).send({
      name: "Outro",
      email: "teste.bloqueio@lardoirmaovelho.example",
      password: "Teste@123",
      roleLabel: "Apoio",
      sector: "Administração",
      profiles: ["recepcao"],
    });
    assert.equal(duplicate.status, 409);
    const blocked = await request(app).patch(`/api/usuarios/${created.body.user.id}`).set(auth(admin)).send({ active: false });
    assert.equal(blocked.status, 200);
    const login = await request(app).post("/api/auth/login").send({ email: "teste.bloqueio@lardoirmaovelho.example", password: "Teste@123" });
    assert.equal(login.status, 403);
    const wrong = await request(app).post("/api/auth/login").send({ email: "teste.bloqueio@lardoirmaovelho.example", password: "nao-confere" });
    assert.equal(wrong.status, 401);
  });

  it("rejeita página e limite fora da faixa", async () => {
    const admin = await token("marta.lima@lardoirmaovelho.example");
    const zero = await request(app).get("/api/prontuarios?page=0").set(auth(admin));
    const huge = await request(app).get("/api/prontuarios?limit=101").set(auth(admin));
    const far = await request(app).get("/api/prontuarios?page=9999").set(auth(admin));
    assert.equal(zero.status, 422);
    assert.equal(huge.status, 422);
    assert.equal(far.status, 200);
    assert.deepEqual(far.body.data, []);
  });
});

describe("prontuário", () => {
  it("não deixa a busca virar SQL", async () => {
    const enfermagem = await token("carla.nunes@lardoirmaovelho.example");
    const response = await request(app).get("/api/prontuarios").query({ q: "%' OR 1=1 --" }).set(auth(enfermagem));
    assert.equal(response.status, 200);
    assert.equal(response.body.meta.total, 0);
  });

  it("preserva o texto anterior na correção e trava o rascunho finalizado", async () => {
    const enfermagem = await token("carla.nunes@lardoirmaovelho.example");
    const tecnico = await token("joana.rocha@lardoirmaovelho.example");
    const created = await request(app).post("/api/prontuarios/p01/evolucoes").set(auth(enfermagem)).send({
      type: "rotina",
      title: "Plantão de teste",
      description: "Texto original da evolução de teste.",
      status: "rascunho",
    });
    assert.equal(created.status, 201);
    const id = created.body.id;
    const patched = await request(app).patch(`/api/prontuarios/p01/evolucoes/${id}`).set(auth(enfermagem)).send({
      description: "Texto do rascunho antes de fechar.",
    });
    assert.equal(patched.status, 200);
    const closed = await request(app).post(`/api/prontuarios/p01/evolucoes/${id}/finalizar`).set(auth(enfermagem));
    assert.equal(closed.status, 200);
    const locked = await request(app).patch(`/api/prontuarios/p01/evolucoes/${id}`).set(auth(enfermagem)).send({
      description: "Tentativa indevida de apagar o texto.",
    });
    assert.equal(locked.status, 409);
    const denied = await request(app).post(`/api/prontuarios/p01/evolucoes/${id}/corrigir`).set(auth(tecnico)).send({
      reason: "Tentativa sem permissão",
      description: "Não deveria gravar.",
    });
    assert.equal(denied.status, 403);
    const corrected = await request(app).post(`/api/prontuarios/p01/evolucoes/${id}/corrigir`).set(auth(enfermagem)).send({
      reason: "Horário da refeição informado incorretamente.",
      description: "Texto corrigido da evolução de teste.",
    });
    assert.equal(corrected.status, 200);
    assert.equal(corrected.body.description, "Texto corrigido da evolução de teste.");
    const history = await request(app).get(`/api/prontuarios/p01/evolucoes/${id}/correcoes`).set(auth(enfermagem));
    assert.equal(history.status, 200);
    assert.equal(history.body.data[0].previousDescription, "Texto do rascunho antes de fechar.");
    const future = await request(app).post("/api/prontuarios/p01/evolucoes").set(auth(enfermagem)).send({
      type: "rotina",
      title: "Futuro",
      description: "Não pode registrar evolução no futuro.",
      at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    });
    assert.equal(future.status, 422);
  });

  it("valida bordas de pressão e glicemia", async () => {
    const tecnico = await token("joana.rocha@lardoirmaovelho.example");
    const equal = await request(app).post("/api/prontuarios/p01/sinais-vitais").set(auth(tecnico)).send({
      kind: "pa", systolic: 120, diastolic: 120, pulse: 70, context: "Repouso",
    });
    const inverted = await request(app).post("/api/prontuarios/p01/sinais-vitais").set(auth(tecnico)).send({
      kind: "pa", systolic: 90, diastolic: 140, pulse: 70, context: "Repouso",
    });
    const mixed = await request(app).post("/api/prontuarios/p01/sinais-vitais").set(auth(tecnico)).send({
      kind: "glicemia", glucose: 110, systolic: 120, context: "Jejum",
    });
    const low = await request(app).post("/api/prontuarios/p01/sinais-vitais").set(auth(tecnico)).send({
      kind: "glicemia", glucose: 19, context: "Jejum",
    });
    const high = await request(app).post("/api/prontuarios/p01/sinais-vitais").set(auth(tecnico)).send({
      kind: "glicemia", glucose: 601, context: "Jejum",
    });
    const text = await request(app).post("/api/prontuarios/p01/sinais-vitais").set(auth(tecnico)).send({
      kind: "glicemia", glucose: "110", context: "Jejum",
    });
    const min = await request(app).post("/api/prontuarios/p01/sinais-vitais").set(auth(tecnico)).send({
      kind: "glicemia", glucose: 20, context: "Jejum",
    });
    const max = await request(app).post("/api/prontuarios/p01/sinais-vitais").set(auth(tecnico)).send({
      kind: "glicemia", glucose: 600, context: "Jejum",
    });
    assert.equal(equal.status, 422);
    assert.equal(inverted.status, 422);
    assert.equal(mixed.status, 422);
    assert.equal(low.status, 422);
    assert.equal(high.status, 422);
    assert.equal(text.status, 422);
    assert.equal(min.status, 201);
    assert.equal(min.body.glucose, 20);
    assert.equal(min.body.systolic, null);
    assert.equal(max.status, 201);
  });

  it("técnico não encerra ocorrência nem baixa documento", async () => {
    const enfermagem = await token("carla.nunes@lardoirmaovelho.example");
    const tecnico = await token("joana.rocha@lardoirmaovelho.example");
    const created = await request(app).post("/api/prontuarios/p01/ocorrencias").set(auth(tecnico)).send({
      category: "Comportamento",
      title: "Agitação no teste",
      description: "Morador inquieto no fim da tarde durante o teste.",
      responsibleId: "s03",
    });
    assert.equal(created.status, 201);
    const denied = await request(app).post(`/api/prontuarios/p01/ocorrencias/${created.body.id}/encerrar`).set(auth(tecnico)).send({
      text: "Técnico não encerra.",
    });
    assert.equal(denied.status, 403);
    const closed = await request(app).post(`/api/prontuarios/p01/ocorrencias/${created.body.id}/encerrar`).set(auth(enfermagem)).send({
      text: "Sem novas queixas no plantão seguinte.",
    });
    assert.equal(closed.status, 200);
    const twice = await request(app).post(`/api/prontuarios/p01/ocorrencias/${created.body.id}/encerrar`).set(auth(enfermagem)).send({
      text: "Segunda tentativa.",
    });
    assert.equal(twice.status, 409);
    const uploadDenied = await request(app).post("/api/prontuarios/p01/documentos").set(auth(tecnico)).attach("arquivo", Buffer.from("%PDF-1.4"), { filename: "exame.pdf", contentType: "application/pdf" }).field("type", "Exame laboratorial");
    assert.equal(uploadDenied.status, 403);
    const missing = await request(app).post("/api/prontuarios/p01/documentos").set(auth(enfermagem)).field("type", "Exame laboratorial");
    assert.equal(missing.status, 422);
    const uploaded = await request(app).post("/api/prontuarios/p01/documentos").set(auth(enfermagem)).attach("arquivo", Buffer.from("%PDF-1.4"), { filename: "exame.pdf", contentType: "application/pdf" }).field("type", "Exame laboratorial");
    assert.equal(uploaded.status, 201);
    const download = await request(app).get(`/api/prontuarios/p01/documentos/${uploaded.body.id}/download`).set(auth(tecnico));
    assert.equal(download.status, 403);
    const ok = await request(app).get(`/api/prontuarios/p01/documentos/${uploaded.body.id}/download`).set(auth(enfermagem));
    assert.equal(ok.status, 200);
  });
});

function hoje() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

describe("estoque, farmácia e temperatura", () => {
  it("não deixa a saída estourar o saldo e exige justificativa no inventário", async () => {
    const estoque = await token("sergio.camargo@lardoirmaovelho.example");
    const item = await request(app).post("/api/estoque/itens").set(auth(estoque)).send({
      name: "Item de teste", category: "higiene", unit: "un", minQty: 1, location: "Teste", qty: 2,
    });
    assert.equal(item.status, 201);
    const zero = await request(app).post("/api/estoque/movimentacoes").set(auth(estoque)).send({
      loteId: item.body.loteId, type: "saida", qty: 0, reason: "Quantidade nula",
    });
    const exact = await request(app).post("/api/estoque/movimentacoes").set(auth(estoque)).send({
      loteId: item.body.loteId, type: "saida", qty: 2, reason: "Consumo do teste",
    });
    const over = await request(app).post("/api/estoque/movimentacoes").set(auth(estoque)).send({
      loteId: item.body.loteId, type: "saida", qty: 1, reason: "Acima do saldo",
    });
    assert.equal(zero.status, 422);
    assert.equal(exact.status, 201);
    assert.equal(exact.body.saldoApos, 0);
    assert.equal(over.status, 422);

    const entrada = await request(app).post("/api/estoque/movimentacoes").set(auth(estoque)).send({
      loteId: item.body.loteId, type: "entrada", qty: 2, reason: "Reposição do teste",
    });
    assert.equal(entrada.status, 201);
    const semMotivo = await request(app).post("/api/estoque/inventarios").set(auth(estoque)).send({
      titulo: "Contagem sem motivo",
      lines: [{ loteId: item.body.loteId, quantidadeContada: 1 }],
    });
    const comMotivo = await request(app).post("/api/estoque/inventarios").set(auth(estoque)).send({
      titulo: "Contagem do teste",
      lines: [{ loteId: item.body.loteId, quantidadeContada: 1, justificativa: "Quebra na prateleira" }],
    });
    assert.equal(semMotivo.status, 422);
    assert.equal(comMotivo.status, 201);
    assert.equal(comMotivo.body.situacao, "concluida");
  });

  it("bloqueia prescrição ativa duplicada e exige motivo na mudança", async () => {
    const medico = await token("paulo.ferraz@lardoirmaovelho.example");
    const enfermagem = await token("carla.nunes@lardoirmaovelho.example");
    const meds = await request(app).get("/api/farmacia/medicamentos").set(auth(medico));
    assert.equal(meds.status, 200);
    const losartana = meds.body.data.find((item) => item.nome === "Losartana potássica");
    const metformina = meds.body.data.find((item) => item.nome === "Metformina");
    const prescrito = {
      patientId: "p02",
      startDate: hoje(),
      itens: [{ dose: "50 mg", via: "oral", horarios: ["08:00"] }],
    };
    const denied = await request(app).post("/api/farmacia/prescricoes").set(auth(enfermagem)).send({
      ...prescrito, itens: [{ ...prescrito.itens[0], produtoId: metformina.id }],
    });
    const duplicated = await request(app).post("/api/farmacia/prescricoes").set(auth(medico)).send({
      ...prescrito, itens: [{ ...prescrito.itens[0], produtoId: losartana.id }],
    });
    const created = await request(app).post("/api/farmacia/prescricoes").set(auth(medico)).send({
      ...prescrito, itens: [{ ...prescrito.itens[0], produtoId: metformina.id }],
    });
    const missing = await request(app).patch(`/api/farmacia/prescricoes/${created.body.id}`).set(auth(medico)).send({ status: "suspensa" });
    const suspended = await request(app).patch(`/api/farmacia/prescricoes/${created.body.id}`).set(auth(medico)).send({
      status: "suspensa", motivo: "Substituída na revisão clínica",
    });
    assert.equal(denied.status, 403);
    assert.equal(duplicated.status, 422);
    assert.equal(created.status, 201);
    assert.equal(created.body.situacao, "ativa");
    assert.equal(missing.status, 422);
    assert.equal(suspended.status, 200);
    assert.equal(suspended.body.situacao, "suspensa");
  });

  it("recusa lote vencido e aceita lote vigente", async () => {
    const farmacia = await token("tiago.menezes@lardoirmaovelho.example");
    const meds = await request(app).get("/api/farmacia/medicamentos").set(auth(farmacia));
    const lots = meds.body.data.flatMap((item) => item.lotes);
    const expired = lots.find((lot) => Number(lot.saldo) > 0 && lot.validade && lot.validade < hoje());
    const valid = lots.find((lot) => Number(lot.saldo) > 1 && lot.validade && lot.validade >= hoje());
    const expiredRes = await request(app).post("/api/farmacia/dispensacoes").set(auth(farmacia)).send({ lotId: expired.id, qty: 1, patientId: "p01" });
    const ok = await request(app).post("/api/farmacia/dispensacoes").set(auth(farmacia)).send({ lotId: valid.id, qty: 1, patientId: "p01" });
    const over = await request(app).post("/api/farmacia/dispensacoes").set(auth(farmacia)).send({ lotId: valid.id, qty: 100000, patientId: "p01" });
    assert.equal(expiredRes.status, 422);
    assert.equal(ok.status, 201);
    assert.equal(over.status, 422);
  });

  it("abre alerta só fora da faixa e exige reconhecimento antes de resolver", async () => {
    const enfermagem = await token("carla.nunes@lardoirmaovelho.example");
    const equipamentos = await request(app).get("/api/temperatura/equipamentos").set(auth(enfermagem));
    const farm = equipamentos.body.data.find((item) => item.name === "Geladeira da farmácia");
    const copa = equipamentos.body.data.find((item) => item.name === "Geladeira da copa");
    const edge = await request(app).post("/api/temperatura/leituras").set(auth(enfermagem)).send({ equipmentId: farm.id, sensorId: farm.sensors[0].id, value: 8 });
    const above = await request(app).post("/api/temperatura/leituras").set(auth(enfermagem)).send({ equipmentId: farm.id, sensorId: farm.sensors[0].id, value: 8.1 });
    const below = await request(app).post("/api/temperatura/leituras").set(auth(enfermagem)).send({ equipmentId: farm.id, sensorId: farm.sensors[0].id, value: 1.9 });
    const fora = await request(app).post("/api/temperatura/leituras").set(auth(enfermagem)).send({ equipmentId: farm.id, value: -51 });
    const wrongSensor = await request(app).post("/api/temperatura/leituras").set(auth(enfermagem)).send({ equipmentId: farm.id, sensorId: copa.sensors[0].id, value: 4 });
    const direto = await request(app).post(`/api/temperatura/alertas/${above.body.alert.id}/resolver`).set(auth(enfermagem)).send({ motivo: "Ainda não reconhecido" });
    const ack = await request(app).post(`/api/temperatura/alertas/${above.body.alert.id}/reconhecer`).set(auth(enfermagem)).send({ motivo: "Porta da geladeira conferida" });
    const resolved = await request(app).post(`/api/temperatura/alertas/${above.body.alert.id}/resolver`).set(auth(enfermagem)).send({ motivo: "Temperatura voltou à faixa" });
    assert.equal(edge.status, 201);
    assert.equal(edge.body.alert, null);
    assert.equal(above.status, 201);
    assert.equal(above.body.alert.kind, "acima");
    assert.equal(below.status, 201);
    assert.equal(below.body.alert.kind, "abaixo");
    assert.equal(fora.status, 201);
    assert.equal(fora.body.alert.kind, "abaixo");
    assert.equal(wrongSensor.status, 422);
    assert.equal(direto.status, 409);
    assert.equal(ack.status, 200);
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.situacao, "resolvida");
  });
});

describe("importação", () => {
  it("recusa cabeçalho e arquivo inválidos e mantém a carga na prévia", async () => {
    const admin = await token("marta.lima@lardoirmaovelho.example");
    const header = await request(app).post("/api/importacoes").set(auth(admin)).attach("arquivo", Buffer.from("a,b\n1,2\n"), { filename: "ruim.csv", contentType: "text/csv" });
    const ext = await request(app).post("/api/importacoes").set(auth(admin)).attach("arquivo", Buffer.from("nome;sexo\n"), { filename: "planilha.txt", contentType: "text/plain" });
    const none = await request(app).post("/api/importacoes").set(auth(admin)).attach("arquivo", Buffer.from("nome;sexo;nascimento;ala;quarto;leito\n;X;ontem;;;\n"), { filename: "vazio.csv", contentType: "text/csv" });
    const mixed = await request(app).post("/api/importacoes").set(auth(admin)).attach("arquivo", Buffer.from("nome;sexo;nascimento;ala;quarto;leito\nAna Teste da Silva;F;1940-01-02;Ala Ipê;901;A\n;X;2099-01-01;Ala;1;C\n"), { filename: "misto.csv", contentType: "text/csv" });
    assert.equal(header.status, 422);
    assert.equal(ext.status, 422);
    assert.equal(none.status, 201);
    assert.equal(none.body.job.status, "previa");
    assert.equal(none.body.job.summary.rejeitada, 1);
    assert.equal(mixed.status, 201);
    assert.equal(mixed.body.job.status, "previa");
    assert.equal(mixed.body.preview.length, 2);
  });
});
