import { Suspense, createContext, lazy, useContext, useEffect, useState, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, type SessionResponse } from './api'
import { savedSession, wipeDevice } from './offline-boot'
import { setOutboxUser } from './outbox'
import { forgetCachedDataOnUserChange } from './sw-data'
import { adoptPersistedQueries, forgetEverythingOnSignOut } from './query-persist'
import { registerPushToken } from './push'
/* Both are seen by someone who is not yet in the app (a visitor on /, a first
   sign-in setting a password), so they load on their own, not with the shell. */
const SetYourPassword = lazy(() => import('@/features/shared/SetYourPassword'))
import { claimTabs, multitaskingAllowed, setMultitasking } from './tabs'
import { applyBrand, rememberSchoolMark } from './brand'
import { setPrintLetterhead } from './print'
import { WorkspaceLoading } from '@/components/WorkspaceLoading'

const SessionContext = createContext<SessionResponse | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const { data, isLoading, isError } = useQuery({
    queryKey: ['session'],
    /* With no network at all, the last session this device saw stands in
       (lib/offline-boot.ts) so the saved screens open; online, never. */
    queryFn: async () => {
      try {
        const s = await api.call('GET /session')
        if (s.wipe) await wipeDevice()
        return s
      } catch (e) {
        /* Any failure that is not a server answer (no connection, a timeout,
           a fetch that threw) falls back to the saved sign-in. */
        if (!(e instanceof ApiError) || e.status === 0) {
          const saved = await savedSession<SessionResponse>(queryClient)
          if (saved) return saved
        }
        throw e
      }
    },
    // The server answers 200 with {authenticated:false} rather than 401, so a
    // signed-out visitor is a normal result, not a retryable failure.
    retry: false,
    /* Runs even when the device says it is offline: the fallback above is
       what opens the app with no signal. Paused, it never ran (2026-12-10). */
    networkMode: 'always',
    /* Identity carries the permission set the whole app gates on. Freshness on
       reload comes from being EXCLUDED from the offline cache (App.tsx) — a full
       reload has no persisted copy and fetches fresh — so a just-changed grant
       is reflected without a stale copy deciding what this person may do. A short
       in-session staleTime avoids refetching identity on every navigation. */
    staleTime: 60_000,
    /* A reload is enough (Yajur, 2026-10-14: "after reloading it should
       come"). A permission granted a minute ago was invisible until the
       person signed out, because the restored cache still counted the old
       answer as fresh. Every page load asks once; navigation still does not. */
    refetchOnMount: 'always',
  })

  /* THE FIRST PAINT IS THE SHAPE OF THE APP, NOT THE WORD "LOADING".
   *
   * Every single visit passes through here: nothing renders until the session
   * request answers, and what it rendered was the word "Loading…" centred in
   * an empty white page. So the app opened blank, then blank with one word in
   * the middle of it, then — in one frame — a rail, a header, a dock and a
   * screen. On a cold connection that middle state is most of what anyone
   * sees of us.
   *
   * `SkeletonShell` drew the rail, the header bar, the dock and a page block
   * at the sizes the real ones use, so the wait read as the app arriving. It
   * is now the OPENING (components/WorkspaceLoading.tsx): the wordmark with a
   * light through it over three drifting aurora blobs, on the theme's own
   * ground, with the sentence in a live region for a screen reader. Shown for
   * this one request and nowhere else -- a screen change inside the app is a
   * screen change, not an opening -- and it stays 400ms past the answer,
   * marked `leaving`, so the app fades in under it rather than snapping.
   * Both hooks sit above the early returns, as every hook here must
   * (lib/hooks-order.test.ts). */
  const [opening, setOpening] = useState(true)
  useEffect(() => {
    if (isLoading) return
    const t = window.setTimeout(() => setOpening(false), 400)
    return () => window.clearTimeout(t)
  }, [isLoading])

  if (isLoading) return <WorkspaceLoading />
  if (isError || !data) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <div>
          <p className="text-sm text-muted-foreground">Could not reach the server.</p>
          <button
            onClick={() => location.reload()}
            className="mt-3 rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (!data.authenticated) {
    /* A session that has ended is the second of the three sign-out paths in
       lib/query-persist.ts: the parent's stored answers go before anybody is
       sent to /login, so whoever signs in next on this phone starts clean. */
    forgetEverythingOnSignOut()
    /* THE ROOT ADDRESS IS A FRONT DOOR, NOT A FORM.

       Everything used to go straight to /login. A school looking at the
       product for the first time was shown a username box before it had been
       told what it was signing in to, and so was a parent following a link
       somebody had shared. Nobody signs in to a thing they have not been told
       about.

       Only the root, and only when nothing was asked for: a person opening a
       link to a fee receipt wants the receipt, so any deeper address still
       goes to the form and comes back to where they were pointed, which is
       what `next` carries below. */
    /* Owner, 2026-10-16: "that link should open directly login page not
       this". The front-door page is no longer shown at the root: everyone
       arriving signed out goes straight to the sign-in form. */
    // Full navigation, not a client route: /login is server-rendered by the Go
    // binary and must mint the cookie itself.
    const next = encodeURIComponent(location.pathname + location.search)
    location.replace(`/login?next=${next}`)
    return null
  }

  // A school that has not paid still signs in -- being shut out of your own
  // attendance register because an invoice is late turns a billing problem
  // into a safeguarding one -- but it gets one screen instead of the app.
  // Rendered here rather than per route so there is no ordering in which a
  // module briefly appears before the notice replaces it.
  if (data.subscription && !data.subscription.active) {
    return <Locked session={data} />
  }

  /* A login issued in bulk starts on the person's own phone number, which is
     on the class list and in every other parent's phone. One screen until they
     replace it — above the app rather than inside it, so there is no route,
     no tab and no back button that reaches anything else. The API refuses the
     same requests regardless; this is the half that explains why. */
  if (data.user?.must_change_password) {
    return <Suspense fallback={null}><SetYourPassword signInName={data.user.full_name} /></Suspense>
  }

  /* The tab strip belongs to whoever is signed in.

     sessionStorage survives a sign-out — it is scoped to the browser tab, not
     to the login — so without this the next person on a shared front-desk
     machine inherits the last one's eight open screens. Claiming here rather
     than on the sign-out path because sign-out is a full navigation to the Go
     binary's /logout: there is no reliable moment for the SPA to tidy up on
     the way out, and the arrival of a session is the one moment that is
     certain.

     Not an effect: this runs during render, before any child reads the strip,
     so nobody sees the previous person's tabs even for a frame. claimTabs is
     idempotent for the same user, so a re-render costs nothing. */
  if (data.user) claimTabs(data.user.id)
  /* The school's "Tabs and split screen" switch, before anything draws the
     strip: off closes whatever this device still had open. */
  setMultitasking(multitaskingAllowed(data))
  /* And the outbox follows the same person for the same reason. A queue of
     unsent writes flushed under the next sign-in posts one teacher's register
     as another, to sections they may not even be scoped for. */
  setOutboxUser(data.user?.id)
  forgetCachedDataOnUserChange(data.user?.id)
  /* And the parent's last-seen answers are put back into the query cache --
     or thrown away, if they were somebody else's or this account is staff.
     During render for the same reason as claimTabs: CatalogProvider and every
     screen under it read the cache on their first render, and this has to be
     there before that render, not in an effect after it. */
  adoptPersistedQueries(queryClient, data.user)
  /* And the phone's push token is pointed at this person, so alerts written
     while the app is closed reach the phone that is signed in as them. */
  registerPushToken(data.user?.id)
  /* And the school's own colour is painted onto the primary family, so a
     branding colour that was saved but invisible now dresses every primary
     button, link, focus ring and active nav row. Cleared back to the theme
     for a school that has set none. During render for the same reason as the
     rest: it must be on the root before the first child paints. */
  applyBrand(data.institution?.primary_color, data.institution?.accent_color)
  if (data.institution) rememberSchoolMark(data.institution.display_name || data.institution.name, data.institution.logo_key)
  /* And the letterhead every printed document carries (lib/print.ts): the
     school's name as it brands itself, its tagline and logo, and who is
     printing. Set here for the same reason -- one place that knows the
     school, rather than every Print button asking. */
  setPrintLetterhead(
    data.institution
      ? {
          name: data.institution.display_name || data.institution.name,
          tagline: data.institution.tagline,
          logoKey: data.institution.logo_key,
          accent: data.institution.primary_color,
          address: data.institution.address,
          phone: data.institution.phone,
          email: data.institution.email,
          affiliation: data.institution.affiliation,
          printedBy: data.user?.full_name,
        }
      : null,
  )

  return (
    <SessionContext.Provider value={data}>
      {children}
      {opening && <WorkspaceLoading leaving />}
    </SessionContext.Provider>
  )
}

/**
 * The locked school.
 *
 * Deliberately not an error page. Nothing has failed and nothing is lost, and
 * saying so is the first thing a head teacher needs to read -- the second is
 * the single action that fixes it.
 */
function Locked({ session }: { session: SessionResponse }) {
  const sub = session.subscription!
  const school = session.institution?.name ?? 'This school'
  const heading =
    sub.code === 'expired' ? 'Your trial has ended'
    : sub.code === 'past_due' ? 'Your subscription is unpaid'
    : sub.code === 'suspended' ? 'This account is suspended'
    : sub.code === 'cancelled' ? 'This subscription was cancelled'
    : `${school} does not have a subscription`

  return (
    <div className="grid min-h-full place-items-center p-6">
      <div className="w-full max-w-lg rounded-xl border bg-card p-8 text-center">
        <h1 className="text-xl font-semibold">{heading}</h1>
        <p className="mt-3 text-sm text-muted-foreground">
          {sub.reason ?? 'Choose a plan to switch the system on.'}
        </p>
        <p className="mt-3 text-sm text-muted-foreground">
          Your data is safe and nothing has been deleted. Everything is exactly
          where you left it and comes straight back when the subscription is active.
        </p>

        {/* The button only a paying school gets past. It is the largest thing
            on the page because it is the only thing to do on it. */}
        <a
          href="/buy"
          className="mt-7 block rounded-xl bg-primary px-8 py-5 text-lg font-semibold text-primary-foreground"
        >
          {sub.code === 'none' || sub.code === 'expired' ? 'See plans and subscribe' : 'Settle and reactivate'}
        </a>

        <p className="mt-5 text-xs text-muted-foreground">
          Signed in as {session.user?.full_name}
          {sub.plan_name ? ` · last plan: ${sub.plan_name}` : ''}
        </p>
        <a href="/logout" className="mt-2 inline-block text-xs underline text-muted-foreground">
          Sign out
        </a>
      </div>
    </div>
  )
}

/** The session, or null outside SessionProvider (tests mount pieces bare). */
export function useSessionIfAny(): SessionResponse | null {
  return useContext(SessionContext)
}

export function useSession(): SessionResponse {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside SessionProvider')
  return ctx
}

// Permission checks are advisory in the client: they hide what the user cannot
// do. The server enforces the same keys on every route, so a tampered client
// gains nothing but a 403.
export function useCan() {
  const session = useSession()
  const set = new Set(session.permissions)
  return (perm: string) => session.user?.platform_admin === true || set.has(perm)
}
