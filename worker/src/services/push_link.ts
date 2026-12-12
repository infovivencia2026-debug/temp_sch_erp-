import { CATALOG_ROLES, IMPLEMENTED_FEATURES } from '../routes/admin/static_data'
import { directRoute, normaliseLink, type GoRole } from '../../../shared/go-link'

/* THE PHONE PUSH OPENS THE SCREEN ITSELF (owner, 2026-12-12: "no loading
   screen, direct to the screen").

   The bell mapped digest links and role paths; the push sent the raw link, so
   a parent's attendance digest (/portal/attendance) opened nothing. Every push
   link is now normalised as the bell does it (shared/go-link.ts), then turned
   into the reader's own /<role>/<section>/<feature> so the app skips the /go/
   step. The roles are the catalogue walk of getCatalog (routes/misc/shell.ts)
   cut to what decides a route: the roles held and the screens granted. Plan,
   switches and blocks are not read here; a link this cannot place keeps its
   /go/ shape and the app resolves it on open. */

const OUTSIDE_ADMIN = new Set(['super_admin', 'seller_admin', 'student', 'parent'])
const FIRST = ['front_office']

/** Each user's catalogue roles, narrowed to the screens they may open. */
export async function routeRolesFor(db: D1Database, userIds: string[]): Promise<Map<string, GoRole[]>> {
  const held = new Map<string, Set<string>>()
  const perms = new Map<string, Set<string>>()
  const add = (m: Map<string, Set<string>>, u: string, k: string) => { if (!m.has(u)) m.set(u, new Set()); m.get(u)!.add(k) }
  for (let i = 0; i < userIds.length; i += 90) {
    const part = JSON.stringify(userIds.slice(i, i + 90))
    const [roles, granted] = await db.batch([
      db.prepare(`SELECT ur.user_id AS u, r.key AS k FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id IN (SELECT value FROM json_each(?))`).bind(part),
      db.prepare(`SELECT ur.user_id AS u, rp.permission_key AS k FROM user_roles ur JOIN role_permissions rp ON rp.role_id = ur.role_id WHERE ur.user_id IN (SELECT value FROM json_each(?1))
        UNION SELECT user_id, permission_key FROM user_permissions WHERE user_id IN (SELECT value FROM json_each(?1))`).bind(part),
    ])
    for (const r of roles.results as { u: string; k: string }[]) add(held, r.u, r.k)
    for (const r of granted.results as { u: string; k: string }[]) add(perms, r.u, r.k)
  }
  const out = new Map<string, GoRole[]>()
  for (const u of userIds) {
    const mine = held.get(u) ?? new Set<string>()
    const can = perms.get(u) ?? new Set<string>()
    const admin = mine.has('institution_admin')
    const rank = (k: string) => (FIRST.includes(k) ? 0 : 1)
    const list: GoRole[] = []
    for (const role of [...CATALOG_ROLES].sort((a, b) => rank(a.key) - rank(b.key))) {
      if (admin ? OUTSIDE_ADMIN.has(role.key) : !mine.has(role.key)) continue
      const sections = role.sections
        .map((s) => ({ slug: s.slug, features: s.features.filter((f) => IMPLEMENTED_FEATURES.has(f.key) && (admin || can.has(f.key))) }))
        .filter((s) => s.features.length > 0)
      if (sections.length) list.push({ key: role.key, sections })
    }
    out.set(u, list)
  }
  return out
}

/** The path a push for this notification opens. */
export function pushPath(link: string | null, noteId: string, roles: GoRole[] | undefined): string {
  const l = normaliseLink(link, noteId)
  return roles?.length ? directRoute(l, roles) : l
}
