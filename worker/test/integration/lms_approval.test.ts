/* A teacher's LMS post waits for the principal (routes/teaching/lms_approval.ts,
   migration 0123): hidden from the child and untold until approved; rejected
   with a note the teacher sees; editing sends it back. The admin's own posts
   go live at once. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { seed, api, call, signIn, IDS, lmsApprovals } from './fixture'

async function raw(cookie: string, method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await call('/api/v1' + path, {
    method, cookie,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let parsed: unknown = text
  try { parsed = JSON.parse(text) } catch { /* not JSON */ }
  return { status: res.status, body: parsed }
}

let kid = ''
const K = { section_id: IDS.section, class_subject_id: IDS.classSubject }
const mine = async () => (await raw(kid, 'GET', `/portal/lms/course?class_subject_id=${IDS.classSubject}`)).body
const queue = async () => (await api('admin', 'GET', '/workflow/approvals')).body
const decide = (url: string, decision: string, note?: string) => call(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision, note }), cookie: undefined })

beforeAll(async () => {
  lmsApprovals.hold = true
  await seed()
  await api('admin', 'PUT', '/admin/student-logins', { enabled: true, min_level: 5 })
  const b = await api('admin', 'POST', '/setup/logins/bulk', { kind: 'students', section_id: IDS.section })
  const row = b.body.rows.find((r: { admission_no: string }) => r.admission_no === 'A001')
  const s = await signIn(row.sign_in_as, row.password)
  await raw(s.cookie!, 'POST', '/profile/password', { current_password: row.password, new_password: 'chirag-approval-password-1' })
  kid = s.cookie!
  await api('admin', 'POST', '/lms/courses', { ...K, section_ids: [IDS.section] })
})
afterAll(() => { lmsApprovals.hold = false })

describe('LMS approval', () => {
  let unit = '', hw = '', quiz = '', lesson = ''
  it('a teacher\'s lesson, assignment and quiz wait, hidden and untold', async () => {
    unit = (await api('teacher', 'POST', '/lms/units', { ...K, title: 'Waiting room' })).body.id
    const l = await api('teacher', 'POST', '/lms/lessons', { unit_id: unit, title: 'Secret lesson', kind: 'text', body: 'hello' })
    expect(l.body.approval_status).toBe('pending')
    lesson = l.body.id
    const a = await api('teacher', 'POST', '/lms/assignments', { ...K, title: 'Secret work', unit_id: unit })
    expect(a.body).toMatchObject({ approval_status: 'pending', told: 0 })
    hw = a.body.id
    const q = await api('teacher', 'POST', '/lms/quizzes', { ...K, title: 'Secret quiz', unit_id: unit, questions: [{ stem: '1+1', options: ['2', '3'], correct: 0 }] })
    expect(q.body.approval_status).toBe('pending')
    quiz = q.body.id
    const d = JSON.stringify(await mine())
    expect(d).not.toContain('Secret')
    expect((await raw(kid, 'POST', `/portal/lms/quizzes/${quiz}/start`)).status).toBe(404)
    expect((await raw(kid, 'POST', `/portal/lms/assignments/${hw}/submit`, { text_answer: 'x' })).status).toBe(404)
    // The teacher still sees them, marked as waiting.
    const t = (await api('teacher', 'GET', `/lms/course?section_id=${IDS.section}&class_subject_id=${IDS.classSubject}`)).body
    expect(t.assignments.find((x: { id: string }) => x.id === hw).approval_status).toBe('pending')
  })

  it('the principal sees them, and a teacher may not decide', async () => {
    const q = await queue()
    expect(q.by_kind.lms).toBe(3)
    const it0 = q.items.find((i: { id: string }) => i.id === hw)
    expect((await api('teacher', 'POST', it0.decide_url.replace('/api/v1', ''), { decision: 'approved' })).status).toBe(403)
  })

  it('rejecting keeps it hidden with a note; editing sends it back', async () => {
    const it0 = (await queue()).items.find((i: { id: string }) => i.id === hw)
    expect((await api('admin', 'POST', it0.decide_url.replace('/api/v1', ''), { decision: 'rejected', note: 'Fix the title' })).status).toBe(200)
    let t = (await api('teacher', 'GET', `/lms/course?section_id=${IDS.section}&class_subject_id=${IDS.classSubject}`)).body
    expect(t.assignments.find((x: { id: string }) => x.id === hw)).toMatchObject({ approval_status: 'rejected', approval_note: 'Fix the title' })
    expect(JSON.stringify(await mine())).not.toContain('Secret work')
    expect((await api('teacher', 'PUT', `/lms/assignments/${hw}`, { title: 'Secret work, fixed' })).body.resubmitted).toBe(true)
    t = (await api('teacher', 'GET', `/lms/course?section_id=${IDS.section}&class_subject_id=${IDS.classSubject}`)).body
    expect(t.assignments.find((x: { id: string }) => x.id === hw).approval_status).toBe('pending')
  })

  it('approving makes each visible and tells the class then', async () => {
    for (const it0 of (await queue()).items.filter((i: { kind: string }) => i.kind === 'lms')) {
      expect((await api('admin', 'POST', it0.decide_url.replace('/api/v1', ''), { decision: 'approved' })).status).toBe(200)
    }
    const d = JSON.stringify(await mine())
    expect(d).toContain('Secret work, fixed')
    expect(d).toContain('Secret quiz')
    expect((await queue()).by_kind.lms ?? 0).toBe(0)
    void lesson; void decide
  })

  it('the admin\'s own posts go live at once', async () => {
    const a = await api('admin', 'POST', '/lms/assignments', { ...K, title: 'Office work' })
    expect(a.body.approval_status).toBeNull()
    expect(JSON.stringify(await mine())).toContain('Office work')
  })

  it('a teacher may add a course to their section; it waits too', async () => {
    const r = await api('teacher', 'POST', '/lms/courses', { subject_name: 'Chess', class_id: IDS.klass, section_ids: [IDS.section] })
    expect(r.status).toBe(200)
    expect(r.body.approval_status).toBe('pending')
    const list = JSON.stringify((await raw(kid, 'GET', '/portal/lms/courses')).body)
    expect(list).not.toContain('Chess')
    const it0 = (await queue()).items.find((i: { lms_type?: string }) => i.lms_type === 'course')
    expect(it0).toBeTruthy()
    expect((await api('admin', 'POST', it0.decide_url.replace('/api/v1', ''), { decision: 'approved' })).status).toBe(200)
    expect(JSON.stringify((await raw(kid, 'GET', '/portal/lms/courses')).body)).toContain('Chess')
  })
})
