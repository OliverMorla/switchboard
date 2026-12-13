import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

/**
 * Temperatures, where each system hides them. On Windows the graphics card's and the drives' come
 * with the other readings (resources.ts). The processor's needs a driver there, which Switchboard
 * doesn't install: it's read from Libre Hardware Monitor when you run that with its web server on.
 */

/** A believable temperature as a `temp` field, else nothing: sensors that aren't there say 0 or nonsense. */
export const sane = (t: number | undefined): { temp?: number } => (typeof t === 'number' && t > 0 && t < 130 ? { temp: Math.round(t) } : {})
const good = (t: number): boolean => t > 0 && t < 130
const hottest = (list: number[]): number | undefined => {
  const ok = list.filter(good)
  return ok.length ? Math.round(Math.max(...ok)) : undefined
}

// ── macOS (Apple chips) ─────────────────────────────────────────────────────

/** Every temperature sensor as "name=°C" lines. `osascript` can call the system's own sensor service, so nothing is compiled or installed. */
export const HID_TEMPS = `
ObjC.import('Foundation')
$.NSBundle.bundleWithPath('/System/Library/Frameworks/IOKit.framework').load
ObjC.bindFunction('IOHIDEventSystemClientCreate', ['id', ['id']])
ObjC.bindFunction('IOHIDEventSystemClientSetMatching', ['int', ['id', 'id']])
ObjC.bindFunction('IOHIDEventSystemClientCopyServices', ['id', ['id']])
ObjC.bindFunction('IOHIDServiceClientCopyEvent', ['id', ['id', 'long long', 'int', 'long long']])
ObjC.bindFunction('IOHIDServiceClientCopyProperty', ['id', ['id', 'id']])
ObjC.bindFunction('IOHIDEventGetFloatValue', ['double', ['id', 'int']])
function run() {
  const c = $.IOHIDEventSystemClientCreate($())
  $.IOHIDEventSystemClientSetMatching(c, $({ PrimaryUsagePage: 0xff00, PrimaryUsage: 5 }))
  const all = $.IOHIDEventSystemClientCopyServices(c)
  const out = []
  for (let i = 0; i < all.count; i++) {
    const s = all.objectAtIndex(i)
    const e = $.IOHIDServiceClientCopyEvent(s, 15, 0, 0)
    if (e.isNil()) continue
    out.push(ObjC.unwrap($.IOHIDServiceClientCopyProperty(s, $('Product'))) + '=' + $.IOHIDEventGetFloatValue(e, 15 << 16).toFixed(1))
  }
  return out.join('\\n')
}`

/** The hottest spot of the chip, its graphics part where that has a sensor of its own (M1), and the drive. */
export function parseHidTemps(text: string): { chip?: number; gpu?: number; disk?: number } {
  const rows = text.split('\n').flatMap((l) => {
    const m = /^(.+)=(-?[\d.]+)\s*$/.exec(l)
    return m ? [{ name: m[1]!, t: Number(m[2]) }] : []
  })
  const of = (re: RegExp): number | undefined => hottest(rows.filter((r) => re.test(r.name)).map((r) => r.t))
  const [chip, gpu, disk] = [of(/^(PMU2? tdie|[pe]ACC |SOC MTR)/), of(/^GPU MTR/), of(/^NAND/)]
  return { ...(chip !== undefined ? { chip } : {}), ...(gpu !== undefined ? { gpu } : {}), ...(disk !== undefined ? { disk } : {}) }
}

// ── Linux ───────────────────────────────────────────────────────────────────

/** The first sensor of a device's `hwmon` folder, °C. */
export function hwmonTemp(dir: string): number | undefined {
  try {
    return Number(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!, 'temp1_input'), 'utf8')) / 1000
  } catch {
    return undefined
  }
}

/** The processor's own sensor: AMD (k10temp, zenpower) and Intel (coretemp). Virtual machines (WSL) have none. */
export function linuxCpuTemp(root = '/sys/class/hwmon'): number | undefined {
  try {
    for (const n of fs.readdirSync(root)) {
      const d = path.join(root, n)
      if (/^(k10temp|zenpower|coretemp)$/.test(fs.readFileSync(path.join(d, 'name'), 'utf8').trim())) return hottest([Number(fs.readFileSync(path.join(d, 'temp1_input'), 'utf8')) / 1000])
    }
  } catch {
    /* no sensors */
  }
  return undefined
}

// ── Windows: Libre Hardware Monitor ─────────────────────────────────────────

interface Node {
  Text?: string
  Value?: string
  SensorId?: string
  Children?: Node[]
}

/** The processor's temperature in Libre Hardware Monitor's `data.json`: the whole package where it's there, else the hottest core. */
export function parseMonitor(text: string): number | undefined {
  let root: Node
  try {
    root = JSON.parse(text) as Node
  } catch {
    return undefined
  }
  const found: { name: string; t: number }[] = []
  const walk = (n: Node | null, depth: number): void => {
    if (!n || typeof n !== 'object' || depth > 12) return
    if (typeof n.SensorId === 'string' && /^\/(amd|intel)cpu\/.*\/temperature\//.test(n.SensorId)) {
      const m = /^(-?\d+(?:[.,]\d+)?)\s*°?\s*([CF])/.exec(n.Value ?? '')
      // "Distance to TjMax" counts down, so it isn't a temperature.
      if (m && !/distance/i.test(n.Text ?? '')) {
        const v = Number(m[1]!.replace(',', '.'))
        found.push({ name: n.Text ?? '', t: m[2] === 'F' ? ((v - 32) * 5) / 9 : v })
      }
    }
    if (Array.isArray(n.Children)) for (const c of n.Children) walk(c, depth + 1)
  }
  walk(root, 0)
  const main = found.find((f) => /tctl|tdie|package/i.test(f.name) && good(f.t))
  return main ? Math.round(main.t) : hottest(found.map((f) => f.t))
}

/** Asks Libre Hardware Monitor on this computer; when it isn't there, not again for a minute. */
export class MonitorApp {
  private notBefore = 0
  constructor(private port = 8085) {}

  async cpuTemp(): Promise<number | undefined> {
    if (Date.now() < this.notBefore) return undefined
    const text = await new Promise<string | null>((resolve) => {
      const req = http.get({ host: '127.0.0.1', port: this.port, path: '/data.json', timeout: 800 }, (res) => {
        let body = ''
        if (res.statusCode !== 200) return res.destroy(), resolve(null)
        res.setEncoding('utf8')
        res.on('data', (d: string) => {
          body += d
          // Something else on that port: its page isn't ours to read.
          if (body.length > 2_000_000) res.destroy()
        })
        res.on('end', () => resolve(body))
        res.on('close', () => resolve(null))
      })
      req.on('error', () => resolve(null))
      req.on('timeout', () => (req.destroy(), resolve(null)))
    })
    const t = text ? parseMonitor(text) : undefined
    if (t === undefined) this.notBefore = Date.now() + 60_000
    return t
  }
}
