import { useCallback, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ListX, MoreHorizontal, Pause, Play, Power } from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { groupUse, memText, type GroupUse } from '@/lib/groupMemory'
import { useCanPause, useResources } from '@/lib/resources'
import { toast, useStore } from '@/lib/store'
import { Menu, MenuDivider, MenuHeading, MenuItem } from './Menu'

const WIDTH = 264
const count = (n: number, what = 'line'): string => `${n} ${what}${n === 1 ? '' : 's'}`

/** Pause these lines, with a way back in the toast. */
function pauseAll(list: SessionInfo[], freed?: number): void {
  for (const s of list) hub.pause(s.id)
  toast(`Paused ${list.length === 1 ? `@${list[0]!.name}` : count(list.length)}${freed ? `, freeing ${memText(freed)}` : ''}`, 'info', {
    label: 'Resume',
    run: () => list.forEach((s) => hub.resume(s.id))
  })
}

/**
 * What a sidebar group's lines take in memory. It's also the group's menu: pause them to free that
 * memory and pick the conversations up later, end them, or clear ended ones from the list.
 */
export function GroupMemory({ label, items }: { label: string; items: SessionInfo[] }) {
  const on = useStore((s) => s.ui.groupMemory)
  return on ? <Reading label={label} items={items} /> : <Control label={label} items={items} />
}

/** Asks for readings only while the figure is wanted. */
function Reading(p: { label: string; items: SessionInfo[] }) {
  return <Control {...p} mem={useResources()?.lines} />
}

function Control({ label, items, mem }: { label: string; items: SessionInfo[]; mem?: Record<string, number> }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const [ask, setAsk] = useState<'end' | 'clear' | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  // The menu closes on pointer-down anywhere outside it, this button included: don't open it again on the click.
  const wasOpen = useRef(false)
  const close = useCallback(() => {
    setAt(null)
    setAsk(null)
  }, [])
  const u = groupUse(items, mem)
  const text = u.mb === undefined ? null : memText(u.mb)
  const name = text ? `${label}: ${text} of memory, ${count(u.live.length)} running. Pause or end them` : `Pause, end or clear lines in ${label}`

  const open = (): void => {
    if (wasOpen.current) return
    const r = button.current!.getBoundingClientRect()
    setAt({ x: Math.max(8, Math.min(r.right - WIDTH, window.innerWidth - WIDTH - 8)), y: r.bottom })
  }

  return (
    <>
      <button
        ref={button}
        className={`flex h-7 flex-none items-center rounded-[7px] text-[11.5px] tabular-nums transition-[opacity,color,background-color] hover:bg-raise-2 hover:text-chalk focus-visible:opacity-100 aria-expanded:bg-raise-2 aria-expanded:text-chalk aria-expanded:opacity-100 ${
          text ? 'px-1.5 text-fog' : 'w-7 justify-center text-smoke opacity-0 group-hover/h:opacity-100 [@media(hover:none)]:opacity-100'
        }`}
        aria-haspopup="menu"
        aria-expanded={!!at}
        aria-label={name}
        title={text ? `${text} of memory in use. Pause or end these lines` : 'Pause, end or clear these lines'}
        onPointerDown={() => (wasOpen.current = !!at)}
        onKeyDown={() => (wasOpen.current = !!at)}
        onClick={open}
      >
        {text ?? <MoreHorizontal size={14} aria-hidden />}
      </button>
      {createPortal(
        <div className="fixed z-50 h-0" style={{ left: at?.x ?? 0, top: at?.y ?? 0, width: WIDTH }} onContextMenu={(e) => e.preventDefault()}>
          <Menu open={!!at} onClose={close} align="left" className="w-[264px]">
            {ask ? <Confirm what={ask} u={u} back={() => setAsk(null)} close={close} /> : <Items u={u} ask={setAsk} text={text} />}
          </Menu>
        </div>,
        document.body
      )}
    </>
  )
}

function Items({ u, ask, text }: { u: GroupUse; ask: (what: 'end' | 'clear') => void; text: string | null }) {
  const can = useCanPause()
  // These two ask first, in the same menu: keep it open.
  const stay = (what: 'end' | 'clear') => (): void => ask(what)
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
          {u.pausable.length === 1 ? 'Pause it, though it’s working' : `Pause all ${u.pausable.length}, also working ones`}
        </MenuItem>
      )}
      {u.paused.length > 0 && (
        <MenuItem icon={<Play size={14} />} onClick={() => u.paused.forEach((s) => hub.resume(s.id))}>
          Resume {count(u.paused.length, 'paused line')}
        </MenuItem>
      )}
      {u.live.length > 0 && (
        <span className="contents" onClick={(e) => e.stopPropagation()}>
          <MenuItem icon={<Power size={14} />} onClick={stay('end')}>
            End {u.live.length === 1 ? 'line' : `all ${u.live.length} lines`}…
          </MenuItem>
        </span>
      )}
      {u.ended.length > 0 && (
        <>
          {(u.live.length > 0 || u.paused.length > 0) && <MenuDivider />}
          <span className="contents" onClick={(e) => e.stopPropagation()}>
            <MenuItem icon={<ListX size={14} />} onClick={stay('clear')}>
              Remove {count(u.ended.length, 'ended line')}…
            </MenuItem>
          </span>
        </>
      )}
    </>
  )
}

function Confirm({ what, u, back, close }: { what: 'end' | 'clear'; u: GroupUse; back: () => void; close: () => void }) {
  const list = what === 'end' ? u.live : u.ended
  const notes =
    what === 'end'
      ? [u.busy && `${u.busy === 1 ? 'One is' : `${u.busy} are`} working now.`, u.pausable.length && 'Agents can resume their conversation later.', u.terminals && 'What runs in a terminal stops for good.']
      : ['Their chats are kept, under Search history.']
  const run = (): void => {
    for (const s of list) what === 'end' ? hub.kill(s.id) : hub.remove(s.id)
    toast(what === 'end' ? `Ended ${count(list.length)}` : `Removed ${count(list.length, 'ended line')}. Their chats are kept.`)
    close()
  }
  return (
    <div className="p-2" onClick={(e) => e.stopPropagation()}>
      <p className="text-[13px] font-medium text-chalk">{what === 'end' ? `End ${count(list.length)}?` : `Remove ${count(list.length, 'ended line')} from the list?`}</p>
      <p className="mt-1 text-[12px] leading-relaxed text-fog">{notes.filter(Boolean).join(' ')}</p>
      <div className="mt-3 flex justify-end gap-1.5">
        <button role="menuitem" className="btn btn-ghost !h-8" onClick={back}>
          Cancel
        </button>
        <button role="menuitem" autoFocus className={`btn !h-8 ${what === 'end' ? 'btn-danger' : 'btn-primary'}`} onClick={run}>
          {what === 'end' ? 'End' : 'Remove'}
        </button>
      </div>
    </div>
  )
}
