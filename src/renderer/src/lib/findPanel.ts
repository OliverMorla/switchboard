import { closeSearchPanel, findNext, findPrevious, getSearchQuery, replaceAll, replaceNext, SearchQuery, setSearchQuery } from '@codemirror/search'
import { EditorView, runScopeHandlers, type Panel, type ViewUpdate } from '@codemirror/view'

/** More matches than this are counted as "999+": counting runs as you type. */
const MANY = 999

type Child = Node | string
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> & { attrs?: Record<string, string> }, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const { attrs, ...rest } = props
  const e = Object.assign(document.createElement(tag), rest)
  for (const [k, v] of Object.entries(attrs ?? {})) e.setAttribute(k, v)
  e.append(...kids)
  return e
}
/** An arrow or cross in the app's own line icons. */
function icon(d: string): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg'
  const s = document.createElementNS(ns, 'svg')
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: '14', height: '14', fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v)
  const p = document.createElementNS(ns, 'path')
  p.setAttribute('d', d)
  s.append(p)
  return s
}

/** Find in file, and replace: two short rows with the app's fields and buttons, on CodeMirror's own search. */
export function findPanel(view: EditorView): Panel {
  const q = getSearchQuery(view.state)
  const run = (f: (v: EditorView) => boolean) => (): void => void f(view)
  const field = (label: string, value: string, main = false): HTMLInputElement =>
    el('input', { type: 'text', className: 'field', value, placeholder: label, spellcheck: false, autocomplete: 'off', oninput: commit, attrs: { 'aria-label': label, ...(main ? { 'main-field': 'true' } : {}) } })
  const toggle = (text: string, label: string, on: boolean): HTMLButtonElement => {
    const b = el('button', { type: 'button', className: 'icon-btn', title: label, attrs: { 'aria-label': label, 'aria-pressed': String(on), 'data-on': String(on) } }, text)
    b.onclick = () => {
      const now = b.getAttribute('aria-pressed') !== 'true'
      b.setAttribute('aria-pressed', String(now))
      b.dataset.on = String(now)
      commit()
    }
    return b
  }
  const button = (label: string, d: string, f: () => void): HTMLButtonElement => el('button', { type: 'button', className: 'icon-btn', title: label, onclick: f, attrs: { 'aria-label': label } }, icon(d))

  const find = field('Find', q.search, true)
  const swap = field('Replace', q.replace)
  const caseOn = toggle('Aa', 'Match case', q.caseSensitive)
  const regexOn = toggle('.*', 'Regular expression', q.regexp)
  const count = el('span', { className: 'ed-count', attrs: { role: 'status' } })

  function commit(): void {
    const next = new SearchQuery({ search: find.value, replace: swap.value, caseSensitive: caseOn.dataset.on === 'true', regexp: regexOn.dataset.on === 'true', literal: true })
    if (!next.eq(getSearchQuery(view.state))) view.dispatch({ effects: setSearchQuery.of(next) })
  }
  function tell(): void {
    const s = getSearchQuery(view.state)
    if (!s.search) return void (count.textContent = '')
    if (!s.valid) return void (count.textContent = 'Not valid')
    const { from, to } = view.state.selection.main
    let n = 0
    let at = 0
    for (const c = s.getCursor(view.state); n <= MANY; ) {
      const r = c.next()
      if (r.done) break
      n++
      if (r.value.from === from && r.value.to === to) at = n
    }
    count.textContent = !n ? 'None' : n > MANY ? `${MANY}+` : at ? `${at} of ${n}` : String(n)
  }

  const dom = el(
    'div',
    {
      className: 'cm-search ed-find',
      onkeydown: (e) => {
        if (runScopeHandlers(view, e, 'search-panel')) e.preventDefault()
        else if (e.key === 'Enter' && e.target === find) {
          e.preventDefault()
          ;(e.shiftKey ? findPrevious : findNext)(view)
        } else if (e.key === 'Enter' && e.target === swap) {
          e.preventDefault()
          replaceNext(view)
        }
      }
    },
    el('div', {}, find, count, button('Previous (Shift+Enter)', 'm18 15-6-6-6 6', run(findPrevious)), button('Next (Enter)', 'm6 9 6 6 6-6', run(findNext)), caseOn, regexOn, button('Close find (Esc)', 'M18 6 6 18M6 6l12 12', run(closeSearchPanel)))
  )
  if (!view.state.readOnly)
    dom.append(
      el(
        'div',
        {},
        swap,
        el('button', { type: 'button', className: 'btn btn-ghost', onclick: run(replaceNext) }, 'Replace'),
        el('button', { type: 'button', className: 'btn btn-ghost', onclick: run(replaceAll) }, 'All', el('span', { className: 'sr-only' }, ' matches'))
      )
    )
  tell()
  return {
    dom,
    top: true,
    mount: () => find.select(),
    update(u: ViewUpdate) {
      for (const tr of u.transactions)
        for (const e of tr.effects)
          if (e.is(setSearchQuery) && !e.value.eq(new SearchQuery({ search: find.value, replace: swap.value, caseSensitive: caseOn.dataset.on === 'true', regexp: regexOn.dataset.on === 'true', literal: true }))) {
            find.value = e.value.search
            swap.value = e.value.replace
          }
      if (u.docChanged || u.selectionSet || u.transactions.some((t) => t.effects.some((e) => e.is(setSearchQuery)))) tell()
    }
  }
}
