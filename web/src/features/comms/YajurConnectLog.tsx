import { useEffect, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, apiPath } from '@/lib/api'
import type { ConnectLogList, ConnectLogItem, ConnectRecipientStatus } from '@shared/api/feature_yajur_connect'
import { CalendarDays, CheckCheck, Eye, AlertCircle, MessageSquare, RefreshCw } from 'lucide-react'
import { Badge, Button, Card, Dialog, EmptyState, ErrorState, Input, Loading, Select, Table, Td } from '@/components/ui'
import { PersonAvatar } from '@/components/ChatScreen'
import { plainReason } from './connect-errors'
import { ExportRows, SearchBox, type Column } from '@/components/rows'
import { formatDateTime } from '@/lib/utils'
import { STATUS_LABEL, STATUS_TONE } from './YajurConnectSend'
import { TitleActions } from './connect-title'

/* Delivery log, laid out like the original Connect app (owner, 2026-12-12):
   dates, status, Today, Refresh and count chips on one bar, the search under
   it, the student and parent under each number, Prev / Next paging.
   Earlier note: Delivery log (worker/src/routes/comms/yajur_connect_log.ts): every
   WhatsApp message the school queued, newest first, with why it failed. The
   route also returns each message's text and its type (what sent it). */

type LogType = 'notice' | 'direct' | 'reply' | 'test' | 'alert'
type LogItem = ConnectLogItem & { body?: string | null; type?: LogType; relation?: string | null; student_name?: string | null }
type LogList = Omit<ConnectLogList, 'items'> & { items: LogItem[] }

const TYPE_LABEL: Record<LogType, string> = {
  notice: 'Notice', direct: 'To one parent', reply: 'Chat reply', test: 'Test', alert: 'ERP alert',
}
const TYPES = (Object.keys(TYPE_LABEL) as LogType[]).map((t) => ({ value: t, label: TYPE_LABEL[t] }))
const STATUSES = (Object.keys(STATUS_LABEL) as ConnectRecipientStatus[]).map((s) => ({ value: s, label: STATUS_LABEL[s] }))
const typeLabel = (m: LogItem) => (m.type ? TYPE_LABEL[m.type] : '')

const EXPORT: Column<LogItem>[] = [
  { header: 'Recipient', value: (m) => m.recipient },
  { header: 'Parent', value: (m) => m.name },
  { header: 'Relation', value: (m) => m.relation ?? '' },
  { header: 'Student', value: (m) => m.student_name ?? '' },
  { header: 'Time', value: (m) => formatDateTime(m.queued_at) },
  { header: 'Type', value: typeLabel },
  { header: 'Via', value: (m) => m.template_code },
  { header: 'Status', value: (m) => STATUS_LABEL[m.status] },
  { header: 'Reason', value: (m) => plainReason(m.error) },
  { header: 'Message', value: (m) => m.body },
]

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const rel = (r: string | null | undefined) => (r ? r.charAt(0).toUpperCase() + r.slice(1).toLowerCase() : 'Parent')

export function LogTab() {
  const [type, setType] = useState('')
  const [status, setStatus] = useState('')
  const [from, setFrom] = useState(() => ymd(new Date()))
  const [to, setTo] = useState(() => ymd(new Date()))
  const [q, setQ] = useState('')
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(0)
  const [open, setOpen] = useState<LogItem | null>(null)
  useEffect(() => { const h = setTimeout(() => setTerm(q.trim()), 300); return () => clearTimeout(h) }, [q])
  useEffect(() => setPage(0), [type, status, from, to, term])
  const query = {
    type: type || undefined, status: status || undefined, from: from || undefined, to: to || undefined,
    q: term || undefined, page: page ? String(page) : undefined,
  }
  const log = useQuery({
    queryKey: ['connect', 'log', query],
    queryFn: () => api.get<LogList>(apiPath('GET /comms/yajur-connect/log', undefined, query)),
    placeholderData: keepPreviousData, refetchInterval: 30_000,
  })
  const d = log.data
  const pages = d ? Math.max(1, Math.ceil(d.total / d.page_size)) : 1
  const badDates = !!from && !!to && from > to
  const k = d?.counts
  const chip = (Icon: typeof CheckCheck, n: number | undefined, label: string, tone: string, st: string) => (
    <button type="button" onClick={() => setStatus(status === st ? '' : st)} aria-pressed={status === st}
      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] ${status === st ? 'border-primary bg-primary/10' : 'bg-card hover:bg-muted'}`}>
      <Icon className={`size-3.5 ${tone}`} aria-hidden /><b className="text-[14px] tabular-nums">{n ?? 0}</b><span className="text-muted-foreground">{label}</span>
    </button>
  )

  return (
    <div className="space-y-3">
      <TitleActions className="flex flex-wrap items-center justify-end gap-3">
        <span className="text-[13px] text-muted-foreground">{d ? `${d.total} ${d.total === 1 ? 'entry' : 'entries'}` : ''}</span>
        {d && <ExportRows rows={d.items} columns={EXPORT} name="delivery-log" label="Export" />}
      </TitleActions>
      <Card>
        <div className="space-y-3 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-[calc(50%-1.5rem)] sm:w-40"><Input type="date" value={from} onChange={setFrom} srLabel="From" /></div>
            <span className="text-[13px] text-muted-foreground">to</span>
            <div className="w-[calc(50%-1.5rem)] sm:w-40"><Input type="date" value={to} onChange={setTo} srLabel="To" /></div>
            <div className="w-full min-[420px]:w-36">
              <Select value={status} onChange={setStatus} options={[{ value: '', label: 'All' }, ...STATUSES]} />
            </div>
            <div className="w-full min-[420px]:w-40">
              <Select value={type} onChange={setType} options={[{ value: '', label: 'All types' }, ...TYPES]} />
            </div>
            <Button variant="secondary" onClick={() => { const t = ymd(new Date()); setFrom(t); setTo(t) }}><CalendarDays className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />Today</Button>
            <Button pending={log.isFetching} onClick={() => void log.refetch()}><RefreshCw className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />Refresh</Button>
            <div className="flex flex-wrap gap-1.5 lg:ms-auto">
              {chip(CheckCheck, k?.delivered, 'Delivered', 'text-success', 'delivered')}
              {chip(Eye, k?.read, 'Read', 'text-info', 'read')}
              {chip(AlertCircle, k?.failed, 'Failed', 'text-destructive', 'failed')}
              <span className="inline-flex items-center gap-1.5 rounded-lg border bg-card px-2.5 py-1.5 text-[12px]">
                <MessageSquare className="size-3.5" aria-hidden /><b className="text-[14px] tabular-nums">{k?.replies ?? 0}</b><span className="text-muted-foreground">Replies</span>
              </span>
            </div>
          </div>
          <SearchBox value={q} onChange={setQ} placeholder="Search by number, parent, child or template…" className="w-full" />
        </div>
      </Card>
      {badDates ? (
        <Card><EmptyState title="The From date is after the To date." body="Change one of the dates." /></Card>
      ) : log.isLoading ? <Loading /> : log.error || !d ? <ErrorState error={log.error} /> : (
        <>
          <Table head={['Recipient', 'Template', 'Sent time', 'Status', 'Events']} unpaged noExport empty={d.items.length === 0} emptyLabel="No messages match. Every WhatsApp message the school queues shows here, with its status.">
            {d.items.map((m) => (
              <tr key={m.id} className="align-top">
                <Td label="Recipient" className="min-w-[220px]">
                  <div className="flex gap-2.5">
                    <div className="shrink-0 max-sm:hidden"><PersonAvatar name={m.name ?? m.recipient} size={32} /></div>
                    <div className="min-w-0">
                      <div className="tabular-nums">+{m.recipient.replace(/^\+/, '')}</div>
                      {m.student_name && <div className="break-words text-[12px] text-muted-foreground">Student: {m.student_name}</div>}
                      {m.name && <div className="break-words text-[12px] text-muted-foreground">{m.student_name ? `${rel(m.relation)}: ` : ''}{m.name}</div>}
                    </div>
                  </div>
                </Td>
                <Td label="Template" className="min-w-[140px]">
                  <div className="break-words">{m.template_code ?? (m.type ? TYPE_LABEL[m.type] : '')}</div>
                  {m.template_code && m.type && <div className="text-[12px] text-muted-foreground">{TYPE_LABEL[m.type]}</div>}
                </Td>
                <Td label="Sent time" className="whitespace-nowrap">{formatDateTime(m.sent_at ?? m.queued_at)}</Td>
                <Td label="Status">
                  <Badge tone={STATUS_TONE[m.status]}>{STATUS_LABEL[m.status]}</Badge>
                  {m.error && <div className="mt-1 max-w-[280px] break-words text-[12px] text-muted-foreground">{plainReason(m.error)}</div>}
                </Td>
                <Td label="Events">
                  {m.body ? <Button size="sm" variant="secondary" onClick={() => setOpen(m)}>Message</Button> : <span className="text-muted-foreground">—</span>}
                </Td>
              </tr>
            ))}
          </Table>
          <div className="flex items-center justify-between gap-2 text-[14px]">
            <Button size="sm" variant="secondary" disabled={page === 0} onClick={() => setPage(page - 1)}>← Prev</Button>
            <span className="text-muted-foreground tabular-nums">Page {d.page + 1} of {pages}</span>
            <Button size="sm" variant="secondary" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Next →</Button>
          </div>
        </>
      )}
      {open && (
        <Dialog onClose={() => setOpen(null)} title={open.name ?? open.recipient} description={`${formatDateTime(open.queued_at)} · ${STATUS_LABEL[open.status]}`}>
          <p className="whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3 text-[14px]">{open.body}</p>
          {open.error && <p className="mt-2 break-words text-[14px] text-destructive">{plainReason(open.error)}</p>}
        </Dialog>
      )}
    </div>
  )
}
