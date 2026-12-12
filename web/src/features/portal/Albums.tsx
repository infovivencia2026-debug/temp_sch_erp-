import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'
import type { AlbumsDetail } from '@shared/api/feature_albums'
import { PageHead, PageBody, EmptyState, ErrorState, Loading } from '@/components/ui'
import { AlbumCards, FileGrid, Viewer, countLabel, fmtDate } from '@/features/comms/gallery-albums/AlbumParts'

/* Albums (parent.school_life.albums): the photo and video albums the school
   approved for the children's sections, classes or the whole school. A grid
   of albums; open one for its files; tap a file for the full view, next and
   previous, and Download. Reads GET /portal/albums (worker/src/routes/portal/albums.ts). */
export default function Albums() {
  const [params, setParams] = useSearchParams()
  const open = params.get('album')
  const setOpen = (id: string | null) => {
    const p = new URLSearchParams(params)
    if (id) p.set('album', id); else p.delete('album')
    setParams(p)
  }
  const list = useQuery({ queryKey: ['school_life.albums'], queryFn: () => api.call('GET /portal/albums') })
  if (open) return <AlbumView id={open} onBack={() => setOpen(null)} />
  return (
    <>
      <PageHead eyebrow="School Life" title="Albums" />
      <PageBody>
        {list.isError ? <ErrorState error={list.error} />
          : !list.data ? <Loading />
          : list.data.items.length === 0 ? <EmptyState title="No albums yet" body="Photos and videos the school shares for your child's class appear here." />
          : <AlbumCards items={list.data.items} onOpen={setOpen} />}
      </PageBody>
    </>
  )
}

function AlbumView({ id, onBack }: { id: string; onBack: () => void }) {
  const [at, setAt] = useState<number | null>(null)
  const q = useQuery({ queryKey: ['school_life.albums', id], queryFn: () => api.get<AlbumsDetail>(`/api/v1/portal/albums/${id}`) })
  const a = q.data?.album
  return (
    <>
      <PageHead eyebrow="Albums" onEyebrow={onBack} title={a?.title ?? 'Album'} />
      <PageBody>
        {q.isError ? <ErrorState error={q.error} />
          : !q.data || !a ? <Loading />
          : (
            <div className="space-y-4">
              <div className="min-w-0 space-y-1">
                <p className="text-sm text-muted-foreground">{countLabel(a)} · {fmtDate(a.published_at)}</p>
                {a.description && <p className="whitespace-pre-line break-words">{a.description}</p>}
              </div>
              <FileGrid items={q.data.items} onOpen={setAt} />
              {at !== null && <Viewer items={q.data.items} index={at} onIndex={setAt} onClose={() => setAt(null)} />}
            </div>
          )}
      </PageBody>
    </>
  )
}
