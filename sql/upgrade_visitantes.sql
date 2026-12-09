BEGIN;

CREATE TABLE IF NOT EXISTS visitors (
  id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
  name text NOT NULL,
  phone text NOT NULL,
  email text,
  document text,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO permissions (code, label, group_name)
VALUES ('visitantes.manage', 'Cadastrar e consultar visitantes', 'Visitas')
ON CONFLICT (code) DO UPDATE
SET label = EXCLUDED.label, group_name = EXCLUDED.group_name;

INSERT INTO role_permissions (role_id, permission_code)
SELECT id, 'visitantes.manage'
FROM roles
WHERE id IN ('admin', 'recepcao')
ON CONFLICT DO NOTHING;

COMMIT;
