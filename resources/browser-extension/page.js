// Runs in the extension's isolated world inside a page: the page's own scripts can't see or change
// it. Reads the page as a tree of roles and names, gives each control a ref the agent can click, and
// never returns password, card or one-time-code values.
;(() => {
  if (globalThis.__sbPage) return

  /** ref → { w: WeakRef to the element, key: what it is (keyOf) } */
  const refs = new Map()
  const ids = new WeakMap()
  /** key → the ref it had; a key seen on two elements at once is `null`, never reused. */
  const byKey = new Map()
  // Each page starts its refs somewhere else, so a ref from the last page never lands on this one.
  let next = 1 + Math.floor(Math.random() * 9000) * 100

  /**
   * What an element is, so the same control keeps its ref when the page draws it again (a framework
   * re-render after a radio is checked swaps the element for a new one). Null for anything too vague
   * to tell apart: no id, no name and no accessible name.
   */
  function keyOf(el) {
    const role = roleOf(el) ?? el.localName
    const label = cap(nameOf(el, role), 80)
    const id = el.id
    const nm = el.getAttribute('name') ?? ''
    if (!id && !nm && !label) return null
    return `${el.localName}|${el.getAttribute('type') ?? ''}|${role}|${id}|${nm}|${el.getAttribute('value') ?? ''}|${label}`
  }

  const alive = (ref) => {
    const el = refs.get(ref)?.w.deref()
    return !!el && el.isConnected
  }

  const refOf = (el) => {
    let r = ids.get(el)
    if (r) return r
    const key = keyOf(el)
    // undefined: never seen; null: seen on two elements at once; else the ref it had.
    const known = key ? byKey.get(key) : undefined
    if (typeof known === 'string' && !alive(known)) r = known
    else {
      r = `ref_${next++}`
      // Two live elements alike: neither one's ref may move to a look-alike later.
      if (key) byKey.set(key, known === undefined ? r : null)
    }
    ids.set(el, r)
    refs.set(r, { w: new WeakRef(el), key })
    return r
  }

  /** The one connected element that is what `key` says, or null when there's none or several. */
  function lookAlike(key) {
    const tag = key.slice(0, key.indexOf('|'))
    let hit = null
    for (const el of document.querySelectorAll(tag)) {
      if (keyOf(el) !== key) continue
      if (hit) return null
      hit = el
    }
    return hit
  }

  const find = (ref) => {
    const e = refs.get(ref)
    if (!e) return { code: 'ref_not_found' }
    const el = e.w.deref()
    if (el && el.isConnected) return { el }
    // Drawn again: the same control, now another element, keeps the ref.
    const again = e.key && byKey.get(e.key) === ref ? lookAlike(e.key) : null
    if (again) {
      ids.set(again, ref)
      refs.set(ref, { w: new WeakRef(again), key: e.key })
      return { el: again }
    }
    refs.delete(ref)
    return { code: 'ref_stale' }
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

  const isFile = (el) => el?.localName === 'input' && (el.getAttribute('type') || '').toLowerCase() === 'file'

  /**
   * What one radio or checkbox of a group says, when its name is the group's question (custom forms
   * label each input with the question and put “Yes” or “No” in a label or the text beside it).
   */
  function optionText(el, name) {
    const seen = new Set([name])
    const say = (t) => {
      t = squash(t)
      return t && !seen.has(t) && t.length <= 120 ? t : ''
    }
    for (const l of el.labels ?? []) {
      const t = say(l.innerText ?? l.textContent)
      if (t) return t
    }
    // The text right after or around it: <input> Yes, or <span><input><span>Yes</span></span>.
    for (let n = el, i = 0; n && i < 3; n = n.parentElement, i++) {
      // Past the box that holds this one option: the text around it belongs to the whole group.
      if (n !== el && n.querySelectorAll('input[type=radio], input[type=checkbox], [role=radio], [role=checkbox]').length > 1) break
      const sib = n.nextElementSibling ?? n.previousElementSibling
      const t = sib && !sib.matches('input, select, textarea') && !sib.querySelector('input, select, textarea') ? say(sib.innerText ?? sib.textContent) : ''
      if (t) return t
    }
    return ''
  }

  const fileNames = (el) => [...(el.files ?? [])].map((f) => f.name)

  /** A file input's line: what it takes and what it has. */
  function fileStates(el) {
    const out = []
    const accept = squash(el.getAttribute('accept'))
    if (accept) out.push(`accepts ${cap(accept, 80)}`)
    if (el.multiple) out.push('multiple')
    if (el.disabled) out.push('disabled')
    if (el.required) out.push('required')
    const names = fileNames(el)
    out.push(names.length ? `has "${quote(cap(names.join(', '), 120))}"` : 'empty')
    return out
  }

  function states(el, role, name = '') {
    const out = []
    if (isFile(el)) return ` (${fileStates(el).join(', ')})`
    if (role === 'heading') out.push(`level=${/^h([1-6])$/.exec(el.localName)?.[1] ?? el.getAttribute('aria-level') ?? '2'}`)
    if (role === 'checkbox' || role === 'radio' || role === 'switch' || role === 'menuitemcheckbox' || role === 'menuitemradio') {
      const c = el.getAttribute('aria-checked') ?? (el.checked ? 'true' : 'false')
      out.push(c === 'true' ? 'checked' : c === 'mixed' ? 'mixed' : 'unchecked')
      if (el.localName === 'input') {
        const opt = optionText(el, name)
        if (opt) out.push(`option="${quote(cap(opt, 80))}"`)
        const v = el.getAttribute('value')
        if (v && v !== 'on' && v !== opt) out.push(`value="${quote(cap(v, 60))}"`)
      }
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') out.push('disabled')
    const ex = el.getAttribute('aria-expanded')
    if (ex) out.push(ex === 'true' ? 'expanded' : 'collapsed')
    if (el.getAttribute('aria-selected') === 'true' || (el.localName === 'option' && el.selected)) out.push('selected')
    if (el.required || el.getAttribute('aria-required') === 'true') out.push('required')
    if (el.getAttribute('aria-current') && el.getAttribute('aria-current') !== 'false') out.push('current')
    if (VALUED.has(role) || el.localName === 'select') {
      const v = valueOf(el)
      if (v !== null && v !== '') out.push(`value="${quote(cap(v, 120))}"`)
    }
    if (el.localName === 'select') {
      // Enough of the list to pick from; switchboard_browser_select lists all of them when one isn't found.
      const opts = [...el.options].map((o) => squash(o.label || o.textContent)).filter(Boolean)
      const shown = opts.slice(0, 12).map((t) => `"${quote(cap(t, 40))}"`)
      if (opts.length) out.push(`${opts.length} options: ${shown.join(' | ')}${opts.length > 12 ? ` | …${opts.length - 12} more` : ''}`)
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
        out.lines.push(lineOf(el, role, depth, interactive))
        out.seen.add(el)
        const name = nameOf(el, role)
        d = depth + 1
        // Its name already says what its text says.
        if (NAMED_BY_CONTENT.has(role) && name) q = true
      }
      if (role === 'textbox' || role === 'searchbox' || el.localName === 'select') continue
      walk(el, d, out, o, q)
    }
  }

  /** One element's line in the snapshot. */
  function lineOf(el, role, depth, interactive) {
    const name = nameOf(el, role)
    const ref = interactive ? ` [${refOf(el)}]` : ''
    return `${'  '.repeat(depth)}- ${isFile(el) ? 'file upload' : role}${name ? ` "${quote(cap(name, 100))}"` : ''}${ref}${states(el, role, name)}`
  }

  /** Every element matching `sel` under `root`, inside open shadow roots too. */
  function deepAll(root, sel, out = []) {
    for (const el of root.querySelectorAll(sel)) out.push(el)
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) deepAll(el.shadowRoot, sel, out)
    return out
  }

  /** The open dialog or modal on top, or null: the innermost one, and of several the one drawn over the others. */
  function topDialog() {
    const shown = deepAll(document, 'dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]').filter((d) => {
      if (d.closest('[data-sb-indicator]')) return false
      const r = d.getBoundingClientRect()
      return r.width > 0 && r.height > 0 && d.checkVisibility({ visibilityProperty: true, opacityProperty: true })
    })
    if (!shown.length) return null
    const leaves = shown.filter((d) => !shown.some((o) => o !== d && d.contains(o)))
    const onTop = leaves.filter((d) => {
      const r = d.getBoundingClientRect()
      const hit = deepAt(Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2)), Math.min(innerHeight - 1, Math.max(0, r.top + Math.min(r.height / 2, 60))))
      return !!hit && (hit === d || d.contains(hit) || d.getRootNode()?.host?.contains?.(hit))
    })
    return (onTop.length ? onTop : leaves).at(-1)
  }

  /** What to read: the element at `ref`, the top dialog (`dialog`), or the whole page. */
  function scopeOf(o) {
    if (o?.ref) {
      const f = find(o.ref)
      return f.el ? { root: f.el } : { code: f.code }
    }
    if (o?.dialog) {
      const d = topDialog()
      return d ? { root: d } : { code: 'no_dialog' }
    }
    return { root: document.body ?? document.documentElement }
  }

  /** Short words for what a hidden file input is for: its label, or the button beside it. */
  function nearText(el) {
    for (const l of el.labels ?? []) {
      const t = squash(l.innerText ?? l.textContent)
      if (t) return t
    }
    for (let p = el.parentElement, i = 0; p && i < 3; p = p.parentElement, i++) {
      if (p.querySelectorAll('input[type=file]').length > 1) break
      const b = [...p.querySelectorAll('button, [role=button], label, a')].find((x) => x !== el && x.checkVisibility() && squash(x.innerText))
      if (b) return squash(b.innerText)
    }
    return ''
  }

  function snapshot(o) {
    const out = { lines: [], truncated: false, seen: new Set() }
    const max = Math.max(50, Math.min(3000, Number(o?.max) || 800))
    const scope = scopeOf(o)
    if (!scope.root) return { ok: false, code: scope.code }
    const root = scope.root
    let depth = 0
    // A part of the page: its own line first, then what's in it.
    if (root !== document.body && root !== document.documentElement) {
      let role = roleOf(root)
      if (role === 'presentation' || role === 'none' || role === 'generic') role = null
      const interactive = (role && INTERACTIVE.has(role)) || root.isContentEditable || (root.hasAttribute('tabindex') && root.tabIndex >= 0)
      out.lines.push(lineOf(root, role ?? root.localName, 0, interactive))
      out.seen.add(root)
      depth = 1
    }
    walk(root, depth, out, { all: o?.all !== false, max }, false)
    // File inputs the page keeps out of sight behind its own button: still where a file goes.
    const hidden = deepAll(root, 'input[type=file]').filter((el) => !out.seen.has(el))
    if (isFile(root) && !out.seen.has(root)) hidden.unshift(root)
    if (hidden.length) {
      out.lines.push('- note "File inputs the page doesn’t draw (behind its own button). Upload into these refs, or the ref of the button."')
      for (const el of hidden.slice(0, 20)) {
        const near = nearText(el)
        out.lines.push(`${lineOf(el, 'button', 1, true)}${near ? ` for "${quote(cap(near, 60))}"` : ''}`)
      }
    }
    const tree = out.lines.join('\n') || '(The page shows nothing readable yet.)'
    return { ok: true, tree, truncated: out.truncated, count: out.lines.length, dialog: root === document.body && !!topDialog() }
  }

  const sized = (el) => {
    const r = el?.getBoundingClientRect?.()
    return !!r && r.width >= 1 && r.height >= 1
  }

  /**
   * What to click for an element: itself, or for an input the page hides behind its own drawing (a
   * custom radio, checkbox or file button with no size) its label, else the nearest box around it
   * that has a size. `via` says which, when it isn't the element.
   */
  function clickTarget(el) {
    if (sized(el) && el.checkVisibility({ visibilityProperty: true })) return { el, via: '' }
    for (const l of el.labels ?? []) if (sized(l) && l.checkVisibility({ visibilityProperty: true })) return { el: l, via: 'its label' }
    const wrap = el.closest?.('label')
    if (wrap && sized(wrap)) return { el: wrap, via: 'its label' }
    for (let p = el.parentElement, i = 0; p && i < 4; p = p.parentElement, i++) {
      // Past a box with other controls in it, a click could land on one of them.
      if (p.querySelectorAll('input, select, textarea, button, a[href], [role=radio], [role=checkbox]').length > 1) break
      if (sized(p) && p.checkVisibility({ visibilityProperty: true })) return { el: p, via: 'the box around it' }
    }
    return null
  }

  /** Where to click an element: its centre, after scrolling it into view, and what's on top there. */
  function locate(ref, scroll) {
    const f = find(ref)
    if (!f.el) return { ok: false, code: f.code }
    const el = f.el
    const t = clickTarget(el)
    if (!t) return { ok: false, code: 'not_visible' }
    // scrollIntoView moves every scrolling box around it too: a list in a modal, the modal, the page.
    if (scroll) t.el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    const r = t.el.getClientRects()[0] ?? t.el.getBoundingClientRect()
    if (!r || (r.width === 0 && r.height === 0)) return { ok: false, code: 'not_visible' }
    const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2))
    const y = Math.min(innerHeight - 1, Math.max(0, r.top + r.height / 2))
    const hit = deepAt(x, y)
    const ours = (n) => !!n?.closest?.('[data-sb-indicator]')
    // Its own label, or the drawing a custom control puts over it, is no cover.
    const same = (n) => n === el || n === t.el || el.contains(n) || n.contains(el) || t.el.contains(n) || [...(el.labels ?? [])].some((l) => l.contains(n))
    const covered = hit && !ours(hit) && !same(hit)
    const role = roleOf(el) ?? el.localName
    const name = cap(nameOf(el, role), 60)
    const opt = role === 'radio' || role === 'checkbox' ? cap(optionText(el, nameOf(el, role)), 40) : ''
    return {
      ok: true,
      x,
      y,
      label: `${role}${name ? ` “${name}”` : ''}${opt ? ` option “${opt}”` : ''}`,
      via: t.via,
      covered: covered ? `${roleOf(hit) ?? hit.localName}${nameOf(hit, roleOf(hit)) ? ` “${cap(nameOf(hit, roleOf(hit)), 40)}”` : ''}` : ''
    }
  }

  const setValue = (el, v) => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v)
  }

  function focus(ref, clear) {
    const f = find(ref)
    if (!f.el) return { ok: false, code: f.code }
    const el = f.el
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    el.focus({ preventScroll: true })
    if (clear) {
      if (el.isContentEditable) {
        const range = document.createRange()
        range.selectNodeContents(el)
        const sel = getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
      } else if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.value) {
        if (typeof el.select === 'function') el.select()
        let all = false
        try {
          all = el.selectionStart === 0 && el.selectionEnd === el.value.length
        } catch {
          /* email, number and dates have no selection to read */
        }
        // What can't be selected to type over (email, number, date) is emptied, the way frameworks see it.
        if (!all) {
          setValue(el, '')
          el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'deleteContentBackward' }))
        }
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

  /** What a checkbox, radio, field or list holds now, for the answer after an action. */
  function stateOf(ref) {
    const el = find(ref).el
    if (!el) return { ok: false }
    const role = roleOf(el) ?? el.localName
    if (['checkbox', 'radio', 'switch'].includes(role)) {
      const c = el.getAttribute('aria-checked') ?? (el.checked ? 'true' : 'false')
      return { ok: true, checked: c === 'true' }
    }
    if (el.localName === 'select') return { ok: true, value: valueOf(el) }
    return { ok: true }
  }

  // ── Lists, files ───────────────────────────────────────────────────────

  const optLabel = (o) => squash(o.label || o.textContent)
  const fold = (s) => squash(s).toLowerCase()

  /** The option that `want` names: its value or text exactly, then the same without case, then the one that starts or has it. */
  function pickOption(opts, want) {
    if (typeof want === 'number') return opts[want] ?? null
    const w = squash(want)
    const lw = w.toLowerCase()
    const tries = [(o) => o.value === want, (o) => optLabel(o) === w, (o) => fold(o.value) === lw || fold(optLabel(o)) === lw, (o) => fold(optLabel(o)).startsWith(lw), (o) => fold(optLabel(o)).includes(lw)]
    for (const t of tries) {
      const hits = opts.filter((o) => !o.disabled && t(o))
      if (hits.length === 1) return hits[0]
      if (hits.length > 1 && t !== tries[3] && t !== tries[4]) return hits[0]
    }
    return null
  }

  /**
   * Choose in a native <select>, the way a choice from its list ends: the option is selected, then
   * the page hears input and change. Chrome draws the open list outside the page, where no click or
   * snapshot reaches, so this is how a list is picked from. `o`: { value | label | index | values }.
   */
  function choose(ref, o) {
    const f = find(ref)
    if (!f.el) return { ok: false, code: f.code }
    let el = f.el
    if (el.localName === 'label' && el.control) el = el.control
    else if (el.localName !== 'select') el = el.querySelector?.('select') ?? el
    if (el.localName !== 'select') return { ok: false, code: 'not_select', role: roleOf(el) ?? el.localName }
    if (el.disabled) return { ok: false, code: 'disabled' }
    const opts = [...el.options]
    const wants = Array.isArray(o.values) ? o.values : [o.index ?? o.value ?? o.label]
    const picked = []
    for (const w of wants) {
      const hit = w === undefined || w === null ? null : pickOption(opts, w)
      if (!hit) return { ok: false, code: 'no_option', want: String(w ?? ''), options: opts.slice(0, 300).map((x) => ({ label: cap(optLabel(x), 80), value: cap(x.value, 80), disabled: x.disabled })), count: opts.length }
      picked.push(hit)
    }
    if (picked.length > 1 && !el.multiple) return { ok: false, code: 'not_multiple' }
    el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    el.focus({ preventScroll: true })
    const before = opts.map((x) => x.selected).join()
    const sel = Object.getOwnPropertyDescriptor(HTMLOptionElement.prototype, 'selected').set
    if (el.multiple) for (const x of opts) sel.call(x, picked.includes(x))
    else Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex').set.call(el, picked[0].index)
    const changed = opts.map((x) => x.selected).join() !== before
    // Also when nothing changed: a page may wait for change to take a choice that was already there.
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
    return { ok: true, chosen: picked.map(optLabel), changed, value: valueOf(el) }
  }

  /**
   * The file input an element stands for: itself, the input its label is for, one inside it or
   * around it, or the only one in the box it sits in (an “Upload resume” button beside a hidden
   * input). Null when there's none, or several and none of them clearly its own.
   */
  function fileInputFor(el) {
    if (isFile(el)) return el
    if (el.localName === 'label' && isFile(el.control)) return el.control
    const inner = el.querySelectorAll?.('input[type=file]') ?? []
    if (inner.length === 1) return inner[0]
    const lab = el.closest?.('label')
    if (lab && isFile(lab.control)) return lab.control
    for (const id of squash(el.getAttribute?.('aria-controls')).split(' ').filter(Boolean)) {
      const c = el.getRootNode().getElementById?.(id) ?? document.getElementById(id)
      if (isFile(c)) return c
    }
    for (let p = el.parentElement, i = 0; p && i < 5; p = p.parentElement, i++) {
      const all = p.querySelectorAll('input[type=file]')
      if (all.length === 1) return all[0]
      if (all.length > 1) break
    }
    return null
  }

  const bytesOf = (b64) => {
    if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(b64)
    const bin = atob(b64)
    const out = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
    return out
  }

  /** What `accept` lets the file chooser offer: does this file fit? (A page may still take others.) */
  function accepts(input, name, type) {
    const list = squash(input.getAttribute('accept')).toLowerCase().split(',').map((x) => x.trim()).filter(Boolean)
    if (!list.length) return true
    const ext = (/\.[^.]+$/.exec(name.toLowerCase()) ?? [''])[0]
    return list.some((a) => (a.startsWith('.') ? a === ext : a.endsWith('/*') ? type.startsWith(a.slice(0, -1)) : a === type))
  }

  /**
   * Put files in the file input `ref` stands for (or `selector` finds, or the only one on the page or
   * in its dialog), as the file chooser does: input.files, then input and change. The bytes came
   * from the agent's own side; nothing here reads a disk.
   */
  function setFiles(ref, selector, files) {
    let el = null
    if (ref) {
      const f = find(ref)
      if (!f.el) return { ok: false, code: f.code }
      el = f.el
    } else if (selector) {
      try {
        el = document.querySelector(selector)
      } catch {
        return { ok: false, code: 'bad_selector' }
      }
      if (!el) return { ok: false, code: 'no_match' }
    } else {
      const all = deepAll(topDialog() ?? document, 'input[type=file]')
      if (all.length !== 1) return { ok: false, code: all.length ? 'many_file_inputs' : 'no_file_input', count: all.length }
      el = all[0]
    }
    const input = fileInputFor(el)
    if (!input) return { ok: false, code: 'no_file_input', role: roleOf(el) ?? el.localName }
    if (input.disabled) return { ok: false, code: 'disabled' }
    if (files.length > 1 && !input.multiple) return { ok: false, code: 'one_file' }
    const dt = new DataTransfer()
    for (const x of files) dt.items.add(new File([bytesOf(x.data)], x.name, { type: x.type, lastModified: Date.now() }))
    input.files = dt.files
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    input.dispatchEvent(new Event('change', { bubbles: true }))
    const role = roleOf(input) ?? 'input'
    const name = nameOf(input, role)
    const near = nearText(input)
    return {
      ok: true,
      input: name && name !== 'Choose file' ? name : near || 'the file input',
      ref: refOf(input),
      names: fileNames(input),
      odd: files.filter((x) => !accepts(input, x.name, x.type)).map((x) => x.name),
      accept: squash(input.getAttribute('accept'))
    }
  }

  // ── Scrolling ──────────────────────────────────────────────────────────

  const scrolls = (n) => {
    const cs = getComputedStyle(n)
    return /(auto|scroll|overlay)/.test(cs.overflowY) && n.scrollHeight > n.clientHeight + 1
  }

  /** The element or the nearest box around it that scrolls, crossing into the host of a shadow root. */
  function scrollerOf(el) {
    for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement ?? n.getRootNode?.()?.host) if (n.nodeType === 1 && scrolls(n)) return n
    return null
  }

  /** In a dialog: the dialog if it scrolls, else the biggest box in it that does. */
  function scrollerIn(d) {
    if (scrolls(d)) return d
    let best = null
    for (const n of deepAll(d, '*')) if (scrolls(n) && (!best || n.clientHeight * n.clientWidth > best.clientHeight * best.clientWidth)) best = n
    return best
  }

  /** What a scroll moves: the box around `ref`; without one, the open dialog's; else the page (null). */
  function scroller(ref) {
    if (ref) {
      const el = find(ref).el
      return el ? scrollerOf(el) : null
    }
    const d = topDialog()
    return d ? scrollerIn(d) : null
  }

  function scrollInfo(ref) {
    if (ref && !find(ref).el) return { ok: false, code: find(ref).code }
    const el = scroller(ref)
    if (el) {
      const r = el.getBoundingClientRect()
      const x = Math.min(innerWidth - 1, Math.max(0, r.left + r.width / 2))
      const y = Math.min(innerHeight - 1, Math.max(0, r.top + Math.min(r.height / 2, 200)))
      const what = el.closest('dialog, [role=dialog], [role=alertdialog], [aria-modal=true]') ? 'the dialog' : `the ${roleOf(el) ?? 'box'} it’s in`
      return { ok: true, y: el.scrollTop, height: el.scrollHeight, view: el.clientHeight, canScroll: true, x, at: y, what }
    }
    const h = document.documentElement.scrollHeight
    return { ok: true, y: scrollY, height: h, view: innerHeight, canScroll: h > innerHeight, x: innerWidth / 2, at: innerHeight / 2, what: 'the page' }
  }

  function scrollBy(ref, dy) {
    const el = scroller(ref)
    ;(el ?? window).scrollBy({ top: dy, behavior: 'instant' })
    return true
  }

  /** Bring the element into view, inside every box that scrolls around it. */
  function reveal(ref) {
    const f = find(ref)
    if (!f.el) return { ok: false, code: f.code }
    const t = clickTarget(f.el) ?? { el: f.el.parentElement ?? f.el }
    t.el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    const r = t.el.getBoundingClientRect()
    const inView = r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
    const role = roleOf(f.el) ?? f.el.localName
    const name = cap(nameOf(f.el, role), 60)
    return { ok: true, inView, label: `${role}${name ? ` “${name}”` : ''}` }
  }

  /**
   * Waits until the page stops changing (no element added, removed or switched for `quiet` ms), at
   * most `max` ms: a form that checks a choice, or opens the next step, has had its turn then.
   */
  function settle(quiet = 150, max = 1000) {
    return new Promise((resolve) => {
      let timer
      const done = () => {
        clearTimeout(timer)
        clearTimeout(limit)
        obs.disconnect()
        resolve(true)
      }
      const obs = new MutationObserver(() => {
        clearTimeout(timer)
        timer = setTimeout(done, quiet)
      })
      obs.observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['aria-checked', 'aria-expanded', 'aria-selected', 'aria-invalid', 'aria-disabled', 'disabled', 'hidden', 'open', 'checked'] })
      timer = setTimeout(done, quiet)
      const limit = setTimeout(done, max)
    })
  }

  function text(max, o) {
    const scope = scopeOf(o)
    if (!scope.root) return { ok: false, code: scope.code }
    const t = (scope.root?.innerText ?? '').replace(/\n{3,}/g, '\n\n').trim()
    return { ok: true, text: t.slice(0, max), truncated: t.length > max, dialog: scope.root === document.body && !!topDialog() }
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

  // ── Without the debugger ────────────────────────────────────────────────
  // Chrome won't let an extension debug a page that holds another extension's frame. Then input
  // goes through the page itself: the site sees script events (not trusted ones), which nearly every
  // page accepts for clicks, typing and Enter in a form.

  const deepAt = (x, y) => {
    let hit = document.elementFromPoint(x, y)
    while (hit?.shadowRoot) {
      const inner = hit.shadowRoot.elementFromPoint(x, y)
      if (!inner || inner === hit) break
      hit = inner
    }
    return hit
  }

  function domClick(ref, x, y, button, double) {
    let el
    if (ref) {
      const f = find(ref)
      if (!f.el) return { ok: false, code: f.code }
      el = f.el
      ;(clickTarget(el)?.el ?? el).scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' })
    } else el = deepAt(x, y)
    if (!el || el.closest('[data-sb-indicator]')) return { ok: false, code: 'not_visible' }
    const r = el.getBoundingClientRect()
    const at = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: button === 'right' ? 2 : 0 }
    const ptr = { ...at, pointerId: 1, isPrimary: true, pointerType: 'mouse' }
    el.dispatchEvent(new PointerEvent('pointerdown', ptr))
    el.dispatchEvent(new MouseEvent('mousedown', at))
    if (typeof el.focus === 'function') el.focus({ preventScroll: true })
    el.dispatchEvent(new PointerEvent('pointerup', ptr))
    el.dispatchEvent(new MouseEvent('mouseup', at))
    if (button === 'right') {
      el.dispatchEvent(new MouseEvent('contextmenu', at))
      return { ok: true }
    }
    // A link to a new tab opens as a background tab in the agent's group.
    const a = el.closest('a[href]')
    const target = (a?.getAttribute('target') || '').toLowerCase()
    if (a && /^https?:/.test(a.href) && target && !['_self', '_top', '_parent'].includes(target)) {
      void chrome.runtime.sendMessage({ t: 'openTab', url: a.href })
      return { ok: true, opened: true }
    }
    // click() also does what a real click does: follows links, ticks boxes, submits forms.
    el.click()
    if (double) el.dispatchEvent(new MouseEvent('dblclick', { ...at, detail: 2 }))
    return { ok: true }
  }

  const editable = (el) => !!el && (el.isContentEditable || el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'image', 'range', 'color'].includes(el.type)))

  function insert(el, text) {
    const before = 'value' in el ? el.value : el.textContent
    let done = false
    try {
      done = document.execCommand('insertText', false, text)
    } catch {
      /* not editable this way */
    }
    const after = 'value' in el ? el.value : el.textContent
    if (done && after !== before) return
    if (!('value' in el)) return
    // Frameworks (React and others) watch the native setter, so set the value through it.
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? el.value.length
    Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, el.value.slice(0, start) + text + el.value.slice(end))
    el.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: text }))
    el.dispatchEvent(new Event('change', { bubbles: true }))
  }

  function domType(ref, text, clear) {
    let el = document.activeElement
    if (ref) {
      const f = focus(ref, clear)
      if (!f.ok) return f
      el = find(ref).el
    }
    if (!editable(el)) return { ok: false, code: 'not_editable' }
    if (text) insert(el, text)
    else if (ref && clear) document.execCommand('delete')
    return { ok: true }
  }

  /** One key, as the page would see it from a person; Enter, Tab, Backspace and Delete also do their job. */
  function domKey(k, bits) {
    const el = document.activeElement && document.activeElement !== document.body ? document.activeElement : document.body
    const init = { key: k.key, code: k.code, keyCode: k.keyCode, which: k.keyCode, bubbles: true, cancelable: true, composed: true, altKey: !!(bits & 1), ctrlKey: !!(bits & 2), metaKey: !!(bits & 4), shiftKey: !!(bits & 8) }
    const go = el.dispatchEvent(new KeyboardEvent('keydown', init))
    if (go) {
      const shortcut = bits & 7
      // Ctrl+A or Cmd+A in a field: all of its text, as the key does there.
      if (bits & 6 && !(bits & 1) && k.key.toLowerCase() === 'a' && editable(el)) {
        if (typeof el.select === 'function') el.select()
        else document.execCommand('selectAll')
      } else if (k.key === 'Enter' && !shortcut) {
        if (el instanceof HTMLInputElement && el.form) el.form.requestSubmit()
        else if (el instanceof HTMLTextAreaElement || el.isContentEditable) insert(el, '\n')
        else if (el.matches?.('a[href], button, [role="button"], [role="link"], summary')) el.click()
      } else if (k.key === 'Tab') {
        const all = [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]')].filter((n) => n.tabIndex >= 0 && !n.disabled && n.checkVisibility())
        const i = all.indexOf(el)
        all.at((i + (bits & 8 ? -1 : 1)) % all.length)?.focus()
      } else if ((k.key === 'Backspace' || k.key === 'Delete') && editable(el)) {
        document.execCommand(k.key === 'Backspace' ? 'delete' : 'forwardDelete')
      } else if (k.text && !shortcut && k.key !== 'Enter' && editable(el)) insert(el, k.text)
    }
    el.dispatchEvent(new KeyboardEvent('keyup', init))
    return { ok: true }
  }

  /** Which history entry this is: it changes with every step, also to the same address. */
  const entry = () => `${globalThis.navigation?.currentEntry?.key ?? history.length} ${location.href}`

  /** Back or forward in the page's own history; false when there's only this page in it. */
  function go(dir) {
    if (history.length < 2) return { ok: false }
    if (dir === 'forward') history.forward()
    else history.back()
    return { ok: true }
  }

  globalThis.__sbPage = { snapshot, locate, focus, text, scrollInfo, scrollBy, reveal, settle, stateOf, choose, setFiles, armLinks, domClick, domType, domKey, go, entry, ratio: () => devicePixelRatio }
})()
