/* Inbox (communication.inbox): a member of staff's own school email.

   Every query here is keyed by c.id.userId and no route takes a user id, so
   a person can only ever reach their own mailbox: another person's message
   id answers 404, the same as one that does not exist. Admins hold no route
   into mail_messages (mail_addresses.ts assigns addresses only), and a
   platform account has no mailbox in a school.

   Mail arrives through services/mail.ts receiveMail (the Worker's email()
   handler) and leaves through the person's connected mailbox on the school's
   mail server, else the school's email channel. */
import type { Ctx, Router } from '../../router'
import { reply } from '../../router'
import { HttpError, badRequest, clampInt, conflict, forbidden, like, notFound, readJSON, uuid } from '../../http'
import type { MailAttachmentInfo, MailBulkAction, MailConnection, MailDraft, MailFilter, MailFolder, MailImportStatus, MailLabel, MailMessage,
  MailMessageBrief, MailPerson, MailSettings, MailSigCard, MailSignature, MailSignatureKey, MailSummary, MailSendInput, MailView } from '@shared/api/feature_inbox'
import { MAX_TEXT, isAddress, snippetOf } from '../../services/mail'
import { IMPORT_JOB, loginProblem, mailServer, mailboxPassword, testLogin, type MailServer } from '../../services/mail_import'
import { enqueue } from '../../services/jobs'
import { MAX_SEND_BYTES, MAX_SEND_FILES, checkRecipients, fileRows, sendAndStore, storedFiles, type OutFile } from '../../services/mail_send'
import { sealSecret } from '../admin/providers'

/* Every member of staff has an inbox, like notifications (owner, 2026-10-21):
   no role grant is needed, only a staff role. Families and students have none. */
const READ = 'auth'
const WRITE = 'auth'
const NOT_STAFF = new Set(['parent', 'student'])
const VIEWS: MailView[] = ['inbox', 'sent', 'trash', 'drafts', 'archive', 'spam', 'scheduled', 'starred', 'important', 'snoozed']
const MAX_RECIPIENTS = 50

interface Row {
  id: string; folder: MailFolder; from_address: string; from_name: string; to_list: string; cc_list: string
  subject: string; snippet: string; text_body: string; html_body: string | null; message_id: string | null
  in_reply_to: string | null; references_list: string | null; thread_key: string | null
  read_at: string | null; starred: number; has_attachments: number; received_at: string
  important?: number; snoozed_until?: string | null; scheduled_at?: string | null; draft_meta?: string | null
  headers_raw?: string | null; send_error?: string | null; thread_count?: number
}

/** The signed-in person; a platform account acting in a school has no mailbox there. */
function owner(c: Ctx): string {
  if (c.id.platformAdmin) throw forbidden('a platform account has no mailbox in a school')
  if (!c.id.roles.some((r) => !NOT_STAFF.has(r))) throw forbidden('only staff have a school mailbox')
  return c.id.userId
}

const people = (raw: string): MailPerson[] => { try { const v = JSON.parse(raw); return Array.isArray(v) ? v : [] } catch { return [] } }

const summary = (r: Row, labels: string[] = []): MailSummary => ({
  id: r.id, folder: r.folder, from: { name: r.from_name, address: r.from_address }, to: people(r.to_list),
  subject: r.subject, snippet: r.snippet, received_at: r.received_at, read: r.read_at !== null,
  starred: !!r.starred, has_attachments: !!r.has_attachments, important: !!r.important, labels,
  thread_count: Number(r.thread_count ?? 1), snoozed_until: r.snoozed_until ?? null, scheduled_at: r.scheduled_at ?? null,
})

async function mine(c: Ctx, user: string): Promise<Row> {
  const row = await c.db.prepare('SELECT * FROM mail_messages WHERE id = ? AND user_id = ?').bind(c.params.id, user).first<Row>()
  if (!row) throw notFound('message not found')
  return row
}

const recipients = (v: unknown, what: string): string[] => {
  const list = (Array.isArray(v) ? v : []).map((x) => String(x ?? '').trim().toLowerCase()).filter(Boolean)
  for (const a of list) if (!isAddress(a)) throw badRequest(`${a} is not an email address (${what})`)
  return [...new Set(list)]
}

async function connection(c: Ctx, user: string): Promise<MailConnection> {
  const [server, box, row] = await Promise.all([
    mailServer(c.db),
    c.db.prepare('SELECT address FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string }>(),
    c.db.prepare(`SELECT connected_at, import_state, import_done, import_total, import_error, import_updated_at
        FROM mail_connections WHERE user_id = ?`).bind(user).first<{ connected_at: string; import_state: MailImportStatus['state']
        import_done: number; import_total: number; import_error: string | null; import_updated_at: string | null }>(),
  ])
  return {
    server_ready: !!server.imap_host && !!server.smtp_host,
    address: box?.address ?? null,
    connected: !!row,
    connected_at: row?.connected_at ?? null,
    import: {
      state: row?.import_state ?? 'none', done: Number(row?.import_done ?? 0), total: Number(row?.import_total ?? 0),
      error: row?.import_error ?? null, updated_at: row?.import_updated_at ?? null,
    },
  }
}

/** The server and the address to sign in with, or why there is none. */
async function connectable(c: Ctx, user: string): Promise<{ server: MailServer; address: string }> {
  const [server, box] = await Promise.all([
    mailServer(c.db),
    c.db.prepare('SELECT address, status FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string; status: string }>(),
  ])
  if (!box) throw new HttpError(409, 'you have no school email address yet. The office gives one on Communication > Mail addresses.', { code: 'no_mail_address' })
  if (!server.imap_host || !server.smtp_host) throw new HttpError(409, 'the school has not set its mail server yet. The office sets it on Communication > Mail addresses.', { code: 'mail_server_not_set' })
  return { server, address: box.address }
}

async function signIn(server: MailServer, address: string, password: string): Promise<void> {
  try { await testLogin(server, address, password) } catch (e) {
    const p = loginProblem(e)
    throw new HttpError(p.status, p.message, { code: p.status === 400 ? 'mailbox_sign_in_refused' : 'mail_server_unreachable' })
  }
}

/** Extra addresses whose mail lands in this person's inbox (mail_aliases). Schools
    without the table have none. */
async function aliasesOf(c: Ctx, user: string): Promise<string[]> {
  try {
    const r = await c.db.prepare('SELECT address FROM mail_aliases WHERE user_id = ? ORDER BY address').bind(user).all<{ address: string }>()
    return r.results.map((x) => x.address.toLowerCase())
  } catch { return [] }
}

export function registerInbox(r: Router): void {
  r.typed('GET /comms/mail/box', READ, async (c) => {
    const user = owner(c)
    const [box, unread] = await Promise.all([
      c.db.prepare('SELECT address, status FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string; status: 'active' | 'disabled' }>(),
      c.db.prepare(`SELECT COUNT(*) AS n FROM mail_messages WHERE user_id = ? AND folder = 'inbox' AND read_at IS NULL`).bind(user).first<{ n: number }>(),
    ])
    const aliases = await aliasesOf(c, user), total = Number(unread?.n ?? 0)
    // Unread per address, so the count matches the list of the address picked.
    const unread_by: Record<string, number> = {}
    if (aliases.length && box) {
      let rest = total
      try {
        const rows = (await c.db.prepare(`SELECT d.address, COUNT(*) AS n FROM mail_deliveries d JOIN mail_messages m ON m.id = d.mail_id
            WHERE m.user_id = ? AND m.folder = 'inbox' AND m.read_at IS NULL GROUP BY d.address`).bind(user).all<{ address: string; n: number }>()).results
        for (const a of aliases) { const n = Number(rows.find((r) => r.address.toLowerCase() === a)?.n ?? 0); unread_by[a] = n; rest -= n }
      } catch { /* no table: all on the own address */ }
      unread_by[box.address.toLowerCase()] = Math.max(0, rest)
    }
    let latest: string | null = box?.address?.toLowerCase() ?? null
    if (aliases.length && box) {
      try {
        const r = await c.db.prepare(`SELECT d.address FROM mail_messages m LEFT JOIN mail_deliveries d ON d.mail_id = m.id
            WHERE m.user_id = ? AND m.folder = 'inbox' ORDER BY m.received_at DESC LIMIT 1`).bind(user).first<{ address: string | null }>()
        if (r?.address && aliases.includes(r.address.toLowerCase())) latest = r.address.toLowerCase()
      } catch { /* no table */ }
    }
    return { address: box?.address ?? null, status: box?.status ?? null, unread: total, unread_by, aliases, latest }
  })

  /* "Connect your mailbox": the person's own password for the school's mail
     server. Only its owner reaches a connection; the password goes in once,
     sealed, and no route sends it back. */
  r.typed('GET /comms/mail/connection', READ, async (c) => connection(c, owner(c)))

  r.typed('POST /comms/mail/connection/test', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<{ password?: unknown }>(c.req)
    const { server, address } = await connectable(c, user)
    const password = typeof b.password === 'string' && b.password !== '' ? b.password : await mailboxPassword(c.env, c.db, user)
    if (!password) throw badRequest('enter your mailbox password')
    await signIn(server, address, password)
    return { ok: true as const }
  })

  r.typed('PUT /comms/mail/connection', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<{ password?: unknown }>(c.req)
    const password = typeof b.password === 'string' ? b.password : ''
    if (!password) throw badRequest('enter your mailbox password')
    if (password.length > 1000) throw badRequest('that password is too long')
    const { server, address } = await connectable(c, user)
    await signIn(server, address, password)
    const sealed = await sealSecret(c, password)
    await c.db.prepare(`INSERT INTO mail_connections (user_id, secret, connected_at) VALUES (?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET secret = excluded.secret, connected_at = excluded.connected_at`)
      .bind(user, sealed, new Date().toISOString()).run()
    return connection(c, user)
  })

  r.typed('DELETE /comms/mail/connection', WRITE, async (c) => {
    const user = owner(c)
    await c.db.prepare('DELETE FROM mail_connections WHERE user_id = ?').bind(user).run()
    return { ok: true as const }
  })

  r.typed('POST /comms/mail/connection/import', WRITE, async (c) => {
    const user = owner(c)
    const row = await c.db.prepare('SELECT import_state, import_updated_at FROM mail_connections WHERE user_id = ?').bind(user)
      .first<{ import_state: string; import_updated_at: string | null }>()
    if (!row) throw conflict('connect your mailbox first')
    await connectable(c, user)
    // A copy that has said nothing for 15 minutes has stopped (a job lost); it may start again.
    const busy = (row.import_state === 'queued' || row.import_state === 'running')
      && Date.now() - Date.parse(row.import_updated_at ?? '') < 15 * 60_000
    if (busy) throw conflict('your old mail is being copied already')
    await c.db.prepare(`UPDATE mail_connections SET import_state = 'queued', import_done = 0, import_total = 0, import_error = NULL,
        import_updated_at = ? WHERE user_id = ?`).bind(new Date().toISOString(), user).run()
    await enqueue(c.env, IMPORT_JOB, { user_id: user }, { institution_id: c.id.institution!.id })
    return connection(c, user)
  })

  /* A list. Views: a folder, or starred / important / snoozed across the
     folders a person reads. Snoozed mail is out of every list until its time,
     then sorts by the time it came back. threads=true gives one line per
     conversation (its latest message) with a count. */
  r.typed('GET /comms/mail', READ, async (c) => {
    const user = owner(c)
    const sp = c.url.searchParams
    const view = (sp.get('folder') || 'inbox') as MailView
    if (!VIEWS.includes(view)) throw badRequest('unknown folder')
    const limit = clampInt(sp.get('limit'), 50, 1, 100), offset = clampInt(sp.get('offset'), 0, 0, 1_000_000)
    const now = new Date().toISOString()
    const where = ['user_id = ?']
    const args: unknown[] = [user]
    const byLabel = !!(sp.get('label') ?? '').trim() && !sp.get('folder')
    if (byLabel) {
      where.push(`folder IN ('inbox','archive','sent')`)
    } else if (view === 'starred' || view === 'important') {
      where.push(`folder IN ('inbox','archive','sent')`, view === 'starred' ? 'starred = 1' : 'important = 1')
    } else if (view === 'snoozed') {
      where.push(`folder IN ('inbox','archive')`, 'snoozed_until > ?'); args.push(now)
    } else {
      where.push('folder = ?'); args.push(view)
    }
    if (byLabel || view === 'inbox' || view === 'starred' || view === 'important') { where.push('(snoozed_until IS NULL OR snoozed_until <= ?)'); args.push(now) }
    if (sp.get('starred') === 'true') where.push('starred = 1')
    const label = (sp.get('label') ?? '').trim()
    if (label) { where.push('id IN (SELECT message_id FROM mail_message_labels WHERE label_id = ?)'); args.push(label) }
    /* One address of an inbox that has extras: an extra shows the mail that
       came in on it (mail_deliveries) or, in Sent, went out from it; the
       person's own address shows the rest. */
    const boxQ = (sp.get('box') ?? '').trim().toLowerCase()
    if (boxQ) {
      const extras = await aliasesOf(c, user)
      const sentLike = view === 'sent' || view === 'drafts' || view === 'scheduled'
      if (extras.includes(boxQ)) {
        where.push(sentLike ? 'from_address = ?' : 'id IN (SELECT mail_id FROM mail_deliveries WHERE address = ?)')
        args.push(boxQ)
      } else if (extras.length) {
        where.push(sentLike
          ? `from_address NOT IN (${extras.map(() => '?').join(', ')})`
          : 'id NOT IN (SELECT mail_id FROM mail_deliveries)')
        if (sentLike) args.push(...extras)
      }
    }
    searchTerms(sp.get('q') ?? '', where, args, user)
    const w = where.join(' AND ')
    const sortKey = `CASE WHEN snoozed_until IS NOT NULL AND snoozed_until > received_at AND snoozed_until <= '${now}' THEN snoozed_until ELSE received_at END`
    const cols = 'id, folder, from_address, from_name, to_list, subject, snippet, read_at, starred, important, has_attachments, received_at, snoozed_until, scheduled_at, thread_key'
    const grouped = sp.get('threads') === 'true' && view !== 'drafts' && view !== 'scheduled'
    let rows: Row[], total: number
    if (grouped) {
      const inner = `SELECT ${cols}, ${sortKey} AS sk,
          ROW_NUMBER() OVER (PARTITION BY COALESCE(thread_key, id) ORDER BY received_at DESC, id) AS rn,
          COUNT(*) OVER (PARTITION BY COALESCE(thread_key, id)) AS tc,
          SUM(CASE WHEN read_at IS NULL THEN 1 ELSE 0 END) OVER (PARTITION BY COALESCE(thread_key, id)) AS tu
          FROM mail_messages WHERE ${w}`
      const [a, b] = await Promise.all([
        c.db.prepare(`SELECT * FROM (${inner}) WHERE rn = 1 ORDER BY sk DESC, id LIMIT ? OFFSET ?`).bind(...args, limit, offset).all<Row & { tc: number; tu: number }>(),
        c.db.prepare(`SELECT COUNT(DISTINCT COALESCE(thread_key, id)) AS n FROM mail_messages WHERE ${w}`).bind(...args).first<{ n: number }>(),
      ])
      rows = a.results.map((r) => ({ ...r, thread_count: Number(r.tc), read_at: Number(r.tu) > 0 ? null : (r.read_at ?? r.received_at) }))
      total = Number(b?.n ?? 0)
    } else {
      const [a, b] = await Promise.all([
        c.db.prepare(`SELECT ${cols} FROM mail_messages WHERE ${w} ORDER BY ${sortKey} DESC, id LIMIT ? OFFSET ?`).bind(...args, limit, offset).all<Row>(),
        c.db.prepare(`SELECT COUNT(*) AS n FROM mail_messages WHERE ${w}`).bind(...args).first<{ n: number }>(),
      ])
      rows = a.results
      total = Number(b?.n ?? 0)
    }
    const labels = await labelsOf(c, rows.map((r) => r.id))
    return { items: rows.map((r) => summary(r, labels.get(r.id) ?? [])), total, limit, offset }
  })

  r.typed('GET /comms/mail/contacts', READ, async (c) => {
    const user = owner(c)
    const q = (c.url.searchParams.get('q') ?? '').trim().toLowerCase()
    const pat = like(q)
    const [staff, seen] = await Promise.all([
      c.db.prepare(`SELECT u.full_name AS name, ma.address FROM mail_addresses ma JOIN users u ON u.id = ma.user_id
          WHERE ma.status = 'active' AND u.status = 'active' AND (ma.address LIKE ? ESCAPE '\\' OR u.full_name LIKE ? ESCAPE '\\')
          ORDER BY u.full_name LIMIT 8`).bind(pat, pat).all<MailPerson>(),
      c.db.prepare(`SELECT from_name AS name, from_address AS address, MAX(received_at) AS at FROM mail_messages
          WHERE user_id = ? AND folder IN ('inbox','archive') AND (from_address LIKE ? ESCAPE '\\' OR from_name LIKE ? ESCAPE '\\')
          GROUP BY from_address ORDER BY at DESC LIMIT 8`).bind(user, pat, pat).all<MailPerson>(),
    ])
    const sentTo = (await c.db.prepare(`SELECT to_list FROM mail_messages WHERE user_id = ? AND folder = 'sent' AND to_list LIKE ? ESCAPE '\\'
        ORDER BY received_at DESC LIMIT 30`).bind(user, pat).all<{ to_list: string }>()).results.flatMap((r) => people(r.to_list))
    const out = new Map<string, MailPerson>()
    for (const p of [...staff.results, ...sentTo, ...seen.results]) {
      const a = (p.address ?? '').toLowerCase()
      if (!a || out.has(a) || (q && !a.includes(q) && !(p.name ?? '').toLowerCase().includes(q))) continue
      out.set(a, { name: p.name ?? '', address: a })
    }
    return { items: [...out.values()].slice(0, 10) }
  })

  r.typed('GET /comms/mail/labels', READ, async (c) => {
    const user = owner(c)
    const rows = await c.db.prepare(`SELECT l.id, l.name, (SELECT COUNT(*) FROM mail_message_labels ml JOIN mail_messages m ON m.id = ml.message_id
        WHERE ml.label_id = l.id AND m.folder NOT IN ('trash','spam')) AS count FROM mail_labels l WHERE l.user_id = ? ORDER BY l.name`).bind(user)
      .all<MailLabel>()
    return { items: rows.results.map((l) => ({ ...l, count: Number(l.count) })) }
  })

  r.typed('POST /comms/mail/labels', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<{ name?: unknown }>(c.req)
    const name = String(b.name ?? '').trim().slice(0, 60)
    if (!name) throw badRequest('name the label')
    const have = await c.db.prepare('SELECT id FROM mail_labels WHERE user_id = ? AND name = ?').bind(user, name).first<{ id: string }>()
    if (have) throw conflict('you already have that label')
    const id = uuid()
    await c.db.prepare('INSERT INTO mail_labels (id, user_id, name) VALUES (?, ?, ?)').bind(id, user, name).run()
    return reply({ id, name, count: 0 }, 201)
  })

  r.typed('DELETE /comms/mail/labels/{id}', WRITE, async (c) => {
    const user = owner(c)
    const l = await c.db.prepare('SELECT id FROM mail_labels WHERE id = ? AND user_id = ?').bind(c.params.id, user).first()
    if (!l) throw notFound('label not found')
    await c.db.batch([
      c.db.prepare('DELETE FROM mail_message_labels WHERE label_id = ?').bind(c.params.id),
      c.db.prepare('UPDATE mail_filters SET label_id = NULL WHERE label_id = ? AND user_id = ?').bind(c.params.id, user),
      c.db.prepare('DELETE FROM mail_labels WHERE id = ? AND user_id = ?').bind(c.params.id, user),
    ])
    return { ok: true as const }
  })

  r.typed('GET /comms/mail/settings', READ, async (c) => settingsOf(c, owner(c)))

  r.typed('PUT /comms/mail/settings', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<Partial<MailSettings>>(c.req)
    const day = (v: unknown) => { const s = String(v ?? '').trim(); if (!s) return null; if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw badRequest('dates are YYYY-MM-DD'); return s }
    const from = day(b.vacation_from), to = day(b.vacation_to)
    if (from && to && to < from) throw badRequest('the last day is before the first')
    const on = !!b.vacation_on, text = String(b.vacation_text ?? '').slice(0, 5000)
    if (on && !text.trim()) throw badRequest('write the reply people get while you are away')
    await c.db.prepare(`INSERT INTO mail_settings (user_id, signature, vacation_on, vacation_from, vacation_to, vacation_subject, vacation_text)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET signature = excluded.signature, vacation_on = excluded.vacation_on,
        vacation_from = excluded.vacation_from, vacation_to = excluded.vacation_to, vacation_subject = excluded.vacation_subject, vacation_text = excluded.vacation_text`)
      .bind(user, String(b.signature ?? '').slice(0, 2000), on ? 1 : 0, from, to, String(b.vacation_subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, 200), text).run()
    return settingsOf(c, user)
  })

  r.typed('GET /comms/mail/signatures', READ, async (c) => {
    const user = owner(c)
    const keys = sharedSigsFor(c.id.roles)
    const rows = (await c.db.prepare('SELECT user_id, signature FROM mail_settings WHERE user_id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify([user, ...keys.map((k) => SIG_PREFIX + k)])).all<{ user_id: string; signature: string }>()).results
    const text = (id: string) => rows.find((x) => x.user_id === id)?.signature ?? ''
    const fill = await sigTokens(c, user)
    const items: MailSignature[] = keys.map((k) => { const raw = text(SIG_PREFIX + k); return { key: k, label: SIG_LABEL[k], text: fill(raw), raw, editable: true } })
    const own = text(user).trim() ? text(user) : (await cardAndDefault(c, user)).signature_default
    if (own.trim()) items.push({ key: 'mine', label: SIG_LABEL.mine, text: fill(own), raw: own, editable: false })
    return { items }
  })

  r.typed('PUT /comms/mail/signatures/{key}', WRITE, async (c) => {
    owner(c)
    const key = c.params.key as MailSignatureKey
    if (!Object.hasOwn(SIG_LABEL, key) || key === 'mine') throw notFound('no such signature')
    if (!sharedSigsFor(c.id.roles).includes(key)) throw forbidden('you cannot change this signature')
    const b = await readJSON<{ text?: string }>(c.req)
    const text = String(b.text ?? '').slice(0, 2000)
    await c.db.prepare('INSERT INTO mail_settings (user_id, signature) VALUES (?, ?) ON CONFLICT (user_id) DO UPDATE SET signature = excluded.signature')
      .bind(SIG_PREFIX + key, text).run()
    return { key, label: SIG_LABEL[key], text: (await sigTokens(c, c.id.userId))(text), raw: text, editable: true }
  })

  r.typed('GET /comms/mail/filters', READ, async (c) => {
    const user = owner(c)
    const rows = await c.db.prepare('SELECT id, from_has, subject_has, label_id, archive, star, important FROM mail_filters WHERE user_id = ? ORDER BY created_at').bind(user)
      .all<{ id: string; from_has: string; subject_has: string; label_id: string | null; archive: number; star: number; important: number }>()
    return { items: rows.results.map((f) => ({ ...f, archive: !!f.archive, star: !!f.star, important: !!f.important })) }
  })

  r.typed('POST /comms/mail/filters', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<Partial<MailFilter>>(c.req)
    const from_has = String(b.from_has ?? '').trim().toLowerCase().slice(0, 200), subject_has = String(b.subject_has ?? '').trim().slice(0, 200)
    if (!from_has && !subject_has) throw badRequest('say what the sender or the subject contains')
    const label_id = b.label_id ? String(b.label_id) : null
    if (label_id && !(await c.db.prepare('SELECT 1 AS x FROM mail_labels WHERE id = ? AND user_id = ?').bind(label_id, user).first())) throw notFound('label not found')
    if (!label_id && !b.archive && !b.star && !b.important) throw badRequest('pick what happens: a label, archive, star or important')
    const id = uuid()
    await c.db.prepare('INSERT INTO mail_filters (id, user_id, from_has, subject_has, label_id, archive, star, important) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(id, user, from_has, subject_has, label_id, b.archive ? 1 : 0, b.star ? 1 : 0, b.important ? 1 : 0).run()
    return reply({ id, from_has, subject_has, label_id, archive: !!b.archive, star: !!b.star, important: !!b.important }, 201)
  })

  r.typed('DELETE /comms/mail/filters/{id}', WRITE, async (c) => {
    const user = owner(c)
    await c.db.prepare('DELETE FROM mail_filters WHERE id = ? AND user_id = ?').bind(c.params.id, user).run()
    return { ok: true as const }
  })

  r.typed('GET /comms/mail/blocked', READ, async (c) => {
    const user = owner(c)
    const rows = await c.db.prepare('SELECT address FROM mail_blocked WHERE user_id = ? ORDER BY address').bind(user).all<{ address: string }>()
    return { items: rows.results.map((r) => r.address) }
  })

  r.typed('POST /comms/mail/blocked', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<{ address?: unknown; blocked?: unknown }>(c.req)
    const address = String(b.address ?? '').trim().toLowerCase()
    if (!isAddress(address)) throw badRequest('that is not an email address')
    if (b.blocked) {
      await c.db.batch([
        c.db.prepare('INSERT OR IGNORE INTO mail_blocked (user_id, address) VALUES (?, ?)').bind(user, address),
        // What is already here from them goes to Spam too.
        c.db.prepare(`UPDATE mail_messages SET folder = 'spam' WHERE user_id = ? AND from_address = ? AND folder IN ('inbox','archive')`).bind(user, address),
      ])
    } else {
      await c.db.prepare('DELETE FROM mail_blocked WHERE user_id = ? AND address = ?').bind(user, address).run()
    }
    return { ok: true as const }
  })

  r.typed('POST /comms/mail/bulk', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<{ ids?: unknown; action?: unknown; threads?: unknown }>(c.req)
    const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).slice(0, 500)
    const action = String(b.action ?? '') as MailBulkAction
    if (!BULK.includes(action)) throw badRequest('unknown action')
    if (!ids.length) return { changed: [] }
    const changed = await bulk(c, user, ids, action, b.threads === true)
    return { changed }
  })

  r.typed('POST /comms/mail/read-all', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<{ folder?: unknown; box?: unknown }>(c.req)
    const folder = String(b.folder ?? 'inbox')
    const where = ['user_id = ?', 'read_at IS NULL'], args: unknown[] = [user]
    if (folder === 'starred') where.push(`folder IN ('inbox','archive')`, 'starred = 1')
    else if (folder === 'important') where.push(`folder IN ('inbox','archive')`, 'important = 1')
    else { where.push('folder = ?'); args.push(folder) }
    const boxQ = String(b.box ?? '').trim().toLowerCase()
    if (boxQ) {
      const extras = await aliasesOf(c, user)
      if (extras.includes(boxQ)) { where.push('id IN (SELECT mail_id FROM mail_deliveries WHERE address = ?)'); args.push(boxQ) }
      else if (extras.length) where.push('id NOT IN (SELECT mail_id FROM mail_deliveries)')
    }
    const res = await c.db.prepare(`UPDATE mail_messages SET read_at = ? WHERE ${where.join(' AND ')}`).bind(new Date().toISOString(), ...args).run()
    return { changed: Number(res.meta.changes ?? 0) }
  })

  r.typed('POST /comms/mail/drafts', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<Partial<MailDraft> & { id?: unknown }>(c.req)
    const id = await saveDraft(c, user, b, typeof b.id === 'string' && b.id ? b.id : null)
    return { id }
  })

  r.typed('DELETE /comms/mail/drafts/{id}', WRITE, async (c) => {
    const user = owner(c)
    const row = await c.db.prepare(`SELECT id FROM mail_messages WHERE id = ? AND user_id = ? AND folder IN ('drafts','scheduled')`).bind(c.params.id, user).first()
    if (!row) throw notFound('draft not found')
    await removeMessage(c, user, c.params.id)
    return { ok: true as const }
  })

  r.typed('GET /comms/mail/{id}', READ, async (c) => {
    const user = owner(c)
    const row = await mine(c, user)
    if (row.read_at === null && row.folder !== 'drafts' && row.folder !== 'scheduled') {
      row.read_at = new Date().toISOString()
      await c.db.prepare('UPDATE mail_messages SET read_at = ? WHERE id = ? AND user_id = ?').bind(row.read_at, row.id, user).run()
    }
    const atts = await attachmentsOf(c, user, [row.id])
    const labels = await labelsOf(c, [row.id])
    let thread: MailMessageBrief[] = []
    let muted = false
    if (row.thread_key && row.folder !== 'drafts' && row.folder !== 'scheduled') {
      const t = (await c.db.prepare(`SELECT id, folder, from_address, from_name, to_list, received_at, text_body, html_body FROM mail_messages
          WHERE user_id = ? AND thread_key = ? AND folder NOT IN ('trash','drafts','scheduled','spam') ORDER BY received_at, id LIMIT 50`)
        .bind(user, row.thread_key).all<Row>()).results
      if (t.length > 1) {
        const ta = await attachmentsOf(c, user, t.map((x) => x.id))
        thread = t.map((x) => ({ id: x.id, folder: x.folder, from: { name: x.from_name, address: x.from_address }, to: people(x.to_list),
          received_at: x.received_at, text: x.text_body, html: x.html_body, attachments: ta.get(x.id) ?? [] }))
      }
      // Reading a conversation reads all of it.
      await c.db.prepare(`UPDATE mail_messages SET read_at = ? WHERE user_id = ? AND thread_key = ? AND read_at IS NULL AND folder NOT IN ('drafts','scheduled')`)
        .bind(new Date().toISOString(), user, row.thread_key).run()
      muted = !!(await c.db.prepare('SELECT 1 AS x FROM mail_muted WHERE user_id = ? AND thread_key = ?').bind(user, row.thread_key).first())
    }
    let draft: MailDraft | null = null
    if (row.folder === 'drafts' || row.folder === 'scheduled') {
      let meta: { cc?: string[]; bcc?: string[]; reply_to_id?: string | null; forward_of?: string | null; from?: string | null; html?: string | null } = {}
      try { meta = JSON.parse(row.draft_meta ?? '{}') } catch { meta = {} }
      draft = { to: people(row.to_list).map((p) => p.address), cc: meta.cc ?? [], bcc: meta.bcc ?? [], subject: row.subject, text: row.text_body, html: meta.html ?? null,
        reply_to_id: meta.reply_to_id ?? null, forward_of: meta.forward_of ?? null, from: meta.from ?? null }
    }
    let delivered_to: string | null = null
    try { delivered_to = (await c.db.prepare('SELECT address FROM mail_deliveries WHERE mail_id = ?').bind(row.id).first<{ address: string }>())?.address?.toLowerCase() ?? null } catch { delivered_to = null }
    if (!delivered_to && (row.folder === 'sent' || row.folder === 'drafts' || row.folder === 'scheduled')) {
      const extras = await aliasesOf(c, user)
      if (extras.includes(row.from_address.toLowerCase())) delivered_to = row.from_address.toLowerCase()
    }
    const out: MailMessage = { ...summary(row, labels.get(row.id) ?? []), cc: people(row.cc_list), text: row.text_body, html: row.html_body,
      message_id: row.message_id, attachments: atts.get(row.id) ?? [], thread, muted, delivered_to, draft, send_error: row.send_error ?? null }
    return out
  })

  r.typed('GET /comms/mail/{id}/original', READ, async (c) => {
    const user = owner(c)
    const row = await mine(c, user)
    const head = row.headers_raw || [
      `From: ${row.from_name ? `${row.from_name} <${row.from_address}>` : row.from_address}`,
      `To: ${people(row.to_list).map((p) => p.address).join(', ')}`,
      ...(people(row.cc_list).length ? [`Cc: ${people(row.cc_list).map((p) => p.address).join(', ')}`] : []),
      `Subject: ${row.subject}`, `Date: ${row.received_at}`,
      ...(row.message_id ? [`Message-ID: <${row.message_id}>`] : []),
      ...(row.in_reply_to ? [`In-Reply-To: <${row.in_reply_to}>`] : []),
    ].join('\n')
    return { headers: head }
  })

  r.typed('PATCH /comms/mail/{id}', READ, async (c) => {
    const user = owner(c)
    const b = await readJSON<{ read?: unknown; starred?: unknown; important?: unknown; snoozed_until?: unknown; label_ids?: unknown; muted?: unknown }>(c.req)
    const row = await mine(c, user)
    const sets: string[] = [], args: unknown[] = []
    if (typeof b.read === 'boolean') { sets.push('read_at = ?'); args.push(b.read ? row.read_at ?? new Date().toISOString() : null) }
    if (typeof b.starred === 'boolean') { sets.push('starred = ?'); args.push(b.starred ? 1 : 0) }
    if (typeof b.important === 'boolean') { sets.push('important = ?'); args.push(b.important ? 1 : 0) }
    if (b.snoozed_until !== undefined) {
      if (b.snoozed_until === null) { sets.push('snoozed_until = NULL') } else {
        const t = Date.parse(String(b.snoozed_until))
        if (!Number.isFinite(t) || t <= Date.now()) throw badRequest('snooze until a time in the future')
        // Comes back unread, at the top, in the inbox.
        sets.push('snoozed_until = ?', 'read_at = NULL'); args.push(new Date(t).toISOString())
        if (row.folder === 'archive') sets.push(`folder = 'inbox'`)
      }
    }
    let touched = sets.length > 0
    if (sets.length) await c.db.prepare(`UPDATE mail_messages SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).bind(...args, row.id, user).run()
    if (Array.isArray(b.label_ids)) {
      const want = [...new Set(b.label_ids.map(String))]
      const owned = want.length ? (await c.db.prepare(`SELECT id FROM mail_labels WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`)
        .bind(user, JSON.stringify(want)).all<{ id: string }>()).results.map((x) => x.id) : []
      await c.db.batch([
        c.db.prepare('DELETE FROM mail_message_labels WHERE message_id = ?').bind(row.id),
        ...owned.map((l) => c.db.prepare('INSERT OR IGNORE INTO mail_message_labels (message_id, label_id) VALUES (?, ?)').bind(row.id, l)),
      ])
      touched = true
    }
    if (typeof b.muted === 'boolean') {
      const key = row.thread_key ?? row.message_id ?? row.id
      if (b.muted) {
        await c.db.batch([
          c.db.prepare('INSERT OR IGNORE INTO mail_muted (user_id, thread_key) VALUES (?, ?)').bind(user, key),
          c.db.prepare(`UPDATE mail_messages SET folder = 'archive', read_at = COALESCE(read_at, ?) WHERE user_id = ? AND folder = 'inbox' AND (thread_key = ? OR id = ?)`)
            .bind(new Date().toISOString(), user, key, row.id),
        ])
      } else await c.db.prepare('DELETE FROM mail_muted WHERE user_id = ? AND thread_key = ?').bind(user, key).run()
      touched = true
    }
    if (!touched) throw badRequest('nothing to change')
    return { ok: true as const }
  })

  r.typed('POST /comms/mail/{id}/trash', WRITE, async (c) => {
    const user = owner(c)
    await bulk(c, user, [(await mine(c, user)).id], 'trash', false)
    return { ok: true as const }
  })

  r.typed('POST /comms/mail/{id}/restore', WRITE, async (c) => {
    const user = owner(c)
    const row = await mine(c, user)
    if (row.folder !== 'trash') throw conflict('only a message in Trash can be restored')
    await bulk(c, user, [row.id], 'restore', false)
    return { ok: true as const }
  })

  r.typed('POST /comms/mail/{id}/unschedule', WRITE, async (c) => {
    const user = owner(c)
    const row = await mine(c, user)
    if (row.folder !== 'scheduled') throw conflict('only a scheduled mail can be taken back')
    const res = await c.db.prepare(`UPDATE mail_messages SET folder = 'drafts', scheduled_at = NULL WHERE id = ? AND user_id = ? AND folder = 'scheduled'`)
      .bind(row.id, user).run()
    if (!res.meta.changes) throw conflict('it has just been sent')
    return { ok: true as const }
  })

  r.typed('DELETE /comms/mail/{id}', WRITE, async (c) => {
    const user = owner(c)
    const row = await mine(c, user)
    if (row.folder !== 'trash' && row.folder !== 'spam') throw conflict('move the message to Trash first; only Trash deletes for good')
    await removeMessage(c, user, row.id)
    return { ok: true as const }
  })

  /* An attachment of one of my messages. A download, except a photo asked
     for inline (?inline=1): PNG, JPEG, GIF or WebP only, never SVG or HTML,
     so nothing the sender wrote can run on the app's origin. */
  r.get('/comms/mail/{id}/attachments/{aid}', READ, async (c) => {
    const user = owner(c)
    const a = await c.db.prepare('SELECT filename, content_type, r2_key FROM mail_attachments WHERE id = ? AND message_id = ? AND user_id = ?')
      .bind(c.params.aid, c.params.id, user).first<{ filename: string; content_type: string; r2_key: string }>()
    if (!a) throw notFound('attachment not found')
    const obj = await c.env.FILES_WRITE.get(a.r2_key)
    if (!obj) throw notFound('attachment not found')
    const name = a.filename.replace(/["\r\n\\]/g, '') || 'attachment'
    const type = a.content_type.toLowerCase().split(';')[0].trim()
    const inline = c.url.searchParams.get('inline') === '1' && SAFE_IMAGES.has(type)
    return new Response(obj.body, { headers: {
      'content-type': inline ? type : 'application/octet-stream',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename="${name}"`,
      'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
      ...(inline ? { 'content-security-policy': "default-src 'none'; img-src 'self'; sandbox" } : {}),
    } })
  })

  /* A picture placed in a message's body (services/mail.ts storeMail): a
     photo type only, shown in place, never run. Kept for a day by the
     browser: it never changes. */
  r.get('/comms/mail/{id}/inline/{n}', READ, async (c) => {
    const user = owner(c)
    const row = await c.db.prepare('SELECT id FROM mail_messages WHERE id = ? AND user_id = ?').bind(c.params.id, user).first()
    if (!row || !/^\d{1,3}$/.test(c.params.n)) throw notFound('picture not found')
    const obj = await c.env.FILES_WRITE.get(`${c.id.institution!.id}/mail/${user}/${c.params.id}/inline-${c.params.n}`)
    const type = (obj?.httpMetadata?.contentType ?? '').toLowerCase()
    if (!obj || !SAFE_IMAGES.has(type)) throw notFound('picture not found')
    return new Response(obj.body, { headers: { 'content-type': type, 'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=86400, immutable', 'content-security-policy': "default-src 'none'; sandbox" } })
  })

  // Every attachment of a message in one .zip (stored, not compressed: they are mostly PDFs and photos).
  r.get('/comms/mail/{id}/attachments.zip', READ, async (c) => {
    const user = owner(c)
    const row = await mine(c, user)
    const files = await storedFiles(c.env, c.db, user, row.id)
    if (!files.length) throw notFound('this message has no attachments')
    const zip = zipStore(files.map((f) => ({ name: f.filename, data: f.data })))
    const base = (row.subject || 'attachments').replace(/[^\w .-]+/g, '_').slice(0, 60).trim() || 'attachments'
    return new Response(zip, { headers: {
      'content-type': 'application/zip', 'content-disposition': `attachment; filename="${base}.zip"`,
      'x-content-type-options': 'nosniff', 'cache-control': 'private, no-store',
    } })
  })

  r.typed('POST /comms/mail/send', WRITE, async (c) => {
    const user = owner(c)
    const b = await readJSON<Partial<MailSendInput>>(c.req)
    const to = recipients(b.to, 'To'), cc = recipients(b.cc, 'Cc').filter((a) => !to.includes(a))
    const bcc = recipients(b.bcc, 'Bcc').filter((a) => !to.includes(a) && !cc.includes(a))
    checkRecipients(to, cc, bcc)
    const subject = String(b.subject ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 998)
    const text = String(b.text ?? '')
    if (!subject && !text.trim()) throw badRequest('write a subject or a message')
    if (text.length > MAX_TEXT) throw badRequest('the message is too long')
    const html = typeof b.html === 'string' && b.html.trim() ? b.html.slice(0, 400_000) : null
    const files = (Array.isArray(b.attachments) ? b.attachments : []).map((a) => {
      let data: Uint8Array
      try { data = Uint8Array.from(atob(String(a?.data ?? '')), (ch) => ch.charCodeAt(0)) } catch { throw badRequest('an attachment could not be read') }
      const filename = String(a?.filename ?? 'attachment').replace(/[\r\n"\\/]+/g, '_').slice(0, 255) || 'attachment'
      return { filename, content_type: String(a?.content_type || 'application/octet-stream').slice(0, 127), data }
    }).filter((a) => a.data.byteLength > 0)
    if (files.length > MAX_SEND_FILES) throw badRequest(`at most ${MAX_SEND_FILES} attachments in one message`)
    if (files.reduce((n, a) => n + a.data.byteLength, 0) > MAX_SEND_BYTES) throw badRequest('attachments are over 15 MB together')
    const draftId = typeof b.draft_id === 'string' && b.draft_id ? b.draft_id : null
    const inst = c.id.institution!.id

    if (b.send_at) {
      const t = Date.parse(String(b.send_at))
      if (!Number.isFinite(t) || t <= Date.now() + 30_000) throw badRequest('pick a time in the future')
      if (t > Date.now() + 366 * 86_400_000) throw badRequest('pick a time within a year')
      // Check now what would fail later: the address may send, the recipients are good.
      await assertCanSend(c, user, b.from)
      let fwd: OutFile[] = []
      if (b.forward_of) {
        if (!(await c.db.prepare('SELECT 1 AS x FROM mail_messages WHERE id = ? AND user_id = ?').bind(String(b.forward_of), user).first())) throw notFound('the message being forwarded was not found')
        fwd = await storedFiles(c.env, c.db, user, String(b.forward_of))
      }
      const id = await saveDraft(c, user, { to, cc, bcc, subject, text, html, reply_to_id: b.reply_to_id ?? null, forward_of: null, from: b.from ?? null },
        draftId, [...fwd, ...files])
      await c.db.prepare(`UPDATE mail_messages SET folder = 'scheduled', scheduled_at = ?, send_status = NULL, send_error = NULL WHERE id = ? AND user_id = ?`)
        .bind(new Date(t).toISOString(), id, user).run()
      return reply({ id }, 201)
    }

    const id = await sendAndStore(c.env, c.db, inst, user, c.id.fullName, {
      to, cc, bcc, subject, text, html, from: b.from ?? null, reply_to_id: b.reply_to_id ? String(b.reply_to_id) : null,
      forward_of: b.forward_of ? String(b.forward_of) : null, files,
    })
    if (draftId) {
      const d = await c.db.prepare(`SELECT id FROM mail_messages WHERE id = ? AND user_id = ? AND folder = 'drafts'`).bind(draftId, user).first()
      if (d) await removeMessage(c, user, draftId)
    }
    return reply({ id }, 201)
  })
}

/* ---------------------------------------------------------------------- */

const SAFE_IMAGES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp'])
const BULK: MailBulkAction[] = ['read', 'unread', 'star', 'unstar', 'important', 'unimportant', 'archive', 'inbox', 'trash', 'restore', 'spam', 'not_spam']

async function assertCanSend(c: Ctx, user: string, from: unknown) {
  const box = await c.db.prepare('SELECT address, status FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string; status: string }>()
  if (!box) throw new HttpError(409, 'you have no school email address yet. The office gives one on Communication > Mail addresses.', { code: 'no_mail_address' })
  if (box.status !== 'active') throw new HttpError(409, 'your school email address is switched off. Ask the office to switch it on.', { code: 'mail_address_disabled' })
  if (from && String(from).toLowerCase() !== box.address.toLowerCase() && !(await aliasesOf(c, user)).includes(String(from).toLowerCase())) {
    throw badRequest('you cannot send from that address')
  }
}

/* School-wide signatures live in mail_settings under 'sig:<key>' (no real
   user id starts with 'sig:'). institution_admin may use and edit all three;
   a principal role the school and principal ones; nobody else any. */
const SIG_PREFIX = 'sig:'
const SIG_LABEL: Record<MailSignatureKey, string> = { director: 'Director', school: 'School', principal: 'Principal', mine: 'My signature' }
function sharedSigsFor(roles: string[]): Exclude<MailSignatureKey, 'mine'>[] {
  if (roles.includes('institution_admin')) return ['director', 'school', 'principal']
  if (roles.some((r) => r.includes('principal'))) return ['school', 'principal']
  return []
}

/* {principal_name}: the active login holding a principal role (the plain
   'principal' key first); {my_name}/{my_email}: the caller. Empty when unknown. */
async function sigTokens(c: Ctx, user: string): Promise<(s: string) => string> {
  const [p, me, box] = await Promise.all([
    c.db.prepare(`SELECT u.full_name FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
        WHERE r.key LIKE '%principal%' AND u.status = 'active' ORDER BY (r.key = 'principal') DESC, u.full_name LIMIT 1`).first<{ full_name: string }>(),
    c.db.prepare('SELECT full_name FROM users WHERE id = ?').bind(user).first<{ full_name: string }>(),
    c.db.prepare('SELECT address FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string }>(),
  ])
  const v: Record<string, string> = { principal_name: p?.full_name ?? '', my_name: me?.full_name ?? '', my_email: box?.address ?? '' }
  return (s) => s.replace(/\{(principal_name|my_name|my_email)\}/g, (_, k: string) => v[k])
}

/* The school's designed signature ('sig:card', JSON) and, only where there is
   one, the text a person gets without writing any: their name, job title
   (designation, else role), the school, its phone and their own address. */
async function cardAndDefault(c: Ctx, user: string): Promise<{ card: MailSigCard | null; signature_default: string }> {
  const row = await c.db.prepare('SELECT signature FROM mail_settings WHERE user_id = ?').bind(SIG_PREFIX + 'card').first<{ signature: string }>()
  let card: MailSigCard | null = null
  try { card = row?.signature ? JSON.parse(row.signature) as MailSigCard : null } catch { card = null }
  if (!card) return { card: null, signature_default: '' }
  const [me, roles] = await Promise.all([
    c.db.prepare(`SELECT u.full_name, a.address, (SELECT d.name FROM employees e JOIN designations d ON d.id = e.designation_id
        WHERE e.user_id = u.id ORDER BY (e.status = 'active') DESC LIMIT 1) AS title
        FROM users u LEFT JOIN mail_addresses a ON a.user_id = u.id WHERE u.id = ?`).bind(user).first<{ full_name: string; address: string | null; title: string | null }>(),
    c.db.prepare(`SELECT r.key, r.name FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ? AND r.key NOT IN ('parent', 'student') ORDER BY r.key`).bind(user).all<{ key: string; name: string }>(),
  ])
  if (!me) return { card, signature_default: '' }
  const has = (k: string) => roles.results.some((r) => r.key === k)
  const title = me.title?.trim() || (has('institution_admin') ? 'Admin' : has('faculty') ? 'Teacher' : roles.results[0]?.name || 'Staff')
  /* Names typed all in capitals read as shouting in a mail. */
  const name = me.full_name === me.full_name.toUpperCase() ? me.full_name.toLowerCase().replace(/(^|[\s.'-])\p{L}/gu, (x) => x.toUpperCase()) : me.full_name
  return { card, signature_default: [name, title, c.id.institution?.name, card.phone && `Phone: ${card.phone}`, me.address && `Email: ${me.address}`].filter(Boolean).join('\n') }
}

async function settingsOf(c: Ctx, user: string): Promise<MailSettings> {
  const extra = await cardAndDefault(c, user)
  const r = await c.db.prepare('SELECT signature, vacation_on, vacation_from, vacation_to, vacation_subject, vacation_text FROM mail_settings WHERE user_id = ?')
    .bind(user).first<{ signature: string; vacation_on: number; vacation_from: string | null; vacation_to: string | null; vacation_subject: string; vacation_text: string }>()
  return { signature: r?.signature ?? '', vacation_on: !!r?.vacation_on, vacation_from: r?.vacation_from ?? null, vacation_to: r?.vacation_to ?? null,
    vacation_subject: r?.vacation_subject ?? '', vacation_text: r?.vacation_text ?? '', ...extra }
}

async function labelsOf(c: Ctx, ids: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>()
  if (!ids.length) return out
  const rows = (await c.db.prepare('SELECT message_id, label_id FROM mail_message_labels WHERE message_id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify(ids)).all<{ message_id: string; label_id: string }>()).results
  for (const r of rows) out.set(r.message_id, [...(out.get(r.message_id) ?? []), r.label_id])
  return out
}

async function attachmentsOf(c: Ctx, user: string, ids: string[]): Promise<Map<string, MailAttachmentInfo[]>> {
  const out = new Map<string, MailAttachmentInfo[]>()
  const rows = (await c.db.prepare(`SELECT id, message_id, filename, content_type, size_bytes FROM mail_attachments
      WHERE user_id = ? AND message_id IN (SELECT value FROM json_each(?)) ORDER BY created_at, id`).bind(user, JSON.stringify(ids))
    .all<MailAttachmentInfo & { message_id: string }>()).results
  for (const r of rows) out.set(r.message_id, [...(out.get(r.message_id) ?? []), { id: r.id, filename: r.filename, content_type: r.content_type, size_bytes: Number(r.size_bytes) }])
  return out
}

async function removeMessage(c: Ctx, user: string, id: string) {
  const keys = await c.db.prepare('SELECT r2_key FROM mail_attachments WHERE message_id = ? AND user_id = ?').bind(id, user).all<{ r2_key: string }>()
  await c.db.batch([
    c.db.prepare('DELETE FROM mail_attachments WHERE message_id = ? AND user_id = ?').bind(id, user),
    c.db.prepare('DELETE FROM mail_message_labels WHERE message_id = ?').bind(id),
    c.db.prepare('DELETE FROM mail_messages WHERE id = ? AND user_id = ?').bind(id, user),
  ])
  // A file shared with another copy (mail sent to oneself) stays until its last copy goes.
  const gone: string[] = []
  for (const k of keys.results) {
    const left = await c.db.prepare('SELECT 1 AS x FROM mail_attachments WHERE r2_key = ? LIMIT 1').bind(k.r2_key).first()
    if (!left) gone.push(k.r2_key)
  }
  if (gone.length) await c.env.FILES_WRITE.delete(gone)
  const inline = await c.env.FILES_WRITE.list({ prefix: `${c.id.institution!.id}/mail/${user}/${id}/inline-` })
  if (inline.objects.length) await c.env.FILES_WRITE.delete(inline.objects.map((o) => o.key))
}

/** Writes a draft (insert or update in place); files, when given, are added to it. */
async function saveDraft(c: Ctx, user: string, b: Partial<MailDraft>, id: string | null, files: OutFile[] = []): Promise<string> {
  const to = (Array.isArray(b.to) ? b.to : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, MAX_RECIPIENTS)
  const cc = (Array.isArray(b.cc) ? b.cc : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, MAX_RECIPIENTS)
  const subject = String(b.subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, 998)
  const text = String(b.text ?? '').slice(0, MAX_TEXT)
  const bcc = (Array.isArray(b.bcc) ? b.bcc : []).map((x) => String(x).trim().toLowerCase()).filter(Boolean).slice(0, MAX_RECIPIENTS)
  const meta = JSON.stringify({ cc, bcc, reply_to_id: b.reply_to_id ?? null, forward_of: b.forward_of ?? null, from: b.from ?? null,
    html: typeof b.html === 'string' && b.html ? b.html.slice(0, 400_000) : null })
  /* Like Gmail: a draft with nothing in it is not kept. An existing one that was emptied is removed. */
  if (!to.length && !cc.length && !bcc.length && !subject.trim() && !text.trim() && !files.length) {
    if (id) await removeMessage(c, user, id).catch(() => {})
    return ''
  }
  const box = await c.db.prepare('SELECT address FROM mail_addresses WHERE user_id = ?').bind(user).first<{ address: string }>()
  const from = String(b.from || box?.address || '').toLowerCase()
  const at = new Date().toISOString()
  const toList = JSON.stringify(to.map((address) => ({ name: '', address })))
  const ccList = JSON.stringify(cc.map((address) => ({ name: '', address })))
  if (id) {
    const res = await c.db.prepare(`UPDATE mail_messages SET to_list = ?, cc_list = ?, subject = ?, snippet = ?, text_body = ?, draft_meta = ?, from_address = ?,
        received_at = ? WHERE id = ? AND user_id = ? AND folder IN ('drafts','scheduled')`)
      .bind(toList, ccList, subject, snippetOf(text), text, meta, from, at, id, user).run()
    if (!res.meta.changes) throw notFound('draft not found')
  } else {
    id = uuid()
    await c.db.prepare(`INSERT INTO mail_messages (id, user_id, folder, from_address, from_name, to_list, cc_list, subject, snippet, text_body,
        draft_meta, read_at, received_at, created_at) VALUES (?, ?, 'drafts', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(id, user, from, c.id.fullName, toList, ccList, subject, snippetOf(text), text, meta, at, at, at).run()
  }
  if (files.length) {
    const f = fileRows(c.env, c.db, c.id.institution!.id, user, id, files, at)
    await f.put
    await c.db.batch([...f.rows, c.db.prepare('UPDATE mail_messages SET has_attachments = 1 WHERE id = ?').bind(id)])
  }
  return id
}

/** One action on many of my messages; returns the ids it changed (for Undo). */
async function bulk(c: Ctx, user: string, ids: string[], action: MailBulkAction, threads: boolean): Promise<string[]> {
  let target = ids
  if (threads) {
    target = (await c.db.prepare(`SELECT m.id FROM mail_messages m JOIN mail_messages s ON s.user_id = m.user_id AND s.folder = m.folder
        AND COALESCE(s.thread_key, s.id) = COALESCE(m.thread_key, m.id)
        WHERE s.user_id = ? AND s.id IN (SELECT value FROM json_each(?))`).bind(user, JSON.stringify(ids)).all<{ id: string }>()).results.map((r) => r.id)
    target = [...new Set([...ids, ...target])]
  }
  const now = new Date().toISOString()
  const SQL: Record<MailBulkAction, [string, unknown[]]> = {
    read: ['read_at = COALESCE(read_at, ?)', [now]], unread: ['read_at = NULL', []],
    star: ['starred = 1', []], unstar: ['starred = 0', []], important: ['important = 1', []], unimportant: ['important = 0', []],
    archive: [`folder = 'archive', snoozed_until = NULL`, []], inbox: [`folder = 'inbox'`, []],
    trash: [`trashed_from = folder, folder = 'trash'`, []], restore: [`folder = COALESCE(trashed_from, 'inbox'), trashed_from = NULL`, []],
    spam: [`folder = 'spam'`, []], not_spam: [`folder = 'inbox'`, []],
  }
  const FROM: Partial<Record<MailBulkAction, string>> = {
    archive: `folder = 'inbox'`, inbox: `folder IN ('archive','spam')`, trash: `folder <> 'trash'`, restore: `folder = 'trash'`,
    spam: `folder IN ('inbox','archive')`, not_spam: `folder = 'spam'`,
  }
  const [set, args] = SQL[action]
  const changed = (await c.db.prepare(`UPDATE mail_messages SET ${set} WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))
      ${FROM[action] ? `AND ${FROM[action]}` : ''} RETURNING id`).bind(...args, user, JSON.stringify(target)).all<{ id: string }>()).results.map((r) => r.id)
  if (action === 'spam' || action === 'not_spam') {
    // Spam from someone blocks them; Not spam unblocks.
    const from = (await c.db.prepare(`SELECT DISTINCT from_address FROM mail_messages WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`)
      .bind(user, JSON.stringify(changed)).all<{ from_address: string }>()).results.map((r) => r.from_address.toLowerCase()).filter(Boolean)
    if (from.length) {
      await c.db.batch(from.map((a) => action === 'spam'
        ? c.db.prepare('INSERT OR IGNORE INTO mail_blocked (user_id, address) VALUES (?, ?)').bind(user, a)
        : c.db.prepare('DELETE FROM mail_blocked WHERE user_id = ? AND address = ?').bind(user, a)))
    }
  }
  return changed
}

/* Search terms Gmail understands: from: to: subject: has:attachment
   is:unread is:read is:starred is:important before: after: label:. Words
   in quotes stay together; everything else is free text. */
function searchTerms(q: string, where: string[], args: unknown[], user: string) {
  const tokens = q.match(/(\w+:"[^"]*"|"[^"]*"|\S+)/g) ?? []
  const free: string[] = []
  for (const tok of tokens) {
    const m = /^(\w+):(.*)$/.exec(tok)
    const val = (m?.[2] ?? '').replace(/^"|"$/g, '').trim()
    const op = m?.[1]?.toLowerCase()
    if (op === 'from' && val) { where.push(`(from_address LIKE ? ESCAPE '\\' OR from_name LIKE ? ESCAPE '\\')`); args.push(like(val), like(val)) }
    else if (op === 'to' && val) { where.push(`(to_list LIKE ? ESCAPE '\\' OR cc_list LIKE ? ESCAPE '\\')`); args.push(like(val), like(val)) }
    else if (op === 'subject' && val) { where.push(`subject LIKE ? ESCAPE '\\'`); args.push(like(val)) }
    else if (op === 'has' && /^attachments?$/i.test(val)) where.push('has_attachments = 1')
    else if (op === 'is' && val === 'unread') where.push('read_at IS NULL')
    else if (op === 'is' && val === 'read') where.push('read_at IS NOT NULL')
    else if (op === 'is' && val === 'starred') where.push('starred = 1')
    else if (op === 'is' && val === 'important') where.push('important = 1')
    else if ((op === 'before' || op === 'after') && /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(val)) {
      const [y, mo, d] = val.split(/[-/]/).map(Number)
      const day = `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`
      // School time (IST) days.
      const edge = new Date(Date.parse(`${day}T00:00:00+05:30`)).toISOString()
      where.push(op === 'before' ? 'received_at < ?' : 'received_at >= ?'); args.push(op === 'before' ? edge : new Date(Date.parse(edge) + 86_400_000).toISOString())
    } else if (op === 'label' && val) {
      where.push(`id IN (SELECT ml.message_id FROM mail_message_labels ml JOIN mail_labels l ON l.id = ml.label_id WHERE l.user_id = ? AND l.name LIKE ? ESCAPE '\\')`)
      args.push(user, like(val))
    } else free.push(tok.replace(/^"|"$/g, ''))
  }
  const text = free.join(' ').trim()
  if (text) {
    where.push(`(subject LIKE ? ESCAPE '\\' OR from_address LIKE ? ESCAPE '\\' OR from_name LIKE ? ESCAPE '\\' OR to_list LIKE ? ESCAPE '\\' OR text_body LIKE ? ESCAPE '\\')`)
    args.push(...Array(5).fill(like(text)))
  }
}

/* A .zip with the files stored as they are (method 0). */
function zipStore(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const enc = new TextEncoder()
  const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc32 = (d: Uint8Array) => { let c = 0xffffffff; for (let i = 0; i < d.length; i++) c = crcTable[(c ^ d[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const used = new Set<string>()
  const parts: Uint8Array[] = [], central: Uint8Array[] = []
  let offset = 0
  for (const f of files) {
    let name = f.name.replace(/[\\/]+/g, '_') || 'file'
    for (let i = 2; used.has(name); i++) name = name.replace(/(\.[^.]*)?$/, (ext) => ` (${i})${ext}`)
    used.add(name)
    const nb = enc.encode(name), crc = crc32(f.data), size = f.data.length
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true)
    local.setUint32(14, crc, true); local.setUint32(18, size, true); local.setUint32(22, size, true); local.setUint16(26, nb.length, true)
    parts.push(new Uint8Array(local.buffer), nb, f.data)
    const cen = new DataView(new ArrayBuffer(46))
    cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); cen.setUint16(6, 20, true); cen.setUint16(8, 0x0800, true)
    cen.setUint32(16, crc, true); cen.setUint32(20, size, true); cen.setUint32(24, size, true); cen.setUint16(28, nb.length, true)
    cen.setUint32(42, offset, true)
    central.push(new Uint8Array(cen.buffer), nb)
    offset += 30 + nb.length + size
  }
  const cenSize = central.reduce((n, p) => n + p.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true)
  end.setUint32(12, cenSize, true); end.setUint32(16, offset, true)
  const all = [...parts, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of all) { out.set(p, at); at += p.length }
  return out
}
