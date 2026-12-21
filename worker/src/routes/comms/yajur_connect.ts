/* Yajur Connect (communication.yajur_connect): two-way WhatsApp chat with
   parents. Read comms.connect.read (the list, a thread, the auto-replies);
   write comms.connect.write (reply, assign, label, resolve, auto-replies).

   What parents send arrives through the WhatsApp webhook
   (comms/message_webhooks.ts -> services/wa_connect.ts). A reply is never
   sent from here: it is queued with queueMessage, and dispatch applies the
   school's recipient guard and opt-outs like any other message. Free text is
   accepted only within 24 hours of the parent's last message (WhatsApp's
   service window); after that, only an approved template. */
import type { Ctx, Router } from '../../router'
import { reply } from '../../router'
import { can } from '../../identity'
import { HttpError, badRequest, isUUID, like, now, ok, readJSON, uuid } from '../../http'
import { loadGuard, permits } from '../admin/msg_guard'
import { MessagingError, kickDispatch, openSecretEnv, queueMessage, scopeOf } from '../../services/messaging'
import { CONNECT_SOURCE, queueChatText, recordOutbound } from '../../services/wa_connect'
import { cleanImage, connectLabel } from '../../services/wa_send'
import { keepFile, metaFile, savedPicture, waAuth } from '../../services/wa_media'
import { registerYajurConnectSend } from './yajur_connect_send'
import { registerYajurConnectLog } from './yajur_connect_log'
import { registerYajurConnectOverview } from './yajur_connect_overview'
import { registerYajurConnectPeople } from './yajur_connect_people'
import { registerYajurConnectInsights } from './yajur_connect_insights'
import { registerYajurConnectEvents } from './yajur_connect_events'
import { liveNames, registerYajurConnectTemplates } from './yajur_connect_templates'
import type {
  ConnectAutoReply, ConnectAutoReplyBody, ConnectContact, ConnectConversation, ConnectMatch, ConnectMessage, ConnectState, ConnectTemplate,
} from '@shared/api/feature_yajur_connect'

const READ = 'comms.connect.read', WRITE = 'comms.connect.write'
const WINDOW_MS = 24 * 3600_000
const MATCHES: ConnectMatch[] = ['exact', 'starts', 'contains']

interface ConvRow {
  id: string; phone: string; profile_name: string | null; guardian_id: string | null; student_id: string | null; assigned_to: string | null
  labels: string; state: ConnectState; unread: number; last_inbound_at: string | null; last_message_at: string | null; last_preview: string | null
  guardian_name: string | null; student_name: string | null; assigned_name: string | null
  lm_dir?: string | null; lm_kind?: string | null; lm_media?: string | null; lm_text?: string | null
}

const CONV_SELECT = `SELECT c.*, g.full_name AS guardian_name,
    trim(s.first_name || ' ' || coalesce(nullif(trim(s.middle_name), '') || ' ', '') || coalesce(s.last_name, '')) AS student_name, u.full_name AS assigned_name,
    (SELECT m.direction FROM wa_messages m WHERE m.conversation_id = c.id AND m.kind <> 'reaction' ORDER BY m.at DESC LIMIT 1) AS lm_dir,
    (SELECT m.kind FROM wa_messages m WHERE m.conversation_id = c.id AND m.kind <> 'reaction' ORDER BY m.at DESC LIMIT 1) AS lm_kind,
    (SELECT m.media_name FROM wa_messages m WHERE m.conversation_id = c.id AND m.kind <> 'reaction' ORDER BY m.at DESC LIMIT 1) AS lm_media,
    (SELECT m.text FROM wa_messages m WHERE m.conversation_id = c.id AND m.kind <> 'reaction' ORDER BY m.at DESC LIMIT 1) AS lm_text
  FROM wa_conversations c
  LEFT JOIN guardians g ON g.id = c.guardian_id
  LEFT JOIN students s ON s.id = c.student_id
  LEFT JOIN users u ON u.id = c.assigned_to`

/* A READABLE LAST LINE (owner, 2026-11-23: the list showed "24/11/2026 ·
   Guru Nanak Jayanti · 25/11/2026", a template's raw values). The school's
   own template message reads as "You: Holiday notice"; anything else as sent. */
export function readablePreview(last: { dir: string | null; kind: string | null; media: string | null; text: string | null } | null, fallback: string | null): string | null {
  if (!last || !last.dir) return fallback
  const mine = last.dir === 'out'
  if (last.kind === 'template') {
    let name = ''
    if (last.media?.startsWith('tpl:')) { try { name = String((JSON.parse(last.media.slice(4)) as { n?: string }).n ?? '') } catch { /* as stored */ } }
    const nice = name ? name.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : 'Template message'
    return (mine ? 'You: ' : '') + nice
  }
  const t = (last.text ?? '').replace(/\s+/g, ' ').trim()
  return t ? (mine ? 'You: ' : '') + t : fallback
}

function labelsOf(raw: string): string[] {
  try { const v = JSON.parse(raw) as unknown; return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [] } catch { return [] }
}

const viewConv = (r: ConvRow): ConnectConversation => ({
  id: r.id, phone: r.phone, name: r.guardian_name || r.student_name || r.profile_name || '+' + r.phone, profile_name: r.profile_name,
  guardian_id: r.guardian_id, student_id: r.student_id, student_name: r.student_name || null, assigned_to: r.assigned_to,
  assigned_name: r.assigned_name, labels: labelsOf(r.labels), state: r.state, unread: r.unread, last_inbound_at: r.last_inbound_at,
  last_message_at: r.last_message_at,
  last_preview: readablePreview({ dir: r.lm_dir ?? null, kind: r.lm_kind ?? null, media: r.lm_media ?? null, text: r.lm_text ?? null }, r.last_preview),
})

async function convOr404(c: Ctx): Promise<ConvRow> {
  const id = c.params.id
  if (!isUUID(id)) throw badRequest('invalid conversation id')
  const r = await c.db.prepare(`${CONV_SELECT} WHERE c.id = ?`).bind(id).first<ConvRow>()
  if (!r) throw new HttpError(404, 'that conversation does not exist')
  return r
}

interface MsgRow {
  id: string; direction: 'in' | 'out'; kind: string; text: string | null; media_id: string | null; media_mime: string | null; media_name: string | null
  reply_to_wa_id: string | null; wa_id: string | null; status: string | null; log_status: string | null; log_error: string | null; log_send_after: string | null; log_sent_at: string | null
  sent_by_name: string | null; auto_reply_id: string | null; at: string
}
const viewMsg = (m: MsgRow): ConnectMessage => ({
  id: m.id, direction: m.direction, kind: m.kind, text: m.text, media_id: m.media_id, media_mime: m.media_mime, media_name: m.media_name,
  reply_to_wa_id: m.reply_to_wa_id, wa_id: m.wa_id, status: m.log_status ?? m.status ?? '', error: m.log_error, send_after: m.log_send_after ?? null, sent_at: m.log_sent_at ?? null,
  sent_by_name: m.sent_by_name, auto_reply: !!m.auto_reply_id, at: m.at,
})
const MSG_SELECT = `SELECT m.*, ml.status AS log_status, ml.error AS log_error, ml.send_after AS log_send_after, ml.sent_at AS log_sent_at, u.full_name AS sent_by_name
  FROM wa_messages m LEFT JOIN message_log ml ON ml.id = m.message_log_id LEFT JOIN users u ON u.id = m.sent_by`

const windowEnds = (lastIn: string | null) => (lastIn ? Date.parse(lastIn) + WINDOW_MS : 0)

/** The guard and opt-outs are applied at dispatch; this only says whether the guard will hold this number. */
async function guardHolds(c: Ctx, phone: string): Promise<boolean> {
  return !permits(await loadGuard(c), 'whatsapp', '+' + phone)[0]
}

async function testNumbers(c: Ctx): Promise<number> {
  return [...(await loadGuard(c)).allowed].filter((k) => k.startsWith('phone:')).length
}

/** The blanks a template has: its wa_params list, else the {{names}} in its wording. */
function paramsOf(waParams: string | null, body: string | null): string[] {
  try { const p = JSON.parse(waParams ?? ''); if (Array.isArray(p) && p.length) return p.map(String) } catch { /* the wording instead */ }
  return [...new Set([...String(body ?? '').matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]))]
}

async function templates(c: Ctx): Promise<ConnectTemplate[]> {
  const live = await liveNames(c)
  const r = await c.db.prepare(`SELECT code, wa_template_name, body, wa_params, coalesce(has_image_header, 0) AS has_image_header FROM message_templates WHERE channel = 'whatsapp' AND is_active = 1
      AND trim(coalesce(wa_template_name, '')) <> '' AND substr(code, 1, 8) = 'connect_' ORDER BY code`).all<{ code: string; wa_template_name: string; body: string | null; wa_params: string | null; has_image_header: number }>()
  return r.results.filter((t) => !live || live.has(t.wa_template_name.trim()))
    .map((t) => ({ code: t.code, name: connectLabel(t.code), params: paramsOf(t.wa_params, t.body), body: t.body ?? '', has_image_header: t.has_image_header === 1 }))
}

async function contactOf(c: Ctx, conv: ConvRow): Promise<ConnectContact> {
  const g = conv.guardian_id ? await c.db.prepare(`SELECT id, full_name, relation, phone, email FROM guardians WHERE id = ?`).bind(conv.guardian_id)
    .first<{ id: string; full_name: string; relation: string; phone: string | null; email: string | null }>() : null
  const s = conv.student_id ? await c.db.prepare(`SELECT st.id, trim(st.first_name || ' ' || coalesce(nullif(trim(st.middle_name), '') || ' ', '') || coalesce(st.last_name, '')) AS name, st.admission_no,
        (SELECT cl.name || ' ' || se.name FROM enrollments en JOIN classes cl ON cl.id = en.class_id JOIN sections se ON se.id = en.section_id
          WHERE en.student_id = st.id AND en.status = 'active' ORDER BY en.enrolled_on DESC LIMIT 1) AS class_section
      FROM students st WHERE st.id = ?`).bind(conv.student_id).first<{ id: string; name: string; admission_no: string; class_section: string | null }>() : null
  return {
    guardian: g ? { id: g.id, name: g.full_name, relation: g.relation, phone: g.phone, email: g.email } : null,
    student: s ? { id: s.id, name: s.name, admission_no: s.admission_no, class_section: s.class_section } : null,
  }
}

function cleanRule(b: Partial<ConnectAutoReplyBody>, partial: boolean): Partial<ConnectAutoReplyBody> {
  const out: Partial<ConnectAutoReplyBody> = {}
  if (!partial || b.match_type !== undefined) {
    if (!MATCHES.includes(b.match_type as ConnectMatch)) throw badRequest('match must be exact, starts or contains')
    out.match_type = b.match_type
  }
  if (!partial || b.keyword !== undefined) {
    const k = String(b.keyword ?? '').trim()
    if (!k) throw badRequest('give the keyword the parent types')
    if (k.length > 60) throw badRequest('a keyword is at most 60 characters')
    out.keyword = k
  }
  if (!partial || b.reply !== undefined) {
    const r = String(b.reply ?? '').trim()
    if (!r) throw badRequest('write the reply to send')
    if (r.length > 1000) throw badRequest('a reply is at most 1000 characters')
    out.reply = r
  }
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') throw badRequest('enabled is true or false')
    out.enabled = b.enabled
  }
  return out
}

interface RuleRow { id: string; match_type: ConnectMatch; keyword: string; reply: string; enabled: number; position: number }
const viewRule = (r: RuleRow): ConnectAutoReply => ({ id: r.id, match_type: r.match_type, keyword: r.keyword, reply: r.reply, enabled: r.enabled === 1, position: r.position })

async function ruleOr404(c: Ctx): Promise<RuleRow> {
  if (!isUUID(c.params.id)) throw badRequest('invalid auto-reply id')
  const r = await c.db.prepare(`SELECT * FROM wa_autoreplies WHERE id = ?`).bind(c.params.id).first<RuleRow>()
  if (!r) throw new HttpError(404, 'that auto-reply does not exist')
  return r
}

const notQueued = (e: unknown): never => {
  if (e instanceof MessagingError) throw new HttpError(409, e.message, { code: e.code })
  throw e
}

export function registerYajurConnect(r: Router): void {
  // Sending first: its fixed paths (send, campaigns, schedules) must win over /{id}.
  registerYajurConnectSend(r)
  registerYajurConnectLog(r, READ)
  registerYajurConnectOverview(r, READ)
  registerYajurConnectPeople(r, WRITE)
  registerYajurConnectInsights(r, READ)
  registerYajurConnectEvents(r, WRITE)
  registerYajurConnectTemplates(r)
  r.typed('GET /comms/yajur-connect', READ, async (c) => {
    const q = (c.url.searchParams.get('q') ?? '').trim().slice(0, 80)
    const state = c.url.searchParams.get('state') ?? 'open'
    if (!['open', 'resolved', 'all'].includes(state)) throw badRequest('state must be open, resolved or all')
    const where: string[] = [], args: unknown[] = []
    if (state !== 'all') { where.push('c.state = ?'); args.push(state) }
    if (c.url.searchParams.get('mine') === '1') { where.push('c.assigned_to = ?'); args.push(c.id.userId) }
    // Parent inbox filters as the original app has them: Unassigned, and Others (assigned to someone else).
    const who = c.url.searchParams.get('who')
    if (who === 'unassigned') where.push('c.assigned_to IS NULL')
    else if (who === 'others') { where.push('c.assigned_to IS NOT NULL AND c.assigned_to <> ?'); args.push(c.id.userId) }
    if (q) {
      const digits = q.replace(/[^0-9]/g, '')
      where.push(`(g.full_name LIKE ? ESCAPE '\\' OR s.first_name || ' ' || coalesce(nullif(trim(s.middle_name), '') || ' ', '') || coalesce(s.last_name, '') LIKE ? ESCAPE '\\' OR c.profile_name LIKE ? ESCAPE '\\'
        OR c.labels LIKE ? ESCAPE '\\' OR c.last_preview LIKE ? ESCAPE '\\'${digits.length >= 3 ? ' OR c.phone LIKE ?' : ''}
        OR EXISTS (SELECT 1 FROM wa_messages m WHERE m.conversation_id = c.id AND m.text LIKE ? ESCAPE '\\'))`)
      const l = like(q)
      args.push(l, l, l, l, l)
      if (digits.length >= 3) args.push(`%${digits}%`)
      args.push(l)
    }
    const rows = await c.db.prepare(`${CONV_SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY coalesce(c.last_message_at, c.created_at) DESC LIMIT 2000`).bind(...args).all<ConvRow>()
    const g = await loadGuard(c)
    return { items: rows.results.map(viewConv), guard_on: g.mode !== 'everyone' && !g.unguarded.has('whatsapp'), test_numbers: [...g.allowed].filter((k) => k.startsWith('phone:')).length, can_write: can(c.id, WRITE) }
  })

  r.typed('GET /comms/yajur-connect/staff', READ, async (c) => {
    const rows = await c.db.prepare(`SELECT u.id, u.full_name AS name FROM users u WHERE u.status = 'active' AND (
        EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id AND rp.permission_key = ?1)
        OR EXISTS (SELECT 1 FROM user_permissions up WHERE up.user_id = u.id AND up.permission_key = ?1)) ORDER BY u.full_name LIMIT 500`)
      .bind(READ).all<{ id: string; name: string }>()
    return { items: rows.results }
  })

  /* Quick-reply chips the school adds with "Save current" in the inbox. */
  r.typed('GET /comms/yajur-connect/quick-replies', READ, async (c) => {
    const rows = await c.db.prepare(`SELECT id, text FROM wa_quick_replies ORDER BY created_at LIMIT 50`).all<{ id: string; text: string }>()
    return { items: rows.results }
  })

  r.typed('POST /comms/yajur-connect/quick-replies', WRITE, async (c) => {
    const text = String((await readJSON<{ text?: unknown }>(c.req)).text ?? '').trim()
    if (!text) throw badRequest('type the reply first')
    if (text.length > 500) throw badRequest('a quick reply is at most 500 characters')
    const n = (await c.db.prepare(`SELECT count(*) AS n FROM wa_quick_replies`).first<{ n: number }>())?.n ?? 0
    if (n >= 50) throw badRequest('50 quick replies is the most; remove one first')
    const id = uuid()
    await c.db.prepare(`INSERT INTO wa_quick_replies (id, institution_id, text, created_by, created_at) VALUES (?,?,?,?,?)`)
      .bind(id, c.id.institution!.id, text, c.id.userId, now()).run()
    return reply({ id, text }, 201)
  })

  r.typed('DELETE /comms/yajur-connect/quick-replies/{id}', WRITE, async (c) => {
    if (!isUUID(c.params.id)) throw badRequest('invalid quick reply id')
    await c.db.prepare(`DELETE FROM wa_quick_replies WHERE id = ?`).bind(c.params.id).run()
    return { ok: true as const }
  })

  r.typed('GET /comms/yajur-connect/autoreplies', READ, async (c) => {
    const rows = await c.db.prepare(`SELECT * FROM wa_autoreplies ORDER BY position, created_at`).all<RuleRow>()
    return { items: rows.results.map(viewRule) }
  })

  r.typed('POST /comms/yajur-connect/autoreplies', WRITE, async (c) => {
    const b = cleanRule(await readJSON<Partial<ConnectAutoReplyBody>>(c.req), false) as ConnectAutoReplyBody
    const id = uuid(), t = now()
    const pos = (await c.db.prepare(`SELECT coalesce(max(position), -1) + 1 AS p FROM wa_autoreplies`).first<{ p: number }>())?.p ?? 0
    await c.db.prepare(`INSERT INTO wa_autoreplies (id, institution_id, match_type, keyword, reply, enabled, position, created_at, updated_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).bind(id, c.id.institution!.id, b.match_type, b.keyword, b.reply, b.enabled === false ? 0 : 1, pos, t, t).run()
    return reply(viewRule((await c.db.prepare(`SELECT * FROM wa_autoreplies WHERE id = ?`).bind(id).first<RuleRow>())!), 201)
  })

  r.typed('PUT /comms/yajur-connect/autoreplies/{id}', WRITE, async (c) => {
    const cur = await ruleOr404(c)
    const b = cleanRule(await readJSON<Partial<ConnectAutoReplyBody>>(c.req), true)
    await c.db.prepare(`UPDATE wa_autoreplies SET match_type = ?, keyword = ?, reply = ?, enabled = ?, updated_at = ? WHERE id = ?`)
      .bind(b.match_type ?? cur.match_type, b.keyword ?? cur.keyword, b.reply ?? cur.reply, b.enabled === undefined ? cur.enabled : b.enabled ? 1 : 0, now(), cur.id).run()
    return viewRule((await c.db.prepare(`SELECT * FROM wa_autoreplies WHERE id = ?`).bind(cur.id).first<RuleRow>())!)
  })

  r.typed('DELETE /comms/yajur-connect/autoreplies/{id}', WRITE, async (c) => {
    const cur = await ruleOr404(c)
    await c.db.prepare(`DELETE FROM wa_autoreplies WHERE id = ?`).bind(cur.id).run()
    return { ok: true as const }
  })

  /* A parent's photo, voice note or file: WhatsApp keeps it, the row keeps only
     its media id. Fetched from Meta with the school's token on view and passed
     through; Meta keeps inbound media about 30 days (owner, 2026-11-10). */
  /* The wording of the school's WhatsApp templates, from Meta, so a template
     message is drawn as the parent saw it: picture, filled-in text, footer and
     buttons (owner, 2026-11-17: "IT SHOULD LOOK LIKE WHATSAPP"). */
  r.get('/comms/yajur-connect/wa-templates', READ, async (c) => {
    const row = await c.db.prepare(`SELECT config, credentials FROM integrations WHERE kind = 'messaging' AND provider = 'whatsapp' AND institution_id IS NOT NULL`)
      .first<{ config: string | null; credentials: ArrayBuffer | null }>()
    const token = row ? await openSecretEnv(c.env, row.credentials) : ''
    let cfg: { api_version?: string; waba_id?: string } = {}
    try { cfg = JSON.parse(row?.config ?? '{}') } catch { /* none */ }
    if (!token || !cfg.waba_id) return ok({ items: [] })
    const items: { name: string; language: string; header: string | null; body: string; footer: string | null; buttons: string[] }[] = []
    let next: string | null = `https://graph.facebook.com/${cfg.api_version || 'v21.0'}/${encodeURIComponent(cfg.waba_id)}/message_templates?limit=200&fields=name,language,components`
    for (let page = 0; next && page < 5; page++) {
      const f = await fetch(next, { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10_000) }).catch(() => null)
      if (!f?.ok) break
      const j = await f.json() as { data?: { name: string; language: string; components?: { type: string; format?: string; text?: string; buttons?: { text?: string }[] }[] }[]; paging?: { next?: string } }
      for (const t of j.data ?? []) {
        const comp = (k: string) => t.components?.find((x) => x.type === k)
        items.push({ name: t.name, language: t.language, header: comp('HEADER')?.format ?? null, body: comp('BODY')?.text ?? '', footer: comp('FOOTER')?.text ?? null,
          buttons: (comp('BUTTONS')?.buttons ?? []).map((b) => String(b.text ?? '')).filter(Boolean) })
      }
      next = j.paging?.next ?? null
    }
    return ok({ items })
  })

  r.get('/comms/yajur-connect/media/{mid}', READ, async (c) => {
    const mid = c.params.mid
    const notice = /^cmp_[a-z0-9]{1,40}$/i.test(mid)
    if (!notice && !isUUID(mid)) throw badRequest('bad id')
    const m = await c.db.prepare(notice ? `SELECT header_image_url AS media_id, 'image/jpeg' AS media_mime FROM wa_history_notices WHERE id = ? AND header_image_url LIKE 'r2:%'`
      : `SELECT media_id, media_mime FROM wa_messages WHERE id = ?`).bind(mid).first<{ media_id: string | null; media_mime: string | null }>()
    if (!m?.media_id) throw new HttpError(404, 'no media on this message')
    // Sent from Yajur Connect by link: fetch that https link (only links Connect itself stored).
    if (m.media_id.startsWith('url:')) {
      const link = m.media_id.slice(4)
      if (!/^https:\/\//i.test(link)) throw new HttpError(404, 'no media on this message')
      const f = await fetch(link, { signal: AbortSignal.timeout(20_000) }).catch(() => null)
      if (!f?.ok || !f.body) throw new HttpError(502, 'could not fetch the file')
      const type = f.headers.get('content-type') || m.media_mime || 'application/octet-stream'
      const bytes = await f.arrayBuffer()
      // Keep a copy, so it still opens if the old Connect server goes away.
      try { await keepFile(c.env, c.db, c.id.institution!.id, mid, bytes, type) } catch (e) { console.warn('connect: link not kept', mid, e) }
      return new Response(bytes, { headers: { 'content-type': type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } })
    }
    const head = { 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" }
    // Our own saved copy (services/wa_media.ts).
    if (m.media_id.startsWith('r2:')) {
      const o = await savedPicture(c.env, m.media_id.slice(3), c.url.searchParams.get('size'))
      if (!o) throw new HttpError(410, 'this file is no longer available')
      return new Response(o.body, { headers: { ...head, 'content-type': o.httpMetadata?.contentType || m.media_mime || 'application/octet-stream' } })
    }
    if (m.media_id.startsWith('gone:')) throw new HttpError(410, 'WhatsApp no longer has this file (kept about 30 days)')
    const auth = await waAuth(c.env, c.db)
    if (!auth) throw new HttpError(503, 'WhatsApp is not set up')
    const f = await metaFile(auth, m.media_id)
    if (!f.ok) {
      if (f.gone) await c.db.prepare(`UPDATE wa_messages SET media_id = ? WHERE id = ?`).bind('gone:' + m.media_id, mid).run()
      throw new HttpError(f.gone ? 410 : 502, f.gone ? 'WhatsApp no longer has this file (kept about 30 days)' : 'could not fetch the file from WhatsApp; try again')
    }
    // Keep a copy so it still opens after WhatsApp drops it.
    try { await keepFile(c.env, c.db, c.id.institution!.id, mid, f.bytes, f.mime ?? m.media_mime) } catch (e) { console.warn('connect: media not kept', mid, e) }
    return new Response(f.bytes, { headers: { ...head, 'content-type': f.mime || m.media_mime || 'application/octet-stream' } })
  })

  r.typed('GET /comms/yajur-connect/{id}', READ, async (c) => {
    const conv = await convOr404(c)
    const rows = await c.db.prepare(`${MSG_SELECT} WHERE m.conversation_id = ? ORDER BY m.at DESC LIMIT 500`).bind(conv.id).all<MsgRow>()
    if (conv.unread > 0 && can(c.id, WRITE)) await c.db.prepare(`UPDATE wa_conversations SET unread = 0 WHERE id = ?`).bind(conv.id).run()
    const ends = windowEnds(conv.last_inbound_at)
    return {
      conversation: viewConv({ ...conv, unread: can(c.id, WRITE) ? 0 : conv.unread }),
      messages: rows.results.reverse().map(viewMsg),
      contact: await contactOf(c, conv),
      sending: { paused: await guardHolds(c, conv.phone), test_numbers: await testNumbers(c), window_open: ends > Date.now(), window_ends_at: ends ? new Date(ends).toISOString() : null },
      templates: await templates(c),
    }
  })

  r.typed('PUT /comms/yajur-connect/{id}', WRITE, async (c) => {
    const conv = await convOr404(c)
    const b = await readJSON<{ assigned_to?: string | null; labels?: unknown; state?: string }>(c.req)
    let assigned = conv.assigned_to, labels = labelsOf(conv.labels), state = conv.state
    if (b.assigned_to !== undefined) {
      if (b.assigned_to === null || b.assigned_to === '') assigned = null
      else {
        if (!isUUID(b.assigned_to)) throw badRequest('invalid staff id')
        const ok = await c.db.prepare(`SELECT 1 AS x FROM users u WHERE u.id = ?2 AND u.status = 'active' AND (
            EXISTS (SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id = u.id AND rp.permission_key = ?1)
            OR EXISTS (SELECT 1 FROM user_permissions up WHERE up.user_id = u.id AND up.permission_key = ?1))`).bind(READ, b.assigned_to).first()
        if (!ok) throw badRequest('that person cannot open Yajur Connect, so the chat cannot be assigned to them')
        assigned = b.assigned_to
      }
    }
    if (b.labels !== undefined) {
      if (!Array.isArray(b.labels)) throw badRequest('labels must be a list')
      const seen = new Set<string>()
      labels = []
      for (const x of b.labels) {
        const l = String(x ?? '').trim()
        if (!l) continue
        if (l.length > 30) throw badRequest('a label is at most 30 characters')
        if (!seen.has(l.toLowerCase())) { seen.add(l.toLowerCase()); labels.push(l) }
      }
      if (labels.length > 10) throw badRequest('a chat can have at most 10 labels')
    }
    if (b.state !== undefined) {
      if (b.state !== 'open' && b.state !== 'resolved') throw badRequest('state must be open or resolved')
      state = b.state
    }
    await c.db.prepare(`UPDATE wa_conversations SET assigned_to = ?, labels = ?, state = ?, updated_at = ? WHERE id = ?`)
      .bind(assigned, JSON.stringify(labels), state, now(), conv.id).run()
    return viewConv((await c.db.prepare(`${CONV_SELECT} WHERE c.id = ?`).bind(conv.id).first<ConvRow>())!)
  })

  /** A message the queue failed: back into the queue as it was (the guard and opt-outs apply again), or off the chat. */
  async function failedOr404(c: Ctx): Promise<{ id: string; message_log_id: string | null; log_status: string | null }> {
    const conv = await convOr404(c)
    if (!isUUID(c.params.mid)) throw badRequest('invalid message id')
    const m = await c.db.prepare(`SELECT m.id, m.message_log_id, ml.status AS log_status FROM wa_messages m LEFT JOIN message_log ml ON ml.id = m.message_log_id
        WHERE m.id = ? AND m.conversation_id = ? AND m.direction = 'out'`).bind(c.params.mid, conv.id).first<{ id: string; message_log_id: string | null; log_status: string | null }>()
    if (!m) throw new HttpError(404, 'that message does not exist')
    if (m.log_status !== 'failed' && m.log_status !== 'suppressed') throw new HttpError(409, 'only a message that was not sent can be retried or discarded')
    return m
  }
  r.typed('POST /comms/yajur-connect/{id}/messages/{mid}/retry', WRITE, async (c) => {
    const m = await failedOr404(c)
    await c.db.prepare(`UPDATE message_log SET status = 'queued', error = NULL, attempts = 0, send_after = NULL, failed_at = NULL WHERE id = ?`).bind(m.message_log_id).run()
    await kickDispatch(c.env, c.id.institution!.id)
    return viewMsg((await c.db.prepare(`${MSG_SELECT} WHERE m.id = ?`).bind(m.id).first<MsgRow>())!)
  })
  r.typed('DELETE /comms/yajur-connect/{id}/messages/{mid}', WRITE, async (c) => {
    const m = await failedOr404(c)
    await c.db.prepare(`DELETE FROM wa_messages WHERE id = ?`).bind(m.id).run()
    return { ok: true as const }
  })

  r.typed('POST /comms/yajur-connect/{id}/reply', WRITE, async (c) => {
    const conv = await convOr404(c)
    const b = await readJSON<{ text?: string; template_code?: string; vars?: Record<string, unknown>; header_image_url?: string | null }>(c.req)
    const text = String(b.text ?? '').trim(), code = String(b.template_code ?? '').trim()
    if (!text && !code) throw badRequest('write a reply or choose a template')
    if (text && code) throw badRequest('send either text or a template, not both')
    let out: { id: string }
    if (text) {
      if (text.length > 4096) throw badRequest('a WhatsApp message is at most 4096 characters')
      if (windowEnds(conv.last_inbound_at) <= Date.now()) {
        throw new HttpError(409, 'more than 24 hours since the parent last wrote: WhatsApp accepts only an approved template now', { code: 'window_closed' })
      }
      out = await queueChatText(scopeOf(c), conv, text, { user: c.id.userId }).catch(notQueued)
    } else {
      const tpl = (await templates(c)).find((t) => t.code === code)
      if (!tpl) throw badRequest('that is not an approved WhatsApp template of this school')
      const image = cleanImage(tpl, b.header_image_url)
      const contact = await contactOf(c, conv)
      // Every blank filled before anything goes out (owner, 2026-11-09: a fee reminder went with {{fee_name}} in it).
      const given: Record<string, string> = {}
      for (const [k, v] of Object.entries(b.vars ?? {})) if (typeof v === 'string' && v.trim()) given[k] = v.trim().slice(0, 500)
      const vars: Record<string, string> = {
        parent_name: contact.guardian?.name ?? conv.profile_name ?? '', student_name: contact.student?.name ?? '',
        class: contact.student?.class_section ?? '', ...given,
      }
      const missing = tpl.params.filter((p) => !vars[p])
      if (missing.length) throw badRequest(`fill in ${missing.map((m) => m.replace(/_/g, ' ')).join(', ')}`)
      const res = await queueMessage(scopeOf(c), {
        channel: 'whatsapp', template_code: code, recipient: '+' + conv.phone, student_id: conv.student_id, exact_channel: true, force: true,
        source_kind: CONNECT_SOURCE, source_id: conv.id, occurrence_key: uuid(),
        vars, media: image ? { kind: 'image', url: image } : null,
      }).catch(notQueued)
      const body = res.id ? (await c.db.prepare(`SELECT body FROM message_log WHERE id = ?`).bind(res.id).first<{ body: string | null }>())?.body : null
      out = await recordOutbound(c.db, c.id.institution!.id, conv.id, 'template', body || code, res.id, { user: c.id.userId })
    }
    const m = await c.db.prepare(`${MSG_SELECT} WHERE m.id = ?`).bind(out.id).first<MsgRow>()
    return reply(viewMsg(m!), 201)
  })
}
