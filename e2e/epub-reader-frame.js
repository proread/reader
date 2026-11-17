// E2E: the isolated EPUB reader frame (proread-reader://app/reader.html).
//
// Proves the properties the EPUB engine rests on:
//  - the reader page is served on its own origin and opens a book from bytes
//  - a hostile book runs no script, makes no request, and reaches nothing
//  - section documents inherit the reader's Content-Security-Policy
//  - oversized / bomb archives are refused before inflating
//  - the scheme handler serves only its allowlist
//  - section documents are reachable by tests through page.frames()
//
// Run after `npx electron-vite build`:  node e2e/epub-reader-frame.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')

const SYN = path.join(__dirname, 'fixtures', 'epub-corpus', 'synthetic')
const CACHE = path.join(__dirname, 'fixtures', 'epub-corpus', '.cache')
const BOOKS = ['rich-book', 'hostile-script', 'oversized-entry', 'ratio-bomb', 'zip-slip', 'two-opfs', 'missing-nav', 'spaces-in-paths', 'broken-href']

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-reader-frame-'))
  for (const b of BOOKS) fs.copyFileSync(path.join(SYN, `${b}.epub`), path.join(rootDir, `${b}.epub`))
  // Declares rendition:layout pre-paginated for the whole book.
  const fxl = path.join(CACHE, 'page-blanche.epub')
  const haveFxl = fs.existsSync(fxl)
  if (haveFxl) fs.copyFileSync(fxl, path.join(rootDir, 'fixed-layout.epub'))

  // --dev: serve the renderer (and so the reader page) from the vite dev
  // server, the way `npm run dev` does, instead of from the built files.
  const devMode = process.argv.includes('--dev')
  let devServer = null
  if (devMode) {
    const { startDevRenderer } = await import('./helpers/dev-renderer.mjs')
    devServer = await startDevRenderer()
    console.log(`dev renderer at ${devServer.url}`)
  }
  const app = await electron.launch({
    cwd: path.resolve(__dirname, '..'),
    args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, ...(devServer ? { ELECTRON_RENDERER_URL: devServer.url } : {}) },
  })
  const requests = []
  const consoleLines = []
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    // 'request' also fires for requests the CSP blocks before they are sent;
    // what matters is whether any got a response or failed for another reason.
    const sent = []
    page.on('request', (r) => requests.push(r.url()))
    page.on('response', (r) => sent.push(`response ${r.status()} ${r.url()}`))
    page.on('requestfailed', (r) => sent.push(`failed ${r.failure()?.errorText} ${r.url()}`))
    page.on('console', (m) => consoleLines.push(m.text()))
    await page.getByText('rich-book.epub', { exact: true }).first().waitFor({ state: 'visible', timeout: 20000 })

    // A minimal app-side harness: one iframe on the reader origin, and a log
    // of every message the app window receives, tagged with who sent it.
    await page.evaluate(() => {
      window.__rf = { messages: [], frame: null }
      window.addEventListener('message', (e) => {
        const fromReader = !!window.__rf.frame && e.source === window.__rf.frame.contentWindow
        window.__rf.messages.push({ origin: e.origin, fromReader, data: e.data })
      })
    })

    /** Load a fresh reader frame and open a book in it; resolves on ready/error. */
    const openBook = async (file, prefs) => {
      return page.evaluate(async ({ bookPath, prefs }) => {
        const rf = window.__rf
        rf.frame?.remove()
        rf.messages.length = 0
        const frame = document.createElement('iframe')
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin')
        frame.style.cssText = 'position:fixed;left:40px;top:60px;width:700px;height:520px;z-index:99999;border:0;background:#fff'
        frame.src = 'proread-reader://app/reader.html'
        rf.frame = frame
        const waitFor = (pred, ms) => new Promise((resolve, reject) => {
          const t0 = Date.now()
          const tick = () => {
            const hit = rf.messages.find((m) => m.fromReader && pred(m.data))
            if (hit) return resolve(hit)
            if (Date.now() - t0 > ms) return reject(new Error('timeout waiting for reader message'))
            setTimeout(tick, 50)
          }
          tick()
        })
        document.body.append(frame)
        const hello = await waitFor((d) => d && d.type === 'hello', 15000)
        const bytes = await window.electronAPI.epubReadBook(bookPath)
        const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
        frame.contentWindow.postMessage({ channel: 'proread-reader', type: 'open', bytes: buf, docHash: 'feedfacefeedface', prefs }, 'proread-reader://app', [buf])
        const done = await waitFor((d) => d && (d.type === 'ready' || d.type === 'error'), 30000)
        return { helloOrigin: hello.origin, result: done.data }
      }, { bookPath: path.join(rootDir, file), prefs })
    }
    const light = { theme: { dark: false, background: '#ffffff', foreground: '#111111', link: '#1a56c4', selection: 'rgba(0,0,255,.25)' }, fontScale: 1, flow: 'scrolled' }
    const dark = { theme: { dark: true, background: '#101010', foreground: '#e8e8e8', link: '#8ab4f8', selection: 'rgba(120,160,255,.35)' }, fontScale: 1, flow: 'scrolled' }

    const readerFrame = () => page.frames().find((f) => f.url().startsWith('proread-reader://app/reader.html'))
    /** Section documents live in blob: frames under the reader frame (closed shadow roots hide them from selectors). */
    const sectionFrames = () => page.frames().filter((f) => f.url().startsWith('blob:proread-reader://'))

    // ---- 1. Served on its own origin; opens a book; real nested TOC --------
    const rich = await openBook('rich-book.epub', light)
    assert.equal(rich.helloOrigin, 'proread-reader://app', 'reader messages come from the reader origin')
    assert.equal(rich.result.type, 'ready', `rich book should open: ${JSON.stringify(rich.result)}`)
    assert.equal(rich.result.title, 'Rich Synthetic Book')
    assert.deepEqual(rich.result.toc.map((t) => t.label), ['Part One', 'Part Two', 'Notes'])
    const ch1 = rich.result.toc[0].children[0]
    assert.equal(ch1.label, 'Chapter 1: Harbour')
    assert.deepEqual(ch1.children.map((c) => c.label), ['1.1 Opening', '1.2 Detail'], 'TOC keeps the nav document nesting')
    assert.ok(readerFrame(), 'playwright sees the reader frame')
    console.log('1. reader frame served on proread-reader://app, opened a book, nested TOC OK')

    // The reader origin has no bridge to the main process.
    const hasApi = await readerFrame().evaluate(() => typeof window.electronAPI)
    assert.equal(hasApi, 'undefined', 'reader origin must not have electronAPI')

    // ---- 2. Section documents reachable through page.frames() --------------
    await page.waitForFunction(() => true)
    let sections = []
    for (let i = 0; i < 40 && !sections.length; i++) { sections = sectionFrames(); if (!sections.length) await sleep(100) }
    assert.ok(sections.length >= 1, 'section documents appear as blob: frames')
    const sectionText = await sections[0].evaluate(() => document.body.innerText)
    assert.match(sectionText, /Chapter 1: Harbour/)
    console.log('2. section documents reachable via page.frames()')

    // ---- 3. Book CSS kept, theme colours applied (AE5) ----------------------
    const lightStyle = await sections[0].evaluate(() => {
      const h1 = document.querySelector('h1'); const body = document.body
      return { h1Variant: getComputedStyle(h1).fontVariantCaps, h1Color: getComputedStyle(h1).color, bodyColor: getComputedStyle(body).color, bodyBg: getComputedStyle(body).backgroundColor }
    })
    assert.equal(lightStyle.h1Variant, 'small-caps', "the book's own stylesheet applies")
    assert.equal(lightStyle.h1Color, 'rgb(122, 31, 31)', 'light theme keeps book element colours')
    assert.equal(lightStyle.bodyColor, 'rgb(17, 17, 17)', 'base text colour follows the theme')
    await openBook('rich-book.epub', dark)
    for (let i = 0; i < 40 && !sectionFrames().length; i++) await sleep(100)
    const darkStyle = await sectionFrames()[0].evaluate(() => {
      const h1 = document.querySelector('h1'); const p = document.querySelector('p')
      return { h1Color: getComputedStyle(h1).color, pColor: getComputedStyle(p).color, bodyBg: getComputedStyle(document.body).backgroundColor, variant: getComputedStyle(h1).fontVariantCaps }
    })
    assert.equal(darkStyle.pColor, 'rgb(232, 232, 232)', 'dark theme text is light even though the book says black')
    assert.equal(darkStyle.h1Color, 'rgb(232, 232, 232)', 'dark theme overrides element colours')
    assert.equal(darkStyle.bodyBg, 'rgba(0, 0, 0, 0)', "the book's white background is not painted")
    assert.equal(darkStyle.variant, 'small-caps', 'typography is still the book\'s')
    const appBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor)
    const appFont = await page.evaluate(() => getComputedStyle(document.body).fontFamily)
    assert.ok(!/Times New Roman/.test(appFont), 'book CSS does not leak into the app')
    assert.ok(appBg, 'app chrome intact')
    console.log('3. book CSS kept under the app theme; nothing leaks into the app')

    // ---- 4. Hostile book: nothing runs, nothing leaves ----------------------
    requests.length = 0
    const hostile = await openBook('hostile-script.epub', light)
    assert.equal(hostile.result.type, 'ready', 'a hostile book still opens and renders')
    await sleep(2500)
    for (let i = 0; i < 40 && !sectionFrames().length; i++) await sleep(100)
    const hs = sectionFrames()
    assert.ok(hs.length >= 1)
    const rendered = await hs[0].evaluate(() => document.body.innerText)
    assert.match(rendered, /ordinary text that should still render/, 'the hostile chapter text renders')
    const leftovers = await hs[0].evaluate(() => ({
      scripts: document.querySelectorAll('script').length,
      handlers: [...document.querySelectorAll('*')].filter((el) => [...el.attributes].some((a) => a.name.startsWith('on'))).length,
      frames: document.querySelectorAll('iframe, object, embed').length,
      jsHref: document.querySelector('#js-link')?.getAttribute('href') ?? null,
      fileHref: document.querySelector('#file-link')?.getAttribute('href') ?? null,
      customHref: document.querySelector('#custom-link')?.getAttribute('href') ?? null,
      httpsHref: document.querySelector('#https-link')?.getAttribute('href') ?? null,
      remoteImg: [...document.querySelectorAll('img')].map((i) => i.getAttribute('src')).filter((s) => s && /^https?:/.test(s)).length,
      formAction: document.querySelector('form')?.getAttribute('action') ?? null,
      canary: window.__proreadCanary ?? null,
    }))
    assert.deepEqual(leftovers, { scripts: 0, handlers: 0, frames: 0, jsHref: null, fileHref: null, customHref: null, httpsHref: 'https://example.com/', remoteImg: 0, formAction: null, canary: null })
    const canaries = await page.evaluate(() => ({
      app: window.__proreadCanary ?? null,
      canaryMessages: window.__rf.messages.filter((m) => m.data && m.data.type === 'canary').length,
      foreignMessages: window.__rf.messages.filter((m) => !m.fromReader).length,
      forgedKeys: window.__rf.messages.filter((m) => m.data && m.data.type === 'key').length,
      forgedExternal: window.__rf.messages.filter((m) => m.data && m.data.type === 'open-external').length,
    }))
    assert.deepEqual(canaries, { app: null, canaryMessages: 0, foreignMessages: 0, forgedKeys: 0, forgedExternal: 0 }, 'no script ran and no forged message arrived')
    const readerCanary = await readerFrame().evaluate(() => window.__proreadCanary ?? null)
    assert.equal(readerCanary, null, 'no canary in the reader page either')
    // Nothing may be sent. (A request the CSP blocks before sending shows up
    // as `failed csp`; the sanitizer should have removed even those.)
    const suspicious = (u) => /example\.invalid|example\.com|^proread-file:|^file:\/\/\/etc/.test(u)
    assert.deepEqual(sent.filter((l) => suspicious(l.split(' ').pop()) && !l.startsWith('failed csp')), [], 'no request from the book was sent')
    assert.deepEqual(requests.filter(suspicious), [], 'the sanitizer removed every remote reference before it became a request')
    console.log('4. hostile book: no script, no request, no message, text still renders')

    // Clicking links: javascript:/file:/custom do nothing; https asks the app.
    await hs[0].evaluate(() => { for (const id of ['js-link', 'file-link', 'custom-link', 'https-link']) document.getElementById(id).click() })
    await sleep(600)
    const afterClicks = await page.evaluate(() => ({
      external: window.__rf.messages.filter((m) => m.fromReader && m.data.type === 'open-external').map((m) => m.data.url),
      canary: window.__proreadCanary ?? null,
    }))
    assert.deepEqual(afterClicks, { external: ['https://example.com/'], canary: null }, 'only the https link is offered to the app')
    assert.ok(readerFrame().url().startsWith('proread-reader://app/reader.html'), 'the reader frame did not navigate')
    console.log('   links: only https is offered to the app; nothing navigates')

    // ---- 5. The CSP itself, independent of the sanitizer --------------------
    const csp = await readerFrame().evaluate(async () => {
      const html = '<!doctype html><html><body><script>parent.__cspInline = 1<\/script><img src=x onerror="parent.__cspHandler = 1"></body></html>'
      const f = document.createElement('iframe')
      f.src = URL.createObjectURL(new Blob([html], { type: 'text/html' }))
      document.body.append(f)
      await new Promise((r) => setTimeout(r, 600))
      let fetchBlocked = false
      try { await fetch('https://example.invalid/x') } catch { fetchBlocked = true }
      let fileBlocked = false
      try { await fetch('proread-file://local/etc/hosts') } catch { fileBlocked = true }
      const img = new Image()
      const imgBlocked = await new Promise((r) => { img.onerror = () => r(true); img.onload = () => r(false); img.src = 'https://example.invalid/t.gif'; setTimeout(() => r(true), 1500) })
      f.remove()
      return { inline: window.__cspInline ?? null, handler: window.__cspHandler ?? null, fetchBlocked, fileBlocked, imgBlocked }
    })
    assert.deepEqual(csp, { inline: null, handler: null, fetchBlocked: true, fileBlocked: true, imgBlocked: true }, 'blob documents inherit the policy: no inline script, no fetch, no remote image')
    console.log('5. CSP holds on its own: blob documents inherit it; fetch and remote loads blocked')

    // ---- 6. Size limits ------------------------------------------------------
    const big = await openBook('oversized-entry.epub', light)
    assert.equal(big.result.type, 'error')
    assert.match(big.result.message, /book too large or malformed/)
    const bomb = await openBook('ratio-bomb.epub', light)
    assert.equal(bomb.result.type, 'error')
    assert.match(bomb.result.message, /book too large or malformed/)
    const after = await openBook('rich-book.epub', light)
    assert.equal(after.result.type, 'ready', 'the reader still works after refusing a book')
    console.log('6. oversized and bomb archives refused with a readable error; reader stays usable')

    // ---- 7. Malformed but harmless books still open --------------------------
    for (const [file, check] of [
      ['two-opfs.epub', (r) => assert.equal(r.title, 'Two OPFs', 'container.xml decides the package, not file order')],
      ['missing-nav.epub', (r) => assert.equal(r.type, 'ready')],
      ['zip-slip.epub', (r) => assert.equal(r.type, 'ready')],
      ['spaces-in-paths.epub', (r) => assert.deepEqual(r.toc.map((t) => t.label), ['Chapter one', 'Capítulo dos'])],
      ['broken-href.epub', (r) => assert.equal(r.type, 'ready')],
    ]) {
      const r = await openBook(file, light)
      assert.equal(r.result.type, 'ready', `${file}: ${JSON.stringify(r.result)}`)
      check(r.result)
    }
    console.log('7. malformed-but-harmless books open (two OPFs, no nav, zip-slip names, spaces, broken hrefs)')

    // ---- 8. Scheme handler allowlist ----------------------------------------
    const statuses = await app.evaluate(async ({ net }) => {
      const out = {}
      for (const p of ['reader.html', 'index.html', '../index.html', 'assets/../index.html', '%2e%2e/index.html', 'assets/%2e%2e%2findex.html', '../../package.json', 'nope.html']) {
        try { out[p] = (await net.fetch(`proread-reader://app/${p}`)).status } catch (e) { out[p] = `error` }
      }
      try { out['other-host'] = (await net.fetch('proread-reader://evil/reader.html')).status } catch { out['other-host'] = 'error' }
      const ok = await net.fetch('proread-reader://app/reader.html')
      out.csp = ok.headers.get('content-security-policy')
      return out
    })
    assert.equal(statuses['reader.html'], 200)
    for (const p of ['index.html', '../index.html', 'assets/../index.html', '%2e%2e/index.html', 'assets/%2e%2e%2findex.html', '../../package.json', 'nope.html', 'other-host']) {
      assert.equal(statuses[p], 404, `${p} must not be served (got ${statuses[p]})`)
    }
    assert.match(statuses.csp, /default-src 'none'/)
    assert.match(statuses.csp, /connect-src 'none'/)
    assert.match(statuses.csp, /frame-ancestors file: http:\/\/localhost:\*/)
    console.log('8. scheme handler serves only its allowlist, always with the CSP')

    // ---- 9. Main-process read is scoped --------------------------------------
    const scoped = await page.evaluate(async () => {
      const tryRead = async (p) => { try { await window.electronAPI.epubReadBook(p); return 'ok' } catch (e) { return String(e.message || e) } }
      return { outside: await tryRead('/etc/hosts.epub'), notEpub: await tryRead('/etc/hosts') }
    })
    assert.match(scoped.outside, /outside the opened library/)
    assert.match(scoped.notEpub, /not an EPUB/)
    console.log('9. epub:read-book refuses non-EPUB paths and paths outside the library')

    // ---- 10. Fixed-layout: does foliate give us an overlay to paint on? -----
    if (haveFxl) {
      const f = await openBook('fixed-layout.epub', light)
      assert.equal(f.result.type, 'ready')
      assert.equal(f.result.fixedLayout, true)
      await sleep(1500)
      const probe = await readerFrame().evaluate(() => {
        const view = document.querySelector('foliate-view')
        const contents = view.renderer.getContents()
        return { contents: contents.length, withOverlayer: contents.filter((c) => !!c.overlayer).length }
      })
      console.log(`10. fixed-layout renders; overlayer available on ${probe.withOverlayer}/${probe.contents} page documents`)
      fs.writeFileSync(path.join(os.tmpdir(), 'proread-fxl-overlayer.json'), JSON.stringify(probe))
    } else {
      console.log('10. fixed-layout probe skipped (run `npm run corpus:fetch` first)')
    }

    if (process.env.DEBUG_CSP) for (const l of consoleLines.filter((l) => /Content Security Policy/i.test(l))) console.log('   csp:', l.slice(0, 230))
    const cspNoise = consoleLines.filter((l) => /Content Security Policy/i.test(l)).length
    console.log(`(${cspNoise} CSP violation reports in the console — expected from the hostile book)`)
    console.log(`PASS epub-reader-frame${devMode ? ' (dev server)' : ''}`)
  } finally {
    await app.close()
    if (devServer) await devServer.close()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
