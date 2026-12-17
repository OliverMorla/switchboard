// Runs in the extension's isolated world inside a page: the page's own scripts can't see or change
// it. Reads the page as a tree of roles and names, gives each control a ref the agent can click, and
// never returns password, card or one-time-code values.
;(() => {
  if (globalThis.__sbPage) return

  const refs = new Map()
  const ids = new WeakMap()
  // Each page starts its refs somewhere else, so a ref from the last page never lands on this one.
  let next = 1 + Math.floor(Math.random() * 9000) * 100

  const refOf = (el) => {
    let r = ids.get(el)
    if (!r) {
      r = `ref_${next++}`
      ids.set(el, r)
      refs.set(r, new WeakRef(el))
    }
    return r
  }
  const find = (ref) => {
    const w = refs.get(ref)
    if (!w) return { code: 'ref_not_found' }
    const el = w.deref()
    if (!el || !el.isConnected) {
      refs.delete(ref)
      return { code: 'ref_stale' }
    }
    return { el }
  }

  const INTERACTIVE = new Set(['link', 'button', 'textbox', 'searchbox', 'checkbox', 'radio', 'combobox', 'listbox', 'slider', 'spinbutton', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem'])
  const NAMED_BY_CONTENT = new Set(['link', 'button', 'heading', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'option', 'treeitem', 'cell', 'columnheader', 'rowheader', 'switch', 'checkbox', 'radio', 'legend', 'label'])
  const VALUED = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'slider'])
  const TAGS = {
    button: 'button',
    summary: 'button',
    textarea: 'textbox',
    img: 'img',
    nav: 'navigation',
    main: 'main',
    header: 'banner',
    footer: 'contentinfo',
    aside: 'complementary',
    form: 'form',
    dialog: 'dialog',
    table: 'table',
    tr: 'row',
    th: 'columnheader',
    td: 'cell',
    ul: 'list',
    ol: 'list',
    li: 'listitem',
    option: 'option',
    article: 'article',
    fieldset: 'group',
    legend: 'legend',
    figure: 'figure',
    iframe: 'iframe',
    label: 'label',
    h1: 'heading',
    h2: 'heading',
    h3: 'heading',
    h4: 'heading',
    h5: 'heading',
    h6: 'heading'
  }
  const SKIP = new Set(['script', 'style', 'noscript', 'template', 'head', 'meta', 'link', 'path', 'defs'])

  const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()
  const cap = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s)
  const quote = (s) => s.replace(/"/g, '\\"')

  function inputRole(el) {
    switch ((el.getAttribute('type') || 'text').toLowerCase()) {
      case 'hidden':
        return null
      case 'checkbox':
        return el.getAttribute('role') === 'switch' ? 'switch' : 'checkbox'
      case 'radio':
        return 'radio'
      case 'range':
        return 'slider'
      case 'number':
        return 'spinbutton'
      case 'search':
        return 'searchbox'
      case 'button':
      case 'submit':
      case 'reset':
      case 'image':
      case 'file':
        return 'button'
      default:
        return el.list ? 'combobox' : 'textbox'
    }
  }

  function roleOf(el) {
    const r = el.getAttribute('role')
    if (r) return r.trim().split(/\s+/)[0].toLowerCase()
    const tag = el.localName
    if (tag === 'a' || tag === 'area') return el.hasAttribute('href') ? 'link' : null
    if (tag === 'input') return inputRole(el)
    if (tag === 'select') return el.multiple || el.size > 1 ? 'listbox' : 'combobox'
    if (tag === 'section') return el.hasAttribute('aria-label') || el.hasAttribute('aria-labelledby') ? 'region' : null
    if (tag === 'svg') return el.getAttribute('aria-label') || el.querySelector(':scope > title') ? 'img' : null
    if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox'
    return TAGS[tag] ?? null
  }

  function nameOf(el, role) {
    const aria = squash(el.getAttribute('aria-label'))
    if (aria) return aria
    const by = el.getAttribute('aria-labelledby')
    if (by) {
      const t = squash(by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' '))
      if (t) return t
    }
    if (el.labels?.length) {
      const t = squash([...el.labels].map((l) => l.textContent).join(' '))
      if (t) return t
    }
    const tag = el.localName
    if (tag === 'img' || tag === 'area' || (tag === 'input' && el.type === 'image')) return squash(el.getAttribute('alt') || el.getAttribute('title'))
    if (tag === 'svg') return squash(el.querySelector(':scope > title')?.textContent)
    if (tag === 'input' && ['button', 'submit', 'reset'].includes(el.type)) return squash(el.value || el.type)
    if (tag === 'input' && el.type === 'file') return 'Choose file'
    if (NAMED_BY_CONTENT.has(role)) {
      const t = squash(el.innerText ?? el.textContent)
      if (t) return t
    }
    return squash(el.getAttribute('title') || el.getAttribute('placeholder'))
  }

  /** Fields whose value an agent must never read back: passwords, cards, one-time codes. */
  function sensitive(el) {
    const type = (el.getAttribute('type') || '').toLowerCase()
    if (el.localName === 'input' && (type === 'password' || type === 'hidden')) return true
    if (/\bcc-|one-time-code|password/i.test(el.getAttribute('autocomplete') || '')) return true
    const sec = getComputedStyle(el).webkitTextSecurity
    if (sec && sec !== 'none') return true
    return /(cvv|cvc|card.?number|ccnum|security.?code|\botp\b|passcode)/i.test(`${el.getAttribute('name') || ''} ${el.id || ''}`)
  }

  function valueOf(el) {
    if (sensitive(el)) return '[hidden]'
    if (el.localName === 'select') return squash([...el.selectedOptions].map((o) => o.textContent).join(', '))
    if ('value' in el && typeof el.value === 'string') return el.value
    if (el.isContentEditable) return squash(el.innerText)
    return null
  }

  function states(el, role) {
    const out = []
    if (role === 'heading') out.push(`level=${/^h([1-6])$/.exec(el.localName)?.[1] ?? el.getAttribute('aria-level') ?? '2'}`)
    if (role === 'checkbox' || role === 'radio' || role === 'switch' || role === 'menuitemcheckbox' || role === 'menuitemradio') {
      const c = el.getAttribute('aria-checked') ?? (el.checked ? 'true' : 'false')
      out.push(c === 'true' ? 'checked' : c === 'mixed' ? 'mixed' : 'unchecked')
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') out.push('disabled')
    const ex = el.getAttribute('aria-expanded')
    if (ex) out.push(ex === 'true' ? 'expanded' : 'collapsed')
    if (el.getAttribute('aria-selected') === 'true' || (el.localName === 'option' && el.selected)) out.push('selected')
    if (el.required || el.getAttribute('aria-required') === 'true') out.push('required')
    if (el.getAttribute('aria-current') && el.getAttribute('aria-current') !== 'false') out.push('current')
    if (VALUED.has(role)) {
      const v = valueOf(el)
      if (v !== null && v !== '') out.push(`value="${quote(cap(v, 120))}"`)
    }
    if (role === 'link') {
      const h = el.getAttribute('href') || ''
      if (h && !h.startsWith('javascript:')) out.push(`href="${quote(cap(h, 100))}"`)
    }
    return out.length ? ` (${out.join(', ')})` : ''
  }

  function kids(node) {
    if (node.nodeType === 1 && node.shadowRoot) return node.shadowRoot.childNodes
    if (node.nodeType === 1 && node.localName === 'slot') {
      const a = node.assignedNodes({ flatten: true })
      return a.length ? a : node.childNodes
    }
    return node.childNodes
  }

  function walk(node, depth, out, o, quiet) {
    for (const child of kids(node)) {
      if (out.lines.length >= o.max) {
        out.truncated = true
        return
      }
      if (child.nodeType === 3) {
        if (!o.all || quiet) continue
        const t = squash(child.data)
        if (t.length > 1) out.lines.push(`${'  '.repeat(depth)}- text "${quote(cap(t, 200))}"`)
        continue
      }
      if (child.nodeType !== 1) continue
      const el = child
      if (SKIP.has(el.localName) || el.hasAttribute('data-sb-indicator') || el.getAttribute('aria-hidden') === 'true' || el.inert) continue
      const cs = getComputedStyle(el)
      if (cs.display === 'none') continue
      if (cs.display !== 'contents' && !el.checkVisibility({ visibilityProperty: true })) continue
      let role = roleOf(el)
      if (role === 'presentation' || role === 'none' || role === 'generic') role = null
      const focusable = el.hasAttribute('tabindex') && el.tabIndex >= 0
      const interactive = (role && INTERACTIVE.has(role)) || el.isContentEditable || focusable
      if (!role && focusable) role = 'generic'
      const show = role && (o.all || interactive)
      let d = depth
      let q = quiet
      if (show) {
        const name = nameOf(el, role)
        const ref = interactive ? ` [${refOf(el)}]` : ''
        out.lines.push(`${'  '.repeat(depth)}- ${role}${name ? ` "${quote(cap(name, 100))}"` : ''}${ref}${states(el, role)}`)
        d = depth + 1
        // Its name already says what its text says.
        if (NAMED_BY_CONTENT.has(role) && name) q = true
      }
      if (role === 'textbox' || role === 'searchbox' || el.localName === 'select') continue
      walk(el, d, out, o, q)
    }
  }

  function snapshot(o) {
    const out = { lines: [], truncated: false }
    const max = Math.max(50, Math.min(3000, Number(o?.max) || 800))
    if (document.body) walk(document.body, 0, out, { all: o?.all !== false, max }, false)
    return { tree: out.lines.join('\n') || '(The page shows nothing readable yet.)', truncated: out.truncated, count: out.lines.length }
  }

  /** Where to click an element: its centre, after scrolling it into view, and what's on top there. */
  function locate(ref, scroll) {
    const f = find(ref)
    if (!f.el) return { ok: false, code: f.code }
    const el = f.el
    if (scroll) el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const r = el.getClientRects()[0] ?? el.getBoundingClientRect()
    if (!r || (r.width === 0 && r.height === 0)) return { ok: false, code: 'not_visible' }
    const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2))
    const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2))
    let hit = document.elementFromPoint(x, y)
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y)
      if (!inner || inner === hit) break
      hit = inner
    }
    const ours = (n) => !!n?.closest?.('[data-sb-indicator]')
    const covered = hit && !ours(hit) && hit !== el && !el.contains(hit) && !hit.contains(el)
    const role = roleOf(el) ?? el.localName
    const name = cap(nameOf(el, role), 60)
    return { ok: true, x, y, label: `${role}${name ? ` “${name}”` : ''}`, covered: covered ? `${roleOf(hit) ?? hit.localName}${nameOf(hit, roleOf(hit)) ? ` “${cap(nameOf(hit, roleOf(hit)), 40)}”` : ''}` : '' }
  }

  function focus(ref, clear) {
    const f = find(ref)
    if (!f.el) return { ok: false, code: f.code }
    const el = f.el
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    el.focus({ preventScroll: true })
    if (clear) {
      if (typeof el.select === 'function') el.select()
      else if (el.isContentEditable) {
        const range = document.createRange()
        range.selectNodeContents(el)
        const sel = getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
      }
    } else if (typeof el.setSelectionRange === 'function') {
      try {
        el.setSelectionRange(el.value.length, el.value.length)
      } catch {
        /* types without a caret (email, number) */
      }
    }
    return { ok: true }
  }

  function text(max) {
    const t = (document.body?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim()
    return { text: t.slice(0, max), truncated: t.length > max }
  }

  function scroller(ref) {
    if (!ref) return null
    let el = find(ref).el
    while (el && el !== document.body) {
      const cs = getComputedStyle(el)
      if (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight) return el
      el = el.parentElement
    }
    return null
  }

  function scrollInfo(ref) {
    const el = scroller(ref)
    if (el) return { y: el.scrollTop, height: el.scrollHeight, canScroll: true }
    const h = document.documentElement.scrollHeight
    return { y: scrollY, height: h, canScroll: h > innerHeight }
  }

  function scrollBy(ref, dy) {
    const el = scroller(ref)
    ;(el ?? window).scrollBy({ top: dy, behavior: 'instant' })
    return true
  }

  // For a moment around each agent click, a link that would open a new tab or window opens as a
  // background tab in the agent's group instead, so nothing comes to the front.
  let armedUntil = 0
  let guarded = false
  function armLinks(ms) {
    armedUntil = Date.now() + ms
    if (guarded) return true
    guarded = true
    document.addEventListener(
      'click',
      (e) => {
        if (Date.now() > armedUntil || !e.isTrusted || e.button !== 0) return
        const a = e.composedPath().find((n) => n instanceof HTMLAnchorElement && n.href)
        if (!a) return
        const target = (a.getAttribute('target') || '').toLowerCase()
        if (!target || target === '_self' || target === '_top' || target === '_parent') return
        if (!/^https?:/.test(a.href)) return
        e.preventDefault()
        void chrome.runtime.sendMessage({ t: 'openTab', url: a.href })
      },
      true
    )
    return true
  }

  globalThis.__sbPage = { snapshot, locate, focus, text, scrollInfo, scrollBy, armLinks }
})()
