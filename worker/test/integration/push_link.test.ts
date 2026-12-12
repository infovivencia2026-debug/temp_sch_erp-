/* Push links (owner, 2026-12-12): every link a phone push carries is one the
   app opens, and where the reader's screens are known, their own screen. */
import { describe, expect, it } from 'vitest'
import { pushPath } from '../../src/services/push_link'
import type { GoRole } from '../../../shared/go-link'

const parent: GoRole[] = [{ key: 'parent', sections: [
  { slug: 'attendance', features: [{ slug: 'attendance' }] },
  { slug: 'fees', features: [{ slug: 'fees_payments' }] },
  { slug: 'academics', features: [{ slug: 'homework_academics' }] },
  { slug: 'communication', features: [{ slug: 'circulars_from_school' }] },
] }]
const hr: GoRole[] = [{ key: 'hr', sections: [
  { slug: 'attendance', features: [{ slug: 'biometric_machine_attendance_sync' }] },
  { slug: 'leave', features: [{ slug: 'leave_rules' }] },
  { slug: 'welfare', features: [{ slug: 'staff_welfare' }] },
] }]
const faculty: GoRole[] = [{ key: 'faculty', sections: [
  { slug: 'communication', features: [{ slug: 'communication' }, { slug: 'messages' }] },
  { slug: 'my_profile', features: [{ slug: 'my_tasks' }] },
] }]

describe('pushPath', () => {
  it('turns the digests\' /portal/ paths into screens', () => {
    expect(pushPath('/portal/attendance', 'n1', undefined)).toBe('/go/attendance/attendance')
    expect(pushPath('/portal/fees', 'n1', parent)).toBe('/parent/fees/fees_payments')
    expect(pushPath('/portal/homework', 'n1', parent)).toBe('/parent/academics/homework_academics')
    expect(pushPath('/portal/circulars', 'n1', parent)).toBe('/parent/communication/circulars_from_school')
    expect(pushPath('/portal/unknown', 'n1', parent)).toBe('/?note=n1')
  })
  it('keeps the query string and sends a missing link to the bell entry', () => {
    expect(pushPath('/go/fees_payments?invoice=i1&student_id=s1', 'n1', parent)).toBe('/parent/fees/fees_payments?invoice=i1&student_id=s1')
    expect(pushPath(null, 'n2', parent)).toBe('/?note=n2')
    expect(pushPath('', 'n2', parent)).toBe('/?note=n2')
    expect(pushPath('/?status=p1', 'n2', parent)).toBe('/?status=p1')
  })
  it('sends a role path through the reader\'s own role', () => {
    expect(pushPath('/hr/welfare/staff_welfare', 'n', hr)).toBe('/hr/welfare/staff_welfare')
    expect(pushPath('/hr/welfare/staff_welfare', 'n', undefined)).toBe('/go/welfare/staff_welfare')
  })
  it('never opens a look-alike when the link names its section', () => {
    expect(pushPath('/go/attendance/attendance', 'n', hr)).toBe('/go/attendance/attendance')
    expect(pushPath('/go/leave/leave', 'n', hr)).toBe('/go/leave/leave')
  })
  it('opens Messages, not Communication, for an old teacher-message link', () => {
    expect(pushPath('/go/direct_teacher_messaging?with=u', 'n', faculty)).toBe('/faculty/communication/messages?with=u')
    expect(pushPath('/go/tasks?task=t1', 'n', faculty)).toBe('/faculty/my_profile/my_tasks?task=t1')
  })
})
