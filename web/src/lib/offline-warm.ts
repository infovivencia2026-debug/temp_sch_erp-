import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { api, type List } from '@/lib/api'
import type { CatalogResponse } from '@/lib/catalog'
import { componentFor } from '@/features/registry'
import { preloadScreen } from '@/lib/screen'
import { isNavPending as navPending } from '@/lib/nav-pending'
import { isWarmFrame, warmScreens } from '@/lib/warm-frame'
import { featurePath } from '@/lib/catalog'

/* WARM WHAT THIS PERSON WILL NEED, WHILE THE SIGNAL IS STILL THERE.

   Offline used to mean "whatever you happened to open earlier". A parent who
   had never tapped Fees got a white screen on the bus; a teacher's register
   from this morning was cached but the timetable beside it was not. Both
   caches — the worker's chunk cache and the query cache on disk — only ever
   filled as a side effect of a visit.

   So, once the menu is known and the phone is idle and online, two things are
   fetched ahead of any tap:

     the CHUNKS of every screen on this person's own menu — not the 5MB build,
     just the entries they can actually open — so the worker's cache-first
     branch has them before the first offline navigation;

     for a family, the DATA of the four screens they open most: the children,
     each child's attendance, fees and wallet. These are the same query keys
     the screens use, so the screen finds them already warm.

   Idle and online only, once per sign-in, and bounded: this is a courtesy to
   the next dead spot, not a download manager. On a slow line it simply stops
   where it got to and tries again next time. */

/* Never alongside the first screen: the warm-up waits for the page's own load
   plus a few seconds, then for idle. On an 8s idle timeout it used to start
   while the dashboard's own chunks and reads were still arriving on 4G, and
   competed with them. Skipped altogether when the phone asks to save data or
   is on 2G, where prefetching a menu is the wrong use of the line. */
const idle = (fn: () => void) => {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection
  if (conn?.saveData || /2g/.test(conn?.effectiveType ?? '')) return
  const later = () => setTimeout(() => {
    if (w.requestIdleCallback) w.requestIdleCallback(fn, { timeout: 10000 })
    else fn()
  }, 5000)
  if (document.readyState === 'complete') later()
  else window.addEventListener('load', later, { once: true })
}

const CHUNK_BUDGET = 60

function nextIdle(): Promise<void> {
  const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
  return new Promise((resolve) => {
    const go = () => {
      if (navPending()) { window.setTimeout(go, 400); return }
      if (w.requestIdleCallback) w.requestIdleCallback(() => resolve(), { timeout: 3000 })
      else window.setTimeout(resolve, 200)
    }
    go()
  })
}
let warmedFor: string | null = null

interface Child { student_id: string }

/* THE SCREEN STARTS LOADING WHEN ITS LINK IS TOUCHED (owner, 2026-12-21).
   A press lasts about a tenth of a second before the tap counts, and a mouse
   rests on a link longer than that: the code is asked for then, so the screen
   is on its way before the page changes. Asking twice costs nothing. */
const byPath = new Map<string, object>()
let pressOn = false
function warmOnPress() {
  if (pressOn) return
  pressOn = true
  const at = (e: Event) => {
    const a = e.target instanceof Element ? e.target.closest('a[href^="/"]') : null
    const comp = a && byPath.get(a.getAttribute('href')!.split(/[?#]/)[0])
    if (comp) void preloadScreen(comp)
  }
  document.addEventListener('pointerdown', at, { capture: true, passive: true })
  document.addEventListener('pointerover', at, { capture: true, passive: true })
}

export function useOfflineWarm(catalog: CatalogResponse | undefined, userId: string | undefined) {
  const qc = useQueryClient()
  useEffect(() => {
    if (!catalog || !userId || isWarmFrame) return
    if (warmedFor === userId) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    warmedFor = userId

    // Every live, in-scope screen on the menu, de-duplicated by component.
    const seen = new Set<object>()
    const toLoad: object[] = []
    const paths: string[] = []
    let isParent = false
    for (const role of catalog.roles) {
      if (role.key === 'parent') isParent = true
      for (const section of role.sections) {
        for (const f of section.features) {
          if (!f.live || !f.in_scope) continue
          paths.push(featurePath(role.key, section.slug, f.slug))
          const comp = componentFor(f.key) as object | undefined
          if (comp) byPath.set(featurePath(role.key, section.slug, f.slug), comp)
          if (!comp || seen.has(comp)) continue
          seen.add(comp)
          toLoad.push(comp)
        }
      }
    }

    /* MAIL AND MESSAGES FIRST (owner, 2026-12-11: Mail blank offline on a
       fresh sign-in). The hidden copy goes through the menu one screen at a
       time, so whatever comes late in menu order was not saved yet when the
       signal went. The screens people open in a dead spot go to the front. */
    const first = (p: string) => (/inbox|mail|messag|chat/i.test(p) ? 0 : 1)
    const ordered = [...new Set(paths)].sort((a, b) => first(a) - first(b))

    warmOnPress()

    idle(async () => {
      /* Data before code: every screen's code is already saved by the service
         worker (erp-warm-all), so the hidden copy goes first. */
      if (navigator.onLine !== false) await warmScreens(userId, ordered.slice(0, 80), qc)
      // Chunks: a few at a time, so the warm never competes with a real tap.
      const queue = toLoad.slice(0, CHUNK_BUDGET)
      /* ONE AT A TIME, EACH IN ITS OWN IDLE MOMENT (2026-11-23).
         A fetched chunk is also EVALUATED on the main thread, and three at a
         time back to back measured as 250-600ms tasks on a throttled phone,
         landing exactly while somebody was tapping round the menu. Now each
         waits for an idle slot, and for any navigation to finish first. */
      while (queue.length && navigator.onLine !== false) {
        await nextIdle()
        await preloadScreen(queue.shift())
      }
      /* Every menu screen's data, through a hidden read-only copy of the app
         (lib/warm-frame.ts); then this tab takes in what it saved. */
      if (!isParent || navigator.onLine === false) return
      // Data: the family's four everyday screens, per child.
      try {
        const kids = await qc.fetchQuery({
          queryKey: ['portal-children'],
          queryFn: () => api.get<List<Child>>('/api/v1/portal/students'),
          staleTime: 5 * 60_000,
        })
        for (const k of (kids.items ?? []).slice(0, 4)) {
          const id = k.student_id
          await Promise.all([
            qc.prefetchQuery({
              queryKey: ['portal-attendance', id],
              queryFn: () => api.get(`/api/v1/portal/attendance?student_id=${id}`),
            }),
            qc.prefetchQuery({
              queryKey: ['portal-fees', id],
              queryFn: () => api.get(`/api/v1/portal/fees?student_id=${id}`),
            }),
            qc.prefetchQuery({
              queryKey: ['portal-wallet', id],
              queryFn: () => api.get(`/api/v1/fees/students/${id}/wallet`),
            }),
          ])
        }
      } catch {
        /* Offline mid-warm, or a screen this family cannot open: nothing to
           do, the next sign-in tries again. */
      }
    })
  }, [catalog, userId, qc])
}
