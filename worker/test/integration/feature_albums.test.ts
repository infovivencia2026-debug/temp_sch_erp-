/* Albums (school_life.albums): the family routes sit under the portal floor.
   Behaviour is covered in feature_gallery_albums.test.ts. */
import { describe, it, expect } from 'vitest'
import { Router } from '../../src/router'
import { registerAlbums } from '../../src/routes/portal/albums'

describe('school_life.albums', () => {
  const r = new Router()
  registerAlbums(r)
  it('lists under self.profile.read', () => {
    expect(r.match('GET', '/api/v1/portal/albums')?.route.perm).toBe('self.profile.read')
    expect(r.match('GET', '/api/v1/portal/albums/00000000-0000-4000-8000-000000000001')?.route.perm).toBe('self.profile.read')
  })
})
