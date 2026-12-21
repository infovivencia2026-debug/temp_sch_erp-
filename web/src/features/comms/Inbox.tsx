import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import type {
  MailConnection, MailDraft, MailFilter, MailLabel, MailMessage, MailPage, MailPerson, MailSettings, MailSigCard, MailSignature, MailSummary, MailView, MailBulkAction,
} from '@shared/api/feature_inbox'
import { cardHtml } from './mailSigCard'
import { SwipeRow } from '@/components/SwipeRow'
import {
  Badge, Button, Checkbox, ConfirmButton, Dialog, EmptyState, ErrorState, Field, FormNotice, Input, Loading, Select, Switch, Textarea, tabClass,
} from '@/components/ui'
import { PickerMenu } from '@/components/PickerMenu'
import { useToast } from '@/components/Toast'
import { cn, formatDate, formatDateTime } from '@/lib/utils'
import { useSearchParams } from 'react-router-dom'
import { useBackToErp } from '@/lib/back-to-erp'
import { useSession } from '@/lib/session'
import { usePhone } from '@/lib/viewport'
import { useOverlayHistory } from '@/lib/overlay-history'
import '@fontsource/roboto/400.css'
import '@fontsource/roboto/500.css'
import '@fontsource/roboto/700.css'
import './mail.css'
import { createPortal } from 'react-dom'

/* Mail's own look (owner, 2026-12-09): Gmail's type and icons, in Mail only.
   Material Symbols Outlined (Apache 2.0) and Roboto, bundled. */
/* Older mail stored CSS from a text part as its snippet; hide it in the list. */
const cleanSnippet = (s: string | null | undefined) => (s ?? '').replace(/[^\s{}][^{}\n]*\{[^{}]*\}/g, ' ').replace(/[^\s{}][^{}\n]*\{[^}]*$/, '').replace(/\s+/g, ' ').trim()

function Sym({ name, fill = false, className }: { name: string; fill?: boolean; className?: string }) {
  return <span aria-hidden className={cn('gm-sym', className)} style={{ fontVariationSettings: `'FILL' ${fill ? 1 : 0}` }}>{name}</span>
}

/* A member of staff's own school email (worker/src/routes/comms/inbox.ts),
   laid out as a mail app that takes the whole screen: the ERP's side bar,
   top bar and dock step aside, and "Back to ERP" brings them back. Only the
   signed-in person's mailbox is ever fetched. HTML mail is shown in a frame
   sandboxed without scripts; pictures (logos, photos) are shown. */

type View = MailView | `label:${string}`
const FOLDERS: { key: MailView; label: string; icon: string }[] = [
  { key: 'inbox', label: 'Inbox', icon: 'inbox' },
  { key: 'sent', label: 'Sent', icon: 'send' },
  { key: 'starred', label: 'Starred', icon: 'star' },
  { key: 'important', label: 'Important', icon: 'label_important' },
  { key: 'snoozed', label: 'Snoozed', icon: 'schedule' },
  { key: 'scheduled', label: 'Scheduled', icon: 'schedule_send' },
  { key: 'drafts', label: 'Drafts', icon: 'draft' },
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
  id?: string; to: string; cc: string; bcc?: string; subject: string; html: string
  reply_to_id?: string; forward_of?: string; forward_files?: number
}

/* The sender's HTML, made inert: no scripts (sandbox), no reach into the app,
   only pictures load from outside (CSP), links open in a new tab. Pictures
   sent inside the mail (cid:) point at its attachment of the same name. */
function inertHtml(html: string, id?: string, files: MailMessage['attachments'] = []): string {
  if (id && files.length) {
    const byName = new Map(files.map((a) => [a.filename.toLowerCase(), a.id]))
    html = html.replace(/(["'])cid:([^"']+)["']/gi, (all, q: string, cid: string) => {
      const k = decodeURIComponent(cid).toLowerCase()
      const aid = byName.get(k) ?? byName.get(k.split('@')[0]) ?? (files.filter((a) => isImage(a.content_type)).length === 1 ? files.find((a) => isImage(a.content_type))!.id : undefined)
      return aid ? q + attUrl(id, aid, true) + q : all
    })
  }
  // http:// pictures: browsers upgrade them to https on their own, the Android app's WebView blocks them.
  html = html.replace(/(\bsrc\s*=\s*["']?)http:\/\//gi, '$1https://')
  // A picture the mail pointed at but did not keep (mail stored before pictures were saved).
  html = html.replace(/<img\b[^>]*\bsrc\s*=\s*(["'])cid:[^"']*\1[^>]*>/gi,
    '<span style="display:inline-block;padding:6px 10px;border:1px dashed #c4c7c5;border-radius:6px;color:#5f6368;font-size:12px">Picture not saved</span>')
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: https: 'self'; style-src 'unsafe-inline'"><base target="_blank"><style>body{margin:0;padding:0;display:flow-root;font:14px/20px Roboto,Arial,sans-serif;color:#1f1f1f;word-wrap:break-word}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`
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
  const [view, setView] = useState<View>('inbox')
  const [q, setQ] = useState('')
  const dq = useDeferredValue(q.trim())
  const [params, setParams] = useSearchParams()
  /* The open mail lives in state, not the URL: a ?m= deep link (from a
     notification) opens it once, then the param is dropped. Back steps are
     the overlay-history entries below, one per layer. */
  const [openId, setOpenIdS] = useState<string | null>(() => params.get('m'))
  const setOpenId = useCallback((id: string | null) => setOpenIdS(id), [])
  useEffect(() => {
    if (params.get('m')) setParams((p) => { const n = new URLSearchParams(p); n.delete('m'); return n }, { replace: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState<Draft | null>(null)
  /* The address shown: the one used last on this device, so the list can load
     at once without waiting for the box; else where the newest mail came in. */
  const boxKey = `erp.mail.box:${session.user?.id ?? ''}`
  const [addr, setAddrS] = useState(() => { try { return localStorage.getItem(boxKey) ?? '' } catch { return '' } })
  const remembered = useRef(addr !== '')
  const setAddr = useCallback((v: string) => { setAddrS(v); remembered.current = true; try { localStorage.setItem(boxKey, v) } catch { /* private mode */ } }, [boxKey])
  // Which page of 50 the list shows; a new folder, address or search starts again at the newest.
  const [pageAt, setPageAt] = useState(0)
  useEffect(() => { setPageAt(0) }, [view, addr, dq])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [drawer, setDrawer] = useState(false)
  const [settings, setSettings] = useState(false)
  const [sigOpen, setSigOpen] = useState(false)
  const [newLabel, setNewLabel] = useState(false)
  const [original, setOriginal] = useState<string | null>(null)

  /* Android back, one step at a time: open mail → list, drawer → closed,
     another folder → Inbox, then out to the ERP. The hooks stack, so only
     the top layer answers a Back. */
  useOverlayHistory(view !== 'inbox', () => setView('inbox'))
  const closeReader = useOverlayHistory(!!openId, () => setOpenIdS(null))
  const closeDrawer = useOverlayHistory(drawer, () => setDrawer(false))
  /* A drawer item shuts the drawer first and acts once its Back has landed,
     so the drawer's history step is not confused with the next layer's. */
  const fromDrawer = (fn: () => void) => {
    if (!drawer) return fn()
    if (window.history.state?.erpOverlay) {
      window.addEventListener('popstate', () => window.setTimeout(fn, 0), { once: true })
      closeDrawer()
    } else { setDrawer(false); fn() }
  }

  /* Mail takes the screen: the page behind does not scroll, and Back to ERP
     returns to the screen before Mail (the history entry before this one),
     or the home screen when Mail was opened directly. */
  useEffect(() => {
    document.body.setAttribute('data-scroll-lock', '')
    document.documentElement.setAttribute('data-mail-focus', '')
    return () => { document.body.removeAttribute('data-scroll-lock'); document.documentElement.removeAttribute('data-mail-focus') }
  }, [])
  /* Always a push to the Communication hub: in the app WebView the history
     before Mail is not reliable (idx 0), and a relative step left the app. */
  const backToErp = useBackToErp()

  const box = useQuery({ queryKey: ['mail', 'box'], queryFn: () => api.call('GET /comms/mail/box') })
  const labels = useQuery({ queryKey: ['mail', 'labels'], queryFn: () => api.call('GET /comms/mail/labels'), enabled: !!box.data?.address })
  const settingsQ = useQuery({ queryKey: ['mail', 'settings'], queryFn: () => api.call('GET /comms/mail/settings'), enabled: !!box.data?.address })
  const sigsQ = useQuery({ queryKey: ['mail', 'signatures'], queryFn: () => api.call('GET /comms/mail/signatures'), enabled: !!box.data?.address })
  const labelList = labels.data?.items ?? []
  const isLabel = view.startsWith('label:')
  const threaded = isLabel || THREADED.includes(view)
  const boxParam = addr || (box.data?.aliases?.length ? box.data.address ?? undefined : undefined)
  const query = {
    folder: isLabel ? undefined : (view as MailView), label: isLabel ? view.slice(6) : undefined,
    box: boxParam, q: dq || undefined, threads: threaded || undefined, limit: 50, offset: pageAt || undefined,
  }
  const page = useQuery({ queryKey: ['mail', 'list', query], queryFn: () => api.call('GET /comms/mail', { query }), enabled: !!box.data?.address || (remembered.current && !!addr) })
  const msg = useQuery({
    queryKey: ['mail', 'message', openId],
    queryFn: async () => {
      const m = await api.call('GET /comms/mail/{id}', { params: { id: openId! } })
      qc.invalidateQueries({ queryKey: ['mail', 'box'] }); qc.invalidateQueries({ queryKey: ['mail', 'list'] })
      return m
    },
    enabled: !!openId,
    // Never the last mail while the next one loads: the app keeps previous data by
    // default, which flashed the old mail and switched the address back and forth.
    placeholderData: undefined,
  })
  const items = page.data?.items ?? []
  useEffect(() => {
    const b = box.data
    if (!b?.address || remembered.current) return
    remembered.current = true
    if (b.latest && b.latest !== b.address.toLowerCase()) setAddrS(b.latest)
  }, [box.data])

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
    if (action === 'star' || action === 'unstar') {
      qc.setQueriesData<MailPage>({ queryKey: ['mail', 'list'] }, (old) => old && { ...old, items: old.items.map((m) => (ids.includes(m.id) ? { ...m, starred: action === 'star' } : m)) })
    }
    if (action === 'read' || action === 'unread') {
      qc.setQueriesData<MailPage>({ queryKey: ['mail', 'list'] }, (old) => old && { ...old, items: old.items.map((m) => (ids.includes(m.id) ? { ...m, read: action === 'read' } : m)) })
      if (action === 'unread' && openId && ids.includes(openId)) setOpenId(null)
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

  const card = settingsQ.data?.card ?? null
  const sig = settingsQ.data?.signature?.trim() || settingsQ.data?.signature_default?.trim()
  const withSig = (body: string) => (sig ? `${body}<br><div data-sig>${sigBlock(sig, session, card)}</div>` : settingsQ.isPending ? `${body}<br><div data-sig-wait></div>` : body)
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
    if (s.folder !== 'drafts' && s.folder !== 'scheduled') {
      if (!s.read) qc.setQueriesData<MailPage>({ queryKey: ['mail', 'list'] }, (old) => old && { ...old, items: old.items.map((x) => (x.id === s.id ? { ...x, read: true } : x)) })
      setOpenId(s.id); return
    }
    try {
      if (s.folder === 'scheduled') await api.call('POST /comms/mail/{id}/unschedule', { params: { id: s.id } })
      const m = await api.call('GET /comms/mail/{id}', { params: { id: s.id } })
      const d = m.draft
      setDraft({
        id: m.id, to: (d?.to ?? m.to.map((p) => p.address)).join(', '), cc: (d?.cc ?? []).join(', '), bcc: (d?.bcc ?? []).join(', '), subject: d?.subject ?? m.subject,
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
    /* An open menu owns Esc and the arrow keys: Esc closes the menu, not the mail. */
    if (e.defaultPrevented || document.querySelector('[aria-expanded="true"]')) return
    const m = msg.data
    const i = items.findIndex((x) => x.id === openId)
    const go = (k: number) => { const n = items[Math.min(items.length - 1, Math.max(0, i + k))]; if (n) void open(n) }
    const act: Record<string, () => void> = {
      c: () => canSend && compose(),
      r: () => m && canSend && reply(m, false),
      a: () => m && canSend && reply(m, true),
      f: () => m && canSend && forward(m),
      e: () => m && m.folder !== 'sent' && void bulk([m.id], 'archive'),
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

  const here = addr || b?.address || ''
  const addressSwitch = b?.address && (
    (b.aliases?.length ?? 0) > 0 ? (
      <PickerMenu<string> ariaLabel="Show mail for" value={here}
        options={[b.address, ...(b.aliases ?? [])].map((a) => { const n = b.unread_by?.[a.toLowerCase()] ?? 0; return { value: a, label: n ? `${a} (${n})` : a } })}
        onChange={(v) => fromDrawer(() => { setAddr(v === b.address ? '' : v); setOpenId(null) })}>
        <span className="gm-account" title={here}>
          <span className="gm-avatar">{initials(here.split('@')[0] ?? '')}</span>
          <span className="truncate">{here}</span>
          <Sym name="arrow_drop_down" />
        </span>
      </PickerMenu>
    ) : (
      <span className="gm-account" title={me}><span className="gm-avatar">{initials(me)}</span><span className="truncate">{b.address}</span></span>
    )
  )

  const rail = (
    <nav aria-label="Mail folders" className="gm-sidebar">
      <button type="button" className="gm-back" onClick={backToErp}><Sym name="arrow_back" /><span>Back to ERP</span></button>
      {phone && addressSwitch}
      <button type="button" className="gm-compose" onClick={() => fromDrawer(() => compose())} disabled={!canSend}><Sym name="edit" className="gm-compose-icon" /><span>Compose</span></button>
      <div className="gm-nav">
        {FOLDERS.map((f) => {
          const on = view === f.key
          return (
            <button key={f.key} type="button" aria-current={on ? 'page' : undefined} className={cn('gm-nav-item', on && 'active')}
              onClick={() => fromDrawer(() => { setView(f.key); setOpenId(null) })}>
              <Sym name={f.icon} fill={on} />
              <span className="name">{f.label}</span>
              {f.key === 'inbox' && unreadHere > 0 && <span className="gm-nav-count">{unreadHere}</span>}
            </button>
          )
        })}
        <button type="button" className="gm-nav-item" onClick={() => fromDrawer(() => setSigOpen(true))}>
          <Sym name="signature" />
          <span className="name">Signature</span>
        </button>
      </div>
      <div className="gm-labels-head">
        <span>LABELS</span>
        <button type="button" className="gm-icon-btn small" data-tip="New label" aria-label="New label" onClick={() => setNewLabel(true)}><Sym name="add" /></button>
      </div>
      <div className="gm-nav">
        {labelList.map((l, i) => {
          const on = view === `label:${l.id}`
          return (
            <div key={l.id} className="gm-label-row">
              <button type="button" aria-current={on ? 'page' : undefined} className={cn('gm-nav-item', on && 'active')}
                onClick={() => fromDrawer(() => { setView(`label:${l.id}`); setOpenId(null) })}>
                <span className={cn('gm-dot', DOTS[i % DOTS.length])} />
                <span className="name">{l.name}</span>
                {l.count > 0 && <span className="gm-nav-count">{l.count}</span>}
              </button>
              <ConfirmButton variant="ghost" tone="danger" label={`Delete label ${l.name}`} confirmLabel="Delete label" question={`The label ${l.name} comes off every message. The messages stay.`}
                onConfirm={async () => { await api.call('DELETE /comms/mail/labels/{id}', { params: { id: l.id } }); if (on) setView('inbox'); qc.invalidateQueries({ queryKey: ['mail'] }) }}>
                <Sym name="delete" />
              </ConfirmButton>
            </div>
          )
        })}
      </div>
      {!labelList.length && <p className="gm-labels-empty">No labels yet.</p>}
      {phone && <button type="button" className="gm-nav-item" onClick={() => fromDrawer(() => setSettings(true))}><Sym name="settings" /><span className="name">Mail settings</span></button>}
    </nav>
  )

  const allPicked = items.length > 0 && items.every((m) => picked.has(m.id))
  const ids = [...picked]
  const tool = (title: string, name: string, onClick: () => void, disabled = false) => (
    <button type="button" className="gm-icon-btn" data-tip={title} aria-label={title} onClick={onClick} disabled={disabled}><Sym name={name} /></button>
  )
  const toolbar = (
    <div className="gm-toolbar">
      {!phone && <label className="gm-tbtn" data-tip="Select every message on this page"><input type="checkbox" className="gm-check" checked={allPicked} onChange={(e) => setPicked(e.target.checked ? new Set(items.map((m) => m.id)) : new Set())} />Select all</label>}
      {ids.length ? (
        <>
          {view === 'trash' || view === 'spam' ? tool('Move to Inbox', 'undo', () => void bulk(ids, view === 'spam' ? 'not_spam' : 'restore')) : (
            <>
              {tool(view === 'archive' ? 'Move to Inbox' : 'Archive', view === 'archive' ? 'move_to_inbox' : 'archive', () => void bulk(ids, view === 'archive' ? 'inbox' : 'archive'))}
              {tool('Report spam', 'report', () => void bulk(ids, 'spam'))}
              {tool('Delete', 'delete', () => void bulk(ids, 'trash'))}
            </>
          )}
          <span className="gm-sep" />
          {tool('Mark read', 'drafts', () => void bulk(ids, 'read'))}
          {tool('Mark unread', 'mark_email_unread', () => void bulk(ids, 'unread'))}
          {tool('Mark important', 'label_important', () => void bulk(ids, 'important'))}
          <span className="meta">{ids.length} selected</span>
        </>
      ) : (
        <>
          <ReloadMail label={!phone} />
          {phone ? tool('Mark all as read', 'done_all', () => readAll.mutate(), readAll.isPending) : (
            <button type="button" className="gm-tbtn" data-tip="Mark every message here as read" onClick={() => readAll.mutate()} disabled={readAll.isPending}><Sym name="done_all" />Mark all as read</button>
          )}
          <span className="meta">{page.data ? (page.data.total ? `${pageAt + 1}–${pageAt + page.data.items.length} of ${page.data.total}` : `0 in ${viewName}`) : ''}</span>
          {!!page.data?.total && page.data.total > 50 && (
            <span className="flex items-center">
              <button type="button" className="gm-icon-btn" data-tip="Newer" aria-label="Newer" disabled={pageAt === 0} onClick={() => setPageAt(Math.max(0, pageAt - 50))}><Sym name="chevron_left" /></button>
              <button type="button" className="gm-icon-btn" data-tip="Older" aria-label="Older" disabled={pageAt + 50 >= page.data.total} onClick={() => setPageAt(pageAt + 50)}><Sym name="chevron_right" /></button>
            </span>
          )}
        </>
      )}
    </div>
  )

  const listPane = (
    <>
      {toolbar}
      <MailList page={page.data} error={page.error} loading={page.isLoading} openId={openId} view={view} labels={labelList} phone={phone}
        picked={picked} onPick={(id, v) => setPicked((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n })}
        onOpen={(s) => void open(s)} onStar={(s) => void bulk([s.id], s.starred ? 'unstar' : 'star', false)}
        onAct={(s, a) => void bulk([s.id], a)} />
    </>
  )

  const m = msg.data
  const readerPane = (
    <div className="gm-reader">
      {msg.isError || !m ? (
        <>
          <div className="gm-reader-bar">{tool('Back to the list', 'arrow_back', closeReader)}</div>
          <div className="p-4">{msg.isError ? <ErrorState error={msg.error} /> : <Loading shape="cards" />}</div>
        </>
      ) : (
        <Reader key={m.id} m={m} canSend={canSend} labels={labelList} onBack={closeReader}
          onReply={(all) => reply(m, all)} onForward={() => forward(m)}
          onBulk={(a) => void bulk([m.id], a)}
          onPatch={(body, done, undo) => void patch(m.id, body, done, undo)}
          onOriginal={async () => { try { setOriginal((await api.call('GET /comms/mail/{id}/original', { params: { id: m.id } })).headers) } catch (e) { toast.error(`Couldn't read the original. ${e instanceof Error ? e.message : ''}`) } }}
          onDeleted={() => { setOpenId(null); qc.invalidateQueries({ queryKey: ['mail'] }) }}
        />
      )}
    </div>
  )

  /* A message opens across the whole panel, list hidden, Back returns
     (owner: like Gmail, no split screen). */
  let body: ReactNode
  if (box.isError) body = <div className="p-6"><ErrorState error={box.error} /></div>
  else if (!b) body = openId ? readerPane : listPane // the list skeleton, or a remembered box loading already
  else if (!b.address) body = <div className="p-6"><EmptyState title="You have no school email address yet." body="The office gives one on Communication > Mail addresses." /></div>
  else body = openId ? readerPane : listPane

  /* Drawn on the body, not inside the page: the page's entrance animation
     uses a transform, which would pin a fixed layer to the page instead of
     the screen. */
  return createPortal(
    <div className="gm fixed inset-0 z-[65] flex flex-col">
      <header className="gm-topbar">
        <div className="gm-topbar-left">
          {phone
            ? <button type="button" className="gm-icon-btn" data-tip="Folders" aria-label="Folders" onClick={() => setDrawer(true)}><Sym name="menu" /></button>
            : <span className="gm-brand ps-2"><Sym name="mail" className="gm-brand-icon" />Mail</span>}
        </div>
        <div className="gm-search-wrap" id="mail-search">
          <label className="gm-search">
            <span className="gm-icon-btn small"><Sym name="search" /></span>
            <input type="search" value={q} onChange={(e) => { setQ(e.target.value); if (openId) setOpenId(null) }} aria-label="Search mail"
              placeholder="Search mail" />
            {q && <button type="button" className="gm-icon-btn small" data-tip="Clear search" aria-label="Clear search" onClick={() => setQ('')}><Sym name="close" /></button>}
          </label>
        </div>
        <div className="gm-topbar-right">
          {!phone && addressSwitch}
          {!phone && tool('Mail settings', 'settings', () => setSettings(true))}
          {phone && <span className="gm-avatar" title={me}>{initials(me) || 'M'}</span>}
        </div>
      </header>
      {b?.address && !canSend && <p className="gm-sub px-6 pb-2 text-[13px]">{b.address} <Badge tone="warning" className="ms-2">Switched off by the office</Badge></p>}
      <div className="gm-workspace">
        {!phone && (b?.address ? rail : <nav className="gm-sidebar"><button type="button" className="gm-back" onClick={backToErp}><Sym name="arrow_back" /><span>Back to ERP</span></button></nav>)}
        <main className="gm-panel">{body}</main>
      </div>
      {phone && !openId && canSend && (
        <button type="button" className="gm-compose fab" onClick={compose}><Sym name="edit" className="gm-compose-icon" /><span>Compose</span></button>
      )}
      {phone && drawer && (
        <div className="gm-drawer">
          <button type="button" aria-label="Close folders" className="scrim" onClick={closeDrawer} />
          <div className="sheet">{rail}</div>
        </div>
      )}
      {draft && <Compose draft={draft} from={here} signature={sig ?? ''} card={card} sigs={(sigsQ.data?.items ?? []).filter((x) => x.text.trim())} onClose={() => setDraft(null)} onReopen={setDraft} />}
      {sigOpen && <Dialog onClose={() => setSigOpen(false)} title="Signature"><SettingsForm part="signature" address={here} /></Dialog>}
      {settings && <MailSettingsDialog labels={labelList} onClose={() => setSettings(false)} />}
      {newLabel && <NewLabel onClose={() => setNewLabel(false)} />}
      {original !== null && (
        <Dialog onClose={() => setOriginal(null)} title="Original message headers" size="lg">
          <pre className="max-h-[60dvh] overflow-auto whitespace-pre-wrap break-all rounded-lg bg-muted p-3 font-mono text-[12px]">{original || 'No headers were kept for this message.'}</pre>
        </Dialog>
      )}
    </div>,
    document.body,
  )
}

function MailList({ page, error, loading, openId, view, labels, phone, picked, onPick, onOpen, onStar, onAct }: {
  page?: MailPage; error: unknown; loading: boolean; openId: string | null; view: View; labels: MailLabel[]; phone: boolean
  picked: Set<string>; onPick: (id: string, v: boolean) => void; onOpen: (m: MailSummary) => void; onStar: (m: MailSummary) => void
  onAct: (m: MailSummary, a: MailBulkAction) => void
}) {
  if (error) return <div className="p-4"><ErrorState error={error} /></div>
  if (loading || !page) return <ul className="gm-list gm-skel" aria-busy="true" aria-label="Loading mail">{Array.from({ length: 12 }, (_, i) => <li key={i} className={cn('gm-row', phone && 'phone')}><span className="bar a" /><span className="bar b" /><span className="bar c" /></li>)}</ul>
  if (!page.items.length) return <p className="gm-empty">No messages here.</p>
  const outgoing = view === 'sent' || view === 'drafts' || view === 'scheduled'
  return (
    <ul className="gm-list">
      {page.items.map((m) => {
        const isDraft = m.folder === 'drafts'
        const toNames = m.to.map(who).join(', ')
        const name = outgoing ? (toNames ? `To: ${toNames}` : isDraft ? 'Draft' : 'To: (no recipients)') : who(m.from)
        /* Gmail: a draft's sender column says Draft in red, with whom it is to after it. */
        const shown = isDraft ? <><span className="draft-tag">Draft</span>{toNames && <span className="gm-sub"> · {toNames}</span>}</> : name
        const read = m.read || outgoing
        const when = m.scheduled_at ? `Sends ${formatDateTime(m.scheduled_at)}` : ago(m.scheduled_at ?? m.received_at)
        const star = (
          <button type="button" className={cn('gm-star', m.starred && 'on')} data-tip={m.starred ? 'Unstar' : 'Star'} aria-label={m.starred ? 'Unstar' : 'Star'} onClick={() => onStar(m)}>
            <Sym name="star" fill={m.starred} />
          </button>
        )
        const chips = m.labels.map((id) => { const l = labels.find((x) => x.id === id); return l && <span key={id} className="gm-chip"><span className={cn('h-1.5 w-1.5 rounded-full', dotOf(labels, id))} />{l.name}</span> })
        if (phone) return (
          <SwipeRow key={m.id} className={cn('gm-row phone', read && 'read')}
            left={view === 'trash' || isDraft || view === 'scheduled' ? undefined : { label: 'Delete', tone: 'danger', icon: <Sym name="delete" />, run: () => onAct(m, 'trash') }}
            right={outgoing || view === 'trash' || view === 'spam' ? undefined : view === 'archive'
              ? { label: 'Move to Inbox', tone: 'primary', icon: <Sym name="move_to_inbox" />, run: () => onAct(m, 'inbox') }
              : { label: 'Archive', tone: 'primary', icon: <Sym name="archive" />, run: () => onAct(m, 'archive') }}>
            <span className="gm-avatar big">{initials(name.replace(/^To: /, ''))}</span>
            <button type="button" className="open" onClick={() => onOpen(m)} aria-current={m.id === openId}>
              <span className="line"><span className="sender truncate">{shown}{m.thread_count > 1 && <span className="n">{m.thread_count}</span>}</span><span className="date">{when}</span></span>
              <span className="subject">{m.subject || '(no subject)'}</span>
              <span className="line"><span className="snippet flex-1 truncate">{cleanSnippet(m.snippet)}</span>{m.has_attachments && <Sym name="attach_file" className="gm-sub" />}</span>
            </button>
            {star}
          </SwipeRow>
        )
        return (
          <li key={m.id} className={cn('gm-row', read && 'read', picked.has(m.id) && 'selected')}>
            <span className="controls">
              <input type="checkbox" className="gm-check" aria-label={`Select ${m.subject || 'message'}`} checked={picked.has(m.id)} onChange={(e) => onPick(m.id, e.target.checked)} />
              {star}
            </span>
            <button type="button" className="open" onClick={() => onOpen(m)} aria-current={m.id === openId}>
              <span className="sender">{shown}{m.thread_count > 1 && <span className="n">{m.thread_count}</span>}</span>
              <span className="content">
                {m.important && <Sym name="label_important" fill className="text-[#f4b400]" />}
                {chips}
                <span className="subject">{m.subject || '(no subject)'}</span>
                {cleanSnippet(m.snippet) && <span className="snippet">- {cleanSnippet(m.snippet)}</span>}
              </span>
              {m.has_attachments && <Sym name="attach_file" className="gm-sub" />}
            </button>
            {!outgoing && view !== 'trash' && view !== 'spam' && (
              <span className="hover-actions">
                <button type="button" className="gm-icon-btn small" data-tip={view === 'archive' ? 'Move to Inbox' : 'Archive'} aria-label="Archive" onClick={() => onAct(m, view === 'archive' ? 'inbox' : 'archive')}><Sym name={view === 'archive' ? 'move_to_inbox' : 'archive'} /></button>
                <button type="button" className="gm-icon-btn small" data-tip="Delete" aria-label="Delete" onClick={() => onAct(m, 'trash')}><Sym name="delete" /></button>
                <button type="button" className="gm-icon-btn small" data-tip={m.read ? 'Mark unread' : 'Mark read'} aria-label={m.read ? 'Mark unread' : 'Mark read'} onClick={() => onAct(m, m.read ? 'unread' : 'read')}><Sym name={m.read ? 'mark_email_unread' : 'drafts'} /></button>
              </span>
            )}
            <span className="date">{when}</span>
          </li>
        )
      })}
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
    const body = f?.contentDocument?.body
    if (!f || !body) return
    const h = `${Math.ceil(body.getBoundingClientRect().height)}px`
    if (f.style.height !== h) f.style.height = h
  }
  /* Sized as soon as the words are in, not when the last picture arrives
     (the load event waits for every image on the sender's server), and
     again each time the content grows, so a late picture is never cut off. */
  useEffect(() => {
    const f = ref.current
    if (!f) return
    const ro = new ResizeObserver(fit)
    ro.observe(f)
    /* The frame swaps its document when another mail opens, so for the
       first seconds every new document is picked up and the height kept
       in step; after that the observer and the pictures' load events do it. */
    let watched: Element | null = null
    const look = () => {
      const d = f.contentDocument
      const root = d && d.URL !== 'about:blank' && d.body ? d.documentElement : null
      if (root && root !== watched) {
        watched = root
        ro.observe(d!.body)
        root.querySelectorAll('img').forEach((i) => i.addEventListener('load', fit))
      }
      fit()
    }
    const tick = setInterval(look, 150)
    const stop = setTimeout(() => clearInterval(tick), 20_000)
    look()
    return () => { ro.disconnect(); clearInterval(tick); clearTimeout(stop) }
  }, [doc])
  return (
    <iframe ref={ref} title="Message" srcDoc={doc} onLoad={fit} scrolling="no"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" referrerPolicy="no-referrer"
      className="block h-[40dvh] w-full overflow-hidden border-0 bg-transparent" />
  )
}

function Body({ text, html, id, files }: { text: string; html: string | null; id?: string; files?: MailMessage['attachments'] }) {
  const doc = useMemo(() => (html ? inertHtml(html, id, files) : ''), [html, id, files])
  return html ? <MailFrame doc={doc} /> : <pre className="whitespace-pre-wrap break-words text-[14px] leading-[20px]" style={{ fontFamily: 'inherit' }}>{text || '(no text)'}</pre>
}

function Files({ id, files }: { id: string; files: MailMessage['attachments'] }) {
  if (!files.length) return null
  const images = files.filter((a) => isImage(a.content_type))
  return (
    <div className="space-y-3 border-t border-[color:var(--gm-line)] pt-4">
      <div className="flex items-center gap-3 text-[13px]">
        <span className="font-medium">{files.length} {files.length === 1 ? 'attachment' : 'attachments'}</span>
        {files.length > 1 && (
          <a className="gm-link" href={`/api/v1/comms/mail/${encodeURIComponent(id)}/attachments.zip`} download>
            <Sym name="download" />Download all
          </a>
        )}
      </div>
      {images.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {images.map((a) => (
            <a key={a.id} href={attUrl(id, a.id, true)} target="_blank" rel="noreferrer" title={a.filename}
              className="gm-thumb">
              <img src={attUrl(id, a.id, true)} alt={a.filename} loading="lazy" />
            </a>
          ))}
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        {files.map((a) => (
          <a key={a.id} download={a.filename} href={attUrl(id, a.id)}
            className="gm-file">
            <Sym name="attach_file" />
            <span className="min-w-0 truncate font-medium">{a.filename}</span>
            <span className="gm-sub shrink-0 text-[12px]">{size(a.size_bytes)}</span>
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
<p><b>From:</b> ${esc(people([m.from]))}<br><b>To:</b> ${esc(people(m.to) || m.delivered_to || "")}${m.cc.length ? `<br><b>Cc:</b> ${esc(people(m.cc))}` : ''}<br><b>Date:</b> ${esc(formatDateTime(m.received_at))}</p><hr>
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
  /* A phone's bar keeps Back, Archive, Delete, Unread, Snooze and More;
     Spam and Important move into More. */
  const phone = usePhone()
  const remove = useMutation({ mutationFn: () => api.call('DELETE /comms/mail/{id}', { params: { id: m.id } }), onSuccess: onDeleted })
  const many = m.to.length + m.cc.length > 1
  const out = m.folder !== 'trash' && m.folder !== 'spam' && canSend
  const earlier = m.thread.filter((t) => t.id !== m.id)
  const icon = (title: string, name: string, onClick: () => void, on = false) => (
    <button type="button" data-tip={title} aria-label={title} onClick={onClick} className={cn('gm-icon-btn', on && 'on')}>
      <Sym name={name} fill={on} />
    </button>
  )
  return (
    <article>
      <div className="gm-reader-bar">
        {icon('Back to the list', 'arrow_back', onBack)}
        <span className="gm-sep" />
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
            {m.folder === 'archive' ? icon('Move to Inbox', 'move_to_inbox', () => onBulk('inbox')) : m.folder !== 'sent' && icon('Archive (e)', 'archive', () => onBulk('archive'))}
            {m.folder !== 'sent' && !phone && icon('Report spam', 'report', () => onBulk('spam'))}
            {icon('Delete (#)', 'delete', () => onBulk('trash'))}
            <span className="gm-sep" />
            {icon('Mark unread', 'mark_email_unread', () => onBulk('unread'))}
            <PickerMenu<string> ariaLabel="Snooze until" value="" options={LATER()} onChange={(v) => onPatch({ snoozed_until: v }, `Snoozed until ${formatDateTime(v)}`, () => onPatch({ snoozed_until: null }))}>
              <span data-tip="Snooze" className="gm-icon-btn"><Sym name="schedule" /></span>
            </PickerMenu>
            <span className="gm-sep" />
            {!phone && icon(m.important ? 'Not important' : 'Mark important', 'label_important', () => onPatch({ important: !m.important }, m.important ? 'Marked not important' : 'Marked important'), m.important)}
            {labels.length > 0 && (
              <PickerMenu<string> ariaLabel="Label" value=""
                options={labels.map((l) => ({ value: l.id, label: <span className="flex items-center gap-2"><Sym name={m.labels.includes(l.id) ? 'check_box' : 'check_box_outline_blank'} />{l.name}</span> }))}
                onChange={(id) => onPatch({ label_ids: m.labels.includes(id) ? m.labels.filter((x) => x !== id) : [...m.labels, id] }, m.labels.includes(id) ? 'Label removed' : 'Label added')}>
                <span data-tip="Label" className="gm-icon-btn"><Sym name="label" /></span>
              </PickerMenu>
            )}
          </>
        )}
        <PickerMenu<string> ariaLabel="More" value=""
          options={[
            ...(phone && m.folder !== 'trash' && m.folder !== 'spam' ? [
              ...(m.folder !== 'sent' ? [{ value: 'spam', label: <span className="flex items-center gap-3"><Sym name="report" />Report spam</span> }] : []),
              { value: 'important', label: <span className="flex items-center gap-3"><Sym name="label_important" />{m.important ? 'Not important' : 'Mark important'}</span> },
            ] : []),
            ...(m.folder !== 'trash' && m.folder !== 'spam' ? [
              { value: 'star', label: <span className="flex items-center gap-3"><Sym name="star" />{m.starred ? 'Remove star' : 'Add star'}</span> },
              { value: 'mute', label: <span className="flex items-center gap-3"><Sym name="volume_off" />{m.muted ? 'Unmute' : 'Mute'}</span> },
            ] : []),
            ...(m.folder !== 'sent' ? [{ value: 'block', label: <span className="flex items-center gap-3"><Sym name="block" />Block {m.from.address}</span> }] : []),
            { value: 'print', label: <span className="flex items-center gap-3"><Sym name="print" />Print</span> },
            { value: 'original', label: <span className="flex items-center gap-3"><Sym name="code" />Show original</span> },
          ]}
          onChange={(v) => {
            if (v === 'spam') onBulk('spam')
            else if (v === 'important') onPatch({ important: !m.important }, m.important ? 'Marked not important' : 'Marked important')
            else if (v === 'star') onPatch({ starred: !m.starred })
            else if (v === 'mute') onPatch({ muted: !m.muted }, m.muted ? 'Conversation unmuted' : 'Muted: new replies skip the Inbox', () => onPatch({ muted: m.muted }))
            else if (v === 'block') onBulk('spam')
            else if (v === 'print') printMail(m)
            else onOriginal()
          }}>
          <span data-tip="More" className="gm-icon-btn"><Sym name="more_vert" /></span>
        </PickerMenu>
      </div>
      <div className="gm-reader-body">
      <FormNotice error={remove.error} />
      <h1 className="gm-subject">
        {m.subject || '(no subject)'}
        {m.labels.map((id) => { const l = labels.find((x) => x.id === id); return l && <span key={id} className="gm-chip"><span className={cn('h-1.5 w-1.5 rounded-full', dotOf(labels, id))} />{l.name}</span> })}
        {m.muted && <Badge>Muted</Badge>}
      </h1>
      {m.send_error && <p className="mt-2 text-[13px] text-destructive">Not sent: {m.send_error}</p>}

      {earlier.map((t) => (
        <section key={t.id} className="gm-earlier">
          <button type="button" onClick={() => setShown((s) => { const n = new Set(s); if (n.has(t.id)) n.delete(t.id); else n.add(t.id); return n })}>
            <span className="gm-avatar">{initials(who(t.from))}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{who(t.from)}</span>
              {!shown.has(t.id) && <span className="gm-sub block truncate">{t.text.split('\n').find((l) => l.trim() && !l.startsWith('>')) ?? ''}</span>}
            </span>
            <span className="gm-sub shrink-0 text-[12px]">{ago(t.received_at)}</span>
          </button>
          {shown.has(t.id) && <div className="mt-3 space-y-3"><Body text={t.text} html={t.html} id={t.id} files={t.attachments} /><Files id={t.id} files={t.attachments} /></div>}
        </section>
      ))}

      <div className="gm-from mt-4">
        <span className="gm-avatar big">{initials(who(m.from))}</span>
        <div className="who">
          <p className="truncate"><span className="name">{who(m.from)}</span> <span className="addr">&lt;{m.from.address}&gt;</span></p>
          <p className="to break-words">to {people(m.to) || m.delivered_to || 'me'}{m.cc.length > 0 && `, cc ${people(m.cc)}`}</p>
        </div>
        <span className="when">{formatDateTime(m.received_at)}</span>
      </div>
      <div className="mt-5 space-y-5">
        <Body text={m.text} html={m.html} id={m.id} files={m.attachments} />
        <Files id={m.id} files={m.attachments} />
      </div>
      {out && (
        <div className="mt-8 flex flex-wrap gap-3">
          <button type="button" className="gm-pill" onClick={() => onReply(false)}><Sym name="reply" />Reply</button>
          {many && <button type="button" className="gm-pill" onClick={() => onReply(true)}><Sym name="reply_all" />Reply all</button>}
          <button type="button" className="gm-pill" onClick={onForward}><Sym name="forward" />Forward</button>
        </div>
      )}
      </div>
    </article>
  )
}

/* Addresses typed or picked from people this mailbox has written with. */
/* A recipient line like Gmail's: the label, a plain input, suggestions from
   people already written to underneath. */
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,24}$|<[^\s@<>]+@[^\s@<>]+\.[a-z]{2,24}>$/i

function RecipientLine({ label, value, onChange, autoFocus, children }: { label: string; value: string; onChange: (v: string) => void; autoFocus?: boolean; children?: ReactNode }) {
  const segs = value.split(/[,;]/)
  const typing = (segs.pop() ?? '').replace(/^\s+/, '')
  const done = segs.map((x) => x.trim()).filter(Boolean)
  const last = typing.trim()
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
    <div className="gm-cline">
      <label className="gm-cline-label">{label}</label>
      {/* Each finished address is its own chip, as in Gmail (owner, 2026-12-14:
          several addresses ran together and could not be told apart). */}
      <div className="gm-chips">
        {done.map((addr, i) => (
          <span key={i + addr} className={cn('gm-chip', !EMAIL_RE.test(addr) && 'gm-chip-bad')} title={EMAIL_RE.test(addr) ? addr : 'This address looks wrong'}>
            {addr}
            <button type="button" aria-label={`Remove ${addr}`} onClick={() => onChange([...done.filter((_, j) => j !== i), typing].filter(Boolean).join(', ') + (typing ? '' : done.length > 1 ? ', ' : ''))}>×</button>
          </span>
        ))}
        <input className="gm-cline-input" value={typing} autoComplete="off" autoFocus={autoFocus}
          onChange={(e) => onChange([...done, e.target.value].join(', '))}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !typing && done.length) { e.preventDefault(); onChange(done.slice(0, -1).join(', ') + (done.length > 1 ? ', ' : '')) }
            if ((e.key === 'Enter' || e.key === ' ' || e.key === 'Tab') && typing.trim()) { if (e.key !== 'Tab') e.preventDefault(); onChange([...done, typing.trim()].join(', ') + ', ') }
          }}
          onBlur={() => { if (typing.trim()) onChange([...done, typing.trim()].join(', ') + ', ') }}
          aria-label={label} type="text" inputMode="email" spellCheck={false} />
      </div>
      {children}
      {last.length >= 2 && list.length > 0 && (
        <div className="gm-suggest">
          {list.map((p) => (
            <button key={p.address} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(p)}>
              <span className="gm-avatar">{initials(p.name || p.address)}</span>
              <span className="min-w-0 truncate">{p.name ? <><b>{p.name}</b> {p.address}</> : p.address}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const FONTS = [{ value: 'sans-serif', label: 'Sans Serif' }, { value: 'serif', label: 'Serif' }, { value: 'monospace', label: 'Fixed width' }]
const SIZES = [{ value: '1', label: 'Small' }, { value: '3', label: 'Normal' }, { value: '5', label: 'Large' }, { value: '6', label: 'Huge' }]
const COLOURS = [
  { value: '#000000', label: 'Black' }, { value: '#444746', label: 'Dark grey' }, { value: '#d93025', label: 'Red' }, { value: '#e37400', label: 'Orange' },
  { value: '#188038', label: 'Green' }, { value: '#1a73e8', label: 'Blue' }, { value: '#9334e6', label: 'Purple' },
]
const ALIGN = [{ value: 'justifyLeft', label: 'Left' }, { value: 'justifyCenter', label: 'Centre' }, { value: 'justifyRight', label: 'Right' }]
const EMOJI = ['😀', '😊', '🙂', '😉', '😍', '🙏', '👍', '👏', '🎉', '✅', '❤️', '📌', '📎', '📅', '⭐', '🌟', '💡', '📚', '✏️', '🏫']

type WinMode = 'normal' | 'min' | 'full'

function Compose({ draft, from, signature, card, sigs, onClose, onReopen }: { draft: Draft; from: string; signature: string; card: MailSigCard | null; sigs: MailSignature[]; onClose: () => void; onReopen: (d: Draft) => void }) {
  const session = useSession()
  const qc = useQueryClient()
  const toast = useToast()
  const phone = usePhone()
  const [d, setD] = useState(draft)
  const set = (k: 'to' | 'cc' | 'bcc' | 'subject') => (v: string) => setD((x) => ({ ...x, [k]: v }))
  const [showCc, setShowCc] = useState(!!draft.cc)
  const [showBcc, setShowBcc] = useState(!!draft.bcc)
  const [mode, setMode] = useState<WinMode>('normal')
  const [fmtOn, setFmtOn] = useState(false)
  const [linkOpen, setLinkOpen] = useState(false)
  const [linkUrl, setLinkUrl] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const imgRef = useRef<HTMLInputElement>(null)
  const ed = useRef<HTMLDivElement>(null)
  const range = useRef<Range | null>(null)
  const idRef = useRef<string | undefined>(draft.id)
  const dirty = useRef(false)
  const [saved, setSaved] = useState<string | null>(null)
  const tooBig = files.reduce((n, f) => n + f.size, 0) > 15 * 1024 * 1024

  useEffect(() => { if (ed.current) ed.current.innerHTML = draft.html }, [draft.html])

  const bodyText = () => (ed.current?.innerText ?? '').replace(/\s+/g, ' ').trim()
  const sigText = signature ? signature.replace(/\s+/g, ' ').trim() : ''
  const sigShown = () => (ed.current?.querySelector<HTMLElement>('[data-sig]')?.innerText ?? '').replace(/\s+/g, ' ').trim()
  /* Nothing written: no recipient, subject or words beyond the signature. */
  const empty = () => !d.to.trim() && !d.cc.trim() && !(d.bcc ?? '').trim() && !d.subject.trim() && !files.length
    && (!bodyText() || bodyText() === `-- ${sigText}` || bodyText() === sigText || bodyText() === sigShown())

  const snapshot = (): MailDraft => ({
    to: addresses(d.to), cc: addresses(d.cc), bcc: addresses(d.bcc ?? ''), subject: d.subject, text: ed.current?.innerText ?? '', html: ed.current?.innerHTML ?? '',
    reply_to_id: d.reply_to_id ?? null, forward_of: d.forward_of ?? null, from: from || null,
  })
  const save = useCallback(async () => {
    if (!dirty.current) return
    dirty.current = false
    if (empty() && !idRef.current) return
    try {
      const r = await api.call('POST /comms/mail/drafts', { body: { ...snapshot(), id: idRef.current } })
      idRef.current = r.id || undefined
      if (r.id) setSaved(new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))
      qc.invalidateQueries({ queryKey: ['mail', 'list'] })
    } catch { dirty.current = true }
  }, [d, from, files]) // eslint-disable-line react-hooks/exhaustive-deps
  const touch = () => { dirty.current = true }
  useEffect(() => { touch() }, [d.to, d.cc, d.bcc, d.subject])
  useEffect(() => { dirty.current = false }, [])
  useEffect(() => { const t = setInterval(() => void save(), 3000); return () => clearInterval(t) }, [save])

  /* The editor keeps its caret while a toolbar button or menu is used. */
  const keep = () => { const s = window.getSelection(); if (s?.rangeCount && ed.current?.contains(s.anchorNode)) range.current = s.getRangeAt(0).cloneRange() }
  const restore = () => {
    ed.current?.focus()
    const s = window.getSelection()
    if (range.current && s) { s.removeAllRanges(); s.addRange(range.current) }
  }
  const cmd = (name: string, value?: string) => { restore(); document.execCommand(name, false, value); keep(); touch() }
  const insertText = (t: string) => { restore(); document.execCommand('insertText', false, t); keep(); touch() }

  const applyLink = () => {
    const url = linkUrl.trim()
    if (!/^(https?:|mailto:)/i.test(url)) { toast.error('Write a link that starts with https:// or mailto:'); return }
    restore()
    const s = window.getSelection()
    if (s && s.isCollapsed) document.execCommand('insertHTML', false, `<a href="${url.replace(/"/g, '&quot;')}">${url.replace(/</g, '&lt;')}</a>`)
    else document.execCommand('createLink', false, url)
    keep(); touch(); setLinkOpen(false); setLinkUrl('')
  }
  /* Several signatures (school-wide ones by role, plus their own): a choice. */
  const putSig = (text: string) => { restore(); document.execCommand('insertHTML', false, sigBlock(text.trim(), session, card)); keep(); touch() }
  const addSignature = () => {
    const only = sigs.length === 1 ? sigs[0].text : sigs.length ? '' : signature
    if (!only.trim()) { toast.error('No signature yet. Add one in Mail settings > Signature.'); return }
    putSig(only)
  }
  const [sigKey, setSigKey] = useState('')
  /* A new mail opens with the person's own signature already in it (marked data-sig): show that as the pick. */
  useEffect(() => { if (ed.current?.querySelector('[data-sig]')) setSigKey('mine') }, [])
  /* Compose pressed before the settings arrived: the signature takes its kept place when they do. */
  useEffect(() => {
    const slot = signature.trim() ? ed.current?.querySelector('[data-sig-wait]') : null
    if (!slot) return
    slot.removeAttribute('data-sig-wait'); slot.setAttribute('data-sig', '')
    slot.innerHTML = sigBlock(signature.trim(), session, card)
    setSigKey('mine')
  }, [signature, card, session])
  const sigChoices = [...(sigs.length ? sigs.map((x) => ({ value: x.key, label: x.label })) : signature.trim() ? [{ value: 'mine', label: 'My signature' }] : []),
    ...(sigs.length || signature.trim() ? [{ value: '', label: 'None' }] : [])]
  const chooseSig = (key: string) => {
    const box = ed.current
    if (!box) return
    box.querySelectorAll('[data-sig], [data-sig-wait]').forEach((n) => n.remove())
    const text = key === 'mine' && !sigs.length ? signature : sigs.find((y) => y.key === key)?.text ?? ''
    if (text.trim()) {
      const div = document.createElement('div')
      div.setAttribute('data-sig', '')
      div.innerHTML = sigBlock(text.trim(), session, card)
      box.appendChild(div)
    }
    setSigKey(key); touch()
  }
  const pickSig = (key: string) => { const x = sigs.find((y) => y.key === key); if (x) putSig(x.text) }
  const many = sigs.length > 1
  const sigItems = many ? sigs.map((x) => ({ value: 'sig:' + x.key, label: `Signature: ${x.label}` })) : [{ value: 'sig', label: 'Insert signature' }]

  const close = async () => {
    await save()
    if (idRef.current) toast.ok('Saved in Drafts')
    onClose()
  }
  /* Closes at once; the stored draft is removed behind it. */
  const discard = () => {
    const id = idRef.current
    dirty.current = false
    idRef.current = undefined
    onClose()
    toast.ok('Draft discarded')
    if (id) void api.call('DELETE /comms/mail/drafts/{id}', { params: { id } }).catch(() => {}).finally(() => qc.invalidateQueries({ queryKey: ['mail'] }))
  }
  /* Android back closes Compose like the window's own close: kept as a draft. */
  const closeByBack = useOverlayHistory(true, () => void close())

  /* Send waits five seconds with Undo beside it; Undo puts the mail back in
     the editor. Schedule send goes straight to Scheduled. */
  const go = async (sendAt?: string) => {
    const snap = snapshot()
    const atts = await Promise.all(files.map(async (f) => ({ filename: f.name, content_type: f.type || 'application/octet-stream', data: await toBase64(f) })))
    const back: Draft = { ...d, id: idRef.current, html: snap.html ?? '' }
    const body = {
      to: snap.to, cc: snap.cc, bcc: snap.bcc, subject: snap.subject, text: snap.text, html: snap.html ?? undefined, reply_to_id: d.reply_to_id, forward_of: d.forward_of,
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
  const title = d.forward_of ? 'Forward' : d.reply_to_id ? 'Reply' : d.subject.trim() || 'New Message'

  const fbtn = (tip: string, icon: string, run: () => void, on = false) => (
    <button type="button" className={cn('gm-fbtn', on && 'on')} data-tip={tip} aria-label={tip} onMouseDown={(e) => e.preventDefault()} onClick={run}><Sym name={icon} /></button>
  )
  const fmenu = <T extends string>(tip: string, icon: string, options: { value: T; label: string }[], run: (v: T) => void) => (
    <PickerMenu<T> ariaLabel={tip} value={'' as T} options={options} onChange={(v) => run(v)}>
      <span className="gm-fbtn wide" data-tip={tip} onMouseDown={keep}><Sym name={icon} /><Sym name="arrow_drop_down" className="caret" /></span>
    </PickerMenu>
  )

  const formatRow = (
    <div className="gm-fmt" role="toolbar" aria-label="Formatting options">
      {fbtn('Undo', 'undo', () => cmd('undo'))}
      {fbtn('Redo', 'redo', () => cmd('redo'))}
      <span className="sep" />
      {fmenu('Font', 'match_case', FONTS, (v) => cmd('fontName', v))}
      <span className="sep" />
      {fmenu('Size', 'format_size', SIZES, (v) => cmd('fontSize', v))}
      <span className="sep" />
      {fbtn('Bold', 'format_bold', () => cmd('bold'))}
      {fbtn('Italic', 'format_italic', () => cmd('italic'))}
      {fbtn('Underline', 'format_underlined', () => cmd('underline'))}
      {fmenu('Text colour', 'format_color_text', COLOURS, (v) => cmd('foreColor', v))}
      <span className="sep" />
      {fmenu('Align', 'format_align_left', ALIGN, (v) => cmd(v))}
      {fbtn('Numbered list', 'format_list_numbered', () => cmd('insertOrderedList'))}
      {fbtn('Bulleted list', 'format_list_bulleted', () => cmd('insertUnorderedList'))}
      {fbtn('Indent less', 'format_indent_decrease', () => cmd('outdent'))}
      {fbtn('Indent more', 'format_indent_increase', () => cmd('indent'))}
      {fbtn('Quote', 'format_quote', () => cmd('formatBlock', 'blockquote'))}
      <span className="sep" />
      {fbtn('Remove formatting', 'format_clear', () => cmd('removeFormat'))}
    </div>
  )

  const fields = (
    <>
      {phone && <div className="gm-cline"><span className="gm-cline-label">From</span><span className="gm-cline-input truncate">{from}</span></div>}
      <RecipientLine label="To" value={d.to} onChange={set('to')} autoFocus={!draft.to}>
        {(!showCc || !showBcc) && (
          <span className="gm-cline-links">
            {!showCc && <button type="button" onClick={() => setShowCc(true)}>Cc</button>}
            {!showBcc && <button type="button" onClick={() => setShowBcc(true)}>Bcc</button>}
          </span>
        )}
      </RecipientLine>
      {showCc && <RecipientLine label="Cc" value={d.cc} onChange={set('cc')} />}
      {showBcc && <RecipientLine label="Bcc" value={d.bcc ?? ''} onChange={set('bcc')} />}
      <div className="gm-cline">
        <input className="gm-cline-input" value={d.subject} onChange={(e) => set('subject')(e.target.value)} placeholder="Subject" aria-label="Subject" />
      </div>
      {/* Signature as a visible choice (owner, 2026-12-14): picking one puts it at
          the end of the message, replacing the one picked before. */}
      {sigChoices.length > 0 && (
        <div className="gm-cline">
          <span className="gm-cline-label">Signature</span>
          <PickerMenu<string> ariaLabel="Signature" value={sigKey} options={sigChoices} onChange={chooseSig}>
            <span className="gm-cline-input inline-flex items-center gap-1 cursor-pointer">{sigChoices.find((o) => o.value === sigKey)?.label ?? 'None'}<Sym name="arrow_drop_down" /></span>
          </PickerMenu>
        </div>
      )}
    </>
  )

  const extras = (
    <>
      {!!d.forward_files && <p className="gm-cnote">{d.forward_files} {d.forward_files === 1 ? 'attachment' : 'attachments'} from the original mail go along.</p>}
      {files.length > 0 && (
        <ul className="gm-cfiles">
          {files.map((f, i) => (
            <li key={i}>
              <Sym name={f.type.startsWith('image/') ? 'image' : 'draft'} />
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              <span className="gm-sub shrink-0">{size(f.size)}</span>
              <button type="button" className="gm-icon-btn small" aria-label={`Remove ${f.name}`} data-tip="Remove" onClick={() => setFiles((xs) => xs.filter((_, j) => j !== i))}><Sym name="close" /></button>
            </li>
          ))}
        </ul>
      )}
      {tooBig && <p className="gm-cnote err">Attachments are over 15 MB together. Remove some to send.</p>}
      {files.length > 10 && <p className="gm-cnote err">At most 10 attachments in one message.</p>}
    </>
  )

  const editor = (
    <div ref={ed} contentEditable role="textbox" aria-multiline="true" aria-label="Message Body" className="gm-cbody"
      onInput={touch} onKeyUp={keep} onMouseUp={keep} onBlur={keep} />
  )
  const pickers = (
    <>
      <input ref={fileRef} type="file" multiple hidden onChange={(e) => { const add = Array.from(e.target.files ?? []); setFiles((xs) => [...xs, ...add]); e.target.value = '' }} />
      <input ref={imgRef} type="file" accept="image/*" multiple hidden onChange={(e) => { const add = Array.from(e.target.files ?? []); setFiles((xs) => [...xs, ...add]); e.target.value = '' }} />
    </>
  )
  const linkBar = linkOpen && (
    <div className="gm-linkbar">
      <Sym name="link" />
      <input autoFocus value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://" aria-label="Link address"
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyLink() } if (e.key === 'Escape') setLinkOpen(false) }} />
      <button type="button" className="gm-tbtn" onClick={applyLink}>Apply</button>
      <button type="button" className="gm-icon-btn small" aria-label="Cancel link" data-tip="Cancel" onClick={() => setLinkOpen(false)}><Sym name="close" /></button>
    </div>
  )

  if (phone) {
    return createPortal(
      <div className="gm gm-cphone" role="dialog" aria-label={title}>
        <div className="gm-cphone-bar">
          <button type="button" className="gm-icon-btn" aria-label="Back" data-tip="Back" onClick={closeByBack}><Sym name="arrow_back" /></button>
          <span className="flex-1" />
          <button type="button" className="gm-icon-btn" aria-label="Attach file" data-tip="Attach" onClick={() => fileRef.current?.click()}><Sym name="attach_file" /></button>
          <PickerMenu<string> ariaLabel="More options" value="" options={[{ value: 'later', label: 'Schedule send' }, { value: 'fmt', label: fmtOn ? 'Hide formatting' : 'Formatting' }, { value: 'link', label: 'Insert link' }, ...sigItems, { value: 'img', label: 'Insert photo' }, { value: 'discard', label: 'Discard' }]}
            onChange={(v) => { if (v === 'fmt') setFmtOn((x) => !x); else if (v === 'link') { keep(); setLinkOpen(true) } else if (v === 'sig') addSignature(); else if (v.startsWith('sig:')) pickSig(v.slice(4)); else if (v === 'img') imgRef.current?.click(); else if (v === 'discard') void discard(); else if (v === 'later') setMode('full') }}>
            <span className="gm-icon-btn" data-tip="More"><Sym name="more_vert" /></span>
          </PickerMenu>
          <button type="button" className="gm-icon-btn gm-send-icon" aria-label="Send" data-tip="Send" disabled={!ready} onClick={() => void go()}><Sym name="send" fill /></button>
        </div>
        {mode === 'full' && (
          <div className="gm-linkbar">
            <Sym name="schedule_send" />
            <PickerMenu<string> ariaLabel="Schedule send" value="" options={LATER().slice(1)} onChange={(v) => { setMode('normal'); void go(v) }}>
              <span className="gm-tbtn">Pick a time</span>
            </PickerMenu>
            <button type="button" className="gm-icon-btn small" aria-label="Cancel schedule" onClick={() => setMode('normal')}><Sym name="close" /></button>
          </div>
        )}
        <div className="gm-cscroll">
          {fields}
          {editor}
          {extras}
        </div>
        {linkBar}
        {fmtOn && formatRow}
        {pickers}
      </div>,
      document.body,
    )
  }

  return (
    <>
      {mode === 'full' && <button type="button" aria-label="Exit full screen" className="gm-cscrim" onClick={() => setMode('normal')} />}
      <div className={cn('gm-cwin', mode)} role="dialog" aria-label={title}>
        <div className="gm-cwin-bar" onClick={() => mode === 'min' && setMode('normal')}>
          <span className="flex-1 truncate">{title}</span>
          <button type="button" aria-label={mode === 'min' ? 'Restore' : 'Minimise'} data-tip={mode === 'min' ? 'Restore' : 'Minimise'} onClick={(e) => { e.stopPropagation(); setMode(mode === 'min' ? 'normal' : 'min') }}><Sym name="remove" /></button>
          <button type="button" aria-label={mode === 'full' ? 'Exit full screen' : 'Full screen'} data-tip={mode === 'full' ? 'Exit full screen' : 'Full screen'} onClick={(e) => { e.stopPropagation(); setMode(mode === 'full' ? 'normal' : 'full') }}><Sym name={mode === 'full' ? 'close_fullscreen' : 'open_in_full'} /></button>
          <button type="button" aria-label="Save & close" data-tip="Save & close" onClick={(e) => { e.stopPropagation(); closeByBack() }}><Sym name="close" /></button>
        </div>
        {mode !== 'min' && (
          <>
            <div className="gm-cscroll">
              {from && <div className="gm-cfrom">From <b>{from}</b>{saved && <span className="gm-sub"> · Draft saved {saved}</span>}</div>}
              {fields}
              {editor}
              {extras}
            </div>
            {linkBar}
            {fmtOn && formatRow}
            <div className="gm-cfoot">
              <div className={cn('gm-send', !ready && 'off')}>
                <button type="button" className="main" disabled={!ready} onClick={() => void go()}>Send</button>
                <PickerMenu<string> ariaLabel="Schedule send" value="" options={LATER().slice(1)} onChange={(v) => void go(v)}>
                  <span className="caret" data-tip="Schedule send" aria-disabled={!ready}><Sym name="arrow_drop_down" /></span>
                </PickerMenu>
              </div>
              {fbtn('Formatting options', 'text_format', () => setFmtOn((x) => !x), fmtOn)}
              {fbtn('Attach files', 'attach_file', () => fileRef.current?.click())}
              {fbtn('Insert link', 'link', () => { keep(); setLinkOpen((x) => !x) }, linkOpen)}
              <PickerMenu<string> ariaLabel="Insert emoji" value="" options={EMOJI.map((e) => ({ value: e, label: e }))} onChange={insertText}>
                <span className="gm-fbtn" data-tip="Insert emoji" onMouseDown={keep}><Sym name="mood" /></span>
              </PickerMenu>
              {fbtn('Insert photo', 'image', () => imgRef.current?.click())}
              {many ? (
                <PickerMenu<string> ariaLabel="Insert signature" value="" options={sigs.map((x) => ({ value: x.key, label: x.label }))} onChange={pickSig}>
                  <span className="gm-fbtn" data-tip="Insert signature" onMouseDown={keep}><Sym name="signature" /></span>
                </PickerMenu>
              ) : fbtn('Insert signature', 'signature', addSignature)}
              <span className="flex-1" />
              {fbtn('Discard draft', 'delete', () => void discard())}
            </div>
            {pickers}
          </>
        )}
      </div>
    </>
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

/* The school logo above the signature: its public address (the sign-in
   page's), so it shows in the reader's own mail app. Off per person. */
const SIG_LOGO = 'erp.mail.siglogo'
function sigLogo(session: ReturnType<typeof useSession>): string | null {
  const i = session.institution
  if (!i?.logo_key || localStorage.getItem(SIG_LOGO) === '0') return null
  const country = (i.locale?.split('-')[1] || 'in').toLowerCase()
  return `${location.origin}/${country}/${i.slug}/mail-logo?v=2`
}
/* The school's brand colour, taken down to a deep shade for print-like text
   (owner, 2026-12-14: "colours within our theme (logo colours)"). */
function sigColor(session: ReturnType<typeof useSession>): string {
  const c = session.institution?.primary_color
  const hex = c && /^#[0-9a-f]{6}$/i.test(c) ? c : '#1e3a8a'
  const ch = (k: number) => Math.round(parseInt(hex.slice(k, k + 2), 16) * 0.6).toString(16).padStart(2, '0')
  return '#' + ch(1) + ch(3) + ch(5)
}
/* Formal serif type; greeting in grey italics, the name large in the deep
   brand shade, the next line (designation) in a red accent, the rest grey;
   a brand rule beside it and the logo BELOW (owner, 2026-12-14). */
function sigHtml(text: string, logo: string | null, color = '#122255'): string {
  const lines = text.split('\n')
  const at = lines.findIndex((l, i) => i > 0 && l.trim())
  const body = lines.map((l, i) => i === 0 ? `<span style="color:#6b7280;font-style:italic">${esc(l)}</span>`
    : i === at ? `<b style="color:${color};font-size:17px;letter-spacing:.2px">${esc(l)}</b>`
    : i === at + 1 ? `<span style="color:#b3261e;font-size:13px;font-weight:600">${esc(l)}</span>`
    : `<span style="color:#4b5563;font-size:13px">${esc(l)}</span>`).join('<br>')
  return `<div style="font-family:Georgia,'Times New Roman',serif;border-left:3px solid ${color};padding:2px 0 2px 12px;line-height:1.55">${body}</div>`
    + (logo ? `<img src="${logo}" alt="" height="64" style="display:block;height:64px;width:auto;margin:10px 0 0">` : '')
}

/* What goes into a mail: the school's designed signature where it has one, else the plain lines after "-- ". */
function sigBlock(text: string, session: ReturnType<typeof useSession>, card: MailSigCard | null): string {
  return '<br>' + (card ? sigCard(text, session, card) : `-- <br>${sigHtml(text, sigLogo(session), sigColor(session))}`)
}
function sigCard(text: string, session: ReturnType<typeof useSession>, card: MailSigCard): string {
  const i = session.institution
  const base = `${location.origin}/${(i?.locale?.split('-')[1] || 'in').toLowerCase()}/${i?.slug ?? ''}`
  return cardHtml(text, card, i?.name ?? '', location.origin, base)
}

/* A signature from what the ERP already knows: name, role, school, the
   school's phone, this mail address and the school's website. */
function suggestSignature(session: ReturnType<typeof useSession>, address?: string): string {
  const inst = session.institution
  const ROLE: Record<string, string> = { institution_admin: "Administrator", principal: "Principal", faculty: "Teacher", hod: "Head of Department" }
  const key = (session.user?.roles ?? [])[0] ?? ""
  const role = ROLE[key] ?? key.split("_").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ")
  const domain = address?.split('@')[1]
  return [session.user?.full_name, role, inst?.display_name || inst?.name, inst?.phone && `Phone: ${inst.phone}`,
    address && `Email: ${address}`, domain && `Website: ${domain}`].filter(Boolean).join("\n")
}

function SettingsForm({ part, address }: { part: 'signature' | 'vacation'; address?: string }) {
  const session = useSession()
  const [logoOn, setLogoOn] = useState(() => localStorage.getItem(SIG_LOGO) !== '0')
  const qc = useQueryClient()
  const toast = useToast()
  const s = useQuery({ queryKey: ['mail', 'settings'], queryFn: () => api.call('GET /comms/mail/settings') })
  const [v, setV] = useState<MailSettings | null>(null)
  useEffect(() => { if (s.data && !v) setV({ ...s.data, signature: s.data.signature.trim() ? s.data.signature : s.data.signature_default ?? '' }) }, [s.data, v])
  const save = useMutation({
    /* Left as suggested, it is kept blank, so it follows the person's name and job title. */
    mutationFn: (b: MailSettings) => api.call('PUT /comms/mail/settings', { body: { ...b, signature: b.signature_default && b.signature.trim() === b.signature_default ? '' : b.signature } }),
    onSuccess: (r) => { qc.setQueryData(['mail', 'settings'], r); qc.invalidateQueries({ queryKey: ['mail', 'signatures'] }); toast.ok('Saved') },
  })
  if (s.isError) return <ErrorState error={s.error} />
  if (!v) return <Loading shape="inline" />
  const up = <K extends keyof MailSettings>(k: K) => (x: MailSettings[K]) => setV({ ...v, [k]: x })
  return (
    <div className="space-y-3">
      {part === 'signature' ? (<>
        <Field label="Signature" hint="Added below what you write in new mail, replies and forwards.">
          <Textarea value={v.signature} onChange={up('signature')} rows={6} maxRows={12} />
        </Field>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button variant="ghost" onClick={() => setV({ ...v, signature: v.signature_default || suggestSignature(session, address) })}>Fill in for me</Button>
          {!v.card && session.institution?.logo_key && <label className="flex items-center gap-3 text-[14px]">School logo <Switch on={logoOn} onChange={(x) => { localStorage.setItem(SIG_LOGO, x ? '1' : '0'); setLogoOn(x) }} label="School logo" /></label>}
        </div>
        <div>
          <p className="mb-2 text-[13px] font-medium">Preview</p>
          <div className="rounded-xl border border-[color:var(--gm-line,var(--border))] bg-white p-4 text-[14px] leading-[20px] text-[#1f1f1f]"
            dangerouslySetInnerHTML={{ __html: v.signature.trim() ? v.card ? sigCard(v.signature.trim(), session, v.card) : sigHtml(v.signature.trim(), sigLogo(session), sigColor(session)) : '<span style="color:#5f6368">Nothing yet. Type above or press Fill in for me.</span>' }} />
        </div>
      </>) : (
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
      {part === 'signature' && <SharedSignatures />}
    </div>
  )
}

/* School-wide signatures the person's role may edit (Director, School,
   Principal). {principal_name}, {my_name} and {my_email} are filled in when sent. */
function SharedSignatures() {
  const q = useQuery({ queryKey: ['mail', 'signatures'], queryFn: () => api.call('GET /comms/mail/signatures') })
  const slots = (q.data?.items ?? []).filter((x) => x.editable)
  if (!slots.length) return null
  return (
    <div className="space-y-3 border-t border-[color:var(--gm-line,var(--border))] pt-4">
      <p className="text-[14px] font-medium">School signatures</p>
      <p className="text-[13px] text-[color:var(--muted-foreground)]">Anyone allowed can pick these when writing. Type {'{principal_name}'} for the principal's name, {'{my_name}'} and {'{my_email}'} for the sender.</p>
      {slots.map((x) => <SharedSignature key={x.key} sig={x} />)}
    </div>
  )
}

function SharedSignature({ sig }: { sig: MailSignature }) {
  const qc = useQueryClient()
  const toast = useToast()
  const [text, setText] = useState(sig.raw)
  const save = useMutation({
    mutationFn: () => api.call('PUT /comms/mail/signatures/{key}', { params: { key: sig.key }, body: { text } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['mail', 'signatures'] }); toast.ok('Saved') },
  })
  return (
    <div className="space-y-2">
      <Field label={sig.label}><Textarea value={text} onChange={setText} rows={4} maxRows={10} /></Field>
      <FormNotice error={save.error} />
      <div className="flex justify-end"><Button variant="secondary" pending={save.isPending} disabled={text === sig.raw} onClick={() => save.mutate()}>Save {sig.label}</Button></div>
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
          <Field label="Subject has"><Input value={f.subject_has} onChange={(v) => setF({ ...f, subject_has: v })} placeholder="word or phrase" /></Field>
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
function ReloadMail({ label = false }: { label?: boolean }) {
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
    <button type="button" className={label ? 'gm-tbtn' : 'gm-icon-btn'} data-tip="Check for new mail" aria-label="Refresh" onClick={() => reload.mutate()} disabled={reload.isPending}>
      <Sym name="refresh" className={cn(reload.isPending && 'animate-spin motion-reduce:animate-none')} />{label && 'Refresh'}
    </button>
  )
}
