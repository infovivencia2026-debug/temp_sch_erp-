import { Fragment, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams } from 'react-router-dom'
import { useBackToErp } from '@/lib/back-to-erp'
import { ArrowLeft, ArrowRight, Camera, FileText, Home, Info as InfoIcon, MapPin, Menu as MenuIcon, MessagesSquare, Mic, PenLine, Send, Sticker, Video, X, type LucideIcon } from 'lucide-react'
import { api } from '@/lib/api'
import type { ConnectConversation, ConnectMatch, ConnectMessage, ConnectState, ConnectThread } from '@shared/api/feature_yajur_connect'
import {
  Button, Card, ConfirmButton, EmptyState, ErrorState, Field, FormNotice, Input, Loading, Select,
  Switch, Textarea,
} from '@/components/ui'
import { SendTab, namesParent } from './YajurConnectSend'
import HeaderImage from './ConnectHeaderImage'
import { CONNECT_MENU, type ConnectTabKey } from './connect-menu'
import ConnectOverview, { useConnectOverview } from './ConnectOverview'
import { TitleSlot } from './connect-title'
import ConnectSettings, { CONNECTION } from './ConnectSettings'
import ConnectHistory from './ConnectHistory'
import ConnectPeople from './ConnectPeople'
import ConnectWorkbooks from './ConnectWorkbooks'
import ConnectInsights from './ConnectInsights'
import ConnectEvents from './ConnectEvents'
import { LogTab } from './YajurConnectLog'
import { TemplatesTab } from './YajurConnectTemplates'
import { ChatThread, type ChatMessage } from '@/components/Chat'
import { ConversationPane, PersonAvatar } from '@/components/ChatScreen'
import { cn, formatDateTime } from '@/lib/utils'
import { usePhone } from '@/lib/viewport'
import { useOverlayHistory } from '@/lib/overlay-history'

/* Yajur Connect: the school's WhatsApp chats with parents
   (worker/src/routes/comms/yajur_connect.ts). The list on the left, the open
   chat on the right (the whole screen on a phone), and beside the chat the
   family the number belongs to. A reply goes into the school's message queue;
   while the recipient guard is on it waits there and is not delivered, and
   the screen says so. The Send, Campaigns, Scheduled and Auto-replies tabs
   are for holders of comms.connect.write. */

/* The inbox filters as the original Yajur Connect app names them (owner,
   2026-11-23): All, Unassigned, Mine, Others, then Resolved. */
type View = 'all' | 'unassigned' | 'mine' | 'others' | 'resolved'
const VIEWS: { key: View; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'unassigned', label: 'Unassigned' }, { key: 'mine', label: 'Mine' }, { key: 'others', label: 'Others' }, { key: 'resolved', label: 'Resolved' },
]
const MATCH_LABEL: Record<ConnectMatch, string> = { exact: 'Is exactly', starts: 'Starts with', contains: 'Contains' }
const PAUSED = 'Sending is paused: the recipient guard is on and the test list is empty, so replies, auto-replies and broadcasts are blocked and will not be sent later.'
const NOT_ON_LIST = 'Test mode: this number is not on the test list, so messages to it are blocked.'
type Tab = ConnectTabKey
/* The screens and their order live in connect-menu.ts, shared with the main
   menu, where Yajur Connect is a group of its own (owner, 2026-11-23). */
const TABS = CONNECT_MENU

interface WaTpl { name: string; language: string; header: string | null; body: string; footer: string | null; buttons: string[] }
const KIND_LABEL: Record<string, string> = {
  image: 'Photo', video: 'Video', audio: 'Voice note', document: 'Document', sticker: 'Sticker', location: 'Location', reaction: 'Reaction',
}
function bodyOf(m: ConnectMessage): string {
  if (m.kind === 'reaction') return `Reacted ${m.text ?? ''}`.trim()
  const label = KIND_LABEL[m.kind]
  if (m.media_id || (label && m.kind !== 'location')) {
    const name = m.media_name ? ` ${m.media_name}` : ''
    return `[${label ?? m.kind}${name}, kept on WhatsApp]${m.text ? '\n' + m.text : ''}`
  }
  if (m.kind === 'location') return `[Location] ${m.text ?? ''}`.trim()
  return m.text ?? ''
}
const PREVIEW: Record<string, [LucideIcon | null, string]> = {
  image: [Camera, 'Photo'], video: [Video, 'Video'], audio: [Mic, 'Voice note'], document: [FileText, 'Document'],
  sticker: [Sticker, 'Sticker'], location: [MapPin, 'Location'], reaction: [null, 'Reaction'],
}
/** "[image]" as WhatsApp's chat list shows it: a small grey camera and "Photo". */
function Preview({ p }: { p: string | null }) {
  const k = /^\[(\w+)\]$/.exec(p ?? '')?.[1]
  if (!k) return <>{p ?? ''}</>
  const [Icon, label] = PREVIEW[k] ?? [null, k]
  return <span className="inline-flex items-center gap-1">{Icon && <Icon className="h-[15px] w-[15px] shrink-0" aria-hidden />}{label}</span>
}
/** message_log status to the bubble's WhatsApp-style mark. */
const DELIVERY: Record<string, NonNullable<ChatMessage['delivery']>> = {
  queued: 'waiting', scheduled: 'waiting', held: 'waiting', sending: 'waiting', sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed', suppressed: 'failed', blocked: 'failed',
}
const istTime = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).toUpperCase()
function deliveryOf(m: ConnectMessage): Pick<ChatMessage, 'delivery' | 'delivery_note'> {
  if (m.direction !== 'out') return {}
  const d = DELIVERY[m.status] ?? 'waiting'
  if (d === 'waiting') return { delivery: d, delivery_note: m.send_after && Date.parse(m.send_after) > Date.now() ? `Sends at ${istTime(m.send_after)}` : undefined }
  if (d === 'failed') return { delivery: d, delivery_note: m.error || (m.status === 'suppressed' ? 'Held by the recipient guard' : 'Not delivered') }
  return { delivery: d }
}

const when = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }) : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}

export default function YajurConnect() {
  const [params, setParams] = useSearchParams()
  const openId = params.get('c')
  const tabParam = params.get('tab') as Tab | null
  const phone = usePhone()
  const overview = useConnectOverview()
  const [drawer, setDrawer] = useState(false)
  const closeDrawer = useOverlayHistory(drawer, () => setDrawer(false))
  /* As Mail's drawer: a menu item shuts the drawer first and acts once its Back has landed. */
  const fromDrawer = (fn: () => void) => {
    if (!drawer) return fn()
    if (window.history.state?.erpOverlay) {
      window.addEventListener('popstate', () => window.setTimeout(fn, 0), { once: true })
      closeDrawer()
    } else { setDrawer(false); fn() }
  }
  /* Connect takes the screen like Mail: the page behind does not scroll. */
  useEffect(() => {
    document.body.setAttribute('data-scroll-lock', '')
    return () => document.body.removeAttribute('data-scroll-lock')
  }, [])
  const backToErp = useBackToErp()
  const setOpenId = (id: string | null) => {
    const next = new URLSearchParams(params)
    if (id) { next.set('c', id); next.delete('tab') }
    else { next.delete('c'); next.set('tab', 'chats') }
    setParams(next, { replace: !id })
  }
  const setTab = (t: Tab) => {
    const next = new URLSearchParams(params)
    next.set('tab', t)
    setParams(next, { replace: true })
  }
  const [view, setView] = useState<View>('all')
  const [q, setQ] = useState('')
  const query = {
    state: view === 'resolved' ? ('resolved' as const) : ('open' as const), q: q.trim() || undefined,
    mine: view === 'mine' ? ('1' as const) : undefined,
    who: view === 'unassigned' || view === 'others' ? view : undefined,
  }
  const list = useQuery({
    queryKey: ['connect', 'list', query],
    queryFn: () => api.call('GET /comms/yajur-connect', { query }),
    refetchInterval: 15_000,
  })
  const items = list.data?.items ?? []
  const canWrite = !!list.data?.can_write
  const unreadAll = items.reduce((a, c) => a + (c.unread || 0), 0)
  // Readers get the chats and the log; the sending tabs are for comms.connect.write.
  const tabs = canWrite ? TABS : TABS.filter((t) => t.reader)
  const asked: Tab | null = tabParam === 'campaigns' || tabParam === 'scheduled' ? 'history' : tabParam
  const tab: Tab = asked && tabs.some((t) => t.key === asked) ? asked : openId ? 'chats' : 'overview'
  const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null)
  /* On a wide screen the inbox opens its newest chat, as the original app
     does; once per visit, so closing a chat leaves it closed. Not on phones,
     where a chat covers the list. */
  const autoOpened = useRef(false)
  useEffect(() => {
    if (tab !== 'chats') { autoOpened.current = false; return }
    if (openId || autoOpened.current || !items.length || !window.matchMedia('(min-width: 1024px)').matches) return
    autoOpened.current = true
    const next = new URLSearchParams(params)
    next.set('c', items[0].id); next.delete('tab')
    setParams(next, { replace: true })
  }, [tab, openId, items, params, setParams])
  const goTab = (t: Tab, extra?: Record<string, string>) => {
    const next = new URLSearchParams(params)
    // What an earlier Send was opened with must not open it again.
    for (const k of ['c', 'guardian', 'student', 'template', 'notice', 'sections', 'to']) next.delete(k)
    next.set('tab', t)
    for (const [k, v] of Object.entries(extra ?? {})) next.set(k, v)
    setParams(next)
  }

  // A new form each time Message a parent is pressed, even from the Send screen.
  const [sendKey, setSendKey] = useState(0)
  const label = tabs.find((t) => t.key === tab)?.label ?? 'Yajur Connect'
  const content = tab === 'overview' ? <ConnectOverview go={(t, chatId) => { if (chatId) setOpenId(chatId); else goTab(t === 'campaigns' ? 'history' : t) }} />
    : tab === 'send' ? <SendTab key={[sendKey, params.get('to'), params.get('guardian'), params.get('student'), params.get('template')].join('|')} startOne={params.get('to') === 'one'} onBack={() => goTab('people')} onOpenChat={setOpenId} initialCode={params.get('template') ?? ''} presetGuardian={params.get('guardian') ?? ''} presetStudent={params.get('student') ?? ''} />
    : tab === 'people' ? <ConnectPeople onMessage={(guardianId, studentId) => goTab('send', { guardian: guardianId, student: studentId })} />
    : tab === 'templates' ? <TemplatesTab onUse={(code) => goTab('send', { template: code })} />
    : tab === 'history' ? <ConnectHistory onNew={() => goTab('send')} />
    : tab === 'workbooks' ? <ConnectWorkbooks />
    : tab === 'insights' ? <ConnectInsights />
    : tab === 'events' ? <ConnectEvents onSend={(pre) => goTab('send', { notice: pre.name, ...(pre.sections.length ? { sections: pre.sections.join(',') } : {}) })} />
    : tab === 'log' ? <LogTab />
    : tab === 'rules' ? <AutoReplies />
    : tab === 'settings' ? <ConnectSettings goRules={() => setTab('rules')} />
    : chats()
  const conn = CONNECTION[overview.data?.connection ?? ''] ?? null

  /* The menu, grouped as the original app's (owner, 2026-12-12: "like Mail in
     our OS"): a sidebar on a wide screen, the same list in a drawer on a phone. */
  const rail = (
    <nav aria-label="Yajur Connect" className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-3 pb-3 pt-1.5">
      <button type="button" onClick={backToErp}
        className="mb-1 flex min-h-11 items-center gap-3 rounded-xl px-3 border border-primary/40 bg-primary/10 text-[14px] font-semibold text-primary transition-colors hover:bg-primary/20">
        <ArrowLeft className="size-5 shrink-0" aria-hidden />Back to ERP
      </button>
      {tabs.map((m, i) => {
        const on = tab === m.key
        return (
          <Fragment key={m.key}>
            {(i === 0 || tabs[i - 1].group !== m.group) && <span className="px-3 pb-1 pt-3 text-[11.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">{m.group}</span>}
            <button type="button" aria-current={on ? 'page' : undefined} onClick={() => fromDrawer(() => goTab(m.key))}
              className={cn('relative flex min-h-11 items-center gap-3 rounded-xl px-3 text-left text-[14.5px] font-medium transition-colors [&>svg]:transition-transform hover:[&>svg]:scale-110 motion-reduce:hover:[&>svg]:scale-100',
                on ? 'bg-primary/10 text-primary before:absolute before:inset-y-2 before:-left-3 before:w-1 before:rounded-r-full before:bg-primary' : 'text-foreground/85 hover:bg-primary/5 hover:text-primary')}>
              <m.icon className="size-5 shrink-0" strokeWidth={1.75} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{m.label}</span>
              {m.key === 'chats' && unreadAll > 0 && <span className="grid min-w-[20px] place-items-center rounded-full bg-[#12b76a] px-1.5 text-[11px] font-bold leading-5 text-white">{unreadAll}</span>}
            </button>
          </Fragment>
        )
      })}
      {conn && (
        <div className="mt-auto rounded-2xl border bg-muted/40 p-3.5 text-[13px]">
          <div className="font-semibold">WhatsApp · {overview.data?.connection === 'ready' ? 'Configured' : conn.label}</div>
          <p className="mt-1 text-muted-foreground">{conn.detail}</p>
          <button type="button" onClick={() => fromDrawer(() => goTab('settings'))} className="mt-2 inline-flex min-h-9 items-center gap-1 font-semibold text-primary hover:underline">
            Open connection settings<ArrowRight className="size-3.5" aria-hidden />
          </button>
        </div>
      )}
    </nav>
  )
  const brand = (
    <div className="flex items-center gap-3 px-5 pb-3 pt-[calc(16px+var(--safe-top,0px))]">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-[#25d366]/15 text-[#128c7e]"><MessagesSquare className="size-5" aria-hidden /></span>
      <span className="min-w-0"><span className="block truncate text-[16px] font-bold leading-tight">Yajur Connect</span><span className="block truncate text-[12px] text-muted-foreground">WhatsApp with parents</span></span>
    </div>
  )
  /* On a phone the original app's bottom bar; More opens the whole menu. */
  const bottom: { key: Tab | 'drawer'; label: string; icon: typeof Home }[] = [
    { key: 'overview', label: 'Home', icon: Home }, { key: 'chats', label: 'Inbox', icon: MessagesSquare },
    ...(canWrite ? [{ key: 'send' as const, label: 'Send notice', icon: Send }] : []), { key: 'drawer', label: 'More', icon: MenuIcon },
  ]
  const chatOpen = tab === 'chats' && !!openId

  /* Drawn on the body like Mail, so the page's entrance transform does not pin it. */
  return createPortal(
    <div data-connect className="fixed inset-0 z-[65] flex bg-background text-foreground">
      {!phone && <aside className="flex w-[248px] shrink-0 flex-col border-r bg-card">{brand}{rail}</aside>}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-2 border-b bg-card px-3 pb-2 pt-[calc(8px+var(--safe-top,0px))] sm:px-5 lg:min-h-[60px]">
          {phone && <button type="button" aria-label="Menu" onClick={() => setDrawer(true)} className="grid size-11 place-items-center rounded-full hover:bg-muted"><MenuIcon className="size-6" /></button>}
          <div className="min-w-0 flex-1 truncate text-[15px]">
            {!phone && <span className="text-muted-foreground">Yajur Connect <span className="px-1.5">/</span></span>}
            <span className="font-semibold">{label}</span>
          </div>
          {canWrite && (
            <Button variant="secondary" size="sm" onClick={() => { setSendKey((n) => n + 1); goTab('send', { to: 'one' }) }} aria-label="Message a parent">
              <PenLine className="size-4" aria-hidden /><span className="max-[420px]:sr-only">Message a parent</span>
            </Button>
          )}
        </header>
        {tab === 'chats'
          ? <main className="flex min-h-0 flex-1 flex-col p-2 sm:p-3 lg:p-4">{content}</main>
          : (
            <main className="min-h-0 flex-1 overflow-y-auto">
              <div className="mx-auto w-full max-w-[1600px] px-3 py-4 sm:px-5 lg:px-7 lg:py-6">
                {tab !== 'overview' && (
                  <div className="mb-4 flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-3">
                    <div className="min-w-0">
                      <h1 className="text-[clamp(20px,2.4vw,26px)] font-extrabold tracking-[-0.01em]">{label}</h1>
                      {tabs.find((t) => t.key === tab)?.subtitle && <p className="text-[13px] text-muted-foreground">{tabs.find((t) => t.key === tab)?.subtitle}</p>}
                    </div>
                    <div ref={setTitleSlot} className="flex min-w-0 flex-wrap items-center gap-2 empty:hidden max-sm:w-full" />
                  </div>
                )}
                <TitleSlot.Provider value={tab !== 'overview' ? titleSlot : null}>{content}</TitleSlot.Provider>
              </div>
            </main>
          )}
        {phone && !chatOpen && (
          <nav aria-label="Yajur Connect shortcuts" className="flex shrink-0 border-t bg-card pb-[env(safe-area-inset-bottom)]">
            {bottom.map((b) => {
              const on = b.key === tab || (b.key === 'drawer' && !bottom.some((x) => x.key === tab))
              return (
                <button key={b.key} type="button" aria-current={on ? 'page' : undefined}
                  onClick={() => (b.key === 'drawer' ? setDrawer(true) : goTab(b.key))}
                  className={cn('flex min-h-[60px] flex-1 flex-col items-center justify-center gap-0.5 text-[12px] font-medium', on ? 'text-primary' : 'text-muted-foreground')}>
                  <b.icon className="size-[22px]" strokeWidth={on ? 2.2 : 1.75} aria-hidden />{b.label}
                </button>
              )
            })}
          </nav>
        )}
      </div>
      {phone && drawer && (
        <div className="fixed inset-0 z-20">
          <button type="button" aria-label="Close menu" className="absolute inset-0 bg-black/40" onClick={closeDrawer} />
          <div className="absolute inset-y-0 left-0 flex w-[min(300px,85vw)] flex-col bg-card shadow-xl">
            <div className="flex items-start">{brand}<button type="button" aria-label="Close menu" onClick={closeDrawer} className="ml-auto mr-2 mt-[calc(12px+var(--safe-top,0px))] grid size-11 place-items-center rounded-full hover:bg-muted"><X className="size-5" /></button></div>
            {rail}
          </div>
        </div>
      )}
    </div>,
    document.body,
  )

  /* Called, not mounted: a component defined here would remount the search box on every render. */
  function chats() {
    /* As the owner's design (2026-11-09): the list in its own card with its search and filters,
       the chat beside it, both filling the screen below the tabs. */
    return (
      <div
        className="flex min-h-0 flex-1 flex-col gap-3 lg:grid lg:h-full lg:[&>div.card]:!static lg:[&>div.card]:!h-auto lg:grid-cols-[minmax(280px,320px)_minmax(0,1fr)] lg:gap-0 lg:overflow-hidden lg:rounded-[20px] lg:border lg:bg-card lg:[&>*]:rounded-none lg:[&>*]:border-0 lg:[&>*]:shadow-none lg:[&>*+*]:border-l xl:grid-cols-[minmax(280px,320px)_minmax(0,1fr)_280px]">
        <section className={cn('card flex min-h-0 flex-1 flex-col overflow-hidden', openId && 'max-lg:hidden')}>
          <div className="space-y-2.5 px-4 pb-2 pt-4">
            <h1 className="text-[clamp(18px,2vw,22px)] font-extrabold tracking-[-0.01em]">Parent inbox</h1>
            <div className="flex flex-wrap gap-1" role="tablist">
              {VIEWS.map((v) => (
                <button key={v.key} type="button" role="tab" aria-selected={view === v.key}
                  className={cn('min-h-9 rounded-lg border px-2.5 py-1 text-[13px] transition-colors', view === v.key ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:text-foreground')}
                  onClick={() => setView(v.key)}>
                  {v.label}
                </button>
              ))}
            </div>
            <Input value={q} onChange={setQ} placeholder="Search chats" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
            {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} /> : items.length === 0 ? (
              <EmptyState
                title={q || view !== 'all' ? 'No chat matches.' : 'No WhatsApp chats yet.'}
                body={q || view !== 'all' ? 'Clear the search or pick All.' : 'A chat appears here when a parent writes to the school on WhatsApp.'}
              />
            ) : (
              <ul className="space-y-0.5">
                {items.map((c) => <Row key={c.id} c={c} active={c.id === openId} onOpen={() => setOpenId(c.id)} />)}
              </ul>
            )}
          </div>
        </section>
        {openId ? <Thread id={openId} canWrite={canWrite} onClose={() => setOpenId(null)} /> : (
          <>
            <div className="card hidden min-h-0 place-items-center text-[14px] text-muted-foreground lg:grid">
              <div className="text-center"><div className="font-semibold text-foreground">Select a conversation</div><div>Replies from parents appear here</div></div>
            </div>
            <div className="card hidden min-h-0 place-items-center p-4 text-center text-[13px] text-muted-foreground xl:grid">
              <div>No contact selected<div className="mt-2 rounded-lg bg-primary/5 p-2 text-[12px]">Contact details from the ERP show here once a conversation is open.</div></div>
            </div>
          </>
        )}
      </div>
    )
  }
}

function Row({ c, active, onOpen }: { c: ConnectConversation; active: boolean; onOpen: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? 'true' : undefined}
        className={cn('flex w-full items-center gap-3 rounded-[14px] px-2.5 py-2.5 text-left transition-colors hover:bg-primary/5', active && 'bg-primary/10 hover:bg-primary/10')}
      >
        <PersonAvatar name={c.name} size={44} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <span className={cn('min-w-0 flex-1 truncate text-[15px]', c.unread ? 'font-bold' : 'font-semibold')}>{c.name}</span>
            <span className={cn('shrink-0 text-[12px]', c.unread ? 'font-semibold text-[#12b76a]' : 'text-muted-foreground')}>{when(c.last_message_at)}</span>
          </div>
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-[13.5px] text-muted-foreground"><Preview p={c.last_preview} /></span>
            {c.unread > 0 && <span className="grid min-w-[20px] place-items-center rounded-full bg-[#12b76a] px-1.5 text-[11px] font-bold leading-[18px] text-white">{c.unread}</span>}
          </div>
          {(c.student_name || c.labels.length > 0 || c.assigned_name || c.state === 'resolved') && (
            <div className="mt-1 flex flex-wrap gap-1">
              {c.student_name && c.student_name !== c.name && <span className="rounded-full bg-primary/10 px-2 text-[11.5px] text-primary">{c.student_name}</span>}
              {c.labels.map((l) => <span key={l} className="rounded-full bg-primary/10 px-2 text-[11.5px] text-primary">{l}</span>)}
              {c.assigned_name && <span className="rounded-full bg-muted px-2 text-[11.5px] text-muted-foreground">{c.assigned_name}</span>}
              {c.state === 'resolved' && <span className="rounded-full bg-[#12b76a]/15 px-2 text-[11.5px] text-[#067647]">Resolved</span>}
            </div>
          )}
        </div>
      </button>
    </li>
  )
}

function Thread({ id, canWrite, onClose }: { id: string; canWrite: boolean; onClose: () => void }) {
  const qc = useQueryClient()
  // Details closed to begin with (owner, 2026-11-09): the chat first.
  const [details, setDetails] = useState(false)
  const t = useQuery({
    queryKey: ['connect', 'thread', id],
    queryFn: async () => {
      const r = await api.call('GET /comms/yajur-connect/{id}', { params: { id } })
      qc.invalidateQueries({ queryKey: ['connect', 'list'] })
      return r
    },
    refetchInterval: 10_000,
  })
  const refresh = () => { qc.invalidateQueries({ queryKey: ['connect'] }) }
  const send = useMutation({
    mutationFn: (body: { text?: string; template_code?: string; vars?: Record<string, string>; header_image_url?: string | null }) => api.call('POST /comms/yajur-connect/{id}/reply', { params: { id }, body }),
    onSuccess: refresh,
  })
  const fix = useMutation({
    mutationFn: (v: { mid: string; discard: boolean }): Promise<unknown> => v.discard
      ? api.call('DELETE /comms/yajur-connect/{id}/messages/{mid}', { params: { id, mid: v.mid } })
      : api.call('POST /comms/yajur-connect/{id}/messages/{mid}/retry', { params: { id, mid: v.mid } }),
    onSuccess: refresh,
  })
  /* A template message drawn as the parent saw it (owner, 2026-11-17). */
  const tq = useQuery({ queryKey: ['connect', 'wa-templates'], queryFn: () => api.get<{ items: WaTpl[] }>('/api/v1/comms/yajur-connect/wa-templates'), staleTime: 3_600_000 })
  const tplText = (m: ConnectMessage) => {
    if (m.kind !== 'template') return null
    let n = '', p: string[] = m.text ? [m.text] : []
    if (m.media_name?.startsWith('tpl:')) try { const j = JSON.parse(m.media_name.slice(4)) as { n?: string; p?: string[] }; n = j.n ?? ''; if (j.p?.length) p = j.p } catch { /* as stored */ }
    const def = n ? tq.data?.items.find((x) => x.name === n) : undefined
    if (!def) return null
    const body = def.body.replace(/\{\{\s*(\d+)\s*\}\}/g, (_m, i: string) => p[Number(i) - 1] ?? '')
    const tail = [def.footer, ...def.buttons.map((x) => `↗ ${x}`)].filter(Boolean).join('\n')
    return tail ? `${body}\n\n${tail}` : body
  }
  const d = t.data
  const title = d?.conversation.name ?? ''
  /* The 24-hour reply window, as the original app's badge says it. */
  const hoursLeft = d?.conversation.last_inbound_at ? Math.max(0, Math.round((Date.parse(d.conversation.last_inbound_at) + 24 * 3600_000 - Date.now()) / 3600_000)) : 0
  const windowBadge = d ? (d.sending.window_open
    ? <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[11.5px] font-semibold text-success"><span className="size-1.5 rounded-full bg-success" aria-hidden />Window open · ~{hoursLeft}h left</span>
    : <span className="rounded-full bg-muted px-2 py-0.5 text-[11.5px] font-semibold text-muted-foreground">Window closed, template only</span>) : null
  const raw = d?.messages ?? []
  /* A reaction is not a message of its own: WhatsApp pins the emoji on the
     message it answers. We take the latest reaction per target wa_id (an empty
     one means the parent removed it), pin it on that bubble, and for a reaction
     whose target was never stored we show one plain centred line. */
  const reactByTarget = new Map<string, string>()
  for (const m of raw) if (m.kind === 'reaction' && m.reply_to_wa_id) reactByTarget.set(m.reply_to_wa_id, m.text ?? '')
  const storedWaIds = new Set(raw.filter((m) => m.kind !== 'reaction' && m.wa_id).map((m) => m.wa_id as string))
  const orphanDone = new Set<string>()
  const messages: ChatMessage[] = []
  for (const m of raw) {
    if (m.kind === 'reaction') {
      const tgt = m.reply_to_wa_id ?? ''
      if (tgt && storedWaIds.has(tgt)) continue // pinned on its bubble below
      if (orphanDone.has(tgt)) continue
      orphanDone.add(tgt)
      const emoji = tgt ? (reactByTarget.get(tgt) ?? '') : (m.text ?? '')
      if (!emoji) continue // a removed reaction with nothing to show
      messages.push({ id: m.id, note: true, body: `${emoji} reacted to an earlier message`, at: m.at, mine: m.direction === 'out' })
      continue
    }
    const react = m.wa_id ? reactByTarget.get(m.wa_id) : undefined
    messages.push({
      id: m.id,
      // A photo, voice note or file is drawn from WhatsApp itself; only the caption is text.
      body: tplText(m) ?? (m.media_id?.startsWith('gone:') ? [m.text, `${KIND_LABEL[m.kind] || 'File'} no longer available (WhatsApp keeps files about 30 days)`].filter(Boolean).join('\n')
        : m.media_id && m.kind !== 'sticker' ? (m.text ?? '') : bodyOf(m)),
      attachments: m.media_id && !m.media_id.startsWith('gone:') && m.kind !== 'sticker' ? [{
        file_id: m.media_id, name: (m.media_name?.startsWith('tpl:') ? '' : m.media_name) || KIND_LABEL[m.kind] || 'Photo', size_bytes: 0,
        content_type: m.media_mime || (m.kind === 'image' ? 'image/jpeg' : m.kind === 'audio' ? 'audio/ogg' : m.kind === 'video' ? 'video/mp4' : 'application/octet-stream'),
        url: `/api/v1/comms/yajur-connect/media/${m.id}`,
      }] : undefined,
      at: (m.direction === 'out' && m.sent_at) || m.at,
      ...deliveryOf(m),
      mine: m.direction === 'out',
      sender: m.direction === 'out' ? (m.auto_reply ? 'Auto-reply' : m.sent_by_name ?? undefined) : undefined,
      reactions: react ? [react] : undefined,
    })
  }

  return (
    <>
    <ConversationPane
      open
      title={title || 'Chat'}
      subtitle={d ? <span className="inline-flex flex-wrap items-center gap-2">{`+${d.conversation.phone}${d.conversation.student_name ? ' · ' + d.conversation.student_name : ''}`}{windowBadge}</span> : undefined}
      onBack={onClose}
      actions={<button type="button" aria-expanded={details} onClick={() => setDetails((v) => !v)} className={cn('inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium transition-colors xl:hidden', details ? 'bg-primary text-primary-foreground' : 'bg-card hover:bg-muted')}><InfoIcon className="h-4 w-4" aria-hidden />Details</button>}
    >
      {t.isLoading ? <Loading /> : t.error ? <ErrorState error={t.error} /> : d && (
        <>
          {details && <div className="xl:hidden"><Info thread={d} canWrite={canWrite} onSaved={refresh} /></div>}
          {d.sending.paused && <p className="shrink-0 border-b px-4 py-2 text-[14px] text-muted-foreground">{d.sending.test_numbers > 0 ? NOT_ON_LIST : PAUSED}</p>}
          {/* WhatsApp green on every screen size, like the original Connect (owner, 2026-12-12). */}
          <div className="wa-green contents">
          <ChatThread
            messages={messages}
            peerName={title}
            showSender
            empty="No messages yet."
            allowAttachments={false}
            height="min-h-0"
            canSend={canWrite && d.sending.window_open}
            cannotSendNote={canWrite ? <TemplatePicker thread={d} pending={send.isPending} onSend={(code, vars, image, done) => send.mutate({ template_code: code, vars, header_image_url: image }, { onSuccess: done })} error={send.error} />
              : 'You can read this chat. Replying needs the Manage Yajur Connect permission.'}
            composerTools={canWrite && d.sending.window_open ? (draft, setDraft) => <QuickReplies draft={draft} setDraft={setDraft} /> : undefined}
            onSend={(m) => send.mutateAsync({ text: m.body })}
            onRetryDelivery={canWrite ? (mid) => fix.mutate({ mid, discard: false }) : undefined}
            onDiscardDelivery={canWrite ? (mid) => fix.mutate({ mid, discard: true }) : undefined}
            sending={send.isPending}
            error={send.error ?? fix.error}
          /></div>
        </>
      )}
    </ConversationPane>
    {/* Contact, assignment and labels as a third column on a wide screen (the original app's layout). */}
    <aside className="card hidden min-h-0 min-w-0 overflow-y-auto xl:block">
      {d ? <Info thread={d} canWrite={canWrite} onSaved={refresh} column /> : <Loading />}
    </aside>
    </>
  )
}

function TemplatePicker({ thread, pending, onSend, error }: { thread: ConnectThread; pending: boolean; onSend: (code: string, vars: Record<string, string>, image: string | null, done: () => void) => void; error: unknown }) {
  const [code, setCode] = useState('')
  const [vars, setVars] = useState<Record<string, string>>({})
  const [image, setImage] = useState('')
  const choose = (v: string) => { setCode(v); setVars({}); setImage('') }
  const { guardian, student } = thread.contact
  // The blanks the chat already knows; the rest are asked for (owner, 2026-11-09).
  const known: Record<string, string> = {
    parent_name: guardian?.name ?? thread.conversation.profile_name ?? '', student_name: student?.name ?? '', class: student?.class_section ?? '',
  }
  const tpl = thread.templates.find((t) => t.code === code)
  const value = (p: string) => vars[p] ?? known[p] ?? ''
  const blanks = tpl?.params ?? []
  const ready = !!tpl && (!tpl.has_image_header || !!image)
  const preview = tpl ? tpl.body.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, p: string) => value(p).trim() || (namesParent(tpl.body, p) ? known.parent_name : '')) : ''
  const label = (p: string) => p.replace(/_/g, ' ').replace(/^./, (ch) => ch.toUpperCase())
  if (thread.templates.length === 0) {
    return (
      <p className="text-[14px] text-muted-foreground">
        More than 24 hours since the parent last wrote, so WhatsApp accepts only an approved template. None is mapped yet: add one under
        Communication, Message channels, Wording.
      </p>
    )
  }
  return (
    <div className="max-h-[50dvh] space-y-2 overflow-y-auto pb-1 sm:pe-16">
      <p className="text-[14px] text-muted-foreground">The parent has not written in 24 hours, so WhatsApp only allows an approved template.</p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="min-w-0 flex-1">
          <Select value={code} onChange={choose} placeholder="Choose a template" options={thread.templates.map((t) => ({ value: t.code, label: t.name }))} />
        </div>
        <div className="flex gap-2">
          {code && <Button variant="secondary" className="max-sm:flex-1" disabled={pending} onClick={() => choose('')}>Cancel</Button>}
          <Button className="max-sm:flex-1" disabled={!ready} pending={pending} onClick={() => onSend(code, Object.fromEntries(blanks.map((p) => [p, value(p).trim()])), tpl?.has_image_header ? image : null, () => choose(''))}>Send template</Button>
        </div>
      </div>
      {tpl && blanks.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-3">
          {blanks.map((p) => (
            <Field key={p} label={`${label(p)} (optional)`}>
              <Input value={value(p)} onChange={(v) => setVars((o) => ({ ...o, [p]: v }))} />
            </Field>
          ))}
        </div>
      )}
      {tpl?.has_image_header && <HeaderImage value={image} onChange={setImage} />}
      {tpl && (
        <p className="whitespace-pre-wrap rounded-xl bg-muted/60 px-3 py-2 text-[13.5px]">
          <span className="mb-1 block text-[12px] font-semibold text-muted-foreground">The parent will get</span>{preview}
        </p>
      )}
      <FormNotice error={error} />
    </div>
  )
}

function Info({ thread, canWrite, onSaved, column = false }: { thread: ConnectThread; canWrite: boolean; onSaved: () => void; column?: boolean }) {
  const c = thread.conversation
  const { guardian, student } = thread.contact
  const [adding, setAdding] = useState(false)
  const [newLabel, setNewLabel] = useState('')
  useEffect(() => { setAdding(false); setNewLabel('') }, [c.id])
  const staff = useQuery({ queryKey: ['connect', 'staff'], queryFn: () => api.call('GET /comms/yajur-connect/staff'), enabled: canWrite, staleTime: 300_000 })
  const save = useMutation({
    mutationFn: (body: { assigned_to?: string | null; labels?: string[]; state?: ConnectState }) =>
      api.call('PUT /comms/yajur-connect/{id}', { params: { id: c.id }, body }),
    onSuccess: onSaved,
  })
  const addLabel = () => {
    const l = newLabel.trim()
    if (l && !c.labels.includes(l)) save.mutate({ labels: [...c.labels, l] })
    setNewLabel(''); setAdding(false)
  }
  return (
    <div className={cn('min-w-0 shrink-0 space-y-3 text-[14px]', column ? 'flex min-h-full w-full flex-col p-4' : 'max-h-[45dvh] overflow-y-auto border-b px-4 py-3')}>
      {column && (
        <div className="text-center">
          <div className="mx-auto mb-2 w-fit"><PersonAvatar name={c.name} size={64} /></div>
          <div className="font-semibold">{c.name}</div>
          {guardian && <div className="text-[12.5px] text-muted-foreground">{guardian.relation}{student?.class_section ? ` · ${student.class_section}` : ''}</div>}
        </div>
      )}
      <dl className={cn('grid gap-x-4 gap-y-1', column ? 'grid-cols-1' : 'grid-cols-[auto_minmax(0,1fr)]')}>
        {guardian ? (
          <>
            <dt className="text-muted-foreground">Guardian</dt>
            <dd className="min-w-0 truncate">{guardian.name} ({guardian.relation})</dd>
            {guardian.email && <><dt className="text-muted-foreground">Email</dt><dd className="min-w-0 truncate">{guardian.email}</dd></>}
          </>
        ) : null}
        {student ? (
          <>
            <dt className="text-muted-foreground">Student</dt>
            <dd className="min-w-0 truncate">{student.name}, {student.admission_no}{student.class_section ? `, ${student.class_section}` : ''}</dd>
          </>
        ) : null}
        {!guardian && !student && <><dt className="text-muted-foreground">Family</dt><dd>This number is not on any guardian or student record.</dd></>}
        {c.profile_name && <><dt className="text-muted-foreground">WhatsApp name</dt><dd className="min-w-0 truncate">{c.profile_name}</dd></>}
        <dt className="text-muted-foreground">Last message</dt>
        <dd>{c.last_inbound_at ? formatDateTime(c.last_inbound_at) : 'None from the parent'}</dd>
      </dl>
      {canWrite && (
        <div className={cn('grid min-w-0 gap-3', column ? 'flex-1 grid-cols-1 content-start [&>*]:col-span-1' : 'sm:grid-cols-2')}>
          <Field label="Assign to">
            <Select
              value={c.assigned_to ?? ''}
              onChange={(v) => save.mutate({ assigned_to: v || null })}
              options={[{ value: '', label: 'Nobody' }, ...(staff.data?.items ?? []).map((s) => ({ value: s.id, label: s.name }))]}
            />
          </Field>
          <div className="min-w-0">
            <div className="mb-1.5 text-[12px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">Labels</div>
            <div className="flex flex-wrap items-center gap-1.5">
              {c.labels.map((l) => (
                <span key={l} className="inline-flex items-center gap-1 rounded-full border bg-muted/40 py-0.5 pe-1 ps-2.5 text-[13px]">
                  {l}
                  <button type="button" aria-label={`Remove label ${l}`} onClick={() => save.mutate({ labels: c.labels.filter((x) => x !== l) })}
                    className="grid size-6 place-items-center rounded-full hover:bg-muted"><X className="size-3.5" aria-hidden /></button>
                </span>
              ))}
              {adding ? (
                <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); addLabel() }}>
                  <div className="w-36"><Input value={newLabel} onChange={setNewLabel} placeholder="Fees" srLabel="New label" /></div>
                  <Button type="submit" variant="secondary" size="sm" pending={save.isPending}>Add</Button>
                </form>
              ) : (
                <button type="button" onClick={() => setAdding(true)} className="rounded-full border border-dashed px-3 py-1 text-[13px] text-muted-foreground hover:bg-muted">+ Add label</button>
              )}
            </div>
          </div>
          <div className={cn('sm:col-span-2', column && 'mt-auto pt-3')}>
            {c.state === 'open'
              ? <Button variant="secondary" className={column ? 'w-full' : undefined} pending={save.isPending} onClick={() => save.mutate({ state: 'resolved' })}>Mark resolved</Button>
              : <Button variant="secondary" className={column ? 'w-full' : undefined} pending={save.isPending} onClick={() => save.mutate({ state: 'open' })}>Reopen</Button>}
          </div>
          <div className="sm:col-span-2"><FormNotice error={save.error} /></div>
        </div>
      )}
    </div>
  )
}

function AutoReplies() {
  const qc = useQueryClient()
  const rules = useQuery({ queryKey: ['connect', 'rules'], queryFn: () => api.call('GET /comms/yajur-connect/autoreplies') })
  const [match, setMatch] = useState<ConnectMatch>('contains')
  const [keyword, setKeyword] = useState('')
  const [text, setText] = useState('')
  const done = () => qc.invalidateQueries({ queryKey: ['connect', 'rules'] })
  const add = useMutation({
    mutationFn: () => api.call('POST /comms/yajur-connect/autoreplies', { body: { match_type: match, keyword, reply: text } }),
    onSuccess: () => { setKeyword(''); setText(''); done() },
  })
  const toggle = useMutation({
    mutationFn: (v: { id: string; enabled: boolean }) => api.call('PUT /comms/yajur-connect/autoreplies/{id}', { params: { id: v.id }, body: { enabled: v.enabled } }),
    onSuccess: done,
  })
  const remove = useMutation({
    mutationFn: (rid: string) => api.call('DELETE /comms/yajur-connect/autoreplies/{id}', { params: { id: rid } }),
    onSuccess: done,
  })
  return (
    <Card>
      <div className="space-y-4 p-4">
        <p className="text-[14px] text-muted-foreground">When a parent's message matches a keyword, this reply is queued at once. The first match in the list is used.</p>
        {rules.isLoading ? <Loading /> : rules.error ? <ErrorState error={rules.error} /> : (rules.data?.items ?? []).length === 0 ? (
          <p className="text-[14px] text-muted-foreground">No auto-replies yet.</p>
        ) : (
          <ul className="divide-y rounded-md border">
            {rules.data!.items.map((r) => (
              <li key={r.id} className="flex items-start gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="text-[14px]"><span className="text-muted-foreground">{MATCH_LABEL[r.match_type]}</span> <strong className="break-words">{r.keyword}</strong></div>
                  <div className="whitespace-pre-wrap break-words text-[14px]">{r.reply}</div>
                </div>
                <Switch on={r.enabled} onChange={(v) => toggle.mutate({ id: r.id, enabled: v })} label={`Use the reply for ${r.keyword}`} />
                <ConfirmButton variant="ghost" size="sm" tone="danger" question={`Delete the auto-reply for "${r.keyword}"?`} confirmLabel="Delete" onConfirm={() => remove.mutate(r.id)}>
                  Delete
                </ConfirmButton>
              </li>
            ))}
          </ul>
        )}
        <FormNotice error={toggle.error ?? remove.error} />
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <Field label="When the message">
            <Select value={match} onChange={(v) => setMatch(v as ConnectMatch)} options={(Object.keys(MATCH_LABEL) as ConnectMatch[]).map((k) => ({ value: k, label: MATCH_LABEL[k] }))} />
          </Field>
          <Field label="Keyword"><Input value={keyword} onChange={setKeyword} placeholder="fee" /></Field>
          <div className="sm:col-span-2">
            <Field label="Reply"><Textarea value={text} onChange={setText} rows={3} placeholder="The words the parent receives" /></Field>
          </div>
        </div>
        <FormNotice error={add.error} />
        <Button disabled={!keyword.trim() || !text.trim()} pending={add.isPending} onClick={() => add.mutate()}>Add auto-reply</Button>
      </div>
    </Card>
  )
}

/* Quick replies above the reply box, as the original Connect app has them:
   four built in, plus the school's own saved with "Save current". */
const BUILT_IN_REPLIES = ['Thank you 🙏', 'Office hours are 9 AM–4 PM.', 'Please visit the school office.', 'We will check and update you.']
function QuickReplies({ draft, setDraft }: { draft: string; setDraft: (t: string) => void }) {
  const qc = useQueryClient()
  const saved = useQuery({ queryKey: ['connect', 'quick-replies'], queryFn: () => api.call('GET /comms/yajur-connect/quick-replies'), staleTime: 300_000 })
  const add = useMutation({
    mutationFn: (text: string) => api.call('POST /comms/yajur-connect/quick-replies', { body: { text } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['connect', 'quick-replies'] }),
  })
  const del = useMutation({
    mutationFn: (id: string) => api.call('DELETE /comms/yajur-connect/quick-replies/{id}', { params: { id } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['connect', 'quick-replies'] }),
  })
  const chip = 'rounded-full border bg-card px-3 py-1 text-[13px] hover:bg-muted'
  const text = draft.trim()
  const known = [...BUILT_IN_REPLIES, ...(saved.data?.items ?? []).map((r) => r.text)]
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {BUILT_IN_REPLIES.map((r) => <button key={r} type="button" className={chip} onClick={() => setDraft(r)}>{r}</button>)}
      {(saved.data?.items ?? []).map((r) => (
        <span key={r.id} className="inline-flex max-w-full items-center rounded-full border bg-card text-[13px]">
          <button type="button" className="min-w-0 truncate py-1 ps-3 pe-1 hover:underline" onClick={() => setDraft(r.text)}>{r.text}</button>
          <button type="button" aria-label={`Remove quick reply ${r.text}`} className="grid size-7 shrink-0 place-items-center rounded-full hover:bg-muted" onClick={() => del.mutate(r.id)}><X className="size-3.5" aria-hidden /></button>
        </span>
      ))}
      <button type="button" className={cn(chip, 'text-muted-foreground')} disabled={!text || known.includes(text) || add.isPending}
        title={text ? undefined : 'Type a reply first, then save it'} onClick={() => add.mutate(text)}>+ Save current</button>
      {(add.error || del.error) && <FormNotice error={add.error ?? del.error} />}
    </div>
  )
}
