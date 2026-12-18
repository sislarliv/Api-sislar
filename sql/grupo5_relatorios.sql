-- =====================================================================
-- SISLAR - Grupo 5: indicadores, dashboard, relatorios, exportacoes e camada de IA
-- independentes do schema grupo1.
--
-- Aplicar DEPOIS de sql/grupo5_eventos.sql, no mesmo banco da DATABASE_URL da API.
-- Script idempotente. Depende apenas de:
--   public.users, public.patients, public.visits, public.emergencies   (sql/schema.sql)
-- e usa, SE EXISTIREM no banco, os modulos dos outros grupos:
--   grupo2 (farmacia/estoque: sql/grupo2.sql) e grupo3 (agenda/tarefas/equipe: sql/grupo3.sql).
-- Indicador cuja fonte nao esta instalada devolve valor nulo com detalhes.indisponivel = true
-- (a API nao falha, e o dashboard mostra "sem dados").
-- =====================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS grupo5;

CREATE OR REPLACE FUNCTION grupo5.fuso() RETURNS text
    LANGUAGE sql IMMUTABLE
AS $$ SELECT 'America/Sao_Paulo'::text $$;

-- ---------------------------------------------------------------------
-- 1. Definicao dos indicadores (US-128) e configuracao do dashboard (US-119)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS grupo5.definicoes_indicador (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    codigo        character varying(100) NOT NULL,
    versao        integer NOT NULL DEFAULT 1,
    nome          character varying(160) NOT NULL,
    modulo_codigo character varying(40)  NOT NULL,
    definicao     text NOT NULL,
    fontes        jsonb NOT NULL,
    regra_periodo text NOT NULL,
    ativo         boolean NOT NULL DEFAULT true,
    CONSTRAINT definicoes_indicador_versao_check CHECK (versao > 0),
    CONSTRAINT definicoes_indicador_unico UNIQUE (codigo, versao)
);

INSERT INTO grupo5.definicoes_indicador (codigo, versao, nome, modulo_codigo, definicao, fontes, regra_periodo) VALUES
('IDOSOS_ATIVOS', 1, 'Idosos ativos', 'idosos', 'Idosos admitidos ate o fim do periodo e ainda ativos (ou desligados depois dessa data).', '["public.patients"]', 'Posicao no fim do periodo'),
('ADMISSOES_PERIODO', 1, 'Admissoes no periodo', 'idosos', 'Idosos com data de admissao dentro do periodo.', '["public.patients.admission_date"]', 'Periodo [inicio, fim)'),
('DESLIGAMENTOS_PERIODO', 1, 'Desligamentos no periodo', 'idosos', 'Idosos inativados no periodo (data da ultima atualizacao do cadastro inativo).', '["public.patients.active","public.patients.updated_at"]', 'Periodo [inicio, fim)'),
('ATENDIMENTOS_PREVISTOS', 1, 'Atendimentos previstos', 'agenda', 'Agendamentos do periodo, exceto cancelados. Detalhe por status.', '["grupo3.agendamento"]', 'Agendamentos com inicio em [inicio, fim)'),
('ATENDIMENTOS_REALIZADOS', 1, 'Atendimentos realizados', 'agenda', 'Agendamentos com status realizado no periodo.', '["grupo3.agendamento"]', 'Agendamentos com inicio em [inicio, fim)'),
('ATENDIMENTOS_CANCELADOS', 1, 'Atendimentos cancelados', 'agenda', 'Agendamentos cancelados ou nao realizados no periodo.', '["grupo3.agendamento"]', 'Agendamentos com inicio em [inicio, fim)'),
('ATENDIMENTOS_PENDENTES', 1, 'Atendimentos pendentes', 'agenda', 'Agendamentos ainda com status agendado no periodo.', '["grupo3.agendamento"]', 'Agendamentos com inicio em [inicio, fim)'),
('VISITAS_PERIODO', 1, 'Visitas no periodo', 'visitas', 'Visitas previstas no periodo. Detalhe por situacao.', '["public.visits"]', 'Visitas com visit_start_at em [inicio, fim)'),
('VISITAS_CONCLUIDAS', 1, 'Visitas concluidas', 'visitas', 'Visitas com status realizada no periodo.', '["public.visits"]', 'Visitas com visit_start_at em [inicio, fim)'),
('VISITANTES_PRESENTES', 1, 'Visitantes presentes agora', 'visitas', 'Visitas com entrada registrada e sem saida (status presente).', '["public.visits"]', 'Instantaneo: ignora o periodo'),
('DOSES_ATRASADAS', 1, 'Doses atrasadas', 'farmacia', 'Doses de hoje, de prescricoes ativas, cujo horario ja passou e que ainda nao tem administracao registrada.', '["grupo2.agenda_dose","grupo2.item_prescricao","grupo2.prescricao","grupo2.administracao"]', 'Instantaneo: ignora o periodo'),
('DOSES_ADMINISTRADAS_PERIODO', 1, 'Doses administradas', 'farmacia', 'Administracoes do periodo com situacao administrada.', '["grupo2.administracao"]', 'Administracoes com agendado_em em [inicio, fim)'),
('DOSES_NAO_ADMINISTRADAS_PERIODO', 1, 'Doses nao administradas', 'farmacia', 'Administracoes do periodo recusadas ou nao administradas. Detalhe por situacao.', '["grupo2.administracao"]', 'Administracoes com agendado_em em [inicio, fim)'),
('PRODUTOS_ABAIXO_MINIMO', 1, 'Produtos abaixo do minimo', 'estoque', 'Produtos ativos com saldo, em algum local, abaixo da quantidade minima definida para o local.', '["grupo2.produto_local_estoque","grupo2.lote_estoque","grupo2.produto"]', 'Instantaneo: ignora o periodo'),
('MOVIMENTACOES_ESTOQUE_PERIODO', 1, 'Movimentacoes de estoque', 'estoque', 'Movimentacoes de estoque no periodo. Detalhe por tipo.', '["grupo2.movimentacao_estoque"]', 'Movimentacoes com ocorrido_em em [inicio, fim)'),
('ALERTAS_ABERTOS', 1, 'Alertas abertos', 'emergencia', 'Ocorrencias de idosos abertas ou em acompanhamento.', '["public.occurrences"]', 'Instantaneo: ignora o periodo'),
('CHAMADAS_ABERTAS', 1, 'Chamadas de emergencia abertas', 'emergencia', 'Emergencias abertas, em atendimento ou encaminhadas.', '["public.emergencies"]', 'Instantaneo: ignora o periodo'),
('TAREFAS_ATRASADAS', 1, 'Tarefas atrasadas', 'tarefas', 'Tarefas pendentes ou em andamento com prazo vencido.', '["grupo3.tarefa"]', 'Instantaneo: ignora o periodo'),
('CONSUMO_MEDICAMENTOS_PERIODO', 1, 'Consumo de medicamentos', 'farmacia', 'Quantidade que saiu do estoque em medicamentos (saidas sem estorno).', '["grupo2.movimentacao_estoque","grupo2.medicamento"]', 'Movimentacoes com ocorrido_em em [inicio, fim)'),
('LOTES_VENCENDO_30D', 1, 'Lotes a vencer em 30 dias', 'estoque', 'Lotes com saldo positivo e validade entre hoje e hoje+30 dias.', '["grupo2.lote_estoque"]', 'Instantaneo: ignora o periodo'),
('LOTES_VENCIDOS', 1, 'Lotes vencidos com saldo', 'estoque', 'Lotes com saldo positivo e validade anterior a hoje.', '["grupo2.lote_estoque"]', 'Instantaneo: ignora o periodo'),
('DIVERGENCIAS_INVENTARIO_PERIODO', 1, 'Divergencias de inventario', 'estoque', 'Itens de inventarios iniciados no periodo com quantidade contada diferente da do sistema. Detalhe: sobras, faltas e saldo liquido.', '["grupo2.item_inventario","grupo2.inventario"]', 'Inventarios com iniciado_em em [inicio, fim)'),
('MEDICAMENTOS_CRITICOS', 1, 'Medicamentos criticos', 'farmacia', 'Medicamentos ativos sem saldo, com lote vencido ainda com saldo, ou controlados abaixo do minimo.', '["grupo2.medicamento","grupo2.produto","grupo2.lote_estoque","grupo2.produto_local_estoque"]', 'Instantaneo: ignora o periodo'),
('ENTRADAS_ESTOQUE_PERIODO', 1, 'Entradas de estoque (quantidade)', 'estoque', 'Soma da quantidade das movimentacoes de entrada no periodo.', '["grupo2.movimentacao_estoque"]', 'Movimentacoes com ocorrido_em em [inicio, fim)'),
('SAIDAS_ESTOQUE_PERIODO', 1, 'Saidas de estoque (quantidade)', 'estoque', 'Soma da quantidade das saidas no periodo, sem as estornadas.', '["grupo2.movimentacao_estoque"]', 'Movimentacoes com ocorrido_em em [inicio, fim)'),
('TAREFAS_PERIODO', 1, 'Tarefas no periodo', 'tarefas', 'Tarefas com prazo dentro do periodo. Detalhe por status.', '["grupo3.tarefa"]', 'Tarefas com prazo em [inicio, fim)')
ON CONFLICT (codigo, versao) DO UPDATE
   SET nome = EXCLUDED.nome, modulo_codigo = EXCLUDED.modulo_codigo, definicao = EXCLUDED.definicao,
       fontes = EXCLUDED.fontes, regra_periodo = EXCLUDED.regra_periodo, ativo = true;

CREATE TABLE IF NOT EXISTS grupo5.dashboard_indicadores (
    id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    indicador_codigo character varying(100) NOT NULL UNIQUE,
    grupo_exibicao   text NOT NULL,
    titulo           character varying(160) NOT NULL,
    modulo_codigo    character varying(40)  NOT NULL,
    tipo_visual      text NOT NULL DEFAULT 'CARTAO',
    periodo_padrao   text NOT NULL DEFAULT 'MES',
    ordem            smallint NOT NULL DEFAULT 100,
    ativo            boolean NOT NULL DEFAULT true,
    CONSTRAINT dashboard_indicadores_grupo_check CHECK (grupo_exibicao = ANY (ARRAY['IDOSOS','MEDICAMENTOS','ESTOQUE','ATENDIMENTOS','VISITAS','ALERTAS','TAREFAS'])),
    CONSTRAINT dashboard_indicadores_visual_check CHECK (tipo_visual = ANY (ARRAY['CARTAO','SERIE','TABELA'])),
    CONSTRAINT dashboard_indicadores_periodo_check CHECK (periodo_padrao = ANY (ARRAY['ATUAL','DIA','SEMANA','MES']))
);

INSERT INTO grupo5.dashboard_indicadores (indicador_codigo, grupo_exibicao, titulo, modulo_codigo, tipo_visual, periodo_padrao, ordem) VALUES
('IDOSOS_ATIVOS','IDOSOS','Idosos ativos','idosos','CARTAO','ATUAL',10),
('ADMISSOES_PERIODO','IDOSOS','Admissoes','idosos','CARTAO','MES',11),
('DESLIGAMENTOS_PERIODO','IDOSOS','Desligamentos','idosos','CARTAO','MES',12),
('DOSES_ATRASADAS','MEDICAMENTOS','Doses atrasadas','farmacia','CARTAO','ATUAL',20),
('DOSES_ADMINISTRADAS_PERIODO','MEDICAMENTOS','Doses administradas','farmacia','CARTAO','MES',21),
('DOSES_NAO_ADMINISTRADAS_PERIODO','MEDICAMENTOS','Doses nao administradas','farmacia','CARTAO','MES',22),
('CONSUMO_MEDICAMENTOS_PERIODO','MEDICAMENTOS','Consumo de medicamentos','farmacia','SERIE','MES',23),
('MEDICAMENTOS_CRITICOS','MEDICAMENTOS','Medicamentos criticos','farmacia','CARTAO','ATUAL',24),
('PRODUTOS_ABAIXO_MINIMO','ESTOQUE','Produtos abaixo do minimo','estoque','CARTAO','ATUAL',30),
('MOVIMENTACOES_ESTOQUE_PERIODO','ESTOQUE','Movimentacoes de estoque','estoque','SERIE','MES',31),
('LOTES_VENCENDO_30D','ESTOQUE','Lotes a vencer em 30 dias','estoque','CARTAO','ATUAL',32),
('LOTES_VENCIDOS','ESTOQUE','Lotes vencidos com saldo','estoque','CARTAO','ATUAL',33),
('DIVERGENCIAS_INVENTARIO_PERIODO','ESTOQUE','Divergencias de inventario','estoque','CARTAO','MES',34),
('ENTRADAS_ESTOQUE_PERIODO','ESTOQUE','Entradas de estoque','estoque','CARTAO','MES',35),
('SAIDAS_ESTOQUE_PERIODO','ESTOQUE','Saidas de estoque','estoque','CARTAO','MES',36),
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
('TAREFAS_PERIODO','TAREFAS','Tarefas no periodo','tarefas','CARTAO','MES',71)
ON CONFLICT (indicador_codigo) DO UPDATE
   SET grupo_exibicao = EXCLUDED.grupo_exibicao, titulo = EXCLUDED.titulo, modulo_codigo = EXCLUDED.modulo_codigo,
       tipo_visual = EXCLUDED.tipo_visual, periodo_padrao = EXCLUDED.periodo_padrao, ordem = EXCLUDED.ordem;

-- Historico dos valores calculados
CREATE TABLE IF NOT EXISTS grupo5.indicador_valores (
    id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    indicador_id  bigint NOT NULL REFERENCES grupo5.definicoes_indicador(id),
    inicio        timestamp with time zone NOT NULL,
    fim           timestamp with time zone NOT NULL,
    valor         numeric(18,4) NOT NULL,
    detalhes      jsonb NOT NULL DEFAULT '{}'::jsonb,
    calculado_em  timestamp with time zone NOT NULL DEFAULT now(),
    calculado_por text REFERENCES public.users(id) ON DELETE SET NULL,
    CONSTRAINT indicador_valores_periodo_check CHECK (fim > inicio),
    CONSTRAINT indicador_valores_detalhes_check CHECK (jsonb_typeof(detalhes) = 'object'),
    CONSTRAINT indicador_valores_unico UNIQUE (indicador_id, inicio, fim)
);
CREATE INDEX IF NOT EXISTS indicador_valores_recente_idx ON grupo5.indicador_valores (indicador_id, fim DESC, calculado_em DESC);

-- ---------------------------------------------------------------------
-- 2. Calculo dos indicadores
--    Se a fonte (grupo2/grupo3) nao existir, devolve valor NULL e detalhes.indisponivel = true.
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION grupo5.calcular_indicador(p_codigo text, p_inicio timestamp with time zone, p_fim timestamp with time zone)
RETURNS TABLE (valor numeric, detalhes jsonb)
    LANGUAGE plpgsql STABLE
    SET search_path TO 'grupo5', 'pg_temp'
AS $$
DECLARE
    v_ini  date := (p_inicio AT TIME ZONE grupo5.fuso())::date;
    v_ult  date := ((p_fim - interval '1 microsecond') AT TIME ZONE grupo5.fuso())::date;
    v_hoje date := (now() AT TIME ZONE grupo5.fuso())::date;
BEGIN
    IF p_fim <= p_inicio THEN
        RAISE EXCEPTION 'Periodo invalido: fim deve ser maior que inicio.';
    END IF;

    BEGIN
        CASE p_codigo
        -- ---- idosos (public.patients) ----
        WHEN 'IDOSOS_ATIVOS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM public.patients p
             WHERE p.admission_date <= v_ult
               AND (p.active OR (p.updated_at AT TIME ZONE grupo5.fuso())::date > v_ult);
        WHEN 'ADMISSOES_PERIODO' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM public.patients p
             WHERE p.admission_date >= v_ini AND p.admission_date <= v_ult;
        WHEN 'DESLIGAMENTOS_PERIODO' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM public.patients p
             WHERE NOT p.active AND (p.updated_at AT TIME ZONE grupo5.fuso())::date BETWEEN v_ini AND v_ult;

        -- ---- agenda (grupo3.agendamento) ----
        WHEN 'ATENDIMENTOS_PREVISTOS' THEN
            RETURN QUERY SELECT coalesce(sum(a.n) FILTER (WHERE a.status <> 'CANCELADO'), 0)::numeric,
                                coalesce(jsonb_object_agg(a.status, a.n), '{}'::jsonb)
              FROM (SELECT upper(status::text) AS status, count(*) AS n FROM grupo3.agendamento
                     WHERE inicio >= p_inicio AND inicio < p_fim GROUP BY 1) a;
        WHEN 'ATENDIMENTOS_REALIZADOS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo3.agendamento a
             WHERE a.inicio >= p_inicio AND a.inicio < p_fim AND a.status::text = 'realizado';
        WHEN 'ATENDIMENTOS_CANCELADOS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo3.agendamento a
             WHERE a.inicio >= p_inicio AND a.inicio < p_fim AND a.status::text IN ('cancelado','nao_realizado');
        WHEN 'ATENDIMENTOS_PENDENTES' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo3.agendamento a
             WHERE a.inicio >= p_inicio AND a.inicio < p_fim AND a.status::text = 'agendado';

        -- ---- visitas (public.visits) ----
        WHEN 'VISITAS_PERIODO' THEN
            RETURN QUERY SELECT coalesce(sum(v.n), 0)::numeric, coalesce(jsonb_object_agg(upper(v.status), v.n), '{}'::jsonb)
              FROM (SELECT status, count(*) AS n FROM public.visits
                     WHERE visit_start_at >= p_inicio AND visit_start_at < p_fim GROUP BY status) v;
        WHEN 'VISITAS_CONCLUIDAS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM public.visits v
             WHERE v.visit_start_at >= p_inicio AND v.visit_start_at < p_fim AND v.status = 'realizada';
        WHEN 'VISITANTES_PRESENTES' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM public.visits v
             WHERE v.status = 'presente' AND v.check_in_at IS NOT NULL AND v.check_out_at IS NULL;

        -- ---- farmacia (grupo2) ----
        WHEN 'DOSES_ATRASADAS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb
              FROM grupo2.agenda_dose ad
              JOIN grupo2.item_prescricao ip ON ip.id = ad.item_prescricao_id
              JOIN grupo2.prescricao pr ON pr.id = ip.prescricao_id
             WHERE pr.situacao::text = 'ativa' AND pr.inicio_em <= v_hoje AND (pr.termino_em IS NULL OR pr.termino_em >= v_hoje)
               AND ((v_hoje + ad.horario) AT TIME ZONE grupo5.fuso()) < now()
               AND NOT EXISTS (SELECT 1 FROM grupo2.administracao a
                                WHERE a.item_prescricao_id = ip.id AND a.agendado_data = v_hoje AND a.agendado_horario = ad.horario);
        WHEN 'DOSES_ADMINISTRADAS_PERIODO' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo2.administracao a
             WHERE a.agendado_em >= p_inicio AND a.agendado_em < p_fim AND a.situacao::text = 'administrada';
        WHEN 'DOSES_NAO_ADMINISTRADAS_PERIODO' THEN
            RETURN QUERY SELECT coalesce(sum(d.n), 0)::numeric, coalesce(jsonb_object_agg(upper(d.situacao), d.n), '{}'::jsonb)
              FROM (SELECT situacao::text AS situacao, count(*) AS n FROM grupo2.administracao
                     WHERE agendado_em >= p_inicio AND agendado_em < p_fim AND situacao::text IN ('nao_administrada','recusada')
                     GROUP BY 1) d;
        WHEN 'CONSUMO_MEDICAMENTOS_PERIODO' THEN
            RETURN QUERY SELECT coalesce(sum(m.quantidade), 0)::numeric, jsonb_build_object('movimentos', count(*))
              FROM grupo2.movimentacao_estoque m
             WHERE m.tipo::text IN ('saida','saida_excepcional') AND m.ocorrido_em >= p_inicio AND m.ocorrido_em < p_fim
               AND EXISTS (SELECT 1 FROM grupo2.medicamento md WHERE md.produto_id = m.produto_id)
               AND NOT EXISTS (SELECT 1 FROM grupo2.movimentacao_estoque r WHERE r.estorna_movimentacao_id = m.id);
        WHEN 'MEDICAMENTOS_CRITICOS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb
              FROM grupo2.medicamento md
              JOIN grupo2.produto p ON p.id = md.produto_id AND p.ativo
             WHERE coalesce((SELECT sum(l.saldo) FROM grupo2.lote_estoque l WHERE l.produto_id = p.id), 0) <= 0
                OR (md.controlado AND EXISTS (
                       SELECT 1 FROM grupo2.produto_local_estoque pl
                        WHERE pl.produto_id = p.id AND pl.quantidade_minima > 0
                          AND coalesce((SELECT sum(l.saldo) FROM grupo2.lote_estoque l WHERE l.produto_id = p.id AND l.local_id = pl.local_id), 0) < pl.quantidade_minima))
                OR EXISTS (SELECT 1 FROM grupo2.lote_estoque l WHERE l.produto_id = p.id AND l.saldo > 0 AND l.validade < v_hoje);

        -- ---- estoque (grupo2) ----
        WHEN 'PRODUTOS_ABAIXO_MINIMO' THEN
            RETURN QUERY SELECT count(DISTINCT pl.produto_id)::numeric, '{}'::jsonb
              FROM grupo2.produto_local_estoque pl
              JOIN grupo2.produto p ON p.id = pl.produto_id AND p.ativo
             WHERE pl.quantidade_minima > 0
               AND coalesce((SELECT sum(l.saldo) FROM grupo2.lote_estoque l WHERE l.produto_id = pl.produto_id AND l.local_id = pl.local_id), 0) < pl.quantidade_minima;
        WHEN 'MOVIMENTACOES_ESTOQUE_PERIODO' THEN
            RETURN QUERY SELECT coalesce(sum(m.n), 0)::numeric, coalesce(jsonb_object_agg(upper(m.tipo), m.n), '{}'::jsonb)
              FROM (SELECT tipo::text AS tipo, count(*) AS n FROM grupo2.movimentacao_estoque
                     WHERE ocorrido_em >= p_inicio AND ocorrido_em < p_fim GROUP BY 1) m;
        WHEN 'LOTES_VENCENDO_30D' THEN
            RETURN QUERY SELECT count(*)::numeric, '{"dias":30}'::jsonb FROM grupo2.lote_estoque l
             WHERE l.saldo > 0 AND l.validade >= v_hoje AND l.validade <= v_hoje + 30;
        WHEN 'LOTES_VENCIDOS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo2.lote_estoque l
             WHERE l.saldo > 0 AND l.validade < v_hoje;
        WHEN 'DIVERGENCIAS_INVENTARIO_PERIODO' THEN
            RETURN QUERY SELECT count(*)::numeric,
                                jsonb_build_object('sobras', count(*) FILTER (WHERE ii.quantidade_contada > ii.quantidade_sistema),
                                                   'faltas', count(*) FILTER (WHERE ii.quantidade_contada < ii.quantidade_sistema),
                                                   'saldo_liquido', coalesce(sum(ii.quantidade_contada - ii.quantidade_sistema), 0))
              FROM grupo2.item_inventario ii
              JOIN grupo2.inventario iv ON iv.id = ii.inventario_id
             WHERE ii.quantidade_contada IS NOT NULL AND ii.quantidade_contada <> ii.quantidade_sistema
               AND iv.iniciado_em >= p_inicio AND iv.iniciado_em < p_fim;
        WHEN 'ENTRADAS_ESTOQUE_PERIODO' THEN
            RETURN QUERY SELECT coalesce(sum(m.quantidade), 0)::numeric, jsonb_build_object('movimentos', count(*))
              FROM grupo2.movimentacao_estoque m
             WHERE m.tipo::text = 'entrada' AND m.ocorrido_em >= p_inicio AND m.ocorrido_em < p_fim;
        WHEN 'SAIDAS_ESTOQUE_PERIODO' THEN
            RETURN QUERY SELECT coalesce(sum(m.quantidade), 0)::numeric, jsonb_build_object('movimentos', count(*))
              FROM grupo2.movimentacao_estoque m
             WHERE m.tipo::text IN ('saida','saida_excepcional') AND m.ocorrido_em >= p_inicio AND m.ocorrido_em < p_fim
               AND NOT EXISTS (SELECT 1 FROM grupo2.movimentacao_estoque r WHERE r.estorna_movimentacao_id = m.id);

        -- ---- tarefas (grupo3.tarefa) ----
        WHEN 'TAREFAS_PERIODO' THEN
            RETURN QUERY SELECT coalesce(sum(t.n), 0)::numeric, coalesce(jsonb_object_agg(upper(t.status), t.n), '{}'::jsonb)
              FROM (SELECT status::text AS status, count(*) AS n FROM grupo3.tarefa
                     WHERE prazo >= p_inicio AND prazo < p_fim GROUP BY 1) t;
        WHEN 'TAREFAS_ATRASADAS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM grupo3.tarefa t
             WHERE t.status::text IN ('pendente','em_andamento') AND t.prazo < now();

        -- ---- alertas e emergencias (public) ----
        WHEN 'ALERTAS_ABERTOS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM public.occurrences o
             WHERE o.status IN ('aberta','acompanhamento');
        WHEN 'CHAMADAS_ABERTAS' THEN
            RETURN QUERY SELECT count(*)::numeric, '{}'::jsonb FROM public.emergencies e
             WHERE e.status IN ('aberta','em_atendimento','encaminhada');
        ELSE
            RETURN;
        END CASE;
    EXCEPTION WHEN undefined_table OR undefined_column OR invalid_schema_name OR undefined_function THEN
        RETURN QUERY SELECT NULL::numeric, jsonb_build_object('indisponivel', true, 'motivo', 'A fonte de dados deste indicador nao esta instalada no banco.');
    END;
END $$;

-- Calcula e grava (upsert) o historico dos indicadores ativos para o periodo. Pula os indisponiveis.
CREATE OR REPLACE FUNCTION grupo5.atualizar_indicadores(p_inicio timestamp with time zone, p_fim timestamp with time zone, p_usuario text DEFAULT NULL)
RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO 'grupo5', 'pg_temp'
AS $$
DECLARE
    r record;
    v_total integer := 0;
    v_n integer;
BEGIN
    FOR r IN
        SELECT DISTINCT ON (d.codigo) d.id, d.codigo
          FROM grupo5.definicoes_indicador d
         WHERE d.ativo
         ORDER BY d.codigo, d.versao DESC
    LOOP
        INSERT INTO grupo5.indicador_valores (indicador_id, inicio, fim, valor, detalhes, calculado_por)
        SELECT r.id, p_inicio, p_fim, c.valor, c.detalhes, p_usuario
          FROM grupo5.calcular_indicador(r.codigo, p_inicio, p_fim) c
         WHERE c.valor IS NOT NULL
        ON CONFLICT (indicador_id, inicio, fim)
        DO UPDATE SET valor = EXCLUDED.valor, detalhes = EXCLUDED.detalhes,
                      calculado_em = now(), calculado_por = EXCLUDED.calculado_por;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        v_total := v_total + v_n;
    END LOOP;
    RETURN v_total;
END $$;

-- Dashboard geral (US-119): indicadores configurados + ultimo valor gravado + origem (US-128)
CREATE OR REPLACE VIEW grupo5.vw_dashboard_geral AS
SELECT di.id AS dashboard_indicador_id,
       di.grupo_exibicao, di.titulo, di.modulo_codigo, di.tipo_visual, di.periodo_padrao, di.ordem,
       d.id AS definicao_id, d.codigo AS indicador_codigo, d.versao, d.nome AS indicador_nome,
       d.definicao, d.fontes, d.regra_periodo,
       v.valor, v.detalhes, v.inicio AS periodo_inicio, v.fim AS periodo_fim, v.calculado_em
  FROM grupo5.dashboard_indicadores di
  JOIN LATERAL (SELECT x.* FROM grupo5.definicoes_indicador x
                 WHERE x.codigo = di.indicador_codigo AND x.ativo
                 ORDER BY x.versao DESC LIMIT 1) d ON true
  LEFT JOIN LATERAL (SELECT y.* FROM grupo5.indicador_valores y
                      WHERE y.indicador_id = d.id
                      ORDER BY y.fim DESC, y.calculado_em DESC LIMIT 1) v ON true
 WHERE di.ativo;

-- O usuario ve apenas os modulos liberados pelo perfil dele (a API calcula a lista a partir das permissoes).
DROP FUNCTION IF EXISTS grupo5.dashboard_do_usuario(text[]);
CREATE FUNCTION grupo5.dashboard_do_usuario(p_modulos text[])
RETURNS SETOF grupo5.vw_dashboard_geral
    LANGUAGE sql STABLE
    SET search_path TO 'grupo5', 'pg_temp'
AS $$
    SELECT g.* FROM grupo5.vw_dashboard_geral g WHERE g.modulo_codigo = ANY (p_modulos) ORDER BY g.ordem
$$;

-- Dashboard para um periodo qualquer (7/30/90 dias ou personalizado): calcula na hora.
DROP FUNCTION IF EXISTS grupo5.dashboard_periodo(text[], timestamp with time zone, timestamp with time zone);
CREATE FUNCTION grupo5.dashboard_periodo(p_modulos text[], p_inicio timestamp with time zone, p_fim timestamp with time zone)
RETURNS TABLE (dashboard_indicador_id bigint, grupo_exibicao text, titulo text, modulo_codigo text, tipo_visual text,
               ordem smallint, indicador_codigo text, indicador_nome text, definicao text, fontes jsonb, regra_periodo text,
               valor numeric, detalhes jsonb, periodo_inicio timestamp with time zone, periodo_fim timestamp with time zone,
               calculado_em timestamp with time zone)
    LANGUAGE sql STABLE
    SET search_path TO 'grupo5', 'pg_temp'
AS $$
    SELECT di.id, di.grupo_exibicao, di.titulo::text, di.modulo_codigo::text, di.tipo_visual, di.ordem,
           d.codigo::text, d.nome::text, d.definicao, d.fontes, d.regra_periodo,
           c.valor, c.detalhes, p_inicio, p_fim, now()
      FROM grupo5.dashboard_indicadores di
      JOIN LATERAL (SELECT x.* FROM grupo5.definicoes_indicador x
                     WHERE x.codigo = di.indicador_codigo AND x.ativo
                     ORDER BY x.versao DESC LIMIT 1) d ON true
      CROSS JOIN LATERAL grupo5.calcular_indicador(di.indicador_codigo, p_inicio, p_fim) c
     WHERE di.ativo AND di.modulo_codigo = ANY (p_modulos)
     ORDER BY di.ordem
$$;

-- ---------------------------------------------------------------------
-- 3. Relatorios (US-100, US-125, US-126)
-- ---------------------------------------------------------------------
-- Relatorio de eventos: um registro por evento, so a contagem de participantes.
CREATE OR REPLACE VIEW grupo5.vw_relatorio_eventos AS
SELECT e.id AS evento_id, e.titulo, e.local, e.inicio, e.fim, e.status,
       te.codigo AS tipo_codigo, te.nome AS tipo_nome,
       (SELECT count(*) FROM grupo5.evento_participantes p WHERE p.evento_id = e.id AND p.status <> 'CANCELADO') AS participantes
  FROM grupo5.eventos e
  JOIN grupo5.tipos_evento te ON te.id = e.tipo_evento_id;

-- Atendimentos (grupo3) e equipe: criados conforme o grupo3 esteja instalado. Sem o grupo3, ficam vazios.
DO $do$
BEGIN
    IF to_regclass('grupo3.agendamento') IS NOT NULL THEN
        EXECUTE $v$
            CREATE OR REPLACE VIEW grupo5.vw_relatorio_atendimentos AS
            SELECT a.id::text AS agendamento_id, a.inicio, a.fim, pt.id AS idoso_id, pt.name AS idoso_nome,
                   ta.nome::text AS atendimento, ta.categoria::text AS origem,
                   a.profissional_id::text AS profissional_id, c.nome::text AS profissional_nome, upper(a.status::text) AS status
              FROM grupo3.agendamento a
              JOIN grupo3.tipo_atendimento ta ON ta.id = a.tipo_id
              JOIN grupo3.colaborador c ON c.id = a.profissional_id
              LEFT JOIN public.patients pt ON pt.ref = a.idoso_ref
        $v$;
    ELSE
        EXECUTE $v$
            CREATE OR REPLACE VIEW grupo5.vw_relatorio_atendimentos AS
            SELECT NULL::text AS agendamento_id, NULL::timestamptz AS inicio, NULL::timestamptz AS fim, NULL::text AS idoso_id,
                   NULL::text AS idoso_nome, NULL::text AS atendimento, NULL::text AS origem, NULL::text AS profissional_id,
                   NULL::text AS profissional_nome, NULL::text AS status
             WHERE false
        $v$;
    END IF;

    DROP VIEW IF EXISTS grupo5.vw_pessoas_ativas_por_vinculo;
    DROP FUNCTION IF EXISTS grupo5.relatorio_pessoas_tarefas(timestamp with time zone, timestamp with time zone);
    IF to_regclass('grupo3.colaborador') IS NOT NULL AND to_regclass('grupo3.tarefa') IS NOT NULL AND to_regclass('grupo3.presenca') IS NOT NULL THEN
        EXECUTE $v$
            CREATE VIEW grupo5.vw_pessoas_ativas_por_vinculo AS
            SELECT upper(c.vinculo::text) AS vinculo, count(*) AS ativos
              FROM grupo3.colaborador c WHERE c.status::text = 'ativo' GROUP BY 1
        $v$;
        EXECUTE $f$
            CREATE FUNCTION grupo5.relatorio_pessoas_tarefas(p_inicio timestamp with time zone, p_fim timestamp with time zone)
            RETURNS TABLE (profissional_id text, nome text, vinculo text, cargo text, ativo boolean,
                           pendentes bigint, em_andamento bigint, concluidas bigint, canceladas bigint,
                           atrasadas bigint, total bigint, dias_presenca bigint, horas_presenca numeric)
                LANGUAGE sql STABLE
                SET search_path TO 'grupo5', 'pg_temp'
            AS $b$
                SELECT c.id::text, c.nome::text, upper(c.vinculo::text), c.cargo::text, c.status::text = 'ativo',
                       t.pendentes, t.em_andamento, t.concluidas, t.canceladas, t.atrasadas, t.total,
                       pres.dias, pres.horas
                  FROM grupo3.colaborador c
                  CROSS JOIN LATERAL (
                       SELECT count(*) FILTER (WHERE x.status::text = 'pendente')      AS pendentes,
                              count(*) FILTER (WHERE x.status::text = 'em_andamento')  AS em_andamento,
                              count(*) FILTER (WHERE x.status::text = 'concluida')     AS concluidas,
                              count(*) FILTER (WHERE x.status::text = 'cancelada')     AS canceladas,
                              count(*) FILTER (WHERE x.status::text IN ('pendente','em_andamento') AND x.prazo < now()) AS atrasadas,
                              count(*)                                                 AS total
                         FROM grupo3.tarefa x
                        WHERE x.responsavel_id = c.id AND x.prazo >= p_inicio AND x.prazo < p_fim) t
                  CROSS JOIN LATERAL (
                       SELECT count(DISTINCT y.data) AS dias,
                              coalesce(round(sum(extract(epoch FROM (y.saida_em - y.entrada_em)) / 3600.0)
                                             FILTER (WHERE y.entrada_em IS NOT NULL AND y.saida_em IS NOT NULL)::numeric, 2), 0) AS horas
                         FROM grupo3.presenca y
                        WHERE y.colaborador_id = c.id AND y.situacao::text = 'presente'
                          AND y.data >= (p_inicio AT TIME ZONE grupo5.fuso())::date
                          AND y.data <= ((p_fim - interval '1 microsecond') AT TIME ZONE grupo5.fuso())::date) pres
                 ORDER BY c.nome
            $b$
        $f$;
    ELSE
        EXECUTE $v$
            CREATE VIEW grupo5.vw_pessoas_ativas_por_vinculo AS
            SELECT NULL::text AS vinculo, NULL::bigint AS ativos WHERE false
        $v$;
        EXECUTE $f$
            CREATE FUNCTION grupo5.relatorio_pessoas_tarefas(p_inicio timestamp with time zone, p_fim timestamp with time zone)
            RETURNS TABLE (profissional_id text, nome text, vinculo text, cargo text, ativo boolean,
                           pendentes bigint, em_andamento bigint, concluidas bigint, canceladas bigint,
                           atrasadas bigint, total bigint, dias_presenca bigint, horas_presenca numeric)
                LANGUAGE sql STABLE
            AS $b$ SELECT NULL::text, NULL::text, NULL::text, NULL::text, NULL::boolean, NULL::bigint, NULL::bigint, NULL::bigint,
                          NULL::bigint, NULL::bigint, NULL::bigint, NULL::bigint, NULL::numeric WHERE false $b$
        $f$;
    END IF;
END
$do$;

-- Relatorios textuais criados pelo usuario (tela "Criar relatorio")
CREATE TABLE IF NOT EXISTS grupo5.relatorios_manuais (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    titulo            character varying(200) NOT NULL,
    categoria         character varying(40)  NOT NULL,
    referencia_inicio date,
    referencia_fim    date,
    conteudo          text NOT NULL,
    observacoes       text,
    criado_por        text NOT NULL REFERENCES public.users(id),
    criado_em         timestamp with time zone NOT NULL DEFAULT now(),
    atualizado_por    text NOT NULL REFERENCES public.users(id),
    atualizado_em     timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT relatorios_manuais_titulo_check CHECK (char_length(btrim(titulo)) >= 3),
    CONSTRAINT relatorios_manuais_conteudo_check CHECK (btrim(conteudo) <> '' AND char_length(conteudo) <= 12000),
    CONSTRAINT relatorios_manuais_categoria_check CHECK (
        categoria IN ('assistencial','atendimentos','farmacia','estoque','visitas','eventos','equipe','institucional')),
    CONSTRAINT relatorios_manuais_periodo_check CHECK (
        (referencia_inicio IS NULL AND referencia_fim IS NULL)
        OR (referencia_inicio IS NOT NULL AND referencia_fim IS NOT NULL AND referencia_fim >= referencia_inicio))
);
CREATE INDEX IF NOT EXISTS relatorios_manuais_atualizado_idx ON grupo5.relatorios_manuais (atualizado_em DESC);

CREATE OR REPLACE FUNCTION grupo5.atualizar_timestamp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.atualizado_em := now(); RETURN NEW; END $$;
DROP TRIGGER IF EXISTS z_timestamp ON grupo5.relatorios_manuais;
CREATE TRIGGER z_timestamp BEFORE UPDATE ON grupo5.relatorios_manuais
    FOR EACH ROW EXECUTE FUNCTION grupo5.atualizar_timestamp();

-- Filtros/relatorios recorrentes de cada usuario (US-126)
CREATE TABLE IF NOT EXISTS grupo5.relatorios_salvos (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    usuario_id         text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    nome               character varying(160) NOT NULL,
    modulo_codigo      character varying(40)  NOT NULL,
    tipo_relatorio     character varying(100) NOT NULL,
    filtros            jsonb NOT NULL DEFAULT '{}'::jsonb,
    campos             jsonb NOT NULL DEFAULT '[]'::jsonb,
    periodicidade_cron character varying(100),
    criado_em          timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS relatorios_salvos_usuario_idx ON grupo5.relatorios_salvos (usuario_id, nome);

-- ---------------------------------------------------------------------
-- 4. Exportacoes (US-125, US-127, US-128)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS grupo5.arquivos (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    nome_original       character varying(255) NOT NULL,
    chave_armazenamento text NOT NULL,
    mime_type           character varying(120) NOT NULL,
    tamanho_bytes       bigint NOT NULL CHECK (tamanho_bytes >= 0),
    sha256              character(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    enviado_por         text NOT NULL REFERENCES public.users(id),
    enviado_em          timestamp with time zone NOT NULL DEFAULT now(),
    classificacao       text NOT NULL DEFAULT 'RESTRITO' CHECK (classificacao IN ('INTERNO','RESTRITO','CLINICO')),
    descartado_em       timestamp with time zone,
    motivo_descarte     text,
    CONSTRAINT arquivos_descarte_check CHECK (descartado_em IS NULL OR nullif(btrim(motivo_descarte), '') IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS grupo5.exportacoes (
    id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    usuario_id         text NOT NULL REFERENCES public.users(id),
    relatorio_salvo_id bigint REFERENCES grupo5.relatorios_salvos(id) ON DELETE SET NULL,
    modulo_codigo      character varying(40) NOT NULL,
    formato            text NOT NULL CHECK (formato IN ('PDF','CSV','XLSX','JSON')),
    filtros            jsonb NOT NULL DEFAULT '{}'::jsonb,
    campos_autorizados jsonb NOT NULL,
    status             text NOT NULL DEFAULT 'PENDENTE' CHECK (status IN ('PENDENTE','PROCESSANDO','CONCLUIDA','FALHA')),
    solicitada_em      timestamp with time zone NOT NULL DEFAULT now(),
    concluida_em       timestamp with time zone,
    arquivo_id         bigint REFERENCES grupo5.arquivos(id),
    erro_codigo        character varying(100),
    CONSTRAINT exportacoes_concluida_check CHECK (status <> 'CONCLUIDA' OR (arquivo_id IS NOT NULL AND concluida_em IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS exportacoes_usuario_idx ON grupo5.exportacoes (usuario_id, solicitada_em DESC);

-- Valor dos indicadores congelado no momento da exportacao (rastreabilidade, US-128)
CREATE TABLE IF NOT EXISTS grupo5.exportacao_indicadores (
    exportacao_id bigint NOT NULL REFERENCES grupo5.exportacoes(id) ON DELETE CASCADE,
    indicador_id  bigint NOT NULL REFERENCES grupo5.definicoes_indicador(id),
    inicio        timestamp with time zone NOT NULL,
    fim           timestamp with time zone NOT NULL,
    valor         jsonb NOT NULL,
    calculado_em  timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (exportacao_id, indicador_id),
    CONSTRAINT exportacao_indicadores_periodo_check CHECK (fim > inicio)
);

-- Congela os indicadores dos modulos que o usuario pode exportar. Retorna quantos gravou.
DROP FUNCTION IF EXISTS grupo5.registrar_indicadores_exportacao(bigint, timestamp with time zone, timestamp with time zone, text[]);
CREATE FUNCTION grupo5.registrar_indicadores_exportacao(p_exportacao bigint, p_inicio timestamp with time zone, p_fim timestamp with time zone, p_modulos text[])
RETURNS integer
    LANGUAGE plpgsql
    SET search_path TO 'grupo5', 'pg_temp'
AS $$
DECLARE
    e grupo5.exportacoes%ROWTYPE;
    r record;
    v_total integer := 0;
    v_n integer;
BEGIN
    SELECT * INTO e FROM grupo5.exportacoes WHERE id = p_exportacao;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Exportacao % nao encontrada.', p_exportacao;
    END IF;
    FOR r IN
        SELECT DISTINCT ON (d.codigo) d.id, d.codigo
          FROM grupo5.definicoes_indicador d
         WHERE d.ativo
           AND (e.modulo_codigo = 'relatorios' OR d.modulo_codigo = e.modulo_codigo)
           AND d.modulo_codigo = ANY (p_modulos)
         ORDER BY d.codigo, d.versao DESC
    LOOP
        INSERT INTO grupo5.exportacao_indicadores (exportacao_id, indicador_id, inicio, fim, valor)
        SELECT e.id, r.id, p_inicio, p_fim, jsonb_build_object('valor', c.valor, 'detalhes', c.detalhes)
          FROM grupo5.calcular_indicador(r.codigo, p_inicio, p_fim) c
        ON CONFLICT (exportacao_id, indicador_id) DO NOTHING;
        GET DIAGNOSTICS v_n = ROW_COUNT;
        v_total := v_total + v_n;
    END LOOP;
    RETURN v_total;
END $$;

-- ---------------------------------------------------------------------
-- 5. Camada de IA (AI-002..AI-005)
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS grupo5.politicas_ia (
    id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    modulo_codigo     character varying(40)  NOT NULL,
    recurso           character varying(100) NOT NULL,
    permitido         boolean NOT NULL DEFAULT false,
    campos_permitidos jsonb NOT NULL DEFAULT '[]'::jsonb,
    mascaramento      jsonb NOT NULL DEFAULT '{}'::jsonb,
    aprovado_por      text NOT NULL REFERENCES public.users(id),
    aprovado_em       timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT politicas_ia_unica UNIQUE (modulo_codigo, recurso)
);

CREATE TABLE IF NOT EXISTS grupo5.insights_ia (
    id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    solicitado_por      text NOT NULL REFERENCES public.users(id),
    exportacao_id       bigint REFERENCES grupo5.exportacoes(id) ON DELETE SET NULL,
    tipo                text NOT NULL CHECK (tipo IN ('RESUMO','TENDENCIA','PERGUNTA')),
    pergunta            text,
    resposta            text NOT NULL,
    modelo              character varying(120) NOT NULL,
    periodo_inicio      timestamp with time zone NOT NULL,
    periodo_fim         timestamp with time zone NOT NULL,
    fontes_autorizadas  jsonb NOT NULL,
    politicas_aplicadas jsonb NOT NULL,
    gerado_em           timestamp with time zone NOT NULL DEFAULT now(),
    CONSTRAINT insights_ia_periodo_check CHECK (periodo_fim > periodo_inicio),
    CONSTRAINT insights_ia_pergunta_check CHECK (tipo <> 'PERGUNTA' OR pergunta IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS grupo5.insight_feedback (
    insight_id bigint NOT NULL REFERENCES grupo5.insights_ia(id) ON DELETE CASCADE,
    usuario_id text   NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    util       boolean NOT NULL,
    observacao text,
    criado_em  timestamp with time zone NOT NULL DEFAULT now(),
    PRIMARY KEY (insight_id, usuario_id)
);

CREATE OR REPLACE VIEW grupo5.vw_insights_feedback AS
SELECT i.id AS insight_id, i.tipo, i.modelo, i.periodo_inicio, i.periodo_fim, i.gerado_em,
       count(f.usuario_id) FILTER (WHERE f.util)     AS uteis,
       count(f.usuario_id) FILTER (WHERE NOT f.util) AS nao_uteis
  FROM grupo5.insights_ia i
  LEFT JOIN grupo5.insight_feedback f ON f.insight_id = i.id
 GROUP BY i.id;

-- AI-002: tendencia estatistica sobre o historico gravado (nao e decisao automatica)
CREATE OR REPLACE VIEW grupo5.vw_tendencia_indicadores AS
WITH h AS (
    SELECT v.indicador_id, v.inicio, v.fim, v.valor,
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
  JOIN grupo5.definicoes_indicador d ON d.id = h.indicador_id
 WHERE h.rn = 1;

-- AI-003/AI-004: so entram indicadores de modulos liberados em grupo5.politicas_ia. Sem politica = negado.
CREATE OR REPLACE VIEW grupo5.vw_indicadores_autorizados_ia AS
SELECT g.indicador_codigo, g.indicador_nome, g.modulo_codigo, g.definicao, g.fontes, g.regra_periodo,
       g.valor, g.detalhes, g.periodo_inicio, g.periodo_fim, g.calculado_em,
       p.campos_permitidos, p.mascaramento
  FROM grupo5.vw_dashboard_geral g
  JOIN grupo5.politicas_ia p
    ON p.modulo_codigo = g.modulo_codigo AND p.recurso = 'indicadores' AND p.permitido;

COMMIT;
