import { describe, expect, it } from 'vitest'
import { errorWords } from './error-words'

describe('an error in words', () => {
  it.each([
    ['section_id must be a uuid', 400, 'Choose the section again.'],
    ['on_date must be YYYY-MM-DD', 400, 'Choose the date.'],
    ['title is required', 400, 'Fill in the title.'],
    ['amount_paise must be greater than zero', 400, 'Enter the amount. It must be more than zero.'],
    ['that already exists: users.phone', 409, 'This is already there. Change the name or number, or open the one that exists.'],
    ['forbidden', 403, 'Your login is not allowed to do this. Ask the school admin if you need it.'],
    ['hr.payroll.write', 403, 'Your login is not allowed to do this. Ask the school admin if you need it.'],
    ['unauthorized', 401, 'Your sign-in has ended. Sign in again.'],
  ])('%s', (raw, status, words) => { expect(errorWords(raw, status)).toBe(words) })

  it('keeps a sentence written for people', () => {
    expect(errorWords('this receipt was already cancelled on 3 June', 409)).toBe('This receipt was already cancelled on 3 June.')
    expect(errorWords('Fees for Class 5 (2026) are closed.', 400)).toBe('Fees for Class 5 (2026) are closed.')
  })
  it('leaves an address as it is', () => {
    expect(errorWords('mail to ravi_k@school.org did not go', 400)).toBe('Mail to ravi_k@school.org did not go.')
  })
  it('never shows a number, a reference, a page or a key', () => {
    for (const [raw, s] of [['internal', 500], ['', 502], ['<html>502 Bad Gateway</html>', 502], ['D1_ERROR: no such column: x', 500], [undefined, 500], ['Could not save (500)', 500], ['Upload failed. Ref: K7Q2X9', 500]] as const) {
      expect(errorWords(raw, s)).not.toMatch(/\b[45]\d\d\b|Ref:|<|_|D1/)
    }
  })
})
