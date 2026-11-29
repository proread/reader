// E2E: the app behaves like a Mac app around windows and quitting.
//
// - File → Open Recent lists the folder a window opened.
// - Closing a window with a program running in its terminal asks first
//   (tests answer the prompt through LOCAL_READER_E2E_CONFIRM, read live from
//   the main process's env); an idle terminal closes without asking.
// - Closing the last window leaves the app running; the Dock icon
//   ("activate") brings a window back.
// - Quitting with a program running asks first; Cancel keeps the app.
// - Proread menu has Check for Updates….
//
// Run after `npx electron-vite build`:  node e2e/app-lifecycle.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

async function waitFor(pred, what, ms = 15000) {
  const dl = Date.now() + ms
  while (Date.now() < dl) {
    if (await pred()) return
    await sleep(200)
  }
  throw new Error(`timed out: ${what}`)
}

const windowCount = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)
const setAnswer = (app, answer) => app.evaluate((_e, a) => { process.env.LOCAL_READER_E2E_CONFIRM = a; globalThis.__proreadLastConfirm = null }, answer)
const lastConfirm = (app) => app.evaluate(() => globalThis.__proreadLastConfirm || null)
const termText = (page) => page.evaluate(() => document.querySelector('[data-terminal-panel] .xterm-rows')?.textContent || '')

async function startSleep(page) {
  await waitFor(async () => (await termText(page)).trim().length > 0, 'shell ready', 20000)
  await page.locator('[data-terminal-panel] .xterm').first().click()
  await page.keyboard.type('sleep 60\n')
  await sleep(1500)
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-lifecycle-'))
  fs.writeFileSync(path.join(rootDir, 'note.md'), '# Note\n')
  const userData = freshUserData()
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  try {
    let page = await app.firstWindow()
    await page.getByText('note.md', { exact: true }).first().waitFor({ timeout: 15000 })

    // ---- 1. Open Recent lists this folder; the Proread menu can check for updates
    await waitFor(async () => {
      const labels = await app.evaluate(({ Menu }) => {
        const file = Menu.getApplicationMenu().items.find((i) => i.label === 'File')
        return file.submenu.items.find((i) => i.label === 'Open Recent').submenu.items.map((i) => i.toolTip || i.label)
      })
      return labels[0] === fs.realpathSync(rootDir) || labels[0] === rootDir
    }, 'Open Recent lists the open folder')
    assert.ok(await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items[0].submenu.items.some((i) => i.label === 'Check for Updates…')))
    console.log('1. File → Open Recent lists the folder; Proread → Check for Updates… is there')

    // ---- 2. A running program: closing the window asks; Cancel keeps it ----
    await startSleep(page)
    await setAnswer(app, 'cancel')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await sleep(800)
    assert.equal(await windowCount(app), 1, 'Cancel kept the window open')
    assert.deepEqual(await lastConfirm(app), { action: 'close', busy: ['sleep'] })
    console.log('2. closing a window with `sleep` running in its terminal asks; Cancel keeps it')

    // ---- 3. Idle terminal: closes without asking; the app keeps running ----
    await page.keyboard.press('Control+C')
    await sleep(800)
    await setAnswer(app, 'cancel')
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await waitFor(async () => (await windowCount(app)) === 0, 'window closed')
    assert.equal(await lastConfirm(app), null, 'an idle terminal did not ask')
    await sleep(1000)
    assert.equal(app.process().exitCode, null, 'the app is still running with no windows')
    console.log('3. an idle terminal closes without asking; with no windows the app keeps running')

    // ---- 4. The Dock icon brings a window back, on the last folder --------
    const reopened = app.waitForEvent('window')
    await app.evaluate(({ app: a }) => a.emit('activate'))
    page = await reopened
    await page.getByText('note.md', { exact: true }).first().waitFor({ timeout: 15000 })
    console.log('4. clicking the Dock icon opens a window on the last folder')

    // ---- 5. Quitting with a program running asks; Cancel keeps the app ----
    await startSleep(page)
    await setAnswer(app, 'cancel')
    await app.evaluate(({ app: a }) => a.quit())
    await sleep(1000)
    assert.equal(app.process().exitCode, null, 'Cancel kept the app running')
    assert.equal(await windowCount(app), 1)
    const q = await lastConfirm(app)
    assert.equal(q?.action, 'quit')
    console.log('5. quitting with `sleep` running asks; Cancel keeps the app and its window')

    await setAnswer(app, 'ok')
    console.log('\nPASS app-lifecycle')
  } catch (err) {
    console.error(err)
    process.exitCode = 1
  } finally {
    await shutdown(app)
    fs.rmSync(rootDir, { recursive: true, force: true })
    fs.rmSync(userData, { recursive: true, force: true })
  }
}

main().then(() => process.exit(process.exitCode || 0))
