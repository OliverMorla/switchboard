import { useCallback, useEffect, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { MotionGroup } from './ui/motion'
import { Camera, Check, Monitor, MonitorSmartphone, SquareDashed, X } from 'lucide-react'
import type { SnipScreen } from '@shared/protocol'
import { accelLabel, attachText, SNIP_DELAYS, type SnipTarget } from '@shared/snip'
import { hub } from '@/lib/client'
import { desktop, isMac } from '@/lib/platform'
import { toast, useStore } from '@/lib/store'
import { Menu, MenuDivider, MenuHeading, MenuItem } from './Menu'
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip'

type Screens = NonNullable<Awaited<ReturnType<NonNullable<typeof desktop>['snip']['screens']>>>
type Done = Parameters<Parameters<NonNullable<typeof desktop>['snip']['onDone']>[0]>[0]

export const keyLabel = (k: string): string => accelLabel(k, isMac)

/**
 * The camera at the top right: a screenshot of this computer. The menu picks what (an area first,
 * this screen, one monitor or all), how long to wait, and whether Switchboard stays in the picture.
 */
export function ScreenshotButton() {
  const [open, setOpen] = useState(false)
  const [info, setInfo] = useState<Screens | null>(null)
  const close = useCallback(() => setOpen(false), [])
  if (!desktop?.snip) return null
  const toggle = (): void => {
    if (open) return setOpen(false)
    // The screens can change (a monitor plugged in): ask each time the menu opens.
    void desktop!.snip.screens().then((s) => {
      setInfo(s)
      setOpen(true)
    })
  }
  const take = (t: SnipTarget): void => void desktop!.snip.take(t)
  const setDelay = (d: number): void => {
    setInfo((i) => i && { ...i, delay: d })
    void desktop!.snip.prefs({ delay: d })
  }
  const setInclude = (on: boolean): void => {
    setInfo((i) => i && { ...i, include: on })
    void desktop!.snip.prefs({ include: on })
  }
  const key = info?.key && info.key.key !== 'off' && !info.key.error ? keyLabel(info.key.key) : undefined
  // Choices that change a setting keep the menu open; the rest take the screenshot.
  const stay = (e: React.MouseEvent): void => e.stopPropagation()
  return (
    <div className="no-drag relative">
      <Tooltip>
        <TooltipTrigger asChild>
          <button className="icon-btn" aria-label="Screenshot" aria-haspopup="menu" aria-expanded={open} data-on={open} onClick={toggle}>
            <Camera size={16} aria-hidden />
          </button>
        </TooltipTrigger>
        {!open && <TooltipContent side="bottom">Screenshot{key ? ` (${key} selects an area)` : ''}</TooltipContent>}
      </Tooltip>
      <Menu open={open && !!info} onClose={close} className="w-[300px] !max-h-[min(560px,80vh)]">
        {info && (
          <>
            <MenuItem icon={<SquareDashed size={15} />} hint={key} onClick={() => take({ kind: 'area' })}>
              Select an area…
            </MenuItem>
            <MenuItem icon={<Monitor size={15} />} onClick={() => take({ kind: 'here' })}>
              This screen
            </MenuItem>
            {info.screens.length > 1 && (
              <>
                <MenuHeading>Screens, left to right</MenuHeading>
                {info.screens.map((s) => (
                  <MenuItem key={s.id} icon={<ScreenNumber s={s} />} hint={`${s.w}×${s.h}`} onClick={() => take({ kind: 'display', id: s.id })}>
                    {s.label}
                    {s.primary ? <span className="text-smoke"> (main)</span> : null}
                  </MenuItem>
                ))}
                <MenuItem icon={<MonitorSmartphone size={15} />} onClick={() => take({ kind: 'all' })}>
                  All screens
                </MenuItem>
              </>
            )}
            <MenuDivider />
            <div className="flex items-center gap-2 px-2.5 py-1" role="group" aria-label="Delay" onClick={stay}>
              <span className="flex-1 text-ui text-fog">Delay</span>
              <div className="flex rounded-[8px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]">
                {SNIP_DELAYS.map((d) => (
                  <button
                    key={d}
                    role="menuitemradio"
                    aria-checked={info.delay === d}
                    aria-label={d ? `${d}-second delay` : 'No delay'}
                    className={`h-7 min-w-[38px] rounded-[6px] px-2 text-meta tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-flame ${info.delay === d ? 'bg-raise-2 font-medium text-chalk' : 'text-fog hover:text-chalk'}`}
                    onClick={() => setDelay(d)}
                  >
                    {d ? `${d} s` : 'None'}
                  </button>
                ))}
              </div>
            </div>
            <MenuDivider />
            <div onClick={stay}>
              <MenuItem icon={<Tick on={info.include} />} kind="checkbox" checked={info.include} onClick={() => setInclude(!info.include)}>
                Include Switchboard
              </MenuItem>
            </div>
          </>
        )}
      </Menu>
    </div>
  )
}

function ScreenNumber({ s }: { s: SnipScreen & { here: boolean } }) {
  return (
    <span aria-hidden className={`inline-grid size-[15px] place-items-center rounded-[4px] text-tag font-semibold tabular-nums shadow-[inset_0_0_0_1.25px_currentColor] ${s.here ? 'text-flame' : ''}`}>
      {s.n}
    </span>
  )
}

const Tick = ({ on }: { on: boolean }) => <Check size={15} className={on ? 'text-flame' : 'opacity-0'} aria-hidden />

/** The line in front, if it's one a picture can be attached to (on this computer's hub). */
function frontLine() {
  const s = useStore.getState()
  const id = s.panes[s.focused]
  const line = id ? s.sessions[id] : undefined
  return s.hub?.local && line && line.state !== 'exited' ? line : undefined
}

/** Type the picture's path into the line in front, without sending: the agent attaches it with your next message. */
function attach(file: string): void {
  const line = frontLine()
  if (!line) return toast('Open a line first, then attach the screenshot to it.', 'error')
  hub.input(line.id, attachText(file, line))
  toast(`Attached to @${line.name}. Add a message and send.`)
}

/**
 * What a screenshot from this window came to: the picture, and what to do with it next. Announced
 * as a status (an error as an alert). The note from the hotkey, outside Switchboard, is its own
 * small window (snip.html).
 */
export function ScreenshotNote() {
  const [done, setDone] = useState<(Done & { at: number }) | null>(null)
  const [hold, setHold] = useState(false)
  useEffect(() => {
    if (!desktop?.snip) return
    const a = desktop.snip.onDone((d) => setDone({ ...d, at: Date.now() }))
    const b = desktop.snip.onAttach(attach)
    return () => (a(), b())
  }, [])
  useEffect(() => {
    if (!done || hold) return
    const t = setTimeout(() => setDone(null), done.error ? 6000 : 8000)
    return () => clearTimeout(t)
  }, [done, hold])
  const line = done?.path ? frontLine() : undefined
  const name = done?.path?.split(/[\\/]/).pop()
  return (
    <div role={done?.error ? 'alert' : 'status'} className="pointer-events-none fixed right-[calc(var(--panel-w)+20px)] bottom-5 z-[61] flex justify-end">
      <MotionGroup group="overlays">
        <AnimatePresence>
          {done && (
            <m.div
              key={done.at}
              initial={{ opacity: 0, y: 12, scale: 0.97 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 6, transition: { duration: 0.15 } }}
              transition={{ duration: 0.26, ease: [0.23, 1, 0.32, 1] }}
              className="pointer-events-auto flex w-[340px] flex-col gap-3 rounded-[14px] bg-raise p-3 shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)]"
              onPointerEnter={() => setHold(true)}
              onPointerLeave={() => setHold(false)}
              onFocus={() => setHold(true)}
              onBlur={() => setHold(false)}
            >
              {done.thumb && <img src={done.thumb} alt="The screenshot" className="h-[150px] w-full rounded-[9px] bg-raise-2 object-contain" />}
              <div className="flex items-start gap-2">
                <p className={`min-w-0 flex-1 text-ui leading-snug ${done.error ? 'text-danger' : 'font-medium text-chalk'}`}>
                  {done.error ?? 'Screenshot copied'}
                  {done.path && (
                    <span className="block font-normal break-all text-fog">
                      {done.w} × {done.h}, saved as {name}
                    </span>
                  )}
                </p>
                <button className="icon-btn -mt-1 -mr-1 flex-none" aria-label="Close" onClick={() => setDone(null)}>
                  <X size={15} aria-hidden />
                </button>
              </div>
              {done.path && (
                <div className="flex gap-2">
                  {line && (
                    <button
                      className="h-8 min-w-0 flex-1 truncate rounded-[8px] bg-raise-2 px-3 text-ui font-medium text-chalk transition-colors hover:bg-rail-2"
                      onClick={() => {
                        attach(done.path!)
                        setDone(null)
                      }}
                    >
                      Attach to @{line.name}
                    </button>
                  )}
                  <button
                    className="h-8 flex-1 rounded-[8px] bg-raise-2 px-3 text-ui font-medium text-chalk transition-colors hover:bg-rail-2"
                    onClick={() => void desktop!.openPath(done.path!, true)}
                  >
                    Open folder
                  </button>
                </div>
              )}
            </m.div>
          )}
        </AnimatePresence>
      </MotionGroup>
    </div>
  )
}
