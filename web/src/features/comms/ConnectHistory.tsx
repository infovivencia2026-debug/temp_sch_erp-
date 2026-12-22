import { useState, type ReactNode } from 'react'
import { Check, ChevronRight, MessageSquareText, Send } from 'lucide-react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import type { ConnectCampaign, ConnectRecipientStatus, ConnectRepeat, ConnectSchedule } from '@shared/api/feature_yajur_connect'
import {
  Badge, Button, Card, ConfirmButton, Dialog, EmptyState, ErrorState, FormNotice, Loading, Switch, Table, Td, SEG_BAR, segClass,
} from '@/components/ui'
import { formatDateTime } from '@/lib/utils'
import { SearchBox } from '@/components/rows'
import { fieldLabel, STATUS_LABEL, STATUS_TONE } from './YajurConnectSend'
import { TitleActions } from './connect-title'
import { plainReason, saveReport, saveReports } from './ConnectSendNotice'

/* Notice history, as the original Connect app lays it out (owner, 2026-12-12):
   All / Sent / Scheduled, a search, New, "N campaigns" and one row card per
   notice with its picture, audience and an "x of y sent · z failed" bar.
   Earlier note: Notice history: every notice (broadcast) sent or scheduled, with how it
   went. Reads GET /comms/yajur-connect/campaigns, campaigns/{id} and
   schedules; a schedule can be paused, resumed or deleted as on the Send screen. */

const REPEAT_LABEL: Record<ConnectRepeat, string> = { once: 'Once', daily: 'Every day', weekly: 'Every week', monthly: 'Every month' }
const n = (c: ConnectCampaign, k: ConnectRecipientStatus) => c.counts[k] ?? 0

const dt = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
const day = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
type Tab = 'all' | 'sent' | 'scheduled'

/** Our own pictures come in a small copy for lists and a screen-sized one for reading. */
const sized = (url: string, size: 'thumb' | 'view') => (url.includes('/api/v1/') ? `${url}${url.includes('?') ? '&' : '?'}size=${size}` : url)
/** "Grade 1, Grade 2, Grade 3 +10 more", as the original app shortens a long list. */
const shortAudience = (label: string) => { const p = label.split(', '); return p.length > 3 ? `${p.slice(0, 3).join(', ')} +${p.length - 3} more` : label }

/* The notice's picture, like the original app's row thumbnail; the message icon when there is none or its link has expired. */
function Thumb({ image }: { image: string | null }) {
  const [broken, setBroken] = useState(false)
  if (image && !broken) return <img src={sized(image, 'thumb')} alt="" loading="lazy" decoding="async" onError={() => setBroken(true)} className="size-11 shrink-0 rounded-md border object-cover" />
  return <span className="grid size-11 shrink-0 place-items-center rounded-md bg-muted"><MessageSquareText className="size-5 text-muted-foreground" aria-hidden /></span>
}

function Row({ image, title, meta, right, onOpen, extra, picked }: { image: string | null; title: string; meta: string[]; right: ReactNode; onOpen?: () => void; extra?: ReactNode; picked?: boolean }) {
  const inner = (
    <>
      {picked !== undefined && <span aria-hidden className={`grid size-6 shrink-0 place-items-center rounded-md border-2 ${picked ? 'border-primary bg-primary text-primary-foreground' : 'border-border'}`}>{picked && <Check className="size-4" />}</span>}
      <Thumb image={image} />
      <div className="min-w-0 flex-1">
        <div className="break-words font-medium">{title}</div>
        <div className="mt-0.5 flex flex-wrap gap-x-3 text-[13px] text-muted-foreground">{meta.filter(Boolean).map((m, i) => <span key={i} className="break-words">{m}</span>)}</div>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1 max-sm:w-full max-sm:items-start">{right}</div>
    </>
  )
  return (
    <li>
      {onOpen ? (
        <button type="button" onClick={onOpen} aria-pressed={picked} className="group flex w-full flex-wrap items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-primary/5 sm:flex-nowrap">
          {inner}<ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-1 group-hover:text-primary motion-reduce:transition-none max-sm:hidden" aria-hidden />
        </button>
      ) : <div className="flex flex-wrap items-center gap-3 px-4 py-3 sm:flex-nowrap">{inner}</div>}
      {extra}
    </li>
  )
}

function Progress({ c }: { c: ConnectCampaign }) {
  const failed = n(c, 'failed') + n(c, 'blocked')
  // While a notice is still being queued its own total is not saved yet: count what is queued so far.
  const people = Math.max(c.recipient_count, Object.values(c.counts).reduce((a, x) => a + (x ?? 0), 0))
  const sent = Math.max(0, people - n(c, 'queued') - failed)
  const total = Math.max(1, people)
  return (
    <div className="w-full sm:w-44">
      <div className="flex h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
        <span className="bg-primary" style={{ width: `${(sent / total) * 100}%` }} />
        <span className="bg-destructive" style={{ width: `${(failed / total) * 100}%` }} />
      </div>
      <div className="mt-1 text-[12px] text-muted-foreground sm:text-right">
        {sent} of {people} sent{failed > 0 && <> · <span className="text-destructive">{failed} failed</span></>}
      </div>
    </div>
  )
}

export default function ConnectHistory({ onNew }: { onNew?: () => void }) {
  const qc = useQueryClient()
  const [tab, setTab] = useState<Tab>('all')
  const [q, setQ] = useState('')
  const [open, setOpen] = useState<string | null>(null)
  const [picking, setPicking] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [saving, setSaving] = useState('')
  const [saveErr, setSaveErr] = useState<unknown>(null)
  const camps = useQuery({ queryKey: ['connect', 'campaigns'], queryFn: () => api.call('GET /comms/yajur-connect/campaigns'), refetchInterval: 30_000 })
  const scheds = useQuery({ queryKey: ['connect', 'schedules'], queryFn: () => api.call('GET /comms/yajur-connect/schedules'), refetchInterval: 60_000 })
  const done = () => qc.invalidateQueries({ queryKey: ['connect', 'schedules'] })
  const toggle = useMutation({
    mutationFn: (v: { id: string; active: boolean }) => api.call('PUT /comms/yajur-connect/schedules/{id}', { params: { id: v.id }, body: { active: v.active } }),
    onSuccess: done,
  })
  const remove = useMutation({ mutationFn: (id: string) => api.call('DELETE /comms/yajur-connect/schedules/{id}', { params: { id } }), onSuccess: done })
  const term = q.trim().toLowerCase()
  const hit = (...xs: (string | null | undefined)[]) => !term || xs.some((x) => (x ?? '').toLowerCase().includes(term))
  const sent = (camps.data?.items ?? []).filter((c) => hit(c.name, c.template_name, c.template_code, c.audience_label, c.rendered))
  const sched = (scheds.data?.items ?? []).filter((x) => hit(x.name, x.template_code, x.audience_label))
  const count = (tab !== 'scheduled' ? sent.length : 0) + (tab !== 'sent' ? sched.length : 0)
  const pick = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  const stopPicking = () => { setPicking(false); setPicked([]) }
  const download = async () => {
    if (!picked.length || saving) return
    setSaveErr(null)
    try {
      const list = []
      for (const [i, id] of picked.entries()) {
        setSaving(`Getting ${i + 1} of ${picked.length}…`)
        list.push(await qc.fetchQuery({ queryKey: ['connect', 'campaign', id], queryFn: () => api.call('GET /comms/yajur-connect/campaigns/{id}', { params: { id } }) }))
      }
      saveReports(list, `Notices report ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}`)
      stopPicking()
    } catch (e) { setSaveErr(e) } finally { setSaving('') }
  }
  const loading = camps.isLoading || scheds.isLoading
  const err = camps.error ?? scheds.error

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className={SEG_BAR} role="tablist">
          {(['all', 'sent', 'scheduled'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={segClass(tab === k)} onClick={() => setTab(k)}>{k === 'all' ? 'All' : k === 'sent' ? 'Sent' : 'Scheduled'}</button>
          ))}
        </div>
        <div className="flex w-full gap-2 sm:w-auto">
          <SearchBox value={q} onChange={setQ} placeholder="Search name, description or template" className="min-w-0 flex-1 sm:w-80" />
          {tab !== 'scheduled' && !picking && <Button variant="secondary" onClick={() => setPicking(true)}>Select to download</Button>}
          {onNew && <TitleActions><Button onClick={onNew}><Send className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />New</Button></TitleActions>}
        </div>
      </div>
      {loading ? <Loading /> : err ? <ErrorState error={err} /> : (
        <>
          {picking ? (
            <div className="sticky top-0 z-[2] flex flex-wrap items-center gap-2 rounded-xl border bg-card px-3 py-2 shadow-sm">
              <span className="me-auto text-[14px] font-medium">{picked.length ? `${picked.length} selected` : 'Tap the notices to download'}</span>
              <Button variant="ghost" size="sm" onClick={() => setPicked(picked.length === sent.length ? [] : sent.map((c) => c.id))}>{picked.length === sent.length ? 'Clear all' : `Select all ${sent.length}`}</Button>
              <Button variant="ghost" size="sm" onClick={stopPicking}>Cancel</Button>
              <Button size="sm" disabled={!picked.length || !!saving} onClick={download}>{saving || 'Download Excel'}</Button>
            </div>
          ) : <p className="text-[13px] text-muted-foreground">{count} {count === 1 ? 'campaign' : 'campaigns'}</p>}
          {count === 0 ? (
            <Card><EmptyState title={term ? 'Nothing matches.' : tab === 'scheduled' ? 'Nothing scheduled.' : 'No notices sent yet.'} body="A notice sent or scheduled from Send a notice is kept here." /></Card>
          ) : (
            <Card>
              <ul>
                {[
                  ...(tab !== 'sent' && !picking ? sched.map((x) => ({ at: x.next_run_at ? '9999' : x.last_run_at ?? '', el: () => {
                  const st = scheduleState(x)
                  return (
                    <Row key={`s${x.id}`} image={x.header_image_url} title={x.name}
                      meta={[x.template_code, x.audience_label, x.next_run_at && x.active ? `Next ${dt(x.next_run_at)}` : '', REPEAT_LABEL[x.repeat] ?? x.repeat, x.last_run_at ? `Last ${dt(x.last_run_at)}` : '']}
                      right={<>
                        <Badge tone={st.tone}>{st.label}</Badge>
                        <div className="flex items-center gap-2">
                          {x.next_run_at && <Switch on={x.active} onChange={(v) => toggle.mutate({ id: x.id, active: v })} label={`Run ${x.name}`} />}
                          {x.last_campaign_id && <Button size="sm" variant="secondary" onClick={() => setOpen(x.last_campaign_id!)}>Open</Button>}
                          <ConfirmButton variant="ghost" size="sm" tone="danger" question={`Delete the schedule "${x.name}"?`} confirmLabel="Delete" onConfirm={() => remove.mutate(x.id)}>Delete</ConfirmButton>
                        </div>
                      </>}
                      extra={x.last_error ? <p className="px-4 pb-3 text-[12px] text-destructive">{x.last_error}</p> : undefined} />
                  )
                } })) : []),
                  ...(tab !== 'scheduled' ? sent.map((c) => ({ at: c.created_at, el: () => {
                  const waiting = n(c, 'queued')
                  return (
                    <Row key={c.id} image={c.header_image_url} onOpen={() => (picking ? pick(c.id) : setOpen(c.id))} picked={picking ? picked.includes(c.id) : undefined}
                      title={`${c.name}${c.name.includes(day(c.created_at)) ? '' : ` · ${day(c.created_at)}`}`}
                      meta={[c.template_name ?? c.template_code, shortAudience(c.audience_label), dt(c.created_at)]}
                      right={<><Badge tone={waiting ? 'neutral' : 'success'}>{waiting ? `Sending, ${waiting} left` : 'Sent'}</Badge><Progress c={c} /></>} />
                  )
                } })) : []),
                ].sort((a, b) => b.at.localeCompare(a.at)).map((r) => r.el())}
              </ul>
            </Card>
          )}
        </>
      )}
      <FormNotice error={toggle.error ?? remove.error ?? saveErr} />
      {open && <CampaignDetail id={open} listed={camps.data?.items.find((x) => x.id === open)} onClose={() => setOpen(null)} />}
    </div>
  )
}

function scheduleState(s: ConnectSchedule): { label: string; tone: 'info' | 'neutral' | 'success' } {
  if (!s.next_run_at) return { label: 'Done', tone: 'success' }
  return s.active ? { label: 'Scheduled', tone: 'info' } : { label: 'Paused', tone: 'neutral' }
}

/** listed: the notice as the list already has it, shown at once while the people load. */
function CampaignDetail({ id, listed, onClose }: { id: string; listed?: ConnectCampaign; onClose: () => void }) {
  const d = useQuery({ queryKey: ['connect', 'campaign', id], queryFn: () => api.call('GET /comms/yajur-connect/campaigns/{id}', { params: { id } }), refetchInterval: (x) => (x.state.data?.campaign.counts.queued ? 15_000 : false) })
  const c = d.data?.campaign ?? listed
  const [shown, setShown] = useState(50)
  const people = d.data?.recipients ?? []
  return (
    <Dialog onClose={onClose} title={c?.name ?? 'Notice'} description={c ? `${formatDateTime(c.created_at)}${c.created_by_name ? ' · ' + c.created_by_name : ''}` : undefined} size="lg">
      {!c ? (d.error ? <ErrorState error={d.error} /> : <Loading />) : (
        <div className="space-y-4 text-[14px]">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
            <dt className="text-muted-foreground">Template</dt><dd className="min-w-0 truncate">{c.template_name ?? c.template_code}</dd>
            <dt className="text-muted-foreground">Audience</dt><dd className="min-w-0">{c.audience_label}</dd>
            <dt className="text-muted-foreground">Sent to</dt><dd>{c.recipient_count}{c.opted_out ? `, ${c.opted_out} opted out and left out` : ''}</dd>
          </dl>
          {c.header_image_url && <a href={c.header_image_url} target="_blank" rel="noreferrer" title="Open the picture" className="block w-fit"><img src={sized(c.header_image_url, 'view')} alt="Notice picture" decoding="async" className="h-72 max-w-full rounded-md border bg-muted object-contain" /></a>}
          <p className="whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-3">{c.rendered.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => `[${fieldLabel(k)}]`)}</p>
          {d.data && <Button variant="secondary" size="sm" onClick={() => saveReport(d.data!)}>Download Excel (sent, failed, reason)</Button>}
          {d.error ? <ErrorState error={d.error} /> : d.isLoading ? <Loading /> : <Table head={['Parent', 'Student', 'Number', 'Status']} empty={people.length === 0} emptyLabel="No messages were queued." noExport>
            {people.slice(0, shown).map((r) => (
              <tr key={r.id}>
                <Td label="Parent" className="max-w-[200px] truncate">{r.parent_name ?? ''}</Td>
                <Td label="Student" className="max-w-[220px] truncate">{r.student_name ?? ''}{r.class ? `, ${r.class}` : ''}</Td>
                <Td label="Number" className="whitespace-nowrap tabular-nums">{r.recipient}</Td>
                <Td label="Status">
                  <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                  {r.error && (r.status === 'failed' || r.status === 'blocked') && <div className="mt-1 max-w-[260px] break-words text-[12px] text-muted-foreground">{plainReason(r.error)}</div>}
                </Td>
              </tr>
            ))}
          </Table>}
          {people.length > shown && <Button variant="secondary" onClick={() => setShown(shown + 100)}>{`Show more (${people.length - shown} left)`}</Button>}
        </div>
      )}
    </Dialog>
  )
}
