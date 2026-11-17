/**
 * Highlights in the reader frame: placing, painting and selecting.
 *
 * The app owns the sidecar file; it sends the highlights to draw, each as a
 * Locator. This layer decides which section each one belongs to (the quote is
 * the authority; a cached CFI or section href only narrows the search), draws
 * them on foliate's overlayer as sections load, and reports back which
 * highlights could not be found anywhere in the book — those are listed for
 * the reader, never dropped. Nothing here writes anything.
 */

import type { View, FoliateBook } from './vendor/foliate-js/view.js'
import type { Overlayer } from './vendor/foliate-js/overlayer.js'
import type { PaintItem, ReaderMessage, Rect } from './bridge'
import { contextAround, longestPartial, matchKey, matchKeyOnly, type Locator } from '../../../shared/locator'
import { textIndex, findInIndexLoose, offsetsOf, rangeMatchesQuote } from './locate'

const KEY_PREFIX = 'ann:'

/**
 * Draw a filled highlight over a range's rects.
 *
 * Unlike the engine's own `Overlayer.highlight`, the colour is used as given:
 * highlight colours from the sidecar already carry their alpha, and the
 * engine's extra 30% group opacity on top made them all but invisible.
 */
export function fillRects(rects: DOMRectList | DOMRect[], options: Record<string, unknown> = {}): SVGElement {
  const NS = 'http://www.w3.org/2000/svg'
  const g = document.createElementNS(NS, 'g')
  g.setAttribute('fill', typeof options.color === 'string' ? options.color : 'rgba(255, 213, 0, 0.38)')
  for (const { left, top, height, width } of Array.from(rects)) {
    const el = document.createElementNS(NS, 'rect')
    el.setAttribute('x', String(left))
    el.setAttribute('y', String(top))
    el.setAttribute('height', String(height))
    el.setAttribute('width', String(width))
    el.setAttribute('rx', '2')
    g.append(el)
  }
  return g
}

/**
 * Which section holds a quote: the hinted sections first (where a cached CFI,
 * href or earlier placement says it is), then the rest in reading order.
 * `needle` and the section keys are letters-and-digits text (see matchKey).
 * Returns -1 when no section contains it.
 */
/**
 * For a quote no section contains whole: the section holding its longest
 * opening or closing run (see longestPartial). Hinted sections win ties.
 * Returns -1 when no section has a run long enough to trust.
 */
export async function findSectionPartial(
  needle: string,
  count: number,
  hinted: number[],
  keyOf: (index: number) => Promise<string> | string
): Promise<number> {
  let best = -1
  let bestLength = 0
  const order = [...hinted.filter((i) => i >= 0 && i < count), ...Array.from({ length: count }, (_, i) => i).filter((i) => !hinted.includes(i))]
  for (const index of order) {
    const hit = longestPartial(await keyOf(index), needle)
    if (hit && hit.length > bestLength) { best = index; bestLength = hit.length }
  }
  return best
}

export async function findSection(
  needle: string,
  count: number,
  hinted: number[],
  keyOf: (index: number) => Promise<string> | string
): Promise<number> {
  if (!needle) return -1
  for (const index of hinted) {
    if (index >= 0 && index < count && (await keyOf(index)).includes(needle)) return index
  }
  for (let index = 0; index < count; index++) {
    if (hinted.includes(index)) continue
    if ((await keyOf(index)).includes(needle)) return index
  }
  return -1
}

export interface AnnotationContext {
  view: () => View | null
  book: () => FoliateBook | null
  docHash: () => string
  post: (message: ReaderMessage) => void
  /** Spine index for an in-book href, or -1. */
  sectionIndexOf: (href: string | undefined) => number
}

export class AnnotationLayer {
  #ctx: AnnotationContext
  #items: PaintItem[] = []
  /** Which section each highlight was found in. */
  #assigned = new Map<string, number>()
  /** Letters-and-digits text of each section, for cheap containment checks. */
  #sectionKeys = new Map<number, string>()
  /** Keys currently drawn, per overlayer. */
  #drawn = new WeakMap<Overlayer, Set<string>>()
  #seq = 0

  constructor(ctx: AnnotationContext) {
    this.#ctx = ctx
  }

  /** Forget everything about the previous book. */
  reset(): void {
    this.#items = []
    this.#assigned.clear()
    this.#sectionKeys.clear()
    this.#seq++
  }

  /** Replace the set of highlights to show. */
  async setItems(items: PaintItem[]): Promise<void> {
    const seq = ++this.#seq
    this.#items = items
    await this.#place(seq)
    if (seq !== this.#seq) return // superseded while placing
    this.paintLoaded()
    const placed = items.filter((i) => this.#assigned.has(i.id)).map((i) => i.id)
    const unplaced = items.filter((i) => !this.#assigned.has(i.id)).map((i) => i.id)
    this.#ctx.post({ type: 'placement', placed, unplaced })
  }

  async #sectionKey(index: number): Promise<string> {
    const cached = this.#sectionKeys.get(index)
    if (cached !== undefined) return cached
    let key = ''
    try {
      const section = this.#ctx.book()?.sections[index]
      if (section?.createDocument) key = matchKey(textIndex(await section.createDocument()).text).key
    } catch { /* unreadable section: nothing can be placed in it */ }
    this.#sectionKeys.set(index, key)
    return key
  }

  /** Decide, for every highlight, which section holds its quote. */
  async #place(seq: number): Promise<void> {
    const book = this.#ctx.book()
    const view = this.#ctx.view()
    const live = new Set(this.#items.map((i) => i.id))
    for (const id of [...this.#assigned.keys()]) if (!live.has(id)) this.#assigned.delete(id)
    if (!book || !view) return
    // Fixed-layout pages have no overlay to draw on (see VENDORED.md): their
    // highlights are reported as unplaced rather than silently not shown.
    if (view.isFixedLayout) { this.#assigned.clear(); return }

    const count = book.sections.length
    for (const item of this.#items) {
      if (seq !== this.#seq) return
      const needle = matchKeyOnly(item.locator.quote.exact)
      if (!needle) { this.#assigned.delete(item.id); continue }
      // Where the locator says it is, first; then the rest in reading order.
      const hinted: number[] = []
      if (item.locator.cfi) {
        const r = view.resolveNavigation(item.locator.cfi)
        if (r && r.index >= 0 && r.index < count) hinted.push(r.index)
      }
      const byHref = this.#ctx.sectionIndexOf(item.locator.href)
      if (byHref !== -1 && !hinted.includes(byHref)) hinted.push(byHref)
      const previous = this.#assigned.get(item.id)
      if (previous !== undefined && !hinted.includes(previous)) hinted.push(previous)

      const keyOf = (index: number): Promise<string> => this.#sectionKey(index)
      let found = await findSection(needle, count, hinted, keyOf)
      // Not in the book whole: a highlight made on a rendering that ordered
      // the book's blocks differently. Draw the part the book does contain.
      if (found === -1) found = await findSectionPartial(needle, count, hinted, keyOf)
      if (found === -1) this.#assigned.delete(item.id)
      else this.#assigned.set(item.id, found)
    }
  }

  /** Draw on every section that is on screen now. */
  paintLoaded(): void {
    for (const c of this.#ctx.view()?.renderer.getContents() ?? []) this.paintSection(c.index)
  }

  /** Draw the highlights that belong to one loaded section. */
  paintSection(index: number): void {
    const content = this.#ctx.view()?.renderer.getContents().find((c) => c.index === index)
    const overlayer = content?.overlayer
    if (!content || !overlayer) return
    const before = this.#drawn.get(overlayer) ?? new Set<string>()
    for (const key of before) { try { overlayer.remove(key) } catch { /* already gone */ } }
    const now = new Set<string>()
    const mine = this.#items.filter((i) => this.#assigned.get(i.id) === index)
    if (mine.length) {
      const idx = textIndex(content.doc)
      for (const item of mine) {
        const range = this.#rangeIn(content.doc, idx, item.locator)
        if (!range) continue
        const key = KEY_PREFIX + item.id
        try {
          overlayer.add(key, range, fillRects, { color: item.color })
          now.add(key)
        } catch { /* a range that can't be measured is skipped, not fatal */ }
      }
    }
    this.#drawn.set(overlayer, now)
  }

  /** The Range for a locator inside a loaded section: CFI if it still matches, else the quote. */
  #rangeIn(doc: Document, idx: ReturnType<typeof textIndex>, locator: Locator): Range | null {
    const view = this.#ctx.view()
    if (locator.cfi && view) {
      try {
        const at = view.resolveNavigation(locator.cfi)?.anchor?.(doc)
        if (at && 'startContainer' in at && !at.collapsed && rangeMatchesQuote(at, locator.quote)
          && matchKeyOnly(at.toString()) === matchKeyOnly(locator.quote.exact)) return at
      } catch { /* stale CFI: fall through to the quote */ }
    }
    return findInIndexLoose(idx, locator.quote)?.range ?? null
  }

  /** The highlight id for an overlayer key, or null if the key isn't ours. */
  static idOf(key: string): string | null {
    return key.startsWith(KEY_PREFIX) ? key.slice(KEY_PREFIX.length) : null
  }

  // --- selection -------------------------------------------------------------

  /** Describe the current selection in a section document as a Locator + rect. */
  selectionIn(doc: Document, index: number): { locator: Locator; rect: Rect } | null {
    const sel = doc.getSelection()
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null
    const range = sel.getRangeAt(0)
    const locator = this.locatorFor(doc, index, range)
    return locator ? { locator, rect: rectInPage(doc, range.getBoundingClientRect()) } : null
  }

  /** A Locator for a range in a section document: its words, what surrounds them, and where they are. */
  locatorFor(doc: Document, index: number, range: Range): Locator | null {
    const exact = range.toString().replace(/\s+/g, ' ').trim()
    if (!exact) return null
    const locator: Locator = { docHash: this.#ctx.docHash(), quote: { exact } }
    const idx = textIndex(doc)
    const at = offsetsOf(idx, range)
    if (at) {
      const { prefix, suffix } = contextAround(idx.text, at.start, at.end)
      if (prefix.trim()) locator.quote.prefix = prefix
      if (suffix.trim()) locator.quote.suffix = suffix
    }
    const view = this.#ctx.view()
    const section = this.#ctx.book()?.sections[index]
    if (section && typeof section.id === 'string') locator.href = section.id
    try { if (view) locator.cfi = view.getCFI(index, range) } catch { /* no CFI: the quote is enough */ }
    return locator
  }
}

/** A rect measured inside a section document, in reader-page coordinates. */
export function rectInPage(doc: Document, rect: DOMRect): Rect {
  const frame = doc.defaultView?.frameElement
  const origin = frame ? frame.getBoundingClientRect() : { left: 0, top: 0 }
  return { x: origin.left + rect.left, y: origin.top + rect.top, width: rect.width, height: rect.height }
}
