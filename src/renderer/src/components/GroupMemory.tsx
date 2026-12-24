import { useCallback, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, ListX, MoreHorizontal, Pause, Play, Power } from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { endLines, removeLines } from '@/lib/lines'
import { groupUse, memText, type GroupUse } from '@/lib/groupMemory'
import { useCanPause, useResources } from '@/lib/resources'
import { toast, useStore } from '@/lib/store'
import { Menu, MenuDivider, MenuHeading, MenuItem, useLastAt } from './Menu'
import { Tip } from './ui/tooltip'

const WIDTH = 264
export const count = (n: number, what = 'line'): string => `${n} ${what}${n === 1 ? '' : 's'}`

/** Pause these lines, with a way back in the toast. */
export function pauseAll(list: SessionInfo[], freed?: number): void {
  for (const s of list) hub.pause(s.id)
  toast(`Paused ${list.length === 1 ? `@${list[0]!.name}` : count(list.length)}${freed ? `, freeing ${memText(freed)}` : ''}`, 'info', {
    label: 'Resume',
    run: () => hub.resumeMany(list.map((s) => s.id))
  })
}

/** Start paused lines again, one at a time. */
export function resumeAll(list: SessionInfo[]): void {
  hub.resumeMany(list.map((s) => s.id))
  toast(list.length === 1 ? `Resuming @${list[0]!.name}` : `Resuming ${count(list.length)}, one at a time`)
}

type Props = { label: string; items: SessionInfo[]; /** The list's own menu, for every line: always in view, and it can clear the list. */ quick?: boolean }

/**
 * What a sidebar group's lines take in memory. It's also the group's menu: pause them to free that
 * memory and pick the conversations up later, resume them, end terminals, or clear the list.
 */
export function GroupMemory(p: Props) {
  const on = useStore((s) => s.ui.groupMemory)
  return on ? <Reading {...p} /> : <Control {...p} />
}

/** Asks for readings only while the figure is wanted. */
function Reading(p: Props) {
  return <Control {...p} mem={useResources()?.lines} />
}

function Control({ label, items, quick = false, mem }: Props & { mem?: Record<string, number> }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const pos = useLastAt(at)
  const [ask, setAsk] = useState<'end' | 'remove' | null>(null)
  const can = useCanPause()
  const button = useRef<HTMLButtonElement>(null)
  // The menu closes on pointer-down anywhere outside it, this button included: don't open it again on the click.
  const wasOpen = useRef(false)
  const close = useCallback(() => {
    setAt(null)
    setAsk(null)
  }, [])
  const u = groupUse(items, mem)
  const text = u.mb === undefined ? null : memText(u.mb)
  const name = text ? `${label}: ${text} of memory, ${count(u.live.length)} running. Pause, resume or remove them` : `Pause, resume or remove ${quick ? 'all lines' : `lines in ${label}`}`

  const open = (): void => {
    if (wasOpen.current) return
    const r = button.current!.getBoundingClientRect()
    setAt({ x: Math.max(8, Math.min(r.right - WIDTH, window.innerWidth - WIDTH - 8)), y: r.bottom })
  }

  return (
    <>
      <Tip label={text ? `${text} of memory in use. Pause, resume or remove these lines` : quick ? 'All lines: pause, resume or remove' : 'Pause, resume or remove these lines'}>
        <button
          ref={button}
          className={`flex h-7 flex-none items-center rounded-[7px] text-meta tabular-nums transition-[opacity,color,background-color] hover:bg-raise-2 hover:text-chalk focus-visible:opacity-100 aria-expanded:bg-raise-2 aria-expanded:text-chalk aria-expanded:opacity-100 ${
            text ? `px-1.5 text-fog${quick ? ' gap-0.5' : ''}` : quick ? 'w-7 justify-center text-smoke' : 'w-7 justify-center text-smoke opacity-0 group-hover/h:opacity-100 [@media(hover:none)]:opacity-100'
          }`}
          aria-haspopup="menu"
          aria-expanded={!!at}
          aria-label={name}
          onPointerDown={() => (wasOpen.current = !!at)}
          onKeyDown={() => (wasOpen.current = !!at)}
          onClick={open}
        >
          {text ?? <MoreHorizontal size={14} aria-hidden />}
          {text && quick && <ChevronDown size={12} className="ml-0.5" aria-hidden />}
        </button>
      </Tip>
      {createPortal(
        <div className="fixed z-50 h-0" style={{ left: pos?.x ?? 0, top: pos?.y ?? 0, width: WIDTH }} onContextMenu={(e) => e.preventDefault()}>
          <Menu open={!!at} onClose={close} align="left" className="w-[264px]">
            {ask ? (
              <ConfirmEnd u={u} list={ask === 'end' ? (can ? u.shells : u.live) : undefined} remove={ask === 'remove'} back={() => setAsk(null)} close={close} />
            ) : (
              <Items u={u} ask={setAsk} text={text} quick={quick} />
            )}
          </Menu>
        </div>,
        document.body
      )}
    </>
  )
}

function Items({ u, ask, text, quick }: { u: GroupUse; ask: (what: 'end' | 'remove') => void; text: string | null; quick: boolean }) {
  const can = useCanPause()
  // Agents pause (same memory back, same place in the list, and a message wakes them); only
  // terminals, which have no conversation to come back to, end.
  const ending = can ? u.shells : u.live
  const all = u.live.length + u.paused.length + u.ended.length
  return (
    <>
      <MenuHeading>{u.live.length ? `${count(u.live.length)} running${text ? `, ${text}` : ''}` : 'Nothing running'}</MenuHeading>
      {can && u.idle.length > 0 && (
        <MenuItem icon={<Pause size={14} />} hint={u.idleMb ? `frees ${memText(u.idleMb)}` : undefined} onClick={() => pauseAll(u.idle, u.idleMb)}>
          Pause {count(u.idle.length, u.idle.length === u.live.length ? 'line' : 'idle line')}
        </MenuItem>
      )}
      {can && u.pausable.length > u.idle.length && (
        <MenuItem icon={<Pause size={14} />} onClick={() => pauseAll(u.pausable)}>
          {u.pausable.length === 1 ? 'Pause it, though it’s working' : `Pause all ${u.pausable.length}, even working ones`}
        </MenuItem>
      )}
      {u.paused.length > 0 && (
        <MenuItem icon={<Play size={14} />} onClick={() => resumeAll(u.paused)}>
          Resume {count(u.paused.length, 'paused line')}
        </MenuItem>
      )}
      {ending.length > 0 && (
        // It asks first, in the same menu: keep it open.
        <span className="contents" onClick={(e) => e.stopPropagation()}>
          <MenuItem icon={<Power size={14} />} onClick={() => ask('end')}>
            End {can ? count(ending.length, 'terminal') : ending.length === 1 ? 'line' : `all ${ending.length} lines`}…
          </MenuItem>
        </span>
      )}
      {(u.ended.length > 0 || (quick && all > 0)) && <MenuDivider />}
      {u.ended.length > 0 && (
        <MenuItem icon={<ListX size={14} />} onClick={() => removeLines(u.ended)}>
          Remove {count(u.ended.length, 'ended line')}
        </MenuItem>
      )}
      {quick && all > u.ended.length && (
        <span className="contents" onClick={(e) => e.stopPropagation()}>
          <MenuItem icon={<ListX size={14} />} danger onClick={() => ask('remove')}>
            Remove all {all} from the list…
          </MenuItem>
        </span>
      )}
    </>
  )
}

/** Asks before lines end, in the same menu: what they're doing, and what can be picked up later. */
export function ConfirmEnd({ u, list = u.live, remove = false, back, close }: { u: GroupUse; list?: SessionInfo[]; remove?: boolean; back: () => void; close: () => void }) {
  const all = [...u.live, ...u.paused, ...u.ended]
  const shells = list.filter((s) => !s.resumable).length
  const busy = (remove ? u.live : list).filter((s) => s.state === 'working' || s.state === 'starting').length
  const notes = remove
    ? [busy && `${busy === 1 ? 'One is' : `${busy} are`} working now.`, 'Agents’ chats are kept in past chats.', u.terminals && 'What runs in a terminal stops for good.']
    : [busy && `${busy === 1 ? 'One is' : `${busy} are`} working now.`, list.length > shells && 'Agents can resume their chats later.', shells && 'What runs in a terminal stops for good.']
  const run = (): void => {
    if (remove) removeLines(all)
    else endLines(list)
    close()
  }
  return (
    <div className="p-2" onClick={(e) => e.stopPropagation()}>
      <p className="text-ui font-medium text-chalk">{remove ? `Remove ${count(all.length)} from the list?` : `End ${count(list.length, list.length === shells ? 'terminal' : 'line')}?`}</p>
      <p className="mt-1 text-meta leading-relaxed text-fog">{notes.filter(Boolean).join(' ')}</p>
      <div className="mt-3 flex justify-end gap-1.5">
        <button role="menuitem" className="btn btn-ghost !h-8" onClick={back}>
          Cancel
        </button>
        <button role="menuitem" autoFocus className="btn btn-danger !h-8" onClick={run}>
          {remove ? 'Remove' : 'End'}
        </button>
      </div>
    </div>
  )
}
