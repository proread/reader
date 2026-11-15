/**
 * Make a book's section document inert before it is rendered.
 *
 * Books are untrusted. The reader origin's Content-Security-Policy is what
 * actually stops a script from running or a request from leaving; this pass
 * is the second layer that removes the attempt altogether, so the common
 * hostile (or merely scripted) book never reaches the policy. It works on the
 * parsed DOM — never on the markup as text.
 */

const REMOVE_ELEMENTS = new Set(['script', 'object', 'embed', 'iframe', 'frame', 'frameset', 'applet', 'base', 'portal'])
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'poster', 'data', 'background', 'ping', 'manifest'])
/** Attributes that load a resource (as opposed to a link the reader follows). */
const RESOURCE_ATTRS = new Set(['src', 'poster', 'data', 'background'])
/** Elements whose href loads a resource rather than linking to one. */
const RESOURCE_HREF_ELEMENTS = new Set(['link', 'use', 'image', 'feimage', 'script'])

/** Policy the section document carries itself, on top of the inherited one. */
export const SECTION_CSP = "script-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"

function scheme(url: string): string {
  // Browsers ignore whitespace and control characters inside the scheme.
  // eslint-disable-next-line no-control-regex
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url.replace(/[\u0000- ]/g, ''))
  return m ? m[1].toLowerCase() : ''
}

/** Whether a URL attribute value may stay. `resource` = it loads something. */
export function isAllowedUrl(value: string, resource: boolean): boolean {
  const s = scheme(value)
  if (!s) return true // relative, or a bare #fragment
  if (s === 'blob') return true // rewritten by the loader to an in-book resource
  if (resource) return s === 'data' && /^data:image\/(png|jpe?g|gif|webp|avif|bmp|svg\+xml)[;,]/i.test(value.trim())
  // Links are never followed by the browser — the host intercepts clicks and
  // asks the app, which opens only http(s) and mailto. Other schemes are
  // dropped here so a missed click handler can't matter.
  return s === 'http' || s === 'https' || s === 'mailto'
}

/** A URL inside CSS may stay only if it can't reach the network. */
function isAllowedCssUrl(value: string): boolean {
  const s = scheme(value)
  return !s || s === 'blob' || s === 'data'
}

/**
 * Remove remote references from CSS text: `@import` of an external sheet and
 * any `url(...)` that would leave the book. Regex-level on purpose — the
 * policy is what enforces this; here we only delete the obvious attempts so
 * they never become (blocked) requests.
 */
export function sanitizeCss(css: string): string {
  return css
    .replace(/@import\s+(?:url\(\s*)?(["']?)([^"')\s;]*)\1\s*\)?[^;]*;?/gi, (rule, _q, target) => (isAllowedCssUrl(target) ? rule : ''))
    .replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (whole, _q, target) => (isAllowedCssUrl(target) ? whole : 'url("")'))
}

/** Strip everything executable or network-reaching from a parsed document. */
export function sanitizeDocument(doc: Document): void {
  const root = doc.documentElement
  if (!root) return

  for (const el of Array.from(root.querySelectorAll('*'))) {
    const name = el.localName.toLowerCase()
    if (REMOVE_ELEMENTS.has(name)) { el.remove(); continue }
    if (name === 'meta') {
      const equiv = (el.getAttribute('http-equiv') || '').toLowerCase()
      if (equiv === 'refresh' || equiv === 'content-security-policy' || equiv === 'set-cookie') { el.remove(); continue }
    }
    if (name === 'link') {
      const rel = (el.getAttribute('rel') || '').toLowerCase().split(/\s+/)
      if (!rel.includes('stylesheet')) { el.remove(); continue }
    }
    for (const attr of Array.from(el.attributes)) {
      const an = attr.localName.toLowerCase()
      if (an.startsWith('on') || an === 'srcdoc' || an === 'formaction' || an === 'ping') { el.removeAttributeNode(attr); continue }
      if (URL_ATTRS.has(an)) {
        const resource = RESOURCE_ATTRS.has(an) || RESOURCE_HREF_ELEMENTS.has(name)
        if (!isAllowedUrl(attr.value, resource)) { el.removeAttributeNode(attr); continue }
      }
      if (an === 'srcset') {
        const ok = attr.value.split(',').every((part) => isAllowedUrl(part.trim().split(/\s+/)[0] || '', true))
        if (!ok) el.removeAttributeNode(attr)
      }
    }
    if (name === 'style' && el.textContent) el.textContent = sanitizeCss(el.textContent)
    const inline = el.getAttribute('style')
    if (inline) el.setAttribute('style', sanitizeCss(inline))
    if (name === 'form') el.removeAttribute('action')
    if (name === 'a' || name === 'area') el.removeAttribute('target')
  }

  // The section's own policy, first in <head> so it governs everything after.
  const XHTML = 'http://www.w3.org/1999/xhtml'
  const xhtml = root.namespaceURI === XHTML
  if (root.localName.toLowerCase() !== 'html') return
  let head = Array.from(root.children).find((c) => c.localName.toLowerCase() === 'head')
  if (!head) {
    head = xhtml ? doc.createElementNS(XHTML, 'head') : doc.createElement('head')
    root.insertBefore(head, root.firstChild)
  }
  const meta = xhtml ? doc.createElementNS(XHTML, 'meta') : doc.createElement('meta')
  meta.setAttribute('http-equiv', 'Content-Security-Policy')
  meta.setAttribute('content', SECTION_CSP)
  head.insertBefore(meta, head.firstChild)
}

const DOCUMENT_TYPES = new Set(['application/xhtml+xml', 'text/html', 'image/svg+xml'])

/** Whether a resource of this media type is a document this pass applies to. */
export function isDocumentType(type: string): boolean {
  return DOCUMENT_TYPES.has((type || '').split(';')[0].trim().toLowerCase())
}

/** Parse, sanitize and re-serialize section markup. */
export function sanitizeMarkup(markup: string, type: string): string {
  const mime = (type || '').split(';')[0].trim().toLowerCase()
  const parser = new DOMParser()
  let doc = parser.parseFromString(markup, mime as DOMParserSupportedType)
  let asHtml = mime === 'text/html'
  if (!asHtml && (doc.querySelector('parsererror') || !doc.documentElement?.namespaceURI)) {
    // Not well-formed XML: the renderer falls back to HTML parsing too.
    doc = parser.parseFromString(markup, 'text/html')
    asHtml = true
  }
  sanitizeDocument(doc)
  return asHtml ? `<!DOCTYPE html>${doc.documentElement.outerHTML}` : new XMLSerializer().serializeToString(doc)
}
