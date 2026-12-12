/* SMS (communication.sms): the routes exist under the permissions the catalogue expects.
   Reading (setup, sent, balance) needs comms.sms.read; only sending needs comms.sms.write. */
import { describe, it, expect } from 'vitest'
import { Router } from '../../src/router'
import { registerSms } from '../../src/routes/comms/sms'

describe('communication.sms', () => {
  const r = new Router()
  registerSms(r)
  it('reads under comms.sms.read', () => {
    for (const p of ['/api/v1/comms/sms/setup', '/api/v1/comms/sms/sent', '/api/v1/comms/sms/sent/abc', '/api/v1/comms/sms/balance'])
      expect([p, r.match('GET', p)?.route.perm]).toEqual([p, 'comms.sms.read'])
  })
  it('sends under comms.sms.write', () => {
    expect(r.match('POST', '/api/v1/comms/sms/send')?.route.perm).toBe('comms.sms.write')
  })
})
