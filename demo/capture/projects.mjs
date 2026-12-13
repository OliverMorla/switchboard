// The invented projects: real folders and git repos inside the sandbox's own home.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const HOME = '/home/dev'
export const ROOT = `${HOME}/projects`
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=Dev', '-c', 'user.email=dev@example.com', '-c', 'init.defaultBranch=main', '-c', 'core.hooksPath=/dev/null', ...a], { stdio: 'pipe' })
const put = (dir, files) => { for (const [f, body] of Object.entries(files)) { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body) } }

/** The shop's files, as the editor shows them. Every value is made up, and says so where it would be a secret. */
const SHOP = {
  env: `# Shop
SHOP_NAME="Lantern Shop"
CURRENCY=GBP
FREE_DELIVERY_OVER=50

# Database
DATABASE_URL=postgres://shop:example@localhost:5432/lantern

# Payments: test mode
PAYMENTS_KEY=example-key-not-real
PAYMENTS_TEST_MODE=true

# Email
EMAIL_FROM=orders@example.com
`,
  page: `import { cart, total } from '@/lib/cart'
import { Address } from './address'
import { Summary } from './summary'

export default async function Checkout() {
  const items = await cart()
  return (
    <main className="checkout">
      <h1>Checkout</h1>
      <form action="/pay" method="post">
        <Address />
        <button>Pay {total(items)}</button>
      </form>
      <Summary items={items} />
    </main>
  )
}
`,
  summary: `import { total, type Cart } from '@/lib/cart'
import { Row, Total } from '@/ui/rows'

export function Summary({ items }: Cart) {
  return (
    <section aria-label="Order summary">
      {items.map((i) => <Row key={i.id} {...i} />)}
      <Total value={total(items)} />
    </section>
  )
}
`,
  cart: `export type Item = { id: string; price: number; qty: number }
export type Cart = { items: Item[] }

export const total = (items: Item[]) =>
  items.reduce((sum, i) => sum + i.price * i.qty, 0)
`,
  address: `export const Address = () => (
  <label>
    Postcode
    <input name="postcode" autoComplete="postal-code" required />
  </label>
)
`,
  layout: `export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
`,
  home: `export default function Home() {
  return <h1>Lantern Shop</h1>
}
`,
  currency: `export const money = (n: number) =>
  new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(n)
`
}

const PROJECTS = [
  { name: 'lantern-shop', deps: { next: '16.0.0', react: '19.3.1' }, branch: 'checkout',
    files: { 'app/checkout/page.tsx': 'export default function Checkout() {\n  return null\n}\n', 'app/checkout/address.tsx': SHOP.address, 'app/layout.tsx': SHOP.layout, 'app/page.tsx': SHOP.home, 'lib/cart.ts': 'export const total = () => 0\n', 'lib/currency.ts': SHOP.currency, '.env.example': SHOP.env.replace(/=.*/g, '='), 'next.config.ts': 'export default {}\n', 'tsconfig.json': '{\n  "extends": "next/tsconfig.json"\n}\n' },
    dirty: { 'app/checkout/page.tsx': SHOP.page, 'app/checkout/summary.tsx': SHOP.summary, 'lib/cart.ts': SHOP.cart, '.env.local': SHOP.env }, ago: 0 },
  { name: 'tide-api', deps: { hono: '4.9.0' }, branch: 'main', files: { 'src/limits.ts': 'export {}\n', 'src/index.ts': 'export {}\n' }, dirty: { 'src/limits.ts': 'export const perMinute = 60\n' }, ago: 3 },
  { name: 'field-notes', deps: { expo: '55.0.0' }, branch: 'offline-sync', files: { 'src/sync/queue.ts': 'export {}\n' }, dirty: { 'src/sync/queue.ts': 'export const queue = []\n' }, ago: 9 },
  { name: 'atlas-docs', deps: { astro: '6.0.0' }, branch: 'main', files: { 'src/pages/search.astro': '---\n---\n' }, dirty: {}, ago: 26 },
  { name: 'paper-kite', deps: { vite: '8.4.0' }, branch: 'main', files: { 'src/wind.ts': 'export {}\n' }, dirty: {}, ago: 70 }
]

export function makeProjects() {
  for (const p of PROJECTS) {
    const dir = `${ROOT}/${p.name}`
    put(dir, { 'package.json': JSON.stringify({ name: p.name, private: true, dependencies: p.deps }, null, 2) + '\n', 'README.md': `# ${p.name}\n`, '.gitignore': 'node_modules\n.env*.local\n', ...p.files })
    git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'Start')
    if (p.branch !== 'main') git(dir, 'switch', '-qc', p.branch)
    put(dir, p.dirty)
    const at = new Date(Date.now() - p.ago * 3600e3); for (const f of ['.git/HEAD', '.git/index', '.git', '.']) fs.utimesSync(path.join(dir, f), at, at)
  }
}

/** `claude`, `codex`… on the sandbox's PATH: each is the same scripted stand-in (agent.mjs). */
export function makeAgents(names = ['claude', 'codex', 'opencode', 'gemini']) {
  const bin = `${HOME}/.local/bin`
  fs.mkdirSync(bin, { recursive: true })
  for (const n of names) fs.writeFileSync(`${bin}/${n}`, `#!/bin/sh\nexec /opt/node/bin/node /opt/capture/agent.mjs ${n} "$@"\n`, { mode: 0o755 })
  // `npm run dev` in the shop serves the demo page; nothing else uses npm here.
  fs.writeFileSync(`${bin}/npm`, '#!/bin/sh\nexec /opt/node/bin/node /opt/capture/shop.mjs\n', { mode: 0o755 })
  fs.writeFileSync(`${bin}/tailscale`, `#!/bin/sh\n[ "$1" = status ] && cat <<'J'\n${JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'studio.example-tailnet.ts.net.', TailscaleIPs: ['100.64.0.10'], UserID: 1 }, User: { 1: { LoginName: 'dev@example.com' } }, Peer: {} })}\nJ\nexit 0\n`, { mode: 0o755 })
  fs.writeFileSync(`${HOME}/.bashrc`, 'export PATH=$HOME/.local/bin:/opt/node/bin:/usr/bin:/bin\nPS1="\\[\\e[2m\\]\\W \\$\\[\\e[0m\\] "\n')
  fs.writeFileSync(`${HOME}/.bash_profile`, '. ~/.bashrc\n')
}

/** Past chats, as Claude Code and Codex keep them, for the history panel. */
export function makeChats() {
  const CHATS = [
    ['claude', 'lantern-shop', 'main', 5, 'Speed up the product page', 'The images were the slow part. They now load at the size they’re shown.'],
    ['codex', 'tide-api', 'main', 22, 'Find the slow query behind /orders', 'The query scanned the whole table. An index on customer_id fixes it.'],
    ['claude', 'field-notes', 'main', 29, 'Plan offline sync for notes', 'Queue notes on the phone, then send them in order when the connection returns.'],
    ['codex', 'lantern-shop', 'main', 50, 'Add a test for discounts', 'Added two tests: one for a fixed discount and one for a percentage.'],
    ['claude', 'atlas-docs', 'main', 74, 'Rewrite the getting started guide', 'The guide now has four steps, and each one ends with something to check.'],
    ['claude', 'paper-kite', 'main', 98, 'Why does the kite jitter at 30 fps?', 'The wind used frame time twice. It now uses a fixed step.'],
    ['codex', 'field-notes', 'main', 122, 'Upgrade to Expo 55', 'Upgraded, and the app builds for iOS and Android.']
  ]
  CHATS.forEach(([agent, name, gitBranch, hours, ask, reply], i) => {
    const id = `00000000-0000-4000-8000-00000000000${i}`, cwd = `${ROOT}/${name}`, at = new Date(Date.now() - hours * 3600e3), timestamp = at.toISOString()
    let file, rows
    if (agent === 'claude') {
      file = `${HOME}/.claude/projects/${cwd.replace(/[^a-z0-9]/gi, '-')}/${id}.jsonl`; const c = { sessionId: id, cwd, timestamp, isSidechain: false, gitBranch, version: '2.1.346' }
      rows = [{ type: 'user', message: { role: 'user', content: ask }, ...c }, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: reply }] }, ...c }]
    } else {
      file = `${HOME}/.codex/sessions/${timestamp.slice(0, 10).replaceAll('-', '/')}/rollout-${id}.jsonl`
      rows = [{ type: 'session_meta', payload: { id, cwd, timestamp, git: { branch: gitBranch } } }, { type: 'event_msg', payload: { type: 'user_message', message: ask } }, { type: 'event_msg', payload: { type: 'agent_message', message: reply } }].map((x) => ({ timestamp, ...x }))
    }
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n'); fs.utimesSync(file, at, at)
  })
}
