import { Navigate, useLocation, useNavigate, useParams } from 'react-router-dom'
import { useCatalog, usable } from '@/lib/catalog'
import { PageHead, PageBody, EmptyState } from '@/components/ui'
import { resolveGo } from '@shared/go-link'

/* A link that does not have to know which workspace you are in.
 *
 * Notifications carry a link, and something has to decide the first segment of
 * it — the role. Guessing it from the reader's rbac role looked right and was
 * not: a head of department holds the role key "hod" and is served the
 * institution_admin workspace, because that catalogue is the one they borrow.
 * The alert therefore pointed at /hod/approvals/approvals, a path the app
 * cannot resolve, and the person who had just been told something needed them
 * landed on "That feature is not in your workspace".
 *
 * So the sender stops guessing. /go/approvals/approvals names the section and
 * the feature, and this resolves the workspace at the moment it is opened —
 * which is the only moment anybody knows it, because it depends on who is
 * reading and on which of their roles is active.
 *
 * Falls back to searching by feature slug alone: sections get renamed, and a
 * notification stored in March should still open in September.
 */
export default function GoTo() {
  const { sectionSlug, featureSlug } = useParams()
  const catalog = useCatalog()
  const navigate = useNavigate()
  /* The query string travels with it.
   *
   * A message notification carries ?with=<sender>, which is the whole point of
   * the link — it opens that conversation rather than the address book. */
  const { search } = useLocation()

  /* Resolved in render, not in an effect: with the catalogue cached the
     reader goes straight to the screen, no spinner in between (owner,
     2026-12-12: "no loading screen, direct to the screen"). The passes and
     old names live in shared/go-link.ts, which the phone push uses too. */
  const roles = catalog.roles.map((r) => ({ key: r.key, sections: r.sections.map((s) => ({ slug: s.slug, features: s.features.filter(usable) })) }))
  const target = roles.length ? resolveGo(roles, sectionSlug, featureSlug, search) : undefined

  /* The first screen this reader can actually open, for the way back. Resolved
     the same way the resolver above works — from the catalogue rather than from
     a guess about their role. */
  const homeHref = (() => {
    for (const role of catalog.roles) {
      for (const section of role.sections) {
        const f = section.features.find(usable)
        if (f) return `/${role.key}/${section.slug}/${f.slug}`
      }
    }
    return ''
  })()

  // Nothing drawn while the catalogue loads or the move happens: a spinner here flashed on every tap.
  if (target) return <Navigate to={target} replace />
  if (!catalog.roles.length) return null

  /* A dead end has to offer a door.
   *
   * This said a screen had moved and then stopped, with no controls and no
   * links — which is worse than a 404, because a 404 at least admits it is the
   * end of the road. Somebody arriving here has just been told something needs
   * them, so the two things worth offering are the place they were going
   * (search, which knows every screen they can open) and the place they can
   * always get back to. */
  return (
    <>
      <PageHead eyebrow="Not found" title="That screen has moved" />
      <PageBody>
        <EmptyState
          title="This link points at a screen your workspace does not have"
          body="Renamed, or you no longer have access."
        />
        <p className="mt-4 text-center text-[13px] text-muted-foreground">
          {/* Named, not just linked: somebody who does not know what was meant by
              the link needs to know what they are being offered instead. */}
          Press <kbd className="rounded border px-1 font-mono text-[11px]">Ctrl K</kbd> to search
          everything you can open{homeHref ? ', or ' : '.'}
          {homeHref && (
            <button type="button" onClick={() => navigate(homeHref)} className="underline">
              go to your home screen
            </button>
          )}
          {homeHref ? '.' : ''}
        </p>
      </PageBody>
    </>
  )
}
