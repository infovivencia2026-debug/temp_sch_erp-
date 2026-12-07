import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useQuery } from '@tanstack/react-query'
import { shortcutLabel } from '@/lib/platform'
import { useNavigate } from 'react-router-dom'
import { Search, Check, ArrowUp, ArrowDown, CornerDownLeft } from 'lucide-react'
import { LineIcon } from './StaffShell'
import { useCatalog, featurePath } from '@/lib/catalog'
import { cn } from '@/lib/utils'
import { aliasText } from '@/lib/search-aliases'
import { api } from '@/lib/api'
import ScrollBox from './ScrollBox'
import { Dialog } from './ui'
import { useSession } from '@/lib/session'
import { useOpenState } from '@/lib/motion'
import { AskAssistantRow } from './assistant/AskAssistantRow'
import { askAssistant, looksLikeQuestion } from './assistant/agent'

/* A child or a parent, found by name, admission number or mobile.

   The palette searched 470 screens and no people, so the commonest question in
   a school office — "find Anika Goud" — meant knowing which screen holds
   children and searching again inside it. A parent was worse: guardians were
   reachable only through a child, so a mother at the counter with nothing but
   her phone number had no answer at all.

   Server-side, because a school's roll does not belong in the browser and
   because the match has to cover an admission number and a mobile, which no
   client-side index of screen names ever could. */
interface PersonHit {
  kind: 'student' | 'guardian' | 'staff'
  id: string
  name: string
  detail: string
  student_id: string
}

/**
 * Command search over everything the user can reach.
 *
 * With 470 catalogued features on a two-axis navigation, "where do I issue a
 * transfer certificate?" is a real question with a non-obvious answer. The
 * catalog is already loaded client-side, so searching it costs nothing and
 * removes the need to know which section a feature was filed under.
 */
export function CommandSearch({ wide = false, fill = false }: { wide?: boolean; fill?: boolean } = {}) {
  const catalog = useCatalog()
  const navigate = useNavigate()
  const [open, setOpen] = useOpenState(false)
  /* An open dropdown closes when the search opens: it was left floating over
     the search box (the dropdowns close on any press outside themselves, so
     one synthetic press does it). */
  useEffect(() => {
    if (open) document.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
  }, [open])

  /* The shared Dialog owns Back, Escape and the dim (overlay-history.ts);
     this is what the rows call when they have sent somebody somewhere. */
  const close = useCallback(() => setOpen(false), [])
  /* The button is swapped for the palette while it is open, so the Dialog
     has no opener to hand focus back to; the new button takes it, unless the
     palette closed by going somewhere (focus then belongs to that screen). */
  const trigger = useRef<HTMLButtonElement>(null)
  const wasOpen = useRef(false)
  useEffect(() => {
    if (open) { wasOpen.current = true; return }
    if (!wasOpen.current) return
    wasOpen.current = false
    if (!document.activeElement || document.activeElement === document.body) trigger.current?.focus({ preventScroll: true })
  }, [open])
  const [q, setQ] = useState('')
  const [cursor, setCursor] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  // Flattened once; the catalog does not change during a session.
  const index = useMemo(
    () =>
      catalog.roles.flatMap((role) =>
        role.sections.flatMap((section) =>
          section.features.map((f) => ({
            key: f.key,
            name: f.name,
            role: role.name,
            roleKey: role.key,
            section: section.name,
            sectionSlug: section.slug,
            workspace: section.workspace || section.name,
            slug: f.slug,
            summary: f.summary,
            live: f.live,
            inScope: f.in_scope,
            /* The words somebody would type, not only the words the
               product uses. See lib/search-aliases.ts: a principal hunting
               for the screen that sends a notice types "notice", and the
               screen is called Circulars. */
            haystack: `${f.name} ${section.name} ${role.name} ${f.summary} ${aliasText(f.slug)}`
              .toLowerCase(),
            /* The same words with the spaces taken out, so "staff360" finds
               "Staff 360" and "feecounter" finds the fee counter. People type
               a screen's name the way they say it, run together. */
            compact: `${f.name} ${section.name} ${aliasText(f.slug)}`.toLowerCase().replace(/[\s_\-·]+/g, ''),
            aliases: aliasText(f.slug).toLowerCase(),
            words: `${f.name} ${section.name} ${section.workspace ?? ''} ${aliasText(f.slug)}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean),
            /* The haystack as words, for the typo pass below. Built once
               here rather than per keystroke: 414 features times every
               letter typed is the kind of work that makes a palette lag. */
            tokens: `${f.name} ${section.name} ${aliasText(f.slug)}`.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2),
          })),
        ),
      ),
    [catalog],
  )

  /* Only for desks that may read a child. A parent signed in here would
     otherwise fire a search on every keystroke that comes back 403, and see a
     permanent error under a box they were only using to find a screen. */
  const session = useSession()
  const mayReadPeople = session.permissions.includes('students.read')

  /* One question per pause, not one per letter.

     Typing "karthikeya" used to be nine round trips, each a substring scan
     over every student and guardian in the school. On the VPS that was a
     rounding error. On Cloud Run and Neon every one of them is billed
     compute, and a palette is the one screen people type into fastest. The
     roll is asked only once the fingers stop for a quarter of a second. */
  const needleTyped = q.trim()
  const [needleForPeople, setNeedleForPeople] = useState('')
  useEffect(() => {
    const t = window.setTimeout(() => setNeedleForPeople(needleTyped), 250)
    return () => window.clearTimeout(t)
  }, [needleTyped])

  /* Narrowing a complete answer needs no second question.

     The server caps at 15 hits. When it returned fewer than that for "ka",
     it returned everyone who matches "ka", so everyone who matches "kar" is
     already on this side of the wire and a filter finds them. Only a
     truncated answer, or a needle that is not an extension of the last one,
     goes back to the database. */
  const complete = useRef<{ needle: string; items: PersonHit[] } | null>(null)
  const narrowFrom = complete.current
  const canNarrow =
    narrowFrom !== null &&
    needleForPeople.length >= 2 &&
    needleForPeople.toLowerCase().startsWith(narrowFrom.needle.toLowerCase())
  const people = useQuery({
    queryKey: ['people-search', needleForPeople],
    queryFn: () =>
      api.get<{ items: PersonHit[] }>(
        `/api/v1/people/search?q=${encodeURIComponent(needleForPeople)}`,
      ),
    enabled: mayReadPeople && needleForPeople.length >= 2 && !canNarrow,
    // The roll does not change while somebody types, and a palette reopened a
    // second later should not re-ask.
    staleTime: 30_000,
  })
  useEffect(() => {
    if (people.data && people.data.items.length < 15) {
      complete.current = { needle: needleForPeople, items: people.data.items }
    }
  }, [people.data, needleForPeople])
  const peopleHits = useMemo(() => {
    if (canNarrow && narrowFrom) {
      const n = needleForPeople.toLowerCase()
      return narrowFrom.items.filter((p) => `${p.name} ${p.detail}`.toLowerCase().includes(n))
    }
    return people.data?.items ?? []
  }, [canNarrow, narrowFrom, needleForPeople, people.data])

  const hits = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) {
      /* WHERE YOU WERE, THEN WHAT WORKS.

         An empty palette offered the first eight live features in catalogue
         order, which is the same eight for everybody and rarely the eight
         anybody wants. The screens a person opened from here recently are
         the best guess of where they are going next -- a clerk in fee
         season lives in three screens -- so those come first, then the
         catalogue's own order fills the rest. Kept in this browser only;
         it is a convenience, not a record. */
      const recent = readRecent()
        .map((k) => index.find((i) => i.key === k))
        .filter((i): i is (typeof index)[number] => !!i && i.live)
      const seen = new Set(recent.map((i) => i.key))
      return [...recent, ...index.filter((i) => i.live && !seen.has(i.key))].slice(0, 8)
    }
    /* Every word has to land somewhere, in any order.

       The whole query was matched as one substring, so "send notice" and
       "fee report" found nothing at all -- not because the feature was
       missing but because nobody had written those two words adjacently in
       that order. Splitting on whitespace and requiring each word to hit
       somewhere is what makes typing a half-remembered phrase work, which is
       how people search when they do not know what the screen is called. */
    const words = needle.split(/\s+/).filter(Boolean)
    const scored = index
      .map((i) => {
        const n = i.name.toLowerCase()
        // Every word must land, or this is not a hit at all.
        const compactNeedle = needle.replace(/[\s_\-·]+/g, '')
        /* A TYPO IS NOT A DIFFERENT QUESTION.

           "attendence", "recipt", "timetabel" found nothing, and nothing
           looks like the feature is missing. A word of four letters or
           more that lands nowhere exactly is allowed to land within one
           edit -- a letter swapped, dropped, added or transposed -- of any
           word in the haystack. One edit, not two: "fees" must not reach
           "fines". Exact hits still rank above fuzzy ones by the score
           below, because the prefix and substring tests are on the name
           as typed. */
        /* Only real matches (owner, 2026-11-10): a word has to START a word
           of the screen's name, section or aliases -- "staff re" no longer
           drags in School setup and Messages through their summaries. */
        const lands = (w: string) =>
          i.words.some((t) => t.startsWith(w)) || (w.length >= 4 && i.tokens.some((t) => within1(w, t)))
        if (!words.every(lands) && !i.compact.includes(compactNeedle)) {
          return { i, score: -1 }
        }
        /* Ranked by where the match landed, best first. A name match beats a
           description match and a prefix beats a mid-string hit -- otherwise
           "fee" surfaces a dozen summaries that merely mention fees before
           the fee counter itself.

           An alias sits between the two: somebody typing "notice" wants
           Circulars above every screen whose summary happens to say the word,
           but not above a screen actually named for what they typed. */
        let score = 3
        if (n.startsWith(needle)) score = 0
        else if (n.includes(needle)) score = 1
        else if (i.aliases.includes(needle)) score = 2
        return { i, score }
      })
      .filter((x) => x.score >= 0)
      .sort((a, b) => a.score - b.score || Number(b.i.live) - Number(a.i.live))
    const seenSlug = new Set<string>()
    return scored.filter((x) => (seenSlug.has(x.i.slug) ? false : (seenSlug.add(x.i.slug), true))).slice(0, 12).map((x) => x.i)
  }, [q, index])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((v) => !v)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (open) {
      setQ('')
      setCursor(0)
    }
  }, [open])

  useEffect(() => setCursor(0), [q])

  /* The list follows the cursor. The arrow keys moved the highlight and the
     box stayed where it was, so from the seventh hit down the keyboard was
     selecting rows nobody could see. `nearest` moves the scroll only when the
     row is actually out of view, so a mouse hover, which also sets the
     cursor, never jolts the list. */
  useEffect(() => {
    document
      .querySelector<HTMLElement>('[data-command-hit="active"]')
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [cursor])

  /* Cmd-K hands natural-language questions to the assistant (AssistantTab
     listens for the event): offered first for anything that reads as a
     question, and as the fallback when nothing matches. */
  const asksQuestion = looksLikeQuestion(q)
  const offerAsk = asksQuestion || (q.trim().length >= 3 && hits.length === 0 && peopleHits.length === 0)

  if (!open) {
    return (
      <button
        ref={trigger}
        onClick={(e) => {
          /* The phone card grows out of this icon (search-sheet in index.css). */
          const r = e.currentTarget.getBoundingClientRect()
          const st = document.documentElement.style
          st.setProperty('--search-ox', `${Math.round(r.left + r.width / 2)}px`)
          st.setProperty('--search-oy', `${Math.round(r.top + r.height / 2)}px`)
          setOpen(true)
        }}
        /* Fully round, to sit inside the Bento dock without arguing with it.

           The dock is a pill and every other control in it is a pill; this was
           a 6px rectangle in the middle of them, which read as a field that had
           been dropped into the bar rather than built into it. The classic
           header takes the same shape, where a rounded search is unremarkable
           — one component, one radius, rather than a prop threaded through to
           make the same button two shapes in two places. */
        /* On a phone, the icon alone in a 36px round: the word and the
           shortcut come back from sm up. Hidden outright below sm, as it
           was, the palette had no way in at all there — Ctrl+K was the only
           other door and a phone has no Ctrl. */
        className={cn(
          'flex h-10 w-10 max-sm:h-12 max-sm:w-12 shrink-0 items-center justify-center gap-2 whitespace-nowrap search-pill rounded-full text-[13px] text-foreground sm:text-foreground/70 transition-[box-shadow,transform] focus-visible:outline-none sm:h-auto sm:w-auto sm:px-3 sm:py-1.5',
          /* The Work header's one control: a field-sized target, the words
             left and the shortcut right, the way a search box reads. */
          wide && 'md:h-10 md:w-[min(420px,40vw)] md:justify-start md:gap-2.5 md:px-4 md:text-[14px]',
          /* The staff layout's centred field: the width of its column at every size. */
          fill && '!h-10 !w-full justify-start gap-2.5 px-4 text-[14px] sm:py-0',
        )}
        aria-label="Search features"
        data-help-anchor="search"
        data-help-label="Search: type part of a screen's name."
      >
        <Search className={cn('h-5 w-5 sm:h-3.5 sm:w-3.5', wide && 'md:h-4 md:w-4')} />
        <span className={cn('hidden sm:inline', wide && 'md:flex-1 md:text-left', fill && '!inline min-w-0 flex-1 truncate text-left')}>{wide ? (mayReadPeople ? 'Search screens, students, staff…' : 'Search screens…') : 'Search'}</span>
        <kbd className="hidden shrink-0 whitespace-nowrap rounded border px-1 font-mono text-[10px] sm:inline">{shortcutLabel('K')}</kbd>
      </button>
    )
  }

  const go = (h: (typeof hits)[number]) => {
    rememberRecent(h.key)
    navigate(featurePath(h.roleKey, h.sectionSlug, h.slug))
    setOpen(false)
  }

  /* Both kinds open the child's own screen — a student because that is who was
     asked for, a guardian because a parent's record IS a page of their child's.
     The 360 screen reads ?student= and opens straight on that record. */
  const goPerson = (p: PersonHit) => {
    if (p.kind === 'staff') {
      /* A colleague opens as a conversation: Messages, with that person's
         thread already selected. The Messages screen is found in the
         caller's own workspace, so the link never points at a workspace they
         do not hold. */
      const m = index.find((i) => i.slug === 'messages')
      navigate(m ? `${featurePath(m.roleKey, m.sectionSlug, m.slug)}?with=${p.id}` : `/go/messages?with=${p.id}`)
      setOpen(false)
      return
    }
    navigate(`/institution_admin/students/student_360?student=${p.student_id}`)
    setOpen(false)
  }

  /* THE SHARED DIALOG, WITH ITS OWN KEYBOARD.

     The palette is a Dialog like every other modal -- the dim, Escape, the
     phone's Back, the portal to the body that a backdrop-blur ancestor made
     necessary -- but it hangs near the top of the window rather than in the
     middle, and it keeps its own keys: the arrows walk the list and Enter
     opens, so the focus trap is off and focus goes straight to the field. */
  return (
    <Dialog
      onClose={close}
      label="Search features"
      placement="top"
      width="640px"
      trapFocus={false}
      initialFocus={inputRef}
      bodyClassName="flex flex-col"
      className="bg-popover"
      /* On a phone: pinned to the top edge, the page behind blurred (search-sheet in index.css). */
      scrimClassName="search-sheet"
    >
          <div className="flex items-center gap-2.5 border-b px-4">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
            <input
              ref={inputRef}
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') { e.preventDefault(); setCursor((c) => Math.min(c + 1, hits.length - 1)) }
                if (e.key === 'ArrowUp') { e.preventDefault(); setCursor((c) => Math.max(c - 1, 0)) }
                // A question in words goes to the assistant; so does Enter on a search that found nothing.
                if (e.key === 'Enter' && (asksQuestion || (offerAsk && !hits[cursor]))) { e.preventDefault(); askAssistant(q.trim()); close(); return }
                if (e.key === 'Enter' && hits[cursor]) { e.preventDefault(); go(hits[cursor]) }
              }}
              placeholder={isPhone() ? 'Search' : 'Search screens, children and parents, a name, an admission number or a mobile'}
              className="h-12 w-full bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
            />
          </div>

          <ScrollBox className={cn('search-results cs-list max-h-[52dvh]', q && 'is-typed')}>
          <ul className="px-2.5 pb-2.5 pt-1">
            {offerAsk && <AskAssistantRow q={q} active={asksQuestion || hits.length === 0} onAsked={close} />}
            {hits.length === 0 && peopleHits.length === 0 && !offerAsk && (
              <li className="px-4 py-8 text-center text-[14px] text-muted-foreground">No results for “{q}”</li>
            )}
            {hits.length > 0 && <li className="cs-head">{q.trim() ? 'Pages' : 'Recent'}</li>}
            {hits.map((h, i) => (
              <li key={h.key}>
                <button
                  onClick={() => go(h)}
                  data-command-hit={i === cursor ? 'active' : undefined}
                  className={cn('cs-row', i === cursor && 'cs-row--on')}
                  style={{ '--h': hueOf(h.workspace) } as CSSProperties}
                >
                  <span className="cs-ic"><LineIcon name={h.name} size={19} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-medium">{mark(h.name, q)}</span>
                    <span className="block truncate text-[12.5px] text-muted-foreground">
                      {h.workspace === h.section ? h.section : `${h.workspace} · ${h.section}`}
                      {!h.inScope && ' · nothing in your scope'}
                      {!h.live && ' · not built yet'}
                    </span>
                  </span>
                  {i === cursor && <Check className="h-4 w-4 shrink-0 text-muted-foreground" />}
                </button>
              </li>
            ))}
            {(['staff', 'student'] as const).map((kind) => {
              const list = peopleHits.filter((p) => (kind === 'staff' ? p.kind === 'staff' : p.kind !== 'staff'))
              if (!list.length) return null
              return [
                <li key={`h-${kind}`} className="cs-head">{kind === 'staff' ? 'Staff' : 'Students'}</li>,
                ...list.map((p) => (
                  <li key={`${p.kind}-${p.id}`}>
                    <button onClick={() => goPerson(p)} className="cs-row" style={{ '--h': kind === 'staff' ? 262 : 199 } as CSSProperties}>
                      <span className="cs-av">{p.name.split(/\s+/).map((x) => x[0]).slice(0, 2).join('').toUpperCase()}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5 truncate text-[15px] font-medium">
                          {mark(p.name, q)}
                          <span className="cs-tag">{p.kind === 'staff' ? 'Staff 360' : p.kind === 'guardian' ? 'Parent' : 'Student 360'}</span>
                        </span>
                        {p.detail && <span className="block truncate text-[12.5px] text-muted-foreground">{p.detail}</span>}
                      </span>
                    </button>
                  </li>
                )),
              ]
            })}
          </ul>
          </ScrollBox>

          <div className="cs-foot">
            <span><kbd><ArrowUp /></kbd><kbd><ArrowDown /></kbd> Move</span>
            <span><kbd><CornerDownLeft /></kbd> Open</span>
            <span className="ml-auto"><kbd>Esc</kbd> Close</span>
          </div>
    </Dialog>
  )
}


/* The sidebar's own hues (StaffShell PILL_HUES): one per workspace, so a
   screen's icon here is the colour of its group in the menu. */
const HUES = [199, 160, 262, 38, 330, 347, 173, 239, 24, 142, 280, 210, 52, 0, 190, 300]
function hueOf(workspace: string): number {
  let h = 0
  for (let i = 0; i < workspace.length; i++) h = (h * 31 + workspace.charCodeAt(i)) >>> 0
  return HUES[h % HUES.length]
}

/* The typed words set bold where they start a word of the name. */
function mark(name: string, q: string) {
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return name
  const parts = name.split(/(\s+)/)
  return parts.map((part, i) => {
    const w = words.find((x) => part.toLowerCase().startsWith(x))
    return w ? <span key={i}><b className="font-bold">{part.slice(0, w.length)}</b>{part.slice(w.length)}</span> : part
  })
}

/* Below sm (the phone layout), where the long placeholder is cut off. */
function isPhone(): boolean {
  try { return window.matchMedia('(max-width: 639px)').matches } catch { return false }
}

/* The last eight screens opened from the palette, newest first. Read and
   written inside try/catch: storage can be absent or throwing in a private
   window, and a palette must open either way. */
const RECENT_KEY = 'erp.search.recent'
function readRecent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}
function rememberRecent(key: string) {
  try {
    const next = [key, ...readRecent().filter((k) => k !== key)].slice(0, 8)
    localStorage.setItem(RECENT_KEY, JSON.stringify(next))
  } catch {
    /* a convenience, not a record */
  }
}

/* Damerau-Levenshtein distance <= 1, without building the matrix: two
   strings are within one edit when they are equal, or differ by one
   substitution, one insertion/deletion, or one adjacent transposition.
   Cheap enough to run against every token of every feature per keystroke. */
export function within1(a: string, b: string): boolean {
  if (a === b) return true
  const la = a.length, lb = b.length
  if (Math.abs(la - lb) > 1) return false
  if (la === lb) {
    let diff = -1
    for (let i = 0; i < la; i++) {
      if (a[i] !== b[i]) {
        if (diff !== -1) {
          // A second difference is fine only as the other half of a swap.
          return i === diff + 1 && a[i] === b[diff] && a[diff] === b[i] && a.slice(i + 1) === b.slice(i + 1)
        }
        diff = i
      }
    }
    return true
  }
  const [s, l] = la < lb ? [a, b] : [b, a]
  let i = 0
  while (i < s.length && s[i] === l[i]) i++
  return s.slice(i) === l.slice(i + 1)
}
