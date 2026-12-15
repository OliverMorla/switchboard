import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { inflateSync } from 'node:zlib'

// The icon is 8-bit RGBA, not interlaced: undo the per-row filters, no library needed.
function readPng(buf: Buffer): { width: number; height: number; data: Uint8Array } {
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  expect([buf[24], buf[25], buf[28]]).toEqual([8, 6, 0])
  const idat: Buffer[] = []
  for (let i = 8; i < buf.length; ) {
    const len = buf.readUInt32BE(i)
    if (buf.toString('latin1', i + 4, i + 8) === 'IDAT') idat.push(buf.subarray(i + 8, i + 8 + len))
    i += len + 12
  }
  const raw = inflateSync(Buffer.concat(idat))
  const row = width * 4
  const data = new Uint8Array(row * height)
  for (let y = 0; y < height; y++) {
    const f = raw[y * (row + 1)]!
    for (let x = 0; x < row; x++) {
      const v = raw[y * (row + 1) + 1 + x]!
      const a = x >= 4 ? data[y * row + x - 4]! : 0
      const b = y > 0 ? data[(y - 1) * row + x]! : 0
      const c = x >= 4 && y > 0 ? data[(y - 1) * row + x - 4]! : 0
      const pa = Math.abs(b - c), pb = Math.abs(a - c), pc = Math.abs(a + b - 2 * c)
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f]!
      data[y * row + x] = (v + pred) & 255
    }
  }
  return { width, height, data }
}

describe('maskable icon', () => {
  const p = readPng(fs.readFileSync('src/renderer/public/icon-maskable-512.png'))
  const px = (x: number, y: number): number[] => [...p.data.subarray((y * p.width + x) * 4, (y * p.width + x) * 4 + 4)]
  it('keeps the mark inside the safe circle (40% of the size) that every launcher shape shows', () => {
    let far = 0
    for (let y = 0; y < p.height; y++)
      for (let x = 0; x < p.width; x++) {
        const [r, g, b] = px(x, y) as [number, number, number]
        // The orange wire and its glow.
        if (r > 150 && g < 150 && b < 90) far = Math.max(far, Math.hypot(x - p.width / 2, y - p.height / 2))
      }
    expect(far).toBeLessThanOrEqual(p.width * 0.4)
  })
  it('is opaque to the edges, so no launcher puts it on a plate', () => {
    for (const [x, y] of [[0, 0], [p.width - 1, 0], [0, p.height - 1], [p.width / 2, 0]]) expect(px(x!, y!)[3]).toBe(255)
  })
})
