import type { Router, Ctx } from '../../router'
import type { DisplayPreferencesResponse } from '@shared/api'
import { badRequest, conflict, created, isUUID, notFound, ok, readJSON, now, uuid, bool } from '../../http'
import { can } from '../../identity'
import {
  addDays, fullName, inList, institutionId, parseYMD, portalChild, requireAny, requirePerm,
  resolveScope, shortName, todayIST, ymd, type Scope,
} from '../teaching/common'

/* Port of internal/api/student_life.go (mountStudentLife: lost-property claims,
   the student wall, the diary, display preferences, live-class hand raises).
   The streak, badges and hall of fame went with those features' retirement
   (commit 661d0395). Mounted under /portal; group perm self.profile.read.

   Postgres ran every to_char in Asia/Kolkata (database/resolver.go), so every
   timestamp rendered here is shifted by +330 minutes before formatting. */

const PERM = 'self.profile.read'
const FRONT_DESK_WRITE = 'office.front_desk.write'
const ANNOUNCEMENTS_WRITE = 'comms.announcements.write'
const HOMEWORK_WRITE = 'academics.homework.write'

// ---------------------------------------------------------------------------
// helpers

/** to_char(col, fmt) in Indian time; NULL stays NULL. */
const ist = (col: string, fmt = '%Y-%m-%dT%H:%M') => `strftime('${fmt}', ${col}, '+330 minutes')`
/** Postgres concat_ws: joins the non-NULL arguments, '' when all are NULL. */
const cws = (sep: string, ...exprs: string[]) =>
  `substr(${exprs.map((e) => `COALESCE('${sep}' || (${e}), '')`).join(' || ')}, ${[...sep].length + 1})`
/** Latest enrolment of a student alias, as LEFT JOIN target (port of the LATERAL joins). */
const latestEnrollment = (alias: string, studentAlias: string) =>
  `LEFT JOIN enrollments ${alias} ON ${alias}.id = (SELECT e.id FROM enrollments e WHERE e.student_id = ${studentAlias}.id ORDER BY e.enrolled_on DESC LIMIT 1)`
const blen = (s: string) => new TextEncoder().encode(s).length
const s = (v: unknown): string => (typeof v === 'string' ? v : '')
const omitNull = <T extends Record<string, unknown>>(o: T): T => { for (const k of Object.keys(o)) if (o[k] === null || o[k] === undefined) delete o[k]; return o }

/** pathUUID: anything but a uuid is a 404, indistinguishable from "not yours". */
function pathUUID(c: Ctx, key = 'id'): string {
  const v = c.params[key]
  if (!isUUID(v)) throw notFound('resource not found')
  return v
}
/** Go's optionalDate. */
function optionalDate(raw: unknown, msg: string): string | null {
  const v = s(raw).trim()
  if (v === '') return null
  const d = parseYMD(v)
  if (!d || ymd(d) !== v) throw badRequest(msg)
  return v
}
/** Body decoded only when present (Go's `r.ContentLength > 0 && Decode`). */
async function optionalJSON(c: Ctx): Promise<Record<string, unknown>> {
  const text = await c.req.text()
  if (text.trim() === '') return {}
  try { return JSON.parse(text) as Record<string, unknown> } catch { throw badRequest('malformed JSON body') }
}
const inScope = (st: Scope) => (col: string) => inList(col, st.studentIds)

/** whichChild (portal_family.go): named child must be the caller's; default the first. */
async function whichChild(c: Ctx): Promise<string> {
  const sc = await resolveScope(c)
  if (sc.studentIds.length === 0) throw notFound('resource not found')
  const q = c.url.searchParams.get('student_id')
  if (q) {
    if (sc.studentIds.includes(q)) return q
    throw notFound('resource not found')
  }
  return sc.studentIds[0]
}

interface Classroom {
  studentId: string; campusId: string; classId: string; sectionId: string; yearId: string
  level: number; className: string; sectionName: string; admissionNo: string; studentName: string
}
/** classroomOf (student_learning.go): active enrolment first, else the latest. */
async function classroomOf(c: Ctx, student: string): Promise<Classroom | null> {
  const r = await c.db.prepare(`
      SELECT st.campus_id, e.class_id, e.section_id, e.academic_year_id, cl.level, cl.name AS class_name,
             sec.name AS section_name, st.admission_no, ${fullName('st')} AS student_name
        FROM students st
        JOIN enrollments e ON e.student_id = st.id
        JOIN classes cl ON cl.id = e.class_id
        JOIN sections sec ON sec.id = e.section_id
       WHERE st.id = ?
       ORDER BY (e.status = 'active') DESC, e.enrolled_on DESC
       LIMIT 1`).bind(student).first<Record<string, string | number>>()
  if (!r) return null
  return {
    studentId: student, campusId: String(r.campus_id), classId: String(r.class_id), sectionId: String(r.section_id),
    yearId: String(r.academic_year_id), level: Number(r.level), className: String(r.class_name),
    sectionName: String(r.section_name), admissionNo: String(r.admission_no), studentName: String(r.student_name),
  }
}
async function myClassroom(c: Ctx): Promise<Classroom> {
  const student = await whichChild(c)
  const room = await classroomOf(c, student)
  if (!room) throw conflict('this student has no enrolment on record; ask the office to complete the admission')
  return room
}

/** logStudentContent: one row of the takedown trail, as a batch statement. */
const logStudentContent = (c: Ctx, kind: string, id: string, action: string, reason: string) =>
  c.db.prepare(`INSERT INTO student_content_moderation (id, institution_id, content_kind, content_id, action, actor_user_id, reason, created_at)
                VALUES (?, ?, ?, ?, ?, ?, nullif(trim(?), ''), ?)`)
    .bind(uuid(), institutionId(c), kind, id, action, c.id.userId, reason, now())

// ---------------------------------------------------------------------------
// lost and found: photo and claims

async function attachLostFoundPhoto(c: Ctx) {
  const itemID = pathUUID(c)
  const req = await readJSON(c.req)
  const externalURL = s(req.external_url).trim()
  const claimPrompt = s(req.claim_prompt).trim()
  const fileRef = s(req.file_id).trim()
  if ((fileRef === '') === (externalURL === '')) throw badRequest('attach exactly one of file_id (upload it first) or external_url')
  if (fileRef !== '' && !isUUID(fileRef)) throw badRequest('file_id must be a uuid')
  const staff = can(c.id, FRONT_DESK_WRITE) ? 1 : 0
  const item = await c.db.prepare(`SELECT id FROM lost_found_items WHERE id = ? AND status IN ('open','claimed') AND (reported_by = ? OR ?)`)
    .bind(itemID, c.id.userId, staff).first()
  if (!item) throw notFound('resource not found')
  const out = await c.db.prepare(`
      UPDATE lost_found_items
         SET file_id = nullif(?, ''), photo_url = nullif(?, ''), claim_prompt = COALESCE(nullif(?, ''), claim_prompt)
       WHERE id = ? AND status IN ('open','claimed') AND (reported_by = ? OR ?)
      RETURNING id`).bind(fileRef, externalURL, claimPrompt, itemID, c.id.userId, staff).first<{ id: string }>()
  if (!out) throw notFound('resource not found')
  return ok({ id: out.id })
}

async function claimLostFoundItem(c: Ctx) {
  const itemID = pathUUID(c)
  const req = await readJSON(c.req)
  const { studentId: student } = await portalChild(c, s(req.student_id))
  const answer = s(req.answer).trim()
  if (blen(answer) < 10) throw badRequest('describe something about the item the photo does not show. A few words is not enough to tell one bottle from another')
  const item = await c.db.prepare(`SELECT reported_by, reporter_student_id, status FROM lost_found_items WHERE id = ? AND status IN ('open','claimed')`)
    .bind(itemID).first<{ reporter_student_id: string | null }>()
  if (!item) throw notFound('resource not found')
  if (item.reporter_student_id !== null && item.reporter_student_id === student) throw badRequest('this is your own notice')
  const id = uuid()
  // lost_found_claims_one_open: one pending or approved claim per child per item.
  const res = await c.db.prepare(`
      INSERT INTO lost_found_claims (id, institution_id, item_id, claimant_student_id, claimed_by, answer, status, created_at)
      SELECT ?, ?, ?, ?, ?, ?, 'pending', ?
       WHERE NOT EXISTS (SELECT 1 FROM lost_found_claims WHERE item_id = ? AND claimant_student_id = ? AND status IN ('pending','approved'))`)
    .bind(id, institutionId(c), itemID, student, c.id.userId, answer, now(), itemID, student).run()
  if (!res.meta.changes) throw conflict('you have already claimed this item; wait for it to be decided')
  return created({ id, status: 'pending' })
}

async function listLostFoundClaims(c: Ctx) {
  const itemID = pathUUID(c)
  const sc = await resolveScope(c)
  const staff = can(c.id, FRONT_DESK_WRITE) ? 1 : 0
  const mine = inList('c.claimant_student_id', sc.studentIds)
  const u = c.id.userId
  const see = `(lf.reported_by = ? OR ? OR c.claimed_by = ?)`
  const rows = await c.db.prepare(`
      SELECT c.id, c.item_id, lf.title AS item_title, c.claimant_student_id,
             ${cws(' ', 'st.first_name', 'st.last_name')} AS claimant_name,
             ${cws('-', 'cl.name', 'sec.name')} AS claimant_class,
             CASE WHEN ${see} THEN c.answer END AS answer,
             c.status, u.full_name AS decided_by, ${ist('c.decided_at')} AS decided_at, c.decision_note,
             date(c.created_at, '+330 minutes') AS claimed_on,
             (c.claimed_by = ?) AS claimed_by_me,
             ((lf.reported_by = ? OR ?) AND c.status = 'pending') AS can_decide,
             CASE WHEN ${see} THEN lf.claim_prompt END AS claim_prompt
        FROM lost_found_claims c
        JOIN lost_found_items lf ON lf.id = c.item_id
        JOIN students st ON st.id = c.claimant_student_id
        LEFT JOIN users u ON u.id = c.decided_by
        ${latestEnrollment('en', 'st')}
        LEFT JOIN classes cl ON cl.id = en.class_id
        LEFT JOIN sections sec ON sec.id = en.section_id
       WHERE c.item_id = ?
         AND (lf.reported_by = ? OR ? OR ${mine.sql})
       ORDER BY c.created_at`)
    .bind(u, staff, u, u, u, staff, u, staff, u, itemID, u, staff, ...mine.args).all<Record<string, unknown>>()
  const items = rows.results.map((r) => omitNull({
    id: r.id, item_id: r.item_id, item_title: r.item_title, claimant_student_id: r.claimant_student_id,
    claimant_name: r.claimant_name, claimant_class: r.claimant_class, answer: r.answer, status: r.status,
    decided_by: r.decided_by, decided_at: r.decided_at, decision_note: r.decision_note, claimed_on: r.claimed_on,
    claimed_by_me: bool(r.claimed_by_me), can_decide: bool(r.can_decide), claim_prompt: r.claim_prompt,
  }))
  return ok({ items })
}

async function decideLostFoundClaim(c: Ctx) {
  const claimID = pathUUID(c)
  const req = await readJSON(c.req)
  const decision = s(req.decision).trim()
  if (decision !== 'approved' && decision !== 'rejected') throw badRequest('decision must be approved or rejected')
  const note = s(req.note)
  const staff = can(c.id, FRONT_DESK_WRITE) ? 1 : 0
  const row = await c.db.prepare(`
      SELECT c.item_id, c.claimant_student_id, lf.title
        FROM lost_found_claims c JOIN lost_found_items lf ON lf.id = c.item_id
       WHERE c.id = ? AND c.status = 'pending' AND (lf.reported_by = ? OR ?)`)
    .bind(claimID, c.id.userId, staff).first<{ item_id: string; claimant_student_id: string; title: string }>()
  if (!row) throw notFound('resource not found')
  const t = now()
  const stmts = [
    c.db.prepare(`UPDATE lost_found_claims SET status = ?, decided_by = ?, decided_at = ?, decision_note = nullif(trim(?), '')
                   WHERE id = ? AND status = 'pending'`).bind(decision, c.id.userId, t, note, claimID),
  ]
  if (decision === 'approved') {
    stmts.push(
      c.db.prepare(`UPDATE lost_found_claims SET status = 'rejected', decided_by = ?, decided_at = ?,
                           decision_note = 'the item was released to another claimant'
                     WHERE item_id = ? AND id <> ? AND status = 'pending'`).bind(c.id.userId, t, row.item_id, claimID),
      c.db.prepare(`UPDATE lost_found_items
                       SET status = 'returned', resolved_at = COALESCE(resolved_at, ?), resolved_by = COALESCE(resolved_by, ?),
                           released_to_student_id = ?, released_by = ?, released_at = ?,
                           resolution_note = COALESCE(nullif(trim(?), ''), resolution_note)
                     WHERE id = ?`).bind(t, c.id.userId, row.claimant_student_id, c.id.userId, t, note, row.item_id),
    )
  }
  const [first] = await c.db.batch(stmts)
  if (!first.meta.changes) throw notFound('resource not found')
  return ok({ id: claimID, status: decision, item: row.title })
}

async function withdrawLostFoundClaim(c: Ctx) {
  const claimID = pathUUID(c)
  const out = await c.db.prepare(`UPDATE lost_found_claims SET status = 'withdrawn'
                                   WHERE id = ? AND claimed_by = ? AND status = 'pending' RETURNING id`)
    .bind(claimID, c.id.userId).first<{ id: string }>()
  if (!out) throw notFound('resource not found')
  return ok({ id: out.id, status: 'withdrawn' })
}

// ---------------------------------------------------------------------------
// the student wall

const WALL_DAILY_LIMIT = 3
const WALL_CATEGORIES = ['helped_with_work', 'returned_something', 'kindness', 'teamwork', 'courage', 'looked_after_someone']

const wallSelect = (mineSql: string, aboutSql: string) => `
    SELECT p.id, p.category, p.body,
           ${cws(' ', 'a.first_name', 'a.last_name')} AS author_name,
           ${cws('-', 'acl.name', 'asec.name')} AS author_class,
           ${cws(' ', 't.first_name', 't.last_name')} AS subject_name,
           ${cws('-', 'tcl.name', 'tsec.name')} AS subject_class,
           p.status, ${mineSql} AS written_by_me, ${aboutSql} AS about_me,
           p.posted_on, p.moderation_note, mu.full_name AS moderated_by
      FROM student_wall_posts p
      JOIN students a ON a.id = p.author_student_id
      JOIN students t ON t.id = p.subject_student_id
      LEFT JOIN users mu ON mu.id = p.moderated_by
      ${latestEnrollment('ae', 'a')}
      LEFT JOIN classes acl ON acl.id = ae.class_id
      LEFT JOIN sections asec ON asec.id = ae.section_id
      ${latestEnrollment('te', 't')}
      LEFT JOIN classes tcl ON tcl.id = te.class_id
      LEFT JOIN sections tsec ON tsec.id = te.section_id`

const wallJSON = (r: Record<string, unknown>) => omitNull({
  id: r.id, category: r.category, body: r.body, author_name: r.author_name, author_class: r.author_class,
  subject_name: r.subject_name, subject_class: r.subject_class, status: r.status,
  written_by_me: bool(r.written_by_me), about_me: bool(r.about_me), posted_on: r.posted_on,
  moderation_note: r.moderation_note, moderated_by: r.moderated_by,
})

async function listWallPosts(c: Ctx) {
  const room = await myClassroom(c)
  const sc = await resolveScope(c)
  const own = inScope(sc)
  const mine = own('p.author_student_id'), about = own('p.subject_student_id'), mine2 = own('p.author_student_id')
  const cat = (c.url.searchParams.get('category') ?? '').trim() || null
  const rows = await c.db.prepare(`${wallSelect(mine.sql, about.sql)}
     WHERE p.campus_id = ?
       AND (p.status = 'published' OR (p.status <> 'published' AND ${mine2.sql}))
       AND (? IS NULL OR p.category = ?)
     ORDER BY (p.status = 'published') DESC, p.created_at DESC
     LIMIT 200`).bind(...mine.args, ...about.args, room.campusId, ...mine2.args, cat, cat).all<Record<string, unknown>>()
  return ok({ items: rows.results.map(wallJSON), daily_limit: WALL_DAILY_LIMIT, moderation: 'pre' })
}

async function postToWall(c: Ctx) {
  const req = await readJSON(c.req)
  const { studentId: author } = await portalChild(c, s(req.student_id))
  const room = await classroomOf(c, author)
  if (!room) throw conflict('you need an enrolment before you can post to the wall')
  const subject = s(req.subject_student_id).trim()
  if (!isUUID(subject)) throw badRequest('subject_student_id must be a uuid')
  if (subject.toLowerCase() === author.toLowerCase()) throw badRequest('you cannot recognise yourself')
  const body = s(req.body).trim()
  if (blen(body) < 10) throw badRequest('say what they actually did. A wall of one-word compliments is a popularity contest')
  if (blen(body) > 500) throw badRequest('keep it under 500 characters')
  const category = s(req.category).trim()
  if (category === '') throw badRequest('category is required')
  // Postgres enforced this with a CHECK; tenant.sql carries none.
  if (!WALL_CATEGORIES.includes(category)) throw badRequest(`category must be one of ${WALL_CATEGORIES.join(', ')}`)

  const today = todayIST()
  const [onCampus, used] = await c.db.batch([
    c.db.prepare(`SELECT EXISTS (SELECT 1 FROM students WHERE id = ? AND campus_id = ?) AS ok`).bind(subject, room.campusId),
    c.db.prepare(`SELECT count(*) AS n FROM student_wall_posts WHERE author_student_id = ? AND posted_on = ?`).bind(author, today),
  ])
  if (!(onCampus.results[0] as { ok: number }).ok) throw notFound('resource not found')
  if (((used.results[0] as { n: number }).n ?? 0) >= WALL_DAILY_LIMIT) throw conflict('you have written your posts for today; the wall is not a feed')
  const id = uuid()
  await c.db.batch([
    c.db.prepare(`INSERT INTO student_wall_posts (id, institution_id, campus_id, author_student_id, author_user_id,
                    subject_student_id, category, body, status, posted_on, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`)
      .bind(id, institutionId(c), room.campusId, author, c.id.userId, subject, category, body, today, now()),
    logStudentContent(c, 'wall_post', id, 'submitted', ''),
  ])
  return created({ id, status: 'pending', message: 'a teacher will read it before it goes up' })
}

async function listWallQueue(c: Ctx) {
  requirePerm(c, ANNOUNCEMENTS_WRITE)
  const status = (c.url.searchParams.get('status') ?? '').trim() || 'pending'
  const rows = await c.db.prepare(`${wallSelect('0', '0')}
     WHERE p.status = ?
     ORDER BY p.created_at
     LIMIT 300`).bind(status).all<Record<string, unknown>>()
  return ok({ items: rows.results.map(wallJSON) })
}

async function moderateWallPost(c: Ctx) {
  requirePerm(c, ANNOUNCEMENTS_WRITE)
  const postID = pathUUID(c)
  const req = await readJSON(c.req)
  const action = s(req.action).trim()
  const reason = s(req.reason).trim()
  const status = ({ approve: 'published', reject: 'rejected', remove: 'removed', restore: 'published' } as Record<string, string>)[action]
  if (!status) throw badRequest('action must be approve, reject, remove or restore')
  if ((action === 'reject' || action === 'remove') && reason === '') {
    throw badRequest('give a reason. A takedown a child cannot be told the reason for is one nobody will defend')
  }
  const exists = await c.db.prepare(`SELECT id FROM student_wall_posts WHERE id = ?`).bind(postID).first()
  if (!exists) throw notFound('resource not found')
  const logged = ({ approve: 'approved', reject: 'rejected', remove: 'removed', restore: 'restored' } as Record<string, string>)[action]
  await c.db.batch([
    c.db.prepare(`UPDATE student_wall_posts SET status = ?, moderated_by = ?, moderated_at = ?, moderation_note = nullif(trim(?), '')
                   WHERE id = ?`).bind(status, c.id.userId, now(), reason, postID),
    logStudentContent(c, 'wall_post', postID, logged, reason),
  ])
  return ok({ id: postID, status })
}

async function reportWallPost(c: Ctx) {
  const postID = pathUUID(c)
  const req = await optionalJSON(c)
  const reason = s(req.reason)
  if (reason.trim() === '') throw badRequest('say what is wrong with it')
  const exists = await c.db.prepare(`SELECT 1 AS ok FROM student_wall_posts WHERE id = ? AND status = 'published'`).bind(postID).first()
  if (!exists) throw notFound('resource not found')
  await logStudentContent(c, 'wall_post', postID, 'reported', reason).run()
  return ok({ reported: true })
}

async function listWallModeration(c: Ctx) {
  requirePerm(c, ANNOUNCEMENTS_WRITE)
  const postID = pathUUID(c)
  const rows = await c.db.prepare(`
      SELECT m.action, u.full_name AS actor, m.reason, ${ist('m.created_at')} AS at
        FROM student_content_moderation m
        LEFT JOIN users u ON u.id = m.actor_user_id
       WHERE m.content_kind = 'wall_post' AND m.content_id = ?
       ORDER BY m.created_at`).bind(postID).all<Record<string, unknown>>()
  return ok({ items: rows.results.map((r) => omitNull({ action: r.action, actor: r.actor, reason: r.reason, at: r.at })) })
}

// ---------------------------------------------------------------------------
// digital diary

const DIARY_KINDS = ['note', 'reminder', 'homework', 'revision', 'personal']
const isoDow = (col: string) => `(CASE strftime('%w', ${col}) WHEN '0' THEN 7 ELSE CAST(strftime('%w', ${col}) AS INTEGER) END)`

async function getStudentDiary(c: Ctx) {
  const room = await myClassroom(c)
  const q = c.url.searchParams
  let from = optionalDate(q.get('from'), 'from must be YYYY-MM-DD')
  let to = optionalDate(q.get('to'), 'to must be YYYY-MM-DD')
  const today = parseYMD(todayIST())!
  if (from === null) from = ymd(today)
  if (to === null) to = ymd(addDays(today, 6))
  // bounds: f = from, t = LEAST(to, from + 60)
  const cap = ymd(addDays(parseYMD(from)!, 60))
  const f = from, t = to < cap ? to : cap

  const rows = await c.db.prepare(`
      WITH RECURSIVE days(on_date) AS (
          SELECT ? WHERE ? <= ?
          UNION ALL SELECT date(on_date, '+1 day') FROM days WHERE on_date < ?
      )
      SELECT * FROM (
          SELECT * FROM (
          SELECT d.on_date AS on_date, 'period' AS kind,
                 ${cws(' · ', 'p.name', 'sub.name')} AS title,
                 ${cws(' · ', "nullif(te.room, '')", 'tu.full_name')} AS detail,
                 substr(p.starts_at, 1, 5) AS starts_at, substr(p.ends_at, 1, 5) AS ends_at,
                 NULL AS ref_id, 0 AS done
            FROM days d
            JOIN timetable_entries te ON te.section_id = ? AND te.academic_year_id = ? AND te.weekday = ${isoDow('d.on_date')}
            JOIN periods p ON p.id = te.period_id
            JOIN class_subjects cs ON cs.id = te.class_subject_id
            JOIN subjects sub ON sub.id = cs.subject_id
            LEFT JOIN users tu ON tu.id = te.teacher_user_id
           WHERE p.is_break = 0
             AND NOT EXISTS (
                 SELECT 1 FROM holidays h
                  WHERE h.applies_to IN ('all','students') AND h.kind IN ('holiday','vacation')
                    AND (h.campus_id IS NULL OR h.campus_id = ?)
                    AND d.on_date BETWEEN h.on_date AND COALESCE(h.to_date, h.on_date))
          UNION ALL
          SELECT hw.due_on, 'homework', hw.title, sub.name, NULL, NULL, hw.id, 0
            FROM homework hw
            LEFT JOIN class_subjects cs ON cs.id = hw.class_subject_id
            LEFT JOIN subjects sub ON sub.id = cs.subject_id
           WHERE hw.section_id = ? AND hw.is_published = 1 AND hw.approval_status IS NULL AND hw.due_on BETWEEN ? AND ?
          UNION ALL
          SELECT es.exam_date, 'exam', ex.name || ' · ' || sub.name,
                 ${cws(' · ', "CASE WHEN es.duration_minutes IS NOT NULL THEN es.duration_minutes || ' min' END", "'max ' || es.max_marks")},
                 substr(es.starts_at, 12, 5), NULL, es.id, 0
            FROM exam_subjects es
            JOIN exams ex ON ex.id = es.exam_id
            JOIN class_subjects cs ON cs.id = es.class_subject_id
            JOIN subjects sub ON sub.id = cs.subject_id
           WHERE cs.class_id = ? AND es.exam_date BETWEEN ? AND ? AND EXISTS (SELECT 1 FROM notifications nd WHERE nd.kind = 'date_sheet' AND nd.source_id LIKE ex.id || ':%')
          -- D1 allows at most five terms in one compound SELECT, so the six
          -- sources are two compounds of three.
          ) UNION ALL SELECT * FROM (
          SELECT h.on_date, h.kind, h.name, h.description, NULL, NULL, NULL, 0
            FROM holidays h
           WHERE h.on_date BETWEEN ? AND ? AND h.applies_to IN ('all','students')
             AND (h.campus_id IS NULL OR h.campus_id = ?)
          UNION ALL
          SELECT date(ev.starts_at, '+330 minutes'), 'club_event', ev.club_name || ' · ' || ev.title, ev.venue,
                 ${ist('ev.starts_at', '%H:%M')}, NULL, ev.id, 0
            FROM club_events ev
           WHERE ev.campus_id = ? AND ev.status IN ('open','closed','done')
             AND date(ev.starts_at, '+330 minutes') BETWEEN ? AND ?
          UNION ALL
          SELECT n.on_date, 'note', n.body, n.kind, NULL, NULL, n.id, (n.done_at IS NOT NULL)
            FROM student_diary_notes n
           WHERE n.student_id = ? AND n.on_date BETWEEN ? AND ?
          )
      ) diary
      ORDER BY on_date, starts_at NULLS LAST, kind, title`)
    .bind(f, f, t, t,
      room.sectionId, room.yearId, room.campusId,
      room.sectionId, f, t,
      room.classId, f, t,
      f, t, room.campusId,
      room.campusId, f, t,
      room.studentId, f, t).all<Record<string, unknown>>()
  const items = rows.results.map((r) => omitNull({
    on_date: r.on_date, kind: r.kind, title: r.title, detail: r.detail, starts_at: r.starts_at,
    ends_at: r.ends_at, ref_id: r.ref_id, done: bool(r.done),
  }))
  return ok({
    student_id: room.studentId, class_name: room.className, section_name: room.sectionName,
    from, to, items,
  })
}

/* MY PLANNER (owner, 2026-10-10). The student's own items with their
   priority and when each was ticked, and the streak: days in a row, ending
   today (or yesterday, so a streak is not lost before today's first tick),
   on which at least one item was ticked off. Parent or child, as for adding. */
const dayBefore = (d: string) => new Date(Date.parse(d + 'T00:00:00Z') - 86_400_000).toISOString().slice(0, 10)
async function plannerItems(c: Ctx) {
  const q = c.url.searchParams
  const { studentId } = await portalChild(c, q.get('student_id') ?? '')
  const from = optionalDate(q.get('from'), 'from must be YYYY-MM-DD')
  const to = optionalDate(q.get('to'), 'to must be YYYY-MM-DD')
  const rows = await c.db.prepare(`
      SELECT id, on_date, kind, body, COALESCE(priority, 'normal') AS priority, ${ist('done_at')} AS done_at
        FROM student_diary_notes
       WHERE student_id = ? AND (? IS NULL OR on_date >= ?) AND (? IS NULL OR on_date <= ?)
       ORDER BY on_date, created_at
       LIMIT 500`).bind(studentId, from, from, to, to).all<{ id: string; on_date: string; kind: string; body: string; priority: string; done_at: string | null }>()
  const days = await c.db.prepare(`
      SELECT DISTINCT ${ist('done_at', '%Y-%m-%d')} AS d FROM student_diary_notes
       WHERE student_id = ? AND done_at IS NOT NULL ORDER BY d DESC LIMIT 400`).bind(studentId).all<{ d: string }>()
  const have = new Set(days.results.map((x) => x.d))
  let cursor = todayIST()
  if (!have.has(cursor)) cursor = dayBefore(cursor)
  let streak = 0
  while (have.has(cursor)) { streak++; cursor = dayBefore(cursor) }
  return ok({ items: rows.results, streak })
}

async function listDiaryNotes(c: Ctx) {
  const room = await myClassroom(c)
  const q = c.url.searchParams
  const from = optionalDate(q.get('from'), 'from must be YYYY-MM-DD')
  const to = optionalDate(q.get('to'), 'to must be YYYY-MM-DD')
  const rows = await c.db.prepare(`
      SELECT id, on_date, kind, body, ${ist('done_at')} AS done_at
        FROM student_diary_notes
       WHERE student_id = ? AND (? IS NULL OR on_date >= ?) AND (? IS NULL OR on_date <= ?)
       ORDER BY on_date DESC, created_at
       LIMIT 500`).bind(room.studentId, from, from, to, to).all<Record<string, unknown>>()
  return ok({ items: rows.results.map((r) => omitNull({ id: r.id, on_date: r.on_date, kind: r.kind, body: r.body, done_at: r.done_at })) })
}

/** ($4::date + $7::time) read in Asia/Kolkata, stored as UTC ISO. */
function remindAt(onDate: string, raw: string): string | null {
  if (raw === '') return null
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw)
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59 || Number(m[3] ?? 0) > 59) throw badRequest('remind_at must be HH:MM')
  const d = parseYMD(onDate)!
  const ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), Number(m[1]), Number(m[2]), Number(m[3] ?? 0)) - 330 * 60_000
  return new Date(ms).toISOString()
}

async function createDiaryNote(c: Ctx) {
  const req = await readJSON(c.req)
  const { studentId: student } = await portalChild(c, s(req.student_id))
  const body = s(req.body).trim()
  if (body === '') throw badRequest('write something')
  if (blen(body) > 2000) throw badRequest('keep a note under 2000 characters')
  const on = optionalDate(req.on_date, 'on_date must be YYYY-MM-DD') ?? todayIST()
  const kind = s(req.kind).trim() || 'note'
  if (!DIARY_KINDS.includes(kind)) throw badRequest(`kind must be one of ${DIARY_KINDS.join(', ')}`)
  const remind = remindAt(on, s(req.remind_at).trim())
  const priority = s(req.priority).trim() === 'urgent' ? 'urgent' : 'normal'
  const id = uuid(), t = now()
  await c.db.prepare(`INSERT INTO student_diary_notes (id, institution_id, student_id, author_user_id, on_date, kind, body, remind_at, created_at, updated_at, priority)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(id, institutionId(c), student, c.id.userId, on, kind, body, remind, t, t, priority).run()
  return created({ id })
}

async function updateDiaryNote(c: Ctx) {
  const noteID = pathUUID(c)
  const req = await readJSON(c.req)
  const sc = await resolveScope(c)
  const body = s(req.body)
  if (blen(body) > 2000) throw badRequest('keep a note under 2000 characters')
  const on = optionalDate(req.on_date, 'on_date must be YYYY-MM-DD')
  const kind = s(req.kind).trim()
  if (kind !== '' && !DIARY_KINDS.includes(kind)) throw badRequest(`kind must be one of ${DIARY_KINDS.join(', ')}`)
  const done = req.done === true ? 1 : req.done === false ? 0 : null
  const pri = req.priority === 'urgent' || req.priority === 'normal' ? req.priority : null
  const own = inList('student_id', sc.studentIds)
  const t = now()
  const out = await c.db.prepare(`
      UPDATE student_diary_notes
         SET body = COALESCE(nullif(trim(?), ''), body),
             kind = COALESCE(nullif(?, ''), kind),
             on_date = COALESCE(?, on_date),
             done_at = CASE WHEN ? IS NULL THEN done_at WHEN ? = 1 THEN COALESCE(done_at, ?) ELSE NULL END,
             priority = COALESCE(?, priority),
             updated_at = ?
       WHERE id = ? AND ${own.sql}
      RETURNING id`).bind(body, kind, on, done, done, t, pri, t, noteID, ...own.args).first<{ id: string }>()
  if (!out) throw notFound('resource not found')
  return ok({ id: out.id })
}

async function deleteDiaryNote(c: Ctx) {
  const noteID = pathUUID(c)
  const sc = await resolveScope(c)
  const own = inList('student_id', sc.studentIds)
  const out = await c.db.prepare(`DELETE FROM student_diary_notes WHERE id = ? AND ${own.sql} RETURNING id`)
    .bind(noteID, ...own.args).first<{ id: string }>()
  if (!out) throw notFound('resource not found')
  return ok({ deleted: out.id })
}

// ---------------------------------------------------------------------------
// display preferences

const THEME_CHOICES = ['system', 'light', 'dark']
const DENSITY_CHOICES = ['compact', 'comfortable', 'relaxed']
const LAYOUT_CHOICES = ['classic', 'bento']
const LOCALE_CHOICES = ['en', 'te']
const DEFAULT_LOCALE = 'en'
const DEFAULT_LAYOUT = 'bento'

async function getDisplayPreferences(c: Ctx) {
  return ok(await displayPreferencesBody(c))
}

/** The body of GET /portal/preferences/display (also part of GET /bootstrap). */
export async function displayPreferencesBody(c: Ctx): Promise<DisplayPreferencesResponse> {
  const pref = { theme: 'system', density: 'comfortable', reduce_motion: false, locale: DEFAULT_LOCALE, high_contrast: false, layout: DEFAULT_LAYOUT }
  const r = await c.db.prepare(`SELECT theme, density, reduce_motion, locale, high_contrast, layout FROM user_display_preferences WHERE user_id = ?`)
    .bind(c.id.userId).first<Record<string, unknown>>()
  if (r) {
    pref.theme = String(r.theme); pref.density = String(r.density); pref.reduce_motion = bool(r.reduce_motion)
    pref.locale = String(r.locale); pref.high_contrast = bool(r.high_contrast); pref.layout = String(r.layout)
  }
  return {
    preference: pref, theme_choices: THEME_CHOICES, density_choices: DENSITY_CHOICES,
    default_theme: 'system', default_density: 'comfortable', locale_choices: LOCALE_CHOICES,
    default_locale: DEFAULT_LOCALE, layout_choices: LAYOUT_CHOICES, default_layout: DEFAULT_LAYOUT,
  }
}

async function saveDisplayPreferences(c: Ctx) {
  if (!c.id.institution) {
    throw badRequest('this screen belongs to a school. Sign in against one, or pick a school first - a platform operator\'s account is not attached to any.')
  }
  const req = await readJSON(c.req)
  const theme = s(req.theme).trim() || 'system'
  const density = s(req.density).trim() || 'comfortable'
  if (!THEME_CHOICES.includes(theme)) throw badRequest('theme must be one of system, light, dark')
  if (!DENSITY_CHOICES.includes(density)) throw badRequest('density must be one of compact, comfortable, relaxed')
  const locale = s(req.locale).trim() || DEFAULT_LOCALE
  if (!LOCALE_CHOICES.includes(locale)) throw badRequest('locale is not one this build has strings for')
  let layout = s(req.layout).trim()
  if (layout !== '' && !LAYOUT_CHOICES.includes(layout)) throw badRequest('layout must be one of classic, bento')
  const reduceMotion = req.reduce_motion === true, highContrast = req.high_contrast === true
  const t = now()
  await c.db.prepare(`
      INSERT INTO user_display_preferences (user_id, institution_id, theme, density, reduce_motion, locale, high_contrast, layout, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(NULLIF(?, ''), 'classic'), ?)
      ON CONFLICT (user_id) DO UPDATE
         SET theme = excluded.theme, density = excluded.density, reduce_motion = excluded.reduce_motion,
             locale = excluded.locale, high_contrast = excluded.high_contrast,
             layout = COALESCE(NULLIF(?, ''), user_display_preferences.layout),
             updated_at = excluded.updated_at`)
    .bind(c.id.userId, institutionId(c), theme, density, reduceMotion ? 1 : 0, locale, highContrast ? 1 : 0, layout, t, layout).run()
  if (layout === '') {
    layout = DEFAULT_LAYOUT
    try {
      const r = await c.db.prepare(`SELECT layout FROM user_display_preferences WHERE user_id = ?`).bind(c.id.userId).first<{ layout: string }>()
      if (r) layout = r.layout
    } catch { /* Go ignores this error too */ }
  }
  return ok({ preference: { theme, density, reduce_motion: reduceMotion, locale, high_contrast: highContrast, layout } })
}

/* WHICH COLUMNS A PERSON KEEPS (owner, 2026-10-13: "add edit button for every
   table in erp for customization ... table cols i meant").

   Every table in the product is the same shared component, so the choice is
   stored the same way for all of them: one JSON object on the person's own
   preferences row, keyed by table, each key holding the labels that person
   has turned OFF. One read answers for the whole product, so a screen with
   six tables does not make six requests.

   Labels, not indexes: a column added to a table in a later release would
   otherwise silently hide the one next to it. A label that no longer exists
   is simply never matched, which is the right way for this to fail.

   Empty means nothing is hidden, which is also what a person who has never
   touched it gets -- so the feature costs an existing school nothing. */
async function getTableColumns(c: Ctx) {
  const [mine, named] = await batchOf(c)
  return ok({ columns: mine, names: named })
}

/* WHAT THE SCHOOL CALLS A COLUMN (owner, 2026-10-13: "column should be
   editable ... add a editable button").

   Hiding a column is one person's business; renaming one is the school's --
   "Adm no." is "Admission Number" or "PEN" depending on the school, and two
   members of staff reading the same screen must not see it called two
   different things. So the names live against the institution, not the
   person, and only an account that may change settings can set them.

   Keyed by the column's ORIGINAL label, so a rename and a person's hidden
   list never disagree about which column they mean, and clearing the rename
   always gets the product's own word back. */
async function batchOf(c: Ctx): Promise<[Record<string, string[]>, Record<string, Record<string, string>>]> {
  const [mine, named] = await c.db.batch([
    c.db.prepare(`SELECT table_columns FROM user_display_preferences WHERE user_id = ?`).bind(c.id.userId),
    c.db.prepare(`SELECT config FROM module_settings WHERE institution_id = ? AND module = 'table_columns'`).bind(institutionId(c)),
  ])
  const row = mine.results[0] as { table_columns: string | null } | undefined
  const cfg = (named.results[0] as { config: string | null } | undefined)?.config ?? null
  return [readColumns(row?.table_columns ?? null), readNames(cfg)]
}

function readNames(raw: string | null): Record<string, Record<string, string>> {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw) as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: Record<string, Record<string, string>> = {}
    for (const [k, map] of Object.entries(v as Record<string, unknown>)) {
      if (!map || typeof map !== 'object' || Array.isArray(map)) continue
      const inner: Record<string, string> = {}
      for (const [from, to] of Object.entries(map as Record<string, unknown>)) {
        if (typeof to === 'string' && to.trim() !== '') inner[from] = to.trim().slice(0, 60)
      }
      if (Object.keys(inner).length) out[k] = inner
    }
    return out
  } catch { return {} }
}

async function saveTableColumnNames(c: Ctx) {
  if (!c.id.institution) throw badRequest('this setting belongs to a school account')
  const req = await readJSON(c.req)
  const key = s(req.key).trim().slice(0, 300)
  if (!key) throw badRequest('key is required: which table this is about')
  const sent = (req.names && typeof req.names === 'object' && !Array.isArray(req.names)) ? req.names as Record<string, unknown> : {}
  const inner: Record<string, string> = {}
  for (const [from, to] of Object.entries(sent)) {
    /* A name the same as the product's own is not a rename; it is the school
       changing its mind back, so the entry goes rather than being stored. */
    if (typeof to === 'string' && to.trim() !== '' && to.trim() !== from) inner[from.slice(0, 120)] = to.trim().slice(0, 60)
  }
  const cur = await c.db.prepare(`SELECT config FROM module_settings WHERE institution_id = ? AND module = 'table_columns'`)
    .bind(institutionId(c)).first<{ config: string | null }>()
  const all = readNames(cur?.config ?? null)
  if (Object.keys(inner).length) all[key] = inner
  else delete all[key]
  await c.db.prepare(`INSERT INTO module_settings (institution_id, module, enabled, config) VALUES (?, 'table_columns', 1, ?)
      ON CONFLICT (institution_id, module) DO UPDATE SET config = excluded.config`)
    .bind(institutionId(c), JSON.stringify(all)).run()
  return ok({ names: all })
}

function readColumns(raw: string | null): Record<string, string[]> {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw) as unknown
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    const out: Record<string, string[]> = {}
    for (const [k, list] of Object.entries(v as Record<string, unknown>)) {
      if (Array.isArray(list)) out[k] = list.filter((x): x is string => typeof x === 'string').slice(0, 60)
    }
    return out
  } catch { return {} }
}

async function saveTableColumns(c: Ctx) {
  if (!c.id.institution) throw badRequest('this setting belongs to a school account')
  const req = await readJSON(c.req)
  const key = s(req.key).trim().slice(0, 300)
  if (!key) throw badRequest('key is required: which table this is about')
  const hidden = Array.isArray(req.hidden)
    ? req.hidden.filter((x: unknown): x is string => typeof x === 'string').map((x) => x.slice(0, 120)).slice(0, 60)
    : []
  const r = await c.db.prepare(`SELECT table_columns FROM user_display_preferences WHERE user_id = ?`)
    .bind(c.id.userId).first<{ table_columns: string | null }>()
  const all = readColumns(r?.table_columns ?? null)
  /* Nothing hidden means the table is back to its default, so the key goes
     rather than sitting there as an empty list for ever. */
  if (hidden.length) all[key] = hidden
  else delete all[key]
  const t = now()
  await c.db.prepare(`
      INSERT INTO user_display_preferences (user_id, institution_id, theme, density, reduce_motion, locale, high_contrast, layout, table_columns, updated_at)
      VALUES (?, ?, 'system', 'comfortable', 0, ?, 0, 'classic', ?, ?)
      ON CONFLICT (user_id) DO UPDATE SET table_columns = excluded.table_columns, updated_at = excluded.updated_at`)
    .bind(c.id.userId, institutionId(c), DEFAULT_LOCALE, JSON.stringify(all), t).run()
  return ok({ columns: all })
}

// ---------------------------------------------------------------------------
// virtual classroom hand raise

const secondsSince = (endExpr: string, startExpr: string) =>
  `CAST(ROUND((julianday(${endExpr}) - julianday(${startExpr})) * 86400) AS INTEGER)`

async function listMyLiveClasses(c: Ctx) {
  const room = await myClassroom(c)
  const since = new Date(Date.now() - 60 * 86_400_000).toISOString()
  const rows = await c.db.prepare(`
      SELECT v.id, v.topic, sub.name AS subject, ${ist('v.scheduled_at')} AS scheduled_at,
             v.duration_minutes, v.status, v.join_url, u.full_name AS teacher,
             EXISTS (SELECT 1 FROM virtual_class_hand_raises h WHERE h.session_id = v.id AND h.student_id = ?
                       AND h.lowered_at IS NULL AND h.answered_at IS NULL) AS hand_up,
             (SELECT count(*) FROM virtual_class_hand_raises h WHERE h.session_id = v.id AND h.student_id = ?) AS my_raises,
             (SELECT count(*) FROM virtual_class_hand_raises h WHERE h.session_id = v.id AND h.student_id = ?
                AND h.answered_at IS NOT NULL) AS my_times_called
        FROM virtual_class_sessions v
        LEFT JOIN class_subjects cs ON cs.id = v.class_subject_id
        LEFT JOIN subjects sub ON sub.id = cs.subject_id
        LEFT JOIN users u ON u.id = v.created_by
       WHERE v.section_id = ? AND v.scheduled_at >= ?
       ORDER BY v.scheduled_at DESC
       LIMIT 100`).bind(room.studentId, room.studentId, room.studentId, room.sectionId, since).all<Record<string, unknown>>()
  return ok({
    items: rows.results.map((r) => omitNull({
      id: r.id, topic: r.topic, subject: r.subject, scheduled_at: r.scheduled_at, duration_minutes: Number(r.duration_minutes),
      status: r.status, join_url: r.join_url, teacher: r.teacher, hand_up: bool(r.hand_up),
      my_raises: Number(r.my_raises), my_times_called: Number(r.my_times_called),
    })),
  })
}

async function raiseHand(c: Ctx) {
  const sessionID = pathUUID(c)
  const req = await optionalJSON(c)
  const { studentId: student } = await portalChild(c, s(req.student_id))
  const room = await classroomOf(c, student)
  if (!room) throw conflict('you need an enrolment to join a class')
  const sess = await c.db.prepare(`SELECT status FROM virtual_class_sessions WHERE id = ? AND section_id = ?`)
    .bind(sessionID, room.sectionId).first<{ status: string }>()
  if (!sess) throw notFound('resource not found')
  if (sess.status !== 'live') throw badRequest('that class is not live')
  const id = uuid()
  // virtual_class_hand_raises_one_up: one hand up per child per session.
  const res = await c.db.prepare(`
      INSERT INTO virtual_class_hand_raises (id, institution_id, session_id, student_id, raised_by, raised_at, note)
      SELECT ?, ?, ?, ?, ?, ?, nullif(trim(?), '')
       WHERE NOT EXISTS (SELECT 1 FROM virtual_class_hand_raises WHERE session_id = ? AND student_id = ?
                           AND lowered_at IS NULL AND answered_at IS NULL)`)
    .bind(id, institutionId(c), sessionID, student, c.id.userId, now(), s(req.note), sessionID, student).run()
  if (!res.meta.changes) throw conflict('your hand is already up')
  return created({ id, hand_up: true })
}

async function lowerHand(c: Ctx) {
  const sessionID = pathUUID(c)
  const req = await optionalJSON(c)
  const { studentId: student } = await portalChild(c, s(req.student_id))
  const out = await c.db.prepare(`
      UPDATE virtual_class_hand_raises SET lowered_at = ?
       WHERE session_id = ? AND student_id = ? AND lowered_at IS NULL AND answered_at IS NULL
      RETURNING id`).bind(now(), sessionID, student).first<{ id: string }>()
  if (!out) throw notFound('resource not found')
  return ok({ id: out.id, hand_up: false })
}

const handJSON = (r: Record<string, unknown>) => omitNull({
  id: r.id, student_id: r.student_id, student_name: r.student_name, raised_at: r.raised_at,
  waiting_seconds: Number(r.waiting_seconds ?? 0), answered_at: r.answered_at, lowered_at: r.lowered_at, note: r.note,
})

async function listRaisedHands(c: Ctx) {
  requirePerm(c, HOMEWORK_WRITE)
  const sessionID = pathUUID(c)
  const sc = await resolveScope(c)
  const sec = inList('v.section_id', sc.sectionIds)
  const rows = await c.db.prepare(`
      SELECT h.id, h.student_id, ${cws(' ', 'st.first_name', 'st.last_name')} AS student_name,
             ${ist('h.raised_at', '%Y-%m-%dT%H:%M:%S')} AS raised_at,
             ${secondsSince('COALESCE(h.answered_at, h.lowered_at, ?)', 'h.raised_at')} AS waiting_seconds,
             ${ist('h.answered_at', '%H:%M:%S')} AS answered_at, ${ist('h.lowered_at', '%H:%M:%S')} AS lowered_at, h.note
        FROM virtual_class_hand_raises h
        JOIN virtual_class_sessions v ON v.id = h.session_id
        JOIN students st ON st.id = h.student_id
       WHERE h.session_id = ? AND (? OR ${sec.sql})
       ORDER BY (h.answered_at IS NULL AND h.lowered_at IS NULL) DESC, h.raised_at`)
    .bind(now(), sessionID, sc.allStudents ? 1 : 0, ...sec.args).all<Record<string, unknown>>()
  return ok({ items: rows.results.map(handJSON) })
}

async function callOnRaisedHand(c: Ctx) {
  requirePerm(c, HOMEWORK_WRITE)
  const handID = pathUUID(c)
  const sc = await resolveScope(c)
  const sec = inList('v.section_id', sc.sectionIds)
  const out = await c.db.prepare(`
      UPDATE virtual_class_hand_raises SET answered_at = ?, answered_by = ?
       WHERE id = ? AND answered_at IS NULL AND lowered_at IS NULL
         AND EXISTS (SELECT 1 FROM virtual_class_sessions v WHERE v.id = virtual_class_hand_raises.session_id AND (? OR ${sec.sql}))
      RETURNING id`).bind(now(), c.id.userId, handID, sc.allStudents ? 1 : 0, ...sec.args).first<{ id: string }>()
  if (!out) throw notFound('resource not found')
  return ok({ id: out.id, answered: true })
}

async function getHandRaiseTelemetry(c: Ctx) {
  requirePerm(c, HOMEWORK_WRITE)
  const sc = await resolveScope(c)
  if (sc.sectionIds.length === 0 && !sc.allStudents) return ok({ items: [] })
  const q = c.url.searchParams
  let days = 90
  const rawDays = (q.get('days') ?? '').trim()
  if (rawDays !== '') {
    const v = /^[+-]?\d+$/.test(rawDays) ? Number(rawDays) : NaN
    if (!Number.isInteger(v) || v < 1 || v > 365) throw badRequest('days must be between 1 and 365')
    days = v
  }
  let section: string | null = null
  const rawSec = (q.get('section_id') ?? '').trim()
  if (rawSec !== '') {
    if (!isUUID(rawSec)) throw badRequest('section_id must be a uuid')
    if (!(sc.allStudents || sc.sectionIds.includes(rawSec))) throw notFound('resource not found')
    section = rawSec
  }
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const sec = inList('v.section_id', sc.sectionIds)
  const name = shortName('st')
  const rows = await c.db.prepare(`
      WITH sess AS (
          SELECT v.id, v.section_id FROM virtual_class_sessions v
           WHERE v.status IN ('live','ended') AND v.scheduled_at >= ?
             AND (? OR ${sec.sql}) AND (? IS NULL OR v.section_id = ?)
      ),
      held AS (SELECT section_id, count(*) AS n FROM sess GROUP BY section_id),
      roll AS (
          SELECT DISTINCT e.student_id, e.section_id FROM enrollments e
            JOIN held h ON h.section_id = e.section_id
           WHERE e.status = 'active'
      )
      SELECT r.student_id, ${name} AS student_name, ${cws('-', 'cl.name', 'sec.name')} AS section, h.n AS sessions,
             count(DISTINCT hr.session_id) AS sessions_with_hand, count(hr.id) AS raises,
             count(hr.answered_at) AS times_called,
             SUM(CASE WHEN hr.id IS NOT NULL AND hr.answered_at IS NULL AND hr.lowered_at IS NULL THEN 1 ELSE 0 END) AS unanswered,
             CAST(ROUND(avg((julianday(hr.answered_at) - julianday(hr.raised_at)) * 86400)) AS INTEGER) AS avg_wait_seconds,
             ${ist('max(hr.raised_at)')} AS last_raised_at
        FROM roll r
        JOIN held h ON h.section_id = r.section_id
        JOIN students st ON st.id = r.student_id
        JOIN sections sec ON sec.id = r.section_id
        JOIN classes cl ON cl.id = sec.class_id
        LEFT JOIN sess s ON s.section_id = r.section_id
        LEFT JOIN virtual_class_hand_raises hr ON hr.session_id = s.id AND hr.student_id = r.student_id
       GROUP BY r.student_id, st.first_name, st.last_name, cl.name, sec.name, h.n
       ORDER BY count(hr.id), ${name}
       LIMIT 600`).bind(since, sc.allStudents ? 1 : 0, ...sec.args, section, section).all<Record<string, unknown>>()
  const items = rows.results.map((r) => omitNull({
    student_id: r.student_id, student_name: r.student_name, section: r.section, sessions: Number(r.sessions),
    sessions_with_hand: Number(r.sessions_with_hand), raises: Number(r.raises), times_called: Number(r.times_called),
    unanswered: Number(r.unanswered ?? 0), avg_wait_seconds: r.avg_wait_seconds === null ? null : Number(r.avg_wait_seconds),
    last_raised_at: r.last_raised_at,
  }))
  return ok({ items, days })
}

async function getMyHandRaiseHistory(c: Ctx) {
  const room = await myClassroom(c)
  const rows = await c.db.prepare(`
      SELECT h.id, h.student_id, v.topic AS student_name, ${ist('h.raised_at')} AS raised_at,
             ${secondsSince('COALESCE(h.answered_at, h.lowered_at, ?)', 'h.raised_at')} AS waiting_seconds,
             ${ist('h.answered_at')} AS answered_at, ${ist('h.lowered_at')} AS lowered_at, h.note
        FROM virtual_class_hand_raises h
        JOIN virtual_class_sessions v ON v.id = h.session_id
       WHERE h.student_id = ?
       ORDER BY h.raised_at DESC
       LIMIT 200`).bind(now(), room.studentId).all<Record<string, unknown>>()
  return ok({ items: rows.results.map(handJSON) })
}

// ---------------------------------------------------------------------------

export function registerPortalLife(r: Router): void {
  // lost and found: literal claims/... paths before {id}
  r.post('/portal/campus/lost-found/claims/{id}/withdraw', PERM, withdrawLostFoundClaim)
  r.post('/portal/campus/lost-found/claims/{id}/decide', PERM, decideLostFoundClaim)
  r.post('/portal/campus/lost-found/{id}/photo', PERM, attachLostFoundPhoto)
  r.get('/portal/campus/lost-found/{id}/claims', PERM, listLostFoundClaims)
  r.post('/portal/campus/lost-found/{id}/claims', PERM, claimLostFoundItem)

  // the wall
  r.get('/portal/campus/wall/queue', PERM, listWallQueue)
  r.get('/portal/campus/wall', PERM, listWallPosts)
  r.post('/portal/campus/wall', PERM, postToWall)
  r.post('/portal/campus/wall/{id}/report', PERM, reportWallPost)
  r.post('/portal/campus/wall/{id}/moderate', PERM, moderateWallPost)
  r.get('/portal/campus/wall/{id}/history', PERM, listWallModeration)

  // diary
  r.get('/portal/diary', PERM, getStudentDiary)
  r.get('/portal/diary/notes', PERM, listDiaryNotes)
  r.get('/portal/planner', PERM, plannerItems)
  r.post('/portal/diary/notes', PERM, createDiaryNote)
  r.post('/portal/diary/notes/{id}', PERM, updateDiaryNote)
  r.del('/portal/diary/notes/{id}', PERM, deleteDiaryNote)

  // display preferences
  r.get('/portal/preferences/display', PERM, getDisplayPreferences)
  r.put('/portal/preferences/display', PERM, saveDisplayPreferences)
  r.get('/portal/preferences/table-columns', PERM, getTableColumns)
  r.put('/portal/preferences/table-columns', PERM, saveTableColumns)
  r.put('/portal/preferences/table-column-names', 'institution.settings.write', saveTableColumnNames)

  // live classes: literal paths before {id}
  r.get('/portal/live-classes', PERM, listMyLiveClasses)
  r.get('/portal/live-classes/my-engagement', PERM, getMyHandRaiseHistory)
  r.get('/portal/live-classes/engagement', PERM, getHandRaiseTelemetry)
  r.post('/portal/live-classes/hands/{id}/call-on', PERM, callOnRaisedHand)
  r.post('/portal/live-classes/{id}/hand', PERM, raiseHand)
  r.post('/portal/live-classes/{id}/hand/lower', PERM, lowerHand)
  r.get('/portal/live-classes/{id}/hands', PERM, listRaisedHands)
}
