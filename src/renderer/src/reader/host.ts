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
import { CHANNEL, cleanPrefs, cleanLocator, isForwardableKey, type ReaderPrefs, type ReaderMessage, type TocItem } from './bridge'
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
  view.addEventListener('load', (e) => onSectionLoad((e as CustomEvent).detail.doc))
  view.addEventListener('relocate', (e) => onRelocate((e as CustomEvent).detail))
  view.addEventListener('external-link', (e) => {
    // Never let the browser open a link from a book; ask the app, which
    // decides by scheme.
    e.preventDefault()
    const href = String((e as CustomEvent).detail?.href_ ?? '')
    post({ type: 'open-external', url: href })
  })
  view.addEventListener('link', () => { jumpPending = true })

  await view.open(book)
  applyPrefs()
  await view.init({ lastLocation: initial?.cfi || null, showTextStart: true })

  post({
    type: 'ready',
    title: text(book.metadata?.title),
    author: text(book.metadata?.author),
    language: text(book.metadata?.language),
    fixedLayout: view.isFixedLayout,
    toc: tocOf(book.toc),
    sectionCount: book.sections.length,
  })
}

function close(): void {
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
  renderer.setAttribute('flow', prefs.flow)
  renderer.setAttribute('max-inline-size', '720px')
  renderer.setAttribute('max-column-count', '1')
  renderer.setAttribute('gap', '6%')
  renderer.setStyles?.(readerStyles(prefs))
}

// --- events from the book --------------------------------------------------

function onSectionLoad(doc: Document): void {
  // Keys pressed while focus is inside the book never reach the app window,
  // so forward the app's shortcuts (and only those).
  doc.addEventListener('keydown', forwardKey)
}

function forwardKey(e: KeyboardEvent): void {
  if (!isForwardableKey(e.key, e.metaKey, e.ctrlKey)) return
  const target = e.target as HTMLElement | null
  if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
  if (e.metaKey || e.ctrlKey) e.preventDefault()
  post({ type: 'key', key: e.key, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey })
}

const QUOTE_CHARS = 160

function onRelocate(loc: FoliateLocation): void {
  if (!view || !book) return
  const index = (loc.section?.current ?? 1) - 1
  const section = book.sections[Math.max(0, index)]
  const exact = (loc.range?.toString() ?? '').replace(/\s+/g, ' ').trim().slice(0, QUOTE_CHARS)
  const locator: Locator = { docHash, quote: { exact }, progression: loc.fraction ?? 0 }
  if (loc.cfi) locator.cfi = loc.cfi
  if (section && typeof section.id === 'string') locator.href = section.id
  post({
    type: 'relocate',
    info: {
      locator,
      fraction: loc.fraction ?? 0,
      tocLabel: String(loc.tocItem?.label ?? '').trim(),
      tocHref: String(loc.tocItem?.href ?? ''),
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
      jumpPending = true
      const requestId = typeof d.requestId === 'number' ? d.requestId : 0
      let found = false
      if (typeof d.href === 'string') found = !!(await view.goTo(d.href))
      else if (typeof d.fraction === 'number') { await view.goToFraction(Math.min(1, Math.max(0, d.fraction))); found = true }
      else {
        const l = cleanLocator(d.locator)
        if (l?.cfi) found = !!(await view.goTo(l.cfi))
        else if (l?.href) found = !!(await view.goTo(l.href))
      }
      if (requestId) post({ type: 'located', requestId, found })
      return
    }
    case 'next':
      await view?.next()
      return
    case 'prev':
      await view?.prev()
      return
  }
}

window.addEventListener('keydown', forwardKey)
window.addEventListener('error', (e) => fail(e.error ?? e.message))
window.addEventListener('unhandledrejection', (e) => fail(e.reason))

const style = document.createElement('style')
style.textContent = 'html, body { height: 100%; margin: 0; overflow: hidden; } foliate-view { display: block; width: 100%; height: 100%; }'
document.head.append(style)

post({ type: 'hello' })
