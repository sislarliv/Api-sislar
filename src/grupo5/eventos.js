// US-097 (eventos), US-098 (participantes), US-099 (calendário).
// Independente do schema grupo1: usa public.users (responsáveis, funcionários, voluntários),
// public.patients (idosos) e as tabelas grupo5.eventos* de sql/grupo5_eventos.sql.
import { Router } from "express";
import { HttpError } from "../lib/httpError.js";
import { offset, pageMeta } from "../lib/paging.js";
import { query, tx } from "./db.js";
import * as S from "./schemas.js";
import { FIM, INI, h, idParam, modulosVisiveis, parse } from "./util.js";

const SELECT_EVENTO = `
  SELECT e.id, e.titulo, e.descricao, e.local, e.inicio, e.fim, e.status, e.criado_em,
         te.codigo AS categoria, te.nome AS categoria_nome,
         e.capacidade, e.papeis_permitidos, e.motivo_cancelamento,
         (SELECT count(*) FROM grupo5.evento_participantes p WHERE p.evento_id = e.id AND p.status <> 'CANCELADO') AS participantes,
         coalesce((SELECT json_agg(json_build_object('id', u.id, 'nome', u.name) ORDER BY u.name)
                     FROM grupo5.evento_responsaveis r
                     JOIN public.users u ON u.id = r.usuario_id
                    WHERE r.evento_id = e.id), '[]'::json) AS responsaveis
    FROM grupo5.eventos e
    JOIN grupo5.tipos_evento te ON te.id = e.tipo_evento_id`;

const dadosInvalidos = (path, message) => new HttpError(422, "Dados inválidos", [{ path, message }]);

async function carregar(id, client = null) {
  const { rows } = await query(`${SELECT_EVENTO} WHERE e.id = $1`, [id], client);
  if (!rows[0]) throw new HttpError(404, "Evento não encontrado.");
  return rows[0];
}

async function tipoId(client, codigo) {
  const { rows } = await query("SELECT id FROM grupo5.tipos_evento WHERE codigo = $1 AND ativo", [codigo], client);
  if (!rows[0]) throw dadosInvalidos("categoria", "Categoria inexistente ou inativa.");
  return rows[0].id;
}

async function gravarResponsaveis(client, eventoId, ids) {
  const unicos = [...new Set(ids)];
  const { rows } = await query("SELECT id FROM public.users WHERE id = ANY($1::text[]) AND active", [unicos], client);
  if (rows.length !== unicos.length) {
    const achados = new Set(rows.map((r) => r.id));
    const faltando = unicos.filter((u) => !achados.has(u));
    throw dadosInvalidos("responsavelIds", `Há responsável inexistente ou inativo: ${faltando.join(", ")}.`);
  }
  await query("DELETE FROM grupo5.evento_responsaveis WHERE evento_id = $1", [eventoId], client);
  await query("INSERT INTO grupo5.evento_responsaveis (evento_id, usuario_id) SELECT $1, unnest($2::text[])", [eventoId, unicos], client);
}

async function gravarProgramacao(client, eventoId, itens) {
  await query("DELETE FROM grupo5.evento_programacao WHERE evento_id = $1", [eventoId], client);
  for (const [i, item] of itens.entries()) {
    await query("INSERT INTO grupo5.evento_programacao (evento_id, ordem, horario, titulo) VALUES ($1, $2, $3, $4)", [eventoId, i + 1, item.horario, item.titulo], client);
  }
}

// Histórico do evento (substitui a auditoria do grupo1): uma linha por ação relevante.
async function registrar(client, eventoId, user, entidade, acao, campos = null, motivo = null) {
  await query(
    `INSERT INTO grupo5.evento_historico (evento_id, usuario_id, usuario_nome, entidade, acao, campos_alterados, motivo)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [eventoId, user.id, user.name ?? null, entidade, acao, campos ? JSON.stringify(campos) : null, motivo], client);
}

const PARTICIPANTE = "p.id, p.evento_id, p.papel, p.referencia_id, p.nome, p.status, p.observacoes";

// Quem é o participante: idoso (public.patients), funcionário/voluntário (public.users) ou convidado (só o nome).
async function resolverPessoa(client, b) {
  if (b.papel === "CONVIDADO") return { referencia: null, nome: b.nome };
  if (b.papel === "IDOSO") {
    const { rows } = await query("SELECT id, name FROM public.patients WHERE id = $1 AND active", [b.referenciaId], client);
    if (!rows[0]) throw dadosInvalidos("referenciaId", "Idoso inexistente ou inativo.");
    return { referencia: rows[0].id, nome: rows[0].name };
  }
  const { rows } = await query("SELECT id, name FROM public.users WHERE id = $1 AND active", [b.referenciaId], client);
  if (!rows[0]) throw dadosInvalidos("referenciaId", "Usuário inexistente ou inativo.");
  return { referencia: rows[0].id, nome: rows[0].name };
}

async function inscritosAtivos(client, eventoId, ignorarId = null) {
  const { rows } = await query(
    "SELECT papel FROM grupo5.evento_participantes WHERE evento_id = $1 AND status <> 'CANCELADO' AND ($2::bigint IS NULL OR id <> $2)",
    [eventoId, ignorarId], client);
  return rows;
}

function exigirVaga(evento, ocupadas) {
  if (evento.capacidade != null && ocupadas >= evento.capacidade) {
    throw new HttpError(422, `Evento ${evento.id} atingiu a capacidade de ${evento.capacidade} participantes.`);
  }
}

export function eventosRouter({ requirePerm }) {
  const router = Router();

  router.get("/categorias", requirePerm("evento.view"), h(async (_req, res) => {
    const { rows } = await query("SELECT codigo, nome FROM grupo5.tipos_evento WHERE ativo ORDER BY nome");
    res.json({ data: rows });
  }));

  router.get("/", requirePerm("evento.view"), h(async (req, res) => {
    const f = parse(S.eventoFiltro, "query", req);
    const where = [];
    const params = [];
    const add = (sql, value) => { params.push(value); where.push(sql.replaceAll("?", `$${params.length}`)); };
    if (f.q) add("(e.titulo ILIKE ? OR e.descricao ILIKE ? OR e.local ILIKE ?)", `%${f.q}%`);
    if (f.inicio) add(`e.fim >= ${INI("?")}`, f.inicio);
    if (f.fim) add(`e.inicio < ${FIM("?")}`, f.fim);
    if (f.status) add("e.status = ?", f.status);
    if (f.categoria) add("te.codigo = ?", f.categoria);
    const filtro = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = (await query(`SELECT count(*) AS n FROM grupo5.eventos e JOIN grupo5.tipos_evento te ON te.id = e.tipo_evento_id ${filtro}`, params)).rows[0].n;
    const { rows } = await query(`${SELECT_EVENTO} ${filtro} ORDER BY e.inicio DESC, e.id DESC LIMIT ${f.limit} OFFSET ${offset(f.page, f.limit)}`, params);
    res.json({ data: rows, meta: pageMeta(f.page, f.limit, total) });
  }));

  router.post("/", requirePerm("evento.manage"), h(async (req, res) => {
    const body = parse(S.eventoCriar, "body", req);
    const id = await tx(req.user.id, async (client) => {
      const categoria = await tipoId(client, body.categoria);
      const { rows } = await query(
        `INSERT INTO grupo5.eventos (titulo, descricao, local, inicio, fim, status, tipo_evento_id, papeis_permitidos, capacidade, motivo_cancelamento, criado_por)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::text[], $9, $10, $11) RETURNING id`,
        [body.titulo, body.descricao, body.local, body.inicio, body.fim, body.status, categoria, body.papeisPermitidos, body.capacidade ?? null, body.motivoCancelamento ?? null, req.user.id], client);
      const eventoId = rows[0].id;
      await gravarResponsaveis(client, eventoId, body.responsavelIds);
      await gravarProgramacao(client, eventoId, body.programacao);
      await registrar(client, eventoId, req.user, "eventos", "CRIACAO", { status: body.status, categoria: body.categoria }, "Cadastro de evento");
      return eventoId;
    }, "Cadastro de evento");
    res.status(201).json(await carregar(id));
  }));

  router.get("/:id", requirePerm("evento.view"), h(async (req, res) => {
    const id = idParam(req);
    const evento = await carregar(id);
    const [programacao, historico] = await Promise.all([
      query("SELECT ordem, to_char(horario, 'HH24:MI') AS horario, titulo FROM grupo5.evento_programacao WHERE evento_id = $1 ORDER BY ordem", [id]),
      query("SELECT ocorrido_em, usuario_id, usuario_nome, entidade, acao, campos_alterados, motivo FROM grupo5.evento_historico WHERE evento_id = $1 ORDER BY ocorrido_em DESC, id DESC LIMIT 200", [id]),
    ]);
    res.json({ ...evento, programacao: programacao.rows, historico: historico.rows });
  }));

  router.patch("/:id", requirePerm("evento.manage"), h(async (req, res) => {
    const id = idParam(req);
    const b = parse(S.eventoAtualizar, "body", req);
    await tx(req.user.id, async (client) => {
      const atual = (await query("SELECT * FROM grupo5.eventos WHERE id = $1 FOR UPDATE", [id], client)).rows[0];
      if (!atual) throw new HttpError(404, "Evento não encontrado.");
      const inicio = b.inicio ?? atual.inicio.toISOString();
      const fim = b.fim ?? atual.fim.toISOString();
      if (Date.parse(fim) <= Date.parse(inicio)) throw dadosInvalidos("fim", "O término deve ser depois do início.");
      const status = b.status ?? atual.status;
      const motivo = "motivoCancelamento" in b ? b.motivoCancelamento : atual.motivo_cancelamento;
      if (status === "CANCELADO" && !String(motivo ?? "").trim()) throw dadosInvalidos("motivoCancelamento", "Evento cancelado exige motivo.");
      const capacidade = "capacidade" in b ? b.capacidade : atual.capacidade;
      const papeis = b.papeisPermitidos ?? atual.papeis_permitidos;
      const inscritos = await inscritosAtivos(client, id);
      if (capacidade != null && inscritos.length > capacidade) {
        throw new HttpError(422, `Capacidade ${capacidade} menor que o número de participantes já inscritos (evento ${id}).`);
      }
      if (inscritos.some((p) => !papeis.includes(p.papel))) {
        throw new HttpError(422, `Há participantes inscritos com papel que deixaria de ser permitido (evento ${id}).`);
      }
      const categoria = b.categoria ? await tipoId(client, b.categoria) : null;
      await query(
        `UPDATE grupo5.eventos SET titulo = coalesce($2, titulo), descricao = coalesce($3, descricao), local = coalesce($4, local),
                inicio = $5::timestamptz, fim = $6::timestamptz, status = $7, tipo_evento_id = coalesce($8, tipo_evento_id),
                papeis_permitidos = $9::text[], capacidade = $10::integer, motivo_cancelamento = $11, atualizado_em = now()
          WHERE id = $1`,
        [id, b.titulo ?? null, b.descricao ?? null, b.local ?? null, inicio, fim, status, categoria, papeis, capacidade ?? null, motivo ?? null], client);
      if (b.responsavelIds) await gravarResponsaveis(client, id, b.responsavelIds);
      if (b.programacao) await gravarProgramacao(client, id, b.programacao);
      await registrar(client, id, req.user, "eventos", "ATUALIZACAO", { campos: Object.keys(b) }, status === "CANCELADO" ? motivo : "Atualização de evento");
    }, "Atualização de evento");
    res.json(await carregar(id));
  }));

  // US-098: participantes. Papel e capacidade são validados aqui, com o evento travado (FOR UPDATE).
  router.get("/:id/participantes", requirePerm("evento.participantes.view"), h(async (req, res) => {
    const id = idParam(req);
    await carregar(id);
    const { rows } = await query(
      `SELECT ${PARTICIPANTE} FROM grupo5.evento_participantes p WHERE p.evento_id = $1 ORDER BY p.nome, p.id`, [id]);
    res.json({ data: rows });
  }));

  router.post("/:id/participantes", requirePerm("evento.participantes.manage"), h(async (req, res) => {
    const id = idParam(req);
    const b = parse(S.participanteCriar, "body", req);
    const criado = await tx(req.user.id, async (client) => {
      const evento = (await query("SELECT id, papeis_permitidos, capacidade FROM grupo5.eventos WHERE id = $1 FOR UPDATE", [id], client)).rows[0];
      if (!evento) throw new HttpError(404, "Evento não encontrado.");
      const pessoa = await resolverPessoa(client, b);
      if (!evento.papeis_permitidos.includes(b.papel)) {
        throw new HttpError(422, `Evento ${id} nao aceita participantes com papel ${b.papel} (permitidos: ${evento.papeis_permitidos.join(", ")}).`);
      }
      const existente = pessoa.referencia
        ? (await query("SELECT id FROM grupo5.evento_participantes WHERE evento_id = $1 AND papel = $2 AND referencia_id = $3", [id, b.papel, pessoa.referencia], client)).rows[0]
        : null;
      exigirVaga(evento, (await inscritosAtivos(client, id, existente?.id ?? null)).length);
      let participanteId;
      if (existente) {
        await query(
          "UPDATE grupo5.evento_participantes SET status = 'INSCRITO', nome = $2, observacoes = $3, atualizado_em = now() WHERE id = $1",
          [existente.id, pessoa.nome, b.observacoes ?? null], client);
        participanteId = existente.id;
      } else {
        participanteId = (await query(
          `INSERT INTO grupo5.evento_participantes (evento_id, papel, referencia_id, nome, status, observacoes)
           VALUES ($1, $2, $3, $4, 'INSCRITO', $5) RETURNING id`,
          [id, b.papel, pessoa.referencia, pessoa.nome, b.observacoes ?? null], client)).rows[0].id;
      }
      await registrar(client, id, req.user, "evento_participantes", "INSCRICAO", { participanteId, papel: b.papel, nome: pessoa.nome }, "Inscrição em evento");
      return (await query(`SELECT ${PARTICIPANTE} FROM grupo5.evento_participantes p WHERE p.id = $1`, [participanteId], client)).rows[0];
    }, "Inscrição em evento");
    res.status(201).json(criado);
  }));

  router.patch("/:id/participantes/:participanteId", requirePerm("evento.participantes.manage"), h(async (req, res) => {
    const id = idParam(req);
    const participanteId = idParam(req, "participanteId");
    const b = parse(S.participanteAtualizar, "body", req);
    const atualizado = await tx(req.user.id, async (client) => {
      const evento = (await query("SELECT id, capacidade FROM grupo5.eventos WHERE id = $1 FOR UPDATE", [id], client)).rows[0];
      if (!evento) throw new HttpError(404, "Evento não encontrado.");
      const atual = (await query("SELECT id, status FROM grupo5.evento_participantes WHERE id = $1 AND evento_id = $2", [participanteId, id], client)).rows[0];
      if (!atual) throw new HttpError(404, "Participante não encontrado neste evento.");
      if (b.status && b.status !== "CANCELADO" && atual.status === "CANCELADO") {
        exigirVaga(evento, (await inscritosAtivos(client, id, participanteId)).length);
      }
      await query(
        `UPDATE grupo5.evento_participantes SET status = coalesce($2, status),
                observacoes = CASE WHEN $4 THEN $3 ELSE observacoes END, atualizado_em = now()
          WHERE id = $1`,
        [participanteId, b.status ?? null, b.observacoes ?? null, "observacoes" in b], client);
      await registrar(client, id, req.user, "evento_participantes", "ATUALIZACAO", { participanteId, campos: Object.keys(b) }, "Atualização de participante");
      return (await query(`SELECT ${PARTICIPANTE} FROM grupo5.evento_participantes p WHERE p.id = $1`, [participanteId], client)).rows[0];
    }, "Atualização de participante");
    res.json(atualizado);
  }));

  // Remove a inscrição preservando o histórico: marca como CANCELADO.
  router.delete("/:id/participantes/:participanteId", requirePerm("evento.participantes.manage"), h(async (req, res) => {
    const id = idParam(req);
    const participanteId = idParam(req, "participanteId");
    await tx(req.user.id, async (client) => {
      const r = await query(
        "UPDATE grupo5.evento_participantes SET status = 'CANCELADO', atualizado_em = now() WHERE evento_id = $1 AND id = $2 RETURNING id",
        [id, participanteId], client);
      if (!r.rows[0]) throw new HttpError(404, "Participante não encontrado neste evento.");
      await registrar(client, id, req.user, "evento_participantes", "CANCELAMENTO", { participanteId }, "Cancelamento de inscrição");
    }, "Cancelamento de inscrição");
    res.status(204).end();
  }));

  return router;
}

// US-099: calendário institucional. Consolida os eventos (grupo5.eventos) e as visitas agendadas (public.visits),
// estas só para quem tem acesso ao módulo de visitas. Filtros: origens, idosoId (visitas), status.
// profissionalId não se aplica às fontes disponíveis e, quando informado, não retorna itens.
export function calendarioRouter({ requirePerm }) {
  const router = Router();
  router.get("/", requirePerm("evento.view"), h(async (req, res) => {
    const f = parse(S.calendarioFiltro, "query", req);
    const quer = (o) => !f.origens || f.origens.includes(o);
    const itens = [];
    if (f.profissionalId) { res.json({ data: [] }); return; }
    if (quer("EVENTO") && !f.idosoId) {
      const params = [f.inicio, f.fim];
      let status = "";
      if (f.status) { params.push(f.status); status = `AND e.status = ANY($${params.length}::text[])`; }
      const { rows } = await query(
        `SELECT 'EVENTO' AS origem, e.id::text AS origem_id, 'eventos' AS modulo_codigo, te.codigo AS categoria, e.titulo, e.descricao, e.local,
                e.inicio, e.fim, e.status, NULL::text AS idoso_id, NULL::text AS profissional_id
           FROM grupo5.eventos e
           JOIN grupo5.tipos_evento te ON te.id = e.tipo_evento_id
          WHERE e.fim >= ${INI("$1")} AND e.inicio < ${FIM("$2")} ${status}`, params);
      itens.push(...rows);
    }
    if (quer("VISITA") && modulosVisiveis(req).includes("visitas")) {
      const params = [f.inicio, f.fim];
      let extra = "";
      if (f.idosoId) { params.push(f.idosoId); extra += ` AND v.patient_id = $${params.length}`; }
      if (f.status) { params.push(f.status); extra += ` AND upper(v.status) = ANY($${params.length}::text[])`; }
      const { rows } = await query(
        `SELECT 'VISITA' AS origem, v.id AS origem_id, 'visitas' AS modulo_codigo, v.visit_type AS categoria,
                'Visita a ' || p.name AS titulo, 'Visitante: ' || v.visitor_name AS descricao, NULL::text AS local,
                v.visit_start_at AS inicio, v.visit_end_at AS fim, upper(v.status) AS status,
                v.patient_id AS idoso_id, NULL::text AS profissional_id
           FROM public.visits v JOIN public.patients p ON p.id = v.patient_id
          WHERE v.visit_end_at >= ${INI("$1")} AND v.visit_start_at < ${FIM("$2")} ${extra}`, params);
      itens.push(...rows);
    }
    itens.sort((a, b) => new Date(a.inicio) - new Date(b.inicio));
    res.json({ data: itens });
  }));
  return router;
}
