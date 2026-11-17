// Renders the Proread app icons from proread-p.svg (the original "P" mark).
//
// Two versions, drawn as standard macOS app icons (a rounded square inset on
// a 1024px canvas with a soft shadow):
//   icon-light.png  black P on white   (the bundle icon: Finder, Spotlight, .dmg)
//   icon-dark.png   white P on near-black
// plus icon.icns (light) for the app bundle.
//
// Uses the project's own Electron to rasterize, so no extra tools are needed:
//   npx electron resources/icons/render-icons.cjs
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')

const DIR = __dirname
const SIZE = 1024
const svg = fs.readFileSync(path.join(DIR, 'proread-p.svg'), 'utf-8')
  .replace(/width="\d+" height="\d+"/, '')

const VARIANTS = {
  light: { bg: '#ffffff', edge: 'rgba(0,0,0,0.10)', fg: '#111111' },
  dark: { bg: '#1c1c1e', edge: 'rgba(255,255,255,0.10)', fg: '#f5f5f7' },
}

// Apple's macOS icon grid: 824px rounded square inset 100px, ~185px corners.
const page = (v) => `<!doctype html><html><head><style>
html, body { margin: 0; width: ${SIZE}px; height: ${SIZE}px; background: transparent; }
.tile { position: absolute; left: 100px; top: 100px; width: 824px; height: 824px; border-radius: 185px;
  background: ${v.bg}; box-shadow: 0 12px 28px rgba(0,0,0,0.28), inset 0 0 0 2px ${v.edge};
  display: flex; align-items: center; justify-content: center; color: ${v.fg}; }
.tile svg { height: 500px; width: auto; display: block; }
</style></head><body><div class="tile">${svg}</div></body></html>`

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: SIZE, height: SIZE, show: false, frame: false, transparent: true, useContentSize: true, webPreferences: { offscreen: true } })
  for (const [name, v] of Object.entries(VARIANTS)) {
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(page(v)))
    await new Promise((r) => setTimeout(r, 300))
    const image = await win.webContents.capturePage({ x: 0, y: 0, width: SIZE, height: SIZE })
    const png = image.resize({ width: SIZE, height: SIZE }).toPNG()
    fs.writeFileSync(path.join(DIR, `icon-${name}.png`), png)
    console.log(`icon-${name}.png`)
  }
  // icon.icns from the light version, at every size macOS asks for.
  const set = path.join(DIR, 'icon.iconset')
  fs.rmSync(set, { recursive: true, force: true })
  fs.mkdirSync(set)
  for (const s of [16, 32, 128, 256, 512]) {
    for (const [scale, px] of [['', s], ['@2x', s * 2]]) {
      execFileSync('sips', ['-z', String(px), String(px), path.join(DIR, 'icon-light.png'), '--out', path.join(set, `icon_${s}x${s}${scale}.png`)], { stdio: 'ignore' })
    }
  }
  execFileSync('iconutil', ['-c', 'icns', set, '-o', path.join(DIR, 'icon.icns')])
  fs.rmSync(set, { recursive: true, force: true })
  console.log('icon.icns')
  app.quit()
})
