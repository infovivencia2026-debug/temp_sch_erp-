import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown } from 'lucide-react'
import { Button } from '@/components/ui'
import { useAnchoredPosition } from '@/components/anchored'

/* THE SIDE BUTTONS OF A PAGE, UNDER ONE "MORE" (owner, 2026-12-21, Hick's
   Law). Hand it the same Export, Import and Print buttons the header had:
   they are drawn as rows and keep everything they do.

   The rows stay mounted while the list is shut, because Import holds its own
   dialog and Export its own list of formats: unmounting the button would shut
   the window it had just opened. */
export function MoreActions({ children, label = 'More' }: { children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLDivElement | null>(null)
  const panel = useRef<HTMLDivElement | null>(null)
  const place = useAnchoredPosition(open, trigger, panel, { align: 'end', width: 220 })

  useEffect(() => {
    if (!open) return
    panel.current?.querySelector<HTMLElement>('button:not(:disabled), a')?.focus({ preventScroll: true })
    const onDoc = (e: PointerEvent) => {
      const t = e.target as Element
      if (trigger.current?.contains(t) || panel.current?.contains(t)) return
      // The list of formats that Export opens belongs to this one.
      if (t.closest?.('[data-anchored-panel]')) return
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || panel.current?.querySelector('[aria-expanded="true"]')) return
      setOpen(false)
      trigger.current?.querySelector<HTMLButtonElement>('button')?.focus()
    }
    document.addEventListener('pointerdown', onDoc)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  /* A choice shuts the list; a row that opens a list of its own does not. */
  const chosen = (e: ReactMouseEvent) => {
    const hit = (e.target as Element).closest('button, a')
    if (hit && !hit.hasAttribute('aria-haspopup')) setOpen(false)
  }

  return (
    <>
      <div ref={trigger} data-more-trigger="" className="inline-block">
        <Button variant="secondary" ariaExpanded={open} onClick={() => setOpen((o) => !o)}>
          {label}
          <ChevronDown className="h-3.5 w-3.5 opacity-70" aria-hidden="true" />
        </Button>
      </div>
      {createPortal(
        <div
          ref={panel}
          role="group"
          aria-label={label}
          data-more-panel=""
          onClick={chosen}
          style={open ? place : { display: 'none' }}
          className="no-print z-[190] flex flex-col overflow-x-hidden rounded-lg border bg-card p-1 shadow-pop"
        >
          {children}
        </div>,
        document.body,
      )}
    </>
  )
}
