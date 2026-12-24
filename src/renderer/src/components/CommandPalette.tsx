import { useEffect, useRef, useState } from 'react'
import { Command, defaultFilter } from 'cmdk'
import { AnimatePresence, m, useIsPresent } from 'motion/react'
import { Activity as ActivityIcon, AppWindow, ArrowLeft, ArrowRightLeft, AtSign, Code, Columns2, FilePenLine, FolderCog, FolderGit2, Gamepad2, Gauge, GitBranch, Hammer, History as HistoryIcon, LogOut, Keyboard, MessageCircle, MessagesSquare, Inbox as InboxIcon, ListChecks, MonitorUp, Puzzle, Telescope, MonitorSmartphone, Moon, OctagonX, PanelLeft, Pause, Play, Power, RefreshCw, RotateCcw, ScreenShare, Settings, SquareTerminal, Sun, TriangleAlert, Type, Undo2, UnfoldHorizontal, X, ShieldCheck, Zap } from 'lucide-react'
import { openActivity } from './Activity'
import { openBranchPicker } from './BranchPicker'
import { toggleTheme, useTheme } from '@/lib/theme'
import type { PerfOn, Project, SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { openInEditor, useEditors, usePreferredEditor } from '@/lib/editors'
import { contextName, lineContext, openGeneral, openLine, openProject, projectScore, remoteHint, targetLabel, targets, useProjectList } from '@/lib/lines'
import { MODE_NAME, pickMode, useHasModes, useModesOn } from '@/lib/modes'
import { kindMeta, parseMention } from '@shared/kinds'
import { openScreen } from '@/lib/screenWindow'
import { hasPanel, openLink, togglePanelFocus } from '@/lib/browser'
import { hasEditor, toggleEditor } from '@/lib/editor'
import { useRepo } from '@/lib/repo'
import { useSshHosts } from '@/lib/ssh'
import { toggleLines, toggleRail } from './PanelControls'
import { ago, isMac, isTouch } from '@/lib/platform'
import { closePane, effectiveFont, setFontSize, showSession, splitPane, toast, useProfiles, useSessions, useStore, type PaletteMode } from '@/lib/store'
import { openRemoved } from './Removed'
import { resumeAll } from './GroupMemory'
import { openWsl, useCanWsl } from '@/lib/wsl'
import { openDrops, openSendTo } from '@/lib/drops'
import { Kbd } from './Kbd'
import { ResearchBox } from './ResearchBox'
import { Lamp, SessionLamp, STATE_TEXT } from './Lamp'
import { Tip } from './ui/tooltip'
import { chromeState, openChromeSetup, openGuide } from '@/lib/guide'

const HISTORY = 'this text in the history: '
const WSL_DOWN = 'wsl is not answering'

/** What each mode answers to in the palette. */
const PALETTE_WORDS: Record<PerfOn, string> = { game: 'gaming game fps boost', focus: 'focus coding gaming both close chrome discord vpn', work: 'work agent awake', night: 'night overnight quiet fans cool sleep eco low power' }

export function CommandPalette() {
  const mode = useStore((s) => s.palette)
  const close = (): void => useStore.setState({ palette: null })
  // Opened by keyboard many times a day, so it's quick: a short scale and fade in from just above where
  // it lands, and quicker still out. Typing never waits for it; the field has focus from the first frame.
  // Each opening is a palette of its own: one opened while the last is still fading out starts fresh
  // (its field focused) beside it, instead of reviving the one on its way out.
  const opened = useRef(0)
  const was = useRef(false)
  if (!!mode && !was.current) opened.current++
  was.current = !!mode
  return <AnimatePresence>{mode && <Shell key={opened.current} mode={mode} close={close} />}</AnimatePresence>
}

function Shell({ mode, close }: { mode: PaletteMode; close: () => void }) {
  // While it fades out it's out of reach (inert): the next key goes to what's below, not to the old field.
  const present = useIsPresent()
  return (
    <m.div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[var(--sb-overlay)] px-4 pt-[12vh] split:!pt-3 backdrop-blur-[2px]"
      inert={!present}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: { duration: 0.14, ease: 'easeOut' } }}
      exit={{ opacity: 0, transition: { duration: 0.1, ease: 'easeIn' } }}
      onMouseDown={(e) => e.target === e.currentTarget && close()}
    >
      <m.div
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        className="w-full max-w-[620px] origin-top overflow-hidden rounded-[14px] bg-raise shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)]"
        initial={{ opacity: 0, scale: 0.97, y: -6 }}
        animate={{ opacity: 1, scale: 1, y: 0, transition: { duration: 0.16, ease: [0.23, 1, 0.32, 1] } }}
        exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.1, ease: 'easeIn' } }}
      >
        {mode === 'research' ? <ResearchBox close={close} /> : <Palette key={mode} mode={mode} close={close} />}
      </m.div>
    </m.div>
  )
}

function Palette({ mode, close }: { mode: PaletteMode; close: () => void }) {
  const theme = useTheme()
  const focusedLine = useStore((st) => (st.panes[st.focused] ? st.sessions[st.panes[st.focused]!] : undefined))
  const anyLive = useStore((st) => Object.values(st.sessions).some((x) => x.state !== 'exited'))
  const profiles = useProfiles()
  const agents = useStore((s) => s.agents)
  const sessions = useSessions()
  const projects = useProjectList()
  const scanning = useStore((s) => !!s.projects?.scanning)
  const focusedId = useStore((s) => s.panes[s.focused])
  const focused = useStore((s) => (focusedId ? s.sessions[focusedId] : undefined))
  const local = useStore((s) => s.hub?.local)
  const defaultName = useStore((s) => s.profiles.find((p) => p.id === s.defaultProfileId)?.name ?? 'default line')
  const [search, setSearch] = useState(mode === 'mention' ? '@' : mode === 'continue' ? 'Continue in ' : '')
  const [value, setValue] = useState('')
  const [pick, setPick] = useState<Project | null>(null)
  const editors = useEditors()
  const editor = usePreferredEditor()
  const me = useStore((s) => s.me)
  const many = useStore((s) => s.people.length > 1)
  const host = useStore((s) => s.hub)
  const modes = useHasModes()
  const modesOn = useModesOn()
  const sshHosts = useSshHosts()
  const canWsl = useCanWsl()
  const repo = useRepo(focusedId ?? '', !!focusedId)
  // A WSL project can open on Windows itself too (Claude in Chrome, Windows-only tools).
  const winToo = useStore((s) => s.hub?.platform === 'win32' && (s.hub?.api ?? 1) >= 13)

  // Refresh the project list when it's more than a minute old.
  useEffect(() => hub.scanProjects(60_000), [])

  // Every hook comes before the early returns below: React needs the same ones on every render.
  const wslDown = useStore((s) => !!s.projects?.wslError)

  if (pick) return <AgentPicker project={pick} back={() => setPick(null)} close={close} />
  if (search.trimStart().startsWith('@')) return <Mention search={search} setSearch={setSearch} close={close} />

  const run = (fn: () => void) => () => {
    close()
    fn()
  }
  const onlyProjects = mode === 'projects'
  const mixed = new Set(projects.map((p) => p.where)).size > 1
  const shown = onlyProjects || search ? projects : projects.slice(0, 4)
  const here = contextName()

  // cmdk reports the highlighted item by value; map values back to projects for ⇧↵.
  const byValue = new Map<string, Project>()
  const projectItems = shown.flatMap((p, i) => {
    const v = `project ${p.name} ${p.stack ?? ''} ${p.branch ?? ''} ${p.where} ·${i}`
    byValue.set(v, p)
    const item = (
      <ProjectItem
        key={p.id}
        value={v}
        p={p}
        mixed={mixed}
        lines={sessions.filter((s) => s.project?.id === p.id && s.state !== 'exited')}
        onSelect={run(() => void openProject(p.id))}
      />
    )
    // Once you're searching, a WSL project also offers itself on Windows, right under it.
    if (!winToo || p.where !== 'wsl' || !search.trim()) return [item]
    return [
      item,
      <Command.Item key={`${p.id}:win`} value={`project ${p.name} on windows win local chrome ${p.where} ·${i}w`} onSelect={run(() => void openProject(p.id, undefined, undefined, 'local'))}>
        <AppWindow size={15} />
        <span className="flex min-w-0 flex-1 items-center gap-2">
          <span className="truncate">{p.name}</span>
          <span className="text-smoke">on Windows</span>
        </span>
        <span className="text-meta text-smoke">Same folder, Windows line</span>
      </Command.Item>
    ]
  })
  const onProject = byValue.get(value)

  return (
    <Command
      label={onlyProjects ? 'Open a project' : 'Command palette'}
      // Searching the history is there for any text, but after what the text names: Enter runs that.
      filter={(v, q, words) => (v.startsWith(HISTORY) || v === WSL_DOWN ? 1e-6 : defaultFilter(v, q, words))}
      loop
      value={value}
      onValueChange={setValue}
      onKeyDown={(e) => {
        if (e.key === 'Escape') close()
        if (e.key === 'Enter' && e.shiftKey && onProject) {
          e.preventDefault()
          setPick(onProject)
        }
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && onProject && editor) {
          e.preventDefault()
          close()
          openInEditor({ projectId: onProject.id }, editor.id)
        }
      }}
    >
      <Command.Input
        autoFocus
        value={search}
        onValueChange={setSearch}
        placeholder={onlyProjects ? 'Open a project…' : 'Search lines, projects and commands…'}
      />
      <Command.List>
        <Command.Empty>
          {onlyProjects
            ? projects.length
              ? 'No project matches.'
              : scanning
                ? 'Looking for projects…'
                : 'No projects found. Add a folder in Settings → Projects.'
            : 'Nothing matches. Try an agent, a project or "split".'}
        </Command.Empty>

        {onlyProjects ? (
          <Command.Group heading={scanning && !projects.length ? 'Projects · scanning' : `Projects · ${projects.length}`}>{projectItems}</Command.Group>
        ) : (
          <>
            {sessions.length > 0 && (
              <Command.Group heading="Go to">
                {sessions.map((s, i) => (
                  <Command.Item key={s.id} value={`go ${s.title} ${s.kind} ${s.project?.name ?? ''} ${s.id}`} onSelect={run(() => showSession(s.id))}>
                    <span className="grid w-4 place-items-center">
                      <SessionLamp id={s.id} size={8} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {s.title}
                      {s.project && s.project.name !== s.title && <span className="text-smoke"> · {s.project.name}</span>}
                    </span>
                    <span className={`text-meta ${s.state === 'waiting' ? 'text-flame' : 'text-smoke'}`}>{s.paused ? 'Paused' : STATE_TEXT[s.state]}</span>
                    {i < 9 && <Kbd s={{ a: 'goto', n: i + 1 }} />}
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {projects.length > 0 && (
              <Command.Group heading="Projects">
                {projectItems}
                {!search && projects.length > shown.length && (
                  <Command.Item value="all projects browse open project" onSelect={() => useStore.setState({ palette: 'projects' })}>
                    <FolderGit2 size={15} />
                    <span className="flex-1 text-fog">All {projects.length} projects…</span>
                    <Kbd s={{ a: 'projects' }} />
                  </Command.Item>
                )}
              </Command.Group>
            )}

            <Command.Group heading={here ? `Open a line in ${here}` : 'Open a line'}>
              {profiles.map((p, i) => (
                <Command.Item key={p.id} value={`new open ${p.name} ${p.command}`} onSelect={run(() => void openLine(p.id))}>
                  <span className="grid w-4 place-items-center">
                    <Lamp color={p.color} size={8} />
                  </span>
                  <span className="flex-1">{p.name}</span>
                  {i < 9 && <Kbd s={{ a: 'profile', n: i + 1 }} />}
                </Command.Item>
              ))}
            </Command.Group>

            {sshHosts.length > 0 && (
              <Command.Group heading="Other computers">
                {sshHosts.map((h) => (
                  <Command.Item key={`${h.where}:${h.host}`} value={`terminal on ssh remote computer ${h.host} ${h.where}`} onSelect={run(() => void hub.openSsh(h))}>
                    <SquareTerminal size={15} className="text-smoke" />
                    <span className="flex-1">Terminal on {h.host}</span>
                    {sshHosts.some((x) => x.host === h.host && x.where !== h.where) && <span className="text-meta text-smoke">{h.where === 'wsl' ? 'from WSL' : 'from Windows'}</span>}
                  </Command.Item>
                ))}
              </Command.Group>
            )}

            {here !== 'General' && (
              <Command.Group heading="General · no project">
                <Command.Item value="general chat ask question no project" onSelect={run(() => void openGeneral())}>
                  <MessageCircle size={15} className="text-smoke" />
                  <span className="flex-1">New general chat</span>
                  <Kbd s={{ a: 'general' }} />
                </Command.Item>
                <Command.Item value="research deep search sources report papers docs web" onSelect={() => useStore.setState({ palette: 'research' })}>
                  <Telescope size={15} className="text-smoke" />
                  <span className="flex-1">Research…</span>
                  <Kbd s={{ a: 'research' }} />
                </Command.Item>
                {/* Each agent too, once you're typing ("general codex"), so the list stays short. */}
                {search.trim() &&
                  profiles
                    .filter((p) => kindMeta(p.kind, agents).agent)
                    .map((p) => (
                      <Command.Item key={p.id} value={`general chat ask research ${p.name} ${p.command}`} onSelect={run(() => void openGeneral(p.id))}>
                        <span className="grid w-4 place-items-center">
                          <Lamp color={p.color} size={8} />
                        </span>
                        <span className="flex-1">General chat with {p.name}</span>
                      </Command.Item>
                    ))}
              </Command.Group>
            )}

            <Command.Group heading="Layout">
              <Command.Item value="split pane" onSelect={run(splitPane)}>
                <Columns2 size={15} />
                <span className="flex-1">Split pane</span>
                <Kbd s={{ a: 'split' }} />
              </Command.Item>
              <Command.Item value="close pane" onSelect={run(() => closePane())}>
                <X size={15} />
                <span className="flex-1">Close pane</span>
                <Kbd s={{ a: 'closePane' }} />
              </Command.Item>
              {hasEditor() && (
                <>
                  <Command.Item value="file editor edit files env ide code" onSelect={run(toggleEditor)}>
                    <FilePenLine size={15} />
                    <span className="flex-1">File editor</span>
                    <Kbd s={{ a: 'files' }} />
                  </Command.Item>
                  <Command.Item value="hide line full width wide focus show line" onSelect={run(toggleLines)}>
                    <UnfoldHorizontal size={15} />
                    <span className="flex-1">Hide or show the line</span>
                    <Kbd s={{ a: 'wide' }} />
                  </Command.Item>
                  <Command.Item value="hide sidebar show sidebar" onSelect={run(toggleRail)}>
                    <PanelLeft size={15} />
                    <span className="flex-1">Hide or show the sidebar</span>
                    <Kbd s={{ a: 'rail' }} />
                  </Command.Item>
                </>
              )}
              {repo && (
                <Command.Item value={`open git repository on ${repo.name} repo remote web`} onSelect={run(() => openLink(repo.url))}>
                  <FolderGit2 size={15} />
                  <span className="flex-1">Open on {repo.name}</span>
                </Command.Item>
              )}
              {hasPanel() && (
                <Command.Item value="browser panel web page localhost dev server preview" onSelect={run(() => togglePanelFocus())}>
                  <AppWindow size={15} />
                  <span className="flex-1">Browser panel</span>
                  <Kbd s={{ a: 'browser' }} />
                </Command.Item>
              )}
              <Command.Item value="bigger text font size increase" onSelect={run(() => setFontSize(effectiveFont() + 1))}>
                <Type size={15} />
                <span className="flex-1">Bigger text</span>
              </Command.Item>
              <Command.Item value="smaller text font size decrease" onSelect={run(() => setFontSize(effectiveFont() - 1))}>
                <Type size={13} />
                <span className="flex-1">Smaller text</span>
              </Command.Item>
            </Command.Group>

            {focused && focused.state !== 'exited' && !focused.ssh && (
              <Command.Group heading={`Hand ${focused.title} to`}>
                {targets(focused)
                  .slice(0, 5)
                  .map((t) => {
                    const l = targetLabel(t)
                    return (
                      <Command.Item key={t.name} value={`continue hand over handoff ${l.name} ${l.hint}`} onSelect={run(() => hub.continueTo(focused.id, t.name))}>
                        <ArrowRightLeft size={15} />
                        <span className="flex-1">Continue in {l.name}</span>
                        <span className="text-meta text-smoke">{l.hint}</span>
                      </Command.Item>
                    )
                  })}
                <Command.Item value="message send @ another line agent" onSelect={() => setSearch('@')}>
                  <AtSign size={15} />
                  <span className="flex-1">Message another line</span>
                  <span className="kbd">
                    <span>@</span>
                  </span>
                </Command.Item>
              </Command.Group>
            )}

            {focused && (
              <Command.Group heading={focused.title}>
                <Command.Item value="restart line" onSelect={run(() => hub.restart(focused.id))}>
                  <RotateCcw size={15} />
                  <span className="flex-1">Restart line</span>
                </Command.Item>
                {(focused.ssh ? [] : editors).map((ed) => (
                  <Command.Item key={ed.id} value={`open in editor ide ${ed.name}`} onSelect={run(() => openInEditor({ sessionId: focused.id }, ed.id))}>
                    <Code size={15} />
                    <span className="flex-1">Open in {ed.name}</span>
                    {ed.id === editor?.id && <Kbd s={{ a: 'editor' }} />}
                  </Command.Item>
                ))}
                {focused.state !== 'exited' &&
                  // An agent pauses: the same memory back, and a message or Enter picks it up again.
                  (focused.resumable && (host?.api ?? 1) >= 4 ? (
                    <Command.Item value="pause line end kill stop free memory" onSelect={run(() => hub.pause(focused.id))}>
                      <Pause size={15} />
                      <span className="flex-1">Pause line</span>
                    </Command.Item>
                  ) : (
                    <Command.Item value="end line kill stop" onSelect={run(() => hub.kill(focused.id))}>
                      <Power size={15} />
                      <span className="flex-1">End line</span>
                    </Command.Item>
                  ))}
              </Command.Group>
            )}

            <Command.Group heading="Switchboard">
              {host && !host.local && host.desktop && me?.admin && (
                <Command.Item value="screen remote view control computer desktop" onSelect={run(openScreen)}>
                  <ScreenShare size={15} />
                  <span className="flex-1">See {host.hostname}’s screen</span>
                </Command.Item>
              )}
              {host?.platform === 'win32' && me?.admin && (
                <Command.Item value="powershell terminal administrator admin elevated run as" onSelect={run(() => void hub.adminShell(focused?.id))}>
                  <ShieldCheck size={15} />
                  <span className="flex-1">Open PowerShell as administrator</span>
                </Command.Item>
              )}
              {modes &&
                modesOn.map((m) => (
                  <Command.Item key={m} value={`${PALETTE_WORDS[m]} mode performance turn ${host?.mode === m ? 'off' : 'on'}`} onSelect={run(() => pickMode(host?.mode === m ? 'normal' : m))}>
                    {m === 'game' ? <Gamepad2 size={15} /> : m === 'focus' ? <Zap size={15} /> : m === 'night' ? <Moon size={15} /> : <Hammer size={15} />}
                    <span className="flex-1">
                      Turn {host?.mode === m ? 'off' : 'on'} {MODE_NAME[m].toLowerCase()} mode
                    </span>
                  </Command.Item>
                ))}
              {canWsl && (
                <>
                  <Command.Item value="restart wsl linux ubuntu fix not answering broken catastrophic failure" onSelect={run(() => openWsl('restart'))}>
                    <RotateCcw size={15} />
                    <span className="flex-1">Restart WSL…</span>
                  </Command.Item>
                  <Command.Item value="wsl status linux ubuntu distro version shut down copy details debug" onSelect={run(() => openWsl())}>
                    <SquareTerminal size={15} />
                    <span className="flex-1">WSL status and tools</span>
                  </Command.Item>
                </>
              )}
              {(host?.api ?? 1) >= 7 && (
                <Command.Item value="pause idle lines now free memory ram optimize" onSelect={run(() => void hub.pauseIdle().then((r) => r?.message && toast(r.message)))}>
                  <Pause size={15} />
                  <span className="flex-1">Pause idle lines</span>
                </Command.Item>
              )}
              {sessions.some((x) => x.paused) && (
                <Command.Item value="resume paused lines start all open wake" onSelect={run(() => resumeAll(sessions.filter((x) => x.paused)))}>
                  <Play size={15} />
                  <span className="flex-1">Resume paused lines</span>
                </Command.Item>
              )}
              {(host?.api ?? 1) >= 5 && (
                <Command.Item value="system specs computer hardware performance" onSelect={run(() => useStore.setState({ settings: 'performance' }))}>
                  <Gauge size={15} />
                  <span className="flex-1">System specs</span>
                </Command.Item>
              )}
              {host?.api !== undefined && host.api >= 14 && (
                <Command.Item value="inbox send phone files photos notes drop share text link between devices" onSelect={run(openDrops)}>
                  <InboxIcon size={15} className="text-smoke" />
                  <span className="flex-1">Inbox</span>
                </Command.Item>
              )}
              {host?.api !== undefined && host.api >= 17 && me?.admin && (
                <Command.Item value="send files to another device computer laptop mac phone iphone airdrop taildrop transfer" onSelect={run(() => openSendTo())}>
                  <MonitorUp size={15} className="text-smoke" />
                  <span className="flex-1">Send files to another device…</span>
                </Command.Item>
              )}
              <Command.Item value="chats resume past claude codex conversation open history" onSelect={run(() => useStore.setState({ history: '', historyTab: 'chats' }))}>
                <MessagesSquare size={15} className="text-smoke" />
                <span className="flex-1">Open a past chat</span>
              </Command.Item>
              {(host?.api ?? 1) >= 7 && (
                <Command.Item value="put back removed lines bring back reopen restore last worked undo" onSelect={run(openRemoved)}>
                  <Undo2 size={15} />
                  <span className="flex-1">Put back removed lines</span>
                </Command.Item>
              )}
              <Command.Item value="history search past output" onSelect={run(() => useStore.setState({ history: '', historyTab: 'output' }))}>
                <HistoryIcon size={15} />
                <span className="flex-1">Search history</span>
                <Kbd s={{ a: 'history' }} />
              </Command.Item>
              {many && (
                <Command.Item value="switch profile person user sign out" onSelect={run(() => hub.signOut())}>
                  <LogOut size={15} />
                  <span className="flex-1">Switch profile</span>
                </Command.Item>
              )}
              {local && (
                <Command.Item value="connect phone device remote tailscale qr" onSelect={run(() => useStore.setState({ settings: 'devices' }))}>
                  <MonitorSmartphone size={15} />
                  <span className="flex-1">Connect a phone or another computer</span>
                </Command.Item>
              )}
              {host?.browser && (
                <Command.Item value="install chrome extension browser pair load unpacked reload agents use chrome" onSelect={run(openChromeSetup)}>
                  <Puzzle size={15} />
                  <span className="flex-1">{host.browser.browsers.length ? 'Chrome extension' : 'Install Chrome extension'}</span>
                  <span className="text-meta text-smoke">{chromeState(host.browser).label}</span>
                </Command.Item>
              )}
              <Command.Item value="run setup again guide onboarding personalize preferences wizard" onSelect={run(() => openGuide())}>
                <ListChecks size={15} />
                <span className="flex-1">Run setup again</span>
              </Command.Item>
              <Command.Item value="edit lines agents profiles accounts" onSelect={run(() => useStore.setState({ settings: 'lines' }))}>
                <SquareTerminal size={15} />
                <span className="flex-1">Edit lines and accounts</span>
              </Command.Item>
              <Command.Item value="rescan projects refresh repos" onSelect={run(() => hub.scanProjects())}>
                <RefreshCw size={15} />
                <span className="flex-1">Rescan projects</span>
              </Command.Item>
              {local && (
                <Command.Item value="project folders scan roots repos" onSelect={run(() => useStore.setState({ settings: 'projects' }))}>
                  <FolderCog size={15} />
                  <span className="flex-1">Choose project folders</span>
                </Command.Item>
              )}
              {focusedLine?.git && (
                <Command.Item value="switch branch worktree checkout git" onSelect={run(() => openBranchPicker(focusedLine))}>
                  <GitBranch size={15} />
                  <span className="flex-1">Switch branch or worktree</span>
                  <Kbd s={{ a: 'branch' }} />
                </Command.Item>
              )}
              <Command.Item value="activity timeline log dashboard audit" onSelect={run(openActivity)}>
                <ActivityIcon size={15} />
                <span className="flex-1">Activity</span>
              </Command.Item>
              {anyLive && (
                <Command.Item value="stop all lines kill switch end everything" onSelect={run(openActivity)}>
                  <OctagonX size={15} />
                  <span className="flex-1">Stop all lines…</span>
                </Command.Item>
              )}
              <Command.Item value={`theme appearance ${theme === 'dark' ? 'light mode' : 'dark mode'}`} onSelect={run(toggleTheme)}>
                {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
                <span className="flex-1">Switch to {theme === 'dark' ? 'light' : 'dark'} theme</span>
              </Command.Item>
              <Command.Item value="keyboard shortcuts hotkeys keys help" onSelect={run(() => useStore.setState({ help: true }))}>
                <Keyboard size={15} />
                <span className="flex-1">Keyboard shortcuts</span>
                <Kbd s={{ a: 'help' }} />
              </Command.Item>
              <Command.Item value="settings preferences" onSelect={run(() => useStore.setState({ settings: 'terminal' }))}>
                <Settings size={15} />
                <span className="flex-1">Settings</span>
                <Kbd s={{ a: 'settings' }} />
              </Command.Item>
            </Command.Group>

            {search.trim().length > 1 && (
              <Command.Group heading="History">
                <Command.Item value={`${HISTORY}${search}`} onSelect={run(() => useStore.setState({ history: search.trim() }))}>
                  <HistoryIcon size={15} />
                  <span className="min-w-0 flex-1 truncate">
                    Search history for <span className="text-chalk">“{search.trim()}”</span>
                  </span>
                  <Kbd s={{ a: 'history' }} />
                </Command.Item>
              </Command.Group>
            )}
          </>
        )}
        {/* Always there while it lasts: a project that's missing from the list is why someone is searching. */}
        {wslDown && (onlyProjects || search) && (
          <Command.Item value={WSL_DOWN} disabled={!local} onSelect={run(() => useStore.setState({ settings: 'projects' }))}>
            <TriangleAlert size={15} />
            <span className="min-w-0 flex-1">WSL isn’t answering, so some projects may be missing</span>
            {local && <span className="text-meta text-smoke">How to fix it</span>}
          </Command.Item>
        )}
      </Command.List>
      {(onlyProjects || onProject) && (
        <Hints
          items={[
            ['↵', `Open in ${defaultName}`],
            ['⇧ ↵', 'More'],
            ...(editor ? ([[isMac ? '⌘ ↵' : 'Ctrl ↵', editor.name]] as [string, string][]) : []),
            ['esc', 'Close']
          ]}
        />
      )}
    </Command>
  )
}

function ProjectItem({ p, value, mixed, lines, onSelect }: { p: Project; value: string; mixed: boolean; lines: SessionInfo[]; onSelect: () => void }) {
  return (
    <Command.Item value={value} onSelect={onSelect}>
      <FolderGit2 size={15} />
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className="truncate">{p.name}</span>
        {mixed && <span className="label !text-[0.5625rem]">{p.where === 'wsl' ? 'WSL' : 'Local'}</span>}
        {lines.length > 0 && (
          <Tip label={`${lines.length} open line${lines.length === 1 ? '' : 's'}`}>
            <span className="flex items-center gap-1">
              {lines.slice(0, 3).map((s) => (
                <SessionLamp key={s.id} id={s.id} size={6} />
              ))}
            </span>
          </Tip>
        )}
      </span>
      {p.branch && (
        <span className="hidden max-w-[150px] items-center gap-1 font-[family-name:var(--font-term)] text-meta text-smoke sm:flex">
          <GitBranch size={11.5} className="flex-none !text-smoke" />
          <span className="truncate">{p.branch}</span>
        </span>
      )}
      <span className="hidden w-[78px] truncate text-right text-meta text-smoke sm:block">{p.stack ?? ''}</span>
      <span className="w-7 text-right text-meta tabular-nums text-smoke">{ago(projectScore(p))}</span>
    </Command.Item>
  )
}

function AgentPicker({ project, back, close }: { project: Project; back: () => void; close: () => void }) {
  const profiles = useProfiles()
  const editors = useEditors()
  const local = useStore((s) => s.hub?.local)
  const host = useStore((s) => s.hub?.hostname)
  const defaultId = useStore((s) => s.defaultProfileId)
  const winToo = useStore((s) => s.hub?.platform === 'win32' && (s.hub?.api ?? 1) >= 13) && project.where === 'wsl'
  const agents = useStore((s) => s.agents)
  const [search, setSearch] = useState('')
  const base = (cmd: string): string => cmd.replace(/\\/g, '/').split('/').pop()!.replace(/\.(exe|cmd|bat)$/i, '')

  return (
    <Command
      label={`Open ${project.name} with`}
      loop
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          back()
        }
      }}
    >
      <div className="flex items-center gap-1 border-b border-rail pl-2">
        <button className="icon-btn" aria-label="Back to projects" onClick={back}>
          <ArrowLeft size={15} />
        </button>
        <Command.Input
          autoFocus
          value={search}
          onValueChange={setSearch}
          className="!border-b-0 !pl-1.5"
          placeholder={`Open ${project.name} with…`}
          onKeyDown={(e) => {
            if (e.key === 'Backspace' && !search) back()
          }}
        />
      </div>
      <Command.List>
        <Command.Empty>No line matches.</Command.Empty>
        <Command.Group heading={`${project.display}${project.where === 'wsl' ? ' · runs in WSL' : ''}`}>
          {profiles.map((p) => (
            <Command.Item
              key={p.id}
              value={`${p.name} ${p.command} ${p.kind} ${remoteHint(p)}`}
              onSelect={() => {
                close()
                void openProject(project.id, p.id)
              }}
            >
              <span className="grid w-4 place-items-center">
                <Lamp color={p.color} size={8} />
              </span>
              <span className="flex flex-1 items-center gap-2">
                {p.name}
                {p.id === defaultId && <span className="label !text-[0.5625rem] !text-flame/80">Default</span>}
              </span>
              <span className="font-[family-name:var(--font-term)] text-meta text-smoke">{remoteHint(p) || base(p.command)}</span>
            </Command.Item>
          ))}
        </Command.Group>
        {winToo && (
          // The same agents on Windows itself, in the project's \\wsl.localhost folder.
          <Command.Group heading="On Windows · same folder">
            {profiles
              .filter((p) => kindMeta(p.kind, agents).agent && !/(^|[\\/])wsl(\.exe)?$/i.test(p.command))
              .map((p) => (
                <Command.Item
                  key={`${p.id}:win`}
                  value={`windows win ${p.name} ${p.command} ${p.kind}`}
                  onSelect={() => {
                    close()
                    void openProject(project.id, p.id, undefined, 'local')
                  }}
                >
                  <span className="grid w-4 place-items-center">
                    <Lamp color={p.color} size={8} />
                  </span>
                  <span className="flex-1">{p.name} on Windows</span>
                  <span className="font-[family-name:var(--font-term)] text-meta text-smoke">{remoteHint(p) || base(p.command)}</span>
                </Command.Item>
              ))}
          </Command.Group>
        )}
        {editors.length > 0 && (
          <Command.Group heading={local ? 'Editors' : `Editors on ${host ?? 'the hub'}`}>
            {editors.map((ed) => (
              <Command.Item
                key={ed.id}
                value={`editor ide ${ed.name}`}
                onSelect={() => {
                  close()
                  openInEditor({ projectId: project.id }, ed.id)
                }}
              >
                <Code size={15} />
                <span className="flex-1">{ed.name}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
      </Command.List>
      <Hints
        items={[
          ['↵', 'Open'],
          ['esc', 'Back']
        ]}
      />
    </Command>
  )
}

/** `@name message`: send it to that line in this project, starting one if needed. */
function Mention({ search, setSearch, close }: { search: string; setSearch: (v: string) => void; close: () => void }) {
  const focusedId = useStore((s) => s.panes[s.focused])
  const from = useStore((s) => (focusedId ? s.sessions[focusedId] : undefined))
  const ctx = lineContext()
  const list = targets(from, ctx.projectId)
  const m = parseMention(search)
  const typed = search.trimStart().slice(1).split(/\s/)[0]!.toLowerCase()
  const shown = m && m.text ? list.filter((t) => t.name === m.to || (t.session?.name ?? '') === m.to) : list.filter((t) => t.name.startsWith(typed) || targetLabel(t).name.slice(1).startsWith(typed))
  const [sel, setSel] = useState(0)
  const pick = shown[Math.min(sel, shown.length - 1)]

  const send = async (attach: boolean): Promise<void> => {
    if (!pick) return
    const text = m?.text ?? ''
    if (!text) return setSearch(`@${pick.session?.name ?? pick.name} `)
    close()
    const r = await hub.message(pick.name, text, { from: from?.id, projectId: from ? undefined : ctx.projectId, attach })
    if (r) toast(`Sent to @${r.name}`, 'info', { label: 'Open', run: () => showSession(r.id) })
  }

  return (
    <Command label="Message a line" shouldFilter={false} loop value={pick?.name ?? ''} onValueChange={(v) => setSel(Math.max(0, shown.findIndex((t) => t.name === v)))}>
      <Command.Input
        autoFocus
        value={search}
        onValueChange={setSearch}
        placeholder="@codex fix the failing test"
        onKeyDown={(e) => {
          if (e.key === 'Escape') close()
          if (e.key === 'Enter') {
            e.preventDefault()
            void send(e.shiftKey)
          }
          if (e.key === 'Tab' && pick) {
            e.preventDefault()
            setSearch(`@${pick.session?.name ?? pick.name} ${m?.text ?? ''}`)
          }
        }}
      />
      <Command.List>
        <Command.Empty>No line or agent called @{typed}.</Command.Empty>
        <Command.Group heading={m?.text ? 'Send to' : from ? `Lines with ${from.project?.name ?? from.title}` : 'Lines here'}>
          {shown.map((t) => {
            const l = targetLabel(t)
            return (
              <Command.Item key={t.name} value={t.name} onSelect={() => void send(false)}>
                {t.session ? (
                  <span className="grid w-4 place-items-center">
                    <SessionLamp id={t.session.id} size={8} />
                  </span>
                ) : (
                  <span className="grid w-4 place-items-center">
                    <Lamp color={t.profile!.color} size={8} />
                  </span>
                )}
                <span className="flex-1">{l.name}</span>
                <span className="text-meta text-smoke">{t.session ? (t.session.paused ? 'Paused' : STATE_TEXT[t.session.state]) : l.hint}</span>
              </Command.Item>
            )
          })}
        </Command.Group>
      </Command.List>
      <Hints
        items={[
          ['↵', m?.text ? 'Send' : 'Choose'],
          ...(from && m?.text ? ([['⇧ ↵', `Send with @${from.name}’s last reply`]] as [string, string][]) : []),
          ['esc', 'Close']
        ]}
      />
    </Command>
  )
}

function Hints({ items }: { items: [string, string][] }) {
  if (isTouch) return null
  return (
    <div className="flex items-center gap-5 border-t border-rail px-4 py-2.5 text-meta text-smoke">
      {items.map(([k, label]) => (
        <span key={label} className="flex items-center gap-2">
          <span className="kbd">
            <span>{k}</span>
          </span>
          {label}
        </span>
      ))}
    </div>
  )
}
