/**
 * Writing annotation sidecars from the app.
 *
 * The file format is defined by resources/proread-notes.cjs (the agent-facing
 * CLI); this is the app-side writer for the same format. Two writers is a
 * divergence risk, so e2e/annotation-capture.js round-trips between them in
 * both directions — anything written here must be readable by the CLI and
 * vice versa.
 */

import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'

export interface AnnotationInput {
  docPath: string
  blockId: string
  quote: string
  note?: string
  tags?: string[]
  color?: string
  section?: string
  ai?: boolean
  region?: { page: number; bbox: [number, number, number, number] }
}

const COLORS = ['yellow', 'green', 'blue', 'pink', 'purple']

export function sidecarPathFor(docPath: string): string {
  return `${docPath}.md`
}

function fileHash(filePath: string): string {
  const stat = fs.statSync(filePath)
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  return crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
}

function readSidecar(file: string): { content: string; hash: string; ids: Set<string> } {
  if (!fs.existsSync(file)) return { content: '', hash: '', ids: new Set() }
  const content = fs.readFileSync(file, 'utf-8')
  const hashMatch = content.match(/^---\n[\s\S]*?^hash:\s*(\S+)/m)
  const ids = new Set<string>()
  for (const m of content.matchAll(/<!--\s*pr:(\{.*?\})\s*-->/g)) {
    try {
      const parsed = JSON.parse(m[1])
      if (parsed.id) ids.add(parsed.id)
    } catch {}
  }
  return { content, hash: hashMatch ? hashMatch[1] : '', ids }
}

function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, content, 'utf-8')
  fs.renameSync(tmp, file)
}

function renderBlock(a: {
  id: string
  color: string
  quote: string
  hash: string
  blockId: string
  tags: string[]
  note: string
  region?: { page: number; bbox: [number, number, number, number] }
}): string {
  const quote = a.quote.split('\n').map((l) => `> ${l}`).join('\n')
  const tags = a.tags.length ? ' ' + a.tags.map((t) => `#${t}`).join(' ') : ''
  const metaObj: any = { id: a.id, c: a.color }
  if (a.region) metaObj.r = { p: a.region.page, b: a.region.bbox }
  const meta = ` <!-- pr:${JSON.stringify(metaObj)} -->`
  const note = a.note ? `\n\n${a.note}` : ''
  const cite = a.blockId ? `[cite:${a.hash}:${a.blockId}]` : `[cite:${a.hash}:region]`
  return `${quote}\n${cite}${tags}${meta}${note}\n`
}

export function addAnnotation(input: AnnotationInput): { id: string; file: string } {
  if (!fs.existsSync(input.docPath)) throw new Error(`document not found: ${input.docPath}`)
  const quote = (input.quote || '').trim()
  if (!quote) throw new Error('quote is required')

  const file = sidecarPathFor(input.docPath)
  const existing = readSidecar(file)
  const hash = existing.hash || fileHash(input.docPath)

  let id = crypto.randomBytes(3).toString('hex')
  while (existing.ids.has(id)) id = crypto.randomBytes(3).toString('hex')

  const tags = [...(input.tags || [])]
  if (input.ai && !tags.includes('ai')) tags.push('ai')
  let color = input.color || (input.ai ? 'purple' : 'yellow')
  if (!COLORS.includes(color)) color = 'yellow'

  let content = existing.content
  if (!content) {
    content = `---\nsource: ${path.basename(input.docPath)}\nhash: ${hash}\n---\n\n`
  } else if (!content.endsWith('\n')) {
    content += '\n'
  }

  const block = renderBlock({
    id, color, quote, hash, blockId: input.blockId, tags,
    note: (input.note || '').trim(), region: input.region,
  })
  const section = (input.section || '').trim()
  if (section) {
    const escaped = section.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const headingRe = new RegExp(`^##\\s+${escaped}\\s*$`, 'm')
    const m = content.match(headingRe)
    if (m && m.index !== undefined) {
      const start = m.index + m[0].length
      const rest = content.slice(start)
      const next = rest.search(/^##\s+/m)
      const insertAt = next === -1 ? content.length : start + next
      const before = content.slice(0, insertAt).replace(/\n+$/, '\n')
      content = `${before}\n${block}\n${content.slice(insertAt)}`
    } else {
      content += `\n## ${section}\n\n${block}`
    }
  } else {
    content += `\n${block}`
  }

  writeAtomic(file, content)
  return { id, file }
}

/** Locate one annotation's block in the file by its id. */
function findBlock(content: string, id: string): { start: number; end: number } | null {
  // Parse each pr:{...} comment rather than regex-matching the id inside it:
  // region annotations nest an object in the meta ({"r":{"p":…,"b":[…]}}),
  // which a [^}]* character class can never span — that made regions
  // undeletable and uneditable.
  const re = /<!--\s*pr:(\{.*?\})\s*-->/g
  let m: RegExpExecArray | null = null
  let match: RegExpExecArray | null
  while ((match = re.exec(content))) {
    try {
      if (JSON.parse(match[1]).id === id) { m = match; break }
    } catch {}
  }
  if (!m || m.index === undefined) return null

  // Back up over the citation line and the blockquote above it
  const before = content.slice(0, m.index)
  const lineStart = before.lastIndexOf('\n') + 1
  const lines = content.slice(0, lineStart).split('\n')
  let i = lines.length - 1
  while (i > 0 && !lines[i - 1].startsWith('>')) i--
  let quoteStart = i - 1
  while (quoteStart > 0 && lines[quoteStart - 1].startsWith('>')) quoteStart--
  const start = lines.slice(0, quoteStart).join('\n').length + (quoteStart > 0 ? 1 : 0)

  // Forward to the next blockquote or heading
  const after = content.slice(m.index)
  const nextIdx = after.search(/\n(?=>|##\s)/)
  const end = nextIdx === -1 ? content.length : m.index + nextIdx + 1
  return { start, end }
}

/**
 * Splice guard: sidecars mix machine blocks with the user's own prose, and a
 * block-boundary bug in findBlock would make a single-annotation edit eat
 * neighboring text. Every single-annotation splice must cover exactly one
 * pr:{...} comment — otherwise abort with the file untouched (the invariant:
 * a broken fix may fail an edit, but never destroys notes).
 */
function assertSingleBlockSpan(content: string, span: { start: number; end: number }, id: string): void {
  const removed = content.slice(span.start, span.end)
  const prCount = (removed.match(/<!--\s*pr:\{/g) || []).length
  if (prCount !== 1) {
    throw new Error(
      `refusing to edit annotation ${id}: the computed span covers ${prCount} annotation blocks (expected exactly 1). File left untouched.`
    )
  }
}

export function updateAnnotation(
  docPath: string,
  id: string,
  patch: { note?: string; tags?: string[]; color?: string }
): void {
  const file = sidecarPathFor(docPath)
  if (!fs.existsSync(file)) throw new Error('no annotations for this document')
  const content = fs.readFileSync(file, 'utf-8')
  const span = findBlock(content, id)
  if (!span) throw new Error(`annotation ${id} not found`)
  assertSingleBlockSpan(content, span, id)

  const block = content.slice(span.start, span.end)
  const quoteLines: string[] = []
  for (const line of block.split('\n')) {
    if (line.startsWith('>')) quoteLines.push(line.replace(/^>\s?/, ''))
    else break
  }
  const citeMatch = block.match(/\[cite:([a-f0-9]+):([A-Za-z0-9_\-!.]+)\]/)
  if (!citeMatch) throw new Error('annotation is missing its citation')

  const currentTags = (block.match(/#[\w-]+/g) || []).map((t) => t.slice(1))
  const prMatch = block.match(/<!--\s*pr:(\{.*?\})\s*-->/)
  let currentColor = 'yellow'
  let currentRegion: { page: number; bbox: [number, number, number, number] } | undefined
  try {
    const parsed = prMatch ? JSON.parse(prMatch[1]) : {}
    currentColor = parsed.c || 'yellow'
    if (parsed.r && typeof parsed.r.p === 'number' && Array.isArray(parsed.r.b)) {
      currentRegion = { page: parsed.r.p, bbox: parsed.r.b }
    }
  } catch {}

  const noteLines = block.split('\n')
  const citeLineIdx = noteLines.findIndex((l) => l.includes('[cite:'))
  const currentNote = noteLines.slice(citeLineIdx + 1).join('\n').trim()

  const color = patch.color && COLORS.includes(patch.color) ? patch.color : currentColor
  const next = renderBlock({
    id,
    color,
    quote: quoteLines.join('\n'),
    hash: citeMatch[1],
    blockId: citeMatch[2],
    tags: patch.tags ?? currentTags,
    note: patch.note ?? currentNote,
    region: currentRegion,
  })
  writeAtomic(file, content.slice(0, span.start) + next + content.slice(span.end))
}

export function deleteAnnotation(docPath: string, id: string): void {
  const file = sidecarPathFor(docPath)
  if (!fs.existsSync(file)) return
  const content = fs.readFileSync(file, 'utf-8')
  const span = findBlock(content, id)
  if (!span) return
  assertSingleBlockSpan(content, span, id)
  const next = (content.slice(0, span.start) + content.slice(span.end)).replace(/\n{3,}/g, '\n\n')
  writeAtomic(file, next)
}
