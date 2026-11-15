// Minimal types for the parts of foliate-js Proread uses (see VENDORED.md).
export interface FoliateTocItem { label: string; href: string; subitems?: FoliateTocItem[] | null }
export interface FoliateSection {
  id: string | number
  linear?: string
  cfi?: string
  size?: number
  load: () => Promise<string>
  unload?: () => void
  createDocument: () => Promise<Document>
  resolveHref?: (href: string) => string
}
export interface FoliateBook {
  metadata?: { title?: unknown; author?: unknown; language?: unknown }
  toc?: FoliateTocItem[] | null
  sections: FoliateSection[]
  rendition?: { layout?: string }
  dir?: string
  transformTarget?: EventTarget
  resolveHref: (href: string) => { index: number; anchor: (doc: Document) => Element | Range | null } | null
  splitTOCHref: (href: string) => [string, string | null]
  getTOCFragment: (doc: Document, id: string) => Element | null
  isExternal?: (href: string) => boolean
  destroy?: () => void
}
export interface FoliateContents { index: number; doc: Document; overlayer?: import('./overlayer.js').Overlayer }
export interface FoliateRenderer extends HTMLElement {
  setStyles?: (styles: string | [string, string]) => void
  getContents: () => FoliateContents[]
  goTo: (target: { index: number; anchor?: unknown }) => Promise<void>
  scrollToAnchor?: (anchor: Range | Element, select?: boolean) => Promise<void>
  next: () => Promise<void>
  prev: () => Promise<void>
  focusView?: () => void
}
export interface FoliateLocation {
  fraction?: number
  section?: { current: number; total: number }
  tocItem?: { label?: string; href?: string } | null
  cfi?: string
  range?: Range
}
export class View extends HTMLElement {
  book: FoliateBook
  renderer: FoliateRenderer
  isFixedLayout: boolean
  lastLocation: FoliateLocation | null
  history: EventTarget & { back: () => void; forward: () => void; canGoBack: boolean; canGoForward: boolean }
  open(book: FoliateBook | Blob | string): Promise<void>
  close(): void
  init(opts: { lastLocation?: string | null; showTextStart?: boolean }): Promise<void>
  goTo(target: string | number | { fraction: number }): Promise<{ index: number; anchor?: (doc: Document) => Element | Range | null } | undefined>
  goToFraction(fraction: number): Promise<void>
  goToTextStart(): Promise<unknown>
  next(distance?: number): Promise<void>
  prev(distance?: number): Promise<void>
  getCFI(index: number, range?: Range): string
  resolveNavigation(target: unknown): { index: number; anchor?: (doc: Document) => Element | Range | null } | undefined
  search(opts: Record<string, unknown>): AsyncGenerator<unknown>
  clearSearch(): void
  initTTS(granularity?: string, highlight?: (range: Range) => void): Promise<void>
  tts: unknown
}
