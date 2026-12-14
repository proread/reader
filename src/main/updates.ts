/**
 * Check for updates: is there a newer Proread release on GitHub?
 *
 * Squirrel / electron-updater need an Apple-signed app, so installing is our
 * own (updater.ts): each release's arm64 .dmg and the SHA-256 GitHub publishes
 * for it come along here. Releases are read from the GitHub API; while the repository is private an
 * unauthenticated request can't see them, so it falls back to the `gh` CLI
 * (signed in as the user) when that is installed.
 */
import { execFile } from 'child_process'

export const RELEASES_REPO = 'proread/reader'

export interface ReleaseInfo {
  version: string
  url: string
  name: string
  /** The release's arm64 .dmg and its SHA-256 (from GitHub's asset digest). */
  dmgUrl?: string
  dmgSha256?: string
}

function dmgAsset(assets: unknown): { dmgUrl?: string; dmgSha256?: string } {
  if (!Array.isArray(assets)) return {}
  const a = assets.find((x) => /-arm64\.dmg$/.test(String(x?.name || '')))
  if (!a) return {}
  const sha = /^sha256:([0-9a-f]{64})$/.exec(String(a.digest || ''))?.[1]
  return { dmgUrl: String(a.browser_download_url || ''), ...(sha ? { dmgSha256: sha } : {}) }
}

/** "v0.2.0-alpha.48" → comparable parts. Returns null for anything else. */
function parse(v: string): { core: number[]; pre: (string | number)[] } | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(v.trim())
  if (!m) return null
  return {
    core: [Number(m[1]), Number(m[2]), Number(m[3])],
    pre: m[4] ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? Number(p) : p)) : [],
  }
}

/** Semver order: <0 if a is older than b, 0 if equal, >0 if newer. */
export function compareVersions(a: string, b: string): number {
  const pa = parse(a)
  const pb = parse(b)
  if (!pa || !pb) return 0
  for (let i = 0; i < 3; i++) if (pa.core[i] !== pb.core[i]) return pa.core[i] - pb.core[i]
  // A release without a pre-release tag is newer than any pre-release of it.
  if (!pa.pre.length || !pb.pre.length) return pb.pre.length - pa.pre.length
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x - y
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x < y ? -1 : 1
  }
  return 0
}

/** The newest published release (pre-releases included: every build so far is one). */
export function newestRelease(list: unknown): ReleaseInfo | null {
  if (!Array.isArray(list)) return null
  let best: ReleaseInfo | null = null
  for (const r of list) {
    if (!r || typeof r !== 'object' || (r as any).draft) continue
    const version = String((r as any).tag_name || '').replace(/^v/, '')
    if (!parse(version)) continue
    if (!best || compareVersions(version, best.version) > 0) {
      best = { version, url: String((r as any).html_url || ''), name: String((r as any).name || version), ...dmgAsset((r as any).assets) }
    }
  }
  return best
}

async function viaApi(): Promise<unknown> {
  const res = await fetch(`https://api.github.com/repos/${RELEASES_REPO}/releases?per_page=20`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Proread' },
    signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`)
  return res.json()
}

function viaGh(): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile('gh', ['api', `repos/${RELEASES_REPO}/releases?per_page=20`], { timeout: 15000 }, (err, stdout) => {
      if (err) return reject(err)
      try { resolve(JSON.parse(stdout)) } catch (e) { reject(e) }
    })
  })
}

/** The newest release, or throws if neither GitHub nor `gh` could be asked. */
export async function fetchNewestRelease(): Promise<ReleaseInfo | null> {
  let list: unknown
  try {
    list = await viaApi()
  } catch {
    list = await viaGh()
  }
  return newestRelease(list)
}
