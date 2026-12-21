import { useEffect, useRef } from 'react'
import { useIsRestoring, useQueryClient } from '@tanstack/react-query'
import { wordsFor } from '@shared/live-areas'
import { api } from '@/lib/api'
import { useSession } from '@/lib/session'
import { useLiveStream } from '@/lib/live-stream'

/* Keeping every open screen current, without anybody pressing reload.

   A teacher marks the register at 9:05 and the parent's tab, open since
   breakfast, still showed yesterday: react-query holds what it fetched,
   refetchOnWindowFocus was off, and nothing on the page ever asked again. That
   was true of every screen in the product, and the answer people were given
   was "reload it".

   ONE POLL, NOT ONE PER SCREEN

   Putting refetchInterval on each query would mean a dozen requests a minute
   from a page showing a dozen cards, most of them fetching something that has
   not moved. This asks a single question — "has anything you can see changed?"
   — and only when the answer changes does it invalidate the cache, at which
   point every mounted query refetches itself because that is what react-query
   already does with a stale cache.

   So the cost of nothing happening is one small request every thirty seconds,
   and the cost of something happening is exactly the screens that are on show.

   NOT WHILE NOBODY IS LOOKING

   A tab in the background is a tab nobody is reading. Polling it wastes a
   phone's battery and a school's bandwidth for a screen that will be refreshed
   the moment it is looked at again — which the visibility handler below does,
   immediately, so coming back to a tab shows the current answer rather than a
   stale one. That claim was only half true until this file stopped merely
   skipping the work on a hidden tab and started stopping the timer as well.
*/

/* Thirty seconds, not ten.

   Ten was chosen when this was the only poll in the product; it was not, and
   the pair of them cost twelve requests a minute from every open tab, all day,
   for a school where most tabs are open and nobody is looking at them. What
   this poll actually buys is "the register a colleague marked appears without
   anybody reloading", and nobody notices the difference between hearing that
   ten seconds late and thirty. Coming back to a tab is still immediate, since
   the visibility handler asks straight away rather than waiting for a tick. */
const EVERY = 30_000
/* A family's phone asks once a minute. Families are most of a school's logins,
   and thousands left open asked more than the database could answer; a message
   or a notice still arrives at once through the stream (2026-12-21). */
const EVERY_FAMILY = 60_000

/* A tab open across a deploy is running yesterday's app.

   This is the other half of "why do I have to reload". The poll below keeps
   the DATA current, and it cannot keep the CODE current: a tab opened before
   a deploy carries the JavaScript of that moment for as long as it stays open,
   so a fix shipped at noon reaches somebody's open phone at bedtime, if ever.
   Every "you need to reload once" in this product's life has been this.

   THERE WERE TWO MECHANISMS FOR THIS, AND ONLY ONE OF THEM CAN WIN.

   This function used to fetch `/` on every focus, read the hashed bundle name
   out of the returned index.html, compare it to its own, and call
   `location.reload()` itself — while main.tsx was independently reloading on
   the service worker's `controllerchange`. Two reloads, two session flags,
   racing over the same event, and an extra document fetch every time anybody
   alt-tabbed back. Worse, the reload here could land while the old worker was
   still the controller, which serves the page the old build again and burns
   the guard flag on a reload that fixed nothing.

   So the deciding is left where it belongs — the worker knows what it has
   installed, and main.tsx owns the single reload — and all this does is give
   the browser the nudge it would otherwise not get: an open tab never asks for
   sw.js again on its own, which is exactly why a long-lived tab used to sit on
   an old build for ever. `update()` re-fetches the worker; if it is byte-
   different a new one installs, main.tsx tells it to take over, and its
   controllerchange handler does the one reload. If it is the same build, this
   costs one conditional request and nothing happens. */
function checkForNewBuild() {
  if (!('serviceWorker' in navigator)) return
  navigator.serviceWorker
    .getRegistration()
    .then((reg) => reg?.update())
    .catch(() => {
      /* Offline, or the server is mid-restart. The next focus asks again. */
    })
}

/* The families, by position in the revision. 'home', 'metric', 'attention'
   and 'portal' ride along with every part: the boards, the bento stat cells,
   the attention strip and the parent's overview all summarise whatever moved. */
const COMMON = ['home', 'metric', 'attention', 'portal', 'dashboard', 'student-profile', 'student-record']
const LIVE_WORDS: string[][] = [
  [...COMMON, 'attendance', 'absen', 'register'],
  [...COMMON, 'mark', 'exam', 'result', 'academics', 'grade'],
  [...COMMON, 'invoice', 'ledger', 'fee', 'finance', 'collection', 'defaulter', 'payment', 'receipt'],
  // A decision arrives as a notification (leave_decided): the applicant's own request list must refetch too.
  ['notification', 'attention', 'inbox', 'alert', 'leave'],
  [...COMMON, 'homework', 'lesson', 'academics', 'workflow'],
  [...COMMON, 'report', 'exam', 'result', 'academics'],
  [...COMMON, 'concession', 'ledger', 'fee', 'finance', 'approval', 'student-detail', 'pending-admission'],
  // Staff and salaries (Yajur, 2026-10-14): a new member of staff shows on every login.
  // A staff phone or email edited on one login shows on every other login and role (Yajur, 2026-10-27):
  // the user lists, sign-in rosters, profiles and people search carry the same number.
  ['employee', 'staff', 'salary', 'payroll', 'roster', 'people', 'hr', 'teacher',
    'admin-users', 'school-logins', 'login-roster', 'profile', 'subject-overview', 'directory', 'contact'],
  // The school calendar (Yajur, 2026-10-14): a holiday added or removed shows on every screen that draws one.
  [...COMMON, 'calendar', 'holiday', 'term', 'school-life', 'events', 'day'],
]

/** Position of the school's write number in the revision (live_changes.ts). */
const CHANGES = 9

const REV_KEY = 'erp-live-rev'
function readSavedRev(): string | null {
  try { return window.localStorage.getItem(REV_KEY) } catch { return null }
}
function saveRev(rev: string) {
  try { window.localStorage.setItem(REV_KEY, rev) } catch { /* private mode: the poll still works */ }
}

export function useLiveUpdates() {
  const qc = useQueryClient()
  /* Not before the cache restored from disk is in: an invalidation that lands
     first is overwritten by the older copy the restore writes back. */
  const restoring = useIsRestoring()
  /* The push half. The poll below is the fallback that also keeps the
     session's idle clock moving; the stream is what makes a message arrive
     in a second rather than half a minute. See lib/live-stream.ts. */
  useLiveStream()
  /* The last revision seen. A ref rather than state: nothing renders from it,
     and setting state here would re-run the effect and restart the timer on
     every tick. */
  const seen = useRef<string | null>(null)
  const timer = useRef<number | null>(null)
  const roles = useSession().user?.roles
  const every = useRef(EVERY)
  every.current = roles?.length && roles.every((r) => r === 'parent' || r === 'student') ? EVERY_FAMILY : EVERY

  useEffect(() => {
    if (restoring) return
    let stopped = false

    async function check() {
      if (stopped || document.hidden) return
      try {
        /* The tenth part is the school's write number (live_changes.ts): sent
           back, the server answers with the tables written since. */
        const since = (seen.current ?? readSavedRev() ?? '').split('|')[CHANGES] ?? ''
        const r = await api.get<{ rev: string; tables?: string[] | null }>(
          '/api/v1/portal/live' + (/^d+$/.test(since) ? `?since=${since}` : ''))
        if (stopped) return
        if (seen.current === null) {
          // The first answer is the baseline, not a change. Without this every
          // page load would throw away a cache it had just filled. But the
          // cache may have been restored from disk: compare with the revision
          // that cache was taken at, so a change made elsewhere while this
          // device was away still refreshes what moved (Yajur, 2026-10-27).
          seen.current = readSavedRev() ?? r.rev
        }
        saveRev(r.rev)
        if (r.rev !== seen.current) {
          const before = seen.current
          seen.current = r.rev
          /* ONLY WHAT MOVED. The revision is seven timestamps joined by '|',
             in the order live.go lists them: attendance, marks, invoices,
             notifications, homework, report cards, concessions. Each part
             that changed invalidates the queries whose key names something
             in its family -- matched by word rather than by an exact list, so
             a screen keyed 'fee-ledger' is caught without anybody remembering
             to register it. Everything used to be invalidated: on a screen
             with a board, a bell and an attention strip that was a dozen
             refetches for an attendance tick, each one a billed request. A
             part this code does not recognise still invalidates everything. */
          const was = (before ?? '').split('|')
          const now = r.rev.split('|')
          const words = new Set<string>()
          now.forEach((v, i) => {
            if (v === was[i]) return
            if (i === CHANGES) {
              /* Any table written by anybody since we last asked: its area's
                 words (shared/live-areas.ts). No list, or a table no area
                 knows, refetches every open query rather than miss one. */
              const ws = Array.isArray(r.tables) ? wordsFor(r.tables) : null
              if (ws === null) words.add('')
              else for (const w of ws) words.add(w)
              return
            }
            for (const w of LIVE_WORDS[i] ?? ['']) words.add(w)
          })
          /* One batch per answer, and only the queries on screen refetch now;
             the rest are marked stale and refetch when next shown. A query
             already loading is left to finish rather than restarted. */
          if (words.has('')) void qc.invalidateQueries({ refetchType: 'active' }, { cancelRefetch: false })
          else if (words.size > 0) {
            const list = [...words]
            void qc.invalidateQueries({
              refetchType: 'active',
              predicate: (q) =>
                q.queryKey.some((k) => typeof k === 'string' && list.some((w) => k.includes(w))),
            }, { cancelRefetch: false })
          }
        }
      } catch {
        /* A failed poll is not worth a message. The next one is thirty seconds
           away, and a signed-out session is about to be redirected anyway. */
      }
    }

    /* THE TIMER NOW ACTUALLY STOPS WHEN NOBODY IS LOOKING.

       The comment at the top of this file has always said a background tab is
       not polled, and `check` did return early on document.hidden — but the
       timer it returned into went on rescheduling itself for ever, so a tab
       left open overnight still woke up every ten seconds to decide to do
       nothing. On a phone that is the timer keeping the radio and the process
       alive, which is most of what the claim was meant to avoid. So the chain
       ends on hide and is started again on show, and the visibility handler
       asks its question immediately rather than waiting out a full interval. */
    const stop = () => {
      if (timer.current !== null) window.clearTimeout(timer.current)
      timer.current = null
    }
    const tick = () => {
      timer.current = null
      if (stopped || document.hidden) return
      void check()
      timer.current = window.setTimeout(tick, every.current)
    }
    const start = () => {
      if (stopped || document.hidden || timer.current !== null) return
      timer.current = window.setTimeout(tick, every.current)
    }
    /* At once on load, not thirty seconds in: a change made elsewhere while
       this device was away shows on the first screen drawn (Yajur, 2026-10-27). */
    void check()
    start()

    // Back to the tab: answer now, not on the next tick — and take the
    // opportunity to notice that the app itself has moved on.
    const onVisible = () => {
      if (document.hidden) {
        stop()
        return
      }
      void check()
      checkForNewBuild()
      start()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)

    return () => {
      stopped = true
      stop()
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
  }, [qc, restoring])
}
