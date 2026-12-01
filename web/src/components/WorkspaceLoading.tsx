import { readSchoolMark } from '@/lib/brand'
import './workspace-loading.css'
import { useRootFlag } from '@/lib/root-flag'
import { SkeletonPage } from '@/components/Skeleton'

/* The workspace opening (workspace-loading.css says why and how).

   Rendered by SessionProvider for the one request that decides who this is,
   and for 400ms after it answers so the app fades in under it rather than
   snapping.

   WHITE LABEL. It wears the school, not the product: the school's logo and
   name as the last session on this device left them (lib/brand.ts
   readSchoolMark). A device that has never signed in shows no name at all,
   only the light, rather than the product's name to a school's families. */
/* When the last opening was on screen. A second one within a few seconds is
   the same wait continuing (session, then catalogue), so it must not replay
   its entrance. */
let lastShownAt = 0

/* A QUIET OPENING AFTER A SILENT UPDATE (owner, 2026-12-01: an update should
   look like an ordinary screen change, no logo). main.tsx stamps
   sessionStorage 'erp.upd.quiet' just before the update reload; for a few
   seconds after it, the opening is the page's own loading shape instead of
   the school's logo. Opening the app normally still shows the logo. */
function quietUpdate(): boolean {
  try {
    const t = Number(sessionStorage.getItem('erp.upd.quiet') ?? 0)
    return t > 0 && Date.now() - t < 20_000
  } catch { return false }
}

export function WorkspaceLoading({
  leaving = false,
  label = 'Opening your workspace',
}: {
  leaving?: boolean
  /** The line under the rule: what is being waited for. */
  label?: string
}) {
  const quiet = quietUpdate()
  const mark = readSchoolMark()
  // Hides the page under the opening (see workspace-loading.css).
  useRootFlag('data-ws-opening', !leaving && !quiet)
  if (quiet) return leaving ? null : <SkeletonPage />
  const continued = typeof performance !== 'undefined' && performance.now() - lastShownAt < 4000 && lastShownAt > 0
  if (typeof performance !== 'undefined') lastShownAt = performance.now()
  /* White unless this person has chosen a theme that is dark. A first visit,
     or someone who never picked, gets white whatever their machine prefers. */
  let dark = false
  try {
    const raw = localStorage.getItem('erp.theme')
    const t = raw ? JSON.parse(raw) : null
    dark = t === 'dark' || (t === 'system' && typeof matchMedia !== 'undefined' && matchMedia('(prefers-color-scheme: dark)').matches)
  } catch { /* private mode: white */ }
  const initials = mark?.name
    .split(/\s+/).filter((w) => /^[A-Za-z0-9]/.test(w)).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('')
  return (
    <div
      className="ws-opening"
      data-leaving={leaving ? '' : undefined}
      data-dark={dark ? '' : undefined}
      data-continued={continued ? '' : undefined}
      role="status"
      aria-live="polite"
      aria-label={leaving ? undefined : label}
    >
      <span className="ws-glow" aria-hidden="true" />
      <div className="ws-mark">
        {mark && (
          <div className="ws-logo" aria-hidden="true">
            {mark.logo ? <img src={mark.logo} alt="" /> : <span>{initials}</span>}
          </div>
        )}
        {mark && <p className="ws-word">{mark.name}</p>}
        <div className="ws-rule" aria-hidden="true" />
        <p className="ws-sub">{label}</p>
      </div>
    </div>
  )
}
