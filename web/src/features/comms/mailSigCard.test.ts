import { describe, it, expect } from 'vitest'
import { cardHtml, showPhone, sigParts } from './mailSigCard'

const S = 'Green Hill School'
describe('sigParts', () => {
  it('reads the saved five-line text', () => {
    expect(sigParts(`Asha Rao\nTeacher\n${S}\nPhone: 9000000000\nEmail: asha@example.org\nWebsite: example.org`, S))
      .toEqual({ greeting: '', name: 'Asha Rao', role: 'Teacher', phone: '9000000000', email: 'asha@example.org', extra: [] })
  })
  it('reads a greeting, "Role, School" and "mail | site"', () => {
    expect(sigParts(`Thanks and Regards,\nAsha\nDirector, ${S}\nPhone: 9000000000\nasha@example.org | example.org`, S))
      .toEqual({ greeting: 'Thanks and Regards,', name: 'Asha', role: 'Director', phone: '9000000000', email: 'asha@example.org', extra: [] })
  })
  it('keeps an address line as an extra, not a role', () => {
    expect(sigParts(`Admin\n${S}\nHill Road, Warangal`, S)).toMatchObject({ name: 'Admin', role: '', extra: ['Hill Road, Warangal'] })
  })
})
describe('cardHtml', () => {
  it('escapes what people type and shows only the links the school has', () => {
    const h = cardHtml('<b>x</b>\nTeacher', { banner: '1', instagram: 'https://instagram.com/x' }, S, 'https://s.example', 'https://s.example/in/x')
    expect(h).not.toContain('<b>x</b>')
    expect(h).toContain('instagram.png')
    expect(h).not.toContain('facebook.png')
    expect(h).toContain('/in/x/mail-banner?v=1')
  })
  it('writes an Indian mobile the usual way', () => {
    expect(showPhone('9885551733')).toBe('+91 98855 51733')
    expect(showPhone('+91-98855 51733')).toBe('+91 98855 51733')
    expect(showPhone('0870 24')).toBe('0870 24')
  })
})
