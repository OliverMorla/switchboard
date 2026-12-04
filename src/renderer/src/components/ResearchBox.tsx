import { useState } from 'react'
import { kindMeta } from '@shared/kinds'
import { openResearch } from '@/lib/lines'
import { useProfiles, useStore } from '@/lib/store'
import type { ResearchServerInfo } from '@shared/protocol'
import { Kbd } from './Kbd'

// Stable empty list for a selector (a fresh [] each time re-renders forever).
const NO_SERVERS: ResearchServerInfo[] = []

/**
 * Ctrl ⇧ R: ask a research question. It opens a Research line with the research MCP servers
 * (Settings → Research) and types the question in once the agent is ready.
 */
export function ResearchBox({ close }: { close: () => void }) {
  const agents = useStore((s) => s.agents)
  const profiles = useProfiles().filter((p) => kindMeta(p.kind, agents).agent)
  const defaultId = useStore((s) => s.defaultProfileId)
  const servers = useStore((s) => s.hub?.options.research.servers ?? NO_SERVERS)
  const admin = useStore((s) => !!s.me?.admin)
  const [question, setQuestion] = useState('')
  const [agent, setAgent] = useState(() => (profiles.some((p) => p.id === defaultId) ? defaultId : (profiles.find((p) => p.kind === 'claude') ?? profiles[0])?.id))
  const ready = servers.filter((s) => s.ready)

  const start = (): void => {
    const q = question.trim()
    if (!q) return
    close()
    void openResearch(q, agent, useStore.getState().focused)
  }

  return (
    <form
      className="flex flex-col"
      onSubmit={(e) => {
        e.preventDefault()
        start()
      }}
      onKeyDown={(e) => e.key === 'Escape' && close()}
    >
      <label htmlFor="research-q" className="sr-only">
        What should be researched?
      </label>
      <textarea
        id="research-q"
        autoFocus
        rows={3}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            start()
          }
        }}
        placeholder="What do you want to know? e.g. Which free MCP servers give agents academic search?"
        className="min-h-[96px] w-full resize-none border-0 border-b border-rail bg-transparent px-[18px] py-4 text-[15px] leading-relaxed text-chalk outline-none placeholder:text-smoke"
      />
      <div className="flex flex-col gap-4 px-[18px] py-4">
        {profiles.length > 1 && (
          <div role="radiogroup" aria-label="Agent" className="flex flex-wrap items-center gap-1.5">
            <span className="label mr-1.5">Agent</span>
            {profiles.map((p) => (
              <button key={p.id} type="button" role="radio" aria-checked={agent === p.id} className="chip" onClick={() => setAgent(p.id)}>
                {p.name}
              </button>
            ))}
          </div>
        )}
        <p className="text-[13px] leading-relaxed text-fog">
          {ready.length ? (
            <>
              With {ready.map((s) => s.name).join(', ')}, on top of the agent’s own web search. It saves a report with sources in Research.
            </>
          ) : (
            <>The agent uses its own web search and saves a report with sources in Research.</>
          )}{' '}
          {admin && (
            <button
              type="button"
              className="underline decoration-rail-2 underline-offset-2 hover:text-chalk"
              onClick={() => {
                close()
                useStore.setState({ settings: 'research' })
              }}
            >
              Choose tools
            </button>
          )}
        </p>
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto flex items-center gap-1.5 text-[12px] text-smoke">
            <Kbd s={{ a: 'research' }} /> opens this
          </span>
          <button type="button" className="btn btn-ghost" onClick={close}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!question.trim()}>
            Start research
          </button>
        </div>
      </div>
    </form>
  )
}
