import type { Env } from '../env'
import { json } from '../env'
import type { BootstrapResponse } from '@shared/api'
import type { Ctx, Router } from '../router'
import { can, identityFrom } from '../identity'
import { HttpError, forbidden } from '../http'
import { groupGate, passwordGate, subscriptionGate } from '../gates'
import { tenantSession, type TenantSession } from '../tenant'
import { sessionBody } from './session'
import { getCatalog, workingYearBody } from './misc/shell'
import { displayPreferencesBody } from './portal/life'
import { attentionBody } from './admin/loose'
import { rollupsTodayBody } from './growth/rollups'
import { omitNull } from './growth/common'
import { familyOnly } from '../services/scope_rows'

/* GET /api/v1/bootstrap: the first screen's six calls in one response
   (shared/api/bootstrap.ts). Each part is built by the helper its own
   endpoint uses, and is let through exactly the gates that endpoint is:
   the route's permission as registered in the router, the group
   permission, the password gate and the subscription and feature gates.
   A part its endpoint would refuse is null. Answered before the router
   (like GET /session) so a visitor with no session still gets
   { session: { authenticated: false } }. */

const API = '/api/v1'

export async function getBootstrap(env: Env, req: Request, router: Router, ectx?: ExecutionContext): Promise<Response> {
  const url = new URL(req.url)
  const id = await identityFrom(env, req, ectx)
  // The session part is built from the identity just resolved, not read again.
  const session = sessionBody(env, req, id)
  if (!id) {
    return json({ session: await session, catalog: null, display_preferences: null, working_year: null, attention: null, today: null } satisfies BootstrapResponse)
  }

  /* The school's database as the router opens it (tenant.ts tenantSession):
     a D1 Session with the client's bookmark, and the handle tagged with the
     school so the reference cache (refcache.ts) serves years and lists. */
  let tx: TenantSession | null = null
  const c: Ctx = {
    req, env, url, params: {}, id,
    get db() { if (!tx) { if (!id.institution) throw forbidden('no school in scope'); tx = tenantSession(env, id.institution, req) } return tx.db },
  }

  /** One part: null when GET <path> would have been refused. */
  const part = async <T>(path: string, build: (c: Ctx) => Promise<T>): Promise<T | null> => {
    const full = API + path
    try {
      const hit = router.match('GET', full)
      if (!hit) return null
      if (hit.route.perm !== 'auth' && !can(id, hit.route.perm)) return null
      groupGate(id, full)
      passwordGate(id, 'GET', full)
      await subscriptionGate(env, id, full)
      return await build(c)
    } catch (err) {
      if (err instanceof HttpError) return null
      console.error('bootstrap part failed', path, err)
      return null
    }
  }

  const [s, catalog, display, working, attention, today, first] = await Promise.all([
    session,
    part('/catalog', getCatalog),
    part('/portal/preferences/display', displayPreferencesBody),
    part('/working-year', workingYearBody),
    part('/attention', (c) => attentionBody(c, '')),
    part('/rollups/today', (c) => rollupsTodayBody(c) as unknown as Promise<BootstrapResponse['today']>),
    familyOnly(id) && id.roles.includes('parent') ? parentHome(c, router, part) : undefined,
  ])
  const body: BootstrapResponse = {
    session: s, catalog, display_preferences: display, working_year: working, attention,
    today: today ? (omitNull(today as unknown as Record<string, unknown>) as unknown as BootstrapResponse['today']) : null,
    ...(first ? { first } : {}),
  }
  const res = json(body)
  return (tx as TenantSession | null)?.finish(res) ?? res
}

/* A PARENT'S HOME, IN THE SAME ANSWER (load test, 2026-12-21).
   The home then asked for these one by one: fourteen requests, each finding
   out again who the parent is and which children are theirs. That was two
   thirds of the database's work, and the reason a rush of parents queued.
   Each part is the endpoint's own handler behind its own gates; one that
   fails is left out and the app asks for it the ordinary way. */
const HOME = ['/portal/notifications', '/portal/child-profile', '/status/feed', '/communication/circulars', '/homework',
  '/school-status', '/usage-alerts', '/platform-notices', '/me/sign-ins/today']
const CHILD_HOME = ['summary', 'attendance', 'activities', 'child-profile', 'results']

async function parentHome(c: Ctx, router: Router,
  part: <T>(path: string, build: (c: Ctx) => Promise<T>) => Promise<T | null>): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = {}
  const add = async (path: string, query = '') => {
    const body = await part(path, async () => {
      const hit = router.match('GET', API + path)!
      const url = new URL(API + path + query, c.url)
      // Own url and params, the same request, identity and database.
      const own = Object.create(c, { url: { value: url }, params: { value: hit.params } }) as Ctx
      const res = await hit.route.handler(own)
      if (!res.ok) throw new HttpError(res.status, 'left to its own request')
      return res.json()
    })
    if (body !== null) out[API + path + query] = body
    return body
  }
  await Promise.all([
    ...HOME.map((p) => add(p)),
    add('/portal/students').then((kids) => {
      const child = (kids as { items?: { student_id?: string }[] } | null)?.items?.[0]?.student_id
      return child ? Promise.all(CHILD_HOME.map((p) => add('/portal/' + p, '?student_id=' + child))) : null
    }),
  ])
  return out
}
