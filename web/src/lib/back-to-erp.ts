import { useLocation, useNavigate } from 'react-router-dom'
import { featurePath, firstUsable, usable, useCatalog, type ApiRole } from '@/lib/catalog'

/* Mail and Yajur Connect take the whole screen. "Back to ERP" opened the
   Communication group, which is its first screen; for a person whose first
   screen there is Mail or Connect that was the screen they were leaving, so
   the button did nothing (owner, 2026-12-21). */
const FULL_SCREEN = new Set(['inbox', 'yajur_connect'])

/** A role's landing screen: the first that opens inside the ERP, else whatever it has. */
export function landingOf(role: ApiRole | undefined) {
  for (const section of role?.sections ?? []) {
    const feature = section.features.find((f) => usable(f) && !FULL_SCREEN.has(f.slug))
    if (feature) return { section, feature }
  }
  return firstUsable(role)
}

/** Where "Back to ERP" goes from the workspace named in the address. */
export function erpPath(roles: ApiRole[], seg: string): string {
  const role = roles.find((r) => r.key === seg)
  const comms = role?.sections.find((s) => s.slug === 'communication')
  const first = comms?.features.find(usable)
  if (first && !FULL_SCREEN.has(first.slug)) return `/${seg}/communication`
  const inComms = comms?.features.find((f) => usable(f) && !FULL_SCREEN.has(f.slug))
  if (inComms) return featurePath(seg, 'communication', inComms.slug)
  for (const r of role ? [role, ...roles.filter((x) => x !== role)] : roles) {
    const hit = landingOf(r)
    if (hit && !FULL_SCREEN.has(hit.feature.slug)) return featurePath(r.key, hit.section.slug, hit.feature.slug)
  }
  return '/account'
}

export function useBackToErp(): () => void {
  const { roles } = useCatalog()
  const navigate = useNavigate()
  const seg = useLocation().pathname.split('/')[1] ?? ''
  return () => navigate(erpPath(roles, seg))
}
