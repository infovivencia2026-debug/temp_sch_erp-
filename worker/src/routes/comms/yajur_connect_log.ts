/* Yajur Connect Log (comms.connect.read): every WhatsApp message in
   message_log, and those the school's earlier Connect app sent
   (wa_history_log), newest first, with the parent's or staff member's name where
   the number matches one. Filters: status, type, a date range (queued day, UTC) and
   a search over the number, the template and the name. 50 a page. */
import type { Router } from '../../router'
import { badRequest } from '../../http'
import { normalisePhone } from '../admin/msg_guard'
import { recipientStatus } from '../../services/wa_send'
import { isoZ } from './common'
import { MIRRORED, MIRROR_TEMPLATE } from '../../services/wa_history'
import type { ConnectLogItem, ConnectRecipientStatus } from '@shared/api/feature_yajur_connect'

const PAGE = 50
const DAY = /^\d{4}-\d{2}-\d{2}$/
const STATUS_SQL: Record<ConnectRecipientStatus, string> = {
  queued: `m.status NOT IN ('sent','delivered','read','failed','suppressed')`,
  sent: `m.status = 'sent'`, delivered: `m.status = 'delivered'`, read: `m.status = 'read'`, failed: `m.status = 'failed'`, blocked: `m.status = 'suppressed'`,
}
const last10 = (p: string) => normalisePhone(p).slice(-10)

/* What sent it, from message_log.source_kind: a notice (broadcast), a message
   to one parent, a chat reply, a test, or anything else the ERP queues. */
export type ConnectLogType = 'notice' | 'direct' | 'reply' | 'test' | 'alert'
const TYPE_SOURCE: Record<Exclude<ConnectLogType, 'alert'>, string> = {
  notice: 'wa_campaign', direct: 'wa_connect_new', reply: 'wa_connect', test: 'connect_test',
}
const KNOWN = Object.values(TYPE_SOURCE)
const typeOf = (src: string | null): ConnectLogType =>
  (Object.keys(TYPE_SOURCE) as (keyof typeof TYPE_SOURCE)[]).find((k) => TYPE_SOURCE[k] === src) ?? 'alert'

/* In one shape: the ERP's own rows, the copied history, and what the other app
   has sent since that copy (its messages arrive in wa_messages). */
const SRC = `(SELECT id, recipient, template_code, status, error, body, source_kind, queued_at, sent_at, NULL AS h_name, NULL AS h_relation, NULL AS h_student
    FROM message_log WHERE channel = 'whatsapp'
  UNION ALL SELECT id, recipient, template, status, error, body, 'wa_campaign', queued_at, queued_at, name, relation, student_name FROM wa_history_log
  UNION ALL SELECT m.id, '+' || c.phone, ${MIRROR_TEMPLATE}, coalesce(m.status, 'sent'), NULL, m.text, CASE WHEN m.kind = 'template' THEN 'wa_campaign' ELSE 'wa_connect' END, m.at, m.at, NULL, NULL, NULL
    FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id WHERE ${MIRRORED})`

export function registerYajurConnectLog(r: Router, perm: string): void {
  r.typed('GET /comms/yajur-connect/log', perm, async (c) => {
    const q = c.url.searchParams
    const where = ['1 = 1'], args: unknown[] = []
    const status = q.get('status') || ''
    if (status) {
      if (!(status in STATUS_SQL)) throw badRequest('unknown status')
      where.push(STATUS_SQL[status as ConnectRecipientStatus])
    }
    const from = q.get('from') || '', to = q.get('to') || ''
    if ((from && !DAY.test(from)) || (to && !DAY.test(to))) throw badRequest('dates must be YYYY-MM-DD')
    if (from && to && from > to) throw badRequest('the from date is after the to date')
    const type = q.get('type') || ''
    if (type) {
      if (type === 'alert') { where.push(`coalesce(m.source_kind, '') NOT IN (${KNOWN.map(() => '?').join(',')})`); args.push(...KNOWN) }
      else if (type in TYPE_SOURCE) { where.push(`m.source_kind = ?`); args.push(TYPE_SOURCE[type as keyof typeof TYPE_SOURCE]) }
      else throw badRequest('unknown type')
    }
    if (from) { where.push(`m.queued_at >= ?`); args.push(from) }
    if (to) { where.push(`m.queued_at < date(?, '+1 day')`); args.push(to) }

    // Every known number with its name: guardians first, then staff.
    // With a guardian, the relation and one of their children, shown under the number.
    const people = await c.db.prepare(`SELECT g.full_name AS name, g.phone, g.relation,
          (SELECT trim(s.first_name || ' ' || coalesce(s.last_name, '')) FROM student_guardians sg JOIN students s ON s.id = sg.student_id
            WHERE sg.guardian_id = g.id ORDER BY sg.is_primary DESC LIMIT 1) AS student
        FROM guardians g WHERE trim(coalesce(g.phone, '')) <> ''
        UNION ALL SELECT trim(first_name || ' ' || coalesce(last_name, '')), phone, NULL, NULL FROM employees WHERE trim(coalesce(phone, '')) <> ''`)
      .all<{ name: string; phone: string; relation: string | null; student: string | null }>()
    const names = new Map<string, string>()
    const extra = new Map<string, { relation: string | null; student: string | null }>()
    for (const p of people.results) {
      const k = last10(p.phone)
      if (k && !names.has(k)) { names.set(k, p.name); extra.set(k, { relation: p.relation, student: p.student }) }
    }

    const term = (q.get('q') ?? '').trim().slice(0, 60)
    if (term) {
      const lower = term.toLowerCase(), digits = term.replace(/\D/g, '')
      const hits = [...names].filter(([, n]) => n.toLowerCase().includes(lower)).map(([k]) => k).slice(0, 50)
      const ors = [`m.template_code LIKE ?`, `m.h_name LIKE ?`, `m.h_student LIKE ?`]
      const like = `%${term.replace(/[%_]/g, '')}%`
      args.push(like, like, like)
      if (digits.length >= 4) { ors.push(`m.recipient LIKE ?`); args.push(`%${digits}%`) }
      for (const k of hits) { ors.push(`m.recipient LIKE ?`); args.push(`%${k}`) }
      where.push(`(${ors.join(' OR ')})`)
    }
    const n = Number(q.get('page') ?? 0)
    const page = Number.isInteger(n) && n >= 0 ? n : 0
    const w = where.join(' AND ')
    // The count chips: the same filters without the status one, plus parents' replies in the date range.
    const noStatus = status ? where.filter((x) => x !== STATUS_SQL[status as ConnectRecipientStatus]).join(' AND ') : w
    const tally = await c.db.prepare(`SELECT sum(m.status = 'delivered') AS delivered, sum(m.status = 'read') AS read, sum(m.status IN ('failed','suppressed')) AS failed
        FROM ${SRC} m WHERE ${noStatus}`).bind(...args).first<{ delivered: number | null; read: number | null; failed: number | null }>()
    const rw = [`direction = 'in'`], ra: unknown[] = []
    if (from) { rw.push(`substr(at, 1, 10) >= ?`); ra.push(from) }
    if (to) { rw.push(`substr(at, 1, 10) <= ?`); ra.push(to) }
    const replies = await c.db.prepare(`SELECT count(*) AS n FROM wa_messages WHERE ${rw.join(' AND ')}`).bind(...ra).first<{ n: number }>()
    const total = await c.db.prepare(`SELECT count(*) AS n FROM ${SRC} m WHERE ${w}`).bind(...args).first<{ n: number }>()
    const rows = await c.db.prepare(`SELECT m.id, m.recipient, m.template_code, m.status, m.error, m.body, m.source_kind, ${isoZ('m.queued_at')} AS queued_at, ${isoZ('m.sent_at')} AS sent_at, m.h_name, m.h_relation, m.h_student
        FROM ${SRC} m WHERE ${w} ORDER BY m.queued_at DESC, m.id LIMIT ? OFFSET ?`).bind(...args, PAGE, page * PAGE)
      .all<{ id: string; recipient: string; template_code: string | null; status: string; error: string | null; body: string | null; source_kind: string | null; queued_at: string; sent_at: string | null; h_name: string | null; h_relation: string | null; h_student: string | null }>()
    // body and type ride along beyond ConnectLogItem; the Delivery log reads them.
    const items: (ConnectLogItem & { body: string | null; type: ConnectLogType; relation: string | null; student_name: string | null })[] = rows.results.map((m) => ({
      id: m.id, recipient: m.recipient, name: m.h_name ?? names.get(last10(m.recipient)) ?? null, template_code: m.template_code,
      status: recipientStatus(m.status), error: m.error, queued_at: m.queued_at, sent_at: m.sent_at, body: m.body, type: typeOf(m.source_kind),
      relation: m.h_relation ?? extra.get(last10(m.recipient))?.relation ?? null, student_name: m.h_student ?? extra.get(last10(m.recipient))?.student ?? null,
    }))
    return {
      items, total: Number(total?.n ?? 0), page, page_size: PAGE,
      counts: { delivered: Number(tally?.delivered ?? 0), read: Number(tally?.read ?? 0), failed: Number(tally?.failed ?? 0), replies: Number(replies?.n ?? 0) },
    }
  })
}
