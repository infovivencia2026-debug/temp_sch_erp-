-- 0123_lms_approval (tenant: every school database).
-- A class or subject teacher's LMS course, lesson, assignment or quiz waits for the
-- principal before any child or parent sees it (owner, 2026-12-07). Set by
-- the /lms/ routes only (worker routes/teaching/lms.ts); homework set from
-- other screens never gets a status.
--   approval_status  NULL = approved / live (every existing row),
--                    'pending' = waiting for the principal,
--                    'rejected' = sent back; approval_note says why.
-- Editing a rejected item puts it back to 'pending'. Every student and
-- parent read filters on approval_status IS NULL.
--
-- Forward-only: once applied anywhere this file must not change (its
-- checksum is recorded); fix a mistake with a new migration.
-- ALTER TABLE ... ADD COLUMN is not re-runnable; _migrations guards it.
-- No BEGIN/COMMIT (D1 rejects them). After editing: npm run schema:sync.

ALTER TABLE lms_lessons ADD COLUMN approval_status TEXT CHECK (approval_status IN ('pending', 'rejected'));
ALTER TABLE lms_lessons ADD COLUMN approval_note TEXT;
ALTER TABLE lms_lessons ADD COLUMN approved_by TEXT;
ALTER TABLE lms_lessons ADD COLUMN approved_at TEXT;

ALTER TABLE homework ADD COLUMN approval_status TEXT CHECK (approval_status IN ('pending', 'rejected'));
ALTER TABLE homework ADD COLUMN approval_note TEXT;
ALTER TABLE homework ADD COLUMN approved_by TEXT;
ALTER TABLE homework ADD COLUMN approved_at TEXT;

ALTER TABLE online_tests ADD COLUMN approval_status TEXT CHECK (approval_status IN ('pending', 'rejected'));
ALTER TABLE online_tests ADD COLUMN approval_note TEXT;
ALTER TABLE online_tests ADD COLUMN approved_by TEXT;
ALTER TABLE online_tests ADD COLUMN approved_at TEXT;

-- A course a teacher adds (one row per section; owner, 2026-12-07). The
-- principal's queue names it by rowid.
ALTER TABLE lms_courses ADD COLUMN approval_status TEXT CHECK (approval_status IN ('pending', 'rejected'));
ALTER TABLE lms_courses ADD COLUMN approval_note TEXT;
ALTER TABLE lms_courses ADD COLUMN approved_by TEXT;
ALTER TABLE lms_courses ADD COLUMN approved_at TEXT;

-- The principal's queue reads the waiting ones.
CREATE INDEX IF NOT EXISTS lms_lessons_approval ON lms_lessons (approval_status) WHERE approval_status IS NOT NULL;
CREATE INDEX IF NOT EXISTS homework_approval ON homework (approval_status) WHERE approval_status IS NOT NULL;
CREATE INDEX IF NOT EXISTS online_tests_approval ON online_tests (approval_status) WHERE approval_status IS NOT NULL;
