-- 0142_feature_gallery_albums (tenant: every school database).
-- Gallery albums: staff send titled albums of photos and videos to families; non-admin albums wait for an institution admin.
--
-- Forward-only: once applied anywhere this file must not change (its
-- checksum is recorded); fix a mistake with a new migration. Make it
-- re-runnable where SQLite allows (CREATE ... IF NOT EXISTS, INSERT OR IGNORE).
-- ALTER TABLE ... ADD COLUMN cannot be; that is fine, _migrations guards it.
-- No BEGIN/COMMIT (D1 rejects them). After editing: npm run schema:sync.

-- Gallery albums (communication.gallery_albums), added by `npm run feature:new` (scripts/feature.mjs).
-- Brings every existing school database up to what a new school is provisioned with.

-- The permission vocabulary: new capability keys and the catalogue (navigation) keys.
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('faculty.communication.gallery_albums', 'faculty', 'Albums of photos and videos for families. A class teacher sends an album to their own sections; staff allowed to post to anyone choose the whole school, classes or sections. Albums from staff wait for the principal''s approval before familie');
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('institution_admin.communication.gallery_albums', 'institution_admin', 'Albums of photos and videos for families. A class teacher sends an album to their own sections; staff allowed to post to anyone choose the whole school, classes or sections. Albums from staff wait for the principal''s approval before familie');

-- The built-in roles pick them up. A school that customised a role keeps its customisation.
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'faculty.communication.gallery_albums' FROM roles WHERE key = 'faculty' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'institution_admin.communication.gallery_albums' FROM roles WHERE key = 'institution_admin' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'gallery.post' FROM roles WHERE key = 'faculty' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'gallery.post' FROM roles WHERE key = 'institution_admin' AND is_system = 1 AND customised_at IS NULL;

-- The capability keys themselves (gallery.post: a class teacher sends an album
-- to the sections they are class teacher of; gallery.post_any: any audience --
-- whole school, chosen classes, chosen sections -- granted per person in
-- Logins & access, and held by the principal).
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('gallery.post', 'gallery', 'Post gallery albums to the sections you are class teacher of');
INSERT OR IGNORE INTO permissions (key, module, description) VALUES ('gallery.post_any', 'gallery', 'Post gallery albums to anyone: whole school, chosen classes or sections');
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'gallery.post' FROM roles WHERE key = 'class_teacher' AND is_system = 1 AND customised_at IS NULL;
INSERT OR IGNORE INTO role_permissions (role_id, permission_key) SELECT id, 'gallery.post_any' FROM roles WHERE key = 'institution_admin' AND is_system = 1 AND customised_at IS NULL;

-- An album: a titled folder of photos and videos for families. Never expires.
--   draft    being filled; nobody but the poster sees it
--   pending  waiting for an institution admin (every non-admin album)
--   live     families in its audience see it
--   rejected refused; refuse_reason says why
-- Each file has its own status too: a non-admin's files arrive 'pending' and
-- an admin's 'live'. Families see a live album's live files only, so files a
-- teacher adds to a live album wait for approval (each file, or all at once)
-- while the album and its approved files stay up. A refused file is 'rejected'.
CREATE TABLE IF NOT EXISTS gallery_albums (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  posted_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'live', 'rejected')),
  refuse_reason TEXT,
  decided_by TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT
);
CREATE INDEX IF NOT EXISTS gallery_albums_poster ON gallery_albums (posted_by, created_at);
CREATE INDEX IF NOT EXISTS gallery_albums_status ON gallery_albums (status, published_at);

-- Who an album is for: the whole school (target_id ''), a class or a section.
CREATE TABLE IF NOT EXISTS gallery_album_targets (
  album_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('school', 'class', 'section')),
  target_id TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (album_id, kind, target_id)
);
CREATE INDEX IF NOT EXISTS gallery_album_targets_target ON gallery_album_targets (kind, target_id);

-- One photo or video. Bytes in FILES_WRITE under gallery/<institution>/<album>/;
-- counted in the same media quota as Class Status.
CREATE TABLE IF NOT EXISTS gallery_album_items (
  id TEXT PRIMARY KEY,
  album_id TEXT NOT NULL,
  media_kind TEXT NOT NULL CHECK (media_kind IN ('photo', 'video')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'live', 'rejected')),
  refuse_reason TEXT,
  object_key TEXT NOT NULL,
  thumb_key TEXT,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  original_name TEXT,
  duration_seconds REAL,
  uploaded_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS gallery_album_items_album ON gallery_album_items (album_id, created_at);
CREATE INDEX IF NOT EXISTS gallery_album_items_pending ON gallery_album_items (album_id) WHERE status = 'pending';
