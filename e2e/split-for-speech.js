// Unit test: the text splitter must never lose a character.
//
// Read-aloud silently skipped sentences for a while because the splitter used
// String.match, which walks past positions where nothing matches — so any
// sentence whose full stop had no space after it ("crumble?Did you think")
// simply vanished and was never read.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

async function main() {
  const out = path.join(os.tmpdir(), `split-${process.pid}.mjs`)
  execFileSync('npx', ['esbuild', 'src/renderer/src/lib/speech.ts', '--bundle', '--format=esm',
    `--outfile=${out}`, '--log-level=error'], { cwd: path.resolve(__dirname, '..') })
  const { splitForSpeech } = await import(out)

  const strip = (t) => t.replace(/\s+/g, '').toLowerCase()
  const cases = [
    ["Did you think I'd crumble?Did you think I'd lay down and die? Not I.", 'punctuation with no following space'],
    ['a'.repeat(2500), 'one run-on with no whitespace at all'],
    ['Short.', 'shorter than the limit'],
    ['Ready?Set!Go. '.repeat(120), 'many boundaries, mixed'],
    ['One sentence that is quite long but still fine. ' .repeat(30), 'long text on clean boundaries'],
    ['   ', 'whitespace only'],
    ['First para.\nSecond para.\nThird para.', 'paragraph breaks preserved'],
  ]

  // Unreal pauses ~1.5s at a newline and runs words together without one, so
  // paragraph breaks must survive into the text that gets synthesised.
  const paragraphs = splitForSpeech('Jim Simons\nWeeks after leaving Stony Brook.', 900)
  assert.ok(paragraphs.join(' ').includes('\n'), 'paragraph break was collapsed')
  console.log('  ok: paragraph breaks survive splitting')

  for (const [input, label] of cases) {
    const parts = splitForSpeech(input, 900)
    assert.equal(strip(parts.join('')), strip(input), `text lost — ${label}`)
    for (const p of parts) {
      assert.ok(p.length <= 900, `part exceeds the API limit (${p.length}) — ${label}`)
      assert.ok(p.trim().length > 0, `empty part emitted — ${label}`)
    }
    console.log(`  ok: ${label} (${parts.length} part${parts.length === 1 ? '' : 's'})`)
  }

  fs.rmSync(out, { force: true })
  console.log('\n✓ splitForSpeech is lossless!')
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
