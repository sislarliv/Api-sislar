-- =====================================================================
-- SISLAR - Grupo 5: Eventos, Dashboard e Relatorios
-- Escopo do backlog: US-097..US-100 (E10 parcial), E13 (US-119..US-128), E17 (AI-001..AI-005)
--
-- PRINCIPIO: reaproveitar o que ja existe no schema grupo1 e criar em grupo5 SO o que falta.
--
-- REAPROVEITADO SEM ALTERACAO (grupo1):
--   eventos, evento_participantes, evento_responsaveis      -> US-097, US-098
--   definicoes_indicador                                    -> US-128 (origem/definicao do indicador)
--   relatorios_salvos                                       -> US-126
--   exportacoes, exportacao_indicadores                     -> US-125, US-127
--   insights_ia, insight_feedback, politicas_ia             -> AI-001..AI-005
--   usuarios, pessoas, idosos, profissionais, modulos, permissoes, auditoria
--   funcoes possui_permissao(), auditar_mutacao(), atualizar_timestamp()
--
-- CRIADO AQUI (grupo5):
--   tipos_evento, evento_complementos          -> classificacao/configuracao de eventos (US-097/098)
--   dashboard_indicadores, indicador_valores   -> indicadores configuraveis e historico calculado (US-119..124, 128)
--   vw_calendario_institucional                -> US-099
--   relatorio_pessoas_tarefas(), vw_pessoas_ativas_por_vinculo -> US-100
--   calcular_indicador(), atualizar_indicadores(), vw_dashboard_geral, dashboard_do_usuario()
--   vw_insights_feedback                       -> AI-005
--
-- UNICO PONTO QUE TOCA O grupo1: trigger validar_participante em grupo1.evento_participantes
-- (secao 4). Se o Grupo 1 nao autorizar, remova a secao 4: o resto funciona sem ela.
--
-- REVISAO (validada em PostgreSQL com o backup.sql restaurado):
--   * corrigido ATENDIMENTOS_PREVISTOS (contava grupos de status, nao agendamentos)
--   * datas de idosos agora usam instituicao.fuso_horario (nao o fuso da sessao) e fim exclusivo
--   * capacidade de evento protegida contra concorrencia; complemento nao pode ficar
--     menor/mais restrito que os participantes ja inscritos
--   * novos indicadores exigidos por US-121/US-122: consumo de medicamentos, lotes a vencer/vencidos,
--     divergencias de inventario
--   * novos: calendario_do_usuario (US-099), presenca no relatorio (US-100),
--     registrar_indicadores_exportacao (US-125/127/128), vw_tendencia_indicadores (AI-002),
--     vw_indicadores_autorizados_ia (AI-003/AI-004)
--   * telas do front: evento_programacao, vw_evento_historico, vw_relatorio_eventos, relatorios_manuais,
--     dashboard_periodo (periodo livre), MEDICAMENTOS_CRITICOS, ENTRADAS/SAIDAS_ESTOQUE_PERIODO, TAREFAS_PERIODO
--   * alinhado ao front: tipos_evento = EventCategory; relatorios_manuais.categoria = ManualReportCategory;
--     vw_relatorio_atendimentos (relatorio 'Atendimentos por periodo e situacao')
--   * DEPENDENCIA EXTERNA (Fundacao/Grupo 1): o dashboard e o calendario so mostram dados a perfis que
--     tenham permissao (modulo,'dashboard'|'calendario'|'*','visualizar') em grupo1.perfil_permissoes.
--
-- Script idempotente. Executar com um usuario dono dos objetos (neondb_owner).
-- =====================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS grupo5;

-- Fuso institucional (grupo1.instituicao.fuso_horario) para converter timestamptz em data de calendario.
CREATE OR REPLACE FUNCTION grupo5.fuso() RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'grupo1', 'pg_temp'
AS $$ SELECT coalesce((SELECT fuso_horario FROM grupo1.instituicao WHERE id = 1), 'America/Sao_Paulo') $$;

-- ---------------------------------------------------------------------
-- 1. EVENTOS (US-097, US-098)
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS grupo5.tipos_evento (
    id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo character varying(40)  NOT NULL UNIQUE,
    nome   character varying(120) NOT NULL,
    ativo  boolean NOT NULL DEFAULT true,
    CONSTRAINT tipos_evento_codigo_check CHECK (btrim(codigo::text) <> '')
);

-- Categorias = EventCategory do front (convivencia, comemoracao, cultura, saude, institucional).
-- A API converte minusculas <-> codigos em maiusculas.
INSERT INTO grupo5.tipos_evento (codigo, nome) VALUES
    ('CONVIVENCIA',   'Convivencia'),
    ('COMEMORACAO',   'Comemoracao'),
    ('CULTURA',       'Cultura e lazer'),
    ('SAUDE',         'Saude e bem-estar'),
    ('INSTITUCIONAL', 'Institucional')
ON CONFLICT (codigo) DO UPDATE SET nome = EXCLUDED.nome, ativo = true;

-- Codigos de versoes anteriores deste script: desativados (nao apagados, pode haver evento usando).
UPDATE grupo5.tipos_evento SET ativo = false
 WHERE codigo IN ('FESTIVO','RELIGIOSO','FAMILIARES','EQUIPE','VOLUNTARIADO','OUTRO');

-- Extensao 1:1 de grupo1.eventos: o que o backlog pede e a tabela original nao tem.
-- "Participantes podem ser idosos, funcionarios, voluntarios ou convidados conforme configuracao" (US-098)
CREATE TABLE IF NOT EXISTS grupo5.evento_complementos (
    evento_id           bigint PRIMARY KEY REFERENCES grupo1.eventos(id) ON DELETE CASCADE,
    tipo_evento_id      bigint REFERENCES grupo5.tipos_evento(id),
    papeis_permitidos   text[] NOT NULL DEFAULT ARRAY['IDOSO','FUNCIONARIO','VOLUNTARIO','CONVIDADO'],
    capacidade          integer,
    motivo_cancelamento text,
    atualizado_em       timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT evento_complementos_capacidade_check CHECK (capacidade IS NULL OR capacidade > 0),
    CONSTRAINT evento_complementos_papeis_check CHECK (
        cardinality(papeis_permitidos) > 0
        AND papeis_permitidos <@ ARRAY['IDOSO','FUNCIONARIO','VOLUNTARIO','CONVIDADO']::text[]
    )
);

CREATE INDEX IF NOT EXISTS evento_complementos_tipo_idx ON grupo5.evento_complementos (tipo_evento_id);

DROP TRIGGER IF EXISTS z_timestamp ON grupo5.evento_complementos;
CREATE TRIGGER z_timestamp BEFORE UPDATE ON grupo5.evento_complementos
    FOR EACH ROW EXECUTE FUNCTION grupo1.atualizar_timestamp();

DROP TRIGGER IF EXISTS z_auditoria ON grupo5.evento_complementos;
CREATE TRIGGER z_auditoria AFTER INSERT OR DELETE OR UPDATE ON grupo5.evento_complementos
    FOR EACH ROW EXECUTE FUNCTION grupo1.auditar_mutacao();

-- Motivo obrigatorio quando o evento esta CANCELADO (regra entre tabelas, validada na extensao)
CREATE OR REPLACE FUNCTION grupo5.validar_cancelamento_evento() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM grupo1.eventos e WHERE e.id = NEW.evento_id AND e.status = 'CANCELADO')
       AND coalesce(btrim(NEW.motivo_cancelamento), '') = '' THEN
        RAISE EXCEPTION 'Evento cancelado exige motivo_cancelamento (evento %).', NEW.evento_id;
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS validar_cancelamento ON grupo5.evento_complementos;
CREATE CONSTRAINT TRIGGER validar_cancelamento
    AFTER INSERT OR UPDATE ON grupo5.evento_complementos
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION grupo5.validar_cancelamento_evento();

-- Nao permite reduzir capacidade ou restringir papeis abaixo do que ja esta inscrito
CREATE OR REPLACE FUNCTION grupo5.validar_complemento_participantes() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
BEGIN
    IF NEW.capacidade IS NOT NULL AND
       (SELECT count(*) FROM grupo1.evento_participantes p
         WHERE p.evento_id = NEW.evento_id AND p.status <> 'CANCELADO') > NEW.capacidade THEN
        RAISE EXCEPTION 'Capacidade % menor que o numero de participantes ja inscritos (evento %).', NEW.capacidade, NEW.evento_id;
    END IF;
    IF EXISTS (SELECT 1 FROM grupo1.evento_participantes p
                WHERE p.evento_id = NEW.evento_id AND p.status <> 'CANCELADO'
                  AND NOT (p.papel = ANY (NEW.papeis_permitidos))) THEN
        RAISE EXCEPTION 'Ha participantes inscritos com papel fora de papeis_permitidos (evento %).', NEW.evento_id;
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS validar_participantes ON grupo5.evento_complementos;
CREATE TRIGGER validar_participantes BEFORE INSERT OR UPDATE ON grupo5.evento_complementos
    FOR EACH ROW EXECUTE FUNCTION grupo5.validar_complemento_participantes();

DROP TRIGGER IF EXISTS z_auditoria ON grupo5.tipos_evento;
CREATE TRIGGER z_auditoria AFTER INSERT OR DELETE OR UPDATE ON grupo5.tipos_evento
    FOR EACH ROW EXECUTE FUNCTION grupo1.auditar_mutacao();

-- Programacao do evento (tela Detalhe/Form: uma atividade por linha "HH:MM - Atividade")
CREATE TABLE IF NOT EXISTS grupo5.evento_programacao (
    id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    evento_id bigint NOT NULL REFERENCES grupo1.eventos(id) ON DELETE CASCADE,
    ordem     smallint NOT NULL DEFAULT 1,
    horario   time NOT NULL,
    titulo    character varying(200) NOT NULL,
    CONSTRAINT evento_programacao_titulo_check CHECK (btrim(titulo::text) <> ''),
    CONSTRAINT evento_programacao_ordem_unico UNIQUE (evento_id, ordem)
);

DROP TRIGGER IF EXISTS z_auditoria ON grupo5.evento_programacao;
CREATE TRIGGER z_auditoria AFTER INSERT OR DELETE OR UPDATE ON grupo5.evento_programacao
    FOR EACH ROW EXECUTE FUNCTION grupo1.auditar_mutacao();

-- Historico do evento (tela Detalhe): derivado da auditoria, sem duplicar dado.
CREATE OR REPLACE VIEW grupo5.vw_evento_historico AS
SELECT coalesce(a.chave_registro ->> 'evento_id', a.chave_registro ->> 'id')::bigint AS evento_id,
       a.ocorrido_em, a.usuario_id, pe.nome AS usuario_nome,
       a.entidade, a.acao, a.campos_alterados, a.motivo
  FROM grupo1.auditoria a
  LEFT JOIN grupo1.usuarios u ON u.id = a.usuario_id
  LEFT JOIN grupo1.pessoas pe ON pe.id = u.pessoa_id
 WHERE a.entidade IN ('eventos','evento_participantes','evento_complementos','evento_programacao','evento_responsaveis');

-- Relatorio de eventos (tela Relatorios): um registro por evento, so a contagem de participantes.
CREATE OR REPLACE VIEW grupo5.vw_relatorio_eventos AS
SELECT e.id AS evento_id, e.titulo, e.local, e.inicio, e.fim, e.status,
       te.codigo AS tipo_codigo, te.nome AS tipo_nome,
       (SELECT count(*) FROM grupo1.evento_participantes p WHERE p.evento_id = e.id AND p.status <> 'CANCELADO') AS participantes
  FROM grupo1.eventos e
  LEFT JOIN grupo5.evento_complementos ec ON ec.evento_id = e.id
  LEFT JOIN grupo5.tipos_evento te ON te.id = ec.tipo_evento_id;

-- Relatorio "Atendimentos por periodo e situacao" (tela Relatorios): um registro por agendamento.
-- Origem = area do servico (Agenda, Odontologia, Fisioterapia, Consulta medica...).
CREATE OR REPLACE VIEW grupo5.vw_relatorio_atendimentos AS
SELECT a.id AS agendamento_id, a.inicio, a.fim, a.idoso_id, pi.nome AS idoso_nome,
       s.nome AS atendimento, s.area AS origem,
       a.profissional_id, pp.nome AS profissional_nome, a.status
  FROM grupo1.agendamentos a
  JOIN grupo1.servicos s ON s.id = a.servico_id
  JOIN grupo1.idosos i ON i.id = a.idoso_id
  JOIN grupo1.pessoas pi ON pi.id = i.pessoa_id
  JOIN grupo1.profissionais pr ON pr.id = a.profissional_id
  JOIN grupo1.pessoas pp ON pp.id = pr.pessoa_id;

-- Relatorios textuais criados pelo usuario (tela "Criar relatorio"). Diferente de
-- grupo1.relatorios_salvos, que guarda filtros/configuracao de relatorios recorrentes (US-126).
CREATE TABLE IF NOT EXISTS grupo5.relatorios_manuais (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    titulo            character varying(200) NOT NULL,
    categoria         character varying(40)  NOT NULL,
    referencia_inicio date,
    referencia_fim    date,
    conteudo          text NOT NULL,
    observacoes       text,
    criado_por        bigint NOT NULL REFERENCES grupo1.usuarios(id),
    criado_em         timestamp with time zone NOT NULL DEFAULT now(),
    atualizado_por    bigint NOT NULL REFERENCES grupo1.usuarios(id),
    atualizado_em     timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT relatorios_manuais_titulo_check CHECK (char_length(btrim(titulo)) >= 3),
    CONSTRAINT relatorios_manuais_conteudo_check CHECK (btrim(conteudo) <> '' AND char_length(conteudo) <= 12000),
    CONSTRAINT relatorios_manuais_periodo_check CHECK (
        (referencia_inicio IS NULL AND referencia_fim IS NULL)
        OR (referencia_inicio IS NOT NULL AND referencia_fim IS NOT NULL AND referencia_fim >= referencia_inicio))
);

-- Categorias = ManualReportCategory do front
ALTER TABLE grupo5.relatorios_manuais DROP CONSTRAINT IF EXISTS relatorios_manuais_categoria_check;
ALTER TABLE grupo5.relatorios_manuais ADD CONSTRAINT relatorios_manuais_categoria_check CHECK (
    categoria IN ('assistencial','atendimentos','farmacia','estoque','visitas','eventos','equipe','institucional'));

CREATE INDEX IF NOT EXISTS relatorios_manuais_atualizado_idx ON grupo5.relatorios_manuais (atualizado_em DESC);

DROP TRIGGER IF EXISTS z_timestamp ON grupo5.relatorios_manuais;
CREATE TRIGGER z_timestamp BEFORE UPDATE ON grupo5.relatorios_manuais
    FOR EACH ROW EXECUTE FUNCTION grupo1.atualizar_timestamp();
DROP TRIGGER IF EXISTS z_auditoria ON grupo5.relatorios_manuais;
CREATE TRIGGER z_auditoria AFTER INSERT OR DELETE OR UPDATE ON grupo5.relatorios_manuais
    FOR EACH ROW EXECUTE FUNCTION grupo1.auditar_mutacao();

-- ---------------------------------------------------------------------
-- 2. INDICADORES E DASHBOARD (US-119..US-124, US-128)
--    A definicao (o que e, de onde vem, qual periodo) ja existe em
--    grupo1.definicoes_indicador. Aqui entram: configuracao do que aparece
--    no dashboard e o historico dos valores calculados.
-- ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS grupo5.dashboard_indicadores (
    id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    indicador_codigo character varying(100) NOT NULL UNIQUE,   -- refere grupo1.definicoes_indicador.codigo (versao ativa mais recente)
    grupo_exibicao  text NOT NULL,
    titulo          character varying(160) NOT NULL,
    modulo_codigo   character varying(40)  NOT NULL REFERENCES grupo1.modulos(codigo),
    tipo_visual     text NOT NULL DEFAULT 'CARTAO',
    periodo_padrao  text NOT NULL DEFAULT 'MES',
    ordem           smallint NOT NULL DEFAULT 100,
    ativo           boolean NOT NULL DEFAULT true,
    CONSTRAINT dashboard_indicadores_grupo_check CHECK (grupo_exibicao = ANY (ARRAY['IDOSOS','MEDICAMENTOS','ESTOQUE','ATENDIMENTOS','VISITAS','ALERTAS','TAREFAS'])),
    CONSTRAINT dashboard_indicadores_visual_check CHECK (tipo_visual = ANY (ARRAY['CARTAO','SERIE','TABELA'])),
    CONSTRAINT dashboard_indicadores_periodo_check CHECK (periodo_padrao = ANY (ARRAY['ATUAL','DIA','SEMANA','MES']))
);

CREATE TABLE IF NOT EXISTS grupo5.indicador_valores (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    indicador_id  bigint NOT NULL REFERENCES grupo1.definicoes_indicador(id),
    inicio        timestamp with time zone NOT NULL,
    fim           timestamp with time zone NOT NULL,
    valor         numeric(18,4) NOT NULL,
    detalhes      jsonb NOT NULL DEFAULT '{}'::jsonb,
    calculado_em  timestamp with time zone NOT NULL DEFAULT now(),
    calculado_por bigint REFERENCES grupo1.usuarios(id),
    CONSTRAINT indicador_valores_periodo_check CHECK (fim > inicio),
    CONSTRAINT indicador_valores_detalhes_check CHECK (jsonb_typeof(detalhes) = 'object'),
    CONSTRAINT indicador_valores_unico UNIQUE (indicador_id, inicio, fim)
);

CREATE INDEX IF NOT EXISTS indicador_valores_recente_idx ON grupo5.indicador_valores (indicador_id, fim DESC, calculado_em DESC);

DROP TRIGGER IF EXISTS z_auditoria ON grupo5.dashboard_indicadores;
CREATE TRIGGER z_auditoria AFTER INSERT OR DELETE OR UPDATE ON grupo5.dashboard_indicadores
    FOR EACH ROW EXECUTE FUNCTION grupo1.auditar_mutacao();

-- Definicoes (US-128): ficam na tabela do grupo1, como dado, nao como estrutura.
INSERT INTO grupo1.definicoes_indicador (codigo, versao, nome, modulo_codigo, definicao, fontes, regra_periodo) VALUES
 ('IDOSOS_ATIVOS',1,'Idosos ativos','idosos','Idosos admitidos ate o fim do periodo e nao desligados ate essa data.','["grupo1.idosos"]','Posicao no fim do periodo'),
 ('ADMISSOES_PERIODO',1,'Admissoes no periodo','idosos','Idosos com admitido_em dentro do periodo.','["grupo1.idosos.admitido_em"]','Periodo [inicio, fim)'),
 ('DESLIGAMENTOS_PERIODO',1,'Desligamentos no periodo','idosos','Idosos com desligado_em dentro do periodo.','["grupo1.idosos.desligado_em"]','Periodo [inicio, fim)'),
 ('ATENDIMENTOS_PREVISTOS',1,'Atendimentos previstos','agenda','Agendamentos do periodo, exceto cancelados. Detalhe por status.','["grupo1.agendamentos"]','Agendamentos com inicio em [inicio, fim)'),
 ('ATENDIMENTOS_REALIZADOS',1,'Atendimentos realizados','agenda','Agendamentos com status REALIZADO no periodo.','["grupo1.agendamentos"]','Agendamentos com inicio em [inicio, fim)'),
 ('ATENDIMENTOS_CANCELADOS',1,'Atendimentos cancelados','agenda','Agendamentos com status CANCELADO ou NAO_REALIZADO no periodo.','["grupo1.agendamentos"]','Agendamentos com inicio em [inicio, fim)'),
 ('ATENDIMENTOS_PENDENTES',1,'Atendimentos pendentes','agenda','Agendamentos AGENDADO, CONFIRMADO ou EM_ATENDIMENTO no periodo.','["grupo1.agendamentos"]','Agendamentos com inicio em [inicio, fim)'),
 ('VISITAS_PERIODO',1,'Visitas no periodo','visitas','Visitas previstas no periodo. Detalhe por situacao.','["grupo1.visitas"]','Visitas com previsto_inicio em [inicio, fim)'),
 ('VISITAS_CONCLUIDAS',1,'Visitas concluidas','visitas','Visitas com status CONCLUIDA no periodo.','["grupo1.visitas"]','Visitas com previsto_inicio em [inicio, fim)'),
 ('VISITANTES_PRESENTES',1,'Visitantes presentes agora','visitas','Visitantes com entrada registrada e sem saida.','["grupo1.vw_visitantes_presentes"]','Instantaneo: ignora o periodo'),
 ('DOSES_ATRASADAS',1,'Doses atrasadas','farmacia','Doses pendentes cujo horario previsto ja passou.','["grupo1.vw_medicacoes_pendentes"]','Instantaneo: ignora o periodo'),
 ('DOSES_ADMINISTRADAS_PERIODO',1,'Doses administradas','farmacia','Doses programadas no periodo com status ADMINISTRADA.','["grupo1.doses_programadas"]','Doses com previsto_em em [inicio, fim)'),
 ('DOSES_NAO_ADMINISTRADAS_PERIODO',1,'Doses nao administradas','farmacia','Doses programadas no periodo com status NAO_ADMINISTRADA.','["grupo1.doses_programadas"]','Doses com previsto_em em [inicio, fim)'),
 ('PRODUTOS_ABAIXO_MINIMO',1,'Produtos abaixo do minimo','estoque','Produtos ativos com saldo disponivel abaixo do estoque minimo.','["grupo1.vw_estoque_produtos"]','Instantaneo: ignora o periodo'),
 ('MOVIMENTACOES_ESTOQUE_PERIODO',1,'Movimentacoes de estoque','estoque','Movimentacoes de estoque no periodo. Detalhe por tipo.','["grupo1.movimentacoes_estoque"]','Movimentacoes com ocorrido_em em [inicio, fim)'),
 ('ALERTAS_ABERTOS',1,'Alertas abertos','emergencia','Alertas ABERTO ou EM_TRATAMENTO.','["grupo1.alertas"]','Instantaneo: ignora o periodo'),
 ('CHAMADAS_ABERTAS',1,'Chamadas de emergencia abertas','emergencia','Chamadas ABERTA ou EM_ATENDIMENTO.','["grupo1.chamadas"]','Instantaneo: ignora o periodo'),
 ('TAREFAS_ATRASADAS',1,'Tarefas atrasadas','tarefas','Tarefas PENDENTE ou EM_ANDAMENTO com prazo vencido.','["grupo1.vw_tarefas_atrasadas"]','Instantaneo: ignora o periodo'),
 ('CONSUMO_MEDICAMENTOS_PERIODO',1,'Consumo de medicamentos','farmacia','Quantidade baixada do estoque por administracoes de medicamento (SAIDA/BAIXA vinculadas a administracao, sem estorno).','["grupo1.movimentacoes_estoque","grupo1.vw_consumo_estoque"]','Movimentacoes com ocorrido_em em [inicio, fim)'),
 ('LOTES_VENCENDO_30D',1,'Lotes a vencer em 30 dias','estoque','Lotes com saldo positivo e validade entre hoje e hoje+30 dias.','["grupo1.lotes_produto","grupo1.vw_saldo_posicoes"]','Instantaneo: ignora o periodo'),
 ('LOTES_VENCIDOS',1,'Lotes vencidos com saldo','estoque','Lotes com saldo positivo e validade anterior a hoje.','["grupo1.lotes_produto","grupo1.vw_saldo_posicoes"]','Instantaneo: ignora o periodo'),
 ('DIVERGENCIAS_INVENTARIO_PERIODO',1,'Divergencias de inventario','estoque','Itens de inventario contados no periodo com quantidade contada diferente da do sistema. Detalhe: sobras, faltas e saldo liquido.','["grupo1.inventario_itens"]','Itens com contado_em em [inicio, fim)'),
 ('MEDICAMENTOS_CRITICOS',1,'Medicamentos criticos','farmacia','Medicamentos ativos sem saldo, com lote vencido ainda com saldo, ou controlados abaixo do estoque minimo.','["grupo1.medicamentos","grupo1.vw_estoque_produtos","grupo1.lotes_produto","grupo1.vw_saldo_posicoes"]','Instantaneo: ignora o periodo'),
 ('ENTRADAS_ESTOQUE_PERIODO',1,'Entradas de estoque (quantidade)','estoque','Soma da quantidade das movimentacoes ENTRADA no periodo.','["grupo1.movimentacoes_estoque"]','Movimentacoes com ocorrido_em em [inicio, fim)'),
 ('SAIDAS_ESTOQUE_PERIODO',1,'Saidas de estoque (quantidade)','estoque','Soma da quantidade das movimentacoes SAIDA e BAIXA no periodo, sem as estornadas.','["grupo1.vw_consumo_estoque"]','Movimentacoes com ocorrido_em em [inicio, fim)'),
 ('TAREFAS_PERIODO',1,'Tarefas no periodo','tarefas','Tarefas com prazo dentro do periodo. Detalhe por status.','["grupo1.tarefas"]','Tarefas com prazo em [inicio, fim)')
ON CONFLICT (codigo, versao) DO NOTHING;

INSERT INTO grupo5.dashboard_indicadores (indicador_codigo, grupo_exibicao, titulo, modulo_codigo, tipo_visual, periodo_padrao, ordem) VALUES
 ('IDOSOS_ATIVOS','IDOSOS','Idosos ativos','idosos','CARTAO','ATUAL',10),
 ('ADMISSOES_PERIODO','IDOSOS','Admissoes','idosos','CARTAO','MES',11),
 ('DESLIGAMENTOS_PERIODO','IDOSOS','Desligamentos','idosos','CARTAO','MES',12),
 ('DOSES_ATRASADAS','MEDICAMENTOS','Doses atrasadas','farmacia','CARTAO','ATUAL',20),
 ('DOSES_ADMINISTRADAS_PERIODO','MEDICAMENTOS','Doses administradas','farmacia','CARTAO','MES',21),
 ('DOSES_NAO_ADMINISTRADAS_PERIODO','MEDICAMENTOS','Doses nao administradas','farmacia','CARTAO','MES',22),
 ('PRODUTOS_ABAIXO_MINIMO','ESTOQUE','Produtos abaixo do minimo','estoque','CARTAO','ATUAL',30),
 ('MOVIMENTACOES_ESTOQUE_PERIODO','ESTOQUE','Movimentacoes de estoque','estoque','SERIE','MES',31),
 ('ATENDIMENTOS_PREVISTOS','ATENDIMENTOS','Atendimentos previstos','agenda','CARTAO','MES',40),
 ('ATENDIMENTOS_REALIZADOS','ATENDIMENTOS','Atendimentos realizados','agenda','CARTAO','MES',41),
 ('ATENDIMENTOS_CANCELADOS','ATENDIMENTOS','Atendimentos cancelados','agenda','CARTAO','MES',42),
 ('ATENDIMENTOS_PENDENTES','ATENDIMENTOS','Atendimentos pendentes','agenda','CARTAO','MES',43),
 ('VISITAS_PERIODO','VISITAS','Visitas no periodo','visitas','CARTAO','MES',50),
 ('VISITAS_CONCLUIDAS','VISITAS','Visitas concluidas','visitas','CARTAO','MES',51),
 ('VISITANTES_PRESENTES','VISITAS','Visitantes presentes agora','visitas','CARTAO','ATUAL',52),
 ('ALERTAS_ABERTOS','ALERTAS','Alertas abertos','emergencia','CARTAO','ATUAL',60),
 ('CHAMADAS_ABERTAS','ALERTAS','Chamadas abertas','emergencia','CARTAO','ATUAL',61),
 ('TAREFAS_ATRASADAS','TAREFAS','Tarefas atrasadas','tarefas','CARTAO','ATUAL',70),
 ('CONSUMO_MEDICAMENTOS_PERIODO','MEDICAMENTOS','Consumo de medicamentos','farmacia','SERIE','MES',23),
 ('LOTES_VENCENDO_30D','ESTOQUE','Lotes a vencer em 30 dias','estoque','CARTAO','ATUAL',32),
 ('LOTES_VENCIDOS','ESTOQUE','Lotes vencidos com saldo','estoque','CARTAO','ATUAL',33),
 ('DIVERGENCIAS_INVENTARIO_PERIODO','ESTOQUE','Divergencias de inventario','estoque','CARTAO','MES',34),
 ('MEDICAMENTOS_CRITICOS','MEDICAMENTOS','Medicamentos criticos','farmacia','CARTAO','ATUAL',24),
 ('ENTRADAS_ESTOQUE_PERIODO','ESTOQUE','Entradas de estoque','estoque','CARTAO','MES',35),
 ('SAIDAS_ESTOQUE_PERIODO','ESTOQUE','Saidas de estoque','estoque','CARTAO','MES',36),
 ('TAREFAS_PERIODO','TAREFAS','Tarefas no periodo','tarefas','CARTAO','MES',71)
ON CONFLICT (indicador_codigo) DO NOTHING;

-- Calculo de um indicador. Retorna zero linhas se o codigo nao tiver regra implementada.
CREATE OR REPLACE FUNCTION grupo5.calcular_indicador(p_codigo text, p_inicio timestamp with time zone, p_fim timestamp with time zone)
RETURNS TABLE (valor numeric, detalhes jsonb)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
DECLARE
    v_ini date := (p_inicio AT TIME ZONE grupo5.fuso())::date;
    -- ultimo dia coberto pelo periodo (fim e exclusivo)
    v_ult date := ((p_fim - interval '1 microsecond') AT TIME ZONE grupo5.fuso())::date;
    v_hoje date := (now() AT TIME ZONE grupo5.fuso())::date;
BEGIN
    IF p_fim <= p_inicio THEN
        RAISE EXCEPTION 'Periodo invalido: fim deve ser maior que inicio.';
    END IF;

    CASE p_codigo
    WHEN 'IDOSOS_ATIVOS' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.idosos i
         WHERE i.admitido_em <= v_ult AND (i.desligado_em IS NULL OR i.desligado_em > v_ult);
    WHEN 'ADMISSOES_PERIODO' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.idosos i
         WHERE i.admitido_em >= v_ini AND i.admitido_em <= v_ult;
    WHEN 'DESLIGAMENTOS_PERIODO' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.idosos i
         WHERE i.desligado_em >= v_ini AND i.desligado_em <= v_ult;

    WHEN 'ATENDIMENTOS_PREVISTOS' THEN
        RETURN QUERY SELECT coalesce(sum(a.n) FILTER (WHERE a.status <> 'CANCELADO'), 0)::numeric,
                            coalesce(jsonb_object_agg(a.status, a.n), '{}'::jsonb)
          FROM (SELECT status, count(*) AS n FROM grupo1.agendamentos
                 WHERE inicio >= p_inicio AND inicio < p_fim GROUP BY status) a;
    WHEN 'ATENDIMENTOS_REALIZADOS' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.agendamentos a
         WHERE a.inicio >= p_inicio AND a.inicio < p_fim AND a.status = 'REALIZADO';
    WHEN 'ATENDIMENTOS_CANCELADOS' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.agendamentos a
         WHERE a.inicio >= p_inicio AND a.inicio < p_fim AND a.status IN ('CANCELADO','NAO_REALIZADO');
    WHEN 'ATENDIMENTOS_PENDENTES' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.agendamentos a
         WHERE a.inicio >= p_inicio AND a.inicio < p_fim AND a.status IN ('AGENDADO','CONFIRMADO','EM_ATENDIMENTO');

    WHEN 'VISITAS_PERIODO' THEN
        RETURN QUERY SELECT coalesce(sum(v.n),0)::numeric, coalesce(jsonb_object_agg(v.status, v.n), '{}'::jsonb)
          FROM (SELECT status, count(*) AS n FROM grupo1.visitas
                 WHERE previsto_inicio >= p_inicio AND previsto_inicio < p_fim GROUP BY status) v;
    WHEN 'VISITAS_CONCLUIDAS' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.visitas v
         WHERE v.previsto_inicio >= p_inicio AND v.previsto_inicio < p_fim AND v.status = 'CONCLUIDA';
    WHEN 'VISITANTES_PRESENTES' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.vw_visitantes_presentes;

    WHEN 'DOSES_ATRASADAS' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.vw_medicacoes_pendentes;
    WHEN 'DOSES_ADMINISTRADAS_PERIODO' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.doses_programadas d
         WHERE d.previsto_em >= p_inicio AND d.previsto_em < p_fim AND d.status = 'ADMINISTRADA';
    WHEN 'DOSES_NAO_ADMINISTRADAS_PERIODO' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.doses_programadas d
         WHERE d.previsto_em >= p_inicio AND d.previsto_em < p_fim AND d.status = 'NAO_ADMINISTRADA';

    WHEN 'PRODUTOS_ABAIXO_MINIMO' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.vw_estoque_produtos WHERE abaixo_minimo;
    WHEN 'MOVIMENTACOES_ESTOQUE_PERIODO' THEN
        RETURN QUERY SELECT coalesce(sum(m.n),0)::numeric, coalesce(jsonb_object_agg(m.tipo, m.n), '{}'::jsonb)
          FROM (SELECT tipo, count(*) AS n FROM grupo1.movimentacoes_estoque
                 WHERE ocorrido_em >= p_inicio AND ocorrido_em < p_fim GROUP BY tipo) m;

    WHEN 'CONSUMO_MEDICAMENTOS_PERIODO' THEN
        RETURN QUERY SELECT coalesce(sum(c.quantidade), 0)::numeric,
                            jsonb_build_object('movimentos', count(*))
          FROM grupo1.vw_consumo_estoque c
          JOIN grupo1.movimentacoes_estoque m ON m.id = c.movimento_id
         WHERE m.administracao_id IS NOT NULL AND c.ocorrido_em >= p_inicio AND c.ocorrido_em < p_fim;
    WHEN 'LOTES_VENCENDO_30D' THEN
        RETURN QUERY SELECT count(DISTINCT l.id)::numeric, '{"dias":30}'::jsonb
          FROM grupo1.lotes_produto l
          JOIN grupo1.vw_saldo_posicoes s ON s.lote_id = l.id AND s.saldo > 0
         WHERE l.validade >= v_hoje AND l.validade <= v_hoje + 30;
    WHEN 'LOTES_VENCIDOS' THEN
        RETURN QUERY SELECT count(DISTINCT l.id)::numeric, '{}'::jsonb
          FROM grupo1.lotes_produto l
          JOIN grupo1.vw_saldo_posicoes s ON s.lote_id = l.id AND s.saldo > 0
         WHERE l.validade < v_hoje;
    WHEN 'DIVERGENCIAS_INVENTARIO_PERIODO' THEN
        RETURN QUERY SELECT count(*)::numeric,
                            jsonb_build_object('sobras', count(*) FILTER (WHERE ii.divergencia > 0),
                                               'faltas', count(*) FILTER (WHERE ii.divergencia < 0),
                                               'saldo_liquido', coalesce(sum(ii.divergencia), 0))
          FROM grupo1.inventario_itens ii
         WHERE ii.divergencia <> 0 AND ii.contado_em >= p_inicio AND ii.contado_em < p_fim;

    WHEN 'MEDICAMENTOS_CRITICOS' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb
          FROM grupo1.vw_estoque_produtos e
          JOIN grupo1.medicamentos m ON m.produto_id = e.produto_id
         WHERE e.saldo_total <= 0
            OR (m.controlado AND e.abaixo_minimo)
            OR EXISTS (SELECT 1 FROM grupo1.lotes_produto l
                         JOIN grupo1.vw_saldo_posicoes s ON s.lote_id = l.id AND s.saldo > 0
                        WHERE l.produto_id = e.produto_id AND l.validade < v_hoje);
    WHEN 'ENTRADAS_ESTOQUE_PERIODO' THEN
        RETURN QUERY SELECT coalesce(sum(m.quantidade), 0)::numeric, jsonb_build_object('movimentos', count(*))
          FROM grupo1.movimentacoes_estoque m
         WHERE m.tipo = 'ENTRADA' AND m.ocorrido_em >= p_inicio AND m.ocorrido_em < p_fim;
    WHEN 'SAIDAS_ESTOQUE_PERIODO' THEN
        RETURN QUERY SELECT coalesce(sum(c.quantidade), 0)::numeric, jsonb_build_object('movimentos', count(*))
          FROM grupo1.vw_consumo_estoque c
         WHERE c.ocorrido_em >= p_inicio AND c.ocorrido_em < p_fim;
    WHEN 'TAREFAS_PERIODO' THEN
        RETURN QUERY SELECT coalesce(sum(t.n), 0)::numeric, coalesce(jsonb_object_agg(t.status, t.n), '{}'::jsonb)
          FROM (SELECT status, count(*) AS n FROM grupo1.tarefas
                 WHERE prazo >= p_inicio AND prazo < p_fim GROUP BY status) t;

    WHEN 'ALERTAS_ABERTOS' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.alertas WHERE status IN ('ABERTO','EM_TRATAMENTO');
    WHEN 'CHAMADAS_ABERTAS' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.chamadas WHERE status IN ('ABERTA','EM_ATENDIMENTO');
    WHEN 'TAREFAS_ATRASADAS' THEN
        RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo1.vw_tarefas_atrasadas;
    ELSE
        RETURN;
    END CASE;
END $$;

-- Calcula e grava (upsert) o historico de todos os indicadores ativos para o periodo. Retorna quantos gravou.
CREATE OR REPLACE FUNCTION grupo5.atualizar_indicadores(p_inicio timestamp with time zone, p_fim timestamp with time zone, p_usuario bigint DEFAULT NULL)
RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
DECLARE
    r record;
    v_total integer := 0;
    v_n integer;
BEGIN
    FOR r IN
        SELECT DISTINCT ON (d.codigo) d.id, d.codigo
          FROM grupo1.definicoes_indicador d
         WHERE d.ativo
         ORDER BY d.codigo, d.versao DESC
    LOOP
        INSERT INTO grupo5.indicador_valores (indicador_id, inicio, fim, valor, detalhes, calculado_por)
        SELECT r.id, p_inicio, p_fim, c.valor, c.detalhes, p_usuario
          FROM grupo5.calcular_indicador(r.codigo, p_inicio, p_fim) c
        ON CONFLICT (indicador_id, inicio, fim)
        DO UPDATE SET valor = EXCLUDED.valor, detalhes = EXCLUDED.detalhes,
                      calculado_em = now(), calculado_por = EXCLUDED.calculado_por;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        v_total := v_total + v_n;
    END LOOP;
    RETURN v_total;
END $$;

-- Dashboard geral (US-119): indicadores configurados + ultimo valor calculado + origem (US-128)
CREATE OR REPLACE VIEW grupo5.vw_dashboard_geral AS
SELECT di.id AS dashboard_indicador_id,
       di.grupo_exibicao, di.titulo, di.modulo_codigo, di.tipo_visual, di.periodo_padrao, di.ordem,
       d.id AS definicao_id, d.codigo AS indicador_codigo, d.versao, d.nome AS indicador_nome,
       d.definicao, d.fontes, d.regra_periodo,
       v.valor, v.detalhes, v.inicio AS periodo_inicio, v.fim AS periodo_fim, v.calculado_em
  FROM grupo5.dashboard_indicadores di
  JOIN LATERAL (SELECT x.* FROM grupo1.definicoes_indicador x
                 WHERE x.codigo = di.indicador_codigo AND x.ativo
                 ORDER BY x.versao DESC LIMIT 1) d ON true
  LEFT JOIN LATERAL (SELECT y.* FROM grupo5.indicador_valores y
                      WHERE y.indicador_id = d.id
                      ORDER BY y.fim DESC, y.calculado_em DESC LIMIT 1) v ON true
 WHERE di.ativo;

-- Mesmo dashboard, filtrado pelas permissoes do usuario (menu/rotas/API respeitam o perfil)
CREATE OR REPLACE FUNCTION grupo5.dashboard_do_usuario(p_usuario bigint)
RETURNS SETOF grupo5.vw_dashboard_geral
    LANGUAGE sql STABLE
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
    SELECT g.* FROM grupo5.vw_dashboard_geral g
     WHERE grupo1.possui_permissao(p_usuario, g.modulo_codigo, 'dashboard', 'visualizar')
        OR grupo1.possui_permissao(p_usuario, g.modulo_codigo, '*', 'visualizar')
     ORDER BY g.ordem
$$;

-- Dashboard para um periodo QUALQUER (filtros 7/30/90 dias e personalizado da tela): calcula na hora,
-- sem depender do historico gravado. Filtrado pelas permissoes do usuario.
CREATE OR REPLACE FUNCTION grupo5.dashboard_periodo(p_usuario bigint, p_inicio timestamp with time zone, p_fim timestamp with time zone)
RETURNS TABLE (dashboard_indicador_id bigint, grupo_exibicao text, titulo text, modulo_codigo text, tipo_visual text,
               ordem smallint, indicador_codigo text, indicador_nome text, definicao text, fontes jsonb, regra_periodo text,
               valor numeric, detalhes jsonb, periodo_inicio timestamp with time zone, periodo_fim timestamp with time zone,
               calculado_em timestamp with time zone)
    LANGUAGE sql STABLE
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
    SELECT di.id, di.grupo_exibicao, di.titulo::text, di.modulo_codigo::text, di.tipo_visual, di.ordem,
           d.codigo::text, d.nome::text, d.definicao, d.fontes, d.regra_periodo,
           c.valor, c.detalhes, p_inicio, p_fim, now()
      FROM grupo5.dashboard_indicadores di
      JOIN LATERAL (SELECT x.* FROM grupo1.definicoes_indicador x
                     WHERE x.codigo = di.indicador_codigo AND x.ativo
                     ORDER BY x.versao DESC LIMIT 1) d ON true
      CROSS JOIN LATERAL grupo5.calcular_indicador(di.indicador_codigo, p_inicio, p_fim) c
     WHERE di.ativo
       AND (grupo1.possui_permissao(p_usuario, di.modulo_codigo, 'dashboard', 'visualizar')
            OR grupo1.possui_permissao(p_usuario, di.modulo_codigo, '*', 'visualizar'))
     ORDER BY di.ordem
$$;

-- ---------------------------------------------------------------------
-- 3. CALENDARIO E RELATORIOS (US-099, US-100) + INSIGHTS (AI-005)
-- ---------------------------------------------------------------------

-- US-099: calendario consolidado. A coluna modulo_codigo permite filtrar por permissao.
CREATE OR REPLACE VIEW grupo5.vw_calendario_institucional AS
SELECT 'EVENTO'::text AS origem, e.id AS origem_id, 'eventos'::text AS modulo_codigo,
       coalesce(te.nome, 'Evento')::text AS categoria,
       e.titulo::text AS titulo, e.descricao, e.local, e.inicio, e.fim, e.status,
       NULL::bigint AS idoso_id, NULL::bigint AS profissional_id
  FROM grupo1.eventos e
  LEFT JOIN grupo5.evento_complementos ec ON ec.evento_id = e.id
  LEFT JOIN grupo5.tipos_evento te ON te.id = ec.tipo_evento_id
UNION ALL
SELECT 'ATENDIMENTO', a.id, 'agenda', s.area::text,
       (s.nome || ' - ' || p.nome)::text, a.observacoes, a.local, a.inicio, a.fim, a.status,
       a.idoso_id, a.profissional_id
  FROM grupo1.agendamentos a
  JOIN grupo1.servicos s ON s.id = a.servico_id
  JOIN grupo1.idosos i ON i.id = a.idoso_id
  JOIN grupo1.pessoas p ON p.id = i.pessoa_id
UNION ALL
SELECT 'VISITA', v.id, 'visitas', v.tipo,
       CASE WHEN v.tipo = 'INDIVIDUAL' THEN 'Visita a ' || p.nome ELSE 'Visita geral' END,
       v.observacoes, NULL::text, v.previsto_inicio, v.previsto_fim, v.status,
       v.idoso_id, NULL::bigint
  FROM grupo1.visitas v
  LEFT JOIN grupo1.idosos i ON i.id = v.idoso_id
  LEFT JOIN grupo1.pessoas p ON p.id = i.pessoa_id
UNION ALL
SELECT 'ESCALA', es.id, 'profissionais', 'ESCALA',
       'Escala - ' || p.nome, NULL::text, es.local, es.inicio, es.fim, es.status,
       NULL::bigint, es.profissional_id
  FROM grupo1.escalas es
  JOIN grupo1.profissionais pr ON pr.id = es.profissional_id
  JOIN grupo1.pessoas p ON p.id = pr.pessoa_id
UNION ALL
SELECT 'TAREFA', t.id, 'tarefas', 'PRAZO',
       t.titulo::text, t.descricao, NULL::text, t.prazo, t.prazo, t.status,
       t.idoso_id, t.responsavel_id
  FROM grupo1.tarefas t;

-- US-099: calendario filtrado por permissao (modulo,'calendario'|'*','visualizar') e por filtros opcionais.
CREATE OR REPLACE FUNCTION grupo5.calendario_do_usuario(
    p_usuario bigint, p_inicio timestamp with time zone, p_fim timestamp with time zone,
    p_origens text[] DEFAULT NULL, p_idoso bigint DEFAULT NULL, p_profissional bigint DEFAULT NULL,
    p_status text[] DEFAULT NULL)
RETURNS SETOF grupo5.vw_calendario_institucional
    LANGUAGE sql STABLE
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
    SELECT c.* FROM grupo5.vw_calendario_institucional c
     WHERE c.inicio < p_fim AND c.fim >= p_inicio
       AND c.modulo_codigo IN (SELECT m FROM unnest(ARRAY['eventos','agenda','visitas','profissionais','tarefas']) m
                                WHERE grupo1.possui_permissao(p_usuario, m, 'calendario', 'visualizar'))
       AND (p_origens IS NULL OR c.origem = ANY (p_origens))
       AND (p_idoso IS NULL OR c.idoso_id = p_idoso)
       AND (p_profissional IS NULL OR c.profissional_id = p_profissional)
       AND (p_status IS NULL OR c.status = ANY (p_status))
     ORDER BY c.inicio
$$;

-- US-100: pessoas ativas por vinculo
CREATE OR REPLACE VIEW grupo5.vw_pessoas_ativas_por_vinculo AS
SELECT pr.vinculo, count(*) AS ativos
  FROM grupo1.profissionais pr
 WHERE pr.ativo AND (pr.fim_vinculo IS NULL OR pr.fim_vinculo >= CURRENT_DATE)
 GROUP BY pr.vinculo;

-- US-100: ativos, distribuicao de tarefas por status (prazo dentro do periodo) e presenca no periodo
DROP FUNCTION IF EXISTS grupo5.relatorio_pessoas_tarefas(timestamp with time zone, timestamp with time zone);
CREATE FUNCTION grupo5.relatorio_pessoas_tarefas(p_inicio timestamp with time zone, p_fim timestamp with time zone)
RETURNS TABLE (profissional_id bigint, nome text, vinculo text, cargo text, ativo boolean,
               pendentes bigint, em_andamento bigint, concluidas bigint, canceladas bigint,
               atrasadas bigint, total bigint, dias_presenca bigint, horas_presenca numeric)
    LANGUAGE sql STABLE
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
    SELECT pr.id, pe.nome::text, pr.vinculo, pr.cargo::text, pr.ativo,
           t.pendentes, t.em_andamento, t.concluidas, t.canceladas, t.atrasadas, t.total,
           pres.dias, pres.horas
      FROM grupo1.profissionais pr
      JOIN grupo1.pessoas pe ON pe.id = pr.pessoa_id
      CROSS JOIN LATERAL (
           SELECT count(*) FILTER (WHERE x.status = 'PENDENTE')       AS pendentes,
                  count(*) FILTER (WHERE x.status = 'EM_ANDAMENTO')   AS em_andamento,
                  count(*) FILTER (WHERE x.status = 'CONCLUIDA')      AS concluidas,
                  count(*) FILTER (WHERE x.status = 'CANCELADA')      AS canceladas,
                  count(*) FILTER (WHERE x.status IN ('PENDENTE','EM_ANDAMENTO') AND x.prazo < now()) AS atrasadas,
                  count(*)                                            AS total
             FROM grupo1.tarefas x
            WHERE x.responsavel_id = pr.id AND x.prazo >= p_inicio AND x.prazo < p_fim) t
      CROSS JOIN LATERAL (
           SELECT count(DISTINCT (greatest(y.entrada, p_inicio) AT TIME ZONE grupo5.fuso())::date) AS dias,
                  coalesce(round(sum(extract(epoch FROM least(coalesce(y.saida, now()), p_fim) - greatest(y.entrada, p_inicio)) / 3600.0)::numeric, 2), 0) AS horas
             FROM grupo1.presencas_profissional y
            WHERE y.profissional_id = pr.id AND y.entrada < p_fim AND coalesce(y.saida, now()) > p_inicio) pres
     ORDER BY pe.nome
$$;

-- AI-005: insights com contagem de feedback (nao altera o dado de origem)
CREATE OR REPLACE VIEW grupo5.vw_insights_feedback AS
SELECT i.id AS insight_id, i.tipo, i.modelo, i.periodo_inicio, i.periodo_fim, i.gerado_em,
       count(f.usuario_id) FILTER (WHERE f.util)     AS uteis,
       count(f.usuario_id) FILTER (WHERE NOT f.util) AS nao_uteis
  FROM grupo1.insights_ia i
  LEFT JOIN grupo1.insight_feedback f ON f.insight_id = i.id
 GROUP BY i.id;

-- ---------------------------------------------------------------------
-- 3b. EXPORTACAO (US-125/127/128) E CAMADA DE IA (AI-002..AI-004)
-- ---------------------------------------------------------------------

-- Congela em grupo1.exportacao_indicadores o valor dos indicadores que o dono da exportacao
-- pode exportar (permissao 'exportar' no modulo do indicador), para o periodo informado.
-- Exportacao do modulo 'relatorios' inclui todos os modulos autorizados. Retorna quantos gravou.
CREATE OR REPLACE FUNCTION grupo5.registrar_indicadores_exportacao(p_exportacao bigint, p_inicio timestamp with time zone, p_fim timestamp with time zone)
RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
DECLARE
    e grupo1.exportacoes%ROWTYPE;
    r record;
    v_total integer := 0;
    v_n integer;
BEGIN
    SELECT * INTO e FROM grupo1.exportacoes WHERE id = p_exportacao;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exportacao % nao encontrada.', p_exportacao;
    END IF;
    FOR r IN
        SELECT DISTINCT ON (d.codigo) d.id, d.codigo
          FROM grupo1.definicoes_indicador d
         WHERE d.ativo
           AND (e.modulo_codigo = 'relatorios' OR d.modulo_codigo = e.modulo_codigo)
           AND grupo1.possui_permissao(e.usuario_id, d.modulo_codigo, '*', 'exportar')
         ORDER BY d.codigo, d.versao DESC
    LOOP
        INSERT INTO grupo1.exportacao_indicadores (exportacao_id, indicador_id, inicio, fim, valor)
        SELECT e.id, r.id, p_inicio, p_fim, jsonb_build_object('valor', c.valor, 'detalhes', c.detalhes)
          FROM grupo5.calcular_indicador(r.codigo, p_inicio, p_fim) c
        ON CONFLICT (exportacao_id, indicador_id) DO NOTHING;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        v_total := v_total + v_n;
    END LOOP;
    RETURN v_total;
END $$;

-- AI-002: tendencia. Compara o ultimo valor de cada indicador com ate 6 valores anteriores de
-- mesma classe de duracao de periodo. E um insight estatistico, nao uma decisao automatica.
CREATE OR REPLACE VIEW grupo5.vw_tendencia_indicadores AS
WITH h AS (
    SELECT v.indicador_id, v.inicio, v.fim, v.valor,
           -- classe de duracao: dias (<7d) ou semanas arredondadas (meses de 28..31 dias caem na mesma classe)
           CASE WHEN v.fim - v.inicio < interval '7 days' THEN ceil(extract(epoch FROM v.fim - v.inicio) / 86400)::int
                ELSE 100 + round(extract(epoch FROM v.fim - v.inicio) / 604800)::int END AS duracao,
           row_number() OVER (PARTITION BY v.indicador_id,
                CASE WHEN v.fim - v.inicio < interval '7 days' THEN ceil(extract(epoch FROM v.fim - v.inicio) / 86400)::int
                     ELSE 100 + round(extract(epoch FROM v.fim - v.inicio) / 604800)::int END
                ORDER BY v.fim DESC, v.calculado_em DESC) AS rn
      FROM grupo5.indicador_valores v
), base AS (
    SELECT indicador_id, duracao, count(*) AS n_base, avg(valor) AS media, stddev_samp(valor) AS desvio
      FROM h WHERE rn BETWEEN 2 AND 7 GROUP BY indicador_id, duracao
)
SELECT d.codigo AS indicador_codigo, d.nome AS indicador_nome, d.modulo_codigo,
       h.inicio AS periodo_inicio, h.fim AS periodo_fim, h.valor AS ultimo_valor,
       b.n_base, round(b.media, 4) AS media_base, round(b.desvio, 4) AS desvio_base,
       CASE WHEN b.desvio > 0 THEN round((h.valor - b.media) / b.desvio, 2) END AS zscore,
       (b.n_base >= 4 AND ((b.desvio > 0 AND abs(h.valor - b.media) / b.desvio >= 2)
                           OR (coalesce(b.desvio, 0) = 0 AND h.valor <> b.media))) AS anormal,
       'Insight estatistico baseado no historico de grupo5.indicador_valores; nao e decisao automatica.'::text AS aviso
  FROM h
  JOIN base b ON b.indicador_id = h.indicador_id AND b.duracao = h.duracao
  JOIN grupo1.definicoes_indicador d ON d.id = h.indicador_id
 WHERE h.rn = 1;

-- AI-003/AI-004: so entram na camada de IA indicadores de modulos liberados em grupo1.politicas_ia
-- (recurso = 'indicadores', permitido = true). Sem politica aprovada = negado.
CREATE OR REPLACE VIEW grupo5.vw_indicadores_autorizados_ia AS
SELECT g.indicador_codigo, g.indicador_nome, g.modulo_codigo, g.definicao, g.fontes, g.regra_periodo,
       g.valor, g.detalhes, g.periodo_inicio, g.periodo_fim, g.calculado_em,
       p.campos_permitidos, p.mascaramento
  FROM grupo5.vw_dashboard_geral g
  JOIN grupo1.politicas_ia p
    ON p.modulo_codigo = g.modulo_codigo AND p.recurso = 'indicadores' AND p.permitido;

-- ---------------------------------------------------------------------
-- 4. REGRA DE PARTICIPANTES (US-098) - UNICO PONTO QUE TOCA grupo1
--    Aplica papeis_permitidos e capacidade definidos em evento_complementos.
--    Eventos sem complemento continuam aceitando qualquer papel (comportamento atual).
-- ---------------------------------------------------------------------

CREATE OR REPLACE FUNCTION grupo5.validar_participante_evento() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'grupo5', 'grupo1', 'pg_temp'
AS $$
DECLARE
    c grupo5.evento_complementos%ROWTYPE;
BEGIN
    SELECT * INTO c FROM grupo5.evento_complementos WHERE evento_id = NEW.evento_id FOR UPDATE;  -- serializa a checagem de capacidade
    IF NOT FOUND THEN
        RETURN NEW;
    END IF;
    IF NOT (NEW.papel = ANY (c.papeis_permitidos)) THEN
        RAISE EXCEPTION 'Evento % nao aceita participantes com papel % (permitidos: %).',
            NEW.evento_id, NEW.papel, array_to_string(c.papeis_permitidos, ', ');
    END IF;
    IF c.capacidade IS NOT NULL AND NEW.status <> 'CANCELADO' THEN
        IF (SELECT count(*) FROM grupo1.evento_participantes p
             WHERE p.evento_id = NEW.evento_id AND p.status <> 'CANCELADO' AND p.pessoa_id <> NEW.pessoa_id) >= c.capacidade THEN
            RAISE EXCEPTION 'Evento % atingiu a capacidade de % participantes.', NEW.evento_id, c.capacidade;
        END IF;
    END IF;
    RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS validar_participante ON grupo1.evento_participantes;
CREATE TRIGGER validar_participante BEFORE INSERT OR UPDATE ON grupo1.evento_participantes
    FOR EACH ROW EXECUTE FUNCTION grupo5.validar_participante_evento();

-- Permissoes de leitura no banco para os perfis que usam o dashboard, o calendario e a camada de IA.
-- Sem isto, grupo1.perfil_permissoes vem vazia e dashboard_do_usuario()/calendario_do_usuario() devolvem 0 linhas
-- para todo usuario (a API responde 200 com lista vazia). Concede so 'visualizar' (recurso '*'), nos modulos que o
-- grupo5 consome, aos perfis Administrador e Gestor. Idempotente. Ajuste ao criterio da instituicao; os demais perfis
-- continuam sem acesso ate o Grupo 1 definir a matriz.
INSERT INTO grupo1.perfil_permissoes (perfil_id, permissao_id)
SELECT pf.id, pm.id
  FROM grupo1.perfis pf
  JOIN grupo1.permissoes pm ON pm.acao = 'visualizar' AND pm.recurso = '*'
 WHERE pf.nome IN ('Administrador', 'Gestor')
   AND pm.modulo_codigo IN ('idosos','farmacia','estoque','agenda','visitas','emergencia','tarefas','profissionais','eventos','relatorios','ia')
ON CONFLICT DO NOTHING;

-- Mesmo padrao do grupo1: funcoes nao ficam executaveis por PUBLIC.
-- Conceda EXECUTE explicitamente ao papel da aplicacao, se ele nao for o dono.
DO $$
DECLARE f regprocedure;
BEGIN
    FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.pronamespace = 'grupo5'::regnamespace LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    END LOOP;
END $$;

COMMIT;
