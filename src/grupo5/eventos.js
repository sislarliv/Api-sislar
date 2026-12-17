// US-097 (eventos), US-098 (participantes), US-099 (calendário).
import { Router } from "express";
import { HttpError } from "../lib/httpError.js";
import { offset, pageMeta } from "../lib/paging.js";
import { query, tx } from "./db.js";
import * as S from "./schemas.js";
import { FIM, INI, h, idParam, parse, usuarioG1 } from "./util.js";

const SELECT_EVENTO = `
  SELECT e.id, e.titulo, e.descricao, e.local, e.inicio, e.fim, e.status, e.criado_em,
         te.codigo AS categoria, te.nome AS categoria_nome,
         ec.capacidade, coalesce(ec.papeis_permitidos, ARRAY['IDOSO','FUNCIONARIO','VOLUNTARIO','CONVIDADO']) AS papeis_permitidos,
         ec.motivo_cancelamento,
         (SELECT count(*) FROM grupo1.evento_participantes p WHERE p.evento_id = e.id AND p.status <> 'CANCELADO') AS participantes,
         coalesce((SELECT json_agg(json_build_object('id', pr.id, 'nome', pe.nome) ORDER BY pe.nome)
                     FROM grupo1.evento_responsaveis r
                     JOIN grupo1.profissionais pr ON pr.id = r.profissional_id
                     JOIN grupo1.pessoas pe ON pe.id = pr.pessoa_id
                    WHERE r.evento_id = e.id), '[]'::json) AS responsaveis
    FROM grupo1.eventos e
    LEFT JOIN grupo5.evento_complementos ec ON ec.evento_id = e.id
    LEFT JOIN grupo5.tipos_evento te ON te.id = ec.tipo_evento_id`;

async function carregar(id, client = null) {
  const { rows } = await query(`${SELECT_EVENTO} WHERE e.id = $1`, [id], client);
  if (!rows[0]) throw new HttpError(404, "Evento não encontrado.");
  return rows[0];
}

async function tipoId(client, codigo) {
  const { rows } = await query("SELECT id FROM grupo5.tipos_evento WHERE codigo = $1 AND ativo", [codigo], client);
  if (!rows[0]) throw new HttpError(422, "Dados inválidos", [{ path: "categoria", message: "Categoria inexistente ou inativa." }]);
  return rows[0].id;
}

async function gravarResponsaveis(client, eventoId, ids) {
  const unicos = [...new Set(ids)];
  const { rows } = await query("SELECT id FROM grupo1.profissionais WHERE id = ANY($1::bigint[]) AND ativo", [unicos], client);
  if (rows.length !== unicos.length) throw new HttpError(422, "Dados inválidos", [{ path: "responsavelIds", message: "Há responsável inexistente ou inativo." }]);
  await query("DELETE FROM grupo1.evento_responsaveis WHERE evento_id = $1", [eventoId], client);
  await query("INSERT INTO grupo1.evento_responsaveis (evento_id, profissional_id) SELECT $1, unnest($2::bigint[])", [eventoId, unicos], client);
}

async function gravarProgramacao(client, eventoId, itens) {
  await query("DELETE FROM grupo5.evento_programacao WHERE evento_id = $1", [eventoId], client);
  for (const [i, item] of itens.entries()) {
    await query("INSERT INTO grupo5.evento_programacao (evento_id, ordem, horario, titulo) VALUES ($1, $2, $3, $4)", [eventoId, i + 1, item.horario, item.titulo], client);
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
    const total = (await query(`SELECT count(*) AS n FROM grupo1.eventos e LEFT JOIN grupo5.evento_complementos ec ON ec.evento_id = e.id LEFT JOIN grupo5.tipos_evento te ON te.id = ec.tipo_evento_id ${filtro}`, params)).rows[0].n;
    const { rows } = await query(`${SELECT_EVENTO} ${filtro} ORDER BY e.inicio DESC, e.id DESC LIMIT ${f.limit} OFFSET ${offset(f.page, f.limit)}`, params);
    res.json({ data: rows, meta: pageMeta(f.page, f.limit, total) });
  }));

  router.post("/", requirePerm("evento.manage"), h(async (req, res) => {
    const body = parse(S.eventoCriar, "body", req);
    const me = await usuarioG1(req);
    const id = await tx(me.id, async (client) => {
      const categoria = await tipoId(client, body.categoria);
      const { rows } = await query(
        `INSERT INTO grupo1.eventos (titulo, descricao, local, inicio, fim, status, criado_por)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [body.titulo, body.descricao, body.local, body.inicio, body.fim, body.status, me.id], client);
      const eventoId = rows[0].id;
      await gravarResponsaveis(client, eventoId, body.responsavelIds);
      await query(
        `INSERT INTO grupo5.evento_complementos (evento_id, tipo_evento_id, papeis_permitidos, capacidade, motivo_cancelamento)
         VALUES ($1, $2, $3, $4, $5)`,
        [eventoId, categoria, body.papeisPermitidos, body.capacidade ?? null, body.motivoCancelamento ?? null], client);
      await gravarProgramacao(client, eventoId, body.programacao);
      return eventoId;
    }, "Cadastro de evento");
    res.status(201).json(await carregar(id));
  }));

  router.get("/:id", requirePerm("evento.view"), h(async (req, res) => {
    const id = idParam(req);
    const evento = await carregar(id);
    const [programacao, historico] = await Promise.all([
      query("SELECT ordem, to_char(horario, 'HH24:MI') AS horario, titulo FROM grupo5.evento_programacao WHERE evento_id = $1 ORDER BY ordem", [id]),
      query("SELECT ocorrido_em, usuario_id, usuario_nome, entidade, acao, campos_alterados, motivo FROM grupo5.vw_evento_historico WHERE evento_id = $1 ORDER BY ocorrido_em DESC LIMIT 200", [id]),
    ]);
    res.json({ ...evento, programacao: programacao.rows, historico: historico.rows });
  }));

  router.patch("/:id", requirePerm("evento.manage"), h(async (req, res) => {
    const id = idParam(req);
    const b = parse(S.eventoAtualizar, "body", req);
    const me = await usuarioG1(req);
    await tx(me.id, async (client) => {
      const atual = (await query("SELECT * FROM grupo1.eventos WHERE id = $1 FOR UPDATE", [id], client)).rows[0];
      if (!atual) throw new HttpError(404, "Evento não encontrado.");
      const inicio = b.inicio ?? atual.inicio.toISOString();
      const fim = b.fim ?? atual.fim.toISOString();
      if (Date.parse(fim) <= Date.parse(inicio)) throw new HttpError(422, "Dados inválidos", [{ path: "fim", message: "O término deve ser depois do início." }]);
      await query(
        `UPDATE grupo1.eventos SET titulo = coalesce($2, titulo), descricao = coalesce($3, descricao), local = coalesce($4, local),
                inicio = $5, fim = $6, status = coalesce($7, status) WHERE id = $1`,
        [id, b.titulo ?? null, b.descricao ?? null, b.local ?? null, inicio, fim, b.status ?? null], client);
      const comp = await query("SELECT 1 FROM grupo5.evento_complementos WHERE evento_id = $1", [id], client);
      if (!comp.rows[0] && !b.categoria) {
        throw new HttpError(422, "Dados inválidos", [{ path: "categoria", message: "Evento sem classificação: informe a categoria." }]);
      }
      const categoria = b.categoria ? await tipoId(client, b.categoria) : null;
      await query(
        `INSERT INTO grupo5.evento_complementos (evento_id, tipo_evento_id, papeis_permitidos, capacidade, motivo_cancelamento)
         VALUES ($1, $2, coalesce($3::text[], ARRAY['IDOSO','FUNCIONARIO','VOLUNTARIO','CONVIDADO']), $4, $5)
         ON CONFLICT (evento_id) DO UPDATE SET
           tipo_evento_id = coalesce($2, grupo5.evento_complementos.tipo_evento_id),
           papeis_permitidos = coalesce($3::text[], grupo5.evento_complementos.papeis_permitidos),
           capacidade = CASE WHEN $6 THEN $4 ELSE grupo5.evento_complementos.capacidade END,
           motivo_cancelamento = coalesce($5, grupo5.evento_complementos.motivo_cancelamento)`,
        [id, categoria, b.papeisPermitidos ?? null, b.capacidade ?? null, b.motivoCancelamento ?? null, "capacidade" in b], client);
      if (b.responsavelIds) await gravarResponsaveis(client, id, b.responsavelIds);
      if (b.programacao) await gravarProgramacao(client, id, b.programacao);
    }, "Atualização de evento");
    res.json(await carregar(id));
  }));

  // US-098: participantes. Papel e capacidade são validados pelo trigger grupo1.evento_participantes.
  router.get("/:id/participantes", requirePerm("evento.participantes.view"), h(async (req, res) => {
    const id = idParam(req);
    await carregar(id);
    const { rows } = await query(
      `SELECT p.pessoa_id, pe.nome, p.papel, p.status, p.observacoes
         FROM grupo1.evento_participantes p JOIN grupo1.pessoas pe ON pe.id = p.pessoa_id
        WHERE p.evento_id = $1 ORDER BY pe.nome`, [id]);
    res.json({ data: rows });
  }));

  router.post("/:id/participantes", requirePerm("evento.participantes.manage"), h(async (req, res) => {
    const id = idParam(req);
    const b = parse(S.participanteCriar, "body", req);
    const me = await usuarioG1(req);
    await carregar(id);
    // Inscrição nova ou reinscrição de quem estava CANCELADO. Quem já está inscrito recebe 409 (use PATCH para mudar status/observações).
    const gravado = await tx(me.id, (client) => query(
      `INSERT INTO grupo1.evento_participantes (evento_id, pessoa_id, papel, status, observacoes) VALUES ($1, $2, $3, 'INSCRITO', $4)
       ON CONFLICT (evento_id, pessoa_id) DO UPDATE SET papel = EXCLUDED.papel, status = 'INSCRITO', observacoes = EXCLUDED.observacoes
         WHERE grupo1.evento_participantes.status = 'CANCELADO'
       RETURNING pessoa_id`,
      [id, b.pessoaId, b.papel, b.observacoes ?? null], client), "Inscrição em evento");
    if (!gravado.rowCount) throw new HttpError(409, "Esta pessoa já está inscrita no evento.");
    const { rows } = await query(
      `SELECT p.pessoa_id, pe.nome, p.papel, p.status, p.observacoes FROM grupo1.evento_participantes p
         JOIN grupo1.pessoas pe ON pe.id = p.pessoa_id WHERE p.evento_id = $1 AND p.pessoa_id = $2`, [id, b.pessoaId]);
    res.status(201).json(rows[0]);
  }));

  router.patch("/:id/participantes/:pessoaId", requirePerm("evento.participantes.manage"), h(async (req, res) => {
    const id = idParam(req);
    const pessoaId = idParam(req, "pessoaId");
    const b = parse(S.participanteAtualizar, "body", req);
    const me = await usuarioG1(req);
    const r = await tx(me.id, (client) => query(
      `UPDATE grupo1.evento_participantes SET status = coalesce($3, status),
              observacoes = CASE WHEN $5 THEN $4 ELSE observacoes END
        WHERE evento_id = $1 AND pessoa_id = $2 RETURNING evento_id`,
      [id, pessoaId, b.status ?? null, b.observacoes ?? null, "observacoes" in b], client), "Atualização de participante");
    if (!r.rows[0]) throw new HttpError(404, "Participante não encontrado neste evento.");
    const { rows } = await query(
      `SELECT p.pessoa_id, pe.nome, p.papel, p.status, p.observacoes FROM grupo1.evento_participantes p
         JOIN grupo1.pessoas pe ON pe.id = p.pessoa_id WHERE p.evento_id = $1 AND p.pessoa_id = $2`, [id, pessoaId]);
    res.json(rows[0]);
  }));

  // Remove a inscrição preservando o histórico: marca como CANCELADO.
  router.delete("/:id/participantes/:pessoaId", requirePerm("evento.participantes.manage"), h(async (req, res) => {
    const id = idParam(req);
    const pessoaId = idParam(req, "pessoaId");
    const me = await usuarioG1(req);
    const r = await tx(me.id, (client) => query(
      "UPDATE grupo1.evento_participantes SET status = 'CANCELADO' WHERE evento_id = $1 AND pessoa_id = $2 RETURNING evento_id",
      [id, pessoaId], client), "Cancelamento de inscrição");
    if (!r.rows[0]) throw new HttpError(404, "Participante não encontrado neste evento.");
    res.status(204).end();
  }));

  return router;
}

// US-099: calendário consolidado, já filtrado pelas permissões do usuário no banco.
export function calendarioRouter({ requirePerm }) {
  const router = Router();
  router.get("/", requirePerm("evento.view"), h(async (req, res) => {
    const f = parse(S.calendarioFiltro, "query", req);
    const me = await usuarioG1(req);
    const { rows } = await query(
      `SELECT origem, origem_id, modulo_codigo, categoria, titulo, descricao, local, inicio, fim, status, idoso_id, profissional_id
         FROM grupo5.calendario_do_usuario($1, ${INI("$2")}, ${FIM("$3")}, $4::text[], $5::bigint, $6::bigint, $7::text[])`,
      [me.id, f.inicio, f.fim, f.origens ?? null, f.idosoId ?? null, f.profissionalId ?? null, f.status ?? null]);
    res.json({ data: rows });
  }));
  return router;
}
