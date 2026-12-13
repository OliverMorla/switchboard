// The README's pictures, one theme per run (DEMO_THEME). Pick some by name: stills.mjs mention setup
import fs from 'node:fs'
import { HOME } from './projects.mjs'
import { workspace } from './workspace.mjs'
import { focusApp, launch, openEditor, phone, quit, sleep, THEME } from './lib.mjs'
const want = process.argv.slice(2), name = (n) => `${n}-${THEME}`

const SHOTS = {
  lines: [{ width: 1440 }, async ({ hub, show, cam }) => { const L = await workspace(hub); await show([L.claude, L.codex]); await sleep(3500); cam.still(name('lines')) }],
  mention: [{}, async ({ hub, show, cam, win }) => { const L = await workspace(hub); await show([L.claude, L.codex]); await win.keyboard.press('Control+Shift+S'); await sleep(900); await win.keyboard.press('Control+Shift+M'); await sleep(400); await win.keyboard.press('Control+A'); await win.keyboard.type('@codex write tests for the checkout form'); await sleep(900); cam.still(name('mention')) }],
  groups: [{ width: 1280 }, async ({ hub, show, cam, win }) => { const L = await workspace(hub); await show([L.api]); await sleep(3000); await win.locator('aside button[aria-label^="lantern-shop:"]').first().click(); await win.getByRole('menuitem', { name: /^Pause/ }).first().hover(); await sleep(700); cam.still(name('groups')) }],
  start: [{ width: 1440 }, async ({ hub, show, cam, win }) => { const L = await workspace(hub); await show([L.claude]); await win.keyboard.press('Control+Shift+W'); await win.locator('.pane').getByText('lantern-shop').first().click(); await win.mouse.move(700, 8); await sleep(1500); cam.still(name('start')) }],
  browser: [{ width: 1440 }, async ({ app, hub, show, cam, win, browse }) => {
    const L = await workspace(hub, { claude: 'shop-claude-dev' }); fs.writeFileSync(`${HOME}/.page`, '2')
    const dev = await hub.line('shell', 'lantern-shop', ''); hub.send({ t: 'attach', id: dev, cols: 80, rows: 30 }); hub.send({ t: 'input', id: dev, data: 'npm run dev\r' }); await sleep(1500)
    await show([L.claude]); await browse('localhost:3000/checkout'); await win.locator('.pane').first().click({ position: { x: 300, y: 600 } }); await focusApp(app); await sleep(900); cam.still(name('browser')) }],
  editor: [{ width: 1520 }, async ({ hub, show, cam, win }) => { const L = await workspace(hub); await show([L.claude]); await openEditor(win, ['summary.tsx', '.env.local']); await win.mouse.move(700, 8); await sleep(900); cam.still(name('editor')) }],
  limit: [{}, async ({ hub, show, cam, win }) => { const L = await workspace(hub); const k = await hub.line('claude', 'paper-kite', 'kite-claude'); await show([k]); hub.send({ t: 'input', id: k, data: 'Tune the string next.\r' }); await sleep(6500); cam.still(name('limit')) }],
  guide: [{}, async ({ cam, win }) => { await win.keyboard.press('Control+,'); await win.locator('nav, aside, [role=tablist]').getByText('Setup', { exact: true }).first().click(); await sleep(1500); await win.getByRole('button', { name: /^Start/ }).first().click(); await sleep(900); for (let i = 0; i < 2; i++) { await win.getByRole('button', { name: 'Next' }).click(); await sleep(700) } cam.still(name('guide')) }],
  history: [{}, async ({ hub, show, cam, win }) => { const L = await workspace(hub); await show([L.claude]); await win.keyboard.press('Control+Shift+F'); await sleep(2500); cam.still(name('history')) }],
  phone: [{}, async ({ hub }) => { const L = await workspace(hub); await sleep(3000); const p = await phone(hub); await p.shot(name('phone-home')); for (const [k, t] of [['chat', 'Checkout'], ['ask', 'Offline sync']]) { await p.page.goto(`http://127.0.0.1:${hub.port}/`); await sleep(1200); await p.page.getByText(t, { exact: true }).first().tap(); await sleep(2000); await p.shot(name(`phone-${k}`)) } await p.b.close() }]
}
let bad = 0
for (const [n, [opts, shoot]] of Object.entries(SHOTS)) {
  if (want.length && !want.includes(n)) continue
  const s = await launch(opts); try { await shoot(s) } catch (e) { bad++; console.error(n, e); s.cam.still(`failed-${n}`) }
  console.log(n, 'renderer errors:', s.errors.length ? s.errors.slice(0, 4) : 'none')
  await quit(s, null)
}
process.exit(bad ? 1 : 0)
