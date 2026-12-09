-- 0141_mail_gmail_features (tenant: every school database).
-- Staff Mail gets what Gmail has (owner, 2026-12-09): drafts, archive, spam,
-- scheduled send, snooze, important, labels, filters, signature, vacation
-- reply, mute, block. mail_messages.folder now also takes drafts | archive |
-- spam | scheduled (no CHECK on it, as before).
--   scheduled_at   folder 'scheduled': when the cron sends it.
--   snoozed_until  hidden from the inbox until then.
--   important      the person's own priority marker.
--   draft_meta     JSON for a draft or scheduled mail: cc, reply_to_id,
--                  forward_of, from, html.
--   headers_raw    the received headers, for "Show original" (new mail only).
-- mail_aliases and mail_deliveries were made by hand on one school first;
-- IF NOT EXISTS makes them every school's.
--
-- Forward-only: once applied anywhere this file must not change (its
-- checksum is recorded); fix a mistake with a new migration.
-- ALTER TABLE ... ADD COLUMN is not re-runnable; _migrations guards it.
-- No BEGIN/COMMIT (D1 rejects them). After editing: npm run schema:sync.

ALTER TABLE mail_messages ADD COLUMN scheduled_at TEXT;
ALTER TABLE mail_messages ADD COLUMN snoozed_until TEXT;
ALTER TABLE mail_messages ADD COLUMN important INTEGER NOT NULL DEFAULT 0;
ALTER TABLE mail_messages ADD COLUMN draft_meta TEXT;
ALTER TABLE mail_messages ADD COLUMN headers_raw TEXT;
CREATE INDEX IF NOT EXISTS "mail_messages_scheduled_idx" ON "mail_messages" ("folder", "scheduled_at");

CREATE TABLE IF NOT EXISTS "mail_aliases" (
  "address" TEXT NOT NULL COLLATE NOCASE,
  "user_id" TEXT NOT NULL,
  PRIMARY KEY ("address")
);

CREATE TABLE IF NOT EXISTS "mail_deliveries" (
  "mail_id" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  PRIMARY KEY ("mail_id")
);

CREATE TABLE IF NOT EXISTS "mail_labels" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "mail_labels_name_idx" ON "mail_labels" ("user_id", "name");

CREATE TABLE IF NOT EXISTS "mail_message_labels" (
  "message_id" TEXT NOT NULL,
  "label_id" TEXT NOT NULL,
  PRIMARY KEY ("message_id", "label_id")
);
CREATE INDEX IF NOT EXISTS "mail_message_labels_label_idx" ON "mail_message_labels" ("label_id");

-- One row per person: signature and vacation reply.
CREATE TABLE IF NOT EXISTS "mail_settings" (
  "user_id" TEXT NOT NULL,
  "signature" TEXT NOT NULL DEFAULT '',
  "vacation_on" INTEGER NOT NULL DEFAULT 0,
  "vacation_from" TEXT,
  "vacation_to" TEXT,
  "vacation_subject" TEXT NOT NULL DEFAULT '',
  "vacation_text" TEXT NOT NULL DEFAULT '',
  PRIMARY KEY ("user_id")
);

-- Who got the vacation reply and when: once per sender per 4 days.
CREATE TABLE IF NOT EXISTS "mail_vacation_sent" (
  "user_id" TEXT NOT NULL,
  "address" TEXT NOT NULL,
  "sent_at" TEXT NOT NULL,
  PRIMARY KEY ("user_id", "address")
);

CREATE TABLE IF NOT EXISTS "mail_muted" (
  "user_id" TEXT NOT NULL,
  "thread_key" TEXT NOT NULL,
  PRIMARY KEY ("user_id", "thread_key")
);

CREATE TABLE IF NOT EXISTS "mail_blocked" (
  "user_id" TEXT NOT NULL,
  "address" TEXT NOT NULL COLLATE NOCASE,
  PRIMARY KEY ("user_id", "address")
);

-- Rules on new mail: from / subject contains -> label, archive, star, important.
CREATE TABLE IF NOT EXISTS "mail_filters" (
  "id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "from_has" TEXT NOT NULL DEFAULT '',
  "subject_has" TEXT NOT NULL DEFAULT '',
  "label_id" TEXT,
  "archive" INTEGER NOT NULL DEFAULT 0,
  "star" INTEGER NOT NULL DEFAULT 0,
  "important" INTEGER NOT NULL DEFAULT 0,
  "created_at" TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "mail_filters_user_idx" ON "mail_filters" ("user_id");
