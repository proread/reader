// E2E: Proread menu → Settings… opens the Settings panel, and the panel's
// App icon choice (light / dark) is saved to settings.json.
//
// Run after `npx electron-vite build`:  node e2e/app-menu-settings.js
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')
const { _electron: electron } = require('playwright')
const { freshUserData, sleep, shutdown } = require('./helpers/reader-frames')

const APP = path.resolve(__dirname, '..')

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'proread-app-menu-'))
  const userData = freshUserData()
  const app = await electron.launch({
    cwd: APP, args: ['.'],
    env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir, LOCAL_READER_E2E_USER_DATA: userData },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    // ---- 1. The Proread menu has Settings… (⌘,) ------------------------------
    const item = await app.evaluate(({ Menu, app: a }) => {
      const appMenu = Menu.getApplicationMenu()?.items[0]
      const s = appMenu?.submenu?.items.find((i) => i.label === 'Settings…')
      return { menu: appMenu?.label, appName: a.name, settings: !!s, accelerator: s?.accelerator }
    })
    assert.equal(item.menu, item.appName, 'the first menu is the app menu')
    assert.ok(item.settings, 'it has a Settings… item')
    assert.equal(item.accelerator, 'Command+,')
    console.log(`1. the ${item.menu} menu has Settings… (⌘,)`)

    // ---- 2. Choosing it opens the same Settings panel as the gear -----------
    assert.equal(await page.getByTestId('app-icon-light').count(), 0, 'Settings is closed to start with')
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu().items[0].submenu.items.find((i) => i.label === 'Settings…').click()
    })
    await page.getByTestId('app-icon-light').waitFor({ state: 'visible', timeout: 5000 })
    console.log('2. Settings… opens the Settings panel')

    // ---- 3. App icon: light is the default; choosing dark is saved ----------
    assert.equal(await page.getByTestId('app-icon-light').getAttribute('aria-checked'), 'true')
    await page.getByTestId('app-icon-dark').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="app-icon-dark"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 5000 })
    const settings = fs.readFileSync(path.join(userData, 'settings.json'), 'utf-8')
    assert.match(settings, /"app\.icon":\s*"dark"/, 'the choice is written to settings.json')
    await page.getByTestId('app-icon-light').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="app-icon-light"]')?.getAttribute('aria-checked') === 'true', null, { timeout: 5000 })
    assert.match(fs.readFileSync(path.join(userData, 'settings.json'), 'utf-8'), /"app\.icon":\s*"light"/)
    console.log('3. the App icon choice (light / dark) is saved to settings.json')

    // ---- 4. Both icon images ship and load ------------------------------------
    const loaded = await page.evaluate(() => [...document.querySelectorAll('[data-testid^="app-icon-"] img')].map((i) => i.complete && i.naturalWidth))
    assert.deepEqual(loaded, [1024, 1024], 'both icon previews load')
    console.log('4. both icon previews load')

    // ---- 5. File menu: New Window (⇧⌘N) opens another main window -----------
    const file = await app.evaluate(({ Menu }) => {
      const m = Menu.getApplicationMenu().items.find((i) => i.label === 'File')
      return m ? m.submenu.items.filter((i) => i.type !== 'separator').map((i) => [i.label, i.accelerator || '']) : null
    })
    assert.deepEqual(file, [
      ['New Window', 'Shift+Command+N'],
      ['Open Folder in New Window…', ''],
      ['Open Recent', ''],
      ['Close Tab', 'Command+W'],
      ['Close Window', 'Shift+Command+W'],
    ])
    const opened = app.waitForEvent('window')
    await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu().items.find((i) => i.label === 'File').submenu.items.find((i) => i.label === 'New Window').click()
    })
    const win2 = await opened
    await win2.waitForLoadState('domcontentloaded')
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length), 2)
    // (⇧⌘N itself is claimed in before-input-event, which synthetic test keys
    // never reach; the menu item only displays it: registerAccelerator false.)
    console.log('5. File menu: New Window (⇧⌘N) opens a new window')

    console.log('\nPASS app-menu-settings')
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
