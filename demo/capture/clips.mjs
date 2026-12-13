// The video's footage: real use of the app, one clip per scene. clips.mjs [names…]
import fs from 'node:fs'
import { HOME } from './projects.mjs'
import { focusApp, launch, phone, quit, sleep, until } from './lib.mjs'
import { workspace } from './workspace.mjs'
const want = process.argv.slice(2)
const idle = (hub, id, ms = 30000) => until(() => { const s = hub.sessions().find((x) => x.id === id); return s && s.state !== 'working' && s.state !== 'starting' }, ms, 'idle')

const CLIPS = {
  lines: [{ width: 1440 }, async ({ hub, show, cam, win }) => {
    const L = await workspace(hub, { codex: 'shop-codex-busy' }); await show([L.claude]); await cam.move(760, 430, 50)
    await cam.start('lines'); await sleep(600)
    cam.mark('split'); await cam.click(win.locator('.pane-head button[aria-label*="plit"]').first(), 900); await sleep(900)
    cam.mark('codex'); await cam.click(win.locator('aside').getByText('Form tests'), 800); await sleep(1500)
    cam.mark('memory'); await cam.click(win.locator('aside button[aria-label^="tide-api:"]').first(), 900); await sleep(180)
    await cam.to(win.getByRole('menuitem', { name: /^Pause 1 idle/ }), 500); await sleep(1100); cam.mark('pause'); await cam.click(); await sleep(2600); await cam.stop()
  }],
  mention: [{}, async ({ hub, show, cam, win }) => {
    const L = await workspace(hub, { codex: 'shop-codex' }); await show([L.claude, L.codex]); await win.keyboard.press('Control+Shift+S'); await sleep(900); await cam.move(620, 300, 50)
    await cam.start('mention'); await cam.click(win.locator('.pane').first(), 600, [0.5, 0.9]); await sleep(250)
    cam.mark('type'); await cam.type('@codex write tests for the checkout form'); await sleep(450); cam.mark('send'); await win.keyboard.press('Enter'); await cam.move(1010, 600, 900)
    await sleep(2500); await idle(hub, L.codex); cam.mark('done'); await sleep(1800); await cam.stop()
  }],
  start: [{}, async ({ hub, show, cam, win }) => {
    const L = await workspace(hub, { codex: 'shop-codex' }); await show([L.claude]); await win.keyboard.press('Control+Shift+W'); await sleep(900); await cam.move(900, 520, 50)
    await cam.start('start'); await sleep(500); cam.mark('project'); await cam.click(win.locator('main, .pane').getByText('tide-api').first(), 900); await sleep(200)
    cam.mark('agent'); await cam.click(win.getByRole('button', { name: /^Open Codex/ }), 1000); await cam.move(930, 560, 500); await sleep(900)
    cam.mark('type'); await cam.type('Find out why the first request is slow', 34); await win.keyboard.press('Enter'); await sleep(4500); await cam.stop()
  }],
  browser: [{}, async ({ app, hub, show, cam, win }) => {
    const L = await workspace(hub, { codex: 'shop-codex', claude: 'shop-claude-dev' }); const dev = await hub.line('shell', 'lantern-shop', ''); hub.send({ t: 'attach', id: dev, cols: 80, rows: 30 }); hub.send({ t: 'input', id: dev, data: 'npm run dev\r' }); await sleep(1200)
    await show([L.claude]); await win.keyboard.press('Control+Shift+S'); await sleep(900); await cam.move(900, 300, 50); const link = await linkAt(win, 'localhost:3000/checkout')
    await cam.start('browser'); await sleep(300); await cam.move(link.x, link.y, 900); await sleep(250); cam.mark('open'); await cam.click(); await sleep(2000)
    await cam.click(win.locator('.pane').first(), 700, [0.5, 0.88]); await focusApp(app); cam.mark('type'); await cam.type('Add a delivery choice', 46); await win.keyboard.press('Enter'); await cam.move(560, 560, 600)
    await until(() => fs.existsSync(`${HOME}/.page`), 20000, 'page'); cam.mark('page'); await sleep(1500); await idle(hub, L.claude); await sleep(1200); await cam.stop()
  }],
  editor: [{}, async ({ hub, show, cam, win }) => {
    const L = await workspace(hub, { codex: 'shop-codex' }); await show([L.claude]); await win.keyboard.press('Control+Shift+S'); await sleep(900); await cam.move(560, 420, 50)
    await cam.start('editor'); await sleep(500); cam.mark('open'); await win.keyboard.press('Control+Shift+I'); const ed = win.locator('[data-editor]')
    await cam.click(ed.getByRole('button', { name: '.env.local', exact: true }).first(), 1000); cam.mark('file'); await sleep(700)
    const row = ed.locator('.cm-line', { hasText: 'FREE_DELIVERY_OVER' }); await cam.to(row, 700, [0.75, 0.5]); await cam.click(); await sleep(250); await win.keyboard.press('End'); for (let i = 0; i < 2; i++) { await win.keyboard.press('Backspace'); await sleep(140) }
    cam.mark('type'); await cam.type('40', 150); await sleep(500); cam.mark('save'); await cam.click(ed.getByRole('button', { name: /^Save/ }).first(), 800); await cam.move(960, 560, 700); await sleep(3000); await cam.stop()
    if (!/FREE_DELIVERY_OVER=40/.test(fs.readFileSync(`${HOME}/projects/lantern-shop/.env.local`, 'utf8'))) throw new Error('the edit was not saved')
  }],
  quota: [{}, async ({ hub, show, cam, win }) => {
    const L = await workspace(hub, { codex: 'shop-codex' }); const k = await hub.line('claude', 'paper-kite', 'kite-claude'); await show([k]); await cam.move(820, 420, 50)
    await cam.start('quota'); await cam.click(win.locator('.pane').first(), 400, [0.5, 0.9]); await cam.type('Tune the string next', 38); await win.keyboard.press('Enter')
    const go = win.getByRole('button', { name: /^Continue in @/ }); await go.waitFor({ timeout: 15000 }); cam.mark('limit'); await sleep(1100); cam.mark('go'); await cam.click(go, 900); await sleep(900)
    cam.mark('follow'); await cam.click(win.getByRole('button', { name: /^Go to @/ }).first(), 300); await cam.move(760, 560, 800)
    await sleep(2500); await idle(hub, hub.sessions().at(-1).id); cam.mark('done'); await sleep(1500); await cam.stop()
  }],
  phone: [{}, async ({ hub, show, cam }) => {
    const L = await workspace(hub, { codex: 'shop-codex' }); await show([L.notes]); await cam.move(1100, 690, 50); await sleep(1500)
    const p = await phone(hub); await sleep(1200); await cam.start('desk'); const r = await p.record('phone'); await sleep(1600)
    cam.mark('tap'); await r.tap(p.page.getByRole('button', { name: 'Yes', exact: true }).first()); await sleep(2600)
    cam.mark('open'); await r.tap(p.page.getByText('Offline sync').first()); await sleep(3200)
    const t0 = cam.t0; await r.stop(t0); await cam.stop(); await p.b.close()
  }]
}
/** Where some text is on the terminal, in window pixels. */
async function linkAt(win, text) {
  const { x, y, w, h, cols, rows } = await win.evaluate(() => { const r = document.querySelector('.xterm-screen').getBoundingClientRect(); const m = document.querySelector('.xterm-rows, .xterm-screen'); return { x: r.x, y: r.y, w: r.width, h: r.height, cols: 0, rows: 0 } })
  return { x: x + w * 0.22, y: y + h * Number(process.env.LINK_Y ?? 0.685), cols, rows }
}
let bad = 0
for (const [n, [opts, shoot]] of Object.entries(CLIPS)) {
  if (want.length && !want.includes(n)) continue
  const s = await launch(opts); try { await shoot(s) } catch (e) { bad++; console.error(n, e); try { s.cam.still(`failed-${n}`) } catch {} }
  await quit(s, null)
}
process.exit(bad ? 1 : 0)
