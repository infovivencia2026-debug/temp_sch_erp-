/* Albums (school_life.albums): the family side of Gallery albums
   (routes/comms/gallery_albums.ts). A parent sees the LIVE albums that reach
   one of their children -- the whole school, the child's class or section --
   and, inside them, only the files an admin has approved. ?student_id= narrows
   to one child. Bytes come from GET /gallery-media/{item}, which repeats the check. */
import type { Router } from '../../router'
import { isUUID, notFound, ok } from '../../http'
import { familyChildren, js } from '../teaching/common'
import { REACHES_KIDS, albumItems, albumSummaries, type AlbumRow } from '../comms/gallery_albums'

export function registerAlbums(r: Router): void {
  r.typed('GET /portal/albums', 'self.profile.read', async (c) => {
    const { studentIds } = await familyChildren(c, c.url.searchParams.get('student_id'))
    if (!studentIds.length) return { items: [] }
    const rows = (await c.db.prepare(`SELECT a.* FROM gallery_albums a WHERE a.status = 'live' AND ${REACHES_KIDS}
        AND EXISTS (SELECT 1 FROM gallery_album_items i WHERE i.album_id = a.id AND i.status = 'live')
        ORDER BY a.published_at DESC LIMIT 200`).bind(js(studentIds)).all<AlbumRow>()).results ?? []
    return { items: await albumSummaries(c, rows, false) }
  })

  r.get('/portal/albums/{id}', 'self.profile.read', async (c) => {
    if (!isUUID(c.params.id)) throw notFound()
    const { studentIds } = await familyChildren(c, c.url.searchParams.get('student_id'))
    if (!studentIds.length) throw notFound()
    const a = await c.db.prepare(`SELECT a.* FROM gallery_albums a WHERE a.id = ? AND a.status = 'live' AND ${REACHES_KIDS}`)
      .bind(c.params.id.toLowerCase(), js(studentIds)).first<AlbumRow>()
    if (!a) throw notFound()
    return ok({ album: (await albumSummaries(c, [a], false))[0], items: await albumItems(c, a.id, true) })
  })
}
