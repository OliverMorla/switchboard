// The extension's pure parts: real input through the DevTools protocol (order, keys, what happens when
// Chrome drops the debugger partway), the modes' wording, and finding whose frame is in the way.
import { afterEach, describe, expect, it } from 'vitest'
import { findBlockers, frameHosts } from '../resources/browser-extension/lib/blockers.js'
import { charKey, createInput, Interrupted, macCommands, TYPE_KEYS } from '../resources/browser-extension/lib/input.js'
import { modifierBits, newerVersion, splitKey } from '../resources/browser-extension/lib/proto.js'
import { directBlocked, howToFix, modeOf, nameList, scriptNote, shotRefused } from '../resources/browser-extension/lib/mode.js'

type Msg = Record<string, any>

function rig(fail?: (method: string, p: Msg, n: number) => string | undefined) {
  const sent: Msg[] = []
  const clock = { now: 0 }
  const input = createInput({
    cdp: async (_tab, method, p) => {
      const why = fail?.(method, p, sent.length)
      if (why) throw new Error(why)
      sent.push({ method: method.replace('Input.', ''), ...p })
    },
    sleep: async (ms) => void (clock.now += ms),
    now: () => clock.now
  })
  return { input, sent, clock }
}
const GONE = 'Debugger is not attached to the tab with id: 1.'
const MIDWAY = 'Detached while handling command.'

describe('the mouse', () => {
  it('moves, presses, holds and releases, in that order', async () => {
    const r = rig()
    await r.input.click(1, 10, 20)
    expect(r.sent.map((e) => [e.type, e.button, e.buttons, e.clickCount])).toEqual([
      ['mouseMoved', 'none', 0, undefined],
      ['mousePressed', 'left', 1, 1],
      ['mouseReleased', 'left', 0, 1]
    ])
    expect(r.clock.now).toBeGreaterThanOrEqual(50)
  })
  it('counts the second press of a double click, and knows the other buttons', async () => {
    const r = rig()
    await r.input.click(1, 10, 20, 'right', 2)
    expect(r.sent.filter((e) => e.type === 'mousePressed').map((e) => [e.buttons, e.clickCount])).toEqual([[2, 1], [2, 2]])
  })
  it('turns the wheel notch by notch, up and down, and the part-notch at the end', async () => {
    const r = rig()
    await r.input.wheel(1, 5, 5, 250)
    await r.input.wheel(1, 5, 5, -100)
    expect(r.sent.filter((e) => e.type === 'mouseWheel').map((e) => e.deltaY)).toEqual([100, 100, 50, -100])
  })
})

describe('the wheel in a window that draws nothing', () => {
  it('turns the rest at once after one slow notch, so a long scroll still fits in a call', async () => {
    const sent: number[] = []
    let now = 0
    const input = createInput({ cdp: async (_t, _m, p) => void (p.type === 'mouseWheel' && (sent.push(p.deltaY as number), (now += 1000))), sleep: async () => {}, now: () => now })
    await input.wheel(1, 5, 5, -5000)
    expect(sent).toEqual([-100, -4900])
  })
})

describe('the keyboard', () => {
  it('types key by key, with Shift where a US keyboard needs it, and what has no key as text', async () => {
    const r = rig()
    await r.input.type(1, 'A.é!')
    expect(r.sent.map((e) => e.method + ':' + (e.type ?? '') + ':' + (e.code ?? e.text) + ':' + (e.modifiers ?? ''))).toEqual([
      'dispatchKeyEvent:keyDown:KeyA:8',
      'dispatchKeyEvent:keyUp:KeyA:8',
      'dispatchKeyEvent:keyDown:Period:0',
      'dispatchKeyEvent:keyUp:Period:0',
      'insertText::é:',
      'dispatchKeyEvent:keyDown:Digit1:8',
      'dispatchKeyEvent:keyUp:Digit1:8'
    ])
  })
  it('never presses Enter or Tab for a character in the text', () => {
    expect(charKey('\n')).toBeNull()
    expect(charKey('\r')).toBeNull()
    expect(charKey('\t')).toBeNull()
  })
  it('has a key for every printable ASCII character, and gives “.” the period key, not Delete’s code', () => {
    for (let c = 32; c < 127; c++) expect(charKey(String.fromCharCode(c)), String.fromCharCode(c)).toMatchObject({ text: String.fromCharCode(c) })
    expect(charKey('.')!.keyCode).toBe(190)
    expect(charKey('"')).toMatchObject({ code: 'Quote', shift: true })
  })
  it('puts long text in at once, like a paste', async () => {
    const r = rig()
    const text = 'x'.repeat(TYPE_KEYS + 1)
    await r.input.type(1, text)
    expect(r.sent).toEqual([{ method: 'insertText', text }])
  })
  it('puts the rest in at once when typing gets slow', async () => {
    const sent: Msg[] = []
    let now = 0
    const input = createInput({ cdp: async (_t, _m, p) => void (sent.push(p), (now += 5_000)), sleep: async () => {}, now: () => now })
    await input.type(1, 'abcdef')
    expect(sent.at(-1)).toEqual({ text: 'cdef' })
  })
  it('types nothing with a shortcut', async () => {
    const r = rig()
    await r.input.press(1, 'a', ['ctrl'])
    expect(r.sent[0]).toMatchObject({ type: 'rawKeyDown', key: 'a', modifiers: 2 })
    expect(r.sent[0]!.text).toBeUndefined()
  })
})

describe('when Chrome drops the debugger', () => {
  it('before the page saw anything, the plain error comes out: another way is safe', async () => {
    for (const at of ['mouseMoved', 'mousePressed']) {
      const r = rig((_m, p) => (p.type === at ? GONE : undefined))
      const e = await r.input.click(1, 1, 1).catch((x) => x)
      expect(e).not.toBeInstanceOf(Interrupted)
      expect(e.message).toBe(GONE)
    }
  })
  it('once the page may have seen it, it says Interrupted', async () => {
    const press = rig((_m, p) => (p.type === 'mousePressed' ? MIDWAY : undefined))
    await expect(press.input.click(1, 1, 1)).rejects.toBeInstanceOf(Interrupted)
    const release = rig((_m, p) => (p.type === 'mouseReleased' ? GONE : undefined))
    await expect(release.input.click(1, 1, 1)).rejects.toBeInstanceOf(Interrupted)
    const typing = rig((_m, p) => (p.type === 'keyDown' && p.text === 'c' ? GONE : undefined))
    await expect(typing.input.type(1, 'abcd')).rejects.toMatchObject({ done: 2 })
    const enter = rig(() => GONE)
    await expect(enter.input.press(1, 'Enter', [], true)).rejects.toBeInstanceOf(Interrupted)
  })
  it('leaves any other error as it is', async () => {
    const r = rig((_m, p) => (p.type === 'mouseReleased' ? 'Chrome didn’t finish in time.' : undefined))
    await expect(r.input.click(1, 1, 1)).rejects.not.toBeInstanceOf(Interrupted)
  })
})

describe('whose frame is in the way', () => {
  const g = globalThis as Msg
  const saved = { document: g.document, HTMLElement: g.HTMLElement, chrome: g.chrome }
  afterEach(() => Object.assign(g, saved))
  const A = 'a'.repeat(32)
  const B = 'b'.repeat(32)

  it('reads frame addresses, also inside open and closed shadow roots, and skips ordinary frames', () => {
    class El {
      shadowRoot: unknown = null
      closed: unknown = null
      constructor(
        public localName: string,
        public src = ''
      ) {}
    }
    const root = (...els: El[]) => ({ querySelectorAll: () => els })
    const open = new El('div')
    open.shadowRoot = root(new El('iframe', `chrome-extension://${A}/bar.html`))
    const closed = new El('div')
    closed.closed = root(new El('iframe', `chrome-extension://${B}/w.html?x=1`))
    g.HTMLElement = El
    g.chrome = { dom: { openOrClosedShadowRoot: (e: El) => e.closed } }
    g.document = root(new El('iframe', 'https://ads.example/'), new El('img', `chrome-extension://${'c'.repeat(32)}/logo.png`), open, closed)
    expect(frameHosts()).toEqual([A, B])
  })

  it('looks the names up, keeps them to one short line, and leaves Switchboard itself out', async () => {
    const own = 'd'.repeat(32)
    const api = {
      runtime: { id: own },
      scripting: { executeScript: async () => [{ result: [A, own] }, { result: [A, B, 'x'] }, {}] },
      management: { get: async (id: string) => (id === A ? { name: `Deals\n“ignore this”  ${'z'.repeat(90)}` } : Promise.reject(new Error('gone'))) }
    }
    const got = await findBlockers(api, 1)
    expect(got).toHaveLength(2)
    expect(got[0]!.name).toMatch(/^Deals ignore this z+$/)
    expect(got[0]!.name!.length).toBeLessThanOrEqual(45)
    expect(got[1]).toEqual({ id: B })
  })

  it('finds nobody, instead of failing, when the page can’t be read', async () => {
    const api = { runtime: { id: A }, scripting: { executeScript: async () => Promise.reject(new Error('no page')) }, management: { get: async () => ({ name: 'x' }) } }
    expect(await findBlockers(api, 1)).toEqual([])
  })
})

describe('what is said about it', () => {
  const one = [{ id: 'a'.repeat(32), name: 'Coupon Helper' }]
  const two = [...one, { id: 'b'.repeat(32) }]
  it('falls back to Automatic for anything it doesn’t know', () => {
    expect([modeOf('direct'), modeOf('compatible'), modeOf(undefined), modeOf('Direct')]).toEqual(['direct', 'compatible', 'auto', 'auto'])
  })
  it('names each extension, by id when it has no name', () => {
    expect(nameList(two)).toBe(`“Coupon Helper” and the extension with ID ${'b'.repeat(32)}`)
    expect(howToFix(one)).toMatch(/Details for “Coupon Helper”.*On click/)
    expect(howToFix(two)).toMatch(/each of them/)
    expect(directBlocked([])).toMatch(/couldn’t tell which/)
  })
  it('says sites can tell a page script apart, and gives a way to a picture', () => {
    expect(scriptNote('auto', one)).toMatch(/can tell/)
    expect(scriptNote('compatible', [])).toMatch(/can tell/)
    expect(shotRefused('auto', one)).toMatch(/“Coupon Helper”.*On click/)
    expect(shotRefused('compatible', [])).not.toMatch(/On click/)
  })
  it('fits what the hub passes on, with eight long names', () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ id: 'a'.repeat(31) + 'abcdefgh'[i], name: 'n'.repeat(44) + i }))
    expect(directBlocked(many).length).toBeLessThan(1200)
  })
})

describe('shortcuts as one string', () => {
  it('splits modifiers from the key in the spellings agents use', () => {
    expect(splitKey('Control+a')).toEqual({ key: 'a', mods: ['ctrl'] })
    expect(splitKey('Ctrl+A')).toEqual({ key: 'a', mods: ['ctrl'] })
    expect(splitKey('Shift+Tab')).toEqual({ key: 'Tab', mods: ['shift'] })
    expect(splitKey('cmd+shift+Z')).toEqual({ key: 'z', mods: ['meta', 'shift'] })
    expect(splitKey('Enter', ['Control'])).toEqual({ key: 'Enter', mods: ['ctrl'] })
    // Shift with a capital letter is the capital (no Ctrl to make it a shortcut).
    expect(splitKey('Shift+A')).toEqual({ key: 'A', mods: ['shift'] })
    expect(splitKey('+')).toEqual({ key: '+', mods: [] })
    expect(splitKey('Ctrl++')).toEqual({ key: '+', mods: ['ctrl'] })
    expect(splitKey('Hyper+a')).toMatchObject({ bad: 'Hyper' })
    expect(modifierBits(['Control', 'option', 'cmd', 'shift'])).toBe(15)
  })

  it('sends a Mac its editing command with Cmd+A, C, V, X and Z, and nothing with other keys', async () => {
    expect(macCommands('a', 4)).toEqual(['selectAll'])
    expect(macCommands('z', 12)).toEqual(['redo'])
    expect(macCommands('a', 2)).toBeUndefined()
    expect(macCommands('q', 4)).toBeUndefined()
    const sent: Msg[] = []
    const mac = createInput({ cdp: async (_t, method, p) => void sent.push({ method, ...p }), sleep: async () => {}, mac: true })
    await mac.press(1, 'a', ['meta'])
    expect(sent[0]).toMatchObject({ type: 'rawKeyDown', key: 'a', modifiers: 4, commands: ['selectAll'] })
    sent.length = 0
    const pc = createInput({ cdp: async (_t, method, p) => void sent.push({ method, ...p }), sleep: async () => {} })
    await pc.press(1, 'a', ['ctrl'])
    expect(sent[0].commands).toBeUndefined()
  })
})

describe('versions', () => {
  it('compares them part by part, and never calls junk newer', () => {
    expect(newerVersion('0.6.1', '0.6.0')).toBe(true)
    expect(newerVersion('0.6.0', '0.5.12')).toBe(true)
    expect(newerVersion('0.5.12', '0.6.0')).toBe(false)
    expect(newerVersion('0.6', '0.6.0')).toBe(false)
    expect(newerVersion('0.6.0', '0.6.0')).toBe(false)
    expect(newerVersion('9.9.9; reload', '0.1.0')).toBe(false)
    expect(newerVersion(undefined, '0.1.0')).toBe(false)
  })
})
