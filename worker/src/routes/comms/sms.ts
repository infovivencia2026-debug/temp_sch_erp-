/* SMS (communication.sms): one screen for every approved SMS template.

   GET  /comms/sms/setup     templates, the roster (no phone numbers leave the
                             server: only which relations have one), today's
                             absentees, fee dues, staff, the test-mode numbers
   POST /comms/sms/send      the screen names people and values; the server
                             finds the numbers, renders the DLT wording and
                             queues one SMS per number (test mode holds the rest)
   GET  /comms/sms/sent      every SMS send, from any screen, grouped
   GET  /comms/sms/sent/{job} the people in one send
   GET  /comms/sms/balance   the MSG91 wallet, read live

   Owner, 2026-12-12: "all SMS templates at one place", choose by search,
   whole school / class / section / individual, absentees and fees here too,
   see and edit each child's amount. */
import type { Router } from '../../router'
import type { Ctx } from '../../router'
import { Messenger, MessagingError, openSecretEnv, scopeOf } from '../../services/messaging'
import { normalisePhone } from '../admin/msg_guard'
import { badRequest, readJSON, uuid } from '../../http'
import type { SmsBalance, SmsDue, SmsJob, SmsJobRow, SmsSendBody, SmsSendResult, SmsSetup, SmsStaff, SmsStudent, SmsTemplate } from '@shared/api/feature_sms'

const RATE_RS = 0.25 // shown as "about"; the real price is on the MSG91 account
const MAX_TARGETS = 3000
const MAX_VAR = 30 // DLT: a variable holds at most 30 characters

const todayIST = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)

/* Names for the template codes a school's DLT list uses; an unknown code
   shows as itself under "Other". */
const NAMES: Record<string, [string, string]> = {
  'attendance.absent': ['Absent today', 'Attendance'],
  'fees.overdue': ['Fee reminder', 'Fees'], 'fees.payment_confirmed': ['Fee payment confirmed', 'Fees'], 'fees.receipt': ['Fee receipt', 'Fees'],
  'holiday.single': ['Holiday – one day', 'Holidays and closures'], 'holiday.range': ['Holiday – several days', 'Holidays and closures'],
  'school.closure': ['School closed', 'Holidays and closures'], 'school.closure_reopen': ['School closed, reopens on', 'Holidays and closures'],
  'transport.buses_off': ['Buses not running', 'Holidays and closures'],
  'ptm.notice': ['PTM notice', 'School'], 'student.birthday': ['Birthday wish', 'School'],
  'admissions.enquiry_link': ['Thank you for your interest', 'Admissions'], 'admissions.application_received': ['Enquiry received, with code', 'Admissions'], 'admissions.accepted': ['Admission accepted', 'Admissions'],
  'attendance.present': ['Present today', 'Attendance'],
  'fees.due_detailed': ['Fee reminder (long)', 'Fees'], 'fees.due_instalment': ['Fee due – instalment', 'Fees'], 'fees.balance_due': ['Balance fee due', 'Fees'],
  'fees.payment_confirmed_short': ['Fee received (short)', 'Fees'],
  'school.reopen_half_day': ['School reopens – half day', 'Holidays and closures'], 'transport.no_bus_reason': ['No bus – any reason', 'Holidays and closures'],
  'ptm.latest': ['PTM – half day, grades', 'School'], 'ptm.half_day': ['PTM – half day', 'School'], 'ptm.schedule': ['PTM – roll number slots', 'School'],
  'ptm.half_day_sa1': ['PTM SA-1, 22 Nov 2025 (fixed text)', 'School'], 'school.sports_meet_invite': ['Sports meet closing (fixed text)', 'School'],
  'school.colour_dress': ['Colour dress tomorrow', 'School'], 'school.uniform_measurements': ['Uniform measurements', 'School'],
  'school.uniform_measurements_buy': ['Uniform measurements – buy new', 'School'], 'school.check_mcb_app': ['Check the MCB app', 'School'],
  'exams.marks': ['Marks', 'Exams'], 'exams.marks_percent': ['Marks with percentage', 'Exams'],
  'staff.birthday': ['Staff birthday', 'Staff'],
  'parent.logins_new': ['App login details (MCB app)', 'Other'], 'parent.logins_old': ['App login details – old (MCB app)', 'Other'],
}
const GROUP_ORDER = ['Attendance', 'Fees', 'Holidays and closures', 'School', 'Exams', 'Admissions', 'Staff', 'Other']

async function templates(c: Ctx): Promise<SmsTemplate[]> {
  const rows = (await c.db.prepare(`SELECT code, body FROM message_templates WHERE channel = 'sms' AND COALESCE(is_active, 1) = 1
      AND COALESCE(dlt_template_id, '') <> '' ORDER BY code`).all<{ code: string; body: string }>()).results
  return rows.map((r) => ({ code: r.code, name: NAMES[r.code]?.[0] ?? r.code, group: NAMES[r.code]?.[1] ?? 'Other', body: r.body }))
    .sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.name.localeCompare(b.name))
}

/** Children enrolled now, with their guardians' relations that have a number (main contact first). */
async function roster(c: Ctx): Promise<SmsStudent[]> {
  const kids = (await c.db.prepare(`SELECT st.id, trim(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS name,
        cl.name AS cls, COALESCE(se.name, '') AS section, COALESCE(st.gender, '') AS gender,
        EXISTS (SELECT 1 FROM transport_allocations ta WHERE ta.student_id = st.id AND (ta.valid_to IS NULL OR ta.valid_to >= ?1)) AS bus
      FROM enrollments en JOIN students st ON st.id = en.student_id JOIN classes cl ON cl.id = en.class_id LEFT JOIN sections se ON se.id = en.section_id
     WHERE en.status = 'active' GROUP BY st.id ORDER BY cl.name, se.name, name`).bind(todayIST())
    .all<{ id: string; name: string; cls: string; section: string; gender: string; bus: number }>()).results
  const gs = (await c.db.prepare(`SELECT sg.student_id AS id, lower(COALESCE(g.relation, 'guardian')) AS r, sg.is_primary AS p
      FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
     WHERE NOT COALESCE(sg.portal_blocked, 0) AND COALESCE(g.phone, '') <> '' ORDER BY sg.is_primary DESC`).all<{ id: string; r: string; p: number }>()).results
  const by = new Map<string, string[]>()
  for (const g of gs) { const l = by.get(g.id) ?? []; if (!l.includes(g.r)) l.push(g.r); by.set(g.id, l) }
  return kids.map((k) => ({ ...k, bus: !!k.bus, contacts: by.get(k.id) ?? [] }))
}

async function dues(c: Ctx): Promise<SmsDue[]> {
  return (await c.db.prepare(`SELECT i.student_id, CAST(SUM(i.net_paise - i.paid_paise) / 100 AS INTEGER) AS amount, substr(MIN(i.due_on), 1, 10) AS due_on,
        COUNT(*) AS bills, COALESCE((SELECT group_concat(DISTINCT fh.name) FROM invoice_lines il JOIN fee_heads fh ON fh.id = il.fee_head_id
          JOIN invoices i2 ON i2.id = il.invoice_id WHERE i2.student_id = i.student_id AND i2.net_paise > i2.paid_paise), '') AS fee_name
      FROM invoices i WHERE i.net_paise > i.paid_paise AND substr(i.due_on, 1, 10) < ?1 AND i.status NOT IN ('void', 'cancelled', 'paid')
     GROUP BY i.student_id`).bind(todayIST()).all<SmsDue>()).results
}

async function guardianPhones(c: Ctx, ids: string[]): Promise<Map<string, { r: string; p: number; phone: string }[]>> {
  const out = new Map<string, { r: string; p: number; phone: string }[]>()
  for (let i = 0; i < ids.length; i += 400) {
    const rows = (await c.db.prepare(`SELECT sg.student_id AS id, lower(COALESCE(g.relation, 'guardian')) AS r, sg.is_primary AS p, g.phone
        FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
       WHERE sg.student_id IN (SELECT value FROM json_each(?)) AND NOT COALESCE(sg.portal_blocked, 0) AND COALESCE(g.phone, '') <> ''
       ORDER BY sg.is_primary DESC`).bind(JSON.stringify(ids.slice(i, i + 400))).all<{ id: string; r: string; p: number; phone: string }>()).results
    for (const r of rows) { const l = out.get(r.id) ?? []; l.push(r); out.set(r.id, l) }
  }
  return out
}

async function testNumbers(c: Ctx): Promise<string[]> {
  const p = await c.db.prepare(`SELECT mode, unguarded_channels FROM messaging_recipient_policy`).first<{ mode: string; unguarded_channels: string | null }>()
  if (!p || p.mode === 'everyone' || (p.unguarded_channels ?? '').includes('"sms"')) return []
  return (await c.db.prepare(`SELECT normalised FROM messaging_allowed_recipients WHERE kind = 'phone'`).all<{ normalised: string }>()).results
    .map((r) => r.normalised.replace(/^91(?=\d{10}$)/, ''))
}

const AUTO_STUDENT = new Set(['student_name', 'student', 'class_name', 'class', 'school_name'])

export function registerSms(r: Router): void {
  r.typed('GET /comms/sms/setup', 'comms.sms.read', async (c): Promise<SmsSetup> => {
    const day = todayIST()
    const [tpl, students, absent, due, staff, school, sms, test] = await Promise.all([
      templates(c), roster(c),
      c.db.prepare(`SELECT DISTINCT student_id FROM student_attendance WHERE substr(on_date, 1, 10) = ? AND status = 'absent'`).bind(day).all<{ student_id: string }>(),
      dues(c),
      c.db.prepare(`SELECT e.id, trim(COALESCE(e.first_name,'') || ' ' || COALESCE(e.last_name,'')) AS name, COALESCE(d.name, 'Other staff') AS grp,
          COALESCE(e.phone, '') <> '' AS has_phone FROM employees e LEFT JOIN departments d ON d.id = e.department_id
         WHERE e.status = 'active' ORDER BY grp, name`).all<{ id: string; name: string; grp: string; has_phone: number }>(),
      c.db.prepare(`SELECT name FROM institutions LIMIT 1`).first<{ name: string }>().catch(() => null),
      c.db.prepare(`SELECT enabled FROM integrations WHERE kind = 'messaging' AND provider = 'sms' AND institution_id IS NOT NULL`).first<{ enabled: number }>(),
      testNumbers(c),
    ])
    return {
      templates: tpl, students, absent_today: absent.results.map((x) => x.student_id), dues: due,
      staff: staff.results.map((s): SmsStaff => ({ id: s.id, name: s.name, group: s.grp, has_phone: !!s.has_phone })),
      today: day, school_name: school?.name ?? '', sms_on: !!sms?.enabled, test_numbers: test, rate_rs: RATE_RS,
    }
  })

  r.typed('POST /comms/sms/send', 'comms.sms.write', async (c): Promise<SmsSendResult> => {
    const b = await readJSON<SmsSendBody>(c.req)
    const code = String(b.template_code ?? '')
    const tpl = (await templates(c)).find((t) => t.code === code)
    if (!tpl) throw badRequest('pick one of the approved SMS messages')
    const targets = Array.isArray(b.targets) ? b.targets.slice(0, MAX_TARGETS + 1) : []
    if (!targets.length) throw badRequest('choose who gets it')
    if (targets.length > MAX_TARGETS) throw badRequest(`at most ${MAX_TARGETS} people in one send`)
    const contacts = new Set((Array.isArray(b.contacts) ? b.contacts : ['main']).map(String))
    const clean = (v: Record<string, unknown> | undefined) => {
      const o: Record<string, string> = {}
      for (const [k, v2] of Object.entries(v ?? {})) {
        const s = String(v2 ?? '').trim()
        if (s.length > MAX_VAR) throw badRequest(`"${k}" is longer than ${MAX_VAR} letters, which the approved SMS does not allow`)
        o[k] = s
      }
      return o
    }
    const shared = clean(b.vars)
    const school = (await c.db.prepare(`SELECT name FROM institutions LIMIT 1`).first<{ name: string }>().catch(() => null))?.name ?? ''

    const sids = [...new Set(targets.map((t) => t.student_id).filter((x): x is string => !!x))]
    const kids = new Map<string, { name: string; cls: string }>()
    for (let i = 0; i < sids.length; i += 400) {
      const rows = (await c.db.prepare(`SELECT st.id, trim(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) AS name,
          COALESCE((SELECT cl.name || COALESCE('-' || se.name, '') FROM enrollments en JOIN classes cl ON cl.id = en.class_id LEFT JOIN sections se ON se.id = en.section_id
            WHERE en.student_id = st.id AND en.status = 'active' ORDER BY en.enrolled_on DESC LIMIT 1), '') AS cls
          FROM students st WHERE st.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(sids.slice(i, i + 400))).all<{ id: string; name: string; cls: string }>()).results
      for (const k of rows) kids.set(k.id, k)
    }
    const phones = await guardianPhones(c, sids)
    const staffIds = [...new Set(targets.map((t) => t.staff_id).filter((x): x is string => !!x))]
    const staff = new Map<string, { name: string; phone: string }>()
    if (staffIds.length) for (const e of (await c.db.prepare(`SELECT id, trim(COALESCE(first_name,'') || ' ' || COALESCE(last_name,'')) AS name, COALESCE(phone, '') AS phone
        FROM employees WHERE id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(staffIds)).all<{ id: string; name: string; phone: string }>()).results) staff.set(e.id, e)

    const job = uuid()
    const ms = new Messenger(scopeOf(c))
    const test = new Set((await testNumbers(c)).map((n) => n.slice(-10)))
    const res: SmsSendResult = { job, queued: 0, held: 0, no_number: 0, duplicates: 0 }
    const seen = new Set<string>()
    for (const t of targets) {
      const own = clean(t.vars)
      let nums: string[] = []
      let vars: Record<string, string> = { school_name: school, ...shared }
      let sid: string | null = null
      if (t.student_id) {
        const k = kids.get(t.student_id); if (!k) { res.no_number++; continue }
        sid = t.student_id
        vars = { ...vars, student_name: k.name, student: k.name, class_name: k.cls, class: k.cls }
        const g = phones.get(t.student_id) ?? []
        if (contacts.has('main') && g[0]) nums.push(g[0].phone)
        if (contacts.has('father')) nums.push(...g.filter((x) => x.r === 'father').map((x) => x.phone))
        if (contacts.has('mother')) nums.push(...g.filter((x) => x.r === 'mother').map((x) => x.phone))
      } else if (t.staff_id) {
        const e = staff.get(t.staff_id); if (e?.phone) nums.push(e.phone)
      } else if (t.phone) nums.push(t.phone)
      vars = { ...vars, ...own }
      for (const k of Object.keys(vars)) if (AUTO_STUDENT.has(k) && !t.student_id && own[k] === undefined && k !== 'school_name') delete vars[k]
      nums = [...new Set(nums.map((n) => normalisePhone(n)).filter(Boolean).map((n) => n.slice(-10)))]
      if (!nums.length) { res.no_number++; continue }
      for (const n of nums) {
        if (seen.has(n + '|' + (sid ?? ''))) continue
        seen.add(n + '|' + (sid ?? ''))
        if (test.size && !test.has(n)) { res.held++; continue }
        try {
          const q = await ms.queue({ channel: 'sms', template_code: code, vars, recipient: n, student_id: sid, source_kind: 'sms_screen', source_id: job,
            occurrence_key: `${job}:${n}:${sid ?? ''}`, idempotency_key: `sms:${job}:${n}:${sid ?? ''}`, exact_channel: true })
          if (q.duplicate) res.duplicates++; else res.queued++
        } catch (e) {
          if (e instanceof MessagingError) throw badRequest(e.message)
          throw e
        }
      }
    }
    if (res.queued) await ms.kick()
    return res
  })

  r.typed('GET /comms/sms/sent', 'comms.sms.read', async (c): Promise<{ items: SmsJob[] }> => {
    const rows = (await c.db.prepare(`SELECT COALESCE(source_id, id) AS job, MIN(queued_at) AS at, template_code, COALESCE(source_kind, '') AS src,
        COUNT(*) AS people, SUM(status IN ('sent', 'delivered', 'read')) AS sent, SUM(status = 'failed') AS failed,
        SUM(status IN ('queued', 'sending')) AS waiting, COALESCE(SUM(cost_paise), 0) AS cost
        FROM message_log WHERE channel = 'sms' GROUP BY COALESCE(source_id, id), template_code ORDER BY at DESC LIMIT 200`)
      .all<{ job: string; at: string; template_code: string | null; src: string; people: number; sent: number; failed: number; waiting: number; cost: number }>()).results
    const FROM: Record<string, string> = { sms_screen: 'SMS screen', absence_alert: 'Attendance', absence_test: 'Attendance (test)', fee_reminder: 'Fees', admissions: 'Admissions' }
    return { items: rows.map((x) => ({ job: x.job, at: x.at, template_code: x.template_code ?? '', name: NAMES[x.template_code ?? '']?.[0] ?? (x.template_code || 'Message'),
      from: FROM[x.src] ?? (x.src ? x.src.replace(/_/g, ' ') : 'Other'), people: x.people, sent: x.sent, failed: x.failed, waiting: x.waiting, cost_rs: x.cost / 100 })) }
  })

  r.typed('GET /comms/sms/sent/{job}', 'comms.sms.read', async (c): Promise<{ items: SmsJobRow[] }> => {
    const job = c.params.job
    const rows = (await c.db.prepare(`SELECT ml.recipient, ml.status, ml.error, ml.body,
        COALESCE((SELECT trim(COALESCE(st.first_name,'') || ' ' || COALESCE(st.last_name,'')) FROM students st WHERE st.id = ml.student_id), '') AS name
        FROM message_log ml WHERE ml.channel = 'sms' AND (ml.source_id = ?1 OR ml.id = ?1) ORDER BY ml.queued_at LIMIT 3000`).bind(job)
      .all<{ recipient: string; status: string; error: string | null; body: string | null; name: string }>()).results
    return { items: rows.map((x) => ({ to: x.recipient, name: x.name, text: x.body ?? '', status: x.status, error: x.error })) }
  })

  r.typed('GET /comms/sms/balance', 'comms.sms.read', async (c): Promise<SmsBalance> => {
    const row = await c.db.prepare(`SELECT config, credentials FROM integrations WHERE kind = 'messaging' AND provider = 'sms' AND institution_id IS NOT NULL`)
      .first<{ config: string | null; credentials: ArrayBuffer | null }>()
    if (!row) return { balance_rs: null, error: 'SMS is not set up: Message Channels', rate_rs: RATE_RS }
    if (!/msg91/i.test(row.config ?? '')) return { balance_rs: null, error: 'The balance can be read only for MSG91', rate_rs: RATE_RS }
    try {
      const key = await openSecretEnv(c.env, row.credentials)
      const r2 = await fetch(`https://control.msg91.com/api/balance.php?authkey=${encodeURIComponent(key)}&type=4`)
      const t = (await r2.text()).trim()
      const n = Number(t)
      if (!r2.ok || !Number.isFinite(n)) return { balance_rs: null, error: 'MSG91 did not give a balance', rate_rs: RATE_RS }
      // balance.php reports old route credits, not the rupee wallet; 0 here does not mean the wallet is empty.
      if (n <= 0) return { balance_rs: null, error: 'See the wallet in MSG91 (press Add money in MSG91)', rate_rs: RATE_RS }
      return { balance_rs: n, error: null, rate_rs: RATE_RS }
    } catch {
      return { balance_rs: null, error: 'Could not reach MSG91', rate_rs: RATE_RS }
    }
  })
}
