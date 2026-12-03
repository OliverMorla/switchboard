import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import type { Project } from '../src/shared/protocol'
import { isContainer, outermost, parentOf, planRoots, walkLocal, worthEntering } from '../src/main/hub/discover'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-discover-'))
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }))

function touch(rel: string, body = ''): void {
  const f = path.join(tmp, rel)
  fs.mkdirSync(path.dirname(f), { recursive: true })
  fs.writeFileSync(f, body)
}
function dir(rel: string): void {
  fs.mkdirSync(path.join(tmp, rel), { recursive: true })
}

describe('finding projects on this computer', () => {
  it('skips dependency, system and app folders', () => {
    for (const n of ['node_modules', '.cache', '$Recycle.Bin', 'Program Files', 'AppData', 'target', 'venv']) expect(worthEntering(n, '/x', '/home/u')).toBe(false)
    expect(worthEntering('Library', '/home/u', '/home/u')).toBe(false)
    expect(worthEntering('Library', '/home/u/code', '/home/u')).toBe(true)
    expect(worthEntering('pkg', '/home/u/go', '/home/u')).toBe(false)
    expect(worthEntering('pkg', '/home/u/code/app', '/home/u')).toBe(true)
    expect(worthEntering('projects', 'C:\\', 'C:\\Users\\u')).toBe(true)
  })

  it('looks through home, drives and folders like Documents instead of listing them', () => {
    expect(isContainer('/home/u', '/home/u', [], false)).toBe(true)
    expect(isContainer('C:\\', 'C:\\Users\\u', ['C:\\'], false)).toBe(true)
    expect(isContainer('/home/u/Documents', '/home/u', [], false)).toBe(true)
    expect(isContainer('/home/u/OneDrive - Work', '/home/u', [], false)).toBe(true)
    // A folder called dev that's its own git repo is a project.
    expect(isContainer('/home/u/dev', '/home/u', [], true)).toBe(false)
    expect(isContainer('/home/u/shop', '/home/u', [], false)).toBe(false)
  })

  it('walks a folder tree: stops at projects, skips what it should', async () => {
    touch('package.json', '{}') // a stray one in home: still searched
    touch('Documents/package.json', '{}')
    touch('Documents/app1/.git/HEAD', 'ref: refs/heads/main\n')
    touch('code/a/.git/HEAD', 'ref: refs/heads/dev\n')
    touch('code/b/Cargo.toml')
    touch('notes/.gitignore')
    touch('mono/package.json', JSON.stringify({ dependencies: { next: '1' } }))
    touch('mono/packages/p1/package.json', '{}')
    touch('node_modules/x/package.json', '{}')
    touch('.hidden/proj/.git/HEAD')
    touch('Library/thing/.git/HEAD')
    touch('go/pkg/mod/x/go.mod')
    touch('deep/1/2/3/4/far/go.mod')
    dir('empty/folder')

    const found: Project[] = []
    let scanned = 0
    const complete = await walkLocal([tmp], {
      signal: new AbortController().signal,
      home: tmp,
      deadline: Date.now() + 30_000,
      onFound: (p) => found.push(p),
      onScanned: (n) => (scanned = n)
    })
    expect(complete).toBe(true)
    expect(scanned).toBeGreaterThan(5)
    const rel = found.map((p) => path.relative(tmp, p.path).split(path.sep).join('/')).sort()
    expect(rel).toEqual(['Documents/app1', 'code/a', 'code/b', 'deep/1/2/3/4/far', 'mono', 'notes'])
    expect(found.find((p) => p.name === 'a')?.branch).toBe('dev')
    expect(found.find((p) => p.name === 'mono')?.stack).toBe('Next.js')
  })

  it('stops when asked, keeping what it found', async () => {
    const ac = new AbortController()
    ac.abort()
    const found: Project[] = []
    const complete = await walkLocal([tmp], { signal: ac.signal, home: tmp, deadline: Date.now() + 30_000, onFound: (p) => found.push(p), onScanned: () => {} })
    expect(complete).toBe(false)
    expect(found).toEqual([])
  })

  it('keeps only the outermost of nested folders', () => {
    expect(outermost(['a/b', 'a', 'c/d', 'c/de', 'a/b/c', 'C:\\x\\y', 'C:\\x']).sort()).toEqual(['C:\\x', 'a', 'c/d', 'c/de'])
  })

  it('finds the parent folder of Windows and POSIX paths', () => {
    expect(parentOf('/home/u/code/a')).toBe('/home/u/code')
    expect(parentOf('/a')).toBe('/')
    expect(parentOf('C:\\Users\\u\\code\\')).toBe('C:\\Users\\u')
    expect(parentOf('C:\\code')).toBe('C:\\')
  })

  it('adds a folder for several projects that fill it, and each on its own otherwise', () => {
    const kids: Record<string, string[]> = {
      '/h/code': ['/h/code/a', '/h/code/b'],
      '/h/misc': ['/h/misc/x', '/h/misc/y', '/h/misc/photos']
    }
    const roots = planRoots(
      [
        { where: 'local', path: '/h/code/a' },
        { where: 'local', path: '/h/code/b' },
        { where: 'local', path: '/h/misc/x' },
        { where: 'local', path: '/h/misc/y' },
        { where: 'local', path: '/h/Documents/one' },
        { where: 'local', path: '/h/Documents/two' },
        { where: 'local', path: '/h/projects/old/z' },
        { where: 'wsl', path: '/home/u/w1' },
        { where: 'wsl', path: '/home/u/w2' }
      ],
      [{ where: 'local', path: '/h/projects' }],
      (where, d) => (where === 'local' ? (kids[d] ?? null) : null),
      (where, d) => where !== 'local' || d.endsWith('Documents')
    )
    expect(roots).toEqual([
      { where: 'local', path: '/h/code' },
      { where: 'local', path: '/h/misc/x' },
      { where: 'local', path: '/h/misc/y' },
      { where: 'local', path: '/h/Documents/one' },
      { where: 'local', path: '/h/Documents/two' },
      { where: 'wsl', path: '/home/u/w1' },
      { where: 'wsl', path: '/home/u/w2' }
    ])
  })
})
