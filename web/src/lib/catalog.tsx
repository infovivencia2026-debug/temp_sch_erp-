import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLocation, useParams } from 'react-router-dom'
import { api } from './api'
import { WorkspaceLoading } from '@/components/WorkspaceLoading'
import { useSessionIfAny } from './session'
import { sidesOf, sliceForSide, type Side } from './side'
import { catalogSnapshotKey, readCatalogSnapshot, writeCatalogSnapshot } from './catalog-snapshot'
import type {
  CatalogFeature as ApiFeature, CatalogSection as ApiSection, CatalogRole as ApiRole, CatalogResponse,
} from '@shared/api'

/* The server decides what this user can see. The generated catalog.gen.ts is
   only a type/shape reference for the client — never the authority — so
   revoking a grant takes effect on next load with no client release. */

/* The shapes live in the contract (shared/api/catalog.ts); these names are
   what the shell has always imported. */
export type {
  CatalogFeature as ApiFeature, CatalogSection as ApiSection, CatalogRole as ApiRole, CatalogResponse,
} from '@shared/api'

const CatalogContext = createContext<CatalogResponse | null>(null)
const SideContext = createContext<{ side: Side; other: Side } | null>(null)

/** Parent or staff side for an account that holds both, else null (lib/side.ts). */
export function useSides() {
  return useContext(SideContext)
}

/* Whether the head is looking at the whole school or at their own desk.

   A principal holds every permission this product defines bar the two platform
   ones, so every screen already opens for them — what they lacked was a route
   to one that lives in somebody else's workspace. This is that route, and it
   is a mode rather than the default: thirteen workspaces in the switcher is
   not a day's work, it is an inspection.

   Remembered per browser, so a head who turned it on to check the fee counter
   does not find it off again after a reload — and it is off for everybody who
   has not asked, including the same head on their own machine tomorrow if they
   turn it off. */
const ALL_ROLES = 'erp.all_roles'

export function allRolesOn(): boolean {
  try {
    return localStorage.getItem(ALL_ROLES) === '1'
  } catch {
    // A browser that refuses storage gets the ordinary view, which is the
    // right thing to fall back to.
    return false
  }
}

export function setAllRoles(on: boolean) {
  try {
    if (on) localStorage.setItem(ALL_ROLES, '1')
    else localStorage.removeItem(ALL_ROLES)
  } catch {
    /* nothing to remember it in; the toggle lasts this page */
  }
  // The whole navigation is built from the catalogue, so it has to come again.
  window.location.reload()
}

/* Names the school reads that differ from the catalogue's (owner, 2026-10-27:
   "replace Inbox with Mail"). The slug stays, so links and grants are untouched. */
/* "Apply Student Leave" was cut to "Apply Student Lea…" in the parent menu
   (owner test, 2026-11-19); the screen holds absence and leave, so "Apply leave". */
const SHOWN_AS: Record<string, string> = { inbox: 'Mail', apply_student_leave: 'Apply leave', circulars_from_school: 'Announcements' }
function renamed(c: CatalogResponse): CatalogResponse {
  for (const r of c.roles) for (const s of r.sections ?? []) for (const f of s.features) if (SHOWN_AS[f.slug]) f.name = SHOWN_AS[f.slug]
  /* One "Take attendance" in the menu (owner, 2026-11-12): the whole-school
     grant still widens its class list, but is not a second menu item. */
  for (const r of c.roles) {
    const has = (r.sections ?? []).some((s) => s.features.some((f) => f.slug === 'take_attendance' && usable(f)))
    if (has) for (const s of r.sections ?? []) s.features = s.features.filter((f) => f.slug !== 'take_attendance_school')
  }
  return c
}

export function CatalogProvider({ children }: { children: ReactNode }) {
  const session = useSessionIfAny()
  const snapKey = catalogSnapshotKey(session?.user?.id, session?.institution?.id, allRolesOn())
  const { data, isLoading, isPending, isError, error, dataUpdatedAt, fetchStatus, refetch } = useQuery({
    queryKey: ['catalog', allRolesOn()],
    /* Last load's menu for this same person at this same school, painted at
       once and refetched at once (updated-at 0 is always stale). See
       lib/catalog-snapshot.ts. */
    initialData: () => readCatalogSnapshot(snapKey),
    initialDataUpdatedAt: 0,
    queryFn: () => api.call('GET /catalog', { query: { all_roles: allRolesOn() ? '1' : undefined } }).then(renamed),
    /* The menu is authority, not convenience: a feature just granted must show
       on the next load. That freshness comes from being EXCLUDED from the
       offline cache (App.tsx) — a full reload has no persisted copy, so it
       fetches fresh. Within a session it is cached for a short while so opening
       the command palette or navigating does not refetch the whole (large)
       catalogue every time, which was making Ctrl-K slow. */
    staleTime: 60_000,
  })
  const shown = useMemo(() => (data ? sliceForSide(data) : data), [data])
  const sides = useMemo(() => (data ? sidesOf(data) : null), [data])
  useEffect(() => {
    if (data && dataUpdatedAt > 0) writeCatalogSnapshot(snapKey, data)
  }, [data, dataUpdatedAt, snapKey])

  /* The workspace opening (components/WorkspaceLoading.tsx), the same one the
     cold load shows: this is the state a person sees every time a workspace
     loads -- after sign-in, on every school switch -- and it used to be the
     words "Loading workspace…" alone in the middle of a blank page. */
  /* NOT AN ERROR WHEN NOTHING FAILED (2026-10-12). A first load right after
     sign-in can have its catalogue request cancelled by the page change; the
     query is then pending with no data, no error and nothing in flight, and
     this screen said "Could not load your workspace" over a perfectly good
     session. That state now shows the loading screen and asks again. */
  useEffect(() => {
    if (isPending && !isError && fetchStatus === 'idle') void refetch()
  }, [isPending, isError, fetchStatus, refetch])
  if (isLoading || (isPending && !isError)) return <WorkspaceLoading />
  if (isError || !shown) {
    return (
      <div className="grid h-full place-items-center p-8 text-center">
        <div>
          <p className="text-[13px] text-destructive">
            {error instanceof Error ? error.message : 'Could not load your workspace.'}
          </p>
          <button
            onClick={() => location.reload()}
            className="mt-3 rounded-md bg-ink px-3 py-1.5 text-[13px] text-ink-foreground"
          >
            Retry
          </button>
        </div>
      </div>
    )
  }

  return <SideContext.Provider value={sides}><CatalogContext.Provider value={shown}>{children}</CatalogContext.Provider></SideContext.Provider>
}

export function useCatalog(): CatalogResponse {
  const ctx = useContext(CatalogContext)
  if (!ctx) throw new Error('useCatalog must be used inside CatalogProvider')
  return ctx
}

/** The catalogue if one is mounted, else null. For a component that lives
    inside every board -- the home-shortcut tiles -- and must render nothing,
    not throw, where a board is mounted without the app shell around it. */
export function useCatalogIfAny(): CatalogResponse | null {
  return useContext(CatalogContext)
}

/**
 * The role the CHROME should draw itself as: from the URL where the URL names
 * one the account holds, and otherwise the first role the account holds.
 *
 * The fallback is kept deliberately, and is only correct for chrome. Anything
 * choosing what to RENDER at a URL must use useResolvedRole below, which
 * refuses to substitute a workspace the address bar did not name. See the long
 * note under it for what the substitution used to do to a URL.
 */
export function useActiveRole(): ApiRole {
  /* Read from the address, not from route params.

     useParams only answers inside the route that declares :roleKey, and the
     Shell — which draws the sidebar, the workspace name and the whole
     navigation — renders OUTSIDE the route tree. So it always got undefined
     and fell back to roles[0].

     Invisible while everybody held one role. The moment a principal switched
     to Faculty the address bar said /faculty/… and the sidebar still said
     Institution Admin, with the principal's own menu under it: they had
     reached another workspace and could not see it.

     The first path segment is the workspace by construction — every screen is
     /role/section/feature — so reading it works wherever this hook is called
     from. */
  const catalog = useCatalog()
  // Both hooks called unconditionally: `??` would make the second one
  // conditional on the first's value, which React forbids.
  const { role } = useResolvedRole()
  return role ?? catalog.roles[0]
}

/* THE SAME QUESTION, ANSWERED HONESTLY, FOR THE ONE CALLER THAT ROUTES ON IT.

   useActiveRole above ends `?? catalog.roles[0]`, and for the chrome that is
   the right answer: the sidebar, the workspace switcher and the launcher all
   have to draw something, and drawing the account's first workspace is a
   better failure than drawing nothing. For anything that DECIDES WHAT TO
   RENDER it was the wrong answer, and it was wrong in the same shape as the
   feature-level bug fixed in useFeature below.

   What it did: the first path segment is the workspace by construction, so
   /faculty/anything on an account that holds only institution_admin found no
   match, fell to roles[0], and quietly activated Institution Admin. The
   address bar still read /faculty. The sidebar read Institution Admin. Every
   screen under it resolved against the principal's catalogue, so a link
   copied out of somebody else's workspace did not fail, it silently became a
   different workspace's screen with the original URL still on display. On a
   school mid-setup, whose catalogue is deliberately cut down, this is how a
   URL for a workspace nobody holds still rendered a working product and left
   the reader believing they were somewhere they were not.

   WHY useParams AND NOT THE PATH is the whole of the fix. The fallback is
   legitimate and must stay legitimate for "/" (Home picks roles[0] itself),
   for /account, for /go/..., and for the Shell, which renders OUTSIDE the
   route tree and would otherwise lose its sidebar the moment anybody typed an
   unknown first segment. All of those have no :roleKey, because none of them
   matched a route that declares one. Only the three catalogue routes do. So
   `roleKey` being present is exactly the statement "the URL explicitly named
   a workspace", and only then is refusing to substitute another one correct.

   Returning role: undefined here is what lets RoleIndex and FeatureRoute say
   so, the same way returning undefined from useFeature is what finally let
   "That feature is not in your workspace" appear on screen. */
export function useResolvedRole(): { role: ApiRole | undefined; named: boolean } {
  const { roleKey } = useParams()
  const { pathname } = useLocation()
  const catalog = useCatalog()
  return useMemo(() => {
    if (roleKey) {
      // Named outright. Held or refused; never swapped for another.
      return { role: catalog.roles.find((r) => r.key === roleKey), named: true }
    }
    /* Off the catalogue routes. Read the first segment anyway, because the
       Shell asks this question from outside the route tree and would
       otherwise always get the fallback and always draw the wrong sidebar --
       which is the bug the comment below was written for. */
    const fromPath = pathname.split('/').filter(Boolean)[0]
    return {
      role: catalog.roles.find((r) => r.key === fromPath) ?? catalog.roles[0],
      named: false,
    }
  }, [catalog.roles, roleKey, pathname])
}

/* Usable means built, and in the caller's scope.

   The catalogue carries every feature a role is granted, built or not, because
   the roadmap toggle needs them. Anything that *chooses* a feature on the
   user's behalf has to skip the unbuilt ones, or landing on a workspace drops
   you on a placeholder that nothing in the navigation would have offered. */
export function usable(f: ApiFeature) {
  return f.live && f.in_scope
}

/** The first feature a role can actually open, searched across its sections. */
export function firstUsable(role: ApiRole | undefined) {
  if (!role) return undefined
  for (const section of role.sections) {
    const feature = section.features.find(usable)
    if (feature) return { section, feature }
  }
  return undefined
}

/* What the navigation called the thing you are looking at.

   Screens name themselves in their own PageHead, and those names drifted from
   the menu: a principal clicked "Certificates & transfers" under Students and
   landed on a page whose breadcrumb read "Administration / Certificates".
   Three different names for one screen — the one in the menu, the one in the
   heading, and the one search matches on — and only the catalogue's is used by
   anything other than the eye.

   So a screen can ask what it was called. Deliberately exact and silent: no
   falling back to the first feature of the section the way `useFeature` does,
   because a wrong name confidently displayed is worse than the screen's own
   hard-coded one. A component reached from several catalogue entries — and
   most of these are — gets the right name for the entry that was opened,
   which is something a literal string in the file cannot do.

   Returns undefineds off a catalogue route (/account, an unknown role); the
   caller keeps its own words for that case. */
export function useRouteFeature(): { section?: ApiSection; feature?: ApiFeature } {
  const { sectionSlug, featureSlug } = useParams()
  /* The resolved role rather than the chrome's, for the same reason this hook
     is exact about slugs: a name borrowed from a workspace the URL did not
     name is a wrong name confidently displayed. */
  const { role } = useResolvedRole()
  return useMemo(() => {
    const section = role?.sections.find((s) => s.slug === sectionSlug)
    const feature = section?.features.find((f) => f.slug === featureSlug)
    return { section, feature }
  }, [role, sectionSlug, featureSlug])
}

/** Looks up a feature across the active role by section + feature slug. */
export function useFeature(sectionSlug?: string, featureSlug?: string) {
  /* AND THE ROLE HALF OF THE SAME BUG.

     This asked useActiveRole, which never returns undefined, so a URL naming
     an unheld workspace arrived here already silently rewritten to the
     account's own first workspace -- and every lookup below then succeeded
     against the wrong catalogue. useResolvedRole hands back undefined for a
     workspace the URL named and the account does not hold, and the guard on
     the next line turns that into the miss FeatureRoute already knows how to
     say out loud. */
  const { role } = useResolvedRole()
  return useMemo(() => {
    if (!role) return { section: undefined, feature: undefined }

    // An exact request is honoured as asked -- a bookmark to an unbuilt screen
    // should say so rather than silently landing somewhere else.
    if (sectionSlug && featureSlug) {
      const section = role.sections.find((s) => s.slug === sectionSlug)
      if (section) {
        const feature = section.features.find((f) => f.slug === featureSlug)
        if (feature) return { section, feature }
      }
    }

    /* AND AN EXACT REQUEST THAT MISSES IS ALSO HONOURED - AS A MISS.

       The comment above states the rule and the code below broke it. When both
       slugs were given and neither matched, this fell through to
       firstUsable(role) and returned the workspace's own front page. So a URL
       naming a feature the role does not hold rendered the dashboard, headed
       "Executive overview", while the address bar still read
       /finance/fees/take_fee_payment. Verified with a control: /zzz/zzz/zzz
       rendered the same dashboard.

       The cost was not only the wrong screen. FeatureRoute in App.tsx has an
       EmptyState reading "That feature is not in your workspace" that could
       never appear, because this hook and useActiveRole between them
       guaranteed something non-undefined for every input. The honest message
       was written, and was unreachable.

       Returning undefined here is what lets that message show. */
    if (sectionSlug && featureSlug) {
      /* A screen moved to another group keeps working from its old address
         (bookmarks, links in notifications): same role, same screen. */
      for (const section of role.sections) {
        const feature = section.features.find((f) => f.slug === featureSlug)
        if (feature) return { section, feature }
      }
      return { section: undefined, feature: undefined }
    }

    // Anything we choose ourselves lands on something that works.
    if (sectionSlug) {
      const section = role.sections.find((s) => s.slug === sectionSlug)
      const feature = section?.features.find(usable)
      if (section && feature) return { section, feature }
    }
    const first = firstUsable(role)
    if (first) return first
    return { section: role.sections[0], feature: undefined }
  }, [role, sectionSlug, featureSlug])
}

/** What a path is called, according to the catalogue.

    From the catalogue rather than from the rendered page, because a tab and a
    pane both need their label BEFORE the screen behind it has loaded; reading
    an <h1> would leave every freshly-opened one briefly blank and then jump.
    Falls back to the last path segment made readable, so a screen outside the
    catalogue — /account, say — is still named rather than shown as a URL. */
export function screenTitle(catalog: CatalogResponse, path: string): string {
  const [, roleKey, sectionSlug, featureSlug] = path.split('?')[0].split('/')
  for (const role of catalog.roles) {
    if (roleKey && role.key !== roleKey) continue
    for (const section of role.sections) {
      if (sectionSlug && section.slug !== sectionSlug) continue
      const f = section.features.find((x) => usable(x) && x.slug === featureSlug)
      if (f) return f.name
    }
  }
  const last = path.split('?')[0].split('/').filter(Boolean).pop() ?? 'Screen'
  return last.replace(/[-_]/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase())
}

/** Path helper so links are built in one place. */
export function featurePath(roleKey: string, sectionSlug: string, featureSlug: string) {
  return `/${roleKey}/${sectionSlug}/${featureSlug}`
}
