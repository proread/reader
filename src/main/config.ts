/**
 * User-editable app configuration: a plain settings.json in the app's data
 * directory (beside settings.db), VS Code-style.
 *
 * Failure philosophy, borrowed from VS Code rather than Obsidian: a broken
 * file never crashes the app and is NEVER overwritten. Defaults apply in
 * memory while the JSON is invalid, the error is surfaced in the Settings UI,
 * and UI-driven writes are refused until the user fixes the file — so a typo
 * can't cost them their hand-edits. Unknown keys are preserved on write and
 * ignored on read; known keys fall back to their default on a type mismatch.
 */
import { app } from 'electron'
import * as fs from 'fs'
import * as path from 'path'

export interface ProreadConfig {
  /** App color theme. */
  'theme': string
  /** Vim keybindings in the editor. */
  'editor.vimKeybindings': boolean
  /** Terminal color theme id. */
  'terminal.theme': string
  /** Pick the recommended terminal theme for the current app theme. */
  'terminal.matchAppTheme': boolean
  /** Chrome-style auto-hide: the top bar stays hidden until the mouse is at the top edge. */
  'tabs.autoHide': boolean
  /** File tree ordering: "name", "modified" (newest first), or "kind". */
  'tree.sortBy': string
  /** Unreal Speech API key for read-aloud (the app's only API key). */
  'speech.unrealSpeechApiKey': string
  /** Dock icon: "light" (black P on white) or "dark" (white P on black). */
  'app.icon': string
}

export const CONFIG_DEFAULTS: ProreadConfig = {
  'theme': 'soft-light',
  'editor.vimKeybindings': true,
  'terminal.theme': 'claude',
  'terminal.matchAppTheme': true,
  'tabs.autoHide': false,
  'tree.sortBy': 'name',
  'speech.unrealSpeechApiKey': '',
  'app.icon': 'light',
}

export function configPath(): string {
  return path.join(app.getPath('userData'), 'settings.json')
}

/**
 * The file is JSONC, like VS Code's settings.json: // and block comments are
 * allowed, and the seeded template documents every setting inline. This
 * stripper is string-aware so a URL in a value doesn't lose its "//".
 */
function stripJsonComments(src: string): string {
  let out = ''
  let inString = false
  let inLine = false
  let inBlock = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    const next = src[i + 1]
    if (inLine) {
      if (c === '\n') { inLine = false; out += c } else out += ' '
    } else if (inBlock) {
      if (c === '*' && next === '/') { inBlock = false; out += '  '; i++ } else out += c === '\n' ? c : ' '
    } else if (inString) {
      out += c
      if (c === '\\') { out += next ?? ''; i++ }
      else if (c === '"') inString = false
    } else if (c === '"') {
      inString = true
      out += c
    } else if (c === '/' && next === '/') {
      inLine = true
      out += '  '
      i++
    } else if (c === '/' && next === '*') {
      inBlock = true
      out += '  '
      i++
    } else {
      out += c
    }
  }
  return out
}

const CONFIG_TEMPLATE = `// Proread settings — hand-edit freely; changes apply live, no restart needed.
// This file allows comments (JSONC, like VS Code's settings.json).
//
// A syntax error here never breaks the app: defaults apply in memory, the
// error shows in Settings, and the file is left untouched until you fix it.
//
// Available settings:
//
//   "theme"  (string, default "soft-light")
//       App color theme: "light", "dark", "soft-light", "soft-dark",
//       "solarized-light", or "ghostty".
//
//   "editor.vimKeybindings"  (boolean, default true)
//       Vim keybindings in the markdown/code editor.
//
//   "terminal.theme"  (string, default "claude")
//       Terminal color theme: "claude", "claude-light", "proread-dark",
//       "ghostty", "dracula", "tokyo-night", "gruvbox-dark",
//       "catppuccin-mocha", "solarized-dark", "solarized-light",
//       "github-light".
//
//   "terminal.matchAppTheme"  (boolean, default true)
//       Ignore "terminal.theme" and use the recommended terminal theme for
//       the current app theme.
//
//   "tabs.autoHide"  (boolean, default false)
//       Chrome-style top bar: hide the tab/header bar until the mouse
//       touches the top edge of the window.
//
//   "tree.sortBy"  (string, default "name")
//       File tree ordering: "name", "modified" (newest first), or "kind"
//       (grouped by file type). Folders always sort first.
//
//   "app.icon"  (string, default "light")
//       Dock icon while Proread is running: "light" (black P on white) or
//       "dark" (white P on black). Finder and Spotlight keep the light one.
//
//   "speech.unrealSpeechApiKey"  (string, default "")
//       API key for read-aloud (unrealspeech.com) — the only API key the
//       app itself uses. Terminal agents bring their own auth.
{
  "tabs.autoHide": false
}
`

export function readConfig(): { config: ProreadConfig; raw: Record<string, unknown>; error: string | null; path: string } {
  const file = configPath()
  try {
    if (!fs.existsSync(file)) return { config: { ...CONFIG_DEFAULTS }, raw: {}, error: null, path: file }
    const parsed = JSON.parse(stripJsonComments(fs.readFileSync(file, 'utf-8')))
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('settings.json must contain a JSON object')
    }
    const config = { ...CONFIG_DEFAULTS }
    for (const k of Object.keys(CONFIG_DEFAULTS) as (keyof ProreadConfig)[]) {
      if (k in parsed && typeof parsed[k] === typeof CONFIG_DEFAULTS[k]) {
        ;(config as any)[k] = parsed[k]
      }
    }
    return { config, raw: parsed, error: null, path: file }
  } catch (err: any) {
    return { config: { ...CONFIG_DEFAULTS }, raw: {}, error: String(err?.message || err), path: file }
  }
}

/**
 * UI-driven writes edit the file textually so the user's comments survive:
 * an existing key's value is replaced in place; a missing key is inserted
 * after the opening brace. Only if that somehow yields invalid JSONC does it
 * fall back to a clean rewrite from the parsed object.
 */
export function writeConfigKey(key: string, value: unknown): { ok: boolean; error?: string } {
  const file = configPath()
  let raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : CONFIG_TEMPLATE
  let existing: Record<string, unknown>
  try {
    existing = JSON.parse(stripJsonComments(raw))
    if (typeof existing !== 'object' || existing === null || Array.isArray(existing)) throw new Error('not an object')
  } catch {
    return {
      ok: false,
      error: 'settings.json has a syntax error — fix (or delete) the file before changing settings from the UI. Your edits were not touched.',
    }
  }

  const valueJson = JSON.stringify(value)
  const keyRe = new RegExp(`("${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"\\s*:\\s*)("(?:[^"\\\\]|\\\\.)*"|[^,\\n\\r}]+)`)
  let next: string
  if (keyRe.test(raw)) {
    next = raw.replace(keyRe, `$1${valueJson}`)
  } else {
    const braceIdx = raw.indexOf('{')
    if (braceIdx === -1) {
      next = JSON.stringify({ ...existing, [key]: value }, null, 2) + '\n'
    } else {
      const rest = raw.slice(braceIdx + 1)
      const hasProps = /"/.test(stripJsonComments(rest).replace(/[\s}]/g, ''))
      next = raw.slice(0, braceIdx + 1) + `\n  ${JSON.stringify(key)}: ${valueJson}${hasProps ? ',' : ''}` + rest
    }
  }
  // Belt and suspenders: if the textual edit produced something unparseable,
  // rewrite cleanly (comments lost, but settings never corrupted).
  try {
    JSON.parse(stripJsonComments(next))
  } catch {
    next = JSON.stringify({ ...existing, [key]: value }, null, 2) + '\n'
  }

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, next, 'utf-8')
    return { ok: true }
  } catch (err: any) {
    return { ok: false, error: String(err?.message || err) }
  }
}

/** Create the file with the documented template if missing, so "open settings.json" always opens something self-explanatory. */
export function ensureConfigFile(): string {
  const file = configPath()
  if (!fs.existsSync(file)) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, CONFIG_TEMPLATE, 'utf-8')
    } catch {}
  }
  return file
}
