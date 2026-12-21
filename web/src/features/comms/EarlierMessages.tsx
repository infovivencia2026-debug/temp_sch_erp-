import { useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'

/* Wordings used before, under a message box while it is in use (owner,
   2026-12-21): all of them when it is empty, then those holding what is typed.
   Picking one fills the box. Shown in the page, not over it, so it never covers
   the box or the keyboard's own bar on a phone. */
const SHOWN = 6

export default function EarlierMessages({ value, onPick, children }: { value: string; onPick: (v: string) => void; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const list = useQuery({ queryKey: ['connect', 'earlier'], queryFn: () => api.call('GET /comms/yajur-connect/send/earlier'), staleTime: 300_000, enabled: open })
  const term = value.trim().toLowerCase()
  const hits = (list.data?.items ?? []).filter((x) => x.toLowerCase().includes(term) && x.toLowerCase() !== term).slice(0, SHOWN)
  return (
    <div ref={box} onFocus={() => setOpen(true)} onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
      onBlur={(e) => { if (!box.current?.contains(e.relatedTarget as Node | null)) setOpen(false) }}>
      {children}
      {open && hits.length > 0 && (
        <div className="mt-1 overflow-hidden rounded-xl border bg-card shadow-sm">
          <div className="px-3 pt-2 text-[12px] font-semibold text-muted-foreground">Used before</div>
          <ul className="max-h-60 divide-y overflow-y-auto">
            {hits.map((x) => (
              <li key={x}>
                {/* Pressed before the box loses focus, so the list is still there when it lands. */}
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => { onPick(x); setOpen(false) }}
                  className="block min-h-11 w-full px-3 py-2 text-left text-[14px] hover:bg-muted"><span className="line-clamp-2 break-words">{x}</span></button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
