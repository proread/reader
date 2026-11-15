/**
 * The annotation sidecar format (`<book filename>.md`) — the one implementation.
 *
 * The app (src/main/annotations.ts), the renderer (src/renderer/src/lib/
 * annotations.ts) and the agent CLI (resources/proread.cjs) all read and write
 * sidecars through this module, so the format has a single writer.
 *
 * Pure string functions only: no fs, no crypto, no DOM. That is what lets the
 * same file load in Electron main, in the renderer bundle, and in plain Node
 * (the CLI imports it with a dynamic import(), so it needs no build step).
 *
 * The file is the user's: machine blocks sit among their own prose. Parsing is
 * tolerant (unrecognised content is skipped, never an error) and every edit
 * splices exactly one block, guarded so a boundary bug fails the edit rather
 * than eating neighbouring notes.
 *
 * One annotation block:
 *
 *   > quoted text (one or more lines)
 *   [cite:HASH:BLOCK] #tag #tag <!-- pr:{"id":"a1b2c3","c":"yellow",...} -->
 *
 *   optional note prose, up to the next blockquote or ## heading
 */

export const COLORS = ['yellow', 'green', 'blue', 'pink', 'purple']
export const AI_COLOR = 'purple'
export const AI_TAG = 'ai'

/**
 * Block id for an annotation that has no index block: a PDF region capture
 * (`region`) or a highlight saved before the book was indexed (`quote`, which
 * resolves by its quoted text alone).
 */
export const REGION_BLOCK_ID = 'region'
export const QUOTE_BLOCK_ID = 'quote'

// --- citation grammars -----------------------------------------------------
//
// Two grammars, because a clickable link and a stored sidecar id need
// different breadth. The link grammar lists exactly the id schemes that
// resolve to a place in a document; the sidecar grammar is permissive so a
// stored id (including `region` / `quote`, or one a future indexer invents)
// always round-trips.

/** Block ids that resolve to a passage: every scheme live today. */
export const LINK_BLOCK_ID_SOURCE = '(?:b-[0-9a-f]{10}(?:~\\d+)?|(?:pdf|epub|html|youtube)-block-\\d+|zoom-original-p-\\d+)'
/** The clickable citation token with no capture groups (for split/alternation). */
export const LINK_CITE_TOKEN_SOURCE = `\\[cite:[a-f0-9]+:${LINK_BLOCK_ID_SOURCE}\\]`
/** Source of the clickable citation token: [cite:HASH:BLOCK]. Groups: hash, block. */
export const LINK_CITE_SOURCE = `\\[cite:([a-f0-9]+):(${LINK_BLOCK_ID_SOURCE})\\]`
/** Source of a stored sidecar citation. Groups: hash, block. */
export const SIDECAR_CITE_SOURCE = '\\[cite:([a-f0-9]+):([A-Za-z0-9_\\-!.~]+)\\]'

/** A fresh regex for clickable citations (callers own lastIndex). */
export function linkCiteRegex(flags = 'g') {
  return new RegExp(LINK_CITE_SOURCE, flags)
}

/** Parse one clickable citation token, or null. */
export function parseLinkCite(text) {
  const m = new RegExp(`^${LINK_CITE_SOURCE}$`).exec(String(text).trim())
  return m ? { hash: m[1], blockId: m[2] } : null
}

/** First stored citation on a sidecar line, or null. */
export function parseSidecarCite(line) {
  const m = new RegExp(SIDECAR_CITE_SOURCE).exec(line)
  return m ? { hash: m[1], blockId: m[2] } : null
}

export function formatCite(hash, blockId) {
  return `[cite:${hash}:${blockId}]`
}

// --- meta comment ----------------------------------------------------------

const META_OPEN = /<!--\s*pr:/g

/**
 * Serialize machine fields for the `<!-- pr:{...} -->` comment.
 *
 * The JSON sits inside an HTML comment on the citation line, and it can hold
 * book text (a locator's context). Escaping `<`, `>`, `-` and `#` as \uXXXX
 * keeps that text from ending the comment early (`-->`) or being read as a
 * `#tag` by a line-level tag scan. Any JSON parser — including the regex-based
 * ones in older builds — reads the escaped form unchanged.
 */
export function serializeMeta(meta) {
  const json = JSON.stringify(meta)
  // Escape only inside string literals: a `-` in a number (-0.5, 1e-7) must
  // stay as it is, and outside strings none of the others can occur.
  let out = ''
  let inString = false
  for (let i = 0; i < json.length; i++) {
    const c = json[i]
    if (inString && c === '\\') { out += c + json[++i]; continue }
    if (c === '"') inString = !inString
    else if (inString && (c === '<' || c === '>' || c === '-' || c === '#')) {
      out += `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`
      continue
    }
    out += c
  }
  return out
}

/**
 * Every pr-meta comment in `text`: { index, end, raw, meta }. `meta` is null
 * when the body is not valid JSON (a hand-mangled comment is skipped by
 * callers, never an error). Scans for the comment terminator rather than
 * regex-matching braces, so nested objects are fine.
 */
export function findMetaComments(text) {
  const out = []
  META_OPEN.lastIndex = 0
  let m
  while ((m = META_OPEN.exec(text))) {
    const bodyStart = m.index + m[0].length
    const close = text.indexOf('-->', bodyStart)
    if (close === -1) break
    const raw = text.slice(bodyStart, close).trim()
    let meta = null
    if (raw.startsWith('{')) {
      try {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed
      } catch {}
    }
    out.push({ index: m.index, end: close + 3, raw, meta })
    META_OPEN.lastIndex = close + 3
  }
  return out
}

function regionFromMeta(meta) {
  return meta.r && typeof meta.r.p === 'number' && Array.isArray(meta.r.b) ? { page: meta.r.p, bbox: meta.r.b } : undefined
}

/**
 * Locator context stored beside a highlight (see src/shared/locator.ts). The
 * quote itself is the blockquote above; only what the quote alone can't say
 * lives here. Stored compactly as meta.l = { h, cfi, p, s }.
 */
function locatorFromMeta(meta) {
  const l = meta.l
  if (!l || typeof l !== 'object') return undefined
  const out = {}
  if (typeof l.h === 'string') out.href = l.h
  if (typeof l.cfi === 'string') out.cfi = l.cfi
  if (typeof l.p === 'string') out.prefix = l.p
  if (typeof l.s === 'string') out.suffix = l.s
  return Object.keys(out).length ? out : undefined
}

function locatorToMeta(locator) {
  if (!locator) return undefined
  const l = {}
  if (locator.href) l.h = locator.href
  if (locator.cfi) l.cfi = locator.cfi
  if (locator.prefix) l.p = locator.prefix
  if (locator.suffix) l.s = locator.suffix
  return Object.keys(l).length ? l : undefined
}

const KNOWN_META_KEYS = new Set(['id', 'c', 'r', 'l'])

// --- parse -----------------------------------------------------------------

/**
 * Parse sidecar text into { source, hash, annotations[] }.
 * Each annotation: { id, color, section, quote, cite, tags, note, region?,
 * locator?, extra? } — `extra` carries meta keys this version doesn't know, so
 * an edit can write them back unchanged.
 */
export function parseSidecar(content) {
  let source = ''
  let hash = ''
  let body = content || ''

  const fm = body.match(/^---\n([\s\S]*?)\n---\n?/)
  if (fm) {
    for (const line of fm[1].split('\n')) {
      const m = line.match(/^(\w+):\s*(.*)$/)
      if (!m) continue
      if (m[1] === 'source') source = m[2].trim()
      if (m[1] === 'hash') hash = m[2].trim()
    }
    body = body.slice(fm[0].length)
  }

  const annotations = []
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
      const quoteLines = []
      while (i < lines.length && lines[i].startsWith('>')) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''))
        i++
      }
      const quote = quoteLines.join('\n').trim()

      // Meta line: citation, tags, hidden machine fields.
      let cite = null
      let tags = []
      let meta = {}
      if (i < lines.length && lines[i].includes('[cite:')) {
        const parsed = parseMetaLine(lines[i])
        cite = parsed.cite
        tags = parsed.tags
        meta = parsed.meta
        i++
      }

      // Note prose: everything up to the next blockquote or heading.
      const noteLines = []
      while (i < lines.length && !lines[i].startsWith('>') && !/^##\s+/.test(lines[i])) {
        noteLines.push(lines[i])
        i++
      }

      const annotation = {
        id: typeof meta.id === 'string' ? meta.id : '',
        color: typeof meta.c === 'string' ? meta.c : 'yellow',
        section,
        quote,
        cite,
        tags,
        note: noteLines.join('\n').trim(),
        region: regionFromMeta(meta),
      }
      const locator = locatorFromMeta(meta)
      if (locator) annotation.locator = locator
      const extra = {}
      for (const k of Object.keys(meta)) if (!KNOWN_META_KEYS.has(k)) extra[k] = meta[k]
      if (Object.keys(extra).length) annotation.extra = extra
      annotations.push(annotation)
      continue
    }
    i++
  }
  return { source, hash, annotations }
}

/** The citation line of a block: { cite, tags, meta }. */
function parseMetaLine(line) {
  const comments = findMetaComments(line)
  const first = comments[0]
  // Tags are read only from the visible part of the line — never from inside
  // the comment, where a locator's href ("ch1.xhtml#s2") would look like one.
  const visible = first ? line.slice(0, first.index) : line
  return {
    cite: parseSidecarCite(visible),
    tags: (visible.replace(new RegExp(SIDECAR_CITE_SOURCE, 'g'), '').match(/#[\w-]+/g) || []).map((t) => t.slice(1)),
    meta: (first && first.meta) || {},
  }
}

/** Ids already used in a sidecar (for minting a fresh one). */
export function usedIds(content) {
  const ids = new Set()
  for (const c of findMetaComments(content || '')) if (c.meta && typeof c.meta.id === 'string') ids.add(c.meta.id)
  return ids
}

/** Mint an id not in `used`. `generate` returns a candidate (6 hex chars). */
export function mintId(used, generate) {
  let id = generate()
  while (used.has(id)) id = generate()
  return id
}

// --- render ----------------------------------------------------------------

/**
 * Render one annotation block. `a.cite` may be null (CLI-era hand entries);
 * the app always passes one. Unknown meta keys in `a.extra` are written back.
 */
export function renderAnnotation(a) {
  const quote = String(a.quote).split('\n').map((l) => `> ${l}`).join('\n')
  const tagList = a.tags || []
  const tags = tagList.length ? ' ' + tagList.map((t) => `#${t}`).join(' ') : ''
  const metaObj = { id: a.id, c: a.color }
  if (a.region) metaObj.r = { p: a.region.page, b: a.region.bbox }
  const l = locatorToMeta(a.locator)
  if (l) metaObj.l = l
  if (a.extra) for (const k of Object.keys(a.extra)) if (!KNOWN_META_KEYS.has(k)) metaObj[k] = a.extra[k]
  const meta = ` <!-- pr:${serializeMeta(metaObj)} -->`
  const cite = a.cite ? formatCite(a.cite.hash, a.cite.blockId) : ''
  const note = a.note ? `\n\n${a.note}` : ''
  return `${quote}\n${cite}${tags}${meta}${note}\n`
}

export function frontmatter(sourceBasename, hash) {
  return `---\nsource: ${sourceBasename}\nhash: ${hash}\n---\n\n`
}

/** Normalize an input colour: unknown → the default for its kind. */
export function normalizeColor(color, { ai = false } = {}) {
  const fallback = ai ? AI_COLOR : 'yellow'
  return COLORS.includes(color) ? color : fallback
}

// --- edit ------------------------------------------------------------------

/**
 * Append a rendered block to sidecar content, creating the frontmatter (when
 * `content` is empty) and the `## section` heading as needed. Returns the new
 * content.
 */
export function insertBlock(content, block, { section = '', sourceBasename = '', hash = '' } = {}) {
  let out = content || ''
  if (!out) out = frontmatter(sourceBasename, hash)
  else if (!out.endsWith('\n')) out += '\n'

  const name = String(section || '').trim()
  if (!name) return `${out}\n${block}`

  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = out.match(new RegExp(`^##\\s+${escaped}\\s*$`, 'm'))
  if (m && m.index !== undefined) {
    // Insert at the end of that section (before the next heading, or EOF).
    const start = m.index + m[0].length
    const next = out.slice(start).search(/^##\s+/m)
    const insertAt = next === -1 ? out.length : start + next
    const before = out.slice(0, insertAt).replace(/\n+$/, '\n')
    return `${before}\n${block}\n${out.slice(insertAt)}`
  }
  return `${out}\n## ${name}\n\n${block}`
}

/** Locate one annotation's block by id: { start, end } offsets, or null. */
export function findBlockSpan(content, id) {
  const hit = findMetaComments(content).find((c) => c.meta && c.meta.id === id)
  if (!hit) return null

  // Back up over the citation line and the blockquote above it.
  const lineStart = content.slice(0, hit.index).lastIndexOf('\n') + 1
  const lines = content.slice(0, lineStart).split('\n')
  let i = lines.length - 1
  while (i > 0 && !lines[i - 1].startsWith('>')) i--
  let quoteStart = i - 1
  while (quoteStart > 0 && lines[quoteStart - 1].startsWith('>')) quoteStart--
  const start = lines.slice(0, quoteStart).join('\n').length + (quoteStart > 0 ? 1 : 0)

  // Forward to the next blockquote or heading.
  const after = content.slice(hit.index)
  const nextIdx = after.search(/\n(?=>|##\s)/)
  const end = nextIdx === -1 ? content.length : hit.index + nextIdx + 1
  return { start, end }
}

/**
 * Splice guard: a single-annotation edit must cover exactly one pr comment.
 * Otherwise throw with the content untouched — a boundary bug may fail an
 * edit, but never destroys the user's neighbouring notes.
 */
export function assertSingleBlockSpan(content, span, id, verb = 'edit') {
  const count = findMetaComments(content.slice(span.start, span.end)).length
  if (count !== 1) {
    throw new Error(`refusing to ${verb} annotation ${id}: the computed span covers ${count} annotation blocks (expected exactly 1). File left untouched.`)
  }
}

/**
 * Apply a patch ({ note?, tags?, color?, locator? }) to one annotation.
 * Returns the new content; throws if the id is missing or the span is unsafe.
 */
export function updateBlock(content, id, patch) {
  const span = findBlockSpan(content, id)
  if (!span) throw new Error(`annotation ${id} not found`)
  assertSingleBlockSpan(content, span, id)

  const current = parseSidecar(content.slice(span.start, span.end)).annotations[0]
  if (!current || !current.cite) throw new Error('annotation is missing its citation')

  const next = renderAnnotation({
    ...current,
    id,
    color: patch.color && COLORS.includes(patch.color) ? patch.color : current.color,
    tags: patch.tags ?? current.tags,
    note: patch.note ?? current.note,
    locator: patch.locator ?? current.locator,
  })
  return content.slice(0, span.start) + next + content.slice(span.end)
}

/** Remove one annotation. Returns the new content, or null if the id is absent. */
export function deleteBlock(content, id) {
  const span = findBlockSpan(content, id)
  if (!span) return null
  assertSingleBlockSpan(content, span, id, 'delete')
  return (content.slice(0, span.start) + content.slice(span.end)).replace(/\n{3,}/g, '\n\n')
}

// --- file hash -------------------------------------------------------------

/**
 * The document hash used in citations and index folders: sha256 of the first
 * 64 KB plus the size, first 16 hex chars. Takes Node's fs and crypto modules
 * as arguments so this file stays importable in the browser.
 */
export function fileHash(fs, crypto, filePath) {
  const stat = fs.statSync(filePath)
  const fd = fs.openSync(filePath, 'r')
  try {
    const buf = Buffer.alloc(Math.min(65536, stat.size))
    fs.readSync(fd, buf, 0, buf.length, 0)
    return crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
  } finally {
    fs.closeSync(fd)
  }
}
