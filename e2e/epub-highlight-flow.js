// E2E: the real EPUB flow — open a book, select text, hit Highlight, and see
// it painted in the text (and stay painted). Also checks the notes pane gives
// a per-highlight jump control for EPUB citations.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

function findOneEpub(dir, d = 0) {
  if (d > 4) return null
  let es = []
  try { es = fs.readdirSync(dir, { withFileTypes: true }) } catch { return null }
  for (const e of es) {
    if (e.name.startsWith('.')) continue
    const f = path.join(dir, e.name)
    if (e.isFile() && e.name.toLowerCase().endsWith('.epub')) return f
    if (e.isDirectory()) { const r = findOneEpub(f, d + 1); if (r) return r }
  }
  return null
}

async function main() {
  const corpus = process.env.EPUB_CORPUS ||
    path.join(os.homedir(), 'Documents/Books')
  const src = findOneEpub(corpus)
  assert.ok(src, `no EPUB found under ${corpus}`)
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-epubhl-'))
  fs.copyFileSync(src, path.join(rootDir, 'book.epub'))
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('book.epub', { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 })

    // Wait for indexing
    const idx = path.join(rootDir, '.proread', 'indexes')
    const dl = Date.now() + 180000
    while (Date.now() < dl) {
      if (fs.existsSync(idx) && fs.readdirSync(idx).some((h) => fs.existsSync(path.join(idx, h, 'blocks.json')))) break
      await new Promise((r) => setTimeout(r, 500))
    }
    await page.getByText('book.epub', { exact: true }).first().click()
    await page.waitForTimeout(4000)
    console.log('Step 1: book open and indexed')

    // Select a paragraph exactly as a reader would, then hit Highlight
    const selected = await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('div.chunk p'))
        .find((el) => (el.textContent || '').trim().length > 120)
      if (!p) return null
      const r = document.createRange()
      r.selectNodeContents(p)
      const s = window.getSelection()
      s.removeAllRanges()
      s.addRange(r)
      p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return (p.textContent || '').trim()
    })
    assert.ok(selected, 'no paragraph available to select')
    await page.getByText('Highlight', { exact: true }).first().click()
    console.log('Step 2: highlighted the selection')

    // It must appear in the text — and still be there a moment later, after
    // React re-applies the chapter HTML and async image rewriting runs.
    const mark = page.locator('mark[data-annotation-id]')
    // Must appear promptly — a highlight that takes seconds reads as broken.
    const t0 = Date.now()
    while (Date.now() - t0 < 20000 && (await mark.count()) === 0) {
      await new Promise((r) => setTimeout(r, 100))
    }
    const appearedMs = Date.now() - t0
    assert.ok(await mark.count() > 0, 'highlight never appeared')
    assert.ok(appearedMs < 3000, `highlight took ${appearedMs}ms to appear`)
    console.log(`  appeared in ${appearedMs}ms`)
    await page.waitForTimeout(3000)
    const persisted = await mark.count()
    assert.ok(persisted > 0, 'highlight disappeared after rendering settled')
    const color = await mark.first().getAttribute('data-annotation-color')
    assert.equal(color, 'yellow', `expected yellow, got ${color}`)
    await page.screenshot({ path: path.join(artifactsDir, 'epub-highlight-flow.png') })
    console.log(`Step 3: highlight visible in the book and persisted (${persisted} marks)`)

    // Notes pane: EPUB citations must render as a jump control
    await page.getByTestId('notes-toggle').first().click()
    await page.waitForTimeout(2000)
    const jump = page.getByTestId('twr-citation-button')
    await jump.first().waitFor({ state: 'visible', timeout: 15000 })
    assert.ok((await jump.count()) > 0, 'no per-highlight jump button in the notes pane')
    console.log('Step 4: notes pane shows a jump button per highlight')

    // And it navigates the book
    await jump.first().click()
    await page.waitForTimeout(2500)
    assert.ok((await mark.count()) > 0, 'book lost its highlight after jumping')
    console.log('Step 5: jump button navigates the book')

    // Deleting from the notes file removes it from the book, live
    const { execFileSync } = require('node:child_process')
    const cli = path.join(appDir, 'resources', 'proread.cjs')
    const bookPath = path.join(rootDir, 'book.epub')
    const listed = JSON.parse(execFileSync('node', [cli, 'notes', 'list', '--file', bookPath, '--json'], { encoding: 'utf-8' }))
    assert.equal(listed.annotations.length, 1, 'expected exactly one annotation')
    execFileSync('node', [cli, 'notes', 'delete', '--file', bookPath, '--id', listed.annotations[0].id], { encoding: 'utf-8' })
    const t1 = Date.now()
    while (Date.now() - t1 < 15000 && (await mark.count()) > 0) {
      await new Promise((r) => setTimeout(r, 200))
    }
    assert.equal(await mark.count(), 0, 'highlight remained after deletion')
    assert.equal(
      JSON.parse(execFileSync('node', [cli, 'notes', 'list', '--file', bookPath, '--json'], { encoding: 'utf-8' })).annotations.length,
      0, 'annotation not removed from the file'
    )
    console.log('Step 6: deleting from the notes file clears it from the book')

    // The Note button must open the editor popover. It used to call
    // window.prompt(), which Electron stubs out, so it silently saved an
    // empty note and looked like a dead button.
    const selected2 = await page.evaluate(() => {
      const p = Array.from(document.querySelectorAll('div.chunk p'))
        .find((el) => (el.textContent || '').trim().length > 120)
      if (!p) return null
      const r = document.createRange()
      r.selectNodeContents(p)
      const s = window.getSelection()
      s.removeAllRanges()
      s.addRange(r)
      p.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      return (p.textContent || '').trim()
    })
    assert.ok(selected2, 'no paragraph available for the Note flow')
    // A real click, so that an off-screen or covered toolbar fails the test.
    await page.locator('#selection-ask-menu button', { hasText: /^Note$/ }).click()
    const noteBox = page.getByPlaceholder(/note/i).first()
    await noteBox.waitFor({ state: 'visible', timeout: 8000 })
    await noteBox.fill('why this matters')
    await noteBox.blur()
    await page.waitForTimeout(1500)
    const saved = JSON.parse(
      execFileSync('node', [cli, 'notes', 'list', '--file', bookPath, '--json'], { encoding: 'utf-8' })
    ).annotations
    assert.equal(saved.length, 1, 'Note did not create exactly one annotation')
    assert.ok(
      (saved[0].note || '').includes('why this matters'),
      `note text was not saved, got: ${JSON.stringify(saved[0].note)}`
    )
    console.log('Step 7: Note opens the editor and saves the note text')

    // Moving the pointer onto the toolbar must not disturb the selection.
    // React re-applies dangerouslySetInnerHTML whenever that prop object
    // changes identity, so an unrelated re-render used to rebuild the chapter
    // and collapse the range out from under the reader.
    await page.keyboard.press('Escape')
    const pbox = await page.evaluate(() => {
      const ps = Array.from(document.querySelectorAll('div.chunk p'))
      const p = ps.find((el) => (el.textContent || '').trim().length > 120) || ps[0]
      p.scrollIntoView({ block: 'center' })
      const b = p.getBoundingClientRect()
      return { x: b.x, y: b.y, width: b.width }
    })
    await page.mouse.move(pbox.x + 6, pbox.y + 8)
    await page.mouse.down()
    await page.mouse.move(pbox.x + pbox.width - 20, pbox.y + 40, { steps: 12 })
    await page.mouse.up()
    await page.waitForTimeout(500)
    const before = await page.evaluate(() => window.getSelection().toString().length)
    assert.ok(before > 0, 'drag did not select anything')
    const first = await page.locator('#selection-ask-menu button').first().boundingBox()
    await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2)
    await page.waitForTimeout(900)
    const after = await page.evaluate(() => {
      const s = window.getSelection()
      return { len: s.toString().length, collapsed: s.isCollapsed }
    })
    assert.equal(after.len, before, `selection changed on hover: ${before} → ${after.len}`)
    assert.ok(!after.collapsed, 'selection collapsed when the pointer reached the toolbar')
    console.log('Step 8: selection survives hovering the selection toolbar')

    // The popover must be dismissable — clicking outside, and Escape.
    // Step 8 leaves the selection toolbar up; it would intercept the click.
    await page.evaluate(() => {
      window.getSelection().removeAllRanges()
      document.getElementById('selection-ask-menu')?.remove()
    })
    await page.waitForTimeout(300)
    await page.locator('mark[data-annotation-id]').first().click()
    await page.getByTestId('annotation-note').waitFor({ state: 'visible', timeout: 8000 })
    // The popover arms its outside-click/Escape listeners a tick after it
    // renders, so "visible" does not yet mean "dismissable".
    await page.waitForTimeout(250)
    // A paragraph with no highlight in it: clicking another highlight
    // legitimately re-opens the popover, the file tree would navigate away,
    // and the toolbar strip at the top would close the viewer.
    const away = await page.evaluate(() => {
      const ps = Array.from(document.querySelectorAll('div.epub-content p'))
      for (const el of ps) {
        if (el.querySelector('[data-annotation-id]')) continue
        const r = el.getBoundingClientRect()
        if (r.height < 12 || r.top < 140) continue
        // Just left of the text, in the content's padding: picking a point
        // *inside* the paragraph races the self-healing repaint, which can
        // move a mark under the cursor between choosing and clicking.
        const x = r.left - 6
        const y = r.top + r.height / 2
        const hit = document.elementFromPoint(x, y)
        if (hit && !hit.closest('[data-annotation-id]')) return { x, y }
      }
      return null
    })
    assert.ok(away, 'no annotation-free paragraph to click')
    await page.mouse.click(away.x, away.y)
    await page.waitForTimeout(600)
    assert.equal(await page.getByTestId('annotation-note').count(), 0,
      'annotation popover stayed open after clicking outside')
    await page.locator('mark[data-annotation-id]').first().click()
    await page.getByTestId('annotation-note').waitFor({ state: 'visible', timeout: 8000 })
    // The popover arms its outside-click/Escape listeners a tick after it
    // renders, so "visible" does not yet mean "dismissable".
    await page.waitForTimeout(250)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(600)
    assert.equal(await page.getByTestId('annotation-note').count(), 0,
      'annotation popover stayed open after Escape')
    console.log('Step 9: popover dismisses on outside click and Escape')

    console.log('\n✓ EPUB highlight flow passed!')
  } catch (error) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'epub-highlight-failure.png'), fullPage: true }).catch(() => {})
    }
    throw error
  } finally {
    if (app) {
      await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    }
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
