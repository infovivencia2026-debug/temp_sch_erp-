import { useEffect, useState } from 'react'
import { BellOff } from 'lucide-react'
import { Button } from '@/components/ui'

/* NOTIFICATIONS ARE OFF ON THIS PHONE (owner, 2026-12-09: only 6 phones were
   getting them). Inside the app only, when the phone blocks its
   notifications: one line with the way to the switch. Checked again when the
   app comes back to the front, so it goes as soon as they are allowed.
   "Not now" hides it for a week on this phone. */
const SNOOZE = 'erp.notif.banner.snooze'

function blocked(): boolean {
  try {
    const s = window.ErpShell
    if (!s?.notificationsAllowed || !s.openNotificationSettings) return false
    return s.notificationsAllowed() === false
  } catch {
    return false
  }
}

function snoozed(): boolean {
  try {
    return Number(localStorage.getItem(SNOOZE) ?? 0) > Date.now()
  } catch {
    return false
  }
}

export function NotificationsBanner() {
  const [off, setOff] = useState(() => blocked() && !snoozed())
  useEffect(() => {
    const check = () => { if (document.visibilityState === 'visible') setOff(blocked() && !snoozed()) }
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [])
  if (!off) return null
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 border-b bg-muted/60 px-4 py-2 text-[13px] text-muted-foreground">
      <BellOff className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">Notifications are off on this phone. Turn them on to hear about messages, mail, fees and attendance.</span>
      <Button size="sm" variant="ghost" onClick={() => { try { localStorage.setItem(SNOOZE, String(Date.now() + 7 * 86400_000)) } catch { /* shows again next launch */ } setOff(false) }}>Not now</Button>
      <Button size="sm" onClick={() => window.ErpShell?.openNotificationSettings?.()}>Turn on</Button>
    </div>
  )
}

export default NotificationsBanner
