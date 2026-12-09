-- 0143_feature_albums (tenant: every school database).
-- Parents' Albums screen (school_life.albums): live gallery albums for their children.
--
-- Forward-only: once applied anywhere this file must not change (its
-- checksum is recorded); fix a mistake with a new migration. Make it
-- re-runnable where SQLite allows (CREATE ... IF NOT EXISTS, INSERT OR IGNORE).
-- ALTER TABLE ... ADD COLUMN cannot be; that is fine, _migrations guards it.
-- No BEGIN/COMMIT (D1 rejects them). After editing: npm run schema:sync.

-- Albums (school_life.albums), added by `npm run feature:new` (scripts/feature.mjs).
-- Brings every existing school database up to what a new school is provisioned with.

-- The permission vocabulary: new capability keys and the catalogue (navigation) keys.
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('parent.school_life.albums', 'parent', 'Photo and video albums the school sent for your child''s class, section or the whole school. Open an album to see every photo and video, view it full screen and download it.');

-- The built-in roles pick them up. A school that customised a role keeps its customisation.
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'parent.school_life.albums' FROM roles WHERE key = 'parent' AND is_system = 1 AND customised_at IS NULL;
