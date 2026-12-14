import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { builtHelper, MAX_COMMAND, programSource, viaPowerShell, type WinHelper } from '../src/main/winhelper'
import { MEMORY_HELPER } from '../src/main/hub/memory'
import { RESOURCES_HELPER } from '../src/main/hub/resources'
import { INPUT_HELPER } from '../src/main/input'
import { PAD_HELPER } from '../src/main/gamepad'

describe('Windows helper programs', () => {
  const h: WinHelper = { file: 'Switchboard Test', title: 'Switchboard "test" helper', source: 'using System;\nusing System.Text;\npublic static class Program { public static void Main() {} }', ps: '' }

  it('names the program, with the using lines first as C# requires', () => {
    const src = programSource(h)
    const lines = src.split('\n')
    expect(lines.slice(0, 2)).toEqual(['using System;', 'using System.Text;'])
    expect(lines[2]).toBe('[assembly: System.Reflection.AssemblyTitle("Switchboard \\"test\\" helper")]')
    expect(src.indexOf('public static class Program')).toBeGreaterThan(src.indexOf('AssemblyCompany'))
  })

  it('gives input and the controller bridge names that say what they are, and a Main each', () => {
    expect(INPUT_HELPER.title).toBe('Switchboard remote input')
    expect(PAD_HELPER.title).toBe('Switchboard controller bridge')
    for (const x of [INPUT_HELPER, PAD_HELPER]) {
      expect(x.source).toContain('public static void Main()')
      expect(programSource(x).split('\n')[0]).toMatch(/^using /)
    }
  })

  it('uses a built program only when it was built from this exact source', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-helper-'))
    expect(builtHelper(h, dir)).toBeUndefined()
    const exe = path.join(dir, 'Switchboard Test.exe')
    fs.writeFileSync(exe, 'x')
    fs.writeFileSync(`${exe}.stamp`, 'stale')
    expect(builtHelper(h, dir)).toBeUndefined()
    // Built from this source (the stamp is the source's hash): used.
    const crypto = require('node:crypto') as typeof import('node:crypto')
    fs.writeFileSync(`${exe}.stamp`, crypto.createHash('sha256').update(programSource(h)).digest('hex').slice(0, 16))
    expect(builtHelper(h, dir)).toBe(exe)
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it('starts in PowerShell too, however long its script is', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-helper-'))
    for (const x of [INPUT_HELPER, PAD_HELPER, MEMORY_HELPER, RESOURCES_HELPER, { ...h, ps: 'x'.repeat(50_000) }]) {
      const args = viaPowerShell(x, dir)
      expect(args.join(' ').length).toBeLessThanOrEqual(MAX_COMMAND + 50)
      if (args[0] === '-File') expect(fs.readFileSync(args[1]!, 'utf8')).toBe(`\ufeff${x.ps}`)
      else expect(Buffer.from(args[1]!, 'base64').toString('utf16le')).toBe(x.ps)
    }
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
