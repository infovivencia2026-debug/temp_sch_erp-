import type { Router, Ctx } from '../../router'
import { badRequest, bool, forbidden, isUUID, notFound, now, ok, readJSON, uuid, HttpError } from '../../http'
import { indexLogin } from '../setup/common'
import { fillLineAllocations } from '../fees/common'
import { can } from '../../identity'
import { tenantDb, type Institution } from '../../tenant'
import {
  fullName, institutionId, inList, marks, js, notifyStmt, nowInIndia, ownsStudent, requirePerm, resolveScope,
  scopeFilter, shortName, studentPredicate, todayIST, weekdayIST,
} from '../teaching/common'
import { fillReportCard, gatherReportCard, loadReportCardTemplate } from '../exams/card'
import { readableAccent, schoolFacts } from '../../services/document'

/* The family's own side of the school: the children switcher, the day's
   summary, the attendance calendar, the household record, fees and results,
   the simulated payment, conduct notes, the report card and the admission
   tracker. Ports of role_scoped.go, portal_all_children.go,
   portal_family_details.go, portal_family.go, portal_pay.go,
   my_classes.go (listDisciplineNotes), report_card_templates.go
   (renderFamilyReportCard) and portal_admission.go. All under /portal with
   the group permission self.profile.read. */

const GROUP = 'self.profile.read'

const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number(v))
/** Sets key only when the value is present: Go's `omitempty` on a pointer. */
function put(o: Record<string, unknown>, k: string, v: unknown): void {
  if (v !== null && v !== undefined) o[k] = v
}
/** omitempty on a plain string. */
function putStr(o: Record<string, unknown>, k: string, v: string | null | undefined): void {
  if (v) o[k] = v
}

/** The latest enrollment of `st`, as Go's LEFT JOIN LATERAL (... ORDER BY enrolled_on DESC LIMIT 1). */
const LATEST_ENROLLMENT = `LEFT JOIN enrollments en ON en.id = (SELECT e.id FROM enrollments e WHERE e.student_id = st.id ORDER BY e.enrolled_on DESC LIMIT 1)
  LEFT JOIN classes c ON c.id = en.class_id
  LEFT JOIN sections sec ON sec.id = en.section_id`

interface ChildRow {
  student_id: string; admission_no: string; full_name: string; class_name: string | null; section_name: string | null
  section_id: string | null; roll_no: number | null; relation: string | null
}
function childJSON(r: ChildRow): Record<string, unknown> {
  const o: Record<string, unknown> = { student_id: r.student_id, admission_no: r.admission_no, full_name: r.full_name }
  put(o, 'class_name', r.class_name); put(o, 'section_name', r.section_name); put(o, 'section_id', r.section_id)
  put(o, 'roll_no', r.roll_no === null ? null : Number(r.roll_no)); put(o, 'relation', r.relation)
  return o
}

/** Port of whichChild: the named child when it is the caller's, else the first. 404 otherwise. */
export async function whichChild(c: Ctx, raw: string | null | undefined): Promise<string> {
  const scope = await resolveScope(c)
  if (scope.studentIds.length === 0) throw notFound()
  const q = raw ?? ''
  if (q !== '') {
    if (scope.studentIds.includes(q)) return q
    throw notFound()
  }
  return scope.studentIds[0]
}

// ---------------------------------------------------------------------------
// GET /portal/students (listMyStudents)

async function listMyStudents(c: Ctx): Promise<Response> {
  const scope = await resolveScope(c)
  const f = scopeFilter(scope, 'children', 'st.id')
  const rows = await c.db.prepare(`
    SELECT st.id AS student_id, st.admission_no, ${fullName('st')} AS full_name,
           c.name AS class_name, sec.name AS section_name, en.section_id, en.roll_no,
           (SELECT g.relation FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
             WHERE sg.student_id = st.id LIMIT 1) AS relation
      FROM students st
      ${LATEST_ENROLLMENT}
     WHERE ${f.sql}
     ORDER BY st.first_name`).bind(...f.args).all<ChildRow>()
  return ok({ items: rows.results.map(childJSON) })
}

// ---------------------------------------------------------------------------
// GET /portal/students/everywhere (listMyChildrenEverywhere)

/* The Go handler found sibling accounts with one platform query over users.
   Here users live in each school's own database, so the sign-in index in
   CONTROL (login_index: email/phone -> school + user) answers "which schools
   issued an account on this contact", and each school's database then
   confirms the account is active and holds the parent role, exactly the
   three conditions the Go query applied. */
async function listMyChildrenEverywhere(c: Ctx): Promise<Response> {
  const out: Record<string, unknown>[] = []
  if (!c.id.userId || !c.id.institution) return ok({ items: out })
  const myInst = c.id.institution.id

  const me = await c.db.prepare(`SELECT email, phone FROM users WHERE id = ?`).bind(c.id.userId)
    .first<{ email: string | null; phone: string | null }>()
  const email = me?.email ?? null, phone = me?.phone ?? null

  const idx = await c.env.CONTROL.prepare(`
    SELECT DISTINCT li.user_id, li.institution_id
      FROM login_index li JOIN institutions i ON i.id = li.institution_id
     WHERE li.institution_id IS NOT NULL AND i.status = 'active'
       AND ((? IS NOT NULL AND li.kind = 'email' AND li.value = ?)
         OR (? IS NOT NULL AND li.kind = 'phone' AND li.value = ?))`)
    .bind(email, email, phone, phone).all<{ user_id: string; institution_id: string }>()

  // Candidate (school, account) pairs, the caller's own always among them.
  const pairs = new Map<string, { userId: string; inst: string }>()
  pairs.set(`${myInst}|${c.id.userId}`, { userId: c.id.userId, inst: myInst })
  for (const r of idx.results) pairs.set(`${r.institution_id}|${r.user_id}`, { userId: r.user_id, inst: r.institution_id })

  const instIds = [...new Set([...pairs.values()].map((p) => p.inst))]
  const insts = await c.env.CONTROL.prepare(`SELECT * FROM institutions WHERE id IN (${marks(instIds)}) AND status = 'active'`)
    .bind(js(instIds)).all<Institution>()
  const byId = new Map(insts.results.map((i) => [i.id, i]))

  const accounts = [...pairs.values()].filter((p) => byId.has(p.inst))
    .sort((a, b) => byId.get(a.inst)!.name.localeCompare(byId.get(b.inst)!.name))

  for (const a of accounts) {
    const inst = byId.get(a.inst)!
    /* A school that errors is skipped rather than failing the whole screen. */
    try {
      const db = a.inst === myInst ? c.db : tenantDb(c.env, inst)
      const okAcct = await db.prepare(`
        SELECT 1 AS ok FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles ro ON ro.id = ur.role_id
         WHERE u.id = ? AND u.status = 'active' AND ro.key = 'parent' LIMIT 1`).bind(a.userId).first<{ ok: number }>()
      if (!okAcct) continue
      const rows = await db.prepare(`
        SELECT st.id AS student_id, st.admission_no, ${fullName('st')} AS full_name,
               c.name AS class_name, sec.name AS section_name, en.section_id, en.roll_no, g.relation
          FROM students st
          JOIN student_guardians sg ON sg.student_id = st.id
          JOIN guardians g ON g.id = sg.guardian_id
          ${LATEST_ENROLLMENT}
         WHERE g.user_id = ?
         ORDER BY st.first_name`).bind(a.userId).all<ChildRow>()
      for (const r of rows.results) {
        out.push({ ...childJSON(r), institution_id: inst.id, institution_name: inst.name, mine: inst.id === myInst })
      }
    } catch { /* skipped, as in Go */ }
  }
  return ok({ items: out })
}

// ---------------------------------------------------------------------------
// GET /portal/summary (getPortalSummary)

const isodowIST = (): number => { const w = weekdayIST(); return w === 0 ? 7 : w }

async function getPortalSummary(c: Ctx): Promise<Response> {
  const scope = await resolveScope(c)
  if (scope.studentIds.length === 0) throw notFound()
  let target = scope.studentIds[0]
  const q = c.url.searchParams.get('student_id') ?? ''
  if (q !== '') {
    if (!scope.studentIds.includes(q)) throw notFound()
    target = q
  }
  const today = todayIST()
  const owed = `FROM homework h
       JOIN enrollments e ON e.section_id = h.section_id AND e.student_id = st.id
      WHERE h.is_published = 1 AND h.approval_status IS NULL AND h.due_on >= ?1
        AND NOT EXISTS (SELECT 1 FROM homework_submissions sub WHERE sub.homework_id = h.id AND sub.student_id = st.id)`
  const row = await c.db.prepare(`
    SELECT ${fullName('st')} AS full_name,
      COALESCE((SELECT CAST(round(100.0 * SUM(CASE WHEN status IN ('present','late') THEN 1 ELSE 0 END) / NULLIF(count(*), 0)) AS INTEGER)
                  FROM student_attendance WHERE student_id = st.id), 0) AS attendance_pct,
      (SELECT count(*) FROM student_attendance WHERE student_id = st.id AND status IN ('present','late')) AS present_days,
      (SELECT count(*) FROM student_attendance WHERE student_id = st.id) AS total_days,
      (SELECT count(*) FROM student_attendance WHERE student_id = st.id AND status = 'absent') AS absent_days,
      (SELECT count(*) ${owed}) AS homework_due,
      (SELECT substr(min(h.due_on), 1, 10) ${owed}) AS next_homework_due,
      (SELECT h.title ${owed} ORDER BY h.due_on, h.title LIMIT 1) AS next_homework_title,
      COALESCE((SELECT sum(COALESCE(net_paise, 0) - paid_paise) FROM invoices
                 WHERE student_id = st.id AND status IN ('unpaid','partial','overdue')), 0) AS outstanding_paise,
      (SELECT ex.name FROM exams ex WHERE ex.starts_on >= ?1 ORDER BY ex.starts_on LIMIT 1) AS next_exam,
      (SELECT COALESCE(t.name, ay.name, 'Result') FROM report_cards rc
         LEFT JOIN terms t ON t.id = rc.term_id
         LEFT JOIN academic_years ay ON ay.id = rc.academic_year_id
        WHERE rc.student_id = st.id AND rc.is_published = 1
        ORDER BY rc.published_at DESC NULLS LAST LIMIT 1) AS latest_result_exam,
      (SELECT rc.percentage FROM report_cards rc WHERE rc.student_id = st.id AND rc.is_published = 1
        ORDER BY rc.published_at DESC NULLS LAST LIMIT 1) AS latest_result_pct,
      (SELECT rc.grade FROM report_cards rc WHERE rc.student_id = st.id AND rc.is_published = 1
        ORDER BY rc.published_at DESC NULLS LAST LIMIT 1) AS latest_result_grade
      FROM students st WHERE st.id = ?2`).bind(today, target).first<Record<string, unknown>>()
  if (!row) throw notFound()

  const periodsOn = (dow: number) => c.db.prepare(`
    SELECT p.name AS period, substr(p.starts_at, 1, 5) AS starts_at, substr(p.ends_at, 1, 5) AS ends_at,
           p.is_break, COALESCE(sub.name, 'Free') AS subject, u.full_name AS teacher, te.room
      FROM enrollments e
      JOIN timetable_entries te ON te.section_id = e.section_id
      JOIN periods p ON p.id = te.period_id
      LEFT JOIN class_subjects cs ON cs.id = te.class_subject_id
      LEFT JOIN subjects sub ON sub.id = cs.subject_id
      LEFT JOIN users u ON u.id = te.teacher_user_id
     WHERE e.student_id = ? AND e.status = 'active' AND te.weekday = ?
     ORDER BY p.starts_at, p.name`).bind(target, dow)
    .all<PeriodRow>()
  const dowToday = isodowIST()
  /* The next school day, for "Tomorrow" on the student's My day: Monday
     after a Saturday or a Sunday. */
  const nextDow = dowToday >= 6 ? 1 : dowToday + 1
  const [periods, nextPeriods] = await Promise.all([periodsOn(dowToday), periodsOn(nextDow)])

  const out: Record<string, unknown> = {
    student_id: target, full_name: row.full_name, attendance_pct: Number(row.attendance_pct),
    present_days: Number(row.present_days), total_days: Number(row.total_days), absent_days: Number(row.absent_days),
    homework_due: Number(row.homework_due),
  }
  put(out, 'next_homework_due', row.next_homework_due)
  put(out, 'next_homework_title', row.next_homework_title)
  out.outstanding_paise = Number(row.outstanding_paise)
  put(out, 'next_exam', row.next_exam)
  put(out, 'latest_result_exam', row.latest_result_exam)
  put(out, 'latest_result_pct', numOrNull(row.latest_result_pct))
  put(out, 'latest_result_grade', row.latest_result_grade)
  /* A break is a break. An entry left on an is_break period (Assembly, Break,
     Lunch) still carries a subject and teacher; the admin grid hides it, and
     this showed "Break · HINDI" to a parent (owner, 2026-11-19). The break
     keeps its own name and times and nothing else, once per name and time,
     as academics/admin.ts reduces them. */
  const shape = (p: PeriodRow) => {
    const o: Record<string, unknown> = { period: p.period }
    put(o, 'starts_at', p.starts_at); put(o, 'ends_at', p.ends_at)
    if (Number(p.is_break) === 1) { o.subject = p.period; o.is_break = true; return o }
    o.subject = p.subject
    put(o, 'teacher', p.teacher); put(o, 'room', p.room)
    return o
  }
  const day = (rows: PeriodRow[]) => {
    const seen = new Set<string>()
    return rows.filter((p) => {
      if (Number(p.is_break) !== 1) return true
      const k = `${p.period}|${p.starts_at}|${p.ends_at}`
      if (seen.has(k)) return false
      seen.add(k)
      return true
    }).map(shape)
  }
  out.today = day(periods.results)
  out.next_day = { weekday: nextDow, periods: day(nextPeriods.results) }
  return ok(out)
}

type PeriodRow = { period: string; starts_at: string | null; ends_at: string | null; is_break: number | null; subject: string; teacher: string | null; room: string | null }

/* The academic year a parent screen is about (owner, 2026-11-28): the
   `academic_year_id` the home card's picker chose. Absent means no year
   filter (the screens' old view). A year the child was never enrolled in is
   refused with 404, so one child's link cannot read another year's rows. */
export async function childYear(c: Ctx, studentId: string): Promise<{ id: string; starts_on: string; ends_on: string } | null> {
  const raw = (c.url.searchParams.get('academic_year_id') ?? '').trim().toLowerCase()
  if (raw === '') return null
  if (!isUUID(raw)) throw badRequest('academic_year_id must be a uuid')
  const y = await c.db.prepare(`SELECT ay.id, substr(ay.starts_on, 1, 10) AS starts_on, substr(ay.ends_on, 1, 10) AS ends_on
      FROM academic_years ay
     WHERE ay.id = ? AND EXISTS (SELECT 1 FROM enrollments en WHERE en.student_id = ? AND en.academic_year_id = ay.id)`)
    .bind(raw, studentId).first<{ id: string; starts_on: string; ends_on: string }>()
  if (!y) throw notFound()
  return y
}

// ---------------------------------------------------------------------------
// GET /portal/attendance (listPortalAttendance)

async function listPortalAttendance(c: Ctx): Promise<Response> {
  const scope = await resolveScope(c)
  if (scope.studentIds.length === 0) return ok({ items: [] })
  let target = scope.studentIds[0]
  const q = c.url.searchParams.get('student_id') ?? ''
  if (q !== '') {
    if (!isUUID(q) || !ownsStudent(scope, q.toLowerCase())) throw notFound()
    target = q.toLowerCase()
  }
  const yr = await childYear(c, target)
  const today = todayIST()
  const end = yr ? (yr.ends_on < today ? yr.ends_on : today) : today
  const start = yr ? yr.starts_on : null
  const holSel = (col: string) => `(SELECT h.${col} FROM holidays h
       WHERE h.applies_to IN ('all','students') AND h.kind <> 'working_day'
         AND days.d BETWEEN h.on_date AND COALESCE(h.to_date, h.on_date)
       ORDER BY h.on_date LIMIT 1)`
  const rows = await c.db.prepare(`
    WITH RECURSIVE days(d) AS (
      SELECT COALESCE(?3, date(?1, '-366 days'))
      UNION ALL SELECT date(d, '+1 day') FROM days WHERE d < ?1
    ), cal AS (
      SELECT days.d, ${holSel('name')} AS hname, ${holSel('kind')} AS hkind FROM days
    )
    SELECT cal.d AS date,
           COALESCE(sa.status, CASE WHEN cal.hname IS NOT NULL THEN 'holiday' END, '') AS status,
           COALESCE(cal.hname, '') AS label, COALESCE(cal.hkind, '') AS kind
      FROM cal
      LEFT JOIN student_attendance sa ON sa.student_id = ?2 AND sa.on_date = cal.d
     WHERE sa.status IS NOT NULL OR cal.hname IS NOT NULL
     ORDER BY cal.d DESC`).bind(end, target, start)
    .all<{ date: string; status: string; label: string; kind: string }>()
  return ok({
    items: rows.results.map((r) => {
      const o: Record<string, unknown> = {}
      putStr(o, 'label', r.label); putStr(o, 'kind', r.kind)
      o.on_leave = false; o.date = r.date; o.status = r.status
      return o
    }),
  })
}

// ---------------------------------------------------------------------------
// GET/PUT /portal/family-details

async function getFamilyDetails(c: Ctx): Promise<Response> {
  const sid = await whichChild(c, c.url.searchParams.get('student_id'))
  const d = await c.db.prepare(`
    SELECT st.id AS student_id, ${fullName('st')} AS full_name, st.admission_no, c.name AS class_name, sec.name AS section_name,
           substr(st.date_of_birth, 1, 10) AS date_of_birth, st.gender, st.blood_group,
           st.address_line1, st.address_line2, st.city, st.state, st.pincode
      FROM students st
      ${LATEST_ENROLLMENT}
     WHERE st.id = ?`).bind(sid).first<Record<string, unknown>>()
  if (!d) throw notFound()
  const g = await c.db.prepare(`
    SELECT g.id, g.full_name, g.relation, COALESCE(g.phone, '') AS phone, g.email, g.occupation,
           sg.is_primary, sg.is_emergency, (g.user_id IS NOT NULL AND g.user_id = ?2) AS mine
      FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
     WHERE sg.student_id = ?1
     ORDER BY sg.is_primary DESC, g.relation, g.full_name`).bind(sid, c.id.userId).all<Record<string, unknown>>()
  return ok({
    student_id: d.student_id, full_name: d.full_name, admission_no: d.admission_no,
    class_name: d.class_name ?? null, section_name: d.section_name ?? null, date_of_birth: d.date_of_birth ?? null,
    gender: d.gender ?? null, blood_group: d.blood_group ?? null, address_line1: d.address_line1 ?? null,
    address_line2: d.address_line2 ?? null, city: d.city ?? null, state: d.state ?? null, pincode: d.pincode ?? null,
    guardians: g.results.map((r) => ({
      id: r.id, full_name: r.full_name, relation: r.relation, phone: r.phone, email: r.email ?? null,
      occupation: r.occupation ?? null, is_primary: bool(r.is_primary), is_emergency: bool(r.is_emergency), mine: bool(r.mine),
    })),
  })
}

interface FamilyDetailsUpdate {
  student_id?: string; blood_group?: string; address_line1?: string; address_line2?: string; city?: string; state?: string; pincode?: string
  guardians?: { id?: string; full_name?: string; phone?: string; email?: string; occupation?: string }[]
}
const NOT_OWN_GUARDIAN = "you can change only your own details; ask the office to change another guardian's"
const s = (v: unknown): string => (typeof v === 'string' ? v : '')

async function updateFamilyDetails(c: Ctx): Promise<Response> {
  requirePerm(c, 'self.profile.write')
  const req = await readJSON<FamilyDetailsUpdate>(c.req)
  const sid = await whichChild(c, s(req.student_id))
  const guardians = (Array.isArray(req.guardians) ? req.guardians : []).map((g) => ({
    id: s(g?.id), full_name: s(g?.full_name).trim(), phone: s(g?.phone).trim(), email: s(g?.email).trim(), occupation: s(g?.occupation).trim(),
  }))
  for (const g of guardians) {
    if (!isUUID(g.id)) throw badRequest('guardian id must be a uuid')
    if (g.full_name === '') throw badRequest('a guardian needs a name')
    if (g.phone === '') throw badRequest("a guardian needs a phone number, it is where the school's alerts go")
  }
  // Only the caller's own guardian row on this child; a row that is not theirs
  // is refused before anything is written (the Go transaction rolled back).
  for (const g of guardians) {
    const own = await c.db.prepare(`SELECT 1 AS ok FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id AND sg.student_id = ?
        WHERE g.id = ? AND g.user_id = ?`).bind(sid, g.id.toLowerCase(), c.id.userId).first<{ ok: number }>()
    if (!own) throw forbidden(NOT_OWN_GUARDIAN)
  }
  const t = now()
  const stmts: D1PreparedStatement[] = [
    // students_touch folded in as updated_at.
    c.db.prepare(`UPDATE students SET blood_group = NULLIF(?, ''), address_line1 = NULLIF(?, ''), address_line2 = NULLIF(?, ''),
        city = NULLIF(?, ''), state = NULLIF(?, ''), pincode = NULLIF(?, ''), updated_at = ? WHERE id = ?`)
      .bind(s(req.blood_group).trim(), s(req.address_line1).trim(), s(req.address_line2).trim(), s(req.city).trim(),
        s(req.state).trim(), s(req.pincode).trim(), t, sid),
  ]
  /* The number is the parent's sign-in too: when they change it here, their
     login moves with it (phone, and the username if it was the old number),
     so they sign in with the number the school now has. */
  for (const g of guardians) {
    const prev = await c.db.prepare(`SELECT COALESCE(phone,'') AS p FROM guardians WHERE id = ? AND user_id = ?`).bind(g.id.toLowerCase(), c.id.userId).first<{ p: string }>()
    const np = String(g.phone ?? '').trim()
    if (prev && np !== '' && np !== prev.p) {
      const clash = await c.db.prepare(`SELECT 1 AS x FROM users WHERE institution_id = (SELECT institution_id FROM users WHERE id = ?) AND id <> ? AND (phone = ? OR username = ?)`)
        .bind(c.id.userId, c.id.userId, np, np).first()
      if (clash) throw badRequest('that number already signs in another account at this school; ask the office to sort it out')
      stmts.push(c.db.prepare(`UPDATE users SET phone = ?, username = CASE WHEN username = ? THEN ? ELSE username END WHERE id = ?`)
        .bind(np, prev.p, np, c.id.userId))
    }
  }
  for (const g of guardians) {
    stmts.push(c.db.prepare(`UPDATE guardians SET full_name = ?, phone = ?, email = NULLIF(?, ''), occupation = NULLIF(?, '')
        WHERE id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM student_guardians sg WHERE sg.guardian_id = guardians.id AND sg.student_id = ?)`)
      .bind(g.full_name, g.phone, g.email, g.occupation, g.id.toLowerCase(), c.id.userId, sid))
  }
  await c.db.batch(stmts)
  await indexLogin(c, c.id.userId)
  return ok({ ok: true })
}

// ---------------------------------------------------------------------------
// GET /portal/fees (getFamilyFees)

async function getFamilyFees(c: Ctx): Promise<Response> {
  const student = await whichChild(c, c.url.searchParams.get('student_id'))
  const st = await c.db.prepare(`SELECT ${fullName('students')} AS name, admission_no FROM students WHERE id = ?`)
    .bind(student).first<{ name: string; admission_no: string }>()
  if (!st) throw new HttpError(500, 'internal')
  const yr = await childYear(c, student)
  const today = todayIST()
  const inv = await c.db.prepare(`
    SELECT id, invoice_no, instalment_no, substr(issued_on, 1, 10) AS issued_on, substr(due_on, 1, 10) AS due_on,
           COALESCE(net_paise, 0) AS net_paise, paid_paise, fine_paise, status,
           CASE WHEN due_on IS NULL THEN 0 ELSE MAX(0, CAST(julianday(?) - julianday(substr(due_on, 1, 10)) AS INTEGER)) END AS days_overdue
      FROM invoices
     WHERE student_id = ? AND status <> 'cancelled' AND (?3 IS NULL OR academic_year_id = ?3)
     ORDER BY due_on IS NULL, due_on, invoice_no`).bind(today, student, yr?.id ?? null).all<Record<string, unknown>>()

  let due = 0
  const ids: string[] = []
  const invoices: Record<string, unknown>[] = []
  const lines: ({ head: string; amount_paise: number; is_fine: boolean }[] | null)[] = []
  for (const r of inv.results) {
    const net = Number(r.net_paise), paid = Number(r.paid_paise)
    const o: Record<string, unknown> = { invoice_no: r.invoice_no }
    put(o, 'instalment_no', r.instalment_no === null ? null : Number(r.instalment_no))
    o.issued_on = r.issued_on
    put(o, 'due_on', r.due_on)
    Object.assign(o, { net_paise: net, paid_paise: paid, due_paise: net - paid, fine_paise: Number(r.fine_paise), status: r.status,
      days_overdue: Number(r.days_overdue) })
    o.id = String(r.id) // a fee alert names its bill (?invoice=, owner, 2026-12-12)
    if (net - paid > 0) due += net - paid
    ids.push(String(r.id)); invoices.push(o); lines.push(null)
  }
  if (ids.length > 0) {
    const at = new Map(ids.map((id, i) => [id, i]))
    const f = inList('il.invoice_id', ids)
    const lr = await c.db.prepare(`
      SELECT il.invoice_id, COALESCE(NULLIF(il.description, ''), fh.name) AS head, il.amount_paise - il.discount_paise AS paise
        FROM invoice_lines il JOIN fee_heads fh ON fh.id = il.fee_head_id
       WHERE ${f.sql} AND il.amount_paise - il.discount_paise <> 0
       ORDER BY il.amount_paise DESC`).bind(...f.args).all<{ invoice_id: string; head: string; paise: number }>()
    for (const l of lr.results) {
      const i = at.get(l.invoice_id)
      if (i === undefined) continue
      ;(lines[i] ??= []).push({ head: l.head, amount_paise: Number(l.paise), is_fine: false })
    }
    invoices.forEach((o, i) => {
      if ((o.fine_paise as number) > 0) (lines[i] ??= []).push({ head: 'Late fee / penalty', amount_paise: o.fine_paise as number, is_fine: true })
    })
  }
  invoices.forEach((o, i) => { o.lines = lines[i] })

  const pays = await c.db.prepare(`
    SELECT receipt_no, substr(paid_on, 1, 10) AS paid_on, amount_paise, mode, reference_no, status
      FROM payments WHERE student_id = ?1 AND status = 'success'
       AND (?2 IS NULL OR substr(paid_on, 1, 10) BETWEEN ?2 AND ?3)
     ORDER BY paid_on DESC, receipt_no DESC LIMIT 50`).bind(student, yr?.starts_on ?? null, yr?.ends_on ?? null).all<Record<string, unknown>>()
  const receipts = pays.results.map((p) => {
    const o: Record<string, unknown> = { receipt_no: p.receipt_no ?? '', paid_on: p.paid_on, amount_paise: Number(p.amount_paise), mode: p.mode }
    put(o, 'reference_no', p.reference_no)
    o.status = p.status
    return o
  })
  const out: Record<string, unknown> = { student_id: student, student_name: st.name, admission_no: st.admission_no, outstanding_paise: due, invoices, receipts }
  if (yr) out.academic_year_id = yr.id
  return ok(out)
}

// ---------------------------------------------------------------------------
// GET /portal/results (getFamilyResults)

async function getFamilyResults(c: Ctx): Promise<Response> {
  const student = await whichChild(c, c.url.searchParams.get('student_id'))
  const yid = (await childYear(c, student))?.id ?? null
  const cr = await c.db.prepare(`
    SELECT rc.id, COALESCE(ex.name, t.name, ay.name, 'Result') AS exam, t.name AS term,
           rc.total_marks, rc.max_marks, rc.percentage, rc.grade, rc.gpa,
           rc.rank_in_section, rc.attendance_percent, rc.class_teacher_remarks, substr(rc.published_at, 1, 10) AS published_at
      FROM report_cards rc
      LEFT JOIN exams ex ON ex.id = rc.exam_id
      LEFT JOIN terms t ON t.id = rc.term_id
      LEFT JOIN academic_years ay ON ay.id = rc.academic_year_id
     WHERE rc.student_id = ?1 AND rc.is_published = 1 AND (?2 IS NULL OR rc.academic_year_id = ?2)
     ORDER BY rc.published_at DESC NULLS LAST`).bind(student, yid).all<Record<string, unknown>>()
  const cards = cr.results.map((r) => {
    const o: Record<string, unknown> = { id: r.id, exam: r.exam }
    put(o, 'term', r.term)
    put(o, 'total_marks', numOrNull(r.total_marks)); put(o, 'max_marks', numOrNull(r.max_marks))
    put(o, 'percentage', numOrNull(r.percentage)); put(o, 'grade', r.grade); put(o, 'gpa', numOrNull(r.gpa))
    put(o, 'rank_in_section', numOrNull(r.rank_in_section)); put(o, 'attendance_percent', numOrNull(r.attendance_percent))
    put(o, 'class_teacher_remarks', r.class_teacher_remarks); put(o, 'published_at', r.published_at)
    return o
  })
  const mr = await c.db.prepare(`
    SELECT ex.name AS exam, sub.name AS subject,
           CASE WHEN m.marks_obtained IS NULL THEN NULL
                ELSE CAST(m.marks_obtained AS REAL) + COALESCE(CAST(m.grace_marks AS REAL), 0) END AS obtained,
           CAST(es.max_marks AS REAL) AS max,
           COALESCE((SELECT gb.grade FROM grade_bands gb
                      WHERE gb.grading_scale_id = ex.grading_scale_id
                        AND round(100.0 * (CAST(m.marks_obtained AS REAL) + COALESCE(CAST(m.grace_marks AS REAL), 0))
                                  / NULLIF(CAST(es.max_marks AS REAL), 0), 2)
                            BETWEEN CAST(gb.min_percent AS REAL) AND CAST(gb.max_percent AS REAL)
                      LIMIT 1), m.grade) AS grade,
           COALESCE(m.is_absent, 0) AS is_absent
      FROM marks m
      JOIN exam_subjects es ON es.id = m.exam_subject_id
      JOIN exams ex ON ex.id = es.exam_id
      JOIN class_subjects cs ON cs.id = es.class_subject_id
      JOIN subjects sub ON sub.id = cs.subject_id
     WHERE m.student_id = ?1 AND (?2 IS NULL OR ex.academic_year_id = ?2)
       AND (ex.is_published = 1
            OR EXISTS (SELECT 1 FROM report_cards rc WHERE rc.student_id = m.student_id AND rc.exam_id = ex.id AND rc.is_published = 1))
     ORDER BY ex.starts_on IS NULL, ex.starts_on, sub.name`).bind(student, yid).all<Record<string, unknown>>()
  const subjects = mr.results.map((r) => {
    const o: Record<string, unknown> = { exam: r.exam, subject: r.subject }
    put(o, 'marks_obtained', numOrNull(r.obtained)); put(o, 'max_marks', numOrNull(r.max)); put(o, 'grade', r.grade)
    o.is_absent = bool(r.is_absent)
    return o
  })
  return ok({ student_id: student, cards, subjects, published: cards.length > 0 || subjects.length > 0 })
}

// ---------------------------------------------------------------------------
// POST /portal/fees/pay (portalSimulatedPay)

/* Go gated this on APP_ENV=production (404 there). The Worker has no such
   flag, and it would write real receipts against real invoices, so it is on
   only when the deployment says APP_ENV is something other than production. */
export function simulatedPayEnabled(env: Ctx['env']): boolean {
  const v = env.APP_ENV
  return typeof v === 'string' && v.trim() !== '' && v.trim().toLowerCase() !== 'production'
}

/** Port of fees.FinancialYear: "2026-27". */
function financialYear(on: string): string {
  let y = Number(on.slice(0, 4)); if (Number(on.slice(5, 7)) < 4) y--
  return `${y}-${String((y + 1) % 100).padStart(2, '0')}`
}
function renderNumber(format: string, prefix: string, fy: string, seq: number, padding: number, suffix: string): string {
  if (!format) format = '{prefix}{fy}/{seq}{suffix}'
  if (!fy) for (const d of ['{fy}/', '{fy}-', '/{fy}', '-{fy}']) format = format.split(d).join('')
  return format.split('{prefix}').join(prefix).split('{fy}').join(fy)
    .split('{seq}').join(String(seq).padStart(padding, '0')).split('{suffix}').join(suffix)
}
/** A statement that fails the batch (primary-key violation) unless `cond` holds: D1's stand-in for FOR UPDATE. */
const assertInBatch = (c: Ctx, cond: string, args: (string | number | null)[]): D1PreparedStatement =>
  c.db.prepare(`INSERT INTO institutions SELECT * FROM institutions WHERE NOT (${cond}) LIMIT 1`).bind(...args)

/** Port of fees.NextNumberOn for the receipt series; returns the number and the statements that advance it. */
async function nextReceiptNumber(c: Ctx, on: string): Promise<{ text: string; seq: number; fy: string; stmts: D1PreparedStatement[] }> {
  const inst = institutionId(c), kind = 'receipt'
  await c.db.prepare(`INSERT INTO numbering_schemes (id, institution_id, kind, prefix, padding, next_value, reset_yearly, updated_at)
      SELECT ?, ?, ?, 'RCPT/', 5, 1, 1, ? WHERE NOT EXISTS (SELECT 1 FROM numbering_schemes WHERE institution_id = ? AND kind = ? AND campus_id IS NULL)`)
    .bind(uuid(), inst, kind, now(), inst, kind).run()
  const sc = await c.db.prepare(`SELECT prefix, suffix, padding, next_value, reset_yearly, current_fy, format FROM numbering_schemes
      WHERE institution_id = ? AND kind = ? AND campus_id IS NULL`).bind(inst, kind)
    .first<{ prefix: string; suffix: string; padding: number; next_value: number; reset_yearly: number; current_fy: string | null; format: string }>()
  if (!sc) throw new Error('numbering scheme receipt missing')
  const stmts: D1PreparedStatement[] = []
  const resetYearly = bool(sc.reset_yearly)
  const currentFY = sc.current_fy ?? ''
  let seq = Number(sc.next_value), fy = ''
  // The scheme row stands in for the lock: nobody may have advanced it since this read.
  stmts.push(assertInBatch(c, `(SELECT next_value FROM numbering_schemes WHERE institution_id = ? AND kind = ? AND campus_id IS NULL) = ?`, [inst, kind, seq]))
  if (resetYearly) {
    fy = financialYear(on)
    let seed = 1
    if (currentFY === '' || currentFY === fy) seed = Number(sc.next_value)
    else {
      const last = await c.db.prepare(`SELECT max(receipt_seq) AS n FROM payments WHERE institution_id = ? AND receipt_fy = ?`)
        .bind(inst, fy).first<{ n: number | null }>()
      if (last && last.n !== null) seed = Number(last.n) + 1
    }
    const ctr = await c.db.prepare(`SELECT next_value FROM numbering_fy_counters WHERE institution_id = ? AND kind = ? AND fy = ?`)
      .bind(inst, kind, fy).first<{ next_value: number }>()
    if (ctr) {
      seq = Number(ctr.next_value)
      stmts.push(assertInBatch(c, `(SELECT next_value FROM numbering_fy_counters WHERE institution_id = ? AND kind = ? AND fy = ?) = ?`, [inst, kind, fy, seq]))
      stmts.push(c.db.prepare(`UPDATE numbering_fy_counters SET next_value = ? WHERE institution_id = ? AND kind = ? AND fy = ?`).bind(seq + 1, inst, kind, fy))
    } else {
      seq = seed
      stmts.push(c.db.prepare(`INSERT INTO numbering_fy_counters (institution_id, kind, fy, next_value) VALUES (?, ?, ?, ?)`).bind(inst, kind, fy, seq + 1))
    }
  }
  const text = renderNumber(sc.format, sc.prefix, fy, seq, Number(sc.padding), sc.suffix)
  const t = now()
  if (!resetYearly || currentFY === '' || currentFY <= fy) {
    stmts.push(c.db.prepare(`UPDATE numbering_schemes SET next_value = ?, current_fy = NULLIF(?, ''), last_number = ?, last_issued_at = ?, updated_at = ?
        WHERE institution_id = ? AND kind = ? AND campus_id IS NULL`).bind(seq + 1, fy, text, t, t, inst, kind))
  } else {
    stmts.push(c.db.prepare(`UPDATE numbering_schemes SET last_number = ?, last_issued_at = ?, updated_at = ? WHERE institution_id = ? AND kind = ? AND campus_id IS NULL`)
      .bind(text, t, t, inst, kind))
  }
  return { text, seq, fy, stmts }
}

const SIM_REMARKS = 'Simulated payment made from the family portal. ' +
  'No money was taken; this exists so the fee flow can be tested ' +
  'before a payment gateway is connected.'

async function portalSimulatedPay(c: Ctx): Promise<Response> {
  if (!simulatedPayEnabled(c.env)) throw notFound()
  const student = await whichChild(c, c.url.searchParams.get('student_id'))
  const req = await readJSON<{ invoice_no?: string; amount?: number }>(c.req)

  for (let attempt = 0; ; attempt++) {
    const stu = await c.db.prepare(`SELECT campus_id FROM students WHERE id = ?`).bind(student).first<{ campus_id: string }>()
    if (!stu) throw notFound()

    let invoiceIds: string[] = []
    let owed = 0
    const no = s(req.invoice_no).trim()
    if (no !== '') {
      const iv = await c.db.prepare(`SELECT id, COALESCE(net_paise, 0) - paid_paise AS owed FROM invoices
          WHERE student_id = ? AND invoice_no = ? AND status <> 'cancelled'`).bind(student, no).first<{ id: string; owed: number }>()
      if (!iv) throw notFound()
      owed = Number(iv.owed); invoiceIds = [iv.id]
    } else {
      const r = await c.db.prepare(`SELECT COALESCE(sum(COALESCE(net_paise, 0) - paid_paise), 0) AS owed FROM invoices
          WHERE student_id = ? AND status NOT IN ('cancelled','paid')`).bind(student).first<{ owed: number }>()
      owed = Number(r?.owed ?? 0)
    }
    if (owed <= 0) throw badRequest('there is nothing outstanding to pay')

    let amount = owed
    const reqAmount = typeof req.amount === 'number' && Number.isFinite(req.amount) ? req.amount : 0
    if (reqAmount > 0) amount = Math.trunc(reqAmount * 100 + 0.5)
    if (amount > owed) throw badRequest('that is more than is outstanding')

    const ist = nowInIndia()
    const pad = (n: number) => String(n).padStart(2, '0')
    const paidOn = todayIST()
    const ref = `SIMULATED-${ist.getUTCFullYear()}${pad(ist.getUTCMonth() + 1)}${pad(ist.getUTCDate())}-${pad(ist.getUTCHours())}${pad(ist.getUTCMinutes())}${pad(ist.getUTCSeconds())}`

    // fees.Collect: number, payment, allocation oldest first.
    const number = await nextReceiptNumber(c, paidOn)
    const paymentId = uuid()
    const t = now(), inst = institutionId(c)
    const stmts: D1PreparedStatement[] = [...number.stmts]
    stmts.push(c.db.prepare(`INSERT INTO payments (id, institution_id, campus_id, student_id, receipt_no, receipt_seq, receipt_fy,
        amount_paise, allocated_paise, mode, paid_on, reference_no, status, collected_by, remarks, created_at)
        VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, 0, 'online', ?, ?, 'success', ?, ?, ?)`)
      .bind(paymentId, inst, stu.campus_id, student, number.text, number.seq, number.fy, amount, paidOn, ref, c.id.userId, SIM_REMARKS, t))

    // fees.Outstanding
    const dues = await c.db.prepare(`SELECT id, invoice_no, COALESCE(net_paise, 0) - paid_paise AS balance FROM invoices
        WHERE student_id = ? AND status IN ('unpaid','partial','overdue') AND COALESCE(net_paise, 0) > paid_paise
        ORDER BY COALESCE(due_on, issued_on), invoice_no`).bind(student).all<{ id: string; invoice_no: string; balance: number }>()
    let list = dues.results
    if (invoiceIds.length > 0) {
      list = list.filter((d) => invoiceIds.includes(d.id))
      if (list.length === 0) throw notFound('invoice not found')
    }
    let remaining = amount
    const touched: string[] = []
    for (const d of list) {
      if (remaining <= 0) break
      let a = Number(d.balance)
      if (a > remaining) a = remaining
      if (a <= 0) continue
      stmts.push(c.db.prepare(`INSERT INTO payment_allocations (id, institution_id, payment_id, invoice_id, amount_paise, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(uuid(), inst, paymentId, d.id, a, t))
      touched.push(d.id)
      remaining -= a
    }
    // Triggers: payment_allocations_sync (sync_invoice_paid, with invoices_touch)
    // and payment_allocations_sync_payment (sync_payment_allocated).
    for (const inv of touched) {
      stmts.push(fillLineAllocations(c, inv))
      stmts.push(c.db.prepare(`UPDATE invoices SET paid_paise = COALESCE((SELECT sum(amount_paise) FROM payment_allocations WHERE invoice_id = ?1), 0),
          updated_at = ?2 WHERE id = ?1`).bind(inv, t))
      stmts.push(c.db.prepare(`UPDATE invoices SET status = CASE
          WHEN status = 'cancelled' THEN 'cancelled'
          WHEN paid_paise >= COALESCE(net_paise, 0) AND COALESCE(net_paise, 0) > 0 THEN 'paid'
          WHEN paid_paise > 0 THEN 'partial'
          WHEN due_on IS NOT NULL AND due_on < ?2 THEN 'overdue'
          ELSE 'unpaid' END WHERE id = ?1`).bind(inv, paidOn))
    }
    if (touched.length) {
      stmts.push(c.db.prepare(`UPDATE payments SET allocated_paise = COALESCE((SELECT sum(amount_paise) FROM payment_allocations WHERE payment_id = ?1), 0) WHERE id = ?1`)
        .bind(paymentId))
    }
    const amountText = '₹' + (amount / 100).toFixed(2)
    stmts.push(notifyStmt(c, c.id.userId, student, 'fee_receipt', amountText + ' paid',
      'Receipt ' + number.text + '. This was a test payment, no money was taken.', '/go/fee_receipts', 'receipt', paymentId))

    try {
      await c.db.batch(stmts)
    } catch (e) {
      // A concurrent receipt took this number: the guard failed and nothing was written. Try again.
      if (attempt < 3 && e instanceof Error && /constraint/i.test(e.message)) continue
      throw e
    }
    return ok({ receipt_no: number.text, amount_paise: amount, simulated: true })
  }
}

// ---------------------------------------------------------------------------
// GET /portal/notes (listDisciplineNotes)

async function listDisciplineNotes(c: Ctx): Promise<Response> {
  const scope = await resolveScope(c)
  const p = studentPredicate(scope, 'st')
  const sid = c.url.searchParams.get('student_id') || null
  const visible = can(c.id, 'welfare.discipline.write') ? '1' : 'dr.visible_to_student = 1'
  const rows = await c.db.prepare(`
    SELECT dr.id, dr.student_id, ${shortName('st')} AS student_name, substr(dr.occurred_on, 1, 10) AS occurred_on,
           dr.category, dr.is_positive, dr.description, dr.action_taken, dr.visible_to_student, dr.parent_notified,
           u.full_name AS recorded_by
      FROM discipline_records dr
      JOIN students st ON st.id = dr.student_id
      LEFT JOIN users u ON u.id = dr.recorded_by
     WHERE (? IS NULL OR dr.student_id = ?)
       AND ${visible}
       AND ${p.sql}
     ORDER BY dr.occurred_on DESC, dr.created_at DESC
     LIMIT 300`).bind(sid, sid, ...p.args).all<Record<string, unknown>>()
  return ok({
    items: rows.results.map((r) => {
      const o: Record<string, unknown> = {
        id: r.id, student_id: r.student_id, student_name: r.student_name, occurred_on: r.occurred_on,
        category: r.category, is_positive: bool(r.is_positive), description: r.description,
      }
      put(o, 'action_taken', r.action_taken)
      o.visible_to_student = bool(r.visible_to_student); o.parent_notified = bool(r.parent_notified)
      put(o, 'recorded_by', r.recorded_by)
      return o
    }),
  })
}

// ---------------------------------------------------------------------------
// GET /portal/results/card (renderFamilyReportCard)
// The same engine as the staff screen (routes/exams/card.ts), so the family
// sees exactly the card the school printed.

const NOT_YOUR_CARD = 'this is not a report card you can open'

async function renderFamilyReportCard(c: Ctx): Promise<Response> {
  const cardId = (c.url.searchParams.get('id') ?? '').trim()
  if (!isUUID(cardId)) throw badRequest('id must be a uuid')
  const scope = await resolveScope(c)
  if (scope.studentIds.length === 0) throw forbidden(NOT_YOUR_CARD)
  const tpl = await loadReportCardTemplate(c)
  const own = inList('rc.student_id', scope.studentIds)
  const allowed = await c.db.prepare(`SELECT 1 AS ok FROM report_cards rc WHERE rc.id = ? AND rc.is_published = 1 AND ${own.sql}`)
    .bind(cardId.toLowerCase(), ...own.args).first<{ ok: number }>()
  if (!allowed) throw forbidden(NOT_YOUR_CARD)
  const card = await gatherReportCard(c, cardId.toLowerCase())
  return ok({ html: fillReportCard(tpl.template_html, card), css: tpl.css ?? '' })
}

// ---------------------------------------------------------------------------
// GET /portal/admission (getPortalAdmission)

interface AdmissionDoc { doc_type: string; required: boolean; uploaded: boolean; verified: boolean }

function admissionSteps(enquiredOn: string, appliedOn: string | null, decidedOn: string | null, status: string, admitted: boolean,
  docs: AdmissionDoc[]): { steps: Record<string, unknown>[]; next: string } {
  const rank: Record<string, number> = {
    draft: 0, submitted: 1, under_review: 1, documents_pending: 1, test_scheduled: 2, interviewed: 2,
    offered: 3, waitlisted: 3, rejected: 3, withdrawn: 3, accepted: 4,
  }
  let reached = status !== '' ? (rank[status] ?? 0) : 0
  if (admitted) reached = 4
  const missing = docs.filter((d) => d.required && !d.uploaded).length
  const steps: { key: string; label: string; status: string; on: string; note: string }[] = [
    { key: 'enquiry', label: 'Enquiry received', status: '', on: enquiredOn, note: '' },
    { key: 'application', label: 'Application submitted', status: '', on: appliedOn ?? '', note: '' },
    { key: 'documents', label: 'Documents checked', status: '', on: '', note: '' },
    { key: 'decision', label: 'Decision', status: '', on: decidedOn ?? '', note: '' },
    { key: 'admitted', label: 'Admitted', status: '', on: '', note: '' },
  ]
  steps.forEach((st, i) => { st.status = i <= reached - 1 ? 'done' : i === reached ? 'current' : 'pending' })
  steps[0].status = 'done'
  let next = ''
  if (status === '' || status === 'draft') {
    steps[1].status = 'current'; next = 'Fill in the application form to continue.'
  } else if (status === 'rejected') {
    steps[3].status = 'done'; steps[3].note = 'A seat could not be offered this year.'; steps[4].status = 'pending'
  } else if (status === 'withdrawn') {
    steps[3].status = 'done'; steps[3].note = 'This application was withdrawn.'; steps[4].status = 'pending'
  } else if (status === 'waitlisted') {
    steps[3].status = 'current'; steps[3].note = 'On the waiting list. The school will be in touch if a seat opens.'
  } else if (status === 'offered') {
    steps[3].status = 'done'; steps[3].note = 'A seat has been offered.'; steps[4].status = 'current'
    next = 'A seat has been offered. Please contact the office to confirm admission.'
  } else if (missing > 0) {
    steps[2].status = 'current'; next = 'Some required documents are still to be submitted.'
  }
  if (admitted) next = ''
  return {
    steps: steps.map((st) => {
      const o: Record<string, unknown> = { key: st.key, label: st.label, status: st.status }
      putStr(o, 'on', st.on); putStr(o, 'note', st.note)
      return o
    }),
    next,
  }
}

async function getPortalAdmission(c: Ctx): Promise<Response> {
  const u = c.id.userId
  const rows = await c.db.prepare(`
    WITH me AS (SELECT id FROM guardians WHERE user_id = ?1),
    mine AS (
      SELECT e.id AS enquiry_id, e.created_at AS started_at, e.student_name, e.class_sought
        FROM enquiries e
       WHERE e.user_id = ?1 OR e.guardian_id IN (SELECT id FROM me)
    ),
    q AS (
      SELECT m.enquiry_id AS enquiry_id, m.student_name AS student_name, COALESCE(c.name, '') AS class_sought,
             substr(m.started_at, 1, 10) AS enquired_on, COALESCE(a.id, '') AS app_id, COALESCE(a.application_no, '') AS application_no,
             COALESCE(a.status, '') AS status, substr(a.created_at, 1, 10) AS applied_on, substr(a.decided_at, 1, 10) AS decided_on,
             (a.student_id IS NOT NULL) AS admitted, m.started_at AS started_at
        FROM mine m
        LEFT JOIN classes c ON c.id = m.class_sought
        LEFT JOIN applications a ON a.id = (SELECT ap.id FROM applications ap WHERE ap.enquiry_id = m.enquiry_id ORDER BY ap.created_at DESC LIMIT 1)
      UNION ALL
      SELECT '', trim(a.first_name || COALESCE(' ' || a.last_name, '')), COALESCE(c.name, ''),
             substr(a.created_at, 1, 10), a.id, COALESCE(a.application_no, ''), a.status,
             substr(a.created_at, 1, 10), substr(a.decided_at, 1, 10), (a.student_id IS NOT NULL), a.created_at
        FROM applications a
        LEFT JOIN classes c ON c.id = a.class_sought
       WHERE a.guardian_id IN (SELECT id FROM me)
         AND (a.enquiry_id IS NULL OR a.enquiry_id NOT IN (SELECT enquiry_id FROM mine))
    )
    SELECT * FROM q ORDER BY started_at DESC`).bind(u).all<{
      enquiry_id: string; student_name: string; class_sought: string; enquired_on: string; app_id: string; application_no: string
      status: string; applied_on: string | null; decided_on: string | null; admitted: number
    }>()

  const today = todayIST()
  const form = await c.db.prepare(`
    SELECT f.slug FROM admission_forms f
     WHERE f.is_open = 1
       AND (f.opens_on IS NULL OR f.opens_on <= ?1)
       AND (f.closes_on IS NULL OR f.closes_on >= ?1)
       AND EXISTS (SELECT 1 FROM admission_form_versions v WHERE v.form_id = f.id AND v.status = 'published')
     ORDER BY f.updated_at DESC LIMIT 1`).bind(today).first<{ slug: string }>()
  const base = typeof c.env.BASE_URL === 'string' && c.env.BASE_URL ? c.env.BASE_URL : c.url.origin
  const applyURL = form ? base.replace(/\/$/, '') + '/admissions/apply/' + form.slug : ''

  const out: Record<string, unknown>[] = []
  for (const r of rows.results) {
    let docs: AdmissionDoc[] = []
    if (r.app_id !== '') {
      const d = await c.db.prepare(`
        SELECT doc_type, is_required, file_id IS NOT NULL AS uploaded, verified_at IS NOT NULL AS verified
          FROM application_documents WHERE application_id = ?
         ORDER BY is_required DESC, doc_type`).bind(r.app_id)
        .all<{ doc_type: string; is_required: number; uploaded: number; verified: number }>()
      docs = d.results.map((x) => ({ doc_type: x.doc_type, required: bool(x.is_required), uploaded: bool(x.uploaded), verified: bool(x.verified) }))
    }
    const status = r.status ?? ''
    const { steps, next } = admissionSteps(r.enquired_on ?? '', r.applied_on, r.decided_on, status, bool(r.admitted), docs)
    const o: Record<string, unknown> = { enquiry_id: r.enquiry_id ?? '' }
    putStr(o, 'application_id', r.app_id)
    o.student_name = r.student_name
    putStr(o, 'class_sought', r.class_sought)
    o.enquired_on = r.enquired_on ?? ''
    putStr(o, 'application_no', r.application_no)
    o.status = status
    putStr(o, 'next_action', next)
    putStr(o, 'apply_url', status === '' || status === 'draft' ? applyURL : '')
    o.steps = steps
    o.documents = docs
    out.push(o)
  }
  return ok({ items: out })
}

// ---------------------------------------------------------------------------
// GET /portal/child-profile (the parent home's child card and Academics)

/* One child as the parent home draws them (owner, 2026-11-26): photo, name,
   class and section, the date they joined, every academic year they have
   been enrolled in (the year picker), the subjects of the chosen year's class
   with each subject's teacher, photo and periods a week, and whether the
   child is in any extra-curricular activity (the ECA menu entry shows only
   then). `academic_year_id` picks the year; none means the current one, else
   the latest enrolment. */
async function getChildProfile(c: Ctx): Promise<Response> {
  const sid = await whichChild(c, c.url.searchParams.get('student_id'))
  const st = await c.db.prepare(`SELECT st.id, ${fullName('st')} AS full_name, st.admission_no, st.admission_date, st.photo_file_id,
           st.date_of_birth, st.blood_group, st.apaar_id,
           EXISTS (SELECT 1 FROM transport_allocations ta WHERE ta.student_id = st.id
             AND ta.valid_from <= date('now') AND (ta.valid_to IS NULL OR ta.valid_to >= date('now'))) AS has_transport
      FROM students st WHERE st.id = ?`).bind(sid)
    .first<{ id: string; full_name: string; admission_no: string; admission_date: string | null; photo_file_id: string | null
      date_of_birth: string | null; blood_group: string | null; apaar_id: string | null; has_transport: number }>()
  if (!st) throw notFound()
  const years = (await c.db.prepare(`
    SELECT ay.id AS academic_year_id, ay.name AS academic_year, ay.is_current, en.class_id, en.section_id,
           cl.name AS class_name, sec.name AS section_name, en.roll_no, en.enrolled_on
      FROM enrollments en
      JOIN academic_years ay ON ay.id = en.academic_year_id
      LEFT JOIN classes cl ON cl.id = en.class_id
      LEFT JOIN sections sec ON sec.id = en.section_id
     WHERE en.student_id = ?
     ORDER BY ay.starts_on DESC, en.enrolled_on DESC`).bind(sid)
    .all<{ academic_year_id: string; academic_year: string; is_current: number; class_id: string; section_id: string
      class_name: string | null; section_name: string | null; roll_no: number | null; enrolled_on: string }>()).results
  const seen = new Set<string>()
  const uniq = years.filter((y) => (seen.has(y.academic_year_id) ? false : (seen.add(y.academic_year_id), true)))
  const asked = c.url.searchParams.get('academic_year_id') ?? ''
  const pick = uniq.find((y) => y.academic_year_id === asked) ?? uniq.find((y) => !!y.is_current) ?? uniq[0]
  let subjects: Record<string, unknown>[] = []
  if (pick) {
    const rows = await c.db.prepare(`
      SELECT cs.id AS class_subject_id, sub.name AS subject, cs.periods_per_week AS planned,
             (SELECT count(*) FROM timetable_entries te WHERE te.section_id = ?2 AND te.academic_year_id = ?3 AND te.class_subject_id = cs.id) AS timetabled,
             COALESCE(
               (SELECT sst.teacher_user_id FROM section_subject_teachers sst WHERE sst.section_id = ?2 AND sst.class_subject_id = cs.id LIMIT 1),
               (SELECT te.teacher_user_id FROM timetable_entries te WHERE te.section_id = ?2 AND te.academic_year_id = ?3 AND te.class_subject_id = cs.id
                  AND te.teacher_user_id IS NOT NULL GROUP BY te.teacher_user_id ORDER BY count(*) DESC LIMIT 1)) AS teacher_user_id
        FROM class_subjects cs JOIN subjects sub ON sub.id = cs.subject_id
       WHERE cs.class_id = ?1
       ORDER BY sub.name`).bind(pick.class_id, pick.section_id, pick.academic_year_id)
      .all<{ class_subject_id: string; subject: string; planned: number; timetabled: number; teacher_user_id: string | null }>()
    const ids = [...new Set(rows.results.map((r) => r.teacher_user_id).filter((x): x is string => !!x))]
    const people = new Map<string, { full_name: string; photo: string | null }>()
    if (ids.length) {
      const q = inList('u.id', ids)
      const ps = await c.db.prepare(`SELECT u.id, u.full_name,
          (SELECT e.photo_file_id FROM employees e WHERE e.user_id = u.id AND e.photo_file_id IS NOT NULL LIMIT 1) AS photo
          FROM users u WHERE ${q.sql}`).bind(...q.args).all<{ id: string; full_name: string; photo: string | null }>()
      for (const p of ps.results) people.set(p.id, { full_name: p.full_name, photo: p.photo })
    }
    subjects = rows.results.map((r) => {
      const o: Record<string, unknown> = { class_subject_id: r.class_subject_id, subject: r.subject,
        periods_per_week: Number(r.timetabled) || Number(r.planned) || 0 }
      const t = r.teacher_user_id ? people.get(r.teacher_user_id) : undefined
      if (t) { o.teacher = t.full_name; put(o, 'teacher_photo', t.photo) }
      return o
    })
  }
  const eca = await c.db.prepare(`SELECT a.id, a.name, a.category, a.schedule, a.venue
      FROM student_activities sa JOIN activities a ON a.id = sa.activity_id
     WHERE sa.student_id = ? AND sa.status = 'enrolled' ORDER BY a.name`).bind(sid)
    .all<{ id: string; name: string; category: string | null; schedule: string | null; venue: string | null }>()
  const o: Record<string, unknown> = { student_id: st.id, full_name: st.full_name, admission_no: st.admission_no }
  put(o, 'admission_date', st.admission_date); put(o, 'photo_file_id', st.photo_file_id)
  /* The parent profile's child card (owner, 2026-11-28). Transport is only a
     yes/no: an allocation in force today. */
  put(o, 'date_of_birth', st.date_of_birth); put(o, 'blood_group', st.blood_group); put(o, 'apaar_id', st.apaar_id)
  o.has_transport = bool(st.has_transport)
  o.years = uniq.map((y) => ({ academic_year_id: y.academic_year_id, academic_year: y.academic_year, is_current: bool(y.is_current) }))
  if (pick) {
    o.academic_year_id = pick.academic_year_id; o.academic_year = pick.academic_year
    put(o, 'class_name', pick.class_name); put(o, 'section_name', pick.section_name)
    put(o, 'roll_no', pick.roll_no === null ? null : Number(pick.roll_no))
  }
  o.subjects = subjects
  o.eca = eca.results
  return ok(o)
}

// ---------------------------------------------------------------------------

export function registerPortalFamily(r: Router): void {
  r.get('/portal/students', GROUP, listMyStudents)
  r.get('/portal/students/everywhere', GROUP, listMyChildrenEverywhere)
  r.get('/portal/family-details', GROUP, getFamilyDetails)
  r.put('/portal/family-details', GROUP, updateFamilyDetails)
  r.get('/portal/summary', GROUP, getPortalSummary)
  r.get('/portal/child-profile', GROUP, getChildProfile)
  r.get('/portal/attendance', GROUP, listPortalAttendance)
  r.get('/portal/fees', GROUP, getFamilyFees)
  r.get('/portal/notes', GROUP, listDisciplineNotes)
  r.get('/portal/results', GROUP, getFamilyResults)
  r.get('/portal/results/card', GROUP, renderFamilyReportCard)
  r.post('/portal/fees/pay', GROUP, portalSimulatedPay)
  r.get('/portal/admission', GROUP, getPortalAdmission)
}
