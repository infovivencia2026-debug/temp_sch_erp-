/* Yajur Connect Overview (worker/src/routes/comms/yajur_connect_overview.ts):
   the Connect home screen, laid out as the original Connect app's Overview
   (owner, 2026-12-12: "make it SAME like connect.yajur.org"): a greeting, the
   three tasks, the three school counts, recent replies, message delivery as a
   ring with four figures, upcoming events and the latest notices. */
import type { ComponentType, ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, ArrowUpRight, CalendarDays, CheckCheck, GraduationCap, Megaphone, MessageCircle, MessageSquare, NotebookPen, Send, Users } from 'lucide-react'
import type { ConnectRecipientStatus } from '@shared/api/feature_yajur_connect'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { Badge, ErrorState, Loading } from '@/components/ui'
import { PersonAvatar } from '@/components/ChatScreen'
import { cn, formatDate, formatDateTime } from '@/lib/utils'

export type ConnectTab = 'chats' | 'send' | 'campaigns' | 'log' | 'templates' | 'people' | 'workbooks' | 'events'

export interface ConnectOverviewData {
  parents: number
  students: number
  notices: number
  delivery: { sent: number; delivered: number; read: number; failed: number; pending: number }
  reply_count?: number
  replies: { id: string; name: string; student_name: string | null; preview: string; at: string; unread: number }[]
  campaigns: { id: string; name: string; audience_label: string; recipient_count: number; created_at: string; counts: Partial<Record<ConnectRecipientStatus, number>> }[]
  connection: 'ready' | 'incomplete' | 'off' | 'not_set_up'
  guard_on: boolean
  test_numbers: number
  autoreplies: { total: number; enabled: number }
}

export const useConnectOverview = () =>
  useQuery({ queryKey: ['connect', 'overview'], queryFn: () => api.get<ConnectOverviewData>('/api/v1/comms/yajur-connect/overview') })

const n = (v: number) => v.toLocaleString('en-IN')
/** As the original app's list: 12:01 pm today, Yesterday, then 10 Dec. */
function shortWhen(iso: string): string {
  const d = new Date(iso), now = new Date()
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' }).toLowerCase()
  const y = new Date(now); y.setDate(now.getDate() - 1)
  if (d.toDateString() === y.toDateString()) return 'Yesterday'
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })
}
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)
/* The one card shape on this screen: rounded, bordered, and it lifts on hover when it does something. */
const CARD = 'connect-lift rounded-[20px] border bg-card shadow-sm'
const LIFT = 'transition-[transform,box-shadow,border-color] duration-150 hover:-translate-y-0.5 hover:border-primary/40 hover:shadow-md motion-reduce:transition-none motion-reduce:hover:translate-y-0'

function Shortcut({ icon: Icon, title, detail, onClick, main = false }: { icon: ComponentType<{ className?: string }>; title: string; detail: string; onClick: () => void; main?: boolean }) {
  return (
    <button type="button" onClick={onClick}
      className={cn('group flex min-h-[76px] w-full items-center gap-3.5 p-4 text-left', CARD, LIFT, main && 'border-primary bg-primary text-primary-foreground hover:border-primary sm:col-span-2 xl:col-span-1')}>
      <span className={cn('grid size-11 shrink-0 place-items-center rounded-2xl', main ? 'bg-primary-foreground/15' : 'bg-primary/10 text-primary')}><Icon className="h-5 w-5" /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        <span className={cn('block text-sm', main ? 'opacity-85' : 'text-muted-foreground')}>{detail}</span>
      </span>
      <ArrowUpRight className={cn('h-5 w-5 shrink-0 self-start transition-transform group-hover:-translate-y-0.5 group-hover:translate-x-0.5', main ? 'opacity-80' : 'text-muted-foreground group-hover:text-primary')} />
    </button>
  )
}

function Count({ icon: Icon, tint, label, value, line, onClick }: { icon: ComponentType<{ className?: string }>; tint: string; label: string; value: string; line: string; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title={line} className="flex w-full min-w-0 items-center gap-3.5 p-4 text-left transition-colors hover:bg-primary/5">
      <span className={cn('grid size-11 shrink-0 place-items-center rounded-2xl', tint)}><Icon className="h-5 w-5" /></span>
      <span className="min-w-0">
        <span className="block text-[26px] font-extrabold leading-tight tabular-nums">{value}</span>
        <span className="block truncate text-sm text-muted-foreground">{label}</span>
      </span>
    </button>
  )
}

/* A card's title row as the original draws it: tinted icon, title, and a plain "Inbox →" link. */
function Panel({ icon: Icon, tint, title, action, onClick, children }: { icon: ComponentType<{ className?: string }>; tint: string; title: string; action: string; onClick: () => void; children: ReactNode }) {
  return (
    <section className={cn('flex min-w-0 flex-col overflow-hidden', CARD)}>
      <div className="flex items-center gap-3 px-[var(--card-pad)] pb-2 pt-[var(--card-pad)]">
        <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', tint)}><Icon className="h-[18px] w-[18px]" /></span>
        <h3 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{title}</h3>
        <button type="button" onClick={onClick} className="inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full px-2.5 text-[13px] font-medium text-primary transition-colors hover:bg-primary/10">
          {action}<ArrowRight className="size-3.5" aria-hidden />
        </button>
      </div>
      {children}
    </section>
  )
}

/* Delivered, read, failed and waiting as one ring, the total in the middle. */
function Donut({ parts, total }: { parts: { value: number; color: string }[]; total: number }) {
  const r = 42, c = 2 * Math.PI * r
  let at = 0
  return (
    <svg viewBox="0 0 100 100" className="size-[128px] shrink-0 -rotate-90" aria-hidden>
      <circle cx="50" cy="50" r={r} fill="none" stroke="hsl(var(--muted))" strokeWidth="10" />
      {total > 0 && parts.filter((p) => p.value > 0).map((p, i) => {
        const len = (p.value / total) * c
        const el = <circle key={i} cx="50" cy="50" r={r} fill="none" stroke={p.color} strokeWidth="10" strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-at} />
        at += len
        return el
      })}
    </svg>
  )
}

interface ConnectEventLite { id: string; name: string; on_date: string; who: string }

const hello = () => {
  const h = Number(new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }))
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export default function ConnectOverview({ go }: { go: (tab: ConnectTab, chatId?: string) => void }) {
  const q = useConnectOverview()
  const session = useSession()
  // Upcoming events; a role without the events screen just sees none.
  const ev = useQuery({ queryKey: ['connect', 'events'], retry: false, queryFn: () => api.get<{ items: ConnectEventLite[] }>('/api/v1/comms/yajur-connect/events') })
  if (q.isLoading) return <Loading />
  if (q.error || !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  const d = q.data, dl = d.delivery
  // message_log keeps one status per message, so a read message was also sent and delivered. Sent counts every message tried, as the original app does.
  const sent = dl.sent + dl.delivered + dl.read + dl.failed, delivered = dl.delivered + dl.read, read = dl.read
  const total = sent + dl.pending
  const lastNotice = d.campaigns[0]
  const name = session.user?.full_name ?? ''
  const events = (ev.data?.items ?? []).slice(0, 3)
  const unread = d.replies.reduce((a, r) => a + r.unread, 0)
  const figure = (label: string, value: number, tone: string, sub?: string) => (
    <button type="button" onClick={() => go('log')} className={cn('min-w-0 rounded-2xl border border-transparent bg-muted/60 px-3.5 py-2.5 text-left', LIFT)}>
      <span className={cn('block text-xl font-bold tabular-nums', tone)}>{n(value)}</span>
      <span className="block truncate text-[12.5px] text-muted-foreground">{label}{sub && ` · ${sub}`}</span>
    </button>
  )

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div>
        <h1 className="text-[clamp(22px,3vw,30px)] font-extrabold leading-tight tracking-[-0.01em]">{hello()}{name ? `, ${name}` : ''}</h1>
        <p className="mt-1 text-sm text-muted-foreground">Your school communication at a glance. Pick a task or catch up on recent activity.</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Shortcut main icon={Send} title="Send a notice" detail="Choose classes, preview and send" onClick={() => go('send')} />
        <Shortcut icon={MessageCircle} title="Reply to parents" detail={unread > 0 ? `${unread} new waiting` : 'Continue a conversation'} onClick={() => go('chats')} />
        <Shortcut icon={NotebookPen} title="Share workbooks" detail="The right photo, the right class" onClick={() => go('workbooks')} />
      </div>

      <div className={cn('grid grid-cols-1 divide-y overflow-hidden min-[480px]:grid-cols-3 min-[480px]:divide-x min-[480px]:divide-y-0', CARD)}>
        <Count icon={Users} tint="bg-info/15 text-info" label="Parent contacts" value={n(d.parents)} line="Parents with a phone number" onClick={() => go('people')} />
        <Count icon={GraduationCap} tint="bg-success/15 text-success" label="Students" value={n(d.students)} line="On the roll" onClick={() => go('people')} />
        <Count icon={Megaphone} tint="bg-primary/10 text-primary" label="Notices sent" value={n(d.notices)}
          line={lastNotice ? `Last on ${formatDateTime(lastNotice.created_at)}` : 'None yet'} onClick={() => go('campaigns')} />
      </div>

      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <Panel icon={MessageSquare} tint="bg-success/15 text-success" title="Recent Replies" action="Inbox" onClick={() => go('chats')}>
          {d.replies.length === 0
            ? <p className="px-[var(--card-pad)] pb-[var(--card-pad)] text-sm text-muted-foreground">No replies from parents yet.</p>
            : <ul className="divide-y px-2 pb-2">
                {d.replies.map((x) => (
                  <li key={x.id}>
                    <button type="button" onClick={() => go('chats', x.id)}
                      className="flex min-h-[60px] w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors hover:bg-primary/5">
                      <PersonAvatar name={x.name} size={40} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-semibold">{x.name}</span>
                        <span className="block truncate text-sm text-muted-foreground">{x.preview || (x.student_name ?? '')}</span>
                      </span>
                      <span className="flex shrink-0 flex-col items-end gap-1">
                        <span className="text-right text-xs text-muted-foreground">{shortWhen(x.at)}</span>
                        {x.unread > 0 && <Badge tone="success">{`${x.unread} new`}</Badge>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>}
        </Panel>

        <Panel icon={CheckCheck} tint="bg-success/15 text-success" title="Message Delivery" action="Logs" onClick={() => go('log')}>
          <div className="flex flex-wrap items-center gap-4 px-[var(--card-pad)] pb-2 pt-1">
            <div className="relative mx-auto grid place-items-center sm:mx-0">
              <Donut total={total} parts={[
                { value: dl.delivered, color: 'hsl(var(--success))' }, { value: read, color: 'hsl(var(--info))' },
                { value: dl.failed, color: 'hsl(var(--destructive))' }, { value: dl.pending + dl.sent, color: 'hsl(var(--muted-foreground) / .45)' },
              ]} />
              <span className="absolute text-center"><span className="block text-[20px] font-extrabold leading-none tabular-nums">{n(total)}</span><span className="text-[10.5px] uppercase tracking-wide text-muted-foreground">Total</span></span>
            </div>
            <div className="grid min-w-[200px] flex-1 grid-cols-2 gap-2">
              {figure('Sent', sent, '')}
              {figure('Delivered', delivered, 'text-success', sent ? `${pct(delivered, sent)}%` : undefined)}
              {figure('Read', read, 'text-info', sent ? `${pct(read, sent)}%` : undefined)}
              {figure('Failed', dl.failed, 'text-destructive', 'see why')}
            </div>
          </div>
          <div className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 px-[var(--card-pad)] pb-[var(--card-pad)] text-[12px] text-muted-foreground">
            <span className="inline-flex items-center gap-1"><i className="size-2 rounded-full bg-success" />Delivered</span>
            <span className="inline-flex items-center gap-1"><i className="size-2 rounded-full bg-info" />Read</span>
            <span className="inline-flex items-center gap-1"><i className="size-2 rounded-full bg-destructive" />Failed</span>
            <span className="inline-flex items-center gap-1"><i className="size-2 rounded-full bg-muted-foreground/45" />Pending</span>
            <span className="ml-auto">{n(dl.pending)} waiting to send{d.reply_count != null && ` · ${n(d.reply_count)} ${d.reply_count === 1 ? 'reply' : 'replies'}`}</span>
          </div>
        </Panel>

        <Panel icon={CalendarDays} tint="bg-warning/15 text-warning" title="Events" action="All" onClick={() => go('events')}>
          {events.length === 0
            ? <div className="mx-[var(--card-pad)] mb-[var(--card-pad)] grid place-items-center gap-1 rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
                <CalendarDays className="size-6" aria-hidden />No upcoming events
                <button type="button" onClick={() => go('events')} className="inline-flex min-h-9 items-center gap-1 font-semibold text-foreground hover:text-primary">Add an event<ArrowRight className="size-3.5" aria-hidden /></button>
              </div>
            : <ul className="divide-y px-2 pb-2">
                {events.map((e) => (
                  <li key={e.id}>
                    <button type="button" onClick={() => go('events')} className="flex min-h-[56px] w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors hover:bg-primary/5">
                      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-warning/15 text-warning"><CalendarDays className="size-5" aria-hidden /></span>
                      <span className="min-w-0 flex-1"><span className="block truncate font-semibold">{e.name}</span><span className="block truncate text-sm text-muted-foreground">{e.who}</span></span>
                      <span className="shrink-0 text-xs text-muted-foreground">{formatDate(e.on_date)}</span>
                    </button>
                  </li>
                ))}
              </ul>}
        </Panel>

        <Panel icon={Megaphone} tint="bg-warning/15 text-warning" title="Recent notices" action="All" onClick={() => go('campaigns')}>
          {d.campaigns.length === 0
            ? <p className="px-[var(--card-pad)] pb-[var(--card-pad)] text-sm text-muted-foreground">No notices sent yet.</p>
            : <ul className="space-y-2 px-[var(--card-pad)] pb-[var(--card-pad)]">
                {d.campaigns.map((w) => {
                  const missed = (w.counts.failed ?? 0) + (w.counts.blocked ?? 0) + (w.counts.queued ?? 0)
                  return (
                    <li key={w.id}>
                      <button type="button" onClick={() => go('campaigns')}
                        className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border px-3 py-2.5 text-left transition-colors hover:border-primary/40 hover:bg-primary/5">
                        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted"><Megaphone className="size-5" aria-hidden /></span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-semibold">{w.name}</span>
                          <span className="block truncate text-sm text-muted-foreground">
                            {[w.audience_label, `${n(w.recipient_count)} recipients`, formatDateTime(w.created_at)].filter(Boolean).join(' · ')}
                          </span>
                        </span>
                        <span className="flex flex-wrap gap-1">
                          <Badge tone="success">{`${n(Math.max(0, w.recipient_count - missed))}/${n(w.recipient_count)} sent`}</Badge>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>}
        </Panel>
      </div>
    </div>
  )
}
