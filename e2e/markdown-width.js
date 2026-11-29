// E2E: markdown preview width.
//
// Text keeps a readable line length; a wide table and a long code block use
// the whole pane instead of being squeezed into the text column; a narrow
// table still fills the text column. View → Text Width (and the header
// button) changes the text measure, and the choice is remembered.
//
// Run after `npx electron-vite build`:  node e2e/markdown-width.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-md-width-'))
  const cols = Array.from({ length: 14 }, (_, i) => `Column ${i + 1}`)
  fs.writeFileSync(path.join(rootDir, 'wide.md'), [
    '# Wide things', '',
    'A paragraph long enough to wrap several times, so that its width is set by the text column and not by its own content. '.repeat(4), '',
    `| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`, `| ${cols.map((c) => `${c} value`).join(' | ')} |`, '',
    '| A | B |', '| - | - |', '| 1 | 2 |', '',
    '```js', `const longLine = ${JSON.stringify('x'.repeat(240))}`, '```', '',
  ].join('\n'))
  const userData = freshUserData()
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  let page
  const widths = () => page.evaluate(() => {
    const flow = document.querySelector('.md-flow')
    const w = (el) => Math.round(el.getBoundingClientRect().width)
    const wides = [...flow.querySelectorAll(':scope > .md-wide')]
    return { pane: w(flow) - 64, p: w(flow.querySelector(':scope > p')), wideTable: w(wides[0]), narrowTable: w(wides[1]), code: w(wides[2]) }
  })
  const menu = (label) => app.evaluate(({ Menu }, l) => {
    Menu.getApplicationMenu().items.find((i) => i.label === 'View').submenu.items.find((i) => i.label === 'Text Width').submenu.items.find((i) => i.label === l).click()
  }, label)
  try {
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.setViewportSize({ width: 1500, height: 900 })
    await page.getByText('wide.md', { exact: true }).first().click()
    await page.getByRole('button', { name: 'Preview', exact: true }).click()
    await page.locator('.md-flow').waitFor({ timeout: 5000 })
    // Room to see the difference: hide the terminal panel.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:command', 'toggle-terminal'))
    await sleep(800)

    // ---- 1. Medium: text at ~41rem; wide table and code use the pane ----------
    let w = await widths()
    assert.ok(w.pane > 900, `pane is wide enough for the test (${w.pane})`)
    assert.ok(Math.abs(w.p - 656) < 4, `paragraph at the medium measure (${w.p})`)
    assert.ok(w.wideTable > w.p + 150, `the wide table is wider than the text (${w.wideTable} vs ${w.p})`)
    assert.ok(w.code > w.p + 150, `the long code block is wider than the text (${w.code} vs ${w.p})`)
    assert.ok(w.wideTable <= w.pane + 1 && w.code <= w.pane + 1, 'nothing is wider than the pane')
    assert.ok(Math.abs(w.narrowTable - w.p) < 4, `a small table fills the text column (${w.narrowTable})`)
    await page.screenshot({ path: path.join(APP, 'test-results', 'markdown-width-medium.png') })
    console.log(`1. medium: text ${w.p}px; wide table ${w.wideTable}px and code ${w.code}px use the pane (${w.pane}px)`)

    // ---- 2. View → Text Width → Wide / Full; the header button cycles ---------
    await menu('Wide')
    await page.waitForFunction(() => document.querySelector('.md-flow')?.getAttribute('data-text-width') === 'wide')
    w = await widths()
    assert.ok(Math.abs(w.p - 864) < 4, `wide measure (${w.p})`)
    await menu('Full Width')
    await page.waitForFunction(() => document.querySelector('.md-flow')?.getAttribute('data-text-width') === 'full')
    w = await widths()
    assert.ok(Math.abs(w.p - w.pane) < 4, `full width text spans the pane (${w.p} vs ${w.pane})`)
    await page.getByTestId('text-width-toggle').click() // full → narrow
    await page.waitForFunction(() => document.querySelector('.md-flow')?.getAttribute('data-text-width') === 'narrow')
    assert.equal(await page.evaluate(() => localStorage.getItem('proread-text-width')), 'narrow', 'remembered')
    console.log('2. View → Text Width (Wide, Full Width) and the header button change the measure; remembered')

    console.log('\nPASS markdown-width')
  } catch (err) {
    console.error(err)
    if (page) await page.screenshot({ path: path.join(APP, 'test-results', 'markdown-width-failure.png') }).catch(() => {})
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().then(() => process.exit(process.exitCode || 0))
