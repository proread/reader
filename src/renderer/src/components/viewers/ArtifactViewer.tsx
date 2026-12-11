import { useEffect, useMemo, useRef, useState } from 'react'
import { touchesBasename } from '../../lib/fs-change'
import { useAppIsDark } from '../../lib/app-theme'
import { Minus, Plus } from 'lucide-react'

/**
 * Local .html files in the library render as live, sandboxed "artifacts":
 * the page's own CSS and scripts run, but inside an iframe with an opaque
 * origin (sandbox="allow-scripts" without allow-same-origin), so it can't
 * reach the app, the preload bridge, or the disk. It is not a browser: no
 * in-pane navigation — http(s) links open in the real browser.
 *
 * Persistence is the one deliberate hole: a page may keep its data in a
 * single marked block,
 *   <script type="application/json" id="proread-state">{…}</script>
 * and call proread.setState(obj). The app then rewrites ONLY that block's
 * contents (main process: validated JSON, atomic write), so clicks land in
 * the file itself — visible to the agent, portable to any browser. The agent
 * edits the same block; the pane live-reloads when the file changes on disk.
 *
 * proread.openFile(path, { page }) — and plain <a href> links to files — open
 * a library file in a new tab (the artifact stays open). "/x" is relative to
 * the library root, "x" to the artifact's folder; anything outside the
 * library is refused.
 */

// Injected at the top of <head>. Runs in the sandboxed frame.
const BRIDGE = `<script>(function(){
  var pending = {}, seq = 0;
  // Pane zoom (the app's − / + control): the frame is cross-origin to the
  // app, so zoom is applied from inside via the bridge.
  function applyZoom(z){ document.documentElement.style.zoom = String(z); }
  applyZoom(__PROREAD_ZOOM__);
  function block(){ return document.getElementById('proread-state'); }
  window.proread = {
    getState: function(){
      var el = block();
      if (!el) return null;
      try { return JSON.parse(el.textContent || 'null'); } catch (e) { return null; }
    },
    openFile: function(p, opts){
      parent.postMessage({ __proread: 'openFile', path: String(p), page: opts && opts.page ? Number(opts.page) : undefined }, '*');
    },
    setState: function(state){
      var id = ++seq;
      var json = JSON.stringify(state);
      var el = block();
      if (el) el.textContent = json;
      return new Promise(function(resolve, reject){
        pending[id] = { resolve: resolve, reject: reject };
        parent.postMessage({ __proread: 'setState', id: id, json: json }, '*');
      });
    }
  };
  window.addEventListener('message', function(e){
    var d = e.data;
    if (d && d.__proread === 'zoom') { applyZoom(d.value); return; }
    if (!d || d.__proread !== 'setStateResult' || !pending[d.id]) return;
    var p = pending[d.id]; delete pending[d.id];
    d.ok ? p.resolve() : p.reject(new Error(d.error || 'save failed'));
  });
  // No in-pane navigation: web links open in the real browser.
  document.addEventListener('click', function(e){
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (href.charAt(0) === '#') return;
    e.preventDefault();
    if (/^https?:/i.test(href)) window.open(href);
    else if (!/^[a-z][a-z0-9+.-]*:/i.test(href)) {
      // Relative (or absolute-path) link to a library file; #page=N honored.
      var m = href.match(/^([^#]*)(?:#page=([0-9]+))?/);
      window.proread.openFile(decodeURIComponent(m[1]), m[2] ? { page: Number(m[2]) } : undefined);
    }
  }, true);
})();</script>`

// The page may load from the web (CDN scripts, fonts, images) but nothing
// from this machine: library files are served on proread-file://, which this
// policy leaves out, so a hostile page can't read your files and send them
// off. No form submissions either. Placed first in the document (right after
// the doctype), before any of the page's own scripts run; a page can only
// add policies that restrict further, never loosen this one.
const CSP = `<meta http-equiv="Content-Security-Policy" content="default-src https: data: blob: 'unsafe-inline' 'unsafe-eval'; form-action 'none'">`

function withBridge(html: string, zoom: number): string {
  const bridge = BRIDGE.replace('__PROREAD_ZOOM__', String(zoom))
  const m = html.match(/<head[^>]*>/i)
  let out = bridge + html
  if (m && m.index !== undefined) {
    const at = m.index + m[0].length
    out = html.slice(0, at) + bridge + html.slice(at)
  }
  const doctype = out.match(/^\s*<!doctype[^>]*>/i)
  return doctype ? doctype[0] + CSP + out.slice(doctype[0].length) : CSP + out
}

// Same range/step as the PDF viewer's zoom.
const MIN_ZOOM = 0.5
const MAX_ZOOM = 3.0
const ZOOM_STEP = 0.1
const zoomKey = (path: string) => `proread-artifact-zoom::${path}`
function loadZoom(path: string): number {
  try {
    const v = Number(localStorage.getItem(zoomKey(path)))
    return v >= MIN_ZOOM && v <= MAX_ZOOM ? v : 1
  } catch { return 1 }
}

/**
 * Resolve a page-supplied path; null if it escapes the library. Inside an
 * artifact the library IS the filesystem: "/books/x.pdf" means the library
 * root (so links survive moving the artifact), "x.pdf" is relative to the
 * artifact's folder, and a full absolute path is accepted only if it's
 * already inside the library.
 */
function resolveLibraryPath(artifactPath: string, target: string, rootDir: string): string | null {
  const root = rootDir.replace(/\/+$/, '')
  const baseDir = artifactPath.slice(0, artifactPath.lastIndexOf('/'))
  const joined = target.startsWith(root + '/')
    ? target
    : target.startsWith('/')
      ? `${root}${target}`
      : `${baseDir}/${target}`
  const parts: string[] = []
  for (const seg of joined.split('/')) {
    if (seg === '' || seg === '.') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  const abs = '/' + parts.join('/')
  return abs.startsWith(root + '/') ? abs : null
}

// Artifacts follow Proread's theme, not the OS appearance (useAppIsDark).
// Chromium makes an iframe's prefers-color-scheme follow the color-scheme of
// the <iframe> element in the embedding page, so pages that style for
// prefers-color-scheme switch with the app (live, on theme change).

export function ArtifactViewer({ filePath, rootDir, onOpenFile }: {
  filePath: string
  rootDir?: string
  /** Open a library file in a new tab (optionally a PDF at a page). */
  onOpenFile?: (path: string, page?: number) => void
}) {
  const [html, setHtml] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const frameRef = useRef<HTMLIFrameElement>(null)
  const dark = useAppIsDark()
  const [zoom, setZoomState] = useState(() => loadZoom(filePath))
  const zoomRef = useRef(zoom)
  const setZoom = (z: number) => {
    const next = Math.round(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z)) * 100) / 100
    zoomRef.current = next
    setZoomState(next)
    try { localStorage.setItem(zoomKey(filePath), String(next)) } catch {}
    frameRef.current?.contentWindow?.postMessage({ __proread: 'zoom', value: next }, '*')
  }
  // Zoom changes go over the bridge, so they must not rebuild srcdoc (that
  // would reload the page and reset its in-memory UI state); a reload for a
  // new file version picks up the current zoom from the ref.
  const srcDoc = useMemo(() => (html === null ? '' : withBridge(html, zoomRef.current)), [html])
  // What our own last save wrote: the fs watcher echoes it back, and
  // reloading on that echo would reset the page's in-memory UI state.
  const lastWrittenRef = useRef<string | null>(null)

  useEffect(() => {
    let cancelled = false
    const load = () =>
      window.electronAPI.readTextFile(filePath).then(
        (text) => {
          if (cancelled) return
          if (text === lastWrittenRef.current) return
          setError(null)
          setHtml(text)
        },
        (err) => { if (!cancelled) setError(err?.message || 'Could not open this file.') }
      )
    lastWrittenRef.current = null
    setHtml(null)
    load()
    const base = filePath.split('/').pop()
    const off = window.electronAPI.onFsChanged((change) => {
      if (touchesBasename(change, base)) load()
    })
    return () => { cancelled = true; off() }
  }, [filePath])

  useEffect(() => {
    const onMessage = async (e: MessageEvent) => {
      if (e.source !== frameRef.current?.contentWindow) return
      const d = e.data
      if (d && d.__proread === 'openFile') {
        if (!rootDir || !onOpenFile || typeof d.path !== 'string') return
        const abs = resolveLibraryPath(filePath, d.path, rootDir)
        if (abs) onOpenFile(abs, typeof d.page === 'number' && d.page > 0 ? d.page : undefined)
        return
      }
      if (!d || d.__proread !== 'setState') return
      const res = await window.electronAPI.artifactSetState(filePath, d.json)
      if (res.ok && res.content !== undefined) lastWrittenRef.current = res.content
      frameRef.current?.contentWindow?.postMessage(
        { __proread: 'setStateResult', id: d.id, ok: res.ok, error: res.error },
        '*'
      )
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [filePath, rootDir, onOpenFile])

  if (error) {
    return <div className="h-full flex items-center justify-center text-sm text-muted-foreground">{error}</div>
  }
  if (html === null) {
    return <div className="h-full flex items-center justify-center text-sm text-muted-foreground">Loading...</div>
  }
  return (
    <div className="relative w-full h-full">
      <iframe
        ref={frameRef}
        title={filePath.split('/').pop()}
        srcDoc={srcDoc}
        sandbox="allow-scripts allow-popups allow-forms"
        className="w-full h-full border-0"
        style={{ colorScheme: dark ? 'dark' : 'light' }}
      />
      <div
        className="absolute top-2 right-4 flex items-center gap-0.5 rounded-md px-1 py-0.5 shadow-sm opacity-60 hover:opacity-100 transition-opacity"
        style={{ background: 'var(--card)', border: '1px solid var(--border)', color: 'var(--card-foreground)' }}
      >
        <button onClick={() => setZoom(zoom - ZOOM_STEP)} className="p-1 rounded hover:bg-secondary transition-colors" title="Zoom out" data-testid="artifact-zoom-out">
          <Minus className="w-3.5 h-3.5" />
        </button>
        <button onClick={() => setZoom(1)} className="text-[11px] text-muted-foreground w-10 text-center hover:text-foreground transition-colors" title="Reset zoom" data-testid="artifact-zoom-level">
          {Math.round(zoom * 100)}%
        </button>
        <button onClick={() => setZoom(zoom + ZOOM_STEP)} className="p-1 rounded hover:bg-secondary transition-colors" title="Zoom in" data-testid="artifact-zoom-in">
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  )
}
