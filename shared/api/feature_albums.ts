/* Albums (school_life.albums): the live gallery albums that reach a family's children.
   Route: worker/src/routes/portal/albums.ts. Types shared with feature_gallery_albums. */
import type { List } from './contract'
import type { GalleryAlbumsItem, GalleryAlbumFile } from './feature_gallery_albums'

export type AlbumsItem = GalleryAlbumsItem

export interface AlbumsDetail { album: GalleryAlbumsItem; items: GalleryAlbumFile[] }

export interface AlbumsApi {
  'GET /portal/albums': { res: List<AlbumsItem> }
}
