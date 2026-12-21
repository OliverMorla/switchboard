// Runs in the page's own world, only while the screen is shared or an agent uses this Chrome. It
// notices when the page asks for a passkey (navigator.credentials.get or .create with publicKey),
// which on Windows opens Windows' own "Windows Security" dialog. Remote input can't reach that dialog
// (it runs above normal apps), so Switchboard says it's there, and can cancel the request, which closes
// it. Nothing else changes: the request goes to Chrome as the page made it, with one more abort
// signal beside the page's own. Quiet requests (autofill, `mediation: 'conditional'`) open no dialog
// and aren't watched.
;(() => {
  const KEY = Symbol.for('switchboard.passkeys')
  const proto = globalThis.CredentialsContainer?.prototype
  if (!proto || globalThis[KEY]) return
  Object.defineProperty(globalThis, KEY, { value: true, configurable: true })

  /** Request id → its abort controller, while Chrome waits on the person. */
  const pending = new Map()
  let n = 0
  const tell = (detail) => document.dispatchEvent(new CustomEvent('switchboard-passkey', { detail: JSON.stringify(detail) }))

  const wrap = (name) => {
    const real = proto[name]
    const desc = Object.getOwnPropertyDescriptor(proto, name)
    if (typeof real !== 'function' || !desc) return
    const watched = {
      [name](options) {
        if (!options || typeof options !== 'object' || !options.publicKey || options.mediation === 'conditional') return Reflect.apply(real, this, arguments)
        const ours = new AbortController()
        let signal = ours.signal
        if (options.signal) {
          // Without AbortSignal.any the page's own signal can't be kept beside ours: don't touch it.
          if (typeof AbortSignal.any !== 'function') return Reflect.apply(real, this, arguments)
          signal = AbortSignal.any([options.signal, ours.signal])
        }
        const p = Reflect.apply(real, this, [{ ...options, signal }])
        const id = `${(++n).toString(36)}${Math.random().toString(36).slice(2, 8)}`
        pending.set(id, ours)
        tell({ t: 'open', id, kind: name })
        const done = () => {
          pending.delete(id)
          tell({ t: 'closed', id })
        }
        p.then(done, done)
        return p
      }
    }[name]
    Object.defineProperty(proto, name, { ...desc, value: watched })
  }
  wrap('get')
  wrap('create')

  // The page is going away, and its requests with it.
  addEventListener('pagehide', () => {
    for (const id of pending.keys()) tell({ t: 'closed', id })
    pending.clear()
  })

  // Cancelled from Switchboard: the page gets what Chrome gives it when the person presses Cancel.
  document.addEventListener('switchboard-passkey-cancel', (e) => {
    const id = typeof e.detail === 'string' ? e.detail : ''
    for (const [k, ours] of pending)
      if (!id || k === id) ours.abort(new DOMException('The operation either timed out or was not allowed. See: https://www.w3.org/TR/webauthn-2/#sctn-privacy-considerations-client.', 'NotAllowedError'))
  })
})()
