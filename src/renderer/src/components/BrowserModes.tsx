import type { BrowserBlocked, BrowserInfo, BrowserMode } from '@shared/protocol'
import { hub } from '@/lib/client'

const MODES: { id: BrowserMode; name: string; hint: string }[] = [
  { id: 'auto', name: 'Automatic', hint: 'Direct wherever Chrome allows it, page scripts where another extension blocks it. The agent is told which one ran.' },
  { id: 'direct', name: 'Direct only', hint: 'Real clicks and keys, like your own, and screenshots while Chrome is minimized. Where another extension blocks it, the agent stops and tells you which one.' },
  { id: 'compatible', name: 'Compatible only', hint: 'Page scripts, with no debugging bar, next to any extension. Sites can tell it isn’t a person, and screenshots need the tab on screen.' }
]

/** How a connected browser takes agents' clicks and keys, and what is keeping Direct out of it. */
export function BrowserModes({ browser, disabled }: { browser: BrowserInfo['browsers'][number]; disabled: boolean }) {
  if (!browser.connected) return null
  if (!browser.mode) return <p className="text-[12px] leading-relaxed text-fog">To choose how agents click and type here, press Reload on the Switchboard extension in chrome://extensions.</p>
  return (
    <div className="flex flex-col gap-3">
      <fieldset disabled={disabled} className="flex flex-col gap-1">
        <legend className="mb-1 text-[13px] font-medium text-chalk">How agents click and type</legend>
        {MODES.map((m) => (
          <label key={m.id} className="flex cursor-pointer items-start gap-3 rounded-[8px] px-2 py-1.5 transition-colors hover:bg-raise-2/60 has-[input:disabled]:cursor-default">
            <input
              type="radio"
              name={`browser-mode-${browser.id}`}
              className="mt-0.5 h-4 w-4 flex-none accent-flame"
              checked={browser.mode === m.id}
              onChange={() => hub.browserMode(browser.id, m.id)}
              aria-describedby={`browser-mode-${browser.id}-${m.id}`}
            />
            <span className="min-w-0">
              <span className="block text-[13px] text-chalk">{m.name}</span>
              <span id={`browser-mode-${browser.id}-${m.id}`} className="block text-[12px] leading-relaxed text-fog">
                {m.hint}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      {browser.mode !== 'compatible' && browser.blocked && <Blocked blocked={browser.blocked} />}
    </div>
  )
}

function Blocked({ blocked }: { blocked: BrowserBlocked }) {
  const names = blocked.by.map((b) => b.name ?? `ID ${b.id}`)
  return (
    <div className="flex flex-col gap-1 rounded-[8px] bg-raise-2/60 px-3 py-2.5 text-[12px] leading-relaxed text-fog" role="status">
      <p className="text-[13px] text-chalk">
        {names.length ? new Intl.ListFormat('en', { type: 'conjunction' }).format(names) : 'Another extension'} blocked Direct{blocked.site ? ` on ${blocked.site.replace(/^https?:\/\//, '')}` : ''}
      </p>
      <p>
        Chrome doesn’t allow real input on a page that holds another extension’s frame. To allow it, open chrome://extensions, choose Details for {names.length > 1 ? 'each one' : 'it'}, and set Site access to “On click” or “On specific sites”. Then reload the page.
      </p>
    </div>
  )
}
