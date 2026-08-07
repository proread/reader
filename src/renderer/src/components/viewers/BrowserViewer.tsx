import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, RotateCw, X, Globe } from 'lucide-react'

// Renders the browser chrome (URL bar + nav buttons) and an empty content
// area. The actual page is a WebContentsView in the main process, positioned
// over the content area via browser:setBounds.

interface BrowserViewerProps {
  initialUrl: string
  onClose?: () => void
}

export function BrowserViewer({ initialUrl, onClose }: BrowserViewerProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const [urlInput, setUrlInput] = useState(initialUrl)
  const [navState, setNavState] = useState({ url: initialUrl, title: '', canGoBack: false, canGoForward: false, loading: false })
  const urlEditingRef = useRef(false)

  const reportBounds = useCallback(() => {
    const el = contentRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    // getBoundingClientRect is in CSS px; WebContentsView bounds are in DIP.
    // They differ when the app UI is page-zoomed (⌘+/⌘-) — without this the
    // view drifts toward the top-left and bleeds over the sidebar.
    const zoom = window.outerWidth > 0 && window.innerWidth > 0 ? window.outerWidth / window.innerWidth : 1
    window.electronAPI.browserSetBounds({
      x: rect.x * zoom,
      y: rect.y * zoom,
      width: rect.width * zoom,
      height: rect.height * zoom,
    })
  }, [])

  useEffect(() => {
    window.electronAPI.browserOpen(initialUrl)
    // Bounds are only correct after layout settles
    requestAnimationFrame(reportBounds)
    return () => {
      window.electronAPI.browserHide()
    }
  }, [initialUrl, reportBounds])

  useEffect(() => {
    const el = contentRef.current
    if (!el) return
    const observer = new ResizeObserver(reportBounds)
    observer.observe(el)
    window.addEventListener('resize', reportBounds)
    // ResizeObserver misses position-only shifts (and zoom changes) — a slow
    // poll self-heals any drift.
    const interval = setInterval(reportBounds, 1000)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', reportBounds)
      clearInterval(interval)
    }
  }, [reportBounds])

  useEffect(() => {
    return window.electronAPI.onBrowserNavState((data) => {
      setNavState(data)
      if (!urlEditingRef.current && data.url) setUrlInput(data.url)
    })
  }, [])

  const navigate = () => {
    urlEditingRef.current = false
    if (urlInput.trim()) window.electronAPI.browserOpen(urlInput.trim())
  }

  return (
    <div className="flex flex-col h-full">
      <div
        className="flex items-center gap-1 px-2 py-1.5 flex-shrink-0"
        style={{ borderColor: 'var(--border)', background: 'var(--card)' }}
      >
        <button
          className="no-drag p-1 rounded hover:bg-accent disabled:opacity-30"
          disabled={!navState.canGoBack}
          onClick={() => window.electronAPI.browserBack()}
          title="Back"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <button
          className="no-drag p-1 rounded hover:bg-accent disabled:opacity-30"
          disabled={!navState.canGoForward}
          onClick={() => window.electronAPI.browserForward()}
          title="Forward"
        >
          <ArrowRight className="h-3.5 w-3.5" />
        </button>
        <button
          className="no-drag p-1 rounded hover:bg-accent"
          onClick={() => window.electronAPI.browserReload()}
          title="Reload"
        >
          <RotateCw className={`h-3.5 w-3.5 ${navState.loading ? 'animate-spin' : ''}`} />
        </button>
        <div
          className="no-drag flex items-center gap-1.5 flex-1 mx-1 px-2 py-1 rounded-md border"
          style={{ borderColor: 'var(--border)', background: 'var(--background)' }}
        >
          <Globe className="h-3 w-3 flex-shrink-0 text-muted-foreground" />
          <input
            className="flex-1 bg-transparent text-xs outline-none text-foreground"
            value={urlInput}
            onFocus={(e) => {
              urlEditingRef.current = true
              e.target.select()
            }}
            onBlur={() => {
              urlEditingRef.current = false
              setUrlInput(navState.url || urlInput)
            }}
            onChange={(e) => setUrlInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                navigate()
                ;(e.target as HTMLInputElement).blur()
              }
              if (e.key === 'Escape') (e.target as HTMLInputElement).blur()
            }}
            spellCheck={false}
          />
        </div>
        {onClose && (
          <button className="no-drag p-1 rounded hover:bg-accent" onClick={onClose} title="Close browser">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      <div ref={contentRef} className="flex-1 min-h-0" style={{ background: 'var(--background)' }} />
    </div>
  )
}

export default BrowserViewer
