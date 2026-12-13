import type { MachineInfo, Profile, SshHost } from '../../shared/protocol'

/** A computer's name in `~/.ssh/config`, safe to hand to ssh: no options, spaces or patterns. */
const ALIAS = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,99}$/

/** The computers named in an ssh config. Patterns (`Host *`, `!x`) and what's in `Match` blocks aren't computers. */
export function parseSshConfig(text: string, where: SshHost['where']): SshHost[] {
  const out: SshHost[] = []
  let now: SshHost[] = []
  for (const raw of text.split(/\r?\n/)) {
    const m = /^\s*([A-Za-z]+)(?:\s*=\s*|\s+)(.+?)\s*$/.exec(raw)
    if (!m) continue
    const key = m[1]!.toLowerCase()
    if (key === 'match') now = []
    else if (key === 'host') {
      now = m[2]!
        .replace(/\s+#.*$/, '')
        .split(/\s+/)
        .map((a) => a.replace(/^"(.*)"$/, '$1'))
        .filter((a) => ALIAS.test(a) && !out.some((h) => h.host === a))
        .map((host) => ({ host, where }))
      out.push(...now)
      // ssh takes the first value it finds.
    } else if (key === 'hostname') for (const h of now) h.address ??= m[2]!.replace(/^"(.*)"$/, '$1')
  }
  return out
}

/** The ssh host that is this machine on the tailnet, by its address or (without one) its name. */
export function hostFor(m: Pick<MachineInfo, 'name' | 'dnsName' | 'ips'>, hosts: SshHost[]): SshHost | undefined {
  const dns = m.dnsName?.toLowerCase()
  const names = new Set([m.name.toLowerCase(), dns, dns?.split('.')[0], ...(m.ips ?? [])].filter((x): x is string => !!x))
  return hosts.find((h) => names.has((h.address ?? h.host).toLowerCase()))
}

/**
 * The line that signs in to a computer. ssh asks the other side for a sign of life every 15 s, so a
 * computer that went to sleep ends the line within a minute instead of leaving it frozen.
 */
export function sshProfile(h: SshHost, platform: NodeJS.Platform = process.platform): Profile {
  if (!ALIAS.test(h.host)) throw new Error('That isn’t a computer ssh knows.')
  const args = ['-o', 'ConnectTimeout=15', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3', h.host]
  const wsl = platform === 'win32' && h.where === 'wsl'
  return {
    id: `ssh-${h.host}`,
    name: h.host,
    kind: wsl ? 'wsl' : 'shell',
    // Through a login shell in WSL, so an ssh agent set up in its profile is there.
    ...(wsl ? { command: 'wsl.exe', args: ['--cd', '~', '-e', 'bash', '-lic', `exec ssh ${args.join(' ')}`] } : { command: 'ssh', args }),
    color: '#8A8A8A',
    enabled: true,
    agentKeys: false,
    ssh: { host: h.host, agents: false }
  }
}

/** What an agent is told when it reaches for a terminal you keep to yourself. */
export const closedText = (name: string, host: string): string =>
  `@${name} is the user’s terminal on ${host}, and agents may not read it or type in it. Only the user can allow that: right-click the line → “Let agents use it”.`
