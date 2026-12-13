import { describe, expect, it } from 'vitest'
import { repoPage } from '../src/shared/repo'

const ok: [string, string, string][] = [
  ['https://github.com/acme/shop.git', 'https://github.com/acme/shop', 'GitHub'],
  ['https://github.com/acme/shop/', 'https://github.com/acme/shop', 'GitHub'],
  ['https://me:ghp_fakefakefake@github.com/acme/shop.git', 'https://github.com/acme/shop', 'GitHub'],
  ['https://x-access-token:abc@github.com/acme/shop?token=abc#abc', 'https://github.com/acme/shop', 'GitHub'],
  ['git@github.com:acme/shop.git', 'https://github.com/acme/shop', 'GitHub'],
  ['git@github.com:/acme/shop.git', 'https://github.com/acme/shop', 'GitHub'],
  ['github.com:acme/shop', 'https://github.com/acme/shop', 'GitHub'],
  ['git@github.com-work:acme/shop.git', 'https://github.com/acme/shop', 'GitHub'],
  ['ssh://git@ssh.github.com:443/acme/shop.git', 'https://github.com/acme/shop', 'GitHub'],
  ['git://github.com/acme/shop.git', 'https://github.com/acme/shop', 'GitHub'],
  ['git@gitlab.com:group/sub/shop.git', 'https://gitlab.com/group/sub/shop', 'GitLab'],
  ['https://oauth2:glpat-fake@gitlab.acme.dev:8443/g/shop.git', 'https://gitlab.acme.dev:8443/g/shop', 'GitLab'],
  ['git@bitbucket.org:acme/shop.git', 'https://bitbucket.org/acme/shop', 'Bitbucket'],
  ['git@ssh.dev.azure.com:v3/acme/My%20Project/shop', 'https://dev.azure.com/acme/My%20Project/_git/shop', 'Azure DevOps'],
  ['https://acme@dev.azure.com/acme/web/_git/shop', 'https://dev.azure.com/acme/web/_git/shop', 'Azure DevOps'],
  ['https://acme.visualstudio.com/web/_git/shop', 'https://acme.visualstudio.com/web/_git/shop', 'Azure DevOps'],
  ['ssh://git@git.acme.dev:2222/team/shop.git', 'https://git.acme.dev/team/shop', 'git.acme.dev'],
  ['http://gitea.lan:3000/me/shop.git', 'http://gitea.lan:3000/me/shop', 'gitea.lan'],
  ['https://github.com/acme/.github', 'https://github.com/acme/.github', 'GitHub']
]
const none = [
  '', '   ', '/srv/git/shop.git', '../shop', './shop', 'C:\\git\\shop', 'C:/git/shop', '\\\\nas\\git\\shop', 'file:///srv/git/shop.git',
  'me@box.lan:/srv/git/shop.git', 'me@box.lan:~/shop.git', 'ssh://me@box.lan/~me/shop.git', 'git@work:acme/shop.git', 'ext::sh -c touch% /tmp/x',
  'ext::sh', 'javascript://github.com/%0aalert(1)', 'https://github.com', 'https://github.com/../..', 'https://', 'git@ssh.dev.azure.com:v3/acme',
  'https://git-codecommit.us-east-1.amazonaws.com/v1/repos/shop', 'https://github.com/a b', 'https://github.com/acme/x\nhttps://evil.example', 'git@github.com:.git'
]

describe('the web page of a git remote', () => {
  it.each(ok)('%s', (remote, url, name) => expect(repoPage(remote)).toEqual({ url, name }))
  it.each(none)('has none: %s', (remote) => expect(repoPage(remote)).toBeNull())
  it('never carries a user, password or token', () => {
    for (const [remote] of ok) {
      const u = new URL(repoPage(remote)!.url)
      expect([u.username, u.password, u.search, u.hash]).toEqual(['', '', '', ''])
      expect(u.href).not.toMatch(/fake|abc|oauth2/)
    }
  })
})
