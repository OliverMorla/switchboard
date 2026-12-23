// Turn the master logo (resources/logo.svg) and the tray glyph (resources/tray.svg) into every icon
// the app, installer, tray, demo and phone home screen need. Run with `npm run icons`.
// Each size is drawn from the vector, not scaled down from one big PNG, so the small ones stay sharp.
import fs from 'node:fs'
import { Resvg } from '@resvg/resvg-js'

const logo = fs.readFileSync('resources/logo.svg', 'utf8')

const render = (svg, out, size) => {
  fs.writeFileSync(out, new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng())
  console.log(out, size)
}
// electron-builder also turns icon.png into the Windows .exe icon (taskbar, Task Manager, shortcuts)
// and the macOS .icns.
render(logo, 'resources/icon.png', 1024)
render(logo, 'demo/public/icon.png', 1024)
render(fs.readFileSync('resources/tray.svg', 'utf8'), 'resources/tray.png', 32)
render(logo, 'src/renderer/public/icon-192.png', 192)
render(logo, 'src/renderer/public/icon-512.png', 512)
render(logo, 'src/renderer/public/apple-touch-icon.png', 180)
render(logo, 'src/renderer/public/favicon.png', 64)
// Android crops a phone's icon to its own shape: black to the edges and the whole mark, the dot too,
// inside the safe circle (40%). The logo's rounded plate is dropped, so no edge of it can show as a ring.
const plate = /<rect x="64"[^>]*\/>\s*<rect x="65\.5"[^>]*\/>/
const inner = logo.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '')
if (!plate.test(inner)) throw new Error('logo.svg: the plate (two rects at 64 and 65.5) was not found')
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><rect width="1024" height="1024" fill="#000"/><g transform="translate(512 512) scale(0.86) translate(-512 -512)">${inner.replace(plate, '')}</g></svg>`
render(maskable, 'src/renderer/public/icon-maskable-512.png', 512)
