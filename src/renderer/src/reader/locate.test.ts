// @vitest-environment happy-dom
//
// The matching logic is tested here on flat text and node offsets. DOM Range
// behaviour (toString, boundaries across elements) is exercised in Chromium by
// the e2e scripts — the test DOM's Range is not faithful enough to assert on.
import { describe, it, expect } from 'vitest'
import { textIndex, findOffsets, containsQuote, pointAt, quoteHead } from './locate'

const doc = (body: string): Document => new DOMParser().parseFromString(`<html><head><title>T</title><style>p{}</style></head><body>${body}</body></html>`, 'text/html')
const found = (d: Document, quote: Parameters<typeof findOffsets>[1]): string | null => {
  const idx = textIndex(d)
  const hit = findOffsets(idx, quote)
  return hit ? idx.text.slice(hit.start, hit.end) : null
}

describe('textIndex', () => {
  it('flattens readable text, skips script/style/head, separates blocks', () => {
    const idx = textIndex(doc('<h1>Title</h1><p>First <em>para</em>.</p><script>ignored()</script><p>Second.</p>'))
    expect(idx.text).toBe('Title\nFirst para.\nSecond.\n')
    expect(idx.nodes.map((n) => n.node.data)).toEqual(['Title', 'First ', 'para', '.', 'Second.'])
    expect(idx.nodes.map((n) => n.start)).toEqual([0, 6, 12, 16, 18])
  })

  it('indexes a subtree when given an element', () => {
    const d = doc('<p>outside</p><section id="s"><p>inside one</p><p>inside two</p></section>')
    expect(textIndex(d.getElementById('s')!).text).toBe('inside one\ninside two\n')
  })
})

describe('findOffsets', () => {
  it('covers exactly the quoted text across inline markup', () => {
    expect(found(doc('<p>The <b>quick</b> brown <i>fox</i> jumps.</p>'), { exact: 'quick brown fox' })).toBe('quick brown fox')
  })

  it('finds a quote spanning two blocks (index text has a space, the DOM has none)', () => {
    expect(found(doc('<p>ends here.</p><p>Second block starts</p>'), { exact: 'ends here. Second block' })).toBe('ends here.\nSecond block')
  })

  it('tolerates typographic differences between index text and book text', () => {
    expect(found(doc('<p>She said “don’t” — twice… really.</p>'), { exact: 'said "don\'t" - twice... really' })).toBe('said “don’t” — twice… really')
  })

  it('ignores a footnote marker sitting inside the quoted sentence', () => {
    expect(found(doc('<p>A claim with a note<sup><a href="#n">*</a></sup> continues here.</p>'), { exact: 'a note continues here' })).toBe('a note* continues here')
  })

  it('picks the occurrence whose surroundings match the prefix and suffix', () => {
    const d = doc('<p>alpha the same words beta.</p><p>gamma the same words delta.</p>')
    const idx = textIndex(d)
    const second = findOffsets(idx, { exact: 'the same words', prefix: 'gamma ', suffix: ' delta' })!
    expect(idx.text.slice(second.start - 6, second.end + 6)).toBe('gamma the same words delta')
    const first = findOffsets(idx, { exact: 'the same words' })!
    expect(first.start).toBe(idx.text.indexOf('the same words'))
  })

  it('returns null when the quote is absent; containsQuote agrees', () => {
    const idx = textIndex(doc('<p>Something else entirely.</p>'))
    expect(findOffsets(idx, { exact: 'not in this document' })).toBeNull()
    expect(containsQuote(idx, { exact: 'not in this document' })).toBe(false)
    expect(containsQuote(idx, { exact: 'SOMETHING else' })).toBe(false) // case matters
    expect(containsQuote(idx, { exact: 'Something  else' })).toBe(true)
  })
})

describe('pointAt', () => {
  const idx = textIndex(doc('<p>one two</p><p>three four</p>'))
  // text: "one two\nthree four\n"; nodes start at 0 and 8.

  it('maps a flat offset to its text node and local offset', () => {
    expect(pointAt(idx, 4, false)).toMatchObject({ offset: 4 })
    expect(pointAt(idx, 4, false)!.node.data).toBe('one two')
    expect(pointAt(idx, 8, false)!.node.data).toBe('three four')
    expect(pointAt(idx, 8, false)!.offset).toBe(0)
    expect(pointAt(idx, 13, true)).toMatchObject({ offset: 5 })
  })

  it('resolves an offset on a block separator to the right neighbour', () => {
    // Offset 7 is the end of "one two"; as a range end it stays there...
    expect(pointAt(idx, 7, true)!.node.data).toBe('one two')
    expect(pointAt(idx, 7, true)!.offset).toBe(7)
    // ...and the end of the whole text clamps to the last node.
    expect(pointAt(idx, 99, true)!.node.data).toBe('three four')
    expect(pointAt(idx, 99, true)!.offset).toBe(10)
  })
})

describe('quoteHead', () => {
  const long = 'The harbour master kept a ledger of every vessel that came in after dark, and of the lanterns each one showed.'

  it('gives the opening words of a long quote', () => {
    expect(quoteHead({ exact: long })).toEqual({ exact: 'The harbour master kept a ledger of every vessel that came in' })
  })

  it('keeps the prefix (it still precedes the opening words) and drops the suffix', () => {
    expect(quoteHead({ exact: long, prefix: 'Before. ', suffix: ' After.' })).toEqual({ exact: 'The harbour master kept a ledger of every vessel that came in', prefix: 'Before. ' })
  })

  it('does not shorten a quote that is already short', () => {
    expect(quoteHead({ exact: 'Only a dozen or so words here, nothing to shorten at all really.' })).toBeNull()
  })

  it('finds a passage whose index text disagrees with the book in the middle', () => {
    // The book has a note marker the index dropped.
    const d = doc(`<p>Earlier text.</p><p>The harbour master kept a ledger of every vessel that came in after dark,<sup>12</sup> and of the lanterns each one showed.</p>`)
    expect(found(d, { exact: long })).toBeNull()
    expect(found(d, quoteHead({ exact: long })!)).toBe('The harbour master kept a ledger of every vessel that came in')
  })
})
