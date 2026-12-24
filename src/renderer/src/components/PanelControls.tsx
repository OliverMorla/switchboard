import { FilePenLine, PanelLeft, UnfoldHorizontal } from 'lucide-react'
import { hasPanel, useBrowser } from '@/lib/browser'
import { hasEditor, openEditor, toggleEditor, unsaved, useEditor } from '@/lib/editor'
import { keys, type Shortcut } from '@/lib/shortcuts'
import { useStore } from '@/lib/store'
import { setView, useView } from '@/lib/view'
import { Tip } from './ui/tooltip'

/** The title bar's buttons for what's shown beside what, and the shortcuts that do the same. */
const hint = (s: Shortcut): string => keys(s).map((k) => (k === '⇧' ? 'Shift' : k)).join('+')

export const toggleRail = (): void => setView({ rail: !useView.getState().rail })

const panelOpen = (): boolean => (useEditor.getState().open && hasEditor()) || (useBrowser.getState().open && hasPanel())

/** Hides the lines so the panels have the whole width. With no panel open there'd be nothing left, so the editor opens. */
export function toggleLines(): void {
  if (useView.getState().lines) return setView({ lines: false })
  if (!panelOpen()) openEditor()
  else if (useEditor.getState().open) useEditor.setState({ focus: true })
  setView({ lines: true })
}

export function RailButton() {
  const hidden = useView((s) => s.rail)
  return (
    <Tip label={`${hidden ? 'Show' : 'Hide'} the sidebar (${hint({ a: 'rail' })})`}>
      <button className="icon-btn no-drag flex-none" aria-label="Sidebar" aria-pressed={!hidden} onClick={toggleRail}>
        <PanelLeft size={16} />
      </button>
    </Tip>
  )
}

/** Only while a panel is open and the lines are there to hide. */
export function LinesButton({ squeezed }: { squeezed: boolean }) {
  const hidden = useView((s) => s.lines)
  if (squeezed && !hidden) return null
  return (
    <Tip label={`${hidden ? 'Show the line' : 'Hide the line for full width'} (${hint({ a: 'wide' })})`}>
      <button className="icon-btn no-drag flex-none" aria-label="Full width" aria-pressed={hidden} data-on={hidden} onClick={toggleLines}>
        <UnfoldHorizontal size={16} />
      </button>
    </Tip>
  )
}

export function EditorButton() {
  const open = useEditor((s) => s.open)
  const mine = useStore((s) => `${s.hubId}${s.me?.id}`)
  const n = useEditor((s) => (mine ? unsaved(s).reduce((a, x) => a + x.files.length, 0) : 0))
  return (
    <Tip label={`${open ? 'Hide' : 'Show'} the file editor (${hint({ a: 'files' })})`}>
      <button
        className="icon-btn no-drag relative flex-none"
        aria-label={n ? `File editor, ${n} unsaved` : 'File editor'}
        aria-pressed={open}
        data-on={open}
        onClick={toggleEditor}
      >
        <FilePenLine size={16} />
        {n > 0 && !open && <span aria-hidden className="absolute top-[3px] right-[3px] h-[7px] w-[7px] rounded-full bg-flame shadow-[0_0_0_2px_var(--color-panel)]" />}
      </button>
    </Tip>
  )
}
