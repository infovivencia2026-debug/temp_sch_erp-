-- 0144_feature_sms (tenant: every school database).
-- What and why, in a sentence or two.
--
-- Forward-only: once applied anywhere this file must not change (its
-- checksum is recorded); fix a mistake with a new migration. Make it
-- re-runnable where SQLite allows (CREATE ... IF NOT EXISTS, INSERT OR IGNORE).
-- ALTER TABLE ... ADD COLUMN cannot be; that is fine, _migrations guards it.
-- No BEGIN/COMMIT (D1 rejects them). After editing: npm run schema:sync.

-- SMS (communication.sms), added by `npm run feature:new` (scripts/feature.mjs).
-- Brings every existing school database up to what a new school is provisioned with.

-- The permission vocabulary: new capability keys and the catalogue (navigation) keys.
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('comms.sms.read', 'comms', 'View SMS');
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('comms.sms.write', 'comms', 'Manage SMS');
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('institution_admin.communication.sms', 'institution_admin', 'Send an approved SMS to the parents of the whole school, chosen classes, sections or students, today''s absentees or children with fees due, to staff or to typed numbers. Check each family''s own message first, then see what was sent and the ');
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('hod.communication.sms', 'hod', 'Send an approved SMS to the parents of the whole school, chosen classes, sections or students, today''s absentees or children with fees due, to staff or to typed numbers. Check each family''s own message first, then see what was sent and the ');
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('front_office.communication.sms', 'front_office', 'Send an approved SMS to the parents of the whole school, chosen classes, sections or students, today''s absentees or children with fees due, to staff or to typed numbers. Check each family''s own message first, then see what was sent and the ');
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('finance.communication.sms', 'finance', 'Send an approved SMS to the parents of the whole school, chosen classes, sections or students, today''s absentees or children with fees due, to staff or to typed numbers. Check each family''s own message first, then see what was sent and the ');
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('admissions.communication.sms', 'admissions', 'Send an approved SMS to the parents of the whole school, chosen classes, sections or students, today''s absentees or children with fees due, to staff or to typed numbers. Check each family''s own message first, then see what was sent and the ');

-- The built-in roles pick them up. A school that customised a role keeps its customisation.
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'institution_admin.communication.sms' FROM roles WHERE key = 'institution_admin' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'hod.communication.sms' FROM roles WHERE key = 'hod' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'front_office.communication.sms' FROM roles WHERE key = 'front_office' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'finance.communication.sms' FROM roles WHERE key = 'finance' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'admissions.communication.sms' FROM roles WHERE key = 'admissions' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.read' FROM roles WHERE key = 'institution_admin' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.write' FROM roles WHERE key = 'institution_admin' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.read' FROM roles WHERE key = 'hod' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.write' FROM roles WHERE key = 'hod' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.read' FROM roles WHERE key = 'front_office' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.write' FROM roles WHERE key = 'front_office' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.read' FROM roles WHERE key = 'finance' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.write' FROM roles WHERE key = 'finance' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.read' FROM roles WHERE key = 'admissions' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'comms.sms.write' FROM roles WHERE key = 'admissions' AND is_system = 1 AND customised_at IS NULL;
