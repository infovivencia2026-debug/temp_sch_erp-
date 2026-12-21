import { describe, expect, it } from 'vitest'
import type { ApiRole } from '@/lib/catalog'
import { erpPath, landingOf } from './back-to-erp'

const role = (key: string, sections: Record<string, string[]>) => ({ key, name: key, sections: Object.entries(sections).map(([slug, fs]) => ({
  slug, name: slug, workspace: '', features: fs.map((s) => ({ key: `${key}.${slug}.${s}`, slug: s, name: s, live: true, in_scope: true })) })) }) as unknown as ApiRole

describe('Back to ERP', () => {
  it('keeps the Communication group when it opens inside the ERP', () => {
    expect(erpPath([role('faculty', { communication: ['circulars', 'inbox'] })], 'faculty')).toBe('/faculty/communication')
  })
  it('never returns to Mail or Connect', () => {
    expect(erpPath([role('faculty', { communication: ['inbox', 'yajur_connect', 'gallery_albums'] })], 'faculty')).toBe('/faculty/communication/gallery_albums')
    expect(erpPath([role('institution_admin', { communication: ['yajur_connect'] }), role('faculty', { my_profile: ['my_pay'] })], 'institution_admin')).toBe('/faculty/my_profile/my_pay')
    expect(erpPath([role('faculty', { communication: ['inbox'] })], 'faculty')).toBe('/account')
  })
  it('lands on a screen inside the ERP, or on what there is', () => {
    expect(landingOf(role('faculty', { communication: ['inbox', 'gallery_albums'] }))?.feature.slug).toBe('gallery_albums')
    expect(landingOf(role('faculty', { communication: ['inbox'] }))?.feature.slug).toBe('inbox')
  })
})
