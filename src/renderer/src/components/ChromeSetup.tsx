import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, FolderOpen, Globe, Loader2 } from 'lucide-react'
import type { BrowserInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { needsReload, newer } from '@/lib/guide'
import { desktop } from '@/lib/platform'
import { opensHere } from '@/lib/open'
import { toast, useStore } from '@/lib/store'
import { BrowserControlRow } from './SettingRows'
import { Group } from './ui'

/** Chrome's extensions page. Chrome won't open chrome:// addresses from links or its command line, so it's pasted. */
export const EXTENSIONS_PAGE = 'chrome://extensions'

type Paired = BrowserInfo['browsers'][number]

/** Copy one of the two things Chrome needs. The desktop app copies through main (its own folder); elsewhere, the clipboard. */
async function copyFor(what: 'address' | 'folder', b: BrowserInfo): Promise<boolean> {
  try {
    if (opensHere()) {
      const err = await desktop!.chromeExtension(what === 'address' ? 'copy-address' : 'copy-folder')
      if (err) return (toast(err, 'error'), false)
      return true
    }
    await navigator.clipboard.writeText(what === 'address' ? EXTENSIONS_PAGE : (b.chromeFolder ?? b.folder ?? ''))
    return true
  } catch {
    toast('Couldn’t copy. Select the text and copy it yourself.', 'error')
    return false
  }
}

function CopyButton({ label, done, onCopy }: { label: string; done: boolean; onCopy: () => void }) {
  return (
    <button className="btn !h-8 !px-3" onClick={onCopy}>
      {done ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />} {done ? 'Copied' : label}
    </button>
  )
}

const clock = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/**
 * Install Switchboard's Chrome extension, step by step: copy chrome://extensions, load the folder
 * unpacked, then pair with a code. The hub sees a freshly loaded extension the moment it connects
 * (`waiting`), so the code appears by itself and "Paired" follows as soon as it's typed.
 */
export function ChromeSetup() {
  const b = useStore((s) => s.hub?.browser)
  const host = useStore((s) => s.hub?.hostname)
  const local = useStore((s) => !!s.hub?.local)
  const admin = useStore((s) => !!s.me?.admin)
  const [adding, setAdding] = useState(false)
  // The profiles paired when this opened: one that wasn't is the one just paired.
  const before = useRef<Set<string> | null>(null)
  if (b && !before.current) before.current = new Set(b.browsers.map((x) => x.id))
  const fresh = b?.browsers.filter((x) => !before.current?.has(x.id)).at(-1)
  // A profile just paired: back to the list, which says so.
  const count = b?.browsers.length ?? 0
  const last = useRef(count)
  useEffect(() => {
    if (count > last.current) setAdding(false)
    last.current = count
  }, [count])

  if (!b)
    return (
      <p className="max-w-[60ch] text-body leading-relaxed text-fog">
        {local && !admin
          ? 'Only the profile that manages Switchboard can add Chrome. Ask them, or switch profiles.'
          : `The extension goes in Chrome on the computer Switchboard runs on${host ? ` (${host})` : ''}. Open Switchboard there and run this again.`}
      </p>
    )

  if (b.browsers.length && !adding)
    return (
      <div className="flex flex-col gap-6">
        {fresh && (
          <p role="status" className="flex items-center gap-2 text-body text-chalk">
            <Check size={16} className="flex-none text-success" aria-hidden /> Paired with {fresh.name}. Agents can use it now.
          </p>
        )}
        <Group as="ul">
          {b.browsers.map((x) => (
            <PairedRow key={x.id} x={x} b={b} />
          ))}
        </Group>
        <Group>
          <BrowserControlRow />
        </Group>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <button className="btn !h-9" disabled={!admin} onClick={() => setAdding(true)}>
            Add another Chrome profile
          </button>
          <span className="text-meta text-fog">Each Chrome profile loads and pairs it once.</span>
        </div>
      </div>
    )

  return <Install b={b} admin={admin} onBack={b.browsers.length ? () => setAdding(false) : undefined} />
}

function PairedRow({ x, b }: { x: Paired; b: BrowserInfo }) {
  const [copied, setCopied] = useState(false)
  const reload = needsReload(x, b.latest)
  return (
    <li className="flex items-start gap-3 py-3">
      <Globe size={15} className="mt-0.5 flex-none text-fog" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="text-ui font-medium wrap-break-word text-chalk">
          {x.name}
          {x.email ? <span className="font-normal text-fog"> · {x.email}</span> : null}
        </div>
        <div className="mt-0.5 text-meta text-fog">
          {x.connected ? 'Connected' : 'Not connected'}
          {x.ext ? ` · version ${x.ext}` : ''}
        </div>
        {reload && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <span className="min-w-0 flex-[1_1_16rem] text-meta text-pretty text-chalk" role="status">
              Version {b.latest} is ready. Paste {EXTENSIONS_PAGE} into Chrome’s address bar and press Reload on Switchboard once. After that it updates by itself.
            </span>
            <CopyButton label="Copy address" done={copied} onCopy={() => void copyFor('address', b).then((ok) => ok && (setCopied(true), setTimeout(() => setCopied(false), 1600)))} />
          </div>
        )}
        {!reload && x.connected && x.ext && b.latest && newer(b.latest, x.ext) && <div className="mt-1 text-meta text-fog">Updating to {b.latest} by itself once no agent is using it.</div>}
      </div>
    </li>
  )
}

function Step({ n, title, done, active, children }: { n: number; title: string; done: boolean; active: boolean; children: ReactNode }) {
  return (
    <li className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-4">
      <span
        aria-hidden
        className={`mt-px flex size-7 items-center justify-center rounded-full text-meta font-semibold tabular-nums transition-colors ${
          done ? 'bg-success text-[var(--color-panel)]' : active ? 'bg-chalk text-[var(--color-panel)]' : 'text-fog shadow-[inset_0_0_0_1px_var(--color-rail-2)]'
        }`}
      >
        {done ? <Check size={14} strokeWidth={2.5} /> : n}
      </span>
      <div className="min-w-0 pb-1">
        <div className={`text-body font-medium ${active || done ? 'text-chalk' : 'text-fog'}`}>
          {title}
          {done && <span className="sr-only"> (done)</span>}
        </div>
        <div className="mt-1.5 flex flex-col gap-3">{children}</div>
      </div>
    </li>
  )
}

function Install({ b, admin, onBack }: { b: BrowserInfo; admin: boolean; onBack?: () => void }) {
  const [copied, setCopied] = useState<'address' | 'folder' | null>(null)
  const [opened, setOpened] = useState(false)
  const [now, setNow] = useState(Date.now())
  const waiting = b.waiting ?? 0
  const loadedIn = (b.unpaired ?? []).filter((p) => p.has).map((p) => p.name)
  const pairing = b.pairing && b.pairing.until > now ? b.pairing : undefined
  const loaded = waiting > 0 || loadedIn.length > 0
  const at = loaded ? 3 : opened || copied === 'folder' ? 2 : 1

  useEffect(() => {
    if (!b.pairing) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [b.pairing])
  // An extension just showed up waiting for a code: show one straight away.
  const asked = useRef(false)
  useEffect(() => {
    if (waiting > 0 && !pairing && admin && !asked.current) {
      asked.current = true
      hub.browserPair('start')
    }
  }, [waiting, pairing, admin])

  const copy = (what: 'address' | 'folder'): void =>
    void copyFor(what, b).then((ok) => {
      if (!ok) return
      if (what === 'address') setOpened(true)
      setCopied(what)
      setTimeout(() => setCopied((c) => (c === what ? null : c)), 1600)
    })

  return (
    <div className="flex flex-col gap-6">
      <ol className="flex flex-col gap-7">
        <Step n={1} title="Open Chrome’s extensions page" done={at > 1} active={at === 1}>
          <p className="text-ui leading-relaxed text-pretty text-fog">Paste the address into Chrome’s address bar. Then turn on Developer mode, top right.</p>
          <div className="flex flex-wrap items-center gap-2">
            <code className="rounded-[7px] bg-raise px-2.5 py-1.5 font-[family-name:var(--font-term)] text-meta text-chalk shadow-[inset_0_0_0_1px_var(--color-rail)]">{EXTENSIONS_PAGE}</code>
            <CopyButton label="Copy address" done={copied === 'address'} onCopy={() => copy('address')} />
          </div>
        </Step>

        <Step n={2} title="Load the extension" done={at > 2} active={at === 2}>
          <p className="text-ui leading-relaxed text-pretty text-fog">Press Load unpacked, then paste this folder into the box at the top of the folder picker.</p>
          <code className="block rounded-[7px] bg-raise px-2.5 py-2 font-[family-name:var(--font-term)] text-meta leading-relaxed break-all text-chalk shadow-[inset_0_0_0_1px_var(--color-rail)]">
            {b.chromeFolder ?? b.folder}
          </code>
          <div className="flex flex-wrap items-center gap-2">
            <CopyButton label="Copy folder" done={copied === 'folder'} onCopy={() => copy('folder')} />
            {opensHere() && (
              <button className="btn btn-ghost !h-8 !px-3" onClick={() => void desktop!.chromeExtension('reveal').then((e) => e && toast(e, 'error'))}>
                <FolderOpen size={13} aria-hidden /> Show folder
              </button>
            )}
          </div>
        </Step>

        <Step n={3} title="Pair it with Switchboard" done={false} active={at === 3}>
          <div aria-live="polite" className="flex flex-col gap-3">
            {pairing ? (
              <>
                <p className="text-ui leading-relaxed text-pretty text-fog">
                  {loaded ? 'Found it in Chrome. ' : ''}Click Switchboard in Chrome’s toolbar (under the puzzle piece) and type this code. It works for {clock(pairing.until - now)}.
                </p>
                <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
                  <span className="font-[family-name:var(--font-term)] text-display leading-none font-medium tracking-[0.18em] text-chalk" aria-label={`Pairing code ${pairing.code.split('').join(' ')}`}>
                    {pairing.code}
                  </span>
                  <span className="flex items-center gap-2 text-meta text-fog">
                    <Loader2 size={13} className="animate-spin" aria-hidden /> Waiting for the code
                  </span>
                  <button className="btn btn-ghost !h-8" onClick={() => hub.browserPair('cancel')}>
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-ui leading-relaxed text-pretty text-fog">
                  {waiting > 0
                    ? 'Found it in Chrome. Show a code to type into its popup.'
                    : loadedIn.length
                      ? `It’s loaded in ${new Intl.ListFormat(undefined, { type: 'conjunction' }).format(loadedIn)}. Open Chrome there, then show a code to type into its popup.`
                      : 'Switchboard shows a code here once Chrome has loaded the extension.'}
                </p>
                <div>
                  <button className={`btn !h-9 ${at === 3 ? 'btn-primary' : ''}`} disabled={!admin} onClick={() => hub.browserPair('start')}>
                    Show a code
                  </button>
                </div>
              </>
            )}
          </div>
        </Step>
      </ol>

      <p className="max-w-[62ch] text-meta leading-relaxed text-pretty text-fog">
        More than one Chrome profile? Do these steps in each one. Already loaded but on an old version? Press Reload on Switchboard in {EXTENSIONS_PAGE}.
      </p>
      {onBack && (
        <div>
          <button className="btn btn-ghost !h-8" onClick={onBack}>
            Back to paired profiles
          </button>
        </div>
      )}
    </div>
  )
}
