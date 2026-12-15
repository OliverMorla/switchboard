// The hub as its own background process: closing or crashing the window never ends a line.
// Started by the desktop app with ELECTRON_RUN_AS_NODE, so it needs no separate Node install.
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { diag, errorText, lastWords, watchSelf } from './hub/diag'
import { AlreadyRunning, Hub } from './hub/hub'
import { LAST_WORDS } from './hub-process'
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
diag.open(path.join(dataDir, 'logs', 'hub.log'))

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

/** A hub that stopped on purpose leaves nothing behind. One that didn't: say so, with whatever its engine said last. */
function howItEnded(): void {
  try {
    const { pid, version: was } = JSON.parse(fs.readFileSync(lockFile, 'utf8'))
    if (pid !== process.pid) diag.warn('hub', 'the last one ended without stopping: a crash, a restart of the computer, or something ended it', { pid, version: was })
  } catch {
    /* stopped on purpose, or never ran */
  }
  const file = path.join(dataDir!, 'logs', LAST_WORDS)
  try {
    const { said, helper } = lastWords(fs.readFileSync(file, 'utf8'))
    if (helper) diag.info('hub', `node-pty's console helper failed ${helper} time${helper === 1 ? '' : 's'} while lines closed (harmless)`)
    if (said) diag.error('hub', `the last one's engine said: ${said.slice(-4000)}`)
    fs.truncateSync(file)
  } catch {
    /* nothing said */
  }
}

async function main(): Promise<void> {
  if (await running()) return process.exit(0)
  // The memory cap's helper is built here once, like the desktop app's (winhelper.ts).
  setHelperDir(dataDir!)
  howItEnded()
  const hub = new Hub({ dataDir: dataDir!, staticDir: staticDir!, resourcesDir: resourcesDir!, version })
  await hub.start()
  fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, port: hub.port, version }))
  diag.info('hub', `${version} listening on 127.0.0.1:${hub.port}`, { pid: process.pid, os: `${process.platform} ${os.release()}`, arch: process.arch, node: process.versions.node, electron: process.versions.electron, memGb: Math.round(os.totalmem() / 1024 ** 3), cpus: os.cpus().length, tookMs: Math.round(performance.now()) })
  watchSelf('hub', () => hub.vitals())

  let stopping = false
  const stop = async (why: string): Promise<void> => {
    if (stopping) return
    stopping = true
    diag.info('hub', `stopping: ${why}`)
    await hub.stop().catch((e) => diag.error('hub', e))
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
process.on('uncaughtException', (e) => diag.error('uncaught', e))
process.on('unhandledRejection', (e) => diag.error('unhandled', e))
process.on('warning', (w) => diag.warn('node', errorText(w)))

main().catch((e) => {
  // Two were started at the same moment: the first one serves.
  if (e instanceof AlreadyRunning) process.exit(0)
  diag.error('start', e)
  process.exit(1)
})
