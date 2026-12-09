-- Atualizacoes de agendamento, tipo e status das visitas.
-- Execute depois de sql/upgrade_visitantes.sql.

BEGIN;

ALTER TABLE visits
  ALTER COLUMN relation DROP NOT NULL,
  ALTER COLUMN arrived_at DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS visitor_id text REFERENCES visitors(id),
  ADD COLUMN IF NOT EXISTS scheduled_at timestamptz,
  ADD COLUMN IF NOT EXISTS people_count integer NOT NULL DEFAULT 1
    CHECK (people_count >= 1);

ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_check;
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_left_requires_arrival;
ALTER TABLE visits
  ADD CONSTRAINT visits_left_requires_arrival
  CHECK (left_at IS NULL OR (arrived_at IS NOT NULL AND left_at >= arrived_at));

COMMIT;

BEGIN;

ALTER TABLE visits
  ALTER COLUMN patient_id DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS visit_type text NOT NULL DEFAULT 'individual';

ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_visit_type_patient;
ALTER TABLE visits
  ADD CONSTRAINT visits_visit_type_patient
  CHECK (
    (visit_type = 'individual' AND patient_id IS NOT NULL)
    OR (visit_type = 'geral' AND patient_id IS NULL)
  );

COMMIT;

BEGIN;

ALTER TABLE visits
  ADD COLUMN IF NOT EXISTS status text;

UPDATE visits
SET status = CASE
  WHEN scheduled_at IS NOT NULL AND arrived_at IS NULL THEN 'pendente'
  WHEN left_at IS NOT NULL THEN 'realizada'
  WHEN arrived_at IS NOT NULL THEN 'em_andamento'
  ELSE 'pendente'
END
WHERE status IS NULL;

ALTER TABLE visits
  ALTER COLUMN status SET NOT NULL;

ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_status_allowed;
ALTER TABLE visits
  ADD CONSTRAINT visits_status_allowed
  CHECK (status IN ('pendente', 'aprovada', 'recusada', 'cancelada', 'em_andamento', 'realizada'));

COMMIT;
