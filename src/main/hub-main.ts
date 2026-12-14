// The hub as its own background process: closing or crashing the window never ends a line.
// Started by the desktop app with ELECTRON_RUN_AS_NODE, so it needs no separate Node install.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { AlreadyRunning, Hub } from './hub/hub'
import { setHelperDir } from './winhelper'

const dataDir = process.env.SB_DATA_DIR
const staticDir = process.env.SB_STATIC_DIR
const resourcesDir = process.env.SB_RESOURCES_DIR
const version = process.env.SB_VERSION ?? '0.0.0'
if (!dataDir || !staticDir || !resourcesDir) {
  process.stderr.write('switchboard hub: SB_DATA_DIR, SB_STATIC_DIR and SB_RESOURCES_DIR must be set.\n')
  process.exit(2)
}

const lockFile = path.join(dataDir, 'hub.json')
const logFile = path.join(dataDir, 'hub.log')

function log(...parts: unknown[]): void {
  try {
    if (fs.existsSync(logFile) && fs.statSync(logFile).size > 2 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.1`)
    fs.appendFileSync(logFile, `${new Date().toISOString()} ${parts.map((p) => (p instanceof Error ? p.stack : String(p))).join(' ')}\n`)
  } catch {
    /* nowhere left to report it */
  }
}

/** Is a hub already answering on the port it wrote down? */
function running(): Promise<boolean> {
  let port: number
  try {
    port = JSON.parse(fs.readFileSync(lockFile, 'utf8')).port
  } catch {
    return Promise.resolve(false)
  }
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/health', timeout: 1200 }, (res) => {
      let body = ''
      res.on('data', (d) => (body += d))
      res.on('end', () => resolve(/"app":"switchboard"/.test(body)))
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => (req.destroy(), resolve(false)))
  })
}

async function main(): Promise<void> {
  if (await running()) return process.exit(0)
  // The memory cap's helper is built here once, like the desktop app's (winhelper.ts).
  setHelperDir(dataDir!)
  const hub = new Hub({ dataDir: dataDir!, staticDir: staticDir!, resourcesDir: resourcesDir!, version })
  await hub.start()
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, port: hub.port, version }))
  log(`hub ${version} listening on 127.0.0.1:${hub.port}`)

  let stopping = false
  const stop = async (why: string): Promise<void> => {
    if (stopping) return
    stopping = true
    log(`stopping: ${why}`)
    await hub.stop().catch((e) => log(e))
    try {
      if (JSON.parse(fs.readFileSync(lockFile, 'utf8')).pid === process.pid) fs.rmSync(lockFile, { force: true })
    } catch {
      /* already gone */
    }
    // With Windows terminals still closing, process.exit() can hang for good after its exit event.
    // Everything is saved by now, so end at once; this can't hang.
    if (process.platform === 'win32') process.kill(process.pid, 'SIGKILL')
    process.exit(0)
  }
  hub.on('shutdown', () => void stop('asked to shut down'))
  process.on('SIGTERM', () => void stop('SIGTERM'))
  process.on('SIGINT', () => void stop('SIGINT'))
  process.on('SIGHUP', () => void stop('SIGHUP'))
}

// One bad message must not end everyone's lines; log it and keep serving.
process.on('uncaughtException', (e) => log('uncaught', e))
process.on('unhandledRejection', (e) => log('unhandled', e))

main().catch((e) => {
  // Two were started at the same moment: the first one serves.
  if (e instanceof AlreadyRunning) process.exit(0)
  log('failed to start', e)
  process.exit(1)
})
