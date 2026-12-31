import { useCallback, useEffect, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { ChevronRight, Laptop, Link2, Monitor, MonitorUp, PackagePlus, RefreshCw, Server, Smartphone, SquareTerminal } from 'lucide-react'
import type { ExitState, HomeRoutesState, MachineInfo, SessionInfo, TailnetWarning } from '@shared/protocol'
import { HomeRoutes, RouteHome } from '@/components/RouteHome'
import { TailnetWarnings } from '@/components/TailnetHealth'
import { SendsList } from '@/components/SendTo'
import { openSendTo } from '@/lib/drops'
import { machineHealth } from '@/lib/tailnet'
import { hub } from '@/lib/client'
import { resolveTarget, savedHubs, saveHubs, setActiveHubId, type HubTarget } from '@/lib/hubs'
import { isDesktop, openOutside } from '@/lib/platform'
import { useCanSsh } from '@/lib/ssh'
import { toast, useStore } from '@/lib/store'
import { SendSetup } from '@/components/SendSetup'
import { RestartComputer, UnlockMachine, WakeMachine } from '@/components/Power'
import { Tip } from './ui/tooltip'

const ease = [0.23, 1, 0.32, 1] as const

type Peek = { state: 'loading' } | { state: 'ok'; lines: SessionInfo[] } | { state: 'auth' } | { state: 'down' }

/** The saved hub (from a pairing link) that points at this machine, if any. */
function savedFor(m: MachineInfo): HubTarget | undefined {
  const host = (m.dnsName ?? '').toLowerCase()
  return savedHubs().find((h) => {
    try {
      const u = new URL(h.url.replace(/^ws/, 'http'))
      return u.hostname.toLowerCase() === host || u.hostname.split('.')[0]!.toLowerCase() === m.name.toLowerCase()
    } catch {
      return false
    }
  })
}

/** Ask another hub for its lines over a short side connection, then hang up. */
function peek(t: HubTarget): Promise<Peek> {
  return new Promise((resolve) => {
    let done = false
    const finish = (p: Peek, ws?: WebSocket): void => {
      if (done) return
      done = true
      try {
        ws?.close()
      } catch {
        /* closed */
      }
      resolve(p)
    }
    let ws: WebSocket
    try {
      ws = new WebSocket(`${t.url}?t=${encodeURIComponent(t.token)}`)
    } catch {
      return finish({ state: 'down' })
    }
    const timer = setTimeout(() => finish({ state: 'down' }, ws), 6000)
    ws.onmessage = (e) => {
      try {
        const m = JSON.parse(String(e.data)) as { t: string; sessions?: SessionInfo[] }
        if (m.t === 'welcome') {
          clearTimeout(timer)
          finish({ state: 'ok', lines: m.sessions ?? [] }, ws)
        } else if (/^pair|^error$|^denied/.test(m.t)) {
          clearTimeout(timer)
          finish({ state: 'auth' }, ws)
        }
      } catch {
        /* binary frames */
      }
    }
    ws.onerror = () => (clearTimeout(timer), finish({ state: 'down' }))
    ws.onclose = (e) => (clearTimeout(timer), finish(e.code === 4001 || e.code === 1008 ? { state: 'auth' } : { state: 'down' }))
  })
}

const osIcon = (os: string) => (/ios|android/i.test(os) ? Smartphone : /mac/i.test(os) ? Monitor : /linux/i.test(os) ? Server : Laptop)
const running = (l: SessionInfo): boolean => l.state !== 'exited'

/**
 * Your other computers on the tailnet, and what's running on each. Machines with Switchboard
 * show their lines; click one to switch this window to that machine and open it.
 */
export function Machines() {
  const tailnet = useStore((s) => s.hub?.remote?.tailnet)
  const conn = useStore((s) => s.conn)
  const hidden = useStore((s) => s.windowHidden)
  const [open, setOpen] = useState(() => localStorage.getItem('sb.machines') !== 'closed')
  const [list, setList] = useState<MachineInfo[] | null>(null)
  const [error, setError] = useState<string | undefined>()
  const [warnings, setWarnings] = useState<TailnetWarning[]>([])
  const [exit, setExit] = useState<ExitState | undefined>()
  const [homeRoutes, setHomeRoutes] = useState<HomeRoutesState | undefined>()
  const [peeks, setPeeks] = useState<Record<string, Peek>>({})
  const [expanded, setExpanded] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [sendTo, setSendTo] = useState<MachineInfo | null>(null)
  const admin = useStore((s) => !!s.me?.admin)
  const canSend = useStore((s) => !!s.me?.admin && (s.hub?.api ?? 1) >= 17)
  const [dropOn, setDropOn] = useState<string | null>(null)
  const canSsh = useCanSsh()

  const load = useCallback(async (fresh = false): Promise<void> => {
    // Turning only when you asked: the look every minute would redraw the window for as long as it takes.
    if (fresh) setBusy(true)
    const r = await hub.machines(fresh)
    if (fresh) setBusy(false)
    if (!r) return
    setError(r.error)
    setWarnings(r.warnings ?? [])
    setExit(r.exit)
    setHomeRoutes(r.homeRoutes)
    const others = r.machines.filter((m) => !/ios|android/i.test(m.os) || m.switchboard)
    setList(others)
    for (const m of others) {
      const t = m.switchboard && savedFor(m)
      if (!t) continue
      // What it said last stays until it answers again.
      setPeeks((p) => (p[m.name] ? p : { ...p, [m.name]: { state: 'loading' } }))
      void peek(t).then((p) => setPeeks((x) => ({ ...x, [m.name]: p })))
    }
  }, [])

  useEffect(() => {
    if (!open || conn !== 'open' || hidden) return
    void load()
    const t = setInterval(() => void load(), 60_000)
    return () => clearInterval(t)
  }, [open, load, conn, hidden])

  const toggle = (): void =>
    setOpen((v) => {
      localStorage.setItem('sb.machines', v ? 'closed' : 'open')
      return !v
    })

  /** Switch this window to that machine's hub, optionally opening one of its lines. */
  const go = async (m: MachineInfo, lineId?: string): Promise<void> => {
    const t = savedFor(m)
    if (!t || !isDesktop) {
      // A browser can't hold two hubs: open that machine's own page (pair there once).
      if (m.switchboard) openOutside(`${m.switchboard.url}/${lineId ? `#line=${lineId}` : ''}`)
      return
    }
    if (lineId) history.replaceState(null, '', `${location.pathname}${location.search}#line=${lineId}`)
    setActiveHubId(t.id)
    const target = await resolveTarget()
    if (target) hub.connect(target)
  }

  /**
   * Pair a machine: with no PIN as one of your own devices on Tailscale, else by its PIN. This window
   * then holds it (desktop) or opens it (browser). Returns why it couldn't.
   */
  const pair = async (m: MachineInfo, pin?: string): Promise<string | undefined> => {
    const r = await hub.pairRemote(m.switchboard!.url, pin)
    if (!r) return `No answer from ${m.name}. Try again.`
    if (!r.token) return r.error ?? 'Couldn’t pair. Check the PIN and try again.'
    if (!isDesktop) return void (location.href = `${m.switchboard!.url}/#pair=${r.token}`)
    const u = new URL(m.switchboard!.url)
    const target: HubTarget = { id: `hub-${Date.now().toString(36)}`, name: m.name, url: `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}/ws`, token: r.token }
    saveHubs([...savedHubs().filter((h) => h !== savedFor(m)), target])
    toast(`Paired with ${m.name}.`)
    setExpanded(m.name)
    setPeeks((p) => ({ ...p, [m.name]: { state: 'loading' } }))
    void peek(target).then((p) => setPeeks((x) => ({ ...x, [m.name]: p })))
  }

  /** Why the PIN is asked for, shown above it (that machine said so when asked without one). */
  const [pinNote, setPinNote] = useState<Record<string, string>>({})
  /** Your own machine lets you in with nothing to type; only when it wants its PIN is it asked for. */
  const pairOrAsk = async (m: MachineInfo): Promise<void> => {
    setExpanded(`pairing:${m.name}`)
    const err = await pair(m)
    if (!err) return
    setPinNote((n) => ({ ...n, [m.name]: err }))
    setExpanded(`pin:${m.name}`)
  }

  // Shown only while Tailscale runs here (it's how the other machines are found).
  if (error || (list === null && !tailnet)) return null

  const sendTarget = sendTo && savedFor(sendTo)
  return (
    <div className="mb-3">
      {sendTo?.switchboard && sendTarget && <SendSetup name={sendTo.name} url={sendTo.switchboard.url} token={sendTarget.token} onClose={() => setSendTo(null)} />}
      <div className="flex items-center pr-1">
        <button className="label flex flex-1 items-center gap-1 px-3 pt-2 pb-1.5 text-left hover:text-fog" aria-expanded={open} onClick={toggle}>
          <ChevronRight size={11} className={`transition-transform duration-150 ${open ? 'rotate-90' : ''}`} />
          Machines
        </button>
        {open && (
          <Tip label="Refresh">
            <button className="icon-btn !h-6 !w-6" aria-label="Refresh machines" onClick={() => void load(true)}>
              <RefreshCw size={11} className={busy ? 'animate-spin' : ''} />
            </button>
          </Tip>
        )}
      </div>
      <AnimatePresence initial={false}>
        {open && (
          <m.div className="overflow-hidden" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.18, ease }}>
            {error && <p className="px-3 pb-2 text-meta text-smoke">{error}</p>}
            <TailnetWarnings warnings={warnings} />
            <SendsList compact />
            {exit && admin && <RouteHome exit={exit} onChanged={() => void load(true)} />}
            {homeRoutes && admin && <HomeRoutes state={homeRoutes} onChanged={() => void load(true)} />}
            {list === null && !error && <p className="px-3 pb-2 text-meta text-smoke">Looking on your tailnet…</p>}
            {list?.length === 0 && <p className="px-3 pb-2 text-meta text-smoke">No other computers on your tailnet.</p>}
            {list?.map((mc) => {
              const Icon = osIcon(mc.os)
              const pk = peeks[mc.name]
              const saved = !!savedFor(mc)
              const lines = pk?.state === 'ok' ? pk.lines : []
              const live = lines.filter(running)
              const isOpen = expanded === mc.name
              const receives = canSend && mc.online && !mc.tags?.length && (!!mc.switchboard || !!mc.taildrop)
              const sub = !mc.online
                ? 'Offline'
                : !mc.switchboard
                  ? 'No Switchboard'
                  : !saved
                    ? `Switchboard · ${mc.switchboard.live ?? 0} running · tap to pair`
                    : pk?.state === 'ok'
                      ? live.length
                        ? `${live.length} running`
                        : 'Nothing running'
                      : pk?.state === 'auth'
                        ? 'Pair again'
                        : pk?.state === 'down'
                          ? 'Couldn’t connect'
                          : 'Checking…'
              return (
                <div key={mc.name}>
                  <div
                    className={`flex items-center gap-0.5 rounded-[9px] ${dropOn === mc.name ? 'bg-raise shadow-[inset_0_0_0_1px_var(--color-flame)]' : ''}`}
                    onDragOver={(e) => {
                      if (!receives || !e.dataTransfer.types.includes('Files')) return
                      e.preventDefault()
                      setDropOn(mc.name)
                    }}
                    onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDropOn(null)}
                    onDrop={(e) => {
                      setDropOn(null)
                      if (!receives || !e.dataTransfer.files.length) return
                      e.preventDefault()
                      openSendTo({ files: [...e.dataTransfer.files], to: mc.name })
                    }}
                  >
                  <Tip label={[mc.hostName && mc.hostName.toLowerCase() !== mc.name.toLowerCase() ? `${mc.name} (“${mc.hostName}”)` : '', mc.dnsName, machineHealth(mc)?.title].filter(Boolean).join('\n')}>
                    <button
                      className={`group flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-[9px] px-3 text-left transition-colors hover:bg-raise`}
                      aria-expanded={mc.switchboard ? isOpen || expanded === `pin:${mc.name}` : undefined}
                      onClick={() =>
                        mc.switchboard && saved && pk?.state !== 'auth'
                          ? setExpanded(isOpen ? null : mc.name)
                          : mc.switchboard
                            ? expanded === `pin:${mc.name}`
                              ? setExpanded(null)
                              : expanded !== `pairing:${mc.name}` && void pairOrAsk(mc)
                            : undefined
                      }
                    >
                      <span className="relative flex-none">
                        <Icon size={15} className="text-fog" />
                        <span className={`absolute -right-0.5 -bottom-0.5 h-1.5 w-1.5 rounded-full ${live.length ? 'bg-success' : mc.online ? 'bg-smoke' : 'bg-rail-2'}`} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={`block truncate text-ui ${mc.online ? 'text-chalk' : 'text-fog'}`}>{mc.name}</span>
                        <span className="block truncate text-meta text-smoke">
                          {sub}
                          {machineHealth(mc) && <span className={machineHealth(mc)!.bad ? 'text-flame-ink' : undefined}> · {machineHealth(mc)!.text}</span>}
                        </span>
                      </span>
                      {mc.switchboard && !saved && (expanded === `pairing:${mc.name}` ? <span className="spinner !h-3 !w-3 flex-none" role="status" aria-label={`Pairing with ${mc.name}`} /> : <Link2 size={13} className="flex-none text-smoke group-hover:text-fog" aria-label="Pair" />)}
                      {mc.switchboard && saved && <ChevronRight size={13} className={`flex-none text-smoke transition-transform ${isOpen ? 'rotate-90' : ''}`} />}
                    </button>
                  </Tip>
                  {receives && (
                    <Tip label={`Send files to ${mc.name}${mc.switchboard ? '' : ' with Taildrop'} (or drop them here)`}>
                      <button className="icon-btn flex-none" aria-label={`Send files to ${mc.name}`} onClick={() => openSendTo({ to: mc.name })}>
                        <MonitorUp size={15} />
                      </button>
                    </Tip>
                  )}
                  {canSsh && mc.online && mc.ssh && (
                    <Tip label={`Open a terminal on ${mc.name} (ssh ${mc.ssh.host})`}>
                      <button className="icon-btn flex-none" aria-label={`Open a terminal on ${mc.name}`} onClick={() => void hub.openSsh(mc.ssh!)}>
                        <SquareTerminal size={15} />
                      </button>
                    </Tip>
                  )}
                  </div>
                  <AnimatePresence initial={false}>
                    {expanded === `pin:${mc.name}` && (
                      <m.div className="overflow-hidden pl-6" initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} transition={{ duration: 0.16, ease }}>
                        <PinPrompt name={mc.name} note={pinNote[mc.name]} onPin={(pin) => pair(mc, pin)} />
                      </m.div>
                    )}
                    {isOpen && (
                      <m.div className="overflow-hidden pl-6" initial={{ height: 0 }} animate={{ height: 'auto' }} exit={{ height: 0 }} transition={{ duration: 0.16, ease }}>
                        {lines.length === 0 && <p className="px-3 py-1.5 text-meta text-smoke">No lines there yet.</p>}
                        {lines
                          .slice()
                          .sort((a, b) => Number(running(b)) - Number(running(a)))
                          .slice(0, 12)
                          .map((l) => (
                            <Tip key={l.id} label={`Open @${l.name} on ${mc.name}`}>
                              <button className="flex h-8 w-full items-center gap-2 rounded-[8px] px-3 text-left hover:bg-raise" onClick={() => void go(mc, l.id)}>
                                <span className="h-1.5 w-1.5 flex-none rounded-full" style={{ background: running(l) ? l.color : 'var(--color-rail-2)' }} />
                                <span className="min-w-0 flex-1 truncate text-ui text-fog">{l.title || l.kind}</span>
                                <span className="flex-none text-tag text-smoke">@{l.name}</span>
                              </button>
                            </Tip>
                          ))}
                        <button className="flex h-8 w-full items-center px-3 text-meta text-smoke hover:text-chalk" onClick={() => void go(mc)}>
                          Switch to {mc.name} →
                        </button>
                        {admin && pk?.state === 'ok' && (
                          <button className="flex h-8 w-full items-center gap-2 px-3 text-meta text-smoke hover:text-chalk" onClick={() => setSendTo(mc)}>
                            <PackagePlus size={13} aria-hidden /> Send my setup…
                          </button>
                        )}
                        {admin && pk?.state === 'ok' && mc.switchboard && savedFor(mc) && (
                          <RestartComputer name={mc.name} live={live.length} remote={{ url: mc.switchboard.url, token: savedFor(mc)!.token }} compact fileVault={mc.fileVault} />
                        )}
                      </m.div>
                    )}
                  </AnimatePresence>
                  {admin && !mc.online && (mc.wake || mc.unlock) && (
                    <div className="pl-6">
                      <WakeMachine m={mc} />
                      <UnlockMachine m={mc} />
                    </div>
                  )}
                </div>
              )
            })}
          </m.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** The other machine's PIN (Settings → Devices there). */
function PinPrompt({ name, note, onPin }: { name: string; note?: string; onPin: (pin: string) => Promise<string | undefined> }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const id = `pin-${name}`
  return (
    <form
      className="flex flex-col gap-1.5 px-3 pt-1 pb-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (pin.length < 6 || busy) return
        setBusy(true)
        void onPin(pin).then((err) => {
          setBusy(false)
          setPin('')
          setError(err ?? '')
        })
      }}
    >
      {note && <p className="text-meta text-fog">{note}</p>}
      <label htmlFor={id} className="text-meta text-smoke">
        {name}’s PIN
      </label>
      <div className="flex gap-1.5">
        <input
          id={id}
          className="field mono min-w-0 flex-1 !h-8 tracking-[0.25em]"
          type="password"
          inputMode="numeric"
          autoComplete="off"
          maxLength={12}
          autoFocus
          value={pin}
          aria-invalid={!!error}
          aria-describedby={`${id}-err`}
          onChange={(e) => (setPin(e.target.value.replace(/\D/g, '')), setError(''))}
        />
        <button type="submit" className="btn !h-8" disabled={pin.length < 6 || busy}>
          {busy ? '…' : 'Pair'}
        </button>
      </div>
      <p id={`${id}-err`} role="alert" className="text-meta text-danger empty:hidden">
        {error}
      </p>
    </form>
  )
}
