/**
 * EPUB indexer. Replaced the former scripts/index_epub.py (PyMuPDF-free,
 * ebooklib-free) — verified byte-identical against it over a 12-book corpus
 * before that script was deleted; see e2e/epub-indexer-diff.js.
 *
 * Runs in the main process: no Python, no subprocess, no bundled script.
 * Output shape (chunks/, blocks.json, searchable_index.txt, metadata.json)
 * and `epub-block-N` / `zoom-original-p-N` numbering are identical to the
 * Python version — citations created before this port keep resolving.
 *
 * Parsing notes:
 * - JSZip for the container, cheerio (parse5) for chapter HTML. parse5
 *   implements the HTML5 spec parsing algorithm, so it is at least as
 *   forgiving of malformed markup as BeautifulSoup's html.parser.
 * - The OPF is parsed with the *HTML* parser rather than a strict XML one:
 *   real-world OPFs are frequently malformed, and a strict parser fails where
 *   a lenient one recovers. Tag lookups are lowercased by the HTML parser, so
 *   selectors here use lowercase names.
 */

import * as fs from 'fs'
import * as fsp from 'fs/promises'
import * as path from 'path'
import * as crypto from 'crypto'
import { indexDocument } from './search-index'
import { assignContentIds, updateCrosswalk, readOldBlocks } from './block-id'
import JSZip from 'jszip'
import * as cheerio from 'cheerio'

export interface EpubBlock {
  blockId: string
  divId: string
  chapter: number
  chunkFile: string
  text: string
}

export interface EpubChunkInfo {
  number: number
  title: string
  filename: string
  original_source: string
}

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/svg+xml', 'image/webp'])
const CHUNK_TAGS = 'p, li, blockquote, h1, h2, h3, h4, h5, h6'
const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const MIN_WORDS = 50
const MAX_WORDS = 200
const MAX_EPUB_BYTES = 1024 * 1024 * 1024 // 1 GB on disk
const MAX_EPUB_UNCOMPRESSED_BYTES = 1024 * 1024 * 1024 // 1 GB inflated, all entries
// One entry is inflated as a single string/buffer; stay well under V8's
// maximum string length (~512 MB) so a huge chapter fails cleanly here.
const MAX_EPUB_ENTRY_BYTES = 256 * 1024 * 1024

/** A structurally unindexable EPUB (cached as a permanent failure). */
export class EpubUnreadableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EpubUnreadableError'
  }
}

export function getFileHash(filePath: string): string {
  const stat = fs.statSync(filePath)
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  return crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
}

/** Async twin of getFileHash. Reading a cloud placeholder stalls until the
 * provider downloads the file, so hashing anything that might be one must not
 * block the event loop. */
export async function getFileHashAsync(filePath: string): Promise<string> {
  const stat = await fsp.stat(filePath)
  const fh = await fsp.open(filePath, 'r')
  try {
    const buf = Buffer.alloc(Math.min(65536, stat.size))
    await fh.read(buf, 0, buf.length, 0)
    return crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
  } finally {
    await fh.close()
  }
}

/** posixpath.normpath(join(dir, rel)) — zip entries always use forward slashes. */
function zipJoin(dir: string, rel: string): string {
  const joined = dir ? `${dir}/${rel}` : rel
  const out: string[] = []
  for (const part of joined.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return out.join('/')
}

function wordCount(text: string): number {
  return text.split(/\s+/).filter(Boolean).length
}

/**
 * BeautifulSoup's get_text(strip=True): depth-first in document order,
 * each string stripped, concatenated with no separator. Order matters —
 * collecting text nodes parent-by-parent instead reorders and drops nested
 * runs (e.g. text inside <i> landing after its siblings).
 */
/**
 * Text of a subtree, with paragraphs kept apart.
 *
 * This used to mirror BeautifulSoup's get_text(strip=True) from the Python
 * indexer, which trims every text node and joins with nothing. That runs
 * paragraphs and inline tags together — "a good thing.You just don't", "the
 * <i>Journal</i> reported" -> "theJournalreported" — which reads badly and
 * sounds worse: read-aloud has no sentence break to pause on and pronounces
 * the join as one word.
 *
 * Raw text is kept and whitespace collapsed at the end, which is what HTML
 * means anyway, and block-level elements end with a newline.
 */
const BLOCK_LEVEL = new Set([
  'p', 'div', 'section', 'article', 'blockquote', 'pre', 'figcaption', 'figure',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'tr', 'td', 'th', 'dt', 'dd',
])

function strippedText(node: any): string {
  const parts: string[] = []
  const walk = (n: any) => {
    if (!n) return
    if (n.type === 'text') {
      const t = String(n.data || '')
      if (t) parts.push(t)
      return
    }
    if (n.type === 'comment') return
    const tag = String(n.name || '').toLowerCase()
    if (tag === 'br') {
      parts.push('\n')
      return
    }
    for (const child of n.children || []) walk(child)
    if (BLOCK_LEVEL.has(tag)) parts.push('\n')
  }
  walk(node)
  return parts
    .join('')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n+ */g, '\n')
    .trim()
}

function firstText($: cheerio.CheerioAPI, selectors: string[]): string {
  for (const sel of selectors) {
    const el = $(sel).first()
    if (el.length) {
      const text = el.text().trim()
      if (text) return text
    }
  }
  return ''
}

/** Title/author from the OPF's Dublin Core metadata; falls back to filename. */
function extractMetadata(opfHtml: string, epubPath: string): { title: string; author: string } {
  let title = ''
  let author = ''
  try {
    const $ = cheerio.load(opfHtml)
    // The HTML parser lowercases tag names; dc:title survives as "dc\\:title".
    title = firstText($, ['dc\\:title', 'title'])
    author = firstText($, ['dc\\:creator', 'creator'])
  } catch {}
  if (!title) title = path.basename(epubPath).replace(/\.epub$/i, '')
  return { title, author }
}

function chapterTitleFromHtml(html: string): string | null {
  try {
    const $ = cheerio.load(html)
    const t = firstText($, ['h1', 'h2', 'h3', 'title'])
    return t || null
  } catch {
    return null
  }
}

export async function extractEpub(
  epubPath: string,
  indexDir: string,
  onProgress?: (status: string) => void
): Promise<{ title: string; author: string; chunks: EpubChunkInfo[]; blocks: EpubBlock[] }> {
  const chunksDir = path.join(indexDir, 'chunks')
  const imagesDir = path.join(chunksDir, 'images')

  // The whole archive is read into memory, and entries are inflated in
  // memory too — so refuse absurd archives up front with a clear error
  // instead of letting the process run out of heap. These checks use the
  // sizes the archive DECLARES: they catch honest giants and naive bombs,
  // not an archive that lies about its sizes (that needs streaming
  // inflation with a byte budget — tracked in the EPUB engine plan).
  // All caps are far above any real book, comics included. Checked before
  // creating the index folder so a refused book leaves nothing behind.
  const { size } = await fsp.stat(epubPath)
  if (size > MAX_EPUB_BYTES) {
    throw new EpubUnreadableError(`EPUB too large to index (${Math.round(size / 1048576)} MB; limit ${MAX_EPUB_BYTES / 1048576} MB)`)
  }
  const zip = await JSZip.loadAsync(await fsp.readFile(epubPath))
  const names = Object.keys(zip.files)
  let declared = 0
  for (const n of names) {
    // JSZip keeps the central directory's declared size on a private field;
    // read it defensively (absent → 0) rather than inflating to measure.
    const raw = (zip.files[n] as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize
    if (typeof raw !== 'number' || raw === 0) continue
    // JSZip reads the 32-bit field as signed: sizes ≥ 2 GB come back negative.
    const u = raw < 0 ? raw + 2 ** 32 : raw
    if (u > MAX_EPUB_ENTRY_BYTES) {
      throw new EpubUnreadableError(`EPUB entry ${n} expands to ${Math.round(u / 1048576)} MB (limit ${MAX_EPUB_ENTRY_BYTES / 1048576} MB per entry)`)
    }
    declared += u
  }
  if (declared > MAX_EPUB_UNCOMPRESSED_BYTES) {
    throw new EpubUnreadableError(`EPUB expands to ${Math.round(declared / 1048576)} MB uncompressed (limit ${MAX_EPUB_UNCOMPRESSED_BYTES / 1048576} MB)`)
  }
  fs.mkdirSync(imagesDir, { recursive: true })

  const opfPath = names.find((n) => n.endsWith('.opf'))
  if (!opfPath) throw new Error('No OPF file found in EPUB')
  const opfContent = await zip.file(opfPath)!.async('string')

  const { title, author } = extractMetadata(opfContent, epubPath)
  onProgress?.(`extracting: ${title || path.basename(epubPath)}`)

  const $opf = cheerio.load(opfContent)
  const spine = $opf('spine').first()
  const manifest = $opf('manifest').first()
  if (!spine.length || !manifest.length) throw new Error('Missing spine or manifest in EPUB')

  const opfDir = path.posix.dirname(opfPath) === '.' ? '' : path.posix.dirname(opfPath)

  // CSS, keyed by the href exactly as written in the manifest (chapters
  // reference stylesheets by that same relative href).
  const cssMap = new Map<string, string>()
  for (const el of manifest.find('item').toArray()) {
    const item = $opf(el)
    if (item.attr('media-type') !== 'text/css') continue
    const href = item.attr('href')
    if (!href) continue
    const f = zip.file(zipJoin(opfDir, href))
    if (f) {
      try { cssMap.set(href, await f.async('string')) } catch {}
    }
  }

  // Images declared in the manifest, deduplicating output filenames.
  const imageHrefMap = new Map<string, string>()
  for (const el of manifest.find('item').toArray()) {
    const item = $opf(el)
    const mediaType = item.attr('media-type') || ''
    const href = item.attr('href')
    if (!IMAGE_TYPES.has(mediaType) || !href) continue
    const imgEpubPath = zipJoin(opfDir, href)
    let imgFilename = path.posix.basename(href)
    let outPath = path.join(imagesDir, imgFilename)
    let counter = 1
    while (fs.existsSync(outPath)) {
      const ext = path.extname(imgFilename)
      const base = path.basename(imgFilename, ext)
      imgFilename = `${base}_${counter}${ext}`
      outPath = path.join(imagesDir, imgFilename)
      counter++
    }
    const f = zip.file(imgEpubPath)
    if (!f) continue
    try {
      fs.writeFileSync(outPath, await f.async('nodebuffer'))
      imageHrefMap.set(imgEpubPath, imgFilename)
    } catch {}
  }

  const chunks: EpubChunkInfo[] = []
  const blocks: EpubBlock[] = []
  let globalBlockCounter = 0
  let chunkNum = 0

  for (const el of spine.find('itemref').toArray()) {
    const idref = $opf(el).attr('idref')
    if (!idref) continue
    const item = manifest.find(`item[id="${idref}"]`).first()
    if (!item.length) continue

    const href = item.attr('href') || ''
    const mediaType = (item.attr('media-type') || '').toLowerCase()
    if (!mediaType.includes('html') && !mediaType.includes('xhtml')) continue

    const chapterPath = zipJoin(opfDir, href)
    const chapterFile = zip.file(chapterPath)
    if (!chapterFile) continue
    let chapterHtml: string
    try { chapterHtml = await chapterFile.async('string') } catch { continue }

    const $ = cheerio.load(chapterHtml)
    const chapterDir = path.posix.dirname(chapterPath) === '.' ? '' : path.posix.dirname(chapterPath)

    // Rewrite <img src> to the extracted copies
    for (const imgEl of $('img').toArray()) {
      const img = $(imgEl)
      const src = img.attr('src')
      if (!src || src.startsWith('data:')) continue
      const imgEpubPath = zipJoin(chapterDir, src)
      const known = imageHrefMap.get(imgEpubPath)
      if (known) {
        img.attr('src', `images/${known}`)
        continue
      }
      // Referenced but not in the manifest — extract on the fly.
      const f = zip.file(imgEpubPath)
      if (!f) continue
      try {
        const imgFilename = path.posix.basename(src)
        const outPath = path.join(imagesDir, imgFilename)
        if (!fs.existsSync(outPath)) fs.writeFileSync(outPath, await f.async('nodebuffer'))
        imageHrefMap.set(imgEpubPath, imgFilename)
        img.attr('src', `images/${imgFilename}`)
      } catch {}
    }

    // SVG <image> → <img>
    for (const svgEl of $('image').toArray()) {
      const svgImg = $(svgEl)
      const src = svgImg.attr('xlink:href') || svgImg.attr('href')
      if (!src) continue
      const known = imageHrefMap.get(zipJoin(chapterDir, src))
      if (known) svgImg.replaceWith(`<img src="images/${known}">`)
    }

    // Inline stylesheets
    for (const linkEl of $('link[rel="stylesheet"]').toArray()) {
      const link = $(linkEl)
      const cssHref = link.attr('href')
      if (!cssHref) continue
      const css = cssMap.get(cssHref)
      if (css !== undefined) link.replaceWith(`<style>${css}</style>`)
    }

    // Viewport meta
    if ($('head').length && !$('meta[name="viewport"]').length) {
      $('head').prepend('<meta name="viewport" content="width=device-width, initial-scale=1.0">')
    }

    // --- Chunking: identical algorithm to the Python version ---
    const allTags = $(CHUNK_TAGS).toArray()
    let paraCount = 0
    let current: any[] = []
    let currentWords = 0

    const createChunk = (tags: any[], chunkId: number) => {
      if (!tags.length) return
      const wrapper = $(`<div id="zoom-original-p-${chunkId}" class="chunk"></div>`)
      $(tags[0]).before(wrapper)
      for (const t of tags) wrapper.append($(t))
    }

    for (let i = 0; i < allTags.length; i++) {
      const tag = $(allTags[i])
      if (tag.parents('div.chunk').length) continue

      const words = wordCount(tag.text())
      const tagName = (allTags[i] as any).tagName?.toLowerCase() || ''

      if (HEADINGS.has(tagName) || words > MAX_WORDS) {
        if (current.length) {
          paraCount++
          createChunk(current, paraCount)
          current = []
          currentWords = 0
        }
        paraCount++
        createChunk([allTags[i]], paraCount)
        continue
      }

      if (currentWords + words <= MAX_WORDS) {
        current.push(allTags[i])
        currentWords += words
        if (currentWords >= MIN_WORDS) {
          let shouldFinalize = false
          if (i + 1 < allTags.length) {
            const next = allTags[i + 1]
            const nextWords = wordCount($(next).text())
            const nextName = (next as any).tagName?.toLowerCase() || ''
            if (currentWords + nextWords > MAX_WORDS || HEADINGS.has(nextName)) shouldFinalize = true
          } else {
            shouldFinalize = true
          }
          if (shouldFinalize) {
            paraCount++
            createChunk(current, paraCount)
            current = []
            currentWords = 0
          }
        }
      } else {
        if (current.length) {
          paraCount++
          createChunk(current, paraCount)
        }
        current = [allTags[i]]
        currentWords = words
      }
    }
    if (current.length) {
      paraCount++
      createChunk(current, paraCount)
    }

    // Blocks, in document order
    for (const divEl of $('div.chunk').toArray()) {
      const div = $(divEl)
      const divText = strippedText(divEl)
      if (!divText) continue
      const divId = div.attr('id') || `epub-block-${globalBlockCounter}`
      blocks.push({
        blockId: `epub-block-${globalBlockCounter}`,
        divId,
        chapter: chunkNum,
        chunkFile: `chunk_${chunkNum}.html`,
        text: divText,
      })
      globalBlockCounter++
    }

    const chunkFilename = `chunk_${chunkNum}.html`
    fs.writeFileSync(path.join(chunksDir, chunkFilename), $.html(), 'utf-8')

    chunks.push({
      number: chunkNum,
      title: chapterTitleFromHtml(chapterHtml) || `Chapter ${chunkNum + 1}`,
      filename: chunkFilename,
      original_source: href,
    })

    chunkNum++
    if (chunkNum % 5 === 0) onProgress?.(`processed ${chunkNum} chapters`)
  }

  onProgress?.(`extracted ${chunks.length} chapters, ${blocks.length} blocks`)
  return { title, author, chunks, blocks }
}

function buildSearchableIndex(blocks: EpubBlock[]): string {
  const lines: string[] = []
  for (const b of blocks) {
    // block_id is unique in the book and is what agents cite; div_id repeats
    // in every chapter and is kept for older tooling and citations.
    lines.push(`block_id:${b.blockId} div_id:${b.divId} chapter:${b.chapter} chunk_file:${b.chunkFile}`)
    lines.push(b.text)
    lines.push('')
  }
  return lines.join('\n')
}

/**
 * Index one EPUB into <rootDir>/.proread/indexes/<hash>/.
 * Mirrors the Python entry point, including the already-indexed short circuit.
 */
// Bumped when extraction changes in a way that makes an existing index stale.
// Version 2 keeps paragraphs apart; indexes written before it ran them
// together, which reads and sounds wrong.
// Version 3 is a PURE ID-scheme bump: extraction identical to v2, blockIds
// changed from ordinals to content hashes (block-id.ts); divIds — the anchors
// inside chunk HTML — are untouched. Never bundle an extraction change into
// an ID-scheme bump.
// Version 4 changes neither extraction nor ids: searchable_index.txt gains
// each block's block_id, so agents reading it cite the id that is unique in
// the book instead of the div_id that repeats in every chapter.
export const INDEXER_VERSION = 4

/** Whether an existing index came from the current extractor. */
export function epubIndexIsCurrent(indexDir: string): boolean {
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(indexDir, 'metadata.json'), 'utf-8'))
    return meta.indexerVersion === INDEXER_VERSION
  } catch {
    return false
  }
}

export async function indexEpub(
  rootDir: string,
  epubPath: string,
  onProgress?: (status: string) => void
): Promise<{ alreadyIndexed: boolean; blockCount: number; chunkCount: number }> {
  if (!fs.existsSync(epubPath)) throw new Error(`File not found: ${epubPath}`)

  const fileHash = await getFileHashAsync(epubPath)
  const indexDir = path.join(rootDir, '.proread', 'indexes', fileHash)
  const metaPath = path.join(indexDir, 'metadata.json')

  const stat = fs.statSync(epubPath)
  const mtime = stat.mtimeMs / 1000 // Python's st_mtime is seconds
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
      if (meta.fileMtime === mtime && meta.indexerVersion === INDEXER_VERSION) {
        return { alreadyIndexed: true, blockCount: 0, chunkCount: 0 }
      }
    } catch {}
  }

  fs.mkdirSync(indexDir, { recursive: true })
  const { title, author, chunks, blocks } = await extractEpub(epubPath, indexDir, onProgress)
  assignContentIds(blocks)
  // Old citations keep resolving via the crosswalk; user files stay untouched.
  updateCrosswalk(indexDir, readOldBlocks(indexDir), blocks)

  fs.writeFileSync(path.join(indexDir, 'searchable_index.txt'), buildSearchableIndex(blocks), 'utf-8')
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify(blocks, null, 2), 'utf-8')
  indexDocument(rootDir, fileHash, epubPath, title || path.basename(epubPath), blocks)
  fs.writeFileSync(
    metaPath,
    JSON.stringify(
      {
        title: title || path.basename(epubPath).replace(/\.epub$/i, ''),
        author: author || '',
        documentType: 'epub',
        totalChunks: chunks.length,
        chunks,
        indexedAt: new Date().toISOString(),
        fileHash,
        fileMtime: mtime,
        filePath: epubPath,
        blockCount: blocks.length,
        indexerVersion: INDEXER_VERSION,
      },
      null,
      2
    ),
    'utf-8'
  )

  onProgress?.('done')
  return { alreadyIndexed: false, blockCount: blocks.length, chunkCount: chunks.length }
}
