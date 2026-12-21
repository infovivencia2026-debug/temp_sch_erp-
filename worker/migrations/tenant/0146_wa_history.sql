-- 0146_wa_history (tenant: every school database).
-- Yajur Connect: what the school's earlier WhatsApp app (connect.yajur.org)
-- sent before the ERP did. Kept apart from message_log and wa_campaigns so the
-- ERP's own queue, costs and counts are not changed by it; the Notice history
-- and Delivery log screens read both. Empty for a school with no earlier app.
--
-- Forward-only: once applied anywhere this file must not change.
CREATE TABLE IF NOT EXISTS wa_history_notices (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL,
  name TEXT NOT NULL,
  template TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  header_image_url TEXT,
  audience_label TEXT NOT NULL DEFAULT '',
  recipient_count INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  created_by_name TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wa_history_log (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL,
  notice_id TEXT,
  recipient TEXT NOT NULL DEFAULT '',
  name TEXT,
  relation TEXT,
  student_name TEXT,
  template TEXT,
  body TEXT,
  status TEXT NOT NULL,
  error TEXT,
  queued_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS wa_history_log_at_idx ON wa_history_log (queued_at);
CREATE INDEX IF NOT EXISTS wa_history_log_notice_idx ON wa_history_log (notice_id);
