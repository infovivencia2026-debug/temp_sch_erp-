/* WEBSITE FORMS (owner, 2026-11-05): forms like Google Forms, built here and
   put on the school's website. Two ways in, both landing in
   website_form_responses with the date and time:

   - Embed: the website shows /f/{school}/{form} in an iframe.
   - Direct POST: the website's own form posts to
     /api/v1/public/forms/{school}/{form} (form-encoded, multipart or JSON).
     Every value sent is kept, known field or not; files are stored.

   Staff with institution.read read the responses; institution.settings.write
   builds and closes forms. */
import type { Ctx, Router } from '../../router'
import type { Env } from '../../env'
import { json } from '../../env'
import { HttpError, badRequest, created, forbidden, isUUID, now, ok, readJSON, uuid } from '../../http'
import { can, type Identity } from '../../identity'
import { allTenants, callerAddress, goError, goInternal, goNotFound, rateLimited, type Tenant } from './public_common'
import { baseName, extOf, putObject, refuseSize, refuseUpload, sha256, uploadKey } from '../../services/files'

export const FIELD_TYPES = ['text', 'long_text', 'email', 'phone', 'number', 'date', 'dropdown', 'choice', 'checkbox', 'file'] as const
type FieldType = typeof FIELD_TYPES[number]
/** show_if: the question shows (and is checked) only when another question's answer equals value. */
export interface FormField { key: string; label: string; type: FieldType; required: boolean; options?: string[]; show_if?: { key: string; value: string } }
interface FormRow { id: string; slug: string; title: string; description: string | null; fields: string; submit_label: string | null; thanks_message: string | null; is_open: number; created_at: string; updated_at: string }

/* Opening the forms screen: school readers as before, OR anyone granted the
   forms' own permission — without this a staff member given only Edit on
   Website forms (comms.website_forms.write) could not even open the list, since
   write does not imply institution.read (owner, 2026-11-21). The route guard is
   'auth' and the real check is mayViewForms, so the forms permission counts. */
const READ = 'auth'
function mayViewForms(c: { id: Identity }) {
  if (!can(c.id, 'institution.read') && !can(c.id, 'comms.website_forms.write') && !can(c.id, 'institution.settings.write')) throw forbidden()
}
/* Editing forms: the forms' own permission (owner, 2026-11-21: Edit on Website
   forms for one staff member) or, as before, school settings. */
const WRITE = 'auth'
function mayEditForms(c: { id: Identity }) {
  if (!can(c.id, 'comms.website_forms.write') && !can(c.id, 'institution.settings.write')) throw forbidden()
}
/* Three actions an admin can hide per login (owner, 2026-11-30, Logins &
   access): deleting a form or its questions, and Taking responses on/off.
   (Put on website is a read-only code view, hidden in the screen by
   comms.website_forms.publish.) Each is on top of edit, never instead of it. */
function mayDo(c: { id: Identity }, key: 'comms.website_forms.delete' | 'comms.website_forms.toggle', what: string) {
  if (!can(c.id, key)) throw forbidden(`you cannot ${what}; ask an administrator in Logins & access`)
}
const MAX_FILE = 8 * 1024 * 1024

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'form'

function cleanFields(raw: unknown): FormField[] {
  if (!Array.isArray(raw)) throw badRequest('fields must be a list')
  if (raw.length > 60) throw badRequest('a form can have at most 60 fields')
  const seen = new Set<string>()
  const out: FormField[] = raw.map((f, i) => {
    const o = (f ?? {}) as Record<string, unknown>
    const label = String(o.label ?? '').trim()
    if (!label) throw badRequest(`field ${i + 1} needs a question`)
    const type = String(o.type ?? 'text') as FieldType
    if (!FIELD_TYPES.includes(type)) throw badRequest(`field ${i + 1}: unknown type`)
    let key = slugify(String(o.key ?? '') || label).replace(/-/g, '_')
    while (seen.has(key)) key += '_' + (i + 1)
    seen.add(key)
    const options = type === 'dropdown' || type === 'choice'
      ? (Array.isArray(o.options) ? o.options : []).map((x) => String(x).trim()).filter(Boolean).slice(0, 100)
      : undefined
    if ((type === 'dropdown' || type === 'choice') && !options!.length) throw badRequest(`${label}: add at least one choice`)
    const si = o.show_if as { key?: unknown; value?: unknown } | undefined
    const show_if = si && String(si.key ?? '').trim() && String(si.value ?? '').trim()
      ? { key: String(si.key).trim(), value: String(si.value).trim().slice(0, 200) } : undefined
    return { key, label: label.slice(0, 200), type, required: o.required === true, ...(options ? { options } : {}), ...(show_if ? { show_if } : {}) }
  })
  /* A condition may name a question by its label (one not saved yet, so with
     no key); point it at that question's key. One that names nothing is dropped. */
  for (const f of out) {
    if (!f.show_if) continue
    const to = out.find((o) => o !== f && (o.key === f.show_if!.key || o.label === f.show_if!.key))
    if (to) f.show_if.key = to.key
    else delete f.show_if
  }
  return out
}

const view = (f: FormRow) => ({
  id: f.id, slug: f.slug, title: f.title, description: f.description ?? '', fields: JSON.parse(f.fields) as FormField[],
  submit_label: f.submit_label ?? '', thanks_message: f.thanks_message ?? '', is_open: f.is_open === 1, created_at: f.created_at, updated_at: f.updated_at,
})

async function formOr404(c: Ctx, id: string) {
  if (!isUUID(id)) throw badRequest('invalid form id')
  const f = await c.db.prepare(`SELECT * FROM website_forms WHERE id = ?`).bind(id).first<FormRow>()
  if (!f) throw new HttpError(404, 'that form does not exist')
  return f
}

export function registerWebsiteForms(r: Router): void {
  r.get('/comms/website-forms', READ, async (c) => {
    mayViewForms(c)
    const rows = await c.db.prepare(`SELECT f.*, (SELECT count(*) FROM website_form_responses x WHERE x.form_id = f.id) AS responses,
        (SELECT count(*) FROM website_form_responses x WHERE x.form_id = f.id AND x.is_read = 0) AS unread
        FROM website_forms f ORDER BY COALESCE((SELECT max(x.created_at) FROM website_form_responses x WHERE x.form_id = f.id), f.created_at) DESC`).all<FormRow & { responses: number; unread: number }>()
    // The school's address name, as the public route looks it up (CONTROL's institutions.slug).
    return ok({ school: c.id.institution!.slug, items: rows.results.map((f) => ({ ...view(f), responses: f.responses, unread: f.unread })) })
  })

  r.post('/comms/website-forms', WRITE, async (c) => {
    mayEditForms(c)
    const b = await readJSON(c.req)
    const title = String(b.title ?? '').trim()
    if (!title) throw badRequest('give the form a name')
    let slug = slugify(title), n = 1
    while (await c.db.prepare(`SELECT 1 FROM website_forms WHERE slug = ?`).bind(slug).first()) slug = `${slugify(title).slice(0, 36)}-${++n}`
    const id = uuid(), t = now()
    const fields = b.fields === undefined ? [] : cleanFields(b.fields)
    await c.db.prepare(`INSERT INTO website_forms (id, institution_id, slug, title, fields, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(id, c.id.institution!.id, slug, title.slice(0, 120), JSON.stringify(fields), c.id.userId, t, t).run()
    return created(view(await formOr404(c, id)))
  })

  r.put('/comms/website-forms/{id}', WRITE, async (c) => {
    mayEditForms(c)
    const f = await formOr404(c, c.params.id)
    const b = await readJSON(c.req)
    const title = b.title === undefined ? f.title : String(b.title).trim().slice(0, 120)
    if (!title) throw badRequest('give the form a name')
    const fields = b.fields === undefined ? f.fields : JSON.stringify(cleanFields(b.fields))
    if (b.is_open !== undefined && (b.is_open ? 1 : 0) !== f.is_open) mayDo(c, 'comms.website_forms.toggle', 'open or close this form')
    if (b.fields !== undefined) {
      const kept = new Set((JSON.parse(fields) as FormField[]).map((x) => x.key))
      if ((JSON.parse(f.fields) as FormField[]).some((x) => !kept.has(x.key))) mayDo(c, 'comms.website_forms.delete', 'delete questions')
    }
    const txt = (k: string, cur: string | null, max: number) => b[k] === undefined ? cur : (String(b[k] ?? '').trim().slice(0, max) || null)
    await c.db.prepare(`UPDATE website_forms SET title = ?, description = ?, fields = ?, submit_label = ?, thanks_message = ?, is_open = ?, updated_at = ? WHERE id = ?`)
      .bind(title, txt('description', f.description, 2000), fields, txt('submit_label', f.submit_label, 40), txt('thanks_message', f.thanks_message, 500),
        b.is_open === undefined ? f.is_open : (b.is_open ? 1 : 0), now(), f.id).run()
    return ok(view(await formOr404(c, f.id)))
  })

  r.get('/comms/website-forms/{id}/responses', READ, async (c) => {
    mayViewForms(c)
    const f = await formOr404(c, c.params.id)
    const rows = await c.db.prepare(`SELECT id, data, files, source, page_url, is_read, created_at FROM website_form_responses WHERE form_id = ? ORDER BY created_at DESC LIMIT 2000`)
      .bind(f.id).all<{ id: string; data: string; files: string; source: string; page_url: string | null; is_read: number; created_at: string }>()
    return ok({
      form: view(f),
      items: rows.results.map((x) => ({ id: x.id, data: JSON.parse(x.data), files: JSON.parse(x.files), source: x.source, page_url: x.page_url ?? '', is_read: x.is_read === 1, created_at: x.created_at })),
    })
  })

  /* Delete a form with all its responses, or one response. Their files are
     marked deleted, so no link to them opens again. */
  r.del('/comms/website-forms/{id}', WRITE, async (c) => {
    mayEditForms(c)
    mayDo(c, 'comms.website_forms.delete', 'delete this form')
    const f = await formOr404(c, c.params.id)
    await c.db.batch([
      c.db.prepare(`UPDATE files SET deleted_at = ? WHERE owner_type = 'website_form_response' AND owner_id IN (SELECT id FROM website_form_responses WHERE form_id = ?)`).bind(now(), f.id),
      c.db.prepare(`DELETE FROM website_form_responses WHERE form_id = ?`).bind(f.id),
      c.db.prepare(`DELETE FROM website_forms WHERE id = ?`).bind(f.id),
    ])
    return ok({ deleted: true })
  })

  r.del('/comms/website-forms/{id}/responses/{rid}', WRITE, async (c) => {
    mayEditForms(c)
    const f = await formOr404(c, c.params.id)
    if (!isUUID(c.params.rid)) throw badRequest('invalid response id')
    const res = await c.db.batch([
      c.db.prepare(`UPDATE files SET deleted_at = ? WHERE owner_type = 'website_form_response' AND owner_id = ?`).bind(now(), c.params.rid),
      c.db.prepare(`DELETE FROM website_form_responses WHERE id = ? AND form_id = ?`).bind(c.params.rid, f.id),
    ])
    if (!res[1].meta.changes) throw new HttpError(404, 'that response does not exist')
    return ok({ deleted: true })
  })

  /* One application read: the form's "new" count drops by one (owner, 2026-11-10). */
  r.post('/comms/website-forms/{id}/responses/{rid}/read', READ, async (c) => {
    mayViewForms(c)
    const f = await formOr404(c, c.params.id)
    await c.db.prepare(`UPDATE website_form_responses SET is_read = 1 WHERE form_id = ? AND id = ?`).bind(f.id, c.params.rid).run()
    return ok({ ok: true })
  })

  /* SHORTCUTS (owner, 2026-11-16: "select few applications and dump them in a
     shortcut, like Snapchat"). Named groups of responses, one list per form,
     kept in module_settings so no new table is needed. */
  const shortcutKey = (formId: string) => `wf_shortcuts:${formId}`
  r.get('/comms/website-forms/{id}/shortcuts', READ, async (c) => {
    mayViewForms(c)
    const f = await formOr404(c, c.params.id)
    const row = await c.db.prepare(`SELECT config FROM module_settings WHERE module = ?`).bind(shortcutKey(f.id)).first<{ config: string | null }>()
    let items: unknown = []
    try { items = JSON.parse(row?.config || '{}').items ?? [] } catch { items = [] }
    return ok({ items })
  })
  r.put('/comms/website-forms/{id}/shortcuts', READ, async (c) => {
    mayViewForms(c)
    const f = await formOr404(c, c.params.id)
    const b = await readJSON<{ items?: { id?: unknown; name?: unknown; ids?: unknown }[] }>(c.req)
    if (!Array.isArray(b.items) || b.items.length > 50) throw badRequest('items is a list of at most 50 shortcuts')
    const items = b.items.map((s) => {
      const name = String(s.name ?? '').trim().slice(0, 40)
      if (!name) throw badRequest('every shortcut needs a name')
      const ids = Array.isArray(s.ids) ? [...new Set(s.ids.map(String).filter(isUUID))].slice(0, 2000) : []
      return { id: isUUID(String(s.id)) ? String(s.id) : uuid(), name, ids }
    })
    const config = JSON.stringify({ items })
    await c.db.prepare(`INSERT INTO module_settings (institution_id, module, enabled, config) VALUES (?, ?, 1, ?)
        ON CONFLICT (institution_id, module) DO UPDATE SET config = excluded.config`).bind(c.id.institution!.id, shortcutKey(f.id), config).run()
    return ok({ items })
  })

  r.post('/comms/website-forms/{id}/responses/read', READ, async (c) => {
    mayViewForms(c)
    const f = await formOr404(c, c.params.id)
    await c.db.prepare(`UPDATE website_form_responses SET is_read = 1 WHERE form_id = ? AND is_read = 0`).bind(f.id).run()
    return ok({ ok: true })
  })
}

/* ---- public: GET the form, POST a response ---------------------------- */

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type' }
const withCors = (res: Response) => { for (const [k, v] of Object.entries(CORS)) res.headers.set(k, v); return res }

async function findForm(env: Env, school: string, form: string): Promise<{ t: Tenant; f: FormRow } | null> {
  const s = school.toLowerCase(), slug = form.toLowerCase()
  for (const t of await allTenants(env)) {
    if (t.inst.slug.toLowerCase() !== s) continue
    const f = await t.db.prepare(`SELECT * FROM website_forms WHERE slug = ?`).bind(slug).first<FormRow>()
    return f ? { t, f } : null
  }
  return null
}

type Incoming = { values: Record<string, string>; files: { key: string; file: File }[]; meta: Record<string, string> }

async function readIncoming(req: Request): Promise<Incoming> {
  const type = req.headers.get('content-type') ?? ''
  const out: Incoming = { values: {}, files: [], meta: {} }
  const put = (k: string, v: string) => {
    if (k.startsWith('_')) { out.meta[k] = v; return }
    out.values[k] = out.values[k] ? `${out.values[k]}, ${v}` : v
  }
  if (type.includes('application/json')) {
    const b = await req.json().catch(() => null) as Record<string, unknown> | null
    if (!b || typeof b !== 'object') throw new Error('bad_json')
    for (const [k, v] of Object.entries(b)) put(k, Array.isArray(v) ? v.map(String).join(', ') : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? ''))
    return out
  }
  const form = await req.formData()
  for (const [k, v] of form.entries()) {
    if (typeof v === 'string') put(k, v)
    else if ((v as File).size > 0) out.files.push({ key: k, file: v as File })
  }
  return out
}

const fieldKeyOf = (k: string) => k.trim().slice(0, 80)

export async function handlePublicWebsiteForms(env: Env, req: Request, path: string): Promise<Response | null> {
  if (path === '/api/v1/public/forms/embed.js' && req.method === 'GET') {
    return new Response(EMBED_JS, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300', ...CORS } })
  }
  const m = /^\/api\/v1\/public\/forms\/([^/]+)\/([^/]+)$/.exec(path)
  if (!m) return null
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  try {
    const found = await findForm(env, decodeURIComponent(m[1]), decodeURIComponent(m[2]))
    if (!found) return withCors(goNotFound())
    const { t, f } = found
    const fields = JSON.parse(f.fields) as FormField[]
    if (req.method === 'GET') {
      return withCors(json({ school_name: t.inst.name, color: t.inst.primary_color || '#1e3a8a', title: f.title, description: f.description ?? '', fields, is_open: f.is_open === 1,
        submit_label: f.submit_label || 'Submit', thanks_message: f.thanks_message || 'Thank you. Your response has been received.' }))
    }
    if (req.method !== 'POST') return null
    if (f.is_open !== 1) return withCors(goError(409, 'form_closed', 'This form is not taking responses now.'))
    const limited = await rateLimited(env, 'public_website_form', 600, 10, callerAddress(req), 'too many responses from this connection. Please wait a few minutes and try again.')
    if (limited) return withCors(limited)
    let inc: Incoming
    try { inc = await readIncoming(req) } catch { return withCors(goError(400, 'bad_request', 'could not read the form. Is a file larger than 8 MB?')) }
    // A bot fills every box it sees; a person never sees this one.
    if ((inc.meta._gotcha ?? '').trim() !== '') return withCors(json({ ok: true }, 201))
    const source = inc.meta._source === 'embed' ? 'embed' : 'post'

    const problems: string[] = []
    const data: Record<string, string> = {}
    for (const [k, v] of Object.entries(inc.values)) { const key = fieldKeyOf(k); if (key) data[key] = v.slice(0, 5000) }
    if (Object.keys(data).length > 100) return withCors(goError(400, 'too_many_fields', 'too many fields sent'))
    /* A website's own form (a direct POST) has its own questions and checks
       them itself; its names need not match ours (Yajur careers, 2026-11-06),
       so only our embedded form is held to our questions. */
    for (const fd of source === 'embed' ? fields : []) {
      // A question hidden by its condition is not asked, so not required.
      if (fd.show_if && (data[fd.show_if.key] ?? '').trim() !== fd.show_if.value) continue
      const v = (data[fd.key] ?? '').trim()
      const hasFile = inc.files.some((x) => x.key === fd.key)
      if (fd.type === 'file') { if (fd.required && !hasFile) problems.push(`${fd.label} is required`); continue }
      if (fd.type === 'checkbox') { if (fd.required && !/^(true|on|yes|1)$/i.test(v)) problems.push(`Tick: ${fd.label}`); continue }
      if (!v) { if (fd.required) problems.push(`${fd.label} is required`); continue }
      if (fd.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) problems.push(`${fd.label}: give a valid email address`)
      if (fd.type === 'phone' && v.replace(/\D/g, '').length < 10) problems.push(`${fd.label}: give a 10-digit number`)
      if (fd.type === 'number' && Number.isNaN(Number(v))) problems.push(`${fd.label}: give a number`)
      if ((fd.type === 'dropdown' || fd.type === 'choice') && fd.options && !fd.options.includes(v)) problems.push(`${fd.label}: choose one of the options`)
    }
    if (!Object.keys(data).length && !inc.files.length) problems.push('The form is empty')
    if (inc.files.length > 10) problems.push('At most 10 files')
    for (const x of inc.files) {
      const ext = extOf(baseName(x.file.name)).toLowerCase()
      const bad = x.file.size > MAX_FILE ? `${x.key}: files must be 8 MB or smaller` : refuseUpload(ext, x.file.type || 'application/octet-stream') || refuseSize(x.file.size)
      if (bad) problems.push(bad)
    }
    if (problems.length) return withCors(goError(400, 'validation_failed', problems.join('. ') + '.', { details: problems }))

    /* Same answers sent again within 10 minutes (Submit tapped many times,
       owner 2026-12-24) are kept once; the visitor still sees the thanks. */
    const dup = !inc.files.length && !(inc.meta._replaces ?? '').trim() && !!(await t.db.prepare(`SELECT 1 FROM website_form_responses WHERE form_id = ? AND data = ? AND created_at > ? LIMIT 1`)
      .bind(f.id, JSON.stringify(data), new Date(Date.now() - 600000).toISOString()).first())
    const inst = t.inst.id, ts = new Date().toISOString(), respId = uuid()
    const stmts: D1PreparedStatement[] = []
    const stored: { key: string; file_id: string; name: string; size: number }[] = []
    for (const x of inc.files) {
      const name = baseName(x.file.name.trim()) || 'file', ext = extOf(name).toLowerCase(), type = x.file.type || 'application/octet-stream'
      const bytes = await x.file.arrayBuffer(), fileId = uuid(), key = uploadKey(inst, fileId, ext)
      await putObject(env, key, bytes, type)
      stmts.push(t.db.prepare(`INSERT INTO files (id, institution_id, object_key, original_name, content_type, size_bytes, checksum_sha256, owner_type, owner_id, purpose, created_at)
          VALUES (?,?,?,?,?,?,?,'website_form_response',?,'website_form',?)`).bind(fileId, inst, key, name, type, bytes.byteLength, await sha256(bytes), respId, ts))
      stored.push({ key: fieldKeyOf(x.key), file_id: fileId, name, size: bytes.byteLength })
    }
    const page = (inc.meta._page || req.headers.get('referer') || '').slice(0, 500) || null
    /* A two-step website form (Yajur Fellowship, owner 2026-11-17: "if they
       complete full show them as one") first sends the short answers, then the
       full set naming the first response in _replaces. The short one is removed
       so a finished applicant is one row; someone who stops after step one still
       shows. Only a recent, file-less response of this form whose every answer is
       repeated in the full one can be replaced, so a guessed id cannot remove
       anyone else's response. */
    const rep = (inc.meta._replaces ?? '').trim()
    /* A scored online test (Yajur Quest, owner 2026-11-20) sends the student's
       registration once and then their progress and score under the same test
       code. That rewrites the student's one row in place, at any age, so the
       school sees one line per student and shortcuts keep pointing at it. Only
       a file-less response of this form carrying the very same test code can
       be rewritten, so a guessed id cannot touch anyone else's row. */
    const code = (data.test_code ?? '').trim()
    if (/^[0-9a-f-]{36}$/i.test(rep) && code && !inc.files.length) {
      const old = await t.db.prepare(`SELECT data, files FROM website_form_responses WHERE id = ? AND form_id = ?`).bind(rep, f.id).first<{ data: string; files: string }>()
      const od = old ? (JSON.parse(old.data || '{}') as Record<string, string>) : {}
      if (old && (JSON.parse(old.files || '[]') as unknown[]).length === 0 && (od.test_code ?? '').trim() === code) {
        await t.db.prepare(`UPDATE website_form_responses SET data = ? WHERE id = ? AND form_id = ?`).bind(JSON.stringify({ ...od, ...data }), rep, f.id).run()
        return withCors(json({ ok: true, id: rep, updated: true }, 200))
      }
    }
    let again = false
    if (/^[0-9a-f-]{36}$/i.test(rep)) {
      const old = await t.db.prepare(`SELECT data, files, created_at FROM website_form_responses WHERE id = ? AND form_id = ?`).bind(rep, f.id).first<{ data: string; files: string; created_at: string }>()
      if (old && (JSON.parse(old.files || '[]') as unknown[]).length === 0 && Date.now() - Date.parse(old.created_at) < 86400000) {
        const od = JSON.parse(old.data || '{}') as Record<string, string>
        const same = Object.entries(od).every(([k, v]) => k === 'application_stage' || (data[k] ?? '').trim() === String(v).trim())
        if (same) { again = true; stmts.push(t.db.prepare(`DELETE FROM website_form_responses WHERE id = ? AND form_id = ?`).bind(rep, f.id)) }
      }
    }
    stmts.push(t.db.prepare(`INSERT INTO website_form_responses (id, institution_id, form_id, data, files, source, page_url, ip, created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
      .bind(respId, inst, f.id, JSON.stringify(data), JSON.stringify(stored), source, page, callerAddress(req).slice(0, 64), ts))
    const who = data[fields.find((x) => x.type === 'text')?.key ?? ''] || data.name || data.full_name || 'Someone'
    /* ONE CARD PER FORM (owner, 2026-11-10: "any notification from careers
       only show as 1 message"). A new response replaces the open card for
       that form with one counting them all: "3 new responses: Careers".
       The number is the responses not yet opened (owner, 2026-12-11: the card
       said 41 while 18 waited). It used to add up every alert since the card
       was last cleared, so a student restarting the test counted again. */
    const holders = await t.db.prepare(`SELECT u.id FROM users u WHERE u.status = 'active' AND (
        EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id AND rp.permission_key IN (?1, ?2))
        OR EXISTS (SELECT 1 FROM user_permissions up WHERE up.user_id = u.id AND up.permission_key IN (?1, ?2)))`)
      /* The real permission keys: WRITE became the 'auth' placeholder on 21 Nov,
         and nobody holds 'auth', so no form sent a notification after that. */
      .bind('comms.website_forms.write', 'institution.settings.write').all<{ id: string }>()
    const one = `New response: ${f.title}`, many = ` new responses: ${f.title}`
    /* The same student sending the same details again replaces their row: no new alert. */
    for (const h of again ? [] : holders.results) {
      const nid = crypto.randomUUID()
      stmts.push(t.db.prepare(`INSERT INTO notifications (id, institution_id, user_id, kind, title, body, link, source_kind, source_id, created_at)
          SELECT ?1, ?2, ?3, 'website_form', CASE WHEN c = 0 THEN ?4 ELSE (c + 1) || ?5 END, ?6, CASE WHEN c = 0 THEN ?10 ELSE ?9 END, 'website_form_response', ?7, ?8
          FROM (SELECT MAX(COUNT(*) - 1, 0) c FROM website_form_responses WHERE form_id = ?11 AND is_read = 0)`)
        .bind(nid, inst, h.id, one, many, `Latest: ${who} filled the ${f.title} form on the website.`, respId, ts,
          // One response opens it; several open the form's responses (2026-12-09).
          `/go/website_forms?form=${f.id}&tab=responses`, `/go/website_forms?form=${f.id}&tab=responses&r=${respId}`, f.id))
      stmts.push(t.db.prepare(`UPDATE notifications SET dismissed_at = ?3, read_at = COALESCE(read_at, ?3)
          WHERE user_id = ?1 AND kind = 'website_form' AND dismissed_at IS NULL AND id <> ?2 AND (title = ?4 OR title LIKE '%' || ?5)`)
        .bind(h.id, nid, ts, one, many))
    }
    if (!dup) await t.db.batch(stmts)

    const thanks = f.thanks_message || 'Thank you. Your response has been received.'
    // A plain HTML form with no script: send the visitor back, or show the thanks.
    const wantsHtml = !(req.headers.get('content-type') ?? '').includes('json') && (req.headers.get('accept') ?? '').includes('text/html')
    if (wantsHtml) {
      const back = inc.meta._redirect
      if (back && /^https?:\/\//.test(back)) return Response.redirect(back, 303)
      return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(f.title)}</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:560px;margin:15vh auto;padding:0 16px;text-align:center"><h1 style="font-size:22px">${esc(f.title)}</h1><p>${esc(thanks)}</p></body>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } })
    }
    return withCors(json({ ok: true, id: respId, received_at: ts, message: thanks }, 201))
  } catch {
    return withCors(goInternal())
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!))

/* THE SCRIPT EMBED (owner, 2026-11-05: "all style should be how their UI is").
   An iframe cannot take the website's styles, so this draws the questions as
   plain HTML inside the website's own page: its fonts, inputs and buttons
   style them. Answers post to the same public address.

     <div data-xulo-form="https://host/api/v1/public/forms/{school}/{form}"></div>
     <script src="https://host/api/v1/public/forms/embed.js" async></script>

   Every element carries an xf- class for a website that wants to style it more. */
const EMBED_JS = `(function(){
function el(t,a,c){var e=document.createElement(t);for(var k in a||{}){if(k==='text')e.textContent=a[k];else e.setAttribute(k,a[k])}(c||[]).forEach(function(x){e.appendChild(x)});return e}
function draw(box){
  var url=box.getAttribute('data-xulo-form');if(!url||box.__xf)return;box.__xf=1;
  fetch(url).then(function(r){return r.json()}).then(function(d){
    if(!d||!d.fields){box.textContent='This form could not be loaded.';return}
    if(!d.is_open){box.appendChild(el('p',{'class':'xf-closed',text:'This form is not taking responses now.'}));return}
    var f=el('form',{'class':'xf-form',novalidate:''});
    d.fields.forEach(function(q,i){
      var id='xf-'+q.key+'-'+Math.random().toString(36).slice(2,7),w=el('div',{'class':'xf-field xf-'+q.type});
      var star=q.required?' *':'';
      if(q.type==='checkbox'){var cb=el('input',{type:'checkbox',id:id,name:q.key,value:'true'});if(q.required)cb.required=true;w.appendChild(el('label',{'for':id},[cb,document.createTextNode(' '+q.label+star)]))}
      else{
        w.appendChild(el('label',{'for':id,text:q.label+star}));var inp;
        if(q.type==='long_text')inp=el('textarea',{id:id,name:q.key,rows:'4'});
        else if(q.type==='dropdown'){inp=el('select',{id:id,name:q.key},[el('option',{value:'',text:'Select'})]);(q.options||[]).forEach(function(o){inp.appendChild(el('option',{value:o,text:o}))})}
        else if(q.type==='choice'){inp=null;var g=el('div',{'class':'xf-choices',role:'radiogroup'});(q.options||[]).forEach(function(o,k){var r=el('input',{type:'radio',name:q.key,value:o,id:id+'-'+k});if(q.required&&!k)r.required=true;g.appendChild(el('label',{'for':id+'-'+k,'class':'xf-choice'},[r,document.createTextNode(' '+o)]))});w.appendChild(g)}
        else if(q.type==='file')inp=el('input',{id:id,name:q.key,type:'file',accept:'.pdf,.doc,.docx,.jpg,.jpeg,.png,.webp'});
        else inp=el('input',{id:id,name:q.key,type:q.type==='phone'?'tel':q.type==='text'?'text':q.type});
        if(inp){if(q.required)inp.required=true;w.appendChild(inp)}}
      if(q.show_if)w.setAttribute('data-show-if',JSON.stringify(q.show_if));
      f.appendChild(w)});
    function sync(){var v={};new FormData(f).forEach(function(x,k){if(typeof x==='string')v[k]=x});
      f.querySelectorAll('[data-show-if]').forEach(function(w){var c=JSON.parse(w.getAttribute('data-show-if')),on=(v[c.key]||'')===c.value;
        w.style.display=on?'':'none';w.querySelectorAll('input,select,textarea').forEach(function(i){i.disabled=!on})})}
    f.addEventListener('change',sync);f.addEventListener('input',sync);
    var msg=el('p',{'class':'xf-message',role:'status'}),btn=el('button',{type:'submit','class':'xf-submit',text:d.submit_label||'Submit'});
    f.appendChild(msg);f.appendChild(btn);sync();
    f.addEventListener('submit',function(e){e.preventDefault();
      if(f.reportValidity&&!f.reportValidity())return;
      var fd=new FormData(f);d.fields.forEach(function(q){if(q.type==='checkbox'&&!fd.has(q.key))fd.append(q.key,'false')});
      fd.append('_source','embed');fd.append('_page',location.href);btn.disabled=true;msg.textContent='Sending...';
      fetch(url,{method:'POST',body:fd}).then(function(r){return r.json().then(function(b){return{ok:r.ok,b:b}})}).then(function(x){
        if(!x.ok)throw new Error((x.b&&x.b.error&&x.b.error.message)||'Could not send. Please try again.');
        box.innerHTML='';box.appendChild(el('p',{'class':'xf-thanks',text:x.b.message||d.thanks_message}))
      }).catch(function(err){msg.textContent=err.message;btn.disabled=false})});
    box.appendChild(f)
  }).catch(function(){box.textContent='This form could not be loaded.'})}
function all(){var l=document.querySelectorAll('[data-xulo-form]');for(var i=0;i<l.length;i++)draw(l[i])}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',all);else all()
})();`
