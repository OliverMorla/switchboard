import { describe, expect, it } from 'vitest'
import path from 'node:path'
import { carryDest, claudeProjectDir, distroOf, fromWslPath, sameDir, toLinuxPath, wslCdOf } from '../src/main/hub/sides'
import type { Profile } from '../src/shared/protocol'

const win = path.win32.join

describe('moving a line between Windows and WSL', () => {
  it('converts folders both ways', () => {
    expect(fromWslPath('/home/me/projects/switchboard', 'Ubuntu')).toBe('\\\\wsl.localhost\\Ubuntu\\home\\me\\projects\\switchboard')
    expect(fromWslPath('/mnt/c/Users/me/code', 'Ubuntu')).toBe('C:\\Users\\me\\code')
    expect(fromWslPath('/mnt/d', 'Ubuntu')).toBe('D:\\')
    expect(toLinuxPath('C:\\Users\\me\\code')).toBe('/mnt/c/Users/me/code')
    expect(toLinuxPath('\\\\wsl.localhost\\Ubuntu\\home\\me\\x')).toBe('/home/me/x')
    expect(toLinuxPath('\\\\wsl$\\Ubuntu\\home\\me')).toBe('/home/me')
    expect(distroOf('\\\\wsl.localhost\\Ubuntu-24.04\\home\\me')).toBe('Ubuntu-24.04')
  })

  it("names Claude Code's project folders the way it does", () => {
    expect(claudeProjectDir('\\\\wsl.localhost\\Ubuntu\\home\\me\\projects\\switchboard')).toBe('--wsl-localhost-Ubuntu-home-me-projects-switchboard')
    expect(claudeProjectDir('/home/me/projects/switchboard')).toBe('-home-me-projects-switchboard')
    expect(claudeProjectDir('C:\\Users\\me')).toBe('C--Users-me')
  })

  it('puts the copied chat where each agent looks for it', () => {
    expect(carryDest('claude', 'x/abc.jsonl', 'C:\\Users\\me\\.claude', 'C:\\Users\\me\\code', 'abc', win)).toBe('C:\\Users\\me\\.claude\\projects\\C--Users-me-code\\abc.jsonl')
    expect(carryDest('codex', '\\\\wsl.localhost\\Ubuntu\\home\\o\\.codex\\sessions\\2026\\11\\29\\rollout-1-abc.jsonl', 'C:\\Users\\me\\.codex', 'C:\\x', 'abc', win)).toBe(
      'C:\\Users\\me\\.codex\\sessions\\2026\\11\\29\\rollout-1-abc.jsonl'
    )
    expect(carryDest('gemini', 'x', 'y', 'z', 'abc', win)).toBeNull()
  })

  it('compares folders loosely', () => {
    expect(sameDir('C:\\Users\\Me\\code\\', 'c:/users/me/code')).toBe(true)
    expect(sameDir('/home/a/x/', '/home/a/x')).toBe(true)
    expect(sameDir('/home/a/X', '/home/a/x')).toBe(false)
    expect(wslCdOf({ args: ['--cd', '/home/o/p', '-e', 'bash'] } as unknown as Profile)).toBe('/home/o/p')
  })
})

describe('one folder, seen from Windows and from WSL', () => {
  it('matches /mnt/c with C:\\ and \\\\wsl.localhost with Linux paths', async () => {
    const { folderKey, folderWithin } = await import('../src/main/hub/sides')
    expect(folderKey('wsl', '/mnt/c/Users/me/Games/space-game/')).toBe(folderKey('local', 'C:\\Users\\Me\\Games\\space-game'))
    expect(folderKey('local', '\\\\wsl.localhost\\Ubuntu\\home\\me\\projects\\webshop')).toBe(folderKey('wsl', '/home/me/projects/webshop'))
    expect(folderKey('local', '\\\\wsl$\\Ubuntu\\home\\me\\projects\\webshop')).toBe('wsl:/home/me/projects/webshop')
    const webshop = folderKey('wsl', '/home/me/projects/webshop')
    expect(folderWithin(folderKey('wsl', '/home/me/projects/webshop/.worktrees/ui'), webshop)).toBe(true)
    expect(folderWithin(folderKey('wsl', '/home/me/projects/webshop-2'), webshop)).toBe(false)
    const vi = folderKey('local', 'C:\\Users\\me\\Games\\space-game')
    expect(folderWithin(folderKey('wsl', '/mnt/c/Users/me/Games/space-game/apps'), vi)).toBe(true)
    expect(folderWithin(folderKey('local', 'C:\\Users\\me\\Games\\space-game-sandbox'), vi)).toBe(false)
  })
})
