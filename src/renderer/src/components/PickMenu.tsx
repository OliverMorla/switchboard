import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ListX, MoreHorizontal, Pause, Play, Power, X } from 'lucide-react'
import { hub } from '@/lib/client'
import { groupUse, memText } from '@/lib/groupMemory'
import { endLines, removeLines } from '@/lib/lines'
import { clearPick, usePicked } from '@/lib/pick'
import { useCanPause } from '@/lib/resources'
import { useStore } from '@/lib/store'
import { ConfirmEnd, count, pauseAll, resumeAll } from './GroupMemory'
import { Menu, MenuHeading, MenuItem, useLastAt } from './Menu'
import { Tip } from './ui/tooltip'

const WIDTH = 264

/** What you can do to the lines picked in the sidebar, all at once. */
export function PickMenu({ at, onClose }: { at: { x: number; y: number } | null; onClose: () => void }) {
  const lines = usePicked()
  const mem = useStore((s) => s.resources?.lines)
  const can = useCanPause()
  const [ask, setAsk] = useState<'end' | 'remove' | null>(null)
  const u = groupUse(lines, mem)
  // Agents pause; only terminals end, and that asks first. So does clearing working lines away.
  const ending = can ? u.shells : u.live
  const risky = u.busy > 0 || u.terminals > 0
  const close = (): void => {
    setAsk(null)
    onClose()
  }
  const done = (): void => {
    close()
    clearPick()
  }
  const tall = 220
  const pos = useLastAt(at)
  const style = pos ? { left: Math.max(8, Math.min(pos.x, window.innerWidth - WIDTH - 8)), top: Math.max(8, Math.min(pos.y, window.innerHeight - tall)) - 6 } : undefined

  return createPortal(
    <div className="fixed z-50 h-0 w-0" style={style} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      <Menu open={!!at} onClose={close} align="left" className="w-[264px]">
        {ask ? (
          <ConfirmEnd u={u} list={ask === 'end' ? ending : undefined} remove={ask === 'remove'} back={() => setAsk(null)} close={done} />
        ) : (
          <>
            <MenuHeading>
              {count(lines.length)} selected{u.mb !== undefined && `, ${memText(u.mb)}`}
            </MenuHeading>
            {can && u.pausable.length > 0 && (
              <MenuItem icon={<Pause size={14} />} hint={u.idle.length < u.pausable.length ? `${u.pausable.length - u.idle.length} working` : undefined} onClick={() => (pauseAll(u.pausable), clearPick())}>
                Pause {count(u.pausable.length)}
              </MenuItem>
            )}
            {u.paused.length > 0 && (
              <MenuItem icon={<Play size={14} />} onClick={() => (resumeAll(u.paused), clearPick())}>
                Resume {count(u.paused.length, 'paused line')}
              </MenuItem>
            )}
            {ending.length > 0 && (
              <Stay when={can || risky}>
                <MenuItem icon={<Power size={14} />} onClick={() => (can || risky ? setAsk('end') : (endLines(ending), clearPick()))}>
                  End {count(ending.length, can ? 'terminal' : 'line')}
                  {(can || risky) && '…'}
                </MenuItem>
              </Stay>
            )}
            <Stay when={risky}>
              <MenuItem icon={<ListX size={14} />} onClick={() => (risky ? setAsk('remove') : (removeLines(lines), clearPick()))}>
                {u.live.length ? 'End and remove from list' : 'Remove from list'}
                {risky && '…'}
              </MenuItem>
            </Stay>
          </>
        )}
      </Menu>
    </div>,
    document.body
  )
}

/** Choosing an item closes the menu, except when it asks something first. */
const Stay = ({ when, children }: { when: boolean; children: React.ReactNode }) => (
  <span className="contents" onClick={(e) => when && e.stopPropagation()}>
    {children}
  </span>
)

/** Stands in for the list's heading while lines are picked. */
export function PickBar() {
  const n = useStore((s) => s.picked.length)
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  // The menu closes on pointer-down anywhere outside it, this button included: don't open it again on the click.
  const wasOpen = useRef(false)
  return (
    <div className="sticky top-0 z-10 flex items-center gap-1 bg-panel py-1 pr-1 pl-3">
      <h2 className="flex-1 text-meta font-medium text-chalk" role="status">
        {count(n)} selected
      </h2>
      <button
        className="flex h-7 items-center gap-1.5 rounded-[7px] px-2 text-meta text-fog transition-colors hover:bg-raise hover:text-chalk aria-expanded:bg-raise aria-expanded:text-chalk"
        aria-haspopup="menu"
        aria-expanded={!!at}
        onPointerDown={() => (wasOpen.current = !!at)}
        onKeyDown={() => (wasOpen.current = !!at)}
        onClick={(e) => {
          if (wasOpen.current) return
          const r = e.currentTarget.getBoundingClientRect()
          setAt({ x: r.right - WIDTH, y: r.bottom + 6 })
        }}
      >
        <MoreHorizontal size={14} aria-hidden /> Actions
      </button>
      <Tip label="Clear selection (Esc)">
        <button className="grid size-7 place-items-center rounded-[7px] text-fog transition-colors hover:bg-raise hover:text-chalk" aria-label="Clear selection" onClick={clearPick}>
          <X size={14} />
        </button>
      </Tip>
      <PickMenu at={at} onClose={() => setAt(null)} />
    </div>
  )
}
