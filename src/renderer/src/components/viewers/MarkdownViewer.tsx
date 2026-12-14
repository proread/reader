import { useState, useCallback, useRef, useEffect } from 'react'
import { touchesBasename } from '../../lib/fs-change'
import { externalDocChange } from '../../lib/md-list-renumber'
import { CodeEditor } from './CodeEditor'
import type { EditorView } from '@codemirror/view'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { oneDark } from 'react-syntax-highlighter/dist/esm/styles/prism'
import React from 'react'
import TextWithReferences from '../TextWithReferences'
import { savePosition, loadPosition, rememberEditorPosition } from '../../lib/scroll-memory'
import { LINK_CITE_TOKEN_SOURCE } from '../../../../shared/cite'
import { headingSlug, resolveMarkdownLink } from '../../lib/md-links'
import { TEXT_MEASURE, type TextWidth } from '../../lib/text-width'
import { showToast } from '../../lib/toast'

// Pandoc's inline-math heuristic, which remark-math lacks: a $...$ span whose
// closing $ is immediately followed by a digit is currency ("worth $100"), not
// math. Escape both delimiters of such spans so remark-math leaves them alone.
// Code fences and inline code are passed through untouched.
function escapeCurrencyDollars(src: string): string {
  return src
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((seg, i) =>
      i % 2
        ? seg
        : seg.replace(
            /\$([^\s$][^$\n]*?)\$(?=\d)/g,
            (_m, mathBody) => `\\$${mathBody}\\$`
          )
    )
    .join('')
}

/** Plain text of rendered children (for heading anchors). */
function textOf(children: React.ReactNode): string {
  if (typeof children === 'string' || typeof children === 'number') return String(children)
  if (Array.isArray(children)) return children.map(textOf).join('')
  if (React.isValidElement(children)) return textOf((children.props as { children?: React.ReactNode }).children)
  return ''
}

interface MarkdownViewerProps {
  content: string
  filePath?: string
  onChange?: (content: string) => void
  vimEnabled?: boolean
  viewMode?: 'editor' | 'preview'
  onCitationClick?: (hash: string, blockId: string) => void
  onFileReferenceClick?: (refId: string) => void
  /** A link to another file (resolved path); newTab for ⌘-click / middle-click. */
  onOpenFile?: (path: string, opts: { newTab: boolean; fragment?: string }) => void
  /** View → Text Width for the preview. */
  textWidth?: TextWidth
  /** The open library — pasted images go to its attachments/ folder, and
   *  "/…" image links resolve from it. */
  rootDir?: string
}

// Image src → URL the preview can load. "/x.png" is library-root-relative
// (how pasted images are linked, so moving a note never breaks them), other
// relative paths resolve from the note's folder, and anything with a scheme
// (https:, data:) passes through. Local files go through the scoped
// proread-file:// server, which only serves the open library.
export function resolveImageSrc(src: string | undefined, filePath?: string, rootDir?: string): string | undefined {
  if (!src) return src
  if (/^[a-z][a-z0-9+.-]*:/i.test(src)) return src
  let rel: string
  try { rel = decodeURI(src) } catch { rel = src }
  let abs: string
  if (rel.startsWith('/')) {
    if (rootDir && !rel.startsWith(rootDir + '/')) abs = rootDir + rel
    else abs = rel
  } else {
    const dir = filePath ? filePath.slice(0, filePath.lastIndexOf('/')) : rootDir
    if (!dir) return src
    abs = dir + '/' + rel
  }
  const parts: string[] = []
  for (const seg of abs.split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return 'proread-file://local/' + parts.map(encodeURIComponent).join('/')
}

function timestamp(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

// Matches the token grammar TextWithReferences renders: [cite:HASH:BLOCK_ID],
// (ref_xxx)/(ext_xxx), and (https://...) citations.
const CITATION_TOKEN_RE = new RegExp(`${LINK_CITE_TOKEN_SOURCE}|\\((?:ref_|ext_)[^)]+\\)|\\(https?:\\/\\/[^)]+\\)`)

export function MarkdownViewer({ content, filePath, onChange, vimEnabled, viewMode = 'editor', onCitationClick, onFileReferenceClick, onOpenFile, textWidth = 'medium', rootDir }: MarkdownViewerProps) {
  const [dirty, setDirty] = useState(false)
  const editorRef = useRef<EditorView | null>(null)
  const currentContent = useRef(content)

  // Reset dirty state when file changes
  useEffect(() => {
    currentContent.current = content
    setDirty(false)
  }, [content])

  // Pasted / dropped images → the library's attachments/ folder, linked from
  // the library root. Screenshots (clipboard "image.png") get a timestamped
  // name; a real file keeps its own.
  const handleImage = useCallback(async (file: File, _how: 'paste' | 'drop'): Promise<string | null> => {
    if (!rootDir) return null
    const ext = ({ 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' } as Record<string, string>)[file.type] || file.type.split('/')[1] || 'png'
    const generic = !file.name || /^image\.\w+$/i.test(file.name)
    const name = generic ? `pasted-${timestamp()}.${ext}` : file.name
    const r = await window.electronAPI.saveAttachment(rootDir, new Uint8Array(await file.arrayBuffer()), name)
    if (!r.ok || !r.relPath) {
      showToast('Could not save image', r.error || 'Unknown error', 5000)
      return null
    }
    return `![](/${r.relPath})`
  }, [rootDir])

  const saveFile = useCallback(async () => {
    if (!filePath) return
    await window.electronAPI.writeTextFile(filePath, currentContent.current)
    lastSavedRef.current = currentContent.current
    setDirty(false)
  }, [filePath])
  const lastSavedRef = useRef(content)

  // Continuous autosave (Obsidian model): debounce after typing stops, flush
  // on file switch/unmount and window blur. ⌘S remains instant.
  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleAutosave = useCallback(() => {
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current)
    autosaveTimerRef.current = setTimeout(() => {
      if (currentContent.current !== lastSavedRef.current) saveFile()
    }, 750)
  }, [saveFile])

  const handleChange = useCallback((value: string) => {
    currentContent.current = value
    setDirty(value !== content)
    onChange?.(value)
    scheduleAutosave()
  }, [content, onChange, scheduleAutosave])

  useEffect(() => {
    lastSavedRef.current = content
    const flush = () => {
      if (currentContent.current !== lastSavedRef.current) saveFile()
    }
    window.addEventListener('blur', flush)
    return () => {
      // File switch or unmount: flush pending edits for THIS file
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current)
      flush()
      window.removeEventListener('blur', flush)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filePath])

  // External changes (agent edits): reload the buffer when it's clean so the
  // editor tracks the file; in-flight local edits win (autosave closes the
  // gap within a second anyway).
  useEffect(() => {
    if (!filePath) return
    const base = filePath.split('/').pop()
    return window.electronAPI.onFsChanged((change) => {
      if (!touchesBasename(change, base)) return
      if (currentContent.current !== lastSavedRef.current) return // local edits win
      window.electronAPI.readTextFile(filePath).then((text) => {
        // Compare against what the editor is actually showing, not a ref that
        // can lag behind it. Replacing the buffer with text it already holds
        // moves the cursor for nothing; replacing it with older text loses
        // whatever was typed since.
        const live = editorRef.current?.state.doc.toString() ?? currentContent.current
        if (text === live) return
        const view = editorRef.current
        if (view) {
          const cursor = view.state.selection.main.anchor
          view.dispatch({
            changes: { from: 0, to: view.state.doc.length, insert: text },
            selection: { anchor: Math.min(cursor, text.length) },
            // Disk content (an agent's write) is shown exactly as written.
            annotations: externalDocChange.of(true),
          })
        }
        currentContent.current = text
        lastSavedRef.current = text
      })
    })
  }, [filePath])

  // Replace citation tokens in string children with clickable buttons.
  // Recurses only over plain strings/arrays — element children are left alone
  // (their own renderer will process their strings).
  const withCitations = useCallback((children: React.ReactNode): React.ReactNode => {
    if (typeof children === 'string') {
      if (!CITATION_TOKEN_RE.test(children)) return children
      return (
        <TextWithReferences
          text={children}
          onCitationClick={onCitationClick}
          onFileReferenceClick={onFileReferenceClick}
        />
      )
    }
    if (Array.isArray(children)) {
      return children.map((child, i) =>
        typeof child === 'string' ? <React.Fragment key={i}>{withCitations(child)}</React.Fragment> : child
      )
    }
    return children
  }, [onCitationClick, onFileReferenceClick])


  // Links: files open in the app, web links in the browser, #anchors scroll
  // the preview to the heading. Never left to the browser, which would try
  // to navigate the whole window away.
  const previewRef = useRef<HTMLDivElement | null>(null)
  const followLink = useCallback((href: string | undefined, newTab: boolean): boolean => {
    if (!filePath) return false
    const target = resolveMarkdownLink(href, filePath)
    if (!target) return false
    if (target.kind === 'external') window.open(target.url)
    else if (target.kind === 'anchor') {
      const root = previewRef.current
      const el = root?.querySelector(`[id="${CSS.escape(headingSlug(target.id))}"]`) ?? root?.querySelector(`[id="${CSS.escape(target.id)}"]`)
      el?.scrollIntoView({ block: 'start' }) // jump, as browsers do for #anchors
    } else onOpenFile?.(target.path, { newTab, ...(target.fragment ? { fragment: target.fragment } : {}) })
    return true
  }, [filePath, onOpenFile])

  if (viewMode === 'preview') {
    // Strip YAML frontmatter — otherwise an annotation sidecar renders its
    // own "source:/hash:" header as giant body text, which looks like garbage.
    const raw = currentContent.current
    const fm = raw.match(/^---\n([\s\S]*?)\n---\n?/)
    const body = escapeCurrencyDollars(fm ? raw.slice(fm[0].length) : raw)
    const isSidecar = !!fm && /(^|\n)hash:\s*\S+/.test(fm[1]) && /(^|\n)source:/.test(fm[1])

    if (isSidecar && !body.trim()) {
      return (
        <div className="h-full overflow-auto bg-background flex items-start justify-center">
          <div className="max-w-[42ch] px-8 py-16 text-center">
            <div className="text-sm font-medium text-foreground mb-2">No highlights yet</div>
            <div className="text-xs leading-6" style={{ color: 'var(--muted-foreground)' }}>
              Select text in the document and choose <strong>Highlight</strong> or <strong>Note</strong>.
              They'll appear here, and you can ask your agent to add them too.
            </div>
          </div>
        </div>
      )
    }

    return (
      <div
        className="h-full overflow-auto bg-background"
        tabIndex={0}
        style={{ outline: 'none' }}
        ref={(el) => {
          previewRef.current = el
          if (!el || !filePath) return
          const saved = loadPosition(filePath)
          if (saved?.scrollTop && content) {
            requestAnimationFrame(() => { el.scrollTop = saved.scrollTop! })
          }
        }}
        onScroll={(e) => {
          if (!filePath) return
          const el = e.target as HTMLDivElement
          const room = el.scrollHeight - el.clientHeight
          savePosition(filePath, { scrollTop: el.scrollTop, progress: room > 0 ? el.scrollTop / room : 0 })
        }}
      >
        <div className="reading-prose md-flow px-8 py-10" data-text-width={textWidth} style={{ '--md-measure': TEXT_MEASURE[textWidth] } as React.CSSProperties}>
          <ReactMarkdown
            remarkPlugins={[remarkGfm, remarkMath]}
            rehypePlugins={[rehypeKatex]}
            components={{
              h1: ({ children }) => <h1 id={headingSlug(textOf(children))} className="text-3xl font-bold mt-8 mb-5 text-foreground">{children}</h1>,
              h2: ({ children }) => <h2 id={headingSlug(textOf(children))} className="text-2xl font-semibold mt-8 mb-3 text-foreground">{children}</h2>,
              h3: ({ children }) => <h3 id={headingSlug(textOf(children))} className="text-xl font-semibold mt-5 mb-2 text-foreground">{withCitations(children)}</h3>,
              h4: ({ children }) => <h4 id={headingSlug(textOf(children))} className="text-lg font-semibold mt-4 mb-2 text-foreground">{withCitations(children)}</h4>,
              p: ({ children }) => <p className="mb-3 leading-7 text-foreground">{withCitations(children)}</p>,
              ul: ({ children }) => <ul className="mb-3 pl-6 list-disc text-foreground [&_li]:mb-1">{children}</ul>,
              ol: ({ children }) => <ol className="mb-3 pl-6 list-decimal text-foreground [&_li]:mb-1">{children}</ol>,
              li: ({ children }) => <li className="leading-7">{withCitations(children)}</li>,
              blockquote: ({ children }) => <blockquote className="border-l-4 border-primary/40 pl-4 my-3 text-muted-foreground italic">{withCitations(children)}</blockquote>,
              a: ({ children, href }) => (
                <a
                  href={href}
                  className="text-primary underline hover:opacity-80"
                  onClick={(e) => { e.preventDefault(); followLink(href, e.metaKey || e.ctrlKey) }}
                  onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); followLink(href, true) } }}
                >
                  {children}
                </a>
              ),
              strong: ({ children }) => <strong className="font-bold text-foreground">{withCitations(children)}</strong>,
              em: ({ children }) => <em className="italic">{withCitations(children)}</em>,
              hr: () => <hr className="my-6 border-border" />,
              // The block wrapper is what may run wider than the text (see .md-wide).
              pre: ({ children }) => <div className="md-wide my-3">{children}</div>,
              table: ({ children }) => <div className="md-wide my-3"><table className="w-full border-collapse text-sm">{children}</table></div>,
              img: ({ src, alt }) => (
                <img
                  src={resolveImageSrc(typeof src === 'string' ? src : undefined, filePath, rootDir)}
                  alt={alt || ''}
                  className="max-w-full h-auto rounded my-3"
                />
              ),
              thead: ({ children }) => <thead className="bg-muted">{children}</thead>,
              th: ({ children }) => <th className="border border-border px-3 py-1.5 text-left font-semibold text-foreground">{withCitations(children)}</th>,
              td: ({ children }) => <td className="border border-border px-3 py-1.5 text-foreground">{withCitations(children)}</td>,
              code({ className, children, ...props }) {
                const match = /language-(\w+)/.exec(className || '')
                const isInline = !match && !className
                if (isInline) {
                  return <code className="bg-muted px-1.5 py-0.5 rounded text-[13px] text-foreground" {...props}>{children}</code>
                }
                return (
                  <div className="rounded-md overflow-hidden">
                    <SyntaxHighlighter
                      style={oneDark}
                      language={match ? match[1] : 'text'}
                      PreTag="div"
                      customStyle={{ margin: 0, borderRadius: '0.375rem' }}
                    >
                      {String(children).replace(/\n$/, '')}
                    </SyntaxHighlighter>
                  </div>
                )
              },
            }}
          >
            {body}
          </ReactMarkdown>
        </div>
      </div>
    )
  }

  // Editor mode
  return (
    <div className="h-full flex flex-col">
      <div className="flex-1 min-h-0">
        <CodeEditor
          value={content}
          language="markdown"
          centered
          vimEnabled={vimEnabled}
          onChange={handleChange}
          onSave={saveFile}
          onCitationClick={onCitationClick}
          onLinkClick={(href, e) => { followLink(href, e.shiftKey) }}
          onReady={(view) => { editorRef.current = view; if (filePath) rememberEditorPosition(view, filePath) }}
          onImage={rootDir ? handleImage : undefined}
        />
      </div>
    </div>
  )
}
