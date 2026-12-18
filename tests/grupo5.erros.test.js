// Testes unitários do tradutor de erros do Grupo 5. Não precisam de banco.
//   node --test tests/grupo5.erros.test.js
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HttpError } from "../src/lib/httpError.js";
import { pgToHttp } from "../src/grupo5/util.js";

const pgError = (code, message = "erro do banco") => Object.assign(new Error(message), { code });

describe("pgToHttp (Grupo 5)", () => {
  it("mantém HttpError como está", () => {
    const original = new HttpError(404, "Evento não encontrado.");
    assert.equal(pgToHttp(original), original);
  });

  it("traduz regras do banco para 4xx", () => {
    assert.equal(pgToHttp(pgError("P0001", "capacidade excedida")).status, 422);
    assert.equal(pgToHttp(pgError("23505")).status, 409);
    assert.equal(pgToHttp(pgError("23503")).status, 422);
    assert.equal(pgToHttp(pgError("22P02")).status, 422);
  });

  it("explica o 500 quando falta o esquema do grupo 5 ou do grupo1", () => {
    for (const code of ["3F000", "42P01", "42883", "42703"]) {
      const r = pgToHttp(pgError(code, 'relation "grupo1.usuarios" does not exist'));
      assert.ok(r instanceof HttpError, code);
      assert.equal(r.status, 500, code);
      assert.match(r.message, /sql\/grupo5_eventos\.sql/, code);
    }
  });

  it("deixa passar erros desconhecidos", () => {
    const desconhecido = pgError("XX000");
    assert.equal(pgToHttp(desconhecido), desconhecido);
  });
});
