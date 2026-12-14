import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

export interface HubPaths {
  dataDir: string
  staticDir: string
  resourcesDir: string
  script: string
  version: string
}

export interface HubHealth {
  port: number
  version: string
  pid: number
  live: number
}

/** What the running hub says about itself, or null when none answers. */
export function health(dataDir: string): Promise<HubHealth | null> {
  let port: number
  try {
    port = JSON.parse(fs.readFileSync(path.join(dataDir, 'hub.json'), 'utf8')).port
  } catch {
    return Promise.resolve(null)
  }
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1500 }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => {
        try {
          const j = JSON.parse(body)
          resolve(j.app === 'switchboard' ? { port, version: j.version, pid: j.pid, live: j.live } : null)
        } catch {
          resolve(null)
        }
      })
    })
    req.on('error', () => resolve(null))
    req.on('timeout', () => (req.destroy(), resolve(null)))
  })
}

export const LAST_WORDS = 'hub-stderr.txt'

/** Start the hub in the background, detached, so it outlives this app. */
export function spawnHub(p: HubPaths): void {
  const last = lastWords(p.dataDir)
  const child = spawn(process.execPath, [p.script], {
    detached: true,
    stdio: ['ignore', 'ignore', last ?? 'ignore'],
    windowsHide: true,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      SB_DATA_DIR: p.dataDir,
      SB_STATIC_DIR: p.staticDir,
      SB_RESOURCES_DIR: p.resourcesDir,
      SB_VERSION: p.version
    }
  })
  child.unref()
  if (last !== undefined) fs.closeSync(last)
}

/** Where the hub's engine writes when it goes down by itself (out of memory, a crash). The next hub puts it in its log. */
function lastWords(dataDir: string): number | undefined {
  try {
    fs.mkdirSync(path.join(dataDir, 'logs'), { recursive: true })
    return fs.openSync(path.join(dataDir, 'logs', LAST_WORDS), 'a')
  } catch {
    return undefined
  }
}

let starting: Promise<HubHealth> | undefined

/** Make sure a hub is running and answering. Asked twice at once (the window and the link both miss it), it starts one. */
export function ensureHub(p: HubPaths, timeout = 15000): Promise<HubHealth> {
  return (starting ??= bringUp(p, timeout).finally(() => (starting = undefined)))
}

async function bringUp(p: HubPaths, timeout: number): Promise<HubHealth> {
  const now = await health(p.dataDir)
  if (now) return now
  spawnHub(p)
  const until = Date.now() + timeout
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 250))
    const h = await health(p.dataDir)
    if (h) return h
  }
  throw new Error(`The Switchboard hub didn't start. See ${path.join(p.dataDir, 'logs', 'hub.log')}.`)
}

export async function waitGone(dataDir: string, timeout = 10000): Promise<boolean> {
  const until = Date.now() + timeout
  while (Date.now() < until) {
    if (!(await health(dataDir))) return true
    await new Promise((r) => setTimeout(r, 200))
  }
  return false
}
