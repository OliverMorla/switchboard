import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ArrowUpCircle, Check, Copy, Cpu, Download, ExternalLink, FolderOpen, Globe, KeyRound, Loader2, Play, Plus, RefreshCw, Server, Share2, Trash2, UserPlus } from 'lucide-react'
import type { ServedModel, SetupAgent, SetupState, SharedTool } from '@shared/protocol'
import { hub } from '@/lib/client'
import { desktop, openOutside } from '@/lib/platform'
import { opensHere } from '@/lib/open'
import { toast, useStore } from '@/lib/store'
import { BrowserModes } from './BrowserModes'
import { AlwaysAsk, BrowserSites } from './BrowserSites'
import { PauseIdleRow } from './SettingsMore'
import { AutoResumeRow, BrowserControlRow, DesktopControlRow, MaxLiveRow, PeerOpenRow } from './SettingRows'
import { Row, Section, Switch, Group } from './ui'
import { FindProjects } from './FindProjects'
import { newer, openChromeSetup, openGuide } from '@/lib/guide'
import { Tip } from './ui/tooltip'

/**
 * Everything a new person needs to get going: the basics (Node, Git, Tailscale), each agent
 * CLI installed and signed in, extra accounts, local models, and the tools every agent shares.
 * Installs run in a visible line, so you see exactly what runs and can answer its prompts.
 */
export function SetupTab() {
  const [st, setSt] = useState<SetupState | null>(null)
  const [busy, setBusy] = useState(false)
  const info = useStore((s) => s.hub)
  const me = useStore((s) => s.me)
  const admin = !!me?.admin

  const scan = useCallback(async () => {
    setBusy(true)
    const r = await hub.setup()
    setBusy(false)
    if (r) setSt(r)
  }, [])
  useEffect(() => void scan(), [scan])

  const run = async (action: 'install' | 'login' | 'basic' | 'update', id: string, where?: 'local' | 'wsl', profileId?: string): Promise<void> => {
    const r = await hub.setupRun(action, id, { where, profileId })
    if (r) useStore.setState({ settings: null })
  }

  // Update every installed agent: one line on this computer, one in WSL, each agent in turn.
  const updatable = (where: 'local' | 'wsl'): string[] => (st ? st.agents.filter((a) => (where === 'local' ? a.local : a.wsl) && canUpdate(a, where, st.platform)).map((a) => a.id) : [])
  const updateAll = async (): Promise<void> => {
    let opened = false
    for (const where of ['local', 'wsl'] as const) {
      const ids = updatable(where)
      if (ids.length) opened = !!(await hub.setupRun('update', 'all', { where, ids })) || opened
    }
    if (opened) useStore.setState({ settings: null })
  }

  const o = info?.options
  const missing = st ? st.agents.filter((a) => !a.local && !a.wsl).length : 0

  return (
    <Section
      title="Setup"
      hint="Install your agents and sign in to each. Installs run in a line, so you can watch and answer them."
    >
      <div className="mb-7 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
        <div className="min-w-[220px] flex-1">
          <div className="text-ui font-medium text-chalk">Setup guide</div>
          <p className="mt-0.5 text-meta leading-relaxed text-fog">The choices most people change, one step each. Skip any, and run it again anytime.</p>
        </div>
        <button className="btn btn-primary" onClick={() => openGuide()}>
          Run setup
        </button>
      </div>

      <div className="mb-5 flex flex-wrap items-center gap-2">
        <button className="btn flex-none whitespace-nowrap" onClick={() => void scan()} disabled={busy}>
          <RefreshCw size={14} className={busy ? 'animate-spin' : ''} /> {busy ? 'Checking…' : 'Check again'}
        </button>
        {st && admin && updatable('local').length + updatable('wsl').length > 0 && (
          <Tip label="Update every installed agent, in a line you can watch">
            <button className="btn flex-none whitespace-nowrap" onClick={() => void updateAll()}>
              <ArrowUpCircle size={14} /> Update all agents
            </button>
          </Tip>
        )}
        {st && <span className="text-meta text-smoke">{missing ? `${st.agents.length - missing} of ${st.agents.length} agents installed` : 'Every agent is installed'}</span>}
      </div>

      {!st ? (
        <div className="flex items-center gap-2 py-10 text-ui text-fog">
          <Loader2 size={15} className="animate-spin" /> Looking for installed tools{info?.platform === 'win32' ? ' (and in WSL)' : ''}…
        </div>
      ) : (
        <div className="space-y-8">
          <Part title="Basics" hint="Agents install through these. Tailscale lets your phone and other computers reach this one.">
            {st.basics.map((b) => (
              <ToolRow key={b.id} name={b.name} local={b.local} wsl={b.wsl} wslAvailable={st.wslAvailable}>
                {(!b.local || (st.wslAvailable && b.wsl === null && b.id !== 'tailscale')) && (
                  <>
                    {!b.local && b.install && <InstallBtn onClick={() => void run('basic', b.id, 'local')} label={st.wslAvailable ? 'Windows' : undefined} />}
                    {st.wslAvailable && b.wsl === null && b.id !== 'tailscale' && <InstallBtn onClick={() => void run('basic', b.id, 'wsl')} label="WSL" />}
                    <Tip label="Website">
                      <button className="icon-btn" aria-label="Website" onClick={() => openOutside(b.url)}>
                        <ExternalLink size={14} />
                      </button>
                    </Tip>
                  </>
                )}
              </ToolRow>
            ))}
          </Part>

          <Part title="Agents" hint="Each signs in with its own account. Switchboard never sees or stores your logins.">
            {st.agents.map((a) => (
              <AgentRow key={a.id} a={a} wslAvailable={st.wslAvailable} platform={st.platform} run={run} onAccount={() => void scan()} />
            ))}
          </Part>

          <Part title="Projects" hint="Find the projects on this computer and pick the ones to open lines in. Or do it later in Settings → Projects.">
            <FindProjects />
          </Part>

          <Part title="Working together" hint="How agents reach each other, like typing @codex in a Claude line.">
      <Group>
              <Row label="Connect agents to each other" hint="Lets Claude, Codex, OpenCode and Gemini lines message, ask and hand off to each other. Your own agent configs aren't changed.">
                <Switch on={!!o?.mcp} disabled={!admin} onChange={(v) => hub.setOptions({ mcp: v })} />
              </Row>
              <Row label="Catch @agent in a line" hint="Start a prompt with “@codex fix the test” and it goes to codex, with this line's recent context.">
                <Switch on={!!o?.catchMentions} disabled={!admin} onChange={(v) => hub.setOptions({ catchMentions: v })} />
              </Row>
              <Row label="Hand over when quota runs out" hint="Move on to the next account or agent without asking. Off: you get a button instead.">
                <Switch on={!!o?.autoContinue} disabled={!admin} onChange={(v) => hub.setOptions({ autoContinue: v })} />
              </Row>
              <Row label="…or when it's close" hint="Also hand over (or offer to) when an agent warns it's at 85–95% of its limit, so work doesn't stop mid-step.">
                <Switch on={!!o?.handoffOnWarn} disabled={!admin} onChange={(v) => hub.setOptions({ handoffOnWarn: v })} />
              </Row>
            </Group>
          </Part>

          <ComputerUse st={st} admin={admin} onChange={() => void scan()} />

          <SharedTools st={st} admin={admin} onChange={() => void scan()} />

          <LocalModels st={st} onChange={() => void scan()} />
          <RemoteModels />

          <Part title="Performance" hint="Lines you're not looking at cost almost nothing: their screens aren't drawn and output is batched. A cap keeps a small PC responsive.">
      <Group>
              <AutoResumeRow />
              <PauseIdleRow />
              <MaxLiveRow />
            </Group>
          </Part>
        </div>
      )}
    </Section>
  )
}

function Part({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="text-title font-semibold tracking-[-0.01em] text-chalk">{title}</h3>
      {hint && <p className="mt-1 mb-4 max-w-[65ch] text-meta text-pretty text-fog">{hint}</p>}
      <div className="space-y-2">{children}</div>
    </div>
  )
}

function Found({ v, where }: { v: string | null | undefined; where?: string }) {
  if (v === undefined) return null
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-tag ${v ? 'bg-success/12 text-success-ink' : 'bg-raise-2 text-smoke'}`}>
      {v ? <Check size={11} /> : null}
      {v ? (where ?? 'Installed') : where ? `${where} · not installed` : 'Not installed'}
      {v ? <span className="font-[family-name:var(--font-term)]">{v}</span> : null}
    </span>
  )
}

/** Signed in or not, from the agent's own status command; nothing when it can't be checked. */
function SignedIn({ v, where }: { v: boolean | null | undefined; where?: string }) {
  if (v === undefined || v === null) return null
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-tag ${v ? 'bg-success/12 text-success-ink' : 'bg-flame/12 text-flame-ink'}`}>
      {v ? <Check size={11} /> : null}
      {v ? 'Signed in' : 'Not signed in'}
      {where ? ` · ${where}` : ''}
    </span>
  )
}

function ToolRow({ name, local, wsl, wslAvailable, children }: { name: string; local: string | null; wsl?: string | null; wslAvailable: boolean; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[11px] px-4 py-2.5 shadow-[inset_0_0_0_1px_var(--color-rail)]">
      <span className="min-w-[110px] text-ui text-chalk">{name}</span>
      <div className="flex flex-1 flex-wrap gap-1.5">
        <Found v={local} where={wslAvailable ? 'Windows' : undefined} />
        {wslAvailable && <Found v={wsl} where="WSL" />}
      </div>
      <div className="flex items-center gap-1.5">{children}</div>
    </div>
  )
}

function InstallBtn({ onClick, label }: { onClick: () => void; label?: string }) {
  return (
    <button className="btn !h-8" onClick={onClick}>
      <Download size={13} /> Install{label ? ` (${label})` : ''}
    </button>
  )
}

/** Whether Switchboard can update this agent here: it has its own updater, or an installer for this system. */
function canUpdate(a: SetupAgent, where: 'local' | 'wsl', platform: string): boolean {
  if (a.update) return true
  if (where === 'wsl') return !!a.install?.linux
  return !!(platform === 'win32' ? a.install?.win : platform === 'darwin' ? (a.install?.mac ?? a.install?.linux) : a.install?.linux)
}

function AgentRow({
  a,
  wslAvailable,
  platform,
  run,
  onAccount
}: {
  a: SetupAgent
  wslAvailable: boolean
  platform: string
  run: (action: 'install' | 'login' | 'update', id: string, where?: 'local' | 'wsl', profileId?: string) => Promise<void>
  onAccount: () => void
}) {
  const installed = !!a.local || !!a.wsl
  const canWin = !!(a.install?.win || a.install?.mac || a.install?.linux)
  const where: 'local' | 'wsl' = a.local ? 'local' : 'wsl'
  const addAccount = async (): Promise<void> => {
    const label = window.prompt(`Name this ${a.name} account (e.g. "work" or "personal")`, 'work')
    if (label === null) return
    const r = await hub.addAccount(a.id, label)
    if (r) {
      toast(r.message ?? 'Account added')
      useStore.setState({ settings: null })
      onAccount()
    }
  }
  return (
    <div className="rounded-[11px] px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
      <div className="flex flex-wrap items-center gap-3">
        <span className="agent-dot h-2 w-2 flex-none rounded-full" style={{ background: a.color }} />
        <div className="min-w-[140px] flex-1">
          <div className="text-ui text-chalk">
            {a.name} <span className="text-meta text-smoke">@{a.id}</span>
          </div>
          {a.strengths?.length ? <div className="text-meta text-smoke">{a.strengths.join(' · ')}</div> : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Found v={a.local} where={wslAvailable ? 'Windows' : undefined} />
          {wslAvailable && <Found v={a.wsl} where="WSL" />}
          {a.local && <SignedIn v={a.signedIn?.local} where={wslAvailable ? 'Windows' : undefined} />}
          {wslAvailable && a.wsl && <SignedIn v={a.signedIn?.wsl} where="WSL" />}
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 pl-5">
        {!a.local && canWin && <InstallBtn onClick={() => void run('install', a.id, 'local')} label={wslAvailable ? 'Windows' : undefined} />}
        {wslAvailable && a.wsl === null && a.install?.linux && <InstallBtn onClick={() => void run('install', a.id, 'wsl')} label="WSL" />}
        {a.local && canUpdate(a, 'local', platform) && (
          <Tip label={`Update ${a.name}${a.update ? ` (${a.update})` : ' (runs its installer again)'}`}>
            <button className="btn !h-8" onClick={() => void run('update', a.id, 'local')}>
              <ArrowUpCircle size={13} /> Update{wslAvailable ? ' (Windows)' : ''}
            </button>
          </Tip>
        )}
        {wslAvailable && a.wsl && canUpdate(a, 'wsl', platform) && (
          <Tip label={`Update ${a.name} in WSL`}>
            <button className="btn !h-8" onClick={() => void run('update', a.id, 'wsl')}>
              <ArrowUpCircle size={13} /> Update (WSL)
            </button>
          </Tip>
        )}
        {installed && (
          <button className="btn !h-8" onClick={() => void run('login', a.id, where)}>
            <KeyRound size={13} /> Sign in
          </button>
        )}
        {installed && a.configEnv && (
          <Tip label="A second account, used when this one runs out of quota">
            <button className="btn btn-ghost !h-8" onClick={() => void addAccount()}>
              <UserPlus size={13} /> Add account
            </button>
          </Tip>
        )}
        {a.install?.url && (
          <Tip label="Docs">
            <button className="icon-btn" aria-label="Docs" onClick={() => openOutside(a.install!.url!)}>
              <ExternalLink size={14} />
            </button>
          </Tip>
        )}
        {a.accounts.map((acc) => (
          <Tip key={acc.profileId} label={acc.signedIn === false ? 'Not signed in yet. Click to sign in.' : acc.signedIn ? 'Signed in. Click to sign in again.' : 'Sign in to this account'}>
            <button
              className="chip"
              onClick={() => void run('login', a.id, where, acc.profileId)}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${acc.signedIn ? 'bg-success' : acc.signedIn === false ? 'bg-flame' : 'bg-smoke'}`} />
              {acc.name}
            </button>
          </Tip>
        ))}
        {installed && !a.mcp && <span className="text-tag text-smoke">Reaches other agents through the sb command</span>}
      </div>
    </div>
  )
}

const CHROME_PRESETS: { id: string; name: string; command: string; args: string[]; hint: string; link: { label: string; url: string } }[] = [
  {
    id: 'chrome',
    name: 'Your Chrome (Playwright extension)',
    command: 'npx',
    args: ['-y', '@playwright/mcp@latest', '--extension'],
    hint: 'Uses the Chrome or Edge you’re signed in to, not a separate browser. Install the Playwright MCP Bridge extension there and approve the first connection.',
    link: { label: 'Get the extension', url: 'https://chromewebstore.google.com/detail/playwright-mcp-bridge/mmlmfjhmonkocbjadbfplnigmagldckm' }
  },
  {
    id: 'chrome-devtools',
    name: 'Your Chrome (DevTools auto-connect)',
    command: 'npx',
    args: ['-y', 'chrome-devtools-mcp@latest', '--autoConnect', '--no-usage-statistics'],
    hint: 'Google’s own, for Chrome 144+. Turn on remote debugging at chrome://inspect/#remote-debugging; Chrome asks before each connection. Good for debugging pages.',
    link: { label: 'How to turn it on', url: 'https://developer.chrome.com/docs/devtools/agents/use-cases/auto-connect' }
  }
]

/** Your real browser and screen, for every agent: a /browser that's already signed in, and computer use. */
function ComputerUse({ st, admin, onChange }: { st: SetupState; admin: boolean; onChange: () => void }) {
  const info = useStore((s) => s.hub)
  const agents = st.agents.filter((a) => a.mcp && (a.local || a.wsl)).map((a) => a.id)
  const add = (p: (typeof CHROME_PRESETS)[number]): void => {
    const tool: SharedTool = { id: p.id, name: p.name, command: p.command, args: p.args, where: 'local', agents, enabled: true }
    hub.saveTools([...st.tools.filter((t) => t.id !== p.id), tool])
    setTimeout(onChange, 300)
  }
  return (
    <Part
      title="Your browser and screen"
      hint="Let agents use your signed-in Chrome, and see and click on your screen. Any agent can, through the same tools."
    >
      {CHROME_PRESETS.map((p) => {
        const on = st.tools.some((t) => t.id === p.id)
        return (
          <div key={p.id} className="flex flex-wrap items-center gap-3 rounded-[11px] px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
            <Globe size={14} className="text-fog" />
            <div className="min-w-[200px] flex-1">
              <div className="text-ui text-chalk">{p.name}</div>
              <div className="text-meta leading-relaxed text-smoke">{p.hint}</div>
            </div>
            <button className="btn btn-ghost !h-8" onClick={() => openOutside(p.link.url)}>
              <ExternalLink size={13} /> {p.link.label}
            </button>
            <button className="btn !h-8" disabled={!admin || on} onClick={() => add(p)}>
              {on ? <Check size={13} /> : <Plus size={13} />} {on ? 'Shared' : 'Share with all agents'}
            </button>
          </div>
        )
      })}
      <Group>
        <DesktopControlRow />
        <PeerOpenRow />
      </Group>
      {info?.browser && <ChromeExtension admin={admin} />}
    </Part>
  )
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Switchboard's own Chrome extension: agents drive the Chrome you're signed in to, each in its own
 * tab group, on sites you allow. Pairing is a code shown here and typed into the extension's popup.
 */
function ChromeExtension({ admin }: { admin: boolean }) {
  const info = useStore((s) => s.hub)
  const b = info?.browser
  const [now, setNow] = useState(Date.now())
  const [copied, setCopied] = useState(false)
  const pairing = b?.pairing && b.pairing.until > now ? b.pairing : undefined
  useEffect(() => {
    if (!b?.pairing) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [b?.pairing])
  if (!b) return null
  const copy = (): void => {
    if (!b.folder) return
    void navigator.clipboard.writeText(b.folder).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    })
  }
  return (
    <div className="flex flex-col gap-4 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
      <BrowserControlRow />
      <p className="flex items-center gap-2 text-ui text-fog" role="status">
        <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${b.connected ? 'bg-success' : 'bg-rail-2'}`} />
        {b.connected
          ? `Connected: ${new Intl.ListFormat(undefined, { type: 'conjunction' }).format(b.browsers.filter((x) => x.connected).map((x) => x.name))}`
          : b.browsers.length
            ? 'Paired, but no Chrome profile is connected now. An agent that asks for one opens it.'
            : 'No browser paired yet.'}
      </p>
      {!b.browsers.length && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="min-w-0 flex-[1_1_16rem] text-ui leading-relaxed text-fog">Three steps in Chrome: open its extensions page, load the folder, then type a code.</span>
          <button className="btn btn-primary !h-8" disabled={!admin} onClick={openChromeSetup}>
            Install the extension
          </button>
        </div>
      )}
      {b.browsers.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label="Paired browsers">
          {b.browsers.map((x) => (
            <li key={x.id} className="flex flex-col gap-3 rounded-[10px] px-3 py-2 shadow-[inset_0_0_0_1px_var(--color-rail)]">
              <div className="flex items-center gap-3">
                <Globe size={14} className="flex-none text-fog" aria-hidden />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-ui text-chalk">
                    {x.name}
                    {x.email ? <span className="text-fog"> · {x.email}</span> : null}
                  </div>
                  <div className="text-meta text-fog">
                    {x.connected ? 'Connected' : 'Not connected'}, paired {new Date(x.at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}
                    {x.dir ? ` · ${x.dir}` : ''}
                    {x.connected && x.ext ? ` · extension ${x.ext}` : ''}
                  </div>
                  {!x.connected && x.reason ? <div className="text-meta text-fog">{x.reason.charAt(0).toUpperCase() + x.reason.slice(1)}.</div> : null}
                  {x.connected && x.ext && b.latest && newer(b.latest, x.ext) ? (
                    <div className="text-meta text-chalk" role="status">
                      {newer(x.ext, '0.6.0')
                        ? `Updating to extension ${b.latest}: it loads by itself once no agent is using this profile.`
                        : `Extension ${b.latest} is ready. In Chrome, open chrome://extensions and press Reload on Switchboard once; from then on it updates by itself.`}
                    </div>
                  ) : null}
                </div>
                <button className="btn btn-ghost !h-8" disabled={!admin} aria-label={`Remove ${x.name}`} onClick={() => hub.browserForget(x.id)}>
                  <Trash2 size={13} /> Remove
                </button>
              </div>
              <BrowserSites browser={x} disabled={!admin} />
              <BrowserModes browser={x} disabled={!admin} />
            </li>
          ))}
        </ul>
      )}
      {b.browsers.length > 0 && b.folder && (
        <div className="flex flex-col gap-1.5">
          <span className="text-ui text-fog">Extension folder{b.latest ? ` (version ${b.latest})` : ''}: Chrome loads Switchboard’s extension from here, and Switchboard’s updates replace it.</span>
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 font-[family-name:var(--font-term)] text-meta break-all text-chalk">{b.folder}</span>
            <button className="btn btn-ghost !h-7 !px-2" onClick={copy}>
              {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Copied' : 'Copy'}
            </button>
            {opensHere() && (
              <button className="btn btn-ghost !h-7 !px-2" onClick={() => void desktop!.chromeExtension('reveal').then((e) => e && toast(e, 'error'))}>
                <FolderOpen size={13} /> Open folder
              </button>
            )}
          </div>
        </div>
      )}
      {b.browsers.length > 0 && <AlwaysAsk info={b} disabled={!admin} />}
      <div aria-live="polite">
        {pairing ? (
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-[10px] bg-raise-2/60 px-4 py-3">
            <span className="font-[family-name:var(--font-term)] text-display leading-none font-medium tracking-[0.18em] text-chalk" aria-label={`Pairing code ${pairing.code.split('').join(' ')}`}>
              {pairing.code}
            </span>
            <span className="min-w-[180px] flex-1 text-ui leading-snug text-fog">Type this code into the Switchboard extension’s popup in Chrome. It works for {clock(pairing.until - now)}.</span>
            <button className="btn !h-8" onClick={() => hub.browserPair('cancel')}>
              Cancel
            </button>
          </div>
        ) : (
          <button className="btn !h-8" disabled={!admin} onClick={() => hub.browserPair('start')}>
            <Plus size={13} /> {b.browsers.length ? 'Pair another browser' : 'Pair a browser'}
          </button>
        )}
      </div>
    </div>
  )
}

function SharedTools({ st, admin, onChange }: { st: SetupState; admin: boolean; onChange: () => void }) {
  const agents = st.agents.filter((a) => a.mcp && (a.local || a.wsl))
  const toggle = (t: SharedTool, id: string): void => {
    const next = st.tools.map((x) => (x.id === t.id ? { ...x, agents: x.agents.includes(id) ? x.agents.filter((a) => a !== id) : [...x.agents, id] } : x))
    hub.saveTools(next)
    setTimeout(onChange, 300)
  }
  return (
    <Part
      title="Shared tools"
      hint="MCP servers every agent can use, like image or video generation. Pick which agents get each one."
    >
      {st.tools.map((t) => (
        <div key={t.id} className="rounded-[11px] px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
          <div className="flex items-center gap-2">
            <Share2 size={13} className="flex-none text-flame" />
            <span className="flex-none text-ui text-chalk">{t.name}</span>
            <span className="min-w-0 truncate font-[family-name:var(--font-term)] text-tag text-fog" title={`${t.command} ${t.args.join(' ')}`}>
              {t.command} {t.args.join(' ')}
              {t.where === 'wsl' ? ' (WSL)' : ''}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5 pl-5">
            {agents.map((a) => (
              <button key={a.id} className="chip" role="switch" aria-checked={t.agents.includes(a.id)} disabled={!admin} onClick={() => toggle(t, a.id)}>
                {a.name}
              </button>
            ))}
            <button
              className="chip"
              disabled={!admin}
              onClick={() => {
                hub.saveTools(st.tools.filter((x) => x.id !== t.id))
                setTimeout(onChange, 300)
              }}
            >
              Remove
            </button>
          </div>
        </div>
      ))}
      {st.suggestions.map((t) => (
        <div key={t.id} className="flex flex-wrap items-center gap-3 rounded-[11px] border border-dashed border-rail-2 px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="text-ui text-chalk">{t.name}</div>
            <div className="truncate font-[family-name:var(--font-term)] text-tag text-smoke">
              Found in Claude Code{t.where === 'wsl' ? ' (WSL)' : ''} · {t.command} {t.args.join(' ')}
            </div>
          </div>
          <button
            className="btn !h-8"
            disabled={!admin}
            onClick={() => {
              // Claude already has it; offer it to the others.
              hub.adoptTool(
                t.id,
                agents.filter((a) => a.id !== 'claude').map((a) => a.id)
              )
              setTimeout(onChange, 300)
            }}
          >
            <Plus size={13} /> Share with other agents
          </button>
        </div>
      ))}
      {!st.tools.length && !st.suggestions.length && (
        <p className="text-ui text-smoke">
          No shared tools yet. Add an MCP server to Claude Code (<code className="font-[family-name:var(--font-term)] text-fog">claude mcp add …</code>), then press Check again to share it with the others.
        </p>
      )}
    </Part>
  )
}

function LocalModels({ st, onChange }: { st: SetupState; onChange: () => void }) {
  const lm = st.local.lmstudio
  const ol = st.local.ollama
  const server = async (action: 'start' | 'stop'): Promise<void> => {
    const r = await hub.localServer(action)
    if (r?.message) toast(r.message)
    onChange()
  }
  return (
    <Part
      title="Local models"
      hint="Open-weight models on your own GPU, through OpenCode: private, no quota, fewer refusals. Pick one with /models in an OpenCode line."
    >
      <div className="flex flex-wrap items-center gap-3 rounded-[11px] px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
        <Cpu size={14} className="text-fog" />
        <div className="min-w-[160px] flex-1">
          <div className="text-ui text-chalk">LM Studio</div>
          <div className="text-meta text-smoke">
            {!lm.installed ? 'Not installed. Easiest way to browse, download and run models.' : lm.running ? `Serving ${lm.models.length} model${lm.models.length === 1 ? '' : 's'} at ${lm.url}` : 'Installed, server off. Models only load while it runs.'}
          </div>
        </div>
        {!lm.installed ? (
          <button className="btn !h-8" onClick={() => openOutside('https://lmstudio.ai/download')}>
            <ExternalLink size={13} /> Get LM Studio
          </button>
        ) : lm.running ? (
          <button className="btn btn-ghost !h-8" onClick={() => void server('stop')}>
            Stop server
          </button>
        ) : (
          <button className="btn !h-8" onClick={() => void server('start')}>
            Start server
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3 rounded-[11px] px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
        <Cpu size={14} className="text-fog" />
        <div className="min-w-[160px] flex-1">
          <div className="text-ui text-chalk">Ollama</div>
          <div className="text-meta text-smoke">
            {!ol.installed ? 'Not installed. Lighter: no window, unloads idle models on its own.' : ol.running ? `Running, ${ol.models.length} model${ol.models.length === 1 ? '' : 's'}` : 'Installed, not running.'}
          </div>
        </div>
        {!ol.installed && (
          <button className="btn !h-8" onClick={() => openOutside('https://ollama.com/download')}>
            <ExternalLink size={13} /> Get Ollama
          </button>
        )}
      </div>
      {(lm.models.length > 0 || ol.models.length > 0) && (
        <div className="flex flex-wrap gap-1.5 pl-1">
          {[...lm.models.map((m) => `lmstudio/${m}`), ...ol.models.map((m) => `ollama/${m}`)].slice(0, 12).map((m) => (
            <span key={m} className="chip font-[family-name:var(--font-term)] !text-tag">
              {m}
            </span>
          ))}
        </div>
      )}
      {st.wslAvailable && (lm.running || ol.running) && (
        <p className="text-meta leading-relaxed text-smoke">OpenCode inside WSL reaches these only with WSL’s mirrored networking on (networkingMode=mirrored in .wslconfig), or by serving on your local network.</p>
      )}
    </Part>
  )
}

// ── Remote models ───────────────────────────────────────────────────────────

type Probe = { url: string; label?: string; models: ServedModel[] }

/**
 * Models served by another machine on your tailnet (LM Studio on a Mac Studio, Ollama on a
 * desktop that's always on). Each becomes an agent line (`@qwen`) running OpenCode on that
 * model, with Switchboard's tools, so other agents can ask it for reviews or hand it work.
 */
function RemoteModels() {
  const profiles = useStore((s) => s.profiles)
  const defaultId = useStore((s) => s.defaultProfileId)
  const me = useStore((s) => s.me)
  const remotes = profiles.filter((p) => p.remote)
  const [url, setUrl] = useState('')
  const [probe, setProbe] = useState<Probe | null>(null)
  const [model, setModel] = useState('')
  const [name, setName] = useState('')
  const [context, setContext] = useState(65536)
  const [busy, setBusy] = useState(false)
  const sessions = useStore((s) => s.sessions)
  const canLoad = useStore((s) => (s.hub?.api ?? 1) >= 19)
  /** What each server has now, by address. */
  const [served, setServed] = useState<Record<string, ServedModel[]>>({})
  const [swap, setSwap] = useState<string | null>(null)
  const [loading, setLoading] = useState<string | null>(null)
  const urls = [...new Set(remotes.map((p) => p.remote!.url))].join(' ')
  const look = async (u: string): Promise<void> => {
    const r = await hub.remoteProbe(u)
    if (r) setServed((was) => ({ ...was, [u]: r.models }))
  }
  useEffect(() => {
    if (me?.admin && canLoad) for (const u of urls.split(' ').filter(Boolean)) void look(u)
  }, [urls, me?.admin, canLoad])
  const load = async (p: (typeof remotes)[number]): Promise<void> => {
    setSwap(null)
    setLoading(p.id)
    const r = await hub.remoteLoad(p.remote!.url, p.remote!.model)
    setLoading(null)
    if (r) toast(r.message ?? 'Loaded')
    void look(p.remote!.url)
  }

  const find = async (): Promise<void> => {
    setBusy(true)
    const r = await hub.remoteProbe(url)
    setBusy(false)
    if (!r) return
    setProbe(r)
    const pick = r.models.find((m) => m.loaded) ?? r.models[0]!
    setModel(pick.id)
    setName(pick.id.split(/[@/:.-]/)[0]!.replace(/\d+$/, '') || 'local')
    if (pick.context) setContext(pick.context)
  }
  const add = async (): Promise<void> => {
    if (!probe) return
    setBusy(true)
    const r = await hub.remoteAdd({ url: probe.url, model, name, context, label: probe.label })
    setBusy(false)
    if (!r) return
    toast(r.message ?? 'Added')
    setProbe(null)
    setUrl('')
  }
  const remove = (id: string): void =>
    hub.saveProfiles(
      profiles.filter((p) => p.id !== id),
      defaultId === id ? (profiles.find((p) => p.id !== id)?.id ?? '') : defaultId
    )

  return (
    <Part
      title="Models on other computers"
      hint="Use a model running on another computer on your tailnet, like LM Studio on a Mac Studio. Add one and the rest of that server’s models show up too, each as an agent others can ask or hand work to. Share the server on your tailnet only (tailscale serve), never on the internet."
    >
      {remotes.map((p) => {
        const all = served[p.remote!.url]
        const now = all?.find((m) => m.id === p.remote!.model)
        const out = (all ?? []).filter((m) => m.loaded && m.id !== p.remote!.model)
        const using = Object.values(sessions).filter((s) => s.state !== 'exited' && !s.paused && remotes.some((x) => x.id === s.profileId && x.remote!.url === p.remote!.url && out.some((m) => m.id === x.remote!.model)))
        return (
        <div key={p.id} className="flex flex-wrap items-center gap-3 rounded-[11px] px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
          <Server size={14} className="text-fog" />
          <div className="min-w-[160px] flex-1">
            <div className="text-ui text-chalk">
              {p.name} <span className="text-fog">@{p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}</span>
            </div>
            <div className="truncate font-[family-name:var(--font-term)] text-meta text-smoke" title={p.remote!.url}>
              {p.remote!.title ?? p.remote!.model} · {p.remote!.label ?? p.remote!.url}
              {p.remote!.context ? ` · ${Math.round(p.remote!.context / 1024)}k context` : ''}
              {loading === p.id ? ' · loading…' : now?.loaded ? ' · loaded' : now?.loaded === false ? ' · not loaded' : all && !now ? ' · not there anymore' : ''}
            </div>
          </div>
          {now?.loaded === false ? (
            <button className="btn !h-8" disabled={!me?.admin || !!loading} onClick={() => (out.length ? setSwap(p.id) : void load(p))}>
              {loading === p.id ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />} {loading === p.id ? 'Loading…' : 'Load'}
            </button>
          ) : (
            <button className="btn !h-8" onClick={() => void hub.create(p.id)}>
              <Play size={13} /> Open
            </button>
          )}
          <Tip label="Remove">
            <button className="icon-btn" aria-label={`Remove ${p.name}`} disabled={!me?.admin} onClick={() => remove(p.id)}>
              <Trash2 size={14} />
            </button>
          </Tip>
          {swap === p.id && (
            <div className="flex w-full flex-wrap items-center gap-2 border-t border-rail pt-3" role="alert">
              <p className="min-w-[200px] flex-1 text-body text-pretty text-fog">
                This unloads {out.map((m) => m.name).join(' and ')} on {p.remote!.label ?? 'that computer'} first, for everything that uses it
                {using.length ? `, ${using.map((s) => `@${s.name}`).join(' and ')} included` : ''}. Loading takes a minute or so.
              </p>
              <button className="btn btn-ghost !h-8" autoFocus onClick={() => setSwap(null)}>
                Cancel
              </button>
              <button className="btn btn-primary !h-8" onClick={() => void load(p)}>
                Unload and load
              </button>
            </div>
          )}
        </div>
        )
      })}
      <div className="space-y-3 rounded-[11px] px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
        <div className="flex flex-wrap gap-2">
          <input
            className="field mono min-w-[220px] flex-1"
            placeholder="http://mac-studio:1234"
            value={url}
            disabled={!me?.admin}
            onChange={(e) => (setUrl(e.target.value), setProbe(null))}
            onKeyDown={(e) => e.key === 'Enter' && url.trim() && void find()}
            aria-label="Model server address"
          />
          <button className="btn !h-9" disabled={!url.trim() || busy || !me?.admin} onClick={() => void find()}>
            {busy && !probe ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />} Find models
          </button>
        </div>
        {probe && (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_140px_130px_auto] sm:items-end">
            <label className="space-y-1 text-meta text-smoke">
              <span>Model on {probe.label ?? 'that server'}</span>
              <select className="field w-full" value={model} onChange={(e) => (setModel(e.target.value), setContext(probe.models.find((m) => m.id === e.target.value)?.context ?? context))}>
                {probe.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name ?? m.id}
                    {m.loaded ? ' (loaded)' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label className="space-y-1 text-meta text-smoke">
              <span>Call sign</span>
              <input className="field w-full" value={name} onChange={(e) => setName(e.target.value)} placeholder="qwen" />
            </label>
            <label className="space-y-1 text-meta text-smoke">
              <span>Context</span>
              <select className="field w-full" value={context} onChange={(e) => setContext(Number(e.target.value))}>
                {[16384, 32768, 65536, 131072, 262144].map((n) => (
                  <option key={n} value={n}>
                    {n / 1024}k tokens
                  </option>
                ))}
              </select>
            </label>
            <button className="btn btn-primary !h-9" disabled={!model || !name.trim() || busy} onClick={() => void add()}>
              <Plus size={13} /> Add @{name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-') || '…'}
            </button>
          </div>
        )}
        {probe && <p className="text-meta leading-relaxed text-smoke">Context should match what the server loads the model with; more than that and long chats get cut off there.</p>}
      </div>
    </Part>
  )
}
