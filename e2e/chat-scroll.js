const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { _electron: electron } = require('playwright')

function createFixtureLibrary() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'local-reader-e2e-scroll-'))
  fs.writeFileSync(path.join(rootDir, 'test.md'), '# Hello\n')
  return { rootDir }
}

/** Helper: get a visible chat textarea */
async function getTextarea(page) {
  const ta = page.locator('textarea[placeholder*="follow-up"], textarea[placeholder*="thinking"]').first()
  await ta.waitFor({ state: 'visible', timeout: 10000 })
  return ta
}

/** Helper: send a chat message */
async function sendMessage(page, text) {
  const ta = await getTextarea(page)
  await ta.fill(text)
  await ta.press('Enter')
}

/** Helper: measure position of the last user message relative to scroll container */
async function measureLastUserMsg(page) {
  return page.evaluate(() => {
    const userMsgs = document.querySelectorAll('[data-role="user"]')
    const lastUser = userMsgs[userMsgs.length - 1]
    if (!lastUser) return null

    let container = lastUser.parentElement
    while (container && getComputedStyle(container).overflowY !== 'auto') {
      container = container.parentElement
    }
    if (!container) return null

    const containerRect = container.getBoundingClientRect()
    const userRect = lastUser.getBoundingClientRect()

    return {
      containerTop: containerRect.top,
      containerHeight: containerRect.height,
      userMsgTop: userRect.top,
      userMsgRelativeTop: userRect.top - containerRect.top,
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      clientHeight: container.clientHeight,
      isScrollable: container.scrollHeight > container.clientHeight + 10
    }
  })
}

async function main() {
  const fixture = createFixtureLibrary()
  const appDir = path.resolve(__dirname, '..')
  const artifactsDir = path.join(appDir, 'test-results')
  fs.mkdirSync(artifactsDir, { recursive: true })

  let app
  let page

  try {
    app = await electron.launch({
      cwd: appDir,
      args: ['.'],
      env: {
        ...process.env,
        LOCAL_READER_E2E: '1',
        LOCAL_READER_E2E_ROOT_DIR: fixture.rootDir
      },
      slowMo: Number(process.env.LOCAL_READER_E2E_SLOW_MO || 0)
    })

    page = await app.firstWindow()
    await page.waitForLoadState('domcontentloaded')
    await page.waitForTimeout(2000)

    await page.screenshot({ path: path.join(artifactsDir, 'scroll-01-initial.png') })
    console.log('Step 1: App launched')

    // Build up conversation history so the container becomes scrollable
    for (let i = 1; i <= 6; i++) {
      await sendMessage(page, `History message ${i}: ${'lorem ipsum dolor sit amet '.repeat(3)}`)
      await page.waitForTimeout(2000) // Wait for response
      console.log(`  Sent filler message ${i}/6`)
    }

    await page.screenshot({ path: path.join(artifactsDir, 'scroll-02-history-built.png') })
    console.log('Step 2: Conversation history built')

    // Verify the container is now scrollable
    const preCheck = await measureLastUserMsg(page)
    console.log(`  Container scrollable: ${preCheck?.isScrollable}, scrollHeight: ${preCheck?.scrollHeight}, clientHeight: ${preCheck?.clientHeight}`)

    // Debug: check how many user messages exist and what the scroll state is
    const preCount = await page.evaluate(() => document.querySelectorAll('[data-role="user"]').length)
    console.log(`  User messages before target: ${preCount}`)

    // Now send the target message and check scroll position
    await sendMessage(page, 'TARGET MESSAGE — should appear near top after sending')

    // Wait for user message to appear
    await page.waitForFunction(
      () => {
        const msgs = document.querySelectorAll('[data-role="user"]')
        const last = msgs[msgs.length - 1]
        return last && last.textContent?.includes('TARGET MESSAGE')
      },
      {},
      { timeout: 5000 }
    )

    await page.waitForTimeout(1500) // Let scroll settle

    await page.screenshot({ path: path.join(artifactsDir, 'scroll-03-target-sent.png') })

    const info = await measureLastUserMsg(page)
    console.log('Step 3: Target message measurements:', JSON.stringify(info, null, 2))

    assert.ok(info, 'Could not find user message or scroll container')
    assert.ok(info.isScrollable, 'Scroll container should be scrollable with history')

    const relPos = info.userMsgRelativeTop / info.containerHeight
    console.log(`  Target message at ${(relPos * 100).toFixed(1)}% from top`)

    assert.ok(
      relPos < 0.25,
      `User message should be in top 25% of container after sending, but is at ${(relPos * 100).toFixed(1)}%`
    )
    console.log('PASS: Target message scrolled to near top of chat panel')

    // Send one more to verify it works consistently
    await page.waitForTimeout(1000)
    await sendMessage(page, 'SECOND TARGET — also should be near top')
    await page.waitForFunction(
      () => {
        const msgs = document.querySelectorAll('[data-role="user"]')
        const last = msgs[msgs.length - 1]
        return last && last.textContent?.includes('SECOND TARGET')
      },
      {},
      { timeout: 5000 }
    )
    await page.waitForTimeout(1500)

    await page.screenshot({ path: path.join(artifactsDir, 'scroll-04-second-target.png') })

    const info2 = await measureLastUserMsg(page)
    const relPos2 = info2.userMsgRelativeTop / info2.containerHeight
    console.log(`  Second target at ${(relPos2 * 100).toFixed(1)}% from top`)

    assert.ok(
      relPos2 < 0.25,
      `Second target should be in top 25%, but is at ${(relPos2 * 100).toFixed(1)}%`
    )
    console.log('PASS: Second target also near top')

    console.log('\n✓ All scroll tests passed')
  } catch (err) {
    if (page) {
      await page.screenshot({ path: path.join(artifactsDir, 'scroll-FAIL.png') }).catch(() => {})
    }
    console.error('FAIL:', err.message)
    process.exitCode = 1
  } finally {
    if (app) await app.close()
    fs.rmSync(fixture.rootDir, { recursive: true, force: true })
  }
}

main()
