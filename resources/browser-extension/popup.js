const $ = (id) => document.getElementById(id)
const ask = (m) => chrome.runtime.sendMessage(m)

const STATES = {
  ready: 'Connected to Switchboard',
  unpaired: 'Not paired yet',
  connecting: 'Connecting to Switchboard…',
  offline: 'Switchboard isn’t reachable'
}

let portTouched = false
let shownBlocked = ''

async function refresh() {
  const s = await ask({ t: 'status' })
  if (!s) return
  const st = $('status')
  st.dataset.state = s.state
  $('status-text').textContent = s.state === 'offline' && s.error ? s.error : STATES[s.state] ?? s.state
  $('pair').hidden = s.state !== 'unpaired'
  $('ready').hidden = s.state !== 'ready'
  if (s.state === 'unpaired') $('pair-error').textContent = s.error ?? ''
  showWho(s)
  $('enabled').checked = s.enabled
  $('mode').hidden = s.state === 'unpaired' && !s.paired
  for (const r of document.querySelectorAll('input[name="mode"]')) r.checked = r.value === s.mode
  showBlocked(s.mode === 'compatible' ? null : s.blocked)
  $('sites').hidden = s.state !== 'ready' || s.sites !== 'all'
  if (!portTouched) $('port').value = String(s.port)
  const list = $('driving')
  list.replaceChildren(
    ...s.driving.map((d) => {
      const li = document.createElement('li')
      const who = document.createElement('span')
      who.textContent = `@${d.name}`
      const tabs = document.createElement('span')
      tabs.className = 'tabs'
      tabs.textContent = `${d.tabs} tab${d.tabs === 1 ? '' : 's'}`
      li.append(who, tabs)
      return li
    })
  )
  $('idle').hidden = s.driving.length > 0
  $('stop-all').hidden = s.driving.length === 0
}

/** Which Chrome profile and account Switchboard knows this browser as, and whether it's paired and connected. */
function showWho(s) {
  const p = s.profile
  $('who').hidden = !s.paired && s.state !== 'ready'
  $('who-profile').textContent = p?.name ? `${p.name}${p.dir ? ` (${p.dir})` : ''}` : s.state === 'ready' ? s.name || 'Chrome' : 'Known once connected'
  $('who-account-row').hidden = !p?.email
  $('who-account').textContent = p?.email ?? ''
  $('who-machine-row').hidden = !s.machine
  $('who-machine').textContent = s.machine ?? ''
  $('who-paired').textContent = s.paired ? (s.connected ? 'Paired, connected now' : 'Paired, not connected now') : 'Not paired'
  $('unpair-box').hidden = !s.paired
}

/** Who kept Direct out of the last page, with a button to each one's own page in Chrome. */
function showBlocked(b) {
  // Drawn again only when it changed, so a button keeps the keyboard focus.
  const key = JSON.stringify(b ?? null)
  if (key === shownBlocked) return
  shownBlocked = key
  $('blocked').hidden = !b
  if (!b) return
  const names = b.by.map((x) => x.name ?? `ID ${x.id}`)
  const who = names.length ? new Intl.ListFormat('en', { type: 'conjunction' }).format(names) : 'Another extension'
  $('blocked-title').textContent = `${who} blocked Direct${b.site ? ` on ${new URL(b.site).host}` : ''}`
  $('blocked-open').replaceChildren(
    ...b.by.map((x, i) => {
      const open = document.createElement('button')
      open.type = 'button'
      open.textContent = `Open ${names[i]} details`
      open.addEventListener('click', () => void ask({ t: 'openDetails', id: x.id }))
      return open
    })
  )
}

$('mode').addEventListener('change', async (e) => {
  if (e.target.name !== 'mode') return
  await ask({ t: 'setMode', mode: e.target.value })
  void refresh()
})

$('pair-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const code = $('code').value.replace(/\D/g, '')
  if (code.length !== 6) {
    $('pair-error').textContent = 'The code has six digits.'
    return
  }
  $('pair-error').textContent = ''
  const r = await ask({ t: 'pair', code })
  if (!r?.ok) $('pair-error').textContent = r?.error ?? 'Couldn’t send the code.'
  $('code').value = ''
  setTimeout(refresh, 400)
})

$('port-form').addEventListener('submit', async (e) => {
  e.preventDefault()
  const r = await ask({ t: 'setPort', port: $('port').value })
  $('port-error').textContent = r?.ok ? '' : (r?.error ?? 'Couldn’t save the port.')
  portTouched = false
  setTimeout(refresh, 400)
})
$('port').addEventListener('input', () => (portTouched = true))

$('enabled').addEventListener('change', async (e) => {
  await ask({ t: 'setEnabled', on: e.target.checked })
  void refresh()
})

$('ask-again').addEventListener('click', async () => {
  await ask({ t: 'askAgain' })
  setTimeout(refresh, 200)
})

$('copy-diag').addEventListener('click', async () => {
  const d = await ask({ t: 'diagnostics' })
  try {
    await navigator.clipboard.writeText(JSON.stringify(d, null, 2))
    $('diag-note').textContent = `Copied ${d?.events?.length ?? 0} events.`
  } catch {
    $('diag-note').textContent = 'Couldn’t copy. Try again with the popup focused.'
  }
})

$('unpair').addEventListener('click', async () => {
  const r = await ask({ t: 'unpair' })
  $('unpair-note').textContent = r?.ok ? 'Unpaired. Switchboard no longer uses this profile.' : 'Nothing to unpair while Switchboard isn’t connected.'
  setTimeout(refresh, 300)
})

$('stop-all').addEventListener('click', async () => {
  await ask({ t: 'stopAll' })
  void refresh()
})

void ask({ t: 'reconnect' })
void refresh()
setInterval(refresh, 1000)
