// E2E: the bundled syllabus skill's template works as a living artifact.
//
// Uses the real resources/example-skills/syllabus/template.html: the
// Now / Last done / Up next cards render from the state block; clicking an
// item's status advances it, stamps startedAt, appends a log event, and
// persists all of that into the file's proread-state block only; a source
// link opens the library file in a new tab. Also checks that opening a
// library installs the skill (SKILL.md + template.html) into .claude/skills.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')
const { buildPdf } = require('./helpers/build-pdf')

const STATE_RE = /(<script type="application\/json" id="proread-state">)([\s\S]*?)(<\/script>)/

async function main() {
  const appDir = path.resolve(__dirname, '..')
  const template = fs.readFileSync(path.join(appDir, 'resources/example-skills/syllabus/template.html'), 'utf-8')
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-syllabus-'))
  fs.mkdirSync(path.join(rootDir, 'reading'))
  fs.writeFileSync(path.join(rootDir, 'reading', 'notes.md'), '# Notes\n\nSOURCE FILE BODY\n')
  // Agent files + skills are written once the library has an indexed document.
  fs.writeFileSync(path.join(rootDir, 'reading', 'book.pdf'), buildPdf(['A short book']), 'binary')

  // Point the example item's source at a real library file.
  const state = JSON.parse(template.match(STATE_RE)[2])
  state.modules[0].items[0].source = { path: '/reading/notes.md', label: 'Notes' }
  const original = template.replace(STATE_RE, (_m, a, _b, c) => a + JSON.stringify(state) + c)
  const file = path.join(rootDir, 'plan.html')
  fs.writeFileSync(file, original)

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

    await page.getByText('plan.html', { exact: true }).first().click({ timeout: 15000 })
    const frame = page.frameLocator('iframe[title="plan.html"]')
    await frame.locator('.card.now').waitFor({ timeout: 10000 })
    assert.match(await frame.locator('.card.now').innerText(), /Second reading/)
    assert.match(await frame.locator('.card.last').innerText(), /First reading/)
    const nextText = await frame.locator('.card.next').innerText()
    assert.match(nextText, /Practice problems/)
    assert.doesNotMatch(nextText, /Synthesis essay/, 'blocked item shown in Up next')
    assert.match(await frame.locator('.item.waiting').innerText(), /waiting on Second reading, Practice problems/)
    assert.match(await frame.locator('.progress .count').innerText(), /1 \/ 4 done/)
    console.log('Step 1: cards, progress, and the frontier (blocked item held back) render from state')
    await page.screenshot({ path: path.join(appDir, 'test-results', 'syllabus-artifact.png') })

    await frame.locator('[data-cycle="basics-3"]').click()
    await frame.locator('.card.now').filter({ hasText: 'Practice problems' }).waitFor({ timeout: 5000 })
    let saved
    for (let i = 0; i < 20; i++) {
      saved = fs.readFileSync(file, 'utf-8')
      if (saved !== original) break
      await page.waitForTimeout(150)
    }
    const savedState = JSON.parse(saved.match(STATE_RE)[2])
    const item = savedState.modules[0].items[2]
    assert.equal(item.status, 'doing')
    assert.match(item.startedAt, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/)
    const last = savedState.log[savedState.log.length - 1]
    assert.deepEqual([last.item, last.event], ['basics-3', 'started'])
    assert.equal(savedState.log.length, state.log.length + 1, 'log is append-only')
    assert.equal(saved.replace(STATE_RE, ''), original.replace(STATE_RE, ''), 'bytes outside the state block changed')
    console.log('Step 2: status click stamped startedAt, appended a log event, persisted only the state block')

    // Finish both prerequisites: the dependent item joins the frontier.
    await frame.locator('[data-cycle="basics-2"]').click()
    await frame.locator('[data-cycle="basics-3"]').click()
    await frame.locator('.card.next').filter({ hasText: 'Synthesis essay' }).waitFor({ timeout: 5000 })
    console.log('Step 2b: finishing both prerequisites unblocked the dependent item')

    await frame.locator('[data-open="basics-1"]').first().click()
    await page.getByText('SOURCE FILE BODY').first().waitFor({ state: 'visible', timeout: 10000 })
    console.log('Step 3: source link ("/…" = library root) opened the file in a new tab')

    const skillDir = path.join(rootDir, '.claude', 'skills', 'syllabus')
    for (let i = 0; i < 120 && !fs.existsSync(path.join(skillDir, 'template.html')); i++) {
      await page.waitForTimeout(500)
    }
    assert.ok(fs.existsSync(path.join(skillDir, 'SKILL.md')), 'syllabus SKILL.md not installed')
    assert.ok(fs.existsSync(path.join(skillDir, 'template.html')), 'syllabus template.html not installed')
    console.log('Step 4: syllabus skill (SKILL.md + template.html) installed into the library')

    console.log('\n✓ syllabus-artifact e2e passed!')
  } catch (error) {
    if (page) await page.screenshot({ path: path.join(appDir, 'test-results', 'syllabus-artifact-failure.png') }).catch(() => {})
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
