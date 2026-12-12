import { useState, useRef, useEffect, useCallback } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { Minus, Plus, ChevronLeft, ChevronRight, FileText, MoreVertical, Check } from 'lucide-react'
import 'react-pdf/dist/Page/TextLayer.css'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import { savePosition, loadPosition } from '../../lib/scroll-memory'
import { normalizeForMatch } from '../../lib/annotations'
import { useZoomTarget, type ZoomDir } from '../../lib/zoom'

// Everything pdf.js needs ships with the app: the worker, the character maps
// and the standard fonts. Nothing is fetched from the internet (the worker
// used to come from unpkg.com, so PDFs failed to open offline).
pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl
const PDF_OPTIONS = {
  cMapUrl: new URL('pdfjs/cmaps/', document.baseURI).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('pdfjs/standard_fonts/', document.baseURI).href,
}

// Custom fit icons matching Kerns
function FitWidthIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <polyline points="9,9 6,12 9,15" />
      <polyline points="15,9 18,12 15,15" />
    </svg>
  )
}

function FitPageIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={className}>
      <rect x="3" y="5" width="18" height="14" rx="2" />
      <polyline points="9,10 12,7.5 15,10" />
      <polyline points="9,14 12,16.5 15,14" />
    </svg>
  )
}

interface BboxHighlight {
  x: number
  y: number
  width: number
  height: number
  /** Page this box is on; defaults to highlightPageNumber (single-page highlights). */
  page?: number
  /** The box scrolling should keep in view (reading cursor head). */
  head?: boolean
}

interface OutlineNode {
  title: string
  dest: string | any[] | null
  items: OutlineNode[]
}

interface PDFViewerProps {
  filePath: string
  fileName?: string
  onPageChange?: (page: number, totalPages: number) => void
  onDocumentReady?: () => void
  highlightBboxes?: BboxHighlight[]
  /** Persistent annotation highlights from the sidecar (page + bbox + color).
   *  `bbox` is the whole source block's box (used as a fallback and for click
   *  hit-testing); when `quote` is present we try to paint a tighter box
   *  around just the highlighted text instead, via the live text layer. */
  annotationHighlights?: Array<{ id: string; page: number; bbox: BboxHighlight; color: string; quote?: string }>
  /** Fired when a click lands inside a highlight (hit-tested, so the text
   *  layer keeps working for selection). */
  onAnnotationClick?: (id: string, clientX: number, clientY: number) => void
  /** Open the notes sidecar beside the document. */
  onToggleNotes?: () => void
  onToggleSpeech?: () => void
  /** A region was drawn on a page (bbox normalized to the rendered page). */
  onRegionSelected?: (page: number, bbox: { x: number; y: number; width: number; height: number }) => void
  /** Open this document at a page in a new tab (⌘-click on an internal link). */
  onOpenPageInNewTab?: (page: number) => void
  /** Open at this page instead of the remembered position (new-tab links). */
  initialPage?: number
  highlightPageNumber?: number
  highlightRequestId?: number
  /** 'pulse' (default): a citation jump — pulsing wash, scrolled to center.
   *  'cursor': the keyboard reading cursor — steady, scrolled only as far as
   *  needed to keep it in view. */
  highlightVariant?: 'pulse' | 'cursor'
  onClose?: () => void
  onGoBack?: () => void
  canGoBack?: boolean
  onGoForward?: () => void
  canGoForward?: boolean
  /** An in-document jump (link/outline/page-entry) is about to happen; reports the source page. */
  onJump?: (fromPage: number) => void
}

const PAGE_BUFFER = 3
const ESTIMATED_PAGE_HEIGHT = 1100
const MIN_ZOOM = 0.5
const MAX_ZOOM = 3.0
const ZOOM_STEP = 0.15
const DEFAULT_ZOOM = 1.0

type FitMode = 'none' | 'width' | 'page'

/**
 * The on-page band drawn for a text block.
 *
 * Block boxes come from font ascent/descent metrics, which sit a shade inside
 * the visual extent of a line — unpadded, a highlight clips the tops of tall
 * letters. Both the citation flash and saved highlights use this so they agree.
 */
/**
 * `Element.scrollIntoView()` walks every scrollable ancestor by spec, not
 * just the one we mean to scroll — including the app's outer main-area
 * wrapper, which clips the PDF toolbar out of view when that happens (see
 * the `preventScroll` comment on the focus() call below for the same class
 * of bug). Scroll only `container` by computing the offset by hand.
 */
function scrollIntoContainer(
  container: HTMLElement,
  el: HTMLElement,
  block: 'start' | 'center' | 'nearest'
): void {
  const containerRect = container.getBoundingClientRect()
  const elRect = el.getBoundingClientRect()
  if (block === 'nearest') {
    const margin = 48
    if (elRect.top < containerRect.top + margin) container.scrollTop += elRect.top - containerRect.top - margin
    else if (elRect.bottom > containerRect.bottom - margin) {
      // Taller than the view: align its top instead of its bottom.
      const over = elRect.height > containerRect.height - 2 * margin
      container.scrollTop += over ? elRect.top - containerRect.top - margin : elRect.bottom - containerRect.bottom + margin
    }
    return
  }
  const delta = block === 'start'
    ? elRect.top - containerRect.top
    : (elRect.top - containerRect.top) - (containerRect.height / 2 - elRect.height / 2)
  container.scrollTop += delta
}

function highlightBand(bbox: BboxHighlight): React.CSSProperties {
  const padTop = bbox.height * 0.1
  const padBottom = bbox.height * 0.05
  return {
    left: `${(bbox.x - bbox.width * 0.004) * 100}%`,
    top: `${(bbox.y - padTop) * 100}%`,
    width: `${bbox.width * 1.008 * 100}%`,
    height: `${(bbox.height + padTop + padBottom) * 100}%`,
  }
}

/**
 * A saved highlight's `bbox` is the whole source block (paragraph) — good
 * enough as a click target and a fallback, but visually wrong when only a
 * few words were selected. Given the block's page is on screen with its text
 * layer rendered, find `quote` in that page's actual text and return a
 * tight box per visual line it spans, instead of the whole paragraph.
 * Returns null when the quote can't be located (falls back to `bbox`).
 *
 * Walks TEXT NODES (via TreeWalker), not the layer's direct children — pdf.js
 * renders with includeMarkedContent, so many documents nest their text spans
 * inside <span class="markedContent"> wrappers where a children-only scan
 * finds no text and every quote falls back to the whole block. Matching at
 * the character level also lets a DOM Range produce character-precise rects,
 * so the band hugs the selected words rather than whole spans/lines.
 */
function computeTightRects(textLayerEl: HTMLElement, pageRect: DOMRect, quote: string): BboxHighlight[] | null {
  const needle = normalizeForMatch(quote)
  if (!needle) return null
  if (pageRect.width <= 0 || pageRect.height <= 0) return null

  // Flatten the layer's text nodes into one normalized haystack, remembering
  // which node+offset each character came from. Normalization goes through
  // the same fold as the quote (agent-created highlights quote the INDEX
  // text, which can differ from the text layer in ligatures/quote glyphs) —
  // folding a char can expand it (ﬁ → fi), so one source position may map to
  // several haystack characters.
  const walker = document.createTreeWalker(textLayerEl, NodeFilter.SHOW_TEXT)
  let haystack = ''
  const charPos: Array<{ node: Text; offset: number }> = []
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.textContent || ''
    for (let i = 0; i < text.length; i++) {
      const folded = normalizeForMatch(text[i])
      for (let k = 0; k < folded.length; k++) {
        haystack += folded[k]
        charPos.push({ node: node as Text, offset: i })
      }
    }
  }
  if (!haystack) return null

  const startIdx = haystack.indexOf(needle)
  if (startIdx === -1) return null
  const endIdx = startIdx + needle.length - 1

  const range = document.createRange()
  range.setStart(charPos[startIdx].node, charPos[startIdx].offset)
  range.setEnd(charPos[endIdx].node, charPos[endIdx].offset + 1)

  // Zero-sized rects mean the text layer exists but hasn't been laid out yet
  // (this can run mid-render) — treat as "not found yet" so it's retried
  // later rather than cached as an invisible highlight.
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0)
  if (!rects.length) return null

  // Group the matched rects into visual lines (clustered by vertical
  // position), then union each line into one band.
  const lines: DOMRect[][] = []
  rects.forEach((rect) => {
    const line = lines[lines.length - 1]
    if (line && Math.abs(rect.top - line[0].top) < Math.min(rect.height, line[0].height) * 0.6) {
      line.push(rect)
    } else {
      lines.push([rect])
    }
  })

  const bands = lines.map((line) => {
    const left = Math.min(...line.map((r) => r.left))
    const right = Math.max(...line.map((r) => r.right))
    const top = Math.min(...line.map((r) => r.top))
    const bottom = Math.max(...line.map((r) => r.bottom))
    return {
      x: (left - pageRect.left) / pageRect.width,
      y: (top - pageRect.top) / pageRect.height,
      width: (right - left) / pageRect.width,
      height: (bottom - top) / pageRect.height,
    }
  }).filter((b) => b.width > 0 && b.height > 0)
  return bands.length ? bands : null
}

/** Renders the PDF outline/bookmark tree, indenting nested entries. */
function OutlineList({ nodes, depth, onSelect }: { nodes: OutlineNode[]; depth: number; onSelect: (dest: string | any[] | null) => void }) {
  return (
    <>
      {nodes.map((node, i) => (
        <div key={i}>
          <button
            onClick={() => onSelect(node.dest)}
            className="w-full text-left px-2 py-1.5 text-[12px] rounded transition-colors truncate hover:bg-accent text-foreground"
            style={{ paddingLeft: `${8 + depth * 14}px` }}
          >
            {node.title}
          </button>
          {node.items && node.items.length > 0 && (
            <OutlineList nodes={node.items} depth={depth + 1} onSelect={onSelect} />
          )}
        </div>
      ))}
    </>
  )
}

/** A row in the "More" menu — same shape as the existing Invert Colors item,
 *  reused for toolbar controls that get folded in at narrow widths. */
function MenuItem({ label, checked, onClick, testId }: { label: string; checked?: boolean; onClick: () => void; testId?: string }) {
  return (
    <button
      data-testid={testId}
      onClick={onClick}
      className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left hover:bg-secondary transition-colors"
      style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
    >
      <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
        {checked && <Check className="w-3.5 h-3.5" />}
      </span>
      {label}
    </button>
  )
}

export function PDFViewer({ filePath, fileName, onPageChange, onDocumentReady, highlightBboxes, highlightPageNumber, highlightRequestId, highlightVariant = 'pulse', annotationHighlights, onAnnotationClick, onToggleNotes, onToggleSpeech, onRegionSelected, onClose, onGoBack, canGoBack, onGoForward, canGoForward, onJump, onOpenPageInNewTab, initialPage }: PDFViewerProps) {
  // Region capture: figures, tables and equations can't be highlighted as
  // text, so they're marked by drawing a rectangle over the rendered page.
  const [regionMode, setRegionMode] = useState(false)
  const [drag, setDrag] = useState<{ page: number; x0: number; y0: number; x1: number; y1: number } | null>(null)
  const [numPages, setNumPages] = useState(0)
  const [currentPage, setCurrentPage] = useState(1)
  const [pageInput, setPageInput] = useState('1')
  const [containerWidth, setContainerWidth] = useState(800)
  const [containerHeight, setContainerHeight] = useState(600)
  const [visibleRange, setVisibleRange] = useState({ start: 1, end: 10 })
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = useState(DEFAULT_ZOOM)
  const [fitMode, setFitMode] = useState<FitMode>('width')
  const [pageDimensions, setPageDimensions] = useState<{ width: number; height: number } | null>(null)
  // Invert the rendered page (like macOS's Smart/Classic Invert, or a
  // reader-mode "night mode") — a CSS filter, not a re-render, so it works
  // on scanned/image-only PDFs too. Persisted across sessions.
  const [invertColors, setInvertColors] = useState(() => localStorage.getItem('proread-pdf-invert') === 'true')
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreMenuRef = useRef<HTMLDivElement>(null)
  // PDF outline/bookmarks — the chapter nav. Not every PDF has one, so the
  // button only shows once we know (empty array, same as null, hides it).
  const [outline, setOutline] = useState<OutlineNode[] | null>(null)
  const [showToc, setShowToc] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const pageRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const pageContentRefs = useRef<Map<number, HTMLDivElement>>(new Map())
  const citationScrollLock = useRef(false)
  const pdfDocRef = useRef<any>(null)
  // Per-annotation tight rects computed from the live text layer, keyed by
  // `id::quote` so a changed quote (edited highlight) recomputes. `null`
  // means "looked, couldn't find it" — falls back to the block bbox.
  const [tightRects, setTightRects] = useState<Map<string, BboxHighlight[] | null>>(new Map())

  // Encode each path segment: a raw `#` in a filename would otherwise start
  // the URL fragment and truncate the path ("#333 Red Bull….pdf" loaded the
  // Downloads directory). encodeURIComponent also covers `?` and `%`.
  // Served via the scoped proread-file:// scheme (not file://) so the window
  // can keep webSecurity on — see the scheme handler in src/main/index.ts.
  const fileUrl = `proread-file://local${filePath.split('/').map(encodeURIComponent).join('/')}`

  // Cloud-only file? Then "loading" is really the provider downloading it,
  // which can take a while — say so instead of a generic message.
  const [fromCloud, setFromCloud] = useState(false)
  useEffect(() => {
    let cancelled = false
    setFromCloud(false)
    window.electronAPI.isCloudFile(filePath).then(v => { if (!cancelled) setFromCloud(v) })
    return () => { cancelled = true }
  }, [filePath])

  // Track container dimensions
  useEffect(() => {
    const container = scrollRef.current
    if (!container) return
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width)
        setContainerHeight(entry.contentRect.height)
      }
    })
    observer.observe(container)
    return () => observer.disconnect()
  }, [])

  // Compute effective page width based on zoom/fit mode
  const getPageWidth = useCallback(() => {
    const availableWidth = containerWidth - 32
    if (fitMode === 'width') {
      return availableWidth
    }
    if (fitMode === 'page' && pageDimensions) {
      const scaleByWidth = availableWidth / pageDimensions.width
      const scaleByHeight = (containerHeight - 16) / pageDimensions.height
      const scale = Math.min(scaleByWidth, scaleByHeight)
      return pageDimensions.width * scale
    }
    return Math.min(availableWidth, 900) * zoom
  }, [containerWidth, containerHeight, zoom, fitMode, pageDimensions])

  const pageWidth = getPageWidth()

  // Bound canvas pixels under PDF.js maxCanvasPixels (2^24 ≈ 16.7M). Each <Page>
  // canvas is (renderedW·dpr) × (renderedH·dpr); past the limit the page renders
  // blank and can hang the renderer.
  const MAX_CANVAS_PIXELS = 12_000_000
  const renderDpr = (() => {
    const base = Math.min(window.devicePixelRatio || 1, 2)
    if (!pageDimensions) return base
    const renderedW = pageWidth
    const renderedH = pageWidth * (pageDimensions.height / pageDimensions.width)
    const areaAtBase = renderedW * renderedH * base * base
    if (areaAtBase <= MAX_CANVAS_PIXELS) return base
    return Math.max(0.75, base * Math.sqrt(MAX_CANVAS_PIXELS / areaAtBase))
  })()

  const currentPageRef = useRef(currentPage)
  useEffect(() => { currentPageRef.current = currentPage }, [currentPage])

  // Track scroll for current page + virtualization (rAF-throttled)
  useEffect(() => {
    const container = scrollRef.current
    if (!container || numPages === 0) return
    let rafId: number | null = null
    const measure = () => {
      rafId = null
      if (citationScrollLock.current) return
      const containerRect = container.getBoundingClientRect()
      // On the very first tick after mount, the scroll container can still
      // report its unclipped content height instead of the viewport (layout
      // hasn't settled yet) — every not-yet-rendered page's tall estimated
      // placeholder then looks "more visible" than the real, not-yet-laid-out
      // page 1, and the viewer jumps to some other starting page. A sane
      // upper bound on the viewport height sidesteps that regardless of why
      // it happens; the real fix is deferring the first call (below), this
      // is the backstop.
      if (containerRect.height > window.innerHeight * 3) {
        rafId = requestAnimationFrame(measure)
        return
      }
      let bestPage = 1
      let bestVisibility = 0
      pageRefs.current.forEach((el, pageNum) => {
        const rect = el.getBoundingClientRect()
        const visibleHeight = Math.max(0, Math.min(rect.bottom, containerRect.bottom) - Math.max(rect.top, containerRect.top))
        if (visibleHeight > bestVisibility) {
          bestVisibility = visibleHeight
          bestPage = pageNum
        }
      })
      if (bestPage !== currentPageRef.current) {
        currentPageRef.current = bestPage
        setCurrentPage(bestPage)
        setPageInput(String(bestPage))
        onPageChange?.(bestPage, numPages)
        savePosition(filePath, { page: bestPage, pages: numPages, progress: bestPage / numPages })
      }
      const rangeStart = Math.max(1, bestPage - PAGE_BUFFER)
      const rangeEnd = Math.min(numPages, bestPage + PAGE_BUFFER)
      setVisibleRange(prev => (prev.start === rangeStart && prev.end === rangeEnd) ? prev : { start: rangeStart, end: rangeEnd })
    }
    const handleScroll = () => { if (rafId == null) rafId = requestAnimationFrame(measure) }
    container.addEventListener('scroll', handleScroll, { passive: true })
    // Double rAF: give the browser a full layout/paint cycle so the
    // container is clipped to its final CSS-constrained size before the
    // first measurement (see the height sanity check inside measure()).
    if (!citationScrollLock.current) {
      rafId = requestAnimationFrame(() => { rafId = requestAnimationFrame(measure) })
    }
    return () => {
      container.removeEventListener('scroll', handleScroll)
      if (rafId != null) cancelAnimationFrame(rafId)
    }
  }, [numPages, onPageChange, filePath])

  // Scroll to highlighted bbox when citation is clicked
  useEffect(() => {
    if (!highlightPageNumber || !scrollRef.current || numPages === 0) return

    const container = scrollRef.current

    // Lock scroll tracking so it doesn't fight with our navigation
    citationScrollLock.current = true

    // Ensure visible range includes the target page
    const rangeStart = Math.max(1, highlightPageNumber - PAGE_BUFFER)
    const rangeEnd = Math.min(numPages, highlightPageNumber + PAGE_BUFFER)
    setVisibleRange({ start: rangeStart, end: rangeEnd })

    // Wait for the highlight element to render, then fine-tune scroll
    let attempts = 0
    const tryScroll = () => {
      attempts++
      if (attempts > 60) {
        citationScrollLock.current = false
        return
      }
      const highlight =
        container.querySelector('[data-testid="pdf-highlight"][data-head="true"]') ||
        container.querySelector('[data-testid="pdf-highlight"]')
      if (!highlight) {
        setTimeout(tryScroll, 100)
        return
      }
      scrollIntoContainer(container, highlight as HTMLElement, highlightVariant === 'cursor' ? 'nearest' : 'center')
      // Update page counter to reflect the citation target page
      if (highlightPageNumber) {
        setCurrentPage(highlightPageNumber)
        setPageInput(String(highlightPageNumber))
        onPageChange?.(highlightPageNumber, numPages)
      }
      // Release lock after scroll completes and layout settles
      setTimeout(() => { citationScrollLock.current = false }, 500)
    }
    setTimeout(tryScroll, 50)
  }, [highlightPageNumber, highlightBboxes, highlightRequestId, numPages])

  const onDocumentLoadSuccess = useCallback(
    (pdf: any) => {
      const total = pdf.numPages
      pdfDocRef.current = pdf
      setNumPages(total)
      setOutline(null)
      pdf.getOutline?.().then((o: OutlineNode[] | null) => setOutline(o || [])).catch(() => setOutline([]))
      const saved = loadPosition(filePath)
      const startPage = initialPage && initialPage >= 1 && initialPage <= total
        ? initialPage
        : saved?.page && saved.page >= 1 && saved.page <= total ? saved.page : 1
      setCurrentPage(startPage)
      setPageInput(String(startPage))
      onPageChange?.(startPage, total)
      savePosition(filePath, { page: startPage, pages: total, progress: startPage / total })
      setVisibleRange({
        start: Math.max(1, startPage - PAGE_BUFFER),
        end: Math.min(total, startPage + PAGE_BUFFER),
      })
      onDocumentReady?.()
      // Auto-focus scroll container for keyboard navigation (Page Up/Down).
      // preventScroll: without it, the browser's default focus-scroll walks
      // up every scrollable ancestor (including the app's outer main-area
      // wrapper) to bring this element into view — scrolling that ancestor
      // clips the toolbar, which sits above this element, out of sight.
      setTimeout(() => scrollRef.current?.focus({ preventScroll: true }), 100)
      if (startPage > 1) {
        // Lock scroll tracking so the in-flight scroll handler doesn't reset us to page 1
        citationScrollLock.current = true
        let attempts = 0
        const tryScroll = () => {
          attempts++
          if (attempts > 80) { citationScrollLock.current = false; return }
          const el = pageRefs.current.get(startPage)
          if (!el || !scrollRef.current) { setTimeout(tryScroll, 50); return }
          scrollIntoContainer(scrollRef.current, el, 'start')
          setTimeout(() => { citationScrollLock.current = false }, 300)
        }
        setTimeout(tryScroll, 50)
      }
    },
    [onPageChange, onDocumentReady, initialPage]
  )

  const onFirstPageLoad = useCallback(({ width, height }: { width: number; height: number }) => {
    if (!pageDimensions) {
      setPageDimensions({ width, height })
    }
  }, [pageDimensions])

  const setPageRef = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) pageRefs.current.set(pageNum, el)
    else pageRefs.current.delete(pageNum)
  }, [])

  const setPageContentRef = useCallback((pageNum: number, el: HTMLDivElement | null) => {
    if (el) pageContentRefs.current.set(pageNum, el)
    else pageContentRefs.current.delete(pageNum)
  }, [])

  // Once a page's text layer is up, try to tighten any quote-carrying
  // highlights on that page from "whole block" down to "just the words".
  //
  // Identity-stable (annotations read via a ref): this feeds
  // onRenderTextLayerSuccess, which react-pdf's TextLayer effect lists as a
  // dependency — and that effect starts with `layer.innerHTML = ''`. A new
  // callback identity per render meant EVERY PDFViewer re-render (any state
  // change) wiped and rebuilt the text layer, silently destroying the user's
  // live text selection and racing this measurement against half-built spans.
  const annotationHighlightsRef = useRef(annotationHighlights)
  useEffect(() => { annotationHighlightsRef.current = annotationHighlights }, [annotationHighlights])
  const resolveTightRectsForPage = useCallback((pageNum: number) => {
    const pageEl = pageContentRefs.current.get(pageNum)
    const textLayerEl = pageEl?.querySelector<HTMLElement>('.textLayer')
    const targets = annotationHighlightsRef.current?.filter((h) => h.page === pageNum && h.quote)
    if (!pageEl || !textLayerEl || !targets?.length) return
    const pageRect = pageEl.getBoundingClientRect()
    setTightRects((prev) => {
      let next: Map<string, BboxHighlight[] | null> | null = null
      for (const h of targets) {
        const key = `${h.id}::${h.quote}`
        // Only cache a hit. A miss might just mean the text layer hadn't
        // fully populated yet on this pass — worth retrying on the next
        // resolve rather than falling back to the block bbox forever.
        if (prev.has(key)) continue
        const result = computeTightRects(textLayerEl, pageRect, h.quote!)
        if (result) {
          if (!next) next = new Map(prev)
          next.set(key, result)
        }
      }
      return next ?? prev
    })
  }, [])

  // Per-page onRenderTextLayerSuccess handlers, memoized forever — see the
  // identity-stability note above.
  const textLayerHandlers = useRef(new Map<number, () => void>())
  const textLayerSuccessHandler = useCallback((pageNum: number) => {
    let h = textLayerHandlers.current.get(pageNum)
    if (!h) {
      h = () => resolveTightRectsForPage(pageNum)
      textLayerHandlers.current.set(pageNum, h)
    }
    return h
  }, [resolveTightRectsForPage])

  // The bands actually painted for a highlight — tight (line-level) rects
  // when we found the quote in the text layer, the whole block otherwise.
  // Click hit-testing has to agree with this, or a highlight can render in
  // one place and only respond to clicks in another.
  const bandsFor = useCallback((h: { id: string; quote?: string; bbox: BboxHighlight }): BboxHighlight[] => {
    const tight = h.quote ? tightRects.get(`${h.id}::${h.quote}`) : null
    return tight && tight.length ? tight : [h.bbox]
  }, [tightRects])

  // Annotations often arrive (or change) after their page's text layer has
  // already rendered — re-attempt tightening for whichever pages are up.
  // The delayed second pass covers a resolve that ran mid-rebuild: with the
  // text layer now stable across re-renders, there's no later
  // onRenderTextLayerSuccess to act as the natural retry.
  useEffect(() => {
    pageContentRefs.current.forEach((_el, pageNum) => resolveTightRectsForPage(pageNum))
    const retry = setTimeout(() => {
      pageContentRefs.current.forEach((_el, pageNum) => resolveTightRectsForPage(pageNum))
    }, 600)
    return () => clearTimeout(retry)
  }, [annotationHighlights, resolveTightRectsForPage])

  const goToPage = useCallback((page: number, opts?: { record?: boolean }) => {
    const target = Math.max(1, Math.min(numPages, page))
    // Deliberate jumps (links, outline, typed page numbers) record the source
    // page for per-tab back history; ±1 stepping doesn't.
    if (opts?.record && onJump && target !== currentPageRef.current) onJump(currentPageRef.current)
    setCurrentPage(target)
    setPageInput(String(target))
    onPageChange?.(target, numPages)
    savePosition(filePath, { page: target, pages: numPages, progress: target / numPages })

    // Ensure page is in visible range then scroll
    setVisibleRange({
      start: Math.max(1, target - PAGE_BUFFER),
      end: Math.min(numPages, target + PAGE_BUFFER)
    })
    // Lock scroll tracking so mid-scroll measurements don't fight the nav and
    // flicker currentPage back to whatever's transiently in the viewport.
    citationScrollLock.current = true
    currentPageRef.current = target
    // Scroll, then re-check after layout settles: the newly-in-range pages
    // swap placeholders for real content right after the first scroll, and
    // any height delta (plus Chromium scroll anchoring reacting to it) can
    // move the viewport off the target. Nudge until it sticks.
    let attempts = 0
    const settle = () => {
      attempts++
      const pageEl = pageRefs.current.get(target)
      const container = scrollRef.current
      if (!pageEl || !container) {
        if (attempts < 10) { setTimeout(settle, 100); return }
        citationScrollLock.current = false
        return
      }
      const offBy = Math.abs(pageEl.getBoundingClientRect().top - container.getBoundingClientRect().top)
      if (offBy > 2) scrollIntoContainer(container, pageEl, 'start')
      if (offBy > 2 && attempts < 10) {
        setTimeout(settle, 100)
      } else {
        setTimeout(() => { citationScrollLock.current = false }, 300)
      }
    }
    setTimeout(settle, 50)
  }, [numPages, onPageChange, onJump])

  const handlePageInputSubmit = (e: React.FormEvent) => {
    e.preventDefault()
    const page = parseInt(pageInput, 10)
    if (!isNaN(page)) goToPage(page, { record: true })
  }

  // Resolve an outline entry's `dest` (same shape as an in-PDF link target —
  // a named destination string, or an explicit [pageRef, ...] array) to a
  // page number, same resolution pdf.js internal links already use.
  const goToDest = useCallback(async (dest: string | any[] | null) => {
    if (!dest || !pdfDocRef.current) return
    try {
      const resolved = typeof dest === 'string' ? await pdfDocRef.current.getDestination(dest) : dest
      if (!resolved) return
      const pageIndex = await pdfDocRef.current.getPageIndex(resolved[0])
      goToPage(pageIndex + 1, { record: true })
    } catch {}
  }, [goToPage])

  // Compute the effective scale for display purposes
  const effectiveScale = (() => {
    if (!pageDimensions) return zoom
    const availableWidth = containerWidth - 32
    if (fitMode === 'width') {
      return availableWidth / pageDimensions.width
    }
    if (fitMode === 'page') {
      const scaleByWidth = availableWidth / pageDimensions.width
      const scaleByHeight = (containerHeight - 16) / pageDimensions.height
      return Math.min(scaleByWidth, scaleByHeight)
    }
    return zoom
  })()

  // At narrow center-panel widths (not viewport width — the panel can be
  // much narrower in split view, so Tailwind's sm:/md: wouldn't fit), fold
  // the less-essential toolbar controls into the More menu instead of
  // letting everything cram together. Reuses the ResizeObserver-driven
  // containerWidth already tracked for page-fit math above.
  const isCompactToolbar = containerWidth < 560
  const fileNameMaxWidth = Math.round(Math.max(50, Math.min(200, containerWidth * 0.28)))

  // Size the virtualization placeholder to the REAL rendered page height. A fixed
  // estimate that disagrees with actual height makes the layout drift as pages
  // mount/unmount, which can push an on-screen page outside the visible window so
  // it never renders (blank). py-2 wrapper padding ≈ 16px.
  // Derive from pageWidth — the width actually handed to <Page> — not from
  // effectiveScale. In zoom mode pageWidth = min(availableWidth, 900) * zoom,
  // which only matches pageDimensions.width * zoom when the page is exactly
  // 900pt wide; for everything else the two disagree (a 612pt page at 300%
  // is ~3494px tall rendered vs ~2392px estimated), and that drift makes
  // navigation land far from the target and lets scroll anchoring snap the
  // viewport back as placeholders swap for real pages.
  const estimatedPageHeight = pageDimensions
    ? pageWidth * (pageDimensions.height / pageDimensions.width) + 16
    : ESTIMATED_PAGE_HEIGHT

  // Zoom steps start from the size on screen: leaving "fit width" on a wide
  // window must not shrink the page.
  const zoomOnScreen = (): number => {
    if (fitMode === 'none') return zoom
    const base = Math.min(containerWidth - 32, 900)
    return base > 0 ? getPageWidth() / base : zoom
  }

  const handleZoomIn = () => {
    const z = zoomOnScreen()
    setFitMode('none')
    setZoom(Math.min(MAX_ZOOM, z + ZOOM_STEP))
  }

  const handleZoomOut = () => {
    const z = zoomOnScreen()
    setFitMode('none')
    setZoom(Math.max(MIN_ZOOM, z - ZOOM_STEP))
  }

  const resetZoom = () => {
    setFitMode('none')
    setZoom(DEFAULT_ZOOM)
  }

  // ⌘+ / ⌘− / ⌘0 (View → Zoom) with a PDF in focus. Actual Size goes back
  // to fitting the width, the way the PDF opens.
  const onZoomKey = (dir: ZoomDir) => {
    if (dir > 0) handleZoomIn()
    else if (dir < 0) handleZoomOut()
    else { setFitMode('width'); setZoom(DEFAULT_ZOOM) }
  }
  useZoomTarget(containerRef, onZoomKey)

  const toggleFit = () => {
    if (fitMode === 'width') {
      setFitMode('page')
    } else {
      setFitMode('width')
    }
    setZoom(DEFAULT_ZOOM)
  }

  const toggleInvertColors = () => {
    setInvertColors((prev) => {
      const next = !prev
      localStorage.setItem('proread-pdf-invert', String(next))
      return next
    })
  }

  useEffect(() => {
    if (!moreMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (!moreMenuRef.current?.contains(e.target as Node)) setMoreMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [moreMenuOpen])

  if (error) {
    return (
      <div className="h-full flex items-center justify-center">
        <p className="text-destructive text-sm">Failed to load PDF: {error}</p>
      </div>
    )
  }

  return (
    <div ref={containerRef} className="h-full flex flex-col" data-zoom-target>
      {/* Toolbar + drag region */}
      {numPages > 0 ? (
        <div
          className="drag-region flex items-center justify-between px-3 h-8 bg-card shrink-0 gap-2"
          // Toolbar buttons don't take keyboard focus: after Zoom In or Next
          // Page, the arrow keys, Page Down and Space still move through the
          // document (and Space doesn't press the button again).
          onMouseDown={(e) => {
            if (!(e.target as HTMLElement).closest('button')) return
            e.preventDefault()
            scrollRef.current?.focus({ preventScroll: true })
          }}
        >
          <div className="no-drag flex items-center gap-3 min-w-0">
            {onRegionSelected && !isCompactToolbar && (
              <button
                onClick={() => setRegionMode((v) => !v)}
                data-testid="region-toggle"
                className={`p-1 rounded transition-colors shrink-0 ${
                  regionMode ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
                }`}
                title={regionMode ? 'Region select on — drag to mark a figure' : 'Select a region (figure, table)'}
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="4 3" />
                </svg>
              </button>
            )}
            {onGoBack && (
              <button
                onClick={onGoBack}
                disabled={!canGoBack}
                className={`nav-btn p-1 rounded shrink-0 ${canGoBack ? 'text-muted-foreground' : 'text-muted-foreground/30 cursor-default'}`}
                title="Back (⌘[)"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="19" y1="12" x2="5" y2="12" />
                  <polyline points="12 19 5 12 12 5" />
                </svg>
              </button>
            )}
            {onGoForward && (
              <button
                onClick={onGoForward}
                disabled={!canGoForward}
                className={`nav-btn p-1 rounded shrink-0 ${canGoForward ? 'text-muted-foreground' : 'text-muted-foreground/30 cursor-default'}`}
                title="Forward (⌘])"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="5" y1="12" x2="19" y2="12" />
                  <polyline points="12 5 19 12 12 19" />
                </svg>
              </button>
            )}
            {outline && outline.length > 0 && !isCompactToolbar && (
              <button
                onClick={() => setShowToc((t) => !t)}
                data-testid="pdf-toc-toggle"
                className={`p-1 rounded transition-colors shrink-0 ${
                  showToc ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
                }`}
                title="Table of contents"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="3" y1="6" x2="21" y2="6" />
                  <line x1="3" y1="12" x2="21" y2="12" />
                  <line x1="3" y1="18" x2="21" y2="18" />
                </svg>
              </button>
            )}
            {fileName && (
              <div className="flex items-center gap-1.5 min-w-0">
                <FileText className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                <span data-testid="pdf-file-name" className="text-xs font-medium text-muted-foreground truncate" style={{ maxWidth: fileNameMaxWidth }}>
                  {fileName}
                </span>
              </div>
            )}
            <div className="flex items-center gap-1 shrink-0">
              <button
                onClick={() => goToPage(currentPage - 1)}
                disabled={currentPage <= 1}
                className="p-1 rounded hover:bg-secondary disabled:opacity-30 transition-colors"
                title="Previous page"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <form onSubmit={handlePageInputSubmit} className="flex items-center gap-1">
                <input
                  data-testid="pdf-page-input"
                  type="text"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={() => setPageInput(String(currentPage))}
                  className="w-10 text-center text-[11px] rounded border bg-muted px-1 py-0.5 outline-none"
                />
                <span className="text-[11px] text-muted-foreground">/ {numPages}</span>
              </form>
              <button
                onClick={() => goToPage(currentPage + 1)}
                disabled={currentPage >= numPages}
                className="p-1 rounded hover:bg-secondary disabled:opacity-30 transition-colors"
                title="Next page"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
          <div className="no-drag flex items-center gap-1 shrink-0">
            {onToggleSpeech && !isCompactToolbar && (
            <button
              onClick={onToggleSpeech}
              data-testid="speech-toggle-button"
              className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
              title="Listen (read aloud)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
              </svg>
            </button>
          )}
          {onToggleNotes && !isCompactToolbar && (
              <button
                onClick={onToggleNotes}
                data-testid="notes-toggle"
                className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                title="Notes & highlights"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m9 11-6 6v3h3l6-6" />
                  <path d="m15 5 4 4" />
                  <path d="M18.5 2.5a2.12 2.12 0 0 1 3 3L13 14l-4 1 1-4Z" />
                </svg>
              </button>
            )}
            <button
              onClick={handleZoomOut}
              className="p-1 rounded hover:bg-secondary transition-colors"
              title="Zoom out"
            >
              <Minus className="w-3.5 h-3.5" />
            </button>
            {!isCompactToolbar && (
            <button
              onClick={resetZoom}
              className="text-[11px] text-muted-foreground w-12 text-center hover:text-foreground transition-colors"
              title="Reset zoom"
            >
              {Math.round(effectiveScale * 100)}%
            </button>
            )}
            <button
              onClick={handleZoomIn}
              className="p-1 rounded hover:bg-secondary transition-colors"
              title="Zoom in"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
            {!isCompactToolbar && (
              <>
                <div className="w-px h-4 bg-border mx-1" />
                <button
                  onClick={toggleFit}
                  className="p-1 rounded hover:bg-secondary transition-colors"
                  title={fitMode === 'width' ? 'Fit page' : 'Fit width'}
                >
                  {fitMode === 'width' ? (
                    <FitWidthIcon className="w-4 h-4" />
                  ) : (
                    <FitPageIcon className="w-4 h-4" />
                  )}
                </button>
              </>
            )}
            <div className="w-px h-4 bg-border mx-1" />
            <div className="relative" ref={moreMenuRef}>
              <button
                onClick={() => setMoreMenuOpen((prev) => !prev)}
                data-testid="pdf-more-menu-button"
                className={`p-1 rounded transition-colors ${
                  moreMenuOpen ? 'bg-secondary text-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-secondary'
                }`}
                title="More"
              >
                <MoreVertical className="w-4 h-4" />
              </button>
              {moreMenuOpen && (
                <div
                  data-testid="pdf-more-menu"
                  className="absolute right-0 top-full mt-1 z-[9999] min-w-[180px] rounded-md overflow-hidden"
                  style={{
                    background: 'var(--card)',
                    color: 'var(--card-foreground)',
                    border: '1px solid var(--border)',
                    boxShadow: '0 8px 30px rgba(0,0,0,0.35)',
                    padding: '4px 0',
                  }}
                >
                  {isCompactToolbar && onRegionSelected && (
                    <MenuItem
                      testId="pdf-more-menu-region-toggle"
                      label="Select a Region"
                      checked={regionMode}
                      onClick={() => { setRegionMode((v) => !v); setMoreMenuOpen(false) }}
                    />
                  )}
                  {isCompactToolbar && outline && outline.length > 0 && (
                    <MenuItem
                      testId="pdf-more-menu-toc-toggle"
                      label="Table of Contents"
                      checked={showToc}
                      onClick={() => { setShowToc((t) => !t); setMoreMenuOpen(false) }}
                    />
                  )}
                  {isCompactToolbar && onToggleSpeech && (
                    <MenuItem
                      label="Listen (read aloud)"
                      onClick={() => { onToggleSpeech(); setMoreMenuOpen(false) }}
                    />
                  )}
                  {isCompactToolbar && onToggleNotes && (
                    <MenuItem
                      label="Notes & Highlights"
                      onClick={() => { onToggleNotes(); setMoreMenuOpen(false) }}
                    />
                  )}
                  {isCompactToolbar && (
                    <MenuItem
                      label={fitMode === 'width' ? 'Fit Page' : 'Fit Width'}
                      onClick={() => { toggleFit(); setMoreMenuOpen(false) }}
                    />
                  )}
                  <button
                    data-testid="pdf-invert-colors-toggle"
                    onClick={() => { toggleInvertColors(); setMoreMenuOpen(false) }}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left hover:bg-secondary transition-colors"
                    style={{ background: 'transparent', border: 'none', color: 'inherit', cursor: 'pointer' }}
                  >
                    <span className="w-3.5 h-3.5 flex items-center justify-center shrink-0">
                      {invertColors && <Check className="w-3.5 h-3.5" />}
                    </span>
                    Invert Colors
                  </button>
                </div>
              )}
            </div>
            {onClose && (
              <>
                <div className="w-px h-4 bg-border mx-1" />
                <button
                  onClick={onClose}
                  className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                  title="Close viewer"
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              </>
            )}
          </div>
        </div>
      ) : (
        <div className="drag-region h-8 bg-card shrink-0" />
      )}

      {/* PDF content */}
      {/* Must be a flex column: the scroll container inside relies on
          flex-1/min-h-0 for a bounded height — in a plain block wrapper it
          grows to full content height and silently stops scrolling. */}
      <div className="flex-1 min-h-0 relative flex flex-col">
        {showToc && outline && (
          <div
            data-testid="pdf-toc-panel"
            className="absolute left-0 top-0 bottom-0 z-10 w-64 overflow-y-auto border-r"
            style={{
              background: 'var(--card)',
              color: 'var(--card-foreground)',
              boxShadow: '4px 0 12px rgba(0,0,0,0.15)',
            }}
          >
            <div className="p-3">
              <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                Contents
              </div>
              <OutlineList nodes={outline} depth={0} onSelect={(dest) => { goToDest(dest); setShowToc(false) }} />
            </div>
          </div>
        )}
      <div
        ref={scrollRef}
        className="flex-1 overflow-auto bg-muted/30 min-h-0"
        tabIndex={0}
        style={{ outline: 'none' }}
        onKeyDown={(e) => {
          // ← / → turn pages, as in EPUBs, unless the page is zoomed wider
          // than the pane (then they scroll sideways, as usual).
          if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
          const el = scrollRef.current
          if (!el || el.scrollWidth > el.clientWidth + 1) return
          e.preventDefault()
          goToPage(currentPageRef.current + (e.key === 'ArrowRight' ? 1 : -1))
        }}
        onClick={async (e) => {
          // Intercept annotation layer link clicks for internal PDF navigation
          const target = e.target as HTMLElement
          const anchor = target.closest('a')
          if (!anchor) return

          const href = anchor.getAttribute('href') || ''
          const dest = anchor.getAttribute('data-dest') || (anchor as any).dataset?.dest
          // ⌘-click opens the destination in a new tab (of the same document).
          const nav = (p: number) => {
            if (e.metaKey && onOpenPageInNewTab) onOpenPageInNewTab(p)
            else goToPage(p, { record: true })
          }

          // Internal page link: #page=N or #nameddest=X
          if (href.startsWith('#')) {
            e.preventDefault()
            e.stopPropagation()
            const pageMatch = href.match(/#page=(\d+)/)
            if (pageMatch) {
              nav(parseInt(pageMatch[1], 10))
              return
            }
            // Named destination — resolve via pdfjs
            const destName = href.slice(1)
            if (pdfDocRef.current && destName) {
              try {
                const dest = await pdfDocRef.current.getDestination(destName)
                if (dest) {
                  const pageIndex = await pdfDocRef.current.getPageIndex(dest[0])
                  nav(pageIndex + 1)
                  return
                }
              } catch {}
            }
            // Bare annotation link (href="#", only a data-element-id): pdf.js
            // put no destination in the DOM, so resolve it from the PDF's own
            // annotation record. This is how most ToC pages come out.
            const elementId = (anchor as any).dataset?.elementId
            const pageEl = target.closest('[data-page]')
            const onPage = pageEl ? parseInt(pageEl.getAttribute('data-page') || '0', 10) : 0
            if (elementId && onPage && pdfDocRef.current) {
              try {
                const pdfPage = await pdfDocRef.current.getPage(onPage)
                const annots = await pdfPage.getAnnotations()
                const annot = annots.find((a: any) => a.id === elementId)
                if (annot?.dest) {
                  const resolved = typeof annot.dest === 'string' ? await pdfDocRef.current.getDestination(annot.dest) : annot.dest
                  if (resolved) {
                    nav((await pdfDocRef.current.getPageIndex(resolved[0])) + 1)
                    return
                  }
                }
                if (annot?.url) window.open(annot.url)
              } catch {}
            }
            return
          }

          // Named destination via data attribute
          if (dest) {
            e.preventDefault()
            e.stopPropagation()
            if (pdfDocRef.current) {
              try {
                const resolved = typeof dest === 'string' ? await pdfDocRef.current.getDestination(dest) : dest
                if (resolved) {
                  const pageIndex = await pdfDocRef.current.getPageIndex(resolved[0])
                  nav(pageIndex + 1)
                  return
                }
              } catch {}
            }
          }

          // External links — open in browser
          if (href.startsWith('http://') || href.startsWith('https://')) {
            e.preventDefault()
            e.stopPropagation()
            window.open(href)
          }
        }}
      >
        <Document
          file={fileUrl}
          options={PDF_OPTIONS}
          onLoadSuccess={onDocumentLoadSuccess}
          onLoadError={(err) => setError(err.message)}
          loading={
            <div className="flex items-center justify-center py-8">
              <p className="text-muted-foreground text-sm">
                {fromCloud ? 'Downloading from cloud…' : 'Loading PDF...'}
              </p>
            </div>
          }
        >
          {Array.from({ length: numPages }, (_, i) => i + 1).map((pageNum) => {
            const isVisible = pageNum >= visibleRange.start && pageNum <= visibleRange.end
            const pageHighlights = (highlightBboxes || []).filter((b) => (b.page ?? highlightPageNumber) === pageNum)
            const isHighlightPage = pageHighlights.length > 0

            return (
              <div
                key={pageNum}
                ref={(el) => setPageRef(pageNum, el)}
                data-testid="pdf-page"
                data-page={pageNum}
                // Centering via auto margins, NOT justify-center: a flex-centered
                // child wider than the container overflows both edges, and the
                // left overflow sits at negative scroll offsets the scrollbar
                // can't reach — zoomed pages were unreachably clipped on the
                // left. Auto margins collapse to zero when space runs out, so
                // the page left-aligns and every pixel stays scrollable.
                className="flex py-2 relative min-w-max w-full"
                style={!isVisible ? { height: estimatedPageHeight } : undefined}
              >
                {isVisible && (
                  <div
                    ref={(el) => setPageContentRef(pageNum, el)}
                    className="relative mx-auto"
                    onMouseDown={(e) => {
                      if (!regionMode || !onRegionSelected) return
                      e.preventDefault()
                      const rect = e.currentTarget.getBoundingClientRect()
                      const x = (e.clientX - rect.left) / rect.width
                      const y = (e.clientY - rect.top) / rect.height
                      setDrag({ page: pageNum, x0: x, y0: y, x1: x, y1: y })
                    }}
                    onMouseMove={(e) => {
                      if (!drag || drag.page !== pageNum) return
                      const rect = e.currentTarget.getBoundingClientRect()
                      setDrag({
                        ...drag,
                        x1: (e.clientX - rect.left) / rect.width,
                        y1: (e.clientY - rect.top) / rect.height,
                      })
                    }}
                    onMouseUp={() => {
                      if (!drag || drag.page !== pageNum || !onRegionSelected) return
                      const bbox = {
                        x: Math.min(drag.x0, drag.x1),
                        y: Math.min(drag.y0, drag.y1),
                        width: Math.abs(drag.x1 - drag.x0),
                        height: Math.abs(drag.y1 - drag.y0),
                      }
                      setDrag(null)
                      setRegionMode(false)
                      // Ignore stray clicks that weren't really a drag
                      if (bbox.width > 0.01 && bbox.height > 0.01) onRegionSelected(pageNum, bbox)
                    }}
                    style={regionMode ? { cursor: 'crosshair' } : undefined}
                    onClick={(e) => {
                      if (!onAnnotationClick || !annotationHighlights?.length) return
                      // Ignore clicks that were really a text selection drag
                      if ((window.getSelection()?.toString() || '').length > 0) return
                      const rect = e.currentTarget.getBoundingClientRect()
                      const x = (e.clientX - rect.left) / rect.width
                      const y = (e.clientY - rect.top) / rect.height
                      const hit = annotationHighlights.find(
                        (h) =>
                          h.page === pageNum &&
                          bandsFor(h).some((b) =>
                            x >= b.x && x <= b.x + b.width && y >= b.y && y <= b.y + b.height
                          )
                      )
                      if (hit) onAnnotationClick(hit.id.split('-')[0], e.clientX, e.clientY)
                    }}
                  >
                    <div style={invertColors ? { filter: 'invert(1) hue-rotate(180deg)' } : undefined}>
                    <Page
                      pageNumber={pageNum}
                      width={pageWidth}
                      devicePixelRatio={renderDpr}
                      renderTextLayer={true}
                      renderAnnotationLayer={true}
                      onLoadSuccess={pageNum === 1 ? onFirstPageLoad : undefined}
                      onRenderTextLayerSuccess={textLayerSuccessHandler(pageNum)}
                    />
                    </div>
                    {drag && drag.page === pageNum && (
                      <div
                        data-testid="region-marquee"
                        className="absolute border-2 border-dashed pointer-events-none"
                        style={{
                          left: `${Math.min(drag.x0, drag.x1) * 100}%`,
                          top: `${Math.min(drag.y0, drag.y1) * 100}%`,
                          width: `${Math.abs(drag.x1 - drag.x0) * 100}%`,
                          height: `${Math.abs(drag.y1 - drag.y0) * 100}%`,
                          borderColor: 'var(--primary)',
                          background: 'rgba(0,0,0,0.06)',
                        }}
                      />
                    )}
                    {/* Persistent annotation highlights (sidecar). When we
                        managed to locate the quote in this page's text layer,
                        paint one tight band per line it spans instead of the
                        whole source block. */}
                    {annotationHighlights
                      ?.filter((h) => h.page === pageNum)
                      .flatMap((h) => {
                        return bandsFor(h).map((bbox, i) => (
                          <div
                            key={`${h.id}-${i}`}
                            data-testid="pdf-annotation-highlight"
                            data-annotation-id={h.id}
                            data-annotation-color={h.color}
                            className="absolute rounded-sm pointer-events-none"
                            style={{ ...highlightBand(bbox), background: h.color }}
                          />
                        ))
                      })}
                    {/* Transient citation-jump highlight */}
                    {isHighlightPage && pageHighlights.map((bbox, i) => (
                      // A wash over the passage rather than a box around it: an
                      // outline advertises its own edges, which is exactly where
                      // the metric-derived box is least accurate.
                      <div
                        key={i}
                        data-testid="pdf-highlight"
                        data-highlight-page={pageNum}
                        data-head={bbox.head ? 'true' : undefined}
                        data-variant={highlightVariant}
                        className={highlightVariant === 'cursor'
                          ? 'absolute rounded-sm pointer-events-none'
                          : 'absolute bg-blue-500/20 rounded-sm animate-pulse pointer-events-none'}
                        style={highlightVariant === 'cursor'
                          ? { ...highlightBand(bbox), background: 'color-mix(in srgb, var(--primary) 12%, transparent)', boxShadow: 'inset 3px 0 0 color-mix(in srgb, var(--primary) 70%, transparent)' }
                          : highlightBand(bbox)}
                      />
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </Document>
      </div>
      </div>
    </div>
  )
}
