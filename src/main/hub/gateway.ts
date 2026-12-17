import { execFile } from 'node:child_process'
import { parseGateway, parseMac } from './home-routes'

const run = (cmd: string, args: string[]): Promise<string> =>
  new Promise((resolve) => execFile(cmd, args, { timeout: 5000, windowsHide: true }, (_e, out) => resolve(String(out ?? ''))))

/**
 * The default gateway's hardware address: what tells your home network from a café that uses the
 * same addresses. Undefined when the system won't say (no gateway, not in the neighbour table yet).
 */
export async function gatewayMac(): Promise<string | undefined> {
  const gw =
    process.platform === 'win32'
      ? parseGateway(await run('route', ['print', '-4', '0.0.0.0']))
      : process.platform === 'darwin'
        ? parseGateway(await run('/sbin/route', ['-n', 'get', 'default']))
        : parseGateway(await run('ip', ['route', 'show', 'default']))
  if (!gw) return undefined
  const table = process.platform === 'win32' ? await run('arp', ['-a', gw]) : process.platform === 'darwin' ? await run('/usr/sbin/arp', ['-n', gw]) : await run('ip', ['neigh', 'show', gw])
  return parseMac(table, gw)
}
