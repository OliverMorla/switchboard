import { useEffect, useImperativeHandle, useRef, type Ref } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebglAddon } from '@xterm/addon-webgl'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Unicode11Addon } from '@xterm/addon-unicode11'
import { hub } from '@/lib/client'
import { linkHint, openLink, otherPlace } from '@/lib/browser'
import { isMac, isTouch } from '@/lib/platform'
import { openFromTerminal } from '@/lib/open'
import { candidatesIn } from '@shared/openables'
import { matchShortcut } from '@/lib/shortcuts'
import { effectiveFont, setFontSize, showSession, toast, useStore } from '@/lib/store'
import { TERM_FONT, termTheme } from '@/lib/term-theme'
import { useTheme } from '@/lib/theme'

export interface TerminalHandle {
  send(data: string): void
  focus(): void
  appCursor(): boolean
}

/** The terminal's font is in: a new terminal measures right the first time. */
let fontIn = false

interface Props {
  id: string
  focused: boolean
  agentKeys: boolean
  onFocus?: () => void
  /** Lets the mobile keybar apply a sticky Ctrl to the next keystroke. */
  transformInput?: (data: string) => string
  /** Phone layout: DOM renderer and a smaller default font. */
  compact?: boolean
  handle?: Ref<TerminalHandle>
}

export function TerminalView({ id, focused, agentKeys, onFocus, transformInput, handle, compact = false }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const theme = useTheme()
  const themeRef = useRef(theme)
  themeRef.current = theme
  useEffect(() => {
    const t = termRef.current
    if (!t) return
    t.options.theme = termTheme(theme)
    // CLIs assume a dark background; on a white one, nudge any too-faint colour until it's readable.
    t.options.minimumContrastRatio = theme === 'light' ? 4.5 : 1
  }, [theme])
  /** Fit this view and make its size the line's size. */
  const claimRef = useRef<() => void>(() => {})
  const fontSize = useStore((s) => s.fontSize) ?? (compact ? 12 : 13.5)
  const initialFont = useRef(fontSize)
  initialFont.current = fontSize
  const props = useRef({ agentKeys, onFocus, transformInput })
  props.current = { agentKeys, onFocus, transformInput }

  useImperativeHandle(handle, () => ({
    send: (d) => hub.input(id, d),
    focus: () => termRef.current?.focus(),
    appCursor: () => !!termRef.current?.modes.applicationCursorKeysMode
  }))

  useEffect(() => {
    const el = host.current!
    const term = new Terminal({
      fontFamily: TERM_FONT,
      fontSize: initialFont.current,
      // Lines on a Windows hub run through ConPTY; without this a resize leaves broken lines behind.
      windowsPty: useStore.getState().hub?.windowsPty,
      lineHeight: 1.22,
      letterSpacing: 0,
      fontWeight: 400,
      fontWeightBold: 650,
      cursorBlink: true,
      cursorStyle: 'bar',
      cursorWidth: 2,
      cursorInactiveStyle: 'outline',
      allowProposedApi: true,
      allowTransparency: false,
      scrollback: 5000,
      smoothScrollDuration: isTouch ? 0 : 90,
      macOptionIsMeta: true,
      drawBoldTextInBrightColors: false,
      minimumContrastRatio: themeRef.current === 'light' ? 4.5 : 1,
      rightClickSelectsWord: isMac,
      theme: termTheme(themeRef.current),
      // Links an agent wrote as text ("the docs"). xterm's own way asks, then opens an empty window
      // and fills in the address, which this app doesn't allow: OK did nothing. The address shows on hover.
      linkHandler: {
        activate: (e, uri) => openLink(uri, otherPlace(e)),
        hover: (_e, uri) => (el.title = linkHint(uri)),
        leave: () => el.removeAttribute('title')
      }
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.loadAddon(new Unicode11Addon())
    term.unicode.activeVersion = '11'
    term.loadAddon(new WebLinksAddon((e, uri) => openLink(uri, otherPlace(e)), { hover: (_e, uri) => (el.title = linkHint(uri)), leave: () => el.removeAttribute('title') }))
    // File and folder paths the agent printed: click to open (the hub checks they exist).
    term.registerLinkProvider({
      provideLinks(y, cb) {
        const text = term.buffer.active.getLine(y - 1)?.translateToString(true) ?? ''
        const links = candidatesIn(text)
          .filter((c) => c.type === 'path')
          .map((c) => ({
            range: { start: { x: c.start + 1, y }, end: { x: c.end, y } },
            text: c.text,
            decorations: { pointerCursor: true, underline: true },
            activate: () => void openFromTerminal(id, c.text)
          }))
        cb(links.length ? links : undefined)
      }
    })
    term.open(el)
    // GPU renderer on desktop; phones use the DOM renderer (crisper at 3x and selectable by touch).
    if (!isTouch && !compact) {
      try {
        const gl = new WebglAddon()
        gl.onContextLoss(() => gl.dispose())
        term.loadAddon(gl)
      } catch {
        /* DOM renderer fallback */
      }
    }
    termRef.current = term
    if (term.textarea) {
      term.textarea.setAttribute('autocapitalize', 'off')
      term.textarea.setAttribute('autocorrect', 'off')
      term.textarea.addEventListener('focus', () => props.current.onFocus?.())
    }

    term.attachCustomKeyEventHandler((e) => {
      if (matchShortcut(e)) return false // handled by the app
      const ctrl = isMac ? e.metaKey : e.ctrlKey
      if (e.type === 'keydown' && ctrl && e.code === 'KeyC' && (e.shiftKey || (!isMac && term.hasSelection()))) {
        if (term.hasSelection()) {
          void navigator.clipboard?.writeText(term.getSelection())
          if (!e.shiftKey) term.clearSelection()
        }
        e.preventDefault()
        return false
      }
      if (!isMac && ctrl && e.code === 'KeyV') return false // let the browser paste
      if (e.key === 'Enter' && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && props.current.agentKeys) {
        if (e.type === 'keydown') hub.input(id, '\x1b\r') // newline in Claude Code, Codex, OpenCode
        e.preventDefault()
        return false
      }
      return true
    })

    // Showing another device's size: the first keystroke here takes the line back to this size.
    let borrowed = false
    const claim = (): void => {
      if (!borrowed) return
      borrowed = false
      safeFit()
      hub.resize(id, term.cols, term.rows)
    }
    claimRef.current = () => {
      borrowed = true
      claim()
    }

    const mention = new MentionCatcher(id)
    const onData = term.onData((d) => {
      claim()
      const t = props.current.transformInput
      const data = t ? t(d) : d
      if (mention.feed(data)) return
      hub.input(id, data)
    })
    const onBinary = term.onBinary((d) => hub.input(id, d))

    // A snapshot fits only the width it was made for, and a long one takes several frames to draw:
    // no new size until it's done (then it fits).
    let drawing = 0
    const safeFit = (): void => {
      if (drawing || !el.isConnected || el.clientWidth < 40 || el.clientHeight < 30) return
      try {
        fit.fit()
      } catch {
        /* not measurable yet */
      }
    }
    safeFit()

    const detach = hub.attach(id, {
      size: () => ({ cols: term.cols, rows: term.rows }),
      snapshot: (data, cols, rows) => {
        term.reset()
        if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows)
        drawing++
        term.write(data, () => {
          drawing--
          safeFit()
          if (cols !== term.cols || rows !== term.rows) hub.resize(id, term.cols, term.rows)
          term.scrollToBottom()
        })
      },
      data: (d) => term.write(d),
      // Draw at the size the line has now, so the agent's screen lines up here too.
      // Output that came before the new size is drawn first.
      resized: (cols, rows) =>
        term.write('', () => {
          if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows)
          borrowed = true
        })
    })

    // Resize once the layout settles (a split or a side panel animates over several frames):
    // each size the agent sees makes it redraw, and every redraw at a passing width leaves debris.
    let settle = 0
    const refit = (): void => {
      clearTimeout(settle)
      settle = window.setTimeout(() => {
        const before = `${term.cols}x${term.rows}`
        safeFit()
        if (`${term.cols}x${term.rows}` !== before) {
          borrowed = false
          hub.resize(id, term.cols, term.rows)
        }
      }, 90)
    }
    const ro = new ResizeObserver(refit)
    ro.observe(el)

    // Pinch with two fingers: bigger or smaller terminal text (the lines rewrap), instead of zooming
    // the whole page and scrolling it sideways.
    let pinch: { d: number; size: number } | null = null
    const spread = (t: TouchList): number => Math.hypot(t[0]!.clientX - t[1]!.clientX, t[0]!.clientY - t[1]!.clientY)
    const onTouchStart = (e: TouchEvent): void => {
      if (e.touches.length === 2) pinch = { d: spread(e.touches), size: effectiveFont(compact) }
    }
    const onTouchMove = (e: TouchEvent): void => {
      if (!pinch || e.touches.length !== 2) return
      e.preventDefault()
      const size = Math.round(Math.min(24, Math.max(9, pinch.size * (spread(e.touches) / pinch.d))) * 2) / 2
      if (size !== effectiveFont(compact)) setFontSize(size)
    }
    const onTouchEnd = (e: TouchEvent): void => {
      if (e.touches.length < 2) pinch = null
    }
    // Safari's own pinch-zoom gesture.
    const noGesture = (e: Event): void => e.preventDefault()
    if (isTouch) {
      el.addEventListener('touchstart', onTouchStart, { passive: true })
      el.addEventListener('touchmove', onTouchMove, { passive: false })
      el.addEventListener('touchend', onTouchEnd, { passive: true })
      el.addEventListener('gesturestart', noGesture)
    }

    // The cell size is measured from the font. If JetBrains Mono wasn't loaded yet, the cells were
    // measured on a fallback and every glyph sits in a cell that's the wrong width (dashed rules,
    // drifting text). Measure again once it's in.
    let gone = false
    // Only then: each change of font makes it draw its whole set of letters again.
    if (!fontIn) void Promise.all([document.fonts.load(`400 13px ${TERM_FONT}`), document.fonts.load(`650 13px ${TERM_FONT}`)]).then(() => {
      fontIn = true
      if (gone) return
      term.options.fontFamily = 'monospace'
      term.options.fontFamily = TERM_FONT
      refit()
    })

    return () => {
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('touchend', onTouchEnd)
      el.removeEventListener('gesturestart', noGesture)
      gone = true
      clearTimeout(settle)
      ro.disconnect()
      detach()
      onData.dispose()
      onBinary.dispose()
      term.dispose()
      termRef.current = null
    }
  }, [id])

  const windowsPty = useStore((s) => s.hub?.windowsPty)
  useEffect(() => {
    const t = termRef.current
    if (t && t.options.windowsPty?.buildNumber !== windowsPty?.buildNumber) t.options.windowsPty = windowsPty ?? {}
  }, [windowsPty])

  // Font size changes refit and tell the agent the new size, once a pinch or a run of key presses
  // settles (every size the agent sees makes it redraw).
  const fontTimer = useRef(0)
  useEffect(() => {
    const term = termRef.current
    if (!term || term.options.fontSize === fontSize) return
    term.options.fontSize = fontSize
    clearTimeout(fontTimer.current)
    fontTimer.current = window.setTimeout(() => claimRef.current(), 150)
  }, [fontSize, id])

  useEffect(() => {
    if (focused && !isTouch) termRef.current?.focus()
    // Claim the size: the most recently focused client decides the PTY dimensions.
    if (focused && termRef.current) claimRef.current()
  }, [focused, id])

  return <div ref={host} className="term-host" onMouseDown={() => props.current.onFocus?.()} />
}

/**
 * `@codex fix the failing test` typed at the start of a prompt and sent with Enter goes to
 * that agent (with this line's recent output as context) instead of the agent you're in.
 * Only plain typing is tracked: arrows, Tab, pastes or anything unusual turn it off until Enter.
 */
class MentionCatcher {
  private buf: string | null = ''
  constructor(private id: string) {}

  /** True when the keystroke was handled here and must not reach the line. */
  feed(d: string): boolean {
    if (d === '\r') {
      const text = this.buf
      this.buf = ''
      return text !== null && this.route(text)
    }
    if (this.buf === null) return false
    if (d === '\x7f' || d === '\b') {
      this.buf = [...this.buf].slice(0, -1).join('')
      return false
    }
    // Printable text only (typing, or a short burst from IME/voice).
    if (/^[^\x00-\x1f\x7f]+$/.test(d)) {
      this.buf += d
      if (this.buf.length > 4000) this.buf = null
      return false
    }
    this.buf = null
    return false
  }

  private route(text: string): boolean {
    const st = useStore.getState()
    if (!st.ui.mentions || !st.hub?.options.catchMentions) return false
    const m = /^\s*@([a-z][a-z0-9-]{0,23})(?:[\s,:]+([\s\S]*))?$/i.exec(text)
    if (!m) return false
    const to = m[1]!.toLowerCase()
    const body = (m[2] ?? '').trim()
    const me = st.sessions[this.id]
    if (!me || to === me.name) return false
    const group = me.project?.id
    const known =
      Object.values(st.sessions).some((s) => s.name === to && s.state !== 'exited' && s.project?.id === group) ||
      st.agents.some((a) => a.id === to) ||
      st.profiles.some((p) => p.id === to || (p.account && `${p.kind}-${p.account}` === to))
    if (!known) return false
    // Clear what was typed from the agent's own prompt, then route it.
    hub.input(this.id, '\x7f'.repeat([...text].length))
    if (!body || /^(continue|take over|pick (this|it) up|handoff|hand off)\.?$/i.test(body)) {
      hub.continueTo(this.id, to)
      toast(`Handing this work to @${to}…`)
    } else {
      void hub.message(to, body, { from: this.id, attach: true }).then((r) => r && toast(`Sent to @${r.name}`, 'info', { label: 'Go', run: () => showSession(r.id) }))
    }
    return true
  }
}
