// Starts the real app on a throwaway hub, drives it, takes pictures and records clips.
import { createRequire } from 'node:module'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import { HOME, makeAgents, makeChats, makeProjects } from './projects.mjs'
const req = createRequire('/opt/playwright/index.js')
const { _electron, chromium } = req('playwright')
const { WebSocket } = createRequire('/opt/switchboard/package.json')('ws')
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export async function until(f, ms = 12000, what = '') { for (const end = Date.now() + ms; ; await sleep(60)) { let v; try { v = await f() } catch {} if (v) return v; if (Date.now() > end) throw new Error(`timed out: ${what || f}`) } }

export const THEME = process.env.DEMO_THEME, FPS = Number(process.env.DEMO_FPS)
/** The screen in real pixels (3840 wide for clips, 1920 for stills), and the window's size on it. */
const PX = Number(process.env.DEMO_PX)
let W = 1280, H = 720, SCALE = PX / W
const PORT = 47980, DATA = `${HOME}/.config/Switchboard`
const ME = 'a1b2c3d4e5'

export function freshHome() {
  for (const f of fs.readdirSync(HOME)) fs.rmSync(`${HOME}/${f}`, { recursive: true, force: true })
  fs.mkdirSync(DATA, { recursive: true })
  makeProjects(); makeAgents(); makeChats()
  fs.writeFileSync(`${DATA}/switchboard.json`, JSON.stringify({ version: 2, token: 'demo-' + 'x'.repeat(27), port: PORT, httpsPort: 47981, remote: { enabled: true, mode: 'serve' }, autoContinue: false, sharedPorts: [], options: { wslMemorySet: true },
    people: [{ id: ME, name: 'Sam', color: '#E8875D', admin: true, createdAt: 1 }], spaces: { [ME]: { profiles: [], defaultProfileId: '', projectRoots: [{ where: 'local', path: `${HOME}/projects` }] } } }))
  fs.writeFileSync(`${DATA}/app.json`, JSON.stringify({ summonKey: 'off', autoUpdate: false, theme: THEME }))
}

export async function launch({ ui = {}, width = 1280, store = {} } = {}) {
  W = width; H = (width * 9) / 16; SCALE = PX / W
  freshHome()
  const app = await _electron.launch({ executablePath: '/opt/switchboard/node_modules/electron/dist/electron', args: ['--no-sandbox', `--force-device-scale-factor=${SCALE}`, `--user-data-dir=${DATA}`, '/opt/switchboard'], env: { ...process.env, SB_TAILSCALE: `${HOME}/.local/bin/tailscale` } })
  const win = await app.firstWindow(); await win.waitForLoadState('domcontentloaded')
  await app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.setPosition(0, 0); b.setContentSize(w + 1, h + 1); b.setPosition(0, 0) }, [W, H])
  const errors = []; win.on('pageerror', (e) => errors.push(String(e))); win.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  await win.evaluate(([ui, theme, store]) => { for (const [k, v] of Object.entries(store)) localStorage.setItem(k, JSON.stringify(v)); localStorage.setItem('sb.ui', JSON.stringify({ machines: false, voiceButton: false, notifications: false, ...ui })); localStorage.setItem('sb.theme.followsSystem', '1'); localStorage.setItem('sb.theme', theme) }, [ui, THEME, store])
  const hub = await client()
  await win.reload(); await sleep(1200); await win.keyboard.press('Escape')
  /** Put these lines side by side, the one at `focus` in front. */
  const show = async (ids, focus = 0) => { await win.evaluate(([k, v]) => localStorage.setItem(k, v), [`sb.panes.local.${ME}`, JSON.stringify({ panes: ids, focused: focus })]); await win.reload(); await sleep(1500) }
  return { app, win, hub, errors, show, cam: new Camera(app, win), browse: async (url) => { await win.keyboard.press('Control+Shift+U'); await sleep(900); await win.keyboard.type(url); await win.keyboard.press('Enter'); await sleep(1800) } }
}

/** A second client of the hub, to set the scene without touching the window. */
export async function client() {
  const c = JSON.parse(fs.readFileSync(`${DATA}/switchboard.json`)), h = JSON.parse(fs.readFileSync(`${DATA}/hub.json`))
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}/ws?t=${c.token}`); const msgs = []; let rid = 1000
  ws.on('message', (r, b) => !b && msgs.push(JSON.parse(String(r)))); await new Promise((r) => ws.once('open', r))
  const send = (m) => ws.send(JSON.stringify(m))
  const ask = async (m) => { const r = ++rid; send({ ...m, rid: r }); const a = await until(() => msgs.find((x) => x.rid === r), 20000, m.t); if (a.t === 'error') throw new Error(a.message); return a }
  await until(() => msgs.find((m) => m.t === 'welcome' && m.me))
  send({ t: 'scanProjects' })
  const projects = await until(() => msgs.findLast((m) => m.t === 'projects')?.projects.list?.length >= 5 && msgs.findLast((m) => m.t === 'projects').projects.list, 15000, 'projects')
  const welcome = msgs.find((m) => m.t === 'welcome' && m.me)
  const sessions = () => { const all = new Map(); for (const m of msgs) { if (m.t === 'welcome' || m.t === 'sessions') { all.clear(); m.sessions.forEach((s) => all.set(s.id, s)) } else if (m.t === 'session') all.set(m.session.id, m.session); else if (m.t === 'gone') all.delete(m.id) } return [...all.values()] }
  return { send, ask, msgs, projects, welcome, sessions, token: c.token, pid: h.pid, port: h.port, close: () => ws.close(),
    /** Open `agent` in a project; its stand-in plays the scene called `scene`. */
    async line(agent, project, scene, o = {}) {
      fs.writeFileSync(`${HOME}/.next-scene`, scene ?? '')
      const made = await ask({ t: 'create', profileId: agent, projectId: projects.find((p) => p.name === project)?.id, cols: 92, rows: 34, ...o })
      await sleep(700); return made.id
    } }
}

/** Pictures of the whole window (the browser panel's native view too), clips, and a logged pointer. */
export class Camera {
  constructor(app, win) { this.app = app; this.win = win; this.x = W / 2; this.y = H / 2; this.t0 = 0; this.track = []; this.marks = {} }
  grab(extra, out) { return ['-hide_banner', '-loglevel', 'info', '-y', '-f', 'x11grab', '-draw_mouse', '0', '-framerate', String(FPS), '-video_size', `${PX}x${(PX * 9) / 16}`, '-i', `${process.env.DISPLAY}+0,0`, ...extra, out] }
  still(name) { execFileSync('ffmpeg', this.grab(['-frames:v', '1'], `/out/${name}.png`), { stdio: 'pipe' }); console.log('still', name) }
  async start(name) {
    this.name = name; this.track = [{ t: 0, x: this.x, y: this.y }]; this.marks = {}
    this.ff = spawn('ffmpeg', this.grab(['-c:v', 'libx264', '-preset', 'ultrafast', '-qp', '10', '-pix_fmt', 'yuv444p', '-g', String(FPS)], `/tmp/${name}.mkv`), { stdio: ['pipe', 'ignore', 'pipe'] })
    let log = ''; this.ff.stderr.on('data', (d) => (log += d)); this.ffLog = () => log
    // x11grab stamps frames with the wall clock, so the first frame's time lines the pointer up with the picture.
    this.t0 = Number((await until(() => /start: (\d+\.\d+)/.exec(log), 8000, 'recorder'))[1]) * 1000
    await sleep(300)
  }
  now() { return (Date.now() - this.t0) / 1000 }
  mark(name) { this.marks[name] = Number(this.now().toFixed(3)) }
  async stop() {
    const end = this.now(); this.ff.stdin.write('q'); await new Promise((r) => this.ff.once('close', r))
    const drops = /drop=\s*(\d+)/g; let m, dropped = 0; while ((m = drops.exec(this.ffLog()))) dropped = Number(m[1])
    fs.writeFileSync(`/out/${this.name}.json`, JSON.stringify({ fps: FPS, w: W, h: H, scale: SCALE, end, marks: this.marks, track: this.track.map((p) => ({ ...p, t: Number(p.t.toFixed(3)), x: Number(p.x.toFixed(1)), y: Number(p.y.toFixed(1)) })) }))
    // A keyframe every half second, so Remotion can seek to any frame quickly.
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', `/tmp/${this.name}.mkv`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '12', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-vf', 'scale=out_color_matrix=bt709:out_range=tv', '-g', String(FPS / 2), '-movflags', '+faststart', `/out/${this.name}.mp4`])
    fs.rmSync(`/tmp/${this.name}.mkv`); console.log('clip', this.name, `${end.toFixed(1)}s`, `dropped ${dropped}`, JSON.stringify(this.marks))
  }
  point(x, y, more = {}) { this.x = x; this.y = y; if (this.t0) this.track.push({ t: this.now(), x, y, ...more }) }
  /** Move like a hand: a slight arc, quick start, soft landing. */
  async move(x, y, ms = 650) {
    const [x0, y0] = [this.x, this.y], bow = Math.min(40, Math.hypot(x - x0, y - y0) * 0.08), begin = Date.now()
    for (;;) { const k = Math.min(1, (Date.now() - begin) / ms), e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2, arc = Math.sin(Math.PI * e) * bow
      const px = x0 + (x - x0) * e, py = y0 + (y - y0) * e - arc; this.point(px, py); await this.win.mouse.move(px, py); if (k === 1) break; await sleep(12) }
  }
  async to(target, ms, at = [0.5, 0.5]) { const loc = typeof target === 'string' ? this.win.locator(target).first() : target; const b = await until(() => loc.boundingBox(), 8000, `box of ${target}`); await this.move(b.x + b.width * at[0], b.y + b.height * at[1], ms) }
  async click(target, ms, at) { if (target) await this.to(target, ms, at); await sleep(130); this.point(this.x, this.y, { down: true }); await this.win.mouse.down(); await sleep(70); await this.win.mouse.up(); this.point(this.x, this.y, { up: true }) }
  async type(text, per = 42) { for (const ch of text) { await this.win.keyboard.type(ch); await sleep(per * (0.6 + Math.random() * 0.8) * (ch === ' ' ? 1.4 : 1)) } }
}

/** Hands the keyboard back from the browser panel's page to the app, as a real click does. */
export const focusApp = (app) => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.focus())

export async function quit({ app, hub, errors }, code = 0) {
  console.log('renderer errors:', errors.length ? errors.slice(0, 8) : 'none')
  try { process.kill(hub.pid) } catch {}
  await Promise.race([app.close().catch(() => {}), sleep(4000)]); hub.close(); if (code !== null) process.exit(code)
}
export async function run(opts, fn) { const s = await launch(opts); let code = 0; try { await fn(s) } catch (e) { console.error(e); code = 1; try { s.cam.still('failed') } catch {} } await quit(s, code) }

/** The file editor on the line's folder, with these files open (the last one in front). */
export async function openEditor(win, files = []) {
  await win.keyboard.press('Control+Shift+I'); const ed = win.locator('[data-editor]'); await ed.getByRole('button', { name: '.env.local' }).first().waitFor({ timeout: 10000 }); await sleep(500)
  for (const f of files) { if (f.startsWith('.env')) await ed.getByRole('button', { name: f, exact: true }).first().click(); else { await ed.getByLabel('Go to file').fill(f); await sleep(400); await win.keyboard.press('Enter') } await sleep(700) }
  return ed
}

/** The phone: the same hub in a phone-sized browser. */
export async function phone(hub) {
  const b = await chromium.launch({ executablePath: '/opt/google/chrome/chrome', args: ['--no-sandbox', '--force-color-profile=srgb'] })
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, colorScheme: THEME, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1' })
  const page = await ctx.newPage(); await page.addInitScript(() => { localStorage.setItem('sb.setupSeen', '1'); localStorage.setItem('sb.phoneSetup', 'install,notify') }); await page.goto(`http://127.0.0.1:${hub.port}/#pair=${hub.token}`); await sleep(1500)
  /** Records the phone's screen (Chrome's own screencast) with wall-clock times, like the camera. */
  const record = async (name) => {
    const cdp = await ctx.newCDPSession(page), dir = `/tmp/${name}`, frames = [], taps = []; fs.mkdirSync(dir, { recursive: true })
    cdp.on('Page.screencastFrame', (f) => { const n = `${dir}/${String(frames.length).padStart(5, '0')}.jpg`; fs.writeFileSync(n, Buffer.from(f.data, 'base64')); frames.push([f.metadata.timestamp, n]); void cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {}) })
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 96, maxWidth: 1170, maxHeight: 2532 })
    return {
      tap: async (loc) => { const b = await until(() => loc.boundingBox()); taps.push({ at: Date.now() / 1000 + 0.12, x: b.x + b.width / 2, y: b.y + b.height / 2 }); await sleep(120); await loc.tap() },
      /** `t0` is the desktop recording's first moment (ms), so both play in step. */
      stop: async (t0) => {
        const end = Date.now() / 1000; await cdp.send('Page.stopScreencast'); const start = t0 / 1000
        const list = frames.map(([t, f], i) => `file '${f}'\nduration ${Math.max(0.001, (frames[i + 1]?.[0] ?? end) - (i ? t : start)).toFixed(4)}`).join('\n'); fs.writeFileSync(`${dir}/list`, list + `\nfile '${frames.at(-1)[1]}'\n`)
        execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', `${dir}/list`, '-vf', `fps=${FPS},scale=1170:2532:out_color_matrix=bt709:out_range=tv`, '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-g', String(FPS / 2), '-movflags', '+faststart', `/out/${name}.mp4`])
        fs.writeFileSync(`/out/${name}.json`, JSON.stringify({ fps: FPS, w: 390, h: 844, end: end - start, taps: taps.map((t) => ({ t: Number((t.at - start).toFixed(3)), x: t.x, y: t.y })) })); console.log('clip', name, frames.length, 'frames')
      }
    }
  }
  return { b, ctx, page, record, shot: (name) => page.screenshot({ path: `/out/${name}.png` }).then(() => console.log('still', name)) }
}
