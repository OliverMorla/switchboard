import { Puzzle } from 'lucide-react'
import { chromeState, openChromeSetup } from '@/lib/guide'
import { isDesktop } from '@/lib/platform'
import { useStore } from '@/lib/store'
import { Tip } from './ui/tooltip'

/**
 * "Set up Chrome" in the top bar, only while Chrome still needs something from you: the extension
 * isn't loaded, isn't paired, or is due its one Reload. It goes away by itself once that's done,
 * and Settings → Interface hides it for good.
 */
export function ChromeSetupButton() {
  const b = useStore((s) => s.hub?.browser)
  const shown = useStore((s) => s.ui.chromeSetup && !!s.hub?.local && !!s.me?.admin)
  if (!isDesktop || !shown || !b) return null
  const st = chromeState(b)
  if (!st.due) return null
  const label = st.stage === 'reload' ? 'Update Chrome' : st.stage === 'loaded' ? 'Pair Chrome' : 'Set up Chrome'
  return (
    <Tip label="Set up Switchboard’s extension so agents can use your Chrome. Hides once it’s paired.">
      <button className="btn btn-ghost no-drag !h-[30px] flex-none !gap-1.5 !px-2.5 !text-ui" onClick={openChromeSetup}>
        <Puzzle size={14} aria-hidden className="text-flame" />
        <span className="max-[860px]:sr-only">{label}</span>
      </button>
    </Tip>
  )
}
