/**
 * The EPUB reader page (proread-reader://app/reader.html).
 *
 * Runs on its own origin, embedded in the app window as an iframe. It has no
 * preload and no electronAPI: all it can do is render a book with foliate-js
 * and exchange messages with the app (see bridge.ts). Book content lives in
 * section iframes below this page and shares this origin, which is exactly
 * why nothing here is trusted by the app.
 *
 * No framework: the less code on this origin, the less there is to go wrong.
 */

import './vendor/foliate-js/view.js'
import type { View, FoliateBook, FoliateTocItem, FoliateLocation } from './vendor/foliate-js/view.js'
import { EPUB } from './vendor/foliate-js/epub.js'
import { configure, ZipReader, BlobReader, TextWriter, BlobWriter, type ZipEntry } from './vendor/foliate-js/vendor/zip.js'
import { Overlayer } from './vendor/foliate-js/overlayer.js'
import { TOCProgress } from './vendor/foliate-js/progress.js'
import { FootnoteHandler, type FootnoteRenderDetail } from './vendor/foliate-js/footnotes.js'
import { AnnotationLayer, rectInPage } from './annotations'
import { BlockCursor } from './cursor'
import { WheelPager, keyTurn, type Turn } from './pages'
import { SpeechReader } from './speech'
import { CHANNEL, MAX_SEARCH_HITS, cleanPaintItems, cleanPrefs, cleanLocator, isForwardableKey, type ReaderPrefs, type ReaderMessage, type SearchHit, type TocItem } from './bridge'
import { textIndex, findInIndex, containsQuote, rangeMatchesQuote, quoteHead } from './locate'
import { checkArchive, isSafeEntryName } from './limits'
import { isDocumentType, sanitizeCss, sanitizeMarkup } from './sanitize'
import { readerStyles } from './theme'
import type { Locator } from '../../../shared/locator'

// The only window this page ever talks to. The response header restricts who
// may embed the page; the check below is the same rule from the inside.
const app = window.parent

function post(message: ReaderMessage, transfer?: Transferable[]): void {
  // The app's origin is file:// in a packaged build (serialized as "null"),
  // so the target can't be named; the embedding restriction is what scopes it.
  app.postMessage({ channel: CHANNEL, ...message }, '*', transfer)
}

const fail = (err: unknown): void => {
  const message = err instanceof Error ? err.message : String(err)
  post({ type: 'error', message })
}

let view: View | null = null
let book: FoliateBook | null = null
let docHash = ''
let prefs: ReaderPrefs = cleanPrefs(null)
/** Set when the next relocate comes from a jump, not from reading on. */
let jumpPending = false
/** Maps a position to its contents entry (see currentTocItem). */
let tocProgress: TOCProgress | null = null

// --- opening ---------------------------------------------------------------

/** A foliate loader over the zip, refusing oversized or escaping archives. */
async function zipLoader(file: Blob) {
  configure({ useWebWorkers: false })
  const reader = new ZipReader(new BlobReader(file))
  const all = await reader.getEntries()
  const refused = checkArchive(all)
  if (refused) throw new Error(refused)
  const map = new Map<string, ZipEntry>()
  for (const entry of all) if (!entry.directory && isSafeEntryName(entry.filename)) map.set(entry.filename, entry)
  return {
    loadText: (name: string) => (map.has(name) ? map.get(name)!.getData<string>(new TextWriter()) : null),
    loadBlob: (name: string, type?: string) => (map.has(name) ? map.get(name)!.getData<Blob>(new BlobWriter(type)) : null),
    getSize: (name: string) => map.get(name)?.uncompressedSize ?? 0,
  }
}

/** Second layer under the CSP: no script resources, and inert documents. */
function makeInert(target: EventTarget | undefined): void {
  if (!target) return
  target.addEventListener('load', (e) => {
    const detail = (e as CustomEvent).detail as { isScript: boolean; allow: boolean }
    if (detail.isScript) detail.allow = false
  })
  target.addEventListener('data', (e) => {
    const detail = (e as CustomEvent).detail as { data: unknown; type: unknown }
    const type = detail.type
    detail.data = Promise.all([detail.data, type]).then(([data, resolvedType]) =>
      typeof data !== 'string' || typeof resolvedType !== 'string' ? data
        : isDocumentType(resolvedType) ? sanitizeMarkup(data, resolvedType)
        : /^text\/css\b/i.test(resolvedType) ? sanitizeCss(data)
        : data
    )
  })
}

function tocOf(items: FoliateTocItem[] | null | undefined): TocItem[] {
  return (items || []).map((i) => {
    const item: TocItem = { label: String(i.label ?? '').trim(), href: String(i.href ?? '') }
    const children = tocOf(i.subitems)
    if (children.length) item.children = children
    return item
  })
}

const text = (v: unknown): string => {
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.map(text).filter(Boolean).join(', ')
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (typeof o.name === 'string') return o.name
    const first = Object.values(o).find((x) => typeof x === 'string')
    return typeof first === 'string' ? first : ''
  }
  return ''
}

async function open(bytes: ArrayBuffer, hash: string, initial: Locator | null): Promise<void> {
  close()
  docHash = hash
  book = await new EPUB(await zipLoader(new File([bytes], 'book.epub', { type: 'application/epub+zip' }))).init()
  makeInert(book.transformTarget)

  view = document.createElement('foliate-view') as View
  document.body.append(view)
  view.addEventListener('load', (e) => onSectionLoad((e as CustomEvent).detail.doc, (e as CustomEvent).detail.index))
  // A section's overlay exists: draw the highlights that live in it. The
  // event fires just before the engine attaches the overlay to the section,
  // so draw once the current call stack has finished.
  view.addEventListener('create-overlay', (e) => {
    const { index } = (e as CustomEvent).detail as { index: number }
    queueMicrotask(() => { highlights.paintSection(index); cursor.refresh() })
  })
  view.addEventListener('show-annotation', (e) => {
    const { value, range } = (e as CustomEvent).detail as { value: string; range: Range }
    const id = AnnotationLayer.idOf(value)
    const doc = range?.startContainer?.ownerDocument
    if (id && doc) post({ type: 'annotation-click', id, rect: rectInPage(doc, range.getBoundingClientRect()) })
  })
  view.addEventListener('relocate', (e) => onRelocate((e as CustomEvent).detail))
  view.addEventListener('external-link', (e) => {
    // Never let the browser open a link from a book; ask the app, which
    // decides by scheme.
    e.preventDefault()
    const href = String((e as CustomEvent).detail?.href_ ?? '')
    post({ type: 'open-external', url: href })
  })
  view.addEventListener('link', (e) => {
    // A note reference opens in place; anything else is a jump inside the book.
    const handled = footnotes.handle(book!, e)
    if (handled) {
      // If the note can't be shown in place, fall back to going there.
      const href = String((e as CustomEvent).detail?.href ?? '')
      handled.catch(() => { closeNote(); jumpPending = true; view?.goTo(href).catch(fail) })
    } else jumpPending = true
  })

  await view.open(book)
  tocProgress = null
  if (book.toc?.length) {
    const progress = new TOCProgress()
    await progress.init({ toc: book.toc, ids: book.sections.map((s) => s.id), splitHref: book.splitTOCHref.bind(book), getFragment: book.getTOCFragment.bind(book) })
    tocProgress = progress
  }
  applyPrefs()
  // Restore the saved position through the Locator (CFI if it still matches
  // the text, else the quote); a new book starts at the main text.
  let restored = false
  if (initial) {
    try { restored = await goToLocator(initial, false) } catch { restored = false }
  }
  if (!restored) await view.init({ lastLocation: null, showTextStart: true })
  jumpPending = false

  post({
    type: 'ready',
    title: text(book.metadata?.title),
    author: text(book.metadata?.author),
    language: text(book.metadata?.language),
    fixedLayout: view.isFixedLayout,
    rtl: book.dir === 'rtl',
    toc: tocOf(book.toc),
    sectionCount: book.sections.length,
  })
}

function close(): void {
  highlights.reset()
  cursor.clear()
  speech.stop()
  closeNote()
  searchSeq++
  try { view?.close() } catch {}
  view?.remove()
  try { book?.destroy?.() } catch {}
  view = null
  book = null
}

// --- prefs -----------------------------------------------------------------

function applyPrefs(): void {
  document.documentElement.style.colorScheme = prefs.theme.dark ? 'dark' : 'light'
  document.body.style.background = prefs.theme.background
  document.body.style.color = prefs.theme.foreground
  const renderer = view?.renderer
  if (!renderer) return
  // Setting an attribute re-renders the book even when the value is the
  // same, so only touch what changed.
  const set = (name: string, value: string): void => { if (renderer.getAttribute(name) !== value) renderer.setAttribute(name, value) }
  // Always pages, as in Books on the Mac: two side by side when the window
  // is wide enough for two comfortable columns, one when it isn't.
  set('flow', 'paginated')
  set('max-inline-size', '720px')
  set('max-column-count', '2')
  set('gap', '6%')
  if (!renderer.hasAttribute('animated')) renderer.setAttribute('animated', '')
  renderer.setStyles?.(readerStyles(prefs))
  styleNote()
}

/** The contents entry for the page on screen. */
function currentTocItem(index: number, range: Range | undefined): { label?: string; href?: string } | null {
  if (!tocProgress) return null
  // The range is the visible page (or two). A heading that starts anywhere
  // on it is where the reader is: after jumping to "5.2" from the contents,
  // the page shows 5.2 even when the end of 5.1 is at its top.
  try { return tocProgress.getProgress(index, range) ?? null } catch { return null }
}

// --- notes (footnotes / endnotes) opened in place ---------------------------
//
// A note reference shows its note in a card over the page instead of jumping
// to another chapter, so the reader never loses their place. The card holds a
// second foliate view of just the note, built from the same (sanitized) book.

const footnotes = new FootnoteHandler()
/** Space foliate reserves above and below a note's text inside its card. */
const NOTE_MARGIN = 14
let note: { card: HTMLElement; backdrop: HTMLElement; view: View } | null = null

function styleNote(): void {
  if (!note) return
  note.card.style.background = prefs.theme.background
  note.card.style.color = prefs.theme.foreground
  note.card.style.borderColor = prefs.theme.dark ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.14)'
  note.view.renderer?.setAttribute('flow', 'scrolled')
  note.view.renderer?.setAttribute('max-inline-size', '640px')
  note.view.renderer?.setAttribute('margin', String(NOTE_MARGIN))
  note.view.renderer?.setStyles?.(readerStyles(prefs))
}

function closeNote(): boolean {
  if (!note) return false
  try { note.view.close() } catch {}
  note.card.remove()
  note.backdrop.remove()
  note = null
  return true
}

// foliate builds the note's view detached, then announces it twice: once
// before it navigates (the view must be in the document by then, or its
// frame never loads) and once when the note is ready to show.
footnotes.addEventListener('before-render', (e) => {
  const noteView = (e as CustomEvent).detail.view as View
  noteView.renderer?.setAttribute('margin', String(NOTE_MARGIN))
  closeNote()
  const backdrop = document.createElement('div')
  backdrop.id = 'note-backdrop'
  backdrop.addEventListener('pointerdown', () => closeNote())
  const card = document.createElement('div')
  card.id = 'note-card'
  card.setAttribute('role', 'dialog')
  card.setAttribute('aria-label', 'Note')
  card.style.visibility = 'hidden' // shown once the note itself has rendered
  card.append(noteView)
  document.body.append(backdrop, card)
  note = { card, backdrop, view: noteView }
  styleNote()
  // Links inside the note: a back-link (or any in-book link) closes the card
  // and goes there in the main view; external ones are offered to the app.
  noteView.addEventListener('link', (ev) => {
    ev.preventDefault()
    const href = String((ev as CustomEvent).detail?.href ?? '')
    closeNote()
    jumpPending = true
    view?.goTo(href).catch(fail)
  })
  noteView.addEventListener('external-link', (ev) => {
    ev.preventDefault()
    post({ type: 'open-external', url: String((ev as CustomEvent).detail?.href_ ?? '') })
  })
  noteView.addEventListener('load', (ev) => (ev as CustomEvent).detail.doc.addEventListener('keydown', (k: KeyboardEvent) => forwardKey(k, true)))
})

footnotes.addEventListener('render', (e) => {
  const { view: noteView } = (e as CustomEvent).detail as FootnoteRenderDetail
  if (note?.view !== noteView) return // superseded by a newer note
  styleNote()
  // Size the card to the note: a one-line footnote should not open a
  // half-screen panel. Measured after layout settles, capped so a long
  // endnote scrolls inside the card.
  const card = note.card
  const fit = (): void => {
    if (note?.card !== card) return
    const doc = noteView.renderer?.getContents()[0]?.doc
    const content = doc?.body ? Math.ceil(doc.body.getBoundingClientRect().height) : 0
    const max = Math.min(Math.round(window.innerHeight * 0.42), 340)
    card.style.height = `${Math.min(max, Math.max(56, content + NOTE_MARGIN * 2 + 8))}px`
    card.style.visibility = 'visible'
  }
  requestAnimationFrame(() => requestAnimationFrame(fit))
})

// --- highlights -------------------------------------------------------------

const highlights = new AnnotationLayer({
  view: () => view,
  book: () => book,
  docHash: () => docHash,
  post,
  sectionIndexOf: (href) => sectionIndexOf(href),
})

// --- locating a passage -----------------------------------------------------

/** Open a section for the cursor or the voice: not a jump, so no history entry. */
async function goToSection(index: number, atEnd: boolean): Promise<void> {
  if (!view) return
  jumpPending = false
  await view.renderer.goTo({ index, anchor: atEnd ? 1 : 0 })
}

const cursor = new BlockCursor({
  view: () => view,
  book: () => book,
  post,
  goToSection,
  locatorFor: (doc, index, range) => highlights.locatorFor(doc, index, range),
  tint: () => (prefs.theme.dark ? 'rgba(138, 180, 248, 0.20)' : 'rgba(26, 86, 196, 0.13)'),
})

const speech = new SpeechReader({ view: () => view, book: () => book, cursor, goToSection })

function sectionIndexOf(href: string | undefined): number {
  if (!book || !href) return -1
  const path = href.split('#')[0]
  const direct = book.sections.findIndex((s) => s.id === path)
  if (direct !== -1) return direct
  // Index artifacts and older locators may carry a path relative to the
  // package document, or just a file name: match on the trailing segments.
  const tail = book.sections.findIndex((s) => typeof s.id === 'string' && (s.id.endsWith(`/${path}`) || path.endsWith(`/${s.id}`)))
  if (tail !== -1) return tail
  try { return book.resolveHref(href)?.index ?? -1 } catch { return -1 }
}

const renderedDoc = (index: number): Document | null => view?.renderer.getContents().find((c) => c.index === index)?.doc ?? null

/**
 * Go to a Locator. The quote decides where it is: a cached CFI is used only
 * if the text there still starts like the quote; otherwise the quote is
 * searched for in the locator's own section, then in every other section.
 */
async function goToLocator(l: Locator, flash: boolean): Promise<boolean> {
  if (!view || !book) return false
  const quote = l.quote
  const hasQuote = !!quote.exact.trim()

  // 1. Cached CFI, trusted only while the text still matches.
  if (l.cfi) {
    const resolved = view.resolveNavigation(l.cfi)
    if (resolved && resolved.index >= 0 && resolved.index < book.sections.length) {
      // Anchor to the quote's first character, not the raw range start: a
      // saved page position can begin in the whitespace after the previous
      // paragraph, which sits on the previous page.
      const anchorIn = (doc: Document): Range | Element | number => {
        const at = resolved.anchor ? resolved.anchor(doc) : null
        const range = at && 'startContainer' in at ? at : null
        if (range && hasQuote && rangeMatchesQuote(range, quote)) return findInIndex(textIndex(doc), quote)?.range ?? range
        return at ?? 0
      }
      await view.renderer.goTo({ index: resolved.index, anchor: anchorIn })
      const doc = renderedDoc(resolved.index)
      const at = doc && resolved.anchor ? resolved.anchor(doc) : null
      const range = at && 'startContainer' in at ? at : null
      if (!hasQuote || (range && rangeMatchesQuote(range, quote))) {
        if (flash && range) flashRange(resolved.index, hasQuote ? findInIndex(textIndex(doc!), quote)?.range ?? range : range)
        return true
      }
    }
  }
  if (!hasQuote) {
    const index = sectionIndexOf(l.href)
    if (index === -1) return false
    await view.renderer.goTo({ index })
    return true
  }

  // 2. By quote: the named section first, then the rest of the book. If the
  // whole quote is nowhere, its opening words are tried the same way.
  const first = sectionIndexOf(l.href)
  const order = [...(first !== -1 ? [first] : []), ...book.sections.map((_, i) => i).filter((i) => i !== first)]
  const keys = new Map<number, ReturnType<typeof textIndex> | null>()
  const sectionText = async (index: number): Promise<ReturnType<typeof textIndex> | null> => {
    if (keys.has(index)) return keys.get(index)!
    let idx: ReturnType<typeof textIndex> | null = null
    try {
      const section = book!.sections[index]
      if (section?.createDocument) idx = textIndex(await section.createDocument())
    } catch { /* unreadable section: skip */ }
    keys.set(index, idx)
    return idx
  }
  const head = quoteHead(quote)
  for (const q of head ? [quote, head] : [quote]) {
    for (const index of order) {
      const idx = await sectionText(index)
      if (!idx || !containsQuote(idx, q)) continue
      let landed: Range | null = null
      await view.renderer.goTo({
        index,
        anchor: (doc: Document) => {
          landed = findInIndex(textIndex(doc), q)?.range ?? null
          return landed ?? 0
        },
      })
      if (landed && flash) flashRange(index, landed)
      return true
    }
  }
  // 3. Not found anywhere: at least open the section it was said to be in.
  if (first !== -1) await view.renderer.goTo({ index: first })
  return false
}

const FLASH_KEY = 'proread-flash'
let flashTimer: number | undefined

/** Briefly outline a passage (a citation or search result that was jumped to). */
function flashRange(index: number, range: Range): void {
  const overlayer = view?.renderer.getContents().find((c) => c.index === index)?.overlayer
  if (!overlayer) return
  window.clearTimeout(flashTimer)
  try { overlayer.remove(FLASH_KEY) } catch {}
  overlayer.add(FLASH_KEY, range, Overlayer.outline, { color: prefs.theme.link, width: 2 })
  flashTimer = window.setTimeout(() => { try { overlayer.remove(FLASH_KEY) } catch {} }, 1800)
}

// --- search -----------------------------------------------------------------

let searchSeq = 0

async function runSearch(query: string, requestId: number): Promise<void> {
  const seq = ++searchSeq
  if (!view || !book) return
  view.clearSearch()
  const q = query.trim()
  if (!q) { post({ type: 'search-results', requestId, items: [], done: true }); return }
  let sent = 0
  for await (const result of view.search({ query: q })) {
    if (seq !== searchSeq) return // superseded by a newer query
    if (result === 'done') break
    const r = result as { label?: string; subitems?: { cfi: string; excerpt: { pre: string; match: string; post: string } }[] }
    if (!r.subitems?.length) continue
    const items: SearchHit[] = r.subitems.slice(0, MAX_SEARCH_HITS - sent).map((hit) => {
      const section = view!.resolveNavigation(hit.cfi)
      const id = section ? book!.sections[section.index]?.id : undefined
      const locator: Locator = { docHash, cfi: hit.cfi, quote: { exact: hit.excerpt.match, prefix: hit.excerpt.pre.slice(-32), suffix: hit.excerpt.post.slice(0, 32) } }
      if (typeof id === 'string') locator.href = id
      return { label: String(r.label ?? ''), pre: hit.excerpt.pre, match: hit.excerpt.match, post: hit.excerpt.post, locator }
    })
    sent += items.length
    post({ type: 'search-results', requestId, items, done: false })
    if (sent >= MAX_SEARCH_HITS) break
  }
  if (seq === searchSeq) post({ type: 'search-results', requestId, items: [], done: true })
}

// --- events from the book --------------------------------------------------

function onSectionLoad(doc: Document, index: number): void {
  // Keys pressed while focus is inside the book never reach the app window,
  // so forward the app's shortcuts (and only those).
  doc.addEventListener('keydown', (e) => forwardKey(e))
  // A two-finger sideways swipe turns one page per gesture.
  doc.addEventListener('wheel', onWheel, { passive: false })

  // Tell the app when the reader has selected text (it shows the toolbar and
  // saves the highlight), and when the selection goes away.
  let announced = false
  const report = (): void => {
    const selection = highlights.selectionIn(doc, index)
    if (selection) { announced = true; post({ type: 'selection', ...selection }) }
    else if (announced) { announced = false; post({ type: 'selection-cleared' }) }
  }
  // Presses inside the book never reach the app document, so its popovers
  // (note editor, selection toolbar) would not see an outside click.
  doc.addEventListener('pointerdown', () => post({ type: 'pointer-down' }), true)
  doc.addEventListener('pointerup', () => window.setTimeout(report, 0))
  // With the keyboard cursor active, a plain click on a block moves it there.
  doc.addEventListener('click', (e) => {
    if (!cursor.active || !(doc.getSelection()?.isCollapsed ?? true)) return
    const target = e.target as Element | null
    if (!target || target.closest?.('a[href]')) return
    void cursor.pick(target, e.shiftKey)
  })
  doc.addEventListener('keyup', (e) => { if (e.shiftKey || e.key === 'Shift') report() })
  doc.addEventListener('selectionchange', () => {
    if (announced && (doc.getSelection()?.isCollapsed ?? true)) { announced = false; post({ type: 'selection-cleared' }) }
  })
}

// One turn at a time: a held-down arrow key repeats faster than a page can
// slide. While a turn is in flight only the latest request is kept.
let turning = false
let queued: Turn | 'next-chapter' | 'prev-chapter' | null = null

/** Turn the page, or go to the next or previous chapter. */
async function turn(t: Turn | 'next-chapter' | 'prev-chapter'): Promise<void> {
  if (turning) { queued = t; return }
  turning = true
  try {
    await turnNow(t)
  } catch { /* a turn that fails leaves the page where it was */ } finally {
    turning = false
    const next = queued
    queued = null
    if (next) void turn(next)
  }
}

async function turnNow(t: Turn | 'next-chapter' | 'prev-chapter'): Promise<void> {
  if (!view || !book) return
  closeNote()
  if (t === 'next') return view.next()
  if (t === 'prev') return view.prev()
  const current = view.renderer.getContents()[0]?.index ?? view.lastLocation?.section?.current ?? 0
  const target = current + (t === 'next-chapter' ? 1 : -1)
  if (target < 0 || target >= book.sections.length) return
  jumpPending = false
  await view.renderer.goTo({ index: target, anchor: 0 })
}

/** Keys pressed in the book. In the note card (`inNote`) they scroll the note, never the book. */
function forwardKey(e: KeyboardEvent, inNote = false): void {
  if (e.key === 'Escape' && closeNote()) { e.preventDefault(); return }
  if (!inNote && view) {
    const target = e.target as HTMLElement | null
    const typing = !!target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))
    const t = typing ? null : keyTurn(e, book?.dir === 'rtl')
    if (t) { e.preventDefault(); void turn(t); return }
  }
  if (!isForwardableKey(e.key, e.metaKey, e.ctrlKey)) return
  const target = e.target as HTMLElement | null
  if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
  if (e.metaKey || e.ctrlKey) e.preventDefault()
  post({ type: 'key', key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey })
}

const pager = new WheelPager()

function onWheel(e: WheelEvent): void {
  // Ctrl + wheel is a pinch: leave it alone.
  if (e.ctrlKey || !view) return
  // Never let the wheel scroll the strip of columns natively: it would leave
  // the book half a page over.
  e.preventDefault()
  // Only a sideways swipe turns the page; vertical scrolling does nothing.
  // Line- and page-based deltas (a tilt wheel) count as a full gesture.
  const scale = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? 800 : 1
  const t = pager.feed(e.deltaX * scale, e.deltaY * scale, e.timeStamp || performance.now())
  if (!t) return
  void turn(book?.dir === 'rtl' ? (t === 'next' ? 'prev' : 'next') : t)
}

// The arrows that appear at either margin when the pointer is near it.
function edgeArrow(side: 'left' | 'right'): HTMLElement {
  const zone = document.createElement('div')
  zone.className = `page-edge page-edge-${side}`
  zone.dataset.testid = `page-edge-${side}`
  zone.setAttribute('role', 'button')
  zone.setAttribute('aria-label', side === 'left' ? 'Previous page' : 'Next page')
  zone.innerHTML = `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="${side === 'left' ? '15 18 9 12 15 6' : '9 18 15 12 9 6'}"/></svg>`
  zone.addEventListener('click', () => {
    const forward = side === 'right'
    void turn(forward !== (book?.dir === 'rtl') ? 'next' : 'prev')
  })
  return zone
}

const QUOTE_CHARS = 160

function onRelocate(loc: FoliateLocation): void {
  if (!view || !book) return
  // The page moved or was laid out again: tell the app where the cursor is now.
  cursor.refresh()
  const index = loc.section?.current ?? 0 // zero-based spine index
  const section = book.sections[Math.max(0, index)]
  const exact = (loc.range?.toString() ?? '').replace(/\s+/g, ' ').trim().slice(0, QUOTE_CHARS)
  const locator: Locator = { docHash, quote: { exact }, progression: loc.fraction ?? 0 }
  if (loc.cfi) locator.cfi = loc.cfi
  if (section && typeof section.id === 'string') locator.href = section.id
  const tocItem = currentTocItem(Math.max(0, index), loc.range) ?? loc.tocItem
  post({
    type: 'relocate',
    info: {
      locator,
      fraction: loc.fraction ?? 0,
      tocLabel: String(tocItem?.label ?? '').trim(),
      tocHref: String(tocItem?.href ?? ''),
      sectionIndex: Math.max(0, index),
      sectionCount: book.sections.length,
      jump: jumpPending,
    },
  })
  jumpPending = false
}

// --- messages from the app -------------------------------------------------

window.addEventListener('message', (e) => {
  if (e.source !== app) return // section frames and anything else: ignored
  const d = e.data as Record<string, unknown> | null
  if (!d || d.channel !== CHANNEL) return
  handle(d).catch(fail)
})

async function handle(d: Record<string, unknown>): Promise<void> {
  switch (d.type) {
    case 'open':
      if (!(d.bytes instanceof ArrayBuffer)) throw new Error('open: no book bytes')
      prefs = cleanPrefs(d.prefs)
      await open(d.bytes, typeof d.docHash === 'string' ? d.docHash : '', cleanLocator(d.locator))
      return
    case 'prefs':
      prefs = cleanPrefs(d.prefs)
      applyPrefs()
      return
    case 'goTo': {
      if (!view) return
      closeNote()
      jumpPending = d.silent !== true
      const requestId = typeof d.requestId === 'number' ? d.requestId : 0
      let found = false
      if (typeof d.href === 'string') found = !!(await view.goTo(d.href))
      else if (typeof d.fraction === 'number') {
        await view.goToFraction(Math.min(1, Math.max(0, d.fraction)))
        // A jump to a fraction leaves the engine anchored to the fraction, so
        // a later resize or text-size change would re-apply it to a page that
        // has re-flowed. Anchor to the text that is now on screen instead.
        const range = view.lastLocation?.range
        if (range) { try { await view.renderer.scrollToAnchor?.(range) } catch { /* stay put */ } }
        found = true
      }
      else {
        const l = cleanLocator(d.locator)
        if (l) found = await goToLocator(l, d.flash === true)
      }
      if (requestId) post({ type: 'located', requestId, found })
      return
    }
    case 'next':
    case 'prev':
    case 'next-chapter':
    case 'prev-chapter':
      await turn(d.type)
      return
    case 'search':
      await runSearch(typeof d.query === 'string' ? d.query.slice(0, 200) : '', typeof d.requestId === 'number' ? d.requestId : 0)
      return
    case 'search-clear':
      searchSeq++
      view?.clearSearch()
      return
    case 'dismiss':
      closeNote()
      return
    case 'paint':
      await highlights.setItems(cleanPaintItems(d.annotations))
      return
    case 'cursor':
      if (d.op === 'move') await cursor.move(Math.max(-50, Math.min(50, Math.trunc(Number(d.delta)) || 0)), d.extend === true)
      else if (d.op === 'clear') cursor.clear()
      else if (d.op === 'hide' || d.op === 'show') cursor.setHidden(d.op === 'hide')
      return
    case 'speech': {
      if (d.op === 'stop') { speech.stop(); return }
      const requestId = typeof d.requestId === 'number' ? d.requestId : 0
      if (!requestId || (d.op !== 'start' && d.op !== 'next' && d.op !== 'prev' && d.op !== 'current')) return
      let passage: Awaited<ReturnType<SpeechReader['passage']>> = null
      try { passage = await speech.passage(d.op) } catch { passage = null }
      post({ type: 'speech-passage', requestId, end: !passage, text: passage?.text ?? '', nextText: passage?.nextText ?? '', index: passage?.index ?? 0, total: passage?.total ?? 0 })
      return
    }
    case 'speech-word':
      if (typeof d.start === 'number' && typeof d.end === 'number') speech.word(d.start, d.end)
      return
    case 'clear-selection':
      for (const c of view?.renderer.getContents() ?? []) c.doc.getSelection()?.removeAllRanges()
      return
  }
}

window.addEventListener('keydown', (e) => forwardKey(e))
window.addEventListener('wheel', (e) => {
  // The note card scrolls itself; everything else on the reader page turns.
  if ((e.target as Element | null)?.closest?.('#note-card, #note-backdrop')) return
  onWheel(e)
}, { passive: false })
// Only a failed open is reported to the app (see handle().catch(fail)). A stray
// error from the engine while a book is on screen must not replace the book
// with an error page.
window.addEventListener('error', (e) => console.warn('[reader]', e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => console.warn('[reader]', e.reason))

const style = document.createElement('style')
style.textContent = `
html, body { height: 100%; margin: 0; overflow: hidden; }
body > foliate-view { display: block; width: 100%; height: 100%; }
#note-backdrop { position: fixed; inset: 0; z-index: 10; }
#note-card {
  /* Clear of the bottom strip where the app floats its reading-mode keys. */
  position: fixed; z-index: 11; left: 50%; bottom: 52px; transform: translateX(-50%);
  width: min(680px, calc(100% - 32px)); height: min(42vh, 340px);
  border: 1px solid; border-radius: 10px; overflow: hidden;
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.35);
}
#note-card > foliate-view { display: block; width: 100%; height: 100%; }
/* Page-turn arrows: inside the side margins (never over text), shown when
   the pointer comes near. */
.page-edge {
  position: fixed; top: 30%; bottom: 30%; width: 40px; z-index: 5;
  display: flex; align-items: center; justify-content: center;
  cursor: pointer; opacity: 0; transition: opacity 150ms ease;
  color: inherit;
}
.page-edge-left { left: 0; }
.page-edge-right { right: 0; }
.page-edge:hover { opacity: 0.7; }
.page-edge svg { pointer-events: none; }
`
document.head.append(style)
document.body.append(edgeArrow('left'), edgeArrow('right'))

post({ type: 'hello' })
