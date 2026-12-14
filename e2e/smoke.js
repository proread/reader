// Smoke test: a quick tour of every file type through the everyday actions.
//
// Not deep (the per-feature tests are): it checks that the basics work at
// all, everywhere. For each file type it opens a file, then, where the type
// supports it:
//   - selecting text shows the menu (Ask, Quick Explain; Highlight on PDFs
//     and books)
//   - Quick Explain sends the passage to the terminal
//   - ⌘F opens find
//   - Zoom In zooms that document
//   - switching away and back returns to the same place
// and finally ⌘W closes the tab. Every check runs even when an earlier one
// fails; the summary lists them all.
//
// No agent, no network, no waiting for indexes: under a minute.
// Run after `npx electron-vite build`:  node e2e/smoke.js
// Against a packaged build (what users get):
//   PROREAD_APP=/path/to/Proread.app node e2e/smoke.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')
const { readerFrame, waitForSection, freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

function pdfOf(pages) {
  const ids = pages.map((_, i) => ({ page: 3 + i * 2, content: 4 + i * 2 }))
  const fontId = 3 + pages.length * 2
  const objs = new Map([[1, '<< /Type /Catalog /Pages 2 0 R >>'], [2, `<< /Type /Pages /Kids [${ids.map((x) => `${x.page} 0 R`).join(' ')}] /Count ${pages.length} >>`]])
  pages.forEach((text, i) => {
    const c = `BT /F1 20 Tf 72 720 Td (${text}) Tj ET`
    objs.set(ids[i].page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${ids[i].content} 0 R >>`)
    objs.set(ids[i].content, `<< /Length ${c.length} >>\nstream\n${c}\nendstream`)
  })
  objs.set(fontId, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let pdf = '%PDF-1.4\n'
  const off = []
  for (let id = 1; id <= fontId; id++) { off[id] = pdf.length; pdf += `${id} 0 obj\n${objs.get(id)}\nendobj\n` }
  const x = pdf.length
  pdf += `xref\n0 ${fontId + 1}\n0000000000 65535 f \n`
  for (let id = 1; id <= fontId; id++) pdf += `${String(off[id]).padStart(10, '0')} 00000 n \n`
  return pdf + `trailer\n<< /Size ${fontId + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`
}

function fixtures(rootDir) {
  const lines = (word, n) => Array.from({ length: n }, (_, i) => `${word} line ${i + 1} with enough words to select comfortably.`)
  fs.writeFileSync(path.join(rootDir, 'paper.pdf'), pdfOf(Array.from({ length: 6 }, (_, i) => `Paper page ${i + 1} has selectable sentence text`)), 'binary')
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'epub-corpus', 'synthetic', 'rich-book.epub'), path.join(rootDir, 'rich-book.epub'))
  fs.writeFileSync(path.join(rootDir, 'note.md'), '# Smoke note\n\n' + lines('Note', 200).join('\n\n') + '\n')
  fs.writeFileSync(path.join(rootDir, 'script.js'), lines('// Script', 300).join('\n') + '\n')
  fs.writeFileSync(path.join(rootDir, 'page.html'), '<!doctype html><html><body><h1>Smoke page</h1><p>An HTML page with a paragraph.</p></body></html>')
  fs.writeFileSync(path.join(rootDir, 'map.kmap'), JSON.stringify({ id: 'm', metadata: { name: 'Map' }, nodes: [{ id: '1', title: 'Root idea', type: 'topic', data: { summary: 's' } }], edges: [], status: 'complete' }))
}

const results = [] // { type, check, status: 'pass' | 'FAIL' | 'n/a', detail }

async function check(type, name, fn) {
  try {
    const detail = await fn()
    results.push({ type, check: name, status: 'pass', detail: detail || '' })
  } catch (err) {
    results.push({ type, check: name, status: 'FAIL', detail: String(err && err.message || err).split('\n')[0].slice(0, 160) })
  }
}
const na = (type, name, why) => results.push({ type, check: name, status: 'n/a', detail: why })

async function until(fn, what, timeout = 8000) { // what: string or () => string
  const t0 = Date.now()
  let last
  while (Date.now() - t0 < timeout) {
    try { last = await fn(); if (last) return last } catch { /* retry */ }
    await sleep(150)
  }
  throw new Error(`${typeof what === 'function' ? what() : what} (timed out)`)
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-smoke-'))
  fixtures(rootDir)
  const userData = freshUserData()
  const packaged = process.env.PROREAD_APP
  const app = await electron.launch({
    ...(packaged ? { executablePath: path.join(packaged, 'Contents', 'MacOS', 'Proread'), args: [] } : { cwd: APP, args: ['.'] }),
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  const page = await app.firstWindow()
  const key = (keyCode, modifiers = ['meta']) => app.evaluate(({ BrowserWindow }, k) => {
    const wc = BrowserWindow.getAllWindows()[0].webContents
    wc.sendInputEvent({ type: 'keyDown', keyCode: k.keyCode, modifiers: k.modifiers })
    wc.sendInputEvent({ type: 'keyUp', keyCode: k.keyCode, modifiers: k.modifiers })
  }, { keyCode, modifiers })
  const zoomMenu = (label) => app.evaluate(({ Menu }, l) => {
    Menu.getApplicationMenu().items.find((i) => i.label === 'View').submenu.items.find((i) => i.label === l).click()
  }, label)
  const menuText = () => page.evaluate(() => document.getElementById('selection-ask-menu')?.innerText ?? null)
  const dismissMenu = () => page.evaluate(() => { document.getElementById('selection-ask-menu')?.remove(); getSelection().removeAllRanges() })
  const termText = () => page.evaluate(() => (document.querySelector('[data-terminal-panel] .xterm-rows')?.textContent || '').replace(/\s+/g, ''))
  const open = async (name) => { await page.getByText(name, { exact: true }).first().click(); await sleep(400) }
  /** The editor line at the top of the view and how far it sits above the edge (what the reader sees). */
  const editorTop = () => page.locator('.cm-scroller').first().evaluate((el) => {
    const t = el.getBoundingClientRect().top
    const line = [...el.querySelectorAll('.cm-line')].find((l) => l.getBoundingClientRect().bottom > t + 1)
    return line ? `${line.textContent.slice(0, 40)} @${Math.round(line.getBoundingClientRect().top - t)}px` : ''
  })
  // Same top line, within a couple of pixels (subpixel layout rounds either way).
  const samePlace = (a, b) => {
    const m = (x) => /^(.*) @(-?\d+)px$/s.exec(x || '')
    const p = m(a), q = m(b)
    return !!p && !!q && p[1] === q[1] && Math.abs(+p[2] - +q[2]) <= 2
  }

  /** Drag across an element's text with the mouse, as a reader would. */
  async function dragAcross(locator) {
    const b = await locator.boundingBox()
    if (!b) throw new Error('nothing on screen to select')
    await page.mouse.move(b.x + 4, b.y + b.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + Math.min(b.width - 4, 320), b.y + b.height / 2, { steps: 8 })
    await page.mouse.up()
  }

  /** Selection menu shows the expected buttons; then Quick Explain reaches the terminal. */
  async function selectionChecks(type, fileName, select, expectHighlight) {
    await check(type, 'select → menu', async () => {
      await dismissMenu()
      await select()
      const m = await until(menuText, 'no selection menu appeared')
      const want = ['Ask', 'Quick Explain', ...(expectHighlight ? ['Highlight'] : [])]
      const missing = want.filter((w) => !m.includes(w))
      if (missing.length) throw new Error(`menu lacks ${missing.join(', ')}: ${JSON.stringify(m)}`)
      return m.split('\n').filter((l) => /[a-z]/i.test(l) && !/⌘/.test(l)).join(' · ')
    })
    await check(type, 'Quick Explain → terminal', async () => {
      if (!(await menuText())) { await select(); await until(menuText, 'no selection menu to click') }
      await page.locator('#selection-ask-menu button', { hasText: 'Quick Explain' }).click()
      const needle = `reading"${fileName}"`.replace(/\s+/g, '')
      await until(async () => (await termText()).includes(needle), `terminal never got "I'm reading "${fileName}"…"`)
    })
    await dismissMenu()
  }

  async function findCheck(type, isOpen) {
    await check(type, '⌘F opens find', async () => {
      await key('f')
      await until(isOpen, 'no find UI appeared', 4000)
      await page.keyboard.press('Escape')
      await sleep(200)
    })
  }

  try {
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1400, height: 900 })
    await page.getByText('note.md', { exact: true }).first().waitFor({ timeout: 15000 })

    // The terminal runs `cat`, so whatever the app sends it is echoed on screen
    // (and never run as a command).
    await page.locator('[data-terminal-panel] .xterm').first().click()
    await sleep(1500)
    await page.keyboard.type('cat')
    await page.keyboard.press('Enter')
    await sleep(500)

    // ---- PDF -----------------------------------------------------------------
    {
      const T = 'PDF'
      await check(T, 'opens', async () => {
        await open('paper.pdf')
        await until(() => page.evaluate(() => (document.querySelector('.react-pdf__Page__textContent')?.textContent || '').includes('Paper page 1')), 'no text layer')
      })
      const span = () => page.locator('.react-pdf__Page__textContent span', { hasText: 'Paper page 1' }).first()
      await selectionChecks(T, 'paper.pdf', () => dragAcross(span()), true)
      await findCheck(T, () => page.getByPlaceholder('Find').isVisible())
      await check(T, 'Zoom In', async () => {
        const pct = page.getByTitle('Reset zoom')
        const before = parseInt(await pct.innerText())
        await page.locator('[data-zoom-target]').first().click({ position: { x: 20, y: 60 } }).catch(() => {})
        await zoomMenu('Zoom In')
        await until(async () => parseInt(await pct.innerText()) > before, 'zoom % did not grow')
        await zoomMenu('Actual Size')
        await sleep(400)
      })
      await check(T, 'away and back: same page', async () => {
        const input = page.getByTestId('pdf-page-input')
        await input.fill('4'); await input.press('Enter'); await sleep(1200)
        await open('note.md'); await sleep(600)
        await open('paper.pdf')
        await until(async () => (await input.inputValue()) === '4', `back on page ${await input.inputValue().catch(() => '?')}, not 4`)
      })
      await check(T, 'arrow keys', async () => {
        // After a toolbar button, the keys still move through the document.
        const input = page.getByTestId('pdf-page-input')
        await page.getByTitle('Previous page').click()
        await until(async () => (await input.inputValue()) === '3', `Previous page went to ${await input.inputValue()}`)
        await sleep(800) // let the jump to page 3 finish
        const top = () => page.evaluate(() => document.querySelector('[data-zoom-target] .overflow-auto[tabindex]').scrollTop)
        const before = await top()
        await page.keyboard.press('ArrowDown')
        let focus = ''
        await until(async () => { focus = await page.evaluate(() => `${document.activeElement?.tagName}.${document.activeElement?.className}`); return (await top()) > before }, () => `↓ did not scroll after a toolbar button (focus on ${focus})`)
        await page.keyboard.press('ArrowRight')
        await until(async () => (await input.inputValue()) === '4', `→ went to page ${await input.inputValue()}, not 4`)
        await page.keyboard.press('ArrowLeft')
        await until(async () => (await input.inputValue()) === '3', `← went to page ${await input.inputValue()}, not 3`)
      })
    }

    // ---- EPUB ----------------------------------------------------------------
    {
      const T = 'EPUB'
      let section
      await check(T, 'opens', async () => {
        await open('rich-book.epub')
        await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ timeout: 30000 })
        section = await waitForSection(page, (t) => /Chapter 1: Harbour/.test(t))
      })
      const selectInBook = async () => {
        section = await waitForSection(page, (t) => t.length > 200)
        await section.evaluate(() => {
          const p = [...document.querySelectorAll('p')].find((x) => x.textContent.trim().split(/\s+/).length > 8)
          const t = p.firstChild
          const r = document.createRange(); r.setStart(t, 0); r.setEnd(t, Math.min(40, t.length))
          const s = getSelection(); s.removeAllRanges(); s.addRange(r)
          document.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }))
        })
      }
      if (section) {
        await selectionChecks(T, 'rich-book.epub', selectInBook, true)
        await check(T, 'Zoom In', async () => {
          const view = page.getByTestId('foliate-epub-view')
          const before = Number(await view.getAttribute('data-font-scale'))
          await section.locator('h1, h2, p').first().click().catch(() => {})
          await zoomMenu('Zoom In')
          await until(async () => Number(await view.getAttribute('data-font-scale')) > before, 'text size did not grow')
          await zoomMenu('Actual Size')
          await sleep(400)
        })
        await check(T, 'away and back: same place', async () => {
          await readerFrame(page).evaluate(() => document.querySelector('body > foliate-view').next())
          await sleep(1200)
          const at = await readerFrame(page).evaluate(() => document.querySelector('body > foliate-view').lastLocation?.fraction)
          await open('note.md'); await sleep(600)
          await open('rich-book.epub')
          await page.locator('[data-testid="foliate-epub-view"][data-status="ready"]').waitFor({ timeout: 30000 })
          await until(async () => {
            const f = await readerFrame(page).evaluate(() => document.querySelector('body > foliate-view').lastLocation?.fraction)
            return typeof f === 'number' && Math.abs(f - at) < 0.02
          }, `book reopened somewhere else (was at ${at})`)
        })
      }
      na(T, '⌘F opens find', 'the book searches itself; covered by the EPUB tests')
    }

    // ---- Markdown: editor, then preview ------------------------------------------
    {
      const T = 'Markdown (editor)'
      await check(T, 'opens', async () => {
        await open('note.md')
        await page.getByRole('button', { name: 'Markdown', exact: true }).click()
        await page.locator('.cm-line', { hasText: 'Note line 1 ' }).first().waitFor({ timeout: 5000 })
      })
      const line = () => page.locator('.cm-line', { hasText: /^Note line \d+ with/ }).first()
      await selectionChecks(T, 'note.md', () => dragAcross(line()), false)
      await findCheck(T, () => page.locator('.cm-search').first().isVisible())
      await check(T, 'Zoom In', async () => {
        await line().click()
        await zoomMenu('Zoom In')
        await until(() => page.evaluate(() => document.querySelector('[data-reading-zoom]')?.getAttribute('data-reading-zoom') === '1.1'), 'pane did not zoom')
        await zoomMenu('Actual Size')
        await sleep(300)
      })
      await check(T, 'away and back: same place', async () => {
        const sc = page.locator('.cm-scroller').first()
        await sc.evaluate((el) => { el.scrollTop = 2400; el.dispatchEvent(new Event('scroll')) })
        await sleep(800)
        const before = await editorTop()
        await open('script.js'); await sleep(600)
        await open('note.md')
        let now
        await until(async () => samePlace(now = await editorTop(), before), () => `top of the editor is "${now}", was "${before}"`)
      })
    }
    {
      const T = 'Markdown (preview)'
      await check(T, 'opens', async () => {
        await page.getByRole('button', { name: 'Preview', exact: true }).click()
        await page.locator('.reading-prose p').first().waitFor({ timeout: 5000 })
      })
      const para = () => page.locator('.reading-prose p').nth(3)
      await selectionChecks(T, 'note.md', async () => { await para().scrollIntoViewIfNeeded(); await dragAcross(para()) }, false)
      await findCheck(T, () => page.getByPlaceholder('Find').isVisible())
      await check(T, 'Zoom In', async () => {
        await para().click()
        await zoomMenu('Zoom In')
        await until(() => page.evaluate(() => document.querySelector('[data-reading-zoom]')?.getAttribute('data-reading-zoom') === '1.1'), 'pane did not zoom')
        await zoomMenu('Actual Size')
        await sleep(300)
      })
      await check(T, 'away and back: same place', async () => {
        const sc = page.locator('.reading-prose').locator('xpath=..')
        await sc.evaluate((el) => { el.scrollTop = 2000; el.dispatchEvent(new Event('scroll')) })
        await sleep(800)
        const before = await sc.evaluate((el) => el.scrollTop)
        await open('script.js'); await sleep(600)
        await open('note.md')
        await page.locator('.reading-prose').waitFor({ timeout: 5000 })
        await until(async () => Math.abs((await page.locator('.reading-prose').locator('xpath=..').evaluate((el) => el.scrollTop)) - before) < 40, 'preview scroll not restored')
      })
    }

    // ---- Code ----------------------------------------------------------------
    {
      const T = 'Code'
      await check(T, 'opens', async () => {
        await open('script.js')
        await page.locator('.cm-line', { hasText: 'Script line 1 ' }).first().waitFor({ timeout: 5000 })
      })
      const line = () => page.locator('.cm-line', { hasText: /Script line \d+ with/ }).first()
      await selectionChecks(T, 'script.js', () => dragAcross(line()), false)
      await findCheck(T, () => page.locator('.cm-search').first().isVisible().then(async (v) => v || page.getByPlaceholder('Find').isVisible()))
      await check(T, 'Zoom In', async () => {
        await line().click()
        await zoomMenu('Zoom In')
        await until(() => page.evaluate(() => document.querySelector('[data-reading-zoom]')?.getAttribute('data-reading-zoom') === '1.1'), 'pane did not zoom')
        await zoomMenu('Actual Size')
        await sleep(300)
      })
      await check(T, 'away and back: same place', async () => {
        const sc = page.locator('.cm-scroller').first()
        await sc.evaluate((el) => { el.scrollTop = 2400; el.dispatchEvent(new Event('scroll')) })
        await sleep(800)
        const before = await editorTop()
        await open('note.md'); await sleep(600)
        await open('script.js')
        let now
        await until(async () => samePlace(now = await editorTop(), before), () => `top of the editor is "${now}", was "${before}"`)
      })
    }

    // ---- HTML page and concept map: they open --------------------------------------
    await check('HTML', 'opens', async () => {
      await open('page.html')
      await until(async () => {
        for (const f of page.frames()) {
          const t = await f.evaluate(() => document.body?.innerText || '').catch(() => '')
          if (t.includes('Smoke page')) return true
        }
        return false
      }, 'page content never showed')
    })
    na('HTML', 'select → menu', 'an HTML page is shown as its own sandboxed page')
    await check('Concept map', 'opens', async () => {
      await open('map.kmap')
      await page.locator('[data-node-id="1"]').waitFor({ timeout: 10000 })
    })

    // ---- ⌘W closes the tab -------------------------------------------------------
    await check('Tabs', '⌘W closes the tab', async () => {
      await open('note.md')
      if (!(await page.locator('.cm-line, .reading-prose').first().isVisible())) throw new Error('note.md did not open')
      await key('w')
      await until(async () => !(await page.locator('.cm-line, .reading-prose').first().isVisible().catch(() => false)), 'the note is still showing')
    })
  } catch (err) {
    console.error('smoke run aborted:', err)
    results.push({ type: '-', check: 'run', status: 'FAIL', detail: String(err.message || err).slice(0, 160) })
    await page.screenshot({ path: path.join(APP, 'test-results', 'smoke-failure.png') }).catch(() => {})
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }

  const w = Math.max(...results.map((r) => r.type.length))
  const c = Math.max(...results.map((r) => r.check.length))
  for (const r of results) {
    console.log(`${r.status === 'pass' ? '  ok ' : r.status === 'n/a' ? '  -- ' : 'FAIL '} ${r.type.padEnd(w)}  ${r.check.padEnd(c)}  ${r.detail}`)
  }
  const failed = results.filter((r) => r.status === 'FAIL')
  console.log(`\n${failed.length ? `FAIL smoke: ${failed.length} of ${results.length} checks failed` : `PASS smoke (${results.filter((r) => r.status === 'pass').length} checks)`}`)
  process.exitCode = failed.length ? 1 : 0
}

main().then(() => process.exit(process.exitCode || 0))
