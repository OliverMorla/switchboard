#!/usr/bin/env node
// Benchmark for background computer use (src/main/hub/apps.ts): how long an agent's steps take, how
// many tool calls (round trips) a task needs, and how much text goes back to the model.
//
//   node scripts/bench-apps.mjs [--runs 5] [--plan classic|new|both] [--tasks pad,keys,settings,explorer]
//
// Run it from WSL or Windows; it acts on the real Windows desktop, so only with harmless targets:
//   pad       Switchboard's own throwaway window (compiled here with Windows' C# compiler): type into
//             it, press its button, read its status line, close it.
//   settings  Windows Settings: open it on Home, go to the "Time & language" page, close it.
//             Skipped when Settings is already open (it would be the user's).
//   explorer  a new File Explorer window on a scratch folder: open the folder inside it, close it.
// Everything it opens it closes, and a window that lands on the TV is moved off at once. It reads no
// other window's contents (only the window list). It never types anywhere but its own pad.
//
// "classic" is how an agent had to do each task with the tools as first built (a shell call to
// launch, then windows, snapshot, act, … and a shell call to close); "new" is the same task with the
// newer requests (selectors, launch, close, one batch). Each tool call is one round trip: in a real
// agent each costs a model turn, seconds, far more than the milliseconds measured here.
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const args = process.argv.slice(2)
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : dflt
}
const RUNS = Math.max(1, Number(opt('runs', '5')) || 5)
const PLANS = opt('plan', 'both') === 'both' ? ['classic', 'new'] : [opt('plan', 'both')]
const TASKS = opt('tasks', 'pad,keys,settings,explorer').split(',')
const HERE = path.dirname(fileURLToPath(import.meta.url))

// ── From WSL (or a checkout): copy the sources to Windows and run there ──────────

async function fromHere() {
  const winTemp = execFileSync('cmd.exe', ['/c', 'echo %TEMP%'], { encoding: 'utf8', cwd: process.platform === 'win32' ? undefined : '/mnt/c' }).trim()
  const toLocal = (p) => (process.platform === 'win32' ? p : execFileSync('wslpath', ['-u', p], { encoding: 'utf8' }).trim())
  const dir = path.join(toLocal(winTemp), 'sb-bench')
  const repo = path.join(HERE, '..')
  const files = { 'src/main/hub/apps.ts': 'apps.ts', 'src/main/hub/apps-helper.ts': 'apps-helper.ts', 'src/main/winhelper.ts': 'winhelper.ts', 'src/shared/win-integrity.ts': 'win-integrity.ts' }
  fs.mkdirSync(dir, { recursive: true })
  for (const [from, to] of Object.entries(files)) {
    // Node strips the types; it wants file names with extensions, all in one folder here.
    const src = fs.readFileSync(path.join(repo, from), 'utf8').replace(/from '(\.\.?\/)+(?:[\w/]+\/)?([\w-]+)'/g, "from './$2.ts'")
    fs.writeFileSync(path.join(dir, to), src)
  }
  fs.copyFileSync(fileURLToPath(import.meta.url), path.join(dir, 'bench-apps.mjs'))
  const node = ['/mnt/c/Program Files/nodejs/node.exe', '/mnt/c/nvm4w/nodejs/node.exe'].find((p) => fs.existsSync(p)) ?? 'node.exe'
  const winDir = process.platform === 'win32' ? dir : execFileSync('wslpath', ['-w', dir], { encoding: 'utf8' }).trim()
  const p = spawn(process.platform === 'win32' ? process.execPath : node, [path.join(winDir, 'bench-apps.mjs'), ...args, '--on-windows'], { stdio: 'inherit', cwd: process.platform === 'win32' ? dir : undefined })
  p.on('exit', (code) => process.exit(code ?? 1))
}

// ── On Windows ───────────────────────────────────────────────────────────────

async function main() {
  const { AppControl } = await import(pathToFileURL(path.join(HERE, 'apps.ts')).href)
  const { setHelperDir, builtHelper } = await import(pathToFileURL(path.join(HERE, 'winhelper.ts')).href)
  const { APPS_HELPER } = await import(pathToFileURL(path.join(HERE, 'apps-helper.ts')).href)
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  setHelperDir(HERE)
  let ac = new AppControl()
  // The first start compiles the helper (PowerShell runs it meanwhile); measure the program itself.
  if (!builtHelper(APPS_HELPER)) {
    await ac.run({ op: 'windows', app: 'sb-none.exe' })
    for (let i = 0; i < 240 && !builtHelper(APPS_HELPER); i++) await sleep(250)
    ac.stop()
    ac = new AppControl()
  }
  const pad = buildPad()

  const run = async (r) => {
    const t = performance.now()
    const x = await ac.run(r)
    return { ...x, total: performance.now() - t }
  }
  const must = async (r) => {
    const x = await run(r)
    if (!x.ok) throw new Error(`${JSON.stringify(r).slice(0, 300)} -> ${x.message.slice(0, 600)}`)
    return x
  }
  const ids = async (app) =>
    (await must({ op: 'windows', ...(app ? { app } : {}) })).message
      .split('\n')
      .filter((l) => l.startsWith('w-'))
      .map((l) => ({ id: l.split(' ')[0], line: l }))
  const refOf = (snapshot, re) => snapshot.split('\n').find((l) => re.test(l))?.match(/@s[a-z0-9]+:e\d+/i)?.[0]
  const shell = (cmd, a) => {
    const t = performance.now()
    spawn(cmd, a, { detached: true, stdio: 'ignore', windowsHide: false }).unref()
    return performance.now() - t
  }
  const closeWindow = (id) => execFileSync(pad, ['close', id.slice(2)])
  const onTv = (line) => /\(the TV\)/.test(line)

  /** One task run: the agent's calls, in order, each timed and sized. */
  class Trace {
    calls = []
    async call(step, f) {
      const t = performance.now()
      const x = await f()
      const ms = performance.now() - t
      this.calls.push({ step, ms, chars: typeof x?.message === 'string' ? x.message.length : 0, inner: x?.ms })
      return x
    }
  }

  const scratch = path.join(HERE, 'scratch')
  fs.mkdirSync(path.join(scratch, 'inner folder'), { recursive: true })
  fs.writeFileSync(path.join(scratch, 'inner folder', 'hello.txt'), 'hello\n')

  const tasks = {
    pad: {
      async cleanup() {
        for (const w of await ids('SbBenchPad.exe')) closeWindow(w.id)
      },
      async classic(tr) {
        await tr.call('launch (shell)', async () => ({ ms: shell(pad, ['agent', 'SB Bench Pad', '200', '200']) }))
        let w
        await tr.call('wait for window', async () => {
          const x = await must({ op: 'wait', window_title: 'SB Bench Pad', app: 'SbBenchPad.exe', timeout_ms: 10000 })
          w = x.message.match(/w-\d+/)[0]
          return x
        })
        const snap = await tr.call('snapshot', () => must({ op: 'snapshot', window: w }))
        const notes = refOf(snap.message, /textfield "Notes"/)
        const add = refOf(snap.message, /button "Add line"/)
        const status = refOf(snap.message, /text "Clicks: 0"/)
        const r = await tr.call('batch: type, press, read', () =>
          must({ op: 'batch', steps: [{ action: 'set_value', ref: notes, value: 'Hello from the bench' }, { action: 'click', ref: add }, { op: 'read', ref: status }] })
        )
        if (!/Clicks: 1/.test(r.message)) throw new Error(`pad: ${r.message}`)
        await tr.call('close (shell)', async () => (closeWindow(w), { message: '' }))
        return w
      },
      async new(tr) {
        let w
        const r = await tr.call('batch: launch, type, press, read, close', () =>
          must({
            op: 'batch',
            steps: [
              { op: 'launch', path: pad, args: 'agent "SB Bench Pad" 200 200', app: 'SbBenchPad.exe' },
              { action: 'set_value', target: { role: 'textfield', name: 'Notes' }, value: 'Hello from the bench' },
              { action: 'click', target: { role: 'button', name: 'Add line' } },
              { op: 'read', target: { id: 'Status' } },
              { op: 'close' }
            ]
          })
        )
        if (!/Clicks: 1/.test(r.message)) throw new Error(`pad: ${r.message}`)
        w = r.message.match(/w-\d+/)?.[0]
        return w
      }
    },
    keys: {
      async cleanup() {
        for (const w of await ids('SbBenchPad.exe')) closeWindow(w.id)
      },
      // Keyboard only (no classic way: the first tools had no keys that keep the user's foreground).
      async new(tr) {
        const notes = { role: 'textfield', name: 'Notes' }
        // run, not must: front keys are refused (USER_ACTIVE) while someone uses the computer, and that's a result too.
        const r = await tr.call('batch: launch, keys in the background, read, keys in front, read, close', () =>
          run({
            op: 'batch',
            stop_on_error: false,
            steps: [
              { op: 'launch', path: pad, args: 'agent "SB Bench Pad" 200 200', app: 'SbBenchPad.exe' },
              { op: 'keys', target: notes, text: 'typed in the background' },
              { op: 'read', target: notes, property: 'value' },
              { op: 'keys', front: true, target: notes, keys: 'End', text: ' and in front' },
              { op: 'read', target: notes, property: 'value' },
              { op: 'close' }
            ]
          })
        )
        tr.note = r.message
        return r.message.match(/w-\d+/)?.[0]
      }
    },
    settings: {
      async before() {
        if ((await ids('SystemSettings.exe')).length) return 'Settings is already open (the user’s): skipped.'
      },
      async classic(tr) {
        await tr.call('launch (shell)', async () => ({ ms: shell('explorer.exe', ['ms-settings:']) }))
        let w
        await tr.call('wait for window', async () => {
          const x = await must({ op: 'wait', window_title: 'Settings', app: 'SystemSettings.exe', timeout_ms: 15000 })
          w = x.message.match(/w-\d+/)[0]
          return x
        })
        await offTv(w)
        const snap = await tr.call('snapshot', () => must({ op: 'snapshot', window: w }))
        tr.snapshotChars = snap.message.length
        const item = refOf(snap.message, /listitem "Time & language"/)
        if (!item) throw new Error(`settings: no Time & language item:\n${snap.message.slice(0, 3000)}`)
        await tr.call('act: open the page', () => must({ op: 'act', action: 'click', ref: item }))
        await tr.call('wait for the page', () => must({ op: 'wait', text: 'Date & time', window: w, timeout_ms: 10000 }))
        await tr.call('close (shell)', async () => (closeWindow(w), { message: '' }))
        return w
      },
      async new(tr) {
        const r = await tr.call('batch: launch, open page, wait, close', () =>
          must({
            op: 'batch',
            steps: [
              { op: 'launch', path: 'ms-settings:', app: 'SystemSettings.exe', window_title: 'Settings' },
              { action: 'click', target: { role: 'listitem', name: 'Time & language' } },
              { op: 'wait', text: 'Date & time' },
              { op: 'close' }
            ]
          })
        )
        return r.message.match(/w-\d+/)?.[0]
      }
    },
    explorer: {
      async classic(tr) {
        const before = new Set((await ids('explorer.exe')).map((x) => x.id))
        await tr.call('launch (shell)', async () => ({ ms: shell('explorer.exe', [winPath(scratch)]) }))
        let w
        await tr.call('wait for window', async () => {
          const x = await must({ op: 'wait', window_title: 'scratch', app: 'explorer.exe', timeout_ms: 15000 })
          w = x.message.match(/w-\d+/)[0]
          return x
        })
        if (before.has(w)) throw new Error('explorer: that window was there before; not ours.')
        await offTv(w)
        const snap = await tr.call('snapshot', () => must({ op: 'snapshot', window: w }))
        tr.snapshotChars = snap.message.length
        const item = refOf(snap.message, /listitem "inner folder"/)
        if (!item) throw new Error(`explorer: no item:\n${snap.message.slice(0, 3000)}`)
        await tr.call('act: open the folder', () => run({ op: 'act', action: 'click', ref: item }))
        const opened = await tr.call('wait for it to open', () => run({ op: 'wait', window_title: 'inner folder', app: 'explorer.exe', timeout_ms: 3000 }))
        tr.failed = opened.ok ? undefined : 'click only selected the item: opening it needs a double-click (pixels and the foreground)'
        await tr.call('close (shell)', async () => (closeWindow(w), { message: '' }))
        return w
      },
      async new(tr) {
        const r = await tr.call('batch: launch, open folder, wait, close', () =>
          must({
            op: 'batch',
            steps: [
              { op: 'launch', path: winPath(scratch), app: 'explorer.exe', window_title: 'scratch' },
              { action: 'click', target: { role: 'listitem', name: 'inner folder' } },
              { op: 'wait', window_title: 'inner folder', app: 'explorer.exe' },
              { op: 'close' }
            ]
          })
        )
        return r.message.match(/w-\d+/)?.[0]
      }
    }
  }

  async function offTv(w) {
    const line = (await ids()).find((x) => x.id === w)?.line ?? ''
    if (onTv(line)) await must({ op: 'park', window: w })
  }
  function winPath(p) {
    return p.replace(/\//g, '\\')
  }

  // Watch the foreground the whole time, with a sampler of its own.
  const results = {}
  for (const name of TASKS) {
    const task = tasks[name]
    if (!task) continue
    const skip = await task.before?.()
    if (skip) {
      results[name] = { skipped: skip }
      console.log(`${name}: ${skip}`)
      continue
    }
    for (const plan of PLANS) {
      if (!task[plan]) continue
      const traces = []
      // One warm-up run, not counted.
      for (let i = 0; i < RUNS + 1; i++) {
        const tr = new Trace()
        const t = performance.now()
        try {
          await task[plan](tr)
        } catch (err) {
          await task.cleanup?.()
          console.log(`${name} ${plan}: ${err.message}`)
          tr.error = err.message
        }
        tr.total = performance.now() - t
        if (i > 0) traces.push(tr)
        await sleep(800)
        if (tr.error) break
      }
      results[`${name}/${plan}`] = summarize(traces)
      console.log(`${name} ${plan}:`, JSON.stringify(results[`${name}/${plan}`], null, 1))
    }
  }
  const out = path.join(HERE, `bench-${Date.now()}.json`)
  fs.writeFileSync(out, JSON.stringify({ runs: RUNS, results }, null, 2))
  console.log(`\nWrote ${out}`)
  ac.stop()
  process.exit(0)
}

function med(xs) {
  if (!xs.length) return null
  const s = [...xs].sort((a, b) => a - b)
  return +((s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2).toFixed(1)
}

function summarize(traces) {
  const ok = traces.filter((t) => !t.error)
  const steps = {}
  for (const t of ok) for (const c of t.calls) (steps[c.step] ??= { ms: [], chars: [] }).ms.push(c.ms), steps[c.step].chars.push(c.chars)
  return {
    runs: ok.length,
    errors: traces.filter((t) => t.error).map((t) => t.error.slice(0, 300)),
    roundTrips: ok[0]?.calls.length ?? null,
    totalMs: { median: med(ok.map((t) => t.total)), min: med([Math.min(...ok.map((t) => t.total))]), max: med([Math.max(...ok.map((t) => t.total))]) },
    charsToModel: med(ok.map((t) => t.calls.reduce((n, c) => n + c.chars, 0))),
    snapshotChars: med(ok.map((t) => t.snapshotChars).filter(Boolean)),
    failed: ok.find((t) => t.failed)?.failed,
    note: ok.find((t) => t.note)?.note,
    steps: Object.fromEntries(Object.entries(steps).map(([k, v]) => [k, { medianMs: med(v.ms), chars: med(v.chars) }]))
  }
}

/** The throwaway window, compiled once with the C# compiler that ships with Windows. */
function buildPad() {
  const exe = path.join(HERE, 'SbBenchPad.exe')
  if (fs.existsSync(exe)) return exe
  const cs = path.join(HERE, 'SbBenchPad.cs')
  fs.writeFileSync(cs, PAD_CS)
  const csc = path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
  execFileSync(csc, ['/nologo', '/target:winexe', `/out:${exe}`, cs], { stdio: 'inherit' })
  return exe
}

const PAD_CS = String.raw`
// Throwaway window for scripts/bench-apps.mjs. Not part of Switchboard.
//   SbBenchPad.exe agent <title> <x> <y>   a window with controls, shown without being activated
//   SbBenchPad.exe close <hwnd>            ask a window to close (WM_CLOSE), as a person's click on X would
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
class Pad : Form {
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  readonly TextBox notes = new TextBox { Name = "Notes", AccessibleName = "Notes", Multiline = true, Width = 460, Height = 140, Left = 12, Top = 12 };
  readonly Button add = new Button { Text = "Add line", AccessibleName = "Add line", Left = 12, Top = 164, Width = 120 };
  readonly CheckBox option = new CheckBox { Text = "Option", AccessibleName = "Option", Left = 150, Top = 166, Width = 100 };
  readonly Label status = new Label { Name = "Status", Left = 12, Top = 200, Width = 460, Text = "Clicks: 0" };
  int clicks;
  Pad(string[] a) {
    Text = a[1]; StartPosition = FormStartPosition.Manual; Location = new Point(int.Parse(a[2]), int.Parse(a[3])); ClientSize = new Size(484, 230);
    add.Click += (s, e) => { clicks++; status.Text = "Clicks: " + clicks; };
    Controls.AddRange(new Control[] { notes, add, option, status });
  }
  protected override bool ShowWithoutActivation { get { return true; } }
  [STAThread] static void Main(string[] a) {
    if (a.Length > 1 && a[0] == "close") { PostMessage(new IntPtr(long.Parse(a[1])), 0x10, IntPtr.Zero, IntPtr.Zero); return; }
    Application.EnableVisualStyles(); Application.Run(new Pad(a));
  }
}
`

if (args.includes('--on-windows')) await main()
else await fromHere()
