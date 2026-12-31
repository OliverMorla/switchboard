import { useEffect, useRef, useState } from 'react'
import { m } from 'motion/react'
import { ChevronRight, ClipboardPaste, Laptop, Monitor } from 'lucide-react'
import { forgetBrowserToken, inviteError } from '@/lib/hubs'
import { deviceName } from '@/lib/push'

interface PairInfo {
  name: string
  pin: boolean
  /** This device is on the computer's own Tailscale account, which lets it in without a PIN. */
  own?: boolean
  refusal?: string
  machines?: { name: string; os: string; url: string }[]
}

/** Pair as one of your own devices: Tailscale vouches for it, so no PIN. The token, or why not. */
async function pairOwn(): Promise<{ token?: string; error?: string }> {
  try {
    const r = await fetch('./pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device: deviceName() }), cache: 'no-store' })
    const j = (await r.json().catch(() => ({}))) as { token?: string; error?: string }
    return r.ok && j.token ? { token: j.token } : { error: j.error ?? 'This computer didn’t let this device in.' }
  } catch {
    return { error: 'Couldn’t reach this computer. Check that Tailscale is on.' }
  }
}

/** Shown to a browser that has no (or an outdated) pairing. */
export function Pairing({ stale }: { stale?: boolean }) {
  const [info, setInfo] = useState<PairInfo | null | undefined>(undefined)
  const [machines, setMachines] = useState<PairInfo['machines']>()
  /** Signing in as one of your devices: `true` while it goes, or why it couldn't. */
  const [own, setOwn] = useState<true | string | undefined>()

  useEffect(() => {
    void fetch('./pair', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<PairInfo>) : null))
      .then(async (j) => {
        // One of your own devices: straight in, nothing to type (a stale pairing too: its token changed).
        if (j?.own) {
          setOwn(true)
          const r = await pairOwn()
          if (r.token) {
            location.hash = `pair=${r.token}`
            return location.reload()
          }
          setOwn(r.error)
        }
        setInfo(j)
      })
      .catch(() => setInfo(null))
    // Slower: your other computers running Switchboard.
    void fetch('./pair?machines', { cache: 'no-store' })
      .then((r) => (r.ok ? (r.json() as Promise<PairInfo>) : null))
      .then((j) => setMachines(j?.machines?.filter((m) => new URL(m.url).host !== location.host)), () => {})
  }, [])

  const pin = !!info?.pin
  return (
    <main className="flex min-h-full items-center justify-center p-6 sm:p-8">
      <m.div className="w-full max-w-[380px]" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}>
        <img src="./icon-192.png" alt="Switchboard" draggable={false} className="mb-8 h-14 w-14 select-none" />
        {own === true ? (
          <div className="h-[220px]" aria-busy="true">
            <h1 className="text-display leading-tight font-semibold tracking-[-0.03em] text-balance">Signing in</h1>
            <p role="status" className="mt-3 flex items-center gap-2 text-body leading-relaxed text-fog">
              <span className="spinner !h-3.5 !w-3.5" aria-hidden /> This device is on your Tailscale account, so there’s nothing to type.
            </p>
          </div>
        ) : info === undefined ? (
          <div className="h-[220px]" aria-busy="true" />
        ) : pin ? (
          <>
            <h1 className="text-display leading-tight font-semibold tracking-[-0.03em] text-balance">Sign in to {info!.name}</h1>
            <p className="mt-3 text-body leading-relaxed text-fog">Type the PIN you set in Switchboard on {info!.name}, under Settings → Devices.</p>
            <PinForm name={info!.name} />
          </>
        ) : (
          <>
            <h1 className="text-display leading-tight font-semibold tracking-[-0.03em]">{stale ? 'Pair this device again' : 'Pair this device'}</h1>
            <p className="mt-3 text-body leading-relaxed text-fog">
              {stale ? 'The pairing on this device was reset. ' : ''}On the computer running Switchboard, open <span className="text-chalk">Settings → Devices</span> and scan
              the QR code, or open the pairing link here. Or set a PIN there and type it here.
            </p>
            {info?.refusal && <p className="mt-4 rounded-[11px] bg-danger-soft px-4 py-3 text-body text-danger">{info.refusal}</p>}
          </>
        )}
        {typeof own === 'string' && (
          <p role="alert" className="mt-4 rounded-[11px] bg-danger-soft px-4 py-3 text-body text-danger">
            {own}
          </p>
        )}
        {inviteError && (
          <p role="alert" className="mt-4 rounded-[11px] bg-danger-soft px-4 py-3 text-body text-danger">
            {inviteError}
          </p>
        )}
        {stale && (
          <button className="btn mt-6" onClick={() => (forgetBrowserToken(), location.reload())}>
            Forget old pairing
          </button>
        )}

        {!!machines?.length && (
          <nav aria-label="Your other computers" className="mt-10">
            <h2 className="label mb-2">Your other computers</h2>
            <ul className="flex flex-col gap-1">
              {machines.map((m) => {
                const Icon = /mac/i.test(m.os) ? Monitor : Laptop
                return (
                  <li key={m.url}>
                    <a href={`${m.url}/`} className="flex h-12 items-center gap-3 rounded-[11px] px-3 text-body text-chalk transition-colors hover:bg-raise">
                      <Icon size={17} className="text-fog" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{m.name}</span>
                      <ChevronRight size={16} className="text-smoke" aria-hidden />
                    </a>
                  </li>
                )
              })}
            </ul>
          </nav>
        )}

        {pin ? (
          <details className="mt-8 text-body text-fog">
            <summary className="cursor-pointer py-2 text-smoke hover:text-fog">Use a pairing link instead</summary>
            <PasteLink />
          </details>
        ) : (
          info !== undefined && <PasteLink />
        )}
      </m.div>
    </main>
  )
}

/** The PIN, like Chrome Remote Desktop: only devices on your Tailscale account get this far. */
function PinForm({ name }: { name: string }) {
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])

  const submit = async (): Promise<void> => {
    if (pin.length < 6 || busy) return
    setBusy(true)
    setError('')
    try {
      const r = await fetch('./pair', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin, device: deviceName() }) })
      const j = (await r.json().catch(() => ({}))) as { token?: string; error?: string }
      if (r.ok && j.token) {
        location.hash = `pair=${j.token}`
        return location.reload()
      }
      setError(j.error ?? `${name} didn’t accept that PIN. Try again.`)
      setPin('')
      input.current?.focus()
    } catch {
      setError(`Couldn’t reach ${name}. Check that Tailscale is on.`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="mt-7 flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        void submit()
      }}
    >
      <label htmlFor="pair-pin" className="sr-only">
        PIN
      </label>
      <input
        ref={input}
        id="pair-pin"
        className="field mono !h-14 text-center !text-h1 tracking-[0.4em]"
        type="password"
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="off"
        maxLength={12}
        value={pin}
        aria-invalid={!!error}
        aria-describedby="pin-error"
        onChange={(e) => (setPin(e.target.value.replace(/\D/g, '')), setError(''))}
      />
      <p id="pin-error" role="alert" className="min-h-[20px] text-body text-danger">
        {error}
      </p>
      <button type="submit" className="btn btn-primary !h-12 !text-body" disabled={pin.length < 6 || busy}>
        {busy ? 'Checking…' : 'Sign in'}
      </button>
    </form>
  )
}

/**
 * A Home Screen app can't be opened by scanning a code (the camera opens Safari instead), so it
 * takes the pairing link pasted in.
 */
function PasteLink() {
  const [link, setLink] = useState('')
  const [error, setError] = useState('')
  const use = (text: string): void => {
    try {
      const u = new URL(text.trim())
      const token = new URLSearchParams(u.hash.slice(1)).get('pair')
      if (!token) throw new Error()
      if (u.origin !== location.origin) return void (location.href = u.href)
      location.hash = `pair=${token}`
      location.reload()
    } catch {
      setError('That isn’t a pairing link. Copy it from Settings → Devices on the computer.')
    }
  }
  return (
    <form
      className="mt-4 flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        use(link)
      }}
    >
      <label htmlFor="pair-link" className="text-ui font-medium text-chalk">
        Or paste the pairing link
      </label>
      <div className="flex gap-2">
        <input
          id="pair-link"
          className="field min-w-0 flex-1 !h-11 !text-body"
          inputMode="url"
          autoComplete="off"
          placeholder="https://…#pair=…"
          value={link}
          onChange={(e) => (setLink(e.target.value), setError(''))}
          aria-describedby={error ? 'pair-error' : undefined}
        />
        {navigator.clipboard?.readText && (
          <button type="button" className="btn !h-11" aria-label="Paste" onClick={() => void navigator.clipboard.readText().then((t) => (setLink(t), use(t)), () => {})}>
            <ClipboardPaste size={16} />
          </button>
        )}
      </div>
      <p id="pair-error" role="alert" className="min-h-[18px] text-ui text-danger">
        {error}
      </p>
      {link.trim() && (
        <button type="submit" className="btn btn-primary !h-11">
          Pair
        </button>
      )}
    </form>
  )
}
