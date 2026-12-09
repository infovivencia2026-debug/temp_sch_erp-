import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import type {
  MailConnection, MailDraft, MailFilter, MailLabel, MailMessage, MailPage, MailPerson, MailSettings, MailSummary, MailView, MailBulkAction,
} from '@shared/api/feature_inbox'
import {
  Badge, Button, Checkbox, ConfirmButton, Dialog, EmptyState, ErrorState, Field, FormNotice, Input, Loading, Select, Switch, Textarea, tabClass,
} from '@/components/ui'
import { PickerMenu } from '@/components/PickerMenu'
import { useToast } from '@/components/Toast'
import { cn, formatDate, formatDateTime } from '@/lib/utils'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useSession } from '@/lib/session'
import { usePhone } from '@/lib/viewport'
import 'material-symbols/outlined.css'
import '@fontsource/roboto/400.css'
import '@fontsource/roboto/500.css'
import '@fontsource/roboto/700.css'

/* Mail's own look (owner, 2026-12-09): Gmail's type and icons, in Mail only.
   Material Symbols Outlined (Apache 2.0) and Roboto, bundled. */
const MAIL_FONT = '"Google Sans", Roboto, system-ui, sans-serif'
function Sym({ name, fill = false, className }: { name: string; fill?: boolean; className?: string }) {
  return <span aria-hidden className={cn('material-symbols-outlined select-none !text-[20px] leading-none', className)} style={{ fontVariationSettings: `'FILL' ${fill ? 1 : 0}` }}>{name}</span>
}

/* A member of staff's own school email (worker/src/routes/comms/inbox.ts),
   laid out as a mail app that takes the whole screen: the ERP's side bar,
   top bar and dock step aside, and "Back to ERP" brings them back. Only the
   signed-in person's mailbox is ever fetched. HTML mail is shown in a frame
   sandboxed without scripts, with remote content blocked. */

type View = MailView | `label:${string}`
const FOLDERS: { key: MailView; label: string; icon: string }[] = [
  { key: 'inbox', label: 'Inbox', icon: 'inbox' },
  { key: 'starred', label: 'Starred', icon: 'star' },
  { key: 'important', label: 'Important', icon: 'label_important' },
  { key: 'snoozed', label: 'Snoozed', icon: 'schedule' },
  { key: 'scheduled', label: 'Scheduled', icon: 'schedule_send' },
  { key: 'drafts', label: 'Drafts', icon: 'draft' },
  { key: 'sent', label: 'Sent', icon: 'send' },
  { key: 'archive', label: 'Archive', icon: 'archive' },
  { key: 'spam', label: 'Spam', icon: 'report' },
  { key: 'trash', label: 'Trash', icon: 'delete' },
]
const THREADED: View[] = ['inbox', 'starred', 'important', 'sent', 'archive']
const DOTS = ['bg-sky-500', 'bg-emerald-500', 'bg-amber-500', 'bg-rose-500', 'bg-violet-500', 'bg-teal-500']
const dotOf = (labels: MailLabel[], id: string) => DOTS[Math.max(0, labels.findIndex((l) => l.id === id)) % DOTS.length]
const INVERSE: Record<MailBulkAction, MailBulkAction> = {
  read: 'unread', unread: 'read', star: 'unstar', unstar: 'star', important: 'unimportant', unimportant: 'important',
  archive: 'inbox', inbox: 'archive', trash: 'restore', restore: 'trash', spam: 'not_spam', not_spam: 'spam',
}
const DONE: Record<MailBulkAction, string> = {
  read: 'Marked read', unread: 'Marked unread', star: 'Starred', unstar: 'Star removed', important: 'Marked important', unimportant: 'Marked not important',
  archive: 'Archived', inbox: 'Moved to Inbox', trash: 'Moved to Trash', restore: 'Moved back', spam: 'Moved to Spam', not_spam: 'Moved to Inbox',
}
const LEAVES: MailBulkAction[] = ['archive', 'inbox', 'trash', 'restore', 'spam', 'not_spam']

const who = (p: MailPerson) => p.name || p.address
const people = (ps: MailPerson[]) => ps.map((p) => (p.name ? `${p.name} <${p.address}>` : p.address)).join(', ')
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1 << 20 ? `${Math.round(n / 1024)} KB` : `${(n / (1 << 20)).toFixed(1)} MB`)
const addresses = (s: string) => s.split(/[,;\s]+/).map((x) => x.trim()).filter(Boolean)
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const textToHtml = (s: string) => esc(s).replace(/\n/g, '<br>')
const initials = (s: string) => s.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')
const attUrl = (id: string, aid: string, inline = false) => `/api/v1/comms/mail/${encodeURIComponent(id)}/attachments/${encodeURIComponent(aid)}${inline ? '?inline=1' : ''}`
const isImage = (t: string) => /^image\/(png|jpe?g|gif|webp)$/i.test(t)

/** School time presets for Snooze and Send later. */
function at(days: number, hour: number): string {
  const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d.toISOString()
}
const daysTo = (weekday: number) => ((weekday - new Date().getDay() + 7) % 7) || 7
const LATER = () => [
  { value: new Date(Date.now() + 3 * 3600e3).toISOString(), label: 'Later today' },
  { value: at(1, 8), label: 'Tomorrow, 8:00' },
  { value: at(daysTo(6), 8), label: 'Saturday, 8:00' },
  { value: at(daysTo(1), 8), label: 'Monday, 8:00' },
]

interface Draft {
  id?: string; to: string; cc: string; subject: string; html: string
  reply_to_id?: string; forward_of?: string; forward_files?: number
}

/* The sender's HTML, made inert: no scripts (sandbox), no reach into the app,
   nothing fetched from outside (CSP), links open in a new tab. */
function inertHtml(html: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><base target="_blank"><style>body{margin:0;padding:0;font:15px/1.6 system-ui,sans-serif;word-wrap:break-word}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`
}

function ago(iso: string) {
  const d = new Date(iso), now = new Date()
  return d.toDateString() === now.toDateString() ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : formatDate(iso)
}

export default function Inbox() {
  const qc = useQueryClient()
  const toast = useToast()
  const session = useSession()
  const phone = usePhone()
  const navigate = useNavigate()
  const seg = useLocation().pathname.split('/')[1] ?? ''
  const [view, setView] = useState<View>('inbox')
  const [q, setQ] = useState('')
  const dq = useDeferredValue(q.trim())
  const [params, setParams] = useSearchParams()
  const openId = params.get('m')
  const setOpenId = useCallback((id: string | null) => {
    setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('m', id); else n.delete('m'); return n }, { replace: !id })
  }, [setParams])
  const [draft, setDraft] = useState<Draft | null>(null)
  const [addr, setAddr] = useState('')
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [drawer, setDrawer] = useState(false)
  const [settings, setSettings] = useState(false)
  const [newLabel, setNewLabel] = useState(false)
  const [original, setOriginal] = useState<string | null>(null)

  /* Mail takes the screen: the page behind does not scroll, and Back to ERP
     returns to the screen before Mail (the history entry before this one),
     or the home screen when Mail was opened directly. */
  const startIdx = useRef<number>((window.history.state?.idx as number | undefined) ?? 0)
  useEffect(() => {
    document.body.setAttribute('data-scroll-lock', '')
    document.documentElement.setAttribute('data-mail-focus', '')
    return () => { document.body.removeAttribute('data-scroll-lock'); document.documentElement.removeAttribute('data-mail-focus') }
  }, [])
  const backToErp = () => {
    const cur = (window.history.state?.idx as number | undefined) ?? 0
    if (startIdx.current > 0) navigate(startIdx.current - 1 - cur)
    else navigate(`/${seg}`)
  }

  const box = useQuery({ queryKey: ['mail', 'box'], queryFn: () => api.call('GET /comms/mail/box') })
  const labels = useQuery({ queryKey: ['mail', 'labels'], queryFn: () => api.call('GET /comms/mail/labels'), enabled: !!box.data?.address })
  const settingsQ = useQuery({ queryKey: ['mail', 'settings'], queryFn: () => api.call('GET /comms/mail/settings'), enabled: !!box.data?.address })
  const labelList = labels.data?.items ?? []
  const isLabel = view.startsWith('label:')
  const threaded = isLabel || THREADED.includes(view)
  const boxParam = addr || (box.data?.aliases?.length ? box.data.address ?? undefined : undefined)
  const query = {
    folder: isLabel ? undefined : (view as MailView), label: isLabel ? view.slice(6) : undefined,
    box: boxParam, q: dq || undefined, threads: threaded || undefined, limit: 50,
  }
  const page = useQuery({ queryKey: ['mail', 'list', query], queryFn: () => api.call('GET /comms/mail', { query }), enabled: !!box.data?.address })
  const msg = useQuery({
    queryKey: ['mail', 'message', openId],
    queryFn: async () => {
      const m = await api.call('GET /comms/mail/{id}', { params: { id: openId! } })
      qc.invalidateQueries({ queryKey: ['mail', 'box'] }); qc.invalidateQueries({ queryKey: ['mail', 'list'] })
      return m
    },
    enabled: !!openId,
  })
  const items = page.data?.items ?? []

  /* A mail opened by link (a notification) shows the address it came in on. */
  const synced = useRef<string | null>(null)
  useEffect(() => {
    const m = msg.data, aliases = box.data?.aliases ?? []
    if (!m || !aliases.length || synced.current === m.id) return
    synced.current = m.id
    const want = m.delivered_to && aliases.includes(m.delivered_to) ? m.delivered_to : ''
    if (want !== addr) setAddr(want)
  }, [msg.data, box.data, addr])

  useEffect(() => { setPicked(new Set()) }, [view, addr, dq])

  /* One action on rows: shown at once, sent, and undoable from the toast. */
  const bulk = useCallback(async (ids: string[], action: MailBulkAction, undoable = true) => {
    if (!ids.length) return
    if (LEAVES.includes(action)) {
      qc.setQueriesData<MailPage>({ queryKey: ['mail', 'list'] }, (old) => old && { ...old, items: old.items.filter((m) => !ids.includes(m.id)) })
      if (openId && ids.includes(openId)) setOpenId(null)
    }
    try {
      const r = await api.call('POST /comms/mail/bulk', { body: { ids, action, threads: threaded } })
      setPicked(new Set())
      if (undoable) toast.ok(ids.length > 1 ? `${DONE[action]}: ${ids.length}` : DONE[action], () => void bulk(r.changed, INVERSE[action], false))
    } catch (e) {
      toast.error(`Couldn't do that. ${e instanceof Error ? e.message : ''}`, () => void bulk(ids, action, undoable))
    } finally {
      qc.invalidateQueries({ queryKey: ['mail'] })
    }
  }, [qc, toast, threaded, openId, setOpenId])

  const patch = useCallback(async (id: string, body: PatchBody, done?: string, undo?: () => void) => {
    try {
      await api.call('PATCH /comms/mail/{id}', { params: { id }, body })
      if (done) toast.ok(done, undo)
    } catch (e) { toast.error(`Couldn't change that message. ${e instanceof Error ? e.message : ''}`) }
    qc.invalidateQueries({ queryKey: ['mail'] })
  }, [qc, toast])

  const readAll = useMutation({
    mutationFn: () => api.call('POST /comms/mail/read-all', { body: { folder: isLabel ? undefined : (view as MailView), box: boxParam } }),
    onSuccess: (r) => { toast.ok(r.changed ? `Marked ${r.changed} read` : 'Nothing unread here'); qc.invalidateQueries({ queryKey: ['mail'] }) },
  })

  const sig = settingsQ.data?.signature?.trim()
  const withSig = (body: string) => (sig ? `${body}<br><br>-- <br>${textToHtml(sig)}` : body)
  const compose = () => setDraft({ to: '', cc: '', subject: '', html: withSig('') })
  const reply = (m: MailMessage, all: boolean) => {
    const me = (addr || box.data?.address || '').toLowerCase()
    const others = all ? [...m.to, ...m.cc].map((p) => p.address).filter((a) => a.toLowerCase() !== me && a !== m.from.address) : []
    setDraft({
      to: m.folder === 'sent' ? m.to.map((p) => p.address).join(', ') : m.from.address,
      cc: others.join(', '),
      subject: /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`,
      html: withSig('') + `<br><br>On ${esc(formatDateTime(m.received_at))}, ${esc(who(m.from))} wrote:<blockquote>${textToHtml(m.text)}</blockquote>`,
      reply_to_id: m.id,
    })
  }
  const forward = (m: MailMessage) => {
    const head = ['---------- Forwarded message ---------', `From: ${who(m.from)} <${m.from.address}>`, `Date: ${formatDateTime(m.received_at)}`,
      `Subject: ${m.subject}`, `To: ${m.to.map((p) => p.address).join(', ')}`].join('\n')
    setDraft({
      to: '', cc: '', subject: /^fwd?:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`,
      html: withSig('') + '<br><br>' + textToHtml(`${head}\n\n${m.text}`), forward_of: m.id, forward_files: m.attachments.length,
    })
  }
  /* A draft or a scheduled mail opens in the editor, not the reader. */
  const open = async (s: MailSummary) => {
    if (s.folder !== 'drafts' && s.folder !== 'scheduled') { setOpenId(s.id); return }
    try {
      if (s.folder === 'scheduled') await api.call('POST /comms/mail/{id}/unschedule', { params: { id: s.id } })
      const m = await api.call('GET /comms/mail/{id}', { params: { id: s.id } })
      const d = m.draft
      setDraft({
        id: m.id, to: (d?.to ?? m.to.map((p) => p.address)).join(', '), cc: (d?.cc ?? []).join(', '), subject: d?.subject ?? m.subject,
        html: d?.html ?? textToHtml(d?.text ?? m.text), reply_to_id: d?.reply_to_id ?? undefined, forward_of: d?.forward_of ?? undefined,
      })
      if (s.folder === 'scheduled') { toast.ok('Sending stopped. It is in Drafts.'); qc.invalidateQueries({ queryKey: ['mail'] }) }
    } catch (e) { toast.error(`Couldn't open that draft. ${e instanceof Error ? e.message : ''}`) }
  }

  /* Keyboard: c write, r reply, a reply all, f forward, e archive, # delete,
     j / k next and previous, / search. Not while typing or in a dialog. */
  const keys = useRef<(e: KeyboardEvent) => void>(() => {})
  keys.current = (e) => {
    const t = e.target as HTMLElement
    if (e.ctrlKey || e.metaKey || e.altKey || draft || settings || newLabel || original !== null) return
    if (t.closest('input, textarea, [contenteditable="true"], [role="dialog"]')) return
    const m = msg.data
    const i = items.findIndex((x) => x.id === openId)
    const go = (k: number) => { const n = items[Math.min(items.length - 1, Math.max(0, i + k))]; if (n) void open(n) }
    const act: Record<string, () => void> = {
      c: () => canSend && compose(),
      r: () => m && canSend && reply(m, false),
      a: () => m && canSend && reply(m, true),
      f: () => m && canSend && forward(m),
      e: () => m && void bulk([m.id], 'archive'),
      '#': () => m && void bulk([m.id], 'trash'),
      j: () => go(i < 0 ? 0 : 1),
      k: () => go(-1),
      '/': () => document.querySelector<HTMLInputElement>('#mail-search input')?.focus(),
      Escape: () => openId && setOpenId(null),
    }
    const f = act[e.key]
    if (f) { e.preventDefault(); f() }
  }
  useEffect(() => {
    if (phone) return
    const on = (e: KeyboardEvent) => keys.current(e)
    document.addEventListener('keydown', on)
    return () => document.removeEventListener('keydown', on)
  }, [phone])

  const b = box.data
  const canSend = b?.status === 'active'
  const unreadHere = b ? (b.aliases?.length && b.unread_by ? (b.unread_by[(addr || b.address || '').toLowerCase()] ?? 0) : b.unread) : 0
  const viewName = isLabel ? (labelList.find((l) => `label:${l.id}` === view)?.name ?? 'Label') : FOLDERS.find((f) => f.key === view)?.label ?? 'Inbox'
  const me = session.user?.full_name || b?.address || ''

  const addressSwitch = b?.address && (b.aliases?.length ?? 0) > 0 && (
    <div className="w-60 min-w-0 shrink">
      <Select value={addr || b.address} onChange={(v) => { setAddr(v === b.address ? '' : v); setOpenId(null); setDrawer(false) }}
        options={[b.address, ...(b.aliases ?? [])].map((a) => { const n = b.unread_by?.[a.toLowerCase()] ?? 0; return { value: a, label: n ? `${a} (${n})` : a } })} />
    </div>
  )

  const rail = (
    <nav aria-label="Mail folders" className="flex h-full min-h-0 flex-col gap-1 overflow-y-auto p-3">
      <Button variant="ghost" className="justify-start" onClick={backToErp}><Sym name="arrow_back" className="h-4 w-4" /> Back to ERP</Button>
      {phone && addressSwitch && <div className="py-2 [&>div]:w-full">{addressSwitch}</div>}
      <Button className="my-2 h-12 justify-start rounded-2xl px-5 text-[15px]" onClick={() => { compose(); setDrawer(false) }} disabled={!canSend}>
        <Sym name="edit" className="h-4 w-4" /> Write
      </Button>
      {FOLDERS.map((f) => {
        const on = view === f.key
        return (
          <button key={f.key} type="button" aria-current={on ? 'page' : undefined}
            onClick={() => { setView(f.key); setOpenId(null); setDrawer(false) }}
            className={cn('flex min-h-[var(--control-h)] items-center gap-3 rounded-full px-4 text-[14px] transition-colors',
              on ? 'bg-primary/15 font-semibold text-foreground' : 'text-muted-foreground hover:bg-muted')}>
            <Sym name={f.icon} fill={on} />
            <span className="min-w-0 flex-1 truncate text-left">{f.label}</span>
            {f.key === 'inbox' && unreadHere > 0 && <span className="text-[12px] font-semibold">{unreadHere}</span>}
          </button>
        )
      })}
      <div className="mt-4 flex items-center justify-between px-4 text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
        Labels
        <Button variant="ghost" size="sm" title="New label" onClick={() => setNewLabel(true)}><Sym name="add" className="h-4 w-4" /></Button>
      </div>
      {labelList.map((l, i) => {
        const on = view === `label:${l.id}`
        return (
          <button key={l.id} type="button" aria-current={on ? 'page' : undefined}
            onClick={() => { setView(`label:${l.id}`); setOpenId(null); setDrawer(false) }}
            className={cn('flex min-h-[var(--control-h)] items-center gap-3 rounded-full px-4 text-[14px]', on ? 'bg-primary/15 font-semibold' : 'text-muted-foreground hover:bg-muted')}>
            <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', DOTS[i % DOTS.length])} />
            <span className="min-w-0 flex-1 truncate text-left">{l.name}</span>
            {l.count > 0 && <span className="text-[12px]">{l.count}</span>}
          </button>
        )
      })}
      {!labelList.length && <p className="px-4 text-[12.5px] text-muted-foreground">No labels yet.</p>}
    </nav>
  )

  const allPicked = items.length > 0 && items.every((m) => picked.has(m.id))
  const ids = [...picked]
  const toolbar = (
    <div className="flex min-h-[52px] items-center gap-1 border-b px-2">
      <div className="px-2"><Checkbox label="" srLabel="Select all" checked={allPicked} onChange={(v) => setPicked(v ? new Set(items.map((m) => m.id)) : new Set())} /></div>
      {ids.length ? (
        <>
          <span className="px-1 text-[13px] text-muted-foreground">{ids.length}</span>
          {view === 'trash' || view === 'spam' ? (
            <Button variant="ghost" size="sm" title="Move to Inbox" onClick={() => void bulk(ids, view === 'spam' ? 'not_spam' : 'restore')}><Sym name="undo" className="h-4 w-4" /></Button>
          ) : (
            <>
              <Button variant="ghost" size="sm" title={view === 'archive' ? 'Move to Inbox' : 'Archive'} onClick={() => void bulk(ids, view === 'archive' ? 'inbox' : 'archive')}><Sym name="archive" className="h-4 w-4" /></Button>
              <Button variant="ghost" size="sm" title="Report spam" onClick={() => void bulk(ids, 'spam')}><Sym name="report" className="h-4 w-4" /></Button>
              <Button variant="ghost" size="sm" title="Delete" onClick={() => void bulk(ids, 'trash')}><Sym name="delete" className="h-4 w-4" /></Button>
            </>
          )}
          <Button variant="ghost" size="sm" title="Mark read" onClick={() => void bulk(ids, 'read')}><Sym name="drafts" className="h-4 w-4" /></Button>
          <Button variant="ghost" size="sm" title="Mark unread" onClick={() => void bulk(ids, 'unread')}><Sym name="move_to_inbox" className="h-4 w-4" /></Button>
          <Button variant="ghost" size="sm" title="Mark important" onClick={() => void bulk(ids, 'important')}><Sym name="label_important" className="h-4 w-4" /></Button>
        </>
      ) : (
        <>
          <ReloadMail />
          <Button variant="ghost" size="sm" title="Mark all read" onClick={() => readAll.mutate()} disabled={readAll.isPending}><Sym name="done_all" className="h-4 w-4" /></Button>
          <span className="min-w-0 flex-1 truncate px-2 text-right text-[12.5px] text-muted-foreground">{page.data ? `${page.data.total} in ${viewName}` : ''}</span>
        </>
      )}
    </div>
  )

  const listPane = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {toolbar}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <MailList page={page.data} error={page.error} loading={page.isLoading} openId={openId} view={view} labels={labelList} phone={phone}
          picked={picked} onPick={(id, v) => setPicked((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n })}
          onOpen={(s) => void open(s)} onStar={(s) => void bulk([s.id], s.starred ? 'unstar' : 'star', false)} />
      </div>
    </div>
  )

  const m = msg.data
  const readerPane = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {!m && (
        <div className="flex h-12 shrink-0 items-center border-b px-2">
          <Button variant="ghost" size="sm" title="Back to the list" onClick={() => setOpenId(null)}><Sym name="arrow_back" className="h-4 w-4" /></Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {msg.isError ? <div className="p-4"><ErrorState error={msg.error} /></div> : !m ? <div className="p-4"><Loading shape="cards" /></div> : (
          <Reader key={m.id} m={m} canSend={canSend} labels={labelList} onBack={() => setOpenId(null)}
            onReply={(all) => reply(m, all)} onForward={() => forward(m)}
            onBulk={(a) => void bulk([m.id], a)}
            onPatch={(body, done, undo) => void patch(m.id, body, done, undo)}
            onOriginal={async () => { try { setOriginal((await api.call('GET /comms/mail/{id}/original', { params: { id: m.id } })).headers) } catch (e) { toast.error(`Couldn't read the original. ${e instanceof Error ? e.message : ''}`) } }}
            onDeleted={() => { setOpenId(null); qc.invalidateQueries({ queryKey: ['mail'] }) }}
          />
        )}
      </div>
    </div>
  )

  let body: ReactNode
  if (box.isError) body = <div className="p-6"><ErrorState error={box.error} /></div>
  else if (!b) body = <div className="p-6"><Loading shape="page" /></div>
  else if (!b.address) body = <div className="p-6"><EmptyState title="You have no school email address yet." body="The office gives one on Communication > Mail addresses." /></div>
  else if (phone) body = openId ? readerPane : listPane
  /* A message opens across the whole pane, list hidden, Back returns (owner:
     like Gmail, no split screen). */
  else body = <div className="flex min-h-0 flex-1 flex-col">{openId ? readerPane : listPane}</div>

  return (
    <div className="fixed inset-0 z-[65] flex flex-col bg-background text-foreground" style={{ fontFamily: MAIL_FONT }}>
      <header className="flex h-16 shrink-0 items-center gap-2 border-b px-2 sm:gap-3 sm:px-4">
        {phone
          ? <Button variant="ghost" title="Folders" onClick={() => setDrawer(true)}><Sym name="menu" className="h-5 w-5" /></Button>
          : <span className="w-[228px] shrink-0 px-3 text-[20px] font-semibold">Mail</span>}
        <div id="mail-search" className="min-w-0 max-w-2xl flex-1">
          <Input value={q} onChange={(v) => { setQ(v); if (openId && phone) setOpenId(null) }} type="search" srLabel="Search mail"
            placeholder={phone ? 'Search mail' : 'Search mail   from:  to:  has:attachment  before:2026-12-01'} />
        </div>
        {!phone && addressSwitch}
        {!phone && <Button variant="ghost" title="Mail settings" onClick={() => setSettings(true)}><Sym name="settings" className="h-5 w-5" /></Button>}
        <span title={me} className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary/15 text-[13px] font-semibold">{initials(me) || 'M'}</span>
      </header>
      {b?.address && !canSend && <p className="border-b px-4 py-1.5 text-[13px] text-muted-foreground">{b.address} <Badge tone="warning" className="ms-2">Switched off by the office</Badge></p>}
      <div className="flex min-h-0 flex-1">
        {!phone && b?.address && <aside className="w-[260px] shrink-0">{rail}</aside>}
        {!phone && !b?.address && <aside className="w-[260px] shrink-0 p-3"><Button variant="ghost" onClick={backToErp}><Sym name="arrow_back" className="h-4 w-4" /> Back to ERP</Button></aside>}
        {body}
      </div>
      {phone && !openId && canSend && (
        <Button className="!fixed bottom-[calc(16px+env(safe-area-inset-bottom))] right-4 z-10 h-14 rounded-2xl px-5 shadow-lg" onClick={compose}>
          <Sym name="edit" className="h-5 w-5" /> Write
        </Button>
      )}
      {phone && drawer && (
        <div className="fixed inset-0 z-20" role="presentation">
          <button type="button" aria-label="Close folders" className="absolute inset-0 bg-black/40" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 flex w-[296px] max-w-[85vw] flex-col bg-background shadow-xl">
            {rail}
            <div className="border-t p-3"><Button variant="ghost" className="w-full justify-start" onClick={() => { setSettings(true); setDrawer(false) }}><Sym name="settings" className="h-4 w-4" /> Mail settings</Button></div>
          </div>
        </div>
      )}
      {draft && <Compose draft={draft} from={addr || b?.address || ''} onClose={() => setDraft(null)} onReopen={setDraft} />}
      {settings && <MailSettingsDialog labels={labelList} onClose={() => setSettings(false)} />}
      {newLabel && <NewLabel onClose={() => setNewLabel(false)} />}
      {original !== null && (
        <Dialog onClose={() => setOriginal(null)} title="Original message headers" size="lg">
          <pre className="max-h-[60dvh] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 font-mono text-[12px]">{original || 'No headers were kept for this message.'}</pre>
        </Dialog>
      )}
    </div>
  )
}

function MailList({ page, error, loading, openId, view, labels, phone, picked, onPick, onOpen, onStar }: {
  page?: MailPage; error: unknown; loading: boolean; openId: string | null; view: View; labels: MailLabel[]; phone: boolean
  picked: Set<string>; onPick: (id: string, v: boolean) => void; onOpen: (m: MailSummary) => void; onStar: (m: MailSummary) => void
}) {
  if (error) return <div className="p-4"><ErrorState error={error} /></div>
  if (loading || !page) return <div className="p-4"><Loading shape="inline" /></div>
  if (!page.items.length) return <p className="p-6 text-center text-[13px] text-muted-foreground">No messages here.</p>
  const outgoing = view === 'sent' || view === 'drafts' || view === 'scheduled'
  return (
    <ul className="divide-y">
      {page.items.map((m) => {
        const name = outgoing ? `To ${m.to.map(who).join(', ') || '(nobody yet)'}` : who(m.from)
        const unread = !m.read && !outgoing
        const when = m.scheduled_at ?? m.received_at
        return (
          <li key={m.id} className={cn('group flex items-start gap-2 px-2 py-2 transition-colors sm:items-center',
            m.id === openId ? 'bg-primary/10' : picked.has(m.id) ? 'bg-primary/5' : unread ? 'bg-card' : 'hover:bg-muted/60')}>
            {phone ? (
              <span className="mt-1 grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary/15 text-[14px] font-semibold">{initials(name.replace(/^To /, ''))}</span>
            ) : (
              <>
                <div className="shrink-0"><Checkbox label="" srLabel={`Select ${m.subject || 'message'}`} checked={picked.has(m.id)} onChange={(v) => onPick(m.id, v)} /></div>
                <button type="button" title={m.starred ? 'Unstar' : 'Star'} onClick={() => onStar(m)} className="grid h-8 w-8 shrink-0 place-items-center rounded-full hover:bg-muted">
                  <Sym name="star" fill={m.starred} className={m.starred ? 'text-amber-500' : 'text-muted-foreground'} />
                </button>
              </>
            )}
            <button type="button" onClick={() => onOpen(m)} aria-current={m.id === openId}
              className="flex min-w-0 flex-1 flex-col gap-0.5 py-1 text-left">
              <span className="flex w-full min-w-0 items-baseline gap-2">
                <span className={cn('min-w-0 truncate text-[14px]', unread ? 'font-semibold' : 'font-medium text-foreground/85', phone ? 'flex-1' : 'w-44 shrink-0 xl:w-52')}>
                  {name}{m.thread_count > 1 && <span className="ms-1 text-[12px] font-normal text-muted-foreground">{m.thread_count}</span>}
                </span>
                {!phone && (
                  <span className="flex min-w-0 flex-1 items-baseline gap-1.5 truncate text-[13.5px]">
                    {m.important && <Sym name="label_important" fill className="shrink-0 self-center text-amber-500" />}
                    {m.labels.map((id) => { const l = labels.find((x) => x.id === id); return l && <span key={id} className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 text-[11.5px]"><span className={cn('h-1.5 w-1.5 rounded-full', dotOf(labels, id))} />{l.name}</span> })}
                    <span className={cn('truncate', unread && 'font-semibold')}>{m.subject || '(no subject)'}</span>
                    <span className="truncate text-muted-foreground">- {m.snippet}</span>
                  </span>
                )}
                {m.has_attachments && <Sym name="attach_file" className="h-3.5 w-3.5 shrink-0 self-center text-muted-foreground" />}
                <span className={cn('shrink-0 text-[12px]', unread ? 'font-semibold' : 'text-muted-foreground')}>
                  {m.scheduled_at ? `Sends ${formatDateTime(m.scheduled_at)}` : ago(when)}
                </span>
              </span>
              {phone && (
                <>
                  <span className={cn('block truncate text-[14px]', unread && 'font-semibold')}>{m.subject || '(no subject)'}</span>
                  <span className="block truncate text-[13px] text-muted-foreground">{m.snippet}</span>
                </>
              )}
            </button>
            {phone && (
              <button type="button" title={m.starred ? 'Unstar' : 'Star'} onClick={() => onStar(m)} className="grid h-12 w-10 shrink-0 place-items-center">
                <Sym name="star" fill={m.starred} className={m.starred ? 'text-amber-500' : 'text-muted-foreground'} />
              </button>
            )}
          </li>
        )
      })}
      {page.total > page.items.length && (
        <li className="px-4 py-3 text-[12.5px] text-muted-foreground">Showing the newest {page.items.length} of {page.total}. Search to find older mail.</li>
      )}
    </ul>
  )
}

/* The message as tall as its text, so the pane has one scrollbar.
   allow-same-origin only lets this page read the height: no script can run
   inside (no allow-scripts, and the document's CSP forbids them). */
function MailFrame({ doc }: { doc: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const fit = () => {
    const f = ref.current
    const body = f?.contentDocument?.documentElement
    if (f && body) f.style.height = `${body.scrollHeight}px`
  }
  useEffect(() => {
    const f = ref.current
    if (!f) return
    const ro = new ResizeObserver(fit)
    ro.observe(f)
    return () => ro.disconnect()
  }, [])
  return (
    <iframe ref={ref} title="Message" srcDoc={doc} onLoad={fit} scrolling="no"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer"
      className="block h-[40dvh] w-full overflow-hidden border-0 bg-transparent" />
  )
}

function Body({ text, html }: { text: string; html: string | null }) {
  const doc = useMemo(() => (html ? inertHtml(html) : ''), [html])
  return html ? <MailFrame doc={doc} /> : <pre className="whitespace-pre-wrap break-words font-sans text-[15px] leading-relaxed">{text || '(no text)'}</pre>
}

function Files({ id, files }: { id: string; files: MailMessage['attachments'] }) {
  if (!files.length) return null
  const images = files.filter((a) => isImage(a.content_type))
  return (
    <div className="space-y-3 border-t pt-4">
      <div className="flex items-center gap-3 text-[13px]">
        <span className="font-medium">{files.length} {files.length === 1 ? 'attachment' : 'attachments'}</span>
        {files.length > 1 && (
          <a className="inline-flex items-center gap-1 text-primary hover:underline" href={`/api/v1/comms/mail/${encodeURIComponent(id)}/attachments.zip`} download>
            <Sym name="download" className="h-4 w-4" /> Download all
          </a>
        )}
      </div>
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((a) => (
            <a key={a.id} href={attUrl(id, a.id, true)} target="_blank" rel="noreferrer" title={a.filename}
              className="block h-28 w-36 overflow-hidden rounded-lg border bg-muted">
              <img src={attUrl(id, a.id, true)} alt={a.filename} loading="lazy" className="h-full w-full object-cover" />
            </a>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {files.map((a) => (
          <a key={a.id} download={a.filename} href={attUrl(id, a.id)}
            className="inline-flex min-h-10 max-w-full items-center gap-2 rounded-lg border px-3 text-[13px] hover:bg-muted">
            <Sym name="attach_file" className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 truncate font-medium">{a.filename}</span>
            <span className="shrink-0 text-muted-foreground">{size(a.size_bytes)}</span>
          </a>
        ))}
      </div>
    </div>
  )
}

function printMail(m: MailMessage) {
  const w = window.open('', '_blank', 'noopener=no')
  if (!w) return
  w.document.write(`<!doctype html><meta charset="utf-8"><title>${esc(m.subject || 'Mail')}</title>
<body style="font:14px/1.6 system-ui,sans-serif;margin:32px;max-width:760px"><h2>${esc(m.subject || '(no subject)')}</h2>
<p><b>From:</b> ${esc(people([m.from]))}<br><b>To:</b> ${esc(people(m.to))}${m.cc.length ? `<br><b>Cc:</b> ${esc(people(m.cc))}` : ''}<br><b>Date:</b> ${esc(formatDateTime(m.received_at))}</p><hr>
<div style="white-space:pre-wrap">${esc(m.text)}</div>${m.attachments.length ? `<hr><p>${m.attachments.map((a) => esc(a.filename)).join('<br>')}</p>` : ''}</body>`)
  w.document.close()
  w.focus()
  w.print()
}

type PatchBody = { read?: boolean; starred?: boolean; important?: boolean; snoozed_until?: string | null; label_ids?: string[]; muted?: boolean }

function Reader({ m, canSend, labels, onBack, onReply, onForward, onBulk, onPatch, onOriginal, onDeleted }: {
  m: MailMessage; canSend: boolean; labels: MailLabel[]; onBack: () => void
  onReply: (all: boolean) => void; onForward: () => void; onBulk: (a: MailBulkAction) => void
  onPatch: (body: PatchBody, done?: string, undo?: () => void) => void; onOriginal: () => void; onDeleted: () => void
}) {
  const [shown, setShown] = useState<Set<string>>(new Set())
  const remove = useMutation({ mutationFn: () => api.call('DELETE /comms/mail/{id}', { params: { id: m.id } }), onSuccess: onDeleted })
  const many = m.to.length + m.cc.length > 1
  const out = m.folder !== 'trash' && m.folder !== 'spam' && canSend
  const earlier = m.thread.filter((t) => t.id !== m.id)
  const icon = (title: string, name: string, onClick: () => void, on = false) => (
    <button type="button" title={title} aria-label={title} onClick={onClick} className="grid h-10 w-10 shrink-0 place-items-center rounded-full hover:bg-muted">
      <Sym name={name} fill={on} className={on ? 'text-amber-500' : undefined} />
    </button>
  )
  return (
    <article className="mx-auto max-w-4xl px-4 pb-10 sm:px-6">
      <div className="sticky top-0 z-[1] -mx-4 flex items-center gap-0.5 border-b bg-background/95 px-2 py-1 backdrop-blur sm:-mx-6 sm:px-4">
        {icon('Back to the list', 'arrow_back', onBack)}
        <span className="mx-1 h-5 w-px bg-border" />
        {m.folder === 'trash' ? (
          <>
            {icon('Move back', 'restore_from_trash', () => onBulk('restore'))}
            <ConfirmButton tone="danger" confirmLabel="Delete for good" question="This message and its attachments are deleted and cannot be brought back." onConfirm={() => remove.mutate()}>
              Delete for good
            </ConfirmButton>
          </>
        ) : m.folder === 'spam' ? (
          <>
            {icon('Not spam', 'report_off', () => onBulk('not_spam'))}
            <ConfirmButton tone="danger" confirmLabel="Delete for good" question="This message is deleted and cannot be brought back." onConfirm={() => remove.mutate()}>Delete for good</ConfirmButton>
          </>
        ) : (
          <>
            {m.folder === 'archive' ? icon('Move to Inbox', 'move_to_inbox', () => onBulk('inbox')) : icon('Archive (e)', 'archive', () => onBulk('archive'))}
            {m.folder !== 'sent' && icon('Report spam', 'report', () => onBulk('spam'))}
            {icon('Delete (#)', 'delete', () => onBulk('trash'))}
            <span className="mx-1 h-5 w-px bg-border" />
            {icon('Mark unread', 'mark_email_unread', () => onBulk('unread'))}
            <PickerMenu<string> ariaLabel="Snooze until" value="" options={LATER()} onChange={(v) => onPatch({ snoozed_until: v }, `Snoozed until ${formatDateTime(v)}`, () => onPatch({ snoozed_until: null }))}>
              <span title="Snooze" className="grid h-10 w-10 place-items-center rounded-full hover:bg-muted"><Sym name="schedule" /></span>
            </PickerMenu>
            <span className="mx-1 h-5 w-px bg-border" />
            {icon(m.important ? 'Not important' : 'Mark important', 'label_important', () => onPatch({ important: !m.important }, m.important ? 'Marked not important' : 'Marked important'), m.important)}
            {labels.length > 0 && (
              <PickerMenu<string> ariaLabel="Label" value=""
                options={labels.map((l) => ({ value: l.id, label: <span className="flex items-center gap-2"><Sym name={m.labels.includes(l.id) ? 'check_box' : 'check_box_outline_blank'} />{l.name}</span> }))}
                onChange={(id) => onPatch({ label_ids: m.labels.includes(id) ? m.labels.filter((x) => x !== id) : [...m.labels, id] }, m.labels.includes(id) ? 'Label removed' : 'Label added')}>
                <span title="Label" className="grid h-10 w-10 place-items-center rounded-full hover:bg-muted"><Sym name="label" /></span>
              </PickerMenu>
            )}
          </>
        )}
        <PickerMenu<string> ariaLabel="More" value=""
          options={[
            ...(m.folder !== 'trash' && m.folder !== 'spam' ? [
              { value: 'star', label: <span className="flex items-center gap-3"><Sym name="star" />{m.starred ? 'Remove star' : 'Add star'}</span> },
              { value: 'mute', label: <span className="flex items-center gap-3"><Sym name="volume_off" />{m.muted ? 'Unmute' : 'Mute'}</span> },
            ] : []),
            ...(m.folder !== 'sent' ? [{ value: 'block', label: <span className="flex items-center gap-3"><Sym name="block" />Block {m.from.address}</span> }] : []),
            { value: 'print', label: <span className="flex items-center gap-3"><Sym name="print" />Print</span> },
            { value: 'original', label: <span className="flex items-center gap-3"><Sym name="code" />Show original</span> },
          ]}
          onChange={(v) => {
            if (v === 'star') onPatch({ starred: !m.starred })
            else if (v === 'mute') onPatch({ muted: !m.muted }, m.muted ? 'Conversation unmuted' : 'Muted: new replies skip the Inbox', () => onPatch({ muted: m.muted }))
            else if (v === 'block') onBulk('spam')
            else if (v === 'print') printMail(m)
            else onOriginal()
          }}>
          <span title="More" className="grid h-10 w-10 place-items-center rounded-full hover:bg-muted"><Sym name="more_vert" /></span>
        </PickerMenu>
      </div>
      <FormNotice error={remove.error} />
      <h1 className="mt-5 flex flex-wrap items-center gap-2 break-words text-[22px] font-semibold leading-tight">
        {m.subject || '(no subject)'}
        {m.labels.map((id) => { const l = labels.find((x) => x.id === id); return l && <span key={id} className="inline-flex items-center gap-1 rounded-full border px-2 text-[12px] font-normal"><span className={cn('h-1.5 w-1.5 rounded-full', dotOf(labels, id))} />{l.name}</span> })}
        {m.muted && <Badge>Muted</Badge>}
      </h1>
      {m.send_error && <p className="mt-2 text-[13px] text-destructive">Not sent: {m.send_error}</p>}

      {earlier.map((t) => (
        <section key={t.id} className="mt-4 rounded-xl border px-4 py-3">
          <button type="button" className="flex w-full items-center gap-3 text-left" onClick={() => setShown((s) => { const n = new Set(s); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); return n })}>
            <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted text-[12px] font-semibold">{initials(who(t.from))}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[14px] font-medium">{who(t.from)}</span>
              {!shown.has(t.id) && <span className="block truncate text-[13px] text-muted-foreground">{t.text.split('\n').find((l) => l.trim() && !l.startsWith('>')) ?? ''}</span>}
            </span>
            <span className="shrink-0 text-[12px] text-muted-foreground">{ago(t.received_at)}</span>
          </button>
          {shown.has(t.id) && <div className="mt-3 space-y-3"><Body text={t.text} html={t.html} /><Files id={t.id} files={t.attachments} /></div>}
        </section>
      ))}

      <div className="mt-5 flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary/15 text-[14px] font-semibold">{initials(who(m.from))}</span>
        <div className="min-w-0 flex-1 text-[13px]">
          <p className="truncate"><span className="text-[15px] font-semibold">{who(m.from)}</span> <span className="text-muted-foreground">&lt;{m.from.address}&gt;</span></p>
          <p className="break-words text-muted-foreground">to {people(m.to) || 'nobody'}{m.cc.length > 0 && `, cc ${people(m.cc)}`}</p>
        </div>
        <span className="shrink-0 text-[12.5px] text-muted-foreground">{formatDateTime(m.received_at)}</span>
      </div>
      <div className="mt-5 space-y-5">
        <Body text={m.text} html={m.html} />
        <Files id={m.id} files={m.attachments} />
      </div>
      {out && (
        <div className="mt-8 flex flex-wrap gap-2">
          <Button variant="outline" className="rounded-full" onClick={() => onReply(false)}><Sym name="reply" className="h-4 w-4" /> Reply</Button>
          {many && <Button variant="outline" className="rounded-full" onClick={() => onReply(true)}><Sym name="reply_all" className="h-4 w-4" /> Reply all</Button>}
          <Button variant="outline" className="rounded-full" onClick={onForward}><Sym name="forward" className="h-4 w-4" /> Forward</Button>
        </div>
      )}
    </article>
  )
}

/* Addresses typed or picked from people this mailbox has written with. */
function Recipients({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const last = value.split(/[,;]/).pop()?.trim() ?? ''
  const dl = useDeferredValue(last)
  const hits = useQuery({
    queryKey: ['mail', 'contacts', dl],
    queryFn: () => api.call('GET /comms/mail/contacts', { query: { q: dl } }),
    enabled: dl.length >= 2,
    staleTime: 60_000,
  })
  const have = new Set(addresses(value.toLowerCase()))
  const list = (hits.data?.items ?? []).filter((p) => !have.has(p.address.toLowerCase())).slice(0, 5)
  const pick = (p: MailPerson) => {
    const parts = value.split(/,/); parts.pop()
    onChange([...parts.map((x) => x.trim()).filter(Boolean), p.address].join(', ') + ', ')
  }
  return (
    <Field label={label} hint={label === 'To' ? 'Separate addresses with commas.' : undefined}>
      <Input value={value} onChange={onChange} autoComplete="off" />
      {last.length >= 2 && list.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {list.map((p) => (
            <button key={p.address} type="button" onClick={() => pick(p)} className="inline-flex min-h-9 max-w-full items-center rounded-full border px-3 text-[13px] hover:bg-muted">
              <span className="truncate">{p.name ? `${p.name} <${p.address}>` : p.address}</span>
            </button>
          ))}
        </div>
      )}
    </Field>
  )
}

function Compose({ draft, from, onClose, onReopen }: { draft: Draft; from: string; onClose: () => void; onReopen: (d: Draft) => void }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [d, setD] = useState(draft)
  const set = (k: 'to' | 'cc' | 'subject') => (v: string) => setD((x) => ({ ...x, [k]: v }))
  const [files, setFiles] = useState<File[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const ed = useRef<HTMLDivElement>(null)
  const idRef = useRef<string | undefined>(draft.id)
  const dirty = useRef(false)
  const [saved, setSaved] = useState<string | null>(null)
  const tooBig = files.reduce((n, f) => n + f.size, 0) > 15 * 1024 * 1024

  useEffect(() => { if (ed.current) ed.current.innerHTML = draft.html }, [draft.html])

  const snapshot = (): MailDraft => ({
    to: addresses(d.to), cc: addresses(d.cc), subject: d.subject, text: ed.current?.innerText ?? '', html: ed.current?.innerHTML ?? '',
    reply_to_id: d.reply_to_id ?? null, forward_of: d.forward_of ?? null, from: from || null,
  })
  const save = useCallback(async () => {
    if (!dirty.current) return
    dirty.current = false
    try {
      const r = await api.call('POST /comms/mail/drafts', { body: { ...snapshot(), id: idRef.current } })
      idRef.current = r.id
      setSaved(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
      qc.invalidateQueries({ queryKey: ['mail', 'list'] })
    } catch { dirty.current = true }
  }, [d, from]) // eslint-disable-line react-hooks/exhaustive-deps
  const touch = () => { dirty.current = true }
  useEffect(() => { touch() }, [d.to, d.cc, d.subject])
  useEffect(() => { dirty.current = false }, [])
  useEffect(() => { const t = setInterval(() => void save(), 3000); return () => clearInterval(t) }, [save])

  const fmt = (cmd: 'bold' | 'italic') => { ed.current?.focus(); document.execCommand(cmd); touch() }
  const link = () => {
    const url = window.prompt('Link address (https://...)')
    if (!url || !/^(https?:|mailto:)/i.test(url.trim())) return
    ed.current?.focus(); document.execCommand('createLink', false, url.trim()); touch()
  }

  const close = async () => {
    await save()
    if (idRef.current) toast.ok('Saved in Drafts')
    onClose()
  }
  const discard = async () => {
    if (idRef.current) await api.call('DELETE /comms/mail/drafts/{id}', { params: { id: idRef.current } }).catch(() => {})
    qc.invalidateQueries({ queryKey: ['mail'] })
    toast.ok('Draft discarded')
    onClose()
  }

  /* Send waits five seconds with Undo beside it; Undo puts the mail back in
     the editor. Send later goes straight to Scheduled. */
  const go = async (sendAt?: string) => {
    const snap = snapshot()
    const atts = await Promise.all(files.map(async (f) => ({ filename: f.name, content_type: f.type || 'application/octet-stream', data: await toBase64(f) })))
    const back: Draft = { ...d, id: idRef.current, html: snap.html ?? '' }
    const body = {
      to: snap.to, cc: snap.cc, subject: snap.subject, text: snap.text, html: snap.html ?? undefined, reply_to_id: d.reply_to_id, forward_of: d.forward_of,
      from, draft_id: idRef.current, send_at: sendAt, attachments: atts,
    }
    const send = async () => {
      try {
        await api.call('POST /comms/mail/send', { body })
        if (sendAt) toast.ok(`Will send ${formatDateTime(sendAt)}`)
      } catch (e) {
        toast.error(`Not sent. ${e instanceof Error ? e.message : ''}`, () => onReopen(back))
      }
      qc.invalidateQueries({ queryKey: ['mail'] })
    }
    dirty.current = false
    onClose()
    if (sendAt) { void send(); return }
    let undone = false
    const timer = setTimeout(() => { if (!undone) void send() }, 5000)
    toast.ok('Sending', () => { undone = true; clearTimeout(timer); onReopen(back) })
  }
  const ready = addresses(d.to).length > 0 && !tooBig && files.length <= 10

  return (
    <Dialog
      onClose={() => void close()}
      title={d.forward_of ? 'Forward' : d.reply_to_id ? 'Reply' : 'New message'}
      description={`From ${from}${saved ? ` · Draft saved ${saved}` : ''}`}
      size="lg"
      footer={
        <>
          <Button variant="ghost" title="Discard draft" onClick={() => void discard()}><Sym name="delete" className="h-4 w-4" /></Button>
          <PickerMenu<string> ariaLabel="Send later" value="" options={LATER().slice(1)} onChange={(v) => void go(v)}>
            <span className={cn('inline-flex h-[var(--control-h)] items-center gap-2 rounded-lg border px-3 text-[14px]', !ready && 'pointer-events-none opacity-50')}>
              <Sym name="schedule" className="h-4 w-4" /> Send later
            </span>
          </PickerMenu>
          <Button needsNetwork disabled={!ready} onClick={() => void go()}><Sym name="send" className="h-4 w-4" /> Send</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Recipients label="To" value={d.to} onChange={set('to')} />
        <Recipients label="Cc" value={d.cc} onChange={set('cc')} />
        <Field label="Subject"><Input value={d.subject} onChange={set('subject')} /></Field>
        <div className="field overflow-hidden rounded-xl">
          <div className="flex items-center gap-0.5 border-b px-1 py-1">
            <Button variant="ghost" size="sm" title="Bold" onClick={() => fmt('bold')}><Sym name="format_bold" className="h-4 w-4" /></Button>
            <Button variant="ghost" size="sm" title="Italic" onClick={() => fmt('italic')}><Sym name="format_italic" className="h-4 w-4" /></Button>
            <Button variant="ghost" size="sm" title="Link" onClick={link}><Sym name="link" className="h-4 w-4" /></Button>
          </div>
          <div ref={ed} contentEditable role="textbox" aria-multiline="true" aria-label="Message" onInput={touch}
            className="max-h-[45dvh] min-h-[200px] overflow-y-auto px-3 py-2.5 text-[15px] leading-relaxed outline-none [&_a]:text-primary [&_a]:underline [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground" />
        </div>
        <div className="space-y-2">
          <input ref={fileRef} type="file" multiple hidden onChange={(e) => { const add = Array.from(e.target.files ?? []); setFiles((xs) => [...xs, ...add]); e.target.value = '' }} />
          <Button variant="outline" onClick={() => fileRef.current?.click()}><Sym name="attach_file" className="h-4 w-4" /> Attach files</Button>
          {!!d.forward_files && <p className="text-sm text-muted-foreground">{d.forward_files} {d.forward_files === 1 ? 'attachment' : 'attachments'} from the original mail go along.</p>}
          {files.length > 0 && (
            <ul className="space-y-1">
              {files.map((f, i) => (
                <li key={i} className="flex items-center gap-2 rounded-lg border px-3 py-1 text-sm">
                  <span className="min-w-0 flex-1 truncate">{f.name}</span>
                  <span className="shrink-0 text-muted-foreground">{size(f.size)}</span>
                  <Button variant="ghost" size="sm" title={`Remove ${f.name}`} onClick={() => setFiles((xs) => xs.filter((_, j) => j !== i))}><Sym name="close" className="h-4 w-4" /></Button>
                </li>
              ))}
            </ul>
          )}
          {files.length > 0 && <p className="text-[12.5px] text-muted-foreground">Attached files are not kept in a draft; attach them again if you come back to it.</p>}
          {tooBig && <p className="text-sm text-destructive">Attachments are over 15 MB together. Remove some to send.</p>}
          {files.length > 10 && <p className="text-sm text-destructive">At most 10 attachments in one message.</p>}
        </div>
      </div>
    </Dialog>
  )
}

function NewLabel({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const [name, setName] = useState('')
  const add = useMutation({
    mutationFn: () => api.call('POST /comms/mail/labels', { body: { name: name.trim() } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['mail', 'labels'] }); onClose() },
  })
  return (
    <Dialog onClose={onClose} title="New label" size="sm"
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button pending={add.isPending} disabled={!name.trim()} onClick={() => add.mutate()}>Add label</Button></>}>
      <Field label="Name"><Input value={name} onChange={setName} autoFocus /></Field>
      <FormNotice error={add.error} />
    </Dialog>
  )
}

type SettingsTab = 'signature' | 'vacation' | 'filters' | 'labels' | 'blocked' | 'keys'
function MailSettingsDialog({ labels, onClose }: { labels: MailLabel[]; onClose: () => void }) {
  const [tab, setTab] = useState<SettingsTab>('signature')
  const TABS: [SettingsTab, string][] = [['signature', 'Signature'], ['vacation', 'Away reply'], ['filters', 'Filters'], ['labels', 'Labels'], ['blocked', 'Blocked'], ['keys', 'Shortcuts']]
  return (
    <Dialog onClose={onClose} title="Mail settings" size="lg">
      <div className="mb-4 flex gap-1 overflow-x-auto border-b [scrollbar-width:none]" role="tablist">
        {TABS.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tabClass(tab === k, 'md')} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'signature' || tab === 'vacation' ? <SettingsForm part={tab} />
        : tab === 'filters' ? <Filters labels={labels} />
        : tab === 'labels' ? <Labels labels={labels} />
        : tab === 'blocked' ? <Blocked />
        : (
          <dl className="grid grid-cols-[4rem_1fr] gap-y-2 text-[14px]">
            {[['c', 'Write'], ['r', 'Reply'], ['a', 'Reply all'], ['f', 'Forward'], ['e', 'Archive'], ['#', 'Delete'], ['j / k', 'Next / previous message'], ['/', 'Search'], ['Esc', 'Close the message']].map(([k, v]) => (
              <div key={k} className="contents"><dt><kbd className="rounded border px-1.5 font-mono text-[12px]">{k}</kbd></dt><dd>{v}</dd></div>
            ))}
          </dl>
        )}
    </Dialog>
  )
}

function SettingsForm({ part }: { part: 'signature' | 'vacation' }) {
  const qc = useQueryClient()
  const toast = useToast()
  const s = useQuery({ queryKey: ['mail', 'settings'], queryFn: () => api.call('GET /comms/mail/settings') })
  const [v, setV] = useState<MailSettings | null>(null)
  useEffect(() => { if (s.data && !v) setV(s.data) }, [s.data, v])
  const save = useMutation({
    mutationFn: (body: MailSettings) => api.call('PUT /comms/mail/settings', { body }),
    onSuccess: (r) => { qc.setQueryData(['mail', 'settings'], r); toast.ok('Saved') },
  })
  if (s.isError) return <ErrorState error={s.error} />
  if (!v) return <Loading shape="inline" />
  const up = <K extends keyof MailSettings>(k: K) => (x: MailSettings[K]) => setV({ ...v, [k]: x })
  return (
    <div className="space-y-3">
      {part === 'signature' ? (
        <Field label="Signature" hint="Added below what you write in new mail, replies and forwards.">
          <Textarea value={v.signature} onChange={up('signature')} rows={4} maxRows={10} />
        </Field>
      ) : (
        <>
          <div className="flex items-center justify-between gap-3">
            <p className="text-[14px]">Reply on its own while you are away. Each sender gets it once in 4 days; lists and no-reply senders never do.</p>
            <Switch on={v.vacation_on} onChange={up('vacation_on')} label="Away reply" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="First day"><Input type="date" value={v.vacation_from ?? ''} onChange={(x) => up('vacation_from')(x || null)} /></Field>
            <Field label="Last day"><Input type="date" value={v.vacation_to ?? ''} onChange={(x) => up('vacation_to')(x || null)} /></Field>
          </div>
          <Field label="Subject"><Input value={v.vacation_subject} onChange={up('vacation_subject')} /></Field>
          <Field label="Message"><Textarea value={v.vacation_text} onChange={up('vacation_text')} rows={4} maxRows={10} /></Field>
        </>
      )}
      <FormNotice error={save.error} />
      <div className="flex justify-end"><Button pending={save.isPending} onClick={() => save.mutate(v)}>Save</Button></div>
    </div>
  )
}

function Filters({ labels }: { labels: MailLabel[] }) {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['mail', 'filters'], queryFn: () => api.call('GET /comms/mail/filters') })
  const blank: Omit<MailFilter, 'id'> = { from_has: '', subject_has: '', label_id: null, archive: false, star: false, important: false }
  const [f, setF] = useState(blank)
  const add = useMutation({
    mutationFn: () => api.call('POST /comms/mail/filters', { body: f }),
    onSuccess: () => { setF(blank); qc.invalidateQueries({ queryKey: ['mail', 'filters'] }) },
  })
  const del = useMutation({ mutationFn: (id: string) => api.call('DELETE /comms/mail/filters/{id}', { params: { id } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['mail', 'filters'] }) })
  const say = (x: MailFilter) => [
    x.from_has && `from has "${x.from_has}"`, x.subject_has && `subject has "${x.subject_has}"`,
  ].filter(Boolean).join(' and ') + ': ' + [
    x.label_id && `label ${labels.find((l) => l.id === x.label_id)?.name ?? ''}`, x.archive && 'archive', x.star && 'star', x.important && 'important',
  ].filter(Boolean).join(', ')
  return (
    <div className="space-y-4">
      {list.isError ? <ErrorState error={list.error} /> : !list.data ? <Loading shape="inline" /> : list.data.items.length ? (
        <ul className="divide-y rounded-xl border">
          {list.data.items.map((x) => (
            <li key={x.id} className="flex items-center gap-2 px-3 py-2 text-[14px]">
              <span className="min-w-0 flex-1 break-words">{say(x)}</span>
              <Button variant="ghost" size="sm" title="Delete filter" onClick={() => del.mutate(x.id)}><Sym name="delete" className="h-4 w-4" /></Button>
            </li>
          ))}
        </ul>
      ) : <p className="text-[13px] text-muted-foreground">No filters yet. A filter acts on new mail as it comes in.</p>}
      <div className="space-y-3 rounded-xl border p-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="From has"><Input value={f.from_has} onChange={(v) => setF({ ...f, from_has: v })} placeholder="name or address" /></Field>
          <Field label="Subject has"><Input value={f.subject_has} onChange={(v) => setF({ ...f, subject_has: v })} /></Field>
        </div>
        {labels.length > 0 && (
          <Field label="Add label">
            <Select value={f.label_id ?? ''} onChange={(v) => setF({ ...f, label_id: v || null })} options={[{ value: '', label: 'No label' }, ...labels.map((l) => ({ value: l.id, label: l.name }))]} />
          </Field>
        )}
        <div className="flex flex-wrap gap-4">
          <Checkbox label="Archive" checked={f.archive} onChange={(v) => setF({ ...f, archive: v })} />
          <Checkbox label="Star" checked={f.star} onChange={(v) => setF({ ...f, star: v })} />
          <Checkbox label="Mark important" checked={f.important} onChange={(v) => setF({ ...f, important: v })} />
        </div>
        <FormNotice error={add.error ?? del.error} />
        <div className="flex justify-end"><Button pending={add.isPending} disabled={!f.from_has.trim() && !f.subject_has.trim()} onClick={() => add.mutate()}>Add filter</Button></div>
      </div>
    </div>
  )
}

function Labels({ labels }: { labels: MailLabel[] }) {
  const qc = useQueryClient()
  const del = useMutation({ mutationFn: (id: string) => api.call('DELETE /comms/mail/labels/{id}', { params: { id } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['mail'] }) })
  if (!labels.length) return <p className="text-[13px] text-muted-foreground">No labels yet. Add one with + beside Labels on the left.</p>
  return (
    <ul className="divide-y rounded-xl border">
      {labels.map((l, i) => (
        <li key={l.id} className="flex items-center gap-3 px-3 py-2 text-[14px]">
          <span className={cn('h-2.5 w-2.5 rounded-full', DOTS[i % DOTS.length])} />
          <span className="min-w-0 flex-1 truncate">{l.name}</span>
          <span className="text-[12.5px] text-muted-foreground">{l.count}</span>
          <ConfirmButton tone="danger" confirmLabel="Delete label" question={`The label ${l.name} comes off every message. The messages stay.`} onConfirm={() => del.mutate(l.id)}>Delete</ConfirmButton>
        </li>
      ))}
    </ul>
  )
}

function Blocked() {
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['mail', 'blocked'], queryFn: () => api.call('GET /comms/mail/blocked') })
  const un = useMutation({ mutationFn: (address: string) => api.call('POST /comms/mail/blocked', { body: { address, blocked: false } }), onSuccess: () => qc.invalidateQueries({ queryKey: ['mail', 'blocked'] }) })
  if (list.isError) return <ErrorState error={list.error} />
  if (!list.data) return <Loading shape="inline" />
  if (!list.data.items.length) return <p className="text-[13px] text-muted-foreground">Nobody is blocked. Mail from a blocked sender goes to Spam.</p>
  return (
    <ul className="divide-y rounded-xl border">
      {list.data.items.map((a) => (
        <li key={a} className="flex items-center gap-3 px-3 py-2 text-[14px]">
          <span className="min-w-0 flex-1 truncate">{a}</span>
          <Button variant="secondary" size="sm" onClick={() => un.mutate(a)}>Unblock</Button>
        </li>
      ))}
    </ul>
  )
}

function toBase64(f: File): Promise<string> {
  return new Promise((ok, fail) => {
    const r = new FileReader()
    r.onload = () => ok(String(r.result).split(',')[1] ?? '')
    r.onerror = () => fail(new Error(`${f.name} could not be read`))
    r.readAsDataURL(f)
  })
}

/* Reload: a connected mailbox first copies new mail from the school's mail
   server, then the lists and the open message are read again. */
function ReloadMail() {
  const qc = useQueryClient()
  const reload = useMutation({
    mutationFn: async () => {
      const c = qc.getQueryData<MailConnection>(['mail', 'connection'])
      if (c?.connected && c.import.state !== 'queued' && c.import.state !== 'running') {
        qc.setQueryData(['mail', 'connection'], await api.call('POST /comms/mail/connection/import'))
      }
      await qc.invalidateQueries({ queryKey: ['mail'] })
    },
  })
  return (
    <Button variant="ghost" size="sm" title="Reload mail" onClick={() => reload.mutate()} disabled={reload.isPending}>
      <Sym name="refresh" className={cn(reload.isPending && 'animate-spin motion-reduce:animate-none')} />
    </Button>
  )
}
