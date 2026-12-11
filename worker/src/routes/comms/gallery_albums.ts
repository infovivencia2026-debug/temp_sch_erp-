/* Gallery albums (communication.gallery_albums): a titled folder of photos and
   videos that staff send to families. Unlike Class Status it never expires.

   WHO MAY POST, AND TO WHOM
     gallery.post      a class teacher, to the sections they are class teacher
                       of (resolveScope().classTeacherOf) and nothing wider.
     gallery.post_any  anyone: the whole school, chosen classes, chosen
                       sections. Granted per person in Logins & access; an
                       institution admin always has it.

   APPROVAL. An album is filled as a draft, then sent. From an institution
   admin (or platform admin) it goes live at once; from anyone else it waits
   (pending) until an institution admin approves it or refuses it with a
   reason. Only the institution_admin ROLE decides, checked on the role like
   decideConcession (routes/daily.ts), not on a grantable key.
   Every file has its own status as well: a non-admin's files arrive pending,
   an admin's live. Families see the live files of a live album only. Files a
   teacher adds to an album that is already live wait while the album and its
   approved files stay up; the admin approves or refuses each one (or all of
   them at once) and families are told when new ones go live.

   BYTES. FILES_WRITE under gallery/<institution>/<album>/, never public: the
   media route checks the album and the viewer on every request (Range for
   video). They count toward the same media quota as Class Status
   (services/class_status.ts mediaUsed). The upload is the raw request body,
   streamed to R2, so a 100 MB video never sits in the Worker's memory.

   NOTIFICATIONS (in-app bell rows; never SMS, WhatsApp or email):
     sent for approval  -> every institution admin ("N new photos or videos
                           added to ..." for files added to a live album)
     approved / refused -> the poster
     live               -> the families of its audience, one row per child */
import type { Router, Ctx } from '../../router'
import { HttpError, badRequest, forbidden, isUUID, notFound, now, ok, readJSON, uuid } from '../../http'
import { can } from '../../identity'
import { institutionId, js, marks, resolveScope } from '../teaching/common'
import { serveRange } from '../teaching/videos'
import { publish } from '../../services/live'
import { MEDIA_QUOTA, mediaUsed } from '../../services/class_status'
import type { GalleryAlbumsItem, GalleryAlbumsList } from '@shared/api/feature_gallery_albums'

export const POST_OWN = 'gallery.post'
export const POST_ANY = 'gallery.post_any'

const TYPES: Record<string, { kind: 'photo' | 'video'; ext: string }> = {
  'image/jpeg': { kind: 'photo', ext: '.jpg' }, 'image/png': { kind: 'photo', ext: '.png' }, 'image/webp': { kind: 'photo', ext: '.webp' },
  'image/heic': { kind: 'photo', ext: '.heic' }, 'image/heif': { kind: 'photo', ext: '.heif' },
  'video/mp4': { kind: 'video', ext: '.mp4' }, 'video/webm': { kind: 'video', ext: '.webm' }, 'video/quicktime': { kind: 'video', ext: '.mov' },
}
const THUMB_TYPES: Record<string, string> = { 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/png': '.png' }
const THUMB_MAX = 256 << 10
/** A photo up to 25 MB; a video up to 100 MB (the Worker's request ceiling). */
export const PHOTO_MAX = 25 << 20
export const VIDEO_MAX = 100 << 20
const ITEMS_MAX = 300
const KINDS = ['school', 'class', 'section'] as const
type Target = { kind: (typeof KINDS)[number]; id: string }

export interface AlbumRow {
  id: string; title: string; description: string | null; posted_by: string; status: 'draft' | 'pending' | 'live' | 'rejected'
  refuse_reason: string | null; created_at: string; updated_at: string; published_at: string | null
}
interface ItemRow {
  id: string; album_id: string; media_kind: 'photo' | 'video'; status: 'pending' | 'live' | 'rejected'; refuse_reason: string | null; object_key: string; thumb_key: string | null; content_type: string
  size_bytes: number; original_name: string | null; duration_seconds: number | null; created_at: string
}

/** Decides albums and posts straight to live: the institution_admin role (or the vendor). */
export const isAdmin = (c: Ctx) => c.id.platformAdmin || c.id.roles.includes('institution_admin')
const postsAny = (c: Ctx) => isAdmin(c) || can(c.id, POST_ANY)
const mayUse = (c: Ctx) => postsAny(c) || can(c.id, POST_OWN)

async function ownSections(c: Ctx): Promise<string[]> {
  return (await resolveScope(c)).classTeacherOf
}

async function load(c: Ctx, id: string): Promise<AlbumRow> {
  if (!isUUID(id)) throw notFound()
  const a = await c.db.prepare(`SELECT * FROM gallery_albums WHERE id = ?`).bind(id.toLowerCase()).first<AlbumRow>()
  if (!a) throw notFound()
  return a
}
/** The poster's own album, or any album for an admin; else 404. */
async function ownOrAdmin(c: Ctx, id: string): Promise<AlbumRow> {
  const a = await load(c, id)
  if (a.posted_by !== c.id.userId && !isAdmin(c)) throw notFound()
  return a
}

// ---------------------------------------------------------------------------
// audiences

async function checkTargets(c: Ctx, raw: unknown): Promise<Target[]> {
  if (!Array.isArray(raw) || !raw.length) throw badRequest('choose who the album is for')
  const wide = postsAny(c)
  const mine = wide ? [] : await ownSections(c)
  const out: Target[] = []
  for (const t of raw as { kind?: string; id?: string }[]) {
    const kind = String(t?.kind ?? '') as Target['kind']
    if (!KINDS.includes(kind)) throw badRequest('a target is school, class or section')
    if (kind === 'school') {
      if (!wide) throw forbidden('you can send albums only to the sections you are class teacher of')
      if (!out.some((o) => o.kind === 'school')) out.push({ kind, id: '' })
      continue
    }
    const id = String(t.id ?? '').toLowerCase()
    if (!isUUID(id)) throw badRequest(`${kind} needs an id`)
    if (kind === 'section') {
      if (!(await c.db.prepare(`SELECT 1 AS x FROM sections WHERE id = ?`).bind(id).first())) throw badRequest('no such section')
      if (!wide && !mine.includes(id)) throw forbidden('you can send albums only to the sections you are class teacher of')
    } else {
      if (!(await c.db.prepare(`SELECT 1 AS x FROM classes WHERE id = ?`).bind(id).first())) throw badRequest('no such class')
      if (!wide) throw forbidden('you can send albums only to the sections you are class teacher of')
    }
    if (!out.some((o) => o.kind === kind && o.id === id)) out.push({ kind, id })
  }
  return out
}

/** album id -> "Whole school" / "Class 5, Class 6 A" (staff only). */
async function audienceLabels(c: Ctx, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (!ids.length) return out
  const rows = (await c.db.prepare(`SELECT t.album_id, t.kind, cl.name AS class_name, scl.name AS sclass, sec.name AS section
      FROM gallery_album_targets t
      LEFT JOIN classes cl ON t.kind = 'class' AND cl.id = t.target_id
      LEFT JOIN sections sec ON t.kind = 'section' AND sec.id = t.target_id
      LEFT JOIN classes scl ON scl.id = sec.class_id
      WHERE t.album_id IN (${marks()}) ORDER BY t.kind DESC, cl.name, scl.name, sec.name`).bind(js(ids))
    .all<{ album_id: string; kind: string; class_name: string | null; sclass: string | null; section: string | null }>()).results ?? []
  const parts = new Map<string, string[]>()
  for (const r of rows) {
    const l = r.kind === 'school' ? 'Whole school' : r.kind === 'class' ? (r.class_name ?? 'A class') : `${r.sclass ?? ''} ${r.section ?? ''}`.trim() || 'A section'
    parts.set(r.album_id, [...(parts.get(r.album_id) ?? []), l])
  }
  for (const [k, v] of parts) out.set(k, v.join(', '))
  return out
}

/** SQL (alias a) for "this album reaches one of these children" -- bind js(studentIds). */
export const REACHES_KIDS = `EXISTS (SELECT 1 FROM gallery_album_targets t JOIN enrollments e ON e.status = 'active'
    AND e.student_id IN (SELECT value FROM json_each(?))
    AND (t.kind = 'school' OR (t.kind = 'class' AND t.target_id = e.class_id) OR (t.kind = 'section' AND t.target_id = e.section_id))
   WHERE t.album_id = a.id)`

// ---------------------------------------------------------------------------
// notifications

type Recipient = [user: string, student: string | null]

/** One bell row per recipient for this album and kind: a second event updates it (unread again) rather than stacking. */
async function bell(c: Ctx, people: Recipient[], kind: string, a: AlbumRow, title: string, body: string, link: string, added = 0): Promise<void> {
  if (!people.length) return
  const inst = institutionId(c), at = now()
  const stmts: D1PreparedStatement[] = []
  for (let i = 0; i < people.length; i += 400) {
    const pairs = JSON.stringify(people.slice(i, i + 400).map(([u, s]) => [u, s, uuid()]))
    stmts.push(c.db.prepare(`UPDATE notifications SET title = CASE WHEN ? > 0 AND read_at IS NULL AND dismissed_at IS NULL AND title LIKE '% added to %'
          THEN (CAST(title AS INTEGER) + ?) || ' new photos or videos added to ' || ? ELSE ? END, body = ?, link = ?, created_at = ?, pushed_at = NULL, read_at = NULL, dismissed_at = NULL
        WHERE kind = ? AND source_kind = 'gallery_album' AND source_id = ?
          AND EXISTS (SELECT 1 FROM json_each(?) j WHERE json_extract(j.value, '$[0]') = notifications.user_id
                        AND COALESCE(json_extract(j.value, '$[1]'), '') = COALESCE(notifications.student_id, ''))`)
      .bind(added, added, a.title.slice(0, 160), title, body, link, at, kind, a.id, pairs))
    stmts.push(c.db.prepare(`INSERT OR IGNORE INTO notifications (id, institution_id, user_id, student_id, kind, title, body, link, source_kind, source_id, created_at)
        SELECT json_extract(j.value, '$[2]'), ?, json_extract(j.value, '$[0]'), json_extract(j.value, '$[1]'), ?, ?, ?, ?, 'gallery_album', ?, ? FROM json_each(?) j`)
      .bind(inst, kind, title, body, link, a.id, at, pairs))
  }
  for (let i = 0; i < stmts.length; i += 40) await c.db.batch(stmts.slice(i, i + 40))
  await publish(c.env, inst, { users: [...new Set(people.map(([u]) => u))], type: 'notification', scope: '', from: c.id.userId, keys: { kind, album: a.id } })
}

async function nameOf(c: Ctx, userId: string): Promise<string> {
  return (await c.db.prepare(`SELECT full_name FROM users WHERE id = ?`).bind(userId).first<{ full_name: string }>())?.full_name ?? 'A teacher'
}
const STAFF_LINK = (id: string) => `/go/communication/gallery_albums?album=${id}`
const FAMILY_LINK = (id: string) => `/go/school_life/albums?album=${id}`

async function notifyAdmins(c: Ctx, a: AlbumRow, added = 0): Promise<void> {
  const admins = (await c.db.prepare(`SELECT DISTINCT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.key = 'institution_admin' AND u.status = 'active' AND u.id <> ?`).bind(a.posted_by).all<{ id: string }>()).results ?? []
  const who = await nameOf(c, a.posted_by)
  const title = added ? `${added} new photo${added === 1 ? '' : 's'} or video${added === 1 ? '' : 's'} added to ${a.title}` : 'Gallery album waiting for approval'
  await bell(c, admins.map((x) => [x.id, null]), 'gallery_album_review', a, title.slice(0, 200), `${who}: ${a.title}`.slice(0, 240), STAFF_LINK(a.id), added)
}

async function notifyFamilies(c: Ctx, a: AlbumRow, title = `New album: ${a.title}`): Promise<number> {
  const rows = (await c.db.prepare(`SELECT DISTINCT g.user_id, e.student_id FROM gallery_album_targets t
      JOIN enrollments e ON e.status = 'active' AND (t.kind = 'school' OR (t.kind = 'class' AND t.target_id = e.class_id) OR (t.kind = 'section' AND t.target_id = e.section_id))
      JOIN student_guardians sg ON sg.student_id = e.student_id AND sg.portal_blocked = 0
      JOIN guardians g ON g.id = sg.guardian_id
     WHERE t.album_id = ? AND g.user_id IS NOT NULL AND g.user_id <> ?`).bind(a.id, a.posted_by).all<{ user_id: string; student_id: string }>()).results ?? []
  await bell(c, rows.map((r) => [r.user_id, r.student_id]), 'gallery_album', a, title.slice(0, 200),
    (a.description ?? '').slice(0, 240) || 'Photos and videos from school', FAMILY_LINK(a.id))
  return rows.length
}

async function goLive(c: Ctx, a: AlbumRow): Promise<AlbumRow> {
  const at = now()
  const decider = a.posted_by === c.id.userId ? null : c.id.userId
  await c.db.prepare(`UPDATE gallery_albums SET status = 'live', refuse_reason = NULL, published_at = COALESCE(published_at, ?), updated_at = ?,
      decided_by = ?, decided_at = ? WHERE id = ?`).bind(at, at, decider, decider ? at : null, a.id).run()
  await c.db.prepare(`UPDATE gallery_album_items SET status = 'live' WHERE album_id = ? AND status = 'pending'`).bind(a.id).run()
  const live = { ...a, status: 'live' as const, published_at: a.published_at ?? at }
  await notifyFamilies(c, live)
  return live
}

/** After files in a live album were decided: tell the poster, and the families when some went live. */
async function afterItems(c: Ctx, a: AlbumRow, approved: boolean, n: number, note: string): Promise<void> {
  const what = `${n} photo${n === 1 ? '' : 's'} or video${n === 1 ? '' : 's'}`
  if (a.posted_by !== c.id.userId) {
    await bell(c, [[a.posted_by, null]], 'gallery_album_decided', a, `${approved ? 'Approved' : 'Refused'}: ${what} in ${a.title}`.slice(0, 200),
      approved ? 'Families can see them now.' : note || 'Not shown to families.', STAFF_LINK(a.id))
  }
  if (approved) await notifyFamilies(c, a, `New in ${a.title}`)
}

// ---------------------------------------------------------------------------
// shaping

/** The media address of an item; `thumb` for the small picture. */
export const mediaUrl = (itemId: string, thumb = false) => `/api/v1/gallery-media/${itemId}${thumb ? '?thumb=1' : ''}`

/** Album cards. withAudience: the staff view (audience, poster, every file counted); otherwise a family's (live files only). */
export async function albumSummaries(c: Ctx, rows: AlbumRow[], withAudience: boolean): Promise<GalleryAlbumsItem[]> {
  if (!rows.length) return []
  const ids = rows.map((r) => r.id)
  const only = withAudience ? '' : ` AND status = 'live'`
  const stats = (await c.db.prepare(`SELECT album_id, SUM(media_kind = 'photo') AS photos, SUM(media_kind = 'video') AS videos, SUM(status = 'pending') AS pending,
        (SELECT i2.id FROM gallery_album_items i2 WHERE i2.album_id = i.album_id${only.replace('status', 'i2.status')} ORDER BY (i2.status <> 'live'), (i2.thumb_key IS NULL), i2.created_at LIMIT 1) AS cover
      FROM gallery_album_items i WHERE album_id IN (${marks()})${only} GROUP BY album_id`).bind(js(ids))
    .all<{ album_id: string; photos: number; videos: number; pending: number; cover: string | null }>()).results ?? []
  const by = new Map(stats.map((s) => [s.album_id, s]))
  const labels = withAudience ? await audienceLabels(c, ids) : new Map<string, string>()
  const names = new Map(((await c.db.prepare(`SELECT id, full_name FROM users WHERE id IN (${marks()})`).bind(js([...new Set(rows.map((r) => r.posted_by))]))
    .all<{ id: string; full_name: string }>()).results ?? []).map((u) => [u.id, u.full_name]))
  return rows.map((r) => {
    const s = by.get(r.id)
    return {
      id: r.id, title: r.title, description: r.description ?? undefined, status: r.status, refuse_reason: r.refuse_reason ?? undefined,
      created_at: r.created_at, published_at: r.published_at ?? undefined,
      photo_count: Number(s?.photos ?? 0), video_count: Number(s?.videos ?? 0),
      cover: s?.cover ? mediaUrl(s.cover, true) : undefined,
      pending_items: withAudience ? Number(s?.pending ?? 0) : undefined,
      poster_name: withAudience ? names.get(r.posted_by) : undefined, mine: r.posted_by === c.id.userId,
      audience: withAudience ? labels.get(r.id) ?? '' : undefined,
    }
  })
}

export async function albumItems(c: Ctx, albumId: string, liveOnly: boolean) {
  const rows = (await c.db.prepare(`SELECT * FROM gallery_album_items WHERE album_id = ?${liveOnly ? ` AND status = 'live'` : ''} ORDER BY created_at, id LIMIT ${ITEMS_MAX}`).bind(albumId).all<ItemRow>()).results ?? []
  return rows.map((x) => ({
    id: x.id, media_kind: x.media_kind, content_type: x.content_type, size_bytes: x.size_bytes, name: x.original_name ?? undefined,
    duration_seconds: x.duration_seconds ?? undefined, created_at: x.created_at,
    status: liveOnly ? undefined : x.status, refuse_reason: liveOnly ? undefined : x.refuse_reason ?? undefined,
    url: mediaUrl(x.id), thumb: x.thumb_key ? mediaUrl(x.id, true) : undefined,
  }))
}

async function removeAlbum(c: Ctx, a: AlbumRow) {
  const items = (await c.db.prepare(`SELECT object_key, thumb_key FROM gallery_album_items WHERE album_id = ?`).bind(a.id).all<{ object_key: string; thumb_key: string | null }>()).results ?? []
  const keys = items.flatMap((i) => [i.object_key, i.thumb_key]).filter((k): k is string => !!k)
  for (let i = 0; i < keys.length; i += 1000) await c.env.FILES_WRITE.delete(keys.slice(i, i + 1000))
  await c.db.batch([
    c.db.prepare(`DELETE FROM gallery_album_items WHERE album_id = ?`).bind(a.id),
    c.db.prepare(`DELETE FROM gallery_album_targets WHERE album_id = ?`).bind(a.id),
    c.db.prepare(`DELETE FROM notifications WHERE source_kind = 'gallery_album' AND source_id = ?`).bind(a.id),
    c.db.prepare(`DELETE FROM gallery_albums WHERE id = ?`).bind(a.id),
  ])
}

const cleanText = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

// ---------------------------------------------------------------------------

export function registerGalleryAlbums(r: Router): void {
  /* view=mine (default): my albums. view=pending / all: an admin's queue and the whole list. */
  r.typed('GET /gallery', 'auth', async (c): Promise<GalleryAlbumsList> => {
    if (!mayUse(c)) throw forbidden()
    const view = c.url.searchParams.get('view') ?? 'mine'
    const admin = isAdmin(c)
    if ((view === 'pending' || view === 'all') && !admin) throw forbidden('only an institution admin sees every album')
    const where = view === 'pending'
      ? `status = 'pending' OR (status = 'live' AND EXISTS (SELECT 1 FROM gallery_album_items i WHERE i.album_id = gallery_albums.id AND i.status = 'pending'))` : view === 'all' ? `status <> 'draft' OR posted_by = ?` : `posted_by = ?`
    const rows = (await c.db.prepare(`SELECT * FROM gallery_albums WHERE ${where} ORDER BY COALESCE(published_at, updated_at) DESC LIMIT 300`)
      .bind(...(view === 'pending' ? [] : [c.id.userId])).all<AlbumRow>()).results ?? []
    const pending = admin ? (await c.db.prepare(`SELECT count(*) AS n FROM gallery_albums a WHERE a.status = 'pending'
        OR (a.status = 'live' AND EXISTS (SELECT 1 FROM gallery_album_items i WHERE i.album_id = a.id AND i.status = 'pending'))`).first<{ n: number }>())?.n ?? 0 : 0
    return { items: await albumSummaries(c, rows, true), admin, post_any: postsAny(c), pending_count: pending }
  })

  /* What the composer may offer. */
  r.get('/gallery/audiences', 'auth', async (c) => {
    if (!mayUse(c)) throw forbidden()
    const wide = postsAny(c)
    const mine = wide ? [] : await ownSections(c)
    const secs = (await c.db.prepare(`SELECT sec.id, sec.name, sec.class_id, cl.name AS class_name FROM sections sec JOIN classes cl ON cl.id = sec.class_id
        JOIN academic_years ay ON ay.id = sec.academic_year_id
        WHERE ay.is_current = 1 ${wide ? '' : `AND sec.id IN (${marks()})`} ORDER BY cl.level, cl.name, sec.name`)
      .bind(...(wide ? [] : [js(mine)])).all<{ id: string; name: string; class_id: string; class_name: string }>()).results ?? []
    const classes = new Map<string, string>()
    for (const s of secs) classes.set(s.class_id, s.class_name)
    const used = await mediaUsed(c.db)
    return ok({
      wide, sections: secs.map((s) => ({ id: s.id, name: `${s.class_name} ${s.name}`, class_id: s.class_id })),
      classes: wide ? [...classes].map(([id, name]) => ({ id, name })) : [],
      needs_approval: !isAdmin(c), photo_max: PHOTO_MAX, video_max: VIDEO_MAX, used_bytes: used, quota_bytes: MEDIA_QUOTA,
    })
  })

  /* A new album, as a draft: { title, description?, targets: [{kind, id}] }. */
  r.typed('POST /gallery', 'auth', async (c) => {
    if (!mayUse(c)) throw forbidden()
    const body = await readJSON<{ title?: string; description?: string; targets?: unknown }>(c.req)
    const title = cleanText(body.title, 120)
    if (!title) throw badRequest('give the album a title')
    const targets = await checkTargets(c, body.targets)
    const id = uuid(), t = now()
    await c.db.batch([
      c.db.prepare(`INSERT INTO gallery_albums (id, institution_id, title, description, posted_by, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)`)
        .bind(id, institutionId(c), title, cleanText(body.description, 1000) || null, c.id.userId, t, t),
      ...targets.map((x) => c.db.prepare(`INSERT INTO gallery_album_targets (album_id, kind, target_id) VALUES (?, ?, ?)`).bind(id, x.kind, x.id)),
    ])
    return (await albumSummaries(c, [await load(c, id)], true))[0]
  })

  r.get('/gallery/{id}', 'auth', async (c) => {
    const a = await ownOrAdmin(c, c.params.id)
    return ok({ album: (await albumSummaries(c, [a], true))[0], items: await albumItems(c, a.id, false), can_decide: isAdmin(c) && a.status !== 'draft' })
  })

  /* One file: the raw body, Content-Type its type, X-File-Name (URI-encoded) and X-Duration (seconds, video) optional. */
  r.post('/gallery/{id}/items', 'auth', async (c) => {
    const a = await ownOrAdmin(c, c.params.id)
    if (a.posted_by !== c.id.userId && !isAdmin(c)) throw forbidden()
    const ct = (c.req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    const type = TYPES[ct]
    if (!type) throw badRequest('add JPEG, PNG, WebP or HEIC photos, or MP4, WebM or MOV videos', { code: 'bad_type' })
    const size = Number(c.req.headers.get('content-length'))
    const max = type.kind === 'video' ? VIDEO_MAX : PHOTO_MAX
    if (!(size > 0)) throw badRequest('the file is empty or its size is unknown')
    if (size > max) throw badRequest(type.kind === 'video' ? 'a video must be under 100 MB' : 'a photo must be under 25 MB', { code: 'too_large' })
    const count = (await c.db.prepare(`SELECT count(*) AS n FROM gallery_album_items WHERE album_id = ?`).bind(a.id).first<{ n: number }>())?.n ?? 0
    if (count >= ITEMS_MAX) throw badRequest(`an album holds at most ${ITEMS_MAX} files; start another album`, { code: 'album_full' })
    if ((await mediaUsed(c.db)) + size > MEDIA_QUOTA) {
      throw new HttpError(413, 'Gallery storage is full (5 GB). Remove old gallery photos or videos to add new ones.', { code: 'storage_full' })
    }
    let name = ''
    try { name = decodeURIComponent(c.req.headers.get('x-file-name') ?? '') } catch { name = '' }
    name = name.replace(/[\\/\u0000-\u001f]/g, '').slice(0, 200)
    const dur = Number(c.req.headers.get('x-duration'))
    const id = uuid(), key = `gallery/${institutionId(c)}/${a.id}/${id}${type.ext}`
    /* Small files are read whole; a large one streams (its Content-Length is known). */
    const body = size <= 8 << 20 ? await c.req.arrayBuffer() : c.req.body
    if (!body) throw badRequest('no file in the request')
    const put = await c.env.FILES_WRITE.put(key, body, { httpMetadata: { contentType: ct } })
    const stored = put?.size ?? size
    if (stored > max) { await c.env.FILES_WRITE.delete(key); throw badRequest('the file is too large', { code: 'too_large' }) }
    const itemStatus = isAdmin(c) ? 'live' : 'pending'
    const stmts = [c.db.prepare(`INSERT INTO gallery_album_items (id, album_id, media_kind, status, object_key, content_type, size_bytes, original_name, duration_seconds, uploaded_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, a.id, type.kind, itemStatus, key, ct, stored, name || null, type.kind === 'video' && dur > 0 ? dur : null, c.id.userId, now())]
    try { await c.db.batch(stmts) } catch (e) { await c.env.FILES_WRITE.delete(key).catch(() => {}); throw e }
    return ok({ id, media_kind: type.kind, status: itemStatus, album_status: a.status })
  })

  /* The small picture the browser drew for an item (~320px). */
  r.put('/gallery/{id}/items/{item}/thumb', 'auth', async (c) => {
    const a = await ownOrAdmin(c, c.params.id)
    const it = isUUID(c.params.item) ? await c.db.prepare(`SELECT * FROM gallery_album_items WHERE id = ? AND album_id = ?`).bind(c.params.item.toLowerCase(), a.id).first<ItemRow>() : null
    if (!it) throw notFound()
    const ct = (c.req.headers.get('content-type') || '').split(';')[0].trim().toLowerCase()
    if (!THUMB_TYPES[ct]) throw badRequest('the thumbnail is a JPEG, PNG or WebP picture')
    const bytes = await c.req.arrayBuffer()
    if (!bytes.byteLength || bytes.byteLength > THUMB_MAX) throw badRequest('the thumbnail must be under 256 KB')
    const key = `${it.object_key.replace(/\.[a-z0-9]+$/, '')}-thumb${THUMB_TYPES[ct]}`
    await c.env.FILES_WRITE.put(key, bytes, { httpMetadata: { contentType: ct } })
    await c.db.prepare(`UPDATE gallery_album_items SET thumb_key = ? WHERE id = ?`).bind(key, it.id).run()
    return ok({ thumb: mediaUrl(it.id, true) })
  })

  r.del('/gallery/{id}/items/{item}', 'auth', async (c) => {
    const a = await ownOrAdmin(c, c.params.id)
    const it = isUUID(c.params.item) ? await c.db.prepare(`SELECT * FROM gallery_album_items WHERE id = ? AND album_id = ?`).bind(c.params.item.toLowerCase(), a.id).first<ItemRow>() : null
    if (!it) throw notFound()
    await c.env.FILES_WRITE.delete([it.object_key, it.thumb_key].filter((k): k is string => !!k))
    await c.db.prepare(`DELETE FROM gallery_album_items WHERE id = ?`).bind(it.id).run()
    return ok({ deleted: true })
  })

  /* Send it: live at once for an admin, otherwise to the approval queue. */
  r.post('/gallery/{id}/submit', 'auth', async (c) => {
    const a = await ownOrAdmin(c, c.params.id)
    if (a.posted_by !== c.id.userId && !isAdmin(c)) throw forbidden()
    const n = (await c.db.prepare(`SELECT count(*) AS n FROM gallery_album_items WHERE album_id = ?`).bind(a.id).first<{ n: number }>())?.n ?? 0
    if (!n) throw badRequest('add at least one photo or video first', { code: 'empty' })
    if (isAdmin(c)) {
      const live = await goLive(c, a)
      return ok({ id: a.id, status: live.status })
    }
    if (a.status === 'live') {
      /* New files for a live album: the album stays up, the files wait. */
      const p = (await c.db.prepare(`SELECT count(*) AS n FROM gallery_album_items WHERE album_id = ? AND status = 'pending'`).bind(a.id).first<{ n: number }>())?.n ?? 0
      if (!p) throw badRequest('there are no new files to send', { code: 'nothing_new' })
      await notifyAdmins(c, a, p)
      return ok({ id: a.id, status: 'live', pending_items: p })
    }
    await c.db.prepare(`UPDATE gallery_albums SET status = 'pending', refuse_reason = NULL, updated_at = ? WHERE id = ?`).bind(now(), a.id).run()
    await notifyAdmins(c, { ...a, status: 'pending' })
    return ok({ id: a.id, status: 'pending' })
  })

  /* Approve or refuse a pending album: { decision: 'approved' | 'rejected', note }. Institution admin only. */
  r.post('/gallery/{id}/decide', 'auth', async (c) => {
    if (!isAdmin(c)) throw new HttpError(403, 'only an institution admin can approve or refuse an album', { code: 'admin_only' })
    const a = await load(c, c.params.id)
    const req = await readJSON<{ decision?: string; note?: string }>(c.req)
    if (req.decision !== 'approved' && req.decision !== 'rejected') throw badRequest('decision must be approved or rejected')
    const note = cleanText(req.note, 500)
    if (a.status === 'live') {
      /* Every file still waiting in a live album, at once. */
      const n = (await c.db.prepare(`SELECT count(*) AS n FROM gallery_album_items WHERE album_id = ? AND status = 'pending'`).bind(a.id).first<{ n: number }>())?.n ?? 0
      if (!n) throw new HttpError(409, 'nothing in this album is waiting for approval', { code: 'not_pending' })
      if (req.decision === 'rejected' && !note) throw badRequest('say why it was refused; the teacher is told')
      await c.db.prepare(`UPDATE gallery_album_items SET status = ?, refuse_reason = ? WHERE album_id = ? AND status = 'pending'`)
        .bind(req.decision === 'approved' ? 'live' : 'rejected', req.decision === 'approved' ? null : note, a.id).run()
      await afterItems(c, a, req.decision === 'approved', n, note)
      return ok({ id: a.id, status: 'live', decided_items: n })
    }
    if (a.status !== 'pending') throw new HttpError(409, 'this album is not waiting for approval', { code: 'not_pending' })
    if (req.decision === 'rejected') {
      if (!note) throw badRequest('say why it was refused; the teacher is told')
      await c.db.prepare(`UPDATE gallery_albums SET status = 'rejected', refuse_reason = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?`)
        .bind(note, c.id.userId, now(), now(), a.id).run()
      if (a.posted_by !== c.id.userId) await bell(c, [[a.posted_by, null]], 'gallery_album_decided', a, `Album refused: ${a.title}`.slice(0, 200), note, STAFF_LINK(a.id))
      return ok({ id: a.id, status: 'rejected' })
    }
    const live = await goLive(c, a)
    if (a.posted_by !== c.id.userId) await bell(c, [[a.posted_by, null]], 'gallery_album_decided', a, `Album approved: ${a.title}`.slice(0, 200), 'Families can see it now.', STAFF_LINK(a.id))
    return ok({ id: a.id, status: live.status })
  })

  /* One file: { decision: 'approved' | 'rejected', note? }. Institution admin only. In an album that is
     still pending, an approved file shows once the album is approved; a refused one never does. */
  r.post('/gallery/{id}/items/{item}/decide', 'auth', async (c) => {
    if (!isAdmin(c)) throw new HttpError(403, 'only an institution admin can approve or refuse a photo or video', { code: 'admin_only' })
    const a = await load(c, c.params.id)
    const it = isUUID(c.params.item) ? await c.db.prepare(`SELECT * FROM gallery_album_items WHERE id = ? AND album_id = ?`).bind(c.params.item.toLowerCase(), a.id).first<ItemRow>() : null
    if (!it) throw notFound()
    const req = await readJSON<{ decision?: string; note?: string }>(c.req)
    if (req.decision !== 'approved' && req.decision !== 'rejected') throw badRequest('decision must be approved or rejected')
    if (it.status !== 'pending') throw new HttpError(409, 'this file is not waiting for approval', { code: 'not_pending' })
    const note = cleanText(req.note, 500)
    await c.db.prepare(`UPDATE gallery_album_items SET status = ?, refuse_reason = ? WHERE id = ?`)
      .bind(req.decision === 'approved' ? 'live' : 'rejected', req.decision === 'approved' ? null : note || null, it.id).run()
    if (a.status === 'live') await afterItems(c, a, req.decision === 'approved', 1, note)
    const left = (await c.db.prepare(`SELECT count(*) AS n FROM gallery_album_items WHERE album_id = ? AND status = 'pending'`).bind(a.id).first<{ n: number }>())?.n ?? 0
    return ok({ id: it.id, status: req.decision === 'approved' ? 'live' : 'rejected', pending_left: left })
  })

  r.del('/gallery/{id}', 'auth', async (c) => {
    const a = await ownOrAdmin(c, c.params.id)
    await removeAlbum(c, a)
    return ok({ deleted: true })
  })

  /* The bytes. Staff: the poster or an admin, any status. Families: a live album that reaches one of their children. */
  r.get('/gallery-media/{item}', 'auth', async (c) => {
    if (!isUUID(c.params.item)) throw notFound()
    const it = await c.db.prepare(`SELECT i.*, i.status AS item_status, a.posted_by, a.status FROM gallery_album_items i JOIN gallery_albums a ON a.id = i.album_id WHERE i.id = ?`)
      .bind(c.params.item.toLowerCase()).first<Omit<ItemRow, 'status'> & { item_status: string; posted_by: string; status: string }>()
    if (!it) throw notFound()
    if (it.posted_by !== c.id.userId && !isAdmin(c)) {
      if (it.status !== 'live' || it.item_status !== 'live') throw notFound()
      const kids = (await resolveScope(c)).studentIds
      const hit = kids.length ? await c.db.prepare(`SELECT 1 AS x FROM gallery_albums a WHERE a.id = ? AND ${REACHES_KIDS}`).bind(it.album_id, js(kids)).first() : null
      if (!hit) throw notFound()
    }
    const thumb = c.url.searchParams.get('thumb') === '1' && it.thumb_key
    const key = thumb ? it.thumb_key! : it.object_key
    const type = thumb ? (key.endsWith('.webp') ? 'image/webp' : key.endsWith('.png') ? 'image/png' : 'image/jpeg') : it.content_type
    const res = await serveRange(c, key, type, 'private, max-age=43200, immutable')
    if (c.url.searchParams.get('download') !== '1') return res
    const out = new Response(res.body, res)
    const ext = TYPES[it.content_type]?.ext ?? ''
    const file = (it.original_name || `album-${it.id.slice(0, 8)}${ext}`).replace(/"/g, '')
    out.headers.set('content-disposition', `attachment; filename="${file.replace(/[^\x20-\x7e]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file)}`)
    return out
  })
}
