/**
 * PDF indexer built on pdf.js, replacing scripts/index_pdf.py (PyMuPDF).
 *
 * Two reasons to move: PyMuPDF is AGPL, and shelling out to the user's python3
 * means PDF indexing fails on any machine that doesn't happen to have PyMuPDF
 * installed — which is every fresh install.
 *
 * The hard part is that PyMuPDF hands back paragraph-level *blocks*, while
 * pdf.js hands back raw positioned text runs. Grouping runs into lines, and
 * lines into paragraphs, is done here. Output format is byte-compatible with
 * the Python indexer: same blocks.json fields, same searchable_index.txt
 * layout, same normalized bboxes — so citations, the viewer's highlight
 * overlay, and the agent-facing index all keep working unchanged.
 */

import * as fs from 'fs'
import * as fsp from 'fs/promises'
import * as path from 'path'
import { getFileHashAsync } from './epub-indexer'
import { indexDocument } from './search-index'
import { assignContentIds, updateCrosswalk, readOldBlocks } from './block-id'

export interface PdfBlock {
  blockId: string
  page: number
  text: string
  bbox: [number, number, number, number] | null
  size: number | null
  bold: boolean
}

/**
 * A positioned text run. Text is not always horizontal — scanned books and
 * sideways figures carry a rotation in the transform — so each run is kept in
 * two frames: `u`/`v` are along/across its own reading direction (grouping and
 * ordering happen there), while `px*`/`py*` is the axis-aligned page box used
 * for the highlight rectangle.
 */
interface Run {
  text: string
  u0: number
  u1: number
  v: number
  px0: number
  py0: number
  px1: number
  py1: number
  size: number
  bold: boolean
  rot: number
}

interface Line {
  runs: Run[]
  text: string
  u0: number
  u1: number
  v0: number
  v1: number
  px0: number
  py0: number
  px1: number
  py1: number
  size: number
  bold: boolean
}

/** An unreadable PDF won't become readable on retry — the host caches these. */
export class PdfUnreadableError extends Error {}

let pdfjsPromise: Promise<any> | null = null
async function loadPdfjs(): Promise<any> {
  if (!pdfjsPromise) {
    // The legacy build is the one that runs outside a browser. Importing it
    // lazily keeps startup cheap for anyone who never opens a PDF.
    pdfjsPromise = import('pdfjs-dist/legacy/build/pdf.mjs')
  }
  return pdfjsPromise
}

/**
 * pdf.js's own data files, from the installed package (inside app.asar in the
 * packaged app; Electron's fs reads there). Without them, text in CID fonts
 * (CJK, many older PDFs) comes out garbled or empty, and PDFs that don't embed
 * the standard 14 fonts (Times, Helvetica, Courier…) get guessed glyph widths,
 * so word positions drift.
 */
let dataOptions: { cMapUrl: string; cMapPacked: boolean; standardFontDataUrl: string } | null = null
function pdfjsDataOptions(): { cMapUrl?: string; cMapPacked?: boolean; standardFontDataUrl?: string } {
  if (!dataOptions) {
    try {
      const dir = path.dirname(require.resolve('pdfjs-dist/package.json'))
      dataOptions = {
        cMapUrl: path.join(dir, 'cmaps') + path.sep,
        cMapPacked: true,
        standardFontDataUrl: path.join(dir, 'standard_fonts') + path.sep,
      }
    } catch {
      return {}
    }
  }
  return dataOptions
}

/**
 * pdf.js reports a font name like "g_d0_f3"; the real name lives in the style
 * entry. Bold is inferred from the name, which is what viewers do — there is
 * no bold flag in the text layer.
 */
function isBoldFont(styles: any, fontName: string): boolean {
  const family = String(styles?.[fontName]?.fontFamily || '')
  return /bold|black|heavy|semibold|demibold/i.test(family) || /bold/i.test(fontName)
}

/** Collect the text runs on one page, in both the reading and page frames. */
async function pageRuns(page: any, pdfjs: any): Promise<{ runs: Run[]; width: number; height: number }> {
  const viewport = page.getViewport({ scale: 1 })
  const width = viewport.width
  const height = viewport.height
  const content = await page.getTextContent()
  const styles = content.styles || {}

  const runs: Run[] = []
  for (const item of content.items) {
    const text = String(item.str || '')
    if (!text.trim()) continue

    // Compose with the viewport transform rather than reading the raw PDF-space
    // matrix: that is what applies the page's /Rotate and cropbox offset. Using
    // raw coordinates puts text off-page on any rotated or cropped page.
    const m = pdfjs.Util.transform(viewport.transform, item.transform || [1, 0, 0, 1, 0, 0])
    const [a, b, c, d, e, f] = m

    // The glyph advance runs along (a, b); the em box is spanned by (c, d).
    const size = Math.hypot(c, d) || item.height || 0
    if (!size) continue
    const theta = Math.atan2(b, a)
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    // item.width is an advance in text space, so it scales with the transform.
    const advance = (item.width || 0) * Math.hypot(a, b) / (Math.hypot(item.transform[0], item.transform[1]) || 1)

    // Reading frame: u along the text, v across it and increasing downward.
    // Viewport space already has y pointing down, so no extra flip is needed.
    const u = e * cos + f * sin
    const v = -e * sin + f * cos

    // Page frame: the axis-aligned box of the run's four corners. On screen the
    // ascent direction is (sin, -cos).
    //
    // Use the font's real ascent/descent when pdf.js reports them: a fixed
    // 0.8/0.2 guess is wrong by half on documents whose fonts carry a tall em
    // box, and that shows up directly as a citation highlight that clips the
    // text it is pointing at.
    const style = styles[item.fontName] || {}
    const ascent = typeof style.ascent === 'number' && style.ascent > 0 ? style.ascent : 0.8
    const descent = typeof style.descent === 'number' && style.descent < 0 ? style.descent : -0.2
    const xs: number[] = []
    const ys: number[] = []
    for (const along of [0, advance]) {
      for (const across of [descent * size, ascent * size]) {
        xs.push(e + cos * along + sin * across)
        ys.push(f + sin * along - cos * across)
      }
    }

    runs.push({
      text,
      u0: u,
      u1: u + advance,
      v,
      px0: Math.min(...xs),
      px1: Math.max(...xs),
      py0: Math.min(...ys),
      py1: Math.max(...ys),
      size,
      bold: isBoldFont(styles, item.fontName),
      // Bucket by quarter turn: differently oriented text never belongs to the
      // same line, however close it sits on the page.
      rot: ((Math.round(theta / (Math.PI / 2)) % 4) + 4) % 4,
    })
  }
  return { runs, width, height }
}

/**
 * Layout analysis ported from pdfminer.six (MIT, (c) Yusuke Shinyama and
 * contributors) - `LTLayoutContainer.group_objects` and `group_textlines` in
 * pdfminer/layout.py, with its default LAParams.
 *
 * Worth porting rather than inventing heuristics: it decides membership from
 * *box overlap and edge alignment* rather than baseline equality, which is why
 * it copes with OCR baseline drift and mixed font sizes. pdfminer works on
 * individual characters; pdf.js hands back multi-character runs, so wherever
 * the original uses a character's width this uses the run's mean character
 * width, which is the same quantity per glyph.
 */
const LAPARAMS = {
  lineOverlap: 0.5,
  charMargin: 2.0,
  lineMargin: 0.5,
  wordMargin: 0.1,
}

/** Mean width of one character in a run - pdfminer's per-char `width`. */
function charWidth(run: Run): number {
  return (run.u1 - run.u0) / Math.max(1, run.text.length)
}

function runTop(run: Run): number {
  return run.v - run.size * 0.8
}
function runBottom(run: Run): number {
  return run.v + run.size * 0.2
}

/** pdfminer's `voverlap`: the amount of overlap, or 0 when disjoint. */
function overlapAmount(a0: number, a1: number, b0: number, b1: number): number {
  if (b0 <= a1 && a0 <= b1) return Math.min(Math.abs(a0 - b1), Math.abs(a1 - b0))
  return 0
}

/** pdfminer's `hdistance`: 0 when the ranges overlap, else the gap. */
function gapBetween(a0: number, a1: number, b0: number, b1: number): number {
  if (b0 <= a1 && a0 <= b1) return 0
  return Math.min(Math.abs(a0 - b1), Math.abs(a1 - b0))
}

/**
 * Runs to lines, following `group_objects`. Two consecutive runs share a line
 * when they overlap vertically by more than half the smaller height and sit
 * within `charMargin` character widths of each other.
 */
function laparamsLines(runs: Run[]): Line[] {
  const lines: Line[] = []
  let current: Run[] = []

  for (const run of runs) {
    if (!current.length) {
      current = [run]
      continue
    }
    const prev = current[current.length - 1]
    const overlap = overlapAmount(runTop(prev), runBottom(prev), runTop(run), runBottom(run))
    const halign =
      overlap > Math.min(prev.size, run.size) * LAPARAMS.lineOverlap &&
      gapBetween(prev.u0, prev.u1, run.u0, run.u1) <
        Math.max(charWidth(prev), charWidth(run)) * LAPARAMS.charMargin

    if (halign) current.push(run)
    else {
      lines.push(assembleLaparamsLine(current))
      current = [run]
    }
  }
  if (current.length) lines.push(assembleLaparamsLine(current))
  return lines
}

/** Joins a line's runs, inserting spaces per pdfminer's `word_margin` rule. */
function assembleLaparamsLine(input: Run[]): Line {
  const runs = [...input].sort((a, b) => a.u0 - b.u0)
  let text = ''
  let prevU1 = -Infinity
  for (const run of runs) {
    const margin = LAPARAMS.wordMargin * Math.max(charWidth(run), run.size)
    if (prevU1 < run.u0 - margin && text && !/\s$/.test(text) && !/^\s/.test(run.text)) {
      text += ' '
    }
    text += run.text
    prevU1 = run.u1
  }
  return {
    runs,
    text: text.replace(/\s+/g, ' ').trim(),
    u0: Math.min(...runs.map((r) => r.u0)),
    u1: Math.max(...runs.map((r) => r.u1)),
    v0: Math.min(...runs.map(runTop)),
    v1: Math.max(...runs.map(runBottom)),
    px0: Math.min(...runs.map((r) => r.px0)),
    px1: Math.max(...runs.map((r) => r.px1)),
    py0: Math.min(...runs.map((r) => r.py0)),
    py1: Math.max(...runs.map((r) => r.py1)),
    size: runs[0].size,
    bold: runs[0].bold,
  }
}

/**
 * Re-merge same-baseline line fragments that `laparamsLines` split.
 *
 * pdfminer's charMargin (2 character widths) assumes per-character objects;
 * pdf.js hands back word-level runs, so a *justified* line whose word gaps
 * are stretched past that threshold shatters into one "line" per word. Those
 * fragments then union into a block whose v-sorted text is word salad — the
 * scrambled-index bug on designed newsletter layouts (dense footnotes etc.).
 *
 * A candidate joins a chain when it overlaps the chain vertically by more
 * than half the smaller height and the horizontal gap is at most 1.5× the
 * smaller font size (~4-6 spaces). A chain is only *committed* when it has
 * at least four members: word-shatter produces many fragments per visual
 * line, whereas a body line meeting a sidebar or a table cell meeting its
 * neighbor produces two — merging those would glue unrelated columns
 * together, so short chains are left exactly as they were.
 */
const FRAGMENT_MERGE_MIN_CHAIN = 4

function mergeLineFragments(lines: Line[]): Line[] {
  if (lines.length < FRAGMENT_MERGE_MIN_CHAIN) return lines
  const sorted = [...lines].sort((a, b) => a.v0 - b.v0 || a.u0 - b.u0)
  const used = new Array(sorted.length).fill(false)
  const out: Line[] = []
  for (let i = 0; i < sorted.length; i++) {
    if (used[i]) continue
    used[i] = true
    const chain: Line[] = [sorted[i]]
    for (;;) {
      const cur = chain[chain.length - 1]
      let best = -1
      let bestGap = Infinity
      for (let j = 0; j < sorted.length; j++) {
        if (used[j]) continue
        const o = sorted[j]
        const voverlap = overlapAmount(cur.v0, cur.v1, o.v0, o.v1)
        if (voverlap <= Math.min(cur.v1 - cur.v0, o.v1 - o.v0) * 0.5) continue
        if (o.u0 < cur.u1 - 1) continue // rightward only (tiny overlap tolerated)
        const gap = o.u0 - cur.u1
        if (gap > Math.min(cur.size, o.size) * 1.5) continue
        if (gap < bestGap) { bestGap = gap; best = j }
      }
      if (best < 0) break
      used[best] = true
      chain.push(sorted[best])
    }
    if (chain.length >= FRAGMENT_MERGE_MIN_CHAIN) {
      out.push(assembleLaparamsLine(chain.flatMap((l) => l.runs)))
    } else {
      out.push(...chain)
    }
  }
  return out
}

/**
 * Lines to paragraphs, following `group_textlines`. A line joins another when
 * they are within `lineMargin` line-heights, are the same height, and share a
 * left, right, or centre edge. Requiring an aligned edge is what keeps two
 * columns apart - proximity alone would merge them.
 */
function laparamsBlocks(lines: Line[]): Line[][] {
  const parent = lines.map((_, i) => i)
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const union = (a: number, b: number) => {
    const ra = find(a)
    const rb = find(b)
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb)
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const height = line.v1 - line.v0
    const d = LAPARAMS.lineMargin * height
    for (let j = i + 1; j < lines.length; j++) {
      const other = lines[j]
      // Inside the search band, per find_neighbors' plane query.
      if (other.v1 < line.v0 - d || other.v0 > line.v1 + d) continue
      if (other.u1 < line.u0 || other.u0 > line.u1) continue
      if (Math.abs(other.v1 - other.v0 - height) > d) continue
      const leftAligned = Math.abs(other.u0 - line.u0) <= d
      const rightAligned = Math.abs(other.u1 - line.u1) <= d
      const centreAligned = Math.abs((other.u0 + other.u1) / 2 - (line.u0 + line.u1) / 2) <= d
      if (leftAligned || rightAligned || centreAligned) union(i, j)
    }
  }

  const groups = new Map<number, Line[]>()
  for (let i = 0; i < lines.length; i++) {
    const root = find(i)
    if (!groups.has(root)) groups.set(root, [])
    groups.get(root)!.push(lines[i])
  }
  return [...groups.values()].map((g) => g.sort((a, b) => a.v0 - b.v0 || a.u0 - b.u0))
}

/**
 * Paragraph ordering, ported from pdfminer.six `group_textboxes` with
 * boxes_flow = 0.5.
 *
 * Boxes are merged pairwise, closest first, where "closest" is the area the
 * pair's bounding rectangle adds beyond the two boxes themselves — a measure
 * that prefers boxes stacked in a column over boxes merely near each other.
 * A pair is deferred while any third box sits between them, which is what
 * stops a group from reaching across a column gutter. The resulting tree is
 * then flattened, sorting each node's children top-left to bottom-right.
 */
const BOXES_FLOW = 0.5

// group_textboxes is O(n^2) in boxes per page and pushes a new pair for every
// merge. Pages that segment into thousands of boxes are pathological (dense
// tables, figure soup); ordering those by the simple top-left rule is a much
// better trade than stalling the whole book.
const MAX_BOXES_FOR_GROUPING = 400

interface OrderNode {
  id: number
  u0: number
  u1: number
  v0: number
  v1: number
  children: OrderNode[] | null
  block: Line[] | null
}

function nodeArea(n: OrderNode): number {
  return (n.u1 - n.u0) * (n.v1 - n.v0)
}

/** pdfminer's `dist`: bounding-rectangle area less both boxes' areas. */
function pairDistance(a: OrderNode, b: OrderNode): number {
  const u0 = Math.min(a.u0, b.u0)
  const v0 = Math.min(a.v0, b.v0)
  const u1 = Math.max(a.u1, b.u1)
  const v1 = Math.max(a.v1, b.v1)
  return (u1 - u0) * (v1 - v0) - nodeArea(a) - nodeArea(b)
}

/** pdfminer's `isany`: is a third box inside the pair's bounding rectangle? */
function anyBetween(a: OrderNode, b: OrderNode, active: Set<OrderNode>): boolean {
  const u0 = Math.min(a.u0, b.u0)
  const v0 = Math.min(a.v0, b.v0)
  const u1 = Math.max(a.u1, b.u1)
  const v1 = Math.max(a.v1, b.v1)
  for (const other of active) {
    if (other === a || other === b) continue
    if (other.u1 > u0 && other.u0 < u1 && other.v1 > v0 && other.v0 < v1) return true
  }
  return false
}

/**
 * Left-to-right, top-to-bottom key. pdfminer sorts in y-up PDF space; `v`
 * increases downward here, so the vertical term's sign is flipped.
 */
function flowKey(n: OrderNode): number {
  return (1 - BOXES_FLOW) * n.u0 + (1 + BOXES_FLOW) * (n.v0 + n.v1)
}

function laparamsOrder(blocks: Line[][]): Line[][] {
  if (blocks.length <= 1) return blocks

  let nextId = 0
  const makeLeaf = (block: Line[]): OrderNode => ({
    id: nextId++,
    u0: Math.min(...block.map((l) => l.u0)),
    u1: Math.max(...block.map((l) => l.u1)),
    v0: Math.min(...block.map((l) => l.v0)),
    v1: Math.max(...block.map((l) => l.v1)),
    children: null,
    block,
  })
  const leaves = blocks.map(makeLeaf)

  if (leaves.length > MAX_BOXES_FOR_GROUPING) {
    return [...leaves].sort((a, b) => flowKey(a) - flowKey(b)).map((n) => n.block!)
  }

  // A binary heap, as in the original: scanning a list for the cheapest pair
  // instead makes this cubic, and a 200-page book takes longer to order than
  // PyMuPDF takes to parse it outright.
  interface Pair {
    deferred: boolean
    dist: number
    a: OrderNode
    b: OrderNode
  }
  // Undeferred wins ties, matching the heap's ordering on its leading boolean.
  const cheaper = (p: Pair, q: Pair): boolean =>
    p.dist !== q.dist ? p.dist < q.dist : !p.deferred && q.deferred

  const heap: Pair[] = []
  const heapPush = (pair: Pair) => {
    heap.push(pair)
    let i = heap.length - 1
    while (i > 0) {
      const parentIdx = (i - 1) >> 1
      if (!cheaper(heap[i], heap[parentIdx])) break
      ;[heap[i], heap[parentIdx]] = [heap[parentIdx], heap[i]]
      i = parentIdx
    }
  }
  const heapPop = (): Pair | undefined => {
    if (!heap.length) return undefined
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let smallest = i
        if (l < heap.length && cheaper(heap[l], heap[smallest])) smallest = l
        if (r < heap.length && cheaper(heap[r], heap[smallest])) smallest = r
        if (smallest === i) break
        ;[heap[i], heap[smallest]] = [heap[smallest], heap[i]]
        i = smallest
      }
    }
    return top
  }

  const pushPair = (a: OrderNode, b: OrderNode) =>
    heapPush({ deferred: false, dist: pairDistance(a, b), a, b })

  for (let i = 0; i < leaves.length; i++) {
    for (let j = i + 1; j < leaves.length; j++) pushPair(leaves[i], leaves[j])
  }

  const active = new Set(leaves)
  const merged = new Set<number>()

  for (;;) {
    const pair = heapPop()
    if (!pair) break
    if (merged.has(pair.a.id) || merged.has(pair.b.id)) continue

    if (!pair.deferred && anyBetween(pair.a, pair.b, active)) {
      pair.deferred = true
      heapPush(pair)
      continue
    }

    const group: OrderNode = {
      id: nextId++,
      u0: Math.min(pair.a.u0, pair.b.u0),
      u1: Math.max(pair.a.u1, pair.b.u1),
      v0: Math.min(pair.a.v0, pair.b.v0),
      v1: Math.max(pair.a.v1, pair.b.v1),
      children: [pair.a, pair.b],
      block: null,
    }
    active.delete(pair.a)
    active.delete(pair.b)
    merged.add(pair.a.id)
    merged.add(pair.b.id)
    for (const other of active) pushPair(group, other)
    active.add(group)
  }

  // Flatten: sort each node's children into reading order, emit leaves.
  const out: Line[][] = []
  const walk = (node: OrderNode) => {
    if (!node.children) {
      if (node.block) out.push(node.block)
      return
    }
    for (const child of [...node.children].sort((a, b) => flowKey(a) - flowKey(b))) walk(child)
  }
  for (const root of [...active].sort((a, b) => flowKey(a) - flowKey(b))) walk(root)
  return out
}

/** The page-frame box a group of lines occupies, for citation highlighting. */
function boxFor(lines: Line[]): {
  lines: Line[]
  x0: number
  y0: number
  x1: number
  y1: number
  centerX: number
  centerY: number
  width: number
} {
  return {
    lines,
    x0: Math.min(...lines.map((l) => l.px0)),
    x1: Math.max(...lines.map((l) => l.px1)),
    y0: Math.min(...lines.map((l) => l.py0)),
    y1: Math.max(...lines.map((l) => l.py1)),
    centerX: 0,
    centerY: 0,
    width: 0,
  }
}
/** Test/debug hook: the pipeline's intermediate stages for one page. */
export async function debugExtractPage(pdfPath: string, pageNum: number): Promise<{
  runs: Run[]
  stages: Array<{ rot: number; lines: Line[]; blocks: Line[][]; ordered: Line[][] }>
}> {
  const pdfjs = await loadPdfjs()
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(await fsp.readFile(pdfPath)),
    useSystemFonts: true,
    disableFontFace: true,
    isEvalSupported: false,
    ...pdfjsDataOptions(),
  }).promise
  const page = await doc.getPage(pageNum)
  const { runs } = await pageRuns(page, pdfjs)
  const byRotation = new Map<number, Run[]>()
  for (const run of runs) {
    if (!byRotation.has(run.rot)) byRotation.set(run.rot, [])
    byRotation.get(run.rot)!.push(run)
  }
  const stages: Array<{ rot: number; lines: Line[]; blocks: Line[][]; ordered: Line[][] }> = []
  for (const [rot, rs] of byRotation) {
    const lines = mergeLineFragments(laparamsLines(rs))
    const blocks = laparamsBlocks(lines)
    stages.push({ rot, lines, blocks, ordered: laparamsOrder(blocks) })
  }
  try { await doc.destroy() } catch {}
  return { runs, stages }
}

export async function extractPdfBlocks(
  pdfPath: string,
  onProgress?: (status: string) => void,
  budgetMs?: number
): Promise<{ blocks: PdfBlock[]; pageCount: number }> {
  const deadline = budgetMs ? Date.now() + budgetMs : Infinity
  const pdfjs = await loadPdfjs()

  let doc: any
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(await fsp.readFile(pdfPath)),
      useSystemFonts: true,
      // No canvas in the main process: we only ever read the text layer.
      disableFontFace: true,
      isEvalSupported: false,
      ...pdfjsDataOptions(),
    }).promise
  } catch (err: any) {
    throw new PdfUnreadableError(`PDF is corrupted or unreadable: ${err?.message || err}`)
  }

  const blocks: PdfBlock[] = []
  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      // In-process work can't be killed from outside, so the budget is checked
      // here. Whatever was extracted so far is kept — a partial index of a
      // huge book beats none at all.
      if (Date.now() > deadline) {
        console.error(
          `[index] budget exhausted after page ${pageNum - 1}/${doc.numPages}, keeping ${blocks.length} blocks: ${pdfPath}`
        )
        break
      }

      let page: any
      try {
        page = await doc.getPage(pageNum)
      } catch {
        continue // A single broken page shouldn't lose the rest of the book.
      }

      try {
        const { runs, width, height } = await pageRuns(page, pdfjs)

        // Group each orientation separately: upright body text and a sideways
        // caption share a page but never a paragraph. Upright text first, then
        // the rest, so a rotated stamp can't push the body text down the page.
        const byRotation = new Map<number, Run[]>()
        for (const run of runs) {
          if (!byRotation.has(run.rot)) byRotation.set(run.rot, [])
          byRotation.get(run.rot)!.push(run)
        }
        const rotations = [...byRotation.keys()].sort((a, b) => a - b)

        const positioned: Array<{
          lines: Line[]
          x0: number
          y0: number
          x1: number
          y1: number
          centerX: number
          centerY: number
          width: number
        }> = []

        for (const rot of rotations) {
          const lines = mergeLineFragments(laparamsLines(byRotation.get(rot)!))
          for (const group of laparamsOrder(laparamsBlocks(lines))) {
            positioned.push(boxFor(group))
          }
        }

        for (const item of positioned) {
          const text = item.lines
            .map((l) => l.text)
            .join(' ')
            .replace(/\s+/g, ' ')
            .trim()
          if (!text) continue

          const bbox: [number, number, number, number] | null =
            width > 0 && height > 0
              ? [
                  round4(item.x0 / width),
                  round4(item.y0 / height),
                  round4((item.x1 - item.x0) / width),
                  round4((item.y1 - item.y0) / height),
                ]
              : null

          blocks.push({
            blockId: `pdf-block-${blocks.length}`,
            page: pageNum,
            text,
            bbox,
            size: item.lines[0].size ? Math.round(item.lines[0].size * 100) / 100 : null,
            bold: item.lines[0].bold,
          })
        }
      } finally {
        try { page.cleanup() } catch {}
      }

      if (pageNum % 25 === 0) onProgress?.(`extracted ${pageNum}/${doc.numPages} pages`)
    }
  } finally {
    try { await doc.destroy() } catch {}
  }

  return { blocks, pageCount: doc.numPages }
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}

function buildSearchableIndex(blocks: PdfBlock[]): string {
  const lines: string[] = []
  for (const block of blocks) {
    const bbox = block.bbox ? JSON.stringify(block.bbox) : 'null'
    lines.push(`block_id:${block.blockId} page:${block.page} bbox:${bbox}`)
    lines.push(block.text)
    lines.push('')
  }
  return lines.join('\n')
}

// Bumped when the extractor changes in a way that makes an existing index
// stale. Indexes written by the PyMuPDF era carry no version, so they are
// rebuilt on first sight — their block ids and boxes come from a different
// algorithm and would disagree with anything indexed since.
// Version 4 is a PURE ID-scheme bump: extraction is byte-identical to v3,
// only blockIds changed from ordinals to content hashes (see block-id.ts),
// which is what lets the v3→v4 crosswalk match every block positionally.
// Never bundle an extraction change into an ID-scheme bump.
export const INDEXER_VERSION = 4

/**
 * Whether an existing index was written by the current extractor. The status
 * cache in indexer.ts short-circuits before indexPdf runs, so it has to ask.
 */
export function pdfIndexIsCurrent(indexDir: string): boolean {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(indexDir, 'metadata.json'), 'utf-8'))
    return meta.indexerVersion === INDEXER_VERSION
  } catch {
    return false
  }
}

export async function indexPdf(
  rootDir: string,
  pdfPath: string,
  onProgress?: (status: string) => void,
  budgetMs?: number
): Promise<{ alreadyIndexed: boolean; blockCount: number }> {
  if (!fs.existsSync(pdfPath)) throw new Error(`File not found: ${pdfPath}`)

  const fileHash = await getFileHashAsync(pdfPath)
  const indexDir = path.join(rootDir, '.proread', 'indexes', fileHash)
  const metaPath = path.join(indexDir, 'metadata.json')

  const stat = fs.statSync(pdfPath)
  const mtime = stat.mtimeMs / 1000 // Python's st_mtime is seconds
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
      if (meta.fileMtime === mtime && meta.indexerVersion === INDEXER_VERSION) {
        return { alreadyIndexed: true, blockCount: 0 }
      }
    } catch {}
  }

  onProgress?.('extracting text')
  const { blocks } = await extractPdfBlocks(pdfPath, onProgress, budgetMs)
  onProgress?.(`extracted ${blocks.length} blocks`)
  assignContentIds(blocks)
  // Old citations keep resolving via the crosswalk; user files stay untouched.
  updateCrosswalk(indexDir, readOldBlocks(indexDir), blocks)

  fs.mkdirSync(indexDir, { recursive: true })
  fs.writeFileSync(path.join(indexDir, 'searchable_index.txt'), buildSearchableIndex(blocks), 'utf-8')
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify(blocks, null, 2), 'utf-8')
  indexDocument(rootDir, fileHash, pdfPath, path.basename(pdfPath), blocks)
  fs.writeFileSync(
    metaPath,
    JSON.stringify(
      {
        title: path.basename(pdfPath).replace(/\.pdf$/i, ''),
        pageCount: blocks.reduce((max, b) => Math.max(max, b.page), 0),
        indexedAt: new Date().toISOString(),
        fileHash,
        fileMtime: mtime,
        filePath: pdfPath,
        indexerVersion: INDEXER_VERSION,
      },
      null,
      2
    ),
    'utf-8'
  )

  return { alreadyIndexed: false, blockCount: blocks.length }
}
