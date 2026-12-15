import { useEffect, useRef, useState } from 'react'
import { ChevronDown, ClipboardCopy, Power, RefreshCw, RotateCw } from 'lucide-react'
import type { WslStatus } from '@shared/protocol'
import { hub } from '@/lib/client'
import { toast } from '@/lib/store'
import { useWsl, type WslAsk } from '@/lib/wsl'
import { Menu, MenuDivider, MenuItem } from './Menu'

/**
 * The WSL menu, in Settings → Projects: whether WSL answers, and restarting or shutting it down
 * from here when its service breaks, instead of typing `wsl --shutdown` in PowerShell.
 */

const ask = (check: boolean, report = false): Promise<WslStatus | null> =>
  hub.ask((rid) => ({ t: 'wslStatus', rid, check, report })) as unknown as Promise<WslStatus | null>

/** Ask WSL how it is. Shown as "Checking…" meanwhile; a broken WSL can take a while to say so. */
export async function checkWsl(): Promise<void> {
  if (useWsl.getState().checking) return
  useWsl.setState({ checking: true })
  const s = await ask(true)
  useWsl.setState({ checking: false, ...(s ? { status: s } : {}) })
}

async function copyDetails(): Promise<void> {
  useWsl.setState({ checking: true })
  const s = await ask(true, true)
  useWsl.setState({ checking: false, ...(s ? { status: s } : {}) })
  if (!s?.report) return
  await navigator.clipboard.writeText(s.report).then(
    () => toast('Copied. Paste it into a bug report.'),
    () => toast('Couldn’t copy to the clipboard.', 'error')
  )
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** One plain sentence about how WSL is. `broken`: the notice around it has said the rest. */
function summary(s: WslStatus | null, checking: boolean, broken: boolean): { text: string; bad: boolean } {
  if (!s || s.state === 'unknown') return { text: checking ? 'Checking…' : 'Not checked yet.', bad: false }
  const lines = s.lines ? ` ${plural(s.lines, 'line runs', 'lines run')} in it.` : ''
  if (broken) return { text: s.lines ? `${plural(s.lines, 'line runs', 'lines run')} in WSL now.` : 'No lines run in WSL now.', bad: false }
  switch (s.state) {
    case 'ok': {
      const d = s.distros.find((x) => x.default) ?? s.distros[0]
      return { text: `Answering${d ? `: ${d.name} is the default` : ''}.${lines}`, bad: false }
    }
    case 'stopped':
      return { text: 'Not running. It starts when a line needs it.', bad: false }
    case 'broken':
      return { text: `Not answering, so new lines can’t start in it. Restart WSL to fix it.${lines}`, bad: true }
    case 'missing':
      return { text: 'WSL isn’t installed on this computer.', bad: false }
  }
}

/** What stopping WSL does to the lines in it, from fresh counts. */
function consequences(s: WslStatus | null, kind: WslAsk): string {
  const after = kind === 'restart' ? ' Then it starts again and projects are scanned again.' : ' It starts again when a line needs it.'
  if (!s) return `Every line running in WSL stops.${after}`
  const other = s.lines - s.resumable
  const lines = !s.lines
    ? 'No Switchboard lines run in it.'
    : [
        `${plural(s.lines, 'line runs', 'lines run')} in it.`,
        s.resumable ? `${plural(s.resumable, 'agent pauses', 'agents pause')} and ${s.resumable === 1 ? 'keeps its' : 'keep their'} conversation; resume ${s.resumable === 1 ? 'it' : 'them'} afterwards.` : '',
        other ? `${plural(other, 'other line ends', 'other lines end')}.` : ''
      ]
        .filter(Boolean)
        .join(' ')
  return `${lines} Anything else running in WSL stops too, Docker included.${after}`
}

function Confirm({ kind }: { kind: WslAsk }) {
  const busy = useWsl((s) => s.busy)
  const [counts, setCounts] = useState<WslStatus | null>(null)
  const box = useRef<HTMLDivElement>(null)
  // Opened from the palette or a notice, maybe below the fold: bring the question into view.
  // Braces: Chrome's scrollIntoView now returns a promise, which React would take for a cleanup.
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' })
  }, [kind, counts])
  // Fresh numbers, without asking WSL itself (that can hang when it's broken).
  useEffect(() => void ask(false).then(setCounts), [kind])
  const verb = kind === 'restart' ? 'Restart' : 'Shut down'

  const go = async (): Promise<void> => {
    useWsl.setState({ busy: kind })
    const r = await hub.ask((rid) => ({ t: 'wslRestart', rid, start: kind === 'restart' }))
    useWsl.setState({ busy: null, asking: null })
    if (r?.message) toast(r.message)
    void checkWsl()
  }

  return (
    <div ref={box} role="alertdialog" aria-label={`${verb} WSL?`} className="mt-3 rounded-[11px] bg-raise px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail-2)]">
      <p className="text-[0.8125rem] font-medium text-chalk">{verb} WSL?</p>
      <p className="mt-1 max-w-[560px] text-[0.78125rem] leading-relaxed text-fog">{consequences(counts, kind)}</p>
      <div className="mt-3 flex justify-end gap-2">
        <button className="btn btn-ghost !h-8" autoFocus disabled={!!busy} onClick={() => useWsl.setState({ asking: null })}>
          Cancel
        </button>
        <button className="btn btn-danger !h-8" disabled={!!busy} onClick={() => void go()}>
          {busy === kind ? (kind === 'restart' ? 'Restarting…' : 'Shutting down…') : verb}
        </button>
      </div>
    </div>
  )
}

/** The WSL row with its menu. `broken`: shown in the "WSL isn't answering" notice, with Restart up front. */
export function WslPanel({ broken = false }: { broken?: boolean }) {
  const { status, checking, busy, asking } = useWsl()
  const [open, setOpen] = useState(false)

  // Look when the panel comes up, unless someone just did.
  useEffect(() => {
    const s = useWsl.getState().status
    if (!s || s.state === 'unknown' || Date.now() - s.checkedAt > 30_000) void checkWsl()
  }, [])

  const say = summary(status, checking, broken)
  const shown = status?.state === 'ok' || status?.state === 'stopped' ? status : null
  const working = !!busy || !!status?.busy

  return (
    <div className={broken ? 'mt-3' : 'mt-8'}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-[min(100%,14rem)] flex-1">
          {!broken && <div className="text-[0.8125rem] font-medium text-chalk">WSL</div>}
          <p role="status" className={`text-[0.78125rem] leading-relaxed ${say.bad ? 'text-flame' : 'text-fog'}`}>
            {busy === 'restart' ? 'Restarting WSL…' : busy === 'shutdown' ? 'Shutting WSL down…' : say.text}
          </p>
        </div>
        {broken && (
          <button className="btn !h-8" disabled={working} onClick={() => useWsl.setState({ asking: 'restart' })}>
            <RotateCw size={14} aria-hidden /> Restart WSL…
          </button>
        )}
        <div className="relative">
          <button className="btn btn-ghost !h-8" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {broken ? 'More' : 'Options'} <ChevronDown size={14} aria-hidden />
          </button>
          <Menu open={open} onClose={() => setOpen(false)}>
            <MenuItem icon={<RefreshCw size={14} />} disabled={checking} onClick={() => void checkWsl()}>
              Check again
            </MenuItem>
            <MenuItem icon={<RotateCw size={14} />} disabled={working} onClick={() => useWsl.setState({ asking: 'restart' })}>
              Restart WSL…
            </MenuItem>
            <MenuItem icon={<Power size={14} />} danger disabled={working} onClick={() => useWsl.setState({ asking: 'shutdown' })}>
              Shut down WSL…
            </MenuItem>
            <MenuDivider />
            <MenuItem icon={<ClipboardCopy size={14} />} disabled={checking} onClick={() => void copyDetails()}>
              Copy details for a bug report
            </MenuItem>
          </Menu>
        </div>
      </div>
      {shown && (shown.distros.length > 0 || shown.version) && (
        <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[0.75rem] text-smoke">
          {shown.distros.map((d) => (
            <li key={d.name}>
              {d.name}
              {d.default ? ' (default)' : ''}: {d.state.toLowerCase()}, WSL {d.version}
            </li>
          ))}
          {shown.version && <li>Version {shown.version}</li>}
        </ul>
      )}
      {asking && <Confirm kind={asking} />}
    </div>
  )
}
