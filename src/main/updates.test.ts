import { describe, expect, it } from 'vitest'
import { compareVersions, newestRelease } from './updates'

describe('compareVersions', () => {
  it('orders pre-release builds numerically', () => {
    expect(compareVersions('0.2.0-alpha.49', '0.2.0-alpha.48')).toBeGreaterThan(0)
    expect(compareVersions('0.2.0-alpha.9', '0.2.0-alpha.10')).toBeLessThan(0)
    expect(compareVersions('v0.2.0-alpha.48', '0.2.0-alpha.48')).toBe(0)
  })
  it('puts a final release after its pre-releases, and core versions first', () => {
    expect(compareVersions('0.2.0', '0.2.0-alpha.48')).toBeGreaterThan(0)
    expect(compareVersions('0.3.0-alpha.1', '0.2.0')).toBeGreaterThan(0)
    expect(compareVersions('0.2.0-beta.1', '0.2.0-alpha.99')).toBeGreaterThan(0)
  })
  it('treats unparseable versions as equal (never claims an update)', () => {
    expect(compareVersions('nightly', '0.2.0')).toBe(0)
  })
})

describe('newestRelease', () => {
  it('picks the highest version, skipping drafts and odd tags', () => {
    const r = newestRelease([
      { tag_name: 'v0.2.0-alpha.47', html_url: 'u47', name: 'a47' },
      { tag_name: 'v0.2.0-alpha.50', html_url: 'u50', draft: true },
      { tag_name: 'v0.2.0-alpha.48', html_url: 'u48', name: 'a48' },
      { tag_name: 'latest', html_url: 'x' },
    ])
    expect(r).toEqual({ version: '0.2.0-alpha.48', url: 'u48', name: 'a48' })
  })
  it('returns null for anything that is not a list', () => {
    expect(newestRelease({ message: 'Not Found' })).toBeNull()
  })
})
