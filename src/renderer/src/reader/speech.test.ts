// Mapping the spoken word back into the book's text. The marking itself (CSS
// Highlight API) and chapter-to-chapter reading are covered in Chromium by
// e2e/epub-foliate-read-aloud.js.
import { describe, expect, it } from 'vitest'
import { normalizeWithMap, nodeAt } from './speech'
import { splitForSpeech } from '../lib/speech'

describe('normalizeWithMap', () => {
  it('collapses whitespace runs and trims, like the text sent to the voice', () => {
    const raw = '\n   The  harbour\n\tmaster   kept a ledger.  '
    const { text } = normalizeWithMap(raw)
    expect(text).toBe('The harbour master kept a ledger.')
    // The voice is sent exactly this: splitting must not change it.
    expect(splitForSpeech(text)).toEqual([text])
  })

  it('maps every character back to its place in the raw text', () => {
    const raw = '  One   two\nthree '
    const { text, map } = normalizeWithMap(raw)
    expect(text).toBe('One two three')
    expect(map.length).toBe(text.length)
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== ' ') expect(raw[map[i]]).toBe(text[i])
      else expect(/\s/.test(raw[map[i]])).toBe(true)
    }
    // "two" in the passage is "two" in the raw text.
    const start = text.indexOf('two')
    expect(raw.slice(map[start], map[start + 2] + 1)).toBe('two')
  })

  it('whitespace-only text is empty', () => {
    expect(normalizeWithMap(' \n\t ')).toEqual({ text: '', map: [] })
  })
})

describe('nodeAt', () => {
  const nodes = [{ data: 'One ' }, { data: 'two' }, { data: ' three' }]

  it('finds the node holding an offset into the concatenated text', () => {
    expect(nodeAt(nodes, 0)).toEqual({ node: 0, offset: 0 })
    expect(nodeAt(nodes, 5)).toEqual({ node: 1, offset: 1 })
    expect(nodeAt(nodes, 9)).toEqual({ node: 2, offset: 2 })
  })

  it('an offset on a boundary closes in the earlier node', () => {
    expect(nodeAt(nodes, 4)).toEqual({ node: 0, offset: 4 })
    expect(nodeAt(nodes, 13)).toEqual({ node: 2, offset: 6 })
  })

  it('past the end there is no node', () => {
    expect(nodeAt(nodes, 14)).toBeNull()
  })

  it('a word across inline markup maps to a range across nodes', () => {
    // "two three" spoken as one stretch: starts in the second node, ends in the third.
    const raw = nodes.map((n) => n.data).join('')
    const { text, map } = normalizeWithMap(raw)
    const start = text.indexOf('two')
    const end = text.length
    expect(nodeAt(nodes, map[start])).toEqual({ node: 0, offset: 4 }) // boundary: equivalent to (node 1, 0)
    expect(nodeAt(nodes, map[end - 1] + 1)).toEqual({ node: 2, offset: 6 })
  })
})
