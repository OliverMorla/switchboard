import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { CLIP_TTL_MS, cleanFileName, ClipFiles, freeName } from '../src/main/hub/transfer'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-transfer-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('file names from a viewer', () => {
  it('keeps only a safe last path part', () => {
    expect(cleanFileName('report.pdf')).toBe('report.pdf')
    expect(cleanFileName('C:\\Users\\x\\..\\secret.txt')).toBe('secret.txt')
    expect(cleanFileName('../../etc/passwd')).toBe('passwd')
    expect(cleanFileName('a<b>c:d"e|f?g*h.txt')).toBe('a_b_c_d_e_f_g_h.txt')
    expect(cleanFileName('  .hidden. ')).toBe('hidden')
    expect(cleanFileName('CON.txt')).toBe('_CON.txt')
    expect(cleanFileName('tab\there')).toBe('tab_here')
  })

  it('refuses names with nothing left', () => {
    for (const bad of ['', '...', '/', 'dir/', null, undefined]) expect(cleanFileName(bad)).toBeNull()
  })

  it('shortens very long names but keeps the extension', () => {
    const n = cleanFileName(`${'a'.repeat(300)}.docx`)!
    expect(n.length).toBe(180)
    expect(n.endsWith('.docx')).toBe(true)
  })

  it('numbers a name that is taken', async () => {
    fs.writeFileSync(path.join(dir, 'a.txt'), '')
    fs.writeFileSync(path.join(dir, 'a (2).txt'), '')
    expect(path.basename(await freeName(dir, 'a.txt'))).toBe('a (3).txt')
    expect(path.basename(await freeName(dir, 'b.txt'))).toBe('b.txt')
  })
})

describe('files copied on the computer', () => {
  it('offers existing files by absolute path, for ten minutes', () => {
    const f = path.join(dir, 'copied.bin')
    fs.writeFileSync(f, Buffer.alloc(42))
    const clip = new ClipFiles()
    const now = 1_000_000
    const out = clip.offer([f, 'relative.txt', path.join(dir, 'missing'), dir], now)
    expect(out.map((o) => [o.name, o.size])).toEqual([['copied.bin', 42]])
    expect(out[0]!.id).toMatch(/^[a-f0-9]{16}$/)
    expect(clip.get(out[0]!.id, now + CLIP_TTL_MS)?.path).toBe(f)
    expect(clip.get(out[0]!.id, now + CLIP_TTL_MS + 1)).toBeUndefined()
    expect(clip.get('0000000000000000', now)).toBeUndefined()
  })
})
