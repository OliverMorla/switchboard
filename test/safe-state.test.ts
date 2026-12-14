// State that must survive crashes, held files and power cuts, and reading what a line still has running.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { backgroundWork } from '../src/main/hub/activity'
import { ConfigStore } from '../src/main/hub/config'
import { History } from '../src/main/hub/history'
import { Inbox } from '../src/main/hub/inbox'
import { readSafe, recovered, writeSafe } from '../src/main/hub/safefile'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-safe-'))
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
const at = (n: string): string => path.join(dir, n)

describe('safe files', () => {
  it('uses the last good copy when the file is damaged, and keeps the damaged one', () => {
    const f = at('a.json')
    writeSafe(f, '{"n":1}')
    writeSafe(f, '{"n":2}')
    expect(JSON.parse(fs.readFileSync(`${f}.bak`, 'utf8'))).toEqual({ n: 1 })
    // What a power cut can leave: the right size, all zeros.
    fs.writeFileSync(f, Buffer.alloc(7))
    recovered.length = 0
    expect(readSafe(f)).toEqual({ n: 1 })
    expect(recovered).toHaveLength(1)
    expect(fs.readFileSync(`${f}.damaged`)).toEqual(Buffer.alloc(7))
    // The damaged file never replaces the good copy.
    writeSafe(f, '{"n":3}')
    expect(JSON.parse(fs.readFileSync(`${f}.bak`, 'utf8'))).toEqual({ n: 1 })
    expect(readSafe(f)).toEqual({ n: 3 })
  })

  it('reads a missing file as new, and won’t take one it can’t read for missing', () => {
    expect(readSafe(at('none.json'))).toBeUndefined()
    fs.mkdirSync(at('held.json')) // reading a folder fails with something other than "not there"
    expect(() => readSafe(at('held.json'))).toThrow(/Couldn’t read/)
  })

  it('keeps people and their settings through a damaged switchboard.json', () => {
    const d = at('cfg')
    const one = new ConfigStore(d)
    one.data.people[0]!.name = 'Ada'
    one.save()
    one.save()
    fs.writeFileSync(one.file, '{"version":2,"tok')
    const two = new ConfigStore(d)
    expect(two.data.people[0]!.name).toBe('Ada')
    expect(two.data.token).toBe(one.data.token)
  })
})

it('keeps the newest part of a long history, from a whole line on', () => {
  const h = new History(at('hist'), 1000)
  const meta = { sessionId: 's1', personId: 'p1', title: 't', name: 'codex', kind: 'codex', createdAt: 1, updatedAt: 1 }
  for (let i = 0; i < 200; i++) h.append(meta, [`line number ${i}`])
  const lines = fs.readFileSync(at('hist/p1/s1.log'), 'utf8').trimEnd().split('\n')
  expect(lines.at(-1)).toBe('line number 199')
  expect(lines[0]).toMatch(/^line number \d+$/)
  expect(fs.statSync(at('hist/p1/s1.log')).size).toBeLessThan(1100)
  expect(h.search(['p1'], '"number 199"').hits).toHaveLength(1)
})

it('never runs a request twice when its file can’t be removed', async () => {
  const d = at('inbox')
  let runs = 0
  const box = new Inbox(d, async () => (runs++, { ok: true, message: 'done' }))
  box.start()
  const rm = fs.rmSync
  // Antivirus holding the request open.
  fs.rmSync = ((p: string, o: object) => {
    if (String(p).endsWith('aaaaaa-bbbbbb.json')) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
    return rm(p, o)
  }) as typeof fs.rmSync
  try {
    fs.writeFileSync(path.join(d, 'aaaaaa-bbbbbb.json'), JSON.stringify({ session: 's', key: 'k', cmd: 'lines', args: [] }))
    await new Promise((r) => setTimeout(r, 1600))
    expect(runs).toBe(1)
    expect(JSON.parse(fs.readFileSync(path.join(d, 'aaaaaa-bbbbbb.reply.json'), 'utf8'))).toEqual({ ok: true, message: 'done' })
  } finally {
    fs.rmSync = rm
  }
  await new Promise((r) => setTimeout(r, 900))
  expect(fs.existsSync(path.join(d, 'aaaaaa-bbbbbb.json'))).toBe(false)
  expect(runs).toBe(1)
  box.stop()
})

describe('background work on screen', () => {
  const prompt = ['', '────────', '❯ ', '────────']
  it.each([
    ['  ⏵⏵ auto mode on · 1 shell · ctrl+t to hide'],
    ['  ⏵⏵ accept edits on · 2 background tasks'],
    ['✻ Worked for 2m 3s · 1 shell still running'],
    ['  1 local agent running'],
    ['  3 monitors']
  ])('sees %s', (l) => expect(backgroundWork([...prompt, l])).toBe(true))
  it.each([['  ⏵⏵ auto mode on (shift+tab to cycle)'], ['  I fixed 2 tasks you listed and the tests pass.'], ['  0 shells'], ['  opus · 12% context · $1.20'], ['  v2.1 agents']])('not in %s', (l) =>
    expect(backgroundWork([...prompt, l])).toBe(false)
  )
  it('ignores what scrolled up', () => expect(backgroundWork(['1 shell still running', ...Array.from({ length: 9 }, (_, i) => `row ${i}`)])).toBe(false))
})
