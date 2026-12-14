import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/* A page's own buttons (Export, New, the send steps) drawn on the same line
   as the page title, as the original Connect app has them. The title row
   wraps, so on a phone they fall below the title. Without a title row the
   buttons stay where the page put them. */
export const TitleSlot = createContext<HTMLElement | null>(null)

export function TitleActions({ className, children }: { className?: string; children: ReactNode }) {
  const slot = useContext(TitleSlot)
  const box = <div className={className}>{children}</div>
  return slot ? createPortal(box, slot) : box
}
