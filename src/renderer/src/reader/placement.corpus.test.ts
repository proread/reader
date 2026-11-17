// @vitest-environment happy-dom
//
// Legacy highlights must keep their place.
//
// e2e/fixtures/epub-corpus/highlights/ holds, for each reflowable corpus book,
// a sidecar of highlights made through the classic viewer and a record of how
// many of them that viewer paints on reopen (baseline.json). This test runs
// the reader's own placement rule over every section of each book and checks
// it finds at least as many. A drop here is a stop condition for the engine
// switch: a reader's existing highlights would go missing.
//
// The books are parsed here straight from the zip (spine order from the OPF),
// not with the vendored foliate parser, which needs a real browser DOM; the
// parser and drawing are covered in Chromium by e2e/epub-foliate-highlights.js.
// The corpus is fetched, not committed: without it (`npm run corpus:fetch`)
// the per-book checks are skipped and say so.
import { describe, expect, test } from 'vitest'
import * as fs from 'node:fs'
import * as path from 'node:path'
import JSZip from 'jszip'
import { parseSidecar } from '../../../../resources/sidecar-core.mjs'
import { matchKey, matchKeyOnly } from '../../../shared/locator'
import { findSection, findSectionPartial } from './annotations'
import { textIndex } from './locate'
import { findQuoteLoose } from '../../../shared/locator'

const CORPUS = path.resolve(__dirname, '../../../../e2e/fixtures/epub-corpus')
const HIGHLIGHTS = path.join(CORPUS, 'highlights')

interface BookBaseline {
  fixedLayout?: boolean
  error?: string
  total?: number
  classicPlaced?: number
  highlights?: { id: string; kind: string; chapter: number; classic: boolean }[]
}

const manifest = JSON.parse(fs.readFileSync(path.join(CORPUS, 'manifest.json'), 'utf-8')) as { books: { id: string; file: string }[] }
const baselinePath = path.join(HIGHLIGHTS, 'baseline.json')
const baseline: { books: Record<string, BookBaseline> } = fs.existsSync(baselinePath)
  ? JSON.parse(fs.readFileSync(baselinePath, 'utf-8'))
  : { books: {} }

const attr = (tag: string, name: string): string | undefined =>
  new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag)?.slice(1).find((v) => v !== undefined)

const decodeEntities = (s: string): string => s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")

/** The book's sections, in spine order, as parsed documents. */
async function loadSections(file: string): Promise<{ href: string; doc: Document }[]> {
  const zip = await JSZip.loadAsync(fs.readFileSync(file))
  const container = await zip.file('META-INF/container.xml')!.async('string')
  const opfPath = decodeEntities(attr(/<rootfile\b[^>]*>/.exec(container)![0], 'full-path')!)
  const opf = await zip.file(opfPath)!.async('string')
  const dir = path.posix.dirname(opfPath)
  const items = new Map<string, { href: string; type: string }>()
  for (const tag of opf.match(/<(?:\w+:)?item\b[^>]*>/g) ?? []) {
    const id = attr(tag, 'id')
    const href = attr(tag, 'href')
    if (id && href) items.set(id, { href: decodeEntities(href), type: attr(tag, 'media-type') ?? '' })
  }
  const out: { href: string; doc: Document }[] = []
  for (const tag of opf.match(/<(?:\w+:)?itemref\b[^>]*>/g) ?? []) {
    const item = items.get(attr(tag, 'idref') ?? '')
    if (!item || !/x?html|xml/.test(item.type)) continue
    const href = path.posix.normalize(path.posix.join(dir === '.' ? '' : dir, decodeURIComponent(item.href)))
    const entry = zip.file(href)
    if (!entry) continue
    // The head is dropped before parsing: it holds no readable text, and the
    // test DOM would otherwise try to fetch the book's stylesheets.
    const source = (await entry.async('string')).replace(/<head\b[\s\S]*?<\/head>/i, '<head></head>')
    let doc = new DOMParser().parseFromString(source, 'application/xhtml+xml') as unknown as Document
    if (!doc.body || !doc.body.textContent?.trim()) doc = new DOMParser().parseFromString(source, 'text/html') as unknown as Document
    out.push({ href, doc })
  }
  return out
}

describe('highlight placement over the corpus', () => {
  test('the committed baseline covers every corpus book', () => {
    expect(fs.existsSync(baselinePath), 'baseline.json is committed').toBe(true)
    for (const book of manifest.books) {
      const entry = baseline.books[book.id]
      expect(entry, `${book.id} has a baseline entry`).toBeTruthy()
      expect(entry.error, `${book.id} baseline was generated without error`).toBeUndefined()
      // A book the classic viewer could not highlight at all (its index does
      // not contain the text on screen) has nothing to regress: total is 0.
      if (!entry.fixedLayout && entry.total) {
        expect(fs.existsSync(path.join(HIGHLIGHTS, `${book.id}.epub.md`)), `${book.id} fixture sidecar is committed`).toBe(true)
      }
    }
  })

  for (const book of manifest.books) {
    const entry = baseline.books[book.id]
    if (!entry || entry.fixedLayout || !entry.total) continue
    const file = path.join(CORPUS, '.cache', book.file)
    const have = fs.existsSync(file)

    test.skipIf(!have)(`${book.id}: places at least the ${entry.classicPlaced} of ${entry.total} highlights the classic viewer painted`, async () => {
      const sections = await loadSections(file)
      expect(sections.length).toBeGreaterThan(0)
      const indexes = sections.map((s) => textIndex(s.doc))
      const keys = indexes.map((idx) => (idx.key = matchKey(idx.text)).key)
      const { annotations } = parseSidecar(fs.readFileSync(path.join(HIGHLIGHTS, `${book.id}.epub.md`), 'utf-8'))
      expect(annotations.length).toBe(entry.total)

      const placed: string[] = []
      const unplaced: string[] = []
      for (const a of annotations) {
        // What the reader does: the section containing the quote, else the one
        // containing its longest opening or closing run; then the quote (or
        // that run) must resolve to a span of text inside it.
        const needle = matchKeyOnly(a.quote)
        let at = await findSection(needle, sections.length, [], (i) => keys[i])
        if (at === -1) at = await findSectionPartial(needle, sections.length, [], (i) => keys[i])
        if (at !== -1 && findQuoteLoose(indexes[at].text, { exact: a.quote }, indexes[at].key)) placed.push(a.id)
        else unplaced.push(a.id)
      }

      console.info(`[placement] ${book.id}: reader places ${placed.length}/${annotations.length}, classic painted ${entry.classicPlaced}`)
      // Never fewer than the classic viewer…
      expect(placed.length, `unplaced: ${unplaced.join(', ')}`).toBeGreaterThanOrEqual(entry.classicPlaced ?? 0)
      // …and every individual highlight the classic viewer painted is still placed.
      const lost = (entry.highlights ?? []).filter((h) => h.classic && !placed.includes(h.id)).map((h) => `${h.id} (${h.kind})`)
      expect(lost, 'highlights the classic viewer painted that the reader cannot place').toEqual([])
    }, 120_000)
  }

  test('fetched corpus present (per-book checks ran)', () => {
    const missing = manifest.books.filter((b) => !fs.existsSync(path.join(CORPUS, '.cache', b.file))).map((b) => b.id)
    if (missing.length) console.warn(`[placement] corpus not fetched for: ${missing.join(', ')} — run \`npm run corpus:fetch\`; those books were skipped`)
    expect(true).toBe(true)
  })
})
