import '@fontsource-variable/inter'

// The screenshot overlay and the note afterwards (snip.html). The overlay shows one monitor's still
// picture; the main process keeps the selection in desktop pixels and sends back what to draw here.

type Rect = { x: number; y: number; w: number; h: number }
interface Show {
  image: Uint8Array
  w: number
  h: number
  label: string
  hint: boolean
  dark: boolean
}
interface Sel {
  rect: Rect | null
  size: { w: number; h: number } | null
  owner: boolean
  dragging: boolean
  keyboard: boolean
}
interface Done {
  path?: string
  thumb?: string
  w?: number
  h?: number
  error?: string
  dark?: boolean
}
interface SnipApi {
  onShow(cb: (o: Show) => void): void
  onSel(cb: (o: Sel) => void): void
  onToast(cb: (o: Done) => void): void
  ready(): void
  ev(kind: 'down' | 'move' | 'up' | 'confirm' | 'cancel' | 'nudge', p?: unknown): void
  act(a: 'open' | 'attach' | 'close' | 'hold' | 'release'): void
}
const api = (window as unknown as { snip: SnipApi }).snip

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, text?: string): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v)
  if (text !== undefined) e.textContent = text
  return e
}

const isToast = location.hash === '#toast'
if (isToast) toast()
else overlay()

function overlay(): void {
  document.title = 'Select an area'
  document.body.className = 'overlay'
  document.body.setAttribute('role', 'application')
  document.body.setAttribute('aria-label', 'Select an area for the screenshot')
  const shot = el('img', { id: 'shot', alt: '' })
  const dim = el('div', { id: 'dim' })
  const sel = el('div', { id: 'sel', hidden: '' })
  const hint = el('div', { id: 'hint' })
  hint.innerHTML = '<span><b>Drag</b> to select an area</span><span><b>Click</b> to take the whole screen</span><span><kbd>Esc</kbd> cancels</span>'
  const bar = el('div', { id: 'bar', hidden: '' })
  const size = el('span', { class: 'chip', style: 'position: static; box-shadow: none; padding: 0 6px; align-self: center' })
  const cancel = el('button', { class: 'btn', type: 'button' })
  cancel.innerHTML = 'Cancel <kbd>Esc</kbd>'
  const copy = el('button', { class: 'btn primary', type: 'button' })
  copy.innerHTML = 'Copy <kbd>Enter</kbd>'
  bar.append(size, cancel, copy)
  const say = el('div', { class: 'sr', role: 'status', 'aria-live': 'polite' })
  document.body.append(shot, dim, sel, hint, bar, say)

  let url = ''
  let down = false
  let pending: { x: number; y: number } | null = null
  let lastSay = ''

  api.onShow(async (o) => {
    document.documentElement.classList.toggle('dark', o.dark)
    if (url) URL.revokeObjectURL(url)
    url = URL.createObjectURL(new Blob([o.image as BlobPart], { type: 'image/jpeg' }))
    shot.src = url
    try {
      await shot.decode()
    } catch {
      /* drawn when it can be */
    }
    down = false
    sel.hidden = true
    bar.hidden = true
    dim.hidden = false
    hint.hidden = !o.hint
    hint.classList.remove('gone')
    lastSay = ''
    say.textContent = o.hint ? `Screenshot. Drag to select an area of ${o.label}, click to take all of it, arrow keys to pick a box, Escape to cancel.` : ''
    document.body.focus()
    api.ready()
  })

  api.onSel((s) => {
    hint.classList.toggle('gone', !!s.rect || down)
    if (!s.rect) {
      sel.hidden = true
      bar.hidden = true
      dim.hidden = false
      return
    }
    dim.hidden = true
    sel.hidden = false
    Object.assign(sel.style, { left: `${s.rect.x}px`, top: `${s.rect.y}px`, width: `${s.rect.w}px`, height: `${s.rect.h}px` })
    bar.hidden = !s.owner
    if (!s.owner || !s.size) return
    size.textContent = `${s.size.w} × ${s.size.h}`
    cancel.hidden = s.dragging
    copy.hidden = s.dragging
    // Under the selection's lower-right corner; inside it when there's no room below, kept on this screen.
    const bw = bar.offsetWidth || 260
    const bh = bar.offsetHeight || 44
    const right = Math.min(innerWidth - 8, s.rect.x + s.rect.w)
    let top = s.rect.y + s.rect.h + 8
    if (top + bh > innerHeight - 8) top = Math.max(8, Math.min(innerHeight, s.rect.y + s.rect.h) - bh - 8)
    Object.assign(bar.style, { left: `${Math.max(8, right - bw)}px`, top: `${top}px` })
    const text = s.dragging ? '' : `Selected ${s.size.w} by ${s.size.h} pixels. Enter copies it.`
    if ((s.keyboard || !s.dragging) && text && text !== lastSay) say.textContent = lastSay = text
  })

  const at = (e: PointerEvent | MouseEvent): { x: number; y: number } => ({ x: e.clientX, y: e.clientY })
  const onBar = (e: Event): boolean => bar.contains(e.target as Node)

  document.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || onBar(e)) return
    down = true
    document.body.setPointerCapture(e.pointerId)
    hint.classList.add('gone')
    api.ev('down', at(e))
  })
  document.addEventListener('pointermove', (e) => {
    if (!down) return
    // One report a frame is plenty; the last position wins.
    const first = !pending
    pending = at(e)
    if (first)
      requestAnimationFrame(() => {
        if (pending) api.ev('move', pending)
        pending = null
      })
  })
  document.addEventListener('pointerup', (e) => {
    if (!down || e.button !== 0) return
    down = false
    pending = null
    api.ev('up', at(e))
  })
  document.addEventListener('dblclick', (e) => !onBar(e) && api.ev('confirm', at(e)))
  // A right-click backs out, as in other snipping tools.
  document.addEventListener('contextmenu', (e) => {
    e.preventDefault()
    api.ev('cancel')
  })
  copy.addEventListener('click', () => api.ev('confirm'))
  cancel.addEventListener('click', () => api.ev('cancel'))
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return e.preventDefault(), api.ev('cancel')
    // Enter on a focused button is that button's own click.
    if (e.key === 'Enter' && !(e.target instanceof HTMLButtonElement)) return e.preventDefault(), api.ev('confirm')
    if (/^Arrow/.test(e.key)) {
      e.preventDefault()
      api.ev('nudge', { key: e.key, shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey })
    }
  })
  document.body.tabIndex = -1
}

function toast(): void {
  document.title = 'Screenshot taken'
  document.body.className = 'toast'
  api.onToast((d) => {
    document.documentElement.classList.toggle('dark', d.dark === true)
    const card = el('div', { class: 'card', role: d.error ? 'alert' : 'status' })
    const head = el('div', { class: 'head' })
    const p = el('p')
    if (d.error) {
      p.className = 'err'
      p.textContent = d.error
    } else {
      const name = (d.path ?? '').split(/[\\/]/).pop() ?? ''
      p.append('Screenshot copied', el('small', {}, `${d.w} × ${d.h}, saved as ${name}`))
    }
    const close = el('button', { class: 'close', type: 'button', 'aria-label': 'Close' })
    close.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
    close.addEventListener('click', () => api.act('close'))
    head.append(p, close)
    if (d.thumb) card.append(el('img', { class: 'thumb', src: d.thumb, alt: 'The screenshot' }))
    card.append(head)
    if (!d.error) {
      const acts = el('div', { class: 'acts' })
      const attach = el('button', { class: 'btn', type: 'button' }, 'Attach to a line')
      const open = el('button', { class: 'btn', type: 'button' }, 'Open folder')
      attach.addEventListener('click', () => api.act('attach'))
      open.addEventListener('click', () => api.act('open'))
      acts.append(attach, open)
      card.append(acts)
    }
    document.body.replaceChildren(card)
    card.addEventListener('pointerenter', () => api.act('hold'))
    card.addEventListener('pointerleave', () => api.act('release'))
  })
}
