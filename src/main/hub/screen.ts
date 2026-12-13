import type { IBufferCell, Terminal } from '@xterm/headless'

/** The part of xterm's own line we need: the public one can't change `isWrapped`. */
interface RawLine {
  isWrapped: boolean
}
type Core = { _core: { buffers: Record<'normal' | 'alt', { lines: { get(i: number): RawLine | undefined } }> } }

const filled = (c: IBufferCell | undefined): boolean => !!c && (c.getChars() !== '' || c.getWidth() === 0)
const sameBg = (a: IBufferCell, b: IBufferCell): boolean => a.getBgColorMode() === b.getBgColorMode() && a.getBgColor() === b.getBgColor()

/**
 * Agents redraw their screen in place, and rows that once wrapped keep that mark under new text (or
 * none). To repeat such an impossible wrap, xterm's serializer fills the row with dashes and erases
 * them again, which leaves dashes behind on blank rows, and whole rows of them when the window's
 * width isn't the line's. A row that doesn't run to its edge didn't wrap: take the mark off.
 */
export function dropStaleWraps(term: Terminal): void {
  for (const type of ['normal', 'alt'] as const) {
    const buf = type === 'normal' ? term.buffer.normal : term.buffer.alternate
    const raw = (term as unknown as Core)._core.buffers[type].lines
    for (let y = 1; y < buf.length; y++) {
      const next = buf.getLine(y)
      if (!next?.isWrapped) continue
      const line = buf.getLine(y - 1)!
      const last = line.getCell(line.length - 1)
      const first = next.getCell(0)
      // A wide character that didn't fit leaves one empty cell before the wrap.
      const full = filled(last) || ((first?.getWidth() ?? 1) > 1 && filled(line.getCell(line.length - 2)))
      if (full && last && first && first.getChars() !== '' && sameBg(last, first)) continue
      const r = raw.get(y)
      if (r) r.isWrapped = false
    }
  }
}
