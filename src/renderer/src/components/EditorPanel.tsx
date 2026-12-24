import '../editor.css'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { AnimatePresence, m } from 'motion/react'
import { Check, FileQuestion, FileX2, FolderTree, RotateCw, X } from 'lucide-react'
import { baseName, dirName, MAX_EDIT } from '@shared/files'
import { languageName } from '@/lib/code'
import { hideEditor, lineOf, setEditor, spaceKey, useEditor, type Tab } from '@/lib/editor'
import { closeTab, ensureSpace, focusText, look, mount, openFile, refreshTree, reload, save, takeFocus } from '@/lib/editorFiles'
import { isMac } from '@/lib/platform'
import { useStore } from '@/lib/store'
import { EDITOR } from '@/lib/view'
import { EditorTree } from './EditorTree'
import { bytes } from './Files'
import { Kbd } from './Kbd'
import { Resizer } from './Resizer'
import { Tip } from './ui/tooltip'

/** Below this, the folder and the file take turns instead of sitting side by side. */
const BOTH = 520
const MOD = isMac ? '⌘' : 'Ctrl+'

/** Files of the line's folder, beside the lines. Everything with CodeMirror in it loads with this. */
export default function EditorPanel({ width, max, fill }: { width: number; max: number; fill: boolean }) {
  const [dragged, setDragged] = useState<number | null>(null)
  const w = fill ? width : Math.min(max, dragged ?? width)
  const focusedKey = useStore((s) => {
    const l = s.sessions[s.panes[s.focused] ?? '']
    return l ? spaceKey(l) : null
  })
  const elsewhere = useEditor((s) => s.elsewhere)
  const k = elsewhere ?? focusedKey

  return (
    <>
      {!fill && (
        <div className="flex w-2 flex-none justify-center">
          <Resizer
            label="File editor width"
            side="right"
            width={w}
            min={EDITOR.min}
            max={max}
            initial={EDITOR.initial}
            onMove={setDragged}
            onDone={(v) => {
              setDragged(null)
              setEditor({ width: v })
            }}
          />
        </div>
      )}
      <aside data-editor className="pane ed" style={fill ? { flex: 1 } : { flex: 'none', width: w }} aria-label="File editor">
        {k ? <Space key={k} k={k} both={w >= BOTH} /> : <NoFolder />}
      </aside>
    </>
  )
}

function NoFolder() {
  return (
    <>
      <div className="ed-bar justify-end">
        <CloseButton />
      </div>
      <Notice title="No folder to show">Open a line in a project. Its files show up here.</Notice>
    </>
  )
}

const CloseButton = () => (
  <Tip label="Hide the file editor. Unsaved edits stay.">
    <button className="icon-btn" aria-label="Hide the file editor" onClick={hideEditor}>
      <X size={15} />
    </button>
  </Tip>
)

function Space({ k, both }: { k: string; both: boolean }) {
  const space = useEditor((s) => s.spaces[k])
  const closing = useEditor((s) => s.closing)
  const visiting = useEditor((s) => s.elsewhere === k)
  const treeOn = useEditor((s) => s.tree)
  const online = useStore((s) => s.conn === 'open')
  const watching = useStore((s) => s.windowFocused)
  const lineId = useStore(() => lineOf(k)?.id)
  const working = useStore((s) => !!lineId && s.sessions[lineId]?.state === 'working')
  // With room for one, the folder shows until a file is picked, and again when you ask for it.
  const [browse, setBrowse] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const active = space?.active ?? null
  const tab = space?.tabs.find((t) => t.path === active)
  const tree = both ? treeOn : browse || !tab

  useEffect(() => ensureSpace(k), [k, lineId])
  // The folder, read when it's first shown, and again when the agent has finished changing things.
  useEffect(() => {
    if (online && lineId && !working) refreshTree(k)
  }, [k, online, lineId, working])

  // Agents edit the same files: the one on screen is checked while you're here to see it.
  useEffect(() => {
    if (!active || !watching || !online) return
    void look(k, active)
    const t = setInterval(() => void look(k, active), 4000)
    return () => clearInterval(t)
  }, [k, active, watching, online, working])

  const goToFile = useCallback(() => {
    // At once, so the next letter typed lands in the field and not in the file.
    flushSync(() => (both ? setEditor({ tree: true }) : setBrowse(true)))
    const f = box.current?.querySelector<HTMLInputElement>('[data-go-to-file]')
    f?.focus()
    f?.select()
  }, [both])
  // Opened with nothing in it: start by finding a file.
  useEffect(() => {
    // (Outside React's own commit, which flushSync can't be part of.)
    if (!tab && takeFocus()) queueMicrotask(goToFile)
  }, [tab, goToFile])

  const onKeyDown = (e: React.KeyboardEvent): void => {
    if (!(isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) || e.altKey || e.shiftKey) return
    if (e.code === 'KeyS') {
      e.preventDefault()
      if (active) void save(k, active)
    } else if (e.code === 'KeyP') {
      e.preventDefault()
      goToFile()
    }
  }

  if (!space) return <div className="ed-bar justify-end"><CloseButton /></div>
  return (
    <div ref={box} className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      <div className="ed-bar">
        <Tip label={tree ? 'Hide the folder' : 'Show the folder'}>
          <button
            className="icon-btn flex-none"
            aria-label="Folder"
            aria-pressed={tree}
            data-on={tree}
            disabled={!both && !tab}
            onClick={() => (both ? setEditor({ tree: !treeOn }) : setBrowse((v) => !v))}
          >
            <FolderTree size={15} />
          </button>
        </Tip>
        <Tabs k={k} tabs={space.tabs} active={active} onPick={() => setBrowse(false)} />
        {tab?.dirty && closing !== tab.path && (
          <Tip label={`Save (${MOD}S)`}>
            <button className="btn btn-primary flex-none !h-7 !px-2.5 !text-ui" disabled={tab.saving} onClick={() => void save(k, tab.path)}>
              {tab.saving ? 'Saving…' : 'Save'}
            </button>
          </Tip>
        )}
        <CloseButton />
      </div>
      <div className="flex min-h-0 flex-1">
        {tree && <EditorTree k={k} name={space.name} active={active} full={!both} onPick={() => setBrowse(false)} />}
        {(both || !tree) && (
          <div className="flex min-w-0 flex-1 flex-col">
            <AnimatePresence initial={false}>
              {tab && closing === tab.path && <AskClose key="close" k={k} path={tab.path} />}
              {tab && closing !== tab.path && tab.clash && <AskClash key="clash" k={k} tab={tab} />}
            </AnimatePresence>
            {tab ? <Contents k={k} tab={tab} /> : <Nothing goToFile={goToFile} />}
            {tab && <Foot tab={tab} from={visiting ? space.name : undefined} />}
          </div>
        )}
      </div>
    </div>
  )
}

function Tabs({ k, tabs, active, onPick }: { k: string; tabs: Tab[]; active: string | null; onPick: () => void }) {
  const strip = useRef<HTMLUListElement>(null)
  useEffect(() => {
    // Also when the panel gets narrower: the file you're in keeps its tab in sight.
    const ro = new ResizeObserver(() => strip.current?.querySelector('[data-on=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    ro.observe(strip.current!)
    return () => ro.disconnect()
  }, [active, tabs.length])
  return (
    <nav className="flex min-w-0 flex-1" aria-label="Open files">
      <ul ref={strip} className="ed-tabs">
        {tabs.map((t) => {
          const name = baseName(t.path)
          const twin = tabs.some((o) => o !== t && baseName(o.path) === name)
          return (
            <li
              key={t.path}
              className="ed-tab"
              data-on={t.path === active}
              onAuxClick={(e) => e.button === 1 && closeTab(k, t.path)}
            >
              <Tip label={t.path}>
                <button
                  aria-current={t.path === active || undefined}
                  onClick={() => {
                    onPick()
                    openFile(k, t.path)
                  }}
                >
                  <span className="truncate">{name}</span>
                  {twin && <span className="truncate text-meta text-smoke">{baseName(dirName(t.path)) || 'top'}</span>}
                  {t.dirty && <span className="sr-only">, unsaved</span>}
                </button>
              </Tip>
              <Tip label="Close">
                <button className="ed-x" data-dirty={!!t.dirty} aria-label={`Close ${name}`} onClick={() => closeTab(k, t.path)}>
                  <X size={13} aria-hidden />
                  {t.dirty && <span className="ed-dot" aria-hidden />}
                </button>
              </Tip>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}

function Contents({ k, tab }: { k: string; tab: Tab }) {
  const name = baseName(tab.path)
  if (tab.state === 'text') return <Code key={tab.path} k={k} path={tab.path} />
  if (tab.state === 'loading')
    return (
      <div className="flex flex-1 flex-col gap-3 p-5 pl-12" aria-busy="true" aria-label={`Opening ${name}`}>
        {[46, 62, 38, 55, 30].map((w) => (
          <span key={w} className="h-3 animate-pulse rounded bg-raise-2 motion-reduce:animate-none" style={{ width: `${w}%` }} />
        ))}
      </div>
    )
  const again = (
    <button className="btn" onClick={() => openFile(k, tab.path)}>
      <RotateCw size={13} aria-hidden /> Try again
    </button>
  )
  if (tab.state === 'binary')
    return (
      <Notice icon={<FileQuestion size={20} aria-hidden />} title={`${name} isn’t text`}>
        It’s {bytes(tab.size ?? 0)} of something this editor can’t change without damaging it.
      </Notice>
    )
  if (tab.state === 'big')
    return (
      <Notice icon={<FileQuestion size={20} aria-hidden />} title={`${name} is too big to edit here`}>
        It’s {bytes(tab.size ?? 0)}. This editor opens files up to {MAX_EDIT / 1024 / 1024} MB.
      </Notice>
    )
  if (tab.state === 'gone')
    return (
      <Notice icon={<FileX2 size={20} aria-hidden />} title={`${name} isn’t there anymore`} action={again}>
        It was moved or deleted.
      </Notice>
    )
  return (
    <Notice icon={<FileX2 size={20} aria-hidden />} title={`${name} didn’t open`} action={again}>
      It may be outside this project’s folder, or the computer didn’t answer.
    </Notice>
  )
}

function Code({ k, path }: { k: string; path: string }) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const off = mount(host.current!, k, path)
    if (takeFocus()) focusText()
    return off
  }, [k, path])
  return <div ref={host} className="ed-code" />
}

function Nothing({ goToFile }: { goToFile: () => void }) {
  return (
    <Notice
      title="Pick a file"
      action={
        <button className="btn" onClick={goToFile}>
          Go to file
        </button>
      }
      foot={
        <>
          <Kbd s={{ a: 'files' }} className="[&>span]:!text-fog" /> <span className="ml-1">shows and hides this editor.</span>
        </>
      }
    >
      Choose one from the folder, or find it by name.
    </Notice>
  )
}

function Notice({ icon, title, children, action, foot }: { icon?: React.ReactNode; title: string; children: React.ReactNode; action?: React.ReactNode; foot?: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col justify-center overflow-y-auto p-6">
      <div className="mx-auto w-full max-w-[300px]">
        {icon && <span className="mb-3 block text-smoke">{icon}</span>}
        <h2 className="text-title font-semibold tracking-[-0.01em] break-words text-balance">{title}</h2>
        <p className="mt-1.5 text-ui leading-relaxed text-fog">{children}</p>
        {action && <div className="mt-5 flex">{action}</div>}
        {foot && <p className="mt-5 text-meta text-fog">{foot}</p>}
      </div>
    </div>
  )
}

/** A question over the file. The answers are the only way on: Escape never picks one that loses edits. */
function Ask({ label, text, children, asks, onEscape }: { label: string; text: React.ReactNode; children: React.ReactNode; /** It takes the keyboard; otherwise it's only announced, so typing goes on. */ asks?: boolean; onEscape?: () => void }) {
  return (
    <m.div
      className="ed-ask"
      role={asks ? 'alertdialog' : 'group'}
      aria-label={label}
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: 'auto' }}
      exit={{ opacity: 0, height: 0, transition: { duration: 0.12 } }}
      transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || !onEscape) return
        e.stopPropagation()
        onEscape()
      }}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
        <p role={asks ? undefined : 'alert'} className="min-w-[180px] flex-1 text-ui leading-snug text-chalk">{text}</p>
        <div className="flex flex-wrap gap-1.5">{children}</div>
      </div>
    </m.div>
  )
}
const small = '!h-7 !px-2.5 !text-ui'

function AskClose({ k, path }: { k: string; path: string }) {
  const name = baseName(path)
  const keep = (): void => {
    useEditor.setState({ closing: null })
    focusText()
  }
  return (
    <Ask label={`Save ${name}?`} text={`Save your changes to ${name}?`} asks onEscape={keep}>
      <button className={`btn btn-ghost ${small}`} onClick={keep}>
        Cancel
      </button>
      <button className={`btn ${small}`} onClick={() => closeTab(k, path, true)}>
        Don’t save
      </button>
      <button
        autoFocus
        className={`btn btn-primary ${small}`}
        onClick={() =>
          void save(k, path).then((ok) => {
            if (ok) closeTab(k, path, true)
            // Not saved: the reason is on screen, and so is the file.
            else useEditor.setState({ closing: null })
          })
        }
      >
        Save
      </button>
    </Ask>
  )
}

function AskClash({ k, tab }: { k: string; tab: Tab }) {
  const name = baseName(tab.path)
  const gone = tab.clash!.version === null
  // Back to the text, unless you went somewhere else while it was saving.
  const done = (): void => void ((document.activeElement === document.body || document.activeElement?.closest('.ed-ask')) && focusText())
  return (
    <Ask
      label={`${name} changed on disk`}
      text={gone ? `${name} was deleted while you were editing it.` : <>{name} changed on disk while you were editing it. Reload drops your edits; Overwrite replaces the file with them.</>}
    >
      {gone ? (
        <button className={`btn ${small}`} onClick={() => closeTab(k, tab.path, true)}>
          Drop my edits
        </button>
      ) : (
        <button className={`btn ${small}`} onClick={() => void reload(k, tab.path).then(done)}>
          Reload
        </button>
      )}
      <button className={`btn ${small}`} disabled={tab.saving} onClick={() => void save(k, tab.path, true).then(done)}>
        {gone ? 'Save it again' : 'Overwrite'}
      </button>
    </Ask>
  )
}

const ENC = { utf8: 'UTF-8', utf8bom: 'UTF-8 BOM', utf16le: 'UTF-16' }
const EOL = { lf: 'LF', crlf: 'CRLF', mixed: 'Mixed line ends' }

/** Where the file is and how it's written. Says "Saved" for a moment when it was. */
function Foot({ tab, from }: { tab: Tab; /** Another project's folder than the line's: said, as two .env files look alike. */ from?: string }) {
  const [saved, setSaved] = useState(false)
  const was = useRef(tab)
  useEffect(() => {
    const before = was.current
    was.current = tab
    if (before.path !== tab.path) return setSaved(false)
    if (!before.saving || tab.saving || tab.clash || before.version === tab.version) return
    setSaved(true)
  }, [tab])
  useEffect(() => {
    if (!saved) return
    const t = setTimeout(() => setSaved(false), 2200)
    return () => clearTimeout(t)
  }, [saved])
  return (
    <div className="ed-foot">
      <span className="min-w-0 flex-1 truncate" title={tab.path}>
        {from && <span className="font-medium text-chalk">{from}/</span>}
        {tab.path}
      </span>
      <span role="status" className="flex flex-none items-center gap-1 text-success-ink empty:hidden">
        {saved && !tab.dirty && (
          <>
            <Check size={12.5} aria-hidden /> Saved
          </>
        )}
      </span>
      {tab.state === 'text' && (
        <>
          {tab.readOnly && <span className="flex-none text-fog">Read-only</span>}
          {tab.eol !== 'lf' && <span className="flex-none">{EOL[tab.eol!]}</span>}
          {tab.enc !== 'utf8' && <span className="flex-none">{ENC[tab.enc!]}</span>}
          <span className="flex-none">{languageName(tab.path)}</span>
        </>
      )}
    </div>
  )
}
