import type { CatalogResponse } from '@shared/api'

/* PARENT SIDE OR STAFF SIDE (owner, 2026-12-05: a staff member who is also a
   parent saw their child's things from the staff login, and staff things
   after choosing Parent). The tab picked at sign-in is stored in the
   `erp_side` cookie (worker/src/routes/login.ts); an account holding both
   the parent role and a staff role then sees only that side's workspaces,
   and the role switcher offers one row to move to the other side.
   This is what the screen shows, not a permission: the server still answers
   for every role the account holds. */
export type Side = 'parent' | 'staff'

export function readSide(): Side | null {
  const m = typeof document === 'undefined' ? null : document.cookie.match(/(?:^|;\s*)erp_side=(parent|staff)/)
  return m ? (m[1] as Side) : null
}

export function setSide(s: Side) {
  document.cookie = `erp_side=${s}; path=/; max-age=31536000; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`
}

const isStaffRole = (key: string) => key !== 'parent' && key !== 'student'

/** Which side this catalogue is shown as, and the side it can switch to;
    null for an account that holds only one side. */
export function sidesOf(c: CatalogResponse): { side: Side; other: Side } | null {
  const both = c.roles.some((r) => r.key === 'parent') && c.roles.some((r) => isStaffRole(r.key))
  if (!both) return null
  const side = readSide() ?? 'staff'
  return { side, other: side === 'parent' ? 'staff' : 'parent' }
}

export function sliceForSide(c: CatalogResponse): CatalogResponse {
  const s = sidesOf(c)
  if (!s) return c
  return { ...c, roles: c.roles.filter((r) => (s.side === 'parent' ? r.key === 'parent' : r.key !== 'parent')) }
}
