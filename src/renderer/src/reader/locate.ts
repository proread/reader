/**
 * Finding a passage in a book document by its quote.
 *
 * A Locator's quote is the authority for where a passage is. This turns a
 * section document into flat text with a map back to its text nodes, finds
 * the quote in it (letters and digits only — see matchKey), and hands back a
 * DOM Range. It is how highlights are placed, citations land, and a saved
 * position is restored when its cached CFI has gone stale.
 */

import { findQuote, findQuoteLoose, matchKey, matchKeyOnly, type LocatorQuote } from '../../../shared/locator'

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'title'])
const BLOCK = new Set([
  'p', 'div', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'blockquote', 'section', 'article', 'aside', 'header', 'footer', 'nav', 'main',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'table', 'tr', 'td', 'th', 'figure', 'figcaption', 'br', 'hr', 'body',
])

export interface TextIndex {
  /** The document's readable text, block boundaries marked by a newline. */
  text: string
  /** Text nodes in order, each with its start offset in `text`. */
  nodes: { node: Text; start: number }[]
  /** Lazily built match key for `text`. */
  key?: { key: string; map: number[] }
}

/** Flatten a document (or a subtree) into text with a node map. */
export function textIndex(root: Document | Element): TextIndex {
  const doc = (root as Document).body ? (root as Document) : (root as Element).ownerDocument!
  const start = (root as Document).body ?? (root as Element)
  const nodes: TextIndex['nodes'] = []
  let text = ''
  const walk = (el: Node): void => {
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        const value = (child as Text).data
        if (value) { nodes.push({ node: child as Text, start: text.length }); text += value }
      } else if (child.nodeType === 1) {
        const name = (child as Element).localName.toLowerCase()
        if (SKIP.has(name)) continue
        const block = BLOCK.has(name)
        // A separator between blocks keeps the last word of one paragraph
        // from fusing with the first word of the next in prefix/suffix text.
        if (block && text && !text.endsWith('\n')) text += '\n'
        walk(child)
        if (block && text && !text.endsWith('\n')) text += '\n'
      }
    }
  }
  if (start) walk(start)
  void doc
  return { text, nodes }
}

/** The text node and offset for a flat-text offset (`end`: it closes a range). */
export function pointAt(index: TextIndex, offset: number, end: boolean): { node: Text; offset: number } | null {
  const { nodes } = index
  if (!nodes.length) return null
  // Last node starting at or before the offset (binary search).
  let lo = 0
  let hi = nodes.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (nodes[mid].start <= offset) lo = mid
    else hi = mid - 1
  }
  let i = lo
  // An offset that falls in a block separator belongs to a neighbour node:
  // the previous one for a range end, the next one for a range start.
  let local = offset - nodes[i].start
  if (local > nodes[i].node.data.length) {
    if (end || i === nodes.length - 1) local = nodes[i].node.data.length
    else { i += 1; local = 0 }
  }
  return { node: nodes[i].node, offset: local }
}

/** A DOM Range for [start, end) in the index's text. */
export function rangeFor(index: TextIndex, start: number, end: number): Range | null {
  const a = pointAt(index, start, false)
  const b = pointAt(index, end, true)
  if (!a || !b) return null
  const range = a.node.ownerDocument!.createRange()
  range.setStart(a.node, a.offset)
  range.setEnd(b.node, b.offset)
  return range
}

/** Flat-text offsets [start, end) of a quote in an indexed document, or null. */
export function findOffsets(index: TextIndex, quote: LocatorQuote): { start: number; end: number } | null {
  index.key ??= matchKey(index.text)
  return findQuote(index.text, quote, index.key)
}

/** Find a quote in an indexed document as a DOM Range; null when it isn't there. */
export function findInIndex(index: TextIndex, quote: LocatorQuote): { range: Range; start: number; end: number } | null {
  const hit = findOffsets(index, quote)
  if (!hit) return null
  const range = rangeFor(index, hit.start, hit.end)
  return range ? { range, start: hit.start, end: hit.end } : null
}

/**
 * Find a quote as a DOM Range, settling for the longest opening or closing run
 * of it when the whole quote is not in the document (see findQuoteLoose).
 */
export function findInIndexLoose(index: TextIndex, quote: LocatorQuote): { range: Range; start: number; end: number; partial: boolean } | null {
  index.key ??= matchKey(index.text)
  const hit = findQuoteLoose(index.text, quote, index.key)
  if (!hit) return null
  const range = rangeFor(index, hit.start, hit.end)
  return range ? { range, ...hit } : null
}

/** Whether a document contains the quote at all (cheap pre-check). */
export function containsQuote(index: TextIndex, quote: LocatorQuote): boolean {
  index.key ??= matchKey(index.text)
  const needle = matchKeyOnly(quote.exact)
  return !!needle && index.key.key.includes(needle)
}

/**
 * The opening words of a long quote, as a quote of their own.
 *
 * A cited index block can disagree with the book's text somewhere in the
 * middle (a note marker the indexer dropped, an image caption it ran in), so
 * the whole block is not found even though the passage is there. Its opening
 * words still are. Returns null for quotes too short to shorten safely.
 */
export function quoteHead(quote: LocatorQuote, words = 12): LocatorQuote | null {
  const all = quote.exact.trim().split(/\s+/)
  if (all.length < words + 4) return null
  const head: LocatorQuote = { exact: all.slice(0, words).join(' ') }
  if (quote.prefix) head.prefix = quote.prefix
  return head
}

/** Whether the text at a range starts the same way the quote does. */
export function rangeMatchesQuote(range: Range, quote: LocatorQuote): boolean {
  const have = matchKeyOnly(range.toString())
  const want = matchKeyOnly(quote.exact)
  if (!have || !want) return false
  const n = Math.min(24, have.length, want.length)
  return have.slice(0, n) === want.slice(0, n)
}

/** The flat-text offsets of a DOM Range, for taking prefix/suffix context. */
export function offsetsOf(index: TextIndex, range: Range): { start: number; end: number } | null {
  const find = (node: Node, offset: number): number | null => {
    if (node.nodeType === 3) {
      const hit = index.nodes.find((n) => n.node === node)
      return hit ? hit.start + offset : null
    }
    // An element boundary: use the first text node at or after that child.
    const child = node.childNodes[offset] ?? null
    const walker = (node.ownerDocument || (node as Document)).createTreeWalker(node, 4 /* SHOW_TEXT */)
    let t = walker.nextNode() as Text | null
    while (t) {
      if (!child || child === t || child.contains(t) || (child.compareDocumentPosition(t) & 4) /* FOLLOWING */) {
        const hit = index.nodes.find((n) => n.node === t)
        if (hit) return hit.start
      }
      t = walker.nextNode() as Text | null
    }
    // Past the last text node of this element: the end of its text.
    const last = [...index.nodes].reverse().find((n) => node.contains(n.node))
    return last ? last.start + last.node.data.length : null
  }
  const start = find(range.startContainer, range.startOffset)
  const end = find(range.endContainer, range.endOffset)
  return start === null || end === null ? null : { start, end: Math.max(start, end) }
}
