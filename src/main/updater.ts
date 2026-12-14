/**
 * One-click updates ("Update and Restart").
 *
 * An app can't replace itself while it runs, so the install happens in a
 * small bash script that Proread starts as it quits: it waits for Proread to
 * exit, installs, and reopens it.
 *
 * - Installed with Homebrew: `brew upgrade --cask proread`, so Homebrew's
 *   record stays in sync (replacing the app behind its back would leave it
 *   believing the old version is installed).
 * - Installed from the .dmg: the new .dmg is downloaded and checked against
 *   the SHA-256 GitHub publishes for it, then swapped in. The old app is only
 *   removed once the new one is fully copied, so a failure keeps it.
 *
 * Everything the script does goes to a log; if the new version doesn't come
 * up, the next launch says so and points at the log.
 */
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'

export type InstallKind = 'brew' | 'direct' | 'unsupported'

export const CASKROOMS = ['/opt/homebrew/Caskroom/proread', '/usr/local/Caskroom/proread']
export const BREWS = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew']

/** Only release downloads from Proread's own repository are ever installed. */
export const DOWNLOAD_PREFIX = 'https://github.com/proread/reader/releases/download/'

/** The .app bundle an executable belongs to (…/Proread.app), or null (dev runs). */
export function appBundleOf(exePath: string): string | null {
  const m = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(exePath)
  return m ? m[1] : null
}

/** How this copy of Proread was installed, which decides how it updates. */
export function detectInstall(
  bundle: string | null,
  opts: { caskrooms?: string[]; brews?: string[] } = {},
): { kind: InstallKind; brew?: string } {
  if (!bundle) return { kind: 'unsupported' }
  const brew = (opts.brews ?? BREWS).find((b) => fs.existsSync(b))
  if (brew && (opts.caskrooms ?? CASKROOMS).some((c) => fs.existsSync(c))) return { kind: 'brew', brew }
  try {
    // Swapping the bundle means writing next to it.
    fs.accessSync(path.dirname(bundle), fs.constants.W_OK)
    return { kind: 'direct' }
  } catch {
    return { kind: 'unsupported' }
  }
}

/** Single-quote for bash: safe for any path, including spaces and quotes. */
export function shq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

export interface ScriptParams {
  kind: 'brew' | 'direct'
  /** Proread's pid: the script waits for it to exit before touching the app. */
  pid: number
  /** The installed bundle, e.g. /Applications/Proread.app */
  app: string
  log: string
  /** brew: the brew executable */
  brew?: string
  /** direct: the downloaded, already-verified .dmg */
  dmg?: string
  /** Reopen Proread afterwards (off in tests). */
  relaunch: boolean
}

/** The updater script. Never `set -e`: whatever happens, Proread reopens. */
export function updateScript(p: ScriptParams): string {
  const app = shq(p.app)
  const lines = [
    '#!/bin/bash',
    `exec >>${shq(p.log)} 2>&1`,
    'echo "== $(date) Proread update (' + p.kind + ')"',
    // Wait up to a minute for Proread to exit.
    `for _ in $(seq 1 120); do kill -0 ${p.pid} 2>/dev/null || break; sleep 0.5; done`,
    `if kill -0 ${p.pid} 2>/dev/null; then echo "Proread is still running; not updating"; exit 1; fi`,
  ]
  if (p.kind === 'brew') {
    lines.push(
      // Refresh the tap first (AUTO_UPDATE_SECS=0), or brew may not know the new version yet.
      `HOMEBREW_AUTO_UPDATE_SECS=0 HOMEBREW_NO_ENV_HINTS=1 ${shq(p.brew || 'brew')} upgrade --cask proread && echo "updated" || echo "brew upgrade failed"`,
    )
  } else {
    const dmg = shq(p.dmg || '')
    const fresh = shq(p.app + '.new')
    const old = shq(p.app + '.old')
    lines.push(
      'MNT=$(mktemp -d)',
      'ok=0',
      `rm -rf ${fresh} ${old}`,
      `if hdiutil attach -nobrowse -quiet -readonly -mountpoint "$MNT" ${dmg}; then`,
      `  if [ -d "$MNT/Proread.app" ] && ditto "$MNT/Proread.app" ${fresh}; then`,
      // Swap: old out of the way, new in; put the old one back if the second step fails.
      `    if mv ${app} ${old}; then`,
      `      if mv ${fresh} ${app}; then ok=1; else mv ${old} ${app}; fi`,
      '    fi',
      '  fi',
      '  hdiutil detach -quiet "$MNT" || hdiutil detach -quiet -force "$MNT"',
      'fi',
      `rm -rf ${fresh} ${dmg}`,
      `if [ "$ok" = 1 ]; then rm -rf ${old}; xattr -dr com.apple.quarantine ${app} 2>/dev/null; echo "updated"; else echo "update failed; kept the current version"; fi`,
    )
  }
  if (p.relaunch) lines.push(`open ${app}`)
  return lines.join('\n') + '\n'
}

/**
 * Download a release .dmg to `dest`, checking it against GitHub's SHA-256.
 * A mismatch (or any failure) removes the partial file and throws.
 */
export async function downloadVerified(
  url: string,
  sha256: string,
  dest: string,
  onProgress?: (fraction: number) => void,
  allowedPrefix = DOWNLOAD_PREFIX,
): Promise<void> {
  if (!url.startsWith(allowedPrefix)) throw new Error('Not a Proread release download')
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error('No checksum to verify the download against')
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(10 * 60 * 1000) })
    if (!res.ok || !res.body) throw new Error(`Download failed (HTTP ${res.status})`)
    const total = Number(res.headers.get('content-length')) || 0
    const hash = createHash('sha256')
    const out = fs.createWriteStream(dest)
    let got = 0
    const reader = res.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      hash.update(value)
      got += value.byteLength
      if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
      if (total) onProgress?.(got / total)
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())))
    const actual = hash.digest('hex')
    if (actual !== sha256) throw new Error('The download didn’t match its checksum')
  } catch (err) {
    try { fs.rmSync(dest, { force: true }) } catch {}
    throw err
  }
}
