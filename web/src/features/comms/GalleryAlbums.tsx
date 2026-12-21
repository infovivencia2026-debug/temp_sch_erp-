import { useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Upload } from 'lucide-react'
import { api } from '@/lib/api'
import type { GalleryAlbumDetail, GalleryAlbumFile, GalleryAudiences } from '@shared/api/feature_gallery_albums'
import {
  PageHead, PageBody, EmptyState, ErrorState, Loading, Button, ConfirmButton, Dialog, Field, Input, Textarea, Checkbox,
  TAB_BAR, tabClass,
} from '@/components/ui'
import { makeThumb } from './status/status-api'
import { AlbumCards, FileGrid, StatusBadge, Viewer, countLabel, fmtDate } from './gallery-albums/AlbumParts'

/* Gallery albums (faculty / institution_admin .communication.gallery_albums).

   Staff make an album (title, optional description, who it is for), add many
   photos and videos at once with progress, then send it. A class teacher
   sends only to the sections they are class teacher of; a person with
   gallery.post_any (granted in Logins & access) or an institution admin
   chooses the whole school, classes or sections. An admin's album goes live
   at once; anyone else's waits in the admin's "Waiting for approval" tab.
   Files added to a live album wait one by one: the admin opens each,
   approves or refuses it (or all at once), and the album stays up meanwhile.
   Routes: worker/src/routes/comms/gallery_albums.ts. */

type View = 'mine' | 'pending' | 'all'
const KEY = 'communication.gallery_albums'

export default function GalleryAlbums() {
  const [params, setParams] = useSearchParams()
  const open = params.get('album')
  const setOpen = (id: string | null) => {
    const p = new URLSearchParams(params)
    if (id) p.set('album', id); else p.delete('album')
    setParams(p)
  }
  const [view, setView] = useState<View>('mine')
  const [creating, setCreating] = useState(false)
  const q = useQuery({ queryKey: [KEY, view], queryFn: () => api.call('GET /gallery', { query: { view } }) })
  if (open) return <AlbumScreen id={open} onBack={() => setOpen(null)} />
  const admin = q.data?.admin ?? false
  const tabs: [View, string][] = admin ? [['mine', 'My albums'], ['pending', `Waiting for approval${q.data?.pending_count ? ` (${q.data.pending_count})` : ''}`], ['all', 'All albums']] : []
  return (
    <>
      <PageHead eyebrow="Communication" title="Gallery albums"
        actions={<Button onClick={() => setCreating(true)}><Plus className="h-5 w-5" aria-hidden /> New album</Button>} />
      <PageBody>
        <div className="space-y-4">
          {tabs.length > 0 && (
            <div role="tablist" className={TAB_BAR}>
              {tabs.map(([k, l]) => (
                <button key={k} type="button" role="tab" aria-selected={view === k} className={tabClass(view === k)} onClick={() => setView(k)}>{l}</button>
              ))}
            </div>
          )}
          {q.isError ? <ErrorState error={q.error} />
            : !q.data ? <Loading />
            : q.data.items.length === 0
              ? <EmptyState title={view === 'pending' ? 'Nothing is waiting for approval' : 'No albums yet'}
                  body={view === 'mine' ? 'Press New album, give it a title, choose who it is for and add photos and videos.' : undefined} />
              : <AlbumCards items={q.data.items} onOpen={setOpen} staff />}
        </div>
      </PageBody>
      {creating && <NewAlbum onClose={() => setCreating(false)} onMade={(id) => { setCreating(false); setOpen(id) }} />}
    </>
  )
}

// ---------------------------------------------------------------------------

function NewAlbum({ onClose, onMade }: { onClose: () => void; onMade: (id: string) => void }) {
  const qc = useQueryClient()
  const aud = useQuery({ queryKey: [KEY, 'audiences'], queryFn: () => api.get<GalleryAudiences>('/api/v1/gallery/audiences') })
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const [school, setSchool] = useState(false)
  const [classes, setClasses] = useState<string[]>([])
  const [sections, setSections] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id])
  const a = aud.data
  const save = async () => {
    setErr('')
    const targets = school ? [{ kind: 'school' as const }]
      : [...classes.map((id) => ({ kind: 'class' as const, id })), ...sections.filter((s) => !classes.includes(a?.sections.find((x) => x.id === s)?.class_id ?? '')).map((id) => ({ kind: 'section' as const, id }))]
    if (!title.trim()) return setErr('Give the album a title.')
    if (!targets.length) return setErr('Choose who the album is for.')
    setBusy(true)
    try {
      const made = await api.call('POST /gallery', { body: { title: title.trim(), description: desc.trim() || undefined, targets } })
      await qc.invalidateQueries({ queryKey: [KEY] })
      onMade(made.id)
    } catch (e) { setErr(e instanceof Error ? e.message : 'Could not make the album.') } finally { setBusy(false) }
  }
  return (
    <Dialog onClose={onClose} title="New album" size="lg"
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button pending={busy} onClick={() => void save()}>Next: add photos and videos</Button></>}>
      {aud.isError ? <ErrorState error={aud.error} /> : !a ? <Loading /> : (
        <div className="space-y-4">
          <Field label="Title" required><Input value={title} onChange={setTitle} placeholder="Sports day 2026" /></Field>
          <Field label="Description"><Textarea value={desc} onChange={setDesc} rows={2} /></Field>
          <fieldset className="min-w-0 space-y-2">
            <legend className="mb-1 font-medium">Who it is for</legend>
            {a.wide && <Checkbox checked={school} onChange={setSchool} label="Whole school" />}
            {!school && a.wide && a.classes.length > 0 && (
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">Classes</p>
                <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
                  {a.classes.map((c) => <Checkbox key={c.id} checked={classes.includes(c.id)} onChange={() => toggle(classes, setClasses, c.id)} label={c.name} />)}
                </div>
              </div>
            )}
            {!school && (
              <div className="space-y-1">
                <p className="text-sm text-muted-foreground">{a.wide ? 'Sections' : 'Your class sections'}</p>
                {a.sections.length === 0 ? <p className="text-sm">You are not class teacher of any section, so you cannot send an album.</p> : (
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
                    {a.sections.filter((s) => !classes.includes(s.class_id)).map((s) => (
                      <Checkbox key={s.id} checked={sections.includes(s.id)} onChange={() => toggle(sections, setSections, s.id)} label={s.name} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </fieldset>
          {a.needs_approval && <p className="text-sm text-muted-foreground">An institution admin approves the album before families see it.</p>}
          {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
        </div>
      )}
    </Dialog>
  )
}

// ---------------------------------------------------------------------------

type Progress = { name: string; pct: number; error?: string }

/** One file as the raw body, with upload progress; then its browser-drawn thumbnail. */
function uploadFile(albumId: string, f: File, onPct: (p: number) => void): Promise<{ id: string }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest()
    x.open('POST', `/api/v1/gallery/${albumId}/items`)
    x.setRequestHeader('Content-Type', f.type || 'application/octet-stream')
    x.setRequestHeader('X-File-Name', encodeURIComponent(f.name))
    x.setRequestHeader('Accept', 'application/json')
    x.upload.onprogress = (e) => { if (e.lengthComputable) onPct(Math.round((e.loaded / e.total) * 100)) }
    x.onload = () => {
      let body: { id?: string; error?: string; message?: string } = {}
      try { body = JSON.parse(x.responseText) } catch { /* not JSON */ }
      if (x.status >= 200 && x.status < 300 && body.id) resolve({ id: body.id })
      else reject(new Error(body.message || body.error || 'That photo did not upload. Check the internet and try again.'))
    }
    x.onerror = () => reject(new Error('No connection'))
    x.send(f)
  })
}

function AlbumScreen({ id, onBack }: { id: string; onBack: () => void }) {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: [KEY, 'album', id], queryFn: () => api.get<GalleryAlbumDetail>(`/api/v1/gallery/${id}`) })
  const list = useQuery({ queryKey: [KEY, 'mine'], queryFn: () => api.call('GET /gallery', { query: { view: 'mine' } }) })
  const [at, setAt] = useState<number | null>(null)
  const [reviewOnly, setReviewOnly] = useState(false)
  const [progress, setProgress] = useState<Progress[]>([])
  const [busy, setBusy] = useState(false)
  const [refusing, setRefusing] = useState(false)
  const [note, setNote] = useState('')
  const [msg, setMsg] = useState('')
  const input = useRef<HTMLInputElement>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: [KEY] })
  const admin = list.data?.admin ?? false

  const addFiles = async (files: FileList | null) => {
    if (!files?.length) return
    const all = [...files]
    setProgress(all.map((f) => ({ name: f.name, pct: 0 })))
    for (let i = 0; i < all.length; i++) {
      const set = (p: Partial<Progress>) => setProgress((cur) => cur.map((x, j) => (j === i ? { ...x, ...p } : x)))
      try {
        const made = await uploadFile(id, all[i], (pct) => set({ pct }))
        const thumb = await makeThumb(all[i]).catch(() => null)
        if (thumb) await fetch(`/api/v1/gallery/${id}/items/${made.id}/thumb`, { method: 'PUT', body: thumb, headers: { 'Content-Type': thumb.type || 'image/jpeg' }, credentials: 'same-origin' }).catch(() => {})
        set({ pct: 100 })
      } catch (e) { set({ error: e instanceof Error ? e.message : 'Upload failed' }) }
    }
    await refresh()
  }
  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true); setMsg('')
    try { await fn(); if (done) setMsg(done); await refresh() } catch (e) { setMsg(e instanceof Error ? e.message : 'Something went wrong') } finally { setBusy(false) }
  }

  if (q.isError) return <><PageHead eyebrow="Gallery albums" onEyebrow={onBack} title="Album" /><PageBody><ErrorState error={q.error} /></PageBody></>
  if (!q.data) return <><PageHead eyebrow="Gallery albums" onEyebrow={onBack} title="Album" /><PageBody><Loading /></PageBody></>
  const { album: a, items, can_decide } = q.data
  const pendingFiles = items.filter((f) => f.status === 'pending')
  const shown = reviewOnly ? pendingFiles : items
  const canAdd = a.mine || admin
  const canSend = a.mine && items.length > 0 && (a.status === 'draft' || a.status === 'rejected' || (a.status === 'live' && pendingFiles.length > 0 && !admin))
  const uploading = progress.some((p) => p.pct < 100 && !p.error)
  const reviewing = can_decide && (a.status === 'pending' || pendingFiles.length > 0)

  const decideFile = async (f: GalleryAlbumFile, decision: 'approved' | 'rejected', why: string) => {
    await api.post(`/api/v1/gallery/${id}/items/${f.id}/decide`, { decision, note: why || undefined })
    await refresh()
    const rest = shown.filter((x) => x.id !== f.id && x.status === 'pending')
    if (!rest.length) setAt(null)
    else if (reviewOnly) setAt((i) => Math.min(i ?? 0, rest.length - 1))
    else setAt((i) => (i ?? 0) < shown.length - 1 ? (i ?? 0) + 1 : i)
  }

  return (
    <>
      <PageHead eyebrow="Gallery albums" onEyebrow={onBack} title={a.title} titleAfter={<StatusBadge status={a.status} />}
        actions={canAdd ? <Button variant="secondary" disabled={uploading} onClick={() => input.current?.click()}><Upload className="h-5 w-5" aria-hidden /> Add photos and videos</Button> : undefined} />
      <PageBody>
        <div className="space-y-4">
          <input ref={input} type="file" multiple accept="image/jpeg,image/png,image/webp,image/heic,image/heif,video/mp4,video/webm,video/quicktime" className="hidden"
            onChange={(e) => { void addFiles(e.target.files); e.target.value = '' }} />
          <div className="min-w-0 space-y-1">
            <p className="text-sm text-muted-foreground">{countLabel(a)} · {a.audience} · {fmtDate(a.published_at ?? a.created_at)}{a.poster_name && !a.mine ? ` · ${a.poster_name}` : ''}</p>
            {a.description && <p className="whitespace-pre-line break-words">{a.description}</p>}
            {a.status === 'rejected' && a.refuse_reason && <p className="text-sm text-destructive">Refused: {a.refuse_reason}. Add files and send it again, or delete it.</p>}
            {a.status === 'draft' && <p className="text-sm">Add photos and videos, then press {admin ? 'Publish' : 'Send for approval'}.</p>}
            {a.mine && !admin && a.status === 'live' && pendingFiles.length > 0 && <p className="text-sm">New files wait for approval; the album stays visible with its approved files.</p>}
          </div>

          {progress.length > 0 && (
            <ul className="space-y-1" aria-label="Uploads">
              {progress.map((p, i) => (
                <li key={i} className="min-w-0">
                  <div className="flex items-center justify-between gap-2 text-sm"><span className="truncate">{p.name}</span><span className={p.error ? 'text-destructive' : 'text-muted-foreground'}>{p.error ?? `${p.pct}%`}</span></div>
                  <div className="h-1.5 w-full overflow-hidden rounded bg-muted"><div className="h-full bg-primary transition-[width]" style={{ width: `${p.error ? 0 : p.pct}%` }} /></div>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {canSend && <Button pending={busy} disabled={uploading} onClick={() => void run(() => api.post(`/api/v1/gallery/${id}/submit`), 'Sent for approval.')}>Send for approval</Button>}
            {admin && a.mine && a.status === 'draft' && items.length > 0 && <Button pending={busy} disabled={uploading} onClick={() => void run(() => api.post(`/api/v1/gallery/${id}/submit`), 'Published. Families are told.')}>Publish</Button>}
            {reviewing && !refusing && (
              <>
                {pendingFiles.length > 0 && <Button variant="secondary" onClick={() => { setReviewOnly(true); setAt(0) }}>Review {pendingFiles.length} waiting</Button>}
                <Button pending={busy} onClick={() => void run(() => api.post(`/api/v1/gallery/${id}/decide`, { decision: 'approved' }), 'Approved. Families are told.')}>{a.status === 'live' ? 'Approve all waiting' : 'Approve album'}</Button>
                <Button variant="secondary" onClick={() => setRefusing(true)}>{a.status === 'live' ? 'Refuse all waiting' : 'Refuse album'}</Button>
              </>
            )}
            {(a.mine || admin) && (
              <ConfirmButton variant="ghost" tone="danger" confirmLabel="Delete album" question="Delete this album and all its photos and videos?"
                onConfirm={() => void run(async () => { await api.del(`/api/v1/gallery/${id}`); onBack() })}>Delete album</ConfirmButton>
            )}
          </div>
          {refusing && (
            <div className="space-y-2 rounded-lg border border-border p-3">
              <Field label="Why is it refused?" required hint="The teacher sees this."><Textarea value={note} onChange={setNote} rows={2} /></Field>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setRefusing(false)}>Cancel</Button>
                <Button tone="danger" pending={busy} disabled={!note.trim()} onClick={() => void run(async () => { await api.post(`/api/v1/gallery/${id}/decide`, { decision: 'rejected', note: note.trim() }); setRefusing(false); setNote('') }, 'Refused. The teacher is told.')}>Refuse</Button>
              </div>
            </div>
          )}
          {msg && <p role="status" className="text-sm">{msg}</p>}

          {items.length === 0 ? <EmptyState title="No photos or videos yet" body={canAdd ? 'Press Add photos and videos. You can choose many at once.' : undefined} />
            : <FileGrid items={items} showStatus onOpen={(i) => { setReviewOnly(false); setAt(i) }} />}
          {at !== null && shown[at] && (
            <Viewer items={shown} index={at} onIndex={setAt} onClose={() => { setAt(null); setReviewOnly(false) }}
              review={can_decide ? { decide: decideFile } : undefined} />
          )}
        </div>
      </PageBody>
    </>
  )
}
