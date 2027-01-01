import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ScreenInput } from '../src/shared/protocol'

/** The sharing bar windows made, in order. */
const wins: FakeWin[] = []
class FakeWin {
  destroyed = false
  sent: string[] = []
  webContents = { send: (ch: string) => void this.sent.push(ch) }
  constructor() {
    wins.push(this)
  }
  setAlwaysOnTop(): void {}
  setVisibleOnAllWorkspaces(): void {}
  on(): void {}
  showInactive(): void {}
  isDestroyed = (): boolean => this.destroyed
  destroy(): void {
    this.destroyed = true
  }
}
const display = { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scaleFactor: 1, size: { width: 1920, height: 1080 } }
const asked: string[] = []
/** Where Windows has the pointer (screen points), as the tests move it. */
const cursorAt = { x: 0, y: 0 }
/** The pointer's state as ScreenShare drove the input helper: blank or not, put back after a crash, shapes watched. */
const ptr = { blank: [] as boolean[], restored: 0, watch: [] as boolean[], shape: [] as ((s: string) => void)[] }
/** Gamepad support, answered when a test says so: a start waits here. */
let padsReady: () => void = () => {}
/** The latest ScreenShare's handlers: IPC from its sharing bar, and the system's lock and unlock. */
const ipcHandlers = new Map<string, (e: { sender: unknown }, ...a: unknown[]) => void>()
const powerHandlers = new Map<string, () => void>()
/** What the system says about idleness when asked (`locked` while the lock screen is up). */
const idle = { state: 'active' }

vi.mock('electron', () => ({
  BrowserWindow: FakeWin,
  dialog: { showMessageBox: async (o: { message: string }) => (asked.push(o.message), { response: 0 }) },
  desktopCapturer: { getSources: async () => [{ id: 'screen:1', display_id: '1' }] },
  ipcMain: { on: (ch: string, f: (e: { sender: unknown }, ...a: unknown[]) => void) => void ipcHandlers.set(ch, f) },
  powerMonitor: { on: (ev: string, f: () => void) => void powerHandlers.set(ev, f), getSystemIdleState: () => idle.state },
  screen: { getPrimaryDisplay: () => display, getAllDisplays: () => [display], getCursorScreenPoint: () => ({ ...cursorAt }), dipToScreenPoint: (p: unknown) => p },
  clipboard: { readText: async () => '', has: async () => false, read: async () => [] },
  Notification: { isSupported: () => false },
  shell: {}
}))
const input: ScreenInput[] = []
/** What the input helper says is in front (its JSON), and who hears it refuse a pointer move. */
const front = { json: '{}' as string | null, blocked: [] as (() => void)[] }
vi.mock('../src/main/input', async () => {
  const { parseForeground } = await import('../src/shared/win-integrity')
  return {
    inputSupported: true,
    sendInput: (e: ScreenInput) => void input.push(e),
    moveCursorTo: () => {},
    warmInput: () => {},
    probeForeground: async () => (front.json === null ? null : parseForeground(front.json)),
    onInputBlocked: (f: () => void) => (front.blocked.push(f), () => {}),
    setCursorHidden: (h: boolean) => void ptr.blank.push(h),
    restoreCursor: () => void ptr.restored++,
    watchCursorShape: (on: boolean) => void ptr.watch.push(on),
    onCursorShape: (f: (s: string) => void) => (ptr.shape.push(f), () => {})
  }
})
vi.mock('../src/main/gamepad', () => ({
  padSupport: () => new Promise((r) => (padsReady = () => r('ok'))),
  Pads: class {
    reset(): void {}
    update(): void {}
    unplug(): void {}
  }
}))
/** Switchboard Host as the tests want it: not installed, or running and able to close Windows' dialogs. */
const hostMock = { installed: false, live: null as Record<string, unknown> | null, dismissed: 0, answer: { found: 1, closed: 1 } as Record<string, unknown> }
vi.mock('../src/main/host', () => ({
  hostPublic: () => (hostMock.installed ? { port: 47340, version: 'test', mode: 'serve', httpsPort: 7318 } : null),
  hostLive: async () => hostMock.live,
  hostDismiss: async () => (hostMock.dismissed++, hostMock.answer)
}))

const { ScreenShare, lockedError } = await import('../src/main/screen')

class Link extends EventEmitter {
  sent: unknown[] = []
  send(m: unknown): void {
    this.sent.push(m)
  }
  sendBinary(): void {}
}

describe('sharing the screen on the computer', () => {
  let dir = ''
  let link: Link
  let share: InstanceType<typeof ScreenShare>
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0))
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-share-'))
    wins.length = 0
    asked.length = 0
    input.length = 0
    front.json = '{}'
    front.blocked.length = 0
    Object.assign(cursorAt, { x: 0, y: 0 })
    Object.assign(ptr, { blank: [], restored: 0, watch: [], shape: [] })
    Object.assign(hostMock, { installed: false, live: null, dismissed: 0, answer: { found: 1, closed: 1 } })
    idle.state = 'active'
    link = new Link()
    share = new ScreenShare(link as never, path.join(dir, 'prefs.json'), { preload: '', load: async () => {} }, () => {})
  })
  afterEach(() => {
    share.stop(false)
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const phone = { id: 'phone-1', name: 'Phone' }

  it('lets the newer of two overlapping starts win, with one sharing bar and the other gone', async () => {
    const a = share.start(phone)
    await settle()
    const first = padsReady
    // A second start (Try again tapped twice, or two resumes) while the first still loads.
    const b = share.start(phone)
    await settle()
    first()
    padsReady()
    await Promise.all([a, b])
    expect(wins.length).toBe(2)
    expect(wins[0]!.destroyed).toBe(true)
    expect(wins[0]!.sent).not.toContain('cap:start')
    expect(wins[1]!.destroyed).toBe(false)
    expect(wins[1]!.sent).toContain('cap:start')
  })

  /** Start sharing, then have the sharing bar say capture failed with `msg`; what the viewer was told. */
  const failCapture = async (msg: string): Promise<{ viewing?: boolean; error?: string } | undefined> => {
    const s = share.start(phone)
    await settle()
    padsReady()
    await s
    ipcHandlers.get('cap:error')!({ sender: wins.at(-1)!.webContents }, msg)
    return link.sent.findLast((m) => (m as { t?: string }).t === 'screenState') as { viewing?: boolean; error?: string } | undefined
  }

  it('tells a viewer the computer is locked when capture can’t start on a locked screen, even if it locked before the viewer came', async () => {
    powerHandlers.get('lock-screen')!()
    const told = await failCapture('Could not start video source')
    expect(told).toMatchObject({ viewing: false, error: lockedError() })
    expect(wins.at(-1)!.destroyed).toBe(true)
  })

  it('passes other capture errors on as they are, and stops saying locked once it’s unlocked', async () => {
    powerHandlers.get('lock-screen')!()
    powerHandlers.get('unlock-screen')!()
    expect(await failCapture('Could not start video source')).toMatchObject({ viewing: false, error: 'Could not start video source' })
  })

  /** Start sharing and wait until the sharing bar exists; it. */
  const startShare = async (): Promise<FakeWin> => {
    const s = share.start(phone)
    await settle()
    padsReady()
    await s
    return wins.at(-1)!
  }
  const lastState = (): Record<string, unknown> | undefined => link.sent.findLast((m) => (m as { t?: string }).t === 'screenState') as Record<string, unknown> | undefined
  const starts = (bar: FakeWin): number => bar.sent.filter((c) => c === 'cap:start').length

  it('with Switchboard Host, shows a PC locked before the viewer came through Host, and starts capture once it’s unlocked', async () => {
    hostMock.installed = true
    powerHandlers.get('lock-screen')!()
    const bar = await startShare()
    // Capture can't start on the lock screen: it waits, and the viewer watches (and signs in) through Host.
    expect(starts(bar)).toBe(0)
    expect(lastState()).toMatchObject({ viewing: true, secure: true })
    powerHandlers.get('unlock-screen')!()
    expect(starts(bar)).toBe(1)
    expect(bar.destroyed).toBe(false)
    expect(link.sent.some((m) => (m as { viewing?: boolean }).viewing === false)).toBe(false)
  })

  it('knows a PC that was already locked when Switchboard started (no event said so), and still starts capture on unlock', async () => {
    hostMock.installed = true
    idle.state = 'locked'
    const bar = await startShare()
    expect(starts(bar)).toBe(0)
    expect(lastState()).toMatchObject({ viewing: true, secure: true })
    idle.state = 'active'
    powerHandlers.get('unlock-screen')!()
    expect(starts(bar)).toBe(1)
  })

  it('with Switchboard Host, keeps a viewer whose capture failed on the lock screen, and starts it again on unlock', async () => {
    hostMock.installed = true
    const bar = await startShare()
    powerHandlers.get('lock-screen')!()
    ipcHandlers.get('cap:error')!({ sender: bar.webContents }, 'Could not start video source')
    expect(lastState()).toMatchObject({ viewing: true, secure: true })
    expect(bar.destroyed).toBe(false)
    powerHandlers.get('unlock-screen')!()
    expect(starts(bar)).toBe(2)
  })

  it('with Switchboard Host, starts capture that failed on a UAC prompt once Host says the prompt is gone', async () => {
    hostMock.installed = true
    hostMock.live = { secure: true }
    const bar = await startShare()
    await new Promise((r) => setTimeout(r, 800))
    ipcHandlers.get('cap:error')!({ sender: bar.webContents }, 'Could not start video source')
    expect(lastState()).toMatchObject({ viewing: true, secure: true })
    hostMock.live = { secure: false }
    await new Promise((r) => setTimeout(r, 800))
    expect(starts(bar)).toBe(2)
    expect(lastState()).toMatchObject({ viewing: true, secure: false })
  })

  it('without Switchboard Host, still says a locked PC is locked (nothing could show it)', async () => {
    powerHandlers.get('lock-screen')!()
    const bar = await startShare()
    expect(starts(bar)).toBe(1)
    ipcHandlers.get('cap:error')!({ sender: bar.webContents }, 'Could not start video source')
    expect(lastState()).toMatchObject({ viewing: false, error: lockedError() })
  })

  it('says how to get past a locked Mac, and a locked PC', () => {
    expect(lockedError('darwin')).toMatch(/Mac is locked.*Unlock it at the Mac/)
    expect(lockedError('win32')).toMatch(/locked.*Sign-in screen access/)
  })

  it('gives up on a start that a stop overtook', async () => {
    const a = share.start(phone)
    await settle()
    link.emit('screenStop', true)
    padsReady()
    await a
    expect(wins.every((w) => w.destroyed)).toBe(true)
    expect(wins.flatMap((w) => w.sent)).not.toContain('cap:start')
  })

  it('lets go of buttons and keys still held, on release and on every stop', async () => {
    const a = share.start(phone)
    await settle()
    padsReady()
    await a
    link.emit('screenInput', { k: 'button', b: 'left', down: true })
    link.emit('screenInput', { k: 'kb', sc: 0x2a, down: true })
    link.emit('screenInput', { k: 'kb', sc: 0x1d, ext: true, down: true })
    link.emit('screenInput', { k: 'kb', sc: 0x1d, ext: true, down: false })
    input.length = 0
    link.emit('screenInput', { k: 'release' })
    expect(input).toEqual([
      { k: 'button', b: 'left', down: false },
      { k: 'kb', sc: 0x2a, ext: undefined, down: false }
    ])
    // Nothing held any more: nothing more to let go of.
    input.length = 0
    link.emit('screenInput', { k: 'release' })
    expect(input).toEqual([])
    // Held when the connection drops: the stop lets go.
    link.emit('screenInput', { k: 'button', b: 'right', down: true })
    input.length = 0
    link.emit('screenStop', false)
    expect(input).toEqual([{ k: 'button', b: 'right', down: false }])
  })

  it('lets a dropped viewer back without asking, but asks again after Stop on the viewer', async () => {
    const run = async (): Promise<void> => {
      const p = share.start(phone)
      await settle()
      padsReady()
      await p
    }
    await run()
    expect(asked.length).toBe(1)
    link.emit('screenStop', false)
    await run()
    expect(asked.length).toBe(1)
    link.emit('screenStop', true)
    await run()
    expect(asked.length).toBe(2)
  })

  it('tells the viewer when Windows keeps its input out of the window in front, and lets go of what it held', async () => {
    const a = share.start(phone)
    await settle()
    padsReady()
    await a
    await settle()
    const states = (): Record<string, unknown>[] => link.sent.filter((m): m is Record<string, unknown> => (m as { t?: string }).t === 'screenState')
    expect(states().some((m) => m.guarded)).toBe(false)
    link.emit('screenInput', { k: 'button', b: 'left', down: true })
    input.length = 0
    // Windows' passkey dialog comes up; the viewer moves the pointer and Windows refuses it.
    front.json = '{"pid":26084,"app":"CredentialUIBroker","title":"Windows Security","cls":"Credential Dialog Xaml Host","il":8202,"self":8192,"owner":"chrome"}'
    for (const f of front.blocked) f()
    await settle()
    await settle()
    expect(states().at(-1)).toMatchObject({ viewing: true, guarded: { kind: 'passkey', app: 'Windows Security', owner: 'chrome' } })
    expect(input).toEqual([{ k: 'button', b: 'left', down: false }])
    // No answer from the helper this time: what was known stands.
    front.json = null
    for (const f of front.blocked) f()
    await settle()
    expect(states().at(-1)).toHaveProperty('guarded')
    // Answered: the viewer hears it's gone.
    front.json = '{"pid":10,"app":"chrome","title":"Portal","cls":"Chrome_WidgetWin_1","il":8192,"self":8192,"owner":""}'
    await (share as unknown as { lookAtFront(): Promise<void> }).lookAtFront()
    expect(states().at(-1)).not.toHaveProperty('guarded')
  })

  it('offers to close Windows’ dialog only when Switchboard Host can, and closes it when asked', async () => {
    hostMock.installed = true
    hostMock.live = { secure: false, desktop: 'Default', signedIn: true, helper: true, dismiss: true }
    front.json = '{"pid":26084,"app":"CredentialUIBroker","title":"Windows Security","cls":"Credential Dialog Xaml Host","il":8202,"self":8192,"owner":"chrome"}'
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      const a = share.start(phone)
      await settle()
      padsReady()
      await a
      await vi.advanceTimersByTimeAsync(800)
      await settle()
      const states = (): Record<string, unknown>[] => link.sent.filter((m): m is Record<string, unknown> => (m as { t?: string }).t === 'screenState')
      expect(states().at(-1)).toMatchObject({ guarded: { kind: 'passkey' }, dismiss: true })
      link.emit('screenDismiss')
      await settle()
      await settle()
      expect(hostMock.dismissed).toBe(1)
      expect(link.sent).toContainEqual({ t: 'screenDismissed', closed: 1 })
      // An admin app isn't Host's to close.
      front.json = '{"pid":7,"app":"Taskmgr","title":"Task Manager","cls":"TaskManagerWindow","il":12288,"self":8192,"owner":""}'
      await (share as unknown as { lookAtFront(): Promise<void> }).lookAtFront()
      expect(states().at(-1)).toMatchObject({ guarded: { kind: 'admin' } })
      expect(states().at(-1)).not.toHaveProperty('dismiss')
      // An older Host can't: no offer.
      front.json = '{"pid":26084,"app":"CredentialUIBroker","title":"Windows Security","cls":"Credential Dialog Xaml Host","il":8202,"self":8192,"owner":"chrome"}'
      hostMock.live = { secure: false, desktop: 'Default', signedIn: true, helper: true }
      await vi.advanceTimersByTimeAsync(800)
      await settle()
      expect(states().at(-1)).toMatchObject({ guarded: { kind: 'passkey' } })
      expect(states().at(-1)).not.toHaveProperty('dismiss')
      // Host's answer when it can't is passed on.
      hostMock.answer = { error: 'Sign-in screen access isn’t running on this PC.' }
      link.emit('screenDismiss')
      await settle()
      await settle()
      expect(link.sent).toContainEqual({ t: 'screenDismissed', error: 'Sign-in screen access isn’t running on this PC.' })
    } finally {
      vi.useRealTimers()
    }
  })

  describe('Direct mouse: one pointer', () => {
    const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
    const report = (): void => (share as unknown as { reportCursor: () => void }).reportCursor()
    const mark = (): string => path.join(dir, 'pointer-blank')
    const started = async (): Promise<FakeWin> => {
      const a = share.start(phone)
      await settle()
      padsReady()
      await a
      return wins.at(-1)!
    }

    it('keeps its pointer out of the picture while the viewer drives, shows it when something here moves it, and takes it back on the next move', async () => {
      const w = await started()
      expect(ptr.watch.at(-1)).toBe(true)
      Object.assign(cursorAt, { x: 960, y: 540 })
      link.emit('screenInput', { k: 'cursor', hide: true })
      expect(ptr.blank).toEqual([true])
      expect(fs.existsSync(mark())).toBe(true)
      expect(link.sent.at(-1)).toMatchObject({ t: 'screenCursor', hidden: true })
      // A fresh capture reads the blank pointer (Chromium keeps the old picture per handle).
      await wait(90)
      expect(w.sent.filter((c) => c === 'cap:switch')).toHaveLength(1)

      // The viewer's own moves keep it blank.
      link.emit('screenInput', { k: 'to', x: 0.25, y: 0.25 })
      Object.assign(cursorAt, { x: 481, y: 270 })
      await wait(170)
      report()
      expect(ptr.blank).toEqual([true])

      // Someone at this desk moves it: shown, here and in the picture, and the viewer is told.
      Object.assign(cursorAt, { x: 700, y: 400 })
      report()
      expect(ptr.blank).toEqual([true, false])
      expect(fs.existsSync(mark())).toBe(false)
      expect(link.sent.at(-1)).toMatchObject({ t: 'screenCursor', hidden: false })

      // The viewer's next move takes it back.
      link.emit('screenInput', { k: 'to', x: 0.5, y: 0.5 })
      expect(ptr.blank).toEqual([true, false, true])

      // Stop: the pointer is back, the mark is gone, nothing watches the shape any more.
      link.emit('screenStop', false)
      expect(ptr.blank.at(-1)).toBe(false)
      expect(fs.existsSync(mark())).toBe(false)
      expect(ptr.watch.at(-1)).toBe(false)
    })

    it('shows it again when the viewer leaves Direct, and judges no moves in Captured', async () => {
      await started()
      link.emit('screenInput', { k: 'cursor', hide: true })
      link.emit('screenInput', { k: 'cursor', hide: false })
      expect(ptr.blank).toEqual([true, false])
      // Raw movement: nothing to compare against, so it never counts as someone else's.
      link.emit('screenInput', { k: 'move', dx: 40, dy: 0 })
      Object.assign(cursorAt, { x: 1500, y: 900 })
      await wait(170)
      report()
      expect(ptr.blank).toEqual([true, false])
    })

    it("sends the pointer's shape as it changes", async () => {
      await started()
      ptr.shape.forEach((f) => f('text'))
      expect(link.sent.at(-1)).toMatchObject({ t: 'screenCursor', shape: 'text', hidden: false })
    })

    it('puts the pointer back at the next start when a crash left it blank', () => {
      fs.writeFileSync(mark(), '1')
      ptr.restored = 0
      new ScreenShare(link as never, path.join(dir, 'prefs.json'), { preload: '', load: async () => {} }, () => {})
      expect(ptr.restored).toBe(1)
      expect(fs.existsSync(mark())).toBe(false)
    })
  })
})
