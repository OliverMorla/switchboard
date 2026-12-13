/**
 * The web page of a git remote. A remote can be an https, ssh or scp-style address, may hold a user
 * and token, and may be a folder or a custom helper with no page at all. Only a clean http(s)
 * address ever leaves here.
 */
export interface RepoPage {
  url: string
  /** "GitHub", "GitLab"…, else the host's own name. */
  name: string
}

const NAMES: [RegExp, string][] = [
  [/(^|\.)github\./, 'GitHub'],
  [/(^|\.)gitlab\./, 'GitLab'],
  [/(^|\.)bitbucket\./, 'Bitbucket'],
  [/^dev\.azure\.com$|\.visualstudio\.com$/, 'Azure DevOps'],
  [/^codeberg\.org$/, 'Codeberg']
]
const nameOf = (host: string): string => NAMES.find(([re]) => re.test(host))?.[1] ?? host

/** Hosts that answer ssh on another name than their web pages, and `github.com-work` style ssh aliases. */
function webHost(host: string): string {
  const h = host.toLowerCase()
  const alias = /^(github\.com|gitlab\.com|bitbucket\.org)-[\w.-]+$/.exec(h)
  if (alias) return alias[1]!
  return ({ 'ssh.github.com': 'github.com', 'altssh.gitlab.com': 'gitlab.com', 'altssh.bitbucket.org': 'bitbucket.org' } as Record<string, string>)[h] ?? h
}

/** Azure's ssh paths (`v3/org/project/repo`) aren't its web ones. */
function azure(host: string, parts: string[]): string | null {
  if (host !== 'ssh.dev.azure.com' && !/^(vs-ssh|[\w-]+\.vs-ssh)\.visualstudio\.com$/.test(host)) return null
  const [v, org, project, repo, extra] = parts
  return v === 'v3' && org && project && repo && !extra ? `https://dev.azure.com/${org}/${project}/_git/${repo}` : ''
}

export function repoPage(remote: string): RepoPage | null {
  const raw = remote.trim()
  // Control characters and spaces never belong in one; `ext::…` and friends are commands, not addresses.
  if (!raw || raw.length > 2000 || /[\s\x00-\x1f\x7f\\]/.test(raw) || /^[\w+-]+::/.test(raw)) return null

  let scheme = 'https'
  let host: string
  let path: string
  let ssh = false
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    let u: URL
    try {
      u = new URL(raw)
    } catch {
      return null
    }
    const proto = u.protocol.slice(0, -1).toLowerCase()
    if (!['http', 'https', 'ssh', 'git', 'git+ssh', 'ssh+git'].includes(proto) || !u.hostname) return null
    ssh = proto !== 'http' && proto !== 'https'
    if (proto === 'http') scheme = 'http'
    // An ssh port says nothing about the web server's; an http one is the web server's.
    host = ssh ? u.hostname : u.host
    path = u.pathname
  } else {
    // user@host:path, without the user as well. One letter before the colon is a Windows drive.
    const m = /^(?:[^@/:]+@)?([A-Za-z0-9][A-Za-z0-9.-]+):(?!\/\/)(.+)$/.exec(raw)
    if (!m) return null
    ssh = true
    host = m[1]!
    path = m[2]!
    // A folder on some server, reached over ssh, has no page. The big hosts accept a leading slash.
    if (path.startsWith('~') || (path.startsWith('/') && nameOf(webHost(host)) === webHost(host))) return null
  }

  const parts = path.replace(/[?#].*$/, '').split('/').filter(Boolean)
  if (!parts.length || parts.some((p) => p === '.' || p === '..' || p.startsWith('~'))) return null
  // AWS CodeCommit's clone addresses open nothing in a browser.
  if (/^git-codecommit\./i.test(host)) return null

  const az = ssh ? azure(host.toLowerCase(), parts) : null
  if (az === '') return null
  const at = webHost(host)
  // An ssh alias (`git@work:me/app`) only means something to this computer's ssh config.
  if (ssh && !at.includes('.') && !at.startsWith('[')) return null
  parts[parts.length - 1] = parts.at(-1)!.replace(/\.git$/i, '')
  if (!parts.at(-1)) return null

  let page: URL
  try {
    page = new URL(az ?? `${scheme}://${at}/${parts.join('/')}`)
  } catch {
    return null
  }
  if (page.protocol !== 'https:' && page.protocol !== 'http:') return null
  page.username = page.password = page.search = page.hash = ''
  return { url: page.href, name: nameOf(page.hostname) }
}
