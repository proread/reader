/**
 * Read-aloud in the reader frame.
 *
 * The app owns the voice (synthesis, playback, speed, the transport). This
 * side owns the book: it hands the app one passage at a time — a block of the
 * section on screen, in reading order, moving on to the next chapter at the
 * end of one — and, as the app reports which word is being spoken, marks that
 * word in the book with the CSS Highlight API and keeps it in view.
 *
 * Passages are the same blocks the keyboard cursor walks (cursor.ts), so
 * reading starts from the cursor when there is one, otherwise from the top of
 * what is on screen.
 */

import type { View, FoliateBook } from './vendor/foliate-js/view.js'
import { BlockCursor, blockRange, type ReadBlock } from './cursor'
import { rectInPage } from './annotations'

export const SPOKEN_HIGHLIGHT = 'proread-spoken'

/**
 * Collapse whitespace the way the passage is sent to the voice, keeping a map
 * from each character of the result back to its offset in the raw text.
 */
export function normalizeWithMap(raw: string): { text: string; map: number[] } {
  let text = ''
  const map: number[] = []
  let pendingSpace = -1
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    if (/\s/.test(ch)) {
      if (text && pendingSpace === -1) pendingSpace = i
      continue
    }
    if (pendingSpace !== -1) { text += ' '; map.push(pendingSpace); pendingSpace = -1 }
    text += ch
    map.push(i)
  }
  return { text, map }
}

/** The text node and offset for an offset into the concatenation of `nodes`. */
export function nodeAt(nodes: { data: string }[], offset: number): { node: number; offset: number } | null {
  let start = 0
  for (let i = 0; i < nodes.length; i++) {
    const length = nodes[i].data.length
    if (offset <= start + length) return { node: i, offset: offset - start }
    start += length
  }
  return null
}

export type SpeechOp = 'start' | 'next' | 'prev' | 'current'
export interface SpeechPassage { text: string; nextText: string; index: number; total: number }

export interface SpeechContext {
  view: () => View | null
  book: () => FoliateBook | null
  cursor: BlockCursor
  goToSection: (index: number, atEnd: boolean) => Promise<void>
}

export class SpeechReader {
  #ctx: SpeechContext
  #section = -1
  #block = -1
  #current: { block: ReadBlock; map: number[] } | null = null

  constructor(ctx: SpeechContext) {
    this.#ctx = ctx
  }

  #content(): { index: number; doc: Document } | null {
    return this.#ctx.view()?.renderer.getContents()[0] ?? null
  }

  /** The passage to speak for an operation, or null at the end (or start) of the book. */
  async passage(op: SpeechOp): Promise<SpeechPassage | null> {
    const view = this.#ctx.view()
    const book = this.#ctx.book()
    let content = this.#content()
    if (!view || !book || !content || view.isFixedLayout) return null

    if (op === 'start' || this.#section === -1) {
      const head = this.#ctx.cursor.head
      this.#section = content.index
      this.#block = head && head.section === content.index ? head.block : this.#ctx.cursor.firstVisible(content.doc)
    } else {
      // The reader may have moved on by hand; carry on from where the voice was.
      if (content.index !== this.#section) {
        await this.#ctx.goToSection(this.#section, false)
        content = this.#content()
        if (!content || content.index !== this.#section) return null
      }
      if (op === 'next') this.#block += 1
      else if (op === 'prev') this.#block -= 1
    }

    // Past either end of the chapter: continue in the next one that has text
    // (image-only pages and empty sections are skipped).
    for (let guard = 0; guard < 200; guard++) {
      const count = this.#ctx.cursor.blocksOf(content.doc).length
      if (count > 0 && this.#block >= 0 && this.#block < count) break
      const dir = this.#block < 0 ? -1 : 1
      const next = this.#section + dir
      if (next < 0 || next >= book.sections.length) { this.stop(); return null }
      await this.#ctx.goToSection(next, dir < 0)
      content = this.#content()
      if (!content || content.index !== next) { this.stop(); return null }
      this.#section = next
      const loaded = this.#ctx.cursor.blocksOf(content.doc).length
      this.#block = dir > 0 ? 0 : loaded - 1
    }

    const blocks = this.#ctx.cursor.blocksOf(content.doc)
    const block = blocks[this.#block]
    if (!block) { this.stop(); return null }
    const raw = block.nodes.map((n) => n.data).join('')
    const { text, map } = normalizeWithMap(raw)
    this.#current = { block, map }
    this.#clearMark(content.doc)

    const range = blockRange(block)
    if (!BlockCursor.onScreen(rectInPage(content.doc, range.getBoundingClientRect()))) {
      try { await view.renderer.scrollToAnchor?.(range) } catch { /* stay put */ }
    }
    return { text, nextText: blocks[this.#block + 1]?.text ?? '', index: this.#block, total: blocks.length }
  }

  /** Mark the word being spoken: offsets are into the current passage's text. */
  word(start: number, end: number): void {
    const cur = this.#current
    const content = this.#content()
    if (!cur || !content || cur.block.el.ownerDocument !== content.doc) return
    const { map, block } = cur
    if (!(start >= 0 && end > start && end <= map.length)) return
    const a = nodeAt(block.nodes, map[start])
    const b = nodeAt(block.nodes, map[end - 1] + 1)
    if (!a || !b) return
    const doc = content.doc
    const win = doc.defaultView as (Window & typeof globalThis & { Highlight?: new (...r: Range[]) => unknown }) | null
    const registry = (win?.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights
    if (!win?.Highlight || !registry) return
    try {
      const range = doc.createRange()
      range.setStart(block.nodes[a.node], a.offset)
      range.setEnd(block.nodes[b.node], b.offset)
      registry.set(SPOKEN_HIGHLIGHT, new win.Highlight(range))
      // Follow along: turn the page or scroll when the voice leaves the screen.
      if (!BlockCursor.onScreen(rectInPage(doc, range.getBoundingClientRect()))) {
        void this.#ctx.view()?.renderer.scrollToAnchor?.(range)
      }
    } catch { /* a stale range: the next word will fix it */ }
  }

  #clearMark(doc: Document | undefined): void {
    try { (doc?.defaultView?.CSS as unknown as { highlights?: Map<string, unknown> } | undefined)?.highlights?.delete(SPOKEN_HIGHLIGHT) } catch { /* nothing to clear */ }
  }

  /** Reading stopped: forget the position and clear the mark. */
  stop(): void {
    this.#clearMark(this.#content()?.doc)
    this.#current = null
    this.#section = -1
    this.#block = -1
  }
}
