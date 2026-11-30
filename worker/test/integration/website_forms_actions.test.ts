/* Website forms: Put on website, delete and Taking responses are separate
   permissions an admin can hide per login (owner, 2026-11-30). A login with
   only the forms' edit key can build forms but is refused those actions. */
import { describe, it, expect, beforeAll } from 'vitest'
import { seed, api, E, IDS } from './fixture'

describe('website forms per-login actions', () => {
  let formId = ''
  beforeAll(async () => {
    await seed()
    // finance is given only the edit key, before its first sign-in.
    await E.TENANT_TEST.prepare(`INSERT OR IGNORE INTO user_permissions (user_id, institution_id, permission_key, granted_at) VALUES (?, ?, 'comms.website_forms.write', '2026-11-30T00:00:00Z')`)
      .bind(IDS.finance, IDS.school).run()
    const f = await api('admin', 'POST', '/comms/website-forms', { title: 'Actions test' })
    expect(f.status).toBe(201)
    formId = f.body.id
    expect((await api('admin', 'PUT', `/comms/website-forms/${formId}`, { fields: [{ label: 'Name', type: 'text' }, { label: 'Age', type: 'number' }] })).status).toBe(200)
  })

  it('the school admin role holds all three actions', async () => {
    expect((await api('admin', 'PUT', `/comms/website-forms/${formId}`, { is_open: false })).status).toBe(200)
    expect((await api('admin', 'PUT', `/comms/website-forms/${formId}`, { is_open: true })).status).toBe(200)
  })

  it('edit without the toggle permission cannot open or close a form', async () => {
    expect((await api('finance', 'PUT', `/comms/website-forms/${formId}`, { is_open: false })).status).toBe(403)
    // sending the current state is not a change, so it is allowed
    expect((await api('finance', 'PUT', `/comms/website-forms/${formId}`, { is_open: true, title: 'Renamed' })).status).toBe(200)
  })

  it('edit without the delete permission can add questions but not remove one', async () => {
    const cur = (await api('admin', 'GET', `/comms/website-forms/${formId}/responses`)).body.form.fields
    expect((await api('finance', 'PUT', `/comms/website-forms/${formId}`, { fields: [...cur, { label: 'City', type: 'text' }] })).status).toBe(200)
    expect((await api('finance', 'PUT', `/comms/website-forms/${formId}`, { fields: cur.slice(1) })).status).toBe(403)
    expect((await api('finance', 'DELETE', `/comms/website-forms/${formId}`)).status).toBe(403)
  })

  it('the admin can remove a question and delete the form', async () => {
    const cur = (await api('admin', 'GET', `/comms/website-forms/${formId}/responses`)).body.form.fields
    expect((await api('admin', 'PUT', `/comms/website-forms/${formId}`, { fields: cur.slice(1) })).status).toBe(200)
    expect((await api('admin', 'DELETE', `/comms/website-forms/${formId}`)).status).toBe(200)
  })
})
