import { useEffect, useState } from 'react'
import { Send, Unlink } from 'lucide-react'
import type { NotifyEvents } from '@shared/protocol'
import { hub } from '@/lib/client'
import type { LinkMode } from '@shared/browser'
import { setBrowser, useBrowser } from '@/lib/browser'
import { desktop, isDesktop, isMac, openOutside } from '@/lib/platform'
import { setUi, toast, useStore, type UiPrefs } from '@/lib/store'
import { QrCard } from './Qr'
import { currentSubscription, disablePush, enablePush, pushSupport } from '@/lib/push'
import { Field, Row, Section, Switch } from './ui'

// ── Notifications ───────────────────────────────────────────────────────────

const EVENTS: { k: keyof NotifyEvents; label: string; hint: string }[] = [
  { k: 'attention', label: 'A line needs you', hint: 'It asked for approval or a choice, and you’re not looking at it.' },
  { k: 'done', label: 'A long task finished', hint: 'After a minute or more of work.' },
  { k: 'limit', label: 'Usage limits and hand-overs', hint: 'With a button to continue in the next agent.' },
  { k: 'security', label: 'Screen viewing and unknown devices', hint: 'Someone asked to see the screen, or tried to connect without pairing.' }
]

export function NotifyTab() {
  const info = useStore((s) => s.hub)
  const me = useStore((s) => s.me)
  const ui = useStore((s) => s.ui)
  const tg = info?.options.telegram
  const admin = !!me?.admin
  const local = !!info?.local
  const [token, setToken] = useState('')
  const [waiting, setWaiting] = useState<string | null>(null)
  const [perm, setPerm] = useState(typeof Notification !== 'undefined' ? Notification.permission : 'denied')

  const link = async (): Promise<void> => {
    const r = await hub.telegramLink(token)
    if (!r) return
    setToken('')
    setWaiting(r.id ?? null)
  }
  // Linked: the waiting QR code is done.
  if (tg?.linked && waiting) setWaiting(null)

  return (
    <Section
      title="Notifications"
      hint="Know when a line needs you, even away from the computer. Phone notifications travel through Apple’s or Google’s push service, encrypted so only your device can read them. Telegram messages go to your own bot."
    >
      <div className="space-y-4 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
        <Row label={isDesktop ? 'Desktop notifications' : 'Browser notifications'} hint="When a line needs you and this window is in the background.">
          {!isDesktop && typeof Notification !== 'undefined' && perm !== 'granted' ? (
            <button className="btn" disabled={perm === 'denied'} onClick={() => void Notification.requestPermission().then(setPerm)}>
              {perm === 'denied' ? 'Blocked' : 'Allow'}
            </button>
          ) : (
            <Switch on={ui.notifications} onChange={(v) => setUi({ notifications: v })} />
          )}
        </Row>
        <PushRows />
      </div>

      {tg && (
        <>
          <div className="mt-7 mb-1 text-[0.8125rem] font-medium text-chalk">What to send</div>
          <p className="mb-3 text-[0.78125rem] text-fog">To your phones and to Telegram.</p>
          <div className="space-y-4 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
            {EVENTS.map((e) => (
              <Row key={e.k} label={e.label} hint={e.hint}>
                <Switch label={e.label} on={tg.events[e.k]} disabled={!admin} onChange={(v) => hub.setOptions({ telegram: { events: { ...tg.events, [e.k]: v } } })} />
              </Row>
            ))}
          </div>
        </>
      )}

      <div className="mt-7 mb-1 text-[0.8125rem] font-medium text-chalk">Telegram</div>
      {!tg?.linked ? (
        <div className="space-y-3">
          <ol className="list-decimal space-y-1 pl-5 text-[0.78125rem] leading-relaxed text-fog">
            <li>
              In Telegram, open{' '}
              <button className="text-flame hover:underline" onClick={() => openOutside('https://t.me/BotFather')}>
                @BotFather
              </button>
              , send <code className="font-[family-name:var(--font-term)]">/newbot</code> (or use a bot you already have) and copy its token.
            </li>
            <li>Paste it here and press Link. Then scan the code with your phone and tap Start in Telegram.</li>
          </ol>
          <div className="flex gap-2">
            <input
              className="field mono flex-1"
              type="password"
              autoComplete="off"
              placeholder="123456789:AA…"
              value={token}
              disabled={!admin || !local}
              onChange={(e) => setToken(e.target.value)}
            />
            <button className="btn btn-primary" disabled={!token.trim() || !admin || !local} onClick={() => void link()}>
              <Send size={14} /> Link
            </button>
          </div>
          {waiting && (
            <div className="flex flex-wrap items-center gap-5 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
              <QrCard url={waiting} />
              <div className="max-w-[260px] space-y-2 text-[0.78125rem] leading-relaxed text-fog">
                <p className="text-chalk">Scan with your phone’s camera, then tap Start.</p>
                <p>On this computer, Open goes to Telegram here instead. The link works once, only for you, for 5 minutes.</p>
                <p className="flex items-center gap-2 text-smoke">
                  <span className="spinner !h-3 !w-3" /> Waiting for Start…
                </p>
              </div>
            </div>
          )}
          {(!admin || !local) && <p className="text-[0.75rem] text-smoke">Link Telegram on the hub computer, from the profile that manages it.</p>}
          <p className="text-[0.71875rem] text-smoke">The token stays in Switchboard’s settings on this computer and is never shown again or sent to other devices.</p>
        </div>
      ) : (
        <div className="space-y-4 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
          <Row label={`Linked to ${tg.chat ?? 'your chat'}`} hint="Send /status to the bot to see what every line is doing, or /pair for a one-time link to pair a phone (needs control from Telegram).">
            <div className="flex gap-1.5">
              <button className="btn" onClick={() => void hub.telegramTest().then((r) => r?.message && toast(r.message))}>
                Send test
              </button>
              <button className="btn btn-ghost" disabled={!admin} onClick={() => hub.telegramUnlink()}>
                <Unlink size={14} /> Unlink
              </button>
            </div>
          </Row>
          <Row
            label="Control from Telegram"
            hint="Reply to a message to type into that line, and use the Continue buttons. Anyone who gets into your Telegram could then drive your agents, so it’s off by default."
          >
            <Switch on={tg.replies} disabled={!admin || !local} onChange={(v) => hub.setOptions({ telegram: { replies: v } })} />
          </Row>
        </div>
      )}
    </Section>
  )
}

/** Notifications on this device while Switchboard is closed (Web Push), and your other devices. */
function PushRows() {
  const devices = useStore((s) => s.pushDevices)
  const hasPush = useStore((s) => !!s.hub?.push)
  const support = pushSupport()
  const [mine, setMine] = useState<string | null | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    void hub.pushDevices()
    void currentSubscription().then((s) => setMine(s?.endpoint ?? null))
  }, [])
  if (!hasPush) return null
  const on = !!mine && !!devices?.some((d) => d.endpoint === mine)
  const others = (devices ?? []).filter((d) => d.endpoint !== mine)
  const why: Record<Exclude<typeof support, 'ready'>, string> = {
    install: 'On iPhone, add Switchboard to your Home Screen first (Share → Add to Home Screen), then turn this on there.',
    insecure: 'Needs Switchboard opened over https (the tailnet link from Settings → Devices).',
    unsupported: 'This browser can’t get notifications while Switchboard is closed.',
    desktop: 'The desktop app notifies you itself. Turn this on in Switchboard on your phone.'
  }
  const toggle = async (): Promise<void> => {
    setBusy(true)
    if (on) await disablePush()
    else {
      const err = await enablePush()
      if (err) toast(err, 'error')
    }
    setMine((await currentSubscription())?.endpoint ?? null)
    setBusy(false)
  }
  return (
    <>
      <Row label="Notifications on this device when Switchboard is closed" hint={support === 'ready' ? 'Approvals, questions, finished work and usage limits, like Telegram.' : why[support]}>
        {support === 'ready' && (
          <div className="flex gap-1.5">
            {on && (
              <button className="btn btn-ghost" onClick={() => hub.pushTest()}>
                Send test
              </button>
            )}
            <button className={on ? 'btn' : 'btn btn-primary'} disabled={busy || mine === undefined} onClick={() => void toggle()}>
              {busy ? 'One moment…' : on ? 'Turn off' : 'Turn on'}
            </button>
          </div>
        )}
      </Row>
      {others.length > 0 && (
        <div>
          <div className="mb-1.5 text-[0.78125rem] text-fog">Your other devices with notifications on</div>
          <ul className="flex flex-col gap-1">
            {others.map((d) => (
              <li key={d.id} className="flex items-center gap-3 text-[0.8125rem]">
                <span className="min-w-0 flex-1 truncate text-chalk">
                  {d.device} <span className="text-smoke">· since {new Date(d.at).toLocaleDateString()}</span>
                </span>
                <button className="btn btn-ghost !h-8" aria-label={`Stop notifications on ${d.device}`} onClick={() => hub.pushRemove(d.id)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}

// ── Interface ───────────────────────────────────────────────────────────────

const PREFS: { k: keyof UiPrefs; label: string; hint: string }[] = [
  { k: 'resourceHud', label: 'Computer readings', hint: 'Memory, processor, graphics and disk at the foot of the sidebar.' },
  { k: 'resourceTemps', label: 'Temperatures', hint: 'Beside those readings, where the computer gives them.' },
  { k: 'groupMemory', label: 'Memory per group', hint: 'What a group’s lines take, beside its name in the sidebar. Click it to pause or end them.' },
  { k: 'railTools', label: 'Activity and history buttons', hint: 'In the sidebar. The palette and shortcuts still open them.' },
  { k: 'chromeButton', label: 'Continue in Chrome button', hint: 'Hands a line\'s work to Windows Claude Code with Claude in Chrome on.' },
  { k: 'sideToggle', label: 'Windows | WSL switch on lines', hint: 'Move a line to the other side in the same folder. Claude Code and Codex keep the conversation.' },
  { k: 'machines', label: 'Machines', hint: 'Your other computers on the tailnet, and what’s running on each, in the sidebar.' },
  { k: 'gitChip', label: 'Branch chip', hint: 'Branch and changed files in each line’s header.' },
  { k: 'steps', label: 'What each line is doing', hint: '“Running npm test” under a line’s name.' },
  { k: 'shots', label: 'Screenshots on lines', hint: 'The strip of pictures agents attached.' },
  { k: 'portChips', label: 'Dev server chips', hint: 'A “:5173” chip when a line prints a local URL, to open or share it.' },
  { k: 'voiceButton', label: 'Microphone button', hint: 'Push-to-talk keys work either way.' },
  { k: 'mentions', label: '@agent in lines', hint: 'Route “@codex …” typed at the start of a prompt (when the hub allows it).' },
  { k: 'updateBanner', label: 'Update banner', hint: 'A small bar when a new version is ready. Updates still install when you quit.' },
  { k: 'lampMotion', label: 'Glowing lamps', hint: 'Lamps pulse with each line’s output.' },
  { k: 'motion', label: 'Animations', hint: 'Off keeps everything instant (also follows your system’s reduce-motion setting).' }
]

const LINKS: { id: LinkMode; label: string }[] = [
  { id: 'local', label: 'Local only' },
  { id: 'all', label: 'All links' },
  { id: 'never', label: 'Never' }
]
const LINK_HINT: Record<LinkMode, string> = {
  local: 'Dev servers and private addresses open beside your lines; everything else in your browser.',
  all: 'Every link opens beside your lines, except sign-in pages.',
  never: 'Every link opens in your browser.'
}

/** The browser panel, in the desktop app. */
function BrowserPrefs() {
  const mode = useBrowser((s) => s.mode)
  const [busy, setBusy] = useState(false)
  return (
    <div className="mt-4 space-y-4 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
      <Row label="Open links in the browser panel" hint={`${LINK_HINT[mode]} ${isMac ? '⌘' : 'Ctrl'}+click a link for the other place.`}>
        <div className="flex h-8 rounded-[9px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="radiogroup" aria-label="Open links in the browser panel">
          {LINKS.map((l) => (
            <button
              key={l.id}
              role="radio"
              aria-checked={mode === l.id}
              className={`rounded-[7px] px-2.5 text-[0.75rem] whitespace-nowrap transition-colors ${mode === l.id ? 'bg-raise-2 text-chalk' : 'text-fog hover:text-chalk'}`}
              onClick={() => setBrowser({ mode: l.id })}
            >
              {l.label}
            </button>
          ))}
        </div>
      </Row>
      <Row label="Clear the panel’s data" hint="Cookies, sign-ins and stored data of pages opened in the panel. Your own browser isn’t touched.">
        <button
          className="btn"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void desktop!.browser
              .act('clear')
              .then(() => toast('Cleared the panel’s data'))
              .finally(() => setBusy(false))
          }}
        >
          Clear
        </button>
      </Row>
    </div>
  )
}

export function InterfaceTab() {
  const ui = useStore((s) => s.ui)
  return (
    <Section title="Interface" hint="Hide what you don’t use. Applies to this device only.">
      <div className="space-y-4 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
        {PREFS.map((p) => (
          <Row key={p.k} label={p.label} hint={p.hint}>
            <Switch on={ui[p.k]} onChange={(v) => setUi({ [p.k]: v })} />
          </Row>
        ))}
      </div>
      {isDesktop && <BrowserPrefs />}
      <div className="mt-4">
        <Field label="Reset" hint="Show everything again.">
          <button className="btn" onClick={() => setUi(Object.fromEntries(PREFS.map((p) => [p.k, true])) as Partial<UiPrefs>)}>
            Show everything
          </button>
        </Field>
      </div>
    </Section>
  )
}
