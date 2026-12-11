// E2E: terminal panel tabs (Ghostty/iTerm-style), per window.
//
// + opens a terminal tab (its own shell); with the terminal focused ⌘T opens
// one, ⌘⇧[ / ⌘⇧] switch, ⌘W closes — none of which touch the reading-pane
// tabs. Agent hand-offs (here: from a popout) type into the ACTIVE tab. A
// shell that exits closes its tab; closing the last tab starts a fresh shell.
// Another window's panel is independent.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

async function waitFor(pred, what, ms = 15000) {
  const dl = Date.now() + ms
  while (Date.now() < dl) {
    if (await pred()) return
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`timed out: ${what}`)
}

// Text of each panel tab's terminal, in tab order.
const tabTexts = (page) => page.evaluate(() =>
  Array.from(document.querySelectorAll('[data-terminal-panel] .xterm-rows')).map((el) => el.textContent || ''))
const tabCount = (page) => page.getByTestId('terminal-tab').count()
const activeIndex = (page) => page.evaluate(() =>
  Array.from(document.querySelectorAll('[data-testid="terminal-tab"]')).findIndex((el) => el.getAttribute('data-active') === 'true'))
const readingTabCount = (page) => page.getByTitle('Close tab', { exact: true }).count()

async function main() {
  const rootA = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-ttabs-a-'))
  const rootB = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-ttabs-b-'))
  fs.writeFileSync(path.join(rootA, 'note.md'), '# Note\n\nbody\n')
  fs.writeFileSync(path.join(rootB, 'other.md'), '# Other\n')
  const appDir = path.resolve(__dirname, '..')
  fs.mkdirSync(path.join(appDir, 'test-results'), { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir, args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootA },
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.getByText('note.md', { exact: true }).first().waitFor({ timeout: 15000 })
    await waitFor(async () => (await tabCount(page)) === 1, 'one terminal tab at startup')
    await waitFor(async () => (await tabTexts(page))[0]?.trim().length > 0, 'first shell ready', 20000)
    console.log('Step 1: the terminal panel starts with one tab')

    // + opens a second tab, focused, with its own shell
    await page.getByTestId('terminal-new-tab').click()
    await waitFor(async () => (await tabCount(page)) === 2 && (await activeIndex(page)) === 1, 'second tab active')
    await waitFor(async () => (await tabTexts(page))[1]?.trim().length > 0, 'second shell ready', 20000)
    await page.waitForTimeout(300)
    await page.keyboard.type("echo TAB2_'TYPED'_MARK\n")
    await waitFor(async () => (await tabTexts(page))[1].includes('TAB2_TYPED_MARK'), 'typed into tab 2')
    assert.ok(!(await tabTexts(page))[0].includes('TAB2_TYPED_MARK'), 'tab 2 input reached tab 1')
    console.log('Step 2: + opened a second tab with its own shell, focused for typing')

    // Agent hand-off (from a popout) goes to the ACTIVE tab
    // Hand-offs only go to an agent, never a plain shell; `cat` stands in for one.
    await page.keyboard.type('cat\n')
    await page.waitForTimeout(500)
    await page.getByText('note.md', { exact: true }).first().click()
    await page.locator('.cm-content').first().waitFor({ timeout: 10000 })
    let next = app.waitForEvent('window')
    await page.evaluate((p) => window.electronAPI.popoutFile({ path: p, name: 'note.md', type: 'markdown' }), path.join(rootA, 'note.md'))
    const pop = await next
    await pop.waitForLoadState('domcontentloaded')
    await pop.evaluate(() => window.electronAPI.parentTerminalWrite('ASK_TO_ACTIVE\r'))
    await waitFor(async () => (await tabTexts(page))[1].includes('ASK_TO_ACTIVE'), 'hand-off in the active tab')
    assert.ok(!(await tabTexts(page))[0].includes('ASK_TO_ACTIVE'), 'hand-off went to an inactive tab')
    // Back to the shell for the steps that follow.
    await page.bringToFront()
    await page.locator('[data-terminal-panel] .xterm:visible').first().click()
    await page.keyboard.press('Control+C')
    await page.waitForTimeout(300)
    await pop.close().catch(() => {})
    console.log('Step 3: an agent hand-off typed into the active terminal tab')

    // Keys with the terminal focused
    await page.locator('[data-terminal-panel] .xterm').nth(1).click()
    await page.keyboard.press('Meta+Shift+BracketLeft')
    await waitFor(async () => (await activeIndex(page)) === 0, '⌘⇧[ to tab 1')
    await page.keyboard.press('Meta+Shift+BracketRight')
    await waitFor(async () => (await activeIndex(page)) === 1, '⌘⇧] to tab 2')
    console.log('Step 4: ⌘⇧[ / ⌘⇧] switch terminal tabs')

    const readingTabs = await readingTabCount(page)
    await page.keyboard.press('Meta+T')
    await waitFor(async () => (await tabCount(page)) === 3 && (await activeIndex(page)) === 2, '⌘T opened tab 3')
    await page.waitForTimeout(400)
    assert.equal(await readingTabCount(page), readingTabs, '⌘T in the terminal also opened a reading tab')
    console.log('Step 5: ⌘T in the terminal opened a terminal tab (no reading tab)')

    // ⌘1–9 with the terminal focused: terminal tabs (⌘9 = last)
    await page.keyboard.press('Meta+1')
    await waitFor(async () => (await activeIndex(page)) === 0, '⌘1 to terminal tab 1')
    await page.keyboard.press('Meta+2')
    await waitFor(async () => (await activeIndex(page)) === 1, '⌘2 to terminal tab 2')
    await page.keyboard.press('Meta+9')
    await waitFor(async () => (await activeIndex(page)) === 2, '⌘9 to the last terminal tab')
    assert.equal(await readingTabCount(page), readingTabs, '⌘1–9 in the terminal touched reading tabs')

    // ⌘1–9 with the document focused: reading tabs, terminal untouched
    await page.locator('.cm-content').first().click()
    await page.keyboard.press('Meta+T')
    await waitFor(async () => (await readingTabCount(page)) === readingTabs + 1, 'second reading tab')
    await page.getByText('Select a file from the sidebar to start reading').waitFor({ timeout: 5000 })
    await page.keyboard.press('Meta+1')
    await page.locator('.cm-content').first().waitFor({ timeout: 5000 })
    assert.equal(await activeIndex(page), 2, '⌘1 in the document switched the terminal tab')
    await page.keyboard.press('Meta+9')
    await page.getByText('Select a file from the sidebar to start reading').waitFor({ timeout: 5000 })
    assert.equal(await activeIndex(page), 2, '⌘9 in the document switched the terminal tab')
    await page.locator('[data-terminal-panel] .xterm:visible').first().click()
    console.log('Step 5b: ⌘1–9 switch terminal tabs in the terminal, reading tabs in the document')

    await waitFor(async () => (await tabTexts(page))[2]?.trim().length > 0, 'third shell ready', 20000)
    // ⌘W is claimed in main (before-input-event, which synthetic test keys
    // never reach) and forwarded as shortcut:close-tab — send exactly that.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find((w) => w.webContents.getTitle().includes('ttabs-a'))?.webContents.send('shortcut:close-tab')
    })
    await waitFor(async () => (await tabCount(page)) === 2, '⌘W closed the terminal tab')
    assert.equal(await readingTabCount(page), readingTabs + 1, '⌘W in the terminal closed a reading tab') // + the one step 5b opened
    console.log('Step 6: ⌘W in the terminal closed the terminal tab, not a reading tab')

    // A shell that exits closes its tab
    await page.locator('[data-terminal-panel] .xterm:visible').first().click()
    await page.keyboard.type('exit\n')
    await waitFor(async () => (await tabCount(page)) === 1, 'exited shell closed its tab')
    console.log('Step 7: `exit` closed its tab')

    // Closing the last tab starts a fresh shell
    const before = await page.getByTestId('terminal-tab').first().innerText()
    await page.getByTestId('terminal-tab').first().getByTitle(/Close terminal tab/).click()
    await waitFor(async () => (await tabCount(page)) === 1 && (await page.getByTestId('terminal-tab').first().innerText()) !== before, 'fresh shell replaced the last tab')
    console.log('Step 8: closing the last tab started a fresh shell')

    // Another window's panel is its own
    next = app.waitForEvent('window')
    await page.evaluate((dir) => window.electronAPI.newWindow(dir), rootB)
    const win2 = await next
    await win2.getByText('other.md', { exact: true }).first().waitFor({ timeout: 15000 })
    await waitFor(async () => (await tabCount(win2)) === 1, 'window 2 has its own single tab')
    await win2.getByTestId('terminal-new-tab').click()
    await waitFor(async () => (await tabCount(win2)) === 2, 'window 2 second tab')
    assert.equal(await tabCount(page), 1, "window 2's new tab appeared in window 1")
    console.log("Step 9: each window's terminal tabs are its own")

    console.log('\n✓ terminal-tabs e2e passed!')
  } catch (err) {
    if (page) await page.screenshot({ path: path.join(appDir, 'test-results', 'terminal-tabs-failure.png') }).catch(() => {})
    throw err
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootA, { recursive: true, force: true })
    fs.rmSync(rootB, { recursive: true, force: true })
  }
}

main().catch((e) => { console.error(e); process.exit(1) })
