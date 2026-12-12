import { registerJob } from '../jobs'
import { daysAgo, forEachSchool } from './schools'
import { purgeSessionActivity } from '../session_activity'
import { expireStatuses } from '../class_status'
import { pruneErrorRefs } from '../error_refs'

/* Housekeeping sweeps: session:prune (worker.go sessionPrune),
   security:retention (api/login_security.go handleSecurityRetention) and
   diary:reminders (worker.go diaryReminders). All three were global
   ("AsPlatform") in Go; here that is CONTROL plus a loop over the schools. */

registerJob('session:prune', async (env) => {
  const s = await env.CONTROL.prepare(`DELETE FROM sessions WHERE expires_at < ?`).bind(daysAgo(7)).run()
  console.log('pruned sessions', { rows: s.meta.changes })
  /* Sign-in throttle rows past their window and any lock (login.ts keeps a
     5-minute window; a day is ample). Without this the table only grows. */
  const nowIso = new Date().toISOString()
  const th = await env.CONTROL.prepare(`DELETE FROM login_throttle WHERE window_started_at < ? AND (locked_until IS NULL OR locked_until < ?)`)
    .bind(daysAgo(1), nowIso).run()
  console.log('pruned login throttle', { rows: th.meta.changes })
  // The offline outbox's receipts: fourteen days, twice the client's retry window.
  let receipts = 0
  await forEachSchool(env, async (_inst, db) => {
    const r = await db.prepare(`DELETE FROM idempotency_keys WHERE created_at < ?`).bind(daysAgo(14)).run()
    receipts += r.meta.changes
  })
  console.log('pruned idempotency receipts', { rows: receipts })
})

registerJob('security:retention', async (env) => {
  const ev = await env.CONTROL.prepare(`DELETE FROM login_events WHERE at < ?`).bind(daysAgo(365)).run()
  const nowIso = new Date().toISOString()
  const se = await env.CONTROL.prepare(`DELETE FROM sessions
      WHERE (revoked_at IS NOT NULL OR expires_at < ?) AND last_seen_at < ?`).bind(nowIso, daysAgo(365)).run()
  // Not in Go: River kept finished jobs 24h; CONTROL.jobs is trimmed here.
  const jb = await env.CONTROL.prepare(`DELETE FROM jobs WHERE finished_at IS NOT NULL AND finished_at < ?`).bind(daysAgo(1)).run()
  let screens = 0, activity = 0
  await forEachSchool(env, async (_inst, db) => {
    const r = await db.prepare(`DELETE FROM session_screens WHERE last_at < ?`).bind(daysAgo(90)).run()
    screens += r.meta.changes
    // Session activity: each school's own retention period (default 90 days).
    const sa = await purgeSessionActivity(db)
    activity += sa.sessions + sa.views
    // The pre-migration copies of the platform tables in each school database.
    await db.prepare(`DELETE FROM login_events WHERE created_at < ?`).bind(daysAgo(365)).run()
  })
  // Error references (services/error_refs.ts): 14 days. Quick Assist codes and their throttle: a day.
  const refs = await pruneErrorRefs(env).catch((e) => { if (/no such table/.test(String(e))) return 0; throw e })
  await env.CONTROL.batch([
    env.CONTROL.prepare(`DELETE FROM assist_codes WHERE expires_at < ?`).bind(daysAgo(1)),
    env.CONTROL.prepare(`DELETE FROM assist_attempts WHERE window_started_at < ?`).bind(daysAgo(1)),
  ]).catch((e) => { if (!/no such table/.test(String(e))) throw e })
  console.log('security retention sweep', { error_refs: refs, screens, session_activity: activity, login_events: ev.meta.changes, sessions: se.meta.changes, jobs: jb.meta.changes })
})

/* Reminders the child (or parent) asked for, delivered when they asked.
   Claim and read in one UPDATE ... RETURNING, so two overlapping sweeps
   cannot both claim a note; the notification goes to whoever wrote it. */
registerJob('diary:reminders', async (env) => {
  let sent = 0
  await forEachSchool(env, async (_inst, db) => {
    const at = new Date().toISOString()
    const claimed = await db.prepare(`
      UPDATE student_diary_notes SET reminded_at = ?
       WHERE id IN (SELECT id FROM student_diary_notes
                     WHERE remind_at IS NOT NULL AND reminded_at IS NULL
                       AND julianday(remind_at) <= julianday(?) AND done_at IS NULL
                     ORDER BY remind_at LIMIT 500)
      RETURNING institution_id, author_user_id, kind, body`).bind(at, at)
      .all<{ institution_id: string; author_user_id: string; kind: string; body: string }>()
    const rows = claimed.results ?? []
    if (!rows.length) return
    const ins = db.prepare(`INSERT INTO notifications (id, institution_id, user_id, kind, title, body, link, created_at)
      SELECT ?1, ?2, ?3, 'diary_reminder', ?4, ?5,
        -- Only a student holds the diary screen; a parent reads the reminder in the bell (owner, 2026-12-12).
        CASE WHEN EXISTS (SELECT 1 FROM students WHERE user_id = ?3) THEN '/go/home/digital_diary_schedule' END, ?6`)
    await db.batch(rows.map((d) => ins.bind(crypto.randomUUID(), d.institution_id, d.author_user_id,
      d.kind && d.kind !== 'note' ? 'Reminder: ' + d.kind : 'Reminder', d.body, at)))
    sent += rows.length
  })
  if (sent > 0) console.log('diary reminders sent', { count: sent })
})

/* Class Status: a post is gone 24 hours after it went live unless it was
   pinned to the class gallery. The R2 object goes with the row. */
registerJob('status:expire', async (env) => {
  let gone = 0
  await forEachSchool(env, async (_inst, db) => {
    // A school whose database predates the tables has nothing to sweep.
    gone += await expireStatuses(env, db).catch((e) => { if (/no such table/.test(String(e))) return 0; throw e })
  })
  if (gone > 0) console.log('class statuses expired', { count: gone })
})

/* QUESTION PAPERS ASKED FOR BY A DEADLINE (owner, 2026-10-19): "if it is sent
   within time it is okay, or else this will be a remark in their performance,
   shown everywhere." A deadline just passed with nothing on file by then --
   the school's own question_papers row (submitted_at <= deadline) or the
   examination branch's own "it came another way" -- writes one remark
   (staff_remarks, read wherever a teacher's remarks are read) and tells the
   teacher, guarded by remarked_at so a later submission never writes a
   second one for the same deadline. */
registerJob('exams:paper_deadline_sweep', async (env) => {
  let remarked = 0
  const at = new Date().toISOString()
  await forEachSchool(env, async (inst, db) => {
    const overdue = await db.prepare(`
      SELECT qpd.id, qpd.teacher_user_id, qpd.scheduled_by, qpd.deadline,
             sub.name AS subject_name, c.name AS class_name, ex.name AS exam_name,
             (qp.status IN ('submitted','approved') AND qp.submitted_at <= qpd.deadline) AS on_time
        FROM question_paper_deadlines qpd
        JOIN exam_subjects es ON es.id = qpd.exam_subject_id
        JOIN exams ex ON ex.id = es.exam_id
        JOIN class_subjects cs ON cs.id = es.class_subject_id
        JOIN classes c ON c.id = cs.class_id
        JOIN subjects sub ON sub.id = cs.subject_id
        LEFT JOIN question_papers qp ON qp.exam_subject_id = qpd.exam_subject_id
       WHERE qpd.remarked_at IS NULL AND qpd.deadline < ?
         AND qpd.manually_received_at IS NULL`).bind(at)
      .all<{ id: string; teacher_user_id: string; scheduled_by: string; deadline: string;
             subject_name: string; class_name: string; exam_name: string; on_time: number }>()
    const stmts: D1PreparedStatement[] = []
    for (const v of overdue.results.filter((r) => !r.on_time)) {
      const remarkID = crypto.randomUUID()
      const body = `The ${v.subject_name} question paper for ${v.class_name} (${v.exam_name}) was not sent by its deadline, ${v.deadline.slice(0, 16).replace('T', ' ')}.`
      stmts.push(db.prepare(`INSERT INTO staff_remarks (id, institution_id, subject_user_id, author_user_id, author_role, kind, body, observed_on, created_at)
          VALUES (?, ?, ?, ?, 'examination', 'concern', ?, date(?), ?)`)
        .bind(remarkID, inst.id, v.teacher_user_id, v.scheduled_by, body, at, at))
      stmts.push(db.prepare(`INSERT INTO notifications (id, institution_id, user_id, kind, title, body, link, source_kind, source_id, created_at)
          VALUES (?, ?, ?, 'question_paper_overdue', 'Question paper deadline missed', ?, '/go/exams/question_papers', 'question_paper_deadline', ?, ?)`)
        .bind(crypto.randomUUID(), inst.id, v.teacher_user_id, body, v.id, at))
    }
    // Every row, on time or not, is marked swept so the next pass does not re-check it.
    for (const v of overdue.results) stmts.push(db.prepare(`UPDATE question_paper_deadlines SET remarked_at = ? WHERE id = ?`).bind(at, v.id))
    if (stmts.length) { await db.batch(stmts); remarked += overdue.results.filter((r) => !r.on_time).length }
  }).catch((e) => { if (/no such table/.test(String(e))) return; throw e })
  if (remarked > 0) console.log('question paper deadlines remarked', { count: remarked })
})
