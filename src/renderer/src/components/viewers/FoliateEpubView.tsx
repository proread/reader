/**
 * EPUB viewer: the original book, rendered by foliate-js in the isolated
 * reader frame (proread-reader://app — see src/renderer/src/reader/).
 *
 * This component is the app side of that frame. It owns the chrome (header,
 * contents, search, progress), persists where the reader is, and translates
 * between the app (history, shortcuts, theme) and the reader over the bridge.
 * Everything arriving from the frame is validated first: the frame hosts book
 * content and is not trusted.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  READER_ORIGIN, READER_URL, CHANNEL, validateReaderMessage, rateLimiter,
  type AppMessage, type ReaderPrefs, type ReaderMessage, type RelocateInfo, type TocItem, type Flow, type SearchHit, type PaintItem,
} from '../../reader/bridge'
import { parseLocator, serializeLocator, fromAnnotation, type Locator } from '../../../../shared/locator'
import { colorFor, type Annotation } from '../../lib/annotations'
import { UnplacedHighlights } from '../UnplacedHighlights'
import { showToast } from '../../lib/toast'
import { savePosition, loadPosition } from '../../lib/scroll-memory'
import { useAppIsDark } from '../../lib/app-theme'

export interface FoliateEpubViewProps {
  filePath: string
  fileName: string
  rootDir: string
  onClose?: () => void
  onGoBack?: () => void
  canGoBack?: boolean
  onToggleNotes?: () => void
  onToggleSpeech?: () => void
  /** An in-book jump is about to replace this position (serialized Locator). */
  onJump?: (fromLocator: string) => void
  /** Changes when history restores a position in this same book. */
  navSeq?: number
  /**
   * A citation to show: go to the passage and flash it. A new requestId
   * re-runs it, so clicking the same citation twice flashes twice. Ignored
   * unless its locator is for this book.
   */
  citation?: { locator: Locator; requestId: number }
  /** The book's highlights, from its sidecar file. */
  annotations?: Annotation[]
  /** The book's own href for the chapter an index block came from, if known. */
  hrefForBlock?: (blockId: string) => string | undefined
  /** Text was selected in the book (rect in app-window coordinates), or the selection went away. */
  onSelection?: (sel: { locator: Locator; rect: { left: number; top: number; bottom: number; width: number }; clear: () => void } | null) => void
  /** A highlight was clicked; the point is just under it, in app-window coordinates. */
  onAnnotationClick?: (id: string, x: number, y: number) => void
  /** The keyboard cursor moved, or (null) went away. */
  onCursor?: (cursor: ReaderCursor | null) => void
  /** Filled with the book's controls while it is open. */
  apiRef?: React.MutableRefObject<ReaderApi | null>
}

/** The keyboard cursor's window, as the app sees it. */
export interface ReaderCursor {
  /** Text of each block the window covers. */
  blocks: string[]
  /** A Locator for the whole window (for Highlight / Note). */
  locator?: Locator
  /** Where the window is on screen, in app-window coordinates; absent when scrolled away. */
  rect?: { left: number; top: number; right: number; bottom: number }
}

/** One passage for read-aloud. */
export interface ReaderPassage { text: string; nextText: string; index: number; total: number }

/** What the app can ask of the book while it is open. */
export interface ReaderApi {
  cursorMove: (delta: number, extend: boolean) => void
  cursorClear: () => void
  /** Hide or show the cursor's tint without moving it (for a clean snip). */
  cursorTint: (visible: boolean) => void
  /** The passage to speak next; null at the end of the book. */
  speechPassage: (op: 'start' | 'next' | 'prev' | 'current') => Promise<ReaderPassage | null>
  /** Mark the word being spoken (offsets into the current passage). */
  speechWord: (start: number, end: number) => void
  speechStop: () => void
}

/** Ids for highlights written by hand without one: stable for a given file. */
const paintId = (a: Annotation, i: number): string => a.id || `hw${i}`

const FONT_STEPS = [0.8, 0.9, 1, 1.1, 1.25, 1.4, 1.6, 1.8, 2.1, 2.5]
const stepFont = (scale: number, dir: -1 | 0 | 1): number => {
  if (dir === 0) return 1
  const i = FONT_STEPS.reduce((best, s, k) => (Math.abs(s - scale) < Math.abs(FONT_STEPS[best] - scale) ? k : best), 0)
  return FONT_STEPS[Math.min(FONT_STEPS.length - 1, Math.max(0, i + dir))]
}

/** The app theme's colours, re-read whenever the theme class changes. */
function useThemeColors(): { background: string; foreground: string } {
  const read = useCallback(() => {
    const cs = getComputedStyle(document.documentElement)
    return { background: cs.getPropertyValue('--background').trim(), foreground: cs.getPropertyValue('--foreground').trim() }
  }, [])
  const [colors, setColors] = useState(read)
  useEffect(() => {
    const obs = new MutationObserver(() => setColors(read()))
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => obs.disconnect()
  }, [read])
  return colors
}

const iconProps = { width: 14, height: 14, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
const btn = 'p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors shrink-0'

function TocList({ items, depth, currentHref, onPick }: { items: TocItem[]; depth: number; currentHref: string; onPick: (href: string) => void }) {
  return (
    <ul className="list-none m-0 p-0">
      {items.map((item, i) => {
        const current = !!currentHref && item.href === currentHref
        return (
          <li key={`${item.href}-${i}`}>
            <button
              data-testid="epub-toc-item"
              data-current={current ? 'true' : undefined}
              onClick={() => onPick(item.href)}
              className={`w-full text-left text-xs py-1 pr-2 rounded truncate transition-colors ${current ? 'bg-secondary text-foreground font-medium' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}
              style={{ paddingLeft: 8 + depth * 12 }}
              title={item.label}
            >
              {item.label || '(untitled)'}
            </button>
            {item.children && <TocList items={item.children} depth={depth + 1} currentHref={currentHref} onPick={onPick} />}
          </li>
        )
      })}
    </ul>
  )
}

export function FoliateEpubView({ filePath, fileName, rootDir, onClose, onGoBack, canGoBack, onToggleNotes, onToggleSpeech, onJump, navSeq, citation, annotations, hrefForBlock, onSelection, onAnnotationClick, onCursor, apiRef }: FoliateEpubViewProps) {
  const frameRef = useRef<HTMLIFrameElement>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [toc, setToc] = useState<TocItem[]>([])
  const [showToc, setShowToc] = useState(false)
  const [info, setInfo] = useState<RelocateInfo | null>(null)
  const [fontScale, setFontScale] = useState(1)
  const [flow, setFlow] = useState<Flow>('scrolled')
  const [fixedLayout, setFixedLayout] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [searching, setSearching] = useState(false)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const dark = useAppIsDark()
  const colors = useThemeColors()
  const prefs = useMemo<ReaderPrefs>(() => ({
    theme: {
      dark,
      background: colors.background || (dark ? '#1b1b1b' : '#ffffff'),
      foreground: colors.foreground || (dark ? '#e6e6e6' : '#1b1b1b'),
      link: dark ? '#8ab4f8' : '#1a56c4',
      selection: dark ? 'rgba(138,180,248,0.35)' : 'rgba(26,86,196,0.22)',
    },
    fontScale,
    flow,
  }), [dark, colors.background, colors.foreground, fontScale, flow])

  // Live values for callbacks that must not re-subscribe on every change.
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs
  const docHashRef = useRef('')
  const lastLocatorRef = useRef<Locator | null>(null)
  const openedRef = useRef(false)
  const searchSeqRef = useRef(0)
  const onJumpRef = useRef(onJump)
  onJumpRef.current = onJump
  const onSelectionRef = useRef(onSelection)
  onSelectionRef.current = onSelection
  const onAnnotationClickRef = useRef(onAnnotationClick)
  onAnnotationClickRef.current = onAnnotationClick
  const [unplacedIds, setUnplacedIds] = useState<string[]>([])
  // How many highlights found their passage; null until the book has answered.
  const [placedCount, setPlacedCount] = useState<number | null>(null)
  const citationSeqRef = useRef(0)
  const onCursorRef = useRef(onCursor)
  onCursorRef.current = onCursor
  const speechSeqRef = useRef(0)
  const speechWaitRef = useRef<{ id: number; resolve: (p: ReaderPassage | null) => void } | null>(null)
  const saveTimerRef = useRef<number | undefined>(undefined)
  const readerKeyRef = useRef<(m: Extract<ReaderMessage, { type: 'key' }>) => void>(() => {})

  const send = useCallback((message: AppMessage, transfer?: Transferable[]) => {
    frameRef.current?.contentWindow?.postMessage({ channel: CHANNEL, ...message }, READER_ORIGIN, transfer ?? [])
  }, [])

  const persist = useCallback((patch: { locator?: string; flow?: Flow; fontScale?: number; progress?: number }) => {
    const hash = docHashRef.current
    if (!hash) return
    void window.electronAPI.readingStateSet(rootDir, hash, patch)
  }, [rootDir])

  // --- open: hash + saved state + bytes, once the frame says hello ---------
  const openBook = useCallback(async () => {
    if (openedRef.current) return
    openedRef.current = true
    try {
      const hash = (await window.electronAPI.getFileHash(filePath)) || ''
      docHashRef.current = hash
      const saved = hash ? await window.electronAPI.readingStateGet(rootDir, hash) : {}
      const initialFlow: Flow = saved.flow === 'paginated' ? 'paginated' : 'scrolled'
      const initialScale = typeof saved.fontScale === 'number' ? saved.fontScale : 1
      setFlow(initialFlow)
      setFontScale(initialScale)
      // A position remembered this session (tab switch, history) wins over the
      // one saved on disk, which is where the book was last left.
      const locator = parseLocator(loadPosition(filePath)?.locator) ?? parseLocator(saved.locator)
      const bytes = await window.electronAPI.epubReadBook(filePath)
      const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      send({ type: 'open', bytes: buffer, docHash: hash, prefs: { ...prefsRef.current, flow: initialFlow, fontScale: initialScale }, locator }, [buffer])
    } catch (err) {
      setStatus('error')
      setError(String((err as Error)?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    }
  }, [filePath, rootDir, send])

  // --- messages from the reader frame ---------------------------------------
  useEffect(() => {
    const allow = rateLimiter()
    const onMessage = (e: MessageEvent): void => {
      // Only the reader page itself: not its section frames, not anything else.
      if (e.source !== frameRef.current?.contentWindow || e.origin !== READER_ORIGIN) return
      if (!allow()) return
      const m: ReaderMessage | null = validateReaderMessage(e.data)
      if (!m) return
      switch (m.type) {
        case 'hello':
          void openBook()
          break
        case 'ready':
          setToc(m.toc)
          setFixedLayout(m.fixedLayout)
          setStatus('ready')
          break
        case 'error':
          // An error before the book is ready is fatal for this open; later
          // ones (a broken link, a bad section) are not.
          setStatus((s) => (s === 'ready' ? s : 'error'))
          setError((prev) => prev || m.message)
          break
        case 'relocate': {
          const previous = lastLocatorRef.current
          // The reader marks a relocate as a jump only for moves the reader
          // made (contents, link, search, citation) — not for restores.
          if (m.info.jump && previous) onJumpRef.current?.(serializeLocator(previous))
          lastLocatorRef.current = m.info.locator
          setInfo(m.info)
          const serialized = serializeLocator(m.info.locator)
          savePosition(filePath, { locator: serialized })
          window.clearTimeout(saveTimerRef.current)
          saveTimerRef.current = window.setTimeout(() => persist({ locator: serialized, progress: m.info.fraction }), 600)
          break
        }
        case 'key':
          readerKeyRef.current(m)
          break
        case 'open-external':
          // Already reduced to http/https/mailto by the validator; main opens
          // http(s) in the system browser and denies everything else.
          window.open(m.url, '_blank')
          break
        case 'selection': {
          // The rect is in the reader page's coordinates; the toolbar lives in
          // the app window, so offset it by where the frame sits.
          const frame = frameRef.current?.getBoundingClientRect()
          if (!frame) break
          const left = frame.left + m.rect.x
          const top = frame.top + m.rect.y
          onSelectionRef.current?.({
            locator: m.locator,
            rect: { left, top, bottom: top + m.rect.height, width: m.rect.width },
            clear: () => send({ type: 'clear-selection' }),
          })
          break
        }
        case 'selection-cleared':
          onSelectionRef.current?.(null)
          break
        case 'pointer-down':
          // Stand in for the click the app document never saw, so anything
          // that closes on an outside press closes for a press in the book.
          frameRef.current?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
          break
        case 'annotation-click': {
          const frame = frameRef.current?.getBoundingClientRect()
          if (frame) onAnnotationClickRef.current?.(m.id, frame.left + m.rect.x, frame.top + m.rect.y + m.rect.height)
          break
        }
        case 'placement':
          setUnplacedIds(m.unplaced)
          setPlacedCount(m.placed.length)
          break
        case 'cursor': {
          if (!m.active) { onCursorRef.current?.(null); break }
          const frame = frameRef.current?.getBoundingClientRect()
          const rect = frame && m.rect
            ? { left: frame.left + m.rect.x, top: frame.top + m.rect.y, right: frame.left + m.rect.x + m.rect.width, bottom: frame.top + m.rect.y + m.rect.height }
            : undefined
          onCursorRef.current?.({ blocks: m.blocks, locator: m.locator, rect })
          break
        }
        case 'speech-passage': {
          const waiting = speechWaitRef.current
          if (!waiting || waiting.id !== m.requestId) break
          speechWaitRef.current = null
          waiting.resolve(m.end ? null : { text: m.text, nextText: m.nextText, index: m.index, total: m.total })
          break
        }
        case 'located':
          // Only citations ask to be told; the reader has already opened the
          // chapter the passage was cited from.
          if (m.requestId === citationSeqRef.current && !m.found) {
            showToast('Passage not found', 'Opened the chapter it was cited from.')
          }
          break
        case 'search-results':
          if (m.requestId !== searchSeqRef.current) break
          if (m.items.length) setHits((prev) => [...prev, ...m.items])
          if (m.done) setSearching(false)
          break
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath, openBook, persist])

  // Flush the pending position write when the view goes away.
  useEffect(() => () => {
    window.clearTimeout(saveTimerRef.current)
    const l = lastLocatorRef.current
    if (l) persist({ locator: serializeLocator(l) })
  }, [persist])

  // --- the book's controls, for keyboard reading and read-aloud -------------
  useEffect(() => {
    if (!apiRef) return
    const api: ReaderApi = {
      cursorMove: (delta, extend) => send({ type: 'cursor', op: 'move', delta, extend }),
      cursorClear: () => send({ type: 'cursor', op: 'clear' }),
      cursorTint: (visible) => send({ type: 'cursor', op: visible ? 'show' : 'hide' }),
      speechPassage: (op) => new Promise<ReaderPassage | null>((resolve) => {
        // A newer request supersedes one still waiting.
        speechWaitRef.current?.resolve(null)
        const id = ++speechSeqRef.current
        speechWaitRef.current = { id, resolve }
        send({ type: 'speech', op, requestId: id })
        // Opening the next chapter can take a moment; never wait for ever.
        window.setTimeout(() => {
          if (speechWaitRef.current?.id === id) { speechWaitRef.current = null; resolve(null) }
        }, 20000)
      }),
      speechWord: (start, end) => send({ type: 'speech-word', start, end }),
      speechStop: () => {
        speechWaitRef.current?.resolve(null)
        speechWaitRef.current = null
        send({ type: 'speech', op: 'stop' })
      },
    }
    apiRef.current = status === 'ready' ? api : null
    return () => { apiRef.current = null }
  }, [apiRef, send, status])

  // --- citations: go to the cited passage once the book is ready ------------
  useEffect(() => {
    if (status !== 'ready' || !citation) return
    if (citation.requestId === citationSeqRef.current) return
    if (citation.locator.docHash !== docHashRef.current) return // a citation into another book
    citationSeqRef.current = citation.requestId
    // The app records history for a citation click itself, so the reader
    // must not record the same jump again.
    send({ type: 'goTo', locator: citation.locator, flash: true, silent: true, requestId: citation.requestId })
  }, [citation, status, send])

  // --- highlights: the sidecar's annotations, drawn by the reader -----------
  // Re-sent whenever the sidecar changes (a new highlight, a colour or note
  // edit, an agent's `proread notes add`), so the book never needs reopening.
  const paintItems = useMemo<PaintItem[]>(() => {
    const hash = docHashRef.current
    return (annotations ?? [])
      .map((a, i) => ({ a, i }))
      .filter(({ a }) => !a.region && a.quote.trim())
      .map(({ a, i }) => {
        const locator = fromAnnotation(hash, a)
        if (!locator.href && a.cite?.blockId) {
          const href = hrefForBlock?.(a.cite.blockId)
          if (href) locator.href = href
        }
        return { id: paintId(a, i), color: colorFor(a.color), locator }
      })
    // status: docHashRef is set by the time the book is ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [annotations, hrefForBlock, status])

  useEffect(() => {
    if (status === 'ready') send({ type: 'paint', annotations: paintItems })
  }, [paintItems, status, send])

  const unplaced = useMemo(() => {
    if (!unplacedIds.length) return []
    const ids = new Set(unplacedIds)
    return (annotations ?? []).filter((a, i) => ids.has(paintId(a, i)))
  }, [annotations, unplacedIds])

  // --- prefs follow the theme, text size and flow ---------------------------
  useEffect(() => {
    if (status === 'ready') send({ type: 'prefs', prefs })
  }, [prefs, status, send])

  const changeFont = useCallback((dir: -1 | 0 | 1) => {
    setFontScale((s) => {
      const next = stepFont(s, dir)
      persist({ fontScale: next })
      return next
    })
  }, [persist])

  const toggleFlow = useCallback(() => {
    setFlow((f) => {
      const next: Flow = f === 'scrolled' ? 'paginated' : 'scrolled'
      persist({ flow: next })
      return next
    })
  }, [persist])

  // ⌘+ / ⌘− / ⌘0 mean text size while a book is showing.
  useEffect(() => {
    window.electronAPI.claimTextSize(true)
    const off = window.electronAPI.onTextSizeShortcut((dir) => changeFont(dir))
    return () => { off(); window.electronAPI.claimTextSize(false) }
  }, [changeFont])

  // --- navigation ------------------------------------------------------------
  const goToHref = useCallback((href: string) => send({ type: 'goTo', href }), [send])
  const goToLocator = useCallback((locator: Locator, flash = true) => send({ type: 'goTo', locator, flash }), [send])

  // History restored a position inside this same book.
  const firstNav = useRef(true)
  useEffect(() => {
    if (firstNav.current) { firstNav.current = false; return }
    const locator = parseLocator(loadPosition(filePath)?.locator)
    if (!locator) return
    send({ type: 'goTo', locator, flash: false, silent: true })
  }, [navSeq, filePath, send])

  // --- search ----------------------------------------------------------------
  const runSearch = useCallback((q: string) => {
    const requestId = ++searchSeqRef.current
    setHits([])
    setSearching(!!q.trim())
    send({ type: 'search', query: q, requestId })
  }, [send])

  const openSearch = useCallback(() => {
    setSearchOpen(true)
    setTimeout(() => searchInputRef.current?.select(), 30)
  }, [])

  const closeSearch = useCallback(() => {
    searchSeqRef.current++
    setSearchOpen(false)
    setHits([])
    setSearching(false)
    send({ type: 'search-clear' })
  }, [send])

  // ⌘F (claimed by main and delivered over IPC) opens in-book search.
  useEffect(() => window.electronAPI.onShortcutFind(() => (searchOpen ? closeSearch() : openSearch())), [searchOpen, openSearch, closeSearch])

  // --- keys ------------------------------------------------------------------
  // Keys pressed inside the book arrive over the bridge (allowlisted). Text
  // size and find are handled here; the rest are re-dispatched so the app's
  // own shortcut handlers see them as if focus had been in the window.
  const handleReaderKey = useCallback((m: Extract<ReaderMessage, { type: 'key' }>) => {
    const mod = m.meta || m.ctrl
    if (mod && (m.key === '=' || m.key === '+')) return changeFont(1)
    if (mod && m.key === '-') return changeFont(-1)
    if (mod && m.key === '0') return changeFont(0)
    if (mod && m.key.toLowerCase() === 'f' && !m.shift) return openSearch()
    // Dispatched on the document so capture-phase listeners there (the
    // selection toolbar's H / N) see it as well as window-level shortcuts.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: m.key, metaKey: m.meta, ctrlKey: m.ctrl, shiftKey: m.shift, altKey: m.alt, bubbles: true, cancelable: true }))
  }, [changeFont, openSearch])
  readerKeyRef.current = handleReaderKey

  // Escape / page keys while focus is in the app window rather than the book.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null
      const typing = !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)
      if (e.key === 'Escape') {
        if (searchOpen) { closeSearch(); return }
        if (showToc) { setShowToc(false); return }
        send({ type: 'dismiss' })
        return
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey || !e.isTrusted) return
      if (flow === 'paginated' && (e.key === 'ArrowRight' || e.key === 'PageDown')) send({ type: 'next' })
      if (flow === 'paginated' && (e.key === 'ArrowLeft' || e.key === 'PageUp')) send({ type: 'prev' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [flow, searchOpen, showToc, closeSearch, send])

  const percent = info ? Math.round(info.fraction * 100) : 0
  const title = info?.tocLabel || fileName

  return (
    <div
      className="h-full flex flex-col"
      data-testid="foliate-epub-view"
      data-status={status}
      data-highlights-placed={placedCount ?? undefined}
      data-highlights-unplaced={placedCount === null ? undefined : unplacedIds.length}
    >
      <div className="drag-region h-8 flex items-center justify-between px-4 bg-card shrink-0">
        <div className="no-drag flex items-center gap-2 min-w-0">
          {canGoBack && onGoBack && (
            <button onClick={onGoBack} className={btn} title="Go back">
              <svg {...iconProps}><polyline points="15 18 9 12 15 6" /></svg>
            </button>
          )}
          <button onClick={() => setShowToc((t) => !t)} className={btn} title="Table of contents" data-testid="epub-toc-toggle">
            <svg {...iconProps}><line x1="3" y1="6" x2="21" y2="6" /><line x1="3" y1="12" x2="21" y2="12" /><line x1="3" y1="18" x2="21" y2="18" /></svg>
          </button>
          <span className="text-sm font-medium truncate" data-testid="epub-chapter-title">{title}</span>
        </div>
        <div className="no-drag flex items-center gap-1">
          <UnplacedHighlights items={unplaced} onOpen={onAnnotationClick} />
          {status === 'ready' && (
            <span className="text-xs text-muted-foreground tabular-nums px-1" data-testid="epub-progress" title="Progress through the book">{percent}%</span>
          )}
          <button onClick={() => (searchOpen ? closeSearch() : openSearch())} className={btn} title="Search in book (⌘F)" data-testid="epub-search-toggle">
            <svg {...iconProps}><circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.65" y2="16.65" /></svg>
          </button>
          {!fixedLayout && (
            <>
              <button onClick={() => changeFont(-1)} className={btn} title="Smaller text (⌘−)" data-testid="epub-font-smaller">
                <span className="text-[11px] font-medium leading-none px-0.5">A</span>
              </button>
              <button onClick={() => changeFont(1)} className={btn} title="Larger text (⌘+)" data-testid="epub-font-larger">
                <span className="text-[15px] font-medium leading-none px-0.5">A</span>
              </button>
              <button onClick={toggleFlow} className={btn} title={flow === 'scrolled' ? 'Switch to pages' : 'Switch to scrolling'} data-testid="epub-flow-toggle" data-flow={flow}>
                {flow === 'scrolled' ? (
                  <svg {...iconProps}><rect x="3" y="4" width="8" height="16" rx="1" /><rect x="13" y="4" width="8" height="16" rx="1" /></svg>
                ) : (
                  <svg {...iconProps}><rect x="6" y="3" width="12" height="18" rx="1" /><line x1="9" y1="8" x2="15" y2="8" /><line x1="9" y1="12" x2="15" y2="12" /><line x1="9" y1="16" x2="15" y2="16" /></svg>
                )}
              </button>
            </>
          )}
          {onToggleSpeech && (
            <button onClick={onToggleSpeech} data-testid="speech-toggle-button" className={btn} title="Listen (read aloud)">
              <svg {...iconProps}><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" /><path d="M15.54 8.46a5 5 0 0 1 0 7.07" /><path d="M19.07 4.93a10 10 0 0 1 0 14.14" /></svg>
            </button>
          )}
          {onToggleNotes && (
            <button onClick={onToggleNotes} data-testid="notes-toggle" className={btn} title="Notes & highlights (split view)">
              <svg {...iconProps}><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><polyline points="14 2 14 8 20 8" /><line x1="16" y1="13" x2="8" y2="13" /><line x1="16" y1="17" x2="8" y2="17" /></svg>
            </button>
          )}
          <button onClick={() => send({ type: 'prev' })} className={btn} title={flow === 'paginated' ? 'Previous page' : 'Back a screen'} data-testid="epub-prev">
            <svg {...iconProps}><polyline points="15 18 9 12 15 6" /></svg>
          </button>
          <button onClick={() => send({ type: 'next' })} className={btn} title={flow === 'paginated' ? 'Next page' : 'Forward a screen'} data-testid="epub-next">
            <svg {...iconProps}><polyline points="9 18 15 12 9 6" /></svg>
          </button>
          {onClose && (
            <button onClick={onClose} className={btn} title="Close">
              <svg {...iconProps}><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
            </button>
          )}
        </div>
      </div>
      {/* Hairline progress: where you are in the book, without a number in the way. */}
      <div className="h-px shrink-0 bg-border relative">
        <div className="absolute left-0 top-0 h-full bg-muted-foreground" style={{ width: `${percent}%`, transition: 'width 200ms ease' }} />
      </div>

      <div className="flex-1 min-h-0 flex relative">
        {showToc && (
          <div className="w-64 shrink-0 overflow-y-auto border-r border-border bg-card p-2" data-testid="epub-toc">
            <div className="text-[11px] uppercase tracking-wide text-muted-foreground px-2 pb-1">Contents</div>
            {toc.length ? (
              <TocList items={toc} depth={0} currentHref={info?.tocHref || ''} onPick={goToHref} />
            ) : (
              <div className="text-xs text-muted-foreground px-2 py-1">This book has no table of contents.</div>
            )}
          </div>
        )}

        <div className="flex-1 min-w-0 relative" style={{ background: 'var(--background)' }}>
          <iframe
            ref={frameRef}
            src={READER_URL}
            title={fileName}
            // The reader is another origin with no access to the app; the
            // sandbox additionally rules out top navigation, popups and forms.
            sandbox="allow-scripts allow-same-origin"
            className="w-full h-full border-0 block"
            data-testid="epub-reader-frame"
          />
          {status === 'loading' && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none" style={{ background: 'var(--background)' }}>
              <p className="text-muted-foreground text-sm">Opening…</p>
            </div>
          )}
          {status === 'error' && (
            <div className="absolute inset-0 flex items-center justify-center" style={{ background: 'var(--background)' }} data-testid="epub-error">
              <div className="text-sm text-center max-w-sm px-4">
                <div className="mb-1 text-foreground">Can’t open {fileName}</div>
                <div className="text-muted-foreground">{error || 'The book could not be read.'}</div>
              </div>
            </div>
          )}
        </div>

        {searchOpen && (
          <div className="w-72 shrink-0 flex flex-col border-l border-border bg-card" data-testid="epub-search">
            <div className="p-2">
              <input
                ref={searchInputRef}
                data-testid="epub-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') runSearch(query)
                  if (e.key === 'Escape') { e.stopPropagation(); closeSearch() }
                }}
                placeholder="Search in book"
                className="w-full text-xs rounded px-2 py-1.5 outline-none bg-background border border-border text-foreground"
              />
              <div className="text-[11px] text-muted-foreground px-0.5 pt-1" data-testid="epub-search-status">
                {searching ? `Searching… ${hits.length} so far` : hits.length ? `${hits.length} match${hits.length === 1 ? '' : 'es'}` : query.trim() ? 'Press Enter to search' : ''}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-2 pb-2">
              {hits.map((h, i) => (
                <button
                  key={i}
                  data-testid="epub-search-hit"
                  onClick={() => goToLocator(h.locator)}
                  className="w-full text-left text-xs rounded px-2 py-1.5 mb-0.5 hover:bg-secondary transition-colors"
                >
                  {h.label && <div className="text-[10px] text-muted-foreground truncate">{h.label}</div>}
                  <div className="text-muted-foreground" style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                    {h.pre}<span className="text-foreground font-medium">{h.match}</span>{h.post}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
