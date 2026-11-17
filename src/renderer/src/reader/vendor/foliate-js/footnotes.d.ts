import type { FoliateBook, View } from './view.js'
export class FootnoteHandler extends EventTarget {
  detectFootnotes: boolean
  /** Returns a promise when the link was a note reference (and was handled). */
  handle(book: FoliateBook, e: Event): Promise<void> | undefined
}
export interface FootnoteRenderDetail { view: View; href: string; type: string | null; hidden: boolean; target: Element | Range | null }
