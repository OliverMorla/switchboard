// The page the service worker shows when Switchboard can't be reached. It tries again by itself when the
// phone comes back online or to the front, and every 15 seconds; the button does it now.
const theme = localStorage.getItem('sb.theme')
if (theme === 'light' || theme === 'dark') document.documentElement.classList.add(theme)
const again = document.getElementById('again')
const said = document.getElementById('said')
let busy = false
async function retry(byHand) {
  if (busy) return
  busy = true
  again.setAttribute('aria-busy', 'true')
  if (byHand) said.textContent = 'Trying again…'
  try {
    // The app's own page, past the service worker's fallback: only a real answer counts.
    const r = await fetch('./', { cache: 'no-store' })
    if (r.ok) return location.reload()
  } catch {
    /* still away */
  }
  busy = false
  again.removeAttribute('aria-busy')
  if (byHand) said.textContent = 'Still can’t reach it.'
}
again.addEventListener('click', () => void retry(true))
addEventListener('online', () => void retry(false))
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void retry(false))
setInterval(() => document.visibilityState === 'visible' && void retry(false), 15000)
