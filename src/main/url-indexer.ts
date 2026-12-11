/**
 * URL Indexer — fetch and index web articles (Readability) and YouTube transcripts.
 * Produces the same index format as EPUB/PDF: .proread/indexes/<hash>/chunks/chunk_0.html
 */
import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { JSDOM } from 'jsdom'
import { Readability } from '@mozilla/readability'
import { assignContentIds, updateCrosswalk, readOldBlocks } from './block-id'

// ── YouTube URL detection ──────────────────────────────────────────────

const YT_PATTERNS = [
  /(?:https?:\/\/)?(?:www\.)?youtube\.com\/watch\?.*v=([a-zA-Z0-9_-]{11})/,
  /(?:https?:\/\/)?youtu\.be\/([a-zA-Z0-9_-]{11})/,
  /(?:https?:\/\/)?(?:www\.)?youtube\.com\/embed\/([a-zA-Z0-9_-]{11})/,
  /(?:https?:\/\/)?(?:www\.)?youtube\.com\/shorts\/([a-zA-Z0-9_-]{11})/,
  /(?:https?:\/\/)?(?:www\.)?youtube\.com\/v\/([a-zA-Z0-9_-]{11})/,
]

export function extractYouTubeVideoId(url: string): string | null {
  for (const pat of YT_PATTERNS) {
    const m = url.match(pat)
    if (m) return m[1]
  }
  return null
}

function urlHash(url: string): string {
  return crypto.createHash('sha256').update(url).digest('hex').slice(0, 16)
}

// ── Shared: write index files ──────────────────────────────────────────

interface IndexResult {
  ok: boolean
  hash?: string
  title?: string
  type?: 'html' | 'youtube'
  error?: string
  weblinkPath?: string
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * Wrap content blocks in zoom-original-p-N divs (same as kerns html_handler.py).
 * Takes clean HTML body content, returns wrapped HTML + block count.
 */
function wrapContentBlocks(bodyHtml: string): { wrappedHtml: string; blockCount: number; blocks: Array<{ divId: string; text: string }> } {
  const dom = new JSDOM(bodyHtml)
  const doc = dom.window.document
  const body = doc.body

  const tagsToWrap = ['p', 'li', 'blockquote', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'pre']
  let count = 0
  const blocks: Array<{ divId: string; text: string }> = []

  for (const tagName of tagsToWrap) {
    const elements = body.querySelectorAll(tagName)
    for (const el of elements) {
      // Skip if already wrapped
      if (el.closest('.chunk')) continue

      count++
      const divId = `zoom-original-p-${count}`
      const wrapper = doc.createElement('div')
      wrapper.className = 'chunk'
      wrapper.id = divId
      el.parentNode!.insertBefore(wrapper, el)
      wrapper.appendChild(el)

      const text = el.textContent?.trim() || ''
      if (text) {
        blocks.push({ divId, text })
      }
    }
  }

  return { wrappedHtml: body.innerHTML, blockCount: count, blocks }
}

function writeIndexFiles(
  rootDir: string,
  hash: string,
  title: string,
  documentType: 'html' | 'youtube',
  chunkHtml: string,
  blocks: Array<{ divId: string; text: string }>,
  extraMeta: Record<string, any> = {},
): void {
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  const chunksDir = path.join(indexDir, 'chunks')
  fs.mkdirSync(chunksDir, { recursive: true })

  // chunk_0.html
  fs.writeFileSync(path.join(chunksDir, 'chunk_0.html'), chunkHtml, 'utf-8')

  // blocks.json — content-hash blockIds (see block-id.ts); re-adding a URL
  // re-fetches, so a crosswalk keeps citations from the earlier fetch alive.
  const blocksJson = assignContentIds(
    blocks.map((b) => ({
      blockId: '',
      divId: b.divId,
      chapter: 0,
      chunkFile: 'chunk_0.html',
      text: b.text,
    }))
  )
  updateCrosswalk(indexDir, readOldBlocks(indexDir), blocksJson)
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify(blocksJson, null, 2), 'utf-8')

  // searchable_index.txt
  const indexLines: string[] = []
  for (const b of blocks) {
    indexLines.push(`div_id:${b.divId} chapter:0 chunk_file:chunk_0.html`)
    indexLines.push(b.text)
    indexLines.push('')
  }
  fs.writeFileSync(path.join(indexDir, 'searchable_index.txt'), indexLines.join('\n'), 'utf-8')

  // metadata.json
  const metadata = {
    title,
    documentType,
    totalChunks: 1,
    chunks: [{ number: 0, title, filename: 'chunk_0.html' }],
    fileHash: hash,
    fileMtime: Date.now(),
    indexedAt: new Date().toISOString(),
    ...extraMeta,
  }
  fs.writeFileSync(path.join(indexDir, 'metadata.json'), JSON.stringify(metadata, null, 2), 'utf-8')
}

/**
 * The .weblink for an indexed URL, wherever the user moved it — or, when it
 * was deleted, a fresh one rebuilt from the index metadata. Re-adding a URL
 * must never dead-end the user in .proread internals.
 */
function ensureWeblink(
  rootDir: string,
  hash: string,
  data: { url: string; type: string; title: string; videoId?: string },
  destDir?: string
): string {
  const existing = findWeblinkByHash(rootDir, hash)
  // Re-adding into a specific folder creates a pointer THERE, leaving any
  // existing pointer where it is — same semantics as two copies of a PDF:
  // both files exist and both resolve to the one content-addressed index.
  if (existing && (!destDir || path.dirname(existing) === destDir)) return existing
  const safeName = data.title.replace(/[/\\:*?"<>|]/g, '_').slice(0, 80)
  const weblinkPath = path.join(destDir || rootDir, `${safeName}.weblink`)
  fs.writeFileSync(
    weblinkPath,
    JSON.stringify({ url: data.url, type: data.type, title: data.title, ...(data.videoId ? { videoId: data.videoId } : {}), indexHash: hash }, null, 2),
    'utf-8'
  )
  return weblinkPath
}

function findWeblinkByHash(rootDir: string, hash: string): string | null {
  const walk = (dir: string, depth: number): string | null => {
    if (depth > 8) return null
    let entries: fs.Dirent[]
    try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return null }
    for (const e of entries) {
      if (e.name.startsWith('.')) continue
      const full = path.join(dir, e.name)
      if (e.isDirectory()) {
        const found = walk(full, depth + 1)
        if (found) return found
      } else if (e.name.endsWith('.weblink')) {
        try {
          if (JSON.parse(fs.readFileSync(full, 'utf-8')).indexHash === hash) return full
        } catch {}
      }
    }
    return null
  }
  return walk(rootDir, 0)
}

// ── HTML article indexing ──────────────────────────────────────────────

async function indexHtmlArticle(rootDir: string, url: string, destDir?: string): Promise<IndexResult> {
  const hash = urlHash(url)

  // Check if already indexed
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  if (fs.existsSync(path.join(indexDir, 'metadata.json'))) {
    const meta = JSON.parse(fs.readFileSync(path.join(indexDir, 'metadata.json'), 'utf-8'))
    return { ok: true, hash, title: meta.title, type: 'html', weblinkPath: ensureWeblink(rootDir, hash, { url, type: 'html', title: meta.title || 'Article' }, destDir) }
  }

  // Fetch HTML
  const resp = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' },
  })
  if (!resp.ok) throw new Error(`Fetch failed: ${resp.status} ${resp.statusText}`)
  const rawHtml = await resp.text()

  // Extract with Readability
  const dom = new JSDOM(rawHtml, { url })
  // Readability's class-weight heuristic scores any class containing
  // "header" as negative boilerplate and DELETES the element. Substack puts
  // class="header-anchor-post" on every section heading, so entire heading
  // lines vanished from saved articles. Headings inside a post are content:
  // strip their classes so Readability scores them on structure alone.
  dom.window.document
    .querySelectorAll('h1, h2, h3, h4, h5, h6')
    .forEach((h) => h.removeAttribute('class'))
  const reader = new Readability(dom.window.document)
  const article = reader.parse()

  if (!article || !article.content) {
    throw new Error('Readability could not extract article content from this URL')
  }

  const title = article.title || new URL(url).hostname

  // Subtitle: Readability surfaces it as `excerpt` (Substack's h3.subtitle /
  // og:description) but it isn't part of `content`. Render it under the
  // title — unless it merely duplicates the opening of the body, which is
  // what `excerpt` falls back to on pages without a real subtitle.
  const excerpt = (article.excerpt || '').trim()
  const bodyOpening = (article.textContent || '').trim().slice(0, 600)
  const subtitle = excerpt && !bodyOpening.includes(excerpt.slice(0, 80)) ? excerpt : ''

  // Build full HTML with title
  const fullHtml = `<h1>${escapeHtml(title)}</h1>${subtitle ? `<p><em>${escapeHtml(subtitle)}</em></p>` : ''}${article.byline ? `<p><em>${escapeHtml(article.byline)}</em></p>` : ''}${article.content}`

  // Wrap in zoom divs
  const { wrappedHtml, blocks } = wrapContentBlocks(fullHtml)

  const chunkHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>${wrappedHtml}</body></html>`

  writeIndexFiles(rootDir, hash, title, 'html', chunkHtml, blocks, {
    url,
    author: article.byline || '',
    excerpt: article.excerpt || '',
  })

  // Write .weblink file
  const safeName = title.replace(/[/\\:*?"<>|]/g, '_').slice(0, 80)
  const weblinkPath = path.join(destDir || rootDir, `${safeName}.weblink`)
  fs.writeFileSync(weblinkPath, JSON.stringify({ url, type: 'html', title, indexHash: hash }, null, 2), 'utf-8')

  return { ok: true, hash, title, type: 'html', weblinkPath }
}

// ── YouTube indexing ───────────────────────────────────────────────────

function formatTimestamp(seconds: number): string {
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hrs > 0) return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  return `${mins}:${String(secs).padStart(2, '0')}`
}

interface Json3Event {
  tStartMs: number
  dDurationMs: number
  segs?: Array<{ utf8: string }>
}

function parseJson3Transcript(json3Path: string): Array<{ start: number; end: number; text: string }> {
  const data = JSON.parse(fs.readFileSync(json3Path, 'utf-8'))
  const events: Json3Event[] = data.events || []

  // Extract text events (those with segs)
  const textEvents = events.filter(e => e.segs && e.segs.length > 0)
  if (!textEvents.length) return []

  // Group into ~30s windows
  const windowMs = 30000
  const groups: Array<{ start: number; end: number; text: string }> = []
  let currentStart = textEvents[0].tStartMs
  let currentTexts: string[] = []
  let currentEnd = currentStart

  for (const ev of textEvents) {
    const text = ev.segs!.map(s => s.utf8).join('').trim()
    if (!text || text === '\n') continue

    if (ev.tStartMs - currentStart >= windowMs && currentTexts.length) {
      groups.push({ start: currentStart / 1000, end: currentEnd / 1000, text: currentTexts.join(' ') })
      currentStart = ev.tStartMs
      currentTexts = []
    }

    currentTexts.push(text)
    currentEnd = ev.tStartMs + (ev.dDurationMs || 0)
  }

  if (currentTexts.length) {
    groups.push({ start: currentStart / 1000, end: currentEnd / 1000, text: currentTexts.join(' ') })
  }

  return groups
}

// yt-dlp is often a pyenv shim or a Homebrew binary that isn't on the PATH the
// app inherited (Finder launches, dev servers started from odd shells).
// Resolve it once across the usual suspects and verify it actually runs — a
// pyenv shim can exist yet fail when pyenv isn't initialized in this env.
let ytDlpPath: string | null | undefined
const execFileAsync = promisify(execFile)

// Async and without a shell: these run inside an IPC handler, and a
// synchronous call would freeze the whole app (terminal output included).
async function findYtDlp(): Promise<string | null> {
  if (ytDlpPath !== undefined) return ytDlpPath
  const home = process.env.HOME || ''
  const candidates = [
    'yt-dlp',
    '/opt/homebrew/bin/yt-dlp',
    '/usr/local/bin/yt-dlp',
    `${home}/.pyenv/shims/yt-dlp`,
    `${home}/.local/bin/yt-dlp`,
  ]
  for (const c of candidates) {
    try {
      await execFileAsync(c, ['--version'], { timeout: 8000 })
      ytDlpPath = c
      return c
    } catch {}
  }
  ytDlpPath = null
  return null
}

async function indexYouTube(rootDir: string, url: string, videoId: string, destDir?: string): Promise<IndexResult> {
  const hash = urlHash(url)

  // Check if already indexed
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  if (fs.existsSync(path.join(indexDir, 'metadata.json'))) {
    const meta = JSON.parse(fs.readFileSync(path.join(indexDir, 'metadata.json'), 'utf-8'))
    return { ok: true, hash, title: meta.title, type: 'youtube', weblinkPath: ensureWeblink(rootDir, hash, { url, type: 'youtube', title: meta.title || 'YouTube Video', videoId }, destDir) }
  }

  // Fetch metadata via oEmbed
  const oembedResp = await fetch(`https://www.youtube.com/oembed?url=https://www.youtube.com/watch?v=${videoId}&format=json`)
  let title = 'YouTube Video'
  let author = ''
  if (oembedResp.ok) {
    const data = await oembedResp.json()
    title = data.title || title
    author = data.author_name || ''
  }

  // Fetch transcript via yt-dlp (writes json3 subtitle file)
  const ytDlp = await findYtDlp()
  if (!ytDlp) {
    throw new Error('yt-dlp not found. Install it with `brew install yt-dlp` (searched PATH, Homebrew, pyenv shims, ~/.local/bin).')
  }
  const tmpDir = path.join(indexDir, '_tmp')
  fs.mkdirSync(tmpDir, { recursive: true })
  const tmpBase = path.join(tmpDir, 'sub')
  try {
    await execFileAsync(
      ytDlp,
      ['--skip-download', '--write-auto-sub', '--write-sub', '--sub-lang', 'en', '--sub-format', 'json3', '-o', tmpBase, `https://www.youtube.com/watch?v=${videoId}`],
      { timeout: 30000 }
    )
  } catch (err: any) {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    const stderr = err?.stderr?.toString().trim().split('\n').slice(-3).join(' ') || err?.message || 'unknown error'
    throw new Error(`yt-dlp could not fetch the transcript: ${stderr}`)
  }

  // Find the json3 file (could be sub.en.json3 or similar)
  const subFiles = fs.readdirSync(tmpDir).filter(f => f.endsWith('.json3'))
  if (!subFiles.length) {
    fs.rmSync(tmpDir, { recursive: true, force: true })
    throw new Error('No transcript available for this video. It may not have captions enabled.')
  }

  const grouped = parseJson3Transcript(path.join(tmpDir, subFiles[0]))
  fs.rmSync(tmpDir, { recursive: true, force: true })

  if (!grouped.length) {
    throw new Error('Transcript was empty after parsing.')
  }

  // Generate HTML with timestamp spans
  const htmlParts: string[] = [
    `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>`,
    `<h1>${escapeHtml(title)}</h1>`,
  ]
  if (author) htmlParts.push(`<p><em>By ${escapeHtml(author)}</em></p>`)

  for (const g of grouped) {
    const ts = formatTimestamp(g.start)
    htmlParts.push(
      `<p><span class="yt-ts" data-t="${Math.floor(g.start)}" style="cursor:pointer;color:#2563eb;font-weight:500">[${ts}]</span> ${escapeHtml(g.text)}</p>`
    )
  }
  htmlParts.push('</body></html>')

  const rawHtml = htmlParts.join('\n')

  // Wrap in zoom divs
  const { wrappedHtml, blocks } = wrapContentBlocks(rawHtml)
  const chunkHtml = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>${wrappedHtml}</body></html>`

  writeIndexFiles(rootDir, hash, title, 'youtube', chunkHtml, blocks, {
    url,
    videoId,
    author,
  })

  // Also save raw transcript for the player
  const transcriptPath = path.join(indexDir, 'transcript.json')
  fs.writeFileSync(transcriptPath, JSON.stringify(grouped, null, 2), 'utf-8')

  // Write .weblink file
  const safeName = title.replace(/[/\\:*?"<>|]/g, '_').slice(0, 80)
  const weblinkPath = path.join(destDir || rootDir, `${safeName}.weblink`)
  fs.writeFileSync(weblinkPath, JSON.stringify({ url, type: 'youtube', title, videoId, indexHash: hash }, null, 2), 'utf-8')

  return { ok: true, hash, title, type: 'youtube', weblinkPath }
}

// ── Public API ─────────────────────────────────────────────────────────

/** `destDir` places the .weblink pointer in a specific library folder (defaults to the root). */
export async function indexUrl(rootDir: string, url: string, destDir?: string): Promise<IndexResult> {
  const videoId = extractYouTubeVideoId(url)
  if (videoId) {
    return indexYouTube(rootDir, url, videoId, destDir)
  }
  return indexHtmlArticle(rootDir, url, destDir)
}
