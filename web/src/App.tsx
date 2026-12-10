import { ApiError } from '@/lib/api'
import { staffLayoutOn } from '@/lib/staff-layout'
import { Suspense, lazy, useEffect, useMemo, type ReactNode } from 'react'
import { BrowserRouter, Routes, Route, Navigate, useParams, Link, useLocation } from 'react-router-dom'
import { useTabs } from '@/lib/tabs'
import { MutationCache, QueryClient, QueryClientProvider, defaultShouldDehydrateQuery, keepPreviousData, useIsFetching, useIsMutating, onlineManager } from '@tanstack/react-query'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import {
  indexedDbAvailable, perUserPersister, persistNamespace, PERSIST_MAX_AGE, forgetOtherPersisted,
} from '@/lib/query-persist-idb'
import { SessionProvider, useSession } from '@/lib/session'
/* Lazy: the public apply form is for visitors, and the account page (profile,
   security cards, growth, concerns) is opened from a menu — neither belongs in
   the chunk every signed-in screen waits for. */
const ApplyForm = lazy(() => import('@/features/public/ApplyForm'))
const ChooseSchool = lazy(() => import('@/features/public/ChooseSchool'))
const EnquireForm = lazy(() => import('@/features/public/EnquireForm'))
const WebsiteForm = lazy(() => import('@/features/public/WebsiteForm'))
const AccountPage = lazy(() => import('@/features/shared/Profile'))
/* Lazy like every feature screen: Settings pulls the whole settings window
   module behind it, which nobody needs until they open Settings. */
const loadSettings = () => import('@/features/bento/SettingsPage')
const SettingsPage = lazy(loadSettings)
/* Fetched once the app is idle, so the first tap on Settings shows the
   screen at once instead of waiting on the download (owner, 2026-11-28). */
if (typeof window !== 'undefined') {
  const idle = (window as Window & { requestIdleCallback?: (f: () => void) => void }).requestIdleCallback
  window.addEventListener('load', () => (idle ? idle(() => void loadSettings()) : setTimeout(() => void loadSettings(), 2000)), { once: true })
}
// A school group's combined report (Seller → School groups); the server decides who may read it.
const SectionIndex = lazy(() => import('@/features/shared/SectionIndex'))
const GroupReport = lazy(() => import('@/features/shared/GroupReport'))
const BillingSchool = lazy(() => import('@/features/seller/BillingSchool'))
const ConcernsPage = lazy(() => import('@/features/me/MyConcerns'))
// The Help Centre: every signed-in person of a school, outside the catalogue like /account.
const HelpCentre = lazy(() => import('@/features/help/HelpCentre'))
// The design reference sheet: platform admins, or ?elements=1. In no navigation.
const ElementsGallery = lazy(() => import('@/features/design/ElementsGallery'))
import {
  CatalogProvider, useCatalog, useResolvedRole, useFeature, featurePath, firstUsable,
} from '@/lib/catalog'
import { Shell } from '@/components/Shell'
import ChunkBoundary, { clearChunkReloadGuard } from '@/components/ChunkBoundary'
import { useLiveUpdates } from '@/lib/live'
import GoTo from '@/features/shared/GoTo'
import { PageHead, PageBody, EmptyState, UnavailableState, Button } from '@/components/ui'
import { SkeletonPage, SkeletonBoard } from '@/components/Skeleton'
import { ScreenSkeleton } from '@/features/portal/screen-state'
import { ParentHomeSkeleton } from '@/features/portal/skeletons'

import { componentFor } from '@/features/registry'
import { useActivityTracker, useScreenBeacon } from '@/lib/activity'
import { ToastHost } from './components/Toast'
import ReauthPrompt from '@/components/ReauthPrompt'
import NeedsAttention from '@/components/NeedsAttention'
import HomeExact from '@/features/principal/HomeExact'
import { I18nProvider } from '@/lib/i18n'
import { bootedOffline, rememberBootQueries } from '@/lib/offline-boot'
import { exposeWarmProbe } from '@/lib/warm-frame'
import { onSent } from '@/lib/outbox'
import { shell } from '@/lib/shell'
import { NavSettled, useNavPending } from '@/lib/nav-pending'

/* The stand-in while a screen's code loads, in the shape of that kind of
   screen: the parent's home or a parent screen (no breadcrumb, 22px title),
   a staff home board, or a staff page with its breadcrumb header. */
function routeSkeleton(key: string, home: boolean) {
  if (key === 'parent.home.dashboard') return <ParentHomeSkeleton delay={0} />
  if (key.startsWith('parent.') || key.startsWith('student.')) return <ScreenSkeleton delay={0} />
  if (home) return <SkeletonBoard delay={0} />
  return <SkeletonPage />
}

/* A hairline at the top of the window while anything is being fetched in the
   background, so kept-on-screen data never looks final while it is changing.
   Appears only after 150ms, so quick answers show nothing at all. */
function FetchBar() {
  /* Writes count too: a change already drawn optimistically (lib/optimistic)
     is still being saved, and this is where that shows. */
  const n = useIsFetching() + useIsMutating()
  const nav = useNavPending()
  return <div aria-hidden="true" className="fetch-bar" data-on={n > 0 || nav ? '' : undefined} data-nav={nav ? '' : undefined} />
}

/* WORK DONE CLEARS THE BELL AT ONCE (Yajur, 2026-10-24: the approved leave sat
   in the admin's notifications for 1-2 minutes). The server clears the row in
   the request that did the work (worker services/notification_done.ts), but the
   bell kept its cached list until it went stale. Every successful write now
   refetches the bell and the attention strip: one small request, and only
   while they are on screen. */
const mutationCache = new MutationCache({
  onSuccess: () => {
    void queryClient.invalidateQueries({ queryKey: ['notifications'] })
    void queryClient.invalidateQueries({ queryKey: ['attention'] })
  },
})

const queryClient = new QueryClient({
  mutationCache,
  defaultOptions: {
    queries: {
      /* Five minutes, because thirty seconds was answering a question this
         default does not have to answer.

         Almost everything behind these queries is reference data — classes,
         sections, subjects, fee heads, the catalogue — which changes a few
         times a year. Thirty seconds meant that any refetch trigger at all
         found the whole page stale and refetched the whole page. What keeps a
         screen current is not this number: it is the revision poll in
         lib/live.ts, which invalidates on the server saying something moved,
         and invalidation ignores staleTime entirely. So a longer default
         costs no freshness and stops the cache being thrown away on a timer
         nobody chose.

         Anything genuinely time-sensitive sets its own, and now has to: see
         the queries listed under refetchOnWindowFocus below. */
      staleTime: 5 * 60_000,
      /* NO FLASH ON A FILTER CHANGE (owner, 2026-09-29: "every dropdown makes
         the page reload"). Picking a section, a range, a class or a tab gives
         the query a new key, and with no data under that key the screen fell
         back to its skeleton -- the whole page blanked and came back, which
         reads as a reload. The last answer stays on screen until the new one
         lands; the thin bar at the top (FetchBar) says it is updating. */
      placeholderData: keepPreviousData,
      /* A DAY IN MEMORY, SO A DAY ON DISK.

         gcTime was the five-minute default. The offline persister can only
         write what the in-memory cache still holds, so a screen left five
         minutes ago was dropped from the blob and gone from the phone by the
         time the signal was — exactly the screen a parent wanted to read on
         the bus. A day keeps the working set for the persister without
         keeping it forever; the 7-day maxAge on disk is the outer bound. */
      gcTime: 24 * 60 * 60_000,
      /* OFF BY DEFAULT, ON WHERE IT IS EARNED.
       *
       * This was on for every query in the product, paired with the thirty-
       * second staleTime above, which made one alt-tab back into the window a
       * burst of refetches: /session, /catalog, /tour, /principal/dashboard,
       * /attention and whatever else the screen had mounted, measured at ten
       * requests for one focus event. Somebody switching between this and
       * their email a dozen times an hour paid that a dozen times, to learn
       * that the list of classes was still the list of classes.
       *
       * It was turned on for a real defect — a tab open since breakfast
       * showing yesterday's register — but that defect is what the revision
       * poll fixes, and it fixes it for a tab nobody has touched, which
       * focusing never would. What is left for focus to do is the handful of
       * things a person is watching in the moment and would notice being a
       * minute old, and those ask for it themselves:
       *
       *   ['notifications']   the bell, watched right after "I have sent it"
       *   ['attention']       "what needs me now", the first thing on Home
       *   ['transport-live']  where the buses are, right now
       *
       * Everything else is reference data, or carries its own refetchInterval
       * because it is a job or a queue, and neither needs this. */
      refetchOnWindowFocus: false,
      /* One retry, and none for a refusal. A 404 or 403 is an answer, not a
         blip: retrying it only holds the screen on its loading line for the
         backoff, which on a slow day was the whole difference between a
         student seeing "no record yet" at once and after twenty seconds. */
      retry: (count, err) =>
        count < 1 && !(err instanceof ApiError && err.status >= 400 && err.status < 500),
    },
  },
})

/* The offline layer's two hooks into the cache (lib/offline-boot.ts,
   lib/outbox.ts): the boot snapshot follows every fresh session/menu answer,
   and a queued write reaching the server refetches what is on screen, so the
   server's copy replaces the guess and any conflict shows as it really is. */
rememberBootQueries(queryClient)
exposeWarmProbe(queryClient)
/* Opened with no connection, the query library still assumed it was online
   (it only hears the offline EVENT, which never fires on a cold start), so
   every screen asked the network, failed and showed an error over its saved
   data. Start from the real state; saved screens then show their copy. */
if (typeof navigator !== 'undefined' && navigator.onLine === false) onlineManager.setOnline(false)
onSent(() => void queryClient.invalidateQueries())
/* The app-icon badge follows the bell's unread count (lib/shell.ts). */
queryClient.getQueryCache().subscribe((ev) => {
  if (ev.type !== 'updated' || ev.action.type !== 'success' || ev.query.queryKey[0] !== 'notifications') return
  const n = (ev.query.state.data as { unread?: number } | undefined)?.unread
  if (typeof n === 'number') shell()?.setBadge?.(n)
})
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (bootedOffline()) void queryClient.invalidateQueries({ queryKey: ['session'] })
  })
}

/** Sends the user to the first feature of their first role. */
function RoleIndex() {
  const { role } = useResolvedRole()
  if (!role) return <UnheldWorkspace />
  /* The first feature that actually opens, not the first one catalogued.

     Taking sections[0].features[0] meant a role whose first catalogued entry
     is unbuilt landed on a placeholder -- one the navigation would never have
     offered, since it hides unbuilt items. super_admin did exactly this. */
  const first = firstUsable(role)
  if (!first) {
    /* Two very different reasons for an empty workspace, and they used to read
       the same.

       A teacher with no section and no subject holds every grant their role
       carries and can reach none of it, because reach comes from assignments
       rather than from the role. Telling them "no screen is ready yet" blames
       the product for something the office has not done, and they wait for a
       release that will not fix it. Telling them who to ask takes about a day
       off that. */
    const built = role.sections.some((sec) => sec.features.some((f) => f.live))
    return built ? (
      <EmptyState
        title="No class assigned to you yet"
        body={
          'Everything in this workspace opens once you are made class teacher of a ' +
          'section or given a subject in one. Ask your principal or head of ' +
          'department to assign you, that is what decides which children you see, ' +
          'not your role.'
        }
      />
    ) : (
      <EmptyState title={role.name} body="No screen in this workspace is ready yet." />
    )
  }
  return <Navigate to={featurePath(role.key, first.section.slug, first.feature.slug)} replace />
}

/* AN ADDRESS THAT NAMES SOMEBODY ELSE'S WORKSPACE.

   Every catalogue URL begins with a role -- /faculty/..., /parent/... -- so an
   address outlives the account that made it. Signing in as a parent on a phone
   that last held a staff session, following a link copied from a colleague, or
   losing a role from your account all produce the same thing: a path naming a
   workspace this account does not hold.

   THIS USED TO STOP AND SAY SO, and the reasoning was decent: silently landing
   somebody on a different workspace than the one the URL named is a lie, and
   the version before that did exactly that without telling anybody.

   But a refusal is not the only honest answer, and on a phone it was the worst
   one available -- a wall, at the moment of signing in, in front of somebody
   who had done nothing wrong and had nowhere to press. A person opening this
   product wants their own work; an address left over from another session is
   not a request they made. So it takes them to their own dashboard, which is
   what "/" has always meant, and their own workspaces are the only ones the
   navigation offers from there.

   An account holding no grants at all is a different sentence and keeps its
   own: telling somebody their workspace "is not theirs" when they have none
   reads as a mistake on their part rather than a missing grant on the
   school's. */
function UnheldWorkspace() {
  const catalog = useCatalog()
  if (catalog.roles.length === 0) {
    return <EmptyState title="No workspace" body="Your account holds no feature grants yet." />
  }
  // replace, not push: Back must not return to an address that sends them
  // straight here again.
  return <Navigate to="/" replace />
}

function FeatureRoute() {
  const { sectionSlug, featureSlug } = useParams()
  const { role } = useResolvedRole()
  const session = useSession()
  const { section, feature } = useFeature(sectionSlug, featureSlug)
  const catalog = useCatalog()
  useScreenBeacon(feature?.key)
  useActivityTracker(feature?.key, !!session.modules?.some((m) => m.module === 'session_activity' && m.enabled))

  /* Checked before setup_required and before the feature message, because
     "this screen opens after setup" and "that feature is not in your
     workspace" both presume the workspace in the address is yours. Neither is
     true of a workspace you do not hold, and offering the setup button under
     the first of them sends somebody to a screen in a workspace they cannot
     reach. */
  if (!role) return <UnheldWorkspace />

  if (!section || !feature) {
    /* WHY IT IS MISSING, WHEN WE KNOW WHY.

       The catalogue sets setup_required while a school still owes a required
       setup step, and says in its own type comment that the reason most
       sections are absent "is said on screen rather than leaving somebody to
       wonder where the product went". Nothing read the flag: a principal whose
       school had no classes yet saw the menu fall from seventy features to
       four, with no sentence anywhere connecting the two.

       It matters most to a school on its first morning, which is the only
       morning this state exists, and the only one where losing confidence in
       the product costs it a customer. */
    if (catalog.setup_required) {
      return (
        <>
          <PageHead eyebrow="Not set up yet" title="This screen opens after setup" />
          <PageBody>
            <EmptyState
              title="The school is still being set up"
              body={
                'Most of the product stays out of the way until the basics are ' +
                'in: the classes, the sections, the subjects and at least one ' +
                'member of staff. Finish those and this screen, and the rest of ' +
                'the menu, appear on their own. Nothing here is missing or ' +
                'switched off.'
              }
              action={
                <Link to={featurePath(role.key, 'getting_started', 'school_setup')}>
                  <Button>Open setup</Button>
                </Link>
              }
            />
          </PageBody>
        </>
      )
    }
    return (
      <>
        <PageHead eyebrow="Not found" title="No such feature" />
        <PageBody>
          <EmptyState
            title="That feature is not in your workspace"
            body="It may not exist, or your role may not grant it."
          />
        </PageBody>
      </>
    )
  }

  // Holding the grant but having nothing behind it is a normal state, not an
  // error: a department head with no department, a teacher with no sections.
  if (!feature.in_scope) {
    return (
      <>
        <PageHead eyebrow={section.name} title={feature.name} description={feature.summary} />
        <PageBody>
          <UnavailableState
            title="Nothing in your scope"
            body={`You can use this feature, but no ${scopeNoun(feature.scope)} is assigned to your account yet.`}
          />
        </PageBody>
      </>
    )
  }

  const homeFirst = section.features[0]?.key === feature.key &&
    ((section.workspace === 'Home' && section.slug !== 'approvals' && section.slug !== 'getting_started') || section.slug === 'home' || section.slug === 'dashboard')
  /* With the school's staff layout on, every staff member's Home is today's
     timetable beside the notifications (Yajur, 2026-10-19: "this is for all
     staff of yajur school"). */
  const staffHome = homeFirst && staffLayoutOn(session, role.key)
  const Component = componentFor(staffHome ? 'faculty.home.todays_classes' : feature.key)
  const timetableHome = staffHome || feature.key === 'faculty.home.todays_classes'

  /* Every role's Home opens with the same question.

     Mounted here rather than inside each role's dashboard so that adding a
     role does not mean remembering to add its attention panel — and so the
     seven dashboards that already exist did not each grow their own slightly
     different version of it. The workspace is the trigger, not the component:
     a Home section is a Home section in all seventeen catalogues. */
  const isHome = (section.workspace === 'Home' && section.slug !== 'approvals' && section.slug !== 'getting_started') || section.slug === 'home' ||
    section.slug === 'dashboard'
  /* Only the Home landing page carries the greeting and "Needs your
     attention". Every other page in the Home section (My calendar, My work)
     drew the attention list at its foot too, which the owner did not want. */
  const homeLanding = isHome && section.features[0]?.key === feature.key

  if (!Component) {
    if (isHome) {
      return (
        <>
          <PageHead eyebrow={role.name} title="Home" />
          <PageBody>
            <NeedsAttention name={session.user?.full_name.split(" ")[0]} />
          </PageBody>
        </>
      )
    }
    return <CataloguedStub sectionName={section.name} feature={feature} />
  }

  /* The boundary sits outside Suspense on purpose.
   *
   * A lazy import that rejects — the usual cause being a deploy that replaced
   * the hashed chunk this tab still remembers — leaves Suspense showing its
   * fallback for ever. Inside the boundary the spinner is what renders, so the
   * error never reaches anything that could act on it; outside, it does. */
  // Cleared once something has rendered: the guard is meant to stop a loop
  // within one failure, not to spend the whole session used up by the first.
  useEffect(() => {
    clearChunkReloadGuard()
  }, [])

  return (
    /* Reset by the feature, so its error state cannot outlive the screen that
       caused it (one screen throwing used to wedge every screen after it).
       NOT keyed any more (2026-11-23, "when I open anything it gets stuck"):
       a key remounted this boundary and the Suspense inside it on every
       navigation, so every tap blanked to the skeleton even though the router
       navigates in a transition. Kept mounted, React holds the screen you are
       on until the next one can render, and the top bar shows it is coming. */
    <ChunkBoundary resetKey={feature.key}>
      {/* THE FALLBACK IS NOW THE SHAPE OF A SCREEN, NOT THE WORD "LOADING".
       *
       * This is the single most-seen loading state in the product: every
       * feature is a lazy import, so every navigation renders this before it
       * renders anything else. What it rendered was `<Loading />` -- the word
       * "Loading…" centred in an otherwise empty content area, with no
       * breadcrumb, no title and no card. Then the chunk landed and a whole
       * page appeared at once.
       *
       * Measured on a 390px viewport with the module request held open: the
       * one line of loading text sat at y=21, the real page's first line of
       * content came in at a different y, and the page went from 844px tall
       * to 2559px in one frame. Every navigation was a jump.
       *
       * `SkeletonPage` puts a breadcrumb-sized bar and a title-sized bar in
       * the exact padding and width `PageHead` uses, so the header does not
       * materialise out of nothing -- it resolves in place. It also waits
       * 220ms first, which means a chunk already in the browser cache (the
       * second visit to any screen, and every visit for anyone who has been
       * in the product for a minute) shows no loading state whatsoever. */}
      <Suspense fallback={homeLanding && feature.key !== 'parent.home.dashboard' && feature.key !== 'institution_admin.home.dashboard' && !feature.key.startsWith('student.')
        /* A staff home's top half is this same panel, which is already loaded:
           draw it (its own placeholder while it asks) instead of a generic
           board, so only the role's overview below waits for its code. */
        ? <PageBody width={timetableHome ? 'full' : undefined}><NeedsAttention name={session.user?.full_name.split(" ")[0]} attentionFirst={timetableHome || feature.key === 'student.home.my_day'} noAttention={timetableHome} /></PageBody>
        : routeSkeleton(feature.key, homeLanding)}>
        {/* The administrator's home, exactly as the owner drew it (2026-11-09). */}
        {homeLanding && feature.key === 'institution_admin.home.dashboard' && (
          <PageBody><HomeExact /></PageBody>
        )}
        {/* The parent's home as it was a month ago (owner, 2026-11-19): the
            child's own page, name and class at the top, not under the
            generic "needs your attention" shell. */}
        {homeLanding && feature.key === 'parent.home.dashboard' && <Component key={feature.key} />}
        {homeLanding && feature.key !== 'institution_admin.home.dashboard' && feature.key !== 'parent.home.dashboard' && (
          <PageBody width={timetableHome ? 'full' : undefined}>
            <NeedsAttention name={session.user?.full_name.split(" ")[0]} afterToday={<Component key={feature.key} />} attentionFirst={timetableHome || feature.key === 'student.home.my_day'} noAttention={timetableHome} />
          </PageBody>
        )}
        {/* Keyed by the feature, not just by the component.

            Several catalogue entries share one component — the funnel serves
            assign leads, campus visits and the waiting list; the applications
            ladder serves the forms and the verification queue. Without a key,
            walking from one to another keeps the same mounted instance and
            therefore its state: the tab it was on, the filter it had, the row
            it had open. Each screen carries a guard for that, and every screen
            added later would need to remember one. A key ends it at the
            router, where the change actually happens. */}
        {!homeLanding && <Component key={feature.key} />}
      </Suspense>
    </ChunkBoundary>
  )
}

function scopeNoun(scope: string) {
  switch (scope) {
    case 'campus': return 'campus'
    case 'department': return 'department'
    case 'assigned_classes': return 'class or subject'
    case 'self': return 'student record'
    case 'children': return 'child'
    default: return 'record'
  }
}

/**
 * Rendered for a feature that is in the catalog, permissioned and in scope,
 * but has no implementation yet. It states that plainly instead of showing
 * mock data — a fake dashboard is worse than an empty one, because nobody can
 * tell it is fake.
 */
function CataloguedStub({
  sectionName,
  feature,
}: {
  sectionName: string
  feature: { name: string; summary: string; scope: string; key: string }
}) {
  return (
    <>
      <PageHead eyebrow={sectionName} title={feature.name} description={feature.summary} />
      <PageBody>
        <UnavailableState
          title="Not available yet"
          body={`${feature.name} is set up for this workspace, but its screen has not been built. It is listed here rather than hidden so the workspace reflects the full specification.`}
          technical={[
            { label: 'Permission', value: feature.key },
            { label: 'Data scope', value: feature.scope },
          ]}
        />
      </PageBody>
    </>
  )
}

/** Lands on the user's first role. */
function Home() {
  const catalog = useCatalog()
  const first = catalog.roles[0]
  if (!first) {
    return <EmptyState title="No workspace" body="Your account holds no feature grants yet." />
  }
  return <Navigate to={`/${first.key}`} replace />
}

/* The route table, once, addressable at a path other than the browser's.

   `location` is what makes a split possible: a pane is this same table asked
   what lives at ITS path, so a pane and the ordinary screen are the same code
   resolving the same way. React Router puts the given location into context
   for everything below, so a screen inside a pane reading useLocation or
   useParams sees its own pane rather than the address bar. */
/* A SCREEN LEAVES THE WAY IT ARRIVED.

   The router swapped screens the instant the address changed: the old one
   was gone in the same frame the new one began its fade, so every navigation
   started with a blink of empty ground. The owner's words: no page should
   diminish abruptly; they should go naturally.

   The View Transitions API is the natural tool. The document is snapshotted
   as it is, the state change is committed, and the browser cross-fades the
   two snapshots on its own compositor -- index.css shapes that crossing: the
   leaving screen fades and settles a touch smaller while the arriving one
   settles in from a touch larger, both on the shell's own settle curve. The
   shell's chrome is in both snapshots unchanged, so it simply stays.

   This holds the PREVIOUS location until the snapshot is taken. flushSync
   inside the callback is what the API needs: the DOM must be in its new
   state when the callback resolves, not one render later. Browsers without
   the API, and people who asked for reduced motion, get the plain swap and
   the arrival fade they had. */
function RoutedScreen() {
  /* AN OPEN TAB KEEPS ITS PLACE (owner, 2026-10-14: "when i change anything
     in any feature ... when i came back from tab switching the changes i did
     are gone, that should not be gone like that").

     A tab was only ever an address. Switching one navigated, React unmounted
     the screen, and everything it was holding went with it -- half a form
     typed, boxes ticked, the inner tab you were reading, where you had
     scrolled to. The work was not saved anywhere because it was not finished;
     it simply stopped existing. On a strip whose whole promise is that you
     can look at something else and come back, that is the one thing it must
     not do.

     So every open tab is rendered, and the ones you are not looking at are
     hidden rather than thrown away. Coming back is the same component with
     the same state, not a fresh one -- which is also why this is done by
     keeping it mounted rather than by saving drafts somewhere: there is no
     guessing about which record a half-typed form belonged to, because it is
     the same form.

     The cost, paid knowingly: a hidden tab goes on running. Its queries
     refetch, anything live stays live. MAX_TABS caps that at eight, closing
     a tab ends it, and on a phone -- where there is no strip and `tabs` is
     empty -- nothing changes at all.

     A screen is still rendered for an address that is not a tab (settings,
     the account page), so those behave exactly as before. */
  const location = useLocation()
  const here = location.pathname + location.search + location.hash
  const { tabs } = useTabs()
  const onATab = tabs.some((t) => t.path === here)
  /* A SCREEN TYPED INTO IS NOT A NEW SCREEN (owner, 2026-10-15: "after
     entering a single letter I need to click again for the cursor, then
     type one more").

     The untracked page you are simply looking at -- not yet pinned as a
     tab -- used to be keyed by its full address, search string included. A
     live search box patches `?q=` into the URL on every keystroke (Student
     360's, and any screen built the same way), so `here` changed on every
     key: the old key vanished from this map, a brand new one took its
     place, and React mounted that page over again from nothing, taking the
     focus the browser was mid-keystroke in with it. One character landed,
     the box went cold, and typing the next one first had to click it awake.

     A tab, once opened, keeps the identity tabs.ts gives it on purpose --
     two different students open as two different tabs, by that file's own
     comment -- so a committed tab is still keyed by its full path. Only the
     single floating "whatever is on screen but not pinned" entry is keyed
     by the bare pathname, so typing into it updates the same mounted
     screen instead of replacing it; the full address, query included,
     still goes to AppRoutes so the search box's own state (read from the
     URL) is exactly as current as before. The rare page that is pinned as
     a tab with no query of its own would collide on that bare key, so it
     is only used when nothing already owns it. */
  const untrackedKey =
    !onATab && !tabs.some((t) => t.path === location.pathname) ? location.pathname : here
  const alive = onATab
    ? tabs.map((t) => ({ key: t.path, path: t.path }))
    : [...tabs.map((t) => ({ key: t.path, path: t.path })), { key: untrackedKey, path: here }]
  return (
    <>
      {alive.map(({ key, path }) => {
        const on = path === here
        return (
          /* `display: none` rather than unmounting: the subtree keeps its
             state but leaves the tab order and the accessibility tree, so
             nothing in a hidden tab can be tabbed into or read out. */
          <div key={key} style={on ? undefined : { display: 'none' }}>
            <AppRoutes location={path} />
          </div>
        )
      })}
    </>
  )
}

export function AppRoutes({ location }: { location?: string }) {
  return (
    <Routes location={location}>
      {/* Outside the catalogue on purpose. Every signed-in person
          has a name, a password and contact details, whatever their
          role — and only faculty had a catalogue entry for it, so
          eight roles out of nine could not reach the screen that
          already existed to change their own password. */}
      <Route path="/account" element={<Suspense fallback={<SkeletonPage />}><AccountPage /></Suspense>} />
      {/* Settings, as a destination rather than an overlay.

          The dock's four items read as a tab bar and three of them were
          destinations; Settings was a modal wearing a tab's clothes, which is
          why it had to push a history entry of its own to survive the phone's
          back gesture and why the dock could never draw it as current. See
          features/bento/SettingsPage.tsx for the whole argument, including why
          the desktop keeps the floating dialog.

          /settings, checked against the catalogue rather than assumed: none of
          the thirteen role keys is "settings", so this takes no workspace
          away, and a static segment outranks `/:roleKey` in React Router's
          matcher whatever order they are declared in. Declared beside /account
          because it is the same kind of route -- outside the catalogue,
          reachable by every signed-in person whatever their role. */}
      {/* Suspense of its own: SettingsPage is lazy and no boundary sits above
          the route table, so the first visit suspended during RoutedScreen's
          flushSync and React threw #426, blanking the app (phone dock cog). */}
      <Route path="/settings" element={<Suspense fallback={<SkeletonPage />}><SettingsPage /></Suspense>} />
      <Route path="/settings/:section" element={<Suspense fallback={<SkeletonPage />}><SettingsPage /></Suspense>} />
      {/* Early warnings: outside the catalogue like /settings; the server scopes the list to the caller. */}
      <Route path="/needs-attention" element={<Navigate to="/" replace />} />
      {/* Raising and following a concern: families to the office, staff to HR. Outside the catalogue like /account. */}
      <Route path="/concerns" element={<Suspense fallback={<SkeletonPage />}><ConcernsPage /></Suspense>} />
      <Route path="/help" element={<Suspense fallback={<SkeletonPage />}><HelpCentre /></Suspense>} />
      <Route path="/billing" element={<Suspense fallback={<SkeletonPage />}><BillingSchool /></Suspense>} />
      <Route path="/group-report" element={<Suspense fallback={<SkeletonPage />}><GroupReport /></Suspense>} />
      <Route path="/group-report/:groupId" element={<Suspense fallback={<SkeletonPage />}><GroupReport /></Suspense>} />
      <Route path="/design/elements" element={<Suspense fallback={<SkeletonPage />}><ElementsGallery /></Suspense>} />
      <Route path="/" element={<Home />} />
      {/* Role-agnostic links, for anything that is written down
          before anybody knows who will read it — a notification,
          mostly. See GoTo. */}
      <Route path="/go/:featureSlug" element={<GoTo />} />
      <Route path="/go/:sectionSlug/:featureSlug" element={<GoTo />} />
      <Route path="/:roleKey" element={<RoleIndex />} />
      <Route path="/:roleKey/:sectionSlug" element={<FeatureRoute />} />
      <Route path="/:roleKey/:sectionSlug/all-screens" element={<Suspense fallback={<SkeletonPage />}><SectionIndex /></Suspense>} />
      <Route path="/:roleKey/:sectionSlug/:featureSlug" element={<FeatureRoute />} />
      <Route path="*" element={<Home />} />
    </Routes>
  )
}

/* THE PUBLIC ADMISSION FORM, OUTSIDE EVERYTHING.

   Every screen below lives inside SessionProvider, which redirects to /login
   when there is no session, and inside Shell, which draws the dock and the
   sidebar. An applicant has no session and never will -- that is what a public
   form means -- so this path is decided before either of them mounts.

   Branching on the path rather than adding a Route inside the tree, because a
   Route inside SessionProvider is still inside SessionProvider: the redirect
   would fire before the route ever matched. This is the only thing in the
   product that renders without a session, and the narrowness of the test is
   what keeps it that way.

   The catalogue query and the i18n provider are skipped with them. Both need a
   session; neither has anything to say to a parent filling in one form.
*/
function isPublicPath(pathname: string) {
  return pathname.startsWith('/admissions/apply/') || pathname.startsWith('/admissions/enquire/') || pathname.startsWith('/f/') || pathname === '/start'
}

/* Nothing to draw: it exists so the poll lives inside the providers and dies
   with them, rather than being started from module scope and outliving a sign
   out. */
function Live() {
  useLiveUpdates()
  return null
}

/* PERSISTENCE, NAMESPACED BY WHO IS SIGNED IN.
 *
 * Mounted inside SessionProvider, so by the time it renders the identity is
 * known: /session has answered, the account is authenticated, and useSession
 * carries the user and their institution. That is exactly what the cache is
 * keyed on.
 *
 * The store the app reads and writes is `rq-cache:v1:<userId>:<institutionId>`
 * (see lib/query-persist-idb.ts). A different account on the same shared
 * device derives a different key and reads a separate store -- no
 * cross-account or cross-tenant leakage. Switching accounts changes the
 * `key` below, which REMOUNTS PersistQueryClientProvider against the new
 * namespace, so nothing of the previous user survives the switch in memory
 * either.
 *
 * Two ways out to the plain, in-memory provider (no persistence, app still
 * works): no user id yet, or IndexedDB unavailable/throwing on this browser
 * (private mode, disabled storage, an old WebView). The security invariant
 * holds in both -- with no persistence there is no store to leak. */
function PersistGate({ children }: { children: ReactNode }) {
  const session = useSession()
  const userId = session.user?.id
  const institutionId = session.institution?.id

  const namespace = userId ? persistNamespace(userId, institutionId) : ''
  // Only the signed-in person's answers stay on the device.
  useEffect(() => {
    if (namespace && indexedDbAvailable()) forgetOtherPersisted(namespace)
  }, [namespace])
  const persistOptions = useMemo(
    () =>
      userId
        ? {
            persister: perUserPersister(userId, institutionId),
            /* Same value as the key; if the stored namespace ever fails to
               match, the persisted cache is discarded rather than trusted. */
            /* ':2' threw away caches saved before the rule below kept only
               finished data: they held a half-loaded query whose restore
               threw ("promise.then is not a function") and left every
               screen loading. */
            buster: `${namespace}:2`,
            maxAge: PERSIST_MAX_AGE,
            /* Never persist the authority queries — identity, the menu, and the
               permission/role editors. Persisting them means a feature or
               permission just granted stays invisible until a stale copy ages
               out; keeping them out of the offline cache (they still cache in
               memory for the session) means a plain reload always reflects the
               current grants. Everything else is still persisted for offline. */
            dehydrateOptions: {
              /* Only finished data is saved (the library's own rule, kept
                 here). A query still loading would be saved with its request
                 written as an empty object, and restoring it threw on the
                 next start: the app stayed on the loading screen. */
              shouldDehydrateQuery: (query: Parameters<typeof defaultShouldDehydrateQuery>[0]) => {
                if (!defaultShouldDehydrateQuery(query)) return false
                const k = String(query.queryKey[0] ?? '')
                return ![
                  'session',
                  'catalog',
                  'user-permissions',
                  'permission-catalog',
                  'role-features',
                  'feature-catalog',
                  'role-grid',
                  'admin-roles',
                  // 'sections' gates which classes a person may mark/open; a
                  // just-granted whole-school reach must not be hidden by a
                  // stale empty list from the offline cache ("nothing in your
                  // scope"). Keep it out of offline so a reload fetches fresh.
                  'sections',
                  // The bell: a list restored from disk showed work already done (Yajur, 2026-10-24).
                  'notifications',
                ].includes(k)
              },
            },
          }
        : null,
    [userId, institutionId, namespace],
  )

  if (!userId || !persistOptions || !indexedDbAvailable()) {
    return <>{children}</>
  }

  return (
    <PersistQueryClientProvider
      key={namespace}
      client={queryClient}
      persistOptions={persistOptions}
    >
      {children}
    </PersistQueryClientProvider>
  )
}

export default function App() {
  if (typeof window !== 'undefined' && isPublicPath(window.location.pathname)) {
    return (
      <QueryClientProvider client={queryClient}>
        <BrowserRouter>
          <Routes>
            <Route path="/admissions/apply/:slug" element={<Suspense fallback={null}><ApplyForm /></Suspense>} />
            <Route path="/admissions/enquire/:slug" element={<Suspense fallback={null}><EnquireForm /></Suspense>} />
            <Route path="/f/:school/:form" element={<Suspense fallback={null}><WebsiteForm /></Suspense>} />
            <Route path="/start" element={<Suspense fallback={null}><ChooseSchool /></Suspense>} />
          </Routes>
        </BrowserRouter>
      </QueryClientProvider>
    )
  }

  return (
    <QueryClientProvider client={queryClient}>
      <FetchBar />
      <ToastHost>
        <ReauthPrompt />
      <BrowserRouter future={{ v7_startTransition: true }}>
        <NavSettled />
        <SessionProvider>
          {/* Per-user+institution IndexedDB persistence, once identity is
              known. Falls back to no persistence when IndexedDB is
              unavailable. See PersistGate. */}
          <PersistGate>
          <CatalogProvider>
            <I18nProvider>
            {/* Inside the session, because it asks a signed-in question. */}
            <Live />
            <Shell renderAt={(path) => <AppRoutes location={path} />}>
              <RoutedScreen />
            </Shell>
            </I18nProvider>
          </CatalogProvider>
          </PersistGate>
        </SessionProvider>
      </BrowserRouter>
    </ToastHost>
    </QueryClientProvider>
  )
}
