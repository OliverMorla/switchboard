// Turn the master logo (resources/logo.png) and the tray glyph into every icon the app,
// installer, tray and phone home screen need.
import fs from 'node:fs'
import { Resvg } from '@resvg/resvg-js'

const logo = fs.readFileSync('resources/logo.png').toString('base64')
// Wrap the PNG in an SVG so one renderer handles both; resvg resamples it cleanly.
const logoSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1254" height="1254"><image href="data:image/png;base64,${logo}" width="1254" height="1254"/></svg>`

const render = (svg, out, size) => {
  fs.writeFileSync(out, new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng())
  console.log(out, size)
}
render(logoSvg, 'resources/icon.png', 1024)
render(fs.readFileSync('resources/tray.svg'), 'resources/tray.png', 32)
render(logoSvg, 'src/renderer/public/icon-192.png', 192)
render(logoSvg, 'src/renderer/public/icon-512.png', 512)
render(logoSvg, 'src/renderer/public/apple-touch-icon.png', 180)
render(logoSvg, 'src/renderer/public/favicon.png', 64)
// Android crops a phone's icon to its own shape: black to the edges, the mark inside the safe circle (40%),
// and the logo's own rounded edge clipped away so it can't show as a ring.
const S = 1254
const big = S * 1.06
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" width="${S}" height="${S}"><defs><clipPath id="c"><circle cx="${S / 2}" cy="${S / 2}" r="${S * 0.47}"/></clipPath></defs><rect width="${S}" height="${S}" fill="#000"/><image clip-path="url(#c)" href="data:image/png;base64,${logo}" x="${(S - big) / 2}" y="${(S - big) / 2}" width="${big}" height="${big}"/></svg>`
render(maskable, 'src/renderer/public/icon-maskable-512.png', 512)
