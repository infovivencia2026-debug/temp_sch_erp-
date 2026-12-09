import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, Images, Play } from 'lucide-react'
import { Badge, Button, Dialog, Textarea } from '@/components/ui'
import { cn } from '@/lib/utils'
import type { GalleryAlbumFile, GalleryAlbumsItem } from '@shared/api/feature_gallery_albums'

/* Pieces shared by the staff screen (comms/GalleryAlbums.tsx) and the
   family screen (portal/Albums.tsx): the album card grid, the file grid and
   the full-screen viewer with next/previous, download and -- for an admin
   reviewing files -- Approve / Refuse inside the preview. */

export const fmtDate = (iso?: string) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : ''

export function countLabel(a: Pick<GalleryAlbumsItem, 'photo_count' | 'video_count'>) {
  const parts = []
  if (a.photo_count) parts.push(`${a.photo_count} photo${a.photo_count === 1 ? '' : 's'}`)
  if (a.video_count) parts.push(`${a.video_count} video${a.video_count === 1 ? '' : 's'}`)
  return parts.join(', ') || 'Empty'
}

const STATUS: Record<string, { label: string; tone: 'neutral' | 'warning' | 'success' | 'danger' }> = {
  draft: { label: 'Draft', tone: 'neutral' }, pending: { label: 'Waiting for approval', tone: 'warning' },
  live: { label: 'Live', tone: 'success' }, rejected: { label: 'Refused', tone: 'danger' },
}
export function StatusBadge({ status }: { status: string }) {
  const s = STATUS[status] ?? STATUS.draft
  return <Badge tone={s.tone}>{s.label}</Badge>
}

/** Album cards: cover, title, count, date. */
export function AlbumCards({ items, onOpen, staff }: { items: GalleryAlbumsItem[]; onOpen: (id: string) => void; staff?: boolean }) {
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6">
      {items.map((a) => (
        <li key={a.id} className="min-w-0">
          <button type="button" onClick={() => onOpen(a.id)}
            className="group block w-full min-w-0 overflow-hidden rounded-xl border border-border bg-card text-left transition-transform hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <div className="relative aspect-square w-full bg-muted">
              {a.cover
                ? <img src={a.cover} alt="" loading="lazy" className="h-full w-full object-cover" />
                : <Images className="absolute inset-0 m-auto h-8 w-8 text-muted-foreground" aria-hidden />}
            </div>
            <div className="space-y-1 p-3">
              <p className="truncate font-medium">{a.title}</p>
              <p className="truncate text-sm text-muted-foreground">{countLabel(a)} · {fmtDate(a.published_at ?? a.created_at)}</p>
              {staff && (
                <div className="flex flex-wrap items-center gap-1">
                  <StatusBadge status={a.status} />
                  {!!a.pending_items && a.status === 'live' && <Badge tone="warning">{a.pending_items} new waiting</Badge>}
                </div>
              )}
              {staff && a.audience && <p className="truncate text-xs text-muted-foreground">{a.audience}</p>}
            </div>
          </button>
        </li>
      ))}
    </ul>
  )
}

/** The files of an album as square tiles. */
export function FileGrid({ items, onOpen, showStatus }: { items: GalleryAlbumFile[]; onOpen: (i: number) => void; showStatus?: boolean }) {
  return (
    <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 md:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-8">
      {items.map((f, i) => (
        <li key={f.id} className="min-w-0">
          <button type="button" onClick={() => onOpen(i)} aria-label={f.name || (f.media_kind === 'video' ? 'Video' : 'Photo')}
            className={cn('relative block aspect-square w-full overflow-hidden rounded-lg bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              showStatus && f.status === 'rejected' && 'opacity-50')}>
            {f.thumb || f.media_kind === 'photo'
              ? <img src={f.thumb ?? f.url} alt="" loading="lazy" className="h-full w-full object-cover" />
              : <video src={f.url} preload="metadata" muted playsInline className="h-full w-full object-cover" />}
            {f.media_kind === 'video' && <Play className="absolute inset-0 m-auto h-8 w-8 text-white drop-shadow" aria-hidden />}
            {showStatus && f.status && f.status !== 'live' && (
              <span className="absolute left-1 top-1"><StatusBadge status={f.status} /></span>
            )}
          </button>
        </li>
      ))}
    </ul>
  )
}

/** Full-screen viewer: next / previous (buttons and arrow keys), download, and optional review actions. */
export function Viewer({ items, index, onIndex, onClose, review }: {
  items: GalleryAlbumFile[]; index: number; onIndex: (i: number) => void; onClose: () => void
  review?: { decide: (f: GalleryAlbumFile, decision: 'approved' | 'rejected', note: string) => Promise<void> }
}) {
  const f = items[index]
  const [refusing, setRefusing] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const prev = () => index > 0 && onIndex(index - 1)
  const next = () => index < items.length - 1 && onIndex(index + 1)
  useEffect(() => { setRefusing(false); setNote('') }, [index])
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'ArrowLeft') prev(); if (e.key === 'ArrowRight') next() }
    window.addEventListener('keydown', k)
    return () => window.removeEventListener('keydown', k)
  })
  if (!f) return null
  const act = async (d: 'approved' | 'rejected') => {
    if (!review) return
    setBusy(true)
    try { await review.decide(f, d, note.trim()) } finally { setBusy(false) }
  }
  return (
    <Dialog onClose={onClose} size="full" title={`${index + 1} of ${items.length}`} description={f.status === 'rejected' && f.refuse_reason ? `Refused: ${f.refuse_reason}` : f.name}
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={prev} disabled={index === 0} title="Previous"><ChevronLeft className="h-5 w-5" /></Button>
          <Button variant="secondary" onClick={next} disabled={index >= items.length - 1} title="Next"><ChevronRight className="h-5 w-5" /></Button>
          <a href={`${f.url}${f.url.includes('?') ? '&' : '?'}download=1`} download
            className="inline-flex h-10 items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-muted max-sm:h-12 max-sm:text-base">
            <Download className="h-5 w-5" aria-hidden /> Download
          </a>
          {review && f.status === 'pending' && (
            <div className="ml-auto flex flex-wrap items-center gap-2">
              {refusing ? (
                <>
                  <div className="w-full min-w-0 sm:w-72"><Textarea value={note} onChange={setNote} rows={1} placeholder="Why (optional, the teacher sees it)" aria-label="Reason" /></div>
                  <Button variant="secondary" onClick={() => setRefusing(false)}>Cancel</Button>
                  <Button tone="danger" pending={busy} onClick={() => void act('rejected')}>Refuse</Button>
                </>
              ) : (
                <>
                  <Button variant="secondary" onClick={() => setRefusing(true)}>Refuse</Button>
                  <Button pending={busy} onClick={() => void act('approved')}>Approve</Button>
                </>
              )}
            </div>
          )}
          {review && f.status && f.status !== 'pending' && <span className="ml-auto"><StatusBadge status={f.status} /></span>}
        </div>
      }>
      <div className="flex min-h-[50dvh] w-full items-center justify-center bg-black/90 sm:rounded-lg">
        {f.media_kind === 'video'
          ? <video key={f.id} src={f.url} controls playsInline autoPlay className="max-h-[70dvh] w-full object-contain" />
          : <img key={f.id} src={f.url} alt={f.name ?? ''} className="max-h-[70dvh] w-full object-contain" />}
      </div>
    </Dialog>
  )
}
