// "@name is driving this tab", with a Stop button: drawn in a closed shadow root, so the page can't
// read or restyle it, and the Stop button only answers a real click or key press from the person.
;(() => {
  if (globalThis.__sbIndicator) return

  const CSS = `
    :host { all: initial; }
    .frame {
      position: fixed; inset: 0; pointer-events: none;
      box-shadow: inset 0 0 0 3px #ea580c, inset 0 0 28px 0 rgb(234 88 12 / 0.28);
    }
    .pill {
      position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%);
      display: flex; align-items: center; gap: 10px;
      max-width: calc(100vw - 32px); box-sizing: border-box;
      padding: 6px 6px 6px 14px; border-radius: 999px;
      background: #ffffff; color: #0a0a0a;
      font: 500 14px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      box-shadow: 0 0 0 1px rgb(0 0 0 / 0.14), 0 12px 32px -12px rgb(0 0 0 / 0.4);
      pointer-events: auto;
    }
    .pill.ghost { pointer-events: none; }
    .dot {
      flex: none; width: 10px; height: 10px; border-radius: 50%;
      background: var(--line, #ea580c);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--line, #ea580c) 28%, transparent);
      animation: breathe 1.8s ease-in-out infinite;
    }
    .label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .who { font-weight: 650; }
    button {
      all: unset; box-sizing: border-box; cursor: pointer; flex: none;
      display: inline-flex; align-items: center; min-height: 32px; padding: 0 16px; border-radius: 999px;
      background: #c2410c; color: #ffffff; font: 600 14px/1 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    button:hover { background: #9a3412; }
    button:active { transform: scale(0.97); }
    button:focus-visible { outline: 2px solid #c2410c; outline-offset: 2px; }
    @keyframes breathe { 50% { opacity: 0.45; } }
    @media (prefers-color-scheme: dark) {
      .frame { box-shadow: inset 0 0 0 3px #f97316, inset 0 0 28px 0 rgb(249 115 22 / 0.3); }
      .pill { background: #171717; color: #fafafa; box-shadow: 0 0 0 1px rgb(255 255 255 / 0.16), 0 12px 32px -12px rgb(0 0 0 / 0.8); }
      button { background: #f97316; color: #0a0a0a; }
      button:hover { background: #fb923c; }
      button:focus-visible { outline-color: #f97316; }
    }
    @media (prefers-reduced-motion: reduce) {
      .dot { animation: none; }
      button:active { transform: none; }
    }
  `

  let host = null
  let pill = null
  let who = null
  let stop = null
  let ghostTimer = 0

  function build() {
    host = document.createElement('div')
    host.setAttribute('data-sb-indicator', '')
    host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;'
    const root = host.attachShadow({ mode: 'closed' })
    const style = document.createElement('style')
    style.textContent = CSS
    const frame = document.createElement('div')
    frame.className = 'frame'
    pill = document.createElement('div')
    pill.className = 'pill'
    pill.setAttribute('role', 'status')
    const dot = document.createElement('span')
    dot.className = 'dot'
    const label = document.createElement('span')
    label.className = 'label'
    who = document.createElement('span')
    who.className = 'who'
    label.append(who, ' is driving this tab')
    stop = document.createElement('button')
    stop.type = 'button'
    stop.textContent = 'Stop'
    stop.addEventListener('click', (e) => {
      // Only the person: the page can't press it for them.
      if (!e.isTrusted) return
      void chrome.runtime.sendMessage({ t: 'stop' })
      hide()
    })
    pill.append(dot, label, stop)
    root.append(style, frame, pill)
  }

  function show(name, color) {
    if (!host) build()
    if (!host.isConnected) document.documentElement.append(host)
    who.textContent = `@${name}`
    stop.setAttribute('aria-label', `Stop @${name} driving this tab`)
    if (/^#[0-9a-f]{6}$/i.test(color)) pill.style.setProperty('--line', color)
  }

  function hide() {
    host?.remove()
  }

  /** Let the agent's own click pass through the pill for a moment. */
  function ghost(ms) {
    if (!pill) return
    pill.classList.add('ghost')
    clearTimeout(ghostTimer)
    ghostTimer = setTimeout(() => pill.classList.remove('ghost'), ms)
  }

  globalThis.__sbIndicator = { show, hide, ghost }
})()
