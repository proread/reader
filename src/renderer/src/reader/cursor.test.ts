// @vitest-environment happy-dom
//
// The block list and cursor arithmetic. Painting, scrolling and crossing into
// the next chapter need a real layout engine: e2e/epub-foliate-reading-mode.js.
import { describe, expect, it } from 'vitest'
import { readableBlocks, stepCursor, innermostBlock, followPage } from './cursor'

const doc = (body: string): Document => new DOMParser().parseFromString(`<html><head><title>T</title><style>p{}</style></head><body>${body}</body></html>`, 'text/html')
const texts = (body: string): string[] => readableBlocks(doc(body)).map((b) => b.text)

describe('readableBlocks', () => {
  it('yields paragraphs, headings and list items in reading order', () => {
    expect(texts('<h1>Title</h1><p>First.</p><ul><li>One</li><li>Two</li></ul><p>Last.</p>')).toEqual(['Title', 'First.', 'One', 'Two', 'Last.'])
  })

  it('keeps inline markup inside its block, whitespace collapsed', () => {
    expect(texts('<p>It  continues with <em>emphasised</em>\n detail and a <a href="#x">link</a>.</p>')).toEqual(['It continues with emphasised detail and a link.'])
  })

  it('a container holding blocks is not itself a block', () => {
    expect(texts('<section><div><blockquote><p>Quoted.</p></blockquote></div><p>After.</p></section>')).toEqual(['Quoted.', 'After.'])
  })

  it("a list item's own text and its nested list are separate blocks", () => {
    expect(texts('<ul><li>Outer<ul><li>Inner</li></ul></li></ul>')).toEqual(['Outer', 'Inner'])
  })

  it('loose text directly in the body is a block', () => {
    expect(texts('Loose words.<p>Then a paragraph.</p>')).toEqual(['Loose words.', 'Then a paragraph.'])
  })

  it('skips scripts, styles, hidden elements, and blocks with nothing to read', () => {
    expect(texts('<script>var x = 1</script><p hidden>Hidden.</p><p> </p><p>— … —</p><p><img src="a.png" alt="x"/></p><p>Real.</p>')).toEqual(['Real.'])
  })

  it("a block's nodes are its own text nodes, in order", () => {
    const [b] = readableBlocks(doc('<p>One <b>two</b> three</p>'))
    expect(b.nodes.map((n) => n.data)).toEqual(['One ', 'two', ' three'])
    expect(b.el.localName).toBe('p')
  })

  it('an image-only section has no blocks', () => {
    expect(texts('<div><img src="cover.jpg" alt=""/></div>')).toEqual([])
  })
})

describe('innermostBlock', () => {
  it('picks the deepest block containing a node', () => {
    const d = doc('<ul><li id="outer">Outer<ul><li id="inner">Inner <i id="i">word</i></li></ul></li></ul>')
    const blocks = readableBlocks(d)
    expect(blocks[innermostBlock(blocks, d.getElementById('i')!)].text).toBe('Inner word')
    expect(blocks[innermostBlock(blocks, d.getElementById('outer')!)].text).toBe('Outer')
    expect(innermostBlock(blocks, d.body)).toBe(-1)
  })
})

describe('stepCursor', () => {
  it('moves one block at a time', () => {
    expect(stepCursor({ anchor: 2, head: 2 }, 1, false, 10)).toEqual({ anchor: 3, head: 3 })
    expect(stepCursor({ anchor: 2, head: 2 }, -1, false, 10)).toEqual({ anchor: 1, head: 1 })
  })

  it('a plain move collapses an extended window onto the new head', () => {
    expect(stepCursor({ anchor: 2, head: 5 }, 1, false, 10)).toEqual({ anchor: 6, head: 6 })
  })

  it('extending keeps the anchor', () => {
    expect(stepCursor({ anchor: 2, head: 2 }, 1, true, 10)).toEqual({ anchor: 2, head: 3 })
    expect(stepCursor({ anchor: 2, head: 3 }, -1, true, 10)).toEqual({ anchor: 2, head: 2 })
    expect(stepCursor({ anchor: 2, head: 2 }, -1, true, 10)).toEqual({ anchor: 2, head: 1 })
  })

  it('running off either end of a chapter continues in the neighbouring one', () => {
    expect(stepCursor({ anchor: 9, head: 9 }, 1, false, 10)).toBe('next')
    expect(stepCursor({ anchor: 0, head: 0 }, -1, false, 10)).toBe('prev')
  })

  it('an extended window stops at the edge of the chapter', () => {
    expect(stepCursor({ anchor: 7, head: 9 }, 1, true, 10)).toEqual({ anchor: 7, head: 9 })
    expect(stepCursor({ anchor: 2, head: 0 }, -1, true, 10)).toEqual({ anchor: 2, head: 0 })
  })

  it('a chapter with nothing to read is passed over', () => {
    expect(stepCursor({ anchor: 0, head: 0 }, 1, false, 0)).toBe('next')
    expect(stepCursor({ anchor: 0, head: 0 }, -1, false, 0)).toBe('prev')
  })

  it('a zero move stays put', () => {
    expect(stepCursor({ anchor: 4, head: 4 }, 0, false, 10)).toEqual({ anchor: 4, head: 4 })
  })
})

describe('followPage', () => {
  const page = { first: 20, last: 26 }

  it('a cursor left behind on an earlier page: j starts at the top of the page showing', () => {
    expect(followPage({ anchor: 4, head: 4 }, page, 1)).toEqual({ anchor: 20, head: 20 })
  })

  it('and k starts at the bottom of it', () => {
    expect(followPage({ anchor: 4, head: 4 }, page, -1)).toEqual({ anchor: 26, head: 26 })
  })

  it('the same when the reader paged backwards past the cursor', () => {
    expect(followPage({ anchor: 40, head: 41 }, page, 1)).toEqual({ anchor: 20, head: 20 })
    expect(followPage({ anchor: 40, head: 41 }, page, -1)).toEqual({ anchor: 26, head: 26 })
  })

  it('a cursor still on the page steps normally', () => {
    expect(followPage({ anchor: 22, head: 22 }, page, 1)).toBeNull()
    expect(followPage({ anchor: 26, head: 26 }, page, 1)).toBeNull() // last block: the next step turns the page
  })

  it('a window that is partly on the page counts as on it', () => {
    expect(followPage({ anchor: 18, head: 20 }, page, 1)).toBeNull()
    expect(followPage({ anchor: 26, head: 29 }, page, -1)).toBeNull()
  })

  it('a page with nothing to read, or no movement, changes nothing', () => {
    expect(followPage({ anchor: 4, head: 4 }, null, 1)).toBeNull()
    expect(followPage({ anchor: 4, head: 4 }, page, 0)).toBeNull()
  })
})
