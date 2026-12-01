// E2E: PDFs need nothing from the internet, and text in CID fonts is read.
//
// - With the app's network cut, a PDF opens and has its text layer (the
//   pdf.js worker used to be fetched from unpkg.com, so PDFs failed offline).
// - Japanese text in a non-embedded CID font, which pdf.js can only decode
//   with its bundled character maps (UniJIS-UCS2-H), appears in the viewer's
//   text layer (selectable, highlightable) and in the search index; pdf.js
//   doesn't complain about missing cMap / standard-font data.
//
// Run after `npx electron-vite build`:  node e2e/pdf-offline.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

/** "あいう" in KozMinPr6N (not embedded) via UniJIS-UCS2-H, then a Helvetica line. */
function cjkPdf() {
  const c = 'BT /F1 24 Tf 72 720 Td <304230443046> Tj ET BT /F2 24 Tf 72 680 Td (Latin line OK) Tj ET'
  const o = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 8 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${c.length} >>\nstream\n${c}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /KozMinPr6N-Regular /Encoding /UniJIS-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KozMinPr6N-Regular /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 6 >> /FontDescriptor 7 0 R /DW 1000 >>',
    '<< /Type /FontDescriptor /FontName /KozMinPr6N-Regular /Flags 4 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let s = '%PDF-1.4\n'
  const off = []
  o.forEach((x, i) => { off.push(Buffer.byteLength(s, 'latin1')); s += `${i + 1} 0 obj\n${x}\nendobj\n` })
  const xr = Buffer.byteLength(s, 'latin1')
  s += `xref\n0 ${o.length + 1}\n0000000000 65535 f \n` + off.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')
  return s + `trailer\n<< /Size ${o.length + 1} /Root 1 0 R >>\nstartxref\n${xr}\n%%EOF\n`
}

function indexText(rootDir) {
  try {
    const dir = path.join(rootDir, '.proread', 'indexes')
    for (const h of fs.readdirSync(dir)) {
      const f = path.join(dir, h, 'searchable_index.txt')
      if (fs.existsSync(f)) return fs.readFileSync(f, 'utf8')
    }
  } catch {}
  return ''
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-pdf-offline-'))
  fs.writeFileSync(path.join(rootDir, 'japanese.pdf'), cjkPdf(), 'binary')
  const userData = freshUserData()
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  let page
  const warnings = []
  try {
    // No network for the whole app: every request goes to a dead proxy.
    await app.evaluate(async ({ session }) => { await session.defaultSession.setProxy({ proxyRules: 'http://127.0.0.1:9' }) })
    page = await app.firstWindow()
    page.on('console', (m) => { if (/cMap|standardFontData|fake worker|Failed to load PDF/i.test(m.text())) warnings.push(m.text()) })
    await page.getByText('japanese.pdf', { exact: true }).first().click()

    // ---- 1. Opens offline, with its text layer -------------------------------
    await page.waitForFunction(() => (document.querySelector('.react-pdf__Page__textContent')?.textContent || '').includes('Latin line OK'), null, { timeout: 20000 })
    assert.equal(await page.locator('[data-testid="pdf-page"] canvas').count() > 0, true, 'the page rendered')
    console.log('1. with no network, the PDF opens and has its text layer')

    // ---- 2. CID-font Japanese is in the text layer and the index -------------
    const layer = await page.evaluate(() => document.querySelector('.react-pdf__Page__textContent')?.textContent || '')
    assert.ok(layer.includes('あいう'), `Japanese in the text layer (got ${JSON.stringify(layer.slice(0, 60))})`)
    const dl = Date.now() + 20000
    while (Date.now() < dl && !/Latin line OK/.test(indexText(rootDir))) await sleep(300)
    const idx = indexText(rootDir)
    assert.ok(/Latin line OK/.test(idx), 'the PDF was indexed')
    assert.ok(/あいう/.test(idx), 'Japanese in the search index')
    console.log('2. Japanese in a CID font is selectable and searchable (text layer and index)')

    // ---- 3. pdf.js had everything it needed ----------------------------------
    assert.deepEqual(warnings, [], `pdf.js warnings: ${warnings.join(' | ')}`)
    console.log('3. no missing worker / cMap / standard-font data')

    console.log('\nPASS pdf-offline')
  } catch (err) {
    console.error(err)
    if (page) await page.screenshot({ path: path.join(APP, 'test-results', 'pdf-offline-failure.png') }).catch(() => {})
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().then(() => process.exit(process.exitCode || 0))
