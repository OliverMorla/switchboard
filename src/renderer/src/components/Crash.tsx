import { Component, type ErrorInfo, type ReactNode } from 'react'
import { hub } from '@/lib/client'
import { desktop } from '@/lib/platform'

/** When drawing the window fails: say so and offer a way back, instead of leaving it blank. The lines run on in the hub. */
export class Crash extends Component<{ children: ReactNode }, { error?: Error }> {
  override state: { error?: Error } = {}

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  override componentDidCatch(e: Error, info: ErrorInfo): void {
    const text = `the window couldn't be drawn: ${e.stack ?? e.message}\nin${info.componentStack ?? ' ?'}`
    // The desktop app logs its windows' consoles; a phone or browser tells the hub.
    if (desktop) console.error(text)
    else hub.report(text)
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <main role="alert" className="flex min-h-full items-center justify-center p-6 sm:p-8">
        <div className="w-full max-w-[440px]">
          <h1 className="text-[1.375rem] leading-tight font-semibold tracking-[-0.02em] text-balance">Switchboard couldn’t draw this window.</h1>
          <p className="mt-3 text-[0.9375rem] leading-relaxed text-fog">Your lines are still running. Reload to get back to them. What went wrong is in the logs (Settings → About).</p>
          <p className="mt-4 max-h-32 overflow-auto rounded-[11px] bg-raise px-4 py-3 text-[0.8125rem] break-words text-fog">{error.message}</p>
          <button className="btn btn-primary mt-6" autoFocus onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </main>
    )
  }
}
