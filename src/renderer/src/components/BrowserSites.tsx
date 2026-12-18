import { useState } from 'react'
import type { BrowserInfo } from '@shared/protocol'
import { hub } from '@/lib/client'

/** Whether agents ask for each site in this browser, or use all of them but for the always-ask list. */
export function BrowserSites({ browser, disabled }: { browser: BrowserInfo['browsers'][number]; disabled: boolean }) {
  // Picked but not confirmed: an arrow key on the radios must not open every site.
  const [sure, setSure] = useState(false)
  const all = browser.sites === 'all'
  if (!browser.connected && !all) return null
  const pick = (next: 'ask' | 'all'): void => {
    if (next === 'all') return setSure(!all)
    setSure(false)
    if (all) hub.browserSites(browser.id, 'ask')
  }
  const name = `browser-sites-${browser.id}`
  const row = (id: 'ask' | 'all', label: string, hint: string, off: boolean) => (
    <label className="flex cursor-pointer items-start gap-3 rounded-[8px] px-2 py-1.5 transition-colors hover:bg-raise-2/60 has-[input:disabled]:cursor-default">
      <input type="radio" name={name} className="mt-0.5 h-4 w-4 flex-none accent-flame" disabled={off} checked={(id === 'all') === (all || sure)} onChange={() => pick(id)} aria-describedby={`${name}-${id}`} />
      <span className="min-w-0">
        <span className="block text-[13px] text-chalk">{label}</span>
        <span id={`${name}-${id}`} className="block text-[12px] leading-relaxed text-fog">
          {hint}
        </span>
      </span>
    </label>
  )
  return (
    <div className="flex flex-col gap-3">
      <fieldset disabled={disabled} className="flex flex-col gap-1">
        <legend className="mb-1 text-[13px] font-medium text-chalk">Which sites agents may use</legend>
        {row('ask', 'Ask for each site', 'A line asks you the first time it goes to a site.', false)}
        {row(
          'all',
          'Allow all sites',
          browser.canAllowAll || all
            ? 'Agents use any site you’re signed in to here, as you, without asking. Only the always-ask list still asks. Covers your own lines, not other profiles’.'
            : 'Press Reload on the Switchboard extension in chrome://extensions first. This version of it can’t check the always-ask list.',
          !browser.canAllowAll && !all
        )}
      </fieldset>
      {sure && !all && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-[8px] bg-raise-2/60 px-3 py-3" role="group" aria-label="Allow all sites?">
          <p className="min-w-[200px] flex-1 text-[13px] leading-relaxed text-chalk">Agents could read and act in your email, files and other accounts here without asking. Allow all sites?</p>
          <div className="flex gap-2">
            <button className="btn !h-8" onClick={() => setSure(false)}>
              Cancel
            </button>
            <button
              className="btn btn-primary !h-8"
              onClick={() => {
                hub.browserSites(browser.id, 'all')
                setSure(false)
              }}
            >
              Allow all sites
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

/** The list that asks even where all sites are allowed, one site or page per line. */
export function AlwaysAsk({ info, disabled }: { info: BrowserInfo; disabled: boolean }) {
  const [text, setText] = useState<string | null>(null)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  const save = async (list: string[] | null): Promise<void> => {
    const r = await hub.browserAlwaysAsk(list)
    if (!r) return
    setNote({ ok: r.id === 'ok', text: r.message ?? '' })
    if (r.id === 'ok') setText(null)
  }
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-[200px] flex-1">
          <div className="text-[13px] font-medium text-chalk">Always ask</div>
          <p className="text-[12px] leading-relaxed text-fog">
            {info.alwaysAsk.length} sites and pages that ask you even when all sites are allowed: signing in, passwords, payments and banks. Add your own bank.
          </p>
        </div>
        {text === null && (
          <button
            className="btn !h-8"
            disabled={disabled}
            onClick={() => {
              setNote(null)
              setText(info.alwaysAsk.join('\n'))
            }}
          >
            Edit list
          </button>
        )}
      </div>
      {text !== null && (
        <>
          <label htmlFor="always-ask" className="sr-only">
            Sites and pages that always ask, one per line
          </label>
          <textarea id="always-ask" className="field mono min-h-[200px] leading-relaxed" spellCheck={false} value={text} onChange={(e) => setText(e.target.value)} aria-describedby="always-ask-help" />
          <p id="always-ask-help" className="text-[12px] leading-relaxed text-fog">
            One per line. “paypal.com” covers everything under it, “github.com/settings” only those pages, and “*/login” that page on any site. Addresses that imitate a listed site ask too.
          </p>
          <div className="flex flex-wrap gap-2">
            <button className="btn btn-primary !h-8" onClick={() => void save(text.split('\n'))}>
              Save
            </button>
            <button
              className="btn !h-8"
              onClick={() => {
                setNote(null)
                setText(null)
              }}
            >
              Cancel
            </button>
            {info.alwaysAskEdited && (
              <button className="btn btn-ghost !h-8" onClick={() => void save(null)}>
                Back to the default list
              </button>
            )}
          </div>
        </>
      )}
      <p role="status" className={`text-[12px] leading-relaxed empty:hidden ${note?.ok ? 'text-fog' : 'text-danger'}`}>
        {note?.text}
      </p>
    </div>
  )
}
