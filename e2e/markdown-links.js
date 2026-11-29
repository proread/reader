// E2E: links in a markdown note open what they point at.
//
// Preview: a click on a link to another note opens it (same tab); ⌘-click
// opens it in a new tab; a link with %20 / ../ resolves against the note's
// folder; a missing file says so; a #heading link scrolls the preview.
// Editor: ⌘-click on a link opens it too.
//
// Run after `npx electron-vite build`:  node e2e/markdown-links.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

async function waitFor(pred, what, ms = 10000) {
  const dl = Date.now() + ms
  while (Date.now() < dl) {
    if (await pred()) return
    await sleep(150)
  }
  throw new Error(`timed out: ${what}`)
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-md-links-'))
  fs.mkdirSync(path.join(rootDir, 'notes'))
  fs.writeFileSync(path.join(rootDir, 'notes', 'today.md'), [
    '# Today', '',
    'See [the other note](other.md), the [reading list](Reading%20list.md),',
    'the [top note](../top.md), a [missing one](nope.md) and [the end](#the-end).', '',
    ...Array.from({ length: 80 }, (_, i) => `Filler paragraph ${i + 1}.\n`),
    '## The end', '', 'Last words.', '',
  ].join('\n'))
  fs.writeFileSync(path.join(rootDir, 'notes', 'other.md'), '# Other\n\nOTHER_BODY\n')
  fs.writeFileSync(path.join(rootDir, 'notes', 'Reading list.md'), '# Reading list\n\nLIST_BODY\n')
  fs.writeFileSync(path.join(rootDir, 'top.md'), '# Top\n\nTOP_BODY\n')
  const userData = freshUserData()
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  let page
  const shown = () => page.evaluate(() => (document.querySelector('[data-reading-panel="1"]')?.innerText || ''))
  const readingTabs = () => page.getByTitle('Close tab', { exact: true }).count()
  const openToday = async () => {
    // Expand "notes" only if it's collapsed (a click toggles it).
    if (!(await page.getByText('today.md', { exact: true }).first().isVisible().catch(() => false))) {
      await page.getByText('notes', { exact: true }).first().click()
    }
    await page.getByText('today.md', { exact: true }).first().click()
    await waitFor(async () => (await shown()).includes('Filler paragraph 1'), 'today.md open')
  }
  try {
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('notes', { exact: true }).first().waitFor({ timeout: 15000 })
    await openToday()
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await page.locator('.reading-prose').waitFor({ timeout: 5000 })

    // ---- 1. Click: opens the linked note in this tab ---------------------------
    await page.locator('.reading-prose a', { hasText: 'the other note' }).click()
    await waitFor(async () => (await shown()).includes('OTHER_BODY'), 'other.md opened')
    console.log('1. clicking a link to another note opens it')

    // ---- 2. ⌘-click: a new tab; %20 resolves to a file with a space ------------
    await openToday()
    const tabs = await readingTabs()
    await page.locator('.reading-prose a', { hasText: 'reading list' }).click({ modifiers: ['Meta'] })
    await waitFor(async () => (await shown()).includes('LIST_BODY'), 'Reading list.md opened')
    assert.equal(await readingTabs(), tabs + 1, '⌘-click opened a new tab')
    console.log('2. ⌘-click opens "Reading%20list.md" in a new tab')

    // ---- 3. ../ resolves against the note's folder -------------------------------
    await openToday()
    await page.locator('.reading-prose a', { hasText: 'top note' }).click()
    await waitFor(async () => (await shown()).includes('TOP_BODY'), '../top.md opened')
    console.log('3. "../top.md" opens the note one folder up')

    // ---- 4. A missing file says so ---------------------------------------------
    await openToday()
    await page.locator('.reading-prose a', { hasText: 'missing one' }).click()
    await page.getByText('Can’t find nope.md').first().waitFor({ timeout: 5000 })
    console.log('4. a link to a missing file says "Can’t find nope.md"')

    // ---- 5. #heading scrolls the preview ---------------------------------------
    const scroller = page.locator('.reading-prose').locator('xpath=..')
    const top0 = await scroller.evaluate((el) => el.scrollTop)
    await page.locator('.reading-prose a', { hasText: 'the end' }).click()
    await waitFor(async () => (await scroller.evaluate((el) => el.scrollTop)) > top0 + 200, 'scrolled to the heading')
    console.log('5. a #heading link scrolls the preview to the heading')

    // ---- 6. Editor: ⌘-click on a link opens it ---------------------------------
    await page.getByRole('button', { name: 'Markdown', exact: true }).click()
    await page.locator('.cm-content').first().waitFor({ timeout: 5000 })
    const at = await page.locator('.cm-line', { hasText: 'top note' }).first().evaluate((line) => {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const i = n.textContent.indexOf('top.md')
        if (i >= 0) { const r = document.createRange(); r.setStart(n, i + 1); r.setEnd(n, i + 2); const b = r.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 } }
      }
      return null
    })
    assert.ok(at, 'found the link in the editor')
    await page.keyboard.down('Meta')
    await page.mouse.click(at.x, at.y)
    await page.keyboard.up('Meta')
    await waitFor(async () => (await shown()).includes('TOP_BODY'), 'editor ⌘-click opened ../top.md')
    console.log('6. in the editor, ⌘-click on a link opens it')

    console.log('\nPASS markdown-links')
  } catch (err) {
    console.error(err)
    if (page) await page.screenshot({ path: path.join(APP, 'test-results', 'markdown-links-failure.png') }).catch(() => {})
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().then(() => process.exit(process.exitCode || 0))
