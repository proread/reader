/**
 * Where a link in a markdown note points.
 *
 * A note's links are written for the folder it lives in: `other.md`,
 * `../notes/Reading list.md` (or `Reading%20list.md`, or
 * `<Reading list.md>`), `paper.pdf#page=3`, `#a-heading`. The app opens them
 * itself; letting the browser follow one would try to navigate the whole
 * window away from the app (main refuses, so the click did nothing).
 */

export type LinkTarget =
  | { kind: 'external'; url: string }
  | { kind: 'anchor'; id: string }
  | { kind: 'file'; path: string; fragment?: string }

function normalize(path: string): string {
  const abs = path.startsWith('/')
  const out: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') out.pop()
    else out.push(part)
  }
  return (abs ? '/' : '') + out.join('/')
}

function decode(s: string): string {
  try { return decodeURIComponent(s) } catch { return s }
}

/** Heading anchors the way GitHub (and most editors) make them. */
export function headingSlug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-')
}

/** Resolve a link's href, written in the note at `fromFile`. Null: nothing to open. */
export function resolveMarkdownLink(href: string | undefined | null, fromFile: string): LinkTarget | null {
  let h = (href || '').trim()
  if (h.startsWith('<') && h.endsWith('>')) h = h.slice(1, -1).trim()
  if (!h) return null
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(h)?.[1]?.toLowerCase()
  if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') return { kind: 'external', url: h }
  if (scheme === 'file') {
    const rest = h.replace(/^file:\/\//i, '')
    const [p, frag] = rest.split('#')
    return { kind: 'file', path: normalize(decode(p)), ...(frag ? { fragment: decode(frag) } : {}) }
  }
  if (scheme) return null // javascript:, data:, app schemes — never followed
  if (h.startsWith('#')) return { kind: 'anchor', id: decode(h.slice(1)) }
  const hashAt = h.indexOf('#')
  const fragment = hashAt >= 0 ? decode(h.slice(hashAt + 1)) : undefined
  const pathPart = (hashAt >= 0 ? h.slice(0, hashAt) : h).replace(/\?.*$/, '')
  if (!pathPart) return null
  const p = decode(pathPart)
  const dir = fromFile.slice(0, fromFile.lastIndexOf('/'))
  const path = normalize(p.startsWith('/') ? p : `${dir}/${p}`)
  return { kind: 'file', path, ...(fragment ? { fragment } : {}) }
}
