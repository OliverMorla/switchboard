import { execFileSync } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { loadCatalog } from '../src/main/hub/catalog'
import { updateFor, updateScript } from '../src/main/hub/setup'

const { agents } = loadCatalog(path.join(__dirname, '..', 'resources', 'agents.yaml'), path.join(os.tmpdir(), 'no-such-agents.yaml'))
const agent = (id: string) => agents.find((a) => a.id === id)!

describe('updating agent CLIs', () => {
  it('uses an agent’s own updater, else runs its installer again', () => {
    expect(agent('claude').update).toBe('claude update')
    expect(updateFor(agent('claude'), 'wsl')).toBe('claude update')
    expect(updateFor(agent('codex'), 'wsl')).toBe(agent('codex').install!.linux)
    expect(updateFor(agent('kimi'), 'wsl')).toBeUndefined()
  })

  it('updates several in a row, says which is which, and goes on after a failure (sh)', () => {
    const script = updateScript(
      [
        { name: 'First', cmd: 'false' },
        { name: "It's second", cmd: 'echo second-ran' }
      ],
      'sh'
    )
    const out = execFileSync('sh', ['-c', script]).toString()
    expect(out).toContain('== Updating First ==')
    expect(out).toContain("First: the update didn't finish.")
    expect(out).toContain("== Updating It's second ==")
    expect(out).toContain('second-ran')
  })

  it('writes PowerShell with quotes doubled and each step in try/catch', () => {
    const script = updateScript([{ name: "O'Brien CLI", cmd: 'irm x | iex' }], 'powershell')
    expect(script).toBe("Write-Host ''; Write-Host '== Updating O''Brien CLI =='; try { irm x | iex } catch { Write-Host $_ }")
  })
})
