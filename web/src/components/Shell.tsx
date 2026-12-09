import { lastTap } from '@/lib/launch-morph'
import { useAiFeature } from '@/components/ai/useAiStatus'
import { AssistantHeaderButton } from './assistant/AssistantHeaderButton'
import { Anchored } from './AnchoredPanel'
import { GlassIconButton } from '@/components/ui'
import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useNavigate, useParams } from 'react-router-dom'
import {
  Check, ChevronDown, LogOut, Menu, PanelLeftClose, PanelLeftOpen, Rows3,
  School, UserRound, X,
  Settings2,
} from 'lucide-react'
import { setSide } from '@/lib/side'
import {
  useCatalog, useActiveRole, featurePath, allRolesOn, useSides, type ApiSection,
} from '@/lib/catalog'
import Notifications from '@/components/Notifications'
import Outbox from '@/components/Outbox'
import ShareInbox from '@/components/ShareInbox'
import { LiveToasts } from '@/components/LiveToasts'
import { AnnouncementsBanner } from '@/features/seller/AnnouncementsBanner'
import { useOfflineWarm } from '@/lib/offline-warm'
import { sectionPath, useParentNavRole, viewMatches } from '@/features/portal/parent-nav'
/* Both are corner furniture, not the screen: the assistant (with its markdown,
   speech and import code) and the once-per-person tour load after the shell
   has painted, in their own chunks. */
const AssistantTab = lazy(() => import('@/components/AssistantTab').then((m) => ({ default: m.AssistantTab })))
const FirstRunTour = lazy(() => import('./FirstRunTour'))

/* True once the first screen has had its chance: a few seconds after mount and
   then the browser's next idle moment. The corner assistant and the first-run
   tour wait for it, so on a slow phone their code (and the import tools the
   assistant brings) never competes with the home's first figures. */
function useAfterFirstScreen(): boolean {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    const w = window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }
    const t = setTimeout(() => {
      if (w.requestIdleCallback) w.requestIdleCallback(() => setReady(true), { timeout: 3000 })
      else setReady(true)
    }, 2500)
    return () => clearTimeout(t)
  }, [])
  return ready
}
// A student's phone gets a five-tab bar (features/portal/student-kit.tsx).
import { CommandSearch } from './CommandSearch'
import { useSession } from '@/lib/session'
import { cn } from '@/lib/utils'
import { RoleGlyph } from '@/lib/role-face'
import { buzz } from '@/lib/haptics'
/* The layout switch and its routing seam. Both are new files; nothing the
   classic layout renders is changed by their presence, and with the switch
   left on 'classic' BentoOutlet renders its children unchanged.
   See docs/BENTO_UI_CONTRACT.md. */
import { LayoutSwitch } from '@/components/LayoutSwitch'
import { useRootReduceMotion } from '@/lib/motion'
import { YearSwitch } from '@/components/YearSwitch'
import { GroupReportLink } from '@/components/GroupReportLink'
import { InstitutionSwitch } from '@/components/InstitutionSwitch'
import { BentoOutlet } from '@/features/bento/BentoOutlet'
import TabStrip from '@/components/TabStrip'
import PaneArea from '@/components/PaneArea'
import { usePanes } from '@/lib/panes'
import { multitaskingAllowed } from '@/lib/tabs'
import { staffLayoutOn, staffSidebarOn } from '@/lib/staff-layout'
import { ComboTabs } from '@/components/StaffCombos'
import { NavScrollButton, StaffHeaderContent, StaffNavList, StaffPanelFoot, isHomeSection, useTodaySignIns } from '@/components/StaffShell'
import { BentoDock } from '@/features/bento/BentoDock'
import { useLayout } from '@/lib/layout'
import { useAppearance, DENSITIES } from '@/lib/appearance'
import { BentoSettings } from '@/features/bento/BentoSettings'
import { HelpButton, HelpEverywhere } from '@/features/help/HelpEntry'
import { hueFor, uniqueMarks } from '@/features/bento/BentoLauncher'
import { useViewport } from '@/lib/viewport'
import { useRootFlag } from '@/lib/root-flag'
import ScrollBox from '@/components/ScrollBox'

/* The "pulse" shell: a narrow inverted icon rail, a timeline column whose
   vertical hairline threads the section's features, and the content column
   under a sticky translucent header.

   The rail switches *role*; the timeline switches *feature within a section*.
   Keeping those on two axes is what stops a 419-feature catalog from becoming
   one unusable list. */

/* Icons were removed from navigation.

   Every label carried one, which meant thirty icons down the rail all saying
   "this is a menu item" and none of them distinguishing anything -- the label
   already did that. Icons stay where they aid recognition: the workspace mark,
   the topbar controls, status.  */

/* What the rail actually shows.

   Four rules, in the order they matter. Out of scope is hidden, not dimmed --
   a head of department who heads no department, a guardian with no linked
   child; the permission is real, the workspace is simply empty, and an empty
   workspace is not a menu entry. Optional never appears. Advanced appears on
   request. Unbuilt appears on request. */
/* A FEW OF FACULTY'S OWN ITEMS ARE A CLASS TEACHER'S, NOT EVERY TEACHER'S
   (owner, 2026-10-16, testing a subject-teacher login: "why does a subject
   teacher have attendance... let me remove that... no need of student360...
   no need of report card also... after class teacher is selected their role
   gets class teacher features").

   The catalogue hands every "Faculty / Teacher" login the same menu, because
   it is generated per ROLE and has no idea which of a school's sections any
   one teacher actually runs. Building a second, switchable workspace for
   that would have split one teacher's day across two tabs for no reason --
   the fix the owner asked for the moment they saw it ("after class teacher
   is selected there role get class teacher features") is that assigning the
   existing Class Teacher role (Logins & access → Change roles) simply
   widens this SAME menu, because permissions already union across every role
   a person holds (worker/src/identity.ts). So each of these items additionally
   requires the one RBAC permission that already exists for it and that
   "Faculty" no longer carries on its own (see internal/rbac/rbac.go) -- a
   subject teacher never sees them; a class teacher, holding both roles,
   does, in the one menu they have always had. */
const CLASS_TEACHER_ONLY: Record<string, string> = {
  'faculty.attendance.take_attendance': 'academics.attendance.write',
  'faculty.attendance.take_attendance_school': 'academics.attendance.write',
  'faculty.attendance.attendance_correction': 'academics.attendance.write',
  'faculty.attendance.absentee_followup': 'academics.attendance.read',
  'faculty.attendance.student_absentees': 'academics.attendance.read',
  'faculty.attendance.offline_attendance_diary_capture': 'academics.attendance.write',
  'faculty.my_classes.class_360': 'academics.class360.view',
  'faculty.my_classes.student_details': 'academics.class360.view',
  'faculty.marks_report_cards.report_cards': 'academics.reportcards.generate',
  // "No need for a subject teacher" (owner, 2026-10-16): a parent's child's
  // leave is approved by the class teacher, not by whoever teaches one of
  // their subjects.
  'faculty.my_profile.student_leave_requests': 'academics.class360.view',
  // The same for a head of department (owner, 2026-10-19): Take attendance only when they run a class.
  'hod.attendance.take_attendance': 'academics.attendance.write',
  // Subject overview only for the people the principal made a subject's head (owner, 2026-10-19).
  'hod.academics.subject_overview': 'academics.subject_head',
}
function visibleFeatures(section: ApiSection, showPlanned: boolean, showAdvanced: boolean, perms: ReadonlySet<string>) {
  return section.features.filter(
    (f) =>
      f.in_scope &&
      (f.live || showPlanned) &&
      f.tier !== 'optional' &&
      (f.tier !== 'advanced' || showAdvanced) &&
      (!CLASS_TEACHER_ONLY[f.key] || perms.has(CLASS_TEACHER_ONLY[f.key])),
  )
}

interface Workspace {
  slug: string
  name: string
  sections: ApiSection[]
}

/* Groups the role's sections into the workspaces the rail lists.

   The server sends a flat list of sections, each labelled with its workspace,
   because nesting them would have meant changing every feature key to carry a
   fourth level -- and a feature key is a seeded grant and a saved bookmark,
   not just a string. */
function workspacesFor(
  role: { sections: ApiSection[] } | undefined,
  showPlanned: boolean,
  showAdvanced: boolean,
  perms: ReadonlySet<string>,
): Workspace[] {
  if (!role) return []
  const out: Workspace[] = []
  const index = new Map<string, Workspace>()
  for (const section of role.sections) {
    if (visibleFeatures(section, showPlanned, showAdvanced, perms).length === 0) continue
    const name = section.workspace || section.name
    let ws = index.get(name)
    if (!ws) {
      ws = { slug: slugify(name), name, sections: [] }
      index.set(name, ws)
      out.push(ws)
    }
    ws.sections.push(section)
  }
  return out
}

/* One navigation item, at one of two depths.

   Parent 10px, child 28px. Indentation carries the hierarchy that a connector
   spine used to draw -- the spine made the sidebar read as a file explorer,
   and a file explorer is a thing you browse rather than a place you work. */
/* Chrome type answers the text-size slider, like everything else.

   The slider moves `--font-scale`, which reaches the product through
   `html { font-size }` — and therefore reaches rem, and nothing else. The
   sidebar, the topbar and the workspace names are all written in exact pixels
   on purpose (a nav label is chrome; it should not reflow when a table decides
   it wants larger figures), so the one place in the product somebody looks
   first was the one place the setting did nothing.

   calc against the same variable rather than a switch to rem: the sizes stay
   the considered values they are, and they move when asked. */
function navItem(active: boolean, depth: 0 | 1, dim = false) {
  return cn(
    // The row grows with its type, or larger text is set in a 36px box and
    // clipped by it. min-height rather than height for the same reason: a
    // two-line label at 116% has to be allowed to be two lines.
    'relative flex min-h-[calc(36px*var(--font-scale,1))] items-center gap-2 rounded-[10px] pr-2',
    /* THE SAME SIZE AS THE PAGE IT NAVIGATES.

       13.5 against a 14px body is not a hierarchy, it is a half-pixel nobody
       chose: the sidebar simply read as slightly squinted next to the screen
       beside it, and at the default scale on a wide monitor the names of the
       school's own sections were the smallest ordinary text in the product.

       A navigation item is a destination, not a caption. It carries the same
       weight as the words it takes you to. */
    'py-1 text-[calc(14px*var(--font-scale,1))]',
    'transition-colors',
    depth === 0 ? 'pl-2.5' : 'pl-7',
    /* A NAV ITEM IS TEXT UNTIL IT IS POINTED AT.

       The active item was a filled white card with a shadow — a raised button
       sitting in a column of plain words, which is more emphasis than "you are
       here" needs and enough to make the item beside it look disabled by
       comparison. The mark at the left edge and a half-step of weight say the
       same thing without lifting anything off the page.

       Hover is where the surface appears, and only there: a wash and a
       darkening of the ink, so pointing at a row shows it can be pressed. That
       is the whole button — it is drawn by the cursor and put away after. */
    /* Owner's side-panel design (2026-10-24): the item you are on is an
       accent tint with accent ink, the same as the staff panel. */
    active
      ? 'bg-primary/10 font-semibold text-primary'
      : dim
        // Unbuilt, and only on screen because the roadmap toggle is on. A
        // lighter weight says so without a chip beside every second label.
        ? 'text-muted-foreground/70 hover:bg-surface-hover hover:text-secondary-foreground'
        : 'text-secondary-foreground hover:bg-surface-hover hover:text-foreground',
  )
}

/* Navigation labels optimise for scanning; the page says the full thing.

   "Staff ID Card Printing" is the catalogue's name and belongs on the screen
   it opens. In a column of thirty links, the words that distinguish it are
   "staff ID cards" and everything else is read and discarded. */
const LABEL_TRIM = [
  / Management$/i, / Configuration$/i, / Register$/i, / Generation$/i,
  / Printing$/i, / Tracking$/i, / Entry$/i, / Setup$/i, / Engine$/i,
  /^Staff /i, /^Student /i, /^Annual /i, /^Digital /i, /^Automated /i,
]

function shortLabel(name: string) {
  if (name.length <= 24) return name
  let out = name
  for (const re of LABEL_TRIM) {
    const next = out.replace(re, '')
    if (next.trim().length >= 6) out = next.trim()
    if (out.length <= 24) break
  }
  return out
}

function slugify(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')
}

export function Shell({
  children,
  renderAt,
}: {
  children: ReactNode
  /** Renders the router at an arbitrary path, for a split work area. Optional
      so the shell still stands up in a test that only wants the chrome. */
  renderAt?: (path: string) => ReactNode
}) {
  const botOn = useAiFeature('assistant_bot')
  /* The header frosts only once the work area has scrolled (index.css .chrome):
     at the top it is the page itself, no stripe (owner, 2026-11-20). One
     listener at capture, so whichever element scrolls (main, a pane) counts. */
  useEffect(() => {
    const root = document.documentElement
    const read = () => {
      const m = document.querySelector<HTMLElement>('[data-app-scroll]')
      const y = Math.max(window.scrollY, m?.scrollTop ?? 0)
      root.toggleAttribute('data-scrolled', y > 2)
    }
    read()
    document.addEventListener('scroll', read, { capture: true, passive: true })
    return () => { document.removeEventListener('scroll', read, { capture: true }); root.removeAttribute('data-scrolled') }
  }, [])
  /* Where the last press landed, for the iOS-style launch: Settings grows out
     of the button that opened it (owner, 2026-10-08). See bento-theme.css. */
  useEffect(() => {
    const at = (e: PointerEvent) => {
      lastTap.x = e.clientX + 'px'
      lastTap.y = e.clientY + 'px'
    }
    document.addEventListener('pointerdown', at, true)
    return () => document.removeEventListener('pointerdown', at, true)
  }, [])
  /* A rail icon's name, floating on top of the page: on a tap (phones have no
     hover) and on mouse hover. Drawn in the body, not inside the rail -- the
     rail scrolls, so a label inside it was clipped to a scrap under the icon
     and the name never showed (owner, 2026-10-08). */
  useEffect(() => {
    let timer = 0
    const show = (el: HTMLElement, ms: number) => {
      document.getElementById('rail-tap-tip')?.remove()
      window.clearTimeout(timer)
      const r = el.getBoundingClientRect()
      const tip = document.createElement('div')
      tip.id = 'rail-tap-tip'
      tip.textContent = el.getAttribute('data-tip') ?? ''
      tip.style.cssText = `position:fixed;left:${r.right + 10}px;top:${r.top + r.height / 2}px;transform:translateY(-50%);z-index:2147483000;padding:5px 10px;border-radius:8px;font-size:13px;font-weight:600;background:hsl(var(--foreground));color:hsl(var(--background));box-shadow:0 6px 18px rgba(0,0,0,.18);pointer-events:none;white-space:nowrap`
      document.body.appendChild(tip)
      if (ms) timer = window.setTimeout(() => tip.remove(), ms)
    }
    const rail = (e: Event) => (e.target as Element | null)?.closest?.('.rail-item') as HTMLElement | null
    const onDown = (e: PointerEvent) => { const el = rail(e); if (el && e.pointerType !== 'mouse') show(el, 1500) }
    const onOver = (e: PointerEvent) => { const el = rail(e); if (el && e.pointerType === 'mouse' && el.getAttribute('data-tip')) show(el, 0) }
    const onOut = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || !rail(e)) return
      const to = (e.relatedTarget as Element | null)?.closest?.('.rail-item')
      if (to !== rail(e)) document.getElementById('rail-tap-tip')?.remove()
    }
    const hide = () => document.getElementById('rail-tap-tip')?.remove()
    document.addEventListener('pointerdown', onDown, true)
    document.addEventListener('pointerover', onOver, true)
    document.addEventListener('pointerout', onOut, true)
    window.addEventListener('scroll', hide, true)
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      document.removeEventListener('pointerover', onOver, true)
      document.removeEventListener('pointerout', onOut, true)
      window.removeEventListener('scroll', hide, true)
    }
  }, [])
  const catalog = useCatalog()
  const sides = useSides()
  const session = useSession()
  const later = useAfterFirstScreen()
  /* Fetch this person's own screens and, for a family, their everyday data
     while the phone is idle and online — so the next dead spot still paints.
     See lib/offline-warm.ts. */
  useOfflineWarm(catalog, session.user?.id, session.institution?.id)
  /* The parent's menu as the owner laid it out (features/portal/parent-nav.ts). */
  const role = useParentNavRole(useActiveRole())
  /* Whether this person may look into every office in the building. Held by
     the principal, and the reason the workspace menu opens for somebody with a
     single workspace. */
  const canSeeEveryRole =
    allRolesOn() || catalog.roles.some((r) => r.key === 'institution_admin')
  const { paths } = usePanes()
  // A split work area scrolls per pane, so the shell's own scroller has to
  // stand down — two bars for one gesture move the wrong thing.
  const split = paths.length > 1
  const navigate = useNavigate()
  const location = useLocation()
  const { sectionSlug } = useParams()
  const [navOpen, setNavOpen] = useState(false)
  /* Which of the three device shapes this is. The one place in the shell that
     asks; every other responsive decision here is a Tailwind variant keyed to
     the same two numbers. */
  const viewport = useViewport()
  const asideRef = useRef<HTMLElement>(null)
  /* The menu starts moving from the tap itself (owner, 2026-11-28: "opens
     suddenly"). On a slow phone the staff shell took ~100ms to re-render
     before the first frame moved, then the slide lost frames to that render.
     Now the tap sets the end position straight on the aside, the browser
     starts the (compositor) slide on the next frame, and React catches up a
     frame later, by which time the slide no longer needs the main thread. */
  const navTimer = useRef(0)
  const navFrame = useRef(0)
  const setNav = (open: boolean) => {
    const el = asideRef.current
    window.clearTimeout(navTimer.current)
    cancelAnimationFrame(navFrame.current)
    document.documentElement.toggleAttribute('data-nav-open', open)
    if (open === navOpen) {
      if (el) { el.style.transform = ''; el.style.visibility = '' }
      return
    }
    if (el && window.matchMedia('(max-width: 767.98px)').matches) {
      el.style.visibility = open ? 'visible' : ''
      el.style.transform = open ? 'translate(0px, 0px)' : 'translate(-100%, 0px)'
      navFrame.current = requestAnimationFrame(() => { navTimer.current = window.setTimeout(() => setNavOpen(open), 0) })
      return
    }
    setNavOpen(open)
  }
  useLayoutEffect(() => {
    const el = asideRef.current
    if (el) { el.style.transform = ''; el.style.visibility = '' }
    document.documentElement.toggleAttribute('data-nav-open', navOpen)
  }, [navOpen])

  /* THE SCHOOL'S NAME IN THE BROWSER TAB, AND ITS ICON.

     The tab said "XULO" on every screen a parent or a clerk had open,
     which is the product's name, not the school's -- the one piece of the
     vendor that showed through on every single page. The title follows the
     session now: the school's own name, its display name where it has set
     one, and the product's name only for platform staff who have no school.

     The favicon follows too, where the school has uploaded one. Both are
     restored to the product's on sign-out, because the login page belongs to
     nobody in particular. */
  const brandName =
    session.institution?.display_name?.trim() ||
    session.institution?.name ||
    'XULO'
  /* No favicon uploaded: the school's logo instead of the product's mark
     (owner, 2026-11-04: Yajur's tab showed XULO). */
  const faviconKey = session.institution?.favicon_key || session.institution?.logo_key
  useEffect(() => {
    const prevTitle = document.title
    document.title = brandName
    let restoreIcon: (() => void) | undefined
    if (faviconKey) {
      /* Every icon link, so whichever size the browser picks shows the school's logo (owner, 2026-11-24). */
      let links = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]'))
      if (!links.length) {
        const l = document.createElement('link')
        l.rel = 'icon'
        document.head.appendChild(l)
        links = [l]
      }
      const prev = links.map((l) => ({ href: l.href, type: l.type }))
      for (const l of links) {
        l.href = `/api/v1/files/${faviconKey}?inline=1`
        l.removeAttribute('type')
      }
      /* Remembered so index.html shows the school's icon from the first paint
         next time, not the product's mark first (owner, 2026-12-01). */
      try { localStorage.setItem('school-favicon', `/api/v1/files/${faviconKey}?inline=1`) } catch { /* private mode */ }
      restoreIcon = () => {
        links.forEach((l, i) => {
          l.href = prev[i].href
          if (prev[i].type) l.type = prev[i].type
        })
      }
    }
    return () => {
      document.title = prevTitle
      restoreIcon?.()
    }
  }, [brandName, faviconKey])
  /* Where focus goes back to when the drawer closes. Held in a ref rather than
     read from document.activeElement at close time, because by then focus is
     inside the drawer that is about to be removed. */
  const openerRef = useRef<HTMLButtonElement>(null)
  const [switcherOpen, setSwitcherOpen] = useState(false)
  const switcherRef = useRef<HTMLButtonElement>(null)
  /* Escape closes the workspace switcher, as it closes every other menu. The
     scrim handled a click outside; the keyboard had no way out. */
  useEffect(() => {
    if (!switcherOpen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSwitcherOpen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [switcherOpen])
  const scopeLine = useScopeLine()
  // Most catalogued features have no screen yet. Hiding them by default keeps
  // a role's navigation to what actually works, with one line to reveal the
  // rest — honest without burying the six live items under forty dead ones.
  /* Only what works, unless you ask.

     Listing all 53 catalogued entries put a teacher's fifteen working screens
     among thirty-eight marked "soon" — honest about the roadmap and useless as
     navigation, because finding the thing you came for meant reading past the
     things you cannot use. A menu is for getting somewhere.

     The roadmap is still one click away for anyone evaluating the product
     rather than working in it, and the choice is remembered. */
  /* Unbuilt features are never listed.

     There used to be a "Coming later" switch at the foot of the rail that
     revealed catalogued-but-unwritten screens. It answered a question the team
     has and a school does not: a principal does not want to be shown the
     things they cannot use, and every one of them opens onto a placeholder.
     The catalogue still records them and DEFERRED.md still explains them —
     that is where the answer belongs. */
  const showPlanned = false

  /* Advanced tools are off by default and remembered once revealed.

     An accountant who has found the Tally export has found it for good; a
     class teacher who never opens the ICSE gradebook variant never sees it.
     Same storage pattern as the roadmap toggle, deliberately: one habit to
     learn, not two. */
  const [showAdvanced] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('erp.showAdvanced') ?? 'false') as boolean
    } catch {
      return false
    }
  })
  /* One section open at a time, by default.

     Every section expanded at once is the same problem as listing unbuilt
     features: a wall to read rather than a menu to use. The section you are in
     opens; the rest stay shut until you click them, and then they stay open
     because you asked. */
  /* Whether the rail is put away, remembered per device.

     A preference about how much of the screen this person wants given to
     navigation, on the machine they are sitting at — not an account setting.
     Somebody working on a laptop and a desk monitor wants different answers on
     each, and syncing it would make the small screen dictate to the large one.

     Read synchronously on first render so a reload does not show the rail for
     a frame and then snatch it away. */
  const [railHidden, setRailHidden] = useState(() => {
    try {
      return localStorage.getItem('erp.rail') === 'hidden'
    } catch {
      return false
    }
  })
  const toggleRail = (hidden: boolean) => {
    setRailHidden(hidden)
    try {
      localStorage.setItem('erp.rail', hidden ? 'hidden' : 'shown')
    } catch {
      /* private browsing: the choice lasts the session, which is enough */
    }
  }

  /* Which workspace the rail has selected.

     Undefined means "follow the page", which is the resting state: open a fee
     screen from the palette and the rail moves to Finance without being told.
     It only holds a value once somebody clicks the rail, so browsing the rail
     and navigating by other means do not fight each other. */
  const [railPick, setRailPick] = useState<string | undefined>(undefined)
  /* Row height, for people who live in the tables.

     index.css has carried a --row-py dial keyed off data-density since the
     first commit and nothing ever set the attribute, so the feature existed
     and could not be reached. A clerk working a 400-row ledger all day wants
     more rows on screen; a head of school glancing at a dashboard does not.

     ONE SOURCE FOR THIS SETTING, not two that disagree. This kept its own
     useState, read `erp.density` from localStorage RAW, and stamped
     data-density itself. web/src/lib/appearance.ts writes the same key as JSON
     -- "compact", quote characters included -- and stamps the parsed value. So
     once anybody touched the appearance screen this component read the quoted
     string back and stamped data-density WITH the quotes in it, matching no
     selector in either stylesheet: the setting silently stopped working, and
     index.html's boot script (which does parse) was overwritten a moment later
     by this effect.

     It reads the appearance module now, which owns the key, the parsing and
     the attribute. The cycle walks DENSITIES, so this button and the
     appearance screen offer the same five steps -- it used to cycle through a
     'spacious' the module's own list did not contain. */
  const { appearance, set } = useAppearance()
  const density = appearance.density
  const cycleDensity = () => {
    const i = DENSITIES.indexOf(density)
    set('density', DENSITIES[(i + 1) % DENSITIES.length])
  }

  /* The rail's workspaces, and the one on screen.

     Selection follows the page unless the rail has been clicked, so opening a
     fee screen from the command palette moves the rail to Finance by itself.
     A rail that only ever followed clicks would sit on Home while somebody
     worked in Operations all afternoon. */
  const permSet = new Set(session.permissions)
  const railWorkspaces = workspacesFor(role, showPlanned, showAdvanced, permSet)

  const activeWs =
    railWorkspaces.find((w) => w.slug === railPick) ??
    railWorkspaces.find((w) =>
      w.sections.some((sec) => sec.slug === sectionSlug),
    ) ??
    railWorkspaces[0]

  /* Through the shared store, not straight at the DOM.

     This used to toggle the class and write localStorage itself, which made
     it a second writer beside the appearance screen — and a lossy one, since
     it could only ever say light or dark and so quietly destroyed a "system"
     choice, without ever telling the account row. It now goes through
     lib/theme, so the header, the appearance screen and the Bento dock are
     the same preference seen from three places. */

  /* THERE IS NO SUCH THING AS A BENTO ROLE, AND THERE SHOULD NEVER HAVE BEEN.

     A const here read `role?.key === 'faculty' || role?.key === 'parent'` and
     hid the sidebar, the hamburger and the show-navigation button for those
     two roles and nobody else. It was written when faculty and parent were the
     only two roles with a Bento home board, and it was already stale by the
     time finance, the principal, student and admissions got one -- a hardcoded
     list of two that nothing regenerates.

     What it produced was a product that behaved differently for two of
     thirteen roles for a reason no user could see or fix. A teacher who chose
     the Sidebar layout got no sidebar, and no hamburger to open one with,
     which is not a layout preference being applied -- it is a preference being
     ignored. There was no way back to navigation from inside those roles
     except by knowing the URL.

     Chrome is decided by the layout preference, for everybody. `chromeless`
     below is that preference and it is the only thing that hides the sidebar
     now. Which SCREEN a role lands on is a separate question, answered by
     bento-registry.ts, and it was never the same question as whether that role
     is allowed a menu. */

  /* Bento is a full-bleed canvas: no sidebar, no header. A grid laid out to be
     read edge to edge with a 256px rail beside it and a 56px strip above it is
     neither one layout nor the other.

     Everything the header carried — the switch, sign-out, notifications — goes
     with it, which is why BentoEscape exists and why it renders before this is
     allowed to hide anything. */
  const { layout } = useLayout()
  /* Switching Focus | Work from the phone menu closes the menu; its backdrop
     stayed over the tile view and greyed the whole screen (owner, 2026-10-24). */
  useEffect(() => { setNav(false) }, [layout])
  /* Work pages arrive softly (owner, 2026-10-09: "opening hard"): a short
     fade, no movement, so nothing appears to jump. */
  useEffect(() => {
    if (layout === 'bento' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const el = document.querySelector('main[data-app-scroll] > :first-child') as HTMLElement | null
    el?.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 200, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  }, [location.pathname, layout])
  const chromeless = layout === 'bento'
  /* The school's staff layout (module_settings 'staff_layout'): the same menu
     and search, drawn as a text sidebar and one top bar. See StaffShell.tsx. */
  const staffLayout = !chromeless && staffLayoutOn(session, role?.key)
  const staffNav = !chromeless && staffSidebarOn(session, role?.key)
  const schoolLayout = !chromeless && !!session.modules?.some((m) => m.module === 'staff_layout' && m.enabled)
  const signIns = useTodaySignIns(staffNav)
  useRootReduceMotion()

  /* THE DRAWER, AND ONLY WHEN IT IS ACTUALLY A DRAWER.

     The same <aside> is three things across the width range, and the modal
     ones are the phone drawer and — now — the tablet drawer. Everything below
     hangs off this one condition so that a desktop's sidebar never acquires a
     scroll lock, a focus trap or an Escape handler — all three of which would
     be actively wrong on navigation that sits beside the content rather than
     over it.

     WHY THE TABLET JOINS THE PHONE HERE.
     At 768-1023 the label panel is not drawn beside the 58px rail, so the role
     switcher and every feature past the first were unreachable except through
     ⌘K — a dead-end on a 10-inch tablet. Rather than invent a second overlay,
     the tablet reuses this exact mechanism: when navOpen, the same aside lifts
     out of flow into the 288px drawer carrying the full panel, with the scroll
     lock, focus trap, Escape and scrim it already has. The 58px rail is what it
     is at rest; tapping a rail mark opens the drawer on that workspace. */
  const drawerOpen = (viewport === 'phone' || viewport === 'tablet') && navOpen && !chromeless
  /* Only the tablet needs its in-flow rail lifted into an overlay; the phone
     is already fixed at every state and drives its slide off `max-md:` alone. */
  const tabletDrawer = viewport === 'tablet' && navOpen && !chromeless

  /* The page behind a modal layer does not scroll.

     Without this a swipe over the scrim scrolls the content underneath — on
     iOS it also drags the whole document and leaves the drawer floating over a
     half-scrolled page — which is the difference between a drawer and a panel
     that happens to be drawn on top. */
  useEffect(() => {
    if (!drawerOpen) return
    document.body.setAttribute('data-scroll-lock', '')
    return () => document.body.removeAttribute('data-scroll-lock')
  }, [drawerOpen])

  /* Escape closes it, and Tab cannot leave it.

     A dialog that a keyboard can tab out of is a dialog that hides the page
     behind it from the eye and not from the focus ring: the next Tab lands on
     something under the scrim that cannot be seen and cannot be clicked. The
     trap is the two-line kind — wrap at each end — rather than an inert
     polyfill, because the drawer's contents are ordinary links and the only
     thing wrong with the rest of the document is that it is behind a scrim. */
  useEffect(() => {
    if (!drawerOpen) return
    const el = asideRef.current
    if (!el) return
    const opener = openerRef.current
    const focusable = () =>
      Array.from(
        el.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((n) => n.offsetParent !== null)

    // After paint: the drawer is mid-transition and a hidden element cannot
    // take focus.
    const id = requestAnimationFrame(() => focusable()[0]?.focus())

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNav(false)
        return
      }
      if (e.key !== 'Tab') return
      const items = focusable()
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(id)
      document.removeEventListener('keydown', onKey)
      /* Back to the button that opened it, which is where the eye and the
         focus ring both were. Guarded on the opener still being in the
         document, because this also runs when the shell unmounts. */
      if (opener?.isConnected) opener.focus()
    }
  }, [drawerOpen])

  /* Navigating closes it.

     The three inline `setNav(false)` calls on the nav links stay where
     they are and are not redundant with this: tapping the screen you are
     already on does not change the pathname, so only the handler closes that
     one. This catches everything that moves the router WITHOUT a tap on a
     link — the command palette, a redirect, the back button — which used to
     leave the drawer standing open over the screen it had just opened. */
  useEffect(() => {
    setNav(false)
  }, [location.pathname])

  /* The staff bar's menu button sits at the top right (Yajur, 2026-10-21). */
  const staffMenuButton = (
    <button
      ref={openerRef}
      aria-label="Open navigation"
      aria-expanded={navOpen}
      aria-controls="shell-nav"
      className="order-last ml-auto grid h-10 w-10 shrink-0 place-items-center rounded-sm transition-colors duration-100 hover:bg-surface-hover lg:hidden"
      onClick={() => setNav(true)}
    >
      <Menu className="h-6 w-6 md:h-5 md:w-5" />
    </button>
  )
  return (
    <div className="flex h-full">
      {/* Shown once per person, over whatever they landed on. */}
      {later && <Suspense fallback={null}><FirstRunTour /></Suspense>}
      {/* --- one sidebar --------------------------------------------------

          The icon rail is gone. A 56px column of role icons beside a 248px
          column of links is two navigations answering one question, and the
          seam between them fragmented the screen more than the switching was
          worth. Role switching now lives in the sidebar header, where the
          workspace name already was.

          The sidebar sits a shade off the ground rather than white, so it
          separates by tone. A white sidebar beside a white page divided by a
          grey line is three rectangles and a border to read first. */}
      {/* THREE SHAPES, NOT ONE, AND THE MIDDLE ONE IS THE POINT.

          There was a single breakpoint here — `lg`, at 1024 — so everything
          below it was a phone. A 820px tablet got a 300px modal drawer over
          520px of dimmed content, reached by a hamburger, which is the phone
          treatment on a device with room for navigation to simply be there.
          768 to 1023 was the gap.

          Phone (below md): the off-canvas drawer, which is the convention and
          was already right; it is 288px rather than 300px so that a strip of
          the page behind stays visible and the drawer reads as covering the
          page rather than as replacing it.

          Tablet (md to lg): the collapsed icon rail. The 58px rail this
          sidebar already draws stays in flow, permanently, and the label panel
          beside it is simply not drawn. No hamburger, no scrim, nothing to
          open — a tablet has 58px to spare and the marks are the navigation
          the rail was built to be.

          Desktop (lg and up): both panes, exactly as before, including the
          hide control and its remembered `erp.rail`.

          Every width is stated by a variant rather than one being the base,
          because three widths on one property is precisely the case where
          "which of these two utilities did Tailwind emit last" stops being a
          question worth having an answer to. */}
      <aside
        id="shell-nav"
        ref={asideRef}
        data-paint="sidebar"
        data-app-rail=""
        /* A drawer over the page is a dialog; a rail in the page is not.

           Only while it is actually the phone drawer, because announcing
           aria-modal on a rail that sits beside the content is a lie that
           costs a screen-reader user the rest of the page. */
        role={drawerOpen ? 'dialog' : undefined}
        aria-modal={drawerOpen ? true : undefined}
        aria-label={drawerOpen ? 'Navigation' : undefined}
        className={cn(
          /* The rail and its panel stay put while only the workspace scrolls,
             and the rail scrolls itself if the window is short, so the gear
             at its foot is always reachable (owner, 2026-10-09). */
          'shrink-0 flex-row bg-sidebar md:sticky md:top-0 md:h-dvh md:self-start',
          'max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-50 max-md:w-[288px]',
          /* The visible height on a phone, not the layout height: iPhone Safari's
             bottom bar sat over the foot of the menu and hid Settings (Yajur, 2026-10-30). */
          'max-md:bottom-auto max-md:h-dvh',
          /* The line between the sidebar and the page, at every width. It was
             drawn only below lg, so on a desktop the white sidebar ran into
             the white page with nothing marking where one ended. */
          /* Visibility rides the same transition so a closing menu slides all the
             way out before it is hidden; it used to vanish on the first frame
             (owner, 2026-11-28: side menu "opens suddenly ... looks stuck"). */
          'border-r max-md:transition-[transform,visibility]',
          'md:max-lg:w-[62px] lg:w-[286px]',
          /* Closed on a phone it stays laid out, off screen and invisible,
             instead of display:none: opening then costs a slide, not a fresh
             layout of the whole menu (204ms on a slow phone, 2026-11-27). */
          navOpen ? 'flex max-md:translate-x-0' : 'flex max-md:invisible max-md:-translate-x-full',
          /* The tablet drawer: the in-flow 58px rail lifts into the same 288px
             overlay the phone uses, so the full panel (workspace header, role
             switcher, feature list) comes with it. Driven off the boolean
             rather than a `md:max-lg:` variant because it toggles with navOpen,
             not with width; `!` beats the resting rail width in the same query. */
          tabletDrawer &&
            'md:max-lg:!fixed md:max-lg:inset-y-0 md:max-lg:left-0 md:max-lg:z-50 md:max-lg:!w-[288px] md:max-lg:border-r',
          /* Only on lg. Below it the sidebar is either a drawer that is
             already closed by default or a rail that is the whole navigation,
             and hiding either would leave nothing to open. */
          railHidden ? 'lg:!hidden' : '',
          // The staff layout has no icon rail, so a resting tablet uses the drawer.
          staffNav && !tabletDrawer && 'md:max-lg:!hidden',
          // On a phone the staff menu opens across the whole screen (owner, 2026-10-19).
          // Every role at a school with the staff layout gets the full-screen phone menu (Yajur, 2026-10-24).
          schoolLayout && 'max-md:!w-full max-md:border-r-0',
          chromeless ? '!hidden' : ''
        )}
        /* Only while it is a drawer (phone, or the tablet once opened): a fixed
           element escapes the body's notch padding, so the top of the rail
           would sit under the clock and the bottom under the home indicator. In
           flow (the resting tablet rail, desktop) the body already pads. Zero
           in a browser and on Android. */
        style={
          drawerOpen
            ? {
                paddingTop: 'var(--safe-top)',
                paddingBottom: 'env(safe-area-inset-bottom, 0px)',
              }
            : undefined
        }
      >
        {/* --- the rail: one mark per workspace ---------------------------

            Taken from ui-8 in the reference set. Two panes rather than one
            column: the rail says which part of the school you are in, and the
            panel beside it shows only that part's screens.

            What it replaces is an accordion of nine workspaces, where reaching
            Operations meant scrolling past eight collapsed headings, and
            opening one pushed everything below it down. Here the second pane
            changes and nothing moves.

            Marks carry their domain colour, so the rail, the dock, the board
            and the cards are one colour system rather than four. */}
        {/* overflow-y-auto because on a tablet this column IS the navigation.
            Twelve workspace marks at 40px plus the settings mark come to about
            560px, which a landscape tablet at 768 high does not have once the
            padding is out — and a mark you cannot reach is a workspace that
            does not exist on that device. */}
        {/* The scroll is TABLET-ONLY, and the gate is load-bearing.

            At 768-1023 this column IS the navigation, so it has to scroll when
            a school has more workspaces than fit. Applied at every width, it
            also clipped the desktop rail: the workspace tooltips are
            `.rail-item::after`, absolutely positioned at `left: calc(100% + 8px)`
            so they open to the RIGHT of the 58px column, and per CSS Overflow
            an `overflow-y: auto` with `overflow-x: visible` computes the x axis
            to `auto` as well. That makes the column a clipping scroll container
            on both axes, and z-index does not defeat an ancestor's clip — so
            every workspace mark on desktop lost the only label it has. */}
        {/* AND ABOVE THE PANEL IT OPENS INTO.

            The clip was one half of this; the paint order is the other. The
            tooltip opens to the RIGHT of the 58px column, which is to say on
            top of the panel next to it -- and that panel is a later sibling,
            so it paints later. `z-index: 60` on the pseudo-element settles
            nothing, because z-index only orders against things in the same
            stacking context and the rail had never established one: the
            workspace's own badge sat over the middle of every label.

            One positioned column with a z-index of its own puts the whole rail
            -- marks, focus rings and the labels that escape it -- above the
            panel, and leaves everything inside the rail ordered exactly as it
            was. */}
        <div className={cn('relative z-30 flex w-[62px] shrink-0 flex-col items-center gap-1 border-r py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:overflow-y-auto',
                           staffNav && '!hidden')}>
          {railWorkspaces.map((ws, i) => {
            const Mark = uniqueMarks(railWorkspaces.map((x) => x.name))[i]
            const on = ws.slug === activeWs?.slug
            return (
              <button
                key={ws.slug}
                type="button"
                onClick={() => {
                  setRailPick(ws.slug)
                  /* Home opens the dashboard at once, in every workspace (owner, 2026-10-24). */
                  const homeSec = ws.sections.find(isHomeSection)
                  const dash = homeSec && role ? visibleFeatures(homeSec, showPlanned, showAdvanced, permSet)[0] : undefined
                  if (homeSec && dash && ws.sections.every(isHomeSection)) { navigate(featurePath(role!.key, homeSec.slug, dash.slug)); return }
                  /* On a tablet the mark OPENS the panel, it is not the whole
                     journey.

                     It used to jump straight to the workspace's first feature,
                     which made every other feature — and the role switcher — a
                     dead-end reachable only through ⌘K. Now the panel is drawn
                     in an overlay drawer, so a rail tap opens (or, if already
                     open, refreshes onto) that workspace and lets the user pick
                     any feature and reach the switcher. `setRailPick` above has
                     already moved the panel to this workspace.

                     Desktop and phone are untouched: there the panel is beside
                     it and changing the panel is the entire job. */
                  if (viewport === 'tablet') setNav(true)
                }}
                aria-label={ws.name}
                aria-current={on ? 'true' : undefined}
                data-tip={ws.name}
                className={cn(
                  /* A bold tile in the workspace's own colour, which the theme
                     sets; the one you are in is ringed in the same colour. */
                  'rail-item rail-tile grid size-11 shrink-0 place-items-center rounded-lg',
                  'transition-[filter,box-shadow,transform] duration-150 focus-visible:outline-none',
                  on && 'rail-tile-on',
                )}
                style={{ ['--tile' as string]: `var(--dom-${hueFor(ws.name)})` }}
              >
                <Mark className="size-[22px]" strokeWidth={2.1} aria-hidden="true" />
              </button>
            )
          })}

          <div className="mt-auto" />
          {/* Focus's own settings belong to Focus. In the Sidebar layout the
              appearance controls are reached from the header, and a second
              gear at the foot of the rail read as a piece of the other layout
              left behind. */}
          {/* Settings at the foot of the rail in both layouts, and in the Work
              layout the Focus | Work switch beside it where the rail is wide
              enough: the same corner the Focus layout keeps them in, so
              switching layouts never moves the way back. */}
          {/* The header's controls, in the Work layout: the header keeps only
              the search. Stacked, one per row, at the rail's own size. */}
          {layout !== 'bento' && (
            <div className="rail-foot hidden flex-col items-center gap-1 pb-2 md:flex">
              <Notifications />
              <button
                onClick={cycleDensity}
                title={`Row height: ${density}`}
                aria-label={`Row height: ${density}. Click to change.`}
                className="grid size-10 place-items-center rounded-lg text-muted-foreground transition-colors duration-100 hover:bg-surface-hover hover:text-foreground"
              >
                <Rows3 className="h-4 w-4" />
              </button>
              <HelpButton
                className="grid size-10 place-items-center rounded-lg text-muted-foreground transition-colors duration-100 hover:bg-surface-hover hover:text-foreground"
                iconClassName="h-4 w-4"
              />
              <Link
                to="/account"
                aria-label="Your account"
                data-help-anchor="account"
                title="Your account and password"
                className="grid size-10 place-items-center rounded-lg text-muted-foreground transition-colors duration-100 hover:bg-surface-hover hover:text-foreground"
              >
                <UserRound className="h-4 w-4" />
              </Link>
              <a
                href="/logout"
                onClick={() => buzz('warn')}
                aria-label="Sign out"
                title="Sign out"
                className="grid size-10 place-items-center rounded-lg text-muted-foreground transition-colors duration-100 hover:bg-surface-hover hover:text-foreground"
              >
                <LogOut className="h-4 w-4" />
              </a>
            </div>
          )}
          <div className="rail-foot flex flex-col items-center"><BentoSettings placement="rail" /></div>
        </div>

        {/* --- the panel: the selected workspace, and nothing else ---------

            Not drawn at the resting tablet width, which is what makes the
            sidebar a collapsed rail there rather than a narrow two-pane sidebar
            with its second pane crushed to nothing — but drawn once the tablet
            drawer opens, which is the whole point of the overlay. */}
        <div className={cn('flex min-w-0 flex-1 flex-col', !tabletDrawer && 'md:max-lg:hidden')}>

        {/* --- workspace header: where am I, and whose -------------------- */}
        <div className={cn('relative shrink-0', staffNav ? 'border-b px-5 py-4 max-sm:px-4' : 'px-3 pb-2 pt-3')}>
          {/* Icon only, and only where there is a rail to put away. It sits
              over the switcher's right edge rather than in a row of its own:
              a control for hiding navigation should not itself cost a line of
              navigation. */}
          <button
            type="button"
            onClick={() => toggleRail(true)}
            aria-label="Hide navigation"
            title="Hide navigation"
            className={cn(`absolute right-2.5 top-2.5 z-10 hidden h-10 w-10 place-items-center
                       rounded-full text-muted-foreground transition-colors duration-100
                       hover:bg-surface-hover hover:text-foreground
                       focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring
                       lg:grid`)}
          >
            <PanelLeftClose className="h-5 w-5" />
          </button>
          <button ref={switcherRef}
            onClick={() => setSwitcherOpen((v) => !v)}
            aria-expanded={switcherOpen}
            aria-haspopup="menu"
            /* Openable for a head holding one role.

               It was disabled below two workspaces — right, when the menu only
               ever listed workspaces somebody already had. The menu now also
               carries "View every role", and a principal holds exactly one
               role, so the one control that reaches every office in the
               building was behind a button that could not be pressed. */
            disabled={catalog.roles.length < 2 && !canSeeEveryRole && !sides}
            className={cn(
              /* pr-12 keeps the role name clear of the hide control sitting over
                 this button's right edge. Without it the label truncates at the
                 button's far side and the last characters render underneath it,
                 which reads as a rendering fault rather than a truncation. */
              /* Stacked: the mark on its own row, the role and the school under
                 it. Side by side, a 48px logo left the names a truncated
                 stub ("Instit…"). */
              staffNav
                ? 'flex w-full items-center gap-3.5 rounded-[10px] py-1 pl-1 pr-14 text-left'
                : 'flex w-full flex-col items-start gap-2 rounded-sm py-2 pl-2 pr-2 text-left',
              'transition-colors duration-100',
              (catalog.roles.length > 1 || sides) && 'hover:bg-surface-hover',
            )}
          >
            {/* THE SCHOOL'S MARK, WHERE IT HAS ONE.

                A logo if the school uploaded one; otherwise the first letter
                of its short name on a tile in its own colour, which is what a
                school without a logo still recognises as itself. The colour is
                the branding primary where set, so the header carries the
                school's colour without repainting the whole application's
                theme -- a global override would fight text contrast on every
                screen, and this is the one square that should be the brand. */}
            {staffNav ? (
              /* The staff layout's brand block (owner's side-panel design, 2026-10-24):
                 the logo in a 48px tile, then the school and the desk. */
              <>
                {session.institution?.logo_key ? (
                  <img src={`/api/v1/files/${session.institution.logo_key}?inline=1`} alt=""
                    className="aspect-square h-12 w-12 shrink-0 rounded-full object-cover" />
                ) : (
                  <span aria-hidden className="grid h-12 w-12 shrink-0 place-items-center rounded-xl border bg-primary/10 text-primary">
                    <School className="h-6 w-6" strokeWidth={1.75} />
                  </span>
                )}
                <span className="block min-w-0 flex-1">
                  {/* One line, whole name (owner, 2026-11-26): a size that fits "Yajur Public School" beside the collapse button. */}
                  <span className="block truncate text-[calc(14.5px*var(--font-scale,1))] font-extrabold leading-tight tracking-tight" title={brandName}>
                    {brandName}
                  </span>
                  <span className="mt-0.5 flex items-center gap-1 text-[calc(13.5px*var(--font-scale,1))] font-semibold text-muted-foreground">
                    <span className="truncate">{role?.name ?? ''}</span>
                    {(catalog.roles.length > 1 || sides) && (
                      <ChevronDown className={cn('h-3.5 w-3.5 shrink-0 transition-transform', switcherOpen && 'rotate-180')} />
                    )}
                  </span>
                  {/* The campus line is gone (owner, 2026-10-27): it repeated the school name above it. */}
                </span>
              </>
            ) : session.institution?.logo_key ? (
              <img
                src={`/api/v1/files/${session.institution.logo_key}?inline=1`}
                alt=""
                className="aspect-square h-12 w-12 shrink-0 rounded-lg bg-white object-cover"
              />
            ) : (
              <span
                className="grid h-12 w-12 shrink-0 place-items-center rounded-lg bg-primary text-[calc(13px*var(--font-scale,1))] font-semibold text-primary-foreground"
                style={
                  session.institution?.primary_color
                    ? { backgroundColor: session.institution.primary_color }
                    : undefined
                }
              >
                {session.institution?.short_name?.[0] ?? 'E'}
              </span>
            )}
            {!staffNav && <span className="block w-full min-w-0">
              <span className="flex items-center gap-1">
                <span className="whitespace-normal break-words text-[calc(14px*var(--font-scale,1))] font-semibold leading-tight">
                  {role?.name ?? 'Workspace'}
                </span>
                {(catalog.roles.length > 1 || sides) && (
                  <ChevronDown
                    className={cn(
                      'h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform',
                      switcherOpen && 'rotate-180',
                    )}
                  />
                )}
              </span>
              <span className="block truncate text-[calc(12px*var(--font-scale,1))] text-muted-foreground">
                {brandName}
              </span>
            </span>}
          </button>

          {switcherOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setSwitcherOpen(false)}
                aria-hidden
              />
              <Anchored open anchor={switcherRef} width="trigger" gap={4} maxHeight={560}
                role="menu"
                className="role-pop rounded-[20px] border bg-popover p-2 shadow-[var(--lift-float)]"
              >
                {/* Bounded, because "View every role" turns thirteen rows
                    into twenty-odd and the menu then runs off the bottom of
                    the screen with no way down. ScrollBox rather than a plain
                    overflow so the fact there is more shows as a control,
                    which is the same reason the student Actions menu uses it.
                    The footer stays outside: the one row somebody opens this
                    menu to reach must not be the row that scrolled away. */}
                <ScrollBox className="flex max-h-[min(60dvh,24rem)] flex-col gap-0.5 overflow-y-auto overscroll-contain p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                {catalog.roles.map((r) => (
                  <button
                    key={r.key}
                    role="menuitem"
                    onClick={() => {
                      setSwitcherOpen(false)
                      setNav(false)
                      navigate(`/${r.key}`)
                    }}
                    data-active={r.key === role?.key ? '' : undefined}
                    className={cn(
                      /* Owner's spring-pop menu (2026-11-06): rows lift on hover, the icon pops, the check slides in. */
                      'role-pop__item flex w-full items-center gap-3.5 rounded-xl px-3.5 py-3 text-left text-[calc(14px*var(--font-scale,1))] max-sm:min-h-12',
                      r.key === role?.key ? 'bg-surface-hover font-semibold text-foreground' : 'font-medium text-secondary-foreground',
                    )}
                  >
                    {/* The role's own face, so a list of six workspaces is
                        six different rows rather than six lines of text
                        (owner, 2026-10-08). */}
                    <span className="role-pop__icon grid shrink-0 place-items-center"><RoleGlyph roleKey={r.key} /></span>
                    <span className="truncate">{r.name}</span>
                    <Check className="role-pop__check ml-auto h-4 w-4 shrink-0" strokeWidth={2.5} />
                  </button>
                ))}
                {sides && (
                  <button
                    role="menuitem"
                    onClick={() => { setSwitcherOpen(false); setNav(false); setSide(sides.other); window.location.assign('/') }}
                    className="role-pop__item flex w-full items-center gap-3.5 rounded-xl px-3.5 py-3 text-left text-[calc(14px*var(--font-scale,1))] font-medium text-secondary-foreground max-sm:min-h-12"
                  >
                    <span className="role-pop__icon grid shrink-0 place-items-center"><RoleGlyph roleKey={sides.other === 'parent' ? 'parent' : 'faculty'} /></span>
                    <span className="truncate">{sides.other === 'parent' ? 'Switch to parent' : 'Switch to staff'}</span>
                  </button>
                )}
                </ScrollBox>
              </Anchored>
            </>
          )}

          {/* lg:hidden, not md:hidden: the drawer now opens on the tablet too,
              so its close affordance has to be present there. Above lg the panel
              is the resting sidebar and there is nothing to close.

              A 44px touch target with a focus ring, matching the app's other
              icon buttons — the bare 16px X had neither. */}
          {/* Glass, like iOS (owner, 2026-10-26). The wrapper holds the
              position so the button's own transform is free for the press. */}
          <div className={cn('absolute lg:hidden', staffNav ? 'right-4 top-1/2 -translate-y-1/2' : 'right-4 top-4')}>
            <GlassIconButton label="Close menu" size="sm" onClick={() => setNav(false)}>
              <X className="h-[18px] w-[18px]" />
            </GlassIconButton>
          </div>
        </div>

        {/* --- navigation: indentation, not a tree ------------------------ */}
        {staffNav && <NavScrollButton dir={-1} />}
        <nav aria-label="Sections" className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden', staffNav ? 'flex flex-col gap-4 px-[18px] py-5 max-sm:px-4' : 'px-3 pb-3')}>
          {/* Recent was here, above the workspace.

              It read as part of the menu without being part of it: five
              entries at the top of the rail, in no fixed place, changing
              under somebody who was learning where things live. A menu is
              worth learning precisely because it does not move, and the rail
              is short enough that a habit is one glance down it. */}
          {staffNav && role && (
            <StaffNavList
              roleKey={role.key}
              workspaces={railWorkspaces}
              items={(sec) => visibleFeatures(sec, showPlanned, showAdvanced, permSet)}
              onNavigate={() => setNav(false)}
              label={shortLabel}
            />
          )}
          {(activeWs && !staffNav ? [activeWs] : []).map((ws) => {
            const count = ws.sections.reduce(
              (n, sec) => n + visibleFeatures(sec, showPlanned, showAdvanced, permSet).length,
              0,
            )

            /* A workspace holding one item is a link, not a drawer. Making
               somebody expand a section to reach the single thing inside it is
               the tree-explorer feel in miniature. */
            const onlyItem =
              ws.sections.length === 1 && count === 1
                ? visibleFeatures(ws.sections[0], showPlanned, showAdvanced, permSet)[0]
                : null

            if (onlyItem && role) {
              return (
                <NavLink
                  key={ws.slug}
                  to={featurePath(role.key, sectionPath(ws.sections[0]), onlyItem.slug)}
                  onClick={() => setNav(false)}
                  data-row
                  className={({ isActive }) => cn(navItem(isActive, 0, !onlyItem.live), 'nav-tap')}
                >
                  <span className="truncate">{ws.name}</span>
                </NavLink>
              )
            }

            return (
              <div key={ws.slug} className="pb-1 pt-1">
                {ws.sections.map((section) => {
                  const items = visibleFeatures(section, showPlanned, showAdvanced, permSet)
                  if (!items.length) return null
                  /* Home is one item that opens the dashboard, and a section
                     holding one screen is that screen with no heading over it
                     (owner, 2026-10-24), as in the staff layout's menu. */
                  const home = isHomeSection(section)
                  if (home) {
                    const first = items[0]
                    return (
                      <NavLink key={section.slug} to={featurePath(role!.key, sectionPath(section), first.slug)}
                        onClick={() => setNav(false)} data-row className={({ isActive }) => cn(navItem(isActive, 0, !first.live), 'nav-tap')}>
                        <span className="truncate">{shortLabel('Home')}</span>
                      </NavLink>
                    )
                  }
                  const labelled = ws.sections.length > 1 && items.length > 1
                  return (
                    /* GROUPS HAVE TO BE FURTHER APART THAN THEIR OWN ROWS.

                       Most sections here hold one feature, so the rail was
                       Home / Dashboard / Getting started / School setup /
                       Approvals / Approvals — six lines at even spacing, and
                       whether a line was a heading or a destination came down
                       to reading its capitals. The distance now says it before
                       the type does: a group is separated by more than the
                       gap between two items inside one, which is the oldest
                       rule there is for making a list into groups.

                       A hairline above each group but the first, because with
                       one item per group the space alone still leaves the
                       heading closer to the item above it than to its own. */
                    <div
                      key={section.slug}
                      /* Each labelled group a soft rounded card (owner's side-panel
                         design, 2026-10-24), so the card edge does the hairline's job. */
                      className={labelled ? 'mt-3 rounded-[14px] border bg-surface-subtle p-1.5 pt-2.5 first:mt-0' : undefined}
                    >
                      {labelled && (
                        /* Smaller and wider-tracked than an item, and short of
                           full weight: a heading is a label for what follows,
                           not a thing to be pressed, and at 11px semibold it
                           was competing with the row under it.

                           Lifted from 10.5 to 11.5 and from 60% to 75%: below
                           that it had stopped being a heading and become
                           decoration, and "GETTING STARTED" is exactly what
                           somebody scans for when they do not yet know where
                           anything is. */
                        <p className="px-2.5 pb-1.5 text-[calc(12px*var(--font-scale,1))] font-medium uppercase tracking-[0.09em] text-muted-foreground/75">
                          {section.name}
                        </p>
                      )}
                      {items.map((f) => (
                        <NavLink
                          key={f.key}
                          to={featurePath(role!.key, sectionPath(section), f.slug)}
                          onClick={() => setNav(false)}
                          title={f.summary}
                          data-row
                          className={({ isActive }) => navItem(isActive && viewMatches(f.slug, location.search), 0, !f.live)}
                        >
                          <span className="truncate">{shortLabel(f.name)}</span>
                        </NavLink>
                      ))}
                    </div>
                  )
                })}
              </div>
            )
          })}

          {/* Settings is not repeated here.

              It was put in the sidebar because the preferences were otherwise
              reachable only from the chrome-less layout's cog — but the rail's
              own cog, a few pixels to the left, opens the same panel. Two
              controls for one thing on one screen reads as two different
              things until somebody presses both. */}
        </nav>
        {staffNav && <NavScrollButton dir={1} />}
        {/* Focus | Work, beside the rail's cog at the foot of the sidebar. */}
        {staffNav ? (
          <StaffPanelFoot employeeCode={signIns.data?.employee_code} onNavigate={() => setNav(false)} />
        ) : (
          <>
            {/* Below md the rail and its cog are off screen, so Settings is the
                last row of the menu (owner, 2026-10-24). */}
            <div className="shrink-0 border-t px-3 py-2 md:hidden">
              <NavLink to="/settings" onClick={() => setNav(false)} data-row className={({ isActive }) => navItem(isActive, 0, true)}>
                <Settings2 aria-hidden className="h-6 w-6 shrink-0" />
                <span className="truncate">Settings</span>
              </NavLink>
            </div>
            <div className="hidden shrink-0 border-t px-3 py-2 lg:flex">
              <LayoutSwitch />
            </div>
          </>
        )}
        </div>
      </aside>

      {/* The scrim belongs to the drawer, so it stops where the drawer does.
          Phone and the opened tablet drawer both dim the page; a desktop
          sidebar sits in the page and has nothing to dim. */}
      {navOpen && !chromeless && (
        <div
          className="nav-scrim fixed inset-0 z-40 bg-black/40 lg:hidden"
          onClick={() => setNav(false)}
          aria-hidden
        />
      )}

      {/* --- content ------------------------------------------------------ */}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* A quiet contextual bar, not a toolbar bolted to a box. No bottom
            border: the page beneath it is the same ground colour, and the
            sticky blur already says "this stays". */}
        {(staffLayout || staffNav) && (
          <header data-paint="topbar" className={cn('chrome sticky top-0 z-30 flex shrink-0 items-start gap-2 px-4 py-2.5 sm:px-7 md:min-h-[64px] md:items-center',
            /* On a phone, Settings has only the menu button up here: it floats on
               the line of the page's own title and back button instead of taking
               a row of its own (Yajur, 2026-10-30). */
            location.pathname.startsWith('/settings') && 'max-md:absolute max-md:right-0 max-md:top-0 max-md:!bg-transparent max-md:px-3 max-md:py-[16px] max-md:![backdrop-filter:none]')}>
            {!location.pathname.startsWith('/settings') && <TopbarFlag />}
            {/* On Settings the menu button stands alone; elsewhere it travels
                with the header's other icons (StaffHeaderContent), so at large
                text the whole group moves together (owner, 2026-11-26). */}
            {location.pathname.startsWith('/settings') && staffMenuButton}
            {/* The sidebar opens and closes where it always did (owner, 2026-10-30):
                the panel's own button hides it, and this brings it back. */}
            {railHidden && (
              <button
                type="button"
                aria-label="Show navigation"
                title="Show navigation"
                className="hidden h-10 w-10 shrink-0 place-items-center rounded-sm text-muted-foreground transition-colors duration-100 hover:bg-surface-hover hover:text-foreground lg:grid"
                onClick={() => toggleRail(false)}
              >
                <PanelLeftOpen className="h-5 w-5" />
              </button>
            )}
            {/* Settings shows settings only (Yajur, 2026-10-24): no name, sign-in times or search over it. */}
            {!location.pathname.startsWith('/settings') && <StaffHeaderContent signIns={signIns} dashboard={['home', 'dashboard'].includes(location.pathname.split('/')[2] ?? '')}
              /* Every staff role gets this bar (owner, 2026-10-30, "all should have like" the teacher's);
                 the school and year switchers from the old bar come along, and draw nothing for one school, one year. */
              extra={<><InstitutionSwitch /><GroupReportLink /><YearSwitch /></>}
              menu={staffMenuButton} />}
          </header>
        )}
        {!chromeless && !staffLayout && !staffNav && (
        <header data-paint="topbar" className="chrome sticky top-0 z-30 flex h-[56px] shrink-0 items-center gap-2 px-4 sm:gap-3 sm:px-7">
          <TopbarFlag />
          {/* Gone only at lg, because from lg up the full sidebar is on the
              screen. On a tablet the 58px rail is visible but the panel behind
              it (features, role switcher) is not, so the hamburger is the way
              into that panel's overlay — as it is on a phone. */}
          <button
            ref={openerRef}
            aria-label="Open navigation"
            aria-expanded={navOpen}
            aria-controls="shell-nav"
            className="grid h-9 w-9 shrink-0 place-items-center rounded-sm transition-colors duration-100 hover:bg-surface-hover lg:hidden"
            onClick={() => setNav(true)}
          >
            <Menu className="h-6 w-6 md:h-5 md:w-5" />
          </button>

          {/* The way back. Shown only when the rail is away, because a button
              that puts back something already there is a button that does
              nothing — and a hidden rail with no visible way to return it is
              how a person decides the app has lost its menu. */}
          {railHidden && (
            <button
              type="button"
              aria-label="Show navigation"
              title="Show navigation"
              className="hidden h-9 w-9 shrink-0 place-items-center rounded-sm text-muted-foreground
                         transition-colors duration-100 hover:bg-surface-hover hover:text-foreground
                         focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring
                         lg:grid"
              onClick={() => toggleRail(false)}
            >
              <PanelLeftOpen className="h-5 w-5" />
            </button>
          )}

          {/* Institution, campus, academic year. A school user has to know
              which of each they are looking at before any number on the page
              means anything, and the sidebar answers "where am I" rather than
              "whose". Plain text, not a bordered dropdown: three chips up here
              would be three more rectangles. */}
          <p className="scope-glass min-w-0 truncate rounded-full border px-3.5 py-1.5 text-[calc(14px*var(--font-scale,1))]">
            {/* No name here (owner, 2026-10-27): the dashboard greets by name,
                and the account button beside Sign out carries who is signed in. */}
            <span className="font-medium">{session.institution?.display_name || session.institution?.name || ''}</span>
            {/* Which desk you are sitting at, said up here as well: the role
                is what decides what every screen below shows. */}
            {role?.name && <span className="text-muted-foreground"> · {role.name}</span>}
            {scopeLine && <span className="text-muted-foreground"> · {scopeLine}</span>}
          </p>
          {/* The school being worked in, only for someone who oversees more
              than one. A board member switches here; everyone else sees
              nothing. Beside the year because both answer the same question --
              what is every number on this page about. */}
          <InstitutionSwitch />
          {/* A school group's admin: the combined report across the group. */}
          <GroupReportLink />
          {/* The year being worked in, only when there is more than one to
              choose. Beside the institution because it answers the same
              question -- what is every number on this page about. */}
          <YearSwitch />

          {/* From md up, where the rail is on screen, the header holds the
              search alone and every other control sits at the foot of the
              rail (see there). A phone has no rail, so it keeps them here. */}
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {/* On a phone, an icon beside the bell that opens the palette across
                the top (owner, 2026-10-27); the wide box from sm up. */}
            <CommandSearch wide />
            {/* The institution admin on the staff sidebar has no rail (and so no
                rail bell) from md up: the bell sits beside the search instead
                (owner, 2026-10-26). Phones keep the one below. */}
            {staffNav && role?.key === 'institution_admin' && (
              <div className="hidden md:block"><Notifications /></div>
            )}
            <div className="flex items-center gap-1 md:hidden">
            <AssistantHeaderButton />
            <Notifications />
            {/* Cycles compact → comfortable → spacious. One control rather
                than three, because it is a preference set once. */}
            <button
              onClick={cycleDensity}
              title={`Row height: ${density}`}
              aria-label={`Row height: ${density}. Click to change.`}
              /* Not on a phone. Row height and the layout switch are set once
                 and both live in Settings too; here they cost 190px of a
                 358px header, which pushed Sign out off the right edge and
                 left the school's name no room at all. */
              className="hidden h-9 w-9 place-items-center rounded-sm text-muted-foreground transition-colors duration-100 hover:bg-surface-hover hover:text-foreground sm:grid"
            >
              <Rows3 className="h-4 w-4" />
            </button>
            {/* Classic | Bento, beside the theme control. Added, not moved:
                every control that was here is still here, in the same order,
                with the same classes. */}
            {/* The Focus | Work switch lives at the foot of the rail now (see
                there); kept here only where the rail is too narrow for it. */}
            <div className="hidden sm:block lg:hidden">
              <LayoutSwitch />
            </div>
            {/* Your own account, beside the way out of it. Reachable from
                every role rather than from a catalogue entry only faculty
                had. */}
            <HelpButton
              className="grid h-9 w-9 place-items-center rounded-sm text-muted-foreground transition-colors duration-100 hover:bg-surface-hover hover:text-foreground"
              iconClassName="h-[22px] w-[22px] md:h-4 md:w-4"
            />
            <Link
              to="/account"
              aria-label="Your account"
              data-help-anchor="account"
              title={session.user?.full_name ? `Signed in as ${session.user.full_name}: account and password` : "Your account and password"}
              className="grid h-9 w-9 place-items-center rounded-sm text-muted-foreground transition-colors duration-100 hover:bg-surface-hover hover:text-foreground"
            >
              <UserRound className="h-[22px] w-[22px] md:h-4 md:w-4" />
            </Link>
            <a
              href="/logout"
              onClick={() => buzz('warn')}
              aria-label="Sign out"
              className="grid h-9 w-9 place-items-center rounded-sm text-muted-foreground transition-colors duration-100 hover:bg-surface-hover hover:text-foreground"
            >
              <LogOut className="h-[22px] w-[22px] md:h-4 md:w-4" />
            </a>
            </div>
          </div>
        </header>
        )}

        {/* Several screens open at once, above the work area and OUTSIDE the
            scroller — a tab strip that scrolls away with the page is a tab strip
            you cannot reach. Desktop only, and it returns null with fewer than
            two tabs: one tab is not a strip, it is a line of chrome restating
            the title. */}
        {/* min-h-0 is load-bearing, not tidying.
        
            A flex item defaults to min-height:auto and refuses to shrink below
            its content. Without it this wrapper grew to the height of the page,
            <main>'s overflow-y-auto never engaged, and the scroll escaped to the
            outer container — so scrolling a long register scrolled the SIDEBAR
            with it. Introduced when this wrapper was added for the tab strip. */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {/* WORK ONLY (owner, 2026-10-09: "top bar ONLY IN THE WORK
              MODE NOT IN FOCUS MODE").

              Focus is the one layout whose whole argument is that there is
              nothing around the board -- no sidebar, no header, the dock and
              the board and nothing else -- and a strip of eight open screens
              pinned over the top of it is the chrome Focus exists to put
              away. The tabs are not lost: switching to Work shows the same
              strip with the same screens still open in it. */}
          {!chromeless && multitaskingAllowed(session) && <TabStrip />}
          {/* Split or whole, decided one level in.

              PaneArea renders `children` untouched when nothing is split, so
              the ordinary case has neither an extra scroller nor an extra
              wrapper — and each pane brings its own BentoOutlet, because a
              pane resolves its own path rather than the address bar's. */}
          {/* THE DOCK FLOATS OVER THIS, SO THIS HAS TO END ABOVE IT.

              BentoDock is `fixed` and sits 24px off the bottom, 70px tall, so
              it covers the last ninety-odd pixels of the viewport. This
              scroller is the full height with nothing reserving that space, so
              the end of every page on a phone sat under the dock: the last row
              of a register, the Save button at the foot of a form, the final
              stop on a route. You could scroll to the bottom and still not see
              or tap what was there.

              Reserved rather than repositioned, and read from the dock's own
              tokens so a school that sets a larger dock in Appearance gets a
              larger reserve without a second number to keep in step. The safe
              area is added on top for the phones with a home indicator, which
              eats another 34px on an iPhone.

              AT EVERY WIDTH, not phones and tablets only. This carried
              `lg:pb-0` and the token carried a matching zero above 1024px,
              both written from the belief that the dock returns to the layout
              on a desktop. It does not. BentoDock renders `fixed left-1/2
              bottom-6` with no responsive class that ever puts it back in
              flow, and it was measured floating at 821 to 879 in a 900px
              viewport at 1024, 1280, 1440 and 1920 alike. So the foot of every
              desktop page sat under it: on the setup wizard the line reading
              "Drop a CSV here, or choose a file" was drawn underneath the
              dock. Content sliding under floating chrome is the plainest way
              an interface says it was never checked at that size. */}
          <main
            data-paint="workarea"
            /* Named so the Android shell can find the thing that actually
               scrolls. It asks the WebView otherwise, which reports on the
               document — and the document never moves, because this element
               is what does. See lib/shell-scroll.ts. */
            data-app-scroll=""
            className={cn(
              /* THE RESERVE MOVED INSIDE THE GROUND (2026-10-01). It was padding
                 on this scroller, so it was painted by the scroller and not by
                 the screen's own ground inside it: wherever the two differ (a
                 dark board, a painted ground, a gradient) the reserve showed as
                 a band of another colour above the bar. BentoOutlet's wrapper
                 carries `pb-[var(--page-foot)]` now and paints through it. Split
                 panes have no such wrapper, so there it stays here. One token,
                 styles/page-foot.css. */
              'min-h-0 min-w-0 flex-1',
              split ? 'overflow-hidden pb-[var(--page-foot,0px)]' : 'overflow-y-auto',
            )}
          >
            {/* Related screens as tabs over the page (staff layout; StaffCombos.tsx). */}
            {/* :empty collapses the wrapper when there are no tabs: a 14px blank band
                sat under the header on every other screen (owner, 2026-11-20). */}
            {staffNav && <div className="px-4 pt-4 md:px-6 empty:hidden"><ComboTabs /></div>}
            {split && renderAt ? (
              <PaneArea renderAt={renderAt}>{children}</PaneArea>
            ) : (
              <BentoOutlet>{children}</BentoOutlet>
            )}
            <BentoDock />
          </main>
          {/* No separate student bar, in Focus or in Work (owner, 2026-10-10:
              "why the bottom bar in Work mode for student login"). A student's
              phone looks like everyone else's: the dock in Focus, the menu in Work. */}
          {/* A small corner tab, not a screen. A question is nearly always about
              what is already on screen, so an assistant that covers it makes
              somebody leave the thing they wanted to ask about. Mounted outside
              <main> so it stays put while a long register scrolls. */}
          {/* The assistant is back: its service now runs in-process on Gemini
             (internal/api/assistant_chat.go), so the corner tab returns. */}
          {later && botOn && <Suspense fallback={null}><AssistantTab /></Suspense>}
          {/* Mounted here for the same reason as the tab: what is queued was
              queued on a screen the person has usually already left, so it
              cannot live on that screen. */}
          <Outbox />
          <ShareInbox />
          {/* The ? key and the Show me ring (features/help). */}
          <HelpEverywhere />
          {/* The corner card for a message that landed in a conversation not
              on screen — tap opens it. Mounted once, here, so a split work
              area does not draw it twice. */}
          <LiveToasts />
          <AnnouncementsBanner />
        </div>
      </div>
    </div>
  )
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** The caller's resolved boundary, as words rather than a bordered chip. */
function useScopeLine() {
  const { scope } = useCatalog()
  const bits: string[] = []
  if (scope.platform_admin) bits.push('platform')
  // "all campuses" is not said (owner, 2026-10-09); a single campus still is.
  else if (scope.campuses && !scope.all_campuses) bits.push(count(scope.campuses, 'campus', 'campuses'))
  if (scope.departments) bits.push(`${scope.departments} dept`)
  // "1 students" under a parent's name, who has one child.
  if (scope.sections) bits.push(count(scope.sections, 'section', 'sections'))
  if (scope.students) bits.push(count(scope.students, 'student', 'students'))
  return bits.join(' · ')
}

/* Marks <html> while a top bar is on screen, so index.css can hand the notch
   padding from the body to the bar (edge to edge in the apps). A flag, not
   body:has(): lib/root-flag.ts says why. */
function TopbarFlag() {
  useRootFlag('data-topbar')
  /* Glass top bar on phones (owner 2026-11-28, "B"): the page scrolls under
     the bar, so the work area needs the bar's live height as top padding. */
  useEffect(() => {
    const h = document.querySelector<HTMLElement>('header[data-paint="topbar"]')
    if (!h || typeof ResizeObserver === 'undefined') return
    const root = document.documentElement
    const set = () => root.style.setProperty('--topbar-h', h.offsetHeight + 'px')
    set()
    const ro = new ResizeObserver(set)
    ro.observe(h, { box: 'border-box' })
    return () => { ro.disconnect(); root.style.removeProperty('--topbar-h') }
  }, [])
  return null
}
