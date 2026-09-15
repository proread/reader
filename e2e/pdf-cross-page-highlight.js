// E2E: a highlight whose selection crosses a PAGE boundary must paint on
// both pages — including when the index has running-head / page-number
// blocks sitting between the body paragraphs at the seam (the normal case
// in real books).
//
// Regression: blocksForAnnotation consumed the quote strictly
// block-by-block; the header/page-number blocks between page N's last body
// block and page N+1's first body block don't match the quote sequence, so
// the walk stopped at the seam and only page N's portion painted.
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

const P1A = 'Ratios are always the best place to start an examination of a firm.'
const P1B = 'They are used in many ways and are used by the capital market too.'
const P2 = 'Suppose that PIPES continues to grow as it has but decides to change its policy.'

function escapePdfText(text) { return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') }
function buildPdf() {
  const objects = new Map()
  objects.set(1, '<< /Type /Catalog /Pages 2 0 R >>')
  objects.set(2, '<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>')
  const c1 = ['BT /F1 12 Tf 72 118 Td', `(${escapePdfText(P1A)}) Tj`, '0 -18 Td', `(${escapePdfText(P1B)}) Tj`, 'ET'].join('\n')
  const c2 = ['BT /F1 12 Tf 72 720 Td', `(${escapePdfText(P2)}) Tj`, 'ET'].join('\n')
  objects.set(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>')
  objects.set(4, `<< /Length ${Buffer.byteLength(c1, 'utf8')} >>\nstream\n${c1}\nendstream`)
  objects.set(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  objects.set(6, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 7 0 R >>')
  objects.set(7, `<< /Length ${Buffer.byteLength(c2, 'utf8')} >>\nstream\n${c2}\nendstream`)
  let pdf = '%PDF-1.4\n'
  const offsets = [0]
  for (let id = 1; id <= 7; id++) { offsets[id] = Buffer.byteLength(pdf, 'utf8'); pdf += `${id} 0 obj\n${objects.get(id)}\nendobj\n` }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8')
  pdf += 'xref\n0 8\n0000000000 65535 f \n'
  for (let id = 1; id <= 7; id++) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`
  pdf += `trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return pdf
}

function createFixture() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-xpage-'))
  const pdfPath = path.join(rootDir, 'p.pdf')
  fs.writeFileSync(pdfPath, buildPdf(), 'binary')
  const stat = fs.statSync(pdfPath)
  const fd = fs.openSync(pdfPath, 'r')
  const buf = Buffer.alloc(Math.min(65536, stat.size))
  fs.readSync(fd, buf, 0, buf.length, 0)
  fs.closeSync(fd)
  const hash = crypto.createHash('sha256').update(buf).update(String(stat.size)).digest('hex').slice(0, 16)
  const indexDir = path.join(rootDir, '.proread', 'indexes', hash)
  fs.mkdirSync(indexDir, { recursive: true })
  // Body blocks with running-head + page-number junk blocks between them at
  // the page seam — exactly how real book indexes look.
  fs.writeFileSync(path.join(indexDir, 'blocks.json'), JSON.stringify([
    { blockId: 'pdf-block-0', page: 1, bbox: [0.1, 0.83, 0.8, 0.06], text: `${P1A} ${P1B}` },
    { blockId: 'pdf-block-1', page: 2, bbox: [0.1, 0.02, 0.5, 0.02], text: 'Pro Forma Forecasts (PIPES-B)' },
    { blockId: 'pdf-block-2', page: 2, bbox: [0.85, 0.02, 0.05, 0.02], text: '29' },
    { blockId: 'pdf-block-3', page: 2, bbox: [0.1, 0.08, 0.8, 0.04], text: P2 },
  ]))
  fs.writeFileSync(path.join(indexDir, 'metadata.json'), JSON.stringify({
    title: 'p', pageCount: 2, indexedAt: new Date().toISOString(),
    fileHash: hash, fileMtime: stat.mtimeMs, filePath: pdfPath, indexerVersion: require('./helpers/indexer-version')(),
  }))
  return { rootDir, pdfPath, hash }
}

async function main() {
  const { rootDir, pdfPath } = createFixture()
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })
  const cli = path.join(appDir, 'resources', 'proread.cjs')
  const { execFileSync } = require('node:child_process')

  // Seed a highlight whose quote spans page 1's paragraph into page 2's —
  // written via the CLI (same file format the in-app capture writes), so the
  // test isolates RENDER-side multi-page coverage from capture mechanics.
  // Quote starts on the start block's SECOND line — the page-1 band must
  // cover just that line, not the whole two-line block bbox.
  execFileSync('node', [cli, 'notes', 'add', '--file', pdfPath, '--block', 'pdf-block-0',
    '--quote', `${P1B} ${P2}`], { encoding: 'utf-8' })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir }
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('p.pdf', { exact: true }).first().click()
    await page.getByTestId('pdf-file-name').waitFor({ state: 'visible', timeout: 15000 })
    await page.waitForTimeout(2500)

    // Bands must exist on BOTH pages' body blocks.
    await page.waitForFunction(() => {
      const hls = Array.from(document.querySelectorAll('[data-testid="pdf-annotation-highlight"]'))
      const pagesWithBands = new Set(hls.map(h => h.closest('[data-testid="pdf-page"]')?.getAttribute('data-page')))
      return pagesWithBands.has('1') && pagesWithBands.has('2')
    }, undefined, { timeout: 15000 })
    console.log('Step 1: highlight bands painted on both pages')

    // Tightness: the page-1 band hugs only the quoted second line, not the
    // whole two-line block bbox (which used to be the fallback because the
    // full multi-page quote can never match inside one page's text layer).
    await page.waitForFunction(() => {
      const band = Array.from(document.querySelectorAll('[data-testid="pdf-annotation-highlight"]'))
        .find(h => h.closest('[data-testid="pdf-page"]')?.getAttribute('data-page') === '1')
      if (!band) return false
      const pageEl = band.closest('[data-testid="pdf-page"]')
      const blockH = 0.06 * pageEl.getBoundingClientRect().height
      return band.getBoundingClientRect().height < blockH * 0.75
    }, undefined, { timeout: 10000 })
    console.log('Step 2: page-1 band covers only the selected line, not the whole block')

    await page.screenshot({ path: path.join(artifactsDir, 'pdf-cross-page-highlight.png') })
    console.log('\n✓ Cross-page highlight e2e passed!')
  } catch (error) {
    if (page) {
      const debug = await page.evaluate(() => Array.from(document.querySelectorAll('[data-testid="pdf-annotation-highlight"]')).map(h => h.closest('[data-testid="pdf-page"]')?.getAttribute('data-page'))).catch(() => null)
      console.error('bands on pages:', debug)
      await page.screenshot({ path: path.join(artifactsDir, 'pdf-cross-page-highlight-failure.png'), fullPage: true }).catch(() => {})
    }
    throw error
  } finally {
    if (app) {
      await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    }
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
