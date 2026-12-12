import { useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'

/* THE ITEM A NOTIFICATION IS ABOUT (owner, 2026-12-12).

   A tap on "Late fee added" or "A parent concern for you" opened the whole
   list and left the reader to find the one row. The link now carries the
   item's id (?invoice=, ?id=, ...); a screen passes that param's name and
   whether its list has loaded, marks each row with data-focus-id, and the row
   is scrolled into view. The returned id lets the row draw its ring. */
export function useFocusItem(param: string, ready: boolean): string {
  const [params] = useSearchParams()
  const id = params.get(param) ?? ''
  useEffect(() => {
    if (!id || !ready) return
    const el = document.querySelector(`[data-focus-id="${CSS.escape(id)}"]`)
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [id, ready])
  return id
}

/** The ring a focused row wears. */
export const FOCUS_RING = 'ring-2 ring-primary'
