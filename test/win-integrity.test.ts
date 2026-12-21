import { describe, expect, it, vi } from 'vitest'
import { cleanGuarded, parseForeground, protectedWindow } from '../src/shared/win-integrity'
import { helperLine, onInputBlocked } from '../src/main/input'

// What the compiled input helper said on the user's PC on 2026-12-20, while Windows' passkey dialog
// (opened by a page in Chrome) was in front and the screen-share cursor wouldn't move.
const PASSKEY = '{"pid":26084,"app":"CredentialUIBroker","title":"Windows Security","cls":"Credential Dialog Xaml Host","il":8202,"self":8192,"owner":"chrome"}'
const fg = (o: object): string => JSON.stringify({ pid: 10, app: 'notepad', title: 'Untitled', cls: 'Notepad', il: 0x2000, self: 0x2000, owner: '', ...o })

describe('which window in front remote input can’t reach', () => {
  it('names Windows’ passkey dialog, and the app it is for', () => {
    expect(protectedWindow(parseForeground(PASSKEY))).toEqual({ kind: 'passkey', app: 'Windows Security', title: 'Windows Security', owner: 'chrome' })
  })

  it('leaves a normal app, a sandboxed one and nothing in front alone', () => {
    expect(protectedWindow(parseForeground(fg({})))).toBeNull()
    expect(protectedWindow(parseForeground(fg({ il: 0x1000 })))).toBeNull()
    expect(protectedWindow(parseForeground('{}'))).toBeNull()
    expect(protectedWindow(null)).toBeNull()
  })

  it('the same dialog at our own level is reachable, so it isn’t flagged', () => {
    expect(protectedWindow(parseForeground(PASSKEY.replace('8202', '8192')))).toBeNull()
  })

  it('knows admin apps, Windows’ other sign-in prompts and windows Windows won’t describe', () => {
    expect(protectedWindow(parseForeground(fg({ app: 'Taskmgr', title: 'Task Manager', il: 0x3000 })))).toEqual({ kind: 'admin', app: 'Taskmgr', title: 'Task Manager' })
    expect(protectedWindow(parseForeground(fg({ app: 'CredentialUIBroker', cls: 'Credential Dialog', il: 0x200a }))))?.toMatchObject({ kind: 'credentials', app: 'Windows Security' })
    expect(protectedWindow(parseForeground(fg({ app: '', title: '', il: -1 })))).toEqual({ kind: 'system', app: 'A Windows window' })
    // Our own level unknown: taken as a normal app's.
    expect(protectedWindow(parseForeground(fg({ il: 0x3000, self: -1 }))))?.toMatchObject({ kind: 'admin' })
  })

  it('reads only a complete answer', () => {
    expect(parseForeground('not json')).toBeNull()
    expect(parseForeground('{"pid":"1"}')).toBeNull()
    expect(parseForeground(fg({ title: 'x'.repeat(500) }))?.title).toHaveLength(200)
  })

  it('checks what the desktop app sends the hub', () => {
    expect(cleanGuarded({ kind: 'passkey', app: 'Windows Security', owner: 'chrome' })).toEqual({ kind: 'passkey', app: 'Windows Security', owner: 'chrome' })
    expect(cleanGuarded({ kind: 'root', app: 'x' })).toBeUndefined()
    expect(cleanGuarded({ kind: 'admin' })).toBeUndefined()
    expect(cleanGuarded('admin')).toBeUndefined()
    expect(cleanGuarded({ kind: 'admin', app: 'a'.repeat(300), title: 7 })).toEqual({ kind: 'admin', app: 'a'.repeat(80) })
  })
})

describe('the input helper’s answers', () => {
  it('says when Windows refused to move the pointer', () => {
    const f = vi.fn()
    const off = onInputBlocked(f)
    helperLine('blocked')
    helperLine('something else')
    helperLine('fg 999 {}')
    expect(f).toHaveBeenCalledTimes(1)
    off()
    helperLine('blocked')
    expect(f).toHaveBeenCalledTimes(1)
  })
})
