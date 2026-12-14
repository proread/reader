/**
 * The text editor, on CodeMirror 6.
 *
 * Replaces Monaco, which is a full IDE — a few megabytes of workers, language
 * services and features this app never uses, for editing markdown notes. It
 * also insisted on its own theme, so the editor stayed dark while the rest of
 * the app was in Soft Light.
 *
 * Themed from the app's CSS variables, so it follows whatever theme is set
 * without a per-theme definition here.
 */

import React, { useEffect, useRef } from 'react'
import { EditorState, Compartment, type Extension } from '@codemirror/state'
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  drawSelection,
  rectangularSelection,
  Decoration,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { syntaxHighlighting, defaultHighlightStyle, HighlightStyle, bracketMatching, foldGutter, foldKeymap, LanguageDescription, syntaxTree } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { markdown } from '@codemirror/lang-markdown'
import { renumberOrderedLists, externalDocChange, letteredListKeymap } from '../../lib/md-list-renumber'
import { appIsDark, useAppIsDark } from '../../lib/app-theme'
import { linkCiteRegex } from '../../../../shared/cite'
import { json } from '@codemirror/lang-json'
import { languages } from '@codemirror/language-data'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { vim } from '@replit/codemirror-vim'

const CITATION_RE = linkCiteRegex()

/** Marks `[cite:…]` tokens so they read as links. The token stays in the text —
 *  hiding it would make the cursor and selection behave oddly. */
const citationMark = Decoration.mark({ class: 'md-cite-token' })

const citationHighlighter = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet
    constructor(view: EditorView) {
      this.decorations = this.build(view)
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) this.decorations = this.build(update.view)
    }
    build(view: EditorView): DecorationSet {
      const marks: any[] = []
      // Only the visible ranges: a long note should not be rescanned whole on
      // every keystroke.
      for (const { from, to } of view.visibleRanges) {
        const text = view.state.doc.sliceString(from, to)
        CITATION_RE.lastIndex = 0
        let match: RegExpExecArray | null
        while ((match = CITATION_RE.exec(text)) !== null) {
          marks.push(citationMark.range(from + match.index, from + match.index + match[0].length))
        }
      }
      return Decoration.set(marks, true)
    }
  },
  { decorations: (plugin) => plugin.decorations }
)

/** The citation under a document position, if any. */
function citationAt(view: EditorView, pos: number): { hash: string; blockId: string } | null {
  const line = view.state.doc.lineAt(pos)
  CITATION_RE.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = CITATION_RE.exec(line.text)) !== null) {
    const start = line.from + match.index
    if (pos >= start && pos < start + match[0].length) {
      return { hash: match[1], blockId: match[2] }
    }
  }
  return null
}

/**
 * Colours come from the app's CSS variables rather than a fixed palette, so
 * the editor matches the current theme.
 */
const appTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '14px',
    backgroundColor: 'var(--background)',
    color: 'var(--foreground)',
  },
  '.cm-content': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    lineHeight: '1.7',
    padding: '16px 0',
    caretColor: 'var(--foreground)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--background)',
    color: 'var(--muted-foreground)',
    border: 'none',
  },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--foreground)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--muted) 45%, transparent)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in srgb, var(--primary) 25%, transparent)',
  },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--foreground)' },
  '.cm-scroller': { overflow: 'auto' },
  '.cm-panels, .cm-vim-panel': {
    backgroundColor: 'var(--card)',
    color: 'var(--muted-foreground)',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    fontSize: '11px',
    borderTop: '1px solid var(--border)',
  },
  '.cm-vim-panel input': { color: 'var(--foreground)' },
  '&.cm-focused': { outline: 'none' },
})

/**
 * defaultHighlightStyle is a light-background palette (#00f definitions, #708
 * keywords, #404740 markdown markers) and is close to unreadable on the dark
 * themes. In dark themes this style takes over instead — the same One Dark
 * hues the markdown preview's code blocks use, with markers and comments on
 * the theme's muted foreground.
 */
const DARK = {
  keyword: 'hsl(286, 60%, 67%)',
  string: 'hsl(95, 38%, 62%)',
  number: 'hsl(29, 54%, 61%)',
  fn: 'hsl(207, 82%, 66%)',
  prop: 'hsl(355, 65%, 65%)',
  url: 'hsl(187, 47%, 55%)',
}
const darkHighlightStyle = HighlightStyle.define([
  { tag: [t.meta, t.processingInstruction, t.comment], color: 'var(--muted-foreground)' },
  { tag: t.comment, fontStyle: 'italic' },
  { tag: t.link, textDecoration: 'underline' },
  { tag: t.heading, textDecoration: 'underline', fontWeight: 'bold' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strong, fontWeight: 'bold' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.keyword, t.modifier, t.operatorKeyword], color: DARK.keyword },
  { tag: [t.atom, t.bool, t.number, t.contentSeparator, t.labelName, t.typeName, t.namespace, t.className], color: DARK.number },
  { tag: [t.url], color: DARK.url },
  { tag: [t.string, t.inserted, t.literal, t.regexp, t.escape, t.special(t.string)], color: DARK.string },
  { tag: [t.definition(t.variableName), t.function(t.variableName), t.macroName, t.special(t.variableName)], color: DARK.fn },
  { tag: [t.definition(t.propertyName), t.propertyName, t.tagName, t.deleted, t.invalid], color: DARK.prop },
], { themeType: 'dark' })


const centeredTheme = EditorView.theme({
  '.cm-scroller': { justifyContent: 'center' },
  '.cm-content': { maxWidth: '46rem', width: '100%' },
})

/** Synchronous starting point for the language compartment. 'auto' starts as
 *  plain text (no highlighting) — the matched language, if any, loads async
 *  and reconfigures the compartment once ready. */
function initialLanguageExtension(language: 'markdown' | 'json' | 'auto', filePath?: string): Extension {
  if (language === 'json') return json()
  // letteredListKeymap must come BEFORE markdown(): both are Prec.high, and
  // markdown's Enter treats a lettered line as a paragraph and handles the
  // key itself, so a binding listed after it would never run.
  if (language === 'markdown') return [letteredListKeymap, markdown({ codeLanguages: languages }), renumberOrderedLists]
  // 'auto': languages that are already synchronously loaded (a handful of
  // built-ins) can render on first paint instead of flashing plain text.
  const desc = filePath ? LanguageDescription.matchFilename(languages, filePath) : null
  return desc?.support ?? []
}

/** The href of the markdown link at `pos` (inline link, image, <autolink>, bare URL). */
function markdownLinkAt(view: EditorView, pos: number): string | null {
  for (let node: any = syntaxTree(view.state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === 'URL') return view.state.sliceDoc(node.from, node.to)
    if (node.name === 'Link' || node.name === 'Image' || node.name === 'Autolink') {
      const url = node.getChild('URL')
      return url ? view.state.sliceDoc(url.from, url.to) : null
    }
  }
  return null
}

export interface CodeEditorProps {
  value: string
  /** Constrain the text to a readable column instead of the full pane. */
  centered?: boolean
  /** 'auto' detects a language from `filePath`'s extension, falling back to plain text. */
  language?: 'markdown' | 'json' | 'auto'
  /** Required for language: 'auto' — used to look up a CodeMirror language by extension. */
  filePath?: string
  readOnly?: boolean
  vimEnabled?: boolean
  onChange?: (value: string) => void
  onSave?: () => void
  onCitationClick?: (hash: string, blockId: string) => void
  /** ⌘-click on a markdown link (`[text](href)`, `<href>`, a bare URL): its href. */
  onLinkClick?: (href: string, event: MouseEvent) => void
  /** Receives the view, for callers that need to read or move the cursor. */
  onReady?: (view: EditorView) => void
  /** Pasted/dropped image files: store each and return the text to insert
   *  (e.g. a markdown image link), or null to insert nothing. */
  onImage?: (file: File, how: 'paste' | 'drop') => Promise<string | null>
}

function imageFiles(dt: DataTransfer | null): File[] {
  return Array.from(dt?.files ?? []).filter((f) => f.type.startsWith('image/'))
}

// Saving is async; insert once every image has a link. If the user typed in
// the meantime the target range may have moved, so it's clamped to the doc.
async function insertImages(
  view: EditorView, files: File[], how: 'paste' | 'drop', from: number, to: number,
  onImage: NonNullable<CodeEditorProps['onImage']>,
): Promise<void> {
  const parts: string[] = []
  for (const f of files) {
    const text = await onImage(f, how)
    if (text) parts.push(text)
  }
  if (!parts.length || !view.dom.isConnected) return
  const len = view.state.doc.length
  const a = Math.min(from, len)
  const b = Math.min(Math.max(to, a), len)
  const insert = parts.join('\n')
  view.dispatch({ changes: { from: a, to: b, insert }, selection: { anchor: a + insert.length }, scrollIntoView: true })
}

export function CodeEditor({
  value,
  centered = false,
  language = 'markdown',
  filePath,
  readOnly = false,
  vimEnabled = false,
  onChange,
  onSave,
  onCitationClick,
  onLinkClick,
  onReady,
  onImage,
}: CodeEditorProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  // Callbacks are read through refs so the editor is never torn down and
  // rebuilt just because a parent re-rendered with a new closure.
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  const onCitationRef = useRef(onCitationClick)
  const onLinkRef = useRef(onLinkClick)
  const onImageRef = useRef(onImage)
  useEffect(() => {
    onChangeRef.current = onChange
    onSaveRef.current = onSave
    onCitationRef.current = onCitationClick
    onLinkRef.current = onLinkClick
    onImageRef.current = onImage
  })

  const vimCompartment = useRef(new Compartment())
  const languageCompartment = useRef(new Compartment())
  const darkCompartment = useRef(new Compartment())
  // The last value handed down by the parent. Typing makes the document differ
  // from that value continuously, so "document !== prop" cannot be the signal
  // to overwrite — that resets the buffer on every render and eats keystrokes.
  const lastValueRef = useRef(value)
  // What this editor last reported upward. Autosave writes the file, the panel
  // re-reads it, and the same text comes back down as a new prop — replacing
  // the document with it mid-typing loses whatever was typed in between.
  const lastEmittedRef = useRef(value)
  const mountedRef = useRef(false)

  useEffect(() => {
    if (!hostRef.current) return

    const extensions: Extension[] = [
      // Vim first: its keymap has to win over the defaults. `status` renders
      // the mode line and the : prompt as a panel inside the editor.
      vimCompartment.current.of(vimEnabled ? vim({ status: true }) : []),
      lineNumbers(),
      highlightActiveLineGutter(),
      history(),
      drawSelection(),
      rectangularSelection(),
      highlightActiveLine(),
      highlightSelectionMatches(),
      bracketMatching(),
      foldGutter(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
      syntaxHighlighting(darkHighlightStyle),
      darkCompartment.current.of(EditorView.darkTheme.of(appIsDark())),
      languageCompartment.current.of(initialLanguageExtension(language, filePath)),
      EditorView.lineWrapping,
      citationHighlighter,
      appTheme,
      // Notes are prose. A line running the width of a wide window is as hard
      // to read in an editor as it is anywhere else, so the text sits in a
      // column of about 80 characters and the gutter travels with it.
      centered ? centeredTheme : [],
      keymap.of([
        {
          key: 'Mod-s',
          preventDefault: true,
          run: () => {
            onSaveRef.current?.()
            return true
          },
        },
        ...searchKeymap,
        ...historyKeymap,
        ...foldKeymap,
        indentWithTab,
        ...defaultKeymap,
      ]),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) {
          const text = update.state.doc.toString()
          lastEmittedRef.current = text
          onChangeRef.current?.(text)
        }
      }),
      EditorView.domEventHandlers({
        mousedown(event, view) {
          if (!(event.metaKey || event.ctrlKey)) return false
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
          if (pos == null) return false
          const cite = onCitationRef.current ? citationAt(view, pos) : null
          if (cite) {
            event.preventDefault()
            onCitationRef.current!(cite.hash, cite.blockId)
            return true
          }
          const href = onLinkRef.current ? markdownLinkAt(view, pos) : null
          if (!href) return false
          event.preventDefault()
          onLinkRef.current!(href, event)
          return true
        },
        paste(event, view) {
          const files = imageFiles(event.clipboardData)
          const handler = onImageRef.current
          if (!handler || !files.length || view.state.readOnly) return false
          event.preventDefault()
          const { from, to } = view.state.selection.main
          void insertImages(view, files, 'paste', from, to, handler)
          return true
        },
        drop(event, view) {
          const files = imageFiles(event.dataTransfer)
          const handler = onImageRef.current
          if (!handler || !files.length || view.state.readOnly) return false
          event.preventDefault()
          const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head
          void insertImages(view, files, 'drop', pos, pos, handler)
          return true
        },
      }),
      EditorState.readOnly.of(readOnly),
      EditorView.editable.of(!readOnly),
    ]

    // Seed from the newest text this editor has held, not the prop it was
    // first given. A remount would otherwise rebuild from a stale value and
    // silently drop everything typed since — the parent re-mounts this
    // component more than once while a file settles.
    const seed = mountedRef.current ? lastEmittedRef.current : value
    mountedRef.current = true
    const view = new EditorView({
      state: EditorState.create({ doc: seed, extensions }),
      parent: hostRef.current,
    })
    viewRef.current = view
    onReady?.(view)

    return () => {
      view.destroy()
      viewRef.current = null
    }
    // Rebuilt only when something structural changes; `value` is applied below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [language, readOnly, centered])

  // Vim can be toggled without losing the buffer or the cursor.
  useEffect(() => {
    viewRef.current?.dispatch({
      effects: vimCompartment.current.reconfigure(vimEnabled ? vim({ status: true }) : []),
    })
  }, [vimEnabled])

  // Follow app theme switches live (the dark highlight style keys off this).
  // Only reconfigures when dark/light actually flips, not on every <html>
  // class change.
  const isDark = useAppIsDark()
  useEffect(() => {
    viewRef.current?.dispatch({ effects: darkCompartment.current.reconfigure(EditorView.darkTheme.of(isDark)) })
  }, [isDark])

  // 'auto' language: load the matched CodeMirror language package (most of
  // them ship as lazy chunks) and swap it into the compartment once ready.
  useEffect(() => {
    if (language !== 'auto') return
    const desc = filePath ? LanguageDescription.matchFilename(languages, filePath) : null
    if (!desc) {
      // No match (or file switched to one that doesn't) — clear any language
      // left over from a previous file rather than leave it mismatched.
      viewRef.current?.dispatch({ effects: languageCompartment.current.reconfigure([]) })
      return
    }
    let cancelled = false
    desc.load().then((support) => {
      if (cancelled || !viewRef.current) return
      viewRef.current.dispatch({ effects: languageCompartment.current.reconfigure(support) })
    })
    return () => { cancelled = true }
  }, [language, filePath])

  // Adopt an external change — a file switch, or an agent editing the file —
  // keeping the cursor where it was.
  useEffect(() => {
    if (value === lastValueRef.current) return
    lastValueRef.current = value
    // Our own text coming back around; the document already has it.
    if (value === lastEmittedRef.current) return
    const view = viewRef.current
    if (!view) return
    const current = view.state.doc.toString()
    if (current === value) return
    const selection = view.state.selection.main
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      selection: { anchor: Math.min(selection.anchor, value.length) },
      annotations: externalDocChange.of(true),
    })
  }, [value])

  return <div ref={hostRef} className="h-full w-full overflow-hidden" data-testid="code-editor" />
}

export default CodeEditor
