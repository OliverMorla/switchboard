const $ = (id) => document.getElementById(id)
const ask = (m) => chrome.runtime.sendMessage(m)

const STATES = {
  ready: 'Connected to Switchboard',
  unpaired: 'Not paired yet',
  connecting: 'Connecting to Switchboard…',
  offline: 'Switchboard isn’t reachable'
}

let portTouched = false

async function refresh() {
  const s = await ask({ t: 'status' })
  if (!s) return
  const st = $('status')
  st.dataset.state = s.state
  $('status-text').textContent = s.state === 'offline' && s.error ? s.error : STATES[s.state] ?? s.state
  $('pair').hidden = s.state !== 'unpaired'
  $('ready').hidden = s.state !== 'ready'
  if (s.state === 'unpaired') $('pair-error').textContent = s.error ?? ''
  $('enabled').checked = s.enabled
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

$('stop-all').addEventListener('click', async () => {
  await ask({ t: 'stopAll' })
  void refresh()
})

void ask({ t: 'reconnect' })
void refresh()
setInterval(refresh, 1000)
