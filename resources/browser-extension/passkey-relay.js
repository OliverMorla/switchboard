// The extension's side of passkey-main.js: passes "a passkey prompt opened / closed" from the page to
// the service worker, and a cancel from Switchboard back to the page. All it passes is an id and
// whether the page is signing in or making a passkey; the worker adds the frame's site from Chrome.
;(() => {
  if (globalThis.__switchboardPasskeyRelay) return
  globalThis.__switchboardPasskeyRelay = true
  document.addEventListener('switchboard-passkey', (e) => {
    let d
    try {
      d = JSON.parse(String(e.detail))
    } catch {
      return
    }
    if (!d || (d.t !== 'open' && d.t !== 'closed') || typeof d.id !== 'string' || !/^[a-z0-9]{1,24}$/.test(d.id)) return
    chrome.runtime.sendMessage({ t: 'passkey', state: d.t, id: d.id, kind: d.kind === 'create' ? 'create' : 'get' }).catch(() => {})
  })
  chrome.runtime.onMessage.addListener((m, sender) => {
    if (sender.id === chrome.runtime.id && m?.t === 'passkeyCancel') document.dispatchEvent(new CustomEvent('switchboard-passkey-cancel', { detail: String(m.id ?? '') }))
  })
})()
