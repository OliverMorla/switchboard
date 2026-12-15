// The phone's text size, sharing to Switchboard from another app, and the launch images' PNG writer.
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { IOS_BODY, MOST, textScale } from '../src/renderer/src/lib/textsize'
import { readShare, SHARE_CACHE, SHARE_META, shareFile, shareText } from '../src/renderer/src/lib/share'
// @ts-expect-error: a plain script, without types
import { decodePng, encodePng } from '../scripts/launch-images.mjs'

describe('text size', () => {
  it('is exactly the old size at iOS’s default (17 px body)', () => {
    expect(textScale(IOS_BODY)).toBe(1)
  })
  it('follows the larger and smaller sizes', () => {
    expect(textScale(19)).toBeCloseTo(19 / 17, 3) // xLarge
    expect(textScale(23)).toBeCloseTo(23 / 17, 3) // xxxLarge
    expect(textScale(14)).toBeCloseTo(14 / 17, 3) // xSmall
  })
  it('stops at twice the size (Larger Text goes to 53 px)', () => {
    expect(textScale(28)).toBeCloseTo(28 / 17, 3)
    expect(textScale(53)).toBe(MOST)
    expect(MOST).toBe(2)
  })
  it('stays put when the probe read nothing', () => {
    for (const v of [0, Number.NaN, -3, Number.POSITIVE_INFINITY]) expect(textScale(v)).toBe(1)
  })
})

describe('text size in the stylesheets', () => {
  const css = (f: string): string => fs.readFileSync(path.join(__dirname, '../src/renderer/src', f), 'utf8')
  it('reads 17 px (no change) where the system font doesn’t apply, not a size that follows the page', () => {
    // Inheriting the body's rem size fed back on itself and shrank the page to the floor.
    const probe = /\[data-text-probe\] \{([^}]*)\}/.exec(css('styles.css'))?.[1] ?? ''
    expect(probe.indexOf('font-size: 17px')).toBeGreaterThanOrEqual(0)
    expect(probe.indexOf('font-size: 17px')).toBeLessThan(probe.indexOf('font: -apple-system-body'))
  })
  it('lets controls grow with their text without overriding their own min-height', () => {
    // Unlayered, `min-height: max-content` beat Tailwind's min-h-[52px] and squashed every sheet row.
    const phone = css('phone.css')
    const at = phone.indexOf('min-height: max-content')
    expect(at).toBeGreaterThan(0)
    const layer = phone.lastIndexOf('@layer base {', at)
    expect(layer).toBeGreaterThan(0)
    // Still inside it: no top-level brace closes the layer before the rule.
    expect(phone.slice(layer, at).split('\n')).not.toContain('}')
    expect(phone).toMatch(/font-size: min\(calc\(100% \* var\(--text-scale, 1\)\), 32px\);\s*--spacing: 4px;/)
  })
})

describe('what another app shares', () => {
  it('makes one message of title, text and link, without saying anything twice', () => {
    expect(shareText({ text: 'Look at this', url: 'https://example.com/a' })).toBe('Look at this\nhttps://example.com/a')
    // Android apps often put the link in the text as well.
    expect(shareText({ text: 'Look https://example.com/a', url: 'https://example.com/a' })).toBe('Look https://example.com/a')
    expect(shareText({ title: 'The bug', text: 'It crashes on start', url: '' })).toBe('The bug\nIt crashes on start')
    expect(shareText({ title: 'The bug', text: 'The bug: it crashes' })).toBe('The bug: it crashes')
    expect(shareText({ title: 'https://example.com/a', url: 'https://example.com/a' })).toBe('https://example.com/a')
    expect(shareText({ title: '  ', text: null, url: undefined })).toBe('')
  })

  afterEach(() => vi.unstubAllGlobals())
  const stubCaches = (entries: Record<string, Response>): void => {
    const store = { match: async (k: string) => entries[k]?.clone() }
    vi.stubGlobal('caches', { open: async (name: string) => (name === SHARE_CACHE ? store : { match: async () => undefined }), delete: async () => true })
  }

  it('reads back what the service worker kept, files with their names and types', async () => {
    stubCaches({
      [SHARE_META]: Response.json({ title: '', text: 'From the gallery', url: '', files: [{ name: 'shot.png', type: 'image/png' }, { name: 'notes.txt', type: 'text/plain' }], dropped: 1 }),
      [shareFile(0)]: new Response(new Uint8Array([1, 2, 3])),
      [shareFile(1)]: new Response('hello')
    })
    const s = await readShare()
    expect(s?.text).toBe('From the gallery')
    expect(s?.dropped).toBe(1)
    expect(s?.files.map((f) => [f.name, f.type, f.size])).toEqual([
      ['shot.png', 'image/png', 3],
      ['notes.txt', 'text/plain', 5]
    ])
  })
  it('is nothing when nothing was kept, or it was empty', async () => {
    stubCaches({})
    expect(await readShare()).toBeNull()
    stubCaches({ [SHARE_META]: Response.json({ text: ' ', files: [] }) })
    expect(await readShare()).toBeNull()
  })
})

describe('launch images', () => {
  it('writes PNGs that read back pixel for pixel, whichever filter each row took', () => {
    const w = 7, h = 5, rgb = Buffer.alloc(w * h * 3)
    // Flat rows, gradients and noise, so every filter wins somewhere.
    for (let i = 0; i < rgb.length; i++) rgb[i] = i < 21 ? 40 : i < 63 ? (i * 7) & 0xff : (i * 2654435761) >>> 24
    const back = decodePng(encodePng(w, h, rgb))
    expect([back.w, back.h, back.n]).toEqual([w, h, 3])
    expect(Buffer.compare(back.px, rgb)).toBe(0)
  })
})
