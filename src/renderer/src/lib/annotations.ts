/**
 * Reading the annotation sidecar (`<full filename>.md`) in the renderer.
 *
 * The markdown file is the store — see resources/proread-notes.cjs, which is
 * how agents write it. This module only reads: parse the file, then resolve
 * each annotation's quote onto the document so viewers can paint it.
 *
 * Anchoring: the citation locates the block the highlight *starts* in; the
 * quote itself defines how far it runs. So a highlight spanning several blocks
 * needs no special syntax — we walk forward through blocks, consuming the
 * quote as we go.
 */

export interface Annotation {
  id: string
  color: string
  section: string
  quote: string
  cite: { hash: string; blockId: string } | null
  tags: string[]
  note: string
  /** Region highlights (figures, tables, equations) carry an explicit page +
   *  bbox instead of resolving through block text. Normalized against the
   *  pdf.js viewport at capture time, so they survive index changes. */
  region?: { page: number; bbox: [number, number, number, number] }
}

export const ANNOTATION_COLORS: Record<string, string> = {
  yellow: 'rgba(255, 213, 0, 0.38)',
  green: 'rgba(52, 199, 89, 0.32)',
  blue: 'rgba(0, 122, 255, 0.28)',
  pink: 'rgba(255, 45, 133, 0.26)',
  purple: 'rgba(175, 82, 222, 0.30)',
}

export function colorFor(name: string): string {
  return ANNOTATION_COLORS[name] || ANNOTATION_COLORS.yellow
}

/** Sidecar path for a document: full filename + `.md`. */
export function sidecarPathFor(docPath: string): string {
  return `${docPath}.md`
}

/**
 * Parse a sidecar. Mirrors the writer in resources/proread-notes.cjs and is
 * deliberately tolerant — unrecognised content is skipped, never an error,
 * because users hand-edit these files.
 */
export function parseSidecar(content: string): { source: string; hash: string; annotations: Annotation[] } {
  let source = ''
  let hash = ''
  let body = content

  const fm = content.match(/^---\n([\s\S]*?)\n---\n?/)
  if (fm) {
    for (const line of fm[1].split('\n')) {
      const m = line.match(/^(\w+):\s*(.*)$/)
      if (!m) continue
      if (m[1] === 'source') source = m[2].trim()
      if (m[1] === 'hash') hash = m[2].trim()
    }
    body = content.slice(fm[0].length)
  }

  const annotations: Annotation[] = []
  const lines = body.split('\n')
  let section = ''
  let i = 0
  while (i < lines.length) {
    const heading = lines[i].match(/^##\s+(.*)$/)
    if (heading) {
      section = heading[1].trim()
      i++
      continue
    }
    if (lines[i].startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i].startsWith('>')) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      const quote = quoteLines.join('\n').trim()

      let cite: Annotation['cite'] = null
      let tags: string[] = []
      let meta: any = {}
      if (i < lines.length && lines[i].includes('[cite:')) {
        const metaLine = lines[i]
        const c = metaLine.match(/\[cite:([a-f0-9]+):([A-Za-z0-9_\-!.]+)\]/)
        if (c) cite = { hash: c[1], blockId: c[2] }
        tags = (metaLine.match(/#[\w-]+/g) || []).map((t) => t.slice(1))
        const pr = metaLine.match(/<!--\s*pr:(\{.*?\})\s*-->/)
        if (pr) {
          try { meta = JSON.parse(pr[1]) } catch {}
        }
        i++
      }

      const noteLines: string[] = []
      while (i < lines.length && !lines[i].startsWith('>') && !/^##\s+/.test(lines[i])) {
        noteLines.push(lines[i])
        i++
      }

      annotations.push({
        id: meta.id || '',
        color: meta.c || 'yellow',
        section,
        quote,
        cite,
        tags,
        note: noteLines.join('\n').trim(),
        region: meta.r && typeof meta.r.p === 'number' && Array.isArray(meta.r.b)
          ? { page: meta.r.p, bbox: meta.r.b }
          : undefined,
      })
      continue
    }
    i++
  }
  return { source, hash, annotations }
}

/** Load and parse the sidecar for a document. Missing file → no annotations. */
export async function loadAnnotations(docPath: string): Promise<Annotation[]> {
  try {
    const content = await window.electronAPI.readTextFile(sidecarPathFor(docPath))
    return parseSidecar(content).annotations
  } catch {
    return []
  }
}

/**
 * Comparison key for matching a quote against index/DOM text. Ignores ALL
 * whitespace (survives reflow and block-join differences) and folds the
 * unicode variants that routinely differ between a rendered text layer and
 * the extracted index text: curly quotes/apostrophes, en/em dashes,
 * ligatures (ﬁ → fi, via NFKC), NBSP, and soft hyphens.
 */
export function normalizeForMatch(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'") // curly single quotes / prime
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"') // curly double quotes
    .replace(/[\u2010-\u2015\u2212]/g, '-') // hyphen/en/em dashes, minus
    .replace(/\u2026/g, '...') // ellipsis
    .replace(/\u00AD/g, '') // soft hyphen
    .replace(/\s+/g, '')
    .toLowerCase()
}

export interface IndexBlock {
  blockId: string
  text: string
  page?: number
  bbox?: [number, number, number, number]
  divId?: string
  chunkFile?: string
  chapter?: number
}

/**
 * The portion of a (possibly multi-block) quote that falls inside one block —
 * in normalized space, suitable for handing to a tight-rect matcher that
 * normalizes its input the same way. Returns:
 * - the raw quote when it fits inside the block (single-block case),
 * - the block's own text when the quote covers the whole block,
 * - the overlapping edge for start/end blocks (block tail that begins the
 *   quote / block head that ends it),
 * - null when there's no meaningful overlap (caller falls back to the bbox).
 */
export function quoteOverlapForBlock(quote: string, blockText: string): string | null {
  const q = normalizeForMatch(quote)
  const t = normalizeForMatch(blockText)
  if (!q || !t) return null
  if (t.includes(q)) return quote
  if (q.includes(t)) return t
  const maxK = Math.min(t.length, q.length)
  // Start block: its ending characters begin the quote.
  for (let k = maxK; k >= 8; k--) {
    if (q.startsWith(t.slice(t.length - k))) return t.slice(t.length - k)
  }
  // End block: its opening characters end the quote.
  for (let k = maxK; k >= 8; k--) {
    if (q.endsWith(t.slice(0, k))) return t.slice(0, k)
  }
  return null
}

/** Does this block plausibly contain the start of the quote? */
function blockAnchorsQuote(blockText: string, quote: string): boolean {
  const t = normalizeForMatch(blockText)
  if (!t || !quote) return false
  if (t.includes(quote.slice(0, Math.min(16, quote.length)))) return true
  // Quote may start in the block's tail and continue into the next block.
  const maxK = Math.min(t.length, quote.length, 80)
  for (let k = maxK; k >= 8; k--) {
    if (quote.startsWith(t.slice(-k))) return true
  }
  return false
}

/** Minimum normalized length for placing a quote that has no [cite:] id. */
const MIN_UNCITED_QUOTE_CHARS = 24

/**
 * Which blocks does this annotation cover? Starts at the cited block and walks
 * forward while the quote is still being consumed, so multi-block highlights
 * resolve without any range syntax in the file.
 */
export function blocksForAnnotation(annotation: Annotation, blocks: IndexBlock[]): IndexBlock[] {
  // A hand-written entry (quote, no [cite:] line) has no id to start from,
  // but the quote alone is enough to locate it below — the EPUB painter
  // already shows such entries, so PDFs shouldn't silently drop them.
  // With no id, placement rests on content alone — so require a quote long
  // enough to be distinctive; a short phrase ("the model") would otherwise
  // paint the first block anywhere in the document that happens to contain it.
  const quote = normalizeForMatch(annotation.quote)
  if (!annotation.cite && quote.length < MIN_UNCITED_QUOTE_CHARS) return []
  let startIdx = annotation.cite ? blocks.findIndex((b) => b.blockId === annotation.cite!.blockId) : -1
  // Re-indexing renumbers blocks (segmentation changes shift every id after
  // them), so the recorded blockId can point at the wrong block — or at
  // nothing. The quote is the durable anchor: when the id-resolved block
  // doesn't actually hold the quote's start, re-locate it by content.
  if (quote && (startIdx === -1 || !blockAnchorsQuote(blocks[startIdx].text || '', quote))) {
    const relocated = blocks.findIndex((b) => blockAnchorsQuote(b.text || '', quote))
    if (relocated !== -1) startIdx = relocated
  }
  if (startIdx === -1) return []

  if (!quote) return [blocks[startIdx]]

  const start = blocks[startIdx]
  const startText = normalizeForMatch(start.text || '')
  // Fits inside the starting block — the common case.
  if (startText.includes(quote)) return [start]

  // Otherwise consume forward until the quote is covered. The tail of the
  // start block should be a prefix of the quote; keep taking blocks while
  // they continue matching it.
  const covered: IndexBlock[] = [start]
  let consumed = 0
  const startTail = startText.slice(Math.max(0, startText.length - quote.length))
  for (let k = 0; k < startTail.length; k++) {
    if (quote.startsWith(startTail.slice(k))) {
      consumed = startTail.length - k
      break
    }
  }
  if (consumed === 0) return [start] // quote doesn't line up; highlight the anchor only

  for (let i = startIdx + 1; i < blocks.length && consumed < quote.length; i++) {
    const next = normalizeForMatch(blocks[i].text || '')
    if (!next) continue
    const remaining = quote.slice(consumed)
    if (!remaining) break
    if (remaining.startsWith(next) || next.startsWith(remaining)) {
      covered.push(blocks[i])
      consumed += next.length
    } else {
      break
    }
  }
  if (consumed >= quote.length * 0.9) return covered

  // The strict walk stalled well short of the quote's end — the signature of
  // a selection crossing a page boundary, where running heads, page numbers,
  // and footnotes sit between the body blocks in the index (often in a
  // different order than the visual selection). Recover by locating the
  // block where the quote ENDS and covering the whole start..end range.
  const searchEnd = Math.min(blocks.length, startIdx + 500)
  let endIdx = -1
  outer: for (const len of [80, 48, 24, 12]) {
    const tail = quote.slice(-len)
    if (tail.length < Math.min(len, 8)) continue
    for (let j = startIdx + 1; j < searchEnd; j++) {
      const t = normalizeForMatch(blocks[j].text || '')
      if (t && t.includes(tail)) { endIdx = j; break outer }
    }
  }
  if (endIdx === -1) {
    // Quote ends just inside a block: the block's opening chars are a suffix
    // of the quote.
    outer2: for (let j = startIdx + 1; j < searchEnd; j++) {
      const t = normalizeForMatch(blocks[j].text || '')
      if (!t) continue
      const maxK = Math.min(t.length, quote.length, 80)
      for (let k = maxK; k >= 8; k--) {
        if (quote.endsWith(t.slice(0, k))) { endIdx = j; break outer2 }
      }
    }
  }
  // Cap the recovered range so a coincidental tail match deep in the
  // document can't paint hundreds of blocks.
  if (endIdx !== -1 && endIdx - startIdx <= 200) {
    return blocks.slice(startIdx, endIdx + 1)
  }
  return covered
}


/**
 * Paint a quote inside a DOM subtree, wrapping the matched characters in
 * <mark>. Handles quotes that span multiple elements, which is the normal
 * case: block text in the index is the *stripped concatenation* of a block's
 * text nodes, so a quote taken from it rarely lines up with any single node.
 *
 * Matching ignores whitespace entirely on both sides, which makes it immune to
 * reflow and to the difference between the index's concatenation and the
 * rendered markup. Returns true if anything was painted.
 */
export function paintQuote(
  scope: Element,
  quote: string,
  attrs: { id: string; color: string }
): boolean {
  const needle = quote.replace(/\s+/g, '').toLowerCase()
  if (!needle) return false

  // Flatten the subtree's text, remembering where each kept character came from.
  const chars: Array<{ node: Text; offset: number }> = []
  let flat = ''
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  let node: Text | null
  while ((node = walker.nextNode() as Text | null)) {
    if (node.parentElement?.closest('mark[data-annotation-id]')) continue
    const text = node.textContent || ''
    for (let i = 0; i < text.length; i++) {
      if (/\s/.test(text[i])) continue
      flat += text[i].toLowerCase()
      chars.push({ node, offset: i })
    }
  }

  const at = flat.indexOf(needle)
  if (at === -1) return false
  const slice = chars.slice(at, at + needle.length)
  if (!slice.length) return false

  // Group the matched characters by their text node, then wrap each run.
  // Reverse order so splitText offsets stay valid as we mutate.
  const runs = new Map<Text, { start: number; end: number }>()
  for (const c of slice) {
    const run = runs.get(c.node)
    if (!run) runs.set(c.node, { start: c.offset, end: c.offset + 1 })
    else {
      run.start = Math.min(run.start, c.offset)
      run.end = Math.max(run.end, c.offset + 1)
    }
  }

  let painted = false
  for (const [textNode, run] of Array.from(runs.entries()).reverse()) {
    try {
      let target = textNode
      if (run.start > 0) target = target.splitText(run.start)
      const length = run.end - run.start
      if (target.length > length) target.splitText(length)
      const mark = document.createElement('mark')
      mark.setAttribute('data-annotation-id', attrs.id)
      mark.setAttribute('data-annotation-color', attrs.color)
      mark.style.background = colorFor(attrs.color)
      mark.style.color = 'inherit'
      mark.style.borderRadius = '2px'
      target.parentNode?.replaceChild(mark, target)
      mark.appendChild(target)
      painted = true
    } catch {
      // Leave the DOM untouched if a node can't be split cleanly.
    }
  }
  return painted
}
