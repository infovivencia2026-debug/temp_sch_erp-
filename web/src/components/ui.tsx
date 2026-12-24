import { lockPageScroll } from '@/lib/keyboard'
import { printAllStore } from '@/lib/print'
import { LoaderBlock, TriLoader } from '@/components/Loader'
import { StatParts, StatTrend, type StatPart, type TrendPoint } from './stat-extras'
import { PickerMenu } from '@/components/PickerMenu'
import { Skeleton, SkeletonText, SkeletonTable, SkeletonRows, SkeletonCards, SkeletonForm, useDelayed } from './Skeleton'
import { ApiError } from '@/lib/api'
import { QueryClientContext } from '@tanstack/react-query'
import { useBundleTitle } from '@/lib/bundle-title'
import { DatePopover, toDMY, fromDMY } from '@/components/DatePopover'
import { printDocument } from '@/lib/print'
import {
  Children, cloneElement, createContext, useContext, Fragment, isValidElement, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type CSSProperties, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactElement, type ReactNode, type RefObject, useSyncExternalStore } from 'react'
import { createPortal, flushSync } from 'react-dom'
import { useAnchoredPosition } from './anchored'
import { currentViewport, placePanel } from './place'
import { Anchored } from './AnchoredPanel'
import { useAutoGrow } from '@/lib/auto-grow'
import {
  CalendarRange, Check, CircleAlert, CircleCheck, ChevronDown, ChevronRight, ChevronUp, Clock, Download, Eye, EyeOff, Inbox,
  Maximize2, Pencil, Printer, RefreshCw, X} from 'lucide-react'
import { cn } from '@/lib/utils'
import { api } from '@/lib/api'
import { useCan, useSessionIfAny } from '@/lib/session'
import { CopyRef } from './CopyRef'
import { OptionSheet, SEARCH_AT, SheetTrigger, inOptionSheet, useIsPhone, type SheetOption } from './OptionSheet'

/* Primitives in the "pulse" language: hairline borders, no shadows, mint used
   as an accent and near-black ink for solid actions. */

export function Card({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn('card', className)}>{children}</div>
}

export function CardHeader({
  title,
  description: _cardDescription,
  action,
}: {
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b px-[var(--card-pad)] py-4">
      <div className="min-w-0">
        <h3 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h3>
        {/* Card descriptions are no longer drawn either.

            Same reasoning as the page description above: a sentence explaining
            what a card is — "How long the money has been owed. Every unpaid
            invoice, including arrears carried in from earlier years…" — is read
            once and skipped forever, and it sits between the card's title and
            the numbers somebody opened the card to see.

            The prop is kept so no screen breaks and so the sentence can be
            moved somewhere it is wanted. Where a caveat genuinely changes how a
            figure should be read, it belongs next to that figure, not in a
            paragraph above the whole card. */}
      </div>
      {/* Full width on a phone (its own line under the title, so a search box +
          filter + export wrap and fit the card), a shrink-0 toolbar from sm up.
          It was shrink-0 at every width, so a fixed-width toolbar pushed the
          whole card past the screen edge on mobile. */}
      {/* From sm up it was also shrink-0, so a toolbar longer than the card
          (a search and three filters on the question bank at 768) could not
          wrap and ran past the card's edge; scrolling a control there into
          view then slid the whole page sideways. It may take the card's
          width and wrap inside it, and it wraps under the title first. */}
      {action && <div className="flex min-w-0 flex-wrap items-center gap-2 [&:has(>:nth-child(2))]:w-full [&:has(>.w-full)]:w-full sm:[&:has(>:nth-child(2))]:w-auto sm:[&:has(>.w-full)]:w-auto sm:w-auto sm:max-w-full sm:justify-end">{action}</div>}
    </div>
  )
}

/**
 * The page header: where you are, what this is, what you can do.
 *
 * It used to open with a 34px display title and a large eyebrow, which is a
 * magazine masthead — fine for a landing page, wrong for the seventh screen
 * someone opens before lunch. 24px semibold with a breadcrumb above it says
 * the same thing in a third of the vertical space, and the space goes to the
 * data instead.
 */
/* A screen drawn INSIDE another page (the home's overview under its "Today"
   figures): the host already has the gutter, so the guest's head and body
   draw no page padding of their own and the head shrinks to a section label. */
export const EmbeddedPage = createContext(false)

/* A BREADCRUMB'S FIRST PART IS A LABEL, NOT A LINK (owner, 2026-11-23: "no need
   -- we see Messages and Mail on the side bar, why again"). It used to open a
   card page listing the section's screens, which only repeated the sidebar.
   Only a screen with its own parent list (Website forms -> all forms) passes
   onEyebrow and gets a real back button. */
const CRUMB = 'truncate whitespace-nowrap rounded hover:text-foreground hover:underline focus-visible:text-foreground'
function Crumb({ label, onClick }: { label: string; onClick?: () => void }) {
  if (onClick) return <button type="button" onClick={onClick} className={CRUMB}>{label}</button>
  return <span className="truncate whitespace-nowrap">{label}</span>
}

export function PageHead({
  eyebrow,
  onEyebrow,
  title,
  titleAfter,
  description: _unusedDescription,
  actions,
  width = 'operational',
}: {
  /** The section this screen sits under — rendered as a breadcrumb. */
  eyebrow?: string
  /** Makes the breadcrumb's first part a link back to the parent list (owner, 2026-11-17: "like Google Drive"). */
  onEyebrow?: () => void
  title: string
  /** A small control rendered inline, immediately to the right of the title —
      e.g. a parent's child switcher sitting beside the child's name. */
  titleAfter?: ReactNode
  description?: string
  actions?: ReactNode
  /** Must match the PageBody beneath it, or the two edges disagree. */
  width?: Width
}) {
  /* Inside a bundle the tab somebody pressed is the name of the page, and the
     screen's own name is the third one nobody asked for. See lib/bundle-title. */
  const bundled = useBundleTitle()
  if (bundled) title = bundled
  const embedded = useContext(EmbeddedPage)
  /* The staff header's slot beside search (owner, 2026-10-30: "let all this be
     beside the search bar"): when it is there, the breadcrumb goes into it and
     the page keeps only its actions. */
  const [slot, setSlot] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (embedded) return
    setSlot(document.getElementById('staff-crumb'))
  }, [embedded])
  if (embedded) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="eyebrow">{title}</p>
        {actions}
      </div>
    )
  }
  if (slot && eyebrow) {
    return (
      <>
        {createPortal(
          <nav className="flex min-w-0 items-center gap-1 text-[12.5px] text-muted-foreground">
            <span className={cn('contents', !onEyebrow && 'max-sm:hidden')}>
              <Crumb label={eyebrow} onClick={onEyebrow} />
              <span aria-hidden className="text-muted-foreground/50">/</span>
            </span>
            <span className="truncate text-[15px] font-semibold text-foreground">{title}</span>
          </nav>, slot)}
        <h1 className="sr-only">{title}</h1>
        {/* The page's own actions (Export, Print, filters) stay in the work
            space under the bar, never beside the bell (owner, 2026-10-30). */}
        {actions && (
          <PageActions className={cn('flex flex-wrap items-end justify-end gap-3 px-[var(--page-gutter)] pb-4 pt-3', WIDTH[width])} head>{actions}</PageActions>
        )}
      </>
    )
  }
  return (
    /* No bottom border. The rule under a page title is the most-repeated line
       in the product and it separates a heading from its own content -- the
       28px of space below does the same job without drawing anything. */
    <div data-page-enter="" data-page-head="" className={cn('px-[var(--page-gutter)] pb-[var(--page-head-gap)] pt-[var(--page-top)]', WIDTH[width])}>
      {/* items-center, not items-start: the description is no longer drawn, so
          the left block is one line, and a 40px action beside a 30px title
          top-aligned sat 5px below the title's own centre line. */}
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="min-w-0 max-w-3xl">
          {/* The breadcrumb must not break mid-word.

              Squeezed by the actions beside it, "Examinations / Marks entry"
              rendered as "Examination" / "s" on two lines — a word cut in half
              is not a word, and this is the line that tells somebody where
              they are. It wraps between its parts or not at all. */}
          {eyebrow && (
            <nav className="mb-1 flex flex-wrap items-center gap-1 text-[12.5px] text-muted-foreground">
              {/* PHONE: ONLY THE SCREEN'S NAME (owner, 2026-11-23: "only that feature
                  name like timetable or attendance ... whole in phn"). The section
                  part is hidden below sm unless it is a real back link
                  (Website forms -> all forms). */}
              <span className={cn('contents', !onEyebrow && 'max-sm:hidden')}>
                <Crumb label={eyebrow} onClick={onEyebrow} />
                <span aria-hidden className="text-muted-foreground/50">/</span>
              </span>
              {/* Now the only visible name for the screen, so it carries the
                  weight the h1 used to. Still on the breadcrumb's line — the
                  point is one label, not a smaller version of two. */}
              <span className="text-[15px] font-semibold text-foreground">{title}</span>
            </nav>
          )}
          {/* The breadcrumb already ends in the screen's name, so the 26px
              heading underneath it said the same words twice — "Academics /
              Lesson plans" followed by "Lesson plans". Two sizes of the same
              label is not emphasis, it is repetition, and it pushed the actual
              content further down every screen in the product.

              The heading is kept for assistive technology and for document
              structure: a page with no h1 is worse than a page with a
              duplicated one. It is the VISIBLE duplicate that goes.

              Where there is no eyebrow nothing else names the screen, so the
              heading stays as it was. */}
          {eyebrow ? (
            <h1 className="sr-only">{title}</h1>
          ) : titleAfter ? (
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 data-help-anchor="page-title" className="text-[26px] font-semibold tracking-[-0.02em]">{title}</h1>
              {titleAfter}
            </div>
          ) : (
            <h1 data-help-anchor="page-title" className="text-[26px] font-semibold tracking-[-0.02em]">{title}</h1>
          )}
          {/* The description is no longer drawn.

              It was a paragraph of explanation under every page title — "The
              whole school's week. Making one only suggests it…" — read once by
              somebody learning the product and skipped forever after by the
              people who use it daily. It cost two lines at the top of every
              screen, which is the space the actual work needed.

              The prop is kept in the signature so no screen breaks, and so the
              text is still there to move somewhere it earns its place: a hint
              on an empty state, or beside the control it is about. */}
        </div>
        {actions && <PageActions className="flex flex-wrap items-center gap-2">{actions}</PageActions>}
      </div>
    </div>
  )
}

/* SIDE BUTTONS UNDER "MORE", ON EVERY SCREEN (owner, 2026-12-22: "many
   screens have many options like print export import, in the phone app it
   looks clumsy, check all screens"). The header's buttons are sorted as they
   are drawn: the main (filled) button, and anything you pick or type in
   (a month, a search, a toggle), stay; plain buttons such as Export, Import,
   Print and Reload go under one More once there are two or more of them on a
   phone, or three or more on a computer. Opening More lays them out as rows
   under the header; they stay mounted while shut, so a dialog one of them
   opened is not closed by hiding it. Screens that draw their own More
   (components/MoreActions.tsx) are left alone. */
function PageActions({ className, head, children }: { className: string; head?: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement | null>(null)
  const [many, setMany] = useState(false)
  const [open, setOpen] = useState(false)
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const sort = () => {
      const phone = window.matchMedia('(max-width: 639px)').matches
      let n = 0
      const own = !!el.querySelector('[data-more-trigger]')
      /* A screen often wraps its header in one more row (a year picker,
         Export by class and Print in one div): that row is opened up and
         its own buttons sorted, so the depth of the markup does not matter. */
      const visit = (parent: Element) => {
        for (const k of Array.from(parent.children) as HTMLElement[]) {
          if (k.hasAttribute('data-auto-more')) continue
          const wrapper = /^(DIV|SPAN)$/.test(k.tagName) && !k.getAttribute('role') && k.children.length >= 2 && !!k.querySelector('button, a')
          if (wrapper && !own) { k.removeAttribute('data-side'); visit(k); continue }
          const keep = own
            || !!k.querySelector('input, select, textarea, [role=switch], [role=tablist], [aria-pressed], [data-variant=primary]')
            || (k.matches('input, select, [role=switch], [aria-pressed], [data-variant=primary]'))
            || !k.querySelector('button, a') && !k.matches('button, a')
          if (keep) k.removeAttribute('data-side'); else { k.setAttribute('data-side', ''); n++ }
        }
      }
      visit(el)
      const want = n >= (phone ? 2 : 3)
      setMany(want)
      if (!want) for (const k of Array.from(el.querySelectorAll('[data-side]'))) k.removeAttribute('data-side')
    }
    sort()
    const mo = new MutationObserver(() => requestAnimationFrame(sort))
    mo.observe(el, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled', 'data-variant'] })
    const mq = window.matchMedia('(max-width: 639px)')
    mq.addEventListener('change', sort)
    return () => { mo.disconnect(); mq.removeEventListener('change', sort) }
  }, [])
  useEffect(() => {
    if (!open) return
    const shut = (e: PointerEvent) => {
      const t = e.target as Element
      if (box.current?.contains(t) && !t.closest?.('[data-side] button:not([aria-haspopup]), [data-side] a')) return
      if (t.closest?.('[data-anchored-panel], [role=dialog]')) return
      setTimeout(() => setOpen(false), 0)
    }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerup', shut)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('pointerup', shut); document.removeEventListener('keydown', key) }
  }, [open])
  return (
    <div ref={box} data-page-actions="" {...(head ? { 'data-page-head': '' } : {})} data-many={many ? '' : undefined} data-open={open ? '' : undefined} className={className}>
      <InPageActions.Provider value={true}>{children}</InPageActions.Provider>
      {many && (
        <div data-auto-more="" className="contents">
          <Button variant="secondary" ariaExpanded={open} onClick={() => setOpen((o) => !o)}>
            More
            <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
          </Button>
        </div>
      )}
    </div>
  )
}

/* Page width is contextual, not one number.

   Everything used to stretch to 1600px, which left a settings form with two
   fields floating in a metre of nothing. A ledger wants the room; a form
   wants a readable measure. */
export type Width = 'form' | 'operational' | 'wide' | 'full'

const WIDTH: Record<Width, string> = {
  form: 'mx-auto w-full max-w-[1120px]',
  operational: 'mx-auto w-full max-w-[1360px]',
  wide: 'mx-auto w-full max-w-[1520px]',
  full: 'w-full',
}

/** Standard body padding beneath a PageHead. */
export function PageBody({
  children,
  width = 'operational',
  top,
}: {
  children: ReactNode
  width?: Width
  /* SPACE ABOVE, FOR A PAGE THAT HAS NO HEAD.

     Almost every screen opens with PageHead, and the head's own padding is
     what holds the first card off the top of the work area. A screen built
     without one -- the timetable, the attendance register, the account page --
     had nothing there at all, so its first card sat against the top edge in
     exactly the way its sides sat against the sidebar. Same omission, second
     axis, and reported as one complaint about margins because it is one. */
  top?: boolean
}) {
  /* The gutter is a token (index.css, --page-gutter), shared with PageHead.
     It used to be px-2 here and px-5 there, so on a phone the title sat 10px
     further in than the cards beneath it. Under Focus the layout already draws
     a gutter of its own and the token is only the difference, so the two do
     not stack to 36px a side on a 390px screen. */
  const embedded = useContext(EmbeddedPage)
  if (embedded) return <div className="mt-2.5 space-y-[var(--section-gap)]">{children}</div>
  return (
    <div
      data-page-enter=""
      data-page-body=""
      className={cn(
        'space-y-[var(--section-gap)] px-[var(--page-gutter)] pb-10',
        top && 'pt-[var(--page-gutter)]',
        WIDTH[width],
      )}
    >
      {children}
    </div>
  )
}

/* A panel: white where content needs containing, and nothing where it does
   not. Distinct from Card only in intent -- Card is the legacy name and stays
   for the screens already using it. */
export function Panel({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <div className={cn('rounded-[10px] border bg-card', className)}>{children}</div>
  )
}

/* Not available yet.

   Was a full-width bordered card containing four lines and two developer
   fields, so the emptiest screens in the product looked the most elaborate.
   Neutral, not amber: "not implemented" is product metadata, not a warning
   about anything the person in front of it did. */
export function UnavailableState({
  title,
  body,
  technical,
}: {
  title: string
  body?: string
  technical?: { label: string; value: string }[]
}) {
  /* A WHOLE SCREEN'S ANSWER BELONGS IN THE MIDDLE OF IT.

     This drew flush to the top-left corner of an otherwise empty page, hard
     against the gutter, with the rest of the window blank below it. It read
     as a stray line of text somebody forgot to delete rather than as the
     page's answer -- and where it is the only thing on the screen, it is the
     page's answer. Centred, on a card, like every other empty state. */
  return (
    <div className="mx-auto w-full max-w-[720px] py-10">
      <div className="flex items-start gap-3 rounded-2xl border bg-card p-6 text-left">
        <Clock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0">
          <p className="text-[15px] font-medium">{title}</p>
          {body && (
            <p className="mt-1.5 text-[14px] leading-relaxed text-muted-foreground">{body}</p>
          )}
        </div>
      </div>

      {technical && technical.length > 0 && (
        /* Permission keys and scopes are implementation language. A finance
           clerk should never meet them; the person debugging a grant needs
           them in one click. */
        <details className="group mt-5">
          <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-[13px] text-muted-foreground transition-colors hover:text-foreground">
            <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
            Technical information
          </summary>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-[12.5px]">
            {technical.map((t) => (
              <Fragment key={t.label}>
                <dt className="text-muted-foreground">{t.label}</dt>
                <dd className="font-mono text-[11.5px]">{t.value}</dd>
              </Fragment>
            ))}
          </dl>
        </details>
      )}
    </div>
  )
}

/**
 * The signature pulse grid: cells separated by the background showing through
 * a 1px gap, rather than each cell drawing its own border.
 */
/* A row of stat cells, as wide as it has cells to fill.

   `cols` is a ceiling, not a promise. The grid draws its own hairlines by
   giving the container a background and letting the gaps show through, which
   is elegant while every track is occupied and leaves a grey rectangle at the
   end of the row the moment one is not — three stats in a four-column grid
   showed a fourth, empty, lit cell that looked like a card that had failed to
   load.

   Counting the children fixed that for a short row and not for a long one:
   five stats in a four-track grid still left three unlit boxes on the second
   row, and four stats at tablet width — three tracks — left one. Every page
   in the product with four or five figures on it was shipping that hole.

   So the track count is now chosen per breakpoint as a divisor of the number
   of cells, and where the count is prime the last cell is widened to close
   the row instead. Either way the grid ends on a full row and there is never
   a lit track with nothing in it.

   Children are counted with Children.toArray rather than by asking the
   caller, because callers pass conditionals — {money && <Stat/>} — and the
   honest number is the one after those have resolved. toArray drops the nulls
   and booleans those produce, which count() alone would include. */

type Bp = 'base' | 'sm' | 'md' | 'xl'

/* Written out rather than composed, because Tailwind reads this file as text:
   a class name assembled at runtime is a class name that never gets built. */
const TRACKS: Record<Bp, Record<number, string>> = {
  base: { 1: 'grid-cols-1', 2: 'grid-cols-2' },
  sm: { 1: 'sm:grid-cols-1', 2: 'sm:grid-cols-2', 3: 'sm:grid-cols-3', 4: 'sm:grid-cols-4', 5: 'sm:grid-cols-5', 6: 'sm:grid-cols-6' },
  md: { 1: 'md:grid-cols-1', 2: 'md:grid-cols-2', 3: 'md:grid-cols-3', 4: 'md:grid-cols-4', 5: 'md:grid-cols-5', 6: 'md:grid-cols-6' },
  xl: { 1: 'xl:grid-cols-1', 2: 'xl:grid-cols-2', 3: 'xl:grid-cols-3', 4: 'xl:grid-cols-4', 5: 'xl:grid-cols-5', 6: 'xl:grid-cols-6' },
}
/* Every breakpoint states its span, including a span of one.

   Breakpoints are min-widths, so a `sm:col-span-2` written for the tablet row
   is still in force on a desktop unless a wider rule says otherwise. Leaving
   the wide breakpoints silent left the last cell double-width in a row that
   no longer needed closing — which is how a five-track row came out with four
   tiles in it and a lit gap on the end, the exact defect this is here to
   remove. Each breakpoint overrides the one below it. */
const SPAN: Record<Bp, Record<number, string>> = {
  base: { 1: 'col-span-1', 2: 'col-span-2' },
  sm: { 1: 'sm:col-span-1', 2: 'sm:col-span-2', 3: 'sm:col-span-3', 4: 'sm:col-span-4', 5: 'sm:col-span-5', 6: 'sm:col-span-6' },
  md: { 1: 'md:col-span-1', 2: 'md:col-span-2', 3: 'md:col-span-3', 4: 'md:col-span-4', 5: 'md:col-span-5', 6: 'md:col-span-6' },
  xl: { 1: 'xl:col-span-1', 2: 'xl:col-span-2', 3: 'xl:col-span-3', 4: 'xl:col-span-4', 5: 'xl:col-span-5', 6: 'xl:col-span-6' },
}

/* How many tracks to open at one breakpoint.

   A divisor of the cell count first, widest one that fits, because a row that
   divides is a grid with no seam in it. Failing that — five cells, four
   tracks — one row of everything, but only where the tracks stay wide enough
   to hold a 28px number, which is the widest breakpoint and nowhere else.
   Otherwise the ceiling stands and the last cell is widened to close the row. */
function tracksFor(filled: number, ceiling: number, oneRowOk: boolean) {
  const top = Math.min(ceiling, filled)
  for (let n = top; n >= 2; n--) if (filled % n === 0) return n
  if (oneRowOk && filled <= ceiling + 1) return filled
  return Math.max(1, top)
}

export function CellGrid({ cols = 4, children }: { cols?: 2 | 3 | 4; children: ReactNode }) {
  const kids = Children.toArray(children)
  const filled = kids.length
  if (filled === 0) return null

  /* ONE FIGURE IS A TILE, NOT A BANNER.

     The rule below widens the last cell to close the row's right edge, which
     is right for three tiles in a four-track row and wrong for one: a lone
     "Collected today" stretched the full width of the page with its number
     marooned at the left, and the board's home screen opened with it. It
     happens wherever permissions leave a single tile standing -- the trustee
     sees one of the five money cards, the transport desk one of four.

     A single tile keeps a tile's width and the row stays open to its right,
     which is what every other row in the product does when it is short. */
  if (filled === 1) {
    return <div className="cell-grid reveal grid grid-cols-1 sm:max-w-[22rem]">{kids}</div>
  }

  const grid: string[] = []
  const span: string[] = []
  let widest = 1
  /* Two across on a phone too. One tile per row made four or five tall
     tiles fill the whole first screen (Approvals, Results, Requests), so the
     page's actual content started below the fold. */
  const plan: [Bp, number, boolean][] = [
    ['base', 2, false],
    ['sm', 2, false],
    ['md', 3, false],
    ['xl', cols, true],
  ]
  for (const [bp, ceiling, oneRowOk] of plan) {
    const n = tracksFor(filled, ceiling, oneRowOk)
    grid.push(TRACKS[bp][n])
    // The remainder is what the last row is short by; widening the final cell
    // by that much lands it exactly on the right-hand edge.
    const rest = filled % n
    const wide = rest === 0 ? 1 : n - rest + 1
    widest = Math.max(widest, wide)
    span.push(SPAN[bp][wide])
  }

  const last = kids[filled - 1]
  const closes = widest > 1

  return (
    <div className={cn('cell-grid reveal', ...grid)}>
      {closes ? kids.slice(0, -1) : kids}
      {closes && (
        /* A grid wrapper, not a plain one: the cell inside has to stretch to
           the row's height or the widened tile comes out short. */
        <div className={cn('grid', ...span)}>{last}</div>
      )}
    </div>
  )
}

/* A HEADLINE FIGURE ALWAYS FITS ITS CARD (owner, 2026-11-26: "₹80,60,000"
   ran off a 320px phone at large text). A figure never breaks, so when it is
   wider than its card it is drawn smaller until it fits. Measured once per
   value and per card resize, in one animation frame; nothing changes where it
   already fits. */
function FitFigure({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null)
  const refit = useRef<() => void>(() => {})
  /* Set up once. It used to be torn down and rebuilt on every render of the
     card (its children are a new element each time), observers and timers
     included; a changed figure now just asks for one more fit. */
  useEffect(() => { refit.current() })
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let raf = 0
    const fit = () => {
      raf = 0
      /* zoom, not font-size: the phone's text zoom would multiply a
         font-size set here a second time. */
      /* Only cleared when it was set: a write before the read forced a fresh
         layout for every figure on the screen, one after another (73ms on a
         slowed phone opening a dashboard of stats). */
      if (el.style.zoom) el.style.zoom = ''
      /* The room is the card's own inner width, not the figure's box: a card
         in a content-sized column would otherwise grow with the figure. */
      const box = el.closest<HTMLElement>('.cell')
      const cs = box ? getComputedStyle(box) : null
      const room = box && cs ? Math.min(el.clientWidth || Infinity, box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)) : el.clientWidth
      if (el.scrollWidth - room > 1 && room > 0) {
        const k = Math.floor((room / el.scrollWidth) * 100) / 100
        /* Below 70% the figure is too small to read at a glance: the card
           takes the whole row instead (the observer measures again). */
        const card = el.closest<HTMLElement>('.cell-grid .cell')
        if (k < 0.7 && card && !card.dataset.wide) { card.dataset.wide = '1'; card.style.setProperty('flex-basis', '100%', 'important'); return }
        el.style.zoom = String(Math.max(0.4, k))
      }
    }
    const again = () => { if (!raf) raf = requestAnimationFrame(fit) }
    refit.current = again
    const ro = new ResizeObserver(again)
    ro.observe(el)
    const card = el.closest('.cell'); if (card) ro.observe(card)
    /* The figure widens when the web font arrives, which no observer sees. */
    let live = true
    document.fonts?.ready.then(() => { if (live) again() })
    const late = window.setTimeout(again, 800)
    return () => { live = false; refit.current = () => {}; ro.disconnect(); window.clearTimeout(late); if (raf) cancelAnimationFrame(raf) }
  }, [])
  return <div ref={ref} className="stat stat-fit">{children}</div>
}

/* A FIGURE ROLLS TO ITS NEW VALUE. Only the digits that changed move, once;
   then it is plain text again. Money, counts and percentages alike. */
function Rolling({ text }: { text: string }) {
  const was = useRef<string | null>(null)
  const [from, setFrom] = useState<string | null>(null)
  useLayoutEffect(() => {
    const old = was.current
    was.current = text
    if (old === text || !/\d/.test(text) || text.length > 16 || motionReduced()) { setFrom(null); return }
    setFrom(old ?? '')
    const t = window.setTimeout(() => setFrom(null), 700)
    return () => window.clearTimeout(t)
  }, [text])
  if (from === null) return <>{text}</>
  return (
    <span className="roll" role="text" aria-label={text}>
      {[...text].map((c, i) => {
        const old = from[from.length - (text.length - i)]
        return /\d/.test(c) && c !== old
          ? <span key={i} className="roll-d" aria-hidden="true" style={{ ['--i' as string]: Math.min(text.length - 1 - i, 8) }}><span>{c}</span></span>
          : <span key={i} aria-hidden="true">{c}</span>
      })}
    </span>
  )
}

export function Stat({
  label,
  value,
  delta,
  icon: Icon,
  hint,
  period,
  onClick,
  active,
  tint,
  control,
  detail,
  parts,
  onPart,
  activePart,
  trend,
  trendUnit,
}: {
  label: string
  value: ReactNode
  /** One plain sentence under the figure saying what it means right now. */
  detail?: ReactNode
  /** What the figure is made of: a bar and a legend (stat-extras.tsx). */
  parts?: StatPart[]
  /** Pressing a part narrows the screen to it; null clears. */
  onPart?: (key: string | null) => void
  activePart?: string | null
  /** The figure over time, oldest first: a line that can be read point by point. */
  trend?: TrendPoint[]
  trendUnit?: string
  delta?: { value: string; positive?: boolean }
  icon?: React.ComponentType<{ className?: string }>
  hint?: string
  /* What span this number covers.

     Stated on every card once metrics became range-aware, because otherwise a
     dashboard set to "last term" shows a balance and a collection total side
     by side and nothing says that only one of them moved. A balance is true
     now; a total belongs to a period. Silence there is how somebody reports
     the wrong figure to a trustee. */
  period?: string
  /* What pressing it does, where that means anything.

     "Examinations 1" says there is one and not which one, and the card already
     knows exactly which rows it counted. Without onClick a Stat stays an
     ordinary card rather than becoming a button that does nothing, which is
     the worse half of making things clickable. */
  onClick?: () => void
  /** Whether this card's filter is the one currently applied. */
  active?: boolean
  /** Pressed and hovered in the primary colour instead of grey. */
  tint?: boolean
  /** A small control beside the label (a picker that narrows the figure). */
  control?: ReactNode
}) {
  /* A card with parts or a trend holds controls of its own, and a button
     cannot hold buttons: there the card is a plain box and its heading and
     figure are the button. */
  const rich = !!onPart || !!trend
  const Box = onClick && !rich ? 'button' : 'div'
  const Head = onClick && rich ? 'button' : 'div'
  return (
    <Box
      type={onClick && !rich ? 'button' : undefined}
      onClick={onClick && !rich ? onClick : undefined}
      aria-pressed={onClick && !rich ? active : undefined}
      className={cn(
        'cell',
        onClick && !rich && 'w-full cursor-pointer text-left transition-colors',
        /* A pressable card is a white card like the rest, never a grey slab (owner 2026-12-10: "see ui greyyyy"). */
        onClick && !active && 'bg-card',
        /* Lit in the primary colour where a screen asks (Lesson plan, owner
           2026-11-02: "only for that screen"); grey everywhere else. */
        onClick && !rich && (tint ? 'hover:bg-primary/[0.06]' : 'hover:bg-accent'),
        onClick && active && (tint ? 'bg-primary/10 shadow-[inset_0_0_0_2px_hsl(var(--primary))]' : 'bg-accent'),
      )}
    >
      <Head
        {...(onClick && rich ? { type: 'button' as const, onClick, 'aria-pressed': active } : {})}
        className={cn('block w-full text-left', onClick && rich && 'tap-inline -m-1 cursor-pointer rounded-md p-1 hover:bg-accent')}
      >
        <div className="flex items-center justify-between gap-2">
          <p className="text-[13px] text-muted-foreground">{label}</p>
          {control}
          {!control && Icon && <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />}
        </div>
        {/* A div, not a p: callers hand the value a Skeleton while loading, and a block inside a paragraph is invalid markup. */}
        <FitFigure>{typeof value === 'string' || typeof value === 'number' ? <Rolling text={String(value)} /> : value}</FitFigure>
      </Head>
      {delta && (
        <p
          className={cn(
            'mt-1.5 text-[13px]',
            delta.positive === false ? 'text-destructive' : 'text-success',
          )}
        >
          {delta.value}
        </p>
      )}
      {hint && !delta && <p className="mt-1.5 text-[13px] text-muted-foreground">{hint}</p>}
      {detail && <p className="mt-1.5 text-[13px] leading-snug text-muted-foreground">{detail}</p>}
      {parts && <StatParts parts={parts} onPart={onPart} activePart={activePart} />}
      {trend && <StatTrend points={trend} unit={trendUnit} />}
      {period && (
        <p className="mt-1.5 text-[12px] text-muted-foreground/80">{period}</p>
      )}
    </Box>
  )
}

/* Sorting.

   Not a single table sorted. A clerk looking for the oldest unpaid invoice in
   a list of forty read all forty, every time — and the data was already in the
   browser, so the cost was pure omission.

   Done as a hook over the caller's own array rather than inside Table,
   because a table cell is an arbitrary React node: sorting the rendered rows
   would mean comparing JSX. The caller knows the shape of its data and hands
   over a key; everything else is shared.

   Undefined always sinks, whichever direction is chosen. A blank due date is
   not "earliest" and floating it to the top of an ascending sort is how a
   defaulter list starts with rows that owe nothing. */

export type SortDir = 'asc' | 'desc'

export function useSort<T>(
  rows: T[],
  pick: (row: T, key: string) => string | number | null | undefined,
  initial?: { key: string; dir?: SortDir },
) {
  const [key, setKey] = useState(initial?.key ?? '')
  const [dir, setDir] = useState<SortDir>(initial?.dir ?? 'asc')

  const toggle = (k: string) => {
    if (k === key) {
      setDir((d) => (d === 'asc' ? 'desc' : 'asc'))
      return
    }
    setKey(k)
    setDir('asc')
  }

  const sorted = key
    ? [...rows].sort((a, b) => {
        const av = pick(a, key)
        const bv = pick(b, key)
        if (av == null && bv == null) return 0
        if (av == null) return 1
        if (bv == null) return -1
        const cmp =
          typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : // localeCompare with numeric so "Class 10" sorts after "Class 9"
              String(av).localeCompare(String(bv), undefined, { numeric: true })
        return dir === 'asc' ? cmp : -cmp
      })
    : rows

  return { sorted, sortKey: key, dir, toggle }
}

/** A column heading. A plain string is not sortable; give it a key to make it so. */
export type Column = string | { label: string; key?: string; align?: 'right' }

/* COLUMNS A PERSON KEEPS (owner, 2026-10-13: "add edit button for every table
   in erp for customization ... table cols i meant").

   Three hundred tables in this product and all of them are this one
   component, so the chooser is built here once rather than three hundred
   times. Each table gets a control that lists its columns; unticking one
   hides it for that person on that table, everywhere they sign in.

   WHAT IS STORED is the labels turned OFF, not the ones left on: a column
   added to a table in a later release then appears for everybody, which is
   the right default -- storing the ones on would hide every new column from
   everyone who had ever touched the setting.

   ONE REQUEST FOR THE WHOLE PRODUCT. The map is fetched once into this
   module and shared; a screen with six tables makes one request, not six.
   A role whose account cannot read it keeps every column and nothing
   breaks -- the failure is swallowed on purpose. */
type ColMap = Record<string, string[]>
type NameMap = Record<string, Record<string, string>>
const NO_COLS: string[] = []
const NO_NAMES: Record<string, string> = {}
let nameMap: NameMap = {}
let colMap: ColMap = {}
let colLoaded = false
let colLoading: Promise<unknown> | null = null
const colSubs = new Set<() => void>()
const colEmit = () => { for (const f of [...colSubs]) f() }

function loadColumnPrefs() {
  if (colLoaded || colLoading) return
  colLoading = api
    .get<{ columns: ColMap; names?: NameMap }>('/api/v1/portal/preferences/table-columns')
    .then((r) => { colMap = r?.columns ?? {}; nameMap = r?.names ?? {}; colLoaded = true; colEmit() })
    .catch(() => { colLoaded = true })
    .finally(() => { colLoading = null })
}

/** The labels this person has turned off on this table. */
function useHiddenColumns(key: string): string[] {
  useEffect(() => { loadColumnPrefs() }, [])
  return useSyncExternalStore(
    (f) => { colSubs.add(f); return () => { colSubs.delete(f) } },
    () => colMap[key] ?? NO_COLS,
    () => NO_COLS,
  )
}

/* WHAT THE SCHOOL CALLS THIS COLUMN (owner, 2026-10-13: "column should be
   editable ... add a editable button").

   Hiding a column is one person's business; renaming one is the school's --
   "Adm no." is "Admission Number" at one school and "PEN" at another, and two
   people reading the same screen must not see it called two different things.
   So a rename is saved against the institution and everybody gets it, which
   is why only an account that may change settings is offered the pencil.

   Always keyed by the column's ORIGINAL label. A person's hidden list is
   keyed the same way, so renaming a column never loses track of which one is
   hidden, and clearing the rename always gets the product's own word back. */
function useColumnNames(key: string): Record<string, string> {
  useEffect(() => { loadColumnPrefs() }, [])
  return useSyncExternalStore(
    (f) => { colSubs.add(f); return () => { colSubs.delete(f) } },
    () => nameMap[key] ?? NO_NAMES,
    () => NO_NAMES,
  )
}

function setColumnNames(key: string, names: Record<string, string>) {
  const next = { ...nameMap }
  if (Object.keys(names).length) next[key] = names
  else delete next[key]
  nameMap = next
  colEmit()
  void api.put('/api/v1/portal/preferences/table-column-names', { key, names }).catch(() => {})
}

function setHiddenColumns(key: string, hidden: string[]) {
  const next = { ...colMap }
  if (hidden.length) next[key] = hidden
  else delete next[key]
  colMap = next
  colEmit()
  /* Saved in the background. The screen has already changed; a slow network
     must not hold a tick box, and a failed save leaves the person looking at
     what they asked for until they next sign in. */
  void api.put('/api/v1/portal/preferences/table-columns', { key, hidden }).catch(() => {})
}

/* The table's name for the setting: the screen it is on, then its own
   headings. Two tables on one screen differ by their headings; the same
   table keeps its setting as the reader moves around the product. */
function tableKeyOf(labels: string[]): string {
  const path = typeof window === 'undefined' ? '' : window.location.pathname
  return `${path}|${labels.join('~')}`.slice(0, 300)
}

/* THE SAME CHOOSER, FOR A TABLE THIS COMPONENT DID NOT DRAW.

   A handful of screens draw their own <table> because their rows are not
   rows -- a timetable's cells are periods, an import preview's are a file's
   own columns. The ones that ARE ordinary tables should still let a person
   put a column away, and converting their markup to the shared component to
   get it would be a rewrite of working screens for a button.

   So the chooser is handed over instead. A caller passes its column labels
   and gets back the class to put on its <table>, the <style> that hides what
   is turned off, the control itself, and `label()` for drawing each heading
   in the school's own word. Four lines at the call site, the same behaviour
   and the same stored setting as every other table in the product. */
export function useColumnChooser(labels: string[]) {
  const key = tableKeyOf(labels)
  const hidden = useHiddenColumns(key)
  const names = useColumnNames(key)
  const [cls] = useState(() => 'tc-' + Math.random().toString(36).slice(2, 9))
  const hideAt = labels.map((l, i) => (l.trim() !== '' && hidden.includes(l) ? i : -1)).filter((i) => i >= 0)
  return {
    className: cls,
    label: (original: string) => names[original] ?? original,
    style: hideAt.length === 0 ? null : (
      <style>{hideAt.map((i) => `.${cls} > thead th:nth-child(${i + 1}), .${cls} > tbody td:nth-child(${i + 1}) { display: none }`).join('')}</style>
    ),
    chooser: (
      <ColumnChooser
        labels={labels}
        hidden={hidden}
        onChange={(next) => setHiddenColumns(key, next)}
        names={names}
        onRename={(next) => setColumnNames(key, next)}
      />
    ),
  }
}

function ColumnChooser({ labels, hidden, onChange, names, onRename }: {
  labels: string[]; hidden: string[]; onChange: (next: string[]) => void
  names: Record<string, string>; onRename: (next: Record<string, string>) => void
}) {
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState('')
  const [draft, setDraft] = useState('')
  /* Outside SessionProvider (a bare test mount) nobody may rename. */
  const session = useSessionIfAny()
  const mayRename = !!session && (session.user?.platform_admin === true || session.permissions.includes('institution.settings.write'))
  const box = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { const t = e.target as Node; if (box.current && !box.current.contains(t) && !panel.current?.contains(t)) setOpen(false) }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', key)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', key) }
  }, [open])
  /* A column with no heading is the row's own buttons -- Open, Edit, Remove.
     Nobody means to hide those, and a list of blanks is not a choice. */
  const choosable = labels.filter((l) => l.trim() !== '')
  if (choosable.length < 2) return null
  const shownCount = choosable.filter((l) => !hidden.includes(l)).length
  return (
    <div className="relative" ref={box}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="Choose which columns to show"
        title="Choose which columns to show"
        className="tap-inline tap-grow relative grid size-8 place-items-center rounded-sm border border-border bg-card
                   text-muted-foreground opacity-60 transition-opacity hover:text-foreground hover:opacity-100
                   focus-visible:opacity-100 group-hover/table:opacity-100"
      >
        <Eye className="h-4 w-4" aria-hidden="true" />
      </button>
      {open && (
        <Anchored open anchor={box} panelRef={panel} align="end" width={224} maxHeight={420}
          className="rounded-md border bg-popover p-1.5 text-popover-foreground shadow-lg">
          <p className="px-2 py-1 text-[12px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">Columns</p>
          <div className="max-h-72 overflow-y-auto">
            {choosable.map((l) => {
              const on = !hidden.includes(l)
              /* The last one standing cannot be turned off: a table with no
                 columns is not a smaller table, it is a broken screen. */
              const locked = on && shownCount === 1
              const shownAs = names[l] ?? l
              const commit = () => {
                const v = draft.trim()
                const next = { ...names }
                /* Back to the product's own word clears the rename rather
                   than storing the same word as an override for ever. */
                if (v === '' || v === l) delete next[l]
                else next[l] = v
                setEditing('')
                onRename(next)
              }
              if (editing === l) {
                return (
                  <div key={l} className="flex items-center gap-1 px-2 py-1">
                    <input
                      autoFocus
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing('') }}
                      onBlur={commit}
                      placeholder={l}
                      aria-label={`What this school calls ${l}`}
                      className="field h-8 w-full text-[13px]"
                    />
                  </div>
                )
              }
              return (
                <div key={l} className="group/col flex items-center">
                  <button
                    type="button"
                    disabled={locked}
                    onClick={() => onChange(on ? [...hidden, l] : hidden.filter((x) => x !== l))}
                    className={cn('flex min-h-9 flex-1 items-center gap-2 rounded-sm px-2 text-left text-[13.5px]',
                      locked ? 'cursor-not-allowed opacity-50' : 'hover:bg-muted')}
                    title={locked ? 'A table has to keep one column.' : undefined}
                  >
                    <span aria-hidden className={cn('grid size-4 shrink-0 place-items-center rounded-[4px] border',
                      on ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}>
                      {on && <Check className="h-3 w-3" />}
                    </span>
                    <span className="truncate">{shownAs}</span>
                  </button>
                  {mayRename && (
                    <button
                      type="button"
                      onClick={() => { setDraft(shownAs); setEditing(l) }}
                      aria-label={`Rename ${shownAs} for the whole school`}
                      title="Rename this column for the whole school"
                      className="mr-1 grid size-7 shrink-0 place-items-center rounded-sm text-muted-foreground
                                 opacity-0 hover:bg-muted hover:text-foreground focus-visible:opacity-100
                                 group-hover/col:opacity-100"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          {mayRename && <p className="px-2 pt-1 text-[11.5px] text-muted-foreground">A new name is for the whole school. Ticks are only yours.</p>}
          {hidden.length > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="mt-1 w-full rounded-sm px-2 py-1.5 text-left text-[13px] text-primary hover:bg-muted"
            >
              Show every column
            </button>
          )}
          {Object.keys(names).length > 0 && mayRename && (
            <button
              type="button"
              onClick={() => onRename({})}
              className="w-full rounded-sm px-2 py-1.5 text-left text-[13px] text-primary hover:bg-muted"
            >
              Use the original names
            </button>
          )}
        </Anchored>
      )}
    </div>
  )
}

/**
 * A table that stays a table on a phone.
 *
 * Rows used to become stacked, labelled cards below `sm`. That was dropped
 * (index.css, "A TABLE STAYS A TABLE"): every width now gets real rows, cells
 * that keep to one line, a sideways scroll sized to the content and a frozen
 * first column. Each cell still carries its column header in data-label --
 * injected here rather than at the call sites, so a header and its cells
 * cannot disagree -- for anything that wants to name a value without the
 * header in view.
 */
/* Ten. Enough that a page is worth turning, few enough that the tenth row is
   still on screen with the header above it on a laptop. */
const PAGE_SIZE = 10
/* Full screen: rows drawn at once, then added per slice (see Table). */
const FULL_FIRST = 40
const FULL_STEP = 80

/* Eight columns.

   Below it a card's width divides into cells wide enough for a name and a
   date. At eight the squeeze starts showing on a laptop, and the tables that
   actually hurt — the fee ledger, the entitlement matrix, the staff register —
   are all well past it. */
const WIDE_AT = 8

/* THE BAND BETWEEN THE PHONE AND THE DESK.

   Past about 900px there is room for the columns. Below it is a band that
   belonged to nobody, and it is not a rare one: a phone turned sideways, a 10-inch tablet
   held upright, a laptop with the browser sharing the screen with a PDF.

   Measured at 640px, a five-column student list with the admission numbers a
   school actually issues broke eleven words across ten rows. "2026-27/00042"
   came out as "2026-27/000" with "42" on the line below, and "VIII-A" as
   "VIII-" and "A". A squeezed column does not fail by looking cramped; it
   fails by turning one reference number into two, and a clerk reading a
   receipt off the screen has no way to tell which half is the one to type.

   The remedy is the one the wide tables already use, applied to the case that
   was never counted as wide: stop dividing the width between the columns, let
   them take what they need, and let the container scroll. `min-w-full` is why
   this is cheap rather than a trade, exactly as it is above: a table that
   already fits still fills its card, and only the ones that genuinely do not
   fit run past it.

   A width query rather than the `pointer: coarse` test COARSE_ROW uses
   further down, and the difference is worth saying out loud because the two
   are easy to reach for interchangeably. The pointer tests in this file are
   all about the size of a thumb: a menu row, a button, a field. This is not
   that. What breaks an admission number in half is the number of pixels the
   columns have to share, and a 13-inch touchscreen laptop has as many of them
   as any other laptop while a mouse user with the window at half width has as
   few as a tablet. The condition that predicts the damage is the width, so
   the width is what is asked.

   Rejected: dropping `w-full` and making every table content-sized at every
   size. It reads like the same fix and is not. On a desk `w-full` is what
   makes a six-column register fill its card and line up with the card above
   it, and trading that away would change every list screen in the product to
   fix a handset. The desktop layout is good and is not what is wrong here. */
const NARROW_WIDE = 'max-[900px]:w-max max-[900px]:min-w-full'

/* Twenty pixels a side is a desk measurement.

   It is the right air between columns when a table has 900px to spend, and it
   is 40px per column of nothing when it has 640. On a five-column table that
   is 200px, near a third of the screen, and it is the difference between a
   table that fits and one the reader has to push sideways to finish reading.
   NARROW_WIDE above means an over-wide table now scrolls rather than breaking
   words, which is a rescue and not a pleasure; the cheapest way to need the
   rescue less often is to stop paying desk padding on a handset. With the
   padding at 12px the five-column list that was breaking words at 640px fits
   the screen outright and never scrolls at all.

   12px a side and not zero: the vertical rules this file draws between
   columns need air on both sides, or the figures sit on the line. */
const NARROW_PAD = 'max-[900px]:px-[12px]'

/* EVERY TABLE CAN BE TAKEN AWAY.

   Two hundred and fifty-four screens in this product draw a table and
   twenty-six of them could export it, so for the other two hundred and
   twenty-eight the answer to "can I have that in Excel" was to retype it. Done
   here for the same reason paging and the wide-column rule are done here: a
   hundred tables should not each have to remember, and the next one somebody
   writes gets it without being told.

   The rows are read from the React children rather than from the DOM, so the
   file holds EVERY loaded row and not merely the ten on the page -- exporting
   what you can see when you can only see ten of four hundred is the feature
   failing quietly.

   A control is not data. A cell holding an Edit or a Print button would
   otherwise export the word "Edit", so buttons and links are skipped and what
   is left is the text a reader would read aloud. */
function cellText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(cellText).join(' ')
  if (!isValidElement(node)) return ''
  const el = node as { type: unknown; props: { children?: ReactNode; className?: string } }
  // What exists to be pressed is not part of the register.
  /* Every shape a control takes in these cells. Checking Button alone let
     ConfirmButton through, and the actions column of the logins register
     exported as "Reset password Deactivate" for every row -- the labels of
     the two buttons standing there, in a column headed nothing. Compared by
     identity rather than by name: the build mangles names, so a check on
     el.type.name would pass in development and quietly fail in production.
     A Link is left alone; it usually carries the row's own text. */
  if (el.type === Button || el.type === ConfirmButton || el.type === 'button' ||
      el.type === 'input' || el.type === 'select' || el.type === 'textarea') return ''
  if (typeof el.props?.className === 'string' && el.props.className.includes('no-print')) return ''
  return cellText(el.props?.children)
}

/** One CSV field: quoted only when it has to be, which keeps the file readable. */
/* MONEY LEAVES AS A NUMBER.

   A fee rendered on screen is ₹1,000 -- the symbol is what makes it readable
   there. In a spreadsheet it is neither readable nor useful: the column cannot
   be summed, sorted or compared, because every cell is text. And it arrived
   mangled besides, as "a,1,000", because a BOM is advice and Excel on a
   Windows machine in this region does not always take it.

   So a cell that is ONLY money becomes the bare figure: 1000. One rule rather
   than a per-screen opt-in, because the next table to be exported would have
   to remember. A cell carrying money and words together is left alone --
   "₹1,200 of ₹5,000 paid" is a sentence, and half-converting a sentence is
   worse than leaving it whole. */
const MONEY_ONLY = /^₹\s?[\d,]+(?:\.\d+)?$/

function csvField(v: string): string {
  let t = v.replace(/\s+/g, ' ').trim()
  if (MONEY_ONLY.test(t)) t = t.replace(/[₹,\s]/g, '')
  return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t
}

function rowsToCSV(labels: string[], rows: ReactNode[], dom?: HTMLTableElement | null): string {
  const lines = [labels.map(csvField).join(',')]
  /* Rows drawn by a component of their own (<ConnectorRow />) carry no cells
     in their props; the export came out as a header and nothing. Those are
     read from the table as drawn. */
  if (dom && rows.some((r) => isValidElement(r) && r.type !== 'tr')) {
    dom.querySelectorAll('tbody tr').forEach((tr) => {
      const cells = [...tr.querySelectorAll('td')].filter((td) => !td.classList.contains('no-print'))
      lines.push(cells.map((td) => csvField((td.innerText || '').replace(/\s+/g, ' ').trim())).join(','))
    })
    return lines.join(String.fromCharCode(13, 10))
  }
  for (const row of rows) {
    if (!isValidElement(row)) continue
    const cells = Children.toArray((row as { props: { children?: ReactNode } }).props?.children)
    lines.push(cells.map((c) => csvField(cellText(c))).join(','))
  }
  return lines.join('\r\n')
}

/* A TABLE THAT IS NOT THE Table.

   Four screens draw their own <table> rather than using the component above --
   the section grid, the shop's shelf, the admission fee sheet and three in the
   setup panels -- because each wanted a shape the component does not offer. The
   reader does not care which of the two they are looking at, so the export
   cannot care either.

   This one reads the rendered table instead of React children, which is the
   honest tool for markup this file did not write: whatever is on the page is
   what comes out. Cells marked no-print, and anything that exists to be
   pressed, are left out for the same reason as above -- a column of Edit
   buttons is not a column of data.
*/
export function ExportTable({ tableId, name }: { tableId: string; name: string }) {
  const take = () => {
    /* Found by id rather than held in a ref: these tables live inside
       components this button is not part of, and an id costs them one
       attribute where a ref would cost them a hook and a wrapper. */
    const el = document.getElementById(tableId)
    if (!el) return
    const text = (cell: Element) => {
      const c = cell.cloneNode(true) as HTMLElement
      c.querySelectorAll('button, a[role="button"], input, select, .no-print').forEach((n) => n.remove())
      return csvField(c.textContent ?? '')
    }
    const lines: string[] = []
    el.querySelectorAll('tr').forEach((tr) => {
      const cells = [...tr.querySelectorAll('th, td')]
      if (cells.length) lines.push(cells.map(text).join(','))
    })
    if (!lines.length) return
    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${name}-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }
  return (
    <Button variant="secondary" className="no-print" onClick={take} title="Download this table as CSV">
      <Download className="h-3.5 w-3.5" />
      Export
    </Button>
  )
}

export function Table({
  head,
  children,
  empty,
  emptyLabel = 'Nothing to show.',
  sort,
  wide,
  unpaged,
  loading,
  loadingRows = 6,
  loadingRowHeight,
  hasMore,
  loadingMore,
  onLoadMore,
  total,
  onExport,
  noExport,
  noRowHover,
  layout,
}: {
  /** "scroll" keeps a real 2-D grid (timetable, marks matrix) as a table
      that scrolls sideways with its first column frozen, where a narrow
      table otherwise shows each row as a card (index.css, rtable). */
  layout?: 'cards' | 'scroll'
  head: Column[]
  children: ReactNode
  empty?: boolean
  emptyLabel?: string
  /* The rows have not arrived yet.

     Pass `query.isPending && !query.data` (or plain `isLoading`) and the real
     header stays where it is while shimmering rows stand in for the body, so
     the table does not appear out of nothing when the answer lands. Only for
     a table with NO data: a background refetch of a table that already has
     rows (`isFetching` with data) must keep those rows on screen. */
  loading?: boolean
  loadingRows?: number
  /** The real rows' height when they hold buttons, so placeholder rows match. */
  loadingRowHeight?: number
  /* EXPORT SOMETHING OTHER THAN WHAT IS DRAWN.

     By default Export writes the rows on screen, which is right when the row
     IS the record. It is wrong where a row stands for a group: the activities
     table draws one line per club, so its export carried five clubs where the
     reader wanted the children in them. Pass a handler and Export calls it
     instead; the table still draws what it drew. */
  onExport?: () => void
  /** The screen offers its own Export beside its tools (Take attendance:
      one Export menu, owner 2026-10-26), so the foot does not add a second. */
  noExport?: boolean
  /** Drop the grey row-hover tint, for a table whose rows are not a link but
      a set of controls -- Take attendance, where the tint under the cursor
      read as a flicker rather than "this row is live". */
  noRowHover?: boolean
  /* MORE ROWS EXIST THAN THIS TABLE WAS HANDED.

     A table pages ten at a time through whatever array it was given, which
     means the reader can only ever reach as far as one request went. Every
     list screen therefore had to guess a limit up front, and the guess was
     always a guess about how big a school gets.

     These three props hand the far end of the list back to the caller. Pass
     `hasMore` and the pager stops treating the last loaded row as the last
     row: Next stays live on the final page and asks for more instead of
     greying out, and full-screen scrolling asks as the bottom comes into
     view. `loadingMore` puts the skeleton rows this file already draws under
     the real ones while a page is in flight, so the answer to "there is more"
     is never a blank.

     ALL THREE ARE OPTIONAL AND OMITTING THEM CHANGES NOTHING. A table given
     an array and no `onLoadMore` behaves exactly as it did: it pages what it
     holds and stops there, which is right for the hundred tables whose rows
     are a fixed set. */
  hasMore?: boolean
  loadingMore?: boolean
  onLoadMore?: () => void
  /* How many rows there are ALTOGETHER, when the server has said.

     Without it the pager can only count what has been loaded, so a roll of
     345 read ten at a time would say "of 40" and then "of 80" -- a number
     that grows as you read is worse than no number. Given it, the pager says
     "191–200 of 345" from the first page onward and the reader knows the size
     of what they are in. Omitted (or absent, on the pages our API does not
     count), the pager says "of 120+" rather than inventing an end. */
  total?: number
  /** Supply what useSort returned to make keyed columns clickable. */
  sort?: { sortKey: string; dir: SortDir; toggle: (k: string) => void }
  /* A table with more columns than the screen has room for.

     `w-full` divides the width between however many columns there are, which
     is right for six and wrong for fifteen. The entitlement matrix has one
     column per module: at thirteen, every cell was squeezed until school names
     broke character by character — "Demo Scho ol" — and the buttons at the
     right were clipped by the card edge. The remedy is not smaller text; it is
     to let columns take the width they need and scroll the container, which it
     has always been able to do.

     Leave it unset and the table decides for itself — see WIDE_AT. Pass it
     explicitly to override in either direction. */
  wide?: boolean
  /** Every row on one page, no pager: a short list that must be seen whole (a class's date sheet). */
  unpaged?: boolean
}) {
  const labels = head.map((h) => (typeof h === 'string' ? h : h.label))

  /* WIDE BY DEFAULT PAST EIGHT COLUMNS.

     This was opt-in, and two hundred of the four hundred-odd tables here have
     eight columns or more without ever opting in — so the squeeze that broke
     "Demo School" into "Demo Scho ol" was not one screen's bug, it was the
     default. Deciding it from the header count fixes every one of them and the
     next one somebody writes, which is the same argument the paging above
     already makes: a hundred tables should not each have to remember.

     `w-max min-w-full` is why this is safe to turn on rather than a trade: the
     table still fills the card when its content is narrow, and only outgrows
     it — into a container that has always scrolled — when the content genuinely
     needs the room. An explicit `wide` still wins, in both directions. */
  const roomy = wide ?? labels.length >= WIDE_AT

  /* TEN ROWS AT A TIME, everywhere, without touching a call site.

     A register that scrolls for six hundred rows has no shape: you cannot tell
     where you are in it, you cannot get back to what you just read, and the
     header leaves the screen before the tenth row arrives. A page is a place; a
     scroll position is not.

     Done here rather than per screen because there are roughly a hundred tables
     in this product and none of them should have to opt in. Children.toArray
     flattens whatever the caller mapped and yields one entry per row, so no
     screen changes shape to gain this.

     Below the page size nothing is drawn at all: a five-row table with a pager
     under it is furniture, not navigation. */
  const rows = Children.toArray(children)
  const [page, setPage] = useState(0)
  const [full, setFull] = useState(false)
  /* The chooser, for this table. The labels name the columns; the key names
     the table, so the choice survives leaving the screen and coming back. */
  const colLabels = head.map((h) => (typeof h === 'string' ? h : h.label))
  const colKey = tableKeyOf(colLabels)
  const hiddenCols = useHiddenColumns(colKey)
  const colNames = useColumnNames(colKey)
  const hideAt = colLabels.map((l, i) => (l.trim() !== '' && hiddenCols.includes(l) ? i : -1)).filter((i) => i >= 0)
  const lastShown = head.map((_, i) => i).filter((i) => !hideAt.includes(i)).pop() ?? -1
  const [colClass] = useState(() => 'tc-' + Math.random().toString(36).slice(2, 9))
  /* While a print is being built every row is drawn: the owner's prints came
     out as "1–10 of 11", the first page of the list and nothing more. */
  const printingAll = useSyncExternalStore(printAllStore.sub, printAllStore.get, () => false)
  /* Full screen means the whole list, scrolled — not four pages of it.

     Expanding a table is what somebody does when ten rows at a time is the
     problem, and answering with forty at a time is the same problem further
     away. Paged in the card, whole on the screen. */
  const size = full || printingAll || unpaged ? Math.max(rows.length, 1) : PAGE_SIZE
  const pages = Math.max(1, Math.ceil(rows.length / size))

  /* The list continues past the rows in hand.

     `canGrow` is the whole difference between a table that has an end and one
     that has a horizon. Where it is false every expression below reduces to
     what it computed before, which is why the untouched call sites are
     untouched. */
  /* The file is named for the table's first column heading and dated, so a
     folder of them is still legible in a week and yesterday's is still there. */
  const takeAway = () => {
    const stem = (labels[0] || 'table').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
    // Every row in the page before the export reads it (full screen may still be adding them).
    if (full && upto < rows.length) flushSync(() => setUpto(rows.length))
    const blob = new Blob(['﻿' + rowsToCSV(labels, rows, tableEl.current)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${stem || 'table'}-${new Date().toISOString().slice(0, 10)}.csv`
    document.body.appendChild(a)
    a.click()
    a.remove()
    // Safari has not finished with the URL when click() returns.
    setTimeout(() => URL.revokeObjectURL(url), 0)
  }

  /* Whether there is anything to page THROUGH -- which is a different question
     from whether the table has rows, and the reason the foot now stands for a
     six-row register as well as a six-hundred-row one. */
  const paging = rows.length > size || (!!onLoadMore && !!hasMore && !full)

  const canGrow = !!onLoadMore && !!hasMore
  const more = () => { if (canGrow && !loadingMore) onLoadMore!() }
  const sentinel = useRef<HTMLDivElement | null>(null)
  const tableEl = useRef<HTMLTableElement | null>(null)

  /* Snap back when the rows change underneath.

     Filter a 400-row list down to 12 while sitting on page 9 and the table is
     empty with a Previous button as the only clue about why. The row COUNT is
     the signal: a re-sort keeps its length and should keep your place, a filter
     does not. */
  /* Snapping back must not fight the loading.

     A page arriving makes the row count GROW, which is the one length change
     that means "you are still where you were, there is simply more below". A
     filter is what shortens it, and that is what the snap is for. So the snap
     now triggers on a shrink only; growth leaves the reader's place alone,
     and without this every Next past the loaded end would bounce them to
     page one. */
  const [seen, setSeen] = useState(rows.length)
  if (seen !== rows.length) {
    const shrank = rows.length < seen
    setSeen(rows.length)
    if (page > 0 && (shrank || !onLoadMore)) setPage(0)
  }

  const at = Math.min(page, pages - 1)

  /* FULL SCREEN, AND MORE ROWS WHILE IT IS.

     A table lives inside a card inside a page, so it gets whatever width is
     left after the sidebar and whatever height is left after the header — and
     ten rows at a time, which is the right page size for a card and a poor one
     for somebody actually working a register. A wide table then scrolls
     sideways inside a box narrower than the table, which is the worst way to
     read anything.

     Full screen fixes both at once. The same table, the same rows, the same
     sorting — 40 to a page instead of 10, because the room is there and the
     page size only ever existed to fit the card. */
  const start = at * size
  const shown = rows.length > size ? rows.slice(start, start + size) : rows

  /* FULL SCREEN DRAWS THE TOP FIRST, THEN THE REST.

     A roll of 800 opened full screen was one 2-second freeze on a slow phone
     (React building every row, then laying every card out). The rows are
     already here, so there is nothing to wait for and nothing to show a
     spinner about: the first screenful is drawn at once and the rest are
     added in small slices straight after, below the fold, while a spacer of
     the estimated height holds the scrollbar where the whole list will put
     it. A second or so later every row is in the page, so Ctrl+F, print,
     export and screen readers see the whole list exactly as before. */
  const labelled = useMemo(() => (full ? (Children.toArray(labelCells(rows, labels)) as ReactNode[]) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [full, children, labels.join('\u0001')])
  const [upto, setUpto] = useState(FULL_FIRST)
  const [rowEst, setRowEst] = useState(0)
  const growing = full && !printingAll && !!labelled && labelled.length > upto
  useEffect(() => { if (!full) { setUpto(FULL_FIRST); setRowEst(0) } }, [full])
  useEffect(() => {
    if (!growing) return
    const t = setTimeout(() => {
      const tb = tableEl.current?.tBodies[0]
      // From the first few cards, which are on screen and so really laid out.
      if (tb && tb.rows.length && !rowEst) {
        const few = [...tb.rows].slice(0, 8)
        setRowEst(few.reduce((a, r) => a + r.getBoundingClientRect().height, 0) / few.length)
      }
      setUpto((n) => n + FULL_STEP)
    }, 16)
    return () => clearTimeout(t)
  }, [growing, upto])

  /* Watch the bottom marker, inside whatever is scrolling it.

     `root: null` would watch the viewport, and in full screen the rows scroll
     inside `.scroll-x` while the viewport never moves -- so the marker would
     read as permanently visible and fetch the whole list at once, which is
     the exact thing this is here to avoid. The scroller is the root.

     Re-run when the loaded rows change: the marker moves down the document
     with each page, and an observer holding the old geometry stops firing
     after one. */
  useEffect(() => {
    const el = sentinel.current
    if (!el || !canGrow || loadingMore) return
    if (typeof IntersectionObserver === 'undefined') return
    const scroller = el.closest('.scroll-x') as HTMLElement | null
    const io = new IntersectionObserver(
      (entries) => { if (entries.some((e) => e.isIntersecting)) more() },
      // A screen of slack, so the fetch starts before the reader arrives at
      // the blank rather than after they have stopped at it.
      { root: scroller, rootMargin: '400px 0px' },
    )
    io.observe(el)
    return () => io.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [full, canGrow, loadingMore, rows.length])

  /* The corner controls float over the header's right end. The last heading
     keeps room for them (table-last-th), but a table wider than its box
     scrolls under them whatever that heading's padding, so a table that
     overflows gets the controls on their own row instead (owner, 2026-11-23:
     "PAY NOW", "DECIDED", "STATUS", "TAKEN BY" were under the eye). */
  const [cornerRow, setCornerRow] = useState(false)
  useEffect(() => {
    const table = tableEl.current
    const box = table?.parentElement
    if (full || !table || !box || typeof ResizeObserver === 'undefined') return
    /* Cheap: no read during the effect (which forced a layout per table, one
       after another, on mount). The observer's own first callback measures,
       reads for every table land in one frame, and the sizes it hands over are
       used instead of asking the layout again. */
    let raf = 0, boxW = 0
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) if (e.target === box) boxW = e.contentRect.width
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        const over = table.offsetWidth > (boxW || box.clientWidth) + 2
        setCornerRow((was) => (was === over ? was : over))
      })
    })
    ro.observe(box); ro.observe(table)
    return () => { ro.disconnect(); if (raf) cancelAnimationFrame(raf) }
  }, [full])

  useEffect(() => {
    if (!full) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFull(false) }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [full])

  const body = (
    /* `.scroll-x`, not a bare overflow-x-auto: it draws the bar and the edge
       shadow that say the table continues past the card. See index.css.

       The width rule below is the other half of the same problem — a `wide`
       table is one whose columns cannot be squeezed, so it is sized to its
       content and allowed to run past the card, which is precisely the case
       the scroll affordance exists to announce. */
    /* The scroller wraps the TABLE ONLY.

       The pager used to sit inside it. On a wide table -- one whose columns
       cannot be squeezed, so it is sized to its content and runs past the card
       -- that meant scrolling right to read the last column carried Previous
       and Next off the screen with it, and the only way back to them was to
       scroll left again. The controls that move you through the rows must not
       be reachable only from one horizontal position. */
    <div className="table-frame" data-layout={layout === 'scroll' ? 'scroll' : undefined} data-full={full ? '' : undefined}
         style={full && rowEst ? ({ '--row-est': `${Math.round(rowEst)}px` } as CSSProperties) : undefined}>
      {/* The columns this person has turned off are hidden by their position
          rather than by not rendering them: the rows belong to the screen
          that drew them, and this component cannot reach inside somebody
          else's <tr> to drop a cell. Not applied to an empty or loading
          table, whose single wide cell is not in those columns at all. */}
      {hideAt.length > 0 && !empty && !loading && (
        <style>{hideAt.map((i) => `.${colClass} > thead th:nth-child(${i + 1}), .${colClass} > tbody td:nth-child(${i + 1}) { display: none }`).join('')}</style>
      )}
      <div className="scroll-x">
      <table
        ref={tableEl}
        className={cn(
          'responsive-table text-[14px]',
          noRowHover && 'no-row-hover',
          colClass,
          // A table scrolled sideways must not carry away the column naming
          // the row, so is-wide freezes the first column -- see index.css.
          // On a narrow screen index.css freezes it for every table, because
          // NARROW_WIDE has made every table one that can scroll sideways.
          roomy ? 'is-wide w-max min-w-full' : cn('w-full', NARROW_WIDE),
        )}
      >
        <thead>
          <tr>
            {head.map((h, i) => {
              const original = typeof h === 'string' ? h : h.label
              /* The school's word for it, if it has one. The original is
                 still what sorting, hiding and data-label key off. */
              const label = colNames[original] ?? original
              const key = typeof h === 'string' ? undefined : h.key
              const active = !!key && sort?.sortKey === key
              // A money column is read as a column of digits lined up on the
              // right; its header has to sit over them or the eye has to find
              // the pairing twice.
              const right = typeof h !== 'string' && h.align === 'right'
              // 12px medium, sentence case. Uppercase letter-spaced headers
              // shout across a table that is trying to be read quietly.
              return (
                <th
                  key={`${i}:${label}`}
                  aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                  className={cn(
                    'whitespace-nowrap px-[var(--card-pad)] py-2.5 text-[12px] font-medium text-muted-foreground',
                    NARROW_PAD,
                    right ? 'text-right' : 'text-left',
                    i === lastShown && 'table-last-th',
                  )}
                >
                  {key && sort ? (
                    <button
                      type="button"
                      onClick={() => sort.toggle(key)}
                      className={cn(
                        'inline-flex items-center gap-1 rounded-sm transition-colors',
                        'hover:text-foreground',
                        active && 'text-foreground',
                      )}
                    >
                      {label}
                      {/* The arrow only appears on the sorted column. A chevron
                          on every header is a row of noise pointing nowhere. */}
                      {active &&
                        (sort.dir === 'asc' ? (
                          <ChevronUp className="h-3 w-3" />
                        ) : (
                          <ChevronDown className="h-3 w-3" />
                        ))}
                    </button>
                  ) : (
                    label
                  )}
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {loading ? (
            <SkeletonRows rows={loadingRows} cols={head.length} height={loadingRowHeight} />
          ) : empty ? (
            <tr>
              <td colSpan={head.length} className="px-[var(--card-pad)] py-12 text-center text-[14px] text-muted-foreground">
                {/* A quiet line glyph over the sentence, so an empty table reads
                    as "nothing here yet" rather than as a table that broke. */}
                <span className="mx-auto mb-2 grid size-10 place-items-center rounded-full bg-muted/70">
                  <Inbox className="h-[18px] w-[18px]" strokeWidth={1.5} aria-hidden="true" />
                </span>
                {emptyLabel}
              </td>
            </tr>
          ) : (
            <>
              {labelled ? (growing ? labelled.slice(0, upto) : labelled) : labelCells(shown, labels)}
              {/* NEVER A BLANK WHERE ROWS ARE COMING.

                  The rows already on screen stay exactly where they are and
                  the shimmer goes underneath them, which is the shape of the
                  answer: this is not a new table, it is more of this one. */}
              {loadingMore && <SkeletonRows rows={3} cols={head.length} />}
            </>
          )}
        </tbody>
      </table>
      {/* THE BOTTOM OF THE SCROLL, ASKING FOR MORE.

          Full screen is the mode where the reader scrolls rather than pages,
          so there is no Next to press and reaching the end has to be the
          request. A zero-height marker after the last row, watched inside the
          scroller it lives in: when it comes into view the next page is
          already being fetched by the time the reader gets there. */}
      {growing && rowEst > 0 && <div aria-hidden="true" style={{ height: Math.round(rowEst * (labelled!.length - upto)) }} />}
      {full && canGrow && <div ref={sentinel} aria-hidden="true" className="h-px w-px" />}
      </div>

        {/* Full screen scrolls; the sentinel below is its Next, so a pager there
            would be two controls for one move. */}
        {/* A SHORT TABLE HAS A FOOT TOO.

            The bar below used to appear only when there were more rows than a
            page, which is exactly the table that needs a pager and says nothing
            about which table needs taking away. A register of six rows is as
            likely to be wanted in a spreadsheet as one of six hundred, so the
            bar now stands whenever there are rows at all: with the range and
            the pager when there is paging to do, and with the export alone when
            there is not. */}
        {rows.length > 0 && (
          <div data-table-foot="" className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t px-[var(--card-pad)] py-2.5">
            {/* Where you are, in the rows' own terms. "Page 3 of 9" needs
                arithmetic before it answers "have I passed the Ks yet"; the row
                numbers answer it directly.

                And "of" counts the whole list, not the part fetched so far. A
                denominator that climbs while you read is a worse answer than
                none, so where the server has not counted this says "120+". */}
            {paging ? (
              <p className="whitespace-nowrap text-[12.5px] tabular-nums text-muted-foreground">
                {start + 1}–{Math.min(start + size, rows.length)} of{' '}
                {total != null ? total : canGrow ? `${rows.length}+` : rows.length}
              </p>
            ) : (
              <p className="whitespace-nowrap text-[12.5px] tabular-nums text-muted-foreground">
                {rows.length} {rows.length === 1 ? 'row' : 'rows'}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              {!noExport && (
              <Button variant="secondary" className="no-print" onClick={onExport ?? takeAway}
                      title={`Download these ${rows.length} rows as CSV`}>
                <Download className="h-3.5 w-3.5" />
                Export
              </Button>
              )}
              {paging && (
              <Button size="sm" variant="secondary" disabled={at === 0}
                      onClick={() => setPage(at - 1)}>
                Previous
              </Button>
              )}
              {/* NEXT PAST THE LAST LOADED ROW.

                  On the final loaded page Next used to grey out, and that grey
                  was the product telling a school of 345 that it had 200
                  children. Where more exists it now asks for it and advances:
                  `page` keeps the reader's intent while `at` stays clamped to
                  what has arrived, so the rows on screen do not blank out
                  mid-fetch -- they are simply joined by the next ten when the
                  answer lands. */}
              {paging && (
              <Button size="sm" variant="secondary"
                      disabled={at >= pages - 1 && !canGrow}
                      onClick={() => {
                        if (at >= pages - 1) more()
                        setPage(at + 1)
                      }}>
                Next
              </Button>
              )}
            </div>
          </div>
        )}
    </div>
  )

  if (!full) {
    return (
      <div className="relative [container-type:inline-size]" data-table-expandable="">
        {/* Beside the expand control, which is the other thing you can do to
            a table as a whole. Same weight, same corner, so the pair reads as
            one set of table controls rather than a new button appearing. */}
        {/* On phones the pair sits in its own row above the table: floated
            over the header it covered the last column's label (320-430). */}
        <div className={cn('table-corner absolute right-2 top-1 z-20 flex items-center gap-1 max-sm:static max-sm:justify-end max-sm:gap-3 max-sm:px-2 max-sm:pb-1 max-sm:pt-1', cornerRow && 'table-corner-row')}>
        <div>
          <ColumnChooser
            labels={colLabels}
            hidden={hiddenCols}
            onChange={(next) => setHiddenColumns(colKey, next)}
            names={colNames}
            onRename={(next) => setColumnNames(colKey, next)}
          />
        </div>
        <button
          type="button"
          onClick={() => setFull(true)}
          aria-label="Expand this table to the full screen"
          title="Expand to full screen"
          /* Visible without hovering.

             It was opacity-0 until the pointer crossed the table, so the one
             control that makes a long list readable was a secret kept from
             everybody who did not happen to sweep the mouse over it — and from
             everybody on a touch screen, where there is no hover at all. Faint
             until wanted, rather than absent until discovered. */
          /* `tap-inline`: a 44px target on touch without a 44px box. Grown
             to 44 by the coarse-pointer rule, the square was taller than the
             header row and sat over the first row's last cell as well. */
          className="tap-inline tap-grow relative grid size-8 place-items-center rounded-sm
                     border border-border bg-card text-muted-foreground opacity-60
                     transition-opacity hover:text-foreground hover:opacity-100
                     focus-visible:opacity-100 group-hover/table:opacity-100"
        >
          <Maximize2 className="h-4 w-4" aria-hidden="true" />
        </button>
        </div>
        {body}
      </div>
    )
  }

  /* Into the body, or the Close button cannot be clicked.

     `:where(.card, .cell, …):active` scales by 0.99 on press — a deliberate
     touch, and a transform on an ancestor makes `position: fixed` resolve
     against that ancestor instead of the viewport. The dialog renders inside
     the card holding the table, so pressing Close put the card into :active,
     the dialog re-anchored to the card's box mid-press, and it jumped out from
     under the cursor before mouseup. The click never completed and the screen
     appeared stuck.

     No ancestor can be a containing block for something parented to the body,
     which also settles the z-index and the clipping in one move. */
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Table, full screen"
      className="vv-screen-phone fixed inset-0 z-[95] flex flex-col bg-background p-3 sm:p-5"
    >
      <div className="mb-2 flex shrink-0 items-center justify-between gap-3">
        <p className="text-[13px] tabular-nums text-muted-foreground">
          {/* The size of the list, not of what has loaded. Scrolling a roll
              of 345 should not be watched over by a counter reading 40. */}
          {total ?? rows.length} {(total ?? rows.length) === 1 ? 'row' : 'rows'}
          {total == null && canGrow ? '+' : ''}
          {loadingMore ? ' · loading more' : ''}
        </p>
        <Button size="sm" variant="secondary" onClick={() => {
          setFull(false)
          if (typeof document !== 'undefined' && document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {})
          }
        }}>
          <X className="h-3.5 w-3.5" />
          Close
        </Button>
      </div>
      {/* The one part that is genuinely different full screen: the table gets
          the height, so the scroll happens inside it and the header stays.

          The height has to reach `.scroll-x` itself, not stop at a wrapper
          around it. A sticky header sticks to its nearest scrolling ancestor,
          and `.scroll-x` is one the moment it has overflow-x -- but with no
          bounded height it never scrolls vertically, so the header had nothing
          to stick to and scrolled away with the rows. Full screen exists to
          page through forty rows at a time, which is exactly when losing the
          column names hurts.

          So the frame becomes a column: the scroller takes the leftover height
          and scrolls in both directions, and the pager underneath it stays put
          at the bottom instead of travelling with the rows. */}
      <div
        className="min-h-0 flex-1 rounded-[3px] border
                   [&>.table-frame]:flex [&>.table-frame]:h-full [&>.table-frame]:flex-col
                   [&_.scroll-x]:min-h-0 [&_.scroll-x]:flex-1 [&_.scroll-x]:overflow-auto"
      >
        {body}
      </div>
    </div>,
    document.body,
  )
}

/**
 * Walks the rows and hands each cell the header above it.
 *
 * A cell that spans columns gets no label — it is a full-width note, not a
 * field, and labelling it with whichever header it happens to start under
 * would be worse than leaving it bare.
 *
 * ---
 * The rows passed to <Table> must be `<tr>` elements, not components that
 * render one. This walk sees the element it is given: for `<tr>` it finds the
 * cells and labels them, but for `<MyRow />` it finds `props.children` of the
 * component element — which is undefined — so it labels nothing, the cells
 * arrive without data-label, and every row of that table collapses below 640px
 * into unlabelled values. The table still looks right on a desktop, which is
 * why this has been shipped four times.
 *
 * A row that needs its own state or a second expanded `<tr>` should be a plain
 * function returning an ARRAY of `<tr>`s, called in the map rather than mounted
 * as an element:
 *
 *     {rows.map((r) => lineRows(r, { open: open.has(r.id), onToggle }))}
 *
 * Children.map flattens the array and each `<tr>` is walked normally. A
 * fragment does not work — it is one element whose children are the rows, so
 * each `<tr>` inside it would be labelled as though it were a cell.
 */
function labelCells(rows: ReactNode, head: string[]): ReactNode {
  return Children.map(rows, (row) => {
    if (!isValidElement(row)) return row
    const props = row.props as { children?: ReactNode }
    let column = 0
    const cells = Children.map(props.children, (cell) => {
      if (!isValidElement(cell)) return cell
      const cellProps = cell.props as { colSpan?: number }
      const label = cellProps.colSpan && cellProps.colSpan > 1 ? undefined : head[column]
      column += cellProps.colSpan ?? 1
      return cloneElement(cell as ReactElement<{ label?: string }>, { label })
    })
    return cloneElement(row as ReactElement<{ children?: ReactNode }>, {}, cells)
  })
}

export function Td({
  children,
  className,
  colSpan,
  label,
  onClick,
}: {
  children?: ReactNode
  className?: string
  colSpan?: number
  /** For a cell inside a clickable row that must not open it (a checkbox). */
  onClick?: (e: { stopPropagation(): void }) => void
  /** Injected by Table; surfaced as the field name in the stacked layout. */
  label?: string
}) {
  return (
    <td
      colSpan={colSpan}
      onClick={onClick}
      data-label={label}
      className={cn('px-[var(--card-pad)] [padding-block:var(--row-py)]', NARROW_PAD, className)}
    >
      {children}
    </td>
  )
}

const TONES = {
  neutral: 'bg-muted-foreground',
  success: 'bg-success',
  danger: 'bg-destructive',
  primary: 'bg-primary',
  warning: 'bg-warning',
  info: 'bg-info',
} as const

/**
 * A status: a word on a light tint of its colour.
 *
 * It was a coloured dot before the word, and the dot read as a bullet point
 * -- "• 1-3" in an ageing table looked like a list item, not a state -- so
 * it is gone from the whole product. The tint is quiet enough that a column
 * of them does not become a colour chart, and the word still carries the
 * meaning. `solid` is kept for callers that asked for it; it draws the same.
 */
export function Badge({
  children,
  tone = 'neutral',
  solid: _solid,
  className,
}: {
  children: ReactNode
  tone?: keyof typeof TONES
  solid?: boolean
  /* Spacing, almost always: a badge set straight after a sentence has nothing
     between it and the last character. The caller says how much room it wants
     rather than every badge in the product carrying a margin it may not need. */
  className?: string
}) {
  return (
    <span
      title={typeof children === 'string' ? children : undefined}
      className={cn(
        /* max-w-full + an inner truncate: a long label ellipsizes inside its
           cell instead of pushing the row wide; the whole text is the title. */
        'badge-pill inline-flex min-w-0 max-w-full items-center whitespace-nowrap rounded-md px-1.5 py-0.5 text-[12px] font-medium leading-tight',
        tone === 'success' && 'bg-success/10 text-success',
        tone === 'danger' && 'bg-destructive/10 text-destructive',
        tone === 'warning' && 'bg-warning/15 text-warning',
        tone === 'primary' && 'bg-primary/10 text-primary',
        tone === 'info' && 'bg-info/10 text-info',
        tone === 'neutral' && 'bg-muted text-secondary-foreground',
        className,
      )}
    >
      <span className="min-w-0 truncate [&>svg]:me-1 [&>svg]:inline [&>svg]:align-[-0.15em]">{children}</span>
    </span>
  )
}

export function Button({
  pending,
  children,
  onClick,
  disabled,
  variant = 'primary',
  type = 'button',
  title,
  size = 'md',
  tone,
  className,
  ariaHasPopup,
  ariaExpanded,
  ariaDescribedBy,
  needsNetwork,
  why,
}: {
  /** Why the button is off, in a few words; said when somebody presses it. */
  why?: string
  /** Money, logins, publishing, admissions: never kept for later. Offline,
      the button is off and says "Needs internet" (lib/offline-policy.ts). */
  needsNetwork?: boolean
  pending?: boolean
  children: ReactNode
  onClick?: () => void
  disabled?: boolean
  variant?: 'primary' | 'secondary' | 'ghost' | 'ink' | 'outline'
  /** For a button that opens a menu: what it opens, and whether it is open. */
  ariaHasPopup?: 'menu' | 'listbox' | 'dialog'
  ariaExpanded?: boolean
  /** The id of the line that says why the button is off. */
  ariaDescribedBy?: string
  type?: 'button' | 'submit'
  /* The tooltip, and the accessible name that has to go with it.

     A button whose only child is an icon has no name at all: the mouse gets
     nothing on hover and a screen reader announces "button". `title` gives
     the first, and is invisible to the second — so when a caller supplies one
     it becomes the aria-label too, rather than leaving an icon-only control
     unnamed in the one place it matters most. */
  title?: string
  size?: 'sm' | 'md'
  /** Destructive actions borrow the semantic red rather than the accent. */
  tone?: 'danger'
  className?: string
}) {
  // `ink` and `outline` are the previous names; kept resolving so a missed
  // call site degrades to the right level instead of to an unstyled button.
  const level =
    variant === 'ink' ? 'primary' : variant === 'outline' ? 'secondary' : variant
  const online = useOnline()
  const cut = needsNetwork && !online
  const done = useJustDone(pending, lastConfirmationAt)

  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled || pending || cut}
      aria-busy={pending || undefined}
      title={title}
      data-needs-network={cut || undefined}
      aria-label={title}
      aria-haspopup={ariaHasPopup}
      aria-expanded={ariaExpanded}
      aria-describedby={ariaDescribedBy}
      /* `btn` and the level are what index.css reads to put the button on
         the elevation ladder: a key at level 1, sunk on press, flat when
         ghost. The classes below paint colour only. */
      data-variant={level}
      data-size={size}
      data-tone={tone}
      data-done={done || undefined}
      data-why={(disabled && why) || undefined}
      className={cn(
        'btn',
        /* nowrap because the height is fixed. A label that wraps does not make
           the button taller, it spills out of it — which is what a narrow last
           column in a wide table does to a two-syllable word. */
        'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-sm font-medium',
        'transition-colors duration-150',
        'disabled:pointer-events-none disabled:opacity-50',
        /* A FINGER IS NOT A MOUSE POINTER.

           32px and 36px are comfortable to click and too small to tap: the
           usual floor is 44px, and every button in this product -- Pay, Sign
           in, Dismiss, every action in every table -- was under it on a phone.
           A parent stabbing twice at "Pay" is not a parent with a steady hand,
           it is a target built for a cursor.

           The visible box is unchanged. The height grows only where there is a
           coarse pointer, which is the query that asks the real question --
           "is this being touched" -- rather than guessing from screen width
           and making a tablet with a trackpad look clumsy.

           px grows with it. A 44px-tall button 20px wide is still a miss; the
           floor applies to both axes or it applies to neither.

           WRITTEN IN PIXELS, AND THAT IS THE WHOLE POINT.

           The first attempt at this floor used `h-11`, which is Tailwind for
           2.75rem, which is 44px only on a page whose root font size is the
           browser default of 16px. This one is not: index.css pins
           `html { font-size: 14px }` for the dense enterprise baseline, so a
           rem here is 14px and `h-11` came out at 38.5px. The rule was in the
           deployed stylesheet, it matched, it won the cascade, and it still
           produced a button five and a half pixels under the floor it was
           written to enforce -- which is the worst kind of fix, the kind that
           looks done.

           An accessibility minimum is a physical measurement of a fingertip.
           It does not scale with the body text and it must not be expressed
           in a unit that does. `min-h` rather than `h` so that a label which
           does wrap grows the box instead of spilling out of it, and `min-w`
           so a single-icon button is not a 44px-tall sliver. */
        /* ROOM EITHER SIDE OF THE WORDS.

           10px of padding on a 13px label puts "Use our own account" hard
           against the edge of its own pill: the button reads as a box that
           happens to contain text rather than a label with a shape around it.
           12 and 16 are the least that look deliberate at these sizes, and
           they are what the coarse-pointer floor was already raising them to
           on a phone -- so this is the desktop catching up with the handset
           rather than a new measurement. */
        size === 'sm'
          ? 'h-8 px-3 text-[13px] max-sm:h-auto max-sm:min-h-[var(--tap)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:px-[14px]'
          : 'h-[var(--control-h)] px-4 text-[14px] max-sm:h-auto max-sm:min-h-[var(--tap)] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:min-w-[44px] [@media(pointer:coarse)]:px-[16px]',
        level === 'primary' &&
          (tone === 'danger'
            ? 'bg-destructive text-white hover:bg-destructive/90'
            : 'bg-primary text-primary-foreground hover:bg-primary/90'),
        level === 'secondary' &&
          cn(
            /* text-card-foreground, not inherited.

               This set a background and no colour, so the label took whatever
               an ancestor happened to be using. Inside a dark shell that is
               black on a dark card: measured at 1.13:1 on the fee dashboard,
               where Export by class, Print and Export CSV were readable only
               as faint outlines. bg-card and text-card-foreground are a pair;
               using half of a pair is what makes a control invisible in one
               theme and fine in the other. */
            'border bg-card text-card-foreground hover:bg-accent',
            tone === 'danger' && 'border-destructive/30 text-destructive hover:bg-destructive/5',
          ),
        level === 'ghost' &&
          cn(
            /* A visible edge at rest (owner, 2026-10-30: "button is not there"):
               a ghost read as plain text. Hover tints and lifts the edge. */
            'border border-border/80 bg-card/50 text-secondary-foreground hover:border-primary/40 hover:bg-accent hover:text-foreground',
            tone === 'danger' && 'text-destructive hover:bg-destructive/5',
          ),
        className,
      )}
    >
      {pending && <TriLoader size={14} className="-ml-0.5 mr-1.5" />}
      {done && !pending && (
        <svg viewBox="0 0 24 24" className="btn-tick -ml-0.5 h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12.5l4.5 4.5L19 7.5" />
        </svg>
      )}
      {cut ? 'Needs internet' : children}
    </button>
  )
}

/* Words that take something away: the yes is red without being told. */
const TAKES_AWAY = /^(delete|remove|discard|void|unlink|revoke|forget|reject|suspend)\b/i

/**
 * A button that asks once before doing something you cannot undo.
 *
 * Two-step inline rather than window.confirm: the browser dialog cannot be
 * styled, blocks the whole tab, and — the part that matters — says nothing
 * about *what* is about to happen, so people learn to dismiss it. Here the
 * question replaces the button in place and names the consequence.
 *
 * The confirm state resets on blur and on Escape, so an accidental click is
 * one keystroke away from harmless.
 */
export function ConfirmButton({
  children,
  confirmLabel,
  question,
  onConfirm,
  disabled,
  variant = 'secondary',
  size = 'sm',
  tone,
  label,
}: {
  children: ReactNode
  /** What the confirming button says — a verb, not "OK". */
  confirmLabel: string
  /** The consequence, in one short line. */
  question: string
  onConfirm: () => void
  disabled?: boolean
  variant?: 'primary' | 'secondary' | 'ghost'
  size?: 'sm' | 'md'
  tone?: 'danger'
  /* What the control is, for a caller whose children are an icon.

     The question below only appears after the click, so an icon-only trigger
     said nothing at all until somebody had already pressed it — which is the
     wrong order for a control that resets a password. */
  label?: string
}) {
  const [asking, setAsking] = useState(false)

  /* THE QUESTION IS A POPUP, EVERYWHERE (owner, 2026-11-18).

     This used to open the confirm inline, a dashed strip beside the trigger
     that a stray click or a scroll could dismiss without a word. A real
     centred dialog asks once, plainly -- "Delete this response?" -- with the
     consequence spelt out and a clear Cancel, the same on a phone and a desk,
     and nothing else on the screen reachable until it is answered. One change
     here moves every ConfirmButton in the app. */
  return (
    <>
      <Button
        variant={variant}
        size={size}
        disabled={disabled}
        title={label}
        tone={tone}
        onClick={() => setAsking(true)}
      >
        {children}
      </Button>
      {asking && (
        <Dialog
          open
          width="22.5rem"
          initialFocus="panel"
          onClose={() => setAsking(false)}
          /* The question is the heading: "Please confirm" over it said nothing. */
          title={<span className="block text-balance text-[18px] leading-snug">{question}</span>}
          label={question}
          bodyClassName="hidden"
          panelProps={{ 'data-ask': '' }}
          footer={
            <>
              <Button variant="secondary" onClick={() => setAsking(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                tone={tone ?? (TAKES_AWAY.test(confirmLabel) ? 'danger' : undefined)}
                className="confirm-pulse"
                disabled={disabled}
                onClick={() => {
                  setAsking(false)
                  onConfirm()
                }}
              >
                {confirmLabel}
              </Button>
            </>
          }
        >
          {null}
        </Dialog>
      )}
    </>
  )
}

/** A labelled checkbox. A bare box with text beside it is not clickable text. */
export function Checkbox({
  checked,
  onChange,
  label,
  hint,
  srLabel,
  disabled,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  hint?: string
  /* What a screen reader should call this box when the column supplies the
     meaning and the cell cannot repeat it.

     A checkbox in a table of people is the case: the header says "Charge" and
     the row says whose fine it is, so a visible label on every box would be
     thirty repetitions of the same word down the column. Passing label="" was
     how that was written, and it left the control with no accessible name at
     all — "checkbox, unchecked", thirty times, on the box that decides who
     gets charged money. Name it here instead: invisible, and the only name the
     control has. */
  srLabel?: string
  /** Shown but not changeable, e.g. a channel that is not set up yet. */
  disabled?: boolean
}) {
  return (
    <label className={cn('inline-flex items-start gap-2 text-[13px]', disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer')}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        aria-label={srLabel || undefined}
        className="ck-draw mt-0.5 h-[16px] w-[16px] shrink-0"
      />
      <span>
        {label}
        {hint && <span className="block text-[12px] text-muted-foreground">{hint}</span>}
      </span>
    </label>
  )
}

/**
 * A dropdown, optionally one the school may extend.
 *
 * Pass `kind` and the list stops being the vendor's opinion of what exists.
 * The literal `options` stay as the built-in suggestions; the school's own
 * additions for that kind are appended, and a final "+ Add your own" entry
 * turns the control into a text box for as long as it takes to type one.
 *
 * Without `kind` this is exactly the plain select it always was, which is the
 * right answer for anything the code branches on — a status, a yes/no, a
 * scope. Those are not vocabulary, they are logic, and a school inventing a
 * sixth invoice status would break every report that groups by it.
 */
/**
 * A dropdown you can type into.
 *
 * Every list in this product is a school's own data — forty teachers, thirty
 * sections, twenty roles — and a native select makes you scroll all of them to
 * reach the one you already know the name of. So this filters as you type.
 * Same props as before, so every dropdown in the application inherits it
 * without being touched.
 *
 * `kind` adds the other half: where the list is vocabulary rather than
 * records, typing something that is not on it offers to add it, and the value
 * joins the list for the whole school.
 *
 * Every other list of *words* now takes a typed value too, without needing a
 * kind: the text becomes the value, used here and not added to any shared
 * vocabulary. A school whose relation is "Grandmother", whose medium is
 * "Urdu", whose designation is "Correspondent" should not be stopped by a list
 * somebody else wrote.
 *
 * Lists of *records* are exempt, and the difference is not a matter of taste:
 * you cannot allocate a subject to a teacher who does not exist. Those lists
 * are recognised by their values being ids rather than words, so nothing has
 * to remember to opt out — a dropdown of people keeps filtering and never
 * invents, exactly as before.
 *
 * Deliberately not a native <select>. That gets typeahead free but only on the
 * first letter, only while the menu is open, and never on the middle of a
 * name, which is how people actually search for "Priya Rao" by typing "rao".
 */
/* Menu rows measure 30px tall, which is a comfortable mouse target and half
   of what a thumb needs. Only the touch case is widened, so the dense list a
   mouse user reads at a glance stays dense. */
const COARSE_ROW = '[@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:text-[15px]'

/* An on/off switch. ON is the system green (.sys-switch in
   styles/color-system.css). 44px tap area on phones, 40px on desktop. */
export function Switch({
  on,
  onChange,
  label,
  disabled,
  title,
}: {
  on: boolean
  onChange: (v: boolean) => void
  /** The accessible name: a switch beside a row's text still needs its own. */
  label: string
  disabled?: boolean
  title?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      title={title}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="m-0 inline-flex h-11 w-12 shrink-0 items-center justify-center rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 sm:h-10"
    >
      <span
        aria-hidden="true"
        className={cn('sys-switch relative h-6 w-10 rounded-full border transition-colors duration-150', on ? 'bg-primary' : 'border-border bg-muted')}
      >
        <span className={cn('absolute top-[3px] size-4 rounded-full bg-card shadow-sm left-[3px] transition-transform duration-200 ease-out motion-reduce:transition-none', on ? 'translate-x-[16px]' : 'translate-x-0')} />
      </span>
    </button>
  )
}

export function Select({
  value,
  onChange,
  options,
  placeholder,
  kind,
  addLabel = 'Add your own',
  allowCustom,
  roomy,
}: {
  value: string
  onChange: (v: string) => void
  options: { value: string; label: string }[]
  placeholder?: string
  /** Enables school-defined additions. Must be a kind the server publishes. */
  kind?: string
  addLabel?: string
  /** Overrides the id-detection when a caller knows better either way. */
  allowCustom?: boolean
  /** Taller rows and larger text in the list, for a short list of actions. */
  roomy?: boolean
}) {
  const [open, setOpen] = useOpenState(false)
  const phone = useIsPhone()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  /* Whether anything has been typed since the menu opened. Until then the
     box keeps showing the chosen label: it used to swap to an empty query the
     moment it was clicked, with the choice greyed out as placeholder text,
     which read as the selection having been lost. */
  const [typed, setTyped] = useState(false)
  const [custom, setCustom] = useState<{ value: string; label: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  /* GET /setup/options needs institution.read (as in Go). A parent or
     student holds no such grant, so asking only filled the console with a
     403 on every form carrying a school-extensible list. */
  const mayReadOptions = useCan()('institution.read')

  useEffect(() => {
    if (!kind || !mayReadOptions) return
    let live = true
    api
      .get<{ items: { value: string; label: string; custom?: boolean }[] }>(
        `/api/v1/setup/options?kind=${encodeURIComponent(kind)}`,
      )
      .then((r) => { if (live) setCustom((r.items ?? []).filter((o) => o.custom)) })
      .catch(() => { /* the built-in list still works */ })
    return () => { live = false }
  }, [kind, mayReadOptions])

  // Closing on an outside click rather than on blur: blur fires before the
  // click that chose an option, so a blur-closed menu is a menu you cannot
  // click anything in.
  /* TYPED, NOT CLICKED (2026-10-12, found testing the enquiry form: "Grade 6"
     typed into Class sought and the suggestion not clicked saved nothing).
     Leaving the box -- a click elsewhere or Tab -- keeps the typed text when
     it names exactly one option. A partial word still picks nothing. */
  const exactRef = useRef<{ value: string } | undefined>(undefined)
  const pickRef = useRef(onChange)
  pickRef.current = onChange
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node) && !inOptionSheet(e.target)) {
        const m = exactRef.current
        if (m) pickRef.current(m.value)
        setOpen(false); setQuery(''); setTyped(false)
      }
    }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])

  /* Where the menu goes, in viewport coordinates.

     The trigger may be inside a table that scrolls sideways, so its position
     is only knowable at the moment the menu opens — and has to be re-read if
     anything scrolls underneath it while it is open. */
  const [box_, setBox_] = useState<
    { left: number; width: number; top?: number; bottom?: number; maxH?: number } | null>(null)

  useEffect(() => {
    if (!open || phone) {
      setBox_(null)
      return
    }
    const place = () => {
      const el = box.current
      if (!el) return
      const r = el.getBoundingClientRect()
      /* Above the trigger when there is no room below it. A menu opening off
         the bottom of the window is the same fault as one clipped by a table:
         the options exist and cannot be reached. */
      /* THE KEYBOARD IS PART OF THE SCREEN. window.innerHeight does not
         shrink for the on-screen keyboard on iOS or in a WebView, so a list
         placed "below the field" was placed under the keyboard, with one
         option's top edge peeping out above it -- the screenshot. The visual
         viewport is what is actually visible; measure against that, and cap
         the list's height to the room it really has. */
      /* Opening upwards is anchored by its BOTTOM edge, not its top.

         Guessing the menu's height and subtracting it — which is what the top
         calculation did — is right only when the menu is exactly that tall. A
         two-option menu was placed 256px above the field and floated in the
         middle of the card with nothing under it, which reads as a menu
         belonging to some other control. Anchoring the bottom to just above
         the trigger is correct for a menu of any height. */
      /* Kept 8px inside the screen sideways too: a field at the card's
         right edge on a tablet put the list's edge on the screen's. */
      /* Now one shared sum (components/place.ts): 16px gutters on a phone. */
      const q = placePanel(r, currentViewport(), { width: r.width, height: 220, gap: 4, maxHeight: 256 }, window.innerHeight)
      setBox_(
        q.up
          ? { left: q.left, bottom: q.bottom, width: q.width, maxH: q.maxHeight }
          : { left: q.left, top: q.top, width: q.width, maxH: q.maxHeight },
      )
    }
    place()
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    const vv = window.visualViewport
    vv?.addEventListener('resize', place)
    vv?.addEventListener('scroll', place)
    return () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      vv?.removeEventListener('resize', place)
      vv?.removeEventListener('scroll', place)
    }
  }, [open, phone])

  const all = kind ? [...options, ...custom] : options
  const selected = all.find((o) => o.value === value)
  const q = query.trim().toLowerCase()
  const shown = q ? all.filter((o) => o.label.toLowerCase().includes(q)) : all
  exactRef.current = typed && q ? (() => { const hits = all.filter((o) => o.label.toLowerCase() === q); return hits.length === 1 ? hits[0] : undefined })() : undefined
  /* OFFERED ONLY TO SOMEBODY WHO MAY DO IT.

     Adding to a vocabulary writes a row every form in the school then reads,
     so it is gated on institution.settings.write — correctly. What was wrong
     was offering it to everyone: a clerk typing "telugu" was shown
     "+ Add a language: telugu", pressed it, and got
     "missing permission: institution.settings.write" in red underneath. The
     product asked them to do a thing and then refused them for doing it.

     Hidden rather than disabled. A greyed row that can never become live is
     an advert wearing the clothes of a feature, and the person reading it
     cannot tell it from something broken. */
  const mayExtend = useCan()('institution.settings.write')
  const canAdd = mayExtend && !!kind && !!q
    && !all.some((o) => o.label.toLowerCase() === q)

  /* Words or records?
   *
   * A value that is a uuid names a row somebody else owns — a class, a
   * teacher, a fee head — and typing a new one would send the server an id
   * that does not exist. A value that is a word is the answer itself, and
   * there is no reason a school cannot give one the list did not think of.
   * One list of ids anywhere is enough to settle it for the whole dropdown. */
  const isID = (v: string) =>
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
  /* EXTENDING THE LIST AND ANSWERING THE QUESTION ARE DIFFERENT ACTS.

     freeText required !kind, so a vocabulary dropdown never accepted a typed
     answer. Combined with gating the add on institution.settings.write, that
     left a clerk with an EMPTY mother-tongue list, no way to add to it and no
     way to type — a required field with no possible value. Several of these
     kinds ship with no built-in options at all, mother tongue among them, so
     the list is empty until somebody with settings.write fills it.

     The two things are not the same. Adding "Telugu" to the school's list is
     a shared change every form then reads, and is rightly a settings act.
     Writing "Telugu" on this child's record is an answer about this child.
     Somebody who may edit the child may answer the question.

     Still refused where the options are ids — a class, a teacher, a fee head.
     Typing a new one there would send the server an id that does not exist. */
  const wordList = all.length === 0 || !all.some((o) => isID(o.value))
  const freeText = allowCustom ?? ((!kind || !mayExtend) && wordList)
  const canUseTyped =
    freeText && !!q && !all.some((o) => o.label.toLowerCase() === q)

  /* A chosen value that is not on the list is still the chosen value.
   *
   * The box shows the label of the matching option, so a typed-in answer —
   * which by definition has no option — rendered as an empty field the moment
   * the menu closed. It looked as though nothing had been saved, and the next
   * person to open the form would have set it again. */
  const shownLabel = selected?.label ?? (freeText && value ? value : '')

  const choose = (v: string) => { onChange(v); setOpen(false); setQuery(''); setTyped(false) }

  const add = () => {
    const label = query.trim()
    if (!label) return
    setBusy(true); setErr('')
    api
      .post<{ value: string; label: string }>('/api/v1/setup/options', { kind, label })
      .then((made) => { setCustom((c) => [...c, made]); choose(made.value) })
      .catch((e: Error) => setErr(e.message))
      .finally(() => setBusy(false))
  }

  const rows = shown.length + (canAdd || canUseTyped ? 1 : 0)

  /* PHONE: A BUTTON AND A BOTTOM SHEET (owner, 2026-10-24). No text box in
     the field, so no caret and no keyboard on tap; the list opens in the
     shared OptionSheet. A search box appears inside the sheet only for a
     list longer than SEARCH_AT, or one that takes typed answers. */
  if (phone) {
    const sheetOpts: SheetOption[] = [
      ...(placeholder && !q && !options.some((o) => o.value === '')
        ? [{ value: '', label: placeholder, muted: true }] : []),
      ...shown,
    ]
    const extraRow = 'flex min-h-[48px] w-full items-center rounded-[12px] px-[14px] py-3 text-left text-[16px] [-webkit-tap-highlight-color:transparent] [@media(hover:hover)]:hover:bg-muted/50'
    return (
      /* At least 14em wide, so beside a label on a narrow phone the field
         goes under the label rather than splitting its words. */
      <div ref={box} className="relative !min-w-[min(100%,14em)]">
        <SheetTrigger label={shownLabel} placeholder={placeholder || 'Choose'} open={open}
          onOpen={() => { setOpen(true); setQuery(''); setTyped(false) }} />
        <OptionSheet
          open={open}
          onClose={() => { setOpen(false); setQuery(''); setTyped(false) }}
          title={placeholder || 'Choose'}
          options={sheetOpts}
          value={value}
          onPick={(v) => choose(v)}
          searchable={all.length > SEARCH_AT || all.length === 0 || allowCustom === true || !!kind}
          query={query}
          onQuery={(t) => { setQuery(t); setTyped(true) }}
          footer={(canAdd || canUseTyped || err) ? (
            <>
              {canAdd && <button type="button" disabled={busy} onClick={add} className={extraRow}>{busy ? 'Adding…' : `+ ${addLabel}: “${query.trim()}”`}</button>}
              {canUseTyped && <button type="button" onClick={() => choose(query.trim())} className={extraRow}>{kind ? `Use “${query.trim()}” for this record only` : `Use “${query.trim()}”`}</button>}
              {err && <p className="px-3 py-1.5 text-[14px] text-destructive">{err}</p>}
            </>
          ) : undefined}
        />
      </div>
    )
  }

  return (
    <div ref={box} className="relative">
      <input
        className="field cursor-text pr-11 [@media(pointer:coarse)]:text-[16px]"
        role="combobox"
        aria-expanded={open}
        aria-autocomplete="list"
        value={open && typed ? query : shownLabel}
        placeholder={shownLabel || placeholder || 'Type to search'}
        onFocus={(e) => { setOpen(true); setActive(0); setTyped(false); e.currentTarget.select() }}
        /* Clicking it again reopens it.
         *
         * Choosing an option closes the menu and leaves the input focused, so
         * the next click fired no focus event and nothing happened — somebody
         * wanting to change their answer clicked the box, saw it do nothing,
         * and clicked away to try again. onFocus alone only ever opens the
         * FIRST time.
         *
         * The query is cleared on choose, so reopening shows the whole list
         * rather than the list narrowed by what was picked last time. */
        /* SAME BOX, SAME PRESS CLOSES (owner, 2026-10-26: "when I click once
           unable to close it using same button"). Whether it was open is read
           at mousedown, before focus reopens it, so a press on an open box
           shuts it and a press on a closed one opens it. */
        onMouseDown={() => { wasOpen.current = open }}
        onClick={() => {
          if (wasOpen.current) { wasOpen.current = false; setOpen(false); setQuery(''); setTyped(false); return }
          setOpen(true); setActive(0)
        }}
        onChange={(e) => {
          /* The first keystroke lands on top of the shown label (selected on
             focus, so it is normally replaced outright); whatever of the label
             survives is not part of the query. */
          const raw = e.target.value
          let next = raw
          if (!typed && shownLabel) {
            if (raw.startsWith(shownLabel)) next = raw.slice(shownLabel.length)
            else if (raw.endsWith(shownLabel)) next = raw.slice(0, raw.length - shownLabel.length)
            else if (raw.length < shownLabel.length && shownLabel.startsWith(raw)) next = ''
          }
          setTyped(true); setQuery(next); setOpen(true); setActive(0)
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, rows - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)) }
          else if (e.key === 'Enter') {
            e.preventDefault()
            if (canAdd && active === shown.length) add()
            else if (canUseTyped && active === shown.length) choose(query.trim())
            else if (shown[active]) choose(shown[active].value)
          } else if (e.key === 'Escape') { setOpen(false); setQuery(''); setTyped(false) }
          else if (e.key === 'Tab') {
            const m = exactRef.current
            if (m) onChange(m.value)
            setOpen(false); setQuery(''); setTyped(false)
          }
        }}
      />
      {/* A real button, not a decoration: the owner asked that every
          dropdown carry one, so it is plain that the box opens a list. */}
      <button type="button" tabIndex={-1} aria-label="Open list"
        onMouseDown={(e) => e.preventDefault()}
        /* THE ARROW OPENS, IT NEVER CLOSES (owner, 2026-10-12: "that drop down is
           not working, the down button"). It toggled: a click in the box opened the
           list and the arrow pressed next shut it again, so the arrow read as dead.
           Picking an option, clicking away or Esc closes it. */
        /* Now a toggle again (owner, 2026-10-26: "unable to close it using
           same button"): the arrow opens a closed list and shuts an open one. */
        aria-expanded={open}
        onClick={() => {
          if (open) { setOpen(false); setQuery(''); setTyped(false); return }
          setOpen(true); setActive(0); box.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true })
        }}
        className="field-chevron field-chevron-btn tap-inline tap-grow absolute right-1.5 top-1/2 grid !h-7 !min-h-0 !w-7 !min-w-0 -translate-y-1/2 place-items-center rounded-md bg-muted/70 p-0 text-muted-foreground hover:bg-accent">
        <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} />
      </button>

      {open && box_ && createPortal(
        <div
          /* In the body, so no scrolling ancestor can clip it. Placed against
             the trigger's own box rather than flowing under it, because the
             two no longer share a coordinate space. */
          style={{
            left: box_.left,
            top: box_.top,
            bottom: box_.bottom,
            width: box_.width,
            maxHeight: box_.maxH,
          }}
          role="listbox"
          /* overflow-y only. `overflow-auto` shows a horizontal scrollbar too --
             the strip under the options in the screenshot -- the moment the
             content is a sub-pixel wider than the box, which it routinely is once
             a border and padding are counted. The list only ever scrolls
             vertically. */
          className="menu-scroll fixed z-[200] max-h-64 overflow-y-auto overflow-x-hidden rounded-xl border bg-popover p-1.5 shadow-[0_10px_25px_-5px_rgba(0,0,0,0.18)]"
          onMouseDown={(e) => e.stopPropagation()}
        >
          {/* NOT TWICE (owner, 2026-10-13: a list offering "Any exam type"
              above "Any exam type").

              This row clears the choice, and it is drawn from `placeholder`.
              A caller that ALSO puts a blank option in its own list -- which
              reads perfectly sensibly at the call site -- got both, one above
              the other, the first greyed and the second not, doing exactly
              the same thing. The caller's own row wins where there is one,
              because that is the one whose wording they chose. */}
          {placeholder && !q && !options.some((o) => o.value === '') && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose('')}
              className={cn('flex min-h-[36px] w-full items-center rounded-lg px-3 text-left text-[14px] text-muted-foreground hover:bg-accent', COARSE_ROW)}>
              {placeholder}
            </button>
          )}
          {shown.map((o, i) => (
            <button
              key={o.value}
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(o.value)}
              className={cn(
                'flex min-h-[36px] w-full items-center justify-between gap-3 break-words rounded-lg px-3 py-1.5 text-left text-[14px]',
                COARSE_ROW,
                roomy && 'min-h-[48px] text-[16px]',
                i === active ? 'bg-accent' : 'hover:bg-accent',
                o.value === value && 'font-semibold',
              )}
              aria-selected={o.value === value}
              role="option"
            >
              <span className="min-w-0">{o.label}</span>
              {o.value === value && <Check className="h-4 w-4 shrink-0 opacity-80" aria-hidden="true" />}
            </button>
          ))}
          {canAdd && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(shown.length)}
              onClick={add}
              disabled={busy}
              className={cn(
                'flex min-h-[36px] w-full items-center rounded-lg px-3 py-1.5 text-left text-[14px]',
                COARSE_ROW,
                active === shown.length ? 'bg-accent' : 'hover:bg-accent',
              )}
            >
              {busy ? 'Adding…' : `+ ${addLabel}: “${query.trim()}”`}
            </button>
          )}
          {canUseTyped && (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(shown.length)}
              onClick={() => choose(query.trim())}
              className={cn(
                'flex min-h-[36px] w-full items-center rounded-lg px-3 py-1.5 text-left text-[14px]',
                COARSE_ROW,
                active === shown.length ? 'bg-accent' : 'hover:bg-accent',
              )}
            >
              {/* Said differently where a list exists, because "use it" and
                  "add it to the school's list" are different promises and a
                  clerk should know which one they are getting. */}
              {kind
                ? `Use “${query.trim()}” for this record only`
                : `Use “${query.trim()}”`}
            </button>
          )}
          {!shown.length && !canAdd && !canUseTyped && (
            <p className="px-2 py-2 text-[12.5px] text-muted-foreground">
              {kind
                ? 'Nothing matches. Keep typing to use it.'
                : 'Nothing matches that. This list only takes one of its own.'}
            </p>
          )}
          {err && <p className="px-2 py-1.5 text-[12px] text-destructive">{err}</p>}
        </div>,
        document.body,
      )}
    </div>
  )
}

export function Input({
  value,
  onChange,
  placeholder,
  type = 'text',
  className,
  list,
  srLabel,
  onFocus,
  onBlur,
  autoComplete,
  min,
  max,
  disabled,
  autoFocus,
  ariaInvalid,
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  type?: string
  className?: string
  /** id of a <datalist> to suggest from, without constraining the input. */
  list?: string
  /* What a screen reader should call this box when it stands outside a Field.

     A box in a table cell is the case: the column header names it and a
     repeated visible label would be noise down the column. A placeholder is
     not a substitute — it is not an accessible name, and it disappears the
     moment anything is typed. Same contract as Checkbox's srLabel. */
  srLabel?: string
  /* For a box that opens a suggestion list: it has to know when the person
     arrived and when they left. */
  onFocus?: () => void
  onBlur?: () => void
  /* WHAT THE BROWSER MAY PUT IN HERE BY ITSELF.

     This was never set, and on a type="password" box a browser takes that as
     permission to fill in the one it has saved for the site. An administrator
     opening a member of staff's access found the password field already
     holding THEIR OWN password, and "Set this password" would have handed it
     to that person. Pass "new-password" on any box that sets somebody else's
     password, and "off" where a suggestion is merely noise. */
  autoComplete?: string
  min?: number | string
  max?: number | string
  disabled?: boolean
  autoFocus?: boolean
  ariaInvalid?: boolean
}) {
  /* A password can be looked at.
   *
   * Hiding what is typed is worth having — it is also why a mistyped password
   * is invisible, and every one of these boxes is somewhere a person is
   * typing a string of hyphenated capitals off a printed list. The reveal is
   * per box, starts hidden, and is remembered nowhere. */
  const [shown, setShown] = useState(false)
  const isPassword = type === 'password'

  /* EVERY DATE BOX OPENS THE SAME CALENDAR.
   *
   * There are 195 of these across 98 screens, and each one used to open
   * whatever the browser had: Chrome's on Windows, Safari's on a Mac, a
   * spinning drum on a phone, and on a few older Android builds nothing at
   * all -- the field degrades to free text there, and a clerk can type "3/4"
   * into a due date. The same control, four products.
   *
   * Done here rather than at 195 call sites, and the value contract does not
   * change: 'YYYY-MM-DD' in, 'YYYY-MM-DD' out, so no screen needed editing.
   * The native input stays underneath for form semantics and for anybody
   * typing rather than pointing. */
  const dateRef = useRef<HTMLDivElement>(null)
  const [cal, setCal] = useState(false)
  /* A date is both typed and pointed at (owner, 2026-11-18): the box takes
     dd-mm-yyyy from the keyboard and the chevron opens our own calendar. While
     someone is typing we keep their raw text; a complete, real date is parsed
     to the form's 'YYYY-MM-DD' at once, and on blur the box settles back to the
     saved value's dd-mm-yyyy. */
  const [typing, setTyping] = useState(false)
  const [typed, setTyped] = useState('')
  if (type === 'date' && !disabled) {
    return (
      /* h-fit self-start: in a stretched toolbar row the box stayed 40px but this
         wrapper grew, so the chevron sat low and missed (owner 2026-12-24). */
      <div ref={dateRef} className={cn('relative h-fit self-start', className)}>
        <input
          type="text"
          inputMode="numeric"
          onClick={() => setCal(true)}
          value={typing ? typed : toDMY(value)}
          onChange={(e) => { const t = e.target.value; setTyping(true); setTyped(t); const v = fromDMY(t); if (v) onChange(v) }}
          onFocus={() => { setTyping(true); setTyped(toDMY(value)) }}
          onBlur={() => { setTyping(false); const v = fromDMY(typed); if (v) onChange(v) }}
          placeholder={placeholder || 'dd-mm-yyyy'}
          aria-label={srLabel || 'Date, typed as dd-mm-yyyy'}
          aria-invalid={ariaInvalid || undefined}
          className={cn('field w-full pr-11 [@media(pointer:coarse)]:text-[16px]')}
        />
        <button
          type="button"
          onClick={() => setCal((s) => !s)}
          aria-label="Open the calendar"
          aria-expanded={cal}
          className="tap-inline absolute right-0 top-1/2 grid !h-[44px] !min-h-0 !w-[44px] !min-w-0 -translate-y-1/2 place-items-center bg-transparent p-0 text-muted-foreground"
        >
          {/* Same 28px chip as before; the button around it is a 40px tap target. */}
          <span className="grid size-7 place-items-center rounded-md bg-muted/70"><ChevronDown className={cn('h-4 w-4 transition-transform', cal && 'rotate-180')} /></span>
        </button>
        {cal && (
          <DatePopover
            value={value}
            onChange={onChange}
            onClose={() => setCal(false)}
            anchor={dateRef}
            min={typeof min === 'string' ? min : undefined}
            max={typeof max === 'string' ? max : undefined}
          />
        )}
      </div>
    )
  }

  const field = (
    <input
      type={isPassword && shown ? 'text' : type}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      list={list}
      onFocus={onFocus}
      onBlur={onBlur}
      /* Named explicitly, and defaulting to off on a password box: see the
         note on the prop. A browser filling in the administrator's own
         password is the one autofill nobody wants. */
      autoComplete={autoComplete ?? (isPassword ? 'new-password' : undefined)}
      aria-label={srLabel || undefined}
      min={min}
      max={max}
      disabled={disabled}
      autoFocus={autoFocus}
      aria-invalid={ariaInvalid || undefined}
      /* 16px on a touch device, not the 14px the design calls for.
         Safari on iOS zooms the whole page in when a focused box has text
         under 16px, and it never zooms back out, so admitting a student left
         the clerk on a form scrolled sideways off its own card. */
      className={cn('field [@media(pointer:coarse)]:text-[16px]', isPassword && 'pr-10', className)}
    />
  )
  if (!isPassword) return field

  return (
    <span className="relative block">
      {field}
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        aria-label={shown ? 'Hide password' : 'Show password'}
        aria-pressed={shown}
        title={shown ? 'Hide password' : 'Show password'}
        className="absolute inset-y-0 right-0 grid w-10 place-items-center text-muted-foreground hover:text-foreground"
      >
        {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </span>
  )
}

/**
 * The multi-line form of Input.
 *
 * Three screens hand-rolled this before it existed, and each picked its own
 * row count and border, so a mess menu and a lesson plan looked like controls
 * from different products.
 */
export function Textarea({
  value,
  onChange,
  placeholder,
  rows = 3,
  maxRows = 10,
  className,
  onSubmit,
  autoFocus,
  'aria-label': ariaLabel,
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  /** Where it starts: the box grows from here as the lines come. */
  rows?: number
  /** Where it stops growing and scrolls inside instead. */
  maxRows?: number
  className?: string
  'aria-label'?: string
  /* Enter sends, Shift+Enter starts a line.

     A message box where Enter makes a new line is a message box people type
     into and then hunt for the button — every chat they have ever used sends
     on Enter. Opt-in per box, because a box for an address or a set of
     instructions wants Enter to mean a new line and nothing else. */
  onSubmit?: () => void
  autoFocus?: boolean
}) {
  /* GROWS AS THE LINES COME: see lib/auto-grow. `rows` is the floor,
     `maxRows` the ceiling, and the value is passed so a change from outside
     (a reset, a restored draft) re-measures too. */
  const box = useRef<HTMLTextAreaElement>(null)
  useAutoGrow(box, { minRows: rows, maxRows }, value)
  return (
    <textarea
      ref={box}
      value={value}
      aria-label={ariaLabel}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={
        onSubmit
          ? (e) => {
              // Not while an IME is mid-composition: Enter is how a
              // transliterated Indian-language keyboard accepts a word, and
              // sending there would send half a sentence.
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                onSubmit()
              }
            }
          : undefined
      }
      placeholder={placeholder}
      rows={rows}
      autoFocus={autoFocus}
      // 16px on touch for the same reason as Input: below that iOS zooms in
      // on focus and stays zoomed.
      className={cn('field h-auto resize-none py-2 leading-relaxed [@media(pointer:coarse)]:text-[16px]', className)}
    />
  )
}
export { useAutoGrow, fitTextarea } from '@/lib/auto-grow'

/**
 * A labelled control.
 *
 * `hint` carries the thing a school admin cannot be expected to know — that a
 * UDISE code is eleven digits, that the Telangana year runs June to April.
 * Putting it under the field rather than in documentation is the difference
 * between a form that teaches and one that rejects.
 */
export function Field({
  label,
  hint,
  required,
  children,
  wide,
}: {
  label: string
  hint?: string
  required?: boolean
  children: ReactNode
  wide?: boolean
}) {
  return (
    <label className={cn('block', wide && 'sm:col-span-2')}>
      <span className="mb-1.5 block text-[13px] font-medium text-secondary-foreground max-sm:text-[14px]">
        {label}
        {required && <span className="ml-1 text-destructive">*</span>}
      </span>
      {children}
      {hint && <span className="mt-1.5 block max-w-[72ch] text-[13px] text-muted-foreground max-sm:text-[14px]">{hint}</span>}
    </label>
  )
}

/** Two-column form grid that collapses to one on a phone. */
export function FormGrid({ children }: { children: ReactNode }) {
  // `form-grid` so a grid set straight under a card gets the card's own
  // padding (index.css); a screen that wraps it in a padded box is unchanged.
  return <div className="form-grid grid gap-[16px] sm:grid-cols-2">{children}</div>
}

/** Inline result of a save: the server's own words, not a generic toast. */
export function FormNotice({ error, ok }: { error?: unknown; ok?: string }) {
  /* A WRITE HELD FOR THE NETWORK IS NOT A FAILURE, AND MUST NOT BE PAINTED AS ONE.

     When there is no connection the API layer keeps the write and sends it
     later, and it says so by throwing an error whose code is queued_offline.
     Two hundred and eight screens hand that error to this component, and it
     rendered the sentence "Saved on this device. It will be sent as soon as
     there is a connection." in red, bordered, as a thing that went wrong.

     So the one moment the product did something quietly clever — nothing was
     lost, the reminder is going out — was the moment it told the person it had
     failed. Handled here rather than on each screen because here is where all
     of them already come, and a fix that has to be made two hundred times is
     one that will be made sixty. */
  if (error instanceof ApiError && error.code === 'queued_offline') {
    return (
      <p
        role="status"
        className="mt-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-[13px] text-muted-foreground"
      >
        {error.message}
      </p>
    )
  }
  if (error) {
    /* AN ERROR BAR THAT SAYS NOTHING IS WORSE THAN NO ERROR BAR.

       This took error.message and printed it, and an error whose message is
       empty -- a refusal with no body, a request cut off mid-flight, a failure
       thrown by something that never set one -- rendered as a thin red strip
       with no words in it. Logins & access showed exactly that above an empty
       roll: a stripe of colour saying something was wrong, and no way to learn
       what, on a screen whose data was sitting in the database all along.

       So a blank message falls back to a sentence, and where the server gave
       a status it is named. "Could not read this (403)" is something a person
       can act on or repeat down a telephone; a coloured rectangle is not. */
    /* The server's refusals are written lowercase and unpunctuated ("a fuel
       entry needs the litres, ..."); shown to a person they read as a log
       line. A capital and a full stop make them a sentence. */
    /* A plain sentence (Yajur Connect templates: "WhatsApp is not connected")
       is shown as written; it printed "Something went wrong" instead. */
    const raw = error instanceof Error ? error.message.trim() : typeof error === 'string' ? error.trim() : ''
    const status = error instanceof ApiError ? error.status : 0
    /* A refusal reads as a sentence about the person, never as "Forbidden."
       or a permission key like hr.payroll.write (owner, 2026-10-08: "looks
       ugly"). */
    const refused = status === 403 || /^forbidden\.?$/i.test(raw) || /^[a-z_]+(\.[a-z_]+)+$/.test(raw)
    /* A refusal the server explains in words ("this support session can only
       look") is shown; only a bare "forbidden" or a permission key is replaced. */
    const bare = /^forbidden\.?$/i.test(raw) || /^[a-z_]+(\.[a-z_]+)+$/.test(raw) || !raw.includes(' ')
    /* The server or the line failing says nothing a person can use: say what to do. */
    const down = /failed to fetch|network ?error|load failed|internal (server )?error|timed? ?out/i.test(raw)
    const said = (refused && bare) || down ? '' : raw ? raw[0].toUpperCase() + raw.slice(1) + (/[.!?)]$/.test(raw) ? '' : '.') : ''
    const msg = said
      || (status === 401 ? 'Your session has ended. Sign in again.'
        : refused ? 'Your login is not allowed to do this. Ask the school admin if you need it.'
        : status === 429 ? 'Too many tries. Wait a minute, then try again.'
        : status === 413 ? 'That file is too big. Choose a smaller one.'
        : down && !status ? 'No answer from the server. Check the internet, then press the button again.'
        : status >= 500 ? 'The server could not finish this. Wait a minute, then press the button again.'
        : status ? 'That did not go through. Try again, or reload the page.'
        : 'Something went wrong. Try again, or reload the page.')
    /* A quiet line, not a pink slab: an icon in the colour, the words in the
       page's own ink, a thin rule on the left. */
    return (
      <p role="alert" className="mt-3 flex items-start gap-2 border-l-2 border-destructive py-1 pl-3 text-[13px] leading-snug text-foreground">
        <CircleAlert className="mt-px h-4 w-4 shrink-0 text-destructive" strokeWidth={2} />
        <span className="min-w-0 flex-1">{msg}</span>
        <CopyRef text={msg} />
      </p>
    )
  }
  if (ok)
    return (
      <p role="status" className="mt-3 flex items-start gap-2 border-l-2 border-success py-1 pl-3 text-[13px] leading-snug text-foreground">
        <CircleCheck className="mt-px h-4 w-4 shrink-0 text-success" strokeWidth={2} />
        <span className="min-w-0 flex-1">{ok}</span>
      </p>
    )
  return null
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  /* Try again (owner, 2026-11-11: teachers on the school line). Without an
     onRetry it refetches the screen's failed queries, so every ErrorState
     over a query gets the button without each screen wiring it. */
  const qc = useContext(QueryClientContext)
  const [retrying, setRetrying] = useState(false)
  const raw = error instanceof Error ? error.message.trim() : ''
  const refused = (error instanceof ApiError && error.status === 403) || /^forbidden\.?$/i.test(raw) || /^[a-z_]+(\.[a-z_]+)+$/.test(raw)
  /* A 401 is a sign-in that has ended (identity.ts found no live session),
     never a missing permission. It printed the server's bare "unauthorized"
     (owner, 2026-10-28, Master timetable on a phone); now it says what to do. */
  const ended = (error instanceof ApiError && error.status === 401) || /^unauthorized.?$/i.test(raw)
  const msg = ended ? 'Your sign-in has ended. Sign in again to see this.'
    : refused ? 'Your login cannot open this. Ask the school admin.'
    : /failed to fetch|network ?error|load failed/i.test(raw) ? 'No answer from the server. Check the internet, then press Try again.'
    : raw || 'Something went wrong. Try again, or reload the page.'
  return (
    <Card className="empty-state px-4 py-10 text-center sm:p-10">
      <p role="alert" className="mx-auto max-w-md text-[15px] font-medium text-destructive">{msg}</p>
      {ended && <div className="mt-3 flex justify-center"><a href="/login" className="rounded-md bg-primary px-3 py-1.5 text-sm text-primary-foreground">Sign in again</a></div>}
      {!ended && !refused && (onRetry || qc) && (
        <div className="mt-3 flex justify-center">
          <Button
            variant="secondary"
            disabled={retrying}
            onClick={() => {
              if (onRetry) return onRetry()
              setRetrying(true)
              void qc!.refetchQueries({ type: 'active', predicate: (q) => q.state.status === 'error' })
                .finally(() => setRetrying(false))
            }}
          >
            <RefreshCw className="size-4" /> {retrying ? 'Trying…' : 'Try again'}
          </Button>
        </div>
      )}
      <div className="mt-2 flex justify-center"><CopyRef text={msg} /></div>
    </Card>
  )
}

/**
 * The word, for the waits that are only a word.
 *
 * This is the most-rendered thing in the product: 409 call sites, against ten
 * for the skeleton next to it. It is a sentence in an otherwise empty block,
 * so it cannot hold the shape of what is coming and never could -- where the
 * shape is knowable, `Skeleton`, `SkeletonTable`, `SkeletonTiles` and
 * `SkeletonForm` are the better answer and this one should give way to them.
 *
 * Two things it gained rather than a rewrite, because 409 screens is not a
 * thing to change blind.
 *
 * It waits 220ms before saying anything. Nearly every one of those call sites
 * is a react-query hook that answers from cache on a second visit, and what
 * that used to look like was "Loading…" appearing and disappearing inside a
 * fifth of a second on a page somebody had already seen. Two layout changes
 * to communicate nothing. Now a fast answer just appears.
 *
 * And it announces itself. It was a bare `<p>`, which a screen reader passes
 * over in silence, so somebody not looking at the screen was told nothing at
 * all between pressing the thing and the page changing under them. `role
 * status` with a polite live region says the sentence once, when it appears.
 */
export type LoadingShape = 'page' | 'table' | 'cards' | 'form' | 'inline'

export function Loading({
  label = 'Loading…',
  delay,
  shape = 'page',
  rows,
  cols,
}: {
  label?: string
  delay?: number
  /** What is coming. `page` (the default) is a heading line, three lines of
      text and a table; `inline` is the small three-triangle mark for a strip
      or a button-sized gap where a skeleton would be bigger than the thing. */
  shape?: LoadingShape
  rows?: number
  cols?: number
}) {
  if (shape === 'inline') return <LoaderBlock label={label} delay={delay} className="py-3" />
  if (shape === 'table') return <SkeletonTable rows={rows} cols={cols} delay={delay} label={label} />
  if (shape === 'cards') return <SkeletonCards n={rows} delay={delay} label={label} />
  if (shape === 'form') return <SkeletonForm fields={rows} delay={delay} label={label} />
  return <SkeletonPageBlock rows={rows} cols={cols} delay={delay} label={label} />
}

/* The default `Loading` shape, sized to sit wherever the caller put it: inside
   a card, under a PageHead, or as the whole content area. No outer padding of
   its own, unlike `SkeletonPage`, which is App.tsx's stand-in for a whole
   screen and carries PageHead's gutters. */
function SkeletonPageBlock({ rows, cols, delay, label }: { rows?: number; cols?: number; delay?: number; label?: string }) {
  const show = useDelayed(true, delay)
  if (!show) return null
  return (
    <div className="space-y-5 p-5" role="status" aria-label="Loading" aria-busy="true">
      <span className="sr-only">{label ?? 'Loading…'}</span>
      <div aria-hidden>
        <Skeleton className="h-4 w-40" />
      </div>
      <SkeletonText lines={3} delay={0} className="max-w-xl" />
      <SkeletonTable rows={rows ?? 5} cols={cols ?? 4} delay={0} />
    </div>
  )
}

/* The skeletons moved out.
 *
 * They were one component here -- five identical grey bars, whatever was
 * coming -- and the reason to grow them into a family is that a placeholder
 * is only worth anything if it is the shape of the thing it replaces. That is
 * enough code, and enough reasoning about why each shape is the shape it is,
 * to deserve its own file. Re-exported from here so that every screen already
 * importing `Skeleton` from `@/components/ui` keeps working unchanged.
 */
export {
  Skeleton, SkeletonText, SkeletonTable, SkeletonRows, SkeletonTiles, SkeletonStat, SkeletonCards,
  SkeletonForm, SkeletonPage, SkeletonBoard, SkeletonShell, useDelayed,
} from './Skeleton'
import { motionReduced, restoreFocus, useOpenState, usePresence } from '@/lib/motion'
import { growFromPress, useJustDone } from '@/lib/feel'
import { lastConfirmationAt } from '@/components/Toast'
import { useOverlayHistory } from '@/lib/overlay-history'
import { useOnline } from '@/lib/online'

/**
 * Print this page.
 *
 * The print stylesheet drops the navigation and the colour; this is the button
 * that admits printing is a first-class action in a school rather than
 * something the browser menu handles. Hidden from the printout itself.
 */
export function PrintButton({
  label = 'Print', scope = 'page', title, subtitle, docNo, sourceSelector,
}: {
  label?: string
  /** 'page' prints the whole screen; 'card' prints only the card (or the
   *  nearest [data-print-source]) the button sits in -- a ticket, a receipt,
   *  a slip -- rather than the list around it. */
  scope?: 'page' | 'card'
  title?: string
  subtitle?: string
  docNo?: string
  /** Print this element (a CSS selector) rather than the page or the card. */
  sourceSelector?: string
}) {
  const anchor = useRef<HTMLSpanElement>(null)
  return (
    <>
    <span ref={anchor} hidden />
    <Button
      variant="secondary"
      onClick={() => {
        const at = anchor.current
        const picked = sourceSelector ? document.querySelector<HTMLElement>(sourceSelector) : null
        const source = picked ?? (scope === 'card' && at
          ? (at.closest('[data-print-source]') ?? at.closest('.card')) as HTMLElement | null
          : undefined)
        printDocument({ source, title, subtitle, docNo })
      }}
      className="no-print"
    >
      <Printer className="h-3.5 w-3.5" />
      {label}
    </Button>
    </>
  )
}

/* An optional way out.

   Most empty states are a statement of fact and want nothing after them. A few
   are a fork in somebody's morning -- "the school is still being set up" is
   read by a principal who then has to find the setup screen from a page that
   just told them it exists. Optional, so every existing caller is unchanged. */
export function EmptyState({
  title,
  body,
  action,
}: {
  title: string
  body?: string
  action?: ReactNode
}) {
  return (
    <Card className="empty-state px-4 py-10 text-center sm:p-10">
      {/* Capped like the sentence under it.

          The body was already `max-w-md` and the title was not, so at 1920px a
          title ran 1239px wide while its own explanation sat at 392px beneath
          it. Callers pass a full server sentence as the title -- MyPay hands
          it "You are not on the staff roll, so there is no pay record here."
          -- so the title is often the longer of the two lines, and it was the
          uncapped one. */}
      <p className="mx-auto max-w-md text-[15px] font-semibold">{title}</p>
      {body && <p className="mx-auto mt-1.5 max-w-md text-[14px] text-muted-foreground">{body}</p>}
      {/* A HAIRLINE, BECAUSE THE CARD IS LIGHT AND SO IS THE BUTTON.

          Measured on the live site: the primary button resolved to
          rgb(255,255,255) sitting on a card that also resolved to
          rgb(255,255,255). White chrome on white ground - the label was
          legible and the control was not, so it read as a bolder line of the
          same sentence rather than as something to press.

          The border is currentColor rather than a palette token for the reason
          the bento cue uses currentColor: this card is painted light while the
          page around it is dark, so any token naming "the" foreground can
          resolve against the wrong one of the two. The card has already
          settled its own ink; borrowing it cannot collapse into invisibility. */}
      {action && (
        <div className="mt-4 flex justify-center [&_button]:border [&_button]:border-current/25">
          {action}
        </div>
      )}
    </Card>
  )
}

/**
 * Download link for a server-streamed CSV.
 *
 * A plain anchor, not a fetch-and-blob: the browser's own download handling
 * streams the file straight to disk, which matters when a whole-school
 * attendance export is tens of thousands of rows.
 */
/* EXPORT ASKS WHICH FILE.

   One click used to fetch a CSV and nothing else, though the server has
   offered CSV, TSV and a real Excel workbook for a while (export.go,
   exportFormats). Now the button opens a short menu with CSV first and
   marked as the usual choice, so the person who only ever wanted a CSV is
   one extra tap away and the person who kept re-saving it as .xlsx by hand
   gets the workbook.

   Each choice is still a plain link with `download`: the browser follows
   it, carries the session cookie and streams the file straight to disk,
   which is the one way that works on the oldest browser a school owns.
   CSV is sent with no format parameter, exactly as the old button did. */
const EXPORT_FORMATS: { key: 'csv' | 'xlsx' | 'tsv'; name: string; about: string }[] = [
  { key: 'csv', name: 'CSV', about: 'Opens in Excel and Sheets. The usual choice.' },
  { key: 'xlsx', name: 'Excel workbook', about: 'A real .xlsx, ready to open' },
  { key: 'tsv', name: 'TSV', about: 'Tab-separated, for other tools' },
]

/* In a page header every control is one height (owner: "uneven"): Export
   was the small size beside full-size Import, Print and Save. */
const InPageActions = createContext(false)

/** `query` scopes the file to what the screen shows (a month, an exam, a section). */
export function ExportButton({ report, label, query }: { report: string; label?: string; query?: Record<string, string> }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement | null>(null)
  const trigger = useRef<HTMLDivElement | null>(null)
  const menu = useRef<HTMLDivElement | null>(null)
  /* Portalled and placed in viewport coordinates (see anchored.ts). As an
     absolute child of the page header it opened BEHIND the next card -- the
     header's entrance animation makes it a stacking context, so its z-40
     only counted inside the header -- and on a phone, right-aligned to a
     button at the left edge, it started 146px off the screen. */
  const place = useAnchoredPosition(open, trigger, menu, { align: 'end', width: 256 })

  useEffect(() => {
    if (!open) return
    /* Focus lands on the first choice, so Enter downloads the CSV: the
       default is the default from the keyboard too. */
    menu.current?.querySelector<HTMLAnchorElement>('a')?.focus({ preventScroll: true })
    const onDoc = (e: MouseEvent) => {
      const t = e.target as Node
      if (box.current?.contains(t) || menu.current?.contains(t)) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      trigger.current?.querySelector<HTMLButtonElement>('button')?.focus()
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const href = (f: string) => {
    const qs = new URLSearchParams(Object.entries(query ?? {}).filter(([, v]) => v))
    if (f !== 'csv') qs.set('format', f)
    const s = qs.toString()
    return `/api/v1/export/${report}${s ? `?${s}` : ''}`
  }

  /* Up and down walk the list; the list is short enough that they wrap. */
  const walk = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = Array.from(menu.current?.querySelectorAll<HTMLAnchorElement>('a[role="menuitem"]') ?? [])
    if (items.length === 0) return
    const i = items.findIndex((a) => a === document.activeElement)
    const next = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length
    items[next].focus()
  }

  return (
    <div ref={box} className="relative inline-block">
      <div ref={trigger} className="inline-block">
        <Button
          variant="outline"
          size={undefined}
          onClick={() => setOpen((o) => !o)}
          ariaHasPopup="menu"
          ariaExpanded={open}
        >
          <Download className="h-3.5 w-3.5" />
          {label ?? 'Export'}
          <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
        </Button>
      </div>
      {open && createPortal(
        <div
          ref={menu}
          data-anchored-panel=""
          role="menu"
          aria-label="Download as"
          onKeyDown={walk}
          style={place}
          className="z-[200] overflow-x-hidden rounded-lg border bg-card py-1 shadow-pop"
        >
          {EXPORT_FORMATS.map((f) => (
            <a
              key={f.key}
              role="menuitem"
              href={href(f.key)}
              download
              onClick={() => setOpen(false)}
              className="block px-3 py-2 text-left hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
            >
              <span className="flex items-center gap-2 text-[13.5px] font-medium">
                {f.name}
                {f.key === 'csv' && (
                  <span className="rounded-md bg-muted px-1.5 py-0.5 text-[12px] font-medium text-muted-foreground">
                    default
                  </span>
                )}
              </span>
              <span className="block text-[12px] text-muted-foreground">{f.about}</span>
            </a>
          ))}
        </div>,
        document.body,
      )}
    </div>
  )
}

/* Which period the numbers cover.

   Every dashboard had its period welded into the SQL — attendance always
   today, collection always this calendar month — so "how did we do last term"
   meant an export and a spreadsheet.

   The presets come from the server rather than a list kept here, because the
   resolver and the picker have to agree on what "this term" means; two copies
   would drift the first time a school's year was configured differently. The
   grouping (Recent / Calendar / School / Custom) exists because an Indian
   school asks in three different calendars: the academic year runs June to
   April, the financial year April to March, and neither is the calendar year.
*/

export interface RangeOption {
  value: string
  label: string
  group: string
}

export interface ActiveRange {
  period: string
  from?: string
  to?: string
  label?: string
}

/** Turns a range into the query string every metric endpoint understands. */
export function rangeQuery(r: ActiveRange): string {
  if (r.period === 'custom' && r.from && r.to) {
    return `from=${r.from}&to=${r.to}`
  }
  return `period=${r.period}`
}

export function RangePicker({
  value,
  onChange,
  options,
  label,
}: {
  value: ActiveRange
  onChange: (r: ActiveRange) => void
  options: RangeOption[]
  /** The server's description of the resolved period — "August 2026", not "this month". */
  label?: string
}) {
  const [custom, setCustom] = useState(value.period === 'custom')
  const groups = [...new Set(options.map((o) => o.group))]

  return (
    <div className="flex flex-wrap items-center gap-2">
      <CalendarRange className="h-4 w-4 shrink-0 text-muted-foreground" />
      {/* An empty select is a box that does nothing.
       *
       * The presets are fetched, so for the first moment of every page this
       * had no options at all — and a select with no options renders as a
       * small empty box with an arrow on it that opens nothing when clicked.
       * It reads as broken rather than as loading, and clicking it harder does
       * not help. Disabled and labelled while the list is empty: same size,
       * same place, and it says what it is waiting for. */}
      {/* The product's own menu, not the OS picker. Grouped presets read as
          "This month", "Last quarter"; the group name is kept as a quiet
          prefix so the list still scans by kind. */}
      <PickerMenu
        value={options.length === 0 ? '' : value.period}
        options={
          options.length === 0
            ? [{ value: '', label: 'Loading date ranges…', disabled: true }]
            : groups.flatMap((g) =>
                options.filter((o) => o.group === g).map((o) => ({
                  value: o.value,
                  label: groups.length > 1 ? `${g} · ${o.label}` : o.label,
                })),
              )
        }
        onChange={(period) => {
          setCustom(period === 'custom')
          // A custom range is not applied until both ends are given, so the
          // numbers do not flicker through a nonsensical window on the way.
          if (period !== 'custom') onChange({ period })
        }}
        ariaLabel="Date range"
        align="start"
        className="field w-auto cursor-pointer"
      />

      {custom && (
        <>
          <input
            type="date"
            value={value.from ?? ''}
            onChange={(e) => onChange({ ...value, period: 'custom', from: e.target.value })}
            className="field w-auto"
            aria-label="From"
          />
          <span className="text-[13px] text-muted-foreground">to</span>
          <input
            type="date"
            value={value.to ?? ''}
            onChange={(e) => onChange({ ...value, period: 'custom', to: e.target.value })}
            className="field w-auto"
            aria-label="To"
          />
        </>
      )}

      {label && !custom && (
        <span className="text-[13px] text-muted-foreground">{label}</span>
      )}
    </div>
  )
}

/**
 * Remembers the chosen period across screens and reloads.
 *
 * Per browser rather than per screen: somebody reviewing last term looks at
 * four dashboards in a row, and having each one snap back to "this month"
 * turns one question into four re-selections.
 */
/* What a saved range is called.
 *
 * The picker knows the label while it is open, and a range restored from
 * localStorage on the next visit has only the key it was stored under. Every
 * screen then wrote `range.label ?? range.period`, so a principal reloading a
 * report was shown "fin_year" — a storage key, printed to somebody running a
 * school. The names live here, beside the picker that offers them, so no
 * screen has to keep its own copy.
 *
 * An unknown key is turned into words rather than passed through: a preset
 * added later should read as "last quarter", not fail the same way again.
 */
const RANGE_LABELS: Record<string, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  last_7: 'Last 7 days',
  last_30: 'Last 30 days',
  this_week: 'This week',
  this_month: 'This month',
  last_month: 'Last month',
  this_quarter: 'This quarter',
  this_term: 'This term',
  this_year: 'This academic year',
  last_year: 'Last academic year',
  fin_year: 'This financial year',
  custom: 'Custom range',
}

export function rangeLabel(r: { label?: string; period?: string }): string {
  if (r.label) return r.label
  const p = r.period ?? ''
  return RANGE_LABELS[p] ?? p.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
}

export function useRange(): [ActiveRange, (r: ActiveRange) => void] {
  const [range, setRange] = useState<ActiveRange>(() => {
    try {
      return JSON.parse(localStorage.getItem('erp.range') ?? '') as ActiveRange
    } catch {
      return { period: 'this_month' }
    }
  })
  const set = (r: ActiveRange) => {
    setRange(r)
    try {
      localStorage.setItem('erp.range', JSON.stringify(r))
    } catch {
      /* private browsing; the default returns next time */
    }
  }
  return [range, set]
}

/*
Reload re-fetches what a screen is showing, on demand.

	Every screen here reads a cache, and a cache is right until somebody else
	changes the thing. A teacher who has just been told the timetable moved
	wants to see it moved, and had no way to ask short of reloading the whole
	page and losing whatever was on screen. This asks the one query again.

	`busy` spins the icon and disables the press, so a slow refetch reads as
	working rather than broken, and so an impatient second press cannot queue a
	third request behind the first.
*/
export function Reload({
  onClick,
  busy,
  label = 'Reload',
}: {
  onClick: () => void
  busy?: boolean
  /** Overridden when a screen refetches something narrower than the page. */
  label?: string
}) {
  return (
    <Button variant="ghost" size="sm" className="aspect-square px-0" onClick={onClick} disabled={busy} title={label}>
      <RefreshCw className={cn('h-4 w-4', busy && 'animate-spin')} aria-hidden />
    </Button>
  )
}

/* ONE WAY TO DRAW A TAB.

   Twenty-four screens drew their own underline tabs, in five slightly
   different sizes and weights, and two drew pill strips of their own. The
   differences were never decisions; they were copies drifting. These are the
   canonical classes; a screen composes them with cn() and adds nothing that
   changes the look. TAB_BAR is the row, tabClass(active) the button; SEG_BAR
   and segClass are the pill strip used where a screen switches between two
   or three views of the same thing. */
export const TAB_BAR = 'flex flex-wrap gap-1 border-b'

/* The large size is for a screen whose tabs are its main switch (the Inbox
   folders): 48px tall, 15px text, centred. In a TAB_BAR_FILL row each tab
   takes an equal share of the width, so on a phone the row spans the screen. */
export const TAB_BAR_FILL = 'grid auto-cols-fr grid-flow-col gap-1 border-b max-sm:flex max-sm:flex-wrap max-sm:[&>*]:flex-[1_1_auto]'

export function tabClass(active: boolean, size: 'md' | 'lg' = 'md'): string {
  if (size === 'lg') {
    return cn(
      '-mb-px flex min-h-12 items-center justify-center gap-2 whitespace-nowrap border-b-2 px-4 py-2 text-[15px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50',
      active ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground',
    )
  }
  return active
    ? '-mb-px flex min-h-[var(--control-h)] items-center gap-1.5 whitespace-nowrap border-b-2 border-primary px-3 py-2 text-[14px] font-medium text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50'
    : '-mb-px flex min-h-[var(--control-h)] items-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-[14px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50'
}

/* The pills never shrink or wrap: on a phone the strip scrolls sideways
   instead. Shrinking was the default for a flex child, so on a 390px screen
   "In progress" broke onto two lines and drew over its neighbour. */
/* On a phone the pills wrap onto a second row rather than scrolling out of
   sight at large text (owner, 2026-11-25); each pill still stays whole. */
export const SEG_BAR = 'inline-flex max-w-full gap-1 overflow-x-auto rounded-md border bg-muted p-1 [&>*]:shrink-0 [&>*]:whitespace-nowrap max-sm:flex-wrap max-sm:overflow-visible max-sm:[&>*]:max-w-full max-sm:[&>*]:whitespace-normal'

/* The same strip, filling its row on a phone with equal halves (or thirds),
   so the active pill fills its share instead of hugging its words at the
   left (owner, 2026-10-28, Master timetable). From sm up it is SEG_BAR. */
export const SEG_BAR_FILL = 'flex w-full flex-wrap gap-1 rounded-md border bg-muted p-1 [&>*]:flex-[1_1_auto] [&>*]:whitespace-nowrap [&>*]:text-center max-sm:[&>*]:max-w-full max-sm:[&>*]:whitespace-normal sm:inline-flex sm:w-auto sm:flex-nowrap sm:[&>*]:flex-none'

export function segClass(active: boolean): string {
  return active
    ? 'rounded-sm bg-card px-3 py-1 text-[13px] font-medium text-foreground shadow-sm transition-[background-color,color,box-shadow] duration-200 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:py-2.5'
    : 'rounded-sm px-3 py-1 text-[13px] text-muted-foreground transition-[background-color,color,box-shadow] duration-200 ease-out hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:py-2.5'
}

/* THE ONE DIALOG.

   Nineteen screens drew their own modal: each its own scrim, its own close
   (a "Close" button, an X, or nothing), its own padding, and most of them no
   Escape, no focus trap and no way back to the button that opened them. This
   is the shared frame they can move onto.

   - Header: title (16px semibold), an optional one-line description, and a
     44px close button in the same corner every time.
   - Body: scrolls on its own, so a long form never pushes the footer away.
   - Footer: optional, right-aligned actions on a hairline, pinned.
   - Desk: a centred white card on the dimmed ground, width by `size`.
   - Phone: a bottom sheet -- full width, rounded top, a grab bar, and the
     home-indicator strip kept clear -- because a thumb reaches the bottom of
     a screen and not the middle.
   - Focus: moves into the dialog on open, Tab cycles inside it, Escape and a
     tap on the dim close it, and focus returns to whatever opened it.
   - Portalled to the body, so no transformed ancestor can re-anchor it. */
const DIALOG_W = { sm: 'sm:max-w-md', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl', xl: 'sm:max-w-4xl', full: 'sm:max-w-none' } as const

/* The props beyond the plain frame exist for the five surfaces that had
   their own reason to stay hand-made (the search palette, the first-run
   tour, Settings, the sheet viewer, Staff logins). Each need is one prop,
   so the exception is declared where it is used and the frame stays one. */
export function Dialog({
  open = true,
  onClose,
  title,
  description,
  children,
  footer,
  size = 'md',
  width,
  label,
  raised = false,
  trapFocus = true,
  initialFocus = 'auto',
  onEscape,
  overlay = 'dim',
  backdrop,
  placement = 'center',
  actions,
  bodyClassName,
  className,
  scrimClassName,
  panelProps,
}: {
  open?: boolean
  onClose: () => void
  /** Above the notification drawer (z 100): a dialog opened from inside it. */
  raised?: boolean
  title?: ReactNode
  description?: ReactNode
  children: ReactNode
  footer?: ReactNode
  /** `full` is the whole window at every width: for a sheet of eighteen
      columns, toggled in place from a windowed size. */
  size?: keyof typeof DIALOG_W
  /** A max-width of its own (`70rem`, `90vw`) in place of `size`, on desks;
      a phone's sheet is always the full width. */
  width?: string
  /** Accessible name when `title` is not plain text. */
  label?: string
  /** Off for a surface with its own keyboard model -- the search palette,
      where Tab leaves the field and the arrows walk the list. */
  trapFocus?: boolean
  /** Where focus lands on open: the first field (else the panel), the panel
      itself, or an element of the caller's choosing. */
  initialFocus?: 'auto' | 'panel' | RefObject<HTMLElement | null>
  /** Escape, before it closes anything. Return false to keep the dialog
      open -- a drill-in steps back a level, an armed picker disarms -- and
      the key is left for whoever else listens. */
  onEscape?: () => boolean | void
  /** `none` draws no dim and lets pointer events through to the page, for a
      spotlight or a picker that aims at what is behind. */
  overlay?: 'dim' | 'none'
  /** Drawn on the scrim behind the panel: a cut-out, a highlight ring. */
  backdrop?: ReactNode
  /** `top` hangs the panel near the top edge, where a palette belongs. */
  placement?: 'center' | 'top'
  /** Header controls beside the close button: Expand, Export. */
  actions?: ReactNode
  /** Replaces the body's padding, for content that draws to the edges. */
  bodyClassName?: string
  /** On the panel. */
  className?: string
  /** On the scrim. */
  scrimClassName?: string
  /** Attributes on the panel -- a data- hook a stylesheet or a click-outside
      test already names. */
  panelProps?: HTMLAttributes<HTMLDivElement> & Record<`data-${string}`, string | undefined>
}) {
  const panel = useRef<HTMLDivElement>(null)
  /* The phone's Back closes a dialog, like every other overlay; the returned
     function is what our own close controls call, so the history entry is
     spent exactly once whichever way it shuts. */
  const close = useOverlayHistory(open, onClose)
  const closeRef = useRef(close)
  closeRef.current = close
  /* Read through refs: the effect below runs once per opening. */
  const escRef = useRef(onEscape)
  escRef.current = onEscape
  const trapRef = useRef(trapFocus)
  trapRef.current = trapFocus
  const focusRef = useRef(initialFocus)
  focusRef.current = initialFocus

  useEffect(() => {
    if (!open) return
    const opener = document.activeElement as HTMLElement | null
    const el = panel.current
    const want = focusRef.current
    // First field if there is one, else the panel itself: never the close
    // button, or Enter on a freshly opened form would dismiss it.
    const first = want === 'panel'
      ? null
      : want !== 'auto'
        ? want.current
        : el?.querySelector<HTMLElement>('input:not([type=hidden]),select,textarea,[data-autofocus]')
    ;(first ?? el)?.focus({ preventScroll: true })
    const unlock = lockPageScroll()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        // Vetoed: the key stays live for whoever asked to keep the dialog.
        if (escRef.current?.() === false) return
        e.stopPropagation()
        closeRef.current()
        return
      }
      if (e.key !== 'Tab' || !el || !trapRef.current) return
      const f = [...el.querySelectorAll<HTMLElement>(
        'a[href],button:not([disabled]),input:not([disabled]):not([type=hidden]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])',
      )].filter((n) => n.offsetParent !== null)
      if (!f.length) { e.preventDefault(); return }
      const a = f[0], z = f[f.length - 1]
      if (e.shiftKey && (document.activeElement === a || document.activeElement === el)) { e.preventDefault(); z.focus() }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus() }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      unlock()
      restoreFocus(opener)
    }
  }, [open])

  /* On a desk it grows out of the button or card that opened it. */
  useLayoutEffect(() => { if (open && size !== 'full' && panel.current) growFromPress(panel.current) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  /* Stays mounted through its exit when closed with open={false}. */
  const [present, closing] = usePresence(open)
  if (!present || typeof document === 'undefined') return null
  const full = size === 'full'
  const { className: panelExtra, ...panelRest } = panelProps ?? {}
  return createPortal(
    <div
      data-closing={closing || undefined}
      className={cn(
        'scrim vv-screen-phone fixed inset-0 flex justify-center',
        overlay === 'none' ? 'pointer-events-none bg-transparent' : 'bg-black/40',
        raised ? 'z-[110]' : 'z-[70]',
        full
          ? 'items-stretch p-0'
          : placement === 'top'
            ? 'items-start px-4 pt-[calc(12vh+var(--safe-top))] sm:p-6 sm:pt-[12vh]'
            : 'items-end sm:items-center sm:p-6',
        scrimClassName,
      )}
      onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}
    >
      {backdrop}
      <div
        {...panelRest}
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={label ?? (typeof title === 'string' ? title : undefined)}
        tabIndex={-1}
        /* The caller's width is a desk's: through a variable, so the class
           that reads it can sit behind `sm:` and a phone's sheet stays the
           full width (an inline max-width of 90vw made it a 351px card). */
        style={width && !full ? { ['--dialog-w' as string]: width, ...panelRest.style } : panelRest.style}
        className={cn(
          'ui-dialog pointer-events-auto relative flex w-full flex-col bg-card text-card-foreground outline-none',
          full
            ? 'h-[100dvh] max-h-none rounded-none max-md:h-full'
            : placement === 'top'
              ? cn('max-h-[80dvh] rounded-[var(--radius-dialog)] shadow-[var(--elev-3)] dark:border dark:border-[color:var(--hairline-lifted)] sm:max-h-[min(76dvh,860px)]', width ? 'sm:max-w-[var(--dialog-w)]' : DIALOG_W[size])
              : cn(
                  'max-h-[92dvh] max-md:max-h-[92%] rounded-t-[var(--radius-dialog)] shadow-[var(--elev-3-up)]',
                  'sm:max-h-[min(88dvh,860px)] sm:rounded-[var(--radius-dialog)] sm:shadow-[var(--elev-3)] dark:sm:border dark:sm:border-[color:var(--hairline-lifted)]',
                  width ? 'sm:max-w-[var(--dialog-w)]' : DIALOG_W[size],
                ),
          className,
          panelExtra,
        )}
      >
        {/* The grab bar: a phone's sign that this is a sheet. */}
        {!full && placement === 'center' && (
          <span aria-hidden="true" className="mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-muted-foreground/25 sm:hidden" />
        )}
        {(title || description || actions) && (
          <div className="flex shrink-0 flex-wrap items-start gap-x-3 px-4 pb-1 pt-3 sm:flex-nowrap sm:px-6 sm:pt-4">
            <div className="min-w-0 flex-1 pt-1.5">
              {title && <h2 className="text-[16px] font-semibold leading-snug">{title}</h2>}
              {description && <p className="mt-0.5 max-w-[72ch] text-[13px] text-muted-foreground">{description}</p>}
            </div>
            {/* On a phone the actions take a row of their own under the title:
                three buttons beside it left the title one letter wide. */}
            {actions && <div className="order-last -ml-2 flex w-full flex-wrap items-center gap-1 pt-1 sm:order-none sm:ml-0 sm:w-auto sm:shrink-0 sm:justify-end sm:pt-0.5">{actions}</div>}
            {/* A plain x inside the corner (motion.css, "A popup is one plain sheet"). */}
            <GlassIconButton label="Close" onClick={close} className={cn('-mr-1', !full && 'dialog-x')}>
              <X className="h-[18px] w-[18px]" strokeWidth={1.75} />
            </GlassIconButton>
          </div>
        )}
        <div data-rubber="" className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain', !full && !footer && 'sm:rounded-b-[var(--radius-dialog)]', !full && !(title || description || actions) && 'rounded-t-[var(--radius-dialog)]', bodyClassName ?? 'px-4 py-4 sm:px-6')}>{children}</div>
        {footer && (
          <div
            data-dialog-foot=""
            className="flex shrink-0 flex-wrap items-center justify-end gap-2 px-4 pb-4 pt-2 sm:px-6"
            style={{ paddingBottom: 'calc(16px + env(safe-area-inset-bottom, 0px))' }}
          >
            {footer}
          </div>
        )}
        {!footer && <span aria-hidden="true" className="shrink-0 sm:hidden" style={{ height: 'env(safe-area-inset-bottom, 0px)' }} />}
      </div>
    </div>,
    document.body,
  )
}

/* GLASS ICON BUTTON (owner, 2026-10-26: "the cross should be GLASS like iOS,
   and when I touch it, it moves and increases the size"). The one round
   close / back key: drawer ✕, every phone ← and the dialog close. Look and
   press live in index.css under .glass-btn, its own class so the global
   "buttons shrink 0.98 / rows don't scale" rules never cancel the grow. */
export function GlassIconButton({
  label, onClick, children, className, size = 'md', title,
}: {
  label: string
  onClick?: () => void
  children: ReactNode
  className?: string
  /** md = 44px (48 on a phone), sm = 40px (48 on a phone). */
  size?: 'sm' | 'md'
  title?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={title ?? label}
      data-glass=""
      className={cn('glass-btn', size === 'sm' ? 'glass-btn--sm' : null, className)}
    >
      {children}
    </button>
  )
}
