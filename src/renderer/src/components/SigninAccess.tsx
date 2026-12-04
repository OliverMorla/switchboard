import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, ShieldCheck, TriangleAlert } from 'lucide-react'
import type { HostState } from '@shared/protocol'
import type { HostResult } from '../../../preload/index'
import { desktop } from '@/lib/platform'
import { toast, useStore } from '@/lib/store'
import { Row } from './ui'

/**
 * Sign-in screen access (Switchboard Host, Windows): the PC's sign-in screen, lock screen and admin
 * prompts on your phone, even right after a restart. A small Windows service; turning it on, off or
 * changing its PIN asks Windows for permission once.
 */
export function SigninAccess() {
  const remote = useStore((s) => s.hub?.remote)
  const signin = useStore((s) => s.hub?.signin)
  const [state, setState] = useState<HostState | null>(null)
  const [form, setForm] = useState<'on' | 'pin' | null>(null)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<HostResult | null>(null)
  const [copied, setCopied] = useState(false)

  const refresh = useCallback(() => void desktop?.host.state().then(setState), [])
  useEffect(refresh, [refresh])

  if (!desktop || !state?.supported || !remote) return null
  const routeOk = remote.enabled && (remote.mode === 'serve' || remote.mode === 'direct')

  const run = async (p: Promise<HostResult>, done: string): Promise<void> => {
    setBusy(true)
    setResult(null)
    const r = await p
    setBusy(false)
    setResult(r)
    if (r.ok) {
      setForm(null)
      toast(done)
    }
    refresh()
  }

  const copy = async (): Promise<void> => {
    if (!signin) return
    await navigator.clipboard.writeText(signin)
    setCopied(true)
    setTimeout(() => setCopied(false), 1600)
  }

  return (
    <div className="mt-7">
      <div className="mb-1 text-[12.5px] font-medium text-fog">Sign-in screen access</div>
      <p className="mb-3 max-w-[560px] text-[12px] text-fog">
        See and type on this PC’s sign-in screen, lock screen and admin prompts from your devices, even right after a restart when nobody is signed in. Only devices on your
        Tailscale account can try, and they need a PIN of its own.
      </p>

      <div className="space-y-4 rounded-[12px] bg-raise/60 p-4 shadow-[inset_0_0_0_1px_var(--color-rail)]">
        {!state.installed ? (
          <Row
            label="Reach the sign-in screen"
            hint={routeOk ? 'Off. Turning it on installs a small Windows service and asks Windows for permission.' : 'Turn on remote access through Tailscale (Serve or Direct) above first.'}
          >
            {form !== 'on' && (
              <button className="btn" disabled={!routeOk} onClick={() => (setForm('on'), setResult(null))}>
                Turn on…
              </button>
            )}
          </Row>
        ) : (
          <>
            <Row
              label={state.running ? 'On' : 'Installed, but not running'}
              hint={
                state.running
                  ? state.outdated
                    ? `Installed with Switchboard ${state.version}. Update it to match this version.`
                    : 'The service starts with Windows, before anyone signs in.'
                  : 'Windows should restart it by itself. If it stays like this, turn it off and on again.'
              }
            >
              <div className="flex flex-wrap justify-end gap-1">
                {state.outdated && (
                  <button className="btn" disabled={busy} onClick={() => void run(desktop!.host.install({ unattended: false, keepDevices: true }), 'Sign-in screen access is up to date')}>
                    Update
                  </button>
                )}
                <button className="btn btn-ghost" disabled={busy} onClick={() => (setForm(form === 'pin' ? null : 'pin'), setResult(null))}>
                  Change PIN
                </button>
                <button className="btn btn-ghost" disabled={busy} onClick={() => void run(desktop!.host.uninstall(), 'Sign-in screen access is off')}>
                  Turn off
                </button>
              </div>
            </Row>
            {signin && (
              <div>
                <div className="text-[12.5px] text-fog">If the PC restarts while you’re away, open this on your phone:</div>
                <div className="mt-2 flex gap-2">
                  <code className="field mono flex items-center truncate !text-[11.5px] text-fog">{signin}</code>
                  <button className="btn flex-none" onClick={copy}>
                    {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Copied' : 'Copy link'}
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        {state.installed && state.unattended === false && (
          <p className="flex items-start gap-2 text-[12.5px] text-fog">
            <TriangleAlert size={15} className="mt-0.5 flex-none text-flame" aria-hidden />
            Tailscale disconnects when nobody is signed in, so the sign-in page can’t be reached after a restart. In Tailscale’s menu, turn on Preferences → Run unattended.
          </p>
        )}

        {form && <PinForm mode={form} busy={busy} unattended={state.unattended} onCancel={() => setForm(null)} onSubmit={(o) => void run(desktop!.host.install(o), form === 'on' ? 'Sign-in screen access is on' : 'PIN changed')} />}

        {result && !result.ok && (
          <p className="text-[12.5px] text-danger" role="alert">
            {result.error}
          </p>
        )}
        {result?.ok && !!result.warnings?.length && (
          <ul className="list-disc space-y-1 pl-5 text-[12px] text-fog" role="status">
            {result.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function PinForm({
  mode,
  busy,
  unattended,
  onCancel,
  onSubmit
}: {
  mode: 'on' | 'pin'
  busy: boolean
  unattended?: boolean
  onCancel: () => void
  onSubmit: (o: { pin: string; unattended: boolean; keepDevices: boolean }) => void
}) {
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [keepUp, setKeepUp] = useState(unattended !== true)
  const valid = /^\d{6,12}$/.test(pin)
  const match = pin === again
  const problem = pin && !valid ? 'The PIN is 6 to 12 digits.' : again && !match ? 'The two PINs don’t match.' : ''

  return (
    <form
      className="space-y-3 border-t border-rail pt-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid && match && !busy) onSubmit({ pin, unattended: mode === 'on' && keepUp, keepDevices: false })
      }}
    >
      <div className="text-[13px] text-chalk">{mode === 'on' ? 'Choose a PIN for the sign-in page' : 'Choose a new PIN'}</div>
      <p className="text-[12px] text-fog">
        {mode === 'on'
          ? 'You type it on your phone before the sign-in screen appears. Use a different one from your Windows password.'
          : 'Devices that remembered the old PIN will be asked for the new one.'}
      </p>
      <div className="flex flex-wrap gap-2">
        <label className="grid gap-1 text-[12px] text-fog">
          PIN
          <input
            className="field mono !w-44 tracking-[0.25em]"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={12}
            placeholder="6–12 digits"
            autoFocus
            value={pin}
            onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
          />
        </label>
        <label className="grid gap-1 text-[12px] text-fog">
          Again
          <input
            className="field mono !w-44 tracking-[0.25em]"
            type="password"
            inputMode="numeric"
            autoComplete="new-password"
            maxLength={12}
            value={again}
            onChange={(e) => setAgain(e.target.value.replace(/\D/g, ''))}
          />
        </label>
      </div>
      {mode === 'on' && unattended !== true && (
        <label className="flex items-start gap-2.5 text-[12.5px] text-fog">
          <input type="checkbox" className="mt-0.5 size-4 accent-[var(--color-flame)]" checked={keepUp} onChange={(e) => setKeepUp(e.target.checked)} />
          <span>
            Keep Tailscale connected before sign-in
            <span className="block text-[12px] text-fog">Turns on Tailscale’s “Run unattended”. Without it, nothing can reach this PC until someone signs in.</span>
          </span>
        </label>
      )}
      {problem && (
        <p className="text-[12.5px] text-danger" role="alert">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn btn-primary" type="submit" disabled={!valid || !match || busy}>
          <ShieldCheck size={14} /> {busy ? 'Waiting for Windows…' : mode === 'on' ? 'Turn on' : 'Change PIN'}
        </button>
        <button className="btn btn-ghost" type="button" disabled={busy} onClick={onCancel}>
          Cancel
        </button>
        {busy && (
          <span className="text-[12px] text-fog" role="status">
            Approve the Windows permission prompt to continue.
          </span>
        )}
      </div>
    </form>
  )
}
