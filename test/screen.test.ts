import { describe, expect, it } from 'vitest'
import { SerializeAddon } from '@xterm/addon-serialize'
import { Terminal } from '@xterm/headless'
import { dropStaleWraps } from '../src/main/hub/screen'

const make = (cols = 40, rows = 12): Terminal => new Terminal({ cols, rows, scrollback: 200, allowProposedApi: true })
const write = (t: Terminal, d: string): Promise<void> => new Promise((r) => t.write(d, r))
const rows = (t: Terminal): string[] => {
  const b = t.buffer.active
  return Array.from({ length: b.length }, (_, i) => b.getLine(i)!.translateToString(true).trimEnd())
}
/** What a window `cols` wide shows after switching to this line. */
async function shown(src: Terminal, cols = src.cols): Promise<string[]> {
  const ser = new SerializeAddon()
  src.loadAddon(ser)
  dropStaleWraps(src)
  const win = make(cols, src.rows)
  await write(win, ser.serialize({ scrollback: 100 }))
  return rows(win)
}

describe('the screen a window gets when it opens a line', () => {
  // ConPTY erases cells one by one (ECH), which keeps a row's old "wrapped" mark.
  const redrawn = async (): Promise<Terminal> => {
    const t = make()
    await write(t, 'x'.repeat(40 * 8) + '\x1b[H' + ['', '  Port sharing', '', '  refused, even for a port', '', '', '  Tests', ''].map((l) => `\x1b[40X${l}`).join('\r\x1b[B'))
    return t
  }

  it('has no dashes of its own in rows redrawn in place', async () => {
    const t = await redrawn()
    const want = rows(t)
    expect(want.join('')).not.toContain('-')
    expect(await shown(t)).toEqual(want)
  })

  it('nor in a window of another width', async () => {
    for (const cols of [39, 41, 60]) expect((await shown(await redrawn(), cols)).join('')).not.toContain('-')
  })

  it('keeps real wraps, wide characters and real dashes', async () => {
    const t = make(10, 8)
    await write(t, 'abcdefghijklm\r\n123456789漢字\r\n----------\r\nend')
    const want = rows(t)
    expect(await shown(t)).toEqual(want)
    expect([1, 3].map((y) => t.buffer.active.getLine(y)!.isWrapped)).toEqual([true, true])
  })
})
