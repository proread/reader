// E2E: links inside a chapter never navigate the app away.
//
// From a user's logs: clicking a book's contents entry or an endnote tried to
// load file:///…/app.asar/out/renderer/part001.xhtml, which does not exist, so
// the window died with ERR_FILE_NOT_FOUND and needed a restart.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

function findOneEpub(dir, depth = 0) {
  if (depth > 3) return null
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return null }
  for (const e of entries) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { const found = findOneEpub(p, depth + 1); if (found) return found }
    else if (/\.epub$/i.test(e.name) && !e.name.startsWith('.')) return p
  }
  return null
}

async function main() {
  const corpus = process.env.EPUB_CORPUS ||
    path.join(os.homedir(), 'Documents/Books')
  const src = findOneEpub(corpus)
  assert.ok(src, `no EPUB found under ${corpus}`)

  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-links-'))
  fs.copyFileSync(src, path.join(rootDir, 'book.epub'))

  let app
  try {
    app = await electron.launch({
      cwd: path.resolve(__dirname, '..'), args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('book.epub', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })

    const idx = path.join(rootDir, '.proread', 'indexes')
    const deadline = Date.now() + 180000
    while (Date.now() < deadline) {
      if (fs.existsSync(idx) && fs.readdirSync(idx).some((h) => fs.existsSync(path.join(idx, h, 'blocks.json')))) break
      await new Promise((r) => setTimeout(r, 500))
    }
    await page.getByText('book.epub', { exact: true }).first().click()
    await page.waitForTimeout(4000)

    const appUrl = page.url()

    // Walk chapters until one has a link to another file in the book.
    let clicked = null
    for (let i = 0; i < 12 && !clicked; i++) {
      clicked = await page.evaluate(() => {
        const links = Array.from(document.querySelectorAll('div.epub-content a[href]'))
        const target = links.find((a) => {
          const href = a.getAttribute('href') || ''
          return href && !href.startsWith('#') && !/^(https?:|mailto:)/i.test(href)
        })
        if (!target) return null
        target.scrollIntoView({ block: 'center' })
        const href = target.getAttribute('href')
        target.click()
        return href
      })
      if (!clicked) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(900) }
    }
    assert.ok(clicked, 'no internal link found in the first 12 chapters')
    console.log(`Step 1: clicked an internal link (${clicked})`)

    await page.waitForTimeout(2500)
    assert.equal(page.url(), appUrl, `the app navigated away to ${page.url()}`)
    assert.ok(await page.locator('div.epub-content').count() > 0, 'the reader was destroyed')
    assert.ok(await page.locator('div.chunk').count() > 0, 'chapter content disappeared')
    console.log('Step 2: the app stayed put and the reader still works')

    console.log('\n✓ EPUB internal links passed!')
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
