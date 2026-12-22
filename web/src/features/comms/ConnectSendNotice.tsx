import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Clock } from 'lucide-react'
import { api } from '@/lib/api'
import { saveExcel } from '@/lib/sheet'
import type { ConnectCampaignDetail, ConnectAudience, ConnectBroadcastBody, ConnectRelation, ConnectRepeat, ConnectSendTemplate } from '@shared/api/feature_yajur_connect'
import { Badge, Button, Card, Checkbox, Dialog, ErrorState, Field, FormNotice, Input, Loading, Select, Textarea } from '@/components/ui'
import EarlierMessages from './EarlierMessages'
import HeaderImage from './ConnectHeaderImage'
import { cn } from '@/lib/utils'
import { CheckBeforeSending, MERGE_FIELDS, RELATIONS, REPEATS, SchoolName, TEST_WHO, fieldLabel, emptyFields, fill, missing, namesParent, withNames } from './YajurConnectSend'
import { TitleActions } from './connect-title'

/* SEND A NOTICE (owner-approved design, "Connect in our ERP - preview.html" #send):
   Audience and Message on the left, a live WhatsApp-style preview on the right,
   a bar with the count and Schedule / Review & Send at the bottom. Both buttons
   only open Check before sending; nothing is queued until it is confirmed there.
   The buttons stay off while the recipient count is loading or out of date, so
   the number confirmed is the number sent (the confirmed body is frozen). */

const SCOPE_LABEL: Record<ConnectAudience['scope'], string> = {
  school: 'Whole school', classes: 'Classes', sections: 'Sections', staff: 'All staff', departments: 'Departments',
}
const SAMPLE_PARENT: Record<string, string> = { parent_name: "Parent's name", student_name: "Student's name", class: 'Class', staff_name: "Staff member's name" }
const SAMPLE_STAFF: Record<string, string> = { parent_name: "Staff member's name", staff_name: "Staff member's name", student_name: '', class: '' }
const TOKEN = /\{\{\s*([a-z0-9_]+)\s*\}\}/g

/** The message as the recipient reads it: per-recipient parts highlighted, typed values in bold, a field left empty as the gap the parent sees. */
function LiveText({ text, values, sample, depth = 0 }: { text: string; values: Record<string, string>; sample: Record<string, string>; depth?: number }) {
  const school = useContext(SchoolName)
  const parts: ReactNode[] = []
  let last = 0
  for (const m of text.matchAll(TOKEN)) {
    parts.push(text.slice(last, m.index))
    const k = m[1]
    const at = m.index ?? 0
    if (k === 'school_name' && school) parts.push(school)
    else if (MERGE_FIELDS.includes(k)) parts.push(<span key={at} className="rounded bg-primary/15 px-1 font-medium text-primary">{sample[k] || fieldLabel(k)}</span>)
    else if (depth === 0 && values[k]?.trim()) parts.push(<strong key={at}><LiveText text={values[k]} values={values} sample={sample} depth={1} /></strong>)
    // Left empty: nothing, as the parent will read it.
    last = at + m[0].length
  }
  parts.push(text.slice(last))
  return <>{parts}</>
}

function Step({ n, label, done, on }: { n: number; label: string; done: boolean; on: boolean }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[13px] font-medium',
      done ? 'border-success/40 bg-success/10 text-success' : on ? 'border-primary/40 bg-primary/10 text-primary' : 'text-muted-foreground')}>
      <span className={cn('grid size-5 place-items-center rounded-full text-[11px] font-bold',
        done ? 'bg-success text-primary-foreground' : on ? 'bg-primary text-primary-foreground' : 'bg-muted')}>
        {done ? <Check className="size-3" aria-hidden /> : n}
      </span>
      {label}
    </span>
  )
}

type Frozen = { body: ConnectBroadcastBody; later: boolean; runAt: string; repeat: ConnectRepeat }

export default function SendNotice({ templates, initialCode = '' }: { templates: ConnectSendTemplate[]; initialCode?: string }) {
  const qc = useQueryClient()
  const school = useContext(SchoolName)
  const [name, setName] = useState('')
  const [code, setCode] = useState(templates.some((x) => x.code === initialCode) ? initialCode : '')
  const [values, setValues] = useState<Record<string, string>>({})
  const [image, setImage] = useState('')
  const [scope, setScope] = useState<ConnectAudience['scope']>('classes')
  const [ids, setIds] = useState<string[]>([])
  const [relation, setRelation] = useState<ConnectRelation>('both')
  const staff = scope === 'staff' || scope === 'departments'
  const [runAt, setRunAt] = useState('')
  const [repeat, setRepeat] = useState<ConnectRepeat>('once')
  const [done, setDone] = useState('')
  const [sentId, setSentId] = useState('')
  const [frozen, setFrozen] = useState<Frozen | null>(null)
  const [later, setLater] = useState(false)
  const busy = useRef(false)
  const opts = useQuery({ queryKey: ['connect', 'audiences'], queryFn: () => api.call('GET /comms/yajur-connect/send/audiences'), staleTime: 300_000 })
  const t = templates.find((x) => x.code === code)
  const autoName = t ? `${t.name} · ${new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''
  const body: ConnectBroadcastBody = { name: name.trim() || autoName, template_code: code, values, header_image_url: t?.has_image_header ? image.trim() || null : null, audience: { scope, ids: scope === 'school' || scope === 'staff' ? [] : ids, relation } }
  const audienceOk = scope === 'school' || scope === 'staff' || ids.length > 0
  const messageOk = !!body.name && !missing(t, image)
  const ready = audienceOk && messageOk
  const [key, setKey] = useState('')
  const json = JSON.stringify(body)
  useEffect(() => { const h = setTimeout(() => setKey(json), 400); return () => clearTimeout(h) }, [json])
  const preview = useQuery({
    queryKey: ['connect', 'preview', key],
    queryFn: () => api.call('POST /comms/yajur-connect/send/preview', { body: JSON.parse(key) as ConnectBroadcastBody }),
    enabled: ready && key === json,
  })
  const p = preview.data
  // Fresh: the count on screen belongs to exactly this form.
  const fresh = ready && key === json && !preview.isFetching && !preview.error && !!p
  const canGo = fresh && !!p && p.count > 0
  const reset = (msg: string) => { setDone(msg); setName(''); setValues({}); setImage(''); setRunAt('') }
  const queue = useMutation({
    mutationFn: (b: ConnectBroadcastBody) => api.call('POST /comms/yajur-connect/campaigns', { body: b }),
    onSuccess: (c) => { reset(`Sending to ${c.recipient_count}. Follow it in Notice history.`); setSentId(c.id); qc.invalidateQueries({ queryKey: ['connect', 'campaigns'] }) },
  })
  const schedule = useMutation({
    mutationFn: (f: Frozen) => api.call('POST /comms/yajur-connect/schedules', { body: { ...f.body, repeat: f.repeat, run_at: new Date(f.runAt).toISOString() } }),
    onSuccess: () => { reset('Scheduled. See it under Scheduled.'); qc.invalidateQueries({ queryKey: ['connect', 'schedules'] }) },
  })
  const pending = queue.isPending || schedule.isPending
  const choices = useMemo(() => {
    const cls = opts.data?.classes ?? []
    if (scope === 'departments') return (opts.data?.departments ?? []).map((d) => ({ id: d.id, label: d.name }))
    return scope === 'classes' ? cls.map((c) => ({ id: c.id, label: c.name }))
      : cls.flatMap((c) => c.sections.map((s) => ({ id: s.id, label: `${c.name} ${s.name}` })))
  }, [opts.data, scope])

  const open = (later: boolean) => {
    if (!canGo || pending || busy.current || (later && !runAt)) return
    setDone('')
    setFrozen({ body: JSON.parse(key) as ConnectBroadcastBody, later, runAt, repeat })
  }
  const confirm = () => {
    if (!frozen || busy.current || pending || JSON.stringify(frozen.body) !== key) return
    busy.current = true
    const settle = { onSettled: () => { busy.current = false; setFrozen(null) } }
    if (frozen.later) schedule.mutate(frozen, settle)
    else queue.mutate(frozen.body, settle)
  }

  const fmt = (v: string) => new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  const whenLabel = (f: Frozen) => f.later && f.runAt ? `${fmt(f.runAt)}${f.repeat !== 'once' ? ` · ${REPEATS.find((x) => x.value === f.repeat)?.label ?? f.repeat}` : ''}` : 'Now'
  const leftOut = p && (p.opted_out > 0 || p.no_phone > 0) ? `Left out: ${p.opted_out} opted out, ${p.no_phone} without a readable number.` : undefined
  const needed = [
    !t && 'pick a template',
    t?.has_image_header && !image.trim() && 'add the header image',
    !audienceOk && `tick at least one ${scope === 'classes' ? 'class' : scope === 'sections' ? 'section' : 'department'}`,
  ].filter(Boolean).join(' · ')
  const blank = emptyFields(t, values).map(fieldLabel)
  const counting = ready && !fresh && !preview.error
  const relLabel = RELATIONS.find((r) => r.value === relation)?.label.toLowerCase() ?? ''
  const audienceText = p && fresh ? p.audience_label : `${SCOPE_LABEL[scope]}${staff ? '' : ` · ${relLabel}`}`

  const insert = (f: string, k: string) => setValues({ ...values, [f]: `${values[f] ?? ''}{{${k}}}` })
  const chars = t ? fill(t, values, staff ? SAMPLE_STAFF : SAMPLE_PARENT).length : 0
  const GROUPS: { value: ConnectAudience['scope']; label: string }[] = [
    { value: 'school', label: 'All parents' }, { value: 'classes', label: 'Select classes / grades' }, { value: 'sections', label: 'Select sections' },
    { value: 'staff', label: 'All staff' }, { value: 'departments', label: 'Staff departments' },
  ]
  return (
    <div className="space-y-4 pb-2">
      <TitleActions className="flex flex-wrap justify-end gap-1.5">
        <Step n={1} label="Audience" done={audienceOk && messageOk} on={!messageOk || !audienceOk} />
        <Step n={2} label="Message" done={messageOk} on={audienceOk && !messageOk} />
        <Step n={3} label="Review & send" done={false} on={ready} />
      </TitleActions>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <Card>
            <div className="space-y-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-[16px] font-semibold">Audience</h3>
                <Badge>{fresh && p ? `${p.count} ${p.count === 1 ? 'recipient' : 'recipients'}` : counting ? 'Counting' : '0 recipients'}</Badge>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Classes & groups" required>
                  <Select value={scope} onChange={(v) => { setScope(v as ConnectAudience['scope']); setIds([]) }} options={GROUPS} />
                </Field>
                <Field label="Send to" required>
                  {staff ? <Select value="staff" onChange={() => {}} options={[{ value: 'staff', label: 'Staff members' }]} />
                    : <Select value={relation} onChange={(v) => setRelation(v as ConnectRelation)} options={RELATIONS} />}
                </Field>
              </div>
              {scope !== 'school' && scope !== 'staff' && (
                opts.isLoading ? <Loading shape="inline" /> : opts.error ? <ErrorState error={opts.error} /> : (
                  <div className="grid max-h-60 grid-cols-1 gap-1 overflow-y-auto rounded-md border p-2 min-[400px]:grid-cols-2 lg:grid-cols-3">
                    {choices.map((c) => (
                      <Checkbox key={c.id} label={c.label} checked={ids.includes(c.id)} onChange={(on) => setIds(on ? [...ids, c.id] : ids.filter((x) => x !== c.id))} />
                    ))}
                  </div>
                )
              )}
            </div>
          </Card>

          <Card>
            <div className="space-y-3 p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-[16px] font-semibold">Message <span className="text-destructive" title="Required">*</span></h3>
                {templates.length > 0 && (
                  <div className="min-w-0 flex-1 sm:max-w-[60%]">
                    <Select value={code} onChange={(v) => { setCode(v); setValues({}); setImage('') }} placeholder="Choose an approved template"
                      options={templates.map((x) => ({ value: x.code, label: `${x.name} · EN` }))} />
                  </div>
                )}
              </div>
              {templates.length === 0 && <p className="text-[14px] text-muted-foreground">No approved WhatsApp template is mapped yet. Add one under Communication, Message channels, Wording.</p>}
              {t && (
                <div className="grid gap-3 sm:grid-cols-2">
                  {t.fields.filter((f) => !MERGE_FIELDS.includes(f)).map((f) => (
                    <div key={f} className={cn('min-w-0 space-y-1.5', f === 'message' && 'sm:col-span-2')}>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[14px] font-medium">{f === 'message' ? 'Notice message' : fieldLabel(f)} <span className="font-normal text-muted-foreground">(optional)</span></span>
                        <div className="ms-auto min-w-0 flex-[1_1_14rem] sm:max-w-[20rem]"><Select roomy value="" placeholder="Insert a name or class" onChange={(v) => v && insert(f, v)}
                          options={(staff ? ['staff_name'] : ['parent_name', 'student_name', 'class']).map((k) => ({ value: k, label: fieldLabel(k) }))} /></div>
                      </div>
                      {/* WhatsApp refuses a line break inside a template's blank, so one becomes a space. */}
                      <EarlierMessages value={values[f] ?? ''} onPick={(v) => setValues({ ...values, [f]: v })}>
                      {f === 'message'
                        ? <Textarea aria-label="Notice message" value={values[f] ?? ''} onChange={(v) => setValues({ ...values, [f]: v.replace(/[\r\n]+/g, ' ') })} placeholder={namesParent(t.body, f) ? "Enter notice message, or leave empty to send the parent's name" : 'Enter notice message…'} />
                        : <Input srLabel={fieldLabel(f)} value={values[f] ?? ''} onChange={(v) => setValues({ ...values, [f]: v })} placeholder={`Enter ${fieldLabel(f).toLowerCase()}…`} />}
                      </EarlierMessages>
                    </div>
                  ))}
                </div>
              )}
              {t && blank.length > 0 && <p className="text-[13px] text-warning">{`Left empty: ${blank.join(', ')}. The message goes out with a gap there.`}</p>}
              {t && <p className="text-[13px] text-muted-foreground">Personal details are filled separately for each parent. Use Insert to add a name or class.</p>}
              {t && <p className="text-right text-[13px] tabular-nums text-muted-foreground">{chars} characters</p>}
              {t?.has_image_header && <HeaderImage value={image} onChange={setImage} />}
              {t && (
                <details className="border-t pt-3 text-[14px]">
                  <summary className="cursor-pointer text-muted-foreground">View approved template text</summary>
                  <p className="mt-2 whitespace-pre-wrap break-words rounded-md bg-muted/40 p-3">{t.body}</p>
                </details>
              )}
            </div>
          </Card>

          <Card>
            <details className="p-4 text-[14px] sm:px-5">
              <summary className="cursor-pointer font-medium">Notice title &amp; internal notes</summary>
              <div className="mt-3">
                <Field label="Notice title" hint="For your records under Notice history. Parents do not see it.">
                  <Input value={name} onChange={setName} placeholder={autoName || 'Sports day notice'} />
                </Field>
              </div>
            </details>
          </Card>
        </div>

        <div className="min-w-0 lg:sticky lg:top-4 lg:self-start">
          <Card>
            <div className="border-b px-4 py-3 text-[12px] font-bold uppercase tracking-[0.06em] text-muted-foreground">Live preview</div>
            <div className="flex items-center gap-2 px-4 py-3">
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-primary text-[11px] font-bold text-primary-foreground">
                {(school || 'S').split(/\s+/).map((w) => w[0]).join('').slice(0, 3).toUpperCase()}
              </span>
              <span className="min-w-0 truncate font-semibold">{school || 'School'}</span>
            </div>
            <div className="min-h-[220px] bg-[#e5ddd5] p-4 lg:min-h-[420px] dark:bg-[#0b141a]">
              <div className="max-w-full rounded-[10px] rounded-tl-[2px] bg-white p-3 text-[14px] text-[#111] shadow-sm dark:bg-[#202c33] dark:text-[#e9edef]">
                {image.trim() && <img src={image} alt="" className="mb-2 h-auto w-full rounded-md" />}
                {t ? (
                  <p className="whitespace-pre-wrap break-words"><LiveText text={t.body} values={withNames(t, values)} sample={staff ? SAMPLE_STAFF : SAMPLE_PARENT} /></p>
                ) : <p className="text-[#667781]">Pick a template to see the message here.</p>}
                <div className="mt-1 text-right text-[11px] text-[#667781]">Preview · not sent</div>
              </div>
            </div>
            <p className="px-4 py-3 text-[12px] text-muted-foreground">
              Personalised names are filled for each recipient. Your message is sent only after the final review.
            </p>
          </Card>
        </div>
      </div>

      {later && (
        <Card>
          <div className="grid gap-3 p-4 sm:grid-cols-2">
            <Field label="Send on (date and time)"><Input type="datetime-local" value={runAt} onChange={setRunAt} /></Field>
            <Field label="Repeat"><Select value={repeat} onChange={(v) => setRepeat(v as ConnectRepeat)} options={REPEATS} /></Field>
          </div>
        </Card>
      )}

      <div className="sticky bottom-0 z-10 -mx-1 rounded-xl border bg-card p-3 shadow-[0_-4px_12px_rgba(0,0,0,0.04)] sm:p-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="min-w-0 flex-1 text-[14px]">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-[22px] font-extrabold tabular-nums">{fresh && p ? p.count : 0}</span>
              <span className="text-muted-foreground">{fresh && p && p.count === 1 ? 'recipient' : 'recipients'}</span>
              <span className="min-w-0 break-words text-muted-foreground">
                {!audienceOk ? 'Choose an audience' : !ready ? `Still needed: ${needed}` : preview.error ? '' : !fresh ? 'Counting…' : p && p.count === 0 ? 'Nobody in this audience can receive it' : `${audienceText}${leftOut ? ` · ${leftOut}` : ''}`}
              </span>
            </div>
            {preview.error && <ErrorState error={preview.error} />}
          </div>
          <div className="flex w-full gap-2 sm:w-auto">
            <Button variant="secondary" className="max-sm:flex-1" disabled={!canGo || pending || (later && !runAt)}
              title={later && !runAt ? 'Choose a date and time' : undefined} onClick={() => (later ? open(true) : setLater(true))}>
              <Clock className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />Schedule
            </Button>
            <Button className="max-sm:flex-1" disabled={!canGo || pending} onClick={() => open(false)}>Review &amp; Send</Button>
          </div>
        </div>
      </div>
      <FormNotice error={queue.error ?? schedule.error} ok={done || undefined} />
      {sentId && <SendResult id={sentId} onClose={() => setSentId('')} />}

      {frozen && p && t && (
        <CheckBeforeSending onClose={() => { if (!busy.current) setFrozen(null) }} pending={pending}
          action={frozen.later ? 'Schedule it' : `Send now to ${p.count}`}
          onSend={confirm}
          text={p.sample || fill(t, values, TEST_WHO)} sampleTo={p.sample_to || undefined} count={p.count} audience={p.audience_label}
          when={whenLabel(frozen)} template={t.name ?? t.code} image={frozen.body.header_image_url ?? undefined} leftOut={leftOut} />
      )}
    </div>
  )
}

/* After Send (owner, 2026-12-22: "after sending we will get popup sent to and
   failed to? NUMBER"): how many went and how many failed, with each failed
   parent's number and WhatsApp's reason. Refreshes while any are waiting. */
function SendResult({ id, onClose }: { id: string; onClose: () => void }) {
  const d = useQuery({
    queryKey: ['connect', 'campaign', id],
    queryFn: () => api.call('GET /comms/yajur-connect/campaigns/{id}', { params: { id } }),
    refetchInterval: (x) => (!x.state.data || x.state.data.campaign.counts.queued ? 5_000 : false),
    refetchIntervalInBackground: true,
  })
  const c = d.data?.campaign
  const k = (s: 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | 'blocked') => c?.counts[s] ?? 0
  const failed = (d.data?.recipients ?? []).filter((r) => r.status === 'failed' || r.status === 'blocked')
  const waiting = k('queued')
  const sent = k('sent') + k('delivered') + k('read')
  // Opens only once every message has gone or failed (owner: "popup show only after message is sent").
  if (!c || waiting) return null
  return (
    <Dialog onClose={onClose} title={c ? c.name : 'Sending'} description="Sending finished."
      footer={<>{d.data && <Button variant="secondary" onClick={() => saveReport(d.data!)}>Download Excel</Button>}<Button onClick={onClose}>Close</Button></>}>
      {(
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-2 text-center">
            <div className="rounded-xl bg-success/10 p-3"><div className="text-[24px] font-bold text-success">{sent}</div><div className="text-[13px]">Sent</div></div>
            <div className="rounded-xl bg-destructive/10 p-3"><div className="text-[24px] font-bold text-destructive">{failed.length || k('failed') + k('blocked')}</div><div className="text-[13px]">Failed</div></div>
                      </div>
          {failed.length > 0 && (
            <div>
              <div className="mb-1 text-[13px] font-semibold">Failed numbers</div>
              <ul className="max-h-[40dvh] space-y-1 overflow-y-auto">
                {failed.map((r) => (
                  <li key={r.id} className="rounded-lg border px-3 py-2 text-[14px]">
                    <div className="flex flex-wrap justify-between gap-x-3"><span className="font-medium">{r.parent_name ?? 'Parent'}{r.student_name ? ` · ${r.student_name}` : ''}</span><span className="tabular-nums">{r.recipient}</span></div>
                    {r.error && <div className="mt-0.5 break-words text-[13px] text-muted-foreground">{plainReason(r.error)}</div>}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </Dialog>
  )
}

/* WhatsApp's reason in plain words, never a code (owner, 2026-12-22: "reason can be
   simple english rather than any code"). Covers every reason seen in Yajur's log. */
const REASONS: [RegExp, string][] = [
  [/131026|undeliverable|isn.t on whatsapp|not on whatsapp|can.t receive/i, 'This number is not on WhatsApp or cannot receive messages.'],
  [/131047|24 hours|re-engagement/i, 'The parent has not messaged the school in 24 hours, so only a template can go.'],
  [/131049|131048|frequency|marketing|spam|rate limit/i, 'WhatsApp held it back: this parent got too many messages recently.'],
  [/131050|stopped|opted out|unsubscribe/i, 'The parent has stopped messages from the school.'],
  [/131053|upload the media|media/i, 'The picture could not be sent. Try a smaller JPG or PNG.'],
  [/allowlist|test number/i, 'Sending was paused: only test numbers were allowed.'],
  [/experiment/i, 'WhatsApp did not deliver it to this number (WhatsApp trial on that phone).'],
  [/parameters|fields didn.t match|expects a value|132000|132018|mismatch/i, 'The message did not match the approved template. Check the boxes and send again.'],
  [/no such approved template|132001|language/i, 'This template is not approved on WhatsApp yet.'],
  [/fetch failed|network|timeout/i, 'Could not reach WhatsApp. Send again.'],
  [/invalid request|required field/i, 'A detail in the message was missing or wrong. Check the boxes and send again.'],
]
export function plainReason(e: string) {
  for (const [re, words] of REASONS) if (re.test(e)) return words
  return 'WhatsApp could not send it. Try again later.'
}
const STATUS_WORD: Record<string, string> = { queued: 'Waiting', sent: 'Sent', delivered: 'Sent', read: 'Sent', failed: 'Failed', blocked: 'Failed' }
/* One row per parent: who, number, Sent or Failed and the reason, failed first (owner, 2026-12-22). */
export function saveReport(d: ConnectCampaignDetail) { saveReports([d], `${d.campaign.name} report`) }
/* Many notices in one sheet, a Notice and Date column first (owner, 2026-12-22: "select many notices and download together"). */
export function saveReports(list: ConnectCampaignDetail[], file: string) {
  const many = list.length > 1
  const isFail = (s: string) => s === 'failed' || s === 'blocked'
  const when = (v: string) => (v ? new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '')
  const head = ['Parent', 'Student', 'Class', 'Number', 'Status', 'Reason', 'Time']
  saveExcel(file, [
    many ? ['Notice', 'Date', ...head] : head,
    ...list.flatMap((d) => [...d.recipients].sort((x, y) => Number(isFail(y.status)) - Number(isFail(x.status))).map((r) => {
      const row = [r.parent_name ?? '', r.student_name ?? '', r.class ?? '', r.recipient, STATUS_WORD[r.status] ?? r.status, r.error ? plainReason(r.error) : '', when(r.at)]
      return many ? [d.campaign.name, when(d.campaign.created_at), ...row] : row
    })),
  ])
}
