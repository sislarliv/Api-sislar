-- Cadastro de visitantes da US-101.
BEGIN;

CREATE TABLE IF NOT EXISTS public.visitors (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name text NOT NULL,
  phone text NOT NULL,
  document text,
  email text,
  registered_by text NOT NULL REFERENCES public.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS visitors_name ON public.visitors (name);

INSERT INTO public.permissions (code, label, group_name)
VALUES ('visitante.manage', 'Cadastrar e consultar visitantes', 'Visitas')
ON CONFLICT (code) DO UPDATE
SET label = EXCLUDED.label, group_name = EXCLUDED.group_name;

INSERT INTO public.role_permissions (role_id, permission_code)
SELECT 'recepcao', 'visitante.manage'
WHERE EXISTS (SELECT 1 FROM public.roles WHERE id = 'recepcao')
ON CONFLICT (role_id, permission_code) DO NOTHING;

COMMIT;
