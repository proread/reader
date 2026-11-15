/**
 * Writing annotation sidecars from the app.
 *
 * The format lives in resources/sidecar-core.mjs — the one implementation the
 * app, the renderer and the agent CLI (resources/proread.cjs) share. This file
 * is only the file IO around it.
 */

import * as fs from 'fs'
import * as path from 'path'
import * as crypto from 'crypto'
import * as core from '../../resources/sidecar-core.mjs'
import type { SidecarLocator } from '../../resources/sidecar-core.mjs'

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
  /** Where the quote sits in the book, beyond what the quote itself says. */
  locator?: SidecarLocator
}

export function sidecarPathFor(docPath: string): string {
  return `${docPath}.md`
}

/** Write via a temp file and rename, so a crash never leaves a half file. */
export function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}`
  fs.writeFileSync(tmp, content, 'utf-8')
  fs.renameSync(tmp, file)
}

export function addAnnotation(input: AnnotationInput): { id: string; file: string } {
  if (!fs.existsSync(input.docPath)) throw new Error(`document not found: ${input.docPath}`)
  const quote = (input.quote || '').trim()
  if (!quote) throw new Error('quote is required')

  const file = sidecarPathFor(input.docPath)
  const content = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : ''
  const hash = core.parseSidecar(content).hash || core.fileHash(fs, crypto, input.docPath)
  const id = core.mintId(core.usedIds(content), () => crypto.randomBytes(3).toString('hex'))

  const tags = [...(input.tags || [])]
  if (input.ai && !tags.includes(core.AI_TAG)) tags.push(core.AI_TAG)

  const block = core.renderAnnotation({
    id,
    color: core.normalizeColor(input.color, { ai: !!input.ai }),
    quote,
    // No index block: a region capture (PDF) carries its own page + bbox.
    cite: { hash, blockId: input.blockId || core.REGION_BLOCK_ID },
    tags,
    note: (input.note || '').trim(),
    region: input.region,
    locator: input.locator,
  })
  writeAtomic(file, core.insertBlock(content, block, { section: input.section, sourceBasename: path.basename(input.docPath), hash }))
  return { id, file }
}

export function updateAnnotation(
  docPath: string,
  id: string,
  patch: { note?: string; tags?: string[]; color?: string }
): void {
  const file = sidecarPathFor(docPath)
  if (!fs.existsSync(file)) throw new Error('no annotations for this document')
  writeAtomic(file, core.updateBlock(fs.readFileSync(file, 'utf-8'), id, patch))
}

export function deleteAnnotation(docPath: string, id: string): void {
  const file = sidecarPathFor(docPath)
  if (!fs.existsSync(file)) return
  const next = core.deleteBlock(fs.readFileSync(file, 'utf-8'), id)
  if (next !== null) writeAtomic(file, next)
}
