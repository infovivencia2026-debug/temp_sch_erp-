/* Gallery albums: who may send to whom (class teacher: own sections only;
   gallery.post_any: anyone), pending until an institution admin approves,
   only the admin decides, families see only live albums and approved files
   that reach their child, per-file approval for files added to a live album,
   and the bell rows. */
import { describe, it, expect, beforeAll } from 'vitest'
import { seed, api, call, as, IDS, E } from './fixture'

const SECTION_B = '00000000-0000-4000-8000-000000000a13'
const CLASS_B = '00000000-0000-4000-8000-000000000a12'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3, 4, 5])

async function upload(who: 'teacher' | 'admin' | 'finance', album: string, type = 'image/jpeg') {
  const res = await call(`/api/v1/gallery/${album}/items`, {
    method: 'POST', cookie: await as(who), body: JPEG,
    headers: { 'content-type': type, 'content-length': String(JPEG.byteLength), 'x-file-name': encodeURIComponent('Sports day.jpg') },
  })
  return { status: res.status, body: await res.json() as any }
}
async function album(who: 'teacher' | 'admin' | 'finance', targets: { kind: string; id?: string }[], title = 'Sports day') {
  return api(who, 'POST', '/gallery', { title, targets })
}
const bell = async (user: string, kind: string) =>
  (await E.TENANT_TEST.prepare(`SELECT title, source_id FROM notifications WHERE user_id = ? AND kind = ?`).bind(user, kind).all<{ title: string; source_id: string }>()).results

beforeAll(async () => {
  await seed()
  await E.TENANT_TEST.batch([
    E.TENANT_TEST.prepare(`INSERT OR IGNORE INTO classes (id, institution_id, campus_id, name, level) SELECT ?, institution_id, campus_id, 'Class 6', 6 FROM classes WHERE id = ?`).bind(CLASS_B, IDS.klass),
    E.TENANT_TEST.prepare(`INSERT OR IGNORE INTO sections (id, institution_id, campus_id, class_id, academic_year_id, name)
        SELECT ?, institution_id, campus_id, ?, academic_year_id, 'A' FROM sections WHERE id = ?`).bind(SECTION_B, CLASS_B, IDS.section),
    // The "Prathiba" case: an office login given gallery.post_any in Logins & access.
    E.TENANT_TEST.prepare(`INSERT OR IGNORE INTO user_permissions (user_id, institution_id, permission_key, granted_by, granted_at) VALUES (?, ?, 'gallery.post_any', ?, ?)`)
      .bind(IDS.finance, IDS.school, IDS.admin, new Date().toISOString()),
  ])
})

describe('gallery albums', () => {
  let teacherAlbum = ''

  it('a class teacher sends only to the sections they are class teacher of', async () => {
    expect((await album('teacher', [{ kind: 'section', id: SECTION_B }])).status).toBe(403)
    expect((await album('teacher', [{ kind: 'school' }])).status).toBe(403)
    expect((await album('teacher', [{ kind: 'class', id: IDS.klass }])).status).toBe(403)
    const a = await album('teacher', [{ kind: 'section', id: IDS.section }])
    expect(a.status).toBe(200)
    expect(a.body.status).toBe('draft')
    teacherAlbum = a.body.id
    const aud = await api('teacher', 'GET', '/gallery/audiences')
    expect(aud.body.wide).toBe(false)
    expect(aud.body.sections.map((s: any) => s.id)).toEqual([IDS.section])
  })

  it('a parent cannot use the staff routes', async () => {
    expect((await api('parent', 'GET', '/gallery')).status).toBe(403)
    expect((await album('parent' as any, [{ kind: 'school' }])).status).toBe(403)
  })

  it("a teacher's album waits for approval; families do not see it; admins are told", async () => {
    expect((await api('teacher', 'POST', `/gallery/${teacherAlbum}/submit`)).status).toBe(400) // empty
    const up = await upload('teacher', teacherAlbum)
    expect(up.status).toBe(200)
    expect(up.body.status).toBe('pending')
    const s = await api('teacher', 'POST', `/gallery/${teacherAlbum}/submit`)
    expect(s.body.status).toBe('pending')
    expect((await bell(IDS.admin, 'gallery_album_review')).map((n) => n.source_id)).toContain(teacherAlbum)
    expect((await api('parent', 'GET', '/portal/albums')).body.items.some((x: any) => x.id === teacherAlbum)).toBe(false)
    expect((await call(`/api/v1/gallery-media/${up.body.id}`, { cookie: await as('parent') })).status).toBe(404)
    expect((await api('parent', 'GET', `/portal/albums/${teacherAlbum}`)).status).toBe(404)
  })

  it('only an institution admin approves or refuses; not the poster, not a post_any holder', async () => {
    expect((await api('teacher', 'POST', `/gallery/${teacherAlbum}/decide`, { decision: 'approved' })).status).toBe(403)
    expect((await api('finance', 'POST', `/gallery/${teacherAlbum}/decide`, { decision: 'approved' })).status).toBe(403)
    expect((await api('admin', 'POST', `/gallery/${teacherAlbum}/decide`, { decision: 'rejected' })).status).toBe(400) // needs a reason
    const queue = await api('admin', 'GET', '/gallery?view=pending')
    expect(queue.body.items.map((x: any) => x.id)).toContain(teacherAlbum)
    expect((await api('teacher', 'GET', '/gallery?view=pending')).status).toBe(403)
  })

  it('approved: live for the families of that section, the poster and the families are told', async () => {
    const d = await api('admin', 'POST', `/gallery/${teacherAlbum}/decide`, { decision: 'approved' })
    expect(d.status).toBe(200)
    expect(d.body.status).toBe('live')
    const list = await api('parent', 'GET', '/portal/albums')
    const card = list.body.items.find((x: any) => x.id === teacherAlbum)
    expect(card.photo_count).toBe(1)
    expect(card.audience).toBeUndefined()
    const detail = await api('parent', 'GET', `/portal/albums/${teacherAlbum}`)
    expect(detail.body.items.length).toBe(1)
    const media = await call(detail.body.items[0].url + '?download=1', { cookie: await as('parent') })
    expect(media.status).toBe(200)
    expect(media.headers.get('content-disposition')).toContain('attachment')
    expect((await bell(IDS.teacher, 'gallery_album_decided'))[0].title).toContain('approved')
    expect((await bell(IDS.parent, 'gallery_album')).map((n) => n.source_id)).toContain(teacherAlbum)
  })

  it('files added to a live album wait one by one; the album stays up meanwhile', async () => {
    const a = await upload('teacher', teacherAlbum)
    const b = await upload('teacher', teacherAlbum)
    const s = await api('teacher', 'POST', `/gallery/${teacherAlbum}/submit`)
    expect(s.body).toMatchObject({ status: 'live', pending_items: 2 })
    expect((await bell(IDS.admin, 'gallery_album_review')).find((n) => n.source_id === teacherAlbum)!.title).toContain('2 new')
    expect((await api('parent', 'GET', `/portal/albums/${teacherAlbum}`)).body.items.length).toBe(1)
    expect((await call(`/api/v1/gallery-media/${a.body.id}`, { cookie: await as('parent') })).status).toBe(404)
    expect((await api('teacher', 'POST', `/gallery/${teacherAlbum}/items/${a.body.id}/decide`, { decision: 'approved' })).status).toBe(403)
    expect((await api('admin', 'POST', `/gallery/${teacherAlbum}/items/${a.body.id}/decide`, { decision: 'approved' })).body.pending_left).toBe(1)
    expect((await api('admin', 'POST', `/gallery/${teacherAlbum}/items/${b.body.id}/decide`, { decision: 'rejected', note: 'Blurred' })).body.status).toBe('rejected')
    const seen = (await api('parent', 'GET', `/portal/albums/${teacherAlbum}`)).body.items.map((x: any) => x.id)
    expect(seen).toContain(a.body.id)
    expect(seen).not.toContain(b.body.id)
    const mine = await api('teacher', 'GET', `/gallery/${teacherAlbum}`)
    expect(mine.body.items.find((x: any) => x.id === b.body.id).refuse_reason).toBe('Blurred')
  })

  it('gallery.post_any sends to chosen classes; another class\'s parent does not see it', async () => {
    const a = await album('finance', [{ kind: 'class', id: CLASS_B }, { kind: 'section', id: SECTION_B }], 'Class 6 trip')
    expect(a.status).toBe(200)
    await upload('finance', a.body.id)
    expect((await api('finance', 'POST', `/gallery/${a.body.id}/submit`)).body.status).toBe('pending')
    await api('admin', 'POST', `/gallery/${a.body.id}/decide`, { decision: 'approved' })
    expect((await api('parent', 'GET', '/portal/albums')).body.items.some((x: any) => x.id === a.body.id)).toBe(false)
    expect((await api('parent', 'GET', `/portal/albums/${a.body.id}`)).status).toBe(404)
  })

  it("an admin's own album to the whole school goes live at once; refusing needs a pending album", async () => {
    const a = await album('admin', [{ kind: 'school' }], 'Annual day')
    const up = await upload('admin', a.body.id)
    expect(up.body.status).toBe('live')
    expect((await api('admin', 'POST', `/gallery/${a.body.id}/submit`)).body.status).toBe('live')
    expect((await api('otherParent', 'GET', '/portal/albums')).body.items.some((x: any) => x.id === a.body.id)).toBe(true)
    expect((await api('admin', 'POST', `/gallery/${a.body.id}/decide`, { decision: 'rejected', note: 'x' })).status).toBe(409)
  })

  it('a refused album stays hidden and the poster is told why; the poster deletes it with its files', async () => {
    const a = await album('teacher', [{ kind: 'section', id: IDS.section }], 'Rejected one')
    const up = await upload('teacher', a.body.id)
    await api('teacher', 'POST', `/gallery/${a.body.id}/submit`)
    expect((await api('admin', 'POST', `/gallery/${a.body.id}/decide`, { decision: 'rejected', note: 'Wrong class' })).body.status).toBe('rejected')
    const mine = (await api('teacher', 'GET', '/gallery')).body.items.find((x: any) => x.id === a.body.id)
    expect(mine).toMatchObject({ status: 'rejected', refuse_reason: 'Wrong class' })
    expect((await api('parent', 'GET', '/portal/albums')).body.items.some((x: any) => x.id === a.body.id)).toBe(false)
    const key = (await E.TENANT_TEST.prepare(`SELECT object_key FROM gallery_album_items WHERE id = ?`).bind(up.body.id).first<{ object_key: string }>())!.object_key
    expect((await api('otherParent', 'DELETE', `/gallery/${a.body.id}`)).status).toBe(404)
    expect((await api('teacher', 'DELETE', `/gallery/${a.body.id}`)).status).toBe(200)
    expect(await E.FILES_WRITE.head(key)).toBeNull()
  })
})
