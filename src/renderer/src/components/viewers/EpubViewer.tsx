import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import DOMPurify from 'dompurify'
import { paintQuote } from '../../lib/annotations'
import { savePosition, loadPosition } from '../../lib/scroll-memory'

interface EpubChunk {
  number: number
  title: string
  filename: string
  original_source?: string
}

interface EpubMetadata {
  title: string
  author: string
  documentType: string
  totalChunks: number
  chunks: EpubChunk[]
  fileHash: string
}

type ZoomLevel = 'original' | 'brief'

interface EpubViewerProps {
  filePath: string
  fileName: string
  rootDir: string
  onClose?: () => void
  sendAgentMessage?: (prompt: string) => void
  overrideHash?: string
  openInBrowserUrl?: string
  citationTarget?: { chunkFile: string; divId?: string; requestId: number }
  /** Sidecar annotations, painted onto the rendered chapter text. */
  annotations?: import('../../lib/annotations').Annotation[]
  /** Open the notes sidecar beside the book. */
  onToggleNotes?: () => void
  onGoBack?: () => void
  canGoBack?: boolean
  onToggleSpeech?: () => void
  /** The chapter file now on screen — chunk div ids repeat across chapters. */
  onChapterChange?: (chunkFile: string) => void
}

export function EpubViewer({ filePath, fileName, rootDir, onClose, sendAgentMessage, overrideHash, openInBrowserUrl, citationTarget , annotations, onToggleNotes, onToggleSpeech, onChapterChange, onGoBack, canGoBack}: EpubViewerProps) {
  const [metadata, setMetadata] = useState<EpubMetadata | null>(null)
  const [currentChunk, setCurrentChunk] = useState(0)

  // Chunk ids like "zoom-original-p-3" restart in every chapter, so anything
  // resolving a visible div back to an index block needs the chapter too.
  useEffect(() => {
    const chunk = metadata?.chunks?.[currentChunk]
    if (chunk?.filename) onChapterChange?.(chunk.filename)
  }, [currentChunk, metadata, onChapterChange])
  const [chunkHtml, setChunkHtml] = useState<string>('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showToc, setShowToc] = useState(false)
  const [fileHash, setFileHash] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)

  // Cloud-only file? Opening it means downloading it first — label the wait.
  const [fromCloud, setFromCloud] = useState(false)
  useEffect(() => {
    let cancelled = false
    setFromCloud(false)
    window.electronAPI.isCloudFile(filePath).then(v => { if (!cancelled) setFromCloud(v) })
    return () => { cancelled = true }
  }, [filePath])
  const [zoomLevel, setZoomLevel] = useState<ZoomLevel>('original')
  const [summarizing, setSummarizing] = useState(false)
  const [showZoomMenu, setShowZoomMenu] = useState(false)
  const [zoomMenuPos, setZoomMenuPos] = useState({ top: 0, right: 0 })
  // Reverse link map: originalId → briefId (built from summary forward links)
  const [reverseMap, setReverseMap] = useState<Record<string, string>>({})

  // React re-applies dangerouslySetInnerHTML whenever this prop object changes
  // identity, so an inline literal rebuilds the whole chapter on every render —
  // wiping <mark>s and, worse, collapsing the reader's text selection. Keeping
  // one object per chunk means the DOM is only rewritten when the HTML really
  // changes.
  //
  // Stored chunks are full documents (indexer inlines the book's original
  // <style>) — this content is injected straight into the live app DOM, not
  // an iframe, so a book stylesheet with a `body { font-family; margin }`
  // rule (extremely common) leaks out and restyles the whole app, not just
  // the reading pane. Parsing and keeping only <body>'s content drops the
  // book's own CSS; the .epub-content/prose classes below already supply
  // the in-app reading typography, so nothing is lost.
  const chunkMarkup = useMemo(() => {
    if (!chunkHtml) return { __html: chunkHtml }
    // EPUBs are untrusted files: sanitize as well as de-styling, so a
    // hostile book can't run script (on* handlers survive innerHTML).
    try {
      const doc = new DOMParser().parseFromString(chunkHtml, 'text/html')
      // Book-relative image srcs ("../images/x.png") would otherwise be
      // fetched against the app's own index.html (a failed file:// request
      // per image) before the effect below swaps in the data URI.
      doc.querySelectorAll('img[src]').forEach((img) => {
        const src = img.getAttribute('src') || ''
        if (src.startsWith('data:') || src.startsWith('http')) return
        img.setAttribute('data-epub-src', src)
        img.removeAttribute('src')
      })
      return { __html: DOMPurify.sanitize(doc.body.innerHTML) }
    } catch {
      return { __html: DOMPurify.sanitize(chunkHtml) }
    }
  }, [chunkHtml])
  const zoomBtnRef = useRef<HTMLButtonElement>(null)
  const zoomMenuRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const citationTargetRef = useRef(citationTarget)
  useEffect(() => { citationTargetRef.current = citationTarget }, [citationTarget])

  // Cleanup polling on unmount
  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current)
    }
  }, [])

  // Position and close zoom menu
  const openZoomMenu = useCallback(() => {
    if (zoomBtnRef.current) {
      const rect = zoomBtnRef.current.getBoundingClientRect()
      setZoomMenuPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right })
    }
    setShowZoomMenu(true)
  }, [])

  useEffect(() => {
    if (!showZoomMenu) return
    const handleClick = (e: MouseEvent) => {
      if (zoomMenuRef.current && !zoomMenuRef.current.contains(e.target as Node) &&
          zoomBtnRef.current && !zoomBtnRef.current.contains(e.target as Node)) {
        setShowZoomMenu(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [showZoomMenu])

  // Listen for indexing completion to auto-retry
  useEffect(() => {
    const removeComplete = window.electronAPI.onIndexComplete(({ filePath: indexed }) => {
      if (indexed === filePath) {
        setRetryKey(k => k + 1)
      }
    })
    return removeComplete
  }, [filePath])

  // Check if chapter content is effectively empty (cover pages, image-only chapters)
  const isChapterEmpty = useCallback((html: string): boolean => {
    const textOnly = html.replace(/<[^>]*>/g, '').trim()
    if (textOnly.length < 20) return true
    // Image-only chapters (e.g. cover): has <img> but very little text
    const hasImage = /<img\s/i.test(html)
    if (hasImage && textOnly.length < 100) return true
    return false
  }, [])

  // Load metadata from index
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setZoomLevel('original')

    ;(async () => {
      try {
        const hash = overrideHash || await window.electronAPI.getFileHash(filePath)
        if (cancelled) return

        if (!hash) {
          setError('Could not read file.')
          setLoading(false)
          return
        }

        const meta = await window.electronAPI.epubMetadata(rootDir, hash)
        if (cancelled) return

        if (!meta) {
          setError('Not indexed yet. Indexing may be in progress...')
          setLoading(false)
          return
        }

        setMetadata(meta)
        setFileHash(hash)

        // If a citation target is pending, let the citation effect drive the initial chapter.
        if (citationTargetRef.current?.chunkFile) {
          return
        }

        // If we have a remembered chunk index for this file, restore it.
        const saved = loadPosition(filePath)
        if (saved?.chunkIndex !== undefined && meta.chunks && saved.chunkIndex < meta.chunks.length) {
          const chunk = meta.chunks[saved.chunkIndex]
          const html = await window.electronAPI.epubChunk(rootDir, hash, chunk.filename)
          if (cancelled) return
          setCurrentChunk(saved.chunkIndex)
          setChunkHtml(html || '<p>Failed to load chapter content.</p>')
          if (saved.scrollTop) {
            setTimeout(() => { contentRef.current?.scrollTo(0, saved.scrollTop!) }, 80)
          }
          return
        }

        // Load first chapter, skip empty/cover ones
        if (meta.chunks && meta.chunks.length > 0) {
          let found = false
          for (let i = 0; i < Math.min(meta.chunks.length, 5); i++) {
            const chunk = meta.chunks[i]
            // Skip by title (cover, title page, etc.)
            const titleLower = (chunk.title || '').toLowerCase()
            if (/^(cover|title\s*page|front\s*cover)$/i.test(titleLower.trim())) continue

            const html = await window.electronAPI.epubChunk(rootDir, hash, chunk.filename)
            if (cancelled) return
            if (html && !isChapterEmpty(html)) {
              setCurrentChunk(i)
              setChunkHtml(html)
              found = true
              break
            }
          }
          if (!found) {
            // Fall back to first chapter
            const html = await window.electronAPI.epubChunk(rootDir, hash, meta.chunks[0].filename)
            if (cancelled) return
            setCurrentChunk(0)
            setChunkHtml(html || '<p>Failed to load chapter content.</p>')
          }
        }
      } catch (err: any) {
        if (!cancelled) setError(err.message || 'Failed to load EPUB')
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()

    return () => { cancelled = true }
  }, [filePath, rootDir, retryKey, isChapterEmpty, overrideHash])

  // Build reverse link map from summary HTML (originalId → briefId)
  const buildReverseMap = useCallback((summaryHtml: string): Record<string, string> => {
    const map: Record<string, string> = {}
    const parser = new DOMParser()
    const doc = parser.parseFromString(summaryHtml, 'text/html')
    const chunks = doc.querySelectorAll('.chunk[id^="zoom-brief-p-"]')
    chunks.forEach((chunk) => {
      const briefId = chunk.id
      const fwdLink = chunk.querySelector('a.zoom-forward-link')
      if (fwdLink) {
        const href = fwdLink.getAttribute('href') || ''
        const originalId = href.replace('#', '')
        if (originalId) {
          map[originalId] = briefId
        }
      }
    })
    return map
  }, [])

  // Load a specific chapter (resets to original view). Optionally scroll-and-highlight anchor.
  const loadChapter = useCallback(async (chunkIndex: number, anchorId?: string) => {
    if (!metadata || !fileHash) return
    const chunk = metadata.chunks[chunkIndex]
    if (!chunk) return

    // Stop any active polling
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current)
      pollTimerRef.current = null
    }

    setCurrentChunk(chunkIndex)
    savePosition(filePath, { chunkIndex, scrollTop: 0 })
    setShowToc(false)
    setLoading(true)
    setZoomLevel('original')
    setSummarizing(false)

    // Load content and check for existing summary (for reverse links) in parallel
    const [html, summaryHtml] = await Promise.all([
      window.electronAPI.epubChunk(rootDir, fileHash, chunk.filename),
      window.electronAPI.epubSummaryRead(rootDir, fileHash, 'brief', chunk.filename),
    ])
    if (summaryHtml) setReverseMap(buildReverseMap(summaryHtml))
    else setReverseMap({})
    setChunkHtml(html || '<p>Failed to load chapter content.</p>')
    setLoading(false)

    if (anchorId) {
      setTimeout(() => {
        try {
          const el = contentRef.current?.querySelector(`#${CSS.escape(anchorId)}`)
          if (el) {
            el.scrollIntoView({ block: 'center' })
            el.classList.add('highlight-chunk')
            setTimeout(() => el.classList.remove('highlight-chunk'), 3000)
          }
        } catch {}
      }, 60)
    } else {
      contentRef.current?.scrollTo(0, 0)
    }
  }, [metadata, fileHash, rootDir, buildReverseMap, filePath])

  // Citation target: navigate to chunk + scroll to divId
  useEffect(() => {
    if (!citationTarget || !metadata || !fileHash) return
    const idx = metadata.chunks.findIndex(c => c.filename === citationTarget.chunkFile)
    if (idx === -1) return
    // `!chunkHtml`: on a fresh mount with a pending citation the metadata
    // effect defers loading to this one — and currentChunk's initial state is
    // 0, so a citation INTO chunk 0 would otherwise match `idx ===
    // currentChunk` with no chapter ever loaded (blank viewer).
    if (idx !== currentChunk || !chunkHtml) {
      loadChapter(idx, citationTarget.divId)
    } else if (citationTarget.divId) {
      setTimeout(() => {
        try {
          const el = contentRef.current?.querySelector(`#${CSS.escape(citationTarget.divId!)}`)
          if (el) {
            el.scrollIntoView({ block: 'center' })
            el.classList.add('highlight-chunk')
            setTimeout(() => el.classList.remove('highlight-chunk'), 3000)
          }
        } catch {}
      }, 60)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [citationTarget?.requestId, metadata, fileHash])

  // Poll for summary file to appear (after agent is prompted)
  const startPolling = useCallback((chunkFilename: string) => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current)

    pollTimerRef.current = setInterval(async () => {
      if (!fileHash) return
      const html = await window.electronAPI.epubSummaryRead(rootDir, fileHash, 'brief', chunkFilename)
      if (html) {
        // Summary file appeared — stop polling and display
        if (pollTimerRef.current) {
          clearInterval(pollTimerRef.current)
          pollTimerRef.current = null
        }
        setSummarizing(false)
        setChunkHtml(html)
        contentRef.current?.scrollTo(0, 0)
      }
    }, 2000)
  }, [fileHash, rootDir])

  // Switch to summary view, optionally scrolling to a specific anchor
  const switchToSummary = useCallback(async (anchorId?: string) => {
    if (!metadata || !fileHash || !sendAgentMessage) return
    const chunk = metadata.chunks[currentChunk]
    if (!chunk) return

    setShowZoomMenu(false)
    setZoomLevel('brief')

    // Check if cached summary exists
    const existing = await window.electronAPI.epubSummaryRead(rootDir, fileHash, 'brief', chunk.filename)
    if (existing) {
      setChunkHtml(existing)
      if (anchorId) {
        // Instant jump + highlight after DOM update
        setTimeout(() => {
          const el = contentRef.current?.querySelector(`#${anchorId}`)
          if (el) {
            el.scrollIntoView({ block: 'center' })
            el.classList.add('highlight-chunk')
            setTimeout(() => el.classList.remove('highlight-chunk'), 3000)
          }
        }, 50)
      } else {
        contentRef.current?.scrollTo(0, 0)
      }
      return
    }

    // Get the prompt from main process
    const result = await window.electronAPI.epubSummaryPrompt(rootDir, fileHash, chunk.filename)
    if (!result.ok || !result.prompt) {
      setError(result.error || 'Failed to prepare summary request')
      setZoomLevel('original')
      setTimeout(() => setError(null), 5000)
      return
    }

    // Send prompt to agent and start polling
    setSummarizing(true)
    sendAgentMessage(result.prompt)
    startPolling(chunk.filename)
  }, [metadata, fileHash, currentChunk, rootDir, sendAgentMessage, startPolling])

  // Switch to original view
  const switchToOriginal = useCallback(async (anchorId?: string) => {
    if (!metadata || !fileHash) return
    const chunk = metadata.chunks[currentChunk]
    if (!chunk) return

    setShowZoomMenu(false)
    setZoomLevel('original')
    setLoading(true)

    // Load reverse map and original content in parallel
    const [html, summaryHtml] = await Promise.all([
      window.electronAPI.epubChunk(rootDir, fileHash, chunk.filename),
      window.electronAPI.epubSummaryRead(rootDir, fileHash, 'brief', chunk.filename),
    ])
    if (summaryHtml) setReverseMap(buildReverseMap(summaryHtml))
    setChunkHtml(html || '<p>Failed to load chapter content.</p>')
    setLoading(false)

    if (anchorId) {
      // Instant jump + highlight after DOM update
      setTimeout(() => {
        const el = contentRef.current?.querySelector(`#${anchorId}`)
        if (el) {
          el.scrollIntoView({ block: 'center' })
          el.classList.add('highlight-chunk')
          setTimeout(() => el.classList.remove('highlight-chunk'), 3000)
        }
      }, 50)
    } else {
      contentRef.current?.scrollTo(0, 0)
    }
  }, [metadata, fileHash, currentChunk, rootDir])

  // Regenerate summary (delete cached, re-send to agent)
  const handleRegenerate = useCallback(async () => {
    if (!metadata || !fileHash || !sendAgentMessage) return
    const chunk = metadata.chunks[currentChunk]
    if (!chunk) return

    setShowZoomMenu(false)

    // Delete cached summary
    await window.electronAPI.epubSummaryDelete(rootDir, fileHash, 'brief', chunk.filename)

    // Get fresh prompt and send to agent
    const result = await window.electronAPI.epubSummaryPrompt(rootDir, fileHash, chunk.filename)
    if (!result.ok || !result.prompt) return

    setSummarizing(true)
    sendAgentMessage(result.prompt)
    startPolling(chunk.filename)
  }, [metadata, fileHash, currentChunk, rootDir, sendAgentMessage, startPolling])

  // Handle clicks on zoom links within content
  useEffect(() => {
    if (!contentRef.current) return

    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement

      // Handle YouTube timestamp clicks — open in browser at that time
      const tsEl = target.closest('.yt-ts') as HTMLElement
      if (tsEl && openInBrowserUrl) {
        e.preventDefault()
        const t = tsEl.getAttribute('data-t')
        if (t) window.open(`${openInBrowserUrl}&t=${t}s`, '_blank')
        return
      }

      const link = target.closest('a')
      if (!link) return

      const href = link.getAttribute('href')
      if (!href) return

      // Every link inside a chapter is handled here. Anything left to the
      // browser navigates the whole app away — a book's own contents page or
      // an endnote would try to load "part001.xhtml" out of the asar and take
      // the window down with ERR_FILE_NOT_FOUND.
      e.preventDefault()
      e.stopPropagation()

      if (href.startsWith('#zoom-original-p-')) {
        switchToOriginal(href.slice(1))
        return
      }
      if (href.startsWith('#zoom-brief-p-')) {
        switchToSummary(href.slice(1))
        return
      }

      if (/^(https?:|mailto:)/i.test(href)) {
        window.open(href, '_blank')
        return
      }

      const [rawPath, fragment] = href.split('#')

      // A bare fragment points inside the chapter already on screen.
      if (!rawPath) {
        if (fragment) {
          const el = contentRef.current?.querySelector(`#${CSS.escape(fragment)}`)
          el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
        return
      }

      // Otherwise it names a file in the book's spine; chunks record where
      // they came from, so the target chapter can be found and loaded.
      const wanted = decodeURIComponent(rawPath.split('/').pop() || '').toLowerCase()
      const index = (metadata?.chunks || []).findIndex((c: any) => {
        const source = String(c.original_source || '').split('/').pop() || ''
        return source.toLowerCase() === wanted
      })
      if (index >= 0) {
        loadChapter(index, fragment || undefined)
      } else {
        console.warn('[epub] no chapter for link', href)
      }
    }

    contentRef.current.addEventListener('click', handleClick)
    return () => contentRef.current?.removeEventListener('click', handleClick)
  }, [switchToOriginal, switchToSummary, openInBrowserUrl, metadata, loadChapter])

  // Inject visible zoom buttons into chunk divs after render
  useEffect(() => {
    if (!contentRef.current || loading || !chunkHtml) return

    const inject = () => {
      if (!contentRef.current) return
      // For both views: add hover-visible zoom icon at top-right of each chunk
      const chunkSelector = zoomLevel === 'brief'
        ? '.chunk[id^="zoom-brief-p-"]'
        : '.chunk[id^="zoom-original-p-"]'
      const chunks = contentRef.current.querySelectorAll(chunkSelector)

      if (chunks.length === 0) {
        // DOM may not be ready yet, retry once
        requestAnimationFrame(() => {
          if (!contentRef.current) return
          const retry = contentRef.current.querySelectorAll(chunkSelector)
          retry.forEach(injectBtn)
        })
        return
      }
      chunks.forEach(injectBtn)
    }

    const injectBtn = (chunk: Element) => {
      if (chunk.querySelector('.zoom-nav-btn')) return // already injected
      const el = chunk as HTMLElement
      el.style.position = 'relative'

      // Hide the empty forward link <a> tags
      const fwdLink = el.querySelector('a.zoom-forward-link') as HTMLElement
      if (fwdLink) fwdLink.style.display = 'none'

      // Determine target href and icon
      const isZoomedIn = zoomLevel === 'brief'
      let href: string
      if (isZoomedIn && fwdLink) {
        // Summary → original: use the forward link's href directly
        href = fwdLink.getAttribute('href') || ''
      } else {
        // Original → summary: use reverse map to find correct brief chunk
        const originalId = el.id // e.g. "zoom-original-p-5"
        const briefId = reverseMap[originalId]
        if (briefId) {
          href = '#' + briefId
        } else {
          // Find nearest: the original chunk N maps to the brief chunk whose
          // forward link points to the highest original-p-M where M <= N
          const origNum = parseInt(originalId.replace('zoom-original-p-', ''), 10)
          let bestBrief = ''
          let bestOrigNum = -1
          for (const [oId, bId] of Object.entries(reverseMap)) {
            const oNum = parseInt(oId.replace('zoom-original-p-', ''), 10)
            if (oNum <= origNum && oNum > bestOrigNum) {
              bestOrigNum = oNum
              bestBrief = bId
            }
          }
          href = bestBrief ? '#' + bestBrief : ''
        }
        if (!href) return // no summary available for this chunk
      }

      const btn = document.createElement('a')
      btn.className = 'zoom-nav-btn'
      btn.href = href
      // ZoomIn icon for summary→original, ZoomOut icon for original→summary
      if (isZoomedIn) {
        btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="11" y1="8" x2="11" y2="14"/><line x1="8" y1="11" x2="14" y2="11"/></svg>`
        btn.title = 'View source'
      } else {
        btn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/><line x1="8" y1="11" x2="14" y2="11"/></svg>`
        btn.title = 'View summary'
      }
      btn.style.cssText = `position:absolute;top:50%;right:-28px;transform:translateY(-50%);opacity:0;cursor:pointer;padding:4px;border-radius:9999px;transition:opacity 0.2s;display:flex;align-items:center;justify-content:center;background:var(--muted);color:var(--muted-foreground);z-index:10;`
      el.onmouseenter = () => { btn.style.opacity = '1'; el.style.background = 'color-mix(in srgb, var(--accent) 10%, transparent)' }
      el.onmouseleave = () => { btn.style.opacity = '0'; el.style.background = '' }
      btn.onmouseenter = () => { btn.style.color = 'var(--foreground)'; btn.style.background = 'var(--muted)' }
      btn.onmouseleave = () => { btn.style.color = 'var(--muted-foreground)' }
      el.appendChild(btn)
    }

    // Use setTimeout to ensure DOM is fully painted before querying
    const timer = setTimeout(() => inject(), 100)
    return () => clearTimeout(timer)
  }, [chunkHtml, zoomLevel, loading, reverseMap])

  // Paint sidecar highlights onto the rendered chapter.
  //
  // Self-healing: React re-applies dangerouslySetInnerHTML on this container
  // (and async work like image rewriting mutates it too), which silently
  // discards our <mark> elements. Rather than chase every mutation source, a
  // MutationObserver repaints whenever the marks vanish while annotations
  // still exist. Repainting is idempotent and only fires when the count drops
  // to zero, so it can't feed back on itself.
  useEffect(() => {
    const container = contentRef.current
    if (!container || loading || !chunkHtml) return

    const repaint = () => {
      container.querySelectorAll('mark[data-annotation-id]').forEach((mark) => {
        const parent = mark.parentNode
        if (!parent) return
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark)
        parent.normalize()
      })
      if (!annotations?.length) return

      for (const a of annotations) {
        if (!a.quote) continue
        // The citation names the block, but ids in the rendered chapter are
        // div ids — so scan the chunks and let the quote find its own home.
        const scopes = Array.from(container.querySelectorAll('div.chunk'))
        const searchIn = scopes.length ? scopes : [container as Element]
        for (const scope of searchIn) {
          if (paintQuote(scope, a.quote, { id: a.id, color: a.color })) break
        }
      }
    }

    repaint()

    // The container is rebuilt a few times right after a chapter renders
    // (React re-applying the HTML, async image rewriting). Re-assert the
    // highlights over that settling window so they appear immediately rather
    // than whenever the next mutation happens to fire.
    const timers = [120, 400, 900, 1800, 3000].map((ms) =>
      setTimeout(() => {
        if (!contentRef.current || !annotations?.length) return
        if (contentRef.current.querySelectorAll('mark[data-annotation-id]').length === 0) repaint()
      }, ms)
    )

    // And keep them alive for any later rebuild.
    const observer = new MutationObserver(() => {
      if (!contentRef.current || !annotations?.length) return
      if (contentRef.current.querySelectorAll('mark[data-annotation-id]').length === 0) repaint()
    })
    observer.observe(container, { childList: true, subtree: true })
    return () => {
      timers.forEach(clearTimeout)
      observer.disconnect()
    }
  }, [chunkHtml, loading, annotations, zoomLevel])

  // Rewrite image srcs to data URIs
  useEffect(() => {
    if (!contentRef.current || !fileHash) return

    const imgs = contentRef.current.querySelectorAll('img')
    imgs.forEach(async (img) => {
      const src = img.getAttribute('data-epub-src') || img.getAttribute('src')
      if (src && !src.startsWith('data:') && !src.startsWith('http')) {
        const dataUri = await window.electronAPI.epubImage(rootDir, fileHash, src)
        if (dataUri) {
          img.src = dataUri
        }
      }
    })
  }, [chunkHtml, fileHash, rootDir])

  // Navigate chapters with keyboard
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!metadata) return
      // Arrow keys inside a text field (sidebar search, note editor, palette)
      // move the caret — they must not flip the chapter underneath.
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return
      if (e.key === 'ArrowLeft' && currentChunk > 0) {
        loadChapter(currentChunk - 1)
      } else if (e.key === 'ArrowRight' && currentChunk < metadata.chunks.length - 1) {
        loadChapter(currentChunk + 1)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [metadata, currentChunk, loadChapter])

  if (error) {
    return (
      <div className="h-full flex items-center justify-center">
        <p className="text-muted-foreground text-sm">{error}</p>
      </div>
    )
  }

  const zoomLabel = zoomLevel === 'original' ? 'Source' : 'Summary'

  return (
    <div className="h-full flex flex-col">
      {/* Toolbar */}
      <div className="drag-region h-8 flex items-center justify-between px-4 bg-card shrink-0">
        <div className="no-drag flex items-center gap-2 min-w-0">
          {/* Same place as the PDF viewer's: books opened from a note need a
              way back, and this toolbar replaces the panel header that
              normally carries it. */}
          {canGoBack && onGoBack && (
            <button
              onClick={onGoBack}
              className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors shrink-0"
              title="Go back (previous file)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
          )}
          <button
            onClick={() => setShowToc(t => !t)}
            className="p-1 rounded hover:bg-secondary transition-colors shrink-0"
            title="Table of contents"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>
          <span className="text-sm font-medium truncate">
            {metadata?.chunks[currentChunk]?.title || fileName}
          </span>
        </div>
        <div className="no-drag flex items-center gap-1">
          {/* Zoom level dropdown */}
          {sendAgentMessage && (
            <>
              <button
                ref={zoomBtnRef}
                onClick={() => showZoomMenu ? setShowZoomMenu(false) : openZoomMenu()}
                className="flex items-center gap-1 px-2 py-1 rounded hover:bg-secondary transition-colors text-sm"
              >
                {zoomLabel}
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="6 9 12 15 18 9" />
                </svg>
              </button>
            </>
          )}

          {onToggleSpeech && (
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
          {onToggleNotes && (
            <button
              onClick={onToggleNotes}
              data-testid="notes-toggle"
              className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
              title="Notes & highlights (split view)"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                <polyline points="14 2 14 8 20 8" />
                <line x1="8" y1="13" x2="16" y2="13" />
                <line x1="8" y1="17" x2="13" y2="17" />
              </svg>
            </button>
          )}

          <div className="w-px h-4 bg-border mx-0.5" />

          {/* Chapter navigation */}
          <button
            onClick={() => loadChapter(currentChunk - 1)}
            disabled={currentChunk <= 0}
            className="p-1 rounded hover:bg-secondary disabled:opacity-30 transition-colors"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <span className="text-[11px] text-muted-foreground w-16 text-center">
            {metadata ? `${currentChunk + 1} / ${metadata.totalChunks}` : ''}
          </span>
          <button
            onClick={() => loadChapter(currentChunk + 1)}
            disabled={!metadata || currentChunk >= metadata.chunks.length - 1}
            className="p-1 rounded hover:bg-secondary disabled:opacity-30 transition-colors"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="9 18 15 12 9 6" />
            </svg>
          </button>
          {openInBrowserUrl && (
            <>
              <div className="w-px h-4 bg-border mx-1" />
              <button
                onClick={() => window.open(openInBrowserUrl, '_blank')}
                className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground transition-colors"
                title="Open in browser"
              >
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                  <polyline points="15 3 21 3 21 9" />
                  <line x1="10" y1="14" x2="21" y2="3" />
                </svg>
              </button>
            </>
          )}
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

      {/* Summarizing banner */}
      {summarizing && (
        <div className="px-4 py-2 bg-primary/10 text-primary text-xs text-center shrink-0">
          Agent is generating summary... (check the chat panel)
        </div>
      )}

      <div className="flex-1 flex min-h-0 relative">
        {/* TOC sidebar */}
        {showToc && metadata && (
          <div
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
              {metadata.chunks.map((chunk, i) => (
                <button
                  key={chunk.number}
                  onClick={() => loadChapter(i)}
                  className={`w-full text-left px-2 py-1.5 text-[12px] rounded transition-colors truncate ${
                    i === currentChunk
                      ? 'bg-primary text-primary-foreground'
                      : 'hover:bg-accent text-foreground'
                  }`}
                >
                  {chunk.title}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Content */}
        <div
          ref={contentRef}
          className="flex-1 overflow-auto bg-background"
          tabIndex={0}
          style={{ outline: 'none' }}
          onScroll={(e) => savePosition(filePath, { scrollTop: (e.target as HTMLDivElement).scrollTop })}
        >
          {loading ? (
            <div className="flex items-center justify-center py-12">
              <p className="text-muted-foreground text-sm">
                {fromCloud ? 'Downloading from cloud…' : 'Loading...'}
              </p>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto px-8 pr-12 py-6">
              <div
                className={`epub-content prose prose-sm max-w-none text-foreground
                  [&_h1]:text-2xl [&_h1]:font-bold [&_h1]:mt-6 [&_h1]:mb-3
                  [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:mt-5 [&_h2]:mb-2
                  [&_h3]:text-lg [&_h3]:font-semibold [&_h3]:mt-4 [&_h3]:mb-2
                  [&_p]:mb-3 [&_p]:leading-7
                  [&_blockquote]:border-l-4 [&_blockquote]:border-primary/40 [&_blockquote]:pl-4 [&_blockquote]:my-3 [&_blockquote]:italic
                  [&_ul]:ml-6 [&_ul]:list-disc [&_ul]:mb-3
                  [&_ol]:ml-6 [&_ol]:list-decimal [&_ol]:mb-3
                  [&_li]:mb-1 [&_li]:leading-7
                  [&_a.zoom-forward-link]:hidden
                  [&_a.zoom-reverse-link]:hidden
                  [&_a:not(.zoom-forward-link):not(.zoom-reverse-link)]:text-primary [&_a:not(.zoom-forward-link):not(.zoom-reverse-link)]:underline
                  [&_img]:max-w-full [&_img]:h-auto [&_img]:my-4 [&_img]:rounded
                  [&_table]:w-full [&_table]:border-collapse [&_table]:my-3
                  [&_th]:border [&_th]:border-border [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-semibold [&_th]:bg-muted
                  [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-1.5
                  [&_pre]:bg-muted [&_pre]:p-3 [&_pre]:rounded [&_pre]:overflow-x-auto [&_pre]:my-3
                  [&_code]:bg-muted [&_code]:px-1 [&_code]:py-0.5 [&_code]:rounded [&_code]:text-[13px]
                  [&_.chunk]:mb-2 [&_.chunk]:overflow-visible

                  ${zoomLevel === 'brief' ? '' : ''}
                `}
                dangerouslySetInnerHTML={chunkMarkup}
              />
            </div>
          )}
        </div>
      </div>

      {/* Zoom dropdown (fixed position to escape stacking contexts) */}
      {showZoomMenu && (
        <div
          ref={zoomMenuRef}
          className="w-52 rounded-lg border py-1"
          style={{
            position: 'fixed',
            top: zoomMenuPos.top,
            right: zoomMenuPos.right,
            zIndex: 99999,
            background: 'var(--popover)',
            color: 'var(--popover-foreground)',
            borderColor: 'var(--border)',
            boxShadow: '0 8px 30px rgba(0,0,0,0.3)',
          }}
        >
          <button
            onClick={() => { setShowZoomMenu(false); if (zoomLevel !== 'original') switchToOriginal() }}
            className="w-full text-left px-3 py-2 hover:bg-accent transition-colors flex items-start gap-3"
          >
            <span className="mt-1.5 w-2 h-2 shrink-0">
              {zoomLevel === 'original' && (
                <span className="block w-2 h-2 rounded-full bg-foreground" />
              )}
            </span>
            <div>
              <div className="text-sm font-medium">Source</div>
              <div className="text-xs text-muted-foreground">Full original text</div>
            </div>
          </button>
          <button
            onClick={() => { if (zoomLevel !== 'brief') switchToSummary() ; else setShowZoomMenu(false) }}
            className="w-full text-left px-3 py-2 hover:bg-accent transition-colors flex items-start gap-3"
          >
            <span className="mt-1.5 w-2 h-2 shrink-0">
              {zoomLevel === 'brief' && (
                <span className="block w-2 h-2 rounded-full bg-foreground" />
              )}
            </span>
            <div>
              <div className="text-sm font-medium">Summary</div>
              <div className="text-xs text-muted-foreground">Essential points only</div>
            </div>
          </button>
          {zoomLevel === 'brief' && (
            <>
              <div className="border-t mx-2 my-1" />
              <button
                onClick={handleRegenerate}
                disabled={summarizing}
                className="w-full text-left px-3 py-2 hover:bg-accent transition-colors flex items-center gap-3 text-muted-foreground disabled:opacity-50"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={summarizing ? 'animate-spin' : ''}>
                  <polyline points="23 4 23 10 17 10" />
                  <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                </svg>
                <span className="text-sm">Regenerate</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
