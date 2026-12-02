// Switchboard's service worker: shows notifications the hub pushes while the app is closed, and
// answers Allow/Deny on an approval without opening the app (where the phone shows buttons).
// It caches nothing: Switchboard only works while it can reach the hub anyway.

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()))

self.addEventListener('push', (e) => {
  let m = {}
  try {
    m = e.data ? e.data.json() : {}
  } catch {
    m = { title: 'Switchboard', body: e.data ? e.data.text() : '' }
  }
  const options = {
    body: m.body || '',
    tag: m.tag,
    renotify: !!m.tag,
    icon: './icon-192.png',
    badge: './icon-192.png',
    data: { url: m.url || './', approval: m.approval },
    requireInteraction: !!m.approval
  }
  if (m.approval) {
    options.actions = [
      { action: 'allow', title: 'Allow' },
      { action: 'deny', title: 'Deny' }
    ]
  }
  e.waitUntil(self.registration.showNotification(m.title || 'Switchboard', options))
})

self.addEventListener('notificationclick', (e) => {
  const n = e.notification
  const { url, approval } = n.data || {}
  n.close()
  if (approval && (e.action === 'allow' || e.action === 'deny')) {
    e.waitUntil(
      fetch('./push/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id: approval.id, token: approval.token, allow: e.action === 'allow' })
      }).then(
        (r) => (r.ok ? undefined : self.registration.showNotification('Switchboard', { body: 'That step was already answered.', tag: 'answered' })),
        () => self.registration.showNotification('Switchboard', { body: 'Couldn’t reach Switchboard. Open it to answer.', tag: 'answered' })
      )
    )
    return
  }
  // Tapped: bring Switchboard up on that line.
  const target = new URL(url || './', self.registration.scope).href
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) {
          c.postMessage({ t: 'open', url: target })
          return c.focus()
        }
      }
      return self.clients.openWindow(target)
    })
  )
})
