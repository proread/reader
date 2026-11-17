// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { sanitizeMarkup, sanitizeCss, isAllowedUrl, isDocumentType, SECTION_CSP } from './sanitize'

const X = 'application/xhtml+xml'
const page = (body: string, head = '') =>
  `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:svg="http://www.w3.org/2000/svg"><head><title>t</title>${head}</head><body>${body}</body></html>`
const clean = (body: string, head = '') => new DOMParser().parseFromString(sanitizeMarkup(page(body, head), X), X)

describe('sanitizeMarkup', () => {
  it('removes every script-bearing element, in any namespace', () => {
    const d = clean('<p>keep</p><script>x()</script><svg:svg><svg:script>y()</svg:script></svg:svg><object data="a.js"/><embed src="a.js"/><iframe src="x" srcdoc="&lt;script&gt;1&lt;/script&gt;"/>', '<script src="evil.js"/><base href="https://x/"/>')
    expect(d.querySelectorAll('script, object, embed, iframe, base').length).toBe(0)
    expect(d.getElementsByTagNameNS('http://www.w3.org/2000/svg', 'script').length).toBe(0)
    expect(d.querySelector('p')!.textContent).toBe('keep')
  })

  it('removes event handlers and other active attributes', () => {
    const d = clean('<h1 onclick="x()" ONMOUSEOVER="y()" id="h">t</h1><img src="blob:x" onerror="z()"/><form action="https://x/f"><button formaction="https://x/g">b</button></form><a href="ch2.xhtml" target="_top" ping="https://x/p">l</a>')
    const attrs = [...d.querySelectorAll('*')].flatMap((el) => [...el.attributes].map((a) => a.name.toLowerCase()))
    expect(attrs.filter((a) => a.startsWith('on'))).toEqual([])
    expect(d.querySelector('form')!.hasAttribute('action')).toBe(false)
    expect(d.querySelector('button')!.hasAttribute('formaction')).toBe(false)
    expect(d.querySelector('a')!.getAttribute('href')).toBe('ch2.xhtml')
    expect(d.querySelector('a')!.hasAttribute('target')).toBe(false)
    expect(d.querySelector('a')!.hasAttribute('ping')).toBe(false)
    expect(d.querySelector('#h')).not.toBeNull()
  })

  it('drops dangerous link schemes and remote resources; keeps in-book and web links', () => {
    const d = clean(`
      <a id="js" href="javascript:alert(1)">x</a><a id="js2" href=" JaVa&#9;Script:alert(1)">x</a><a id="file" href="file:///etc/passwd">x</a>
      <a id="custom" href="proread-file://local/x">x</a><a id="data" href="data:text/html,x">x</a>
      <a id="web" href="https://example.com/">x</a><a id="mail" href="mailto:a@b.c">x</a><a id="rel" href="ch2.xhtml#s">x</a><a id="frag" href="#s">x</a>
      <img id="remote" src="https://t.example/p.gif"/><img id="blob" src="blob:proread-reader://app/1"/><img id="datai" src="data:image/png;base64,AAAA"/><img id="datah" src="data:text/html,x"/>
      <img id="set" srcset="https://t.example/a.png 1x, b.png 2x"/><video id="v" poster="https://t.example/p.jpg"/>
      <svg:svg><svg:use id="use" href="https://t.example/s.svg#a"/><svg:image id="simg" href="https://t.example/i.png"/></svg:svg>`)
    const href = (id: string) => d.getElementById(id)?.getAttribute('href') ?? null
    const src = (id: string) => d.getElementById(id)?.getAttribute('src') ?? null
    expect([href('js'), href('js2'), href('file'), href('custom'), href('data')]).toEqual([null, null, null, null, null])
    expect([href('web'), href('mail'), href('rel'), href('frag')]).toEqual(['https://example.com/', 'mailto:a@b.c', 'ch2.xhtml#s', '#s'])
    expect([src('remote'), src('blob'), src('datai'), src('datah')]).toEqual([null, 'blob:proread-reader://app/1', 'data:image/png;base64,AAAA', null])
    expect(d.getElementById('set')!.hasAttribute('srcset')).toBe(false)
    expect(d.getElementById('v')!.hasAttribute('poster')).toBe(false)
    expect([href('use'), href('simg')]).toEqual([null, null])
  })

  it('removes meta refresh and non-stylesheet links; keeps stylesheets', () => {
    const d = clean('<p/>', '<meta http-equiv="refresh" content="0;url=https://x/"/><link rel="stylesheet" href="blob:x"/><link rel="prefetch" href="https://x/"/><link rel="import" href="https://x/"/><meta http-equiv="Content-Security-Policy" content="script-src *"/>')
    expect([...d.querySelectorAll('link')].map((l) => l.getAttribute('rel'))).toEqual(['stylesheet'])
    expect(d.querySelector('meta[http-equiv="refresh"]')).toBeNull()
  })

  it("puts the section's own policy first in head, replacing any the book supplied", () => {
    const d = clean('<p/>', '<meta http-equiv="Content-Security-Policy" content="script-src *"/>')
    const metas = [...d.querySelectorAll('meta[http-equiv]')]
    expect(metas.length).toBe(1)
    expect(metas[0].getAttribute('content')).toBe(SECTION_CSP)
    expect(d.querySelector('head')!.firstElementChild).toBe(metas[0])
  })

  it('adds a head when the document has none, and survives malformed XHTML', () => {
    const noHead = sanitizeMarkup('<html xmlns="http://www.w3.org/1999/xhtml"><body><p>x</p></body></html>', X)
    expect(noHead).toContain(SECTION_CSP)
    const broken = sanitizeMarkup('<html><body><p>unclosed<script>x()</script><br></body></html>', X)
    expect(broken).not.toContain('<script')
    expect(broken).toContain('unclosed')
    expect(broken).toContain(SECTION_CSP)
  })

  it('cleans inline CSS in style elements and attributes', () => {
    const d = clean('<p style="background:url(https://t.example/b.png);color:red">x</p>', '<style>@import url("https://t.example/i.css"); p { background: url(blob:x) }</style>')
    expect(d.querySelector('style')!.textContent).not.toContain('t.example')
    expect(d.querySelector('style')!.textContent).toContain('url(blob:x)')
    expect(d.querySelector('p')!.getAttribute('style')).toBe('background:url("");color:red')
  })

  it('leaves the committed hostile chapter with nothing active', async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(__dirname, '../../../../e2e/fixtures/epub-corpus/synthetic/hostile-script.epub')))
    const out = sanitizeMarkup(await zip.file('OEBPS/ch1.xhtml')!.async('string'), X)
    for (const bad of ['<script', 'onclick', 'onerror', 'onload', 'javascript:', 'file:///', 'srcdoc', 'proread-file://', 'example.invalid', '<iframe', '<object', '<embed', 'http-equiv="refresh"']) {
      expect(out.toLowerCase(), bad).not.toContain(bad.toLowerCase())
    }
    expect(out).toContain('ordinary text that should still render')
    expect(out).toContain('https://example.com/')
  })
})

describe('sanitizeCss', () => {
  it('removes remote @import and url(), keeps in-book ones', () => {
    const css = `@import url("https://x.example/a.css");\n@import "https://x.example/b.css" screen;\n@import url(blob:local);\n@font-face { src: url('blob:font') }\nbody { background: url( "https://x.example/bg.png" ) no-repeat; cursor: url(data:image/png;base64,AA), auto }`
    const out = sanitizeCss(css)
    expect(out).not.toContain('x.example')
    expect(out).toContain('@import url(blob:local);')
    expect(out).toContain("url('blob:font')")
    expect(out).toContain('url("") no-repeat')
    expect(out).toContain('url(data:image/png;base64,AA)')
  })
})

describe('helpers', () => {
  it('isAllowedUrl ignores whitespace tricks in the scheme', () => {
    expect(isAllowedUrl('java\tscript:alert(1)', false)).toBe(false)
    expect(isAllowedUrl('\u0001javascript:alert(1)', false)).toBe(false)
    expect(isAllowedUrl('chapter.xhtml', false)).toBe(true)
    expect(isAllowedUrl('https://x/', true)).toBe(false)
  })
  it('isDocumentType', () => {
    expect([X, 'text/html; charset=utf-8', 'image/svg+xml', 'text/css', 'image/png'].map(isDocumentType)).toEqual([true, true, true, false, false])
  })
})
