import { describe, expect, it } from 'vitest'
import { headingSlug, resolveMarkdownLink } from './md-links'

const FROM = '/lib/notes/today.md'

describe('resolveMarkdownLink', () => {
  it('resolves relative file links against the note’s folder', () => {
    expect(resolveMarkdownLink('other.md', FROM)).toEqual({ kind: 'file', path: '/lib/notes/other.md' })
    expect(resolveMarkdownLink('./sub/a.md', FROM)).toEqual({ kind: 'file', path: '/lib/notes/sub/a.md' })
    expect(resolveMarkdownLink('../papers/x.pdf', FROM)).toEqual({ kind: 'file', path: '/lib/papers/x.pdf' })
  })
  it('decodes spaces, accepts <angle brackets>, keeps the fragment, drops a query', () => {
    expect(resolveMarkdownLink('Reading%20list.md', FROM)).toEqual({ kind: 'file', path: '/lib/notes/Reading list.md' })
    expect(resolveMarkdownLink('<Reading list.md>', FROM)).toEqual({ kind: 'file', path: '/lib/notes/Reading list.md' })
    expect(resolveMarkdownLink('paper.pdf#page=3', FROM)).toEqual({ kind: 'file', path: '/lib/notes/paper.pdf', fragment: 'page=3' })
    expect(resolveMarkdownLink('a.md?x=1', FROM)).toEqual({ kind: 'file', path: '/lib/notes/a.md' })
  })
  it('takes absolute paths and file: URLs as they are', () => {
    expect(resolveMarkdownLink('/elsewhere/b.md', FROM)).toEqual({ kind: 'file', path: '/elsewhere/b.md' })
    expect(resolveMarkdownLink('file:///elsewhere/My%20b.md', FROM)).toEqual({ kind: 'file', path: '/elsewhere/My b.md' })
  })
  it('sends web links out, keeps #anchors in the note, and never follows other schemes', () => {
    expect(resolveMarkdownLink('https://example.com/x', FROM)).toEqual({ kind: 'external', url: 'https://example.com/x' })
    expect(resolveMarkdownLink('mailto:a@b.c', FROM)).toEqual({ kind: 'external', url: 'mailto:a@b.c' })
    expect(resolveMarkdownLink('#Some%20heading', FROM)).toEqual({ kind: 'anchor', id: 'Some heading' })
    expect(resolveMarkdownLink('javascript:alert(1)', FROM)).toBeNull()
    expect(resolveMarkdownLink('', FROM)).toBeNull()
  })
})

describe('headingSlug', () => {
  it('matches GitHub-style anchors', () => {
    expect(headingSlug('Why it matters?')).toBe('why-it-matters')
    expect(headingSlug('Step 2: Read (twice)')).toBe('step-2-read-twice')
  })
})
