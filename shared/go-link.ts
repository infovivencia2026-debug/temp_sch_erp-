/* WHERE A NOTIFICATION LINK LANDS (owner, 2026-12-12: "no loading screen,
   direct to the screen").

   One resolver for the three places that open a stored link: the web's /go/
   page (web/src/features/shared/GoTo.tsx), the bell, and the phone push
   (worker/src/services/messaging.ts pushOnce), which now sends the reader's
   own screen so the app skips the /go/ step. Pure: the caller hands in the
   reader's roles, already narrowed to the screens they may open. */

export interface GoFeature { slug: string }
export interface GoSection { slug: string; features: GoFeature[] }
export interface GoRole { key: string; sections: GoSection[] }

/* The old name of a screen that was renamed or split, mapped to the slugs a
   reader might hold for the same screen, tried in order. A notification is a
   stored string; this keeps a link from before a rename landing. Messages
   before Communication: a teacher's chat is Messages (owner, 2026-12-12). */
export const LEGACY: Record<string, string[]> = {
  direct_teacher_messaging: ['messages', 'communication'],
  family_conversations: ['messages', 'communication'],
  messages: ['communication'],
  fee_receipts: ['fees_payments', 'take_fee_payment', 'collections_dues'],
  fees_payments: ['fees'],
  concessions: ['fees_payments', 'concessions_refunds', 'collections_dues'],
  report_cards: ['results_report_cards', 'report_cards', 'exams_grades'],
  results_report_cards: ['exams_grades'],
  remarks: ['child_remarks', 'teacher_remarks', 'class_teacher_remarks'],
  staff_records: ['staff_groups_lists', 'staff_360', 'staff_overview'],
  homework: ['homework_academics', 'homework_classwork', 'homework_assignments'],
  tasks: ['my_tasks', 'staff_tasks'],
  // Courses / subjects was retired into the LMS (2026-10-10); lesson and homework notifications sent before then still say it.
  courses_subjects: ['e_learning_resource_hub', 'courses', 'homework_assignments'],
  e_learning_resource_hub: ['courses'],
  // New admission form from the website: the screen is the pipeline (Yajur, 2026-12-10).
  applications: ['admissions_pipeline', 'enquiries'],
  // Subject meeting: a head opens the meetings, a teacher their calendar.
  subject_meetings: ['subject_overview', 'my_calendar', 'todays_classes'],
}

/** The reader's own path for /go/[section/]feature, or undefined when they hold no such screen. */
export function resolveGo(roles: GoRole[], sectionSlug: string | undefined, featureSlug: string | undefined, search = ''): string | undefined {
  const at = (r: GoRole, s: GoSection, f: GoFeature, q = search) => `/${r.key}/${s.slug}/${f.slug}${q}`
  for (const r of roles) for (const s of r.sections) for (const f of s.features) {
    if (f.slug === featureSlug && (!sectionSlug || s.slug === sectionSlug)) return at(r, s, f)
  }
  // The section moved, but the feature is still somewhere.
  for (const r of roles) for (const s of r.sections) for (const f of s.features) if (f.slug === featureSlug) return at(r, s, f)
  const want = (featureSlug ?? '').toLowerCase()
  /* The same idea under a different name: /go/homework reaches homework_academics.
     Only for a link without a section. One that names its section means that
     screen, and a look-alike sent HR's /go/attendance/attendance to biometric
     sync and an admin's /go/leave/leave to leave rules (owner, 2026-12-12).
     Words of four letters or more: a short slug sits inside almost any name. */
  if (want.length >= 4 && !sectionSlug) {
    for (const r of roles) for (const s of r.sections) for (const f of s.features) {
      if (f.slug.length >= 4 && (f.slug.includes(want) || want.includes(f.slug))) return at(r, s, f)
    }
  }
  for (const alt of LEGACY[want] ?? []) {
    for (const r of roles) for (const s of r.sections) for (const f of s.features) if (f.slug === alt) return at(r, s, f)
  }
  return undefined
}

/* The API's own paths, written by the digests: no screen lives there. */
const PORTAL_SCREEN: Record<string, string> = {
  circulars: '/go/communication/circulars_from_school',
  attendance: '/go/attendance/attendance',
  fees: '/go/fees_payments',
  homework: '/go/homework',
}

/** A screen path written for one role reaches whoever holds it under any role through /go/. */
const ROLE_PATH = /^\/([a-z_]+)\/([a-z_]+)\/([a-z_]+)(\?.*)?$/

/** Every stored link in the one shape the app resolves: /go/..., or a root link (/?note=, /?status=) left as it is. */
export function normaliseLink(link: string | null | undefined, noteId: string): string {
  const l = link ?? ''
  if (!l) return '/?note=' + noteId
  const portal = /^\/portal\/([a-z_]+)(\?.*)?$/.exec(l)
  if (portal) return PORTAL_SCREEN[portal[1]] ? PORTAL_SCREEN[portal[1]] + (portal[2] ?? '') : '/?note=' + noteId
  const m = ROLE_PATH.exec(l)
  if (m && m[1] !== 'go') return `/go/${m[2]}/${m[3]}${m[4] ?? ''}`
  return l
}

/** /go/... turned into the reader's own path; any other link, or one they cannot open, comes back unchanged. */
export function directRoute(link: string, roles: GoRole[]): string {
  const m = /^\/go\/([a-z_]+)(?:\/([a-z_]+))?(\?.*)?$/.exec(link)
  if (!m) return link
  const [sec, feat] = m[2] ? [m[1], m[2]] : [undefined, m[1]]
  return resolveGo(roles, sec, feat, m[3] ?? '') ?? link
}
