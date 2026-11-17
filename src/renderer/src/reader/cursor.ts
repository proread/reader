/**
 * Keyboard reading in the reader frame: a block cursor over the book's own
 * paragraphs, headings and list items.
 *
 * j / k move it a block at a time (Shift extends the window), across chapter
 * boundaries. The window it covers is what Ask, Explain, Highlight, Note, Copy
 * and Snip act on: the app is told its text, a Locator for it and where it is
 * on screen. The same block list is what read-aloud walks (see speech.ts).
 *
 * Blocks come from the section document as rendered, not from the search
 * index, so this works on a book that has not been indexed yet.
 */

import type { View, FoliateBook, FoliateContents } from './vendor/foliate-js/view.js'
import type { Locator } from '../../../shared/locator'
import type { ReaderMessage, Rect } from './bridge'
import { fillRects, rectInPage } from './annotations'

const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'title'])
/** Elements that make a block of their own text. */
const BLOCK = new Set([
  'p', 'div', 'li', 'dd', 'dt', 'blockquote', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre', 'td', 'th', 'figcaption', 'caption', 'summary', 'address', 'body',
])

export interface ReadBlock {
  /** The block element. */
  el: Element
  /** Its own text nodes (not those of nested blocks), in order. */
  nodes: Text[]
  /** Its text, whitespace collapsed. */
  text: string
}

/**
 * The readable blocks of a section, in reading order.
 *
 * Every piece of visible text belongs to its nearest block-level ancestor, so
 * a list item with paragraphs inside yields the paragraphs, and a paragraph
 * with inline markup yields one block.
 */
export function readableBlocks(doc: Document): ReadBlock[] {
  const out: ReadBlock[] = []
  const byEl = new Map<Element, ReadBlock>()
  const walk = (el: Element, owner: Element | null): void => {
    for (let child = el.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 3) {
        if (!owner || !(child as Text).data.trim()) continue
        let block = byEl.get(owner)
        if (!block) { block = { el: owner, nodes: [], text: '' }; byEl.set(owner, block); out.push(block) }
        block.nodes.push(child as Text)
      } else if (child.nodeType === 1) {
        const name = (child as Element).localName.toLowerCase()
        if (SKIP.has(name) || (child as Element).hasAttribute('hidden')) continue
        walk(child as Element, BLOCK.has(name) ? (child as Element) : owner)
      }
    }
  }
  if (doc.body) walk(doc.body, doc.body)
  for (const b of out) b.text = b.nodes.map((n) => n.data).join('').replace(/\s+/g, ' ').trim()
  return out.filter((b) => /[\p{L}\p{N}]/u.test(b.text))
}

/** A Range covering a block's own text. */
export function blockRange(block: ReadBlock): Range {
  const range = block.el.ownerDocument!.createRange()
  const first = block.nodes[0]
  const last = block.nodes[block.nodes.length - 1]
  range.setStart(first, 0)
  range.setEnd(last, last.data.length)
  return range
}

/** The index of the innermost block containing a node, or -1. */
export function innermostBlock(blocks: ReadBlock[], node: Node): number {
  // Blocks are in document order, so of the blocks containing the node the
  // last one is the deepest.
  let hit = -1
  for (let i = 0; i < blocks.length; i++) if (blocks[i].el === node || blocks[i].el.contains(node)) hit = i
  return hit
}

export interface CursorWindow { anchor: number; head: number }

/**
 * Move a cursor within a section of `count` blocks. Returns the new window,
 * or which neighbouring section to continue in when a plain move runs off
 * either end. Extending a window stops at the section's edge.
 */
export function stepCursor(win: CursorWindow, delta: number, extend: boolean, count: number): CursorWindow | 'next' | 'prev' {
  if (count <= 0) return delta >= 0 ? 'next' : 'prev'
  const head = win.head + delta
  if (extend) return { anchor: win.anchor, head: Math.min(count - 1, Math.max(0, head)) }
  if (head >= count) return 'next'
  if (head < 0) return 'prev'
  return { anchor: head, head }
}

/**
 * Where the cursor goes when the reader has turned the page away from it.
 *
 * `visible` is the span of blocks on the page now showing. If none of the
 * cursor's window is in it, the reader has moved on, and the cursor follows
 * the page instead of dragging the view back: a step forward starts at the
 * first block on the page, a step back at the last. Returns null when the
 * cursor is still on the page (step normally).
 */
export function followPage(win: CursorWindow, visible: { first: number; last: number } | null, delta: number): CursorWindow | null {
  if (!visible || delta === 0) return null
  const lo = Math.min(win.anchor, win.head)
  const hi = Math.max(win.anchor, win.head)
  if (hi >= visible.first && lo <= visible.last) return null
  const at = delta > 0 ? visible.first : visible.last
  return { anchor: at, head: at }
}

export interface CursorContext {
  view: () => View | null
  book: () => FoliateBook | null
  post: (message: ReaderMessage) => void
  /** Open another section without recording a history jump. */
  goToSection: (index: number, atEnd: boolean) => Promise<void>
  locatorFor: (doc: Document, index: number, range: Range) => Locator | null
  /** The cursor's tint for the current theme. */
  tint: () => string
}

const KEY = 'cursor:'

export class BlockCursor {
  #ctx: CursorContext
  #section = -1
  #win: CursorWindow | null = null
  #hidden = false
  #blocks = new WeakMap<Document, ReadBlock[]>()
  #drawn: string[] = []
  #busy = false

  constructor(ctx: CursorContext) {
    this.#ctx = ctx
  }

  get active(): boolean { return this.#win !== null }
  /** The section and block the cursor's head is on, for read-aloud to start from. */
  get head(): { section: number; block: number } | null {
    return this.#win ? { section: this.#section, block: this.#win.head } : null
  }

  #content(): FoliateContents | null {
    return this.#ctx.view()?.renderer.getContents()[0] ?? null
  }

  blocksOf(doc: Document): ReadBlock[] {
    let blocks = this.#blocks.get(doc)
    if (!blocks) {
      // Text the book hides (footnote asides shown in the note card, collapsed
      // details) has no boxes; it is not something to step onto or read out.
      blocks = readableBlocks(doc).filter((b) => blockRange(b).getClientRects().length > 0)
      this.#blocks.set(doc, blocks)
    }
    return blocks
  }

  /** Is this rect (reader-page coordinates) on screen right now? */
  static onScreen(rect: Rect): boolean {
    return rect.y + rect.height > 8 && rect.y < window.innerHeight - 8 && rect.x + rect.width > 0 && rect.x < window.innerWidth
  }

  /** The first block the reader can currently see, or 0. */
  firstVisible(doc: Document): number {
    const blocks = this.blocksOf(doc)
    for (let i = 0; i < blocks.length; i++) {
      if (BlockCursor.onScreen(rectInPage(doc, blockRange(blocks[i]).getBoundingClientRect()))) return i
    }
    return 0
  }

  /** The first and last blocks on the page showing, or null if it has none. */
  visibleSpan(doc: Document): { first: number; last: number } | null {
    const blocks = this.blocksOf(doc)
    let first = -1
    let last = -1
    for (let i = 0; i < blocks.length; i++) {
      if (!BlockCursor.onScreen(rectInPage(doc, blockRange(blocks[i]).getBoundingClientRect()))) {
        if (first !== -1) break // blocks are in reading order: past the page
        continue
      }
      if (first === -1) first = i
      last = i
    }
    return first === -1 ? null : { first, last }
  }

  /** Move the cursor (starting it, if it isn't active, at the first visible block). */
  async move(delta: number, extend: boolean): Promise<void> {
    if (this.#busy) return
    const content = this.#content()
    const view = this.#ctx.view()
    const book = this.#ctx.book()
    if (!content || !view || !book || view.isFixedLayout) return
    this.#busy = true
    try {
      // If the reader turned the page away from the cursor, follow the page.
      const followed = this.#win && this.#section === content.index && !extend
        ? followPage(this.#win, this.visibleSpan(content.doc), delta)
        : null
      if (!this.#win || this.#section !== content.index) {
        const start = this.firstVisible(content.doc)
        this.#section = content.index
        this.#win = { anchor: start, head: start }
      } else if (followed) {
        this.#win = followed
      } else {
        let next = stepCursor(this.#win, delta, extend, this.blocksOf(content.doc).length)
        // Off the end of the chapter: carry on in the next one that has text.
        let index = content.index
        for (let guard = 0; typeof next === 'string' && guard < 50; guard++) {
          const dir = next === 'next' ? 1 : -1
          index += dir
          if (index < 0 || index >= book.sections.length) return // start or end of the book: stay put
          await this.#ctx.goToSection(index, dir < 0)
          const loaded = this.#content()
          if (!loaded || loaded.index !== index) return
          const count = this.blocksOf(loaded.doc).length
          if (count > 0) {
            const at = dir > 0 ? 0 : count - 1
            this.#section = index
            next = { anchor: at, head: at }
          }
        }
        if (typeof next === 'string') return
        this.#win = next
      }
      await this.#show(true)
    } finally {
      this.#busy = false
    }
  }

  /** Put the cursor on the block containing a node (a click in the book). */
  async pick(node: Node, extend: boolean): Promise<void> {
    const content = this.#content()
    if (!content || !this.#win || node.ownerDocument !== content.doc) return
    const blocks = this.blocksOf(content.doc)
    const hit = innermostBlock(blocks, node)
    if (hit === -1) return
    this.#section = content.index
    this.#win = extend ? { anchor: this.#win.anchor, head: hit } : { anchor: hit, head: hit }
    await this.#show(false)
  }

  clear(): void {
    if (!this.#win) return
    this.#win = null
    this.#erase()
    this.#ctx.post({ type: 'cursor', active: false, count: 0, blocks: [] })
  }

  /** Hide or show the tint without moving the cursor (for a clean snip). */
  setHidden(hidden: boolean): void {
    this.#hidden = hidden
    void this.#show(false)
  }

  /** The section changed or was re-laid out: redraw, or drop a cursor that no longer applies. */
  refresh(): void {
    // Mid-move across a chapter boundary the new section is expected.
    if (!this.#win || this.#busy) return
    const content = this.#content()
    if (!content) return
    if (content.index !== this.#section) { this.clear(); return }
    void this.#show(false)
  }

  #erase(): void {
    const overlayer = this.#content()?.overlayer
    for (const key of this.#drawn) { try { overlayer?.remove(key) } catch { /* already gone */ } }
    this.#drawn = []
  }

  async #show(scroll: boolean): Promise<void> {
    const content = this.#content()
    const win = this.#win
    if (!content || !win || content.index !== this.#section) return
    const blocks = this.blocksOf(content.doc)
    if (!blocks.length) { this.clear(); return }
    const lo = Math.max(0, Math.min(win.anchor, win.head))
    const hi = Math.min(blocks.length - 1, Math.max(win.anchor, win.head))
    const head = blocks[Math.min(blocks.length - 1, Math.max(0, win.head))]

    // Keep the head block in view: only scroll when it isn't already.
    if (scroll && !BlockCursor.onScreen(rectInPage(content.doc, blockRange(head).getBoundingClientRect()))) {
      try { await this.#ctx.view()?.renderer.scrollToAnchor?.(blockRange(head)) } catch { /* stay where we are */ }
    }

    this.#erase()
    const overlayer = this.#content()?.overlayer
    if (overlayer && !this.#hidden) {
      for (let i = lo; i <= hi; i++) {
        const key = KEY + i
        try { overlayer.add(key, blockRange(blocks[i]), fillRects, { color: this.#ctx.tint() }); this.#drawn.push(key) } catch { /* unmeasurable block */ }
      }
    }

    // What the window covers, for the app's actions.
    const whole = content.doc.createRange()
    const a = blockRange(blocks[lo])
    const b = blockRange(blocks[hi])
    whole.setStart(a.startContainer, a.startOffset)
    whole.setEnd(b.endContainer, b.endOffset)
    const texts = blocks.slice(lo, hi + 1).map((x) => x.text)
    let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity
    for (let i = lo; i <= hi; i++) {
      const r = rectInPage(content.doc, blockRange(blocks[i]).getBoundingClientRect())
      if (!BlockCursor.onScreen(r)) continue
      left = Math.min(left, r.x); top = Math.min(top, r.y); right = Math.max(right, r.x + r.width); bottom = Math.max(bottom, r.y + r.height)
    }
    const locator = this.#ctx.locatorFor(content.doc, content.index, whole)
    this.#ctx.post({
      type: 'cursor',
      active: true,
      count: hi - lo + 1,
      blocks: texts,
      locator: locator ?? undefined,
      rect: Number.isFinite(left) ? { x: left, y: top, width: right - left, height: bottom - top } : undefined,
    })
  }
}
