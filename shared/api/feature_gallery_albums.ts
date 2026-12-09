/* Gallery albums (communication.gallery_albums, staff) and Albums
   (school_life.albums, families): titled folders of photos and videos.
   Routes: worker/src/routes/comms/gallery_albums.ts and portal/albums.ts. */

export type GalleryAlbumStatus = 'draft' | 'pending' | 'live' | 'rejected'
export type GalleryItemStatus = 'pending' | 'live' | 'rejected'

export interface GalleryAlbumsItem {
  id: string
  title: string
  description?: string
  status: GalleryAlbumStatus
  refuse_reason?: string
  created_at: string
  published_at?: string
  photo_count: number
  video_count: number
  /** Thumbnail address of the first file, when there is one. */
  cover?: string
  /** Staff view: files still waiting for approval. */
  pending_items?: number
  /** Staff view only. */
  poster_name?: string
  audience?: string
  mine: boolean
}

export interface GalleryAlbumFile {
  id: string
  media_kind: 'photo' | 'video'
  content_type: string
  size_bytes: number
  name?: string
  duration_seconds?: number
  created_at: string
  /** Full file; add `?download=1` to save it. */
  url: string
  thumb?: string
  /** Staff view only. */
  status?: GalleryItemStatus
  refuse_reason?: string
}

export interface GalleryAlbumsList {
  items: GalleryAlbumsItem[]
  /** Institution admin: approves, refuses, sees every album. */
  admin: boolean
  /** May send to the whole school, classes or sections. */
  post_any: boolean
  pending_count: number
}

export interface GalleryAudiences {
  wide: boolean
  sections: { id: string; name: string; class_id: string }[]
  classes: { id: string; name: string }[]
  needs_approval: boolean
  photo_max: number
  video_max: number
  used_bytes: number
  quota_bytes: number
}

export interface GalleryAlbumDetail {
  album: GalleryAlbumsItem
  items: GalleryAlbumFile[]
  can_decide: boolean
}

export interface GalleryAlbumsApi {
  'GET /gallery': { query: { view?: 'mine' | 'pending' | 'all' }; res: GalleryAlbumsList }
  'POST /gallery': { body: { title: string; description?: string; targets: { kind: 'school' | 'class' | 'section'; id?: string }[] }; res: GalleryAlbumsItem }
}
