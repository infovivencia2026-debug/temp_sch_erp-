import { useEffect, useRef, type ReactNode } from 'react'
import { buzz } from '@/lib/haptics'
import { afterMotion, motionReduced } from '@/lib/motion'
import { rubber } from '@/lib/feel'

export interface SwipeAction { label: string; icon: ReactNode; tone: 'danger' | 'primary'; run: () => void }

/* A LIST ROW THAT SLIDES (owner, 2026-12-21). A finger pulled across it shows
   what will happen on the ground behind; past a third of the row it happens,
   short of that the row springs back. A side with no action only gives a
   little. Touch only, and never the only way: the same action is always a
   button on the open item or the row. Up and down stay with the list. */
export function SwipeRow({ as: Tag = 'li', className, left, right, children }: {
  as?: 'li' | 'div'
  className?: string
  /** Pulled towards the left. */
  left?: SwipeAction
  /** Pulled towards the right. */
  right?: SwipeAction
  children: ReactNode
}) {
  const ref = useRef<HTMLElement>(null)
  const acts = useRef({ left, right })
  acts.current = { left, right }
  useEffect(() => {
    const el = ref.current
    const face = el?.querySelector<HTMLElement>(':scope > .swipe-face')
    if (!el || !face) return
    let x0 = 0, y0 = 0, dx = 0, armed = false, mode: 'idle' | 'maybe' | 'swipe' = 'idle', off = () => {}
    const settle = (x: number) => { face.style.transition = motionReduced() ? 'none' : 'transform 220ms cubic-bezier(.22,1,.36,1)'; face.style.transform = x ? `translateX(${x}px)` : '' }
    const start = (e: TouchEvent) => {
      if (e.touches.length !== 1) { mode = 'idle'; return }
      x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; dx = 0; armed = false; mode = 'maybe'
      // The screen's edge belongs to the phone's own Back.
      if (x0 < 24 || x0 > innerWidth - 24) mode = 'idle'
    }
    const move = (e: TouchEvent) => {
      if (mode === 'idle') return
      const mx = e.touches[0].clientX - x0, my = e.touches[0].clientY - y0
      if (mode === 'maybe') {
        if (Math.abs(my) > 8 && Math.abs(my) >= Math.abs(mx)) { mode = 'idle'; return }
        if (Math.abs(mx) < 10) return
        mode = 'swipe'; face.style.transition = 'none'; el.setAttribute('data-swiping', '')
      }
      if (e.cancelable) e.preventDefault()
      const act = mx < 0 ? acts.current.left : acts.current.right
      dx = act ? mx : rubber(mx, 20)
      el.setAttribute('data-side', mx < 0 ? 'left' : 'right')
      face.style.transform = `translateX(${dx}px)`
      const now = !!act && Math.abs(mx) > el.offsetWidth * 0.33
      if (now !== armed) { armed = now; el.toggleAttribute('data-armed', now); if (now) buzz('snap') }
    }
    const end = () => {
      if (mode !== 'swipe') { mode = 'idle'; return }
      mode = 'idle'
      const act = dx < 0 ? acts.current.left : acts.current.right
      const done = () => { el.removeAttribute('data-swiping'); el.removeAttribute('data-armed'); el.removeAttribute('data-side'); face.style.transition = ''; face.style.transform = '' }
      if (armed && act) {
        settle(Math.sign(dx) * el.offsetWidth)
        const go = () => { act.run(); window.setTimeout(done, 400) }
        if (motionReduced()) go(); else off = afterMotion(face, go, 300)
      } else { settle(0); if (motionReduced()) done(); else off = afterMotion(face, done, 300) }
      armed = false
    }
    const cancel = () => { armed = false; end() }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: false })
    el.addEventListener('touchend', end)
    el.addEventListener('touchcancel', cancel)
    return () => {
      off()
      el.removeEventListener('touchstart', start); el.removeEventListener('touchmove', move)
      el.removeEventListener('touchend', end); el.removeEventListener('touchcancel', cancel)
    }
  }, [])
  const side = (a: SwipeAction | undefined, s: 'left' | 'right') => a && (
    <span className="swipe-ground" data-for={s} data-tone={a.tone} aria-hidden="true">{a.icon}<span>{a.label}</span></span>
  )
  return (
    <Tag ref={ref as never} className="swipe-row">
      {side(left, 'left')}{side(right, 'right')}
      <div className={`swipe-face ${className ?? ''}`}>{children}</div>
    </Tag>
  )
}
