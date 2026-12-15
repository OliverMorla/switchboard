// Launch images for a Home Screen app on iOS (apple-touch-startup-image): the app icon in the middle of a
// black or white screen, made from icon-512.png with nothing but zlib.
//   node scripts/launch-images.mjs
// For now only the check described in docs/design.md (a Pro Max, upright, light and dark), to learn whether
// iOS 26 still asks for these at all. SIZES is where the other screens go if it does.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const PUBLIC = path.join(import.meta.dirname, '../src/renderer/public')
/** Screen in points, pixel ratio. */
const SIZES = [{ w: 440, h: 956, dpr: 3 }]
const THEMES = { light: [255, 255, 255], dark: [0, 0, 0] }
/** The icon's size on the launch screen, in points (as on the Home Screen, a little larger). */
const ICON_PT = 120

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc = (buf) => {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  data.copy(out, 8)
  out.writeUInt32BE(crc(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/** An 8-bit RGB or RGBA, non-interlaced PNG (icon-512.png is RGBA) as width, height, channels and pixels. */
export function decodePng(file) {
  const buf = Buffer.isBuffer(file) ? file : fs.readFileSync(file)
  let pos = 8, w = 0, h = 0, n = 4
  const idat = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos), type = buf.toString('latin1', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      w = data.readUInt32BE(0)
      h = data.readUInt32BE(4)
      if (data[8] !== 8 || (data[9] !== 6 && data[9] !== 2) || data[12] !== 0) throw new Error('only 8-bit RGB or RGBA without interlacing')
      n = data[9] === 6 ? 4 : 3
    }
    if (type === 'IDAT') idat.push(data)
    pos += 12 + len
  }
  const raw = zlib.inflateSync(Buffer.concat(idat)), stride = w * n, px = Buffer.alloc(stride * h)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1))
    for (let x = 0; x < stride; x++) {
      const a = x >= n ? px[y * stride + x - n] : 0, b = y ? px[(y - 1) * stride + x] : 0, c = x >= n && y ? px[(y - 1) * stride + x - n] : 0
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]
      px[y * stride + x] = (line[x] + pred) & 0xff
    }
  }
  return { w, h, n, px }
}

/** An RGB PNG, each row with the filter that leaves the smallest numbers (the usual heuristic). */
export function encodePng(w, h, rgb) {
  const stride = w * 3, raw = Buffer.alloc((stride + 1) * h), row = Buffer.alloc(stride)
  for (let y = 0; y < h; y++) {
    let bestSum = Infinity
    for (let f = 0; f < 5; f++) {
      let sum = 0
      for (let x = 0; x < stride; x++) {
        const v = rgb[y * stride + x], a = x >= 3 ? rgb[y * stride + x - 3] : 0, b = y ? rgb[(y - 1) * stride + x] : 0, c = x >= 3 && y ? rgb[(y - 1) * stride + x - 3] : 0
        const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        const d = (v - [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]) & 0xff
        row[x] = d
        sum += d < 128 ? d : 256 - d
      }
      if (sum < bestSum) {
        bestSum = sum
        raw[y * (stride + 1)] = f
        row.copy(raw, y * (stride + 1) + 1)
      }
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))])
}

/** The icon at `size` px (an average of the pixels each one covers), laid over `bg`. */
function iconOn(icon, size, bg) {
  const out = Buffer.alloc(size * size * 3), k = icon.w / size
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0, n = 0
      for (let sy = Math.floor(y * k); sy < Math.ceil((y + 1) * k); sy++)
        for (let sx = Math.floor(x * k); sx < Math.ceil((x + 1) * k); sx++) {
          const i = (sy * icon.w + sx) * 4, al = icon.px[i + 3] / 255
          r += icon.px[i] * al
          g += icon.px[i + 1] * al
          b += icon.px[i + 2] * al
          a += al
          n++
        }
      const o = (y * size + x) * 3, cover = a / n
      out[o] = Math.round(r / n + bg[0] * (1 - cover))
      out[o + 1] = Math.round(g / n + bg[1] * (1 - cover))
      out[o + 2] = Math.round(b / n + bg[2] * (1 - cover))
    }
  return out
}

export function launchImage(icon, { w, h, dpr }, bg) {
  const W = w * dpr, H = h * dpr, size = ICON_PT * dpr, rgb = Buffer.alloc(W * H * 3)
  for (let i = 0; i < rgb.length; i += 3) rgb.set(bg, i)
  const mark = iconOn(icon, size, bg), left = Math.round((W - size) / 2), top = Math.round((H - size) / 2)
  for (let y = 0; y < size; y++) mark.copy(rgb, ((top + y) * W + left) * 3, y * size * 3, (y + 1) * size * 3)
  return encodePng(W, H, rgb)
}

if (process.argv[1] === import.meta.filename) {
  const icon = decodePng(path.join(PUBLIC, 'icon-512.png'))
  fs.mkdirSync(path.join(PUBLIC, 'launch'), { recursive: true })
  for (const s of SIZES)
    for (const [name, bg] of Object.entries(THEMES)) {
      const file = path.join(PUBLIC, 'launch', `${s.w}x${s.h}-${name}.png`)
      fs.writeFileSync(file, launchImage(icon, s, bg))
      console.log(path.relative(process.cwd(), file), fs.statSync(file).size, 'bytes')
    }
}
