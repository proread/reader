import { execFileSync, spawn } from 'child_process'
import { createHash } from 'crypto'
import * as fs from 'fs'
import * as http from 'http'
import * as os from 'os'
import * as path from 'path'
import { afterEach, describe, expect, it } from 'vitest'
import { appBundleOf, detectInstall, downloadVerified, shq, updateScript } from './updater'
import { newestRelease } from './updates'

const tmp: string[] = []
// A space in the path exercises the script's quoting everywhere.
function tmpdir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'proread updater '))
  tmp.push(d)
  return d
}
afterEach(() => {
  for (const d of tmp.splice(0)) {
    try { fs.chmodSync(d, 0o755) } catch {}
    fs.rmSync(d, { recursive: true, force: true })
  }
})

function fakeApp(dir: string, version: string): string {
  const app = path.join(dir, 'Proread.app')
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true })
  fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<plist><dict><key>CFBundleShortVersionString</key><string>${version}</string></dict></plist>`)
  fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'Proread'), '#!/bin/sh\n')
  return app
}
const versionOf = (app: string): string =>
  /<string>([^<]+)<\/string>/.exec(fs.readFileSync(path.join(app, 'Contents', 'Info.plist'), 'utf-8'))![1]

// Run the script the way the app does, against a stand-in "Proread" process.
async function runScript(script: string, dir: string): Promise<void> {
  const file = path.join(dir, 'update.sh')
  fs.writeFileSync(file, script, { mode: 0o700 })
  await new Promise<void>((resolve, reject) => {
    const p = spawn('/bin/bash', [file], { stdio: 'ignore' })
    p.on('exit', () => resolve())
    p.on('error', reject)
  })
}

describe('appBundleOf', () => {
  it('finds the .app an executable lives in', () => {
    expect(appBundleOf('/Applications/Proread.app/Contents/MacOS/Proread')).toBe('/Applications/Proread.app')
    expect(appBundleOf('/Users/me/My Apps/Proread.app/Contents/MacOS/Proread')).toBe('/Users/me/My Apps/Proread.app')
  })
  it('is null outside a bundle (dev runs)', () => {
    expect(appBundleOf('/repo/node_modules/electron/dist/Electron')).toBeNull()
  })
})

describe('detectInstall', () => {
  it('is Homebrew when brew and its Caskroom entry for proread exist', () => {
    const d = tmpdir()
    const brew = path.join(d, 'brew'); fs.writeFileSync(brew, '')
    const cask = path.join(d, 'Caskroom', 'proread'); fs.mkdirSync(cask, { recursive: true })
    expect(detectInstall(fakeApp(d, '1'), { brews: [brew], caskrooms: [cask] })).toEqual({ kind: 'brew', brew })
  })
  it('is a direct install without a Caskroom entry, when the app folder is writable', () => {
    const d = tmpdir()
    const brew = path.join(d, 'brew'); fs.writeFileSync(brew, '')
    expect(detectInstall(fakeApp(d, '1'), { brews: [brew], caskrooms: [path.join(d, 'none')] })).toEqual({ kind: 'direct' })
  })
  it("can't update an app in a folder it can't write to, or a dev run", () => {
    const d = tmpdir()
    const app = fakeApp(d, '1')
    fs.chmodSync(d, 0o555)
    expect(detectInstall(app, { brews: [], caskrooms: [] })).toEqual({ kind: 'unsupported' })
    expect(detectInstall(null)).toEqual({ kind: 'unsupported' })
  })
})

describe('newestRelease: the .dmg and its checksum', () => {
  const sha = 'a'.repeat(64)
  it('takes the arm64 .dmg and the SHA-256 from GitHub’s digest', () => {
    const r = newestRelease([{
      tag_name: 'v0.2.0-alpha.51', html_url: 'u', name: 'n',
      assets: [
        { name: 'Proread-0.2.0-alpha.51-arm64.dmg.blockmap', browser_download_url: 'b', digest: `sha256:${'b'.repeat(64)}` },
        { name: 'Proread-0.2.0-alpha.51-arm64.dmg', browser_download_url: 'd', digest: `sha256:${sha}` },
      ],
    }])
    expect(r).toMatchObject({ dmgUrl: 'd', dmgSha256: sha })
  })
  it('has no checksum when GitHub gave none (so no one-click install)', () => {
    const r = newestRelease([{ tag_name: 'v1.0.0', assets: [{ name: 'Proread-1.0.0-arm64.dmg', browser_download_url: 'd' }] }])
    expect(r?.dmgUrl).toBe('d')
    expect(r?.dmgSha256).toBeUndefined()
  })
})

describe('shq', () => {
  it('quotes anything bash could misread', () => {
    const nasty = `/Users/me/it's "my" $HOME/a b;rm -rf x`
    expect(execFileSync('/bin/bash', ['-c', `printf %s ${shq(nasty)}`]).toString()).toBe(nasty)
  })
})

describe('downloadVerified', () => {
  const body = Buffer.from('pretend this is a dmg')
  const good = createHash('sha256').update(body).digest('hex')
  async function serve(): Promise<{ url: string; close: () => void }> {
    const server = http.createServer((_req, res) => { res.setHeader('content-length', body.length); res.end(body) })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
    const { port } = server.address() as { port: number }
    return { url: `http://127.0.0.1:${port}/`, close: () => server.close() }
  }

  it('keeps a download whose checksum matches, reporting progress', async () => {
    const s = await serve()
    const dest = path.join(tmpdir(), 'x.dmg')
    const seen: number[] = []
    await downloadVerified(s.url + 'x.dmg', good, dest, (f) => seen.push(f), s.url)
    s.close()
    expect(fs.readFileSync(dest)).toEqual(body)
    expect(seen.at(-1)).toBe(1)
  })
  it('deletes a download whose checksum doesn’t match', async () => {
    const s = await serve()
    const dest = path.join(tmpdir(), 'x.dmg')
    await expect(downloadVerified(s.url + 'x.dmg', 'f'.repeat(64), dest, undefined, s.url)).rejects.toThrow(/checksum/)
    s.close()
    expect(fs.existsSync(dest)).toBe(false)
  })
  it('only downloads from Proread’s own releases, and only with a checksum', async () => {
    await expect(downloadVerified('https://example.com/evil.dmg', good, '/dev/null')).rejects.toThrow(/Not a Proread release/)
    await expect(downloadVerified('https://github.com/proread/reader/releases/download/v1/x.dmg', '', '/dev/null')).rejects.toThrow(/No checksum/)
  })
})

// The install itself, for real: hdiutil, ditto and the swap (macOS only).
describe.skipIf(process.platform !== 'darwin')('updateScript', () => {
  function dmgOf(dir: string, version: string): string {
    const src = path.join(dir, 'dmg-src')
    fs.mkdirSync(src)
    fakeApp(src, version)
    const dmg = path.join(dir, 'new.dmg')
    execFileSync('hdiutil', ['create', '-quiet', '-fs', 'HFS+', '-format', 'UDZO', '-srcfolder', src, '-volname', 'Proread', dmg])
    return dmg
  }

  it('direct: waits for Proread to exit, swaps in the new app, and cleans up', async () => {
    const d = tmpdir()
    const app = fakeApp(d, '0.0.1')
    const dmg = dmgOf(d, '9.9.9')
    const proread = spawn('sleep', ['3']) // stands in for Proread, still quitting
    const log = path.join(d, 'update.log')
    const done = runScript(updateScript({ kind: 'direct', pid: proread.pid!, app, log, dmg, relaunch: false }), d)
    await new Promise((r) => setTimeout(r, 1500))
    expect(versionOf(app)).toBe('0.0.1') // nothing touched while Proread still runs
    await done
    expect(versionOf(app)).toBe('9.9.9')
    expect(fs.existsSync(app + '.new')).toBe(false)
    expect(fs.existsSync(app + '.old')).toBe(false)
    expect(fs.existsSync(dmg)).toBe(false)
    expect(fs.readFileSync(log, 'utf-8')).toMatch(/updated/)
  }, 60000)

  it('direct: a broken download leaves the current app untouched', async () => {
    const d = tmpdir()
    const app = fakeApp(d, '0.0.1')
    const dmg = path.join(d, 'broken.dmg')
    fs.writeFileSync(dmg, 'not a disk image')
    const log = path.join(d, 'update.log')
    await runScript(updateScript({ kind: 'direct', pid: 999999, app, log, dmg, relaunch: false }), d)
    expect(versionOf(app)).toBe('0.0.1')
    expect(fs.existsSync(app + '.old')).toBe(false)
    expect(fs.readFileSync(log, 'utf-8')).toMatch(/kept the current version/)
  }, 60000)

  it('brew: runs brew upgrade --cask proread with a fresh tap', async () => {
    const d = tmpdir()
    const record = path.join(d, 'brew-called')
    const brew = path.join(d, 'brew')
    fs.writeFileSync(brew, `#!/bin/bash\necho "AUTO=$HOMEBREW_AUTO_UPDATE_SECS ARGS=$*" > ${shq(record)}\n`, { mode: 0o755 })
    const log = path.join(d, 'update.log')
    await runScript(updateScript({ kind: 'brew', pid: 999999, app: fakeApp(d, '1'), log, brew, relaunch: false }), d)
    expect(fs.readFileSync(record, 'utf-8').trim()).toBe('AUTO=0 ARGS=upgrade --cask proread')
    expect(fs.readFileSync(log, 'utf-8')).toMatch(/updated/)
  }, 30000)
})
