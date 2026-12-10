/* FULL OFFLINE: EVERY SCREEN'S DATA, NOT ONLY THE ONES OPENED (owner,
   2026-12-09).

   A screen's code is saved after install (sw-src.js, erp-warm-all), but its
   data is only saved once it has been opened online. Each screen asks the
   server in its own way, so rather than keep a second list of every screen's
   requests, a hidden copy of the app opens each menu screen once, in a frame
   nobody sees, and the answers land in the same per-person store.

   The hidden copy only READS. It cannot send, save, mark anything read or
   report screen visits: every write is refused in lib/api.ts, and the
   activity beacon, the live stream and the service worker stay off in it. */
import { dehydrate, hydrate, type DehydratedState, type QueryClient } from '@tanstack/react-query'

const FLAG = 'erp-warm'

/** True inside the hidden copy. Read once at load: its navigation drops the query. */
export const isWarmFrame: boolean = (() => {
  try {
    return window.top !== window && new URLSearchParams(window.location.search).has(FLAG)
  } catch {
    return false
  }
})()

interface WarmProbe { idle(): boolean; dump(): DehydratedState }

/** Inside the hidden copy: lets the page that opened it see when a screen has loaded. */
export function exposeWarmProbe(qc: QueryClient) {
  if (!isWarmFrame) return
  ;(window as unknown as { __erpWarm?: WarmProbe }).__erpWarm = { idle: () => qc.isFetching() === 0, dump: () => dehydrate(qc) }
}

const LAST = 'erp.warm.at:'
const EVERY_MS = 12 * 60 * 60 * 1000
const PER_SCREEN_MS = 15_000

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/* NEVER WHILE SOMEBODY IS USING THE APP (owner, 2026-12-10: Mail 'stuck').
   Each hidden screen reads from the same database as the screen in front of
   the person, and queued behind them. The copy starts only after a minute
   with no tap, key or scroll, and pauses between screens whenever they are
   back. */
const QUIET_MS = 60_000
let lastInput = Date.now()
if (typeof window !== 'undefined' && !isWarmFrame) {
  for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'] as const) {
    window.addEventListener(ev, () => { lastInput = Date.now() }, { passive: true, capture: true })
  }
}
export async function untilQuiet(): Promise<void> {
  while (Date.now() - lastInput < QUIET_MS || document.visibilityState !== 'visible') await wait(5_000)
}

/** Opens each path in a hidden frame, one at a time, at most twice a day per person. */
/* Hands the copy's answers straight to this tab's cache when it is done
   (going through the shared store lost them to this tab's own writes). */
export async function warmScreens(userId: string, paths: string[], into: QueryClient): Promise<boolean> {
  if (isWarmFrame || !paths.length) return false
  try {
    const last = Number(localStorage.getItem(LAST + userId) ?? 0)
    if (Date.now() - last < EVERY_MS) return false
  } catch { /* private mode: warm anyway */ }

  await untilQuiet()
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  frame.tabIndex = -1
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:1280px;height:800px;border:0;visibility:hidden;pointer-events:none'
  frame.src = paths[0] + (paths[0].includes('?') ? '&' : '?') + FLAG + '=1'
  document.body.appendChild(frame)
  try {
    await new Promise<void>((res) => { frame.onload = () => res(); setTimeout(res, 20_000) })
    const win = frame.contentWindow as (Window & { __erpWarm?: WarmProbe }) | null
    /* A screen's code loads first and its requests start after, so "nothing
       loading" right after the switch means "not started yet", not "done".
       Wait for the screen to have started, then for it to be quiet for a
       full second (found 2026-12-09: 80 screens in 160s, none saved). */
    const settle = async () => {
      const until = Date.now() + PER_SCREEN_MS
      await wait(2500)
      let quiet = 0
      while (Date.now() < until) {
        if (navigator.onLine === false) throw new Error('offline')
        quiet = win?.__erpWarm?.idle() ? quiet + 1 : 0
        if (quiet >= 4) return
        await wait(250)
      }
    }
    await settle()
    for (const p of paths.slice(1)) {
      if (!win || navigator.onLine === false) break
      await untilQuiet()
      win.history.replaceState(null, '', p)
      win.dispatchEvent(new PopStateEvent('popstate'))
      await settle()
    }
    const dump = win?.__erpWarm?.dump()
    if (dump) hydrate(into, dump)
    try { localStorage.setItem(LAST + userId, String(Date.now())) } catch { /* fine */ }
    return true
  } catch {
    return false
  } finally {
    frame.remove()
  }
}
