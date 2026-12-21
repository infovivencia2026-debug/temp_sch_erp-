/* HOW THE APP ANSWERS A TOUCH (owner, 2026-12-21).

   Behaviour that belongs on every screen is installed once, on the document,
   so a screen written next month has it without asking:

   - tab glide: the active pill or underline slides to the pressed tab in any
     tab row that has no SlidingIndicator of its own
   - why a button is off: pressing a disabled button names the empty field
   - scroll memory: Back returns to where the page was left
   - row collapse: a deleted row closes up instead of vanishing
   - rubber band: a wheel past the end of a dialog or tab strip gives a little

   Nothing here changes how a screen looks at rest, and all of it is still
   under reduced motion. */
import { useEffect, useRef, useState } from 'react'
import { motionReduced } from './motion'

const EASE = 'cubic-bezier(.22,1,.36,1)'
const canAnimate = () => typeof Element !== 'undefined' && typeof Element.prototype.animate === 'function' && !motionReduced()

/* ---------- tab glide ---------- */

const PICKED = ['aria-selected', 'aria-pressed', 'aria-current', 'aria-checked'] as const
export const isPicked = (el: Element): boolean =>
  PICKED.some((a) => { const v = el.getAttribute(a); return v !== null && v !== 'false' })

/** The one chosen child of a row of tabs; null when it is not a one-of-many row. */
export function pickedOf(row: Element): HTMLElement | null {
  const on = [...row.children].filter(isPicked)
  return on.length === 1 ? (on[0] as HTMLElement) : null
}

const clear = (c: string) => !c || c === 'transparent' || /^rgba\(.*,\s*0\)$|\/\s*0\)$/.test(c)

function glide(row: HTMLElement, from: DOMRect, to: HTMLElement) {
  /* The tab fades its own fill in: read where that ends, not its first frame. */
  to.style.setProperty('transition', 'none', 'important')
  const live = getComputedStyle(to)
  const s = { borderBottomWidth: live.borderBottomWidth, borderBottomColor: live.borderBottomColor, borderTopColor: live.borderTopColor,
    backgroundColor: live.backgroundColor, borderRadius: live.borderRadius, boxShadow: live.boxShadow }
  to.style.removeProperty('transition')
  const line = parseFloat(s.borderBottomWidth) >= 1.5 && !clear(s.borderBottomColor) && clear(s.borderTopColor)
  if (!line && clear(s.backgroundColor)) return
  const l = row.getBoundingClientRect(), r = to.getBoundingClientRect()
  if (!r.width || !from.width) return
  const thumb = document.createElement('span')
  thumb.setAttribute('aria-hidden', 'true')
  thumb.setAttribute('data-no-exit', '')
  thumb.setAttribute('data-glide', '')
  const h = line ? parseFloat(s.borderBottomWidth) : r.height
  const left = r.left - l.left - row.clientLeft + row.scrollLeft
  const top = (line ? r.bottom - h : r.top) - l.top - row.clientTop + row.scrollTop
  Object.assign(thumb.style, {
    position: 'absolute', zIndex: '-1', pointerEvents: 'none', transformOrigin: '0 0', margin: '0', flex: 'none',
    left: `${left}px`, top: `${top}px`, width: `${r.width}px`, height: `${h}px`,
    background: line ? s.borderBottomColor : s.backgroundColor,
    borderRadius: line ? '0' : s.borderRadius, boxShadow: line ? 'none' : s.boxShadow,
  })
  const pos = getComputedStyle(row).position === 'static'
  const was = { position: row.style.position, isolation: row.style.isolation }
  if (pos) row.style.position = 'relative'
  row.style.isolation = 'isolate'
  row.appendChild(thumb)
  const dx = from.left - r.left, dy = (line ? from.bottom - r.bottom : from.top - r.top), k = from.width / r.width
  const opts = { duration: 260, easing: EASE }
  const own = line
    ? to.animate([{ borderBottomColor: 'transparent' }, { borderBottomColor: 'transparent' }], opts)
    : to.animate([{ background: 'transparent', boxShadow: 'none' }, { background: 'transparent', boxShadow: 'none' }], opts)
  const a = thumb.animate([{ transform: `translate(${dx}px, ${dy}px) scaleX(${k})` }, { transform: 'none' }], opts)
  let over = false
  const end = () => {
    if (over) return
    over = true
    own.cancel(); thumb.remove(); row.style.position = was.position; row.style.isolation = was.isolation
  }
  a.onfinish = end
  a.oncancel = end
  setTimeout(end, 600)
}

function installTabGlide() {
  document.addEventListener('click', (e) => {
    if (!canAnimate()) return
    const tab = e.target instanceof Element ? e.target.closest('[aria-selected],[aria-pressed],[aria-current],[role="radio"][aria-checked]') : null
    const row = tab?.parentElement
    if (!tab || !row || isPicked(tab) || row.children.length > 14) return
    if (row.hasAttribute('data-slide') || row.querySelector(':scope > .slide-thumb, :scope > [data-glide]')) return
    if (row.closest('table, [role="listbox"], [role="grid"], [role="menu"], nav')) return
    const old = pickedOf(row)
    if (!old) return
    const from = old.getBoundingClientRect()
    // Same line only: a row that wrapped would send the pill diagonally.
    if (Math.abs(from.top - tab.getBoundingClientRect().top) > 4) return
    const seen = new MutationObserver(() => {
      if (!isPicked(tab)) return
      stop()
      if (tab.isConnected && pickedOf(row) === tab) glide(row, from, tab as HTMLElement)
    })
    const stop = () => { seen.disconnect(); clearTimeout(late) }
    const late = setTimeout(stop, 600)
    seen.observe(row, { attributes: true, subtree: true, attributeFilter: [...PICKED] })
  }, true)
}

/* ---------- why a button is off ---------- */

/** The first starred field with nothing in it, by its label. */
export function firstEmptyRequired(scope: ParentNode): { label: string; input: HTMLElement } | null {
  for (const l of scope.querySelectorAll('label')) {
    const cap = l.firstElementChild
    if (!cap || !/\*\s*$/.test(cap.textContent ?? '')) continue
    const input = l.querySelector<HTMLInputElement | HTMLTextAreaElement>('input:not([type=hidden]):not([type=checkbox]):not([type=radio]), textarea')
    if (input && !input.disabled && !input.value.trim()) return { label: (cap.textContent ?? '').replace(/\*\s*$/, '').trim(), input }
  }
  return null
}

let tip: HTMLElement | null = null
function say(at: DOMRect, words: string) {
  tip?.remove()
  const el = document.createElement('div')
  tip = el
  el.className = 'why-tip'
  el.setAttribute('role', 'status')
  el.setAttribute('data-no-exit', '')
  el.textContent = words
  document.body.appendChild(el)
  const w = el.offsetWidth, h = el.offsetHeight
  el.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, at.left + at.width / 2 - w / 2))}px`
  el.style.top = `${at.top - h - 8 > 8 ? at.top - h - 8 : at.bottom + 8}px`
  setTimeout(() => { el.remove(); if (tip === el) tip = null }, 2600)
}

function installWhyDisabled() {
  document.addEventListener('pointerdown', (e) => {
    const t = e.target
    if (!(t instanceof Element)) return
    /* A disabled button takes no events, so the press lands on what is behind it. */
    const under = t.closest('button:disabled') ?? [...t.querySelectorAll<HTMLElement>(':scope > button:disabled, :scope > * > button:disabled')].find((b) => {
      const r = b.getBoundingClientRect()
      return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom
    })
    if (!under || under.getAttribute('aria-busy') === 'true') return
    const why = under.getAttribute('data-why')
    if (why) { say(under.getBoundingClientRect(), why); return }
    if (under.closest('table')) return
    const scope = under.closest('form, [role="dialog"], .card')
    const miss = scope && firstEmptyRequired(scope)
    if (!miss) return
    say(under.getBoundingClientRect(), `Fill in ${miss.label} first`)
    miss.input.scrollIntoView({ block: 'nearest' })
  }, true)
}

/* ---------- scroll memory ---------- */

function installScrollMemory() {
  const at = new Map<string, number>()
  const here = () => location.pathname + location.search
  const main = () => document.querySelector<HTMLElement>('[data-app-scroll]')
  document.addEventListener('scroll', (e) => {
    const m = main()
    if (m && e.target === m && !restoring) at.set(here(), m.scrollTop)
  }, { capture: true, passive: true })
  let restoring = false
  let run = 0
  window.addEventListener('popstate', () => {
    const y = at.get(here())
    if (!y) return
    const mine = ++run
    restoring = true
    const t0 = performance.now()
    const stop = () => { if (mine === run) restoring = false; for (const n of ['wheel', 'touchstart', 'keydown'] as const) removeEventListener(n, stop, true) }
    for (const n of ['wheel', 'touchstart', 'keydown'] as const) addEventListener(n, stop, { capture: true, passive: true })
    const step = () => {
      if (mine !== run || !restoring) return
      const m = main()
      // The list may still be loading: hold on until the page is tall enough.
      if (m && m.scrollHeight - m.clientHeight >= y) { m.scrollTop = y; if (performance.now() - t0 > 400) return stop() }
      if (performance.now() - t0 > 3000) return stop()
      requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
}

/* ---------- a deleted row closes up ---------- */

let removedAt = 0
const REMOVE = /\b(delete|remove|dismiss|clear|archive)\b/i

function installRowCollapse() {
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('button') : null
    if (b && REMOVE.test(`${b.getAttribute('aria-label') ?? ''} ${b.textContent ?? ''}`)) removedAt = Date.now()
  }, true)
  new MutationObserver((list) => {
    if (Date.now() - removedAt > 6000 || !canAnimate()) return
    const by = new Map<Node, { gone: MutationRecord[]; added: number }>()
    for (const m of list) {
      const p = m.target as Element
      if (p.nodeName !== 'TBODY' && p.nodeName !== 'UL' && p.nodeName !== 'OL') continue
      const x = by.get(p) ?? { gone: [], added: 0 }
      if (m.removedNodes.length) x.gone.push(m)
      // The motion guard's own leaving copy is not a new row.
      for (const n of m.addedNodes) if (!(n instanceof HTMLElement && n.hasAttribute('data-ghost'))) x.added++
      by.set(p, x)
    }
    for (const [p, x] of by) {
      if (x.added || x.gone.length !== 1 || x.gone[0].removedNodes.length !== 1) continue
      const row = x.gone[0].removedNodes[0]
      const next = x.gone[0].nextSibling
      if (!(row instanceof HTMLElement) || !p.isConnected || row.hasAttribute('data-ghost') || row.hasAttribute('data-closing')) continue
      /* What was below it is already in its new place: lift it back by the
         row's height and let it settle, so only transform moves. */
      const below: HTMLElement[] = []
      for (let n: Node | null = next; n && below.length < 30; n = n.nextSibling) if (n instanceof HTMLElement) below.push(n)
      const h = below[0]?.offsetHeight ?? 0
      if (!h || h > 240) continue
      for (const el of below) el.animate([{ transform: `translateY(${h}px)` }, { transform: 'none' }], { duration: 240, easing: EASE })
      removedAt = 0
    }
  }).observe(document.body, { childList: true, subtree: true })
}

/* ---------- rubber band ---------- */

/** How far the edge gives for a pull of `d`: less and less, never past `max`. */
export const rubber = (d: number, max = 28): number => Math.sign(d) * max * (1 - 1 / (Math.abs(d) / (max * 4) + 1))

/* A finger gets this from the phone itself. A wheel or trackpad on a computer
   does not, so dialogs and tab strips get it here. Not the page: moving <main>
   would drag everything pinned inside it. */
function installRubberBand() {
  let el: HTMLElement | null = null, pull = 0, timer = 0
  const back = () => {
    const x = el
    if (!x) return
    el = null; pull = 0
    x.style.transition = `transform 320ms ${EASE}`
    x.style.transform = ''
    setTimeout(() => { x.style.transition = '' }, 340)
  }
  document.addEventListener('wheel', (e) => {
    if (e.ctrlKey || !canAnimate()) return
    const t = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-rubber]') : null
    if (!t || t.querySelector(':focus')) return
    const inner = t.firstElementChild as HTMLElement | null
    const room = t.scrollHeight - t.clientHeight
    if (!inner || t.childElementCount !== 1 || room < 2 || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return
    const past = e.deltaY < 0 ? t.scrollTop <= 0 : t.scrollTop >= room - 1
    if (!past) return
    if (el !== inner) { back(); el = inner }
    pull += -e.deltaY
    inner.style.transition = 'none'
    inner.style.transform = `translateY(${rubber(pull)}px)`
    clearTimeout(timer)
    timer = window.setTimeout(back, 90)
  }, { passive: true, capture: true })
}

let on = false
export function installFeel() {
  if (on || typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
  on = true
  installTabGlide()
  installWhyDisabled()
  installScrollMemory()
  installRowCollapse()
  installRubberBand()
}

/* ---------- a button that finished ---------- */

/** True for a moment after `pending` ends, but only when a confirmation was
    really shown for it: a failed save must never draw a tick. */
export function useJustDone(pending: boolean | undefined, confirmedAt: () => number): boolean {
  const [done, setDone] = useState(false)
  const from = useRef(0)
  useEffect(() => {
    if (pending) { from.current = Date.now(); setDone(false); return }
    if (!from.current) return
    const t0 = from.current
    from.current = 0
    const check = () => { if (confirmedAt() >= t0) { setDone(true); return true } return false }
    const ts: number[] = []
    if (!check()) ts.push(window.setTimeout(check, 120), window.setTimeout(check, 450))
    ts.push(window.setTimeout(() => setDone(false), 1300))
    return () => ts.forEach(clearTimeout)
  }, [pending, confirmedAt])
  return done
}

/* ---------- where a dialog grows from ---------- */

let press: { r: DOMRect; t: number } | null = null
if (typeof document !== 'undefined') {
  document.addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('button, a, [role="button"], tr, .card, .cell') : null
    if (b) press = { r: b.getBoundingClientRect(), t: performance.now() }
  }, true)
}
/** Grows `panel` out of the thing just pressed. Desk only: a phone's dialog is
    a sheet and rises from the bottom. */
export function growFromPress(panel: HTMLElement) {
  if (!press || performance.now() - press.t > 700 || !canAnimate() || innerWidth < 640) return
  const p = panel.getBoundingClientRect(), r = press.r
  if (!p.width || !r.width) return
  const dx = r.left + r.width / 2 - (p.left + p.width / 2), dy = r.top + r.height / 2 - (p.top + p.height / 2)
  const k = Math.max(0.35, Math.min(0.92, r.width / p.width))
  panel.animate([
    { transform: `translate(${dx * 0.6}px, ${dy * 0.6}px) scale(${k})`, opacity: 0 },
    { opacity: 1, offset: 0.45 },
    { transform: 'none', opacity: 1 },
  ], { duration: 280, easing: EASE })
}
