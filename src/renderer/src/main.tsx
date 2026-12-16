import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'
import './phone.css'
import './lib/theme'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App, Desktop } from './App'
import { Crash } from './components/Crash'
import { Pairing } from './components/Pairing'
import { TooltipProvider } from './components/ui/tooltip'
import { hub } from './lib/client'
import { resolveTarget } from './lib/hubs'
import { isPhone } from './lib/phone'
import { desktop } from './lib/platform'
import { isIos, isStandalone, startServiceWorker } from './lib/push'
import { followTextSize } from './lib/textsize'

const root = document.documentElement
root.dataset.platform = desktop?.platform ?? 'web'
if (desktop) root.dataset.desktop = ''
else {
  followTextSize(root)
  // A phone or browser has no log of its own, so the hub's takes it. (The desktop app reads its windows' consoles.)
  addEventListener('error', (e) => hub.report(e.error instanceof Error ? (e.error.stack ?? e.message) : e.message))
  addEventListener('unhandledrejection', (e) => hub.report(e.reason instanceof Error ? (e.reason.stack ?? e.reason.message) : String(e.reason)))
}

async function boot(): Promise<void> {
  const target = await resolveTarget()
  // Connecting needs nothing drawn, so it goes first: over a network that's most of the wait.
  if (target) hub.connect(target)
  if (target?.id === 'origin') {
    void startServiceWorker()
    // An iPhone gives a Home Screen app storage of its own, without Safari's pairing: the manifest
    // it installs from carries this device's pairing, so the app opens paired.
    if (isIos && !isStandalone) document.querySelector('link[rel="manifest"]')?.setAttribute('href', `./manifest.webmanifest?pair=${encodeURIComponent(target.token)}`)
  }
  await Promise.race([
    Promise.all([
      document.fonts.load('13px "Inter Variable"'),
      // Not for a phone: its terminal, and the window's layout (a file of its own), aren't on its first
      // screen. xterm measures glyphs once, so a window has the terminal's face ready first.
      ...(isPhone() ? [] : [document.fonts.load('13px "JetBrains Mono Variable"'), document.fonts.load('600 13px "JetBrains Mono Variable"'), Desktop.load().catch(() => {})])
    ]),
    new Promise((r) => setTimeout(r, 1200))
  ])
  const app = createRoot(document.getElementById('root')!)
  if (!target) {
    app.render(<Pairing />)
    return
  }
  app.render(
    <StrictMode>
      <Crash>
        <TooltipProvider>
          <App />
        </TooltipProvider>
      </Crash>
    </StrictMode>
  )
}

void boot()
