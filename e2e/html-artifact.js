// E2E: local .html files render as live sandboxed artifacts.
//
// Guards the artifact contract: the page's own CSS and scripts run; the frame
// is sandboxed (no access to the app's electronAPI); a click that calls
// proread.setState() persists into the file's proread-state block and ONLY
// there (the rest of the file is byte-identical); and an external edit to the
// file (an agent rewriting it) live-reloads the pane.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

const PAGE = (state) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Syllabus</title>
<style>#status { color: rgb(200, 30, 30); }
#title { color: rgb(10, 10, 10); }
@media (prefers-color-scheme: dark) { #title { color: rgb(240, 240, 240); } }</style>
</head><body>
<h1 id="title">Syllabus</h1>
<p id="status"></p>
<p id="sandbox"></p>
<button id="done">Mark chapter 1 done</button>
<a id="link" href="reading/notes.md">notes</a>
<a id="escape" href="../../../etc/hosts">escape</a>
<script type="application/json" id="proread-state">${JSON.stringify(state)}</script>
<script>
  function render() {
    var s = window.proread ? proread.getState() : { done: [] };
    document.getElementById('status').textContent = 'done: ' + s.done.join(',');
  }
  document.getElementById('sandbox').textContent =
    'bridge-visible:' + (typeof window.electronAPI !== 'undefined');
  document.getElementById('done').addEventListener('click', function () {
    var s = proread.getState();
    s.done.push('ch1');
    proread.setState(s).then(render);
  });
  render();
</script>
</body></html>
`

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-artifact-'))
  const file = path.join(rootDir, 'syllabus.html')
  const original = PAGE({ done: [] })
  fs.writeFileSync(file, original)
  fs.mkdirSync(path.join(rootDir, 'reading'))
  fs.writeFileSync(path.join(rootDir, 'reading', 'notes.md'), '# Reading notes\n\nLINKED FILE BODY\n')
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })

  let app
  let page
  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    // Playwright forces prefers-color-scheme: light by default; the theme
    // checks below need the real (Electron-driven) value.
    await page.emulateMedia({ colorScheme: null })

    await page.getByText('syllabus.html', { exact: true }).first().click({ timeout: 15000 })
    const frame = page.frameLocator('iframe[title="syllabus.html"]')
    await frame.locator('#status').waitFor({ state: 'visible', timeout: 10000 })
    assert.equal(await frame.locator('#status').textContent(), 'done: ')
    console.log('Step 1: artifact rendered and its script ran')

    const color = await frame.locator('#status').evaluate((el) => getComputedStyle(el).color)
    assert.equal(color, 'rgb(200, 30, 30)', `page CSS not applied: ${color}`)
    console.log('Step 2: page CSS applied')

    assert.equal(await frame.locator('#sandbox').textContent(), 'bridge-visible:false', 'sandboxed page can see electronAPI')
    console.log('Step 3: page is sandboxed (no electronAPI)')

    // Theme follows Proread, not the OS: force the OS dark while the app theme
    // is light — the artifact must stay light; then switch the app to dark.
    const titleColor = () => frame.locator('#title').evaluate((el) => getComputedStyle(el).color)
    await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark' })
    await page.evaluate(() => document.documentElement.classList.remove('dark', 'soft-dark', 'ghostty'))
    await page.waitForTimeout(300)
    assert.equal(await titleColor(), 'rgb(10, 10, 10)', 'artifact followed the OS instead of the app theme')
    await page.evaluate(() => document.documentElement.classList.add('dark'))
    await page.waitForTimeout(300)
    assert.equal(await titleColor(), 'rgb(240, 240, 240)', 'artifact did not follow the app into dark')
    await page.evaluate(() => document.documentElement.classList.remove('dark'))
    console.log('Step 3b: artifact color scheme follows the app theme, not the OS')

    await frame.locator('#done').click()
    await frame.locator('#status').filter({ hasText: 'done: ch1' }).waitFor({ timeout: 5000 })
    const saved = fs.readFileSync(file, 'utf-8')
    const expected = original.replace('{"done":[]}', '{"done":["ch1"]}')
    assert.equal(saved, expected, 'setState changed more than the proread-state block')
    console.log('Step 4: click persisted into the file, only the state block changed')

    // An agent rewrites the file: the pane must pick it up.
    fs.writeFileSync(file, expected.replace('<h1 id="title">Syllabus</h1>', '<h1 id="title">Syllabus v2</h1>'))
    await frame.locator('#title').filter({ hasText: 'Syllabus v2' }).waitFor({ timeout: 10000 })
    assert.equal(await frame.locator('#status').textContent(), 'done: ch1')
    console.log('Step 5: external edit live-reloaded the pane')

    // Pane zoom: applied inside the page via the bridge, without a reload
    // (a reload would reset the page's in-memory state, marked here).
    await frame.locator('#status').evaluate((el) => { el.dataset.marker = 'kept' })
    await page.getByTestId('artifact-zoom-in').click()
    await page.getByTestId('artifact-zoom-in').click()
    await page.waitForTimeout(200)
    assert.equal(await frame.locator('html').evaluate((el) => el.style.zoom), '1.2')
    assert.equal(await page.getByTestId('artifact-zoom-level').innerText(), '120%')
    assert.equal(await frame.locator('#status').evaluate((el) => el.dataset.marker), 'kept', 'zoom reloaded the page')
    await page.getByTestId('artifact-zoom-level').click()
    await page.waitForTimeout(200)
    assert.equal(await frame.locator('html').evaluate((el) => el.style.zoom), '1')
    console.log('Step 5b: zoom control scales the page in place and resets')

    // A relative link opens the library file in a NEW tab; the artifact stays.
    await frame.locator('#link').click()
    await page.getByText('LINKED FILE BODY').first().waitFor({ state: 'visible', timeout: 10000 })
    await page.getByText('syllabus.html', { exact: true }).nth(1).waitFor({ timeout: 5000 }).catch(() => {})
    const tabLabels = await page.evaluate(() => document.body.innerText)
    assert.ok(tabLabels.includes('syllabus.html') && tabLabels.includes('notes.md'), 'artifact tab did not survive opening a linked file')
    console.log('Step 6: relative link opened the file in a new tab, artifact tab kept')

    // A path that escapes the library is refused (nothing new opens).
    await page.getByText('syllabus.html', { exact: true }).first().click()
    await frame.locator('#escape').click()
    await page.waitForTimeout(800)
    assert.ok(!(await page.evaluate(() => document.body.innerText)).includes('hosts'), 'escaping path was opened')
    console.log('Step 7: path outside the library was refused')

    await page.screenshot({ path: path.join(artifactsDir, 'html-artifact.png') })
    console.log('\n✓ html-artifact e2e passed!')
  } catch (error) {
    if (page) await page.screenshot({ path: path.join(artifactsDir, 'html-artifact-failure.png') }).catch(() => {})
    throw error
  } finally {
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
