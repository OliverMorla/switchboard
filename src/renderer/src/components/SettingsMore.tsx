import { useEffect, useState } from 'react'
import { Check, Download, FileCog, Lock, Plus, RefreshCw, RotateCcw, Trash2, Undo2 } from 'lucide-react'
import { PERSON_SWATCHES } from '@shared/kinds'
import { accelLabel, SNIP_KEYS } from '@shared/snip'
import type { PersonInfo } from '@shared/protocol'
import type { UpdateView } from '../../../preload/index'
import { hub } from '@/lib/client'
import { mayLeave } from '@/lib/editor'
import { ago, desktop, isMac, isTouch } from '@/lib/platform'
import { isIphoneApp } from '@/lib/push'
import { screenFit, screenNote } from '@/lib/viewport'
import { setVoiceKey, toast, useStore, type VoiceKey } from '@/lib/store'
import { Avatar } from './People'
import { Field, Row, Section, Switch, Group } from './ui'
import { RestartComputer } from './Power'
import { mouseChoices } from './StreamPanel'
import { setMouseMode, useMouseMode } from '@/lib/mouseMode'
import { MyPasskeys } from './Passkeys'
import { StartAtLoginRow } from './SettingRows'

// ── Profiles ────────────────────────────────────────────────────────────────

export function PeopleTab() {
  const people = useStore((s) => s.people)
  const me = useStore((s) => s.me)
  const local = useStore((s) => !!s.hub?.local)
  const [adding, setAdding] = useState(false)
  if (!me) return null
  const manage = me.admin && local
  const admin = people.find((p) => p.admin)

  return (
    <Section
      title="Profiles"
      hint="Each person on this computer gets their own lines, projects, history and agent sign-ins. Nobody sees anyone else’s."
    >
      <div className="space-y-2">
        {people.map((p) => (
          <PersonRow key={p.id} p={p} me={me} manage={manage} />
        ))}
      </div>
      {manage &&
        (adding ? (
          <NewPerson done={() => setAdding(false)} />
        ) : (
          <button className="btn btn-ghost mt-3 !h-8" onClick={() => setAdding(true)}>
            <Plus size={14} /> Add a profile
          </button>
        ))}
      <p className="mt-5 max-w-[65ch] text-body text-pretty text-smoke">
        Each person signs in with their own Claude and ChatGPT accounts inside their lines. Personal plans are for one person, so profiles never share a sign-in.
        {!manage && admin && ` ${admin.name} manages profiles on this computer.`}
      </p>

      <MyProfile me={me} />
    </Section>
  )
}

function PersonRow({ p, me, manage }: { p: PersonInfo; me: PersonInfo; manage: boolean }) {
  const [edit, setEdit] = useState(false)
  const [name, setName] = useState(p.name)
  const [confirm, setConfirm] = useState(false)
  const canEdit = p.id === me.id || manage
  return (
    <div className="rounded-[11px] bg-raise/60 px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
      <div className="flex items-center gap-3">
        <Avatar p={p} size={30} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-body text-chalk">
            {p.name}
            {p.id === me.id && <span className="tag">You</span>}
            {p.hasPin && <Lock size={11} className="text-smoke" aria-label="Has a PIN" />}
          </div>
          <div className="text-meta text-smoke">{p.admin ? 'Manages this computer' : 'Member'}</div>
        </div>
        {canEdit && (
          <button className="btn btn-ghost !h-8" onClick={() => setEdit((v) => !v)} aria-expanded={edit}>
            {edit ? 'Done' : 'Edit'}
          </button>
        )}
        {manage && !p.admin && (
          <button className="icon-btn" aria-label={`Remove ${p.name}`} onClick={() => setConfirm(true)}>
            <Trash2 size={14} />
          </button>
        )}
      </div>
      {edit && (
        <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <Field label="Name">
            <input className="field" value={name} maxLength={32} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== p.name && hub.savePerson({ id: p.id, name, color: p.color })} />
          </Field>
          <div>
            <span className="mb-1.5 block text-ui font-medium text-fog">Colour</span>
            <div className="flex gap-1.5">
              {PERSON_SWATCHES.map((c) => (
                <button
                  key={c}
                  aria-label={`Colour ${c}`}
                  aria-pressed={p.color === c}
                  onClick={() => hub.savePerson({ id: p.id, name: name.trim() || p.name, color: c })}
                  className={`grid h-8 w-8 place-items-center rounded-full ${p.color === c ? 'shadow-[inset_0_0_0_1.5px_var(--color-chalk)]' : ''}`}
                >
                  <span className="h-4 w-4 rounded-full" style={{ background: c }} />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
      {confirm && (
        <div className="mt-3 flex items-center gap-3 rounded-[9px] bg-danger-soft px-3 py-2.5 text-ui text-danger shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-danger)_30%,transparent)]">
          <span className="flex-1">Remove {p.name}? Their lines end and their history is deleted.</span>
          <button className="btn btn-ghost !h-7" onClick={() => setConfirm(false)}>
            Cancel
          </button>
          <button className="btn !h-7 btn-danger" onClick={() => hub.removePerson(p.id)}>
            Remove
          </button>
        </div>
      )}
    </div>
  )
}

function NewPerson({ done }: { done: () => void }) {
  const [name, setName] = useState('')
  const [color, setColor] = useState(PERSON_SWATCHES[1]!)
  const add = (): void => {
    if (!name.trim()) return
    hub.savePerson({ name: name.trim(), color })
    toast(`Added ${name.trim()}`)
    done()
  }
  return (
    <div className="mt-3 flex flex-wrap items-end gap-3 rounded-[11px] bg-screen p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
      <Avatar p={{ name: name || '?', color }} size={34} />
      <div className="min-w-[180px] flex-1">
        <Field label="Name">
          <input className="field" autoFocus value={name} maxLength={32} placeholder="Sam" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        </Field>
      </div>
      <div className="flex gap-1">
        {PERSON_SWATCHES.map((c) => (
          <button key={c} aria-label={`Colour ${c}`} aria-pressed={color === c} onClick={() => setColor(c)} className={`grid h-8 w-8 place-items-center rounded-full ${color === c ? 'shadow-[inset_0_0_0_1.5px_var(--color-chalk)]' : ''}`}>
            <span className="h-4 w-4 rounded-full" style={{ background: c }} />
          </button>
        ))}
      </div>
      <button className="btn btn-ghost" onClick={done}>
        Cancel
      </button>
      <button className="btn btn-primary" disabled={!name.trim()} onClick={add}>
        Add profile
      </button>
    </div>
  )
}

function MyProfile({ me }: { me: PersonInfo }) {
  const [pin, setPin] = useState('')
  const [current, setCurrent] = useState('')
  const keys = me.passkeys
  // The current PIN every time there is one: Face ID or a remembered sign-in mustn't be enough to take it over.
  const known = !me.hasPin || /^\d{4,8}$/.test(current)
  const ok = /^\d{4,8}$/.test(pin) && known
  const hint = !me.hasPin
    ? 'Add 4 to 8 digits so others can’t open your profile.'
    : keys
      ? `Changing it asks for the current one, and removes ${keys === 1 ? 'the passkey on your device: add it' : `the passkeys on all ${keys} devices: add them`} again after. To remove the PIN, remove the passkeys first.`
      : 'Asked for when you pick your profile. Changing or removing it asks for the current one.'
  return (
    <Group className="mt-8">
      <Row label="PIN" hint={hint}>
        <div className="flex flex-wrap items-center gap-2">
          {me.hasPin && (
            <input
              className="field mono !w-[120px]"
              inputMode="numeric"
              autoComplete="current-password"
              type="password"
              aria-label="Current PIN"
              placeholder="Current"
              value={current}
              onChange={(e) => setCurrent(e.target.value.replace(/\D/g, '').slice(0, 8))}
            />
          )}
          <input
            className="field mono !w-[120px]"
            inputMode="numeric"
            autoComplete="new-password"
            type="password"
            aria-label={me.hasPin ? 'New PIN' : 'PIN'}
            placeholder={me.hasPin ? 'New PIN' : '4–8 digits'}
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
          />
          <button className="btn" disabled={!ok} onClick={() => (hub.setPin(pin, me.hasPin ? current : undefined), setPin(''), setCurrent(''))}>
            {me.hasPin ? 'Change' : 'Set PIN'}
          </button>
          {me.hasPin && !keys && (
            <button className="btn btn-ghost" disabled={!/^\d{4,8}$/.test(current)} title="Type your current PIN first" onClick={() => (hub.setPin(null, current), setCurrent(''))}>
              Remove
            </button>
          )}
        </div>
      </Row>
      <MyPasskeys me={me} />
      <Row label="Share my history" hint="Profiles that also share can search your lines’ output, and you theirs.">
        <Switch label="Share my history" on={me.shareHistory} onChange={(v) => hub.savePerson({ id: me.id, name: me.name, color: me.color, shareHistory: v })} />
      </Row>
    </Group>
  )
}

// ── Agents ──────────────────────────────────────────────────────────────────

export function AgentsTab() {
  const agents = useStore((s) => s.agents)
  const info = useStore((s) => s.hub)
  const me = useStore((s) => s.me)
  const local = !!info?.local
  return (
    <Section
      title="Agents"
      hint="The agents Switchboard knows. Add one with a single entry in agents.yaml."
    >
      <div className="overflow-hidden rounded-[11px] shadow-[inset_0_0_0_1px_var(--color-rail)]">
        {agents.map((a, i) => (
          <div key={a.id} className={`grid grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-3 px-4 py-2.5 ${i ? 'border-t border-rail/70' : ''}`}>
            <span className="agent-dot h-2 w-2 rounded-full" style={{ background: a.color }} />
            <div className="min-w-0">
              <div className="flex min-w-0 items-baseline gap-2 text-ui text-chalk">
                <span className="flex-none font-medium">{a.name}</span>
                <span className="min-w-0 truncate font-[family-name:var(--font-term)] text-meta text-fog" title={a.command}>
                  {a.command}
                </span>
              </div>
              <div className="truncate text-meta text-fog">
                {[a.resume && 'Resumes chats', a.limits && 'Spots usage limits', a.configEnv && `Own sign-in per profile (${a.configEnv})`].filter(Boolean).join(' · ') || 'Starts fresh each time'}
              </div>
            </div>
            <span className="text-meta text-fog">@{a.id}</span>
          </div>
        ))}
      </div>
      {!!info?.catalogErrors.length && (
        <div className="mt-3 rounded-[11px] bg-danger-soft px-4 py-3 text-ui text-danger shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-danger)_30%,transparent)]">
          {info.catalogErrors.map((e) => (
            <div key={e}>{e}</div>
          ))}
        </div>
      )}
      {local && (
        <div className="mt-3 flex flex-wrap gap-2">
          {desktop && (
            <button className="btn" onClick={() => void desktop!.openAgents()}>
              <FileCog size={14} /> Open agents.yaml
            </button>
          )}
          <button className="btn btn-ghost" onClick={() => hub.rescan()}>
            <RefreshCw size={14} /> Reload agents
          </button>
        </div>
      )}

      <Group className="mt-8">
        <Row
          label="Skills and the sb command"
          hint="Skills for Claude Code and Codex: “/continue @codex” hands work over, “/browser …” works in your Chrome or on your screen, “/switchboard” lets an agent run other lines, and “/split …” runs a task in parallel lines. Also installs sb in ~/.local/bin (Windows and WSL) for agents outside Switchboard."
        >
          <button className="btn" disabled={!local} onClick={() => hub.installSkills()} title={local ? undefined : 'Install it on the hub computer'}>
            <Download size={14} /> Install
          </button>
        </Row>
        <Row label="Set up agents" hint="Install, sign in, and share tools between them.">
          <button className="btn" disabled={!local} onClick={() => useStore.setState({ settings: 'setup' })}>
            Open Setup
          </button>
        </Row>
      </Group>
      <p className="mt-4 text-body text-pretty text-smoke">
        From a line, agents can also run <code className="font-[family-name:var(--font-term)] text-fog">sb send codex …</code>, <code className="font-[family-name:var(--font-term)] text-fog">sb status …</code> and{' '}
        <code className="font-[family-name:var(--font-term)] text-fog">sb shot</code>. Run <code className="font-[family-name:var(--font-term)] text-fog">sb help</code> in a line for the list.
      </p>
    </Section>
  )
}

// ── About ───────────────────────────────────────────────────────────────────

export function AboutTab() {
  const info = useStore((s) => s.hub)
  const me = useStore((s) => s.me)
  const [u, setU] = useState<UpdateView | null>(null)

  useEffect(() => {
    if (!desktop) return
    void desktop.updates.state().then(setU)
    return desktop.updates.onChange(setU)
  }, [])

  return (
    <Section title="About" hint="Nothing leaves this computer unless you turn on remote access or update checks. No telemetry, no account.">
      <Group>
        <Row label="Version" hint={info ? `Hub on ${info.hostname} runs ${info.version}` : undefined}>
          <span className="font-[family-name:var(--font-term)] text-ui text-fog">{u?.current ?? info?.version}</span>
        </Row>
        {desktop && u && (
          <>
            <Row label="Check for updates" hint="Looks for a new release on GitHub when the app starts.">
              <Switch on={u.auto} disabled={!u.supported} onChange={(v) => void desktop!.updates.setAuto(v).then(() => desktop!.updates.state().then(setU))} />
            </Row>
            <UpdateStatus u={u} />
          </>
        )}
        {!desktop && isTouch && <ScreenRow />}
        <StartAtLoginRow />
      </Group>

      {me?.admin && (info?.api ?? 1) >= 7 && <LogsRow />}

      {info?.canRestart && me?.admin && (
        <div className="mt-6 rounded-[12px] px-1">
          <div className="flex items-center gap-4">
            <div className="flex-1">
              <div className="text-ui text-chalk">Restart {info.hostname}</div>
              <div className="text-meta text-smoke">Restarts the computer the hub runs on, from wherever you are. Logged in Activity.</div>
            </div>
          </div>
          <div className="mt-2">
            <RestartComputer name={info.hostname} live={info.live} fileVault={info.fileVault} />
          </div>
        </div>
      )}

      {desktop && info?.local && me?.admin && (
        <div className="mt-6 flex items-center gap-4 rounded-[12px] px-1">
          <div className="flex-1">
            <div className="text-ui text-chalk">Stop the hub</div>
            <div className="text-meta text-smoke">Ends every line on this computer. Agents that support it can resume later.</div>
          </div>
          <button className="btn btn-danger" onClick={() => void desktop!.stopHub()}>
            Stop hub
          </button>
        </div>
      )}
    </Section>
  )
}

/** How much of this phone's screen the app gets: an iPhone has started Home Screen apps short before. */
function ScreenRow() {
  const [, redraw] = useState(0)
  useEffect(() => {
    const again = (): void => redraw((n) => n + 1)
    window.addEventListener('resize', again)
    return () => window.removeEventListener('resize', again)
  }, [])
  const f = screenFit(screen, { w: window.innerWidth, h: window.innerHeight })
  return (
    <Row label="Screen" hint={screenNote(f, isIphoneApp)}>
      <span className="font-[family-name:var(--font-term)] text-ui text-fog tabular-nums">
        {f.app.w} × {f.app.h} of {f.screen.w} × {f.screen.h}
      </span>
    </Row>
  )
}

/** Switchboard's own logs, for finding out what went wrong. They never leave the computer by themselves. */
function LogsRow() {
  const info = useStore((s) => s.hub)
  const [copied, setCopied] = useState(false)
  const copy = async (): Promise<void> => {
    const lines = await hub.logs(400)
    if (!lines) return
    await navigator.clipboard.writeText([`Switchboard ${info?.version} on ${info?.platform}`, ...lines].join('\n')).then(
      () => (setCopied(true), setTimeout(() => setCopied(false), 2000)),
      () => toast('Couldn’t copy the logs. Try again.', 'error')
    )
  }
  return (
    <div className="mt-6 px-1">
      <Row label="Logs" hint="Errors, crashes, freezes and memory use. They stay on this computer and leave out what you and your agents write.">
        <button className="btn" onClick={() => void copy()}>
          <span aria-live="polite">{copied ? 'Copied' : 'Copy'}</span>
        </button>
        {desktop && info?.local && (
          <button className="btn" onClick={() => void desktop!.openLogs().then((e) => e && toast(e, 'error'))}>
            Open folder
          </button>
        )}
      </Row>
    </div>
  )
}

function UpdateStatus({ u }: { u: UpdateView }) {
  if (!u.supported) return <p className="text-ui text-smoke">Updates work in the installed app.</p>
  const text =
    u.status === 'checking'
      ? 'Checking…'
      : u.status === 'downloading'
        ? `Downloading ${u.version}${u.progress ? ` · ${u.progress}%` : ''}`
        : u.status === 'ready'
          ? `${u.version} is ready${u.rollback ? ' (an earlier version)' : ''}`
          : u.status === 'none'
            ? 'You’re up to date'
            : u.status === 'error'
              ? u.error
              : ''
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`flex-1 text-ui ${u.status === 'error' ? 'text-danger' : 'text-fog'}`}>{text}</span>
        {u.status === 'ready' ? (
          <button className="btn btn-primary" onClick={() => mayLeave() && void desktop!.updates.install()}>
            <RotateCcw size={14} /> Restart to {u.rollback ? 'go back' : 'update'}
          </button>
        ) : (
          <button className="btn" disabled={u.status === 'checking' || u.status === 'downloading'} onClick={() => void desktop!.updates.check()}>
            <RefreshCw size={14} className={u.status === 'checking' ? 'animate-spin' : ''} /> Check now
          </button>
        )}
        <button className="btn btn-ghost" disabled={u.status === 'checking' || u.status === 'downloading'} onClick={() => void desktop!.updates.rollback()}>
          <Undo2 size={14} /> Previous version
        </button>
      </div>
      {u.notes && (
        <details className="rounded-[9px] bg-screen px-3 py-2 text-ui text-fog shadow-[inset_0_0_0_1px_var(--color-rail)]">
          <summary className="cursor-default text-chalk">What’s new in {u.version}</summary>
          <p className="mt-2 whitespace-pre-wrap leading-relaxed">{u.notes}</p>
        </details>
      )}
      <p className="text-meta text-smoke">Lines keep running while the app updates; the hub restarts once they’ve all ended.</p>
    </div>
  )
}

// ── Devices: the mouse on another computer's screen ─────────────────────────

/** How the mouse works when this device sees another computer's screen (also in the screen's own toolbar). */
export function RemoteMouse() {
  const mode = useMouseMode((s) => s.mode)
  const choices = mouseChoices('the other computer')
  return (
    <div className="mt-7">
      <h3 className="text-title font-semibold tracking-[-0.01em] text-chalk">Seeing another computer</h3>
      <p className="mt-1 mb-4 max-w-[65ch] text-meta text-pretty text-fog">With a mouse or trackpad. Gaming mode turns on Captured.</p>
      <Row label="Mouse" hint={choices.find((c) => c.v === mode)?.sub}>
        <div className="flex h-8 rounded-[9px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="radiogroup" aria-label="Mouse on another computer’s screen">
          {choices.map((c) => (
            <button
              key={c.v}
              role="radio"
              aria-checked={mode === c.v}
              className={`min-w-6 rounded-[7px] px-2.5 text-meta whitespace-nowrap transition-colors ${mode === c.v ? 'bg-raise-2 text-chalk' : 'text-fog hover:text-chalk'}`}
              onClick={() => setMouseMode(c.v)}
            >
              {c.label}
            </button>
          ))}
        </div>
      </Row>
    </div>
  )
}

// ── Devices: screen sharing ─────────────────────────────────────────────────

export function ScreenDevices() {
  const [list, setList] = useState<{ id: string; name: string; at: number }[]>([])
  useEffect(() => void desktop?.screenDevices().then(setList), [])
  return (
    <div className="mt-7">
      <h3 className="text-title font-semibold tracking-[-0.01em] text-chalk">Screen sharing</h3>
      <p className="mt-1 mb-4 max-w-[65ch] text-meta text-pretty text-fog">
        Your phone can see and control this screen from its menu. A new device asks here first, and a bar shows at the top while it watches.
      </p>
      {list.length === 0 ? (
        <p className="text-ui text-smoke">No devices are always allowed.</p>
      ) : (
        <Group dense>
          {list.map((d) => (
            <div key={d.id} className="flex items-center gap-3">
              <Check size={14} className="flex-none text-success" />
              <span className="min-w-0 flex-1 truncate text-ui text-chalk" title={d.name}>
                {d.name}
              </span>
              <span className="text-meta text-smoke">allowed {ago(d.at)} ago</span>
              <button className="btn btn-ghost !h-7" onClick={() => void desktop!.screenDevices(d.id).then(setList)}>
                Forget
              </button>
            </div>
          ))}
        </Group>
      )}
    </div>
  )
}

// ── Devices: connected now ──────────────────────────────────────────────────

/** Devices using this hub over the tailnet right now, with the Tailscale user behind each. */
export function ConnectedNow({ devices }: { devices: { device: string; who?: string; since: number }[] }) {
  return (
    <div className="mt-7">
      <h3 className="mb-3 text-title font-semibold tracking-[-0.01em] text-chalk">Connected now</h3>
      <Group dense>
        {devices.map((d, i) => (
          <div key={i} className="flex items-center gap-3">
            <span className="h-1.5 w-1.5 flex-none rounded-full bg-success" />
            <span className="min-w-0 flex-1 truncate text-ui text-chalk">
              {d.device}
              {d.who && <span className="text-fog"> · {d.who}</span>}
            </span>
            <span className="text-meta text-smoke">for {ago(d.since)}</span>
          </div>
        ))}
      </Group>
    </div>
  )
}

// ── Terminal: voice ─────────────────────────────────────────────────────────

const VOICE: { id: VoiceKey; label: string }[] = [
  { id: 'AltRight', label: 'Right Alt' },
  { id: 'ControlRight', label: 'Right Ctrl' },
  { id: 'off', label: 'Off' }
]

export function VoiceRow() {
  const key = useStore((s) => s.voiceKey)
  return (
    <Row label="Hold to dictate" hint="Hold the key, talk, let go: the words go into the line you’re in.">
      <div className="flex h-8 rounded-[9px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="radiogroup" aria-label="Dictation key">
        {VOICE.map((v) => (
          <button
            key={v.id}
            role="radio"
            aria-checked={key === v.id}
            className={`rounded-[7px] px-2.5 text-meta transition-colors ${key === v.id ? 'bg-raise-2 text-chalk' : 'text-fog hover:text-chalk'}`}
            onClick={() => setVoiceKey(v.id)}
          >
            {v.label}
          </button>
        ))}
      </div>
    </Row>
  )
}

/** How each pickable summon key reads on this platform. */
const SUMMON: { id: string; label: string }[] = [
  { id: 'Control+Alt+Space', label: isMac ? '⌃⌥ Space' : 'Ctrl+Alt+Space' },
  { id: 'Control+Shift+Space', label: isMac ? '⌃⇧ Space' : 'Ctrl+Shift+Space' },
  { id: 'Alt+`', label: isMac ? '⌥ `' : 'Alt+`' },
  { id: 'off', label: 'Off' }
]

const DICTATE: { id: string; label: string }[] = [
  { id: 'Control+Alt+Shift+Space', label: 'Ctrl+Alt+Shift+Space' },
  { id: 'Scrolllock', label: 'Scroll Lock' },
  { id: 'F9', label: 'F9' },
  { id: 'off', label: 'Off' }
]

/** A key that works in every app, held by the desktop app. Nothing shows where there's none to hold. */
function SystemKeyRow({ label, hint, name, options, ask }: { label: string; hint: string; name: string; options: { id: string; label: string }[]; ask?: (key?: string) => Promise<{ key: string; error?: string } | null> }) {
  const [state, setState] = useState<{ key: string; error?: string } | null>(null)
  useEffect(() => void ask?.().then(setState), [ask])
  if (!ask || !state) return null
  return (
    <Row label={label} hint={state.error ?? hint} hintTone={state.error ? 'danger' : undefined}>
      <div className="flex h-8 rounded-[9px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="radiogroup" aria-label={name}>
        {options.map((k) => (
          <button
            key={k.id}
            role="radio"
            aria-checked={state.key === k.id}
            className={`rounded-[7px] px-2.5 text-meta whitespace-nowrap transition-colors ${state.key === k.id ? 'bg-raise-2 text-chalk' : 'text-fog hover:text-chalk'}`}
            onClick={() => void ask(k.id).then(setState)}
          >
            {k.label}
          </button>
        ))}
      </div>
    </Row>
  )
}

/** The system-wide key that brings Switchboard forward from any app (desktop app only). */
export const SummonRow = () => <SystemKeyRow label="Bring Switchboard forward" hint="Works from any app. Press it again to go back to where you were." name="Key that brings Switchboard forward" options={SUMMON} ask={desktop?.summonKey} />

/** Voice typing in whatever app you're in (Windows, desktop app only). */
export const DictateRow = () => <SystemKeyRow label="Dictate in any app" hint="Press it, talk, press it again. Windows types what you say." name="Key for dictating in any app" options={DICTATE} ask={desktop?.dictateKey} />

const SNIP_KEY_OPTIONS: { id: string; label: string }[] = [...SNIP_KEYS.map((k) => ({ id: k, label: accelLabel(k, isMac) })), { id: 'off', label: 'Off' }]

/** The system-wide key that starts a screenshot (desktop app only). */
export const ScreenshotKeyRow = () => (
  <SystemKeyRow
    label="Screenshot"
    hint="Works from any app: select an area, and it’s copied and saved in Pictures › Switchboard."
    name="Key for taking a screenshot"
    options={SNIP_KEY_OPTIONS}
    ask={desktop?.snip?.key}
  />
)

const IDLE_MINUTES = [0, 5, 15, 30, 60, 120, 240, 480, 1440]
const idleLabel = (n: number): string => (!n ? 'Never' : n < 60 ? `After ${n} minutes` : n === 60 ? 'After 1 hour' : n % 60 ? `After ${n} minutes` : `After ${n / 60} hours`)

/** Pause lines nobody has used for a while. */
export function PauseIdleRow() {
  const v = useStore((s) => s.hub?.options.pauseIdleMinutes)
  const admin = useStore((s) => !!s.me?.admin)
  // An older hub doesn't know it.
  if (v === undefined) return null
  return (
    <Row label="Pause unused lines" hint="Frees the memory an idle agent holds. The line stays in the list; press Enter in it or send it a message to carry on. Lines that are working, asking, running a server or open on a screen never pause, nor do finished ones you haven’t seen.">
      <select aria-label="Pause unused lines" className="field !h-9 !w-[170px]" value={v} disabled={!admin} onChange={(e) => hub.setOptions({ pauseIdleMinutes: Number(e.target.value) })}>
        {(IDLE_MINUTES.includes(v) ? IDLE_MINUTES : [...IDLE_MINUTES, v].sort((a, b) => a - b)).map((n) => (
          <option key={n} value={n}>
            {idleLabel(n)}
          </option>
        ))}
      </select>
    </Row>
  )
}
