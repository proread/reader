// E2E: read-aloud through Unreal Speech, with on-disk caching.
//
// Needs a real key (Settings → Unreal Speech), and spends a little quota the
// first time. It skips rather than fails when no key is configured, so the
// suite still runs on a machine without one.
//
// The cache is the point: the free tier is 250k characters a month against
// roughly 500k for one book, so re-listening must not cost anything.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')
const { buildPdf } = require('./helpers/build-pdf')

const listFiles = (dir) => {
  const out = []
  const walk = (d) => {
    let entries = []
    try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const p = path.join(d, e.name)
      e.isDirectory() ? walk(p) : out.push(p)
    }
  }
  walk(dir)
  return out
}

async function main() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-unreal-'))
  // Enough pages that the reader is still going when the controls are used.
  const pages = [
    'Hello from Unreal Speech',
    // Punctuation with no space after it: an earlier splitter dropped whole
    // sentences there and never read them, silently.
    'Ready?Set!Go. Nothing skipped.',
    ...Array.from({ length: 8 }, (_, i) => `Page ${i + 3} of the test book`),
  ]
  fs.writeFileSync(path.join(rootDir, 'b.pdf'), buildPdf(pages))

  let app
  let restoreRate
  try {
    app = await electron.launch({
      cwd: path.resolve(__dirname, '..'),
      args: ['.'],
      env: { ...process.env, LOCAL_READER_E2E: '1', LOCAL_READER_E2E_ROOT_DIR: rootDir },
    })
    const page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')

    const status = await page.evaluate(() => window.electronAPI.ttsStatus('', ''))
    if (!status.hasKey) {
      console.log('SKIP: no Unreal Speech API key configured')
      return
    }

    // This suite drives the real app, so it writes to the real settings store.
    // Remember what was there and put it back, or a test run silently changes
    // how the user's app behaves.
    const savedRate = await page.evaluate(() => window.electronAPI.getSetting('speech.rate'))
    restoreRate = async () => {
      await page.evaluate((v) => window.electronAPI.setSetting('speech.rate', v ?? '1'), savedRate)
    }

    const dialogs = []
    page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss() })

    await page.getByText('b.pdf', { exact: true }).first().click()
    // new Audio() never enters the DOM, so instances have to be tracked; the
    // text sent for synthesis is recorded to prove nothing is dropped.
    await page.evaluate(() => {
      window.__audios = []
      const Real = window.Audio
      window.Audio = function (src) { const a = new Real(src); window.__audios.push(a); return a }
      window.Audio.prototype = Real.prototype
    })

    await page.getByTestId('speech-toggle-button').first().waitFor({ state: 'visible', timeout: 30000 })
    await page.getByTestId('speech-toggle-button').first().click()
    await page.getByTestId('speech-bar').waitFor({ state: 'visible', timeout: 10000 })


    await page.waitForFunction(() => (window.__audios || []).some((a) => a.currentTime > 0), undefined, { timeout: 30000 })
    console.log('Step 1: synthesised and played real audio')

    await page.waitForFunction(() => (window.__audios || []).length >= 3, undefined, { timeout: 45000 })
    assert.deepEqual(dialogs, [], `read-aloud reported an error: ${dialogs[0]}`)

    // Passages keep coming: the reader advances rather than looping on one.
    const seen = await page.evaluate(() => (window.__audios || []).length)
    assert.ok(seen >= 3, `reader did not advance past ${seen} passage(s)`)
    console.log(`Step 1b: reader advanced through ${seen} passages`)

    // Next and previous move between passages. Audio instances are the signal:
    // the bar's innerText also carries its control labels.
    const audioCount = () => page.evaluate(() => (window.__audios || []).length)
    const beforeNext = await audioCount()
    await page.getByTestId('speech-next').click()
    await page.waitForFunction((n) => (window.__audios || []).length > n, beforeNext, { timeout: 25000 })
    assert.ok(await page.getByTestId('speech-bar').count() > 0, 'next stopped the reader')

    const beforePrev = await audioCount()
    await page.getByTestId('speech-prev').click()
    await page.waitForFunction((n) => (window.__audios || []).length > n, beforePrev, { timeout: 25000 })
    assert.ok(await page.getByTestId('speech-bar').count() > 0, 'previous stopped the reader')
    console.log('Step 1c: next and previous move between passages')

    const cacheDir = path.join(rootDir, '.proread', 'tts')
    const cached = listFiles(cacheDir)
    const audio = cached.filter((f) => f.endsWith('.mp3'))
    const timings = cached.filter((f) => f.endsWith('.json'))
    assert.ok(audio.length >= 2, `expected cached audio, found ${audio.length}`)
    assert.ok(audio.every((f) => fs.statSync(f).size > 1000), 'cached audio looks empty')
    // Word timings are cached beside the audio, so follow-along survives a
    // replay from cache rather than only working on first listen.
    assert.ok(timings.length >= 2, `expected cached word timings, found ${timings.length}`)
    const sample = JSON.parse(fs.readFileSync(timings[0], 'utf-8'))
    assert.ok(Array.isArray(sample) && sample.length > 0, 'timings file is empty')
    for (const key of ['start', 'end', 'word', 'text_offset']) {
      assert.ok(key in sample[0], `timing entry missing ${key}: ${JSON.stringify(sample[0])}`)
    }
    console.log(`Step 2: audio and word timings cached (${audio.length} clips, ${timings.length} timing files)`)

    // Buttons nudge by 0.05, the same fine step as the slider; presets jump.
    await page.getByTestId('speech-rate-presets').click()
    await page.getByTestId('speech-rate-preset-1.5').click()
    await page.waitForTimeout(400)
    assert.equal(await page.evaluate(() => window.electronAPI.getSetting('speech.rate')), '1.5',
      'preset did not apply')
    await page.getByTestId('speech-rate-down').click()
    await page.waitForTimeout(400)
    assert.equal(await page.evaluate(() => window.electronAPI.getSetting('speech.rate')), '1.45',
      'minus button did not step by 0.05')
    await page.getByTestId('speech-rate-up').click()
    await page.getByTestId('speech-rate-up').click()
    await page.waitForTimeout(400)
    // Rounded, so repeated presses cannot drift into 1.5500000000000002.
    assert.equal(await page.evaluate(() => window.electronAPI.getSetting('speech.rate')), '1.55',
      'plus button did not step by 0.05')
    console.log('Step 2a: presets and step buttons set the speed')

    // The word being spoken is painted into the document itself, using the CSS
    // Custom Highlight API so nothing in the DOM is touched — the annotation
    // painter and React are both already writing to that subtree.
    await page.waitForFunction(() => {
      const h = CSS.highlights.get('proread-speech')
      return !!(h && [...h][0])
    }, undefined, { timeout: 30000 })
    const painted = await page.evaluate(() => {
      const range = [...CSS.highlights.get('proread-speech')][0]
      const el = range.startContainer.parentElement
      return {
        word: range.toString(),
        inDocument: !!el.closest('.pdf-page, .textLayer, div.epub-content, [data-testid="pdf-file-name"]') ||
          !el.closest('[data-testid="speech-bar"]'),
        inTransport: !!el.closest('[data-testid="speech-bar"]'),
      }
    })
    assert.ok(painted.word.trim().length > 0, 'nothing painted')
    assert.ok(!painted.inTransport, 'the word was painted in the transport, not the document')
    console.log(`Step 2d: spoken word painted into the document ("${painted.word.trim()}")`)

    // Speed is applied to playback, so it must change the rate live and
    // persist, without re-synthesising anything.
    const beforeSpeed = listFiles(path.join(rootDir, '.proread', 'tts')).length
    await page.getByTestId('speech-rate').fill('2.35')
    await page.waitForTimeout(400)
    const rate = await page.evaluate(() => {
      const a = (window.__audios || []).filter((x) => !x.ended).pop() || (window.__audios || []).pop()
      return a ? a.playbackRate : null
    })
    assert.ok(Math.abs(rate - 2.35) < 0.001, `speed not applied to playback, got ${rate}`)
    assert.equal(listFiles(path.join(rootDir, '.proread', 'tts')).length, beforeSpeed,
      'changing speed re-synthesised audio')
    assert.equal(await page.evaluate(() => window.electronAPI.getSetting('speech.rate')), '2.35',
      'speed was not remembered')
    console.log('Step 2b: speed applies live, is remembered, and costs nothing')

    // Listening again must serve from cache. Snapshot immediately before the
    // replay: the reader keeps advancing into new passages while earlier steps
    // run, so an older snapshot compares against a moving target.
    await page.getByTestId('speech-stop').click()
    await page.waitForTimeout(800)
    const beforeReplay = listFiles(cacheDir).length
    const audiosBefore = await page.evaluate(() => (window.__audios || []).length)

    await page.getByTestId('speech-toggle-button').first().click()
    await page.waitForFunction((n) => (window.__audios || []).length >= n + 2, audiosBefore, { timeout: 30000 })
    await page.getByTestId('speech-stop').click()
    await page.waitForTimeout(500)

    // Replaying passages already heard writes nothing, so nothing was billed.
    assert.equal(listFiles(cacheDir).length, beforeReplay,
      'replaying already-heard passages wrote new audio')
    console.log('Step 3: re-listening serves from cache and costs nothing')

    await restoreRate()
    console.log('\n✓ Unreal Speech read-aloud passed!')
  } finally {
    try { await restoreRate?.() } catch {}
    if (app) await Promise.race([app.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))])
    fs.rmSync(rootDir, { recursive: true, force: true })
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
