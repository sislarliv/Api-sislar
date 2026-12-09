-- Agendamento e controle de status das visitas (US-102 a US-104).
BEGIN;

ALTER TABLE public.visits
  ALTER COLUMN patient_id DROP NOT NULL,
  ALTER COLUMN relation DROP NOT NULL,
  ALTER COLUMN arrived_at DROP NOT NULL;

ALTER TABLE public.visits
  ADD COLUMN IF NOT EXISTS visitor_id text,
  ADD COLUMN IF NOT EXISTS visit_type text NOT NULL DEFAULT 'individual',
  ADD COLUMN IF NOT EXISTS scheduled_at timestamptz,
  ADD COLUMN IF NOT EXISTS people_count integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'aprovada';

UPDATE public.visits
SET scheduled_at = arrived_at
WHERE scheduled_at IS NULL AND arrived_at IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visits_visitor_id_fkey' AND conrelid = 'public.visits'::regclass) THEN
    ALTER TABLE public.visits
      ADD CONSTRAINT visits_visitor_id_fkey
      FOREIGN KEY (visitor_id) REFERENCES public.visitors(id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visits_visit_type_check' AND conrelid = 'public.visits'::regclass) THEN
    ALTER TABLE public.visits
      ADD CONSTRAINT visits_visit_type_check
      CHECK (visit_type IN ('individual', 'geral'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visits_type_patient_check' AND conrelid = 'public.visits'::regclass) THEN
    ALTER TABLE public.visits
      ADD CONSTRAINT visits_type_patient_check
      CHECK ((visit_type = 'individual' AND patient_id IS NOT NULL) OR (visit_type = 'geral' AND patient_id IS NULL));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visits_people_count_check' AND conrelid = 'public.visits'::regclass) THEN
    ALTER TABLE public.visits
      ADD CONSTRAINT visits_people_count_check CHECK (people_count > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visits_status_check' AND conrelid = 'public.visits'::regclass) THEN
    ALTER TABLE public.visits
      ADD CONSTRAINT visits_status_check
      CHECK (status IN ('pendente', 'aprovada', 'recusada', 'cancelada'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'visits_left_after_arrival_check' AND conrelid = 'public.visits'::regclass) THEN
    ALTER TABLE public.visits
      ADD CONSTRAINT visits_left_after_arrival_check
      CHECK (left_at IS NULL OR (arrived_at IS NOT NULL AND left_at >= arrived_at));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS visits_scheduled_at ON public.visits (scheduled_at);
CREATE INDEX IF NOT EXISTS visits_status ON public.visits (status);

INSERT INTO public.permissions (code, label, group_name)
VALUES ('visita.manage', 'Agendar e gerenciar visitas', 'Visitas')
ON CONFLICT (code) DO UPDATE
SET label = EXCLUDED.label, group_name = EXCLUDED.group_name;

INSERT INTO public.role_permissions (role_id, permission_code)
SELECT 'recepcao', 'visita.manage'
WHERE EXISTS (SELECT 1 FROM public.roles WHERE id = 'recepcao')
ON CONFLICT (role_id, permission_code) DO NOTHING;

COMMIT;
