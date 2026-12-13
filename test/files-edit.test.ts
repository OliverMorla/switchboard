import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { decodeFile, encodeFile, Files, versionOf, within, WSL_FILES, type FilePlace, type RunScript } from '../src/main/hub/files-edit'
import { envFiles, findPaths, isEnvFile, MAX_EDIT, pathParts, type FileText } from '../src/shared/files'

const win = process.platform === 'win32'
/** The script that runs inside WSL, run by this computer's own bash. */
const bash: RunScript = (_place, stdin) =>
  new Promise((resolve, reject) => {
    const p = spawn('bash', ['-c', WSL_FILES], { stdio: ['pipe', 'pipe', 'ignore'] })
    const out: Buffer[] = []
    p.stdout.on('data', (d: Buffer) => out.push(d))
    p.on('error', reject)
    p.on('close', (c) => (c === 0 ? resolve(Buffer.concat(out)) : reject(new Error(String(c)))))
    p.stdin.on('error', () => {})
    p.stdin.end(stdin)
  })

let tmp: string
let root: string
const at = (...p: string[]): string => path.join(root, ...p)
const put = (rel: string, data: string | Buffer, mode?: number): void => {
  fs.mkdirSync(path.dirname(at(rel)), { recursive: true })
  fs.writeFileSync(at(rel), data)
  if (mode !== undefined) fs.chmodSync(at(rel), mode)
}
/** A folder link anyone may make: a junction on Windows. */
const linkDir = (to: string, from: string): void => fs.symlinkSync(to, from, 'junction')
const leftovers = (): string[] => fs.readdirSync(root, { recursive: true }).map(String).filter((n) => n.includes('.sb-'))

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sb-files-')))
  root = path.join(tmp, 'shop')
  fs.mkdirSync(root)
  fs.writeFileSync(path.join(tmp, 'outside.env'), 'OUTSIDE=not-yours\n')
  fs.mkdirSync(path.join(tmp, 'shop-secrets'))
  fs.writeFileSync(path.join(tmp, 'shop-secrets', 'key'), 'NEIGHBOUR\n')
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

for (const where of ['local', 'wsl'] as const)
  describe.skipIf(where === 'wsl' && process.platform !== 'linux')(`files of a line (${where})`, () => {
    const files = new Files(bash)
    const place = (): FilePlace => ({ where, dir: root })
    const open = async (rel: string): Promise<FileText> => {
      const f = await files.read(place(), rel)
      if (f.state !== 'text') throw new Error(`not text: ${f.state}`)
      return f
    }
    const save = (rel: string, f: FileText, text: string): ReturnType<Files['save']> => files.save(place(), rel, { text, eol: f.eol, enc: f.enc, base: f.version })
    const create = (rel: string, text = 'X=1\n'): ReturnType<Files['save']> => files.save(place(), rel, { text, eol: 'lf', enc: 'utf8', base: null })

    it('lists a folder: folders first, dotfiles included, git’s own left out', async () => {
      put('.env', 'A=1')
      put('.git/config', '')
      put('src/a.ts', '')
      put('file10', '')
      put('file2', '')
      const list = await files.list(place(), '')
      expect(list.map((e) => e.name)).toEqual(['src', '.env', 'file2', 'file10'])
      expect(list[0]).toEqual({ name: 'src', dir: true })
      expect((await files.list(place(), 'src')).map((e) => e.name)).toEqual(['a.ts'])
      await expect(files.list(place(), 'nope')).rejects.toThrow(/isn’t there/)
    })

    it('finds files by name, also ignored env files, not installed packages', async () => {
      put('.gitignore', '.env*\n')
      put('apps/web/.env.local', 'A=1')
      put('node_modules/x/index.js', '')
      put('build/out.js', '')
      put('src/with "quotes" and spaces.ts', '')
      const index = await files.index(place())
      expect([...index].sort()).toEqual(['.gitignore', 'apps/web/.env.local', 'src/with "quotes" and spaces.ts'])
    })

    it('searches a project that is itself called build', async () => {
      root = path.join(tmp, 'build')
      fs.mkdirSync(root)
      put('a.txt', '')
      expect(await files.index(place())).toEqual(['a.txt'])
    })

    it('reads and saves, and says when nothing changed', async () => {
      put('.env', 'A=1\n')
      const f = await open('.env')
      expect(f).toMatchObject({ text: 'A=1\n', eol: 'lf', enc: 'utf8', version: versionOf(Buffer.from('A=1\n')) })
      expect(await files.read(place(), '.env', f.version)).toEqual({ state: 'same' })
      const r = await save('.env', f, 'A=2\nB="$(rm -rf /) `x` \'q\' é 🧡"\n')
      expect(r.state).toBe('saved')
      expect(fs.readFileSync(at('.env'), 'utf8')).toBe('A=2\nB="$(rm -rf /) `x` \'q\' é 🧡"\n')
      expect(r.state === 'saved' && r.version).toBe(versionOf(fs.readFileSync(at('.env'))))
      expect(leftovers()).toEqual([])
    })

    it('saves an empty file, and one without a last newline', async () => {
      put('a', 'x')
      const r = await save('a', await open('a'), '')
      expect(r.state).toBe('saved')
      expect(fs.readFileSync(at('a'), 'utf8')).toBe('')
      await save('a', await open('a'), 'no newline')
      expect(fs.readFileSync(at('a'), 'utf8')).toBe('no newline')
    })

    it('keeps line endings and byte order marks', async () => {
      const bom = Buffer.from([0xef, 0xbb, 0xbf])
      put('crlf', Buffer.concat([bom, Buffer.from('A=1\r\nB=2\r\n')]))
      const f = await open('crlf')
      expect(f).toMatchObject({ text: 'A=1\nB=2\n', eol: 'crlf', enc: 'utf8bom' })
      await save('crlf', f, 'A=1\nB=3\n')
      expect(fs.readFileSync(at('crlf'))).toEqual(Buffer.concat([bom, Buffer.from('A=1\r\nB=3\r\n')]))
      put('mixed', 'a\r\nb\nc\r\n')
      const m = await open('mixed')
      expect(m).toMatchObject({ eol: 'mixed', text: 'a\r\nb\nc\r\n' })
      await save('mixed', m, m.text.replace('b', 'B'))
      expect(fs.readFileSync(at('mixed'), 'utf8')).toBe('a\r\nB\nc\r\n')
      const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('K=é\r\n', 'utf16le')])
      put('ps', u16)
      const p = await open('ps')
      expect(p).toMatchObject({ text: 'K=é\n', eol: 'crlf', enc: 'utf16le' })
      await save('ps', p, 'K=ü\n')
      expect(fs.readFileSync(at('ps'))).toEqual(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('K=ü\r\n', 'utf16le')]))
    })

    it.skipIf(win)('keeps the file’s permissions', async () => {
      for (const mode of [0o600, 0o640, 0o755]) {
        put('m', 'x\n', mode)
        await save('m', await open('m'), 'y\n')
        expect(fs.statSync(at('m')).mode & 0o7777).toBe(mode)
      }
    })

    it.skipIf(win || process.getuid?.() === 0)('won’t get around a read-only file', async () => {
      put('ro', 'x\n', 0o444)
      const f = await open('ro')
      expect(f.readOnly).toBe(true)
      await expect(save('ro', f, 'y\n')).rejects.toThrow(/read-only/)
      expect(fs.readFileSync(at('ro'), 'utf8')).toBe('x\n')
      expect(leftovers()).toEqual([])
    })

    it('notices a file that changed, and one that went away', async () => {
      put('.env', 'A=1\n')
      const f = await open('.env')
      put('.env', 'A=agent\n')
      const r = await save('.env', f, 'A=me\n')
      expect(r).toEqual({ state: 'conflict', version: versionOf(Buffer.from('A=agent\n')) })
      expect(fs.readFileSync(at('.env'), 'utf8')).toBe('A=agent\n')
      // Overwrite: the same save, from the version that's there now.
      expect((await files.save(place(), '.env', { text: 'A=me\n', eol: 'lf', enc: 'utf8', base: r.state === 'conflict' ? r.version : null })).state).toBe('saved')
      const g = await open('.env')
      fs.rmSync(at('.env'))
      expect(await files.read(place(), '.env', g.version)).toEqual({ state: 'gone' })
      expect(await save('.env', g, 'A=3\n')).toEqual({ state: 'conflict', version: null })
      expect(fs.existsSync(at('.env'))).toBe(false)
      expect(leftovers()).toEqual([])
    })

    it('lets only one of two saves from the same version through', async () => {
      put('a', '0')
      const f = await open('a')
      const r = await Promise.all([save('a', f, '1'), save('a', f, '2')])
      expect(r.map((x) => x.state).sort()).toEqual(['conflict', 'saved'])
    })

    it('creates a file, never over one that’s there', async () => {
      expect((await create('.env.local')).state).toBe('saved')
      expect(fs.readFileSync(at('.env.local'), 'utf8')).toBe('X=1\n')
      expect(await create('.env.local', 'Y=2\n')).toEqual({ state: 'conflict', version: versionOf(Buffer.from('X=1\n')) })
      expect(fs.readFileSync(at('.env.local'), 'utf8')).toBe('X=1\n')
      fs.mkdirSync(at('dir'))
      await expect(create('dir')).rejects.toThrow(/already there/)
      await expect(create('none/x')).rejects.toThrow(/isn’t there/)
    })

    it('refuses paths that leave the folder', async () => {
      put('a/b', '')
      for (const p of ['..', '../outside.env', 'a/../../outside.env', '/etc/passwd', path.join(tmp, 'outside.env'), 'a//b', './a/b', 'a/b/', 'a\0b', 'a\nb', '../shop-secrets/key', null, 7, ['a']]) {
        await expect(files.read(place(), p)).rejects.toThrow()
        await expect(files.save(place(), p, { text: 'x', eol: 'lf', enc: 'utf8', base: null })).rejects.toThrow()
        await expect(files.list(place(), p)).rejects.toThrow()
      }
      for (const p of ['.git/config', 'sub/.GIT/hooks/pre-commit']) await expect(create(p)).rejects.toThrow(/Git’s own/)
      expect(fs.readFileSync(path.join(tmp, 'outside.env'), 'utf8')).toBe('OUTSIDE=not-yours\n')
    })

    it('refuses links to folders outside, also a neighbour whose name starts the same', async () => {
      linkDir(path.join(tmp, 'shop-secrets'), at('keys'))
      linkDir(tmp, at('up'))
      for (const p of ['keys/key', 'up/outside.env', 'up/shop-secrets/key']) {
        await expect(files.read(place(), p)).rejects.toThrow(/outside/)
        await expect(files.save(place(), p, { text: 'x', eol: 'lf', enc: 'utf8', base: versionOf(Buffer.from('NEIGHBOUR\n')) })).rejects.toThrow(/outside/)
      }
      for (const p of ['keys', 'up', 'up/shop-secrets']) await expect(files.list(place(), p)).rejects.toThrow(/outside/)
      await expect(create('keys/new')).rejects.toThrow(/outside/)
      expect(fs.readdirSync(path.join(tmp, 'shop-secrets'))).toEqual(['key'])
      expect(fs.readFileSync(path.join(tmp, 'shop-secrets', 'key'), 'utf8')).toBe('NEIGHBOUR\n')
      // Quick open doesn't look through them either.
      expect((await files.index(place())).some((p) => p.includes('/'))).toBe(false)
      // Through the way in again is inside, so it's fine.
      put('.env', 'A=1\n')
      expect((await open('up/shop/.env')).text).toBe('A=1\n')
    })

    it.skipIf(win)('refuses file links outside, and writes through ones inside', async () => {
      fs.symlinkSync(path.join(tmp, 'outside.env'), at('.env'))
      fs.symlinkSync('../outside.env', at('.env.rel'))
      fs.symlinkSync(path.join(tmp, 'made-later'), at('dangling'))
      for (const p of ['.env', '.env.rel']) {
        await expect(files.read(place(), p)).rejects.toThrow(/outside/)
        await expect(files.save(place(), p, { text: 'x', eol: 'lf', enc: 'utf8', base: versionOf(Buffer.from('OUTSIDE=not-yours\n')) })).rejects.toThrow(/outside/)
      }
      // A broken link's target would be created outside: refused.
      await expect(create('dangling')).rejects.toThrow()
      expect(fs.existsSync(path.join(tmp, 'made-later'))).toBe(false)
      put('config/shared.env', 'S=1\n')
      fs.symlinkSync('config/shared.env', at('.env.shared'))
      expect(await files.list(place(), '')).toContainEqual({ name: '.env.shared', dir: false, link: true })
      await save('.env.shared', await open('.env.shared'), 'S=2\n')
      expect(fs.lstatSync(at('.env.shared')).isSymbolicLink()).toBe(true)
      expect(fs.readFileSync(at('config/shared.env'), 'utf8')).toBe('S=2\n')
    })

    it.skipIf(win)('works in a folder that is itself reached through a link', async () => {
      put('.env', 'A=1\n')
      fs.symlinkSync(root, path.join(tmp, 'alias'))
      const f = await files.read({ where, dir: path.join(tmp, 'alias') }, '.env')
      expect(f.state).toBe('text')
    })

    it.skipIf(win)('doesn’t wait on a pipe, or take a folder for a file', async () => {
      execFileSync('mkfifo', [at('pipe')])
      fs.mkdirSync(at('dir'))
      for (const p of ['pipe', 'dir']) await expect(files.read(place(), p)).rejects.toThrow(/isn’t a file/)
    })

    it.skipIf(win)('treats odd names as names', async () => {
      for (const n of ['$(touch pwned)', '`touch pwned`', '-rf', '"; touch pwned; "', "it's", '*', 'a\\b', '%s%n']) {
        expect((await create(n)).state).toBe('saved')
        await save(n, await open(n), 'Z=9\n')
        expect(fs.readFileSync(at(n), 'utf8')).toBe('Z=9\n')
      }
      expect(fs.existsSync(at('pwned'))).toBe(false)
      expect((await files.list(place(), '')).length).toBe(8)
    })

    it('shows what it can’t edit instead of damaging it', async () => {
      put('logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2]))
      put('latin1.txt', Buffer.from([0x63, 0x61, 0x66, 0xe9]))
      put('big.log', Buffer.alloc(MAX_EDIT + 1, 97))
      expect(await files.read(place(), 'logo.png')).toEqual({ state: 'binary', size: 7 })
      expect(await files.read(place(), 'latin1.txt')).toEqual({ state: 'binary', size: 4 })
      expect(await files.read(place(), 'big.log')).toEqual({ state: 'big', size: MAX_EDIT + 1 })
      expect(await files.read(place(), 'nope')).toEqual({ state: 'gone' })
      await expect(create('huge', 'a'.repeat(MAX_EDIT + 1))).rejects.toThrow(/over 2 MB/)
    })

    it('never puts what a file holds, or where it is, in an error', async () => {
      put('.env', 'TOKEN=hunter2-fake\n')
      const said: string[] = []
      for (const job of [() => files.read(place(), '../outside.env'), () => files.list(place(), '.env'), () => create('.env/x', 'TOKEN=hunter2-fake'), () => files.read({ where, dir: path.join(tmp, 'none') }, '.env')]) await job().catch((e: Error) => said.push(e.message))
      expect(said).toHaveLength(4)
      for (const s of said) expect(s).not.toMatch(/hunter2|sb-files-/)
    })
  })

describe('paths and text', () => {
  it('splits only plain paths below the folder', () => {
    expect(pathParts('', false)).toEqual([])
    expect(pathParts('a/.env.local', true)).toEqual(['a', '.env.local'])
    for (const p of ['C:/x', 'C:x', 'a/b:stream', '\\\\server\\share', 'a\\..\\b', 'NUL', 'aux.txt', 'com1', '.env.', '.env ', 'a?b', '//server/share', '/x']) expect(pathParts(p, true), p).toBeNull()
    expect(pathParts('a:b', false)).toEqual(['a:b'])
  })

  it('knows what is below a folder', () => {
    const r = path.resolve('/p/shop')
    expect(within(r, r)).toBe(true)
    expect(within(r, path.join(r, '..hidden'))).toBe(true)
    expect(within(r, path.resolve('/p/shop-2/x'))).toBe(false)
    expect(within(r, path.resolve('/p'))).toBe(false)
  })

  it('round-trips text it accepts', () => {
    for (const s of ['', 'a', 'a\n', 'a\r\n', '\r', 'a\rb\n', '\r\n\n', '﻿x']) {
      const b = Buffer.from(s)
      const d = decodeFile(b)!
      expect(encodeFile(d.text, d.eol, d.enc)).toEqual(b)
    }
    expect(decodeFile(Buffer.from([0xff, 0xfe, 0x41]))).toBeNull()
  })

  it('finds env files and ranks quick open', () => {
    for (const n of ['.env', '.env.local', 'a/.env.production', 'prod.env', '.envrc', '.dev.vars']) expect(isEnvFile(n), n).toBe(true)
    for (const n of ['environment.ts', 'env', '.environment', 'src/env.ts']) expect(isEnvFile(n), n).toBe(false)
    expect(envFiles(['a/b/.env', 'x.ts', '.env.local', '.env'])).toEqual(['.env', '.env.local', 'a/b/.env'])
    const paths = ['src/components/Editor.tsx', 'src/lib/editor.ts', 'docs/credits-editorial.md', 'src/main/index.ts', 'src/components/EditorTree.tsx', '.env']
    expect(findPaths('editor', paths)[0]).toBe('src/lib/editor.ts')
    expect(findPaths('etree', paths)[0]).toBe('src/components/EditorTree.tsx')
    expect(findPaths('lib/ed', paths)[0]).toBe('src/lib/editor.ts')
    expect(findPaths('env', paths)).toEqual(['.env'])
    expect(findPaths('zzz', paths)).toEqual([])
  })
})
