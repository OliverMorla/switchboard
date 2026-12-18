import { createPortal } from 'react-dom'
import { AtSign, Bot, ClipboardCopy, Code, Columns2, Copy, CopyPlus, FilePenLine, FolderGit2, FolderOpen, PanelRight, Pencil, Pin, PinOff, Play, Power, Pause, RotateCcw, GitFork, ListChecks, ListX, Trash2 } from 'lucide-react'
import type { SessionInfo } from '@shared/protocol'
import { hub } from '@/lib/client'
import { openLink } from '@/lib/browser'
import { hasEditor, openEditor } from '@/lib/editor'
import { openFolder, opensHere } from '@/lib/open'
import { openInEditor, useEditors, usePreferredEditor } from '@/lib/editors'
import { useRepo } from '@/lib/repo'
import { memText } from '@/lib/groupMemory'
import { isShell, removeLines, setPinned, useCanDeleteChat, useCanPin } from '@/lib/lines'
import { pickFamily } from '@/lib/pick'
import { useCanPause } from '@/lib/resources'
import { setAgents, useCanSsh } from '@/lib/ssh'
import { showSession, splitPane, toast, useStore } from '@/lib/store'
import { Kbd } from './Kbd'
import { Menu, MenuDivider, MenuItem, useLastAt } from './Menu'

const WIDTH = 280
/** About how tall the menu is with every item (20 rows, 4 dividers, padding). */
const TALL = 730

/**
 * A line's right-click menu in the sidebar: the everyday things you'd otherwise open the line for.
 * Drawn at the pointer in a portal, so the sidebar's scrolling can't clip it.
 */
export function LineContextMenu({
  s,
  at,
  onClose,
  onEdit
}: {
  s: SessionInfo
  at: { x: number; y: number } | null
  onClose: () => void
  onEdit: (what: 'title' | 'name') => void
}) {
  const editor = usePreferredEditor()
  // Every editor found on the hub computer (VS Code, Cursor…), the one you picked first; at most four.
  const all = useEditors()
  const editors = editor ? [editor, ...all.filter((e) => e.id !== editor.id)].slice(0, 4) : []
  const visible = useStore((st) => st.panes.includes(s.id))
  const canSplit = useStore((st) => st.panes.length < 4)
  const canFork = useStore((st) => !!st.agents.find((a) => a.id === s.kind)?.fork)
  const ended = s.state === 'exited'
  const canPause = useCanPause() && s.resumable
  const repo = useRepo(s.id, !!at)
  const mb = useStore((st) => st.resources?.lines?.[s.id])
  const canSsh = useCanSsh()
  const hasKids = useStore((st) => Object.values(st.sessions).some((x) => x.parent?.id === s.id))
  const canPin = useCanPin()
  const canDelete = useCanDeleteChat(s)

  const copy = (text: string, what: string): void => {
    void navigator.clipboard
      ?.writeText(text)
      .then(() => toast(`Copied ${what}`))
      .catch(() => toast(`Couldn't copy ${what}`))
  }

  // Like a desktop context menu: down from the pointer, moved up just enough to fit on screen (and
  // scrolling only when the window is shorter than the menu); never past the right edge.
  const pos = useLastAt(at)
  const top = pos ? Math.max(8, Math.min(pos.y, window.innerHeight - TALL - 8)) : 0
  const style = pos
    ? ({ left: Math.min(pos.x, window.innerWidth - WIDTH - 8), top: top - 6, '--menu-max': `${window.innerHeight - top - 8}px` } as React.CSSProperties)
    : undefined

  return createPortal(
    // Clicks and keys stay out of the row (React passes them up through the portal), which would open the line.
    <div className="fixed z-50 h-0 w-0" style={style} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {/* Anchored to a 0×0 point (6 px above where it should start, which the menu's own offset adds back). */}
      <Menu open={!!at} onClose={onClose} align="left" className="w-[280px] !max-h-[var(--menu-max)]">
        <MenuItem icon={<PanelRight size={14} />} onClick={() => showSession(s.id)}>
          {visible ? 'Go to line' : 'Open'}
        </MenuItem>
        {canSplit && !visible && (
          <MenuItem
            icon={<Columns2 size={14} />}
            onClick={() => {
              splitPane()
              showSession(s.id)
            }}
          >
            Open beside
          </MenuItem>
        )}
        {canPin && (
          <MenuItem icon={s.pinned ? <PinOff size={14} /> : <Pin size={14} />} onClick={() => setPinned(s, !s.pinned)}>
            {s.pinned ? 'Unpin' : 'Pin to top'}
          </MenuItem>
        )}
        <MenuDivider />
        <MenuItem icon={<Pencil size={14} />} onClick={() => onEdit('title')}>
          Rename
        </MenuItem>
        <MenuItem icon={<AtSign size={14} />} onClick={() => onEdit('name')}>
          Change call sign
        </MenuItem>
        <MenuItem icon={<Copy size={14} />} hint={`@${s.name}`} onClick={() => copy(`@${s.name}`, `@${s.name}`)}>
          Copy call sign
        </MenuItem>
        {s.ssh && canSsh && (
          <MenuItem icon={<Bot size={14} />} kind="checkbox" checked={s.ssh.agents} hint={s.ssh.agents ? 'On' : 'Off'} onClick={() => setAgents(s, !s.ssh!.agents)}>
            Let agents use it
          </MenuItem>
        )}
        {opensHere() && !s.ssh && (
          <MenuItem icon={<FolderOpen size={14} />} onClick={() => void openFolder(s.id)}>
            Open folder
          </MenuItem>
        )}
        {!s.ssh && (
          <MenuItem icon={<ClipboardCopy size={14} />} onClick={() => copy(s.cwd, 'the folder path')}>
            Copy folder path
          </MenuItem>
        )}
        <MenuDivider />
        <MenuItem icon={<CopyPlus size={14} />} hint={<Kbd s={{ a: 'duplicate', fork: false }} />} onClick={() => void hub.duplicate(s.id, false)}>
          {s.ssh ? 'Another terminal there' : 'Duplicate line'}
        </MenuItem>
        {canFork && (
          // No shortcut hint here: four keys would cut the label off (the ⋯ menu and key help show it).
          <MenuItem
            icon={<CopyPlus size={14} />}
            onClick={() => void hub.duplicate(s.id, true).then((id) => id && toast(`Opened a copy of @${s.name}'s conversation`))}
          >
            Duplicate with this conversation
          </MenuItem>
        )}
        {!isShell(s) && (
          <MenuItem icon={<GitFork size={14} />} onClick={() => useStore.setState({ childrenOf: s.id })}>
            Lines it opened
          </MenuItem>
        )}
        {hasKids && (
          <MenuItem icon={<ListChecks size={14} />} onClick={() => pickFamily(s.id)}>
            Select it with those lines
          </MenuItem>
        )}
        {hasEditor() && !s.ssh && (
          <MenuItem
            icon={<FilePenLine size={14} />}
            hint={<Kbd s={{ a: 'files' }} />}
            onClick={() => {
              showSession(s.id)
              openEditor()
            }}
          >
            Edit files
          </MenuItem>
        )}
        {repo && !s.ssh && (
          <MenuItem icon={<FolderGit2 size={14} />} onClick={() => openLink(repo.url)}>
            Open on {repo.name}
          </MenuItem>
        )}
        {(s.ssh ? [] : editors).map((e) => (
          <MenuItem key={e.id} icon={<Code size={14} />} onClick={() => openInEditor({ sessionId: s.id }, e.id)}>
            Open in {e.name}
          </MenuItem>
        ))}
        <MenuDivider />
        {ended ? (
          <MenuItem icon={s.resumable ? <Play size={14} /> : <RotateCcw size={14} />} onClick={() => (s.resumable ? hub.resume(s.id) : hub.restart(s.id))}>
            {s.resumable ? 'Resume conversation' : s.ssh ? 'Reconnect' : 'Restart'}
          </MenuItem>
        ) : (
          <>
            <MenuItem icon={<RotateCcw size={14} />} onClick={() => hub.restart(s.id)}>
              {s.ssh ? 'Reconnect' : 'Restart line'}
            </MenuItem>
            {canPause && (
              <MenuItem icon={<Pause size={14} />} hint={mb ? `frees ${memText(mb)}` : undefined} onClick={() => hub.pause(s.id)}>
                Pause line
              </MenuItem>
            )}
            {/* An agent pauses instead: the same memory back, and it stays in reach. */}
            {!canPause && (
              <MenuItem icon={<Power size={14} />} onClick={() => hub.kill(s.id)}>
                End line
              </MenuItem>
            )}
          </>
        )}
        <MenuItem
          icon={<ListX size={14} />}
          hint={s.chatId && 'keeps the chat'}
          onClick={() => removeLines([s])}
        >
          {ended ? 'Remove from list' : 'End and remove from list'}
        </MenuItem>
        {canDelete && (
          <MenuItem icon={<Trash2 size={14} />} danger onClick={() => useStore.setState({ deleteChatOf: s })}>
            Delete chat for good…
          </MenuItem>
        )}
      </Menu>
    </div>,
    document.body
  )
}
