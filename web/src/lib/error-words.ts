/* AN ERROR IN WORDS (owner, 2026-12-21: "any error explain error no code").

   Every refusal the server sends passes through here once (lib/api.ts), so
   what a person reads on any screen says what is wrong and what to do next:
   never a status number, a column name, a reference or a permission key.
   A sentence the server wrote for people is kept, only tidied. The status,
   code and reference stay on the ApiError and go with "Report a problem". */

const NAMES: Record<string, string> = {
  student: 'student', section: 'section', class: 'class', class_subject: 'subject', subject: 'subject', employee: 'staff member', staff: 'staff member',
  teacher_user: 'teacher', teacher: 'teacher', assigned_to: 'person', to_user: 'person', user: 'person', parent: 'parent', parent_user: 'parent',
  academic_year: 'academic year', exam: 'exam', exam_subject: 'exam subject', period: 'period', campus: 'campus', file: 'file', role: 'role',
  route: 'bus route', stop: 'bus stop', vehicle: 'vehicle', institution: 'school', fee_head: 'fee', department: 'department',
}
/** class_subject_id -> "subject"; amount_paise -> "amount"; due_on -> "due date". */
export function fieldName(raw: string): string {
  const key = raw.split('.').pop()!.replace(/_(id|uuid)s?$/, '')
  if (NAMES[key]) return NAMES[key]
  if (key === 'on_date') return 'date'
  return key.replace(/_paise$/, '').replace(/_on$/, ' date').replace(/_at$/, ' time').replace(/_/g, ' ').trim()
}
const the = (raw: string) => `the ${fieldName(raw)}`
const sentence = (s: string) => { const t = s.trim(); return t ? t[0].toUpperCase() + t.slice(1) + (/[.!?…)]$/.test(t) ? '' : '.') : '' }

const BY_STATUS: [(s: number) => boolean, string][] = [
  [(s) => s === 401, 'Your sign-in has ended. Sign in again.'],
  [(s) => s === 403, 'Your login is not allowed to do this. Ask the school admin if you need it.'],
  [(s) => s === 404, 'This was not found. It may have been removed. Reload the page and try again.'],
  [(s) => s === 408 || s === 504, 'The server took too long. Wait a minute, then try again.'],
  [(s) => s === 409, 'Someone changed this already. Reload the page to see the latest, then try again.'],
  [(s) => s === 413, 'That file is too big. Choose a smaller one.'],
  [(s) => s === 429, 'Too many tries. Wait a minute, then try again.'],
  [(s) => s >= 500, 'Something went wrong on our side. Try again in a minute. If it keeps happening, open Help and press Report a problem.'],
  [(s) => s >= 400, 'Something in this form is not right. Check what you entered and try again.'],
]
export const wordsForStatus = (status: number): string =>
  BY_STATUS.find(([is]) => is(status))?.[1] ?? 'Something went wrong. Try again, or reload the page.'

/** What to show for a refusal. `raw` is the server's own text, if any. */
export function errorWords(raw: string | undefined | null, status: number): string {
  const t = (raw ?? '').trim()
  if (!t || status >= 500 && !/\s/.test(t)) return wordsForStatus(status)
  let m: RegExpExecArray | null
  if ((m = /^(?:that already exists)(?::.*)?$/i.exec(t))) return 'This is already there. Change the name or number, or open the one that exists.'
  if (/^that refers to something which does not exist$/i.test(t)) return 'Something chosen here has since been removed. Reload the page and choose again.'
  if (/^that entry breaks a rule/i.test(t)) return 'One of the entries is not allowed. Check the amounts, dates and choices, then try again.'
  if ((m = /^([a-z][\w.]*) (?:must be a uuid|is not a uuid|must be a valid id)$/i.exec(t))) return `Choose ${the(m[1])} again.`
  if (/uuids?\b/i.test(t)) return 'Something was not chosen. Check the form and choose again.'
  if ((m = /^([a-z][\w.]*) must be (?:yyyy-mm-dd|a date)/i.exec(t))) return `Choose ${the(m[1])}.`
  if ((m = /^([a-z][\w.]*) is required$/i.exec(t))) return `Fill in ${the(m[1])}.`
  if ((m = /^([a-z]\w*) and ([a-z]\w*) are required$/i.exec(t))) return `Fill in ${the(m[1])} and ${the(m[2])}.`
  if ((m = /^([a-z]\w*_\w+) must be (greater than zero|positive)$/i.exec(t))) return `Enter ${the(m[1])}. It must be more than zero.`
  if ((m = /^(?:malformed|invalid) ([a-z ]*?)\s*id$/i.exec(t))) return 'This could not be opened. Go back to the list and open it again.'
  if (/^(body must be json|bad request|malformed .*|invalid (json|body|request))$/i.test(t)) return 'That did not go through. Reload the page and try again.'
  /* A bare word or key: forbidden, unauthorized, not found, hr.payroll.write, not_draft. */
  if (/^(forbidden|unauthori[sz]ed|not found|conflict|internal( server)?( error)?|service unavailable|bad gateway|gateway timeout|unprocessable( entity| content)?|too many requests|payload too large|method not allowed)\.?$/i.test(t)) return wordsForStatus(status)
  if (/^[a-z0-9]+([._][a-z0-9]+)+$/i.test(t)) return wordsForStatus(status)
  /* A page of HTML, a stack or a database line is for the logs. */
  if (/<\/?[a-z!][^>]*>|SQLITE|D1_ERROR|constraint failed|TypeError|undefined|\bat \w+ \(|^The server said:/i.test(t)) return wordsForStatus(status)
  /* Keep the sentence; a key left inside it is read as words. */
  return sentence(t.replace(/\s*\bRef: [A-HJ-NP-Z2-9]{6}\b\.?/, '').replace(/\s*\((?:HTTP )?[45]\d\d\)/g, '').replace(/\b[a-z]+(?:_[a-z]+)+\b/g, (k, at: number, all: string) =>
    /[@./\w-]/.test((all[at - 1] ?? '') + (/[@/\w-]/.exec(all[at + k.length] ?? '')?.[0] ?? '')) ? k : fieldName(k)))
}
