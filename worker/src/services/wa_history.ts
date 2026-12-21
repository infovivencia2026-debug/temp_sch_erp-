/* Notices the school's other WhatsApp app (Connect) sent, shown among the ERP's
   own in Notice history (owner, 2026-12-21: "copy all", and "when they send from
   real should also be here"). Two sources, neither can be sent again from here:
   - wa_history_notices / wa_history_log: copied once, up to a moment;
   - after that moment, the copies Connect posts of each message it sends
     (wa_messages with a wamid and no message_log row), grouped back into
     notices: one template, at least five messages, no gap over ten minutes. */
import { HttpError, badRequest } from '../http'
import { recipientStatus } from './wa_send'
import type { ConnectCampaign, ConnectCampaignDetail } from '@shared/api/feature_yajur_connect'

interface HistoryNotice {
  id: string; name: string; template: string; body: string; header_image_url: string | null; audience_label: string
  recipient_count: number; failed: number; created_by_name: string | null; created_at: string
}

const view = (r: HistoryNotice): ConnectCampaign => ({
  id: r.id, name: r.name, template_code: r.template, template_name: r.template.replace(/_/g, ' ').replace(/^./, (ch) => ch.toUpperCase()), values: {}, rendered: r.body,
  // A copied notice's picture is our own saved file, served by the media route under the notice's id.
  header_image_url: r.header_image_url?.startsWith('r2:') ? `/api/v1/comms/yajur-connect/media/${r.id}` : r.header_image_url,
  audience: { scope: 'school', ids: [], relation: 'both' }, audience_label: r.audience_label, recipient_count: r.recipient_count, opted_out: 0,
  schedule_id: null, created_by_name: r.created_by_name, created_at: r.created_at,
  counts: { sent: Math.max(0, r.recipient_count - r.failed), failed: r.failed },
})

/** The template of a mirrored message; its media_name is "tpl:{json}", which is cut short when long. */
export const MIRROR_TEMPLATE = `CASE WHEN m.media_name LIKE 'tpl:%' AND json_valid(substr(m.media_name, 5)) THEN json_extract(substr(m.media_name, 5), '$.n') END`
/** Messages the other app sent after the one-time copy. Ten minutes on, as our copy of a message is stamped a little later than its log row, and the last notice would show twice. */
export const MIRRORED = `m.direction = 'out' AND m.message_log_id IS NULL AND m.wa_id LIKE 'wamid.%' AND m.at > coalesce((SELECT strftime('%Y-%m-%dT%H:%M:%fZ', max(queued_at), '+10 minutes') FROM wa_history_log), '')`

/* In one shape: the ERP's own rows, the copied history, and what the other app
   has sent since that copy (its messages arrive in wa_messages). */
export const WA_LOG = `(SELECT id, recipient, template_code, status, error, body, source_kind, queued_at, sent_at, student_id, NULL AS h_name, NULL AS h_relation, NULL AS h_student
    FROM message_log WHERE channel = 'whatsapp'
  UNION ALL SELECT id, recipient, template, status, error, body, 'wa_campaign', queued_at, queued_at, NULL, name, relation, student_name FROM wa_history_log
  UNION ALL SELECT m.id, '+' || c.phone, ${MIRROR_TEMPLATE}, coalesce(m.status, 'sent'), NULL, m.text, CASE WHEN m.kind = 'template' THEN 'wa_campaign' ELSE 'wa_connect' END, m.at, m.at, NULL, NULL, NULL, NULL
    FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id WHERE ${MIRRORED})`

const GAP_MS = 10 * 60_000, MIN_SIZE = 5
interface Minute { template: string; minute: string; n: number; failed: number; first_id: string; has_media: number }

async function mirroredNotices(db: D1Database, templateBody: Map<string, string>): Promise<ConnectCampaign[]> {
  const rows = (await db.prepare(`SELECT ${MIRROR_TEMPLATE} AS template, substr(m.at, 1, 16) AS minute, count(*) AS n, sum(m.status = 'failed') AS failed,
        min(m.id) AS first_id, max(m.media_id IS NOT NULL) AS has_media
      FROM wa_messages m WHERE m.kind = 'template' AND ${MIRRORED} GROUP BY 1, 2 ORDER BY 1, 2`).all<Minute>()).results.filter((r) => r.template)
  const groups: { template: string; from: string; to: string; n: number; failed: number; first: Minute }[] = []
  for (const r of rows) {
    const g = groups.at(-1)
    if (g && g.template === r.template && Date.parse(r.minute + ':00Z') - Date.parse(g.to + ':00Z') <= GAP_MS) { g.to = r.minute; g.n += r.n; g.failed += r.failed }
    else groups.push({ template: r.template, from: r.minute, to: r.minute, n: r.n, failed: r.failed, first: r })
  }
  return groups.filter((g) => g.n >= MIN_SIZE).map((g) => view({
    id: `snt_${g.from}_${g.template}`, name: g.template, template: g.template, body: templateBody.get(g.template) ?? '',
    header_image_url: g.first.has_media ? `/api/v1/comms/yajur-connect/media/${g.first.first_id}` : null, audience_label: 'Sent from Yajur Connect',
    recipient_count: g.n, failed: g.failed, created_by_name: null, created_at: g.from + ':00.000Z',
  }))
}

async function bodies(db: D1Database): Promise<Map<string, string>> {
  const r = await db.prepare(`SELECT wa_template_name AS n, body FROM message_templates WHERE channel = 'whatsapp' AND trim(coalesce(wa_template_name, '')) <> ''`).all<{ n: string; body: string | null }>()
  return new Map(r.results.map((x) => [x.n, x.body ?? '']))
}

export async function historyNotices(db: D1Database): Promise<ConnectCampaign[]> {
  const old = (await db.prepare(`SELECT * FROM wa_history_notices ORDER BY created_at DESC LIMIT 500`).all<HistoryNotice>()).results
  return [...await mirroredNotices(db, await bodies(db)), ...old.map(view)]
}

export const isHistoryId = (id: string) => /^(cmp_|snt_)/.test(id)

export async function historyNotice(db: D1Database, id: string): Promise<ConnectCampaignDetail> {
  if (id.startsWith('snt_')) {
    const m = /^snt_(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})_([a-z0-9_]{1,512})$/.exec(id)
    if (!m) throw badRequest('invalid campaign id')
    const campaign = (await mirroredNotices(db, await bodies(db))).find((x) => x.id === id)
    if (!campaign) throw new HttpError(404, 'that campaign does not exist')
    // The notice's own messages: this template from its first minute on, up to its count.
    const rows = await db.prepare(`SELECT m.id, '+' || c.phone AS recipient, coalesce(g.full_name, c.profile_name) AS name,
          trim(s.first_name || ' ' || coalesce(nullif(trim(s.middle_name), '') || ' ', '') || coalesce(s.last_name, '')) AS student, m.status, m.at
        FROM wa_messages m JOIN wa_conversations c ON c.id = m.conversation_id LEFT JOIN guardians g ON g.id = c.guardian_id LEFT JOIN students s ON s.id = c.student_id
        WHERE m.kind = 'template' AND ${MIRRORED} AND ${MIRROR_TEMPLATE} = ? AND m.at >= ? ORDER BY m.at LIMIT ?`).bind(m[2], m[1], Math.min(5000, campaign.recipient_count))
      .all<{ id: string; recipient: string; name: string | null; student: string | null; status: string | null; at: string }>()
    return { campaign, recipients: rows.results.map((l) => ({ id: l.id, recipient: l.recipient, parent_name: l.name, student_name: l.student, class: null, status: recipientStatus(l.status ?? 'sent'), error: null, at: l.at })) }
  }
  const row = await db.prepare(`SELECT * FROM wa_history_notices WHERE id = ?`).bind(id).first<HistoryNotice>()
  if (!row) throw new HttpError(404, 'that campaign does not exist')
  const logs = await db.prepare(`SELECT id, recipient, name, student_name, status, error, queued_at FROM wa_history_log WHERE notice_id = ? ORDER BY queued_at, id LIMIT 5000`)
    .bind(id).all<{ id: string; recipient: string; name: string | null; student_name: string | null; status: string; error: string | null; queued_at: string }>()
  return {
    campaign: view(row),
    recipients: logs.results.map((l) => ({ id: l.id, recipient: l.recipient, parent_name: l.name, student_name: l.student_name, class: null,
      status: recipientStatus(l.status), error: l.error, at: l.queued_at })),
  }
}
