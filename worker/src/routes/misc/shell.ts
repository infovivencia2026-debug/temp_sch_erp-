import type { Router, Ctx } from '../../router'
import type { Env } from '../../env'
import { academicYears, refLists, workingYearFor, yearExists } from '../../services/refcache'
import type { CatalogResponse, WorkingYearResponse } from '@shared/api'
import { badRequest, bool, isUUID, now, ok, readJSON } from '../../http'
import { can } from '../../identity'
import { memoFor } from '../../idcache'
import { institutionId, parseJSON, resolveScope, type Scope } from '../admin/common'
import { catalogFeatureAllowed, featureOverrides } from '../seller/features'
import { CATALOG_ROLES, IMPLEMENTED_FEATURES, allCatalogFeatureKeys, catalogLookup, type CatalogFeature } from '../admin/static_data'

/* Port of the loose shell routes: getRefData (academics.go), working_year.go,
   daterange.go, catalog.go (+ catalog_evidence.go, admissions_stages.go,
   gate.go/entitlement) and storeCatalogue (collections.go). */

// --- ref-data ----------------------------------------------------------------

async function refData(c: Ctx): Promise<Response> {
  // Cached per school until any of these tables changes (services/refcache.ts).
  const [allYears, lists] = await Promise.all([academicYears(c.db), refLists(c.db)])
  const years = { results: [...allYears].sort((a, b) => (a.starts_on < b.starts_on ? 1 : a.starts_on > b.starts_on ? -1 : 0)) as unknown as Record<string, unknown>[] }
  const classes = { results: lists.classes }, sections = { results: lists.sections }, subjects = { results: lists.subjects }
  return ok({
    academic_years: years.results.map((y) => ({ id: y.id, name: y.name, starts_on: y.starts_on, ends_on: y.ends_on, is_current: bool(y.is_current) })),
    classes: classes.results.map((k) => ({ id: k.id, name: k.name, level: k.level, stream: k.stream ?? undefined })),
    sections: sections.results.map((s) => ({ id: s.id, class_id: s.class_id, class_name: s.class_name, academic_year_id: s.academic_year_id,
      name: s.name, capacity: s.capacity, room: s.room ?? undefined, enrolled: 0 })),
    subjects: subjects.results.map((s) => ({ id: s.id, name: s.name, code: s.code, is_scholastic: bool(s.is_scholastic) })),
  })
}

// --- the working year ----------------------------------------------------------

export const ERR_UNKNOWN_YEAR = 'academic_year_id names no academic year of this school'

/** workingYearIn: the year named, else the person's chosen one, else the current/latest. */
export async function workingYear(c: Ctx, explicit = ''): Promise<string | null> {
  explicit = explicit.trim() || (c.url.searchParams.get('academic_year_id') ?? '').trim()
  if (explicit !== '') {
    if (!isUUID(explicit)) throw badRequest(ERR_UNKNOWN_YEAR)
    const y = ((await yearExists(c.db, explicit)) ? { id: explicit } : null)
    if (!y) throw badRequest(ERR_UNKNOWN_YEAR)
    return y.id
  }
  // Cached per school until classes/years change (services/refcache.ts).
  const latest = await workingYearFor(c.db, c.id.userId).then((id) => (id ? { id } : null))
  return latest?.id ?? null
}

async function getWorkingYear(c: Ctx): Promise<Response> {
  return ok(await workingYearBody(c))
}

/** The body of GET /working-year (also part of GET /bootstrap). */
export async function workingYearBody(c: Ctx): Promise<WorkingYearResponse> {
  const out: WorkingYearResponse = { academic_year_id: null, chosen: false, years: [] }
  if (!c.id.institution) return out
  const [rows, chosen] = await Promise.all([
    c.db.prepare(`SELECT id, name, starts_on, ends_on, is_current, (is_current OR ends_on >= date('now')) AS open
      FROM academic_years ORDER BY starts_on DESC`).all<{ id: string; name: string; starts_on: string; ends_on: string; is_current: number; open: number }>(),
    c.db.prepare(`SELECT y.id FROM user_working_years w JOIN academic_years y ON y.id = w.academic_year_id WHERE w.user_id = ?`)
      .bind(c.id.userId).first<{ id: string }>(),
  ])
  out.years = rows.results.map((y) => ({ id: y.id, name: y.name, starts_on: y.starts_on, ends_on: y.ends_on, is_current: !!y.is_current, open: !!y.open }))
  if (chosen) { out.academic_year_id = chosen.id; out.chosen = true; return out }
  const y = await workingYear(c)
  if (y) out.academic_year_id = y
  return out
}

// --- date ranges ---------------------------------------------------------------

const RANGE_PRESETS = [
  { value: 'today', label: 'Today', group: 'Recent' },
  { value: 'yesterday', label: 'Yesterday', group: 'Recent' },
  { value: 'last_7', label: 'Last 7 days', group: 'Recent' },
  { value: 'last_30', label: 'Last 30 days', group: 'Recent' },
  { value: 'this_week', label: 'This week', group: 'Calendar' },
  { value: 'this_month', label: 'This month', group: 'Calendar' },
  { value: 'last_month', label: 'Last month', group: 'Calendar' },
  { value: 'this_quarter', label: 'This quarter', group: 'Calendar' },
  { value: 'this_term', label: 'This term', group: 'School' },
  { value: 'this_year', label: 'This academic year', group: 'School' },
  { value: 'last_year', label: 'Last academic year', group: 'School' },
  { value: 'fin_year', label: 'This financial year (Apr–Mar)', group: 'School' },
  { value: 'custom', label: 'Custom range…', group: 'Custom' },
]

export interface DateRange { from: string; to: string; label: string; period: string }

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const ymd = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`
const dmy = (d: Date) => `${d.getUTCDate()} ${MON[d.getUTCMonth()]} ${d.getUTCFullYear()}`
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000)
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d))

/** resolveRange in daterange.go, with every date resolved in Asia/Kolkata (dates are handled as UTC-midnight stand-ins). */
export function resolveRange(c: Ctx): DateRange {
  const ist = new Date(Date.now() + 5.5 * 3_600_000)
  const y = ist.getUTCFullYear(), m = ist.getUTCMonth(), d = ist.getUTCDate()
  const today = utc(y, m, d)
  const q = c.url.searchParams
  let period = q.get('period') ?? ''
  const f = q.get('from'), t = q.get('to')
  if (f && t && /^\d{4}-\d{2}-\d{2}$/.test(f) && /^\d{4}-\d{2}-\d{2}$/.test(t)) {
    let from = new Date(f + 'T00:00:00Z'), to = new Date(t + 'T00:00:00Z')
    if (!isNaN(from.getTime()) && !isNaN(to.getTime())) {
      if (to < from) [from, to] = [to, from]
      return { from: ymd(from), to: ymd(to), period: 'custom', label: dmy(from) + ' to ' + dmy(to) }
    }
  }
  const mk = (from: Date, to: Date, label: string, p: string): DateRange => ({ from: ymd(from), to: ymd(to), label, period: p })
  const ayStart = (yy: number, mm: number) => utc(mm < 5 ? yy - 1 : yy, 5, 1)
  const fyStart = (yy: number, mm: number) => utc(mm < 3 ? yy - 1 : yy, 3, 1)
  const yy2 = (dt: Date) => String(dt.getUTCFullYear() + 1).slice(2)
  if (period === '') period = 'this_month'
  switch (period) {
    case 'today': return mk(today, today, 'Today', period)
    case 'yesterday': { const v = addDays(today, -1); return mk(v, v, 'Yesterday', period) }
    case 'last_7': return mk(addDays(today, -6), today, 'Last 7 days', period)
    case 'last_30': return mk(addDays(today, -29), today, 'Last 30 days', period)
    case 'this_week': { const off = (today.getUTCDay() + 6) % 7; return mk(addDays(today, -off), today, 'This week', period) }
    case 'last_month': { const first = utc(y, m - 1, 1); return mk(first, utc(y, m, 0), 'Last month - ' + MONTHS[first.getUTCMonth()] + ' ' + first.getUTCFullYear(), period) }
    case 'this_quarter': { const qm = Math.floor(m / 3) * 3; return mk(utc(y, qm, 1), today, 'This quarter', period) }
    case 'this_term': return mk(ayStart(y, m), today, 'This term', period)
    case 'this_year': { const s = ayStart(y, m); return mk(s, today, 'This academic year - ' + s.getUTCFullYear() + '-' + yy2(s), period) }
    case 'last_year': { const s = utc(ayStart(y, m).getUTCFullYear() - 1, 5, 1); return mk(s, utc(s.getUTCFullYear() + 1, 5, 0), 'Last academic year - ' + s.getUTCFullYear() + '-' + yy2(s), period) }
    case 'fin_year': { const s = fyStart(y, m); return mk(s, today, 'Financial year ' + s.getUTCFullYear() + '-' + yy2(s), period) }
  }
  const first = utc(y, m, 1)
  return mk(first, today, 'This month - ' + MONTHS[m] + ' ' + y, 'this_month')
}

// --- entitlement (internal/entitlement) -----------------------------------------

export const SECTION_MODULE: Record<string, string> = {
  students: 'students', admissions: 'students', enquiries: 'students', applications: 'students',
  academics: 'academics', my_classes: 'academics', teaching: 'academics', timetable: 'academics', learning: 'academics',
  homework: 'academics', department: 'academics', assessment_schemes: 'academics', question_papers_online_tests: 'academics',
  attendance: 'attendance',
  fees: 'fees', collections: 'fees', student_dues: 'fees', fee_structure: 'fees', concessions_refunds: 'fees',
  reconciliation: 'fees', ledgers: 'fees', payables: 'fees', assets_budget: 'fees',
  communication: 'communication', messaging: 'communication', messages: 'communication', notices_calendar: 'communication',
  examinations: 'exams', exams_results: 'exams', marks_report_cards: 'exams', evaluation: 'exams',
  directory_workload: 'hr', onboarding_exit: 'hr', verification: 'hr', leave: 'hr', payroll: 'hr', statutory: 'hr', hiring_growth: 'hr', welfare: 'hr',
  transport: 'transport', my_childs_bus: 'transport',
  library: 'library', hostel: 'hostel', stores: 'inventory',
}

export interface Entitlement { active: boolean; code: string; reason: string; planCode: string; planName: string; status: string; customIntegration: boolean; all: boolean; modules: Set<string> }

/** entitlement.Resolve, read from CONTROL. plans.modules is JSON: a list of names, or an object of name -> enabled. */
/** The school's entitlement, read once per cached identity (idcache.ts memoFor). */
export function entitlementFor(c: Ctx): Promise<Entitlement> {
  return c.id?.sessionId ? memoFor(c.id, 'entitlement', () => readEntitlement(c)) : readEntitlement(c)
}

async function readEntitlement(c: Ctx): Promise<Entitlement> {
  if (!c.id.institution) return PLATFORM_ENTITLEMENT()
  return entitlementFromRow(await entitlementStmt(c.env, c.id.institution.id).first<EntitlementRow>())
}

type EntitlementRow = { plan_code: string; name: string | null; status: string | null; trial_ends_on: string | null; modules: string | null; custom_integration: number | null }

const PLATFORM_ENTITLEMENT = (): Entitlement => ({ active: true, code: '', reason: '', planCode: 'platform', planName: '', status: 'platform', customIntegration: true, all: true, modules: new Set() })

/** The school's latest subscription and plan (batched by gates.ts). */
export function entitlementStmt(env: Env, institutionId: string): D1PreparedStatement {
  return env.CONTROL.prepare(`SELECT s.plan_code, p.name, s.status, s.trial_ends_on, p.modules, p.custom_integration
      FROM subscriptions s LEFT JOIN plans p ON p.code = s.plan_code WHERE s.institution_id = ? ORDER BY s.started_on DESC LIMIT 1`)
    .bind(institutionId)
}

export function entitlementFromRow(s: EntitlementRow | null | undefined): Entitlement {
  if (!s || s.status === null) {
    return { active: false, code: 'none', reason: 'This school does not have a subscription yet. Choose a plan to switch the system on.',
      planCode: '', planName: '', status: '', customIntegration: false, all: false, modules: new Set() }
  }
  const raw: unknown = parseJSON<unknown>(s.modules, [])
  const mods = new Set<string>()
  if (Array.isArray(raw)) {
    for (const m of raw) if (typeof m === 'string') mods.add(m)
  } else if (raw && typeof raw === 'object') {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (v) mods.add(k)
  }
  const st: Entitlement = { active: false, code: '', reason: '', planCode: s.plan_code ?? '', planName: s.name ?? '', status: s.status,
    customIntegration: !!s.custom_integration, all: mods.size === 0, modules: mods }
  switch (st.status) {
    case 'active': st.active = true; break
    case 'trial':
      if (s.trial_ends_on && Date.parse(s.trial_ends_on) < Date.now()) {
        const d = new Date(s.trial_ends_on)
        st.code = 'expired'
        st.reason = 'Your trial ended on ' + d.getUTCDate() + ' ' + MONTHS[d.getUTCMonth()] + ' ' + d.getUTCFullYear() + '. Subscribe to carry on where you left off, your data is all still here.'
      } else st.active = true
      break
    case 'past_due': st.code = 'past_due'; st.reason = "We have not been able to collect this year's subscription. Settle the invoice and the system switches straight back on."; break
    case 'suspended': st.code = 'suspended'; st.reason = "This school's account is suspended. Please contact us."; break
    case 'cancelled': st.code = 'cancelled'; st.reason = 'This subscription was cancelled. Your data is retained · subscribe again to reopen the school.'; break
    default: st.code = 'none'; st.reason = 'This school does not have an active subscription.'
  }
  return st
}

export function entitlementAllows(st: Entitlement, sectionSlug: string): boolean {
  const mod = SECTION_MODULE[sectionSlug]
  if (!mod) return true
  if (st.all) return true
  return st.modules.has(mod)
}

// --- the catalog ------------------------------------------------------------------

// Help stays reachable while a school is still being set up: that is when it is needed most.
const GALLERY_KEY = '.school_gallery.school_gallery'
const SETUP_SECTIONS = new Set(['getting_started', 'home', 'my_profile', 'help'])
const EVIDENCE_KEYS = new Set([
  'parent.my_childs_bus.live_bus_tracking', 'parent.alerts_preferences.parent_bus_proximity_radius_customizer',
  'institution_admin.hostel.hostel_rooms', 'institution_admin.hostel.outpasses_mess', 'institution_admin.hostel.night_study_attendance',
  'institution_admin.hostel.room_inventory_checklists', 'institution_admin.hostel.hostel_visitor_log', 'institution_admin.hostel.boarder_laundry',
])
const STAGE_KEYS = new Set(['admissions.applications.entrance_tests', 'admissions.applications.interviews'])

function hasScope(sc: Scope, c: Ctx, s: string): boolean {
  switch (s) {
    case 'platform': return sc.platformAdmin
    case 'institution': return sc.platformAdmin || !!c.id.institution
    case 'campus': return sc.allCampuses || sc.campusIds.length > 0
    case 'department': return true
    case 'assigned_classes': return sc.teaches
    case 'self': return true
    case 'children': return sc.studentIds.length > 0
    default: return false
  }
}

async function anyRow(c: Ctx, sql: string, ...args: unknown[]): Promise<boolean> {
  try {
    const r = await c.db.prepare(sql).bind(...args).first<{ ok: number }>()
    return !!r?.ok
  } catch { return false }
}

async function setupIncomplete(c: Ctx): Promise<boolean> {
  if (c.id.platformAdmin || !c.id.institution) return false
  try {
    // Only "is there any": counting read the whole roll each time the app opened.
    const r = await c.db.prepare(`SELECT EXISTS (SELECT 1 FROM classes) AS classes, EXISTS (SELECT 1 FROM sections) AS sections,
        EXISTS (SELECT 1 FROM subjects) AS subjects, EXISTS (SELECT 1 FROM class_subjects) AS cs,
        EXISTS (SELECT 1 FROM employees WHERE status = 'active') AS staff, EXISTS (SELECT 1 FROM students WHERE status = 'active') AS students,
        COALESCE((SELECT district IS NOT NULL AND state IS NOT NULL AND affiliation_board IS NOT NULL FROM institutions WHERE id = ?), 0) AS profile_done`)
      .bind(c.id.institution.id).first<{ classes: number; sections: number; subjects: number; cs: number; staff: number; students: number; profile_done: number }>()
    if (!r) return false
    return !r.profile_done || r.classes === 0 || r.sections === 0 || r.subjects === 0 || r.cs === 0 || r.staff === 0 || r.students === 0
  } catch (err) { console.error(err); return false }
}

const STUDENT_HIDDEN_SECTIONS = new Set(['alumni', 'fees'])

const QUESTION_MAKER = new Set(['faculty.question_papers_online_tests.ai_examcell_paper_generator', 'faculty.question_papers_online_tests.question_bank_management'])

export async function getCatalog(c: Ctx): Promise<CatalogResponse> {
  const sc = await resolveScope(c)
  const ent = await entitlementFor(c)
  const locked = await setupIncomplete(c)
  // Seller feature switches (seller/features.ts): an override beats the plan's modules.
  const ov = c.id.institution && !c.id.platformAdmin ? await featureOverrides(c.env, c.id.institution.id) : new Map()
  const implemented = [...IMPLEMENTED_FEATURES].sort()

  // heldRoleKeys and catalogRoleKeys: the roles the identity was resolved with (the acting school's user_roles; identity.ts).
  const mine = new Set(c.id.roles)
  let held = new Set<string>()
  let viewingAll = false
  if (!c.id.platformAdmin) {
    if (mine.has('institution_admin')) {
      for (const role of CATALOG_ROLES) {
        if (['super_admin', 'seller_admin', 'student', 'parent'].includes(role.key)) continue
        held.add(role.key)
      }
      viewingAll = true
    } else {
      for (const role of CATALOG_ROLES) if (mine.has(role.key)) held.add(role.key)
    }
  } else if (!c.id.institution) {
    /* A seller signed in to the console sees the seller workspace, not every
       school workspace (owner, 2026-10-24). Opening a school for support sets
       an institution and brings that school's screens back. */
    for (const role of CATALOG_ROLES) if (mine.has(role.key)) held.add(role.key)
  }
  const features = allCatalogFeatureKeys()
  const directFeatures = new Set<string>()
  if (!c.id.platformAdmin) {
    /* Every feature this person holds, however they came by it: granted to
       them directly, or through a custom role the school built. Features of a
       built-in role they hold are emitted with that role below; anything else
       lands under "Granted to you" rather than vanishing. */
    for (const k of c.id.permissions) if (features.has(k)) directFeatures.add(k)
  }

  // Evidence and stage gates, each asked at most once per response.
  const evidence = new Map<string, boolean>()
  const evidenceFor = async (key: string): Promise<boolean> => {
    if (evidence.has(key)) return evidence.get(key)!
    let v = true
    if (key === 'parent.my_childs_bus.live_bus_tracking' || key === 'parent.alerts_preferences.parent_bus_proximity_radius_customizer') {
      const ids = sc.studentIds
      v = ids.length > 0 && await anyRow(c, `SELECT EXISTS (SELECT 1 FROM transport_allocations ta WHERE ta.student_id IN (SELECT value FROM json_each(?))
        AND (ta.valid_to IS NULL OR ta.valid_to >= date('now'))) AS ok`, JSON.stringify(ids))
    } else if (key.startsWith('institution_admin.hostel.')) {
      v = await anyRow(c, `SELECT EXISTS (SELECT 1 FROM hostel_rooms) AS ok`)
    }
    evidence.set(key, v)
    return v
  }
  let stages: { entrance_test: boolean; interview: boolean } | null = null
  const stageAllowed = async (key: string): Promise<boolean> => {
    if (!stages) {
      stages = { entrance_test: true, interview: true }
      try {
        const r = await c.db.prepare(`SELECT config FROM module_settings WHERE module = 'admissions'`).first<{ config: string }>()
        const m = parseJSON<Record<string, unknown>>(r?.config, {})
        if (typeof m.entrance_test === 'boolean') stages.entrance_test = m.entrance_test
        if (typeof m.interview === 'boolean') stages.interview = m.interview
      } catch { /* default both on */ }
    }
    if (key === 'admissions.applications.entrance_tests') return stages.entrance_test
    if (key === 'admissions.applications.interviews') return stages.interview
    return true
  }
  const canKey = (k: string) => viewingAll || can(c.id, k)
  /* The school gallery is every staff member's, like the bell's own link to
     it: no grant to hand out (owner, 2026-10-24). Who may post is unchanged. */
  const staffHere = c.id.roles.some((r) => r !== 'parent' && r !== 'student')
  const gate = async (secSlug: string, f: CatalogFeature): Promise<boolean> => {
    const sw = catalogFeatureAllowed(ov, secSlug, f.slug)
    if (sw === false) return false
    if (sw !== true && !entitlementAllows(ent, secSlug)) return false
    if (locked && !SETUP_SECTIONS.has(secSlug)) return false
    if (!canKey(f.key) && !(f.key.endsWith(GALLERY_KEY) && staffHere)) return false
    if (EVIDENCE_KEYS.has(f.key) && !(await evidenceFor(f.key))) return false
    if (STAGE_KEYS.has(f.key) && !(await stageAllowed(f.key))) return false
    return true
  }
  /* Question maker (setting `academics.question_maker_in_menu`): the paper
     generator and the question bank open as tabs of Question papers, so they
     leave the menu as screens of their own; the grants stay, and gate the tabs. */
  // Asked only of a person in a school who holds one of the two screens: no read for families or platform staff.
  const qmaker = !!c.id.institution && !c.id.platformAdmin && [...QUESTION_MAKER].some((k) => can(c.id, k)) &&
    !!(await c.db.prepare(`SELECT enabled FROM module_settings WHERE module = 'question_maker_in_menu'`).first<{ enabled: number }>())?.enabled
  const feat = (f: CatalogFeature, inScope: boolean) => ({ key: f.key, slug: f.slug, name: f.name, summary: f.summary, scope: f.scope, tier: f.tier, in_scope: inScope, live: IMPLEMENTED_FEATURES.has(f.key) })

  type Sec = { slug: string; name: string; workspace: string; features: ReturnType<typeof feat>[] }
  type Role = { key: string; name: string; sections: Sec[] }
  /* Front office comes first for whoever holds it (owner, 2026-12-11): a
     receptionist who also teaches lands on her desk work, and what she is
     granted directly goes there too. */
  const FIRST = ['front_office']
  const rank = (k: string) => (FIRST.includes(k) ? 0 : 1)
  const ordered = [...CATALOG_ROLES.filter((r) => mine.has(r.key)).sort((a, b) => rank(a.key) - rank(b.key)), ...CATALOG_ROLES.filter((r) => !mine.has(r.key))]
  const roles: Role[] = []
  for (const role of ordered) {
    if (held.size > 0 && !held.has(role.key)) continue
    const out: Role = { key: role.key, name: role.name, sections: [] }
    for (const sec of role.sections) {
      /* Not for a student's own login (owner, 2026-09-28): alumni is for
         those who have left, and fees are the family's business, reached
         from the parent portal. */
      if (role.key === 'student' && STUDENT_HIDDEN_SECTIONS.has(sec.slug)) continue
      if (!entitlementAllows(ent, sec.slug) && !sec.features.some((f) => catalogFeatureAllowed(ov, sec.slug, f.slug) === true)) continue
      if (locked && !SETUP_SECTIONS.has(sec.slug)) continue
      const cs: Sec = { slug: sec.slug, name: sec.name, workspace: sec.workspace, features: [] }
      for (const f of sec.features) {
        if (!(await gate(sec.slug, f))) continue
        cs.features.push(feat(f, hasScope(sc, c, f.scope) || viewingAll))
      }
      if (cs.features.length > 0) out.sections.push(cs)
    }
    if (out.sections.length > 0) roles.push(out)
  }

  /* ONE WORKSPACE FOR A PERSON WITH ONLY A SCHOOL-MADE ROLE (owner, 2026-12-21).
     Each granted screen opened the workspace it is catalogued under, so a staff
     member given Yajur Connect and Mail had an "institution_admin" workspace
     holding one and a "faculty" one holding the other, and the menu showed one
     at a time. They are joined under the workspace with the most screens. */
  if (!c.id.platformAdmin && held.size === 0 && roles.length > 1) {
    const size = (r: Role) => r.sections.reduce((n, s) => n + s.features.length, 0)
    const host = roles.reduce((a, b) => (size(b) > size(a) ? b : a))
    const names = new Set(host.sections.flatMap((s) => s.features.map((f) => f.name)))
    for (const ro of roles) {
      if (ro === host) continue
      for (const s of ro.sections) {
        const extra = s.features.filter((f) => !names.has(f.name))
        if (!extra.length) continue
        for (const f of extra) names.add(f.name)
        const same = host.sections.find((x) => x.slug === s.slug)
        if (same) same.features.push(...extra)
        else host.sections.push({ ...s, features: extra })
      }
    }
    roles.splice(0, roles.length, host)
  }

  if (directFeatures.size > 0) {
    const emitted = new Set<string>()
    /* ONE SCREEN, ONE ROW, WHATEVER IT IS KEYED AS.

       The same screen is catalogued once per workspace that offers it:
       "Present & absent" is both institution_admin.academics.student_absentees
       and faculty.attendance.student_absentees, "Take attendance" is both the
       faculty and the hod key. That is right for the catalogue -- each
       workspace needs its own entry -- and normally invisible, because a
       person holds the key for their own workspace and no other.

       It stops being invisible the moment a feature is granted directly.
       /admin/features used to group the tick boxes by NAME and grant every key with
       that name, so one tick on "Present & absent" writes both keys, and this
       list then drew a row for each: the same screen twice in the sidebar,
       under the same words, going to the same place.

       Deduped by name as well as by key. The name is what somebody reads and
       what they would be choosing between, and there is nothing to choose:
       both rows open the same screen with the same reach. */
    const emittedNames = new Set<string>()
    for (const ro of roles) for (const s of ro.sections) for (const f of s.features) { emitted.add(f.key); emittedNames.add(f.name) }
    /* GRANTED FEATURES KEEP THE SECTION THEY BELONG TO.

       Everything granted directly used to land in one bucket called "Granted
       to you", at the end of the sidebar. An attendance clerk given Take
       attendance, Present & absent, Absentee followup and Attendance
       correction found none of them under Attendance, where she looked, and
       all four under a heading naming the manner of the grant rather than the
       work -- which is an implementation detail of how she got them, not a
       thing she needs to know. She told us she could not find Take attendance
       anywhere until she searched for it.

       Each one keeps its own section instead: Attendance goes under
       Attendance, and merges into that section if her workspace already has
       one. Only a feature whose section she has no other claim on starts a
       new heading, and it is named after the work. */
    const bySection = new Map<string, { name: string; features: ReturnType<typeof feat>[] }>()
    for (const role of CATALOG_ROLES) for (const sec of role.sections) for (const f of sec.features) {
      if (!directFeatures.has(f.key) || emitted.has(f.key) || emittedNames.has(f.name)) continue
      if (role.key === 'student' && STUDENT_HIDDEN_SECTIONS.has(sec.slug)) continue
      if (!(await gate(sec.slug, f))) continue
      let g = bySection.get(sec.slug)
      if (!g) { g = { name: sec.name, features: [] }; bySection.set(sec.slug, g) }
      g.features.push(feat(f, true))
      emitted.add(f.key)
      emittedNames.add(f.name)
    }
    const granted: ReturnType<typeof feat>[] = []
    if (bySection.size > 0) {
      const primary = roles.findIndex((ro) => mine.has(ro.key))
      if (primary < 0) {
        roles.push({ key: roles.length > 0 ? roles[0].key : 'granted', name: 'Granted to you', sections: [] })
      }
      const host = roles[primary >= 0 ? primary : roles.length - 1]
      for (const [slug, g] of bySection) {
        const existing = host.sections.find((s) => s.slug === slug)
        if (existing) existing.features.push(...g.features)
        else host.sections.push({ slug, name: g.name, workspace: host.name, features: g.features })
      }
    }
  }

  if (qmaker) {
    for (const ro of roles) for (const s of ro.sections) s.features = s.features.filter((f) => !QUESTION_MAKER.has(f.key))
  }

  /* ABSENTEE FOLLOW-UP IS THE OFFICE'S, NOT A TEACHER'S (the owner's rule):
     a teacher takes attendance and sees present and absent for their class;
     the calling-round is for whoever reads the whole school's attendance.
     Done here, in code, so regenerating the catalogue cannot bring it back. */
  if (!can(c.id, 'academics.attendance.read.all')) {
    for (const ro of roles) for (const s of ro.sections) s.features = s.features.filter((f) => f.key !== 'faculty.attendance.absentee_followup')
  }

  if (can(c.id, 'academics.attendance.read.all')) {
    const fk = 'faculty.attendance.absentee_followup'
    const has = roles.some((ro) => ro.sections.some((s) => s.features.some((f) => f.key === fk)))
    const def = catalogLookup(fk)
    if (!has && roles.length > 0 && IMPLEMENTED_FEATURES.has(fk) && def) {
      const f = { key: fk, slug: def.slug, name: def.name, summary: def.summary, scope: def.scope, tier: def.tier, in_scope: true, live: true }
      const r0 = roles[0]
      const att = r0.sections.find((s) => s.slug === 'attendance')
      if (att) att.features.push(f)
      else r0.sections.push({ slug: 'attendance', name: 'Attendance', workspace: 'Attendance', features: [f] })
    }
  }

  return {
    setup_required: locked,
    active_role: roles.length > 0 ? roles[0].key : '',
    roles,
    scope: { platform_admin: sc.platformAdmin, all_campuses: sc.allCampuses, campuses: sc.campusIds.length,
      departments: sc.departmentIds.length, sections: sc.sectionIds.length, students: sc.studentIds.length },
    implemented,
  }
}

// --- the store's shop window (collections.go storeCatalogue) ----------------------

async function storeCatalogue(c: Ctx): Promise<Response> {
  const inst = institutionId(c)
  const [prods, vars, stores] = await c.db.batch<Record<string, unknown>>([
    c.db.prepare(`SELECT p.id, p.code, p.name, p.category, COALESCE(p.notes, '') AS description, p.sale_price_paise, p.image_key
        FROM store_products p WHERE p.institution_id = ? AND p.is_active ORDER BY p.category, p.name`).bind(inst),
    c.db.prepare(`SELECT v.product_id, v.size, v.colour, v.variant_note, COALESCE(v.sale_price_paise, p.sale_price_paise) AS price, i.on_hand
        FROM store_product_variants v JOIN store_products p ON p.id = v.product_id JOIN inventory_items i ON i.id = v.item_id
       WHERE p.institution_id = ? AND p.is_active AND v.is_active
       ORDER BY p.name, (v.size IS NOT NULL), v.size, (v.colour IS NOT NULL), v.colour`).bind(inst),
    /* Items on the stores register marked "Show in parent store" (Yajur,
       2026-10-22: one list). Priced, never with a count. */
    c.db.prepare(`SELECT code, name, category, sale_price_paise, on_hand FROM inventory_items
       WHERE institution_id = ? AND in_store = 1 AND sale_price_paise IS NOT NULL ORDER BY category, name`).bind(inst),
  ])
  const byProduct = new Map<string, { label: string; price: number; in_stock: boolean }[]>()
  for (const v of vars.results) {
    const parts = [v.size, v.colour, v.variant_note].map((p) => (typeof p === 'string' ? p.trim() : '')).filter((p) => p !== '')
    const on = Number(v.on_hand ?? 0)
    const list = byProduct.get(String(v.product_id)) ?? []
    list.push({ label: parts.join(' / '), price: Number(v.price ?? 0), in_stock: on > 0 })
    byProduct.set(String(v.product_id), list)
  }
  const products = prods.results.map((p) => {
    const key = typeof p.image_key === 'string' ? p.image_key.trim() : ''
    const variants = byProduct.get(String(p.id)) ?? []
    return { code: p.code, name: p.name, category: p.category, description: p.description, price: Number(p.sale_price_paise ?? 0),
      image_url: key ? '/api/v1/files/' + key + '?inline=1' : '', in_stock: variants.length === 0 || variants.some((v) => v.in_stock), variants }
  })
  const items = stores.results.map((i) => ({ code: i.code, name: i.name, category: i.category ?? 'other', description: '',
    price: Number(i.sale_price_paise ?? 0), image_url: '', in_stock: Number(i.on_hand ?? 0) > 0, variants: [] }))
  return ok({ items: [...products, ...items] })
}

export function registerShell(r: Router): void {
  r.get('/ref-data', 'auth', refData)
  r.get('/working-year', 'auth', getWorkingYear)
  r.put('/working-year', 'auth', async (c) => {
    const inst = institutionId(c)
    const req = await readJSON<{ academic_year_id?: string }>(c.req)
    const want = (req.academic_year_id ?? '').trim()
    if (want === '') {
      await c.db.prepare(`DELETE FROM user_working_years WHERE user_id = ?`).bind(c.id.userId).run()
    } else {
      const year = await workingYear(c, want)
      await c.db.prepare(`INSERT INTO user_working_years (user_id, institution_id, academic_year_id, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT (user_id, institution_id) DO UPDATE SET academic_year_id = excluded.academic_year_id, updated_at = excluded.updated_at`)
        .bind(c.id.userId, inst, year, now()).run()
    }
    return getWorkingYear(c)
  })
  r.get('/date-ranges', 'auth', () => ok({ items: RANGE_PRESETS, default: 'this_month' }))
  r.typed('GET /catalog', 'auth', getCatalog)
  r.get('/store/catalogue', 'auth', storeCatalogue)
}
