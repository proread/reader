import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { touchesBasename } from '../lib/fs-change'
import { CodeEditor } from './viewers/CodeEditor'
import { showToast } from '../lib/toast'
import { MarkdownViewer } from './viewers/MarkdownViewer'
import { ArtifactViewer } from './viewers/ArtifactViewer'
import { PDFViewer } from './viewers/PDFViewer'
import { EpubViewer } from './viewers/EpubViewer'
import { FoliateEpubView, type ReaderApi, type ReaderCursor } from './viewers/FoliateEpubView'
import { toSidecarLocator, type Locator } from '../../../shared/locator'
import { QUOTE_BLOCK_ID, formatCite } from '../../../shared/cite'
import { citationLocator } from '../lib/citation-locator'
import { KmapViewer } from './viewers/KmapViewer'
import { BrowserViewer } from './viewers/BrowserViewer'
import { savePosition, loadPosition } from '../lib/scroll-memory'
import { loadAnnotations, blocksForAnnotation, colorFor, sidecarPathFor, normalizeForMatch, quoteOverlapForBlock, ANNOTATION_COLORS, type Annotation, type IndexBlock } from '../lib/annotations'
import { splitForSpeech } from '../lib/speech'
import { paintSpokenWord, clearSpokenWord, scrollSpokenWordIntoView } from '../lib/speech-highlight'
import { SpeechBar } from './SpeechBar'

const ANNOTATION_COLOR_NAMES = Object.keys(ANNOTATION_COLORS)

interface OpenFile {
  path: string
  name: string
  type: string
  /** Open a PDF at this page instead of the remembered position (new-tab links). */
  initialPage?: number
  /** Changes when history restores a position in an already-open document. */
  navSeq?: number
  weblinkData?: { url: string; type: string; title: string; indexHash: string; videoId?: string }
}

interface BboxHighlight {
  x: number
  y: number
  width: number
  height: number
}

interface ViewerPanelProps {
  file: OpenFile | null
  onAskAgent: (prompt: string) => void
  onSetChatInput?: (text: string) => void
  onFileSelect?: (path: string, name: string, opts?: { newTab?: boolean }) => void
  currentPage?: number
  onPageChange?: (page: number) => void
  onDocumentReady?: () => void
  highlightBboxes?: BboxHighlight[]
  highlightPageNumber?: number
  highlightRequestId?: number
  epubCitationTarget?: { chunkFile: string; divId?: string; requestId: number; hash?: string; blockId?: string; text?: string; href?: string }
  vimEnabled?: boolean
  mdViewMode?: 'editor' | 'preview'
  kmapViewMode?: 'map' | 'json'
  onCitationClick?: (hash: string, blockId: string) => void
  onClose?: () => void
  rootDir?: string
  onGoBack?: () => void
  canGoBack?: boolean
  onToggleNotes?: (docPath: string) => void
  /** ⌘-click on an internal PDF link: open the document at that page in a new tab. */
  onOpenPageInNewTab?: (file: OpenFile, page: number) => void
  onGoForward?: () => void
  canGoForward?: boolean
  /** An in-document jump is about to happen (link/outline/page-entry): record
   *  where it came from — a page (PDF) or a serialized Locator (EPUB). */
  onJump?: (file: OpenFile, fromPage?: number, fromLocator?: string) => void
}

/**
 * Which EPUB renderer to use: the classic chunked view, or the original book
 * in the isolated reader frame. A rollout switch in settings.json
 * ("epub.engine"), re-read live.
 */
function useEpubEngine(): 'classic' | 'foliate' {
  const [engine, setEngine] = useState<'classic' | 'foliate'>('classic')
  useEffect(() => {
    const apply = (data: { config: Record<string, unknown> }): void => setEngine(data.config['epub.engine'] === 'foliate' ? 'foliate' : 'classic')
    window.electronAPI.getConfig().then(apply).catch(() => {})
    return window.electronAPI.onConfigChanged(apply)
  }, [])
  return engine
}

// --- Reading mode hint bar ---
// The signifier for keyboard reading: a faint "j k" chip when idle, and the
// full key legend (each key also clickable) while the block cursor is active.
type ReadingActionName = 'ask' | 'explain' | 'highlight' | 'note' | 'snip' | 'copy'
function ReadingHintBar({ active, count, onStart, onAction, onExit }: {
  active: boolean
  count: number
  onStart: () => void
  onAction: (a: ReadingActionName) => void
  onExit: () => void
}) {
  const kbd: React.CSSProperties = { padding: '0 5px', borderRadius: 4, background: 'var(--muted)', fontSize: 10, fontFamily: 'ui-monospace, monospace' }
  const barStyle: React.CSSProperties = { background: 'var(--card)', color: 'var(--card-foreground)', border: '1px solid var(--border)' }
  if (!active) {
    return (
      <button
        onClick={onStart}
        title="Keyboard reading: j / k move a block cursor"
        className="absolute bottom-3 right-4 z-40 flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-muted-foreground opacity-50 hover:opacity-100 transition-opacity shadow-sm"
        style={barStyle}
        data-testid="reading-hint"
      >
        <span style={kbd}>j</span><span style={kbd}>k</span> read by block
      </button>
    )
  }
  const items: Array<[string, string, ReadingActionName]> = [
    ['a', 'Ask', 'ask'], ['e', 'Explain', 'explain'], ['h', 'Highlight', 'highlight'],
    ['n', 'Note', 'note'], ['s', 'Snip', 'snip'], ['c', 'Copy', 'copy'],
  ]
  return (
    <div
      className="absolute bottom-3 left-1/2 -translate-x-1/2 z-40 flex items-center gap-1 rounded-lg px-2 py-1 text-[11px] shadow-md whitespace-nowrap"
      style={barStyle}
      data-testid="reading-bar"
      onMouseDown={(e) => e.preventDefault()}
    >
      <span className="text-muted-foreground px-1"><span style={kbd}>j</span> <span style={kbd}>k</span> move · <span style={kbd}>⇧J</span> <span style={kbd}>⇧K</span> extend{count > 1 ? ` (${count})` : ''}</span>
      {items.map(([key, label, a]) => (
        <button key={a} onClick={() => onAction(a)} className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-secondary">
          {label} <span style={kbd}>{key}</span>
        </button>
      ))}
      <button onClick={onExit} className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-secondary text-muted-foreground">
        Exit <span style={kbd}>esc</span>
      </button>
    </div>
  )
}

// --- Find Bar (Cmd+F) ---
// Scoped text search within a container using TreeWalker + mark highlights

function collectTextRanges(container: HTMLElement, query: string): Range[] {
  if (!query) return []
  const lowerQuery = query.toLowerCase()
  const ranges: Range[] = []
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
  let node: Text | null
  while ((node = walker.nextNode() as Text | null)) {
    const text = node.textContent?.toLowerCase() || ''
    let idx = 0
    while ((idx = text.indexOf(lowerQuery, idx)) !== -1) {
      const range = document.createRange()
      range.setStart(node, idx)
      range.setEnd(node, idx + query.length)
      ranges.push(range)
      idx += query.length
    }
  }
  return ranges
}

function FindBar({ onClose, scopeRef }: { onClose: () => void; scopeRef: React.RefObject<HTMLElement | null> }) {
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<Range[]>([])
  const [currentIdx, setCurrentIdx] = useState(0)
  const highlightStyleId = 'find-bar-highlight-style'

  // Inject highlight styles once
  useEffect(() => {
    if (!document.getElementById(highlightStyleId)) {
      const style = document.createElement('style')
      style.id = highlightStyleId
      style.textContent = `
        mark.find-highlight { background: rgba(255, 213, 0, 0.4); color: inherit; border-radius: 1px; }
        mark.find-highlight.active { background: rgba(255, 150, 0, 0.7); outline: 2px solid rgba(255, 150, 0, 0.8); }
      `
      document.head.appendChild(style)
    }
  }, [])

  useEffect(() => { inputRef.current?.focus() }, [])

  // Clear highlights on unmount
  useEffect(() => {
    return () => clearHighlights()
  }, [])

  const clearHighlights = useCallback(() => {
    document.querySelectorAll('mark.find-highlight').forEach(mark => {
      const parent = mark.parentNode
      if (parent) {
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark)
        parent.normalize()
      }
    })
  }, [])

  const applyHighlights = useCallback((q: string) => {
    clearHighlights()
    const scope = scopeRef.current
    if (!scope || !q) { setMatches([]); setCurrentIdx(0); return }

    const ranges = collectTextRanges(scope, q)
    // Wrap ranges in <mark> elements (reverse order to avoid offset shifts)
    const marks: HTMLElement[] = []
    for (let i = ranges.length - 1; i >= 0; i--) {
      const mark = document.createElement('mark')
      mark.className = 'find-highlight'
      try {
        ranges[i].surroundContents(mark)
        marks.unshift(mark)
      } catch {
        // surroundContents fails if range crosses element boundaries — skip
      }
    }
    setMatches(marks.map(m => { const r = document.createRange(); r.selectNode(m); return r }))
    setCurrentIdx(0)

    // Scroll first match into view
    if (marks.length > 0) {
      marks[0].classList.add('active')
      marks[0].scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }, [scopeRef, clearHighlights])

  const goTo = useCallback((idx: number) => {
    const allMarks = document.querySelectorAll('mark.find-highlight')
    if (allMarks.length === 0) return
    const wrapped = ((idx % allMarks.length) + allMarks.length) % allMarks.length
    allMarks.forEach(m => m.classList.remove('active'))
    allMarks[wrapped].classList.add('active')
    allMarks[wrapped].scrollIntoView({ block: 'center', behavior: 'smooth' })
    setCurrentIdx(wrapped)
  }, [])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      clearHighlights()
      onClose()
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const allMarks = document.querySelectorAll('mark.find-highlight')
      if (allMarks.length === 0) return
      if (e.shiftKey) goTo(currentIdx - 1)
      else goTo(currentIdx + 1)
    }
  }

  const totalMarks = document.querySelectorAll('mark.find-highlight').length

  return (
    <div className="absolute top-0 right-0 z-50 flex items-center gap-1 border-l border-b border-border rounded-bl-lg shadow-lg px-2 py-1" style={{ background: 'var(--background)' }}>
      <input
        ref={inputRef}
        value={query}
        onChange={e => {
          setQuery(e.target.value)
          applyHighlights(e.target.value)
        }}
        onKeyDown={handleKeyDown}
        placeholder="Find"
        className="w-40 px-2 py-0.5 text-xs bg-input rounded border outline-none focus:ring-1 focus:ring-primary"
      />
      {query && (
        <span className="text-[10px] text-muted-foreground tabular-nums whitespace-nowrap">
          {totalMarks > 0 ? `${currentIdx + 1}/${totalMarks}` : 'No results'}
        </span>
      )}
      <button onClick={() => goTo(currentIdx - 1)} className="p-0.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground" title="Previous (Shift+Enter)">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="18 15 12 9 6 15" /></svg>
      </button>
      <button onClick={() => goTo(currentIdx + 1)} className="p-0.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground" title="Next (Enter)">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      <button onClick={() => { clearHighlights(); onClose() }} className="p-0.5 rounded hover:bg-secondary text-muted-foreground hover:text-foreground" title="Close (Esc)">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" /></svg>
      </button>
    </div>
  )
}

function YouTubeLayout({ videoId, file, rootDir, onClose, onAskAgent, citationTarget }: { videoId: string; file: OpenFile; rootDir: string; onClose?: () => void; onAskAgent: (prompt: string) => void; citationTarget?: { chunkFile: string; divId?: string; requestId: number } }) {
  return (
    <div className="h-full flex flex-col">
      {/* A webview on the embedded browser's persist:browsing partition, not
          an iframe: it shares the Google login made in Open Browser, so
          YouTube Premium (no ads) applies here too. (youtube-nocookie.com
          would ignore that login by design.) httpreferrer is required:
          YouTube embeds without an HTTP Referer fail with error 153, and a
          file:// page sends none. */}
      <div className="shrink-0 flex justify-center" style={{ background: '#000' }}>
        {/* @ts-expect-error Electron's webview tag isn't in react's JSX types */}
        <webview
          src={`https://www.youtube.com/embed/${videoId}`}
          title="YouTube player"
          partition="persist:browsing"
          httpreferrer="https://proread.app/"
          allowpopups="false"
          style={{ aspectRatio: '16 / 9', width: '100%', maxWidth: 760, maxHeight: '38vh', display: 'flex' }}
        />
      </div>
      {/* flex-1 min-h-0, NOT h-full: the transcript viewer at full pane
          height makes the column overflow by the player's height, and its
          scroll-restore then scrollIntoView-shoves the player off-screen
          (scrollIntoView scrolls even overflow:hidden ancestors). */}
      <div className="flex-1 min-h-0">
        <EpubViewer
          key={file.path + '-transcript'}
          filePath={file.path}
          fileName={file.name}
          rootDir={rootDir}
          onClose={onClose}
          sendAgentMessage={onAskAgent}
          overrideHash={file.weblinkData!.indexHash}
          openInBrowserUrl={`https://www.youtube.com/watch?v=${videoId}`}
          citationTarget={citationTarget}
        />
      </div>
    </div>
  )
}

export function ViewerPanel({ file, onAskAgent, onSetChatInput, onFileSelect, currentPage, onPageChange, onDocumentReady, highlightBboxes, highlightPageNumber, highlightRequestId, epubCitationTarget, vimEnabled, mdViewMode, kmapViewMode, onCitationClick, onClose, onGoBack, canGoBack, rootDir, onToggleNotes, onOpenPageInNewTab, onGoForward, canGoForward, onJump }: ViewerPanelProps) {
  const [content, setContent] = useState<string>('')
  const [contentError, setContentError] = useState<string | null>(null)
  const [kmapContent, setKmapContent] = useState<string>('')
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  const [annotationHighlights, setAnnotationHighlights] = useState<
    Array<{ id: string; page: number; bbox: { x: number; y: number; width: number; height: number }; color: string; quote?: string }>
  >([])
  const [loading, setLoading] = useState(false)
  const containerRef = useRef<HTMLDivElement>(null)
  const [findBarOpen, setFindBarOpen] = useState(false)
  // chunk file → the book's own href for that chapter (from the index), so a
  // highlight that only knows its index block can be looked for in the right
  // chapter first.
  const [chunkHrefs, setChunkHrefs] = useState<Map<string, string>>(new Map())
  const epubEngine = useEpubEngine()
  /** The EPUB is shown by the reader frame, which has its own search and chrome. */
  const foliateEpub = file?.type === 'epub' && epubEngine === 'foliate'

  // (ref_filename) clicks in markdown preview: resolve against the md file's
  // directory, mirroring KmapViewer's resolution.
  const handleFileReferenceClick = useCallback((refId: string) => {
    if (!file || !onFileSelect) return
    const dir = file.path.substring(0, file.path.lastIndexOf('/'))
    const baseName = refId.replace(/^ref_/, '').replace(/^ext_/, '')
    const tryExtensions = ['', '.pdf', '.epub', '.md', '.html']
    const tryOpen = async () => {
      for (const ext of tryExtensions) {
        const candidate = `${dir}/${baseName}${ext}`
        try {
          await window.electronAPI.readTextFile(candidate)
          onFileSelect(candidate, baseName + ext)
          return
        } catch {
          continue
        }
      }
      if (refId.startsWith('ext_')) {
        window.open(`https://${baseName}`, '_blank')
      }
    }
    tryOpen()
  }, [file, onFileSelect])

  // Turn a text selection into a highlight. The block is resolved by matching
  // the selected text against the document's index, which works the same way
  // for PDFs (pdf.js text layer) and EPUBs (chapter HTML).
  const [annotationBlocks, setAnnotationBlocks] = useState<IndexBlock[]>([])
  const blocksHashRef = useRef<string | null>(null)
  useEffect(() => {
    if (!file || !rootDir || (file.type !== 'pdf' && file.type !== 'epub')) {
      setAnnotationBlocks([])
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const hash = await window.electronAPI.getFileHash(file.path)
        if (!hash || cancelled) return
        blocksHashRef.current = hash
        const raw = await window.electronAPI.readTextFile(`${rootDir}/.proread/indexes/${hash}/blocks.json`)
        if (!cancelled) setAnnotationBlocks(JSON.parse(raw))
      } catch {
        if (!cancelled) setAnnotationBlocks([])
      }
    })()
    return () => { cancelled = true }
  }, [file, rootDir])

  // ---- Read aloud -------------------------------------------------------
  //
  // The document index is already the right unit to speak: ordered blocks with
  // the page and box (PDF) or chunk and div (EPUB) needed to follow along. So
  // reading a book reuses the same plumbing citations use to jump to a passage.
  const [speaking, setSpeaking] = useState(false)
  const [speechPaused, setSpeechPaused] = useState(false)
  const [speechText, setSpeechText] = useState('')
  const [speechAt, setSpeechAt] = useState<{ index: number; total: number } | null>(null)
  const [speechRate, setSpeechRate] = useState(1)
  const speakingRef = useRef(false)
  const [unrealVoice, setUnrealVoice] = useState('Scarlett')
  const [hasUnrealKey, setHasUnrealKey] = useState(false)
  const [charsUsed, setCharsUsed] = useState(0)
  const unrealVoiceRef = useRef('Scarlett')
  const audioRef = useRef<HTMLAudioElement | null>(null)
  // The passage on screen, and which word of it is being spoken right now.
  const [spokenWord, setSpokenWord] = useState<{ start: number; end: number } | null>(null)
  // The element holding the passage being read, so the spoken word can be
  // painted into the chapter rather than only into the transport.
  const spokenScopeRef = useRef<Element | null>(null)
  const spokenTextRef = useRef('')
  const spokenDivIdRef = useRef<string | null>(null)
  const spokenPageRef = useRef<number | null>(null)
  // An EPUB in the reader frame marks the spoken word itself; this is where
  // each word (as offsets into the part being spoken) is handed to it.
  const spokenSinkRef = useRef<((range: { start: number; end: number }) => void) | null>(null)
  // The open book's controls (keyboard cursor, read-aloud), when it is an
  // EPUB in the reader frame.
  const readerApiRef = useRef<ReaderApi | null>(null)

  /** The element that actually scrolls the chapter, for keeping up with the reader. */
  const findScroller = useCallback((): HTMLElement | null => {
    const container = containerRef.current
    if (!container) return null
    let node: HTMLElement | null = container.querySelector('div.epub-content')
    while (node && node !== container && node.scrollHeight <= node.clientHeight + 1) {
      node = node.parentElement
    }
    return node
  }, [])
  // Synthesis of the next passage runs while the current one plays; without it
  // every paragraph break is a silent round-trip to the API.
  const prefetchRef = useRef<Map<string, Promise<any>>>(new Map())
  const docHashRef = useRef<string | null>(null)
  // Cancelling is how a new voice or speed takes effect, but cancelling is
  // also how stopping works — this tells the reading loop which one happened.
  const restartingRef = useRef(false)
  // +1 / -1 when the reader asks for the next or previous passage.
  const skipRef = useRef(0)
  const rateRef = useRef(1)
  const [speechHighlight, setSpeechHighlight] = useState<{
    bboxes: BboxHighlight[]
    page?: number
    requestId: number
  } | null>(null)
  // Which chapter the EPUB viewer is showing, so a visible div can be resolved
  // to the right block: chunk ids repeat across chapters.
  const [epubChapterFile, setEpubChapterFile] = useState<string | null>(null)
  const handleChapterChange = useCallback((chunkFile: string) => setEpubChapterFile(chunkFile), [])

  const [speechEpubTarget, setSpeechEpubTarget] = useState<{
    chunkFile: string
    divId?: string
    requestId: number
  } | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const savedRate = await window.electronAPI.getSetting('speech.rate').catch(() => null)
      const savedVoice = await window.electronAPI.getSetting('speech.unrealVoice').catch(() => null)
      if (cancelled) return
      if (savedRate) {
        const r = Number(savedRate)
        if (r > 0) { setSpeechRate(r); rateRef.current = r }
      }
      if (savedVoice) { setUnrealVoice(savedVoice); unrealVoiceRef.current = savedVoice }
    })()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!file || !rootDir) return
    let cancelled = false
    ;(async () => {
      const hash = await window.electronAPI.getFileHash(file.path).catch(() => null)
      if (cancelled) return
      docHashRef.current = hash
      const status = await window.electronAPI.ttsStatus(rootDir, hash || '').catch(() => null)
      if (!cancelled && status) setHasUnrealKey(status.hasKey)
    })()
    return () => { cancelled = true }
  }, [file, rootDir])

  /**
   * Speaks one passage through Unreal Speech. Synthesis happens in the main
   * process (which caches to disk), so a passage heard before costs nothing
   * and plays instantly.
   */
  const synthesize = useCallback(
    (text: string) => {
      const cacheKey = `${unrealVoiceRef.current}|${text}`
      const pending = prefetchRef.current.get(cacheKey)
      if (pending) return pending
      const request = window.electronAPI.ttsSynthesize({
        rootDir: rootDir || '',
        docHash: docHashRef.current || 'unknown',
        text,
        voiceId: unrealVoiceRef.current,
      })
      prefetchRef.current.set(cacheKey, request)
      // Bounded: a book would otherwise accumulate one entry per passage.
      if (prefetchRef.current.size > 8) {
        const oldest = prefetchRef.current.keys().next().value
        if (oldest) prefetchRef.current.delete(oldest)
      }
      return request
    },
    [rootDir]
  )

  /**
   * Speaks one passage. Synthesis happens in the main process (which caches to
   * disk), so a passage heard before costs nothing and plays instantly.
   */
  const speakViaUnreal = useCallback(async (text: string): Promise<boolean> => {
    const res = await synthesize(text)
    if (!res.ok || !res.path) throw new Error(res.error || 'synthesis failed')
    if (res.charged) setCharsUsed((n) => n + res.charged!)
    const timings = res.timings || []

    return await new Promise<boolean>((resolve, reject) => {
      // Served through the app's own scheme: file:// media is blocked while the
      // renderer runs over http in dev.
      const audio = new Audio(`proread-tts://audio?p=${encodeURIComponent(res.path!)}`)
      audioRef.current = audio
      // Speed is applied to playback rather than baked into the audio, so one
      // cached rendering serves every speed and changing it costs no quota.
      audio.playbackRate = rateRef.current
      audio.preservesPitch = true
      // Test runs read real books aloud; the window is hidden, so the audio is
      // the only thing left that intrudes on whoever is at the machine.
      if (window.electronAPI.getTestConfig().e2e) audio.muted = true

      spokenTextRef.current = text
      if (timings.length) {
        audio.ontimeupdate = () => {
          const t = audio.currentTime
          const word = timings.find((w) => t >= w.start && t < w.end)
          if (!word) return
          const range = { start: word.text_offset, end: word.text_offset + word.word.length }
          setSpokenWord(range)
          spokenSinkRef.current?.(range)

          // The chapter may still have been loading when this passage began,
          // and React re-applies the chapter HTML, so the element is resolved
          // lazily and re-resolved whenever it goes stale.
          let scope = spokenScopeRef.current
          if (!scope || !scope.isConnected) {
            const container = containerRef.current
            if (spokenDivIdRef.current) {
              // EPUB: the chapter div holding this passage.
              scope = container?.querySelector(`#${CSS.escape(spokenDivIdRef.current)}`) || null
            } else if (spokenPageRef.current) {
              // PDF: pdf.js renders a text layer over the page image, and that
              // is the only place the passage exists as selectable text.
              const page = container?.querySelector(`[data-page="${spokenPageRef.current}"]`)
              scope = page?.querySelector('.textLayer') || page || null
            }
            spokenScopeRef.current = scope
          }
          if (scope && paintSpokenWord(scope, text, range.start, range.end)) {
            scrollSpokenWordIntoView(scope, findScroller())
          }
        }
      } else {
        setSpokenWord(null)
        clearSpokenWord()
      }

      // A media element can stop making progress without ever firing `ended` —
      // the tab is throttled, the decoder stalls, the OS suspends audio. The
      // reading loop awaits this promise, so a silent stall stops the book for
      // good. Watch the clock and move on if it flatlines.
      let lastTime = 0
      let stalledFor = 0
      const watchdog = window.setInterval(() => {
        if (audio.paused || audio.ended) return
        if (audio.currentTime > lastTime + 0.01) {
          lastTime = audio.currentTime
          stalledFor = 0
          return
        }
        stalledFor += 1
        if (stalledFor >= 15) {
          console.warn('[speech] audio stalled at', audio.currentTime, 'of', audio.duration, '— moving on')
          cleanup()
          resolve(true)
        }
      }, 1000)
      const cleanup = () => window.clearInterval(watchdog)

      audio.onended = () => { cleanup(); resolve(true) }
      audio.onerror = () => { cleanup(); reject(new Error('could not play the generated audio')) }
      // Pausing is how stop, skip and voice-change all interrupt playback, so
      // each has to settle this promise or the reading loop waits forever. A
      // plain user pause leaves every flag clear and must *not* settle it.
      audio.onpause = () => {
        if (!speakingRef.current || skipRef.current !== 0 || restartingRef.current) {
          cleanup()
          resolve(false)
        }
      }
      audio.play().catch((e) => reject(e))
    })
  }, [synthesize, findScroller])

  const stopSpeech = useCallback(() => {
    speakingRef.current = false
    restartingRef.current = false
    try {
      audioRef.current?.pause()
      audioRef.current = null
    } catch {}
    setSpeaking(false)
    setSpeechPaused(false)
    setSpeechText('')
    setSpeechAt(null)
    setSpeechHighlight(null)
    setSpeechEpubTarget(null)
    setSpokenWord(null)
    clearSpokenWord()
    spokenScopeRef.current = null
    spokenDivIdRef.current = null
    spokenPageRef.current = null
    spokenSinkRef.current = null
    readerApiRef.current?.speechStop()
    prefetchRef.current.clear()
  }, [])

  // Stop when the document changes — nothing is more jarring than a closed
  // book that keeps talking.
  useEffect(() => stopSpeech, [file?.path, stopSpeech])

  /** Where to start reading: the top of what the reader is currently looking at. */
  const firstVisibleBlockIndex = useCallback((blocks: IndexBlock[]): number => {
    if (file?.type === 'pdf' && currentPage && currentPage > 0) {
      const idx = blocks.findIndex((b) => (b.page || 0) >= currentPage)
      return idx >= 0 ? idx : 0
    }
    const container = containerRef.current
    if (container) {
      // The element that actually scrolls, not the content inside it: the
      // content's own rect sits thousands of pixels above the viewport once
      // scrolled, which made every chunk look visible and always started
      // reading at the top of the chapter.
      let scroller: HTMLElement | null = container.querySelector('div.epub-content')
      while (scroller && scroller !== container && scroller.scrollHeight <= scroller.clientHeight + 1) {
        scroller = scroller.parentElement
      }
      const top = (scroller || container).getBoundingClientRect().top
      const chunks = Array.from(container.querySelectorAll('div.chunk')) as HTMLElement[]
      const visible = chunks.find((el) => el.getBoundingClientRect().bottom > top + 8)
      if (visible?.id) {
        // Ids like "zoom-original-p-3" exist in every chapter, so matching on
        // the id alone starts reading from whichever chapter happens to hold
        // the first one. Scope it to the chapter on screen.
        const inChapter = epubChapterFile
          ? blocks.findIndex((b) => b.chunkFile === epubChapterFile && b.divId === visible.id)
          : -1
        if (inChapter >= 0) return inChapter
        const anywhere = blocks.findIndex((b) => b.divId === visible.id)
        if (anywhere >= 0) return anywhere
      }
      // No id match: at least start at the top of the chapter being read.
      if (epubChapterFile) {
        const chapterStart = blocks.findIndex((b) => b.chunkFile === epubChapterFile)
        if (chapterStart >= 0) return chapterStart
      }
    }
    return 0
  }, [file, currentPage, epubChapterFile])

  const startSpeech = useCallback(async () => {
    if (speakingRef.current) { stopSpeech(); return }
    const blocks = annotationBlocks.filter((b) => (b.text || '').trim().length > 1)
    if (!blocks.length) {
      showToast(
        'Nothing to read yet',
        'This document has not finished indexing. Read-aloud follows the index, so give it a moment and try again.'
      )
      return
    }

    speakingRef.current = true
    setSpeaking(true)
    setSpeechPaused(false)

    let requestId = Date.now()
    for (let i = firstVisibleBlockIndex(blocks); i < blocks.length; i++) {
      if (!speakingRef.current) break
      const block = blocks[i]
      setSpeechAt({ index: i, total: blocks.length })
      setSpeechText(block.text)

      // Follow along, using whichever mechanism the viewer understands.
      requestId += 1
      if (file?.type === 'pdf' && block.bbox) {
        const [x, y, w, h] = block.bbox
        setSpeechHighlight({ bboxes: [{ x, y, width: w, height: h }], page: block.page, requestId })
      } else if (block.chunkFile) {
        setSpeechEpubTarget({ chunkFile: block.chunkFile, divId: block.divId, requestId })
      }
      // Resolved lazily while speaking; the page or chapter may not be on
      // screen yet when the passage starts.
      spokenDivIdRef.current = block.divId || null
      spokenPageRef.current = block.page || null
      spokenScopeRef.current = null

      try {
        let restarted = false
        let skipped = 0
        // Unreal rejects anything over 1000 characters per request.
        const parts = splitForSpeech(block.text, 2800)
        for (let p = 0; p < parts.length; p++) {
          const part = parts[p]
          if (!speakingRef.current) break
          // Warm whatever comes next so the gap between passages is silence we
          // chose, not a round-trip to the API.
          const upcoming = parts[p + 1] || splitForSpeech(blocks[i + 1]?.text || '', 2800)[0]
          if (upcoming) synthesize(upcoming).catch(() => {})
          const finished = await speakViaUnreal(part)
          if (finished) continue
          if (skipRef.current !== 0) {
            skipped = skipRef.current
            skipRef.current = 0
            break
          }
          if (restartingRef.current) {
            // Voice changed: replay this block with the new one.
            restartingRef.current = false
            restarted = true
            break
          }
          speakingRef.current = false
          break
        }
        if (restarted) { i -= 1; continue }
        if (skipped) {
          // The loop increments, so land on the block before the target.
          i = Math.max(-1, i + (skipped > 0 ? 0 : -2))
          continue
        }
      } catch (err: any) {
        const message = err?.message || 'speech synthesis failed'
        // A key or quota problem is worth stopping for; one unreadable passage
        // is not — skipping it beats ending the book.
        if (/API key|quota/i.test(message)) {
          showToast('Read-aloud stopped', message)
          break
        }
        console.warn('[speech] skipping a passage:', message)
        continue
      }
    }

    if (speakingRef.current) stopSpeech()
  }, [annotationBlocks, file, firstVisibleBlockIndex, stopSpeech, speakViaUnreal, synthesize])

  /**
   * Read-aloud for an EPUB in the reader frame. Same voice, transport and
   * cache as everywhere else; the passages come from the book itself (one
   * block at a time, in reading order, across chapters) rather than from the
   * search index, so it works before the book is indexed.
   */
  const startReaderSpeech = useCallback(async () => {
    if (speakingRef.current) { stopSpeech(); return }
    const api = readerApiRef.current
    if (!api) return
    let passage = await api.speechPassage('start')
    if (!passage) {
      showToast('Nothing to read here', 'This book has no readable text from this point on.')
      return
    }
    speakingRef.current = true
    setSpeaking(true)
    setSpeechPaused(false)

    while (passage && speakingRef.current) {
      setSpeechAt({ index: passage.index, total: passage.total })
      setSpeechText(passage.text)
      let op: 'next' | 'prev' | 'current' = 'next'
      try {
        const parts = splitForSpeech(passage.text, 2800)
        let from = 0
        for (let p = 0; p < parts.length; p++) {
          const part = parts[p]
          if (!speakingRef.current) break
          // Word timings are relative to the part; the book wants offsets
          // into the whole passage.
          const found = passage.text.indexOf(part, from)
          const offset = found === -1 ? from : found
          from = offset + part.length
          spokenSinkRef.current = (r) => readerApiRef.current?.speechWord(offset + r.start, offset + r.end)
          const upcoming = parts[p + 1] || splitForSpeech(passage.nextText, 2800)[0]
          if (upcoming) synthesize(upcoming).catch(() => {})
          const finished = await speakViaUnreal(part)
          if (finished) continue
          if (skipRef.current !== 0) {
            op = skipRef.current > 0 ? 'next' : 'prev'
            skipRef.current = 0
            break
          }
          if (restartingRef.current) {
            // Voice changed: say this passage again with the new one.
            restartingRef.current = false
            op = 'current'
            break
          }
          speakingRef.current = false
          break
        }
      } catch (err: any) {
        const message = err?.message || 'speech synthesis failed'
        if (/API key|quota/i.test(message)) {
          showToast('Read-aloud stopped', message)
          break
        }
        console.warn('[speech] skipping a passage:', message)
      }
      if (!speakingRef.current) break
      passage = await (readerApiRef.current?.speechPassage(op) ?? Promise.resolve(null))
    }

    if (speakingRef.current) stopSpeech()
  }, [stopSpeech, speakViaUnreal, synthesize])

  /** Jump to the next or previous passage without leaving the reader. */
  const skipPassage = useCallback((delta: 1 | -1) => {
    if (!speakingRef.current) return
    skipRef.current = delta
    try { audioRef.current?.pause() } catch {}
    setSpeechPaused(false)
  }, [])

  const toggleSpeechPause = useCallback(() => {
    const audio = audioRef.current
    if (!audio) return
    if (audio.paused) { audio.play().catch(() => {}); setSpeechPaused(false) }
    else { audio.pause(); setSpeechPaused(true) }
  }, [])

  const [openAnnotation, setOpenAnnotation] = useState<{ id: string; x: number; y: number; focusNote?: boolean } | null>(null)
  const annotationPopoverRef = useRef<HTMLDivElement | null>(null)

  // Dismiss the annotation popover the way every other popover behaves:
  // click anywhere outside it, or press Escape.
  useEffect(() => {
    if (!openAnnotation) return
    // The note and tags fields save on blur, and unmounting doesn't blur —
    // so blur first, or whatever was typed is lost on Escape / click-away.
    const dismiss = () => {
      const el = annotationPopoverRef.current
      const active = document.activeElement as HTMLElement | null
      if (el && active && el.contains(active)) active.blur()
      setOpenAnnotation(null)
    }
    const onDown = (e: MouseEvent) => {
      const el = annotationPopoverRef.current
      if (el && !el.contains(e.target as Node)) dismiss()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss()
    }
    // Deferred, so the click that opened it doesn't immediately close it.
    const id = setTimeout(() => {
      document.addEventListener('mousedown', onDown, true)
      document.addEventListener('keydown', onKey, true)
    }, 0)
    return () => {
      clearTimeout(id)
      document.removeEventListener('mousedown', onDown, true)
      document.removeEventListener('keydown', onKey, true)
    }
  }, [openAnnotation])

  /**
   * The index block a quote starts in, if the document's index has one. Used
   * as the citation's block id; the quote itself remains the anchor.
   */
  const findBlockForQuote = useCallback((quote: string): IndexBlock | undefined => {
    // Anchor matching ignores everything but letters and digits: bullets,
    // quotes, dashes and other glyphs routinely land in a different index
    // block than the words beside them (a bullet column indexed apart from
    // its items, say), and would otherwise sink every prefix match.
    const scrub = (s: string) => normalizeForMatch(s).replace(/[^a-z0-9]/g, '')
    const needle = scrub(quote)
    // Anchor to the block where the quote STARTS. A selection can span
    // several blocks (paragraphs, even pages), so no single block contains
    // the whole quote — match progressively shorter opening prefixes, in
    // case the selection begins near the end of its first block.
    let block: IndexBlock | undefined
    for (const len of [80, 48, 24, 12]) {
      const prefix = needle.slice(0, len)
      if (!prefix) continue
      block = annotationBlocks.find((b) => scrub(b.text || '').includes(prefix))
      if (block) break
    }
    if (!block) {
      // Selection starting within the last few characters of a block: the
      // start block is the one whose ending characters are a prefix of the
      // quote. Require a decent overlap so a stray word can't anchor it.
      for (const b of annotationBlocks) {
        const t = scrub(b.text || '')
        if (!t) continue
        const maxK = Math.min(t.length, needle.length, 80)
        for (let k = maxK; k >= 8; k--) {
          if (needle.startsWith(t.slice(-k))) {
            block = b
            break
          }
        }
        if (block) break
      }
    }
    if (!block) {
      // Last resort: a block wholly contained inside the selection — covers a
      // start block whose index text disagrees with the DOM at the edges.
      block = annotationBlocks.find((b) => {
        const t = scrub(b.text || '')
        return t.length > 12 && needle.includes(t)
      })
    }
    return block
  }, [annotationBlocks])

  const createHighlight = useCallback(async (
    selected: string,
    withNote: boolean,
    at?: { x: number; y: number }
  ) => {
    if (!file) return
    const quote = selected.trim()
    if (!quote) return
    let block = findBlockForQuote(quote)
    if (!block) {
      // Some PDFs (multi-column layouts, decorated pages) index with scrambled
      // block text that no selection can match. The painted highlight doesn't
      // depend on this match — it's re-located in the page's text layer from
      // the quote — so anchor loosely to a block on the visible page rather
      // than refusing the highlight. Only the citation anchor loses precision.
      if (file.type === 'pdf' && currentPage && currentPage > 0) {
        block = annotationBlocks.find((b) => b.page === currentPage) || annotationBlocks[0]
      }
    }
    if (!block) {
      showToast('Could not locate that passage', 'Not found in the document index — try re-indexing.')
      return
    }
    const res = await window.electronAPI.annotationAdd({
      docPath: file.path,
      blockId: block.blockId,
      quote,
    })
    if (!res.ok) {
      showToast('Could not save highlight', res.error || 'unknown error')
      return
    }
    // Electron stubs out window.prompt(), so the note is written in the same
    // popover you get by clicking an existing highlight, anchored where the
    // selection was.
    if (withNote && res.id && at) {
      setOpenAnnotation({ id: res.id, x: at.x, y: at.y, focusNote: true })
    }
  }, [file, annotationBlocks, currentPage, findBlockForQuote])

  /**
   * Save a highlight made in the reader frame. The Locator carries the quote
   * and where it sits in the book; the index block is looked up only so agents
   * get a resolvable citation. A book that isn't indexed yet still saves, with
   * the quote-only id.
   */
  const createReaderHighlight = useCallback(async (
    locator: Locator,
    withNote: boolean,
    at?: { x: number; y: number }
  ) => {
    if (!file) return
    const quote = locator.quote.exact.trim()
    if (!quote) return
    const res = await window.electronAPI.annotationAdd({
      docPath: file.path,
      blockId: findBlockForQuote(quote)?.blockId ?? QUOTE_BLOCK_ID,
      quote,
      locator: toSidecarLocator(locator),
    })
    if (!res.ok) {
      showToast('Could not save highlight', res.error || 'unknown error')
      return
    }
    if (withNote && res.id && at) setOpenAnnotation({ id: res.id, x: at.x, y: at.y, focusNote: true })
  }, [file, findBlockForQuote])

  // ---- Keyboard reading mode ---------------------------------------------
  //
  // A block cursor over the document index (the same ordered blocks that
  // citations and read-aloud use): j/k move it, J/K stretch it into a window
  // of blocks, and single keys act on the window — ask the agent, explain,
  // highlight, note, snip a screenshot, copy. Every action is also reachable
  // from the hint bar, which doubles as the signifier for the keys.
  const [readCursor, setReadCursor] = useState<{ anchor: number; head: number } | null>(null)
  const [snipping, setSnipping] = useState(false)
  const readSeq = useRef(0)
  useEffect(() => { setReadCursor(null) }, [file?.path])
  // The block cursor here walks index blocks painted in the app document. An
  // EPUB in the reader frame has its own cursor, driven over the bridge.
  const readingSupported = !!file && (file.type === 'pdf' || file.type === 'epub') && annotationBlocks.length > 0 && !foliateEpub

  const readRange = readCursor
    ? annotationBlocks.slice(Math.min(readCursor.anchor, readCursor.head), Math.max(readCursor.anchor, readCursor.head) + 1)
    : []
  const readHead = readCursor ? annotationBlocks[readCursor.head] : undefined

  // PDF: the cursor is drawn by the viewer's highlight layer (cursor style).
  const readingPdfHighlight = useMemo(() => {
    if (!readCursor || !readHead || file?.type !== 'pdf' || snipping) return null
    readSeq.current += 1
    const bboxes = readRange
      .filter((b) => b.bbox)
      .map((b) => ({ x: b.bbox![0], y: b.bbox![1], width: b.bbox![2], height: b.bbox![3], page: b.page, head: b === readHead }))
    return { bboxes, page: readHead.page, requestId: readSeq.current }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readCursor, annotationBlocks, file?.type, snipping])

  // EPUB: move to the head's chapter if needed, then mark the window's divs.
  const [readingEpubTarget, setReadingEpubTarget] = useState<{ chunkFile: string; divId?: string; requestId: number } | null>(null)
  useEffect(() => {
    const container = containerRef.current
    const clear = () => container?.querySelectorAll('.reading-cursor').forEach((el) => el.classList.remove('reading-cursor'))
    if (file?.type !== 'epub' || !readCursor || !readHead) { clear(); return }
    if (readHead.chunkFile && readHead.chunkFile !== epubChapterFile) {
      setReadingEpubTarget({ chunkFile: readHead.chunkFile, divId: readHead.divId, requestId: Date.now() })
      return
    }
    let tries = 0
    let timer: ReturnType<typeof setTimeout> | null = null
    const paint = () => {
      clear()
      if (snipping) return
      let headEl: Element | null = null
      for (const b of readRange) {
        if (!b.divId || b.chunkFile !== epubChapterFile) continue
        const el = container?.querySelector(`#${CSS.escape(b.divId)}`)
        if (el) { el.classList.add('reading-cursor'); if (b === readHead) headEl = el }
      }
      if (headEl) (headEl as HTMLElement).scrollIntoView({ block: 'nearest' })
      else if (tries++ < 20) timer = setTimeout(paint, 100) // chapter still rendering
    }
    paint()
    return () => { if (timer) clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readCursor, epubChapterFile, file?.type, annotationBlocks, snipping])

  const readingContext = useCallback(() => {
    if (!file) return ''
    const page = file.type === 'pdf' && readHead?.page ? `, page ${readHead.page}` : ''
    return `"${file.name}"${page}`
  }, [file, readHead])
  const readingText = () => readRange.map((b) => b.text).join('\n\n')
  const readingCites = () => {
    const hash = blocksHashRef.current
    return hash ? readRange.map((b) => `[cite:${hash}:${b.blockId}]`).join(' ') : ''
  }
  const headRect = (): DOMRect | null => {
    const el = file?.type === 'pdf'
      ? containerRef.current?.querySelector('[data-testid="pdf-highlight"][data-head="true"]')
      : containerRef.current?.querySelector('.reading-cursor')
    return el ? el.getBoundingClientRect() : null
  }

  const readingAction = useCallback(async (action: 'ask' | 'explain' | 'highlight' | 'note' | 'snip' | 'copy') => {
    if (!file || !readRange.length) return
    const text = readingText()
    const cites = readingCites()
    const ctx = readingContext()
    if (action === 'ask') {
      const prefix = `I'm reading ${ctx}. Here's the passage ${cites}:\n\n"${text}"\n\n`
      if (onSetChatInput) onSetChatInput(prefix)
      else onAskAgent(prefix + 'Please explain this passage and provide any relevant context.')
    } else if (action === 'explain') {
      onAskAgent(`I'm reading ${ctx}. Briefly explain this passage ${cites}:\n\n"${text}"`)
    } else if (action === 'copy') {
      await window.electronAPI.copyToClipboard(text)
      showToast('Copied passage', '', 2500)
    } else if (action === 'highlight' || action === 'note') {
      const res = await window.electronAPI.annotationAdd({ docPath: file.path, blockId: readRange[0].blockId, quote: text })
      if (!res.ok) { showToast('Could not save highlight', res.error || 'unknown error'); return }
      if (action === 'note' && res.id) {
        const r = headRect()
        setOpenAnnotation({ id: res.id, x: r ? r.left + r.width / 2 : window.innerWidth / 2, y: r ? r.bottom + 8 : 120, focusNote: true })
      }
    } else if (action === 'snip') {
      if (!rootDir) return
      // Bounding box of the window on screen, clipped to the pane.
      const els = file.type === 'pdf'
        ? Array.from(containerRef.current?.querySelectorAll('[data-testid="pdf-highlight"][data-variant="cursor"]') || [])
        : Array.from(containerRef.current?.querySelectorAll('.reading-cursor') || [])
      const pane = containerRef.current?.getBoundingClientRect()
      if (!els.length || !pane) { showToast('Nothing on screen to snip', 'Scroll the passage into view first.'); return }
      const rs = els.map((el) => el.getBoundingClientRect())
      const pad = 6
      const rect = {
        x: Math.max(pane.left, Math.min(...rs.map((r) => r.left)) - pad),
        y: Math.max(pane.top, Math.min(...rs.map((r) => r.top)) - pad),
        right: Math.min(pane.right, Math.max(...rs.map((r) => r.right)) + pad),
        bottom: Math.min(pane.bottom, Math.max(...rs.map((r) => r.bottom)) + pad),
      }
      // Hide the cursor tint so it isn't in the picture, then capture.
      setSnipping(true)
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 30))))
      const res = await window.electronAPI.captureRegion(
        { x: rect.x, y: rect.y, width: rect.right - rect.x, height: rect.bottom - rect.y }, rootDir)
      setSnipping(false)
      if (!res.ok || !res.path) { showToast('Snip failed', res.error || ''); return }
      const prefix = `I'm reading ${ctx}. Snapshot of the passage (image): ${res.path} ${cites}\n\n`
      if (onSetChatInput) onSetChatInput(prefix)
      showToast('Snip copied', 'Image on the clipboard, and its path is in the terminal.', 3500)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [file, readRange, readingContext, onSetChatInput, onAskAgent, rootDir])

  const moveReadCursor = useCallback((delta: number, extend: boolean) => {
    if (!annotationBlocks.length) return
    setReadCursor((cur) => {
      if (!cur) {
        const start = firstVisibleBlockIndex(annotationBlocks)
        return { anchor: start, head: start }
      }
      const head = Math.min(annotationBlocks.length - 1, Math.max(0, cur.head + delta))
      return extend ? { anchor: cur.anchor, head } : { anchor: head, head }
    })
  }, [annotationBlocks, firstVisibleBlockIndex])

  useEffect(() => {
    if (!readingSupported) return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
      const active = document.activeElement as HTMLElement | null
      // Only the focused pane (split view has two), and never while typing.
      if (!active || !containerRef.current?.contains(active)) return
      if (active.closest('input, textarea, [contenteditable="true"], .cm-editor')) return
      const k = e.key
      let handled = true
      if (k === 'j' || k === 'J') moveReadCursor(1, e.shiftKey)
      else if (k === 'k' || k === 'K') moveReadCursor(-1, e.shiftKey)
      else if (!readCursor) handled = false
      else if (k === 'Escape') setReadCursor(null)
      else if (k === 'a') void readingAction('ask')
      else if (k === 'e') void readingAction('explain')
      else if (k === 'h') void readingAction('highlight')
      else if (k === 'n') void readingAction('note')
      else if (k === 's') void readingAction('snip')
      else if (k === 'c') void readingAction('copy')
      else handled = false
      if (handled) e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [readingSupported, readCursor, moveReadCursor, readingAction])

  // Mouse: with the cursor active, a plain click on a block moves it there.
  useEffect(() => {
    const container = containerRef.current
    if (!container || !readCursor || !readingSupported) return
    const onClick = (e: MouseEvent) => {
      const sel = window.getSelection()
      if (sel && !sel.isCollapsed) return // a text selection, not a block pick
      const target = e.target as HTMLElement
      let idx = -1
      if (file?.type === 'epub') {
        const div = target.closest('div.chunk') as HTMLElement | null
        if (div?.id) idx = annotationBlocks.findIndex((b) => b.divId === div.id && b.chunkFile === epubChapterFile)
      } else {
        const pageEl = target.closest('[data-page]') as HTMLElement | null
        const pageNum = Number(pageEl?.getAttribute('data-page'))
        if (pageEl && pageNum) {
          const r = pageEl.getBoundingClientRect()
          const x = (e.clientX - r.left) / r.width
          const y = (e.clientY - r.top) / r.height
          idx = annotationBlocks.findIndex((b) => b.page === pageNum && b.bbox &&
            x >= b.bbox[0] && x <= b.bbox[0] + b.bbox[2] && y >= b.bbox[1] && y <= b.bbox[1] + b.bbox[3])
        }
      }
      if (idx >= 0) setReadCursor(e.shiftKey ? { anchor: readCursor.anchor, head: idx } : { anchor: idx, head: idx })
    }
    container.addEventListener('click', onClick)
    return () => container.removeEventListener('click', onClick)
  }, [readCursor, readingSupported, annotationBlocks, file?.type, epubChapterFile])

  // ---- Keyboard reading for an EPUB in the reader frame ---------------------
  // The cursor lives in the book (it walks the book's own paragraphs); the app
  // is told what it covers and acts on that.
  const [readerCursor, setReaderCursor] = useState<ReaderCursor | null>(null)
  useEffect(() => { setReaderCursor(null) }, [file?.path, foliateEpub])

  const readerReadingAction = useCallback(async (action: ReadingActionName) => {
    const cur = readerCursor
    if (!file || !cur || !cur.blocks.length) return
    const text = cur.blocks.join('\n\n')
    const hash = cur.locator?.docHash || blocksHashRef.current
    // A citation per block the index knows; before indexing, the quote alone.
    const ids = [...new Set(cur.blocks.map((b) => findBlockForQuote(b)?.blockId).filter((id): id is string => !!id))]
    const cites = hash ? ids.map((id) => formatCite(hash, id)).join(' ') : ''
    const ctx = `"${file.name}"`
    const passage = cites ? `the passage ${cites}` : 'the passage'
    if (action === 'ask') {
      const prefix = `I'm reading ${ctx}. Here's ${passage}:\n\n"${text}"\n\n`
      if (onSetChatInput) onSetChatInput(prefix)
      else onAskAgent(prefix + 'Please explain this passage and provide any relevant context.')
    } else if (action === 'explain') {
      onAskAgent(`I'm reading ${ctx}. Briefly explain ${passage.replace(/^the/, 'this')}:\n\n"${text}"`)
    } else if (action === 'copy') {
      await window.electronAPI.copyToClipboard(text)
      showToast('Copied passage', '', 2500)
    } else if (action === 'highlight' || action === 'note') {
      if (!cur.locator) return
      const r = cur.rect
      await createReaderHighlight(cur.locator, action === 'note', {
        x: r ? (r.left + r.right) / 2 : window.innerWidth / 2,
        y: r ? Math.min(r.bottom + 8, window.innerHeight - 200) : 120,
      })
    } else if (action === 'snip') {
      if (!rootDir) return
      const pane = containerRef.current?.getBoundingClientRect()
      if (!cur.rect || !pane) { showToast('Nothing on screen to snip', 'Scroll the passage into view first.'); return }
      const pad = 6
      const x = Math.max(pane.left, cur.rect.left - pad)
      const y = Math.max(pane.top, cur.rect.top - pad)
      const right = Math.min(pane.right, cur.rect.right + pad)
      const bottom = Math.min(pane.bottom, cur.rect.bottom + pad)
      if (right - x < 4 || bottom - y < 4) { showToast('Nothing on screen to snip', 'Scroll the passage into view first.'); return }
      // Hide the cursor tint so it isn't in the picture, then capture.
      readerApiRef.current?.cursorTint(false)
      await new Promise((resolve) => setTimeout(resolve, 120))
      const res = await window.electronAPI.captureRegion({ x, y, width: right - x, height: bottom - y }, rootDir)
      readerApiRef.current?.cursorTint(true)
      if (!res.ok || !res.path) { showToast('Snip failed', res.error || ''); return }
      const prefix = `I'm reading ${ctx}. Snapshot of the passage (image): ${res.path} ${cites}\n\n`
      if (onSetChatInput) onSetChatInput(prefix)
      showToast('Snip copied', 'Image on the clipboard, and its path is in the terminal.', 3500)
    }
  }, [file, readerCursor, findBlockForQuote, onSetChatInput, onAskAgent, createReaderHighlight, rootDir])

  useEffect(() => {
    if (!foliateEpub) return
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return
      const active = document.activeElement as HTMLElement | null
      // Only the focused pane (split view has two), and never while typing.
      // Keys pressed inside the book arrive here re-dispatched, with the
      // book's frame as the focused element.
      if (!active || !containerRef.current?.contains(active)) return
      if (active.closest('input, textarea, [contenteditable="true"], .cm-editor')) return
      const api = readerApiRef.current
      if (!api) return
      // A selection toolbar on screen owns H / N / Escape.
      if (document.getElementById('selection-ask-menu')) return
      const k = e.key
      let handled = true
      if (k === 'j' || k === 'J') api.cursorMove(1, e.shiftKey)
      else if (k === 'k' || k === 'K') api.cursorMove(-1, e.shiftKey)
      else if (!readerCursor) handled = false
      else if (k === 'Escape') api.cursorClear()
      else if (k === 'a') void readerReadingAction('ask')
      else if (k === 'e') void readerReadingAction('explain')
      else if (k === 'h') void readerReadingAction('highlight')
      else if (k === 'n') void readerReadingAction('note')
      else if (k === 's') void readerReadingAction('snip')
      else if (k === 'c') void readerReadingAction('copy')
      else handled = false
      if (handled) { e.preventDefault(); e.stopImmediatePropagation() }
    }
    // Capture: with a cursor active, Escape drops the cursor before the
    // view's own Escape handling (search, contents, footnote card) sees it.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [foliateEpub, readerCursor, readerReadingAction])

  // Debounced autosave for plain code/text files. The timer closes over the
  // path and value, so a pending save still writes the right file after a
  // buffer switch.
  const codeSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handleCodeChange = useCallback((value: string) => {
    if (!file) return
    const p = file.path
    if (codeSaveTimer.current) clearTimeout(codeSaveTimer.current)
    codeSaveTimer.current = setTimeout(() => {
      void window.electronAPI.writeTextFile(p, value)
    }, 750)
  }, [file])

  // Click a painted highlight → popover to edit note/colour/tags or delete.
  useEffect(() => {
    const container = containerRef.current
    if (!container || !file) return
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      // pdf.js's own annotation layer ALSO tags elements with
      // data-annotation-id (link sections etc.). Those belong to the PDF —
      // matching them here swallowed every internal-link click.
      if (target.closest('.react-pdf__Page__annotations')) return
      const hit = target.closest('[data-annotation-id]') as HTMLElement | null
      if (!hit) return
      e.stopPropagation()
      const id = hit.getAttribute('data-annotation-id')
      if (!id) return
      const rect = hit.getBoundingClientRect()
      setOpenAnnotation({ id, x: rect.left + rect.width / 2, y: rect.bottom + 6 })
    }
    container.addEventListener('click', onClick)
    return () => container.removeEventListener('click', onClick)
  }, [file, annotations])

  const createRegion = useCallback(async (page: number, bbox: { x: number; y: number; width: number; height: number }) => {
    if (!file) return
    // Anchor to a block on the same page when there is one, so the annotation
    // is still clickable from the notes pane; the bbox is the real anchor.
    const onPage = annotationBlocks.find((b) => b.page === page)
    const res = await window.electronAPI.annotationAdd({
      docPath: file.path,
      blockId: onPage?.blockId || '',
      quote: `Region — page ${page}`,
      tags: ['figure'],
      region: { page, bbox: [bbox.x, bbox.y, bbox.width, bbox.height] },
    })
    if (!res.ok) showToast('Could not save region', res.error || 'unknown error')
  }, [file, annotationBlocks])

  // Cmd+F handler via Electron main process (blocks native find bar)
  useEffect(() => {
    const removeFind = window.electronAPI.onShortcutFind(() => {
      // Let Monaco handle its own find
      if (file?.type === 'markdown' && mdViewMode === 'editor') return
      if (file?.type === 'kmap' && kmapViewMode === 'json') return
      // The reader frame searches the whole book itself (it listens too).
      if (foliateEpub) return
      setFindBarOpen(prev => !prev)
    })
    return removeFind
  }, [file, mdViewMode, kmapViewMode, foliateEpub])

  // Close find bar when switching files
  useEffect(() => { setFindBarOpen(false) }, [file])

  // Load text-based file content.
  //
  // Keyed on the path, not the file object: a re-render that hands down a new
  // object would otherwise reload, and `loading` unmounts the whole pane —
  // taking the editor, and anything typed into it, with it.
  const loadedPathRef = useRef<string | null>(null)
  useEffect(() => {
    if (!file) return
    if (file.type === 'markdown' || file.type === 'html') {
      // Only blank the pane when there is nothing to show yet. Re-reading a
      // file already on screen should not tear the editor down.
      if (loadedPathRef.current !== file.path) setLoading(true)
      window.electronAPI.readTextFile(file.path).then((text) => {
        setContent(text)
        loadedPathRef.current = file.path
        setLoading(false)
      })
    }
    if (file.type === 'code') {
      if (loadedPathRef.current !== file.path) setLoading(true)
      setContentError(null)
      window.electronAPI.readTextFile(file.path).then((text) => {
        setContent(text)
        loadedPathRef.current = file.path
        setLoading(false)
      }).catch((err) => {
        setContentError(err?.message || 'This file can’t be opened.')
        loadedPathRef.current = file.path
        setLoading(false)
      })
    }
    if (file.type === 'kmap') {
      window.electronAPI.readTextFile(file.path).then((text) => {
        try {
          setKmapContent(JSON.stringify(JSON.parse(text), null, 2))
        } catch {
          setKmapContent(text)
        }
      })
    }
  }, [file])

  // Annotation sidecar: load for the open document, and reload when it changes
  // on disk (an agent may be writing highlights while you read).
  useEffect(() => {
    if (!file || (file.type !== 'pdf' && file.type !== 'epub')) {
      setAnnotations([])
      setAnnotationHighlights([])
      return
    }
    const docPath = file.path
    let cancelled = false

    const load = async () => {
      const anns = await loadAnnotations(docPath)
      if (cancelled) return
      setAnnotations(anns)

      // PDFs highlight by block bbox — resolve each annotation's blocks.
      if (file.type !== 'pdf' || !rootDir || !anns.length) {
        setAnnotationHighlights([])
        return
      }
      try {
        const hash = await window.electronAPI.getFileHash(docPath)
        if (!hash || cancelled) return
        const raw = await window.electronAPI.readTextFile(
          `${rootDir}/.proread/indexes/${hash}/blocks.json`
        )
        const blocks: IndexBlock[] = JSON.parse(raw)
        const out: typeof annotationHighlights = []
        for (let annIdx = 0; annIdx < anns.length; annIdx++) {
          const a = anns[annIdx]
          // Hand-written entries have no id; give them a unique synthetic one
          // (no '-' so PDFViewer's id.split('-')[0] recovers it) so highlight
          // keys don't collide when two of them land on the same block.
          const hid = a.id || `handwritten${annIdx}`
          // Region annotations carry their own page + bbox, so they need no
          // index lookup — and survive re-indexing unchanged.
          if (a.region) {
            const [x, y, width, height] = a.region.bbox
            out.push({ id: a.id, page: a.region.page, bbox: { x, y, width, height }, color: colorFor(a.color) })
            continue
          }
          for (const b of blocksForAnnotation(a, blocks)) {
            if (!b.bbox || b.page === undefined) continue
            const [x, y, width, height] = b.bbox
            out.push({
              id: `${hid}-${b.blockId}`,
              page: b.page,
              bbox: { x, y, width, height },
              color: colorFor(a.color),
              // Each block tight-matches only ITS slice of the quote — a
              // multi-block/multi-page quote never appears whole in any one
              // page's text layer, so passing the full quote would fail the
              // match and every block would fall back to its full bbox.
              quote: quoteOverlapForBlock(a.quote, b.text || '') ?? undefined,
            })
          }
        }
        if (!cancelled) setAnnotationHighlights(out)
      } catch {
        if (!cancelled) setAnnotationHighlights([])
      }
    }

    load()
    const sidecarName = sidecarPathFor(docPath).split('/').pop()
    const cleanup = window.electronAPI.onFsChanged((change) => {
      if (touchesBasename(change, sidecarName)) load()
    })
    return () => { cancelled = true; cleanup() }
  }, [file, rootDir])

  // Reload kmap JSON content when the file changes on disk (agents edit via
  // the proread-kmap CLI)
  useEffect(() => {
    if (!file || file.type !== 'kmap') return
    const reload = () => {
      window.electronAPI.readTextFile(file.path).then((text) => {
        try {
          setKmapContent(JSON.stringify(JSON.parse(text), null, 2))
        } catch {
          setKmapContent(text)
        }
      })
    }
    const base = file.path.split('/').pop()
    return window.electronAPI.onFsChanged((change) => {
      if (touchesBasename(change, base)) reload()
    })
  }, [file])

  /**
   * The selection toolbar (Ask, Quick Explain, Highlight, Note), shown at a
   * selection's rect. Shared by selections in the app document and selections
   * reported by the EPUB reader frame, which differ only in where the rect
   * comes from, how a highlight is saved, and how the selection is cleared.
   */
  const openSelectionMenu = useCallback((
    text: string,
    rect: { left: number; top: number; bottom: number; width: number },
    opts: { highlight?: (withNote: boolean, anchor?: { x: number; y: number }) => void; clear: () => void; cite?: string }
  ) => {
    if (!file) return
    const existing = document.getElementById('selection-ask-menu')
    if (existing) existing.remove()

    const menu = document.createElement('div')
    menu.id = 'selection-ask-menu'
    // Keep the toolbar on-screen: a selection near the top of the viewport
    // would otherwise put it above the window, out of reach.
    const menuLeft = Math.min(Math.max(rect.left + rect.width / 2, 130), window.innerWidth - 130)
    const menuTop = rect.top - 44 < 8 ? Math.min(rect.bottom + 8, window.innerHeight - 44) : rect.top - 44
    menu.style.cssText = `
      position: fixed;
      left: ${menuLeft}px;
      top: ${menuTop}px;
      transform: translateX(-50%);
      z-index: 9999;
      display: flex;
      gap: 4px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 4px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.2);
    `

    const makeBtn = (label: string, shortcut: string, onClick: () => void) => {
      const btn = document.createElement('button')
      btn.innerHTML = `<span>${label}</span><kbd style="margin-left:6px;padding:1px 4px;border-radius:3px;background:var(--muted);font-size:9px;opacity:0.7">${shortcut}</kbd>`
      btn.style.cssText = `
        display: flex;
        align-items: center;
        padding: 4px 10px;
        font-size: 12px;
        border-radius: 6px;
        border: none;
        background: transparent;
        color: var(--foreground);
        cursor: pointer;
        white-space: nowrap;
      `
      btn.onmouseenter = () => { btn.style.background = 'var(--muted)' }
      btn.onmouseleave = () => { btn.style.background = 'transparent' }
      btn.onclick = () => {
        onClick()
        menu.remove()
        opts.clear()
      }
      return btn
    }

    const pagePart = (file.type === 'pdf' && currentPage && currentPage > 0) ? `, page ${currentPage}` : ''
    // A citation the agent can resolve with the library tools, when the
    // passage's index block is known; otherwise the quote alone is the anchor.
    const context = `"${file.name}"${pagePart}${opts.cite ? ` ${opts.cite}` : ''}`

    menu.appendChild(makeBtn('Ask', '⌘⇧1', () => {
      const prefix = `I'm reading ${context}. Here's a selected passage:\n\n"${text}"\n\n`
      if (onSetChatInput) {
        onSetChatInput(prefix)
      } else {
        onAskAgent(prefix + 'Please explain this passage and provide any relevant context.')
      }
    }))

    menu.appendChild(makeBtn('Quick Explain', '⌘⇧2', () => {
      const prompt = `I'm reading ${context}. Briefly explain this passage:\n\n"${text}"`
      onAskAgent(prompt)
    }))

    // Single-key accelerators while the toolbar is up (the badge is the
    // signifier). ⌘⇧3/⌘⇧4 would be the obvious pick but macOS owns them
    // (screenshots), so the toolbar acts as a tiny keyboard menu instead.
    const keyActions: Record<string, () => void> = {}
    if (opts.highlight) {
      const anchor = { x: rect.left + rect.width / 2, y: rect.bottom + 8 }
      const highlight = opts.highlight
      const hl = makeBtn('Highlight', 'H', () => { highlight(false) })
      const nt = makeBtn('Note', 'N', () => { highlight(true, anchor) })
      menu.appendChild(hl)
      menu.appendChild(nt)
      keyActions.h = () => hl.click()
      keyActions.n = () => nt.click()
    }

    // Without this, mousedown on a toolbar button moves focus out of the
    // content and Chromium collapses the range before onclick runs.
    menu.addEventListener('mousedown', (e) => e.preventDefault())

    document.body.appendChild(menu)

    const onMenuKey = (e: KeyboardEvent) => {
      if (!menu.isConnected) { document.removeEventListener('keydown', onMenuKey, true); return }
      if (e.metaKey || e.ctrlKey || e.altKey) return
      const act = e.key === 'Escape' ? () => { menu.remove(); opts.clear() } : keyActions[e.key.toLowerCase()]
      if (!act) return
      // Capture phase + stop: the reading-mode keys (h, n…) must not also fire.
      e.preventDefault()
      e.stopImmediatePropagation()
      act()
      document.removeEventListener('keydown', onMenuKey, true)
    }
    document.addEventListener('keydown', onMenuKey, true)
    const cleanup = (e: MouseEvent) => {
      if (!menu.contains(e.target as Node)) {
        menu.remove()
        document.removeEventListener('mousedown', cleanup)
        document.removeEventListener('keydown', onMenuKey, true)
      }
    }
    setTimeout(() => document.addEventListener('mousedown', cleanup), 0)
  }, [file, onAskAgent, onSetChatInput, currentPage])

  // A clicked citation, as the reader view understands it: the cited block's
  // text is the passage to find; its chapter and id only narrow the search.
  const readerCitation = useMemo(() => {
    const t = epubCitationTarget
    if (!t?.hash) return undefined
    const locator = citationLocator({ hash: t.hash, blockId: t.blockId, text: t.text, href: t.href })
    return locator ? { locator, requestId: t.requestId } : undefined
  }, [epubCitationTarget])

  // Selection reported by the EPUB reader frame → the same toolbar.
  const handleReaderSelection = useCallback((sel: { locator: Locator; rect: { left: number; top: number; bottom: number; width: number }; clear: () => void } | null) => {
    if (!sel) { document.getElementById('selection-ask-menu')?.remove(); return }
    const text = sel.locator.quote.exact.trim()
    if (text.length < 5) return
    const block = findBlockForQuote(text)
    openSelectionMenu(text, sel.rect, {
      highlight: (withNote, anchor) => { void createReaderHighlight(sel.locator, withNote, anchor) },
      clear: sel.clear,
      cite: block && sel.locator.docHash ? formatCite(sel.locator.docHash, block.blockId) : undefined,
    })
  }, [openSelectionMenu, createReaderHighlight, findBlockForQuote])

  const hrefForBlock = useCallback((blockId: string): string | undefined => {
    const block = annotationBlocks.find((b) => b.blockId === blockId || b.divId === blockId)
    return block?.chunkFile ? chunkHrefs.get(block.chunkFile) : undefined
  }, [annotationBlocks, chunkHrefs])

  useEffect(() => {
    if (!file || !rootDir || !foliateEpub) { setChunkHrefs(new Map()); return }
    let cancelled = false
    ;(async () => {
      try {
        const hash = await window.electronAPI.getFileHash(file.path)
        const meta = hash ? await window.electronAPI.epubMetadata(rootDir, hash) : null
        const map = new Map<string, string>()
        for (const c of meta?.chunks ?? []) if (c?.filename && c?.original_source) map.set(c.filename, c.original_source)
        if (!cancelled) setChunkHrefs(map)
      } catch {
        if (!cancelled) setChunkHrefs(new Map())
      }
    })()
    return () => { cancelled = true }
    // annotationBlocks: re-read once the book has (re)indexed.
  }, [file, rootDir, foliateEpub, annotationBlocks.length])

  // Selection in the app document → toolbar (PDF, markdown, HTML, classic EPUB)
  useEffect(() => {
    const handleMouseUp = () => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || !file) return
      const text = selection.toString().trim()
      if (text.length < 5) return
      const rect = selection.getRangeAt(0).getBoundingClientRect()
      openSelectionMenu(text, rect, {
        highlight: file.type === 'pdf' || file.type === 'epub' ? (withNote, anchor) => { void createHighlight(text, withNote, anchor) } : undefined,
        clear: () => selection.removeAllRanges(),
      })
    }

    const container = containerRef.current
    if (container) {
      container.addEventListener('mouseup', handleMouseUp)
      return () => container.removeEventListener('mouseup', handleMouseUp)
    }
  }, [file, openSelectionMenu, createHighlight])

  if (!file) {
    return (
      <div className="h-full flex items-center justify-center">
        <p className="text-muted-foreground text-sm">
          Select a file from the sidebar to start reading
        </p>
      </div>
    )
  }

  // The second clause closes a one-render race: on a path switch there is a
  // paint where `file.path` is the new file but `content` still holds the old
  // one's text. Rendering an editor from that stale pair let a flush write
  // the OLD file's buffer into the NEW file's path (seen with daily notes:
  // today's note inheriting yesterday's contents).
  if (loading || (file && (file.type === 'markdown' || file.type === 'html' || file.type === 'code') && loadedPathRef.current !== file.path)) {
    return (
      <div className="h-full flex items-center justify-center">
        <p className="text-muted-foreground text-sm">Loading...</p>
      </div>
    )
  }

  return (
    <div ref={containerRef} className="h-full relative" tabIndex={0} style={{ outline: 'none' }}>
      {findBarOpen && <FindBar onClose={() => setFindBarOpen(false)} scopeRef={containerRef} />}
      {readingSupported && (
        <ReadingHintBar
          active={!!readCursor}
          count={readRange.length}
          onStart={() => { moveReadCursor(0, false); containerRef.current?.focus() }}
          onAction={(a) => void readingAction(a)}
          onExit={() => setReadCursor(null)}
        />
      )}
      {foliateEpub && (
        <ReadingHintBar
          active={!!readerCursor}
          count={readerCursor?.blocks.length ?? 0}
          onStart={() => { readerApiRef.current?.cursorMove(0, false); containerRef.current?.focus() }}
          onAction={(a) => void readerReadingAction(a)}
          onExit={() => readerApiRef.current?.cursorClear()}
        />
      )}
      {file.type === 'pdf' && (
        <PDFViewer
          key={`${file.path}#${file.initialPage ?? ''}`}
          filePath={file.path}
          initialPage={file.initialPage}
          onOpenPageInNewTab={onOpenPageInNewTab ? (page) => onOpenPageInNewTab(file, page) : undefined}
          fileName={file.name}
          onPageChange={(page, _total) => onPageChange?.(page)}
          onDocumentReady={onDocumentReady}
          highlightBboxes={speechHighlight ? speechHighlight.bboxes : readingPdfHighlight ? readingPdfHighlight.bboxes : highlightBboxes}
          highlightPageNumber={speechHighlight ? speechHighlight.page : readingPdfHighlight ? readingPdfHighlight.page : highlightPageNumber}
          highlightRequestId={speechHighlight ? speechHighlight.requestId : readingPdfHighlight ? readingPdfHighlight.requestId : highlightRequestId}
          highlightVariant={!speechHighlight && readingPdfHighlight ? 'cursor' : 'pulse'}
          annotationHighlights={annotationHighlights}
          onAnnotationClick={(id, x, y) => {
            // Hand-written entries paint under a synthetic id and can't be
            // edited (nothing to write back to), so a click on one is a no-op
            // rather than an armed popover that renders nothing.
            if (annotations.some((a) => a.id && a.id === id)) setOpenAnnotation({ id, x, y: y + 8 })
          }}
          onToggleNotes={onToggleNotes ? () => onToggleNotes(file.path) : undefined}
          onToggleSpeech={speaking ? stopSpeech : startSpeech}
          onRegionSelected={createRegion}
          onClose={onClose}
          onGoBack={onGoBack}
          canGoBack={canGoBack}
          onGoForward={onGoForward}
          canGoForward={canGoForward}
          onJump={onJump ? (fromPage) => onJump(file, fromPage) : undefined}
        />
      )}
      {file.type === 'markdown' && (
        <MarkdownViewer
          key={file.path}
          content={content}
          filePath={file.path}
          vimEnabled={vimEnabled}
          viewMode={mdViewMode}
          onCitationClick={onCitationClick}
          onFileReferenceClick={handleFileReferenceClick}
        />
      )}
      {/* Local .html files render as live sandboxed artifacts (own CSS/JS,
          clicks persist to a proread-state block, live reload). Saved web
          articles take the sanitized web-article path, not this one. */}
      {file.type === 'html' && (
        <ArtifactViewer
          key={file.path}
          filePath={file.path}
          rootDir={rootDir}
          onOpenFile={(p, page) => {
            const name = p.split('/').pop() || p
            // New tab either way, so the artifact (e.g. a syllabus) stays open.
            if (page && /\.pdf$/i.test(p) && onOpenPageInNewTab) onOpenPageInNewTab({ path: p, name, type: 'pdf' }, page)
            else onFileSelect?.(p, name, { newTab: true })
          }}
        />
      )}
      {file.type === 'kmap' && kmapViewMode === 'json' ? (
        <CodeEditor value={kmapContent} language="json" readOnly />
      ) : file.type === 'kmap' ? (
        <KmapViewer filePath={file.path} onAskAgent={onAskAgent} onFileSelect={onFileSelect} onCitationClick={onCitationClick} />
      ) : null}
      {/* Generic code/text files are editable with the same debounced
          autosave markdown uses — settings.json in particular relies on it. */}
      {file.type === 'code' && (
        contentError ? (
          <div className="h-full flex items-center justify-center">
            <div className="text-sm text-center max-w-sm" style={{ color: 'var(--muted-foreground)' }}>
              <div className="mb-1" style={{ color: 'var(--foreground)' }}>Can’t open {file.name}</div>
              <div>{contentError}</div>
            </div>
          </div>
        ) : (
          <CodeEditor key={file.path} value={content} filePath={file.path} language="auto" vimEnabled={vimEnabled} onChange={handleCodeChange} />
        )
      )}
      {file.type === 'epub' && rootDir && foliateEpub && (
        <FoliateEpubView
          key={file.path}
          filePath={file.path}
          fileName={file.name}
          rootDir={rootDir}
          onClose={onClose}
          onToggleNotes={onToggleNotes ? () => onToggleNotes(file.path) : undefined}
          onGoBack={onGoBack}
          canGoBack={canGoBack}
          onJump={(fromLocator) => onJump?.(file, undefined, fromLocator)}
          navSeq={file.navSeq}
          citation={readerCitation}
          apiRef={readerApiRef}
          onCursor={setReaderCursor}
          onToggleSpeech={speaking ? stopSpeech : startReaderSpeech}
          annotations={annotations}
          hrefForBlock={hrefForBlock}
          onSelection={handleReaderSelection}
          onAnnotationClick={(id, x, y) => {
            if (annotations.some((a) => a.id && a.id === id)) setOpenAnnotation({ id, x, y: y + 8 })
          }}
        />
      )}
      {file.type === 'epub' && rootDir && !foliateEpub && (
        <EpubViewer
          key={file.path}
          filePath={file.path}
          fileName={file.name}
          rootDir={rootDir}
          onClose={onClose}
          sendAgentMessage={onAskAgent}
          citationTarget={speechEpubTarget || readingEpubTarget || epubCitationTarget}
          annotations={annotations}
          onToggleNotes={onToggleNotes ? () => onToggleNotes(file.path) : undefined}
          onToggleSpeech={speaking ? stopSpeech : startSpeech}
          onChapterChange={handleChapterChange}
          onGoBack={onGoBack}
          canGoBack={canGoBack}
        />
      )}
      {file.type === 'web-article' && rootDir && file.weblinkData && (
        <EpubViewer
          key={file.path}
          filePath={file.path}
          fileName={file.name}
          rootDir={rootDir}
          onClose={onClose}
          sendAgentMessage={onAskAgent}
          overrideHash={file.weblinkData.indexHash}
          citationTarget={speechEpubTarget || readingEpubTarget || epubCitationTarget}
        />
      )}
      {speaking && (
        <SpeechBar
          rate={speechRate}
          onRateChange={(r) => {
            setSpeechRate(r)
            rateRef.current = r
            window.electronAPI.setSetting('speech.rate', String(r)).catch(() => {})
            // Applies to the passage already playing: nothing is re-synthesised
            // and nothing is re-billed.
            if (audioRef.current) audioRef.current.playbackRate = r
          }}
          paused={speechPaused}
          onTogglePause={toggleSpeechPause}
          onStop={stopSpeech}
          onPrevious={() => skipPassage(-1)}
          onNext={() => skipPassage(1)}
          currentText={speechText}
          spokenWord={spokenWord}
          progress={speechAt}
          voice={unrealVoice}
          onVoiceChange={(v) => {
            setUnrealVoice(v)
            unrealVoiceRef.current = v
            window.electronAPI.setSetting('speech.unrealVoice', v).catch(() => {})
            // A different voice needs new audio, so replay this passage.
            restartingRef.current = true
            try { audioRef.current?.pause() } catch {}
          }}
          hasKey={hasUnrealKey}
          charsUsed={charsUsed}
        />
      )}
      {openAnnotation && (() => {
        const a = annotations.find((x) => x.id === openAnnotation.id)
        // Hand-written entries have no id, so edits couldn't be saved back to
        // them — show nothing rather than a popover that silently discards.
        if (!a || !a.id || !file) return null
        const refresh = () => setOpenAnnotation(null)
        return (
          <div
            ref={annotationPopoverRef}
            className="fixed z-[9999] rounded-lg p-3 w-[300px]"
            style={{
              left: Math.min(Math.max(12, openAnnotation.x - 150), window.innerWidth - 312),
              top: Math.min(openAnnotation.y, window.innerHeight - 260),
              background: 'var(--card)',
              color: 'var(--card-foreground)',
              border: '1px solid var(--border)',
              boxShadow: '0 8px 30px rgba(0,0,0,0.35)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-[11px] mb-2 line-clamp-3" style={{ color: 'var(--muted-foreground)' }}>
              “{a.quote.slice(0, 160)}”
            </div>
            <div className="flex items-center gap-1.5 mb-2">
              {ANNOTATION_COLOR_NAMES.map((c) => (
                <button
                  key={c}
                  data-testid={`annotation-color-${c}`}
                  onClick={async () => {
                    await window.electronAPI.annotationUpdate(file.path, a.id, { color: c })
                    refresh()
                  }}
                  title={c}
                  style={{
                    width: 18, height: 18, borderRadius: 9, cursor: 'pointer',
                    background: colorFor(c),
                    border: a.color === c ? '2px solid var(--foreground)' : '1px solid var(--border)',
                  }}
                />
              ))}
            </div>
            <textarea
              data-testid="annotation-note"
              autoFocus={!!openAnnotation.focusNote}
              defaultValue={a.note}
              placeholder="Note…"
              className="w-full text-xs rounded p-1.5 mb-2 outline-none"
              style={{ background: 'var(--background)', border: '1px solid var(--border)', color: 'var(--foreground)', minHeight: 54, resize: 'vertical' }}
              onBlur={async (e) => {
                const note = e.target.value
                if (note !== a.note) {
                  // Reflect the edit now; the sidecar reload (file watcher)
                  // follows, and reopening before it must not show the old note.
                  setAnnotations((prev) => prev.map((x) => (x.id === a.id ? { ...x, note } : x)))
                  await window.electronAPI.annotationUpdate(file.path, a.id, { note })
                }
              }}
            />
            <input
              data-testid="annotation-tags"
              defaultValue={a.tags.join(', ')}
              placeholder="tags, comma separated"
              className="w-full text-xs rounded p-1.5 mb-2 outline-none"
              style={{ background: 'var(--background)', border: '1px solid var(--border)', color: 'var(--foreground)' }}
              onBlur={async (e) => {
                const tags = e.target.value.split(',').map((t) => t.trim().replace(/^#/, '')).filter(Boolean)
                if (tags.join(',') !== a.tags.join(',')) {
                  setAnnotations((prev) => prev.map((x) => (x.id === a.id ? { ...x, tags } : x)))
                  await window.electronAPI.annotationUpdate(file.path, a.id, { tags })
                }
              }}
            />
            <div className="flex items-center justify-between">
              <button
                data-testid="annotation-delete"
                onClick={async () => {
                  await window.electronAPI.annotationDelete(file.path, a.id)
                  refresh()
                }}
                className="text-[11px]"
                style={{ background: 'transparent', border: 'none', color: 'var(--destructive)', cursor: 'pointer', padding: 0 }}
              >
                Delete
              </button>
              <button
                onClick={refresh}
                className="text-[11px]"
                style={{ background: 'transparent', border: 'none', color: 'var(--muted-foreground)', cursor: 'pointer', padding: 0 }}
              >
                Done
              </button>
            </div>
          </div>
        )
      })()}
      {file.type === 'browser' && (
        <BrowserViewer initialUrl={file.weblinkData?.url || 'https://www.google.com'} onClose={onClose} />
      )}
      {file.type === 'youtube' && rootDir && file.weblinkData && (
        <YouTubeLayout videoId={file.weblinkData.videoId!} file={file} rootDir={rootDir} onClose={onClose} onAskAgent={onAskAgent} citationTarget={epubCitationTarget} />
      )}
    </div>
  )
}
