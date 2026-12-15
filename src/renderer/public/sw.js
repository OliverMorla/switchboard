// Switchboard's service worker: shows notifications the hub pushes while the app is closed, and
// answers Allow/Deny on an approval without opening the app (where the phone shows buttons).
// It keeps one thing: a page that says the computer can't be reached, with a way to try again,
// instead of the browser's own error. Switchboard itself always comes from the hub.

const OFFLINE = 'sb-offline-1'

self.addEventListener('install', (e) => {
  self.skipWaiting()
  e.waitUntil(keepOfflinePage())
})
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== OFFLINE) await caches.delete(k)
      // The page's request starts while the worker wakes up, not after.
      await self.registration.navigationPreload?.enable().catch(() => {})
      await self.clients.claim()
    })()
  )
)

async function keepOfflinePage() {
  const c = await caches.open(OFFLINE)
  await c.addAll(['./offline.html', './offline.js'])
  // The interface's font, under a name of its own: the app's file name changes with each version.
  try {
    const page = await (await fetch('./', { cache: 'no-store' })).text()
    const font = /href="\.?\/?(assets\/inter-latin-wght-normal[^"]*\.woff2)"/.exec(page)?.[1]
    if (font) await c.put('./offline-font.woff2', await fetch('./' + font))
  } catch {
    /* system font then */
  }
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  // The offline page's own files, which must load while the hub can't be reached.
  const own = url.origin === location.origin && /\/offline(?:\.js|-font\.woff2)$/.exec(url.pathname)
  if (own) {
    e.respondWith(caches.match('.' + own[0]).then((r) => r || fetch(e.request)))
    return
  }
  if (e.request.mode !== 'navigate') return
  e.respondWith(
    (async () => {
      try {
        return (await e.preloadResponse) || (await fetch(e.request))
      } catch {
        return (await caches.match('./offline.html')) || Response.error()
      }
    })()
  )
})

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
  // The number on the app's icon: lines that ask you something.
  const badge = typeof m.badge === 'number' && 'setAppBadge' in navigator ? (m.badge > 0 ? navigator.setAppBadge(m.badge) : navigator.clearAppBadge()).catch(() => {}) : undefined
  e.waitUntil(Promise.all([self.registration.showNotification(m.title || 'Switchboard', options), badge]))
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
