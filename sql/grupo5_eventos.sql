-- =====================================================================
-- SISLAR - Grupo 5: modulo de EVENTOS independente do schema grupo1
--
-- Usa apenas o que ja existe no banco da API:
--   public.users     -> responsaveis, funcionarios e voluntarios (id de texto, ex.: "g2u00")
--   public.patients  -> idosos participantes (id de texto, ex.: "p01")
-- e cria em grupo5 as tabelas proprias de eventos. Nao toca em nenhum outro schema.
--
-- Como aplicar: SQL Editor do Neon, no MESMO banco da DATABASE_URL do Render, com o usuario dono.
-- Script idempotente (pode rodar de novo). Nao depende de grupo1 nem de sql/grupo5.sql.
-- =====================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS grupo5;

-- Fuso institucional usado nos filtros de data (a API chama grupo5.fuso()).
CREATE OR REPLACE FUNCTION grupo5.fuso() RETURNS text
    LANGUAGE sql IMMUTABLE
AS $$ SELECT 'America/Sao_Paulo'::text $$;

-- ---------------------------------------------------------------------
-- Categorias (= EventCategory do front)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS grupo5.tipos_evento (
    id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo character varying(40)  NOT NULL UNIQUE,
    nome   character varying(120) NOT NULL,
    ativo  boolean NOT NULL DEFAULT true,
    CONSTRAINT tipos_evento_codigo_check CHECK (btrim(codigo::text) <> '')
);

INSERT INTO grupo5.tipos_evento (codigo, nome) VALUES
    ('CONVIVENCIA',   'Convivência'),
    ('COMEMORACAO',   'Comemoração'),
    ('CULTURA',       'Cultura e lazer'),
    ('SAUDE',         'Saúde e bem-estar'),
    ('INSTITUCIONAL', 'Institucional')
ON CONFLICT (codigo) DO UPDATE SET nome = EXCLUDED.nome, ativo = true;

-- ---------------------------------------------------------------------
-- Eventos
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS grupo5.eventos (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    titulo              character varying(200) NOT NULL,
    descricao           text NOT NULL,
    local               character varying(300) NOT NULL,
    inicio              timestamp with time zone NOT NULL,
    fim                 timestamp with time zone NOT NULL,
    status              text NOT NULL DEFAULT 'PLANEJADO',
    tipo_evento_id      bigint NOT NULL REFERENCES grupo5.tipos_evento(id),
    papeis_permitidos   text[] NOT NULL DEFAULT ARRAY['IDOSO','FUNCIONARIO','VOLUNTARIO','CONVIDADO'],
    capacidade          integer,
    motivo_cancelamento text,
    criado_por          text REFERENCES public.users(id) ON DELETE SET NULL,
    criado_em           timestamp with time zone NOT NULL DEFAULT now(),
    atualizado_em       timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT eventos_status_check CHECK (status IN ('PLANEJADO','CONFIRMADO','REALIZADO','CANCELADO')),
    CONSTRAINT eventos_periodo_check CHECK (fim > inicio),
    CONSTRAINT eventos_capacidade_check CHECK (capacidade IS NULL OR capacidade > 0),
    CONSTRAINT eventos_papeis_check CHECK (
        cardinality(papeis_permitidos) > 0
        AND papeis_permitidos <@ ARRAY['IDOSO','FUNCIONARIO','VOLUNTARIO','CONVIDADO']::text[]
    ),
    CONSTRAINT eventos_cancelamento_check CHECK (status <> 'CANCELADO' OR coalesce(btrim(motivo_cancelamento), '') <> '')
);

CREATE INDEX IF NOT EXISTS eventos_inicio_idx ON grupo5.eventos (inicio DESC);
CREATE INDEX IF NOT EXISTS eventos_status_idx ON grupo5.eventos (status);
CREATE INDEX IF NOT EXISTS eventos_tipo_idx   ON grupo5.eventos (tipo_evento_id);

-- Responsaveis: usuarios da API (id de texto)
CREATE TABLE IF NOT EXISTS grupo5.evento_responsaveis (
    evento_id  bigint NOT NULL REFERENCES grupo5.eventos(id) ON DELETE CASCADE,
    usuario_id text   NOT NULL REFERENCES public.users(id),
    PRIMARY KEY (evento_id, usuario_id)
);
CREATE INDEX IF NOT EXISTS evento_responsaveis_usuario_idx ON grupo5.evento_responsaveis (usuario_id);

-- Programacao (uma atividade por linha "HH:MM - Atividade")
CREATE TABLE IF NOT EXISTS grupo5.evento_programacao (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    evento_id bigint NOT NULL REFERENCES grupo5.eventos(id) ON DELETE CASCADE,
    ordem     smallint NOT NULL DEFAULT 1,
    horario   time NOT NULL,
    titulo    character varying(200) NOT NULL,
    CONSTRAINT evento_programacao_titulo_check CHECK (btrim(titulo::text) <> ''),
    CONSTRAINT evento_programacao_ordem_unico UNIQUE (evento_id, ordem)
);

-- Participantes: IDOSO -> public.patients.id; FUNCIONARIO/VOLUNTARIO -> public.users.id; CONVIDADO -> so o nome.
CREATE TABLE IF NOT EXISTS grupo5.evento_participantes (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    evento_id     bigint NOT NULL REFERENCES grupo5.eventos(id) ON DELETE CASCADE,
    papel         text   NOT NULL,
    referencia_id text,
    nome          text   NOT NULL,
    status        text   NOT NULL DEFAULT 'INSCRITO',
    observacoes   text,
    criado_em     timestamp with time zone NOT NULL DEFAULT now(),
    atualizado_em timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT evento_participantes_papel_check   CHECK (papel IN ('IDOSO','FUNCIONARIO','VOLUNTARIO','CONVIDADO')),
    CONSTRAINT evento_participantes_status_check  CHECK (status IN ('INSCRITO','PRESENTE','AUSENTE','CANCELADO')),
    CONSTRAINT evento_participantes_ref_check     CHECK ((papel = 'CONVIDADO') = (referencia_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS evento_participantes_ref_uk
    ON grupo5.evento_participantes (evento_id, papel, referencia_id) WHERE referencia_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS evento_participantes_evento_idx ON grupo5.evento_participantes (evento_id);

-- Historico do evento (tela Detalhe): gravado pela API a cada criacao/alteracao.
CREATE TABLE IF NOT EXISTS grupo5.evento_historico (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    evento_id        bigint NOT NULL REFERENCES grupo5.eventos(id) ON DELETE CASCADE,
    ocorrido_em      timestamp with time zone NOT NULL DEFAULT now(),
    usuario_id       text,
    usuario_nome     text,
    entidade         text NOT NULL,
    acao             text NOT NULL,
    campos_alterados jsonb,
    motivo           text
);
CREATE INDEX IF NOT EXISTS evento_historico_evento_idx ON grupo5.evento_historico (evento_id, ocorrido_em DESC);

COMMIT;
