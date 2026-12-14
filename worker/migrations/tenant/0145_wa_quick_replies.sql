-- 0145_wa_quick_replies (tenant: every school database).
-- Yajur Connect inbox: the school's own quick-reply chips above the reply box
-- ("Save current" in the original Connect app). The four built-in chips live
-- in code; this holds only the ones staff add.
--
-- Forward-only: once applied anywhere this file must not change.
CREATE TABLE IF NOT EXISTS wa_quick_replies (
  id TEXT PRIMARY KEY,
  institution_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);
