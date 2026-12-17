import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Drops, INBOX_DAYS, MAX_ITEMS, MAX_TEXT, nameFor, safeName } from '../src/main/hub/drops'

const dirs: string[] = []
const fresh = (now = () => 1_800_000_000_000): { d: Drops; root: string } => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'drops-'))
  dirs.push(root)
  return { d: new Drops(root, now), root }
}
afterEach(() => dirs.splice(0).forEach((r) => fs.rmSync(r, { recursive: true, force: true })))

describe('the Inbox', () => {
  it('keeps notes newest first, trimmed, and refuses empty or huge ones', () => {
    const { d } = fresh()
    d.addText('me', '  first\r\n', 'Phone')
    d.addText('me', 'second', 'PC', 'device-id-1234')
    expect(d.list('me').map((x) => x.text)).toEqual(['second', 'first'])
    expect(d.list('me')[0]!.device).toBe('device-id-1234')
    expect(() => d.addText('me', '   ', 'PC')).toThrow(/nothing/)
    expect(() => d.addText('me', 'x'.repeat(MAX_TEXT + 1), 'PC')).toThrow(/too long/)
  })

  it('stores files under safe names and finds them again', () => {
    const { d, root } = fresh()
    const r = d.reserve('me', '../../evil:name?.png', 'image/png', 3)
    expect(path.dirname(r.dest)).toBe(path.join(root, 'me'))
    fs.writeFileSync(r.dest, 'abc')
    const it = d.addFile('me', r, 'image/png; charset=x', 3, 'iPhone')
    expect(it.type).toBe('image/png')
    expect(it.name).not.toMatch(/[\\/:?]/)
    expect(d.path('me', it.id)).toBe(r.dest)
    expect(d.path('me', 'nothexnothex')).toBeUndefined()
    expect(() => d.reserve('../x', 'a', 'text/plain', 1)).toThrow()
  })

  it('names files that came without one', () => {
    expect(nameFor('image/jpeg', new Date(2026, 11, 17, 18, 5))).toBe('photo-2026-12-17-1805.jpg')
    expect(nameFor('application/x-unknown', new Date(2026, 0, 2, 3, 4))).toBe('file-2026-01-02-0304')
    expect(safeName('CON.txt')).toBeNull()
    expect(safeName('   ')).toBeNull()
  })

  it('lets go of old things, missing files and the oldest past the limit', () => {
    let now = 1_800_000_000_000
    const { d, root } = fresh(() => now)
    d.addText('me', 'old', 'PC')
    const r = d.reserve('me', 'gone.txt', 'text/plain', 1)
    fs.writeFileSync(r.dest, 'x')
    d.addFile('me', r, 'text/plain', 1, 'PC')
    fs.rmSync(r.dest)
    now += (INBOX_DAYS + 1) * 86_400_000
    for (let i = 0; i < MAX_ITEMS + 2; i++) d.addText('me', `n${i}`, 'PC')
    const again = new Drops(root, () => now)
    const list = again.list('me')
    expect(list).toHaveLength(MAX_ITEMS)
    expect(list.some((x) => x.text === 'old' || x.name === 'gone.txt')).toBe(false)
    expect(list[0]!.text).toBe(`n${MAX_ITEMS + 1}`)
  })

  it('removes items and their files', () => {
    const { d } = fresh()
    const r = d.reserve('me', 'a.txt', 'text/plain', 1)
    fs.writeFileSync(r.dest, 'x')
    const it = d.addFile('me', r, 'text/plain', 1, 'PC')
    expect(d.remove('me', [it.id])).toBe(true)
    expect(fs.existsSync(r.dest)).toBe(false)
    expect(d.remove('me', [it.id])).toBe(false)
  })

  it('drop keys: shown once, kept hashed, find their owner, and go away', () => {
    const { d, root } = fresh()
    const { info, key } = d.createKey('me', 'iPhone Shortcut')
    expect(key).toMatch(/^sbd_[A-Za-z0-9_-]{32}$/)
    expect(fs.readFileSync(path.join(root, 'me', 'index.json'), 'utf8')).not.toContain(key)
    expect(d.keys('me')[0]).not.toHaveProperty('hash')
    expect(d.keyOwner(key, ['other', 'me'])).toEqual({ personId: 'me', label: 'iPhone Shortcut' })
    expect(d.keys('me')[0]!.usedAt).toBeGreaterThan(0)
    expect(d.keyOwner(`${key.slice(0, -1)}${key.endsWith('A') ? 'B' : 'A'}`, ['me'])).toBeUndefined()
    expect(d.keyOwner('nonsense', ['me'])).toBeUndefined()
    expect(d.removeKey('me', info.id)).toBe(true)
    expect(d.keyOwner(key, ['me'])).toBeUndefined()
  })
})
