import type { Env } from '../env'
import type { Email } from 'postal-mime'
import { HttpError, badRequest, notFound, uuid } from '../http'
import { angle, domainOf, isAddress, mailProvider, newMessageId, snippetOf } from './mail'
import { mailServer, mailboxPassword } from './mail_import'
import { sendSMTP } from './smtp'
import { registerJob } from './jobs'
import { jobSchool } from './background/schools'
import type { Attachment } from './messaging'

/* Staff Mail's way out, shared by the Send route, scheduled send (cron job
   'mail:scheduled') and the vacation reply. Also the rules run on mail as it
   arrives: blocked senders and spam to Spam, muted conversations and filters
   (owner, 2026-12-09, "add everything Gmail has"). */

export const MAX_RECIPIENTS = 50
export const MAX_SEND_FILES = 10
export const MAX_SEND_BYTES = 15 * 1024 * 1024

export interface OutFile { filename: string; content_type: string; data: Uint8Array }

export interface Outgoing {
  to: string[]; cc: string[]; bcc?: string[]; subject: string; text: string; html: string | null
  from?: string | null; reply_to_id?: string | null; forward_of?: string | null
  files: OutFile[]
}

interface ParentRow { message_id: string | null; references_list: string | null; thread_key: string | null }

/* Formatting a person writes in Mail: bold, italic, underline, links, lists
   and line breaks only. Every other tag goes, every attribute but a link's
   http(s)/mailto href goes. */
const KEEP = new Set(['b', 'strong', 'i', 'em', 'u', 'a', 'br', 'p', 'div', 'ul', 'ol', 'li', 'blockquote', 'font', 'table', 'tbody', 'tr', 'td', 'img', 'span'])
/* The school's designed signature (owner, 2026-12-22: "why email signature is not
   coming in mails"): its table, pictures and inline styles were stripped here, so
   only plain lines arrived. Layout tags keep a style made of plain CSS (no url(),
   no expression, no import) and a few sizing attributes; a picture only an
   https address. */
const attr = (attrs: string, n: string) => { const x = new RegExp(`\\b${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs); return (x?.[2] ?? x?.[3] ?? x?.[4] ?? '').trim() }
const safeStyle = (s: string) => (s && s.length < 600 && !/url\s*\(|expression|javascript:|@import|behavior|[<>\\]/i.test(s) ? s.replace(/"/g, "'") : '')
const LAYOUT_ATTRS: Record<string, string[]> = { table: ['cellpadding', 'cellspacing', 'border', 'width'], td: ['width', 'valign', 'align', 'colspan'], img: ['width', 'height'] }
function layoutTag(t: string, attrs: string): string {
  const out: string[] = []
  for (const n of LAYOUT_ATTRS[t] ?? []) { const v = attr(attrs, n); if (/^[\w%.-]{1,12}$/.test(v)) out.push(`${n}="${v}"`) }
  if (t === 'img') {
    const src = attr(attrs, 'src'); if (!/^https:\/\/[^\s"'<>]+$/i.test(src)) return ''
    out.unshift(`src="${src}"`)
    const alt = attr(attrs, 'alt').replace(/["<>]/g, ''); if (alt) out.push(`alt="${alt}"`)
  }
  const st = safeStyle(attr(attrs, 'style')); if (st) out.push(`style="${st}"`)
  return `<${t}${out.length ? ' ' + out.join(' ') : ''}>`
}
export function cleanHtml(html: string): string {
  return html
    .replace(/<(script|style|iframe|object|embed|template)[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\/?([a-z0-9]+)([^>]*)>/gi, (m, tag: string, attrs: string) => {
      const t = tag.toLowerCase()
      if (!KEEP.has(t)) return ''
      if (m.startsWith('</')) return `</${t}>`
      if (t === 'a') {
        const href = /href\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(attrs)
        const v = (href?.[2] ?? href?.[3] ?? href?.[4] ?? '').trim()
        const st = safeStyle(attr(attrs, 'style'))
        return /^(https?:|mailto:)/i.test(v) ? `<a href="${v.replace(/"/g, '&quot;')}"${st ? ` style="${st}"` : ''}>` : '<a>'
      }
      if (t === 'table' || t === 'tbody' || t === 'tr' || t === 'td' || t === 'img' || t === 'span') return layoutTag(t, attrs)
      if (t === 'font') {
        // Font, size and colour from the formatting row, each from a fixed set.
        const v = (n: string) => { const x = new RegExp(`${n}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(attrs); return (x?.[2] ?? x?.[3] ?? x?.[4] ?? '').trim() }
        const out: string[] = []
        const face = v('face').toLowerCase(); if (['sans-serif', 'serif', 'monospace'].includes(face)) out.push(`face="${face}"`)
        const size = v('size'); if (/^[1-7]$/.test(size)) out.push(`size="${size}"`)
        const color = v('color'); if (/^#[0-9a-f]{3,8}$/i.test(color)) out.push(`color="${color}"`)
        return out.length ? `<font ${out.join(' ')}>` : '<font>'
      }
      if (t === 'div' || t === 'p') {
        const st = safeStyle(attr(attrs, 'style'))
        return st ? `<${t} style="${st}">` : `<${t}>`
      }
      return t === 'br' ? '<br>' : `<${t}>`
    })
}

/** Whose sending address this is and that it may send. */
async function sender(db: D1Database, user: string, want?: string | null): Promise<string> {
  const box = await db.prepare('SELECT address, status FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string; status: string }>()
  if (!box) throw new HttpError(409, 'you have no school email address yet. The office gives one on Communication > Mail addresses.', { code: 'no_mail_address' })
  if (box.status !== 'active') throw new HttpError(409, 'your school email address is switched off. Ask the office to switch it on.', { code: 'mail_address_disabled' })
  if (!want || want.toLowerCase() === box.address.toLowerCase()) return box.address
  const w = want.toLowerCase()
  let ok = false
  try { ok = !!(await db.prepare('SELECT 1 AS x FROM mail_aliases WHERE user_id = ? AND address = ?').bind(user, w).first()) } catch { ok = false }
  if (!ok) throw badRequest('you cannot send from that address')
  return w
}

export function checkRecipients(to: string[], cc: string[], bcc: string[] = []) {
  for (const a of [...to, ...cc, ...bcc]) if (!isAddress(a)) throw badRequest(`${a} is not an email address`)
  if (!to.length) throw badRequest('add at least one address in To')
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) throw badRequest(`at most ${MAX_RECIPIENTS} recipients in one message`)
}

/** The files of a stored message, read back from R2 (forward, scheduled send). */
export async function storedFiles(env: Env, db: D1Database, user: string, messageId: string): Promise<OutFile[]> {
  const rows = (await db.prepare('SELECT filename, content_type, r2_key FROM mail_attachments WHERE message_id = ? AND user_id = ? ORDER BY created_at, id')
    .bind(messageId, user).all<{ filename: string; content_type: string; r2_key: string }>()).results
  const out: OutFile[] = []
  for (const r of rows) {
    const obj = await env.FILES_WRITE.get(r.r2_key)
    if (obj) out.push({ filename: r.filename, content_type: r.content_type, data: new Uint8Array(await obj.arrayBuffer()) })
  }
  return out
}

/** Sends one message as the person. Returns what the stored copy needs. */
export async function transmit(env: Env, db: D1Database, inst: string, user: string, personName: string, o: Outgoing) {
  checkRecipients(o.to, o.cc, o.bcc ?? [])
  const fromAddress = await sender(db, user, o.from)
  /* A shared address (info@ and other aliases) sends under the school's name,
     not the name of whoever is signed in (owner, 2026-12-14). */
  const own = await db.prepare('SELECT address FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string }>()
  const fromName = own && own.address.toLowerCase() === fromAddress.toLowerCase() ? personName
    : ((await db.prepare('SELECT name FROM institutions WHERE id = ?').bind(inst).first<{ name: string }>())?.name || personName)
  let parent: ParentRow | null = null
  if (o.reply_to_id) {
    parent = await db.prepare('SELECT message_id, references_list, thread_key FROM mail_messages WHERE id = ? AND user_id = ?').bind(o.reply_to_id, user).first<ParentRow>()
    if (!parent) throw notFound('the message being answered was not found')
  }
  let files = o.files
  if (o.forward_of) {
    const own = await db.prepare('SELECT 1 AS x FROM mail_messages WHERE id = ? AND user_id = ?').bind(o.forward_of, user).first()
    if (!own) throw notFound('the message being forwarded was not found')
    files = [...(await storedFiles(env, db, user, o.forward_of)), ...files]
  }
  if (files.length > MAX_SEND_FILES + 20) throw badRequest('too many attachments')
  if (files.reduce((n, a) => n + a.data.byteLength, 0) > 25 * 1024 * 1024) throw badRequest('attachments are over 25 MB together')
  const messageId = newMessageId(domainOf(fromAddress))
  const headers: Record<string, string> = { 'Message-ID': angle(messageId) }
  let refs: string[] = []
  if (parent?.message_id) {
    refs = [...(parent.references_list ?? '').split(' ').filter(Boolean), parent.message_id]
    headers['In-Reply-To'] = angle(parent.message_id)
    headers['References'] = refs.map(angle).join(' ')
  }
  const html = o.html ? cleanHtml(o.html) : null
  const atts: Attachment[] = files.map((f) => ({ filename: f.filename, content_type: f.content_type, data: f.data }))
  const out = { to: o.to[0], subject: o.subject, body: o.text, dlt: '', attachments: atts,
    mail: { from: fromAddress, fromName, to: o.to, cc: o.cc, bcc: o.bcc ?? [], headers, ...(html ? { html } : {}) } }
  try {
    const [server, password] = await Promise.all([mailServer(db), mailboxPassword(env, db, user)])
    const box = await db.prepare('SELECT address FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string }>()
    if (password !== null && server.smtp_host && box) {
      await sendSMTP({ host: server.smtp_host, port: server.smtp_port, username: box.address, password,
        fromAddress: box.address, fromName, security: server.smtp_security }, out)
    } else {
      const provider = await mailProvider(env, db, inst)
      if (!provider.configured) throw new HttpError(409, `mail cannot be sent yet: the school's email channel is ${provider.why}. Set it up on Communication > Message Channels, or connect your mailbox.`, { code: 'mail_not_configured' })
      await provider.send(out)
    }
  } catch (err) {
    if (err instanceof HttpError) throw err
    throw new HttpError(422, 'the mail was not sent: ' + (err as Error).message, { code: 'mail_send_failed' })
  }
  return { fromAddress, fromName, messageId, refs, parent, html, files }
}

const list = (xs: string[]) => JSON.stringify(xs.map((address) => ({ name: '', address })))

/** Puts files in R2 under a message and returns their rows. */
export function fileRows(env: Env, db: D1Database, inst: string, user: string, id: string, files: OutFile[], at: string) {
  const keep = files.map((a) => ({ ...a, aid: uuid(), key: `${inst}/mail/${user}/${id}/${uuid()}` }))
  return {
    put: Promise.all(keep.map((a) => env.FILES_WRITE.put(a.key, a.data, { httpMetadata: { contentType: a.content_type } }))),
    rows: keep.map((a) => db.prepare(`INSERT INTO mail_attachments (id, message_id, user_id, filename, content_type, size_bytes, r2_key, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).bind(a.aid, id, user, a.filename, a.content_type, a.data.byteLength, a.key, at)),
    count: keep.length,
  }
}

/** Sends and keeps the copy in Sent. */
export async function sendAndStore(env: Env, db: D1Database, inst: string, user: string, fromName: string, o: Outgoing): Promise<string> {
  const t = await transmit(env, db, inst, user, fromName, o)
  const id = uuid(), at = new Date().toISOString()
  const f = fileRows(env, db, inst, user, id, t.files, at)
  await f.put
  await db.batch([
    db.prepare(`INSERT INTO mail_messages (id, user_id, folder, from_address, from_name, to_list, cc_list, subject, snippet, text_body, html_body,
      message_id, in_reply_to, references_list, thread_key, has_attachments, read_at, send_status, received_at, created_at)
      VALUES (?, ?, 'sent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?, ?)`)
      .bind(id, user, t.fromAddress, t.fromName, list(o.to), list(o.cc), o.subject, snippetOf(o.text), o.text, t.html, t.messageId,
        t.parent?.message_id ?? null, t.refs.length ? t.refs.join(' ') : null, t.parent?.thread_key ?? t.parent?.message_id ?? t.messageId,
        f.count ? 1 : 0, at, at, at),
    ...f.rows,
  ])
  await selfCopy(db, user, id, [...o.to, ...(o.cc ?? []), ...(o.bcc ?? [])])
  return id
}

/* Mail to one's own address (or another address of the same inbox) also
   lands in the Inbox, as in Gmail: a copy is made here, nothing goes out for
   it. Files are shared with the Sent copy, not copied. */
export async function selfCopy(db: D1Database, user: string, sentId: string, recipients: string[]): Promise<void> {
  try {
    const own = (await db.prepare('SELECT address FROM mail_addresses WHERE user_id = ? UNION SELECT address FROM mail_aliases WHERE user_id = ?').bind(user, user)
      .all<{ address: string }>()).results.map((r) => r.address.toLowerCase())
    const hit = recipients.map((r) => r.trim().toLowerCase()).find((r) => own.includes(r))
    if (!hit) return
    const id = uuid(), at = new Date().toISOString()
    const primary = (await db.prepare('SELECT address FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string }>())?.address.toLowerCase()
    await db.batch([
      db.prepare(`INSERT INTO mail_messages (id, user_id, folder, from_address, from_name, to_list, cc_list, subject, snippet, text_body, html_body,
          message_id, in_reply_to, references_list, thread_key, has_attachments, read_at, received_at, created_at)
        SELECT ?, user_id, 'inbox', from_address, from_name, to_list, cc_list, subject, snippet, text_body, html_body,
          message_id, in_reply_to, references_list, thread_key, has_attachments, NULL, ?, ? FROM mail_messages WHERE id = ? AND user_id = ?`).bind(id, at, at, sentId, user),
      db.prepare(`INSERT INTO mail_attachments (id, message_id, user_id, filename, content_type, size_bytes, r2_key, created_at)
        SELECT lower(hex(randomblob(16))), ?, user_id, filename, content_type, size_bytes, r2_key, ? FROM mail_attachments WHERE message_id = ? AND user_id = ?`).bind(id, at, sentId, user),
      ...(hit !== primary ? [db.prepare('INSERT OR IGNORE INTO mail_deliveries (mail_id, address) VALUES (?, ?)').bind(id, hit)] : []),
    ])
  } catch (e) { console.error('mail self copy', (e as Error).message) }
}

/* SCHEDULED SEND. A message in folder 'scheduled' whose time has come is
   sent and moves to Sent in place, keeping its files. A failure goes back to
   Drafts with the reason, so it is never lost and never sent twice. */
interface DraftMeta { cc?: string[]; bcc?: string[]; reply_to_id?: string | null; forward_of?: string | null; from?: string | null; html?: string | null; to?: string[] }

export async function sendDueScheduled(env: Env, db: D1Database, inst: string): Promise<number> {
  const now = new Date().toISOString()
  const due = (await db.prepare(`SELECT m.id, m.user_id, m.subject, m.text_body, m.to_list, m.draft_meta, u.full_name
      FROM mail_messages m JOIN users u ON u.id = m.user_id
      WHERE m.folder = 'scheduled' AND m.scheduled_at <= ? LIMIT 20`).bind(now)
    .all<{ id: string; user_id: string; subject: string; text_body: string; to_list: string; draft_meta: string | null; full_name: string }>()).results
  let sent = 0
  for (const r of due) {
    // Claim it first: a second run never sends it again.
    const claim = await db.prepare(`UPDATE mail_messages SET folder = 'sending' WHERE id = ? AND folder = 'scheduled'`).bind(r.id).run()
    if (!claim.meta.changes) continue
    let meta: DraftMeta = {}
    try { meta = JSON.parse(r.draft_meta ?? '{}') } catch { meta = {} }
    const to = (JSON.parse(r.to_list || '[]') as { address: string }[]).map((p) => p.address)
    try {
      const files = await storedFiles(env, db, r.user_id, r.id)
      const t = await transmit(env, db, inst, r.user_id, r.full_name, {
        to, cc: meta.cc ?? [], bcc: meta.bcc ?? [], subject: r.subject, text: r.text_body, html: meta.html ?? null,
        from: meta.from, reply_to_id: meta.reply_to_id, forward_of: null, files,
      })
      const at = new Date().toISOString()
      await db.prepare(`UPDATE mail_messages SET folder = 'sent', from_address = ?, message_id = ?, in_reply_to = ?, references_list = ?,
          thread_key = ?, html_body = ?, send_status = 'sent', scheduled_at = NULL, draft_meta = NULL, received_at = ?, read_at = ? WHERE id = ?`)
        .bind(t.fromAddress, t.messageId, t.parent?.message_id ?? null, t.refs.length ? t.refs.join(' ') : null,
          t.parent?.thread_key ?? t.parent?.message_id ?? t.messageId, t.html, at, at, r.id).run()
      await selfCopy(db, r.user_id, r.id, [...to, ...(meta.cc ?? []), ...(meta.bcc ?? [])])
      sent++
    } catch (e) {
      await db.prepare(`UPDATE mail_messages SET folder = 'drafts', send_status = 'failed', send_error = ?, scheduled_at = NULL WHERE id = ?`)
        .bind(String((e as Error).message).slice(0, 500), r.id).run()
    }
  }
  return sent
}

registerJob('mail:scheduled', async (env, job) => {
  const { inst, db } = await jobSchool(env, job)
  await sendDueScheduled(env, db, inst.id)
})

/* RULES ON ARRIVAL. Run after the message is stored in the inbox. Returns
   whether the person should be told (bell and phone). */
const header = (mail: Email, name: string) => mail.headers.find((h) => h.key.toLowerCase() === name)?.value ?? ''

export function looksLikeSpam(mail: Email): boolean {
  if (/^\s*yes/i.test(header(mail, 'x-spam-flag'))) return true
  if (/^\s*yes/i.test(header(mail, 'x-spam-status'))) return true
  const score = Number(header(mail, 'x-spam-score') || header(mail, 'x-cf-spamh-score'))
  return Number.isFinite(score) && score >= 6
}

export async function applyArrivalRules(env: Env, db: D1Database, inst: string, user: string, id: string, mail: Email,
  fromAddress: string): Promise<{ notify: boolean }> {
  const raw = mail.headers.map((h) => `${h.key}: ${h.value}`).join('\n').slice(0, 64_000)
  const sets: string[] = ['headers_raw = ?'], args: unknown[] = [raw]
  let notify = true
  try {
    const blocked = await db.prepare('SELECT 1 AS x FROM mail_blocked WHERE user_id = ? AND address = ?').bind(user, fromAddress).first()
    if (blocked || looksLikeSpam(mail)) {
      sets.push(`folder = 'spam'`); notify = false
    } else {
      const row = await db.prepare('SELECT thread_key, subject FROM mail_messages WHERE id = ?').bind(id).first<{ thread_key: string | null; subject: string }>()
      if (row?.thread_key && await db.prepare('SELECT 1 AS x FROM mail_muted WHERE user_id = ? AND thread_key = ?').bind(user, row.thread_key).first()) {
        sets.push(`folder = 'archive'`, 'read_at = ?'); args.push(new Date().toISOString()); notify = false
      }
      const filters = (await db.prepare('SELECT from_has, subject_has, label_id, archive, star, important FROM mail_filters WHERE user_id = ?').bind(user)
        .all<{ from_has: string; subject_has: string; label_id: string | null; archive: number; star: number; important: number }>()).results
      const subj = (row?.subject ?? '').toLowerCase(), from = fromAddress.toLowerCase()
      const labels: string[] = []
      for (const f of filters) {
        if (!f.from_has && !f.subject_has) continue
        if (f.from_has && !from.includes(f.from_has.toLowerCase())) continue
        if (f.subject_has && !subj.includes(f.subject_has.toLowerCase())) continue
        if (f.archive && !sets.some((s) => s.startsWith('folder'))) { sets.push(`folder = 'archive'`); notify = false }
        if (f.star) sets.push('starred = 1')
        if (f.important) sets.push('important = 1')
        if (f.label_id) labels.push(f.label_id)
      }
      if (labels.length) {
        await db.batch([...new Set(labels)].map((l) => db.prepare('INSERT OR IGNORE INTO mail_message_labels (message_id, label_id) VALUES (?, ?)').bind(id, l)))
      }
    }
  } catch (e) { console.warn('mail: rules', e) }
  try { await db.prepare(`UPDATE mail_messages SET ${sets.join(', ')} WHERE id = ?`).bind(...args, id).run() } catch (e) { console.warn('mail: rules update', e) }
  if (notify) await vacationReply(env, db, inst, user, mail, fromAddress).catch((e) => console.warn('mail: vacation', e))
  return { notify }
}

/* VACATION REPLY: once per sender per 4 days, inside the dates set, never to
   an automatic sender, a list or a bulk mailing. */
const NO_REPLY = /(^|[._-])(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounce|notifications?)([._-]|@)/i

async function vacationReply(env: Env, db: D1Database, inst: string, user: string, mail: Email, fromAddress: string) {
  const s = await db.prepare(`SELECT vacation_on, vacation_from, vacation_to, vacation_subject, vacation_text FROM mail_settings WHERE user_id = ?`)
    .bind(user).first<{ vacation_on: number; vacation_from: string | null; vacation_to: string | null; vacation_subject: string; vacation_text: string }>()
  if (!s?.vacation_on || !s.vacation_text.trim()) return
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  if (s.vacation_from && today < s.vacation_from) return
  if (s.vacation_to && today > s.vacation_to) return
  if (!isAddress(fromAddress) || NO_REPLY.test(fromAddress)) return
  if (header(mail, 'list-id') || header(mail, 'list-unsubscribe')) return
  if (/bulk|list|junk/i.test(header(mail, 'precedence'))) return
  const auto = header(mail, 'auto-submitted')
  if (auto && !/^\s*no\b/i.test(auto)) return
  const last = await db.prepare('SELECT sent_at FROM mail_vacation_sent WHERE user_id = ? AND address = ?').bind(user, fromAddress)
    .first<{ sent_at: string }>()
  if (last && Date.now() - Date.parse(last.sent_at) < 4 * 86_400_000) return
  const who = await db.prepare('SELECT full_name FROM users WHERE id = ?').bind(user).first<{ full_name: string }>()
  const subject = (s.vacation_subject.trim() || `Re: ${mail.subject ?? ''}`).slice(0, 998)
  await db.prepare(`INSERT INTO mail_vacation_sent (user_id, address, sent_at) VALUES (?, ?, ?)
      ON CONFLICT (user_id, address) DO UPDATE SET sent_at = excluded.sent_at`).bind(user, fromAddress, new Date().toISOString()).run()
  const box = await db.prepare('SELECT address FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string }>()
  if (!box) return
  const provider = await mailProvider(env, db, inst)
  if (!provider.configured) return
  await provider.send({ to: fromAddress, subject, body: s.vacation_text, dlt: '',
    mail: { from: box.address, fromName: who?.full_name ?? '', to: [fromAddress], cc: [],
      headers: { 'Message-ID': angle(newMessageId(domainOf(box.address))), 'Auto-Submitted': 'auto-replied' } } })
}
