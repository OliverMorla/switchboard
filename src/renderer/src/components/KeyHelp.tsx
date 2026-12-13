import { useEffect } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { X } from 'lucide-react'
import { keys, type Shortcut } from '@/lib/shortcuts'
import { isDesktop, isMac } from '@/lib/platform'
import { useStore } from '@/lib/store'

const ease = [0.23, 1, 0.32, 1] as const

/** A row: what it does, and either a shortcut (keycaps come from the same table the app matches) or plain caps. */
type Row = [string, Shortcut | string[]]

/** Caps for "1–9" rows: the shortcut for 1 with its digit replaced. */
const range = (s: Shortcut): string[] => keys(s).map((k) => (k === '1' ? '1–9' : k))

const GROUPS: { title: string; rows: Row[] }[] = [
  {
    title: 'Lines',
    rows: [
      ['New line', { a: 'new' }],
      ['New general chat (no project)', { a: 'general' }],
      ['Research a question', { a: 'research' }],
      ['New line with agent 1–9', range({ a: 'profile', n: 1 })],
      ['Duplicate this line', { a: 'duplicate', fork: false }],
      ['Duplicate it with its conversation', { a: 'duplicate', fork: true }],
      ['Go to line 1–9', range({ a: 'goto', n: 1 })],
      ['Next / previous line', ['Ctrl', '(⇧)', 'Tab']]
    ]
  },
  {
    title: 'Find and open',
    rows: [
      ['Command palette', { a: 'palette' }],
      ['Open a project', { a: 'projects' }],
      ['Search history and chats', { a: 'history' }],
      ['Switch branch or worktree', { a: 'branch' }],
      ['Open the project in your editor', { a: 'editor' }]
    ]
  },
  {
    title: 'Agents together',
    rows: [
      ['Hand this work to another agent', { a: 'handoff' }],
      ['Message an agent (@…)', { a: 'mention' }],
      ['Activity and stop all', { a: 'activity' }]
    ]
  },
  {
    title: 'Window',
    rows: [
      ['Split pane', { a: 'split' }],
      ['Close pane', { a: 'closePane' }],
      ['File editor', { a: 'files' }],
      ['Hide the line, for the full width', { a: 'wide' }],
      ['Sidebar', { a: 'rail' }],
      ...(isDesktop ? [['Browser panel, and back to the line', { a: 'browser' }] as Row] : []),
      ['New window', { a: 'window' }],
      ['Settings', { a: 'settings' }],
      ['These shortcuts', { a: 'help' }]
    ]
  }
]

const IN_PANEL: Row[] = [
  ['Into the page, and back out', ['F6']],
  ['Address', [isMac ? '⌘' : 'Ctrl', 'L']],
  ['Reload', [isMac ? '⌘' : 'Ctrl', 'R']],
  ['Back / forward', isMac ? ['⌘', '[ ]'] : ['Alt', '← →']],
  ['Open a link in the other place', [isMac ? '⌘' : 'Ctrl', 'click']]
]

const IN_EDITOR: Row[] = [
  ['Save', [isMac ? '⌘' : 'Ctrl', 'S']],
  ['Go to file', [isMac ? '⌘' : 'Ctrl', 'P']],
  ['Find in the file', [isMac ? '⌘' : 'Ctrl', 'F']],
  ['Tab to the next control', ['Esc', 'Tab']]
]

function Caps({ k }: { k: Shortcut | string[] }) {
  const caps = Array.isArray(k) ? k : keys(k)
  return (
    <span className="kbd flex-none">
      {caps.map((c, i) => (
        <span key={i}>{c}</span>
      ))}
    </span>
  )
}

function Group({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <section>
      <h3 className="mb-1.5 text-[12px] font-medium text-fog">{title}</h3>
      <ul className="flex flex-col">
        {rows.map(([label, k]) => (
          <li key={label} className="flex min-h-8 items-center gap-3 py-1">
            <span className="min-w-0 flex-1 text-[13px] text-chalk">{label}</span>
            <Caps k={k} />
          </li>
        ))}
      </ul>
    </section>
  )
}

const voiceLabel = (k: string): string => (k === 'AltRight' ? (isMac ? 'Right ⌥' : 'Right Alt') : isMac ? 'Right ⌃' : 'Right Ctrl')

/** Every keyboard shortcut, in one sheet: F1, Ctrl+Alt+H (⌘/ on a Mac), the keyboard button or the palette. */
export function KeyHelp() {
  const open = useStore((s) => s.help)
  const voiceKey = useStore((s) => s.voiceKey)
  const close = (): void => useStore.setState({ help: false })
  useEffect(() => {
    if (!open) return
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', key, true)
    return () => window.removeEventListener('keydown', key, true)
  }, [open])

  const inLine: Row[] = [
    ['Go to the agent, as in any terminal', [isMac ? '⌃' : 'Ctrl', 'C D K W T']],
    ['Copy (when text is selected)', [isMac ? '⌘' : 'Ctrl', 'C']],
    ['New line in your message', ['⇧', '↵']],
    ...(voiceKey !== 'off' ? [['Hold to dictate', [voiceLabel(voiceKey)]] as Row] : [])
  ]

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="fixed inset-0 z-40 bg-[var(--sb-overlay)]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={close} />
          <div className="pointer-events-none fixed inset-0 z-50 grid place-items-center p-4">
            <motion.div
              role="dialog"
              aria-modal="true"
              aria-labelledby="keyhelp-title"
              className="pointer-events-auto flex max-h-[min(720px,calc(100vh-32px))] w-full max-w-[760px] flex-col overflow-hidden rounded-[14px] bg-panel shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)]"
              initial={{ opacity: 0, scale: 0.97, y: 6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
              transition={{ duration: 0.2, ease }}
            >
              <header className="flex items-center gap-2 px-6 pt-5 pb-3">
                <div className="min-w-0 flex-1">
                  <h2 id="keyhelp-title" className="text-[16px] font-semibold tracking-[-0.015em] text-balance">
                    Keyboard shortcuts
                  </h2>
                  <p className="text-[12px] text-smoke">
                    Open this anytime with <Caps k={['F1']} /> or <Caps k={{ a: 'help' }} />
                  </p>
                </div>
                <button className="icon-btn" aria-label="Close" autoFocus onClick={close}>
                  <X size={16} />
                </button>
              </header>
              <div className="grid min-h-0 grid-cols-1 gap-x-10 gap-y-6 overflow-y-auto px-6 pt-2 pb-6 sm:grid-cols-2">
                {GROUPS.map((g) => (
                  <Group key={g.title} {...g} />
                ))}
                <Group title="In a line" rows={inLine} />
                <Group title="In the file editor" rows={IN_EDITOR} />
                {isDesktop && <Group title="In the browser panel" rows={IN_PANEL} />}
              </div>
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>
  )
}
