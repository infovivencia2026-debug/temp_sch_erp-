import type { Env } from '../env'
import { openSecretEnv } from './messaging'

/* Yajur Connect photos, videos and files (owner, 2026-12-14: "fix the media").
   WhatsApp keeps a media id for about 30 days; after that the chat showed a
   broken picture or "0 B". Each file is copied into our own bucket while Meta
   still serves it, and the message then points at that copy ("r2:<key>").
   A file Meta no longer has is marked "gone:<id>" so it is not asked for again. */

export async function waAuth(env: Env, db: D1Database): Promise<{ token: string; v: string } | null> {
  const row = await db.prepare(`SELECT config, credentials FROM integrations WHERE kind = 'messaging' AND provider = 'whatsapp' AND institution_id IS NOT NULL`)
    .first<{ config: string | null; credentials: ArrayBuffer | null }>()
  const token = row ? await openSecretEnv(env, row.credentials) : ''
  if (!token) return null
  let v = 'v21.0'
  try { v = String((JSON.parse(row?.config ?? '{}') as { api_version?: string }).api_version || v) } catch { /* default */ }
  return { token, v }
}

export type MetaFile = { ok: true; bytes: ArrayBuffer; mime: string | null } | { ok: false; gone: boolean }

/** Download one media id from WhatsApp. gone = Meta no longer has it. */
export async function metaFile(auth: { token: string; v: string }, mediaId: string): Promise<MetaFile> {
  try {
    const h = { authorization: 'Bearer ' + auth.token }
    const meta = await fetch(`https://graph.facebook.com/${auth.v}/${encodeURIComponent(mediaId)}`, { headers: h, signal: AbortSignal.timeout(10_000) })
    if (!meta.ok) {
      // Only "no such object" (code 100) means gone; a token or rate error is tried again later.
      const e = await meta.json().catch(() => null) as { error?: { code?: number } } | null
      return { ok: false, gone: meta.status === 404 || e?.error?.code === 100 }
    }
    const info = await meta.json() as { url?: string; mime_type?: string }
    if (!info.url) return { ok: false, gone: true }
    const file = await fetch(info.url, { headers: h, signal: AbortSignal.timeout(30_000) })
    if (!file.ok) return { ok: false, gone: file.status === 404 }
    return { ok: true, bytes: await file.arrayBuffer(), mime: info.mime_type ?? null }
  } catch {
    return { ok: false, gone: false }
  }
}

/** A saved picture, or its small copy when one was made: 'thumb' for a list, 'view' for reading on screen. */
export async function savedPicture(env: Env, key: string, size: string | null): Promise<R2ObjectBody | null> {
  if (size === 'thumb' || size === 'view') {
    const small = await env.FILES_WRITE.get(`${key}.${size}.jpg`)
    if (small) return small
  }
  return env.FILES_WRITE.get(key)
}

export const mediaKey = (inst: string, msgId: string) => `wa-media/${inst}/${msgId}`

/** Save one message's file into the bucket and point the message at it. */
export async function keepFile(env: Env, db: D1Database, inst: string, msgId: string, bytes: ArrayBuffer, mime: string | null): Promise<void> {
  const key = mediaKey(inst, msgId)
  await env.FILES_WRITE.put(key, bytes, { httpMetadata: { contentType: mime || 'application/octet-stream' } })
  await db.prepare(`UPDATE wa_messages SET media_id = ?, media_mime = coalesce(?, media_mime) WHERE id = ?`).bind('r2:' + key, mime, msgId).run()
}

/** Messages whose file is still only at WhatsApp (a bare media id). */
export const PENDING_MEDIA = `media_id IS NOT NULL AND media_id NOT LIKE 'url:%' AND media_id NOT LIKE 'r2:%' AND media_id NOT LIKE 'gone:%'`

/** Cron: copy a few pending files per run, newest first. */
export async function keepConnectMedia(env: Env, db: D1Database, inst: string, limit = 8): Promise<{ kept: number; gone: number }> {
  const rows = (await db.prepare(`SELECT id, media_id, media_mime FROM wa_messages WHERE ${PENDING_MEDIA} ORDER BY at DESC LIMIT ?`).bind(limit)
    .all<{ id: string; media_id: string; media_mime: string | null }>()).results
  if (!rows.length) return { kept: 0, gone: 0 }
  const auth = await waAuth(env, db)
  if (!auth) return { kept: 0, gone: 0 }
  let kept = 0, gone = 0
  for (const r of rows) {
    const f = await metaFile(auth, r.media_id)
    if (f.ok) { await keepFile(env, db, inst, r.id, f.bytes, f.mime ?? r.media_mime); kept++ }
    else if (f.gone) { await db.prepare(`UPDATE wa_messages SET media_id = ? WHERE id = ?`).bind('gone:' + r.media_id, r.id).run(); gone++ }
  }
  return { kept, gone }
}
