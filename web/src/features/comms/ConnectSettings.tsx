/* Yajur Connect Settings, as fold-out sections like the original Connect app
   (owner, 2026-12-12). Each shows the ERP's own data and links to the ERP
   screen that changes it (Message channels, Account, Auto-replies).
   Earlier note: Yajur Connect Settings: read-only. How the school's WhatsApp is set up and
   how messages go out. Changing the connection, the test list or the guard is
   done in the messaging settings, not here. No token or id is ever shown. */
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Bot, ChevronDown, Clock, MessageCircle, PlugZap, RefreshCw, ShieldCheck, SlidersHorizontal, Store, UserCircle, type LucideIcon } from 'lucide-react'
import { api } from '@/lib/api'
import { Badge, Button, Card, ErrorState, Loading, Select, Switch, SEG_BAR, segClass } from '@/components/ui'
import { THEMES, useTheme, type Theme } from '@/lib/theme'
import { TEXT_SIZES, useAppearance, type TextSize } from '@/lib/appearance'
import { useSession } from '@/lib/session'
import { useFeatureHref } from '@/features/bento/bento-kit'
import { PersonAvatar } from '@/components/ChatScreen'
import { useConnectOverview } from './ConnectOverview'

export const CONNECTION: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral'; detail: string }> = {
  ready: { label: 'Connected', tone: 'success', detail: 'The school number and its access are stored. Messages go out through WhatsApp.' },
  incomplete: { label: 'Not finished', tone: 'warning', detail: 'The WhatsApp number or its access is missing. Messages cannot go out until it is completed.' },
  off: { label: 'Switched off', tone: 'danger', detail: 'WhatsApp is set up but switched off. No messages go out.' },
  not_set_up: { label: 'Not set up', tone: 'neutral', detail: 'No WhatsApp number is connected yet.' },
}

function Section({ icon: Icon, title, children, open = false }: { icon: LucideIcon; title: string; children: ReactNode; open?: boolean }) {
  return (
    <Card className="connect-lift overflow-hidden">
      <details open={open} className="group">
        <summary className="flex cursor-pointer list-none items-center gap-3 p-4 [&::-webkit-details-marker]:hidden">
          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted"><Icon className="size-[18px]" aria-hidden /></span>
          <span className="min-w-0 flex-1 text-[16px] font-medium">{title}</span>
          <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="min-w-0 space-y-2 px-4 pb-4 text-[14px] sm:ps-16">{children}</div>
      </details>
    </Card>
  )
}

/* The original app's Appearance & Preferences, wired to the ERP's own settings:
   theme (saved to the account), text size and haptics (this device). Nothing
   else from that section has a meaning here, so it is left out. */
const THEME_LABEL: Record<Theme, string> = { system: 'Match device', light: 'Light', dark: 'Dark' }
const TEXT_LABEL: Record<TextSize, string> = { small: 'Small', default: 'Default', large: 'Large', larger: 'Larger' }

function PrefRow({ label, hint, children }: { label: string; hint: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t py-3 first:border-t-0 first:pt-0">
      <div className="min-w-0 flex-1 basis-56">
        <div className="font-medium">{label}</div>
        <div className="text-[13px] text-muted-foreground">{hint}</div>
      </div>
      {children}
    </div>
  )
}

function Appearance() {
  const { theme, setTheme } = useTheme()
  const { appearance, set } = useAppearance()
  return (
    <div>
      <PrefRow label="Theme" hint="Saved to your account, so it follows you to other devices.">
        <div className={SEG_BAR} role="tablist" aria-label="Theme">
          {THEMES.map((k) => (
            <button key={k} type="button" role="tab" aria-selected={theme === k} className={segClass(theme === k)} onClick={() => setTheme(k)}>{THEME_LABEL[k]}</button>
          ))}
        </div>
      </PrefRow>
      <PrefRow label="Text size" hint="On this device, for every screen.">
        <div className="w-full sm:w-44">
          <Select value={appearance.text} onChange={(v) => set('text', v as TextSize)} options={TEXT_SIZES.map((k) => ({ value: k, label: TEXT_LABEL[k] }))} />
        </div>
      </PrefRow>
      <PrefRow label="Vibrate on tap" hint="A light tick when you press a button on a phone. On this device.">
        <Switch on={appearance.haptics !== 'off'} onChange={(v) => set('haptics', v ? 'on' : 'off')} label="Vibrate on tap" />
      </PrefRow>
    </div>
  )
}

export default function ConnectSettings({ goRules }: { goRules: () => void }) {
  const ov = useConnectOverview()
  const navigate = useNavigate()
  const session = useSession()
  const channels = useFeatureHref('institution_admin.channel_setup.message_channels')
  // Needs the send permission; without it only the count from the overview shows.
  const tests = useQuery({
    queryKey: ['connect', 'test-numbers'], retry: false,
    queryFn: () => api.call('GET /comms/yajur-connect/send/test-numbers'),
  })
  const tpls = useQuery({ queryKey: ['connect', 'send-templates'], queryFn: () => api.call('GET /comms/yajur-connect/send/templates'), staleTime: 60_000, retry: false })
  if (ov.isLoading) return <Loading />
  if (ov.error || !ov.data) return <ErrorState error={ov.error} onRetry={() => ov.refetch()} />
  const d = ov.data
  const conn = CONNECTION[d.connection] ?? CONNECTION.not_set_up
  const list = tests.data?.items ?? []
  const user = session.user
  const openChannels = channels ? <Button variant="secondary" size="sm" onClick={() => navigate(channels)}>Open Message channels</Button> : null

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Section icon={UserCircle} title="Account" open>
        <div className="flex flex-wrap items-center gap-3">
          <PersonAvatar name={user?.full_name ?? ''} size={48} />
          <div className="min-w-0 flex-1">
            <div className="font-medium">{user?.full_name}</div>
            {user?.roles?.length ? <div className="text-[13px] text-muted-foreground">{user.roles.map((r) => r.replace(/_/g, ' ')).join(', ')}</div> : null}
          </div>
          {!user?.day_code && <Button size="sm" onClick={() => navigate('/account')}>Change password</Button>}
        </div>
      </Section>

      <Section icon={SlidersHorizontal} title="Appearance & Preferences">
        <Appearance />
      </Section>

      <Section icon={MessageCircle} title="WhatsApp Numbers">
        <div><Badge tone={d.guard_on ? 'warning' : 'success'}>{d.guard_on ? 'Test list only' : 'All parents'}</Badge></div>
        <p className="text-muted-foreground">
          {d.guard_on
            ? 'Messages go only to the numbers on the test list. Messages to anyone else are held back.'
            : 'Messages go to every parent chosen. Parents who opted out are skipped.'}
        </p>
        <div className="font-medium">Test numbers</div>
        {list.length > 0
          ? <ul className="flex flex-col gap-1">
              {list.map((t) => (
                <li key={t.id} className="break-words"><span className="tabular-nums">{t.phone}</span>{t.label && <span className="text-muted-foreground">{` (${t.label})`}</span>}</li>
              ))}
            </ul>
          : <p className="text-muted-foreground">{d.test_numbers === 0 ? 'No test numbers yet.' : `${d.test_numbers} ${d.test_numbers === 1 ? 'number' : 'numbers'} on the test list.`}</p>}
        {openChannels}
      </Section>

      <Section icon={PlugZap} title="Meta WhatsApp Cloud API">
        <div><Badge tone={conn.tone}>{conn.label}</Badge></div>
        <p className="text-muted-foreground">{conn.detail} The access token and ids are kept in Message channels and never shown here.</p>
        {openChannels}
      </Section>

      <Section icon={Store} title="WhatsApp Business Profile">
        <p>Parents see messages from <b>{tpls.data?.school_name || 'the school'}</b>.</p>
        <p className="text-muted-foreground">The profile picture, description and address are set on the school's WhatsApp Business account at Meta.</p>
      </Section>

      <Section icon={RefreshCw} title="Contact Sync">
        <p className="text-muted-foreground">Students and parents are read live from the ERP's student records, so there is nothing to sync. Change a number on the student's record and Connect uses it at once.</p>
      </Section>

      <Section icon={ShieldCheck} title="Consent & Opt-outs">
        <p className="text-muted-foreground">A parent who opts out on WhatsApp is left out of every notice, and the number left out is shown before you send. Students &amp; parents marks them Opted out.</p>
      </Section>

      <Section icon={Bot} title="Auto-replies">
        <p className="text-muted-foreground">
          {d.autoreplies.total === 0
            ? 'No auto-replies yet.'
            : `${d.autoreplies.total} ${d.autoreplies.total === 1 ? 'rule' : 'rules'}, ${d.autoreplies.enabled} on. A parent's message with a set keyword gets the set reply.`}
        </p>
        <Button variant="secondary" size="sm" onClick={goRules}>Manage</Button>
      </Section>

      <Section icon={Clock} title="24-hour reply rule">
        <p className="text-muted-foreground">
          After a parent writes, you can reply in your own words for 24 hours. After that, WhatsApp only allows an approved template until the parent writes again.
        </p>
      </Section>
    </div>
  )
}
