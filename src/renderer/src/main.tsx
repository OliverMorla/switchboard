import '@fontsource-variable/inter'
import '@fontsource-variable/jetbrains-mono'
import './styles.css'
import './phone.css'
import './lib/theme'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { Pairing } from './components/Pairing'
import { hub } from './lib/client'
import { resolveTarget } from './lib/hubs'
import { desktop } from './lib/platform'
import { isIos, isStandalone, startServiceWorker } from './lib/push'

const root = document.documentElement
root.dataset.platform = desktop?.platform ?? 'web'
if (desktop) root.dataset.desktop = ''

async function boot(): Promise<void> {
  // xterm measures glyphs once; make sure the terminal face is ready first.
  await Promise.race([
    Promise.all([
      document.fonts.load('13px "JetBrains Mono Variable"'),
      document.fonts.load('600 13px "JetBrains Mono Variable"'),
      document.fonts.load('13px "Inter Variable"')
    ]),
    new Promise((r) => setTimeout(r, 1200))
  ])

  const target = await resolveTarget()
  if (target?.id === 'origin') {
    void startServiceWorker()
    // An iPhone gives a Home Screen app storage of its own, without Safari's pairing: the manifest
    // it installs from carries this device's pairing, so the app opens paired.
    if (isIos && !isStandalone) document.querySelector('link[rel="manifest"]')?.setAttribute('href', `./manifest.webmanifest?pair=${encodeURIComponent(target.token)}`)
  }
  const app = createRoot(document.getElementById('root')!)
  if (!target) {
    app.render(<Pairing />)
    return
  }
  hub.connect(target)
  app.render(
    <StrictMode>
      <App />
    </StrictMode>
  )
}

void boot()
