-- 0139_website_forms_actions (tenant: every school database).
-- Three website-form actions get their own permission so Logins & access can
-- hide them per login (owner, 2026-11-30): "Put on website", deleting a form or
-- its questions, and Taking responses (open/close). Everyone who can do them
-- today keeps them: every role and every login that holds the forms' edit key
-- (comms.website_forms.write) or school settings (institution.settings.write),
-- which is what the routes accepted until now.
--
-- Forward-only: once applied anywhere this file must not change.

INSERT OR IGNORE INTO permissions (key, module, description) VALUES
  ('comms.website_forms.publish', 'comms', 'See the Put on website code for website forms'),
  ('comms.website_forms.delete', 'comms', 'Delete website forms and their questions'),
  ('comms.website_forms.toggle', 'comms', 'Open or close a website form (Taking responses)');

INSERT OR IGNORE INTO role_permissions (role_id, permission_key)
  SELECT DISTINCT rp.role_id, k.key FROM role_permissions rp
  CROSS JOIN (SELECT 'comms.website_forms.publish' AS key UNION ALL SELECT 'comms.website_forms.delete' UNION ALL SELECT 'comms.website_forms.toggle') k
  WHERE rp.permission_key IN ('comms.website_forms.write', 'institution.settings.write');

INSERT OR IGNORE INTO user_permissions (user_id, institution_id, permission_key, granted_by, granted_at)
  SELECT DISTINCT up.user_id, up.institution_id, k.key, up.granted_by, strftime('%Y-%m-%dT%H:%M:%fZ','now') FROM user_permissions up
  CROSS JOIN (SELECT 'comms.website_forms.publish' AS key UNION ALL SELECT 'comms.website_forms.delete' UNION ALL SELECT 'comms.website_forms.toggle') k
  WHERE up.permission_key IN ('comms.website_forms.write', 'institution.settings.write');
