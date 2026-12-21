import { useMemo, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Lightbulb, Plus, RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import {
  Badge, Button, Card, ConfirmButton, Dialog, EmptyState, ErrorState, Field, FormNotice, Input, Loading, Select, Textarea, SEG_BAR, segClass,
} from '@/components/ui'
import FilePicker, { type UploadedFile } from '@/components/FilePicker'
import { cn } from '@/lib/utils'
import { TitleActions } from './connect-title'

/* Yajur Connect → Templates (worker/src/routes/comms/yajur_connect_templates.ts):
   every WhatsApp template on the school's own account, with Meta's status,
   the wording parents read and which ERP message uses it; "Use this template"
   opens Send with it chosen; New and Edit send a template to Meta for
   approval. Nothing here sends a message to a parent. */

interface TplButton { type: 'QUICK_REPLY' | 'URL' | 'PHONE_NUMBER'; text: string; url?: string; phone_number?: string }
interface TplItem {
  id: string | null; name: string; label: string; code: string | null; language: string; category: string; status: string; rejected_reason: string | null
  header: { format: string; text: string | null } | null; body: string; footer: string | null; buttons: TplButton[]
  fields: { key: string; label: string; sample: string }[]; used_for: string[]; sendable: boolean; on_meta: boolean
}
interface TplList { items: TplItem[]; live: boolean; reason: string; can_write: boolean }

const STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' | 'info' }> = {
  APPROVED: { label: 'Approved', tone: 'success' }, PENDING: { label: 'Waiting for approval', tone: 'warning' }, IN_APPEAL: { label: 'In appeal', tone: 'warning' },
  REJECTED: { label: 'Rejected', tone: 'danger' }, PAUSED: { label: 'Paused', tone: 'danger' }, DISABLED: { label: 'Disabled', tone: 'danger' },
  NOT_CHECKED: { label: 'Status not checked', tone: 'neutral' }, UNKNOWN: { label: 'Unknown', tone: 'neutral' },
}
const CATEGORY: Record<string, string> = { UTILITY: 'Utility', MARKETING: 'Marketing', AUTHENTICATION: 'Authentication' }
const CATEGORY_HINT: Record<string, string> = {
  UTILITY: 'Tied to something the parent already has with the school: fees, attendance, exams, results, PTM, transport. Cheaper and approved fastest. No promotion.',
  MARKETING: 'Promotional: admissions, events, newsletters. Parents can opt out, and it costs more.',
  AUTHENTICATION: 'One-time codes and sign-in only.',
}
const RULES = [
  'Variables are numbered {{1}}, {{2}}… in order, with no gaps.',
  'Do not start or end the body with a variable.',
  'The footer is fixed text: no variables.',
  'One clear purpose per template. Promotion in a Utility template is rejected.',
  'Give a realistic sample for each variable; Meta reviews the message with it.',
]

/** The body with {{n}} shown as the field's friendly name. */
function Body({ t }: { t: Pick<TplItem, 'body' | 'fields'> }) {
  const parts: ReactNode[] = []
  let last = 0
  for (const m of t.body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)) {
    parts.push(t.body.slice(last, m.index))
    const f = t.fields[Number(m[1]) - 1]
    parts.push(<span key={m.index} className="rounded bg-primary/10 px-1 font-medium text-primary">[{f?.label ?? `field ${m[1]}`}]</span>)
    last = m.index! + m[0].length
  }
  parts.push(t.body.slice(last))
  return <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed">{parts}</p>
}

/* Laid out like the original Connect app (owner, 2026-12-12): "Your Templates
   N total · N approved", All / Approved / Pending, a category filter, search,
   and three compact cards a row with Preview and Use in Compose. Sync from
   Meta re-reads the list, which this screen already takes live from Meta. */
export function TemplatesTab({ onUse }: { onUse: (code: string) => void }) {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['connect', 'templates'], queryFn: () => api.get<TplList>('/api/v1/comms/yajur-connect/templates'), staleTime: 30_000 })
  const [q, setQ] = useState('')
  const [status, setStatus] = useState<'all' | 'APPROVED' | 'PENDING'>('all')
  const [category, setCategory] = useState('')
  const [editing, setEditing] = useState<TplItem | 'new' | null>(null)
  const [seed, setSeed] = useState<Suggestion | null>(null)
  const [suggesting, setSuggesting] = useState(false)
  const [viewing, setViewing] = useState<TplItem | null>(null)
  const del = useMutation({
    mutationFn: (t: TplItem) => api.del(`/api/v1/comms/yajur-connect/templates/${encodeURIComponent(t.name)}${t.id ? `?id=${t.id}` : ''}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['connect'] }) },
  })
  const items = useMemo(() => {
    const term = q.trim().toLowerCase()
    return (list.data?.items ?? []).filter((t) => (status === 'all' || t.status === status || (status === 'PENDING' && t.status === 'IN_APPEAL'))
      && (!category || t.category === category)
      && (!term || `${t.label} ${t.name} ${t.body} ${t.used_for.join(' ')}`.toLowerCase().includes(term)))
  }, [list.data, q, status, category])

  if (list.isLoading) return <Loading />
  if (list.error) return <ErrorState error={list.error} />
  const d = list.data!
  const approved = d.items.filter((t) => t.status === 'APPROVED').length
  const cats = [...new Set(d.items.map((t) => t.category).filter(Boolean))]

  return (
    <div className="space-y-4">
      <TitleActions className="flex flex-wrap justify-end gap-2">
        {d.can_write && <Button variant="secondary" onClick={() => setSuggesting(true)}><Lightbulb className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />Template Suggestions</Button>}
        <Button variant="secondary" pending={list.isFetching} onClick={() => void list.refetch()}><RefreshCw className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />Sync from Meta</Button>
        {d.can_write && <Button onClick={() => { setSeed(null); setEditing('new') }}><Plus className="me-1.5 inline size-4 align-[-0.15em]" aria-hidden />New Template</Button>}
      </TitleActions>
      {!d.live && <FormNotice error={d.reason || 'The live status from WhatsApp could not be read; the school’s saved templates are shown.'} />}
      <div className="flex flex-wrap items-center gap-2">
        <div className="me-auto flex items-center gap-2">
          <h2 className="text-[16px] font-semibold">Your Templates</h2>
          <span className="rounded-full bg-muted px-2 py-0.5 text-[12.5px] text-muted-foreground">{d.items.length} total · {approved} approved</span>
        </div>
        <div className={SEG_BAR} role="tablist">
          {(['all', 'APPROVED', 'PENDING'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={status === k} className={segClass(status === k)} onClick={() => setStatus(k)}>{k === 'all' ? 'All' : k === 'APPROVED' ? 'Approved' : 'Pending'}</button>
          ))}
        </div>
        <div className="w-full min-[420px]:w-40">
          <Select value={category} onChange={setCategory} options={[{ value: '', label: 'All categories' }, ...cats.map((c) => ({ value: c, label: CATEGORY[c] ?? c }))]} />
        </div>
        <div className="w-full sm:w-56"><Input value={q} onChange={setQ} placeholder="Search templates" srLabel="Search templates" /></div>
      </div>
      {items.length === 0 ? <EmptyState title="No templates here" body={q || status !== 'all' || category ? 'Try another search or filter.' : 'Make the first one with New Template.'} /> : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {items.map((t) => {
            const st = STATUS[t.status] ?? STATUS.UNKNOWN
            const vars = t.fields.length
            return (
              <Card key={`${t.name}-${t.language}`} className="flex min-w-0 flex-col gap-2 p-4 transition-[transform,box-shadow,border-color] duration-150 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md motion-reduce:transition-none motion-reduce:hover:translate-y-0">
                <div className="flex items-center justify-between gap-2">
                  {t.category ? <span className={cn('rounded px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.04em]', t.category === 'MARKETING' ? 'bg-warning/15 text-warning' : 'bg-info/15 text-info')}>{t.category}</span> : <span />}
                  <Badge tone={st.tone}>{st.label}</Badge>
                </div>
                <div className="min-w-0">
                  <div className="break-words text-[16px] font-semibold">{t.name}</div>
                  <div className="text-[12px] text-muted-foreground">{(t.language || 'en').slice(0, 2).toUpperCase()} · {vars === 0 ? 'no variables' : `${vars} ${vars === 1 ? 'variable' : 'variables'}`}</div>
                </div>
                {t.rejected_reason && <p className="text-[12.5px] text-destructive">Rejected: {t.rejected_reason.replace(/_/g, ' ').toLowerCase()}</p>}
                <p className="line-clamp-2 rounded-md bg-muted/50 px-3 py-2 text-[13px] text-muted-foreground">{t.body}</p>
                {t.used_for.length > 0 && <div className="flex flex-wrap gap-1">{t.used_for.map((u) => <Badge key={u} tone="primary">{`Used for: ${u}`}</Badge>)}</div>}
                <div className="mt-auto grid grid-cols-2 gap-2 pt-1">
                  <Button size="sm" variant="secondary" onClick={() => setViewing(t)}>Preview</Button>
                  {t.sendable && t.code && d.can_write
                    ? <Button size="sm" onClick={() => onUse(t.code!)}>Use in Compose</Button>
                    : <Button size="sm" variant="secondary" disabled>{t.status === 'APPROVED' ? 'Not mapped' : 'Awaiting'}</Button>}
                </div>
                {d.can_write && t.on_meta && (
                  <div className="flex flex-wrap gap-2">
                    {t.id && <Button size="sm" variant="ghost" onClick={() => setEditing(t)}>Edit</Button>}
                    <ConfirmButton size="sm" variant="ghost" tone="danger" confirmLabel="Delete" question={`Delete ${t.name} from WhatsApp? Messages using it stop sending on WhatsApp.`}
                      onConfirm={() => del.mutate(t)}>Delete</ConfirmButton>
                  </div>
                )}
              </Card>
            )
          })}
        </div>
      )}
      <FormNotice error={del.error} />
      {viewing && (
        <Dialog onClose={() => setViewing(null)} title={viewing.name} description={`${CATEGORY[viewing.category] ?? viewing.category} · ${(STATUS[viewing.status] ?? STATUS.UNKNOWN).label}`}>
          <div className="space-y-3 text-[14px]">
            {viewing.category && <p className="text-[13px] text-muted-foreground">{CATEGORY_HINT[viewing.category]}</p>}
            <div className="rounded-xl bg-muted/50 p-3">
              {viewing.header?.text && <p className="mb-1 font-semibold">{viewing.header.text}</p>}
              {viewing.header?.format === 'IMAGE' && <p className="mb-1 text-[12px] text-muted-foreground">Picture header</p>}
              <Body t={viewing} />
              {viewing.footer && <p className="mt-1 text-[12px] text-muted-foreground">{viewing.footer}</p>}
              {viewing.buttons.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {viewing.buttons.map((b, i) => <span key={i} className="rounded-full border bg-card px-2.5 py-1 text-[12px] font-medium text-primary">{b.text}</span>)}
                </div>
              )}
            </div>
            {viewing.fields.length > 0 && (
              <div className="text-[12.5px] text-muted-foreground">
                Fields: {viewing.fields.map((f, i) => <span key={f.key}>{i ? ', ' : ''}{f.label}{f.sample ? ` (e.g. ${f.sample})` : ''}</span>)}
              </div>
            )}
            <details className="text-[13px]">
              <summary className="cursor-pointer text-primary">View approved template text</summary>
              <pre className="mt-2 whitespace-pre-wrap break-words rounded-lg border bg-card p-2 font-mono text-[12px]">{[viewing.header?.text, viewing.body, viewing.footer].filter(Boolean).join('\n\n')}</pre>
            </details>
          </div>
        </Dialog>
      )}
      {suggesting && <Suggestions have={new Set(d.items.map((t) => t.name))} onClose={() => setSuggesting(false)} onPick={(s) => { setSeed(s); setEditing('new') }} />}
      {editing && <TemplateForm editing={editing === 'new' ? null : editing} seed={editing === 'new' ? seed : null} onClose={() => setEditing(null)} />}
    </div>
  )
}

interface FieldRow { name: string; sample: string }

function TemplateForm({ editing, seed, onClose }: { editing: TplItem | null; seed: Suggestion | null; onClose: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState(editing?.name ?? seed?.name ?? '')
  const [category, setCategory] = useState(editing?.category || seed?.category || 'UTILITY')
  const [language, setLanguage] = useState(editing?.language || 'en')
  const [headerType, setHeaderType] = useState<'none' | 'text' | 'image'>(editing?.header ? (editing.header.format === 'IMAGE' ? 'image' : 'text') : 'none')
  const [headerText, setHeaderText] = useState(editing?.header?.text ?? '')
  const [picture, setPicture] = useState<UploadedFile | null>(null)
  const [body, setBody] = useState(editing?.body ?? seed?.body ?? '')
  const [rows, setRows] = useState<FieldRow[]>(editing?.fields.map((f) => ({ name: f.label, sample: f.sample })) ?? seed?.fields.map((name) => ({ name, sample: '' })) ?? [])
  const [footer, setFooter] = useState(editing?.footer ?? '')
  const [buttons, setButtons] = useState<TplButton[]>(editing?.buttons ?? [])
  const nums = [...body.matchAll(/\{\{\s*(\d+)\s*\}\}/g)].map((m) => Number(m[1]))
  const count = nums.length ? Math.max(...nums) : 0
  const fields: FieldRow[] = Array.from({ length: count }, (_, i) => rows[i] ?? { name: '', sample: '' })
  const setField = (i: number, patch: Partial<FieldRow>) => setRows(fields.map((f, k) => (k === i ? { ...f, ...patch } : f)))
  const addVar = () => setBody((b) => `${b}${b && !b.endsWith(' ') ? ' ' : ''}{{${count + 1}}}`)
  const preview = { body, fields: fields.map((f, i) => ({ key: String(i), label: f.sample || f.name || `field ${i + 1}`, sample: f.sample })) }

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name, category, language, body, footer, buttons, fields,
        header: headerType === 'none' ? null : { type: headerType, text: headerText }, header_file_id: picture?.file_id,
      }
      return editing?.id ? api.put(`/api/v1/comms/yajur-connect/templates/${editing.id}`, payload) : api.post('/api/v1/comms/yajur-connect/templates', payload)
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['connect'] }); onClose() },
  })

  return (
    <Dialog open onClose={onClose} size="xl" title={editing ? `Edit ${editing.name}` : 'New template'}
      description="Sent to WhatsApp for approval. It can be used from Send once WhatsApp approves it, usually within minutes to a day."
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button onClick={() => save.mutate()} disabled={save.isPending}>{save.isPending ? 'Sending…' : 'Send for approval'}</Button>
      </>}>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Name" hint="lowercase_with_underscores">
              <Input value={name} onChange={(v) => setName(v.toLowerCase().replace(/[^a-z0-9_]/g, '_'))} placeholder="fee_reminder_term2" disabled={!!editing} />
            </Field>
            <Field label="Category">
              <Select value={category} onChange={setCategory} options={Object.entries(CATEGORY).map(([value, label]) => ({ value, label }))} />
            </Field>
            <Field label="Language">
              <Select value={language} onChange={(v) => { if (!editing) setLanguage(v) }} options={[
                { value: 'en', label: 'English' }, { value: 'en_US', label: 'English (US)' }, { value: 'te', label: 'Telugu' }, { value: 'hi', label: 'Hindi' },
              ]} />
            </Field>
          </div>
          <p className="text-[13px] text-muted-foreground">{CATEGORY_HINT[category]}</p>
          <div>
            <div className="mb-1.5 text-[13px] font-medium">Header (optional)</div>
            <div className={SEG_BAR} role="tablist">
              {(['none', 'text', 'image'] as const).map((h) => (
                <button key={h} type="button" role="tab" aria-selected={headerType === h} className={segClass(headerType === h)} onClick={() => setHeaderType(h)}>
                  {h === 'none' ? 'None' : h === 'text' ? 'Text' : 'Picture'}
                </button>
              ))}
            </div>
            {headerType === 'text' && <div className="mt-2"><Input value={headerText} onChange={setHeaderText} placeholder="School notice" srLabel="Header text" /></div>}
            {headerType === 'image' && (
              <div className="mt-2">
                <FilePicker value={picture} onChange={setPicture} accept="image/jpeg,image/png" label="Sample picture" hint="JPG or PNG. WhatsApp reviews the template with it; each message can carry its own picture." maxBytes={5_000_000} />
              </div>
            )}
          </div>
          <Field label="Message body" hint="Use {{1}}, {{2}}… where the details change for each parent.">
            <Textarea value={body} onChange={setBody} rows={5} placeholder="Dear {{1}}, the {{2}} fee for {{3}} is due on {{4}}. Kindly pay before the due date." />
          </Field>
          <Button size="sm" variant="secondary" onClick={addVar}>Add a variable</Button>
          {fields.length > 0 && (
            <div className="space-y-2">
              <div className="text-[13px] font-medium">What each variable is</div>
              {fields.map((f, i) => (
                <div key={i} className="grid gap-2 sm:grid-cols-[3.5rem_minmax(0,1fr)_minmax(0,1fr)] sm:items-center">
                  <span className="font-mono text-[13px] text-primary">{`{{${i + 1}}}`}</span>
                  <Input value={f.name} onChange={(v) => setField(i, { name: v })} placeholder="e.g. Parent name" srLabel={`Name of variable ${i + 1}`} />
                  <Input value={f.sample} onChange={(v) => setField(i, { sample: v })} placeholder="Sample, e.g. Mr. Suresh" srLabel={`Sample for variable ${i + 1}`} />
                </div>
              ))}
              <p className="text-[12.5px] text-muted-foreground">Name a variable Parent name, Student name or Class and it is filled in for each parent automatically.</p>
            </div>
          )}
          <Field label="Footer (optional)" hint="Fixed text, up to 60 characters">
            <Input value={footer} onChange={setFooter} placeholder="Yajur Public School" />
          </Field>
          <div className="space-y-2">
            <div className="text-[13px] font-medium">Buttons (optional)</div>
            {buttons.map((b, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center">
                <Select value={b.type} onChange={(v) => setButtons(buttons.map((x, k) => (k === i ? { ...x, type: v as TplButton['type'] } : x)))}
                  options={[{ value: 'QUICK_REPLY', label: 'Quick reply' }, { value: 'URL', label: 'Website' }, { value: 'PHONE_NUMBER', label: 'Call' }]} />
                <Input value={b.text} onChange={(v) => setButtons(buttons.map((x, k) => (k === i ? { ...x, text: v } : x)))} placeholder="Button text" srLabel={`Button ${i + 1} text`} />
                {b.type === 'URL' ? <Input value={b.url ?? ''} onChange={(v) => setButtons(buttons.map((x, k) => (k === i ? { ...x, url: v } : x)))} placeholder="https://…" srLabel={`Button ${i + 1} link`} />
                  : b.type === 'PHONE_NUMBER' ? <Input value={b.phone_number ?? ''} onChange={(v) => setButtons(buttons.map((x, k) => (k === i ? { ...x, phone_number: v } : x)))} placeholder="+918886663636" srLabel={`Button ${i + 1} phone`} />
                    : <span className="hidden sm:block" />}
                <Button size="sm" variant="ghost" onClick={() => setButtons(buttons.filter((_, k) => k !== i))}>Remove</Button>
              </div>
            ))}
            {buttons.length < 10 && <Button size="sm" variant="secondary" onClick={() => setButtons([...buttons, { type: 'QUICK_REPLY', text: '' }])}>Add a button</Button>}
          </div>
          <FormNotice error={save.error} />
        </div>
        <aside className="space-y-4">
          <div>
            <div className="mb-1.5 text-[13px] font-medium">Preview</div>
            <div className="rounded-2xl bg-[#e7f6e2] p-3 dark:bg-muted">
              <div className="rounded-xl bg-card p-3 shadow-sm">
                {headerType === 'text' && headerText && <p className="mb-1 text-[14px] font-semibold">{headerText}</p>}
                {headerType === 'image' && <div className="mb-2 grid h-24 place-items-center rounded-lg bg-muted text-[12px] text-muted-foreground">Picture</div>}
                {body ? <Body t={preview} /> : <p className="text-[13px] text-muted-foreground">The message appears here as you type.</p>}
                {footer && <p className="mt-1 text-[12px] text-muted-foreground">{footer}</p>}
                {buttons.filter((b) => b.text).map((b, i) => <div key={i} className="mt-2 border-t pt-2 text-center text-[13px] font-medium text-primary">{b.text}</div>)}
              </div>
            </div>
          </div>
          <div className={cn('rounded-xl border p-3 text-[12.5px] text-muted-foreground')}>
            <div className="mb-1 font-medium text-foreground">WhatsApp’s rules</div>
            <ul className="list-disc space-y-1 pl-4">{RULES.map((r) => <li key={r}>{r}</li>)}</ul>
          </div>
        </aside>
      </div>
    </Dialog>
  )
}

/* Template Suggestions, as in the original app: ready-made school wordings.
   Choosing one opens New template filled in; nothing reaches WhatsApp until
   Send for approval is pressed there. */
interface Suggestion { name: string; title: string; category: 'UTILITY' | 'MARKETING'; body: string; fields: string[] }
const SUGGESTIONS: Suggestion[] = [
  { name: 'fee_due_reminder', title: 'Fee due reminder', category: 'UTILITY', fields: ['Parent name', 'Fee name', 'Student name', 'Due date'],
    body: 'Dear {{1}}, this is a reminder that the {{2}} for {{3}} is due on {{4}}. Please pay before the due date. Ignore this message if already paid.' },
  { name: 'fee_payment_received', title: 'Fee payment received', category: 'UTILITY', fields: ['Parent name', 'Amount', 'Student name', 'Receipt number'],
    body: 'Dear {{1}}, we have received your payment of Rs {{2}} towards the fees of {{3}}. Receipt number: {{4}}. Thank you.' },
  { name: 'absent_today', title: 'Absent today', category: 'UTILITY', fields: ['Parent name', 'Student name', 'Date'],
    body: 'Dear {{1}}, {{2}} was marked absent on {{3}}. If this is unexpected, please contact the school office.' },
  { name: 'exam_schedule', title: 'Exam schedule', category: 'UTILITY', fields: ['Parent name', 'Exam name', 'Student name', 'Start date'],
    body: 'Dear {{1}}, the {{2}} for {{3}} begins on {{4}}. The timetable is in the parent app. Please make sure your child is prepared.' },
  { name: 'results_published', title: 'Results published', category: 'UTILITY', fields: ['Parent name', 'Exam name', 'Student name'],
    body: 'Dear {{1}}, the results of {{2}} for {{3}} are now published. Please open the parent app to see the report card.' },
  { name: 'ptm_invitation', title: 'Parent-teacher meeting', category: 'UTILITY', fields: ['Parent name', 'Class', 'Date', 'Time'],
    body: 'Dear {{1}}, a parent-teacher meeting for {{2}} is on {{3}} at {{4}}. Please attend to discuss your child\'s progress.' },
  { name: 'holiday_notice', title: 'Holiday notice', category: 'UTILITY', fields: ['Parent name', 'Date', 'Reason', 'Reopening date'],
    body: 'Dear {{1}}, the school will remain closed on {{2}} for {{3}}. Classes resume on {{4}}.' },
  { name: 'transport_delay', title: 'School bus delay', category: 'UTILITY', fields: ['Parent name', 'Route', 'Minutes'],
    body: 'Dear {{1}}, the school bus on route {{2}} is running about {{3}} minutes late today. We regret the inconvenience.' },
  { name: 'school_notice_image', title: 'Notice with a picture', category: 'UTILITY', fields: ['Parent name', 'Subject'],
    body: 'Dear {{1}}, please see the attached notice about {{2}}. Contact the school office for any questions.' },
  { name: 'event_invitation', title: 'Event invitation', category: 'MARKETING', fields: ['Parent name', 'Event name', 'Date', 'Venue'],
    body: 'Dear {{1}}, you are invited to {{2}} on {{3}} at {{4}}. We look forward to seeing you.' },
  { name: 'admissions_open', title: 'Admissions open', category: 'MARKETING', fields: ['Parent name', 'Academic year', 'Last date'],
    body: 'Dear {{1}}, admissions for the academic year {{2}} are open. Apply before {{3}}. Contact the school office for details.' },
]

function Suggestions({ have, onPick, onClose }: { have: Set<string>; onPick: (s: Suggestion) => void; onClose: () => void }) {
  return (
    <Dialog open onClose={onClose} size="xl" title="Template Suggestions"
      description="Ready-made wordings for common school messages. Choose one to open it in New template, change it as you like, then send it for approval.">
      <div className="grid gap-3 sm:grid-cols-2">
        {SUGGESTIONS.map((s) => {
          const exists = have.has(s.name)
          return (
            <Card key={s.name} className="flex min-w-0 flex-col gap-2 p-4 transition-[transform,box-shadow,border-color] duration-150 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md motion-reduce:transition-none motion-reduce:hover:translate-y-0">
              <div className="flex items-center justify-between gap-2">
                <span className={cn('rounded px-1.5 py-0.5 text-[11px] font-bold uppercase tracking-[0.04em]', s.category === 'MARKETING' ? 'bg-warning/15 text-warning' : 'bg-info/15 text-info')}>{s.category}</span>
                {exists && <Badge tone="neutral">Already on your account</Badge>}
              </div>
              <div className="min-w-0">
                <div className="break-words text-[16px] font-semibold">{s.title}</div>
                <div className="break-words text-[12px] text-muted-foreground">{s.name} · {s.fields.length} variables</div>
              </div>
              <div className="rounded-md bg-muted/50 px-3 py-2 text-muted-foreground"><Body t={{ body: s.body, fields: s.fields.map((label, i) => ({ key: String(i), label, sample: '' })) }} /></div>
              <div className="mt-auto pt-1"><Button size="sm" variant="secondary" className="w-full" onClick={() => onPick(exists ? { ...s, name: '' } : s)}>Use this wording</Button></div>
            </Card>
          )
        })}
      </div>
    </Dialog>
  )
}
