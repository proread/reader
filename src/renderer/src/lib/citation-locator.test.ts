import { describe, expect, test } from 'vitest'
import { citationLocator } from './citation-locator'
import { findQuote } from '../../../shared/locator'

const HASH = '0123456789abcdef'

describe('citationLocator', () => {
  test('the cited block text is the quote; id and chapter are hints', () => {
    expect(citationLocator({ hash: HASH, blockId: 'b-7c2e9f1a04', text: 'Section two of chapter 5 records measurement 503.', href: 'OEBPS/text/chapter-5.xhtml' })).toEqual({
      docHash: HASH,
      quote: { exact: 'Section two of chapter 5 records measurement 503.' },
      blockHint: 'b-7c2e9f1a04',
      href: 'OEBPS/text/chapter-5.xhtml',
    })
  })

  test('a legacy div-id citation resolves to the same kind of locator', () => {
    // main resolves `zoom-original-p-42` to its block; the id passed on is the
    // block's canonical one, never the div id that repeats in every chapter.
    const l = citationLocator({ hash: HASH, blockId: 'b-aaaa000011', text: 'Some passage.', href: 'ch5.xhtml' })
    expect(l?.blockHint).toBe('b-aaaa000011')
    expect(l?.href).toBe('ch5.xhtml')
  })

  test('works without a chapter or block id: the quote alone is enough', () => {
    expect(citationLocator({ hash: HASH, text: 'Just the words.' })).toEqual({ docHash: HASH, quote: { exact: 'Just the words.' } })
  })

  test('index whitespace is collapsed so the quote matches rendered text', () => {
    const l = citationLocator({ hash: HASH, text: '  A line\n\tbroken   in the index. ' })!
    expect(l.quote.exact).toBe('A line broken in the index.')
    expect(findQuote('Before. A line broken in the index. After.', l.quote)).toEqual({ start: 8, end: 34 }) // up to the last letter; punctuation is not matched
  })

  test('no text, or text with nothing to match on, gives no locator', () => {
    expect(citationLocator({ hash: HASH, text: '' })).toBeNull()
    expect(citationLocator({ hash: HASH })).toBeNull()
    expect(citationLocator({ hash: HASH, text: ' — … ' })).toBeNull()
    expect(citationLocator({ hash: '', text: 'words' })).toBeNull()
  })
})
