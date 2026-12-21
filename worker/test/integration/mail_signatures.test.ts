/* Shared mail signatures (communication.inbox): school-wide signatures kept
   in mail_settings under 'sig:<key>'. institution_admin uses and edits
   director, school and principal; a principal role school and principal;
   everyone else only their own signature. */
import { describe, it, expect, beforeAll } from 'vitest'
import { seed, api, E, IDS } from './fixture'

beforeAll(async () => {
  await seed()
  /* Farah (finance) is also the principal here; Tara stays a plain teacher. */
  const T = E.TENANT_TEST
  /* A school adds its own principal role; a fresh tenant has none. */
  const rid = crypto.randomUUID()
  await T.prepare("INSERT INTO roles (id, institution_id, key, name, is_system, is_default) VALUES (?, ?, 'vice_principal', 'Vice Principal', 0, 0)").bind(rid, IDS.school).run()
  await T.prepare('INSERT INTO user_roles (id, institution_id, user_id, role_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), IDS.school, IDS.finance, rid, new Date().toISOString()).run()
})

const keys = (b: { items: { key: string }[] }) => b.items.map((x) => x.key).sort()

describe('shared mail signatures', () => {
  it('lists the slots each role may use', async () => {
    expect(keys((await api('admin', 'GET', '/comms/mail/signatures')).body)).toEqual(['director', 'principal', 'school'])
    expect(keys((await api('finance', 'GET', '/comms/mail/signatures')).body)).toEqual(['principal', 'school'])
    expect(keys((await api('teacher', 'GET', '/comms/mail/signatures')).body)).toEqual([])
  })

  it('the admin saves all three; the principal school and principal', async () => {
    expect((await api('admin', 'PUT', '/comms/mail/signatures/director', { text: 'The Director' })).status).toBe(200)
    expect((await api('finance', 'PUT', '/comms/mail/signatures/school', { text: 'The School' })).status).toBe(200)
    expect((await api('finance', 'PUT', '/comms/mail/signatures/principal', { text: 'The Principal' })).status).toBe(200)
    const a = (await api('admin', 'GET', '/comms/mail/signatures')).body.items as { key: string; text: string }[]
    expect(Object.fromEntries(a.map((x) => [x.key, x.text]))).toEqual({ director: 'The Director', school: 'The School', principal: 'The Principal' })
  })

  it('refuses the principal the director slot and others every slot', async () => {
    expect((await api('finance', 'PUT', '/comms/mail/signatures/director', { text: 'x' })).status).toBe(403)
    expect((await api('teacher', 'PUT', '/comms/mail/signatures/school', { text: 'x' })).status).toBe(403)
    expect((await api('teacher', 'PUT', '/comms/mail/signatures/principal', { text: 'x' })).status).toBe(403)
    expect((await api('admin', 'PUT', '/comms/mail/signatures/mine', { text: 'x' })).status).toBe(404)
    expect((await api('parent', 'GET', '/comms/mail/signatures')).status).toBe(403)
  })

  it('fills {principal_name} with the principal login and {my_name} with the caller', async () => {
    expect((await api('admin', 'PUT', '/comms/mail/signatures/principal', { text: '{principal_name}\nPrincipal' })).status).toBe(200)
    expect((await api('admin', 'PUT', '/comms/mail/signatures/school', { text: 'Sent by {my_name}' })).status).toBe(200)
    const a = (await api('admin', 'GET', '/comms/mail/signatures')).body.items as { key: string; text: string; raw: string }[]
    const p = a.find((x) => x.key === 'principal')!
    expect(p.text).toBe('Farah Finance\nPrincipal')
    expect(p.raw).toBe('{principal_name}\nPrincipal')
    expect(a.find((x) => x.key === 'school')!.text).toBe('Sent by Asha Admin')
  })

  it('adds the person\'s own signature once it has text', async () => {
    const s = (await api('teacher', 'GET', '/comms/mail/settings')).body
    expect((await api('teacher', 'PUT', '/comms/mail/settings', { ...s, signature: 'Tara' })).status).toBe(200)
    const t = (await api('teacher', 'GET', '/comms/mail/signatures')).body.items
    expect(t).toEqual([{ key: 'mine', label: 'My signature', text: 'Tara', raw: 'Tara', editable: false }])
  })
})

describe('the school\'s designed signature', () => {
  it('is off, with no default text, until the school has one', async () => {
    const s = (await api('teacher', 'GET', '/comms/mail/settings')).body
    expect(s.card).toBeNull()
    expect(s.signature_default).toBe('')
  })

  it('gives everyone their name and role without writing any; their own text wins', async () => {
    await E.TENANT_TEST.prepare("INSERT INTO mail_settings (user_id, signature) VALUES ('sig:card', ?)")
      .bind(JSON.stringify({ banner: '1', phone: '9000000000' })).run()
    const a = (await api('admin', 'GET', '/comms/mail/settings')).body
    expect(a.card).toEqual({ banner: '1', phone: '9000000000' })
    expect(a.signature).toBe('')
    expect(a.signature_default.split('\n').slice(0, 2)).toEqual(['Asha Admin', 'Admin'])
    expect(a.signature_default).toContain('Phone: 9000000000')
    const mine = ((await api('admin', 'GET', '/comms/mail/signatures')).body.items as { key: string; text: string }[]).find((x) => x.key === 'mine')
    expect(mine?.text).toBe(a.signature_default)
    const t = ((await api('teacher', 'GET', '/comms/mail/signatures')).body.items as { key: string; text: string }[]).find((x) => x.key === 'mine')
    expect(t?.text).toBe('Tara')
  })
})
