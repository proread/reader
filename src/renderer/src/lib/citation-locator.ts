/**
 * Turning a resolved citation into something the EPUB reader can go to.
 *
 * A `[cite:HASH:BLOCK]` link resolves (in main, `index:resolve-cite`) to a
 * block of the book's search index: its text, its id, and the chapter file it
 * was indexed from. The reader does not know about index blocks — it finds
 * passages by their words — so the block's text becomes the quote, and the
 * chapter href and block id go along as hints.
 */

import { fromBlock, type Locator } from '../../../shared/locator'

export interface ResolvedCitation {
  /** The cited document's content hash. */
  hash: string
  /** Canonical block id (`b-…`), when the index has one. */
  blockId?: string
  /** The block's text, as indexed. */
  text?: string
  /** The book's own path for the chapter the block came from. */
  href?: string
}

/** A Locator for a resolved citation, or null when there is no text to find. */
export function citationLocator(c: ResolvedCitation): Locator | null {
  const text = (c.text ?? '').replace(/\s+/g, ' ').trim()
  // Without letters or digits there is nothing to match on.
  if (!c.hash || !/[\p{L}\p{N}]/u.test(text)) return null
  return fromBlock(c.hash, { blockId: c.blockId, text }, c.href || undefined)
}
