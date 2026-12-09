import type { Router, Ctx } from '../../router'
import { badRequest, forbidden, isUUID, notFound, now, ok, readJSON, uuid } from '../../http'
import { can } from '../../identity'
import { institutionId, type Scope } from './common'
import { notifyMany, recipients } from './lms'

/* TEACHER POSTS WAIT FOR THE PRINCIPAL (owner, 2026-12-07; migration 0123).

   A class or subject teacher (an LMS scope that is not the whole school,
   Scope.allStudents false) adding a lesson, an assignment or a quiz from the
   /lms/ routes leaves it with approval_status 'pending'. No child or parent
   sees it anywhere (every portal read filters approval_status IS NULL) and
   nobody is told. The principal approves or rejects it from Approvals
   (daily.ts getApprovals, kind 'lms'); approving sends the notice creation
   would have sent, on the same rules. Rejecting keeps it with a note the
   teacher sees; their next edit sends it back as 'pending'.

   Whole-school posters (principal, LMS admin) go live at once, as before.

   The approver: whoever holds students.read.all AND academics.homework.write,
   i.e. a whole-school LMS writer -- the institution admin / principal role in
   provision_seed.ts. Teachers (faculty, class_teacher, subject_head, hod)
   have neither students.read.all; finance and admissions have it but cannot
   set work, so neither sees this queue. Notices to approvers are in-app rows
   only (notifications table; the app push pump may show them on a phone,
   but only source_kind 'message' ever falls back to WhatsApp/SMS). */

export const LMS_APPROVER_PERMS = ['students.read.all', 'academics.homework.write'] as const
export const canApproveLMS = (c: Ctx) => LMS_APPROVER_PERMS.every((p) => can(c.id, p))
/** Whether what this caller posts waits for the principal. */
export const needsApproval = (s: Scope) => !s.allStudents

export type LmsKind = 'lesson' | 'assignment' | 'quiz' | 'course'
const TABLE: Record<LmsKind, 'lms_lessons' | 'homework' | 'online_tests' | 'lms_courses'> = { lesson: 'lms_lessons', assignment: 'homework', quiz: 'online_tests', course: 'lms_courses' }
const NOUN: Record<LmsKind, string> = { lesson: 'lesson', assignment: 'assignment', quiz: 'quiz', course: 'course' }
/** lms_courses has no id column: its rowid names it in the queue. */
const KEY = (kind: LmsKind) => (kind === 'course' ? 'rowid' : 'id')

/* A course subject made by the LMS course form (an elective with no periods)
   whose every course row is still waiting: the subject itself stays out of
   the child's subject lists until the principal approves one of them.
   `cs` is the class_subjects alias. */
export const hiddenCourseSubject = (cs: string) => `(${cs}.is_elective = 1 AND COALESCE(${cs}.periods_per_week, 0) = 0
  AND EXISTS (SELECT 1 FROM lms_courses hx WHERE hx.class_subject_id = ${cs}.id AND hx.approval_status IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM lms_courses hy WHERE hy.class_subject_id = ${cs}.id AND hy.approval_status IS NULL))`
const APPROVALS_LINK = '/go/approvals/approvals'
const TEACHER_LINK = '/go/lms_study_material_upload'

/** Mark a just-inserted row as waiting (goes in the same batch, after the INSERT). */
export function markPending(c: Ctx, kind: LmsKind, id: string): D1PreparedStatement {
  return c.db.prepare(`UPDATE ${TABLE[kind]} SET approval_status = 'pending', approval_note = NULL, approved_by = NULL, approved_at = NULL WHERE ${KEY(kind)} = ?`).bind(id)
}

/** In-app notices to every approver but the caller. */
export async function tellApprovers(c: Ctx, kind: LmsKind, id: string, title: string, resubmitted = false): Promise<D1PreparedStatement[]> {
  const rows = await c.db.prepare(`SELECT u.id FROM users u WHERE u.status = 'active' AND u.id <> ?
      AND (EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id AND rp.permission_key = ?)
           OR EXISTS (SELECT 1 FROM user_permissions up WHERE up.user_id = u.id AND up.permission_key = ?))
      AND (EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id AND rp.permission_key = ?)
           OR EXISTS (SELECT 1 FROM user_permissions up WHERE up.user_id = u.id AND up.permission_key = ?))`)
    .bind(c.id.userId, LMS_APPROVER_PERMS[0], LMS_APPROVER_PERMS[0], LMS_APPROVER_PERMS[1], LMS_APPROVER_PERMS[1]).all<{ id: string }>()
  const who = await c.db.prepare(`SELECT full_name FROM users WHERE id = ?`).bind(c.id.userId).first<{ full_name: string | null }>()
  const head = `${resubmitted ? 'Changed and sent again' : 'Waiting for approval'}: ${NOUN[kind]}`
  const body = `${who?.full_name ?? 'A teacher'} added "${title}". Approve or reject it from Approvals.`
  return notifyMany(c, rows.results.map((r) => ({ user: r.id, student: null })), 'lms_approval', head, body, APPROVALS_LINK, `lms_approval_${kind}`, id)
}

/** After a teacher's edit: a rejected item goes back to waiting, and the approvers hear of it. */
export async function resubmitIfRejected(c: Ctx, kind: LmsKind, id: string): Promise<boolean> {
  const row = await c.db.prepare(`SELECT approval_status, title FROM ${TABLE[kind]} WHERE ${KEY(kind)} = ?`).bind(id).first<{ approval_status: string | null; title: string }>()
  if (row?.approval_status !== 'rejected') return false
  /* A notice is one per person per source (notifications_one_per_source): clear the old one so the new one lands. */
  await c.db.batch([
    markPending(c, kind, id),
    c.db.prepare(`DELETE FROM notifications WHERE source_kind = ? AND source_id = ?`).bind(`lms_approval_${kind}`, id),
    ...await tellApprovers(c, kind, id, row.title, true),
  ])
  return true
}

/** The notice creation would have sent, sent now on approval (same rules). */
async function announce(c: Ctx, kind: LmsKind, id: string): Promise<D1PreparedStatement[]> {
  /* Adding a course never told anybody; approving one does not either. */
  if (kind === 'course') return []
  const roll = async (sec: string) => (await c.db.prepare(`SELECT student_id FROM enrollments WHERE section_id = ? AND status = 'active'`).bind(sec).all<{ student_id: string }>()).results.map((x) => x.student_id)
  if (kind === 'lesson') {
    const l = await c.db.prepare(`SELECT l.title, l.section_id, l.is_published, l.publish_at, cs.class_id, cs.id AS cs, sub.name AS subject FROM lms_lessons l
        JOIN syllabus_units su ON su.id = l.unit_id JOIN class_subjects cs ON cs.id = su.class_subject_id JOIN subjects sub ON sub.id = cs.subject_id WHERE l.id = ?`)
      .bind(id).first<{ title: string; section_id: string | null; is_published: number; publish_at: string | null; class_id: string; cs: string; subject: string | null }>()
    /* A scheduled or draft lesson is announced by nobody, as at creation. */
    if (!l || !l.is_published || (l.publish_at && l.publish_at > now())) return []
    const secs = l.section_id ? [l.section_id] : (await c.db.prepare(`SELECT id FROM sections WHERE class_id = ?`).bind(l.class_id).all<{ id: string }>()).results.map((x) => x.id)
    const kids: string[] = []
    for (const sec of secs) kids.push(...await roll(sec))
    return notifyMany(c, await recipients(c, kids, 'students'), 'lms_lesson', `New lesson in ${l.subject ?? 'your course'}`, l.title, `/go/e_learning_resource_hub?cs=${l.cs}&item=lesson:${id}`, 'lms_lesson', id)
  }
  if (kind === 'assignment') {
    const h = await c.db.prepare(`SELECT h.title, h.kind, h.due_on, h.section_id, h.is_published, sub.name AS subject FROM homework h
        LEFT JOIN class_subjects cs ON cs.id = h.class_subject_id LEFT JOIN subjects sub ON sub.id = cs.subject_id WHERE h.id = ?`)
      .bind(id).first<{ title: string; kind: string; due_on: string | null; section_id: string; is_published: number; subject: string | null }>()
    if (!h || !h.is_published) return []
    const kids = await roll(h.section_id)
    const label = h.kind === 'classwork' ? 'Classwork' : 'Assignment'
    const head = `${label} set in ${h.subject ?? 'your course'}`, body = `${h.title}${h.due_on ? `, due ${h.due_on}` : ''}`
    return [
      ...notifyMany(c, await recipients(c, kids, 'students'), 'homework', head, body, '/go/e_learning_resource_hub', 'homework', id),
      ...notifyMany(c, await recipients(c, kids, 'parents'), 'homework', head, body, '/go/homework', 'homework', id),
    ]
  }
  const t = await c.db.prepare(`SELECT t.title, t.status, t.section_id, t.duration_minutes, sub.name AS subject FROM online_tests t
      JOIN class_subjects cs ON cs.id = t.class_subject_id JOIN subjects sub ON sub.id = cs.subject_id WHERE t.id = ?`)
    .bind(id).first<{ title: string; status: string; section_id: string; duration_minutes: number | null; subject: string | null }>()
  if (!t || t.status !== 'published') return []
  const kids = await roll(t.section_id)
  return notifyMany(c, await recipients(c, kids, 'students'), 'quiz', `New quiz in ${t.subject ?? 'your course'}`, `${t.title}${t.duration_minutes ? `, ${t.duration_minutes} minutes` : ''}`, '/go/e_learning_resource_hub', 'quiz', id)
}

const PER_KIND = 50
const clip = (s: string | null | undefined, n = 280) => { const x = (s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x }

/** The principal's queue rows (Approvals, kind 'lms'). Empty for anyone who cannot decide them. */
export async function lmsApprovalItems(c: Ctx): Promise<Record<string, unknown>[]> {
  if (!canApproveLMS(c)) return []
  const [ls, hw, qz, co] = await c.db.batch([
    c.db.prepare(`SELECT l.id, l.title, l.kind, l.body, l.url, l.file_id, f.original_name AS file_name, v.title AS video_title, l.yt_video_id, l.created_at, l.updated_at,
        l.approval_status, l.approval_note, cl.name AS class_name, sec.name AS section_name, sub.name AS subject, u.full_name AS teacher, su.title AS module
        FROM lms_lessons l JOIN syllabus_units su ON su.id = l.unit_id JOIN class_subjects cs ON cs.id = su.class_subject_id JOIN classes cl ON cl.id = cs.class_id
        JOIN subjects sub ON sub.id = cs.subject_id LEFT JOIN sections sec ON sec.id = l.section_id LEFT JOIN users u ON u.id = l.created_by
        LEFT JOIN files f ON f.id = l.file_id AND f.deleted_at IS NULL LEFT JOIN lms_videos v ON v.id = l.video_id
        WHERE l.approval_status = 'pending' ORDER BY l.updated_at LIMIT ${PER_KIND}`),
    c.db.prepare(`SELECT h.id, h.title, h.kind, h.instructions, h.due_on, h.max_marks, h.created_at, h.updated_at,
        cl.name AS class_name, sec.name AS section_name, sub.name AS subject, u.full_name AS teacher,
        (SELECT count(*) FROM homework_attachments ha WHERE ha.homework_id = h.id) AS files
        FROM homework h JOIN sections sec ON sec.id = h.section_id JOIN classes cl ON cl.id = sec.class_id
        LEFT JOIN class_subjects cs ON cs.id = h.class_subject_id LEFT JOIN subjects sub ON sub.id = cs.subject_id LEFT JOIN users u ON u.id = h.created_by
        WHERE h.approval_status = 'pending' ORDER BY h.updated_at LIMIT ${PER_KIND}`),
    c.db.prepare(`SELECT t.id, t.title, t.instructions, t.duration_minutes, t.opens_at, t.closes_at, t.created_at, t.updated_at,
        cl.name AS class_name, sec.name AS section_name, sub.name AS subject, u.full_name AS teacher,
        (SELECT count(*) FROM online_test_questions q WHERE q.test_id = t.id) AS questions,
        (SELECT group_concat(stem, ' | ') FROM (SELECT qb.stem FROM online_test_questions q JOIN question_bank_questions qb ON qb.id = q.question_id WHERE q.test_id = t.id ORDER BY q.sequence LIMIT 3)) AS stems
        FROM online_tests t JOIN sections sec ON sec.id = t.section_id JOIN classes cl ON cl.id = sec.class_id
        JOIN class_subjects cs ON cs.id = t.class_subject_id JOIN subjects sub ON sub.id = cs.subject_id LEFT JOIN users u ON u.id = t.created_by
        WHERE t.approval_status = 'pending' ORDER BY t.updated_at LIMIT ${PER_KIND}`),
    c.db.prepare(`SELECT lc.rowid AS id, lc.layout, lc.created_at, cl.name AS class_name, sec.name AS section_name, sub.name AS subject, u.full_name AS teacher,
        cs.is_elective, cs.periods_per_week
        FROM lms_courses lc JOIN sections sec ON sec.id = lc.section_id JOIN classes cl ON cl.id = sec.class_id
        JOIN class_subjects cs ON cs.id = lc.class_subject_id JOIN subjects sub ON sub.id = cs.subject_id LEFT JOIN users u ON u.id = lc.created_by
        WHERE lc.approval_status = 'pending' ORDER BY lc.created_at LIMIT ${PER_KIND}`),
  ])
  type R = Record<string, unknown>
  const s = (v: unknown) => (v === null || v === undefined ? '' : String(v))
  const where = (v: R) => `${s(v.class_name)}${v.section_name ? ` ${s(v.section_name)}` : ' (all sections)'}${v.subject ? `, ${s(v.subject)}` : ''}`
  const out: R[] = []
  for (const v of ls.results as R[]) {
    const src = v.video_title ? `Video: ${s(v.video_title)}` : v.yt_video_id ? `YouTube: https://youtu.be/${s(v.yt_video_id)}` : v.file_name ? `File: ${s(v.file_name)}` : v.url ? `Link: ${s(v.url)}` : ''
    out.push({ id: v.id, kind: 'lms', lms_type: 'lesson', title: `Lesson: ${s(v.title)}`, detail: `${where(v)}${v.module ? `, module ${s(v.module)}` : ''}.`,
      preview: [src, clip(s(v.body), 600)].filter(Boolean).join('\n'), open_url: v.file_id ? `/api/v1/files/${s(v.file_id)}` : v.url ? s(v.url) : undefined,
      requested_by: v.teacher ?? undefined, raised_at: s(v.updated_at || v.created_at), decide_url: `/api/v1/lms/approvals/lesson/${s(v.id)}/decide` })
  }
  for (const v of hw.results as R[]) {
    out.push({ id: v.id, kind: 'lms', lms_type: 'assignment', title: `${v.kind === 'classwork' ? 'Classwork' : 'Assignment'}: ${s(v.title)}`,
      detail: `${where(v)}${v.due_on ? `. Due ${s(v.due_on)}` : ''}${v.max_marks ? `, out of ${s(v.max_marks)}` : ''}${Number(v.files) ? `, ${s(v.files)} file(s)` : ''}.`,
      preview: clip(s(v.instructions), 600), requested_by: v.teacher ?? undefined, raised_at: s(v.updated_at || v.created_at),
      decide_url: `/api/v1/lms/approvals/assignment/${s(v.id)}/decide` })
  }
  for (const v of qz.results as R[]) {
    out.push({ id: v.id, kind: 'lms', lms_type: 'quiz', title: `Quiz: ${s(v.title)}`,
      detail: `${where(v)}. ${s(v.questions)} question${Number(v.questions) === 1 ? '' : 's'}${v.duration_minutes ? `, ${s(v.duration_minutes)} min` : ''}.`,
      preview: [clip(s(v.instructions), 300), v.stems ? `First questions: ${clip(s(v.stems), 400)}` : ''].filter(Boolean).join('\n'),
      requested_by: v.teacher ?? undefined, raised_at: s(v.updated_at || v.created_at), decide_url: `/api/v1/lms/approvals/quiz/${s(v.id)}/decide` })
  }
  for (const v of co.results as R[]) {
    const fresh = Number(v.is_elective) === 1 && !Number(v.periods_per_week)
    out.push({ id: `course-${s(v.id)}`, kind: 'lms', lms_type: 'course', title: `Course: ${s(v.subject)}`,
      detail: `${s(v.class_name)} ${s(v.section_name)}. ${fresh ? 'A course subject not on the timetable; ' : ''}students see it once approved.`,
      requested_by: v.teacher ?? undefined, raised_at: s(v.created_at), decide_url: `/api/v1/lms/approvals/course/${s(v.id)}/decide` })
  }
  return out.sort((a, b) => String(a.raised_at).localeCompare(String(b.raised_at)))
}

/** How many are waiting (the loose-ends list). */
export async function lmsPendingCount(c: Ctx): Promise<number> {
  if (!canApproveLMS(c)) return 0
  const r = await c.db.prepare(`SELECT (SELECT count(*) FROM lms_lessons WHERE approval_status = 'pending') + (SELECT count(*) FROM homework WHERE approval_status = 'pending')
      + (SELECT count(*) FROM online_tests WHERE approval_status = 'pending')
      + (SELECT count(*) FROM lms_courses WHERE approval_status = 'pending') AS n`).first<{ n: number }>()
  return Number(r?.n ?? 0)
}

export function registerLMSApprovals(r: Router) {
  r.get('/lms/approvals', 'auth', async (c) => {
    if (!canApproveLMS(c)) throw forbidden('only the principal approves LMS content')
    const items = await lmsApprovalItems(c)
    return ok({ items, total: items.length })
  })

  /* Approve: it goes live and the class (and, for an assignment, the parents) hear of it now.
     Reject: it stays hidden, with the note the teacher reads. */
  r.post('/lms/approvals/{type}/{id}/decide', 'auth', async (c) => {
    if (!canApproveLMS(c)) throw forbidden('only the principal approves LMS content')
    const kind = String(c.params.type) as LmsKind
    if (!(kind in TABLE)) throw badRequest('type must be course, lesson, assignment or quiz')
    const id = String(c.params.id ?? '').toLowerCase()
    if (kind === 'course' ? !/^\d{1,15}$/.test(id) : !isUUID(id)) throw notFound()
    const b = await readJSON<Record<string, unknown>>(c.req)
    const decision = String(b.decision ?? '')
    if (decision !== 'approved' && decision !== 'rejected') throw badRequest('decision must be approved or rejected')
    const note = typeof b.note === 'string' && b.note.trim() ? b.note.trim().slice(0, 500) : null
    const row = await c.db.prepare(kind === 'course'
      ? `SELECT sub.name || ' (' || cl.name || ' ' || sec.name || ')' AS title, lc.created_by, lc.approval_status FROM lms_courses lc JOIN sections sec ON sec.id = lc.section_id
           JOIN classes cl ON cl.id = sec.class_id JOIN class_subjects cs ON cs.id = lc.class_subject_id JOIN subjects sub ON sub.id = cs.subject_id WHERE lc.rowid = ?`
      : `SELECT title, created_by, approval_status FROM ${TABLE[kind]} WHERE id = ?`).bind(id)
      .first<{ title: string; created_by: string | null; approval_status: string | null }>()
    if (!row) throw notFound(`no such ${NOUN[kind]}`)
    if (row.approval_status !== 'pending') throw badRequest(`this ${NOUN[kind]} is not waiting for approval`)
    const t = now(), inst = institutionId(c)
    const stmts: D1PreparedStatement[] = []
    if (decision === 'approved') {
      stmts.push(c.db.prepare(`UPDATE ${TABLE[kind]} SET approval_status = NULL, approval_note = ?, approved_by = ?, approved_at = ? WHERE ${KEY(kind)} = ? AND approval_status = 'pending'`)
        .bind(note, c.id.userId, t, id))
      stmts.push(...await announce(c, kind, id))
    } else {
      stmts.push(c.db.prepare(`UPDATE ${TABLE[kind]} SET approval_status = 'rejected', approval_note = ?, approved_by = ?, approved_at = ? WHERE ${KEY(kind)} = ? AND approval_status = 'pending'`)
        .bind(note, c.id.userId, t, id))
    }
    /* The teacher hears either way (staff, in-app only). */
    if (row.created_by && row.created_by !== c.id.userId) {
      const head = decision === 'approved' ? `Approved: ${row.title}` : `Not approved: ${row.title}`
      const body = decision === 'approved' ? `Your ${NOUN[kind]} is now visible to the class.${note ? ` ${note}` : ''}` : `${note ?? 'No reason given.'} ${kind === 'course' ? 'Add the course again to send it back.' : 'Edit it to send it again.'}`
      stmts.push(c.db.prepare(`INSERT INTO notifications (id, institution_id, user_id, student_id, kind, title, body, link, source_kind, source_id, created_at)
          VALUES (?, ?, ?, NULL, 'lms_approval_decided', ?, ?, ?, NULL, NULL, ?)`).bind(uuid(), inst, row.created_by, head.slice(0, 200), body.slice(0, 400), TEACHER_LINK, t))
    }
    /* The approvers' "waiting" notices are done with. */
    stmts.push(c.db.prepare(`DELETE FROM notifications WHERE source_kind = ? AND source_id = ?`).bind(`lms_approval_${kind}`, id))
    await c.db.batch(stmts)
    return ok({ id, type: kind, decision })
  })
}
