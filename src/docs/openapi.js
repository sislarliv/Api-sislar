import { pathsGrupo3, tagsGrupo3 } from "./openapi.grupo3.js";
import { pathsGrupo5, tagsGrupo5 } from "./openapi.grupo5.js";

const ident = { type: "string", pattern: "^[A-Za-z0-9_-]+$" };
const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", example: "2026-10-28" };
const profiles = {
  type: "array",
  minItems: 1,
  maxItems: 4,
  items: {
    type: "string",
    enum: ["admin", "gestor", "enfermagem", "tecnico", "medico", "fisioterapia", "odontologia", "farmacia", "recepcao", "estoque", "voluntario"],
  },
};

const pathParam = (name) => ({ name, in: "path", required: true, schema: ident });
const queryParam = (name, schema) => ({ name, in: "query", required: false, schema });
const pageQuery = [
  queryParam("page", { type: "integer", minimum: 1, default: 1 }),
  queryParam("limit", { type: "integer", minimum: 1, maximum: 100, default: 20 }),
];

const list = {
  type: "object",
  properties: { data: { type: "array", items: { type: "object", additionalProperties: true } } },
};
const entity = { type: "object", additionalProperties: true };
const message = { type: "object", properties: { message: { type: "string" } } };

function op(tag, summary, perm, extras = {}) {
  const parameters = [...(extras.params || []), ...(extras.query || [])];
  const status = String(extras.status || 200);
  const operation = {
    tags: [tag],
    summary,
    description: extras.public
      ? "Rota pública."
      : perm
        ? `Permissão: \`${perm}\`.`
        : "Exige sessão autenticada.",
    security: extras.public ? [] : [{ bearerAuth: [] }],
    responses: {
      [status]: {
        description: status === "201" ? "Criado." : "Sucesso.",
        content: extras.binary
          ? { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
          : { "application/json": { schema: extras.schema || entity } },
      },
    },
  };
  if (parameters.length) operation.parameters = parameters;
  if (extras.body) {
    operation.requestBody = { required: true, content: { "application/json": { schema: extras.body } } };
  }
  if (extras.multipart) {
    operation.requestBody = { required: true, content: { "multipart/form-data": { schema: extras.multipart } } };
  }
  if (!extras.public) {
    operation.responses["401"] = { $ref: "#/components/responses/NaoAutenticado" };
    operation.responses["403"] = { $ref: "#/components/responses/SemPermissao" };
    operation.responses["422"] = { $ref: "#/components/responses/Invalido" };
  } else if (extras.validated) {
    operation.responses["422"] = { $ref: "#/components/responses/Invalido" };
  }
  if (extras.conflict) operation.responses["409"] = { $ref: "#/components/responses/Conflito" };
  if (extras.missing) operation.responses["404"] = { $ref: "#/components/responses/NaoEncontrado" };
  if (extras.responses) Object.assign(operation.responses, extras.responses);
  if (extras.deprecated) {
    operation.deprecated = true;
    operation.description = `Obsoleto: substituído pela agenda única do Grupo 3. ${operation.description}`;
  }
  return operation;
}

const patient = [pathParam("patientId")];
const patientAndId = [pathParam("patientId"), pathParam("id")];
const residentProperties = {
  name: { type: "string", minLength: 3, maxLength: 120 },
  treatment: { type: "string", minLength: 2, maxLength: 80 },
  sex: { type: "string", enum: ["F", "M"] },
  birthDate: date,
  admissionDate: date,
  wing: { type: "string", minLength: 2, maxLength: 60 },
  room: { type: "string", minLength: 1, maxLength: 20 },
  bed: { type: "string", minLength: 1, maxLength: 20 },
  status: { type: "string", enum: ["estavel", "observacao", "cuidado_especial", "hospital"] },
  presenceStatus: { type: "string", enum: ["leito", "atendimento", "atividade", "externo", "outro"] },
  presenceDetail: { type: "string", nullable: true },
  active: { type: "boolean" },
};
const contactProperties = {
  name: { type: "string", minLength: 3, maxLength: 120 }, relation: { type: "string", minLength: 2, maxLength: 40 },
  phone: { type: "string", minLength: 8, maxLength: 20 }, priority: { type: "integer", minimum: 1, maximum: 99 },
  isPrimary: { type: "boolean" }, notes: { type: "string" },
};
const alertProperties = {
  label: { type: "string" }, kind: { type: "string", enum: ["alergia", "mobilidade", "alimentacao", "comportamento", "outro"] },
  detail: { type: "string", nullable: true }, context: { type: "string", enum: ["cadastro", "prontuario", "ambos"] },
  active: { type: "boolean" },
};

const evolution = {
  type: "object",
  properties: {
    at: { type: "string", format: "date-time" },
    type: { type: "string", enum: ["rotina", "reavaliacao", "cuidado", "intercorrencia"] },
    title: { type: "string", minLength: 3, maxLength: 160 },
    description: { type: "string", minLength: 10, maxLength: 8000 },
    notes: { type: "string", maxLength: 2000, nullable: true },
    alimentacao: { type: "string", maxLength: 80, nullable: true },
    hidratacao: { type: "string", maxLength: 80, nullable: true },
    sono: { type: "string", maxLength: 80, nullable: true },
    humor: { type: "string", maxLength: 80, nullable: true },
    mobilidade: { type: "string", maxLength: 80, nullable: true },
    pele: { type: "string", maxLength: 80, nullable: true },
    status: { type: "string", enum: ["rascunho", "finalizado"] },
  },
};

const popBody = {
  type: "object",
  required: ["code", "title", "category", "purpose", "validFrom", "validUntil", "sections"],
  properties: {
    code: { type: "string", minLength: 3, maxLength: 40 },
    title: { type: "string", minLength: 3, maxLength: 160 },
    category: { type: "string", minLength: 2, maxLength: 80 },
    purpose: { type: "string", minLength: 10, maxLength: 2000 },
    validFrom: date,
    validUntil: date,
    status: { type: "string", enum: ["rascunho", "vigente"] },
    sections: {
      type: "array",
      minItems: 1,
      maxItems: 12,
      items: {
        type: "object",
        required: ["title", "items"],
        properties: {
          title: { type: "string", minLength: 2, maxLength: 120 },
          items: { type: "array", minItems: 1, maxItems: 30, items: { type: "string", minLength: 2, maxLength: 500 } },
        },
      },
    },
    related: {
      type: "array",
      maxItems: 10,
      items: {
        type: "object",
        required: ["kind", "label"],
        properties: {
          kind: { type: "string", minLength: 2, maxLength: 40 },
          label: { type: "string", minLength: 2, maxLength: 80 },
        },
      },
    },
    summary: { type: "string", minLength: 3, maxLength: 300 },
  },
};

export const openapi = {
  openapi: "3.0.3",
  info: {
    title: "SISLAR API",
    version: "1.0.0",
    description: "Prontuário eletrônico do Lar do Irmão Velho. Envie o token JWT em Authorize. Demonstração: marta.lima@lardoirmaovelho.example / Sislar@2026. Datas de calendário usam AAAA-MM-DD. Datas com hora usam ISO 8601.",
  },
  servers: [{ url: "/" }],
  tags: [
    { name: "Sistema" },
    { name: "Autenticação" },
    { name: "Usuários" },
    { name: "Prontuário" },
    { name: "PAE" },
    { name: "POP" },
    { name: "Farmácia" },
    { name: "Estoque" },
    { name: "Temperatura" },
    { name: "Operação" },
    ...tagsGrupo3,
    ...tagsGrupo5,
  ],
  components: {
    securitySchemes: {
      bearerAuth: { type: "http", scheme: "bearer", bearerFormat: "JWT" },
    },
    responses: {
      NaoAutenticado: { description: "Sessão ausente ou inválida.", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
      SemPermissao: { description: "Perfil sem a permissão exigida.", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
      NaoEncontrado: { description: "Registro não encontrado.", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
      Invalido: { description: "Dados fora das regras de validação.", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
      Conflito: { description: "Estado atual impede a operação.", content: { "application/json": { schema: { $ref: "#/components/schemas/Erro" } } } },
    },
    schemas: {
      Erro: {
        type: "object",
        properties: {
          error: {
            type: "object",
            properties: { message: { type: "string" }, details: {} },
          },
        },
      },
    },
  },
  paths: {
    "/": {
      get: op("Sistema", "Identificação da API", null, { public: true, schema: { type: "object", properties: { name: { type: "string" }, institution: { type: "string" }, health: { type: "string" } } } }),
    },
    "/api/health": {
      get: op("Sistema", "Saúde da API e do banco", null, { public: true, schema: { type: "object", properties: { status: { type: "string" }, database: { type: "string" } } } }),
    },
    "/api/openapi.json": {
      get: op("Sistema", "Especificação OpenAPI", null, { public: true }),
    },
    "/api/auth/login": {
      post: op("Autenticação", "Entrar", null, {
        public: true,
        validated: true,
        body: {
          type: "object",
          required: ["email", "password"],
          properties: {
            email: { type: "string", format: "email" },
            password: { type: "string", minLength: 1, maxLength: 72 },
          },
        },
        schema: {
          type: "object",
          properties: {
            token: { type: "string" },
            user: { type: "object", additionalProperties: true },
          },
        },
        responses: { 401: { description: "E-mail ou senha inválidos." }, 403: { description: "Acesso bloqueado." }, 429: { description: "Muitas tentativas." } },
      }),
    },
    "/api/auth/eu": { get: op("Autenticação", "Usuário da sessão", null) },
    "/api/auth/recuperar-senha": {
      post: op("Autenticação", "Pedir redefinição de senha", null, {
        public: true,
        validated: true,
        body: { type: "object", required: ["email"], properties: { email: { type: "string", format: "email" } } },
        schema: { type: "object", properties: { message: { type: "string" }, resetToken: { type: "string", description: "Presente fora de produção." } } },
      }),
    },
    "/api/auth/redefinir-senha": {
      post: op("Autenticação", "Redefinir senha com o token", null, {
        public: true,
        validated: true,
        body: {
          type: "object",
          required: ["token", "password"],
          properties: { token: { type: "string", minLength: 20 }, password: { type: "string", minLength: 8, maxLength: 72 } },
        },
        schema: message,
      }),
    },
    "/api/perfil": {
      get: op("Usuários", "Perfil da sessão", null),
      patch: op("Usuários", "Atualizar o próprio perfil", null, {
        body: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 3, maxLength: 120 },
            sector: { type: "string", minLength: 2, maxLength: 80 },
            council: { type: "string", maxLength: 80, nullable: true },
          },
        },
      }),
    },
    "/api/perfil/senha": {
      patch: op("Usuários", "Trocar a própria senha", null, {
        body: {
          type: "object",
          required: ["currentPassword", "password"],
          properties: {
            currentPassword: { type: "string", minLength: 1, maxLength: 72 },
            password: { type: "string", minLength: 8, maxLength: 72 },
          },
        },
        schema: message,
      }),
    },
    "/api/usuarios": {
      get: op("Usuários", "Listar usuários", "usuarios.manage", { query: [...pageQuery, queryParam("q", { type: "string", maxLength: 80 })], schema: list }),
      post: op("Usuários", "Criar usuário", "usuarios.manage", {
        status: 201,
        conflict: true,
        body: {
          type: "object",
          required: ["name", "email", "password", "roleLabel", "sector", "profiles"],
          properties: {
            name: { type: "string", minLength: 3, maxLength: 120 },
            email: { type: "string", format: "email" },
            password: { type: "string", minLength: 8, maxLength: 72 },
            roleLabel: { type: "string", minLength: 2, maxLength: 80 },
            sector: { type: "string", minLength: 2, maxLength: 80 },
            council: { type: "string", maxLength: 80, nullable: true },
            profiles,
            active: { type: "boolean" },
          },
        },
      }),
    },
    "/api/usuarios/{id}": {
      get: op("Usuários", "Detalhe do usuário", "usuarios.manage", { params: [pathParam("id")], missing: true }),
      patch: op("Usuários", "Atualizar usuário", "usuarios.manage", {
        params: [pathParam("id")],
        missing: true,
        body: {
          type: "object",
          properties: {
            name: { type: "string", minLength: 3, maxLength: 120 },
            roleLabel: { type: "string", minLength: 2, maxLength: 80 },
            sector: { type: "string", minLength: 2, maxLength: 80 },
            council: { type: "string", maxLength: 80, nullable: true },
            profiles,
            active: { type: "boolean" },
            password: { type: "string", minLength: 8, maxLength: 72 },
          },
        },
      }),
    },
    "/api/idosos": {
      get: op("Prontuário", "Pesquisar idosos com filtros combinados", "modulo.idosos ou prontuario.view", {
        query: [...pageQuery, queryParam("q", { type: "string" }), queryParam("status", { type: "string" }),
          queryParam("presenceStatus", { type: "string" }), queryParam("active", { type: "boolean" }),
          queryParam("wing", { type: "string" }), queryParam("room", { type: "string" }),
          queryParam("bed", { type: "string" })], schema: list,
      }),
      post: op("Prontuário", "Cadastrar idoso", "cadastro.idosos.manage", { status: 201, conflict: true,
        body: { type: "object", required: ["name", "treatment", "sex", "birthDate", "admissionDate", "wing", "room", "bed"],
          properties: residentProperties },
      }),
    },
    "/api/idosos/{id}": {
      get: op("Prontuário", "Consultar cadastro do idoso", "modulo.idosos ou prontuario.view", { params: [pathParam("id")], missing: true }),
      patch: op("Prontuário", "Editar cadastro e situação do idoso", "cadastro.idosos.manage", {
        params: [pathParam("id")], missing: true, conflict: true,
        body: { type: "object", properties: residentProperties },
      }),
    },
    "/api/idosos/{id}/resumo": {
      get: op("Prontuário", "Resumo cadastral e avisos do idoso", "modulo.idosos ou prontuario.view", { params: [pathParam("id")], missing: true }),
    },
    "/api/idosos/{id}/historico": {
      get: op("Prontuário", "Histórico de alterações cadastrais", "cadastro.idosos.manage", { params: [pathParam("id")], missing: true, schema: list }),
    },
    "/api/idosos/{id}/transferencias": {
      get: op("Prontuário", "Histórico de localização do idoso", "modulo.idosos ou prontuario.view", { params: [pathParam("id")], missing: true }),
      post: op("Prontuário", "Transferir idoso de leito", "cadastro.idosos.manage", { params: [pathParam("id")], missing: true, conflict: true,
        body: { type: "object", required: ["wing", "room", "bed", "reason"], properties: {
          wing: residentProperties.wing, room: residentProperties.room, bed: residentProperties.bed,
          reason: { type: "string", minLength: 5, maxLength: 500 },
        } },
      }),
    },
    "/api/idosos/{id}/contatos": {
      get: op("Prontuário", "Listar contatos do idoso", "modulo.idosos ou prontuario.view", { params: [pathParam("id")], schema: list }),
      post: op("Prontuário", "Adicionar contato do idoso", "cadastro.idosos.manage", { status: 201, params: [pathParam("id")],
        body: { type: "object", required: ["name", "relation", "phone"], properties: contactProperties },
      }),
    },
    "/api/idosos/{id}/contatos/{childId}": {
      patch: op("Prontuário", "Atualizar contato", "cadastro.idosos.manage", { params: [pathParam("id"), pathParam("childId")], missing: true,
        body: { type: "object", properties: contactProperties },
      }),
      delete: op("Prontuário", "Remover contato", "cadastro.idosos.manage", { params: [pathParam("id"), pathParam("childId")], missing: true }),
    },
    "/api/idosos/{id}/avisos": {
      get: op("Prontuário", "Listar avisos contextuais", "modulo.idosos ou prontuario.view", { params: [pathParam("id")], schema: list,
        query: [queryParam("context", { type: "string", enum: ["cadastro", "prontuario", "ambos"] }), queryParam("includeInactive", { type: "boolean" })],
      }),
      post: op("Prontuário", "Criar aviso contextual", "avisos.manage", { status: 201, params: [pathParam("id")],
        body: { type: "object", required: ["label", "kind"], properties: alertProperties },
      }),
    },
    "/api/idosos/{id}/avisos/{childId}": {
      patch: op("Prontuário", "Editar aviso contextual", "avisos.manage", { params: [pathParam("id"), pathParam("childId")], missing: true,
        body: { type: "object", properties: alertProperties },
      }),
      delete: op("Prontuário", "Inativar aviso contextual", "avisos.manage", { params: [pathParam("id"), pathParam("childId")], missing: true }),
    },
    "/api/quartos": {
      get: op("Prontuário", "Consultar quartos, leitos e ocupação", "modulo.idosos ou prontuario.view", { schema: list,
        query: [queryParam("wing", { type: "string" }), queryParam("active", { type: "boolean" })],
      }),
      post: op("Prontuário", "Cadastrar quarto e leitos", "leitos.manage", { status: 201, conflict: true,
        body: { type: "object", required: ["wing", "number"], properties: {
          wing: residentProperties.wing, number: residentProperties.room, active: { type: "boolean" },
          beds: { type: "array", minItems: 1, maxItems: 20, items: residentProperties.bed },
        } },
      }),
    },
    "/api/quartos/{id}": {
      get: op("Prontuário", "Consultar quarto e ocupantes", "modulo.idosos ou prontuario.view", { params: [pathParam("id")], missing: true }),
      patch: op("Prontuário", "Editar ou inativar quarto", "leitos.manage", { params: [pathParam("id")], missing: true, conflict: true,
        body: { type: "object", properties: { wing: residentProperties.wing, number: residentProperties.room, active: { type: "boolean" } } },
      }),
    },
    "/api/quartos/{id}/leitos": {
      post: op("Prontuário", "Cadastrar leito", "leitos.manage", { status: 201, params: [pathParam("id")], conflict: true,
        body: { type: "object", required: ["label"], properties: { label: residentProperties.bed, active: { type: "boolean" } } },
      }),
    },
    "/api/quartos/{id}/leitos/{bedId}": {
      patch: op("Prontuário", "Editar ou inativar leito", "leitos.manage", { params: [pathParam("id"), pathParam("bedId")], missing: true, conflict: true,
        body: { type: "object", properties: { label: residentProperties.bed, active: { type: "boolean" } } },
      }),
    },
    "/api/prontuarios": {
      get: op("Prontuário", "Listar prontuários", "prontuario.view", {
        query: [
          ...pageQuery,
          queryParam("q", { type: "string", maxLength: 80 }),
          queryParam("status", { type: "string", enum: ["estavel", "observacao", "cuidado_especial", "hospital"] }),
          queryParam("wing", { type: "string", maxLength: 40 }),
          queryParam("tag", { type: "string", maxLength: 40 }),
        ],
        schema: list,
      }),
    },
    "/api/prontuarios/acesso/perfis": {
      get: op("Prontuário", "Consultar acesso clínico por perfil", "usuarios.manage", { schema: list }),
    },
    "/api/prontuarios/acesso/perfis/{roleId}": {
      put: op("Prontuário", "Definir acesso clínico do perfil", "usuarios.manage", {
        params: [pathParam("roleId")], missing: true,
        body: { type: "object", required: ["view", "edit"], properties: {
          view: { type: "boolean" }, edit: { type: "boolean", description: "Exige view=true." },
        } },
      }),
    },
    "/api/prontuarios/{patientId}": {
      get: op("Prontuário", "Detalhe do prontuário", "prontuario.view", { params: patient, missing: true }),
    },
    "/api/prontuarios/{patientId}/dados-clinicos": {
      get: op("Prontuário", "Consultar dados clínicos por seção", "clinico.view", { params: patient, missing: true }),
      put: op("Prontuário", "Atualizar dados clínicos por seção", "clinico.edit", { params: patient, missing: true,
        body: { type: "object", required: ["sections"], properties: {
          sections: { type: "array", minItems: 1, maxItems: 12, items: { type: "object", required: ["id", "title", "fields"], properties: {
            id: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,39}$" },
            title: { type: "string", minLength: 2, maxLength: 100 },
            fields: { type: "array", minItems: 1, maxItems: 30, items: { type: "object", required: ["label", "value"], properties: {
              label: { type: "string", minLength: 2, maxLength: 100 }, value: { type: "string", minLength: 1, maxLength: 2000 },
            } } },
          } } },
        } },
      }),
    },
    "/api/prontuarios/{patientId}/dados-clinicos/historico": {
      get: op("Prontuário", "Histórico das alterações clínicas com valores anteriores e atuais", "clinico.view", {
        params: patient, query: pageQuery, missing: true, schema: list,
      }),
    },
    "/api/prontuarios/{patientId}/completo": {
      get: op("Prontuário", "Consultar seções autorizadas do prontuário", "prontuario.view", { params: patient, missing: true }),
    },
    "/api/prontuarios/{patientId}/linha-do-tempo": {
      get: op("Prontuário", "Linha do tempo consolidada por permissão", "prontuario.view", { params: patient,
        query: [...pageQuery, queryParam("from", { type: "string", format: "date-time" }),
          queryParam("to", { type: "string", format: "date-time" }),
          queryParam("type", { type: "string", enum: ["evolucao", "sinal_vital", "ocorrencia", "documento", "plano", "atendimento"] })],
        schema: list,
      }),
    },
    "/api/prontuarios/{patientId}/ficha": {
      get: op("Prontuário", "Exportar ficha JSON auditada com campos permitidos", "ficha.export", { params: patient, missing: true }),
    },
    "/api/prontuarios/{patientId}/evolucoes": {
      get: op("Prontuário", "Listar evoluções", "evolucao.view", { params: patient, schema: list,
        query: [...pageQuery, queryParam("from", { type: "string", format: "date-time" }),
          queryParam("to", { type: "string", format: "date-time" }), queryParam("authorId", ident),
          queryParam("type", { type: "string", enum: ["rotina", "reavaliacao", "cuidado", "intercorrencia"] })],
      }),
      post: op("Prontuário", "Registrar evolução", "evolucao.create", {
        status: 201,
        params: patient,
        body: { ...evolution, required: ["type", "title", "description"] },
      }),
    },
    "/api/prontuarios/{patientId}/evolucoes/{id}": {
      patch: op("Prontuário", "Editar rascunho de evolução", "evolucao.create", {
        params: patientAndId,
        missing: true,
        conflict: true,
        body: evolution,
      }),
    },
    "/api/prontuarios/{patientId}/evolucoes/{id}/finalizar": {
      post: op("Prontuário", "Finalizar evolução", "evolucao.create", { params: patientAndId, missing: true, conflict: true }),
    },
    "/api/prontuarios/{patientId}/evolucoes/{id}/corrigir": {
      post: op("Prontuário", "Corrigir evolução finalizada", "evolucao.correct", {
        params: patientAndId,
        missing: true,
        conflict: true,
        body: {
          type: "object",
          required: ["reason", "description"],
          properties: {
            reason: { type: "string", minLength: 5, maxLength: 500 },
            description: { type: "string", minLength: 10, maxLength: 8000 },
          },
        },
      }),
    },
    "/api/prontuarios/{patientId}/evolucoes/{id}/correcoes": {
      get: op("Prontuário", "Histórico de correções", "evolucao.view", { params: patientAndId, schema: list }),
    },
    "/api/prontuarios/{patientId}/sinais-vitais": {
      get: op("Prontuário", "Listar sinais vitais", "vitais.view", {
        params: patient,
        query: [queryParam("kind", { type: "string", enum: ["pa", "glicemia"] }),
          queryParam("from", { type: "string", format: "date-time" }), queryParam("to", { type: "string", format: "date-time" })],
        schema: list,
      }),
      post: op("Prontuário", "Registrar sinal vital", "vitais.create", {
        status: 201,
        params: patient,
        body: {
          type: "object",
          required: ["kind", "context"],
          properties: {
            kind: { type: "string", enum: ["pa", "glicemia"] },
            at: { type: "string", format: "date-time" },
            systolic: { type: "integer", minimum: 40, maximum: 250 },
            diastolic: { type: "integer", minimum: 20, maximum: 150 },
            pulse: { type: "integer", minimum: 30, maximum: 220 },
            glucose: { type: "integer", minimum: 20, maximum: 600 },
            context: { type: "string", minLength: 2, maxLength: 120 },
          },
        },
      }),
    },
    "/api/prontuarios/{patientId}/sinais-vitais/grafico": {
      get: op("Prontuário", "Série temporal de pressão e glicemia", "vitais.view", { params: patient,
        query: [queryParam("kind", { type: "string", enum: ["pa", "glicemia"] }),
          queryParam("from", { type: "string", format: "date-time" }), queryParam("to", { type: "string", format: "date-time" })],
      }),
    },
    "/api/prontuarios/{patientId}/ocorrencias": {
      get: op("Prontuário", "Listar ocorrências", "ocorrencia.view", { params: patient, schema: list }),
      post: op("Prontuário", "Registrar ocorrência", "ocorrencia.create", {
        status: 201,
        params: patient,
        body: {
          type: "object",
          required: ["category", "title", "description", "responsibleId"],
          properties: {
            category: { type: "string", minLength: 2, maxLength: 60 },
            title: { type: "string", minLength: 3, maxLength: 160 },
            description: { type: "string", minLength: 10, maxLength: 4000 },
            at: { type: "string", format: "date-time" },
            responsibleId: ident,
            priority: { type: "string", enum: ["normal", "atencao"] },
          },
        },
      }),
    },
    "/api/prontuarios/{patientId}/ocorrencias/{id}": {
      get: op("Prontuário", "Consultar ocorrência e histórico", "ocorrencia.view", { params: patientAndId, missing: true }),
    },
    "/api/prontuarios/{patientId}/ocorrencias/{id}/acompanhamentos": {
      post: op("Prontuário", "Acompanhar ocorrência", "ocorrencia.followup", {
        status: 201,
        params: patientAndId,
        conflict: true,
        body: { type: "object", required: ["text"], properties: { text: { type: "string", minLength: 5, maxLength: 2000 } } },
      }),
    },
    "/api/prontuarios/{patientId}/ocorrencias/{id}/encerrar": {
      post: op("Prontuário", "Encerrar ocorrência", "ocorrencia.close", {
        params: patientAndId,
        conflict: true,
        body: {
          type: "object",
          required: ["text"],
          properties: {
            text: { type: "string", minLength: 5, maxLength: 2000 },
            notes: { type: "string", maxLength: 2000 },
          },
        },
      }),
    },
    "/api/prontuarios/{patientId}/documentos": {
      get: op("Prontuário", "Listar documentos", "documento.view", { params: patient, schema: list }),
      post: op("Prontuário", "Enviar documento", "documento.upload", {
        status: 201,
        params: patient,
        multipart: {
          type: "object",
          required: ["arquivo", "type"],
          properties: {
            arquivo: { type: "string", format: "binary", description: "PDF, JPG, PNG ou DOCX, até 8 MB." },
            type: { type: "string", minLength: 2, maxLength: 80 },
            description: { type: "string" },
            linkedRecordType: { type: "string", enum: ["evolucao", "ocorrencia", "plano"] },
            linkedRecordId: ident,
          },
        },
      }),
    },
    "/api/prontuarios/{patientId}/documentos/{id}/download": {
      get: op("Prontuário", "Baixar documento", "documento.download", { params: patientAndId, missing: true, binary: true }),
    },
    "/api/prontuarios/{patientId}/documentos/{id}/arquivar": {
      post: op("Prontuário", "Arquivar documento", "documento.archive", { params: patientAndId, missing: true }),
    },
    "/api/prontuarios/{patientId}/planos": {
      get: op("Prontuário", "Listar planos de cuidado", "plano.view", { params: patient, schema: list }),
      post: op("Prontuário", "Criar plano de cuidado", "plano.create", {
        status: 201,
        params: patient,
        body: {
          type: "object",
          required: ["title", "area", "objective", "responsibleId", "startDate", "actions"],
          properties: {
            title: { type: "string", minLength: 3, maxLength: 160 },
            area: { type: "string", minLength: 2, maxLength: 60 },
            objective: { type: "string", minLength: 10, maxLength: 2000 },
            responsibleId: ident,
            startDate: date,
            endDate: { ...date, nullable: true },
            status: { type: "string", enum: ["ativo", "encerrado", "futuro"] },
            actions: {
              type: "array",
              minItems: 1,
              maxItems: 20,
              items: {
                type: "object",
                required: ["title", "responsibleId", "frequency"],
                properties: {
                  title: { type: "string", minLength: 3, maxLength: 200 },
                  responsibleId: ident,
                  frequency: { type: "string", minLength: 2, maxLength: 40 },
                },
              },
            },
          },
        },
      }),
    },
    "/api/prontuarios/{patientId}/planos/{id}": {
      get: op("Prontuário", "Consultar plano, ações e histórico", "plano.view", { params: patientAndId, missing: true }),
      patch: op("Prontuário", "Revisar plano com antes e depois", "plano.edit", { params: patientAndId, missing: true,
        body: { type: "object", required: ["reason"], properties: {
          reason: { type: "string", minLength: 5, maxLength: 500 }, title: { type: "string", minLength: 3, maxLength: 160 },
          area: { type: "string", minLength: 2, maxLength: 60 }, objective: { type: "string", minLength: 10, maxLength: 2000 },
          responsibleId: ident, startDate: date, endDate: { ...date, nullable: true },
          status: { type: "string", enum: ["ativo", "encerrado", "futuro"] },
        } },
      }),
    },
    "/api/prontuarios/{patientId}/planos/{id}/atualizacoes": {
      post: op("Prontuário", "Registrar atualização do plano", "plano.edit", {
        status: 201,
        params: patientAndId,
        missing: true,
        body: { type: "object", required: ["text"], properties: { text: { type: "string", minLength: 5, maxLength: 2000 } } },
      }),
    },
    "/api/pae/modelos": {
      get: op("PAE", "Listar modelos", "pae.template.view", { schema: list }),
      post: op("PAE", "Criar modelo", "pae.template.manage", {
        status: 201,
        body: {
          type: "object",
          required: ["name", "description", "responsibleIds", "fields", "actions"],
          properties: {
            name: { type: "string", minLength: 3, maxLength: 160 },
            description: { type: "string", minLength: 10, maxLength: 2000 },
            responsibleIds: { type: "array", minItems: 1, items: ident },
            fields: {
              type: "array",
              minItems: 1,
              maxItems: 30,
              items: {
                type: "object",
                required: ["label", "fieldType"],
                properties: {
                  label: { type: "string", minLength: 2, maxLength: 160 },
                  fieldType: { type: "string", enum: ["texto", "texto_longo", "selecao", "sim_nao", "numero", "data"] },
                  required: { type: "boolean" },
                  options: { type: "array", maxItems: 20, items: { type: "string", minLength: 1, maxLength: 80 } },
                },
              },
            },
            actions: {
              type: "array",
              minItems: 1,
              maxItems: 30,
              items: {
                type: "object",
                required: ["title", "roleLabel"],
                properties: {
                  title: { type: "string", minLength: 3, maxLength: 200 },
                  roleLabel: { type: "string", minLength: 2, maxLength: 80 },
                },
              },
            },
            status: { type: "string", enum: ["vigente", "arquivado"] },
          },
        },
      }),
    },
    "/api/pae/modelos/{id}": {
      get: op("PAE", "Detalhe do modelo", "pae.template.view", { params: [pathParam("id")], missing: true }),
    },
    "/api/pae/modelos/{id}/status": {
      patch: op("PAE", "Arquivar ou reativar modelo", "pae.template.manage", {
        params: [pathParam("id")], missing: true,
        body: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["vigente", "arquivado"] } } },
      }),
    },
    "/api/pae": {
      get: op("PAE", "Listar PAE", "pae.view", { query: [queryParam("patientId", ident)], schema: list }),
      post: op("PAE", "Abrir PAE", "pae.create", {
        status: 201,
        body: {
          type: "object",
          required: ["patientId", "templateId", "responsibleId", "startDate", "values"],
          properties: {
            patientId: ident,
            templateId: ident,
            responsibleId: ident,
            startDate: date,
            reviewDate: date,
            values: { type: "object", additionalProperties: { type: "string", maxLength: 2000 } },
            actions: { type: "array", items: { type: "object", properties: {
              templateActionId: ident, responsibleId: ident, dueDate: date,
            } } },
          },
        },
      }),
    },
    "/api/pae/pendencias": {
      get: op("PAE", "Relatório de ações do PAE", "pae.view", { schema: list,
        query: [queryParam("patientId", ident), queryParam("responsibleId", ident),
          queryParam("dueFrom", date), queryParam("dueUntil", date),
          queryParam("status", { type: "string", enum: ["pendente", "executada", "cancelada", "todos"] }),
          queryParam("paeStatus", { type: "string", enum: ["vigente", "em_revisao", "encerrado"] })],
      }),
    },
    "/api/pae/{id}": {
      get: op("PAE", "Detalhe do PAE", "pae.view", { params: [pathParam("id")], missing: true }),
    },
    "/api/pae/{id}/versoes": {
      get: op("PAE", "Histórico de versões do PAE", "pae.view", { params: [pathParam("id")], missing: true, schema: list }),
    },
    "/api/pae/{id}/versoes/{version}": {
      get: op("PAE", "Consultar versão do PAE", "pae.view", { params: [pathParam("id"), pathParam("version")], missing: true }),
    },
    "/api/pae/{id}/acoes/{actionId}/executar": {
      post: op("PAE", "Executar ação", "pae.execute", {
        params: [pathParam("id"), pathParam("actionId")],
        conflict: true,
        body: { type: "object", properties: { notes: { type: "string", maxLength: 2000 } } },
      }),
    },
    "/api/pae/{id}/revisar": {
      post: op("PAE", "Revisar PAE", "pae.review", {
        params: [pathParam("id")],
        conflict: true,
        body: { type: "object", required: ["reviewDate"], properties: {
          reviewDate: date, responsibleId: ident, status: { type: "string", enum: ["vigente", "em_revisao", "encerrado"] },
          values: { type: "object", additionalProperties: { type: "string" } },
          actions: { type: "array", items: { type: "object", properties: {
            id: ident, title: { type: "string" }, responsibleId: ident, dueDate: date,
            status: { type: "string", enum: ["pendente", "executada", "cancelada"] },
          } } }, summary: { type: "string" },
        } },
      }),
    },
    "/api/pop": {
      get: op("POP", "Listar POP aplicáveis", "pop.view", { schema: list, query: [
        queryParam("q", { type: "string" }), queryParam("category", { type: "string" }),
        queryParam("relatedKind", { type: "string" }), queryParam("relatedLabel", { type: "string" }),
        queryParam("status", { type: "string", enum: ["aplicavel", "vigente", "vencendo", "vencido", "rascunho", "arquivado", "todos"] }),
      ] }),
      post: op("POP", "Criar POP", "pop.manage", { status: 201, conflict: true, body: popBody }),
    },
    "/api/pop/{id}": {
      get: op("POP", "Detalhe do POP", "pop.view", { params: [pathParam("id")], missing: true }),
    },
    "/api/pop/{id}/status": {
      patch: op("POP", "Alterar status do POP", "pop.manage", { params: [pathParam("id")], missing: true,
        body: { type: "object", required: ["status"], properties: { status: { type: "string", enum: ["rascunho", "vigente", "arquivado"] } } },
      }),
    },
    "/api/pop/{id}/versoes/{version}": {
      get: op("POP", "Consultar versão do POP", "pop.manage", { params: [pathParam("id"), pathParam("version")], missing: true }),
    },
    "/api/pop/{id}/versoes": {
      post: op("POP", "Publicar nova versão", "pop.manage", {
        status: 201,
        params: [pathParam("id")],
        conflict: true,
        body: {
          ...popBody,
          required: ["title", "category", "purpose", "validFrom", "validUntil", "sections", "summary"],
        },
      }),
    },
    "/api/farmacia/medicamentos": {
      get: op("Farmácia", "Listar medicamentos", "modulo.farmacia", { schema: list }),
      post: op("Farmácia", "Cadastrar medicamento", "estoque.manage", {
        status: 201,
        body: {
          type: "object",
          required: ["name", "activeIngredient", "form", "strength", "unit", "minQty", "location"],
          properties: {
            name: { type: "string", minLength: 2, maxLength: 160 },
            activeIngredient: { type: "string", minLength: 2, maxLength: 160 },
            form: { type: "string", minLength: 2, maxLength: 80 },
            strength: { type: "string", minLength: 1, maxLength: 40 },
            unit: { type: "string", minLength: 1, maxLength: 30 },
            minQty: { type: "integer", minimum: 0, maximum: 1000000 },
            location: { type: "string", minLength: 2, maxLength: 80 },
            coldChain: { type: "boolean" },
          },
        },
      }),
    },
    "/api/farmacia/medicamentos/{id}": {
      get: op("Farmácia", "Detalhe do medicamento", "modulo.farmacia", { params: [pathParam("id")], missing: true }),
    },
    "/api/farmacia/medicamentos/{id}/lotes": {
      post: op("Farmácia", "Entrada de lote", "estoque.manage", {
        status: 201,
        params: [pathParam("id")],
        body: {
          type: "object",
          required: ["code", "expiry", "qty", "supplier"],
          properties: {
            code: { type: "string", minLength: 2, maxLength: 40 },
            expiry: date,
            qty: { type: "integer", minimum: 1, maximum: 1000000 },
            supplier: { type: "string", minLength: 2, maxLength: 120 },
          },
        },
      }),
    },
    "/api/farmacia/prescricoes": {
      get: op("Farmácia", "Listar prescrições", "modulo.farmacia", { query: [queryParam("patientId", ident)], schema: list }),
      post: op("Farmácia", "Prescrever", "farmacia.prescrever", {
        status: 201,
        body: {
          type: "object",
          required: ["patientId", "startDate", "itens"],
          properties: {
            patientId: ident,
            startDate: date,
            endDate: { ...date, nullable: true },
            itens: {
              type: "array",
              minItems: 1,
              items: {
                type: "object",
                required: ["produtoId", "dose", "via", "horarios"],
                properties: {
                  produtoId: { type: "string", format: "uuid" },
                  dose: { type: "string", minLength: 1, maxLength: 80 },
                  unidadesPorDose: { type: "number", exclusiveMinimum: 0 },
                  via: { type: "string", minLength: 1, maxLength: 40 },
                  instrucoes: { type: "string", maxLength: 500, nullable: true },
                  horarios: { type: "array", minItems: 1, items: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" } },
                },
              },
            },
          },
        },
      }),
    },
    "/api/farmacia/prescricoes/{id}": {
      patch: op("Farmácia", "Alterar status da prescrição", "farmacia.prescrever", {
        params: [pathParam("id")],
        body: { type: "object", required: ["status", "motivo"], properties: { status: { type: "string", enum: ["ativa", "suspensa", "encerrada"] }, motivo: { type: "string", minLength: 1, maxLength: 500 } } },
      }),
    },
    "/api/farmacia/administracoes": {
      get: op("Farmácia", "Listar administrações", "modulo.farmacia", { schema: list }),
      post: op("Farmácia", "Registrar administração", "farmacia.administrar", {
        status: 201,
        conflict: true,
        body: {
          type: "object",
          required: ["itemPrescricaoId", "scheduledAt", "status"],
          properties: {
            itemPrescricaoId: { type: "string", format: "uuid" },
            scheduledAt: { type: "string", format: "date-time" },
            status: { type: "string", enum: ["administrada", "recusada", "adiada", "nao_administrada", "cancelada"] },
            quantidade: { type: "number", exclusiveMinimum: 0 },
            motivo: { type: "string", maxLength: 500 },
          },
        },
      }),
    },
    "/api/farmacia/dispensacoes": {
      get: op("Farmácia", "Listar dispensações", "modulo.farmacia", { schema: list }),
      post: op("Farmácia", "Dispensar lote", "farmacia.dispensar", {
        status: 201,
        body: {
          type: "object",
          required: ["lotId", "patientId", "qty"],
          properties: {
            lotId: { type: "string", format: "uuid" },
            patientId: ident,
            qty: { type: "number", exclusiveMinimum: 0 },
            itemPrescricaoId: { type: "string", format: "uuid" },
            notes: { type: "string", maxLength: 500 },
          },
        },
      }),
    },
    "/api/estoque/itens": {
      get: op("Estoque", "Listar itens", "modulo.estoque", { schema: list }),
      post: op("Estoque", "Cadastrar item", "estoque.manage", {
        status: 201,
        body: {
          type: "object",
          required: ["name", "category", "unit", "minQty", "location"],
          properties: {
            name: { type: "string", minLength: 2, maxLength: 160 },
            category: { type: "string", enum: ["medicamento", "insumo_enfermagem", "higiene", "alimentacao", "limpeza", "epi", "utilitario"] },
            unit: { type: "string", minLength: 1, maxLength: 30 },
            minQty: { type: "integer", minimum: 0, maximum: 1000000 },
            location: { type: "string", minLength: 2, maxLength: 80 },
            qty: { type: "integer", minimum: 0, maximum: 1000000 },
          },
        },
      }),
    },
    "/api/estoque/movimentacoes": {
      get: op("Estoque", "Listar movimentações", "modulo.estoque", { schema: list }),
      post: op("Estoque", "Entrada ou saída", "estoque.movimentar", {
        status: 201,
        body: {
          type: "object",
          required: ["loteId", "type", "qty", "reason"],
          properties: {
            loteId: { type: "string", format: "uuid" },
            type: { type: "string", enum: ["entrada", "saida", "descarte"] },
            qty: { type: "number", exclusiveMinimum: 0 },
            reason: { type: "string", minLength: 3, maxLength: 200 },
          },
        },
      }),
    },
    "/api/estoque/inventarios": {
      post: op("Estoque", "Fechar inventário", "estoque.inventario", {
        status: 201,
        body: {
          type: "object",
          required: ["titulo", "lines"],
          properties: {
            titulo: { type: "string", minLength: 1, maxLength: 160 },
            lines: {
              type: "array",
              minItems: 1,
              maxItems: 200,
              items: {
                type: "object",
                required: ["loteId", "quantidadeContada"],
                properties: {
                  loteId: { type: "string", format: "uuid" },
                  quantidadeContada: { type: "number", minimum: 0 },
                  justificativa: { type: "string", minLength: 1, maxLength: 500 },
                },
              },
            },
          },
        },
      }),
    },
    "/api/temperatura/equipamentos": {
      get: op("Temperatura", "Listar equipamentos", "modulo.temperatura", { schema: list }),
      post: op("Temperatura", "Cadastrar equipamento", "temperatura.manage", {
        status: 201,
        body: {
          type: "object",
          required: ["name", "location", "kind", "minTemp", "maxTemp"],
          properties: {
            name: { type: "string", minLength: 2, maxLength: 120 },
            location: { type: "string", minLength: 2, maxLength: 80 },
            kind: { type: "string", enum: ["freezer", "geladeira", "camara", "ambiente"] },
            minTemp: { type: "number", minimum: -50, maximum: 60 },
            maxTemp: { type: "number", minimum: -50, maximum: 60 },
          },
        },
      }),
    },
    "/api/temperatura/equipamentos/{id}": {
      get: op("Temperatura", "Detalhe do equipamento", "modulo.temperatura", { params: [pathParam("id")], missing: true }),
    },
    "/api/temperatura/equipamentos/{id}/sensores": {
      post: op("Temperatura", "Cadastrar sensor", "temperatura.manage", {
        status: 201,
        params: [pathParam("id")],
        body: { type: "object", required: ["code"], properties: { code: { type: "string", minLength: 2, maxLength: 40 } } },
      }),
    },
    "/api/temperatura/alertas": {
      get: op("Temperatura", "Listar alertas", "temperatura.alertas", {
        query: [queryParam("status", { type: "string", enum: ["aberta", "reconhecida", "resolvida"] })],
        schema: list,
      }),
    },
    "/api/temperatura/alertas/{id}/reconhecer": {
      post: op("Temperatura", "Reconhecer ocorrência", "temperatura.alertas", {
        params: [pathParam("id")],
        conflict: true,
        body: { type: "object", required: ["motivo"], properties: { motivo: { type: "string", minLength: 1, maxLength: 500 } } },
      }),
    },
    "/api/temperatura/alertas/{id}/resolver": {
      post: op("Temperatura", "Resolver ocorrência", "temperatura.alertas", {
        params: [pathParam("id")],
        conflict: true,
        body: { type: "object", required: ["motivo"], properties: { motivo: { type: "string", minLength: 1, maxLength: 500 } } },
      }),
    },
    "/api/temperatura/leituras": {
      post: op("Temperatura", "Registrar leitura", "temperatura.registrar", {
        status: 201,
        body: {
          type: "object",
          required: ["equipmentId", "value"],
          properties: {
            equipmentId: ident,
            sensorId: ident,
            value: { type: "number", minimum: -9999.99, maximum: 9999.99 },
            at: { type: "string", format: "date-time" },
          },
        },
        schema: {
          type: "object",
          properties: {
            reading: entity,
            alert: { nullable: true, allOf: [entity] },
          },
        },
      }),
    },
    "/api/modulos": { get: op("Operação", "Módulos visíveis ao perfil", null, { schema: list }) },
    "/api/modulos/{id}": { get: op("Operação", "Detalhe do módulo", null, { params: [pathParam("id")], missing: true }) },
    "/api/dashboard": { get: op("Operação", "Indicadores", "modulo.dashboard") },
    "/api/notificacoes": { get: op("Operação", "Listar notificações", null, { schema: list }) },
    "/api/notificacoes/{id}/ler": { post: op("Operação", "Marcar notificação como lida", null, { params: [pathParam("id")], missing: true }) },
    "/api/funcionarios": { get: { ...op("Operação", "Listar equipe", "modulo.funcionarios", { schema: list }), deprecated: true, description: "Obsoleto: substituído pela agenda única do Grupo 3 (/api/colaboradores). Mantido sem alterações para compatibilidade." } },
    "/api/agenda": {
      get: { ...op("Operação", "Listar agenda", "modulo.agenda", { schema: list }), deprecated: true, description: "Obsoleto: substituído pela agenda única do Grupo 3 (/api/agendamentos). Mantido sem alterações para compatibilidade." },
      post: op("Operação", "Agendar", "modulo.agenda", {
        deprecated: true,
        status: 201,
        body: {
          type: "object",
          required: ["title", "professionalId", "startsAt", "endsAt", "kind"],
          properties: {
            title: { type: "string", minLength: 3, maxLength: 160 },
            patientId: { ...ident, nullable: true },
            professionalId: ident,
            startsAt: { type: "string", format: "date-time" },
            endsAt: { type: "string", format: "date-time" },
            kind: { type: "string", minLength: 2, maxLength: 40 },
            notes: { type: "string", maxLength: 1000 },
          },
        },
      }),
    },
    "/api/visitas": {
      get: op("Operação", "Listar visitas", "modulo.visitas", { schema: list }),
      post: op("Operação", "Registrar visita", "modulo.visitas", {
        status: 201,
        body: {
          type: "object",
          required: ["patientId", "visitorName", "relation", "visitType", "visitStartAt", "visitEndAt"],
          properties: {
            patientId: ident,
            visitorName: { type: "string", minLength: 3, maxLength: 120 },
            relation: {
              type: "string",
              enum: ["Filho(a)", "Neto(a)", "Cônjuge", "Irmão(ã)", "Sobrinho(a)", "Amigo(a)", "Representante legal", "Outro"],
            },
            document: { type: "string", maxLength: 40, nullable: true },
            phone: { type: "string", maxLength: 30, nullable: true },
            companions: { type: "integer", minimum: 0, maximum: 3, default: 0 },
            visitType: { type: "string", enum: ["agendada", "avulsa"] },
            visitStartAt: { type: "string", format: "date-time" },
            visitEndAt: { type: "string", format: "date-time" },
            notes: { type: "string", maxLength: 500, nullable: true },
          },
        },
      }),
    },
    "/api/visitas/{id}/historico": {
      get: op("Operação", "Consultar histórico da visita", "modulo.visitas", { params: [pathParam("id")], missing: true, schema: list }),
    },
    "/api/visitas/{id}/check-in": {
      patch: op("Operação", "Registrar entrada do visitante", "modulo.visitas", { params: [pathParam("id")], conflict: true, missing: true }),
    },
    "/api/visitas/{id}/check-out": {
      patch: op("Operação", "Registrar saída do visitante", "modulo.visitas", { params: [pathParam("id")], conflict: true, missing: true }),
    },
    "/api/visitas/{id}/reschedule": {
      patch: op("Operação", "Reagendar visita", "modulo.visitas", {
        params: [pathParam("id")], conflict: true, missing: true,
        body: {
          type: "object",
          required: ["visitStartAt", "visitEndAt"],
          properties: {
            visitStartAt: { type: "string", format: "date-time" },
            visitEndAt: { type: "string", format: "date-time" },
          },
        },
      }),
    },
    "/api/visitas/{id}/cancel": {
      patch: op("Operação", "Cancelar visita", "modulo.visitas", {
        params: [pathParam("id")], conflict: true, missing: true,
        body: {
          type: "object",
          required: ["reason"],
          properties: { reason: { type: "string", minLength: 2, maxLength: 500 } },
        },
      }),
    },
    "/api/visitas/{id}/no-show": {
      patch: op("Operação", "Registrar não comparecimento", "modulo.visitas", {
        params: [pathParam("id")], conflict: true, missing: true,
        body: {
          type: "object",
          required: ["reason"],
          properties: { reason: { type: "string", minLength: 2, maxLength: 500 } },
        },
      }),
    },
    "/api/emergencias": {
      get: op("Operação", "Listar emergências", "modulo.emergencias", {
        query: [
          ...pageQuery,
          queryParam("status", { type: "string", enum: ["aberta", "em_atendimento", "encaminhada", "resolvida"] }),
          queryParam("severity", { type: "string", enum: ["critica", "alta", "moderada"] }),
        ],
        schema: list,
      }),
      post: op("Operação", "Abrir emergência", "modulo.emergencias", {
        status: 201,
        body: {
          type: "object",
          required: ["type", "severity", "location", "description"],
          properties: {
            patientId: { ...ident, nullable: true },
            type: { type: "string", minLength: 2, maxLength: 80 },
            severity: { type: "string", enum: ["critica", "alta", "moderada"] },
            location: { type: "string", minLength: 2, maxLength: 160 },
            description: { type: "string", minLength: 10, maxLength: 2000 },
            triggeredAt: { type: "string", format: "date-time" },
          },
        },
      }),
    },
    "/api/emergencias/{id}/eventos": {
      get: op("Operação", "Consultar linha do tempo da emergência", "modulo.emergencias", { params: [pathParam("id")], missing: true, schema: list }),
      post: op("Operação", "Registrar ação na emergência", "modulo.emergencias", {
        status: 201,
        params: [pathParam("id")],
        missing: true,
        conflict: true,
        body: {
          type: "object",
          required: ["type", "description"],
          properties: {
            type: { type: "string", enum: ["conduta", "samu", "familia"] },
            description: { type: "string", minLength: 2, maxLength: 2000 },
            occurredAt: { type: "string", format: "date-time" },
            metadata: { type: "object", additionalProperties: true },
          },
        },
      }),
    },
    "/api/emergencias/{id}/assumir": {
      patch: op("Operação", "Assumir atendimento da emergência", "modulo.emergencias", { params: [pathParam("id")], conflict: true, missing: true }),
    },
    "/api/emergencias/{id}/encaminhar": {
      patch: op("Operação", "Encaminhar emergência", "modulo.emergencias", {
        params: [pathParam("id")], conflict: true, missing: true,
        body: {
          type: "object",
          required: ["destination", "description"],
          properties: {
            destination: { type: "string", minLength: 2, maxLength: 160 },
            description: { type: "string", minLength: 2, maxLength: 2000 },
          },
        },
      }),
    },
    "/api/emergencias/{id}/resolver": {
      patch: op("Operação", "Resolver emergência", "modulo.emergencias", {
        params: [pathParam("id")], conflict: true, missing: true,
        body: {
          type: "object",
          required: ["outcome", "closureSummary"],
          properties: {
            outcome: { type: "string", minLength: 2, maxLength: 120 },
            closureSummary: { type: "string", minLength: 2, maxLength: 2000 },
          },
        },
      }),
    },
    "/api/atendimentos": {
      get: { ...op("Operação", "Listar atendimentos do perfil", null, { schema: list }), deprecated: true, description: "Obsoleto: substituído pela agenda única do Grupo 3 (/api/agendamentos e /api/idosos/{idosoId}/atendimentos). Mantido sem alterações para compatibilidade." },
      post: op("Operação", "Registrar atendimento", null, {
        deprecated: true,
        status: 201,
        body: {
          type: "object",
          required: ["patientId", "specialty", "at", "summary"],
          properties: {
            patientId: ident,
            specialty: { type: "string", enum: ["fisioterapia", "medicina", "odontologia", "psicologia", "nutricao"] },
            at: { type: "string", format: "date-time" },
            summary: { type: "string", minLength: 10, maxLength: 4000 },
            status: { type: "string", enum: ["rascunho", "finalizado"] },
          },
        },
      }),
    },
    "/api/relatorios/ocupacao": { get: op("Operação", "Ocupação por ala", "modulo.relatorios", { schema: list }) },
    "/api/relatorios/ocorrencias": { get: op("Operação", "Ocorrências por status", "modulo.relatorios", { schema: list }) },
    "/api/relatorios/estoque": { get: op("Operação", "Estoque baixo e lotes vencidos", "modulo.relatorios") },
    "/api/importacoes": {
      get: op("Operação", "Listar lotes de migração", "dados.import + prontuario.view", { schema: list, query: pageQuery }),
      post: op("Operação", "Preparar prévia de migração por CSV", "dados.import + prontuario.view", {
        status: 201,
        multipart: {
          type: "object",
          required: ["arquivo"],
          properties: {
            arquivo: { type: "string", format: "binary", description: "CSV UTF-8 até 2 MB; consulte /api/importacoes/modelo. Esta operação não cria idosos." },
          },
        },
      }),
    },
    "/api/importacoes/modelo": {
      get: op("Operação", "Consultar modelo e validações da migração", "dados.import + prontuario.view"),
    },
    "/api/importacoes/legado": {
      get: op("Operação", "Consultar histórico das importações anteriores ao fluxo de prévia", "dados.import + prontuario.view", { schema: list }),
    },
    "/api/importacoes/{id}": {
      get: op("Operação", "Consultar lote e prévia por linha", "dados.import + prontuario.view", { params: [pathParam("id")], missing: true }),
    },
    "/api/importacoes/{id}/rejeicoes": {
      get: op("Operação", "Consultar linhas rejeitadas ou ignoradas", "dados.import + prontuario.view", { params: [pathParam("id")], missing: true, schema: list }),
    },
    "/api/importacoes/{id}/linhas/{lineNumber}/historico": {
      get: op("Operação", "Consultar histórico de correções da linha", "dados.import + prontuario.view", {
        params: [pathParam("id"), pathParam("lineNumber")], missing: true, schema: list,
      }),
    },
    "/api/importacoes/{id}/linhas/{lineNumber}": {
      patch: op("Operação", "Corrigir ou ignorar linha da prévia", "dados.import + prontuario.view", {
        params: [pathParam("id"), pathParam("lineNumber")], missing: true, conflict: true,
        body: { type: "object", required: ["data", "reason"], properties: {
          data: { type: "object", additionalProperties: { type: "string" } },
          reason: { type: "string", minLength: 5, maxLength: 500 }, ignore: { type: "boolean" },
        } },
      }),
    },
    "/api/importacoes/{id}/confirmar": {
      post: op("Operação", "Confirmar carga de linhas válidas", "dados.import + prontuario.view", { params: [pathParam("id")], conflict: true }),
    },
    "/api/importacoes/{id}/amostra": {
      post: op("Operação", "Registrar amostra e checklist de validação", "dados.import + prontuario.view", {
        params: [pathParam("id")], conflict: true,
        body: { type: "object", required: ["rows", "checklist", "approved"], properties: {
          rows: { type: "array", minItems: 1, items: { type: "object", required: ["lineNumber"], properties: {
            lineNumber: { type: "integer", minimum: 2 }, notes: { type: "string" },
          } } },
          checklist: { type: "array", minItems: 1, items: { type: "object", required: ["item", "checked"], properties: {
            item: { type: "string" }, checked: { type: "boolean" }, notes: { type: "string" },
          } } },
          approved: { type: "boolean" }, notes: { type: "string" },
        } },
      }),
    },
    "/api/importacoes/{id}/concluir": {
      post: op("Operação", "Concluir lote após amostra aprovada", "dados.import + prontuario.view", {
        params: [pathParam("id")], conflict: true,
        body: { type: "object", required: ["periodStart", "periodEnd", "result"], properties: {
          periodStart: date, periodEnd: date, result: { type: "string", minLength: 3, maxLength: 1000 },
        } },
      }),
    },
    "/api/migracao/documentos": {
      get: op("Operação", "Listar metadados de documentos migrados", "dados.import + prontuario.view + documento.view", {
        query: [queryParam("patientId", ident)], schema: list,
      }),
      post: op("Operação", "Registrar documento digitalizado", "dados.import + prontuario.view + documento.upload", {
        status: 201,
        multipart: { type: "object", required: ["arquivo", "patientId", "category", "documentDate", "origin"], properties: {
          arquivo: { type: "string", format: "binary", description: "PDF, PNG ou JPEG até 8 MB." },
          patientId: ident, category: { type: "string", minLength: 2, maxLength: 80 },
          documentDate: date, origin: { type: "string", minLength: 3, maxLength: 200 },
          sourceIdentifier: { type: "string", maxLength: 120 }, batchId: ident,
          digitizedAt: { type: "string", format: "date-time" }, description: { type: "string", maxLength: 1000 },
        } },
      }),
    },
    ...pathsGrupo3,
    ...pathsGrupo5,
  },
};
