// Switchboard's service worker: shows notifications the hub pushes while the app is closed, and
// answers Allow/Deny on an approval without opening the app (where the phone shows buttons).
// It keeps one thing: a page that says the computer can't be reached, with a way to try again,
// instead of the browser's own error. Switchboard itself always comes from the hub. And, for a moment,
// what another app shared to Switchboard (Android), until the app has offered it.

const OFFLINE = 'sb-offline-1'
// Something shared from another app (Android's share sheet, the manifest's share_target), until the app has
// offered it (src/lib/share.ts reads it back). It goes nowhere until you pick a line, and to the agent only on Send.
const SHARE = 'sb-share'

self.addEventListener('install', (e) => {
  self.skipWaiting()
  e.waitUntil(keepOfflinePage())
})
self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== OFFLINE && k !== SHARE) await caches.delete(k)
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

/** Paths of the offline page's own files, exactly: a project file can have the same name. */
const OWN = ['./offline.js', './offline-font.woff2'].map((p) => new URL(p, self.registration.scope).pathname)

/** What a proxy in front of a hub that isn't running answers (`tailscale serve`: 502). */
const AWAY = new Set([502, 503, 504])

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url)
  if (e.request.method === 'POST' && url.href === new URL('./share', self.registration.scope).href) {
    e.respondWith(keepShare(e.request))
    return
  }
  if (e.request.method !== 'GET') return
  const i = url.origin === location.origin ? OWN.indexOf(url.pathname) : -1
  if (i >= 0) {
    e.respondWith(caches.match(['./offline.js', './offline-font.woff2'][i]).then((r) => r || fetch(e.request)))
    return
  }
  if (e.request.mode !== 'navigate') return
  e.respondWith(
    (async () => {
      const offline = async (r) => (await caches.match('./offline.html')) || r || Response.error()
      try {
        const r = (await e.preloadResponse) || (await fetch(e.request))
        return AWAY.has(r.status) ? offline(r) : r
      } catch {
        return offline()
      }
    })()
  )
})

// The app says which version the hub runs: a new one may bring a new offline page, without a new worker.
self.addEventListener('message', (e) => {
  if (e.data?.t === 'version' && typeof e.data.v === 'string') e.waitUntil?.(refreshFor(e.data.v))
})

async function refreshFor(v) {
  const c = await caches.open(OFFLINE)
  const had = await c.match('./offline-version')
  if (had && (await had.text()) === v) return
  await keepOfflinePage()
  await c.put('./offline-version', new Response(v))
}

/** Keeps what was shared and opens the app at #share, which offers it. */
async function keepShare(req) {
  const home = new URL('./', self.registration.scope).href
  // Only from the phone's share sheet: a page on another site can't put its words in front of you this way.
  const from = req.referrer
  if (from && /^https?:/.test(from) && new URL(from).origin !== location.origin) return Response.redirect(home, 303)
  try {
    const form = await req.formData()
    await caches.delete(SHARE)
    const c = await caches.open(SHARE)
    const files = []
    let dropped = 0
    for (const f of form.getAll('files')) {
      if (!(f instanceof File) || !f.size) continue
      try {
        await c.put(`./share/file/${files.length}`, new Response(f, { headers: { 'Content-Type': f.type || 'application/octet-stream' } }))
        files.push({ name: f.name, type: f.type })
      } catch {
        // More than the browser lets this app keep.
        dropped++
      }
    }
    const said = (k) => {
      const v = form.get(k)
      return typeof v === 'string' ? v.slice(0, 100000) : ''
    }
    await c.put('./share/meta', new Response(JSON.stringify({ title: said('title'), text: said('text'), url: said('url'), files, dropped }), { headers: { 'Content-Type': 'application/json' } }))
  } catch {
    // The app opens without it.
  }
  return Response.redirect(home + '#share', 303)
}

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
