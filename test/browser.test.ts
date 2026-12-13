import { describe, expect, it } from 'vitest'
import { isHubPage, isLoopback, isPrivateHost, isSignIn, linkPlace, panelKey, reachable, shortUrl, typedUrl, webUrl, whyFailed } from '../src/shared/browser'
import { shortcutFor } from '../src/shared/shortcuts'

const u = (s: string): URL => new URL(s)

describe('what the panel may load', () => {
  it('takes web addresses only', () => {
    for (const ok of ['http://localhost:5173', 'https://example.com/a?b#c', 'HTTP://EXAMPLE.COM']) expect(webUrl(ok), ok).not.toBeNull()
    for (const no of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,hi', 'blob:http://x/1', 'about:blank', 'chrome://settings', 'vscode://file/x', 'ms-settings:sound', 'view-source:http://x.com', 'ftp://x.com', '\\\\server\\share', 'C:\\Windows', '', 'http://', 'nonsense'])
      expect(webUrl(no), no).toBeNull()
  })

  it('knows Switchboard’s own pages at any address that reaches them', () => {
    for (const own of ['http://127.0.0.1:47317/', 'http://localhost:47317/ws?t=x', 'http://[::1]:47317/', 'http://2130706433:47317/', 'http://rebind.example.com:47317/', 'https://pc.tail1.ts.net:7317/', 'https://x.com/#pair=abc', 'http://x.com:3000/#invite=abc', 'https://x.com/a#a=1&pair=abc'])
      expect(isHubPage(u(own)), own).toBe(true)
    expect(isHubPage(u('http://127.0.0.1:47970/'))).toBe(false)
    expect(isHubPage(u('http://127.0.0.1:47970/'), [47970])).toBe(true)
    expect(isHubPage(u('https://pc.ts.net:9000/x'), [], ['https://pc.ts.net:9000'])).toBe(true)
    expect(isHubPage(u('http://localhost:5173/#pairing'))).toBe(false)
  })
})

describe('which addresses are yours', () => {
  it('this computer, however it’s spelled', () => {
    for (const h of ['localhost', 'app.localhost', 'LOCALHOST.', '127.0.0.1', '127.8.8.8', '0.0.0.0', '[::1]', '[::]', u('http://0x7f.1/').hostname, u('http://[::ffff:127.0.0.1]/').hostname]) expect(isLoopback(h), h).toBe(true)
    for (const h of ['localhost.evil.com', '127.0.0.1.evil.com', 'notlocalhost', '192.168.1.2', u('http://localhost@evil.com/').hostname]) expect(isLoopback(h), h).toBe(false)
  })
  it('your networks, and nobody else’s', () => {
    for (const h of ['10.1.2.3', '192.168.0.9', '172.16.0.1', '172.31.9.9', '100.64.0.1', '100.127.1.1', '[fd00::1]', '[fe80::1]', 'mypc', 'nas.local', 'pc.tail1.ts.net', 'app.test']) expect(isPrivateHost(h), h).toBe(true)
    for (const h of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '100.128.0.1', '192.169.0.1', '11.0.0.1', '[2606:4700::1]', 'example.com', 'ts.net.evil.com', 'fd.example.com']) expect(isPrivateHost(h), h).toBe(false)
  })
})

describe('where a link opens', () => {
  it('local dev servers in the panel, the web in your browser', () => {
    expect(linkPlace('http://localhost:5173/admin', 'local')).toBe('panel')
    expect(linkPlace('http://172.20.1.9:3000', 'local')).toBe('panel')
    expect(linkPlace('https://pc.tail1.ts.net:5173/', 'local')).toBe('panel')
    expect(linkPlace('https://vite.dev/guide', 'local')).toBe('browser')
  })
  it('follows the setting, and the other place is one step away', () => {
    expect(linkPlace('https://vite.dev/guide', 'all')).toBe('panel')
    expect(linkPlace('http://localhost:5173', 'never')).toBe('browser')
    expect(linkPlace('http://localhost:5173', 'local', true)).toBe('browser')
    expect(linkPlace('https://vite.dev/guide', 'local', true)).toBe('panel')
    expect(linkPlace('http://localhost:5173', 'never', true)).toBe('panel')
  })
  it('sign-in pages never open in the panel', () => {
    const signIn = [
      'https://claude.ai/oauth/authorize?code=true&client_id=x&response_type=code&redirect_uri=y',
      'https://auth.openai.com/codex/device',
      'https://accounts.google.com/o/oauth2/v2/auth?x',
      'https://github.com/login/device',
      'https://login.microsoftonline.com/common',
      'https://acme.okta.com/app',
      'https://login.tailscale.com/a/123',
      'https://x.com/connect?client_id=1&redirect_uri=http://localhost',
      'https://example.com/sign-in',
      'http://localhost:1455/auth/callback?code=abc&state=def'
    ]
    for (const s of signIn) for (const mode of ['local', 'all', 'never'] as const) for (const other of [false, true]) expect(linkPlace(s, mode, other), s).toBe('browser')
  })
  it('a dev app’s own sign-in page, and docs about signing in, are just pages', () => {
    for (const s of ['http://localhost:3000/login', 'http://192.168.1.5:3000/auth/register']) expect(isSignIn(u(s)), s).toBe(false)
    for (const s of ['https://react.dev/learn', 'https://example.com/authors', 'https://example.com/devices/x']) expect(isSignIn(u(s)), s).toBe(false)
  })
  it('Switchboard’s own pages, pairing links and other schemes go to your browser', () => {
    for (const s of ['http://127.0.0.1:47317/', 'https://pc.ts.net:7317/#pair=secret', 'http://localhost:5173/#pair=secret', 'javascript:alert(1)', 'file:///c:/x'])
      for (const other of [false, true]) expect(linkPlace(s, 'all', other), s).toBe('browser')
    expect(linkPlace('https://mac.ts.net:9443/', 'all', false, ['https://mac.ts.net:9443'])).toBe('browser')
  })
})

describe('the address bar', () => {
  it('reads ports, dev servers and sites', () => {
    expect(typedUrl('5173')).toBe('http://localhost:5173/')
    expect(typedUrl(':3000')).toBe('http://localhost:3000/')
    expect(typedUrl('5902/two?a=1')).toBe('http://localhost:5902/two?a=1')
    expect(typedUrl('99999')).toBeNull()
    expect(typedUrl('localhost:3000/a?b=1')).toBe('http://localhost:3000/a?b=1')
    expect(typedUrl('192.168.1.4:8080')).toBe('http://192.168.1.4:8080/')
    expect(typedUrl('vite.dev/guide')).toBe('https://vite.dev/guide')
    expect(typedUrl('http://vite.dev')).toBe('http://vite.dev/')
    expect(typedUrl('mypc:3000')).toBe('http://mypc:3000/')
  })
  it('refuses everything else', () => {
    for (const t of ['', '  ', 'how do I', 'hello', 'javascript:alert(1)', 'JavaScript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'about:blank', 'vscode://x', 'chrome://gpu', 'view-source:http://a.b']) expect(typedUrl(t), t).toBeNull()
  })
})

describe('localhost on another computer', () => {
  const ports = [{ port: 5173, url: 'https://pc.ts.net:5173' }, { port: 4000, url: 'port 4000' }]
  it('is itself here', () => {
    expect(reachable('http://localhost:5173/x?y#z', { local: true, ports })).toEqual({ url: 'http://localhost:5173/x?y#z' })
    expect(reachable('http://0.0.0.0:8000/a', { local: true, ports })).toEqual({ url: 'http://localhost:8000/a' })
    expect(reachable('http://[::]:8000/', { local: true, ports })).toEqual({ url: 'http://localhost:8000/' })
  })
  it('is the shared address there, or needs sharing', () => {
    expect(reachable('http://localhost:5173/x?y#z', { local: false, ports })).toEqual({ url: 'https://pc.ts.net:5173/x?y#z' })
    expect(reachable('http://127.0.0.1:3000/x', { local: false, ports })).toEqual({ share: 3000 })
    expect(reachable('http://localhost:4000/', { local: false, ports })).toEqual({ share: 4000 })
    expect(reachable('http://localhost/', { local: false, ports })).toEqual({ share: 80 })
    expect(reachable('https://example.com/', { local: false, ports })).toEqual({ url: 'https://example.com/' })
  })
})

describe('keys', () => {
  const press = (code: string, mods = '', key = ''): Parameters<typeof shortcutFor>[0] => ({ code, key, ctrlKey: mods.includes('c'), metaKey: mods.includes('m'), altKey: mods.includes('a'), shiftKey: mods.includes('s') })
  it('opens the panel with Ctrl+Shift+U (⌘⇧U), which nothing else uses', () => {
    expect(shortcutFor(press('KeyU', 'cs'), false)).toEqual({ a: 'browser' })
    expect(shortcutFor(press('KeyU', 'ms'), true)).toEqual({ a: 'browser' })
    expect(shortcutFor(press('KeyU', 'c'), false)).toBeNull()
  })
  it('the panel’s keys never take one of Switchboard’s', () => {
    for (const mac of [false, true])
      for (const code of ['KeyL', 'KeyR', 'BracketLeft', 'BracketRight', 'ArrowLeft', 'ArrowRight', 'F5', 'F6'])
        for (const mods of ['', 'c', 'm', 'a', 's', 'cs', 'ms', 'ca', 'cas']) {
          const e = press(code, mods)
          if (panelKey(e, mac)) expect(shortcutFor(e, mac), `${mods}+${code}`).toBeNull()
        }
    expect(panelKey(press('KeyL', 'c'), false)).toBe('address')
    expect(panelKey(press('F6'), false)).toBe('leave')
    expect(panelKey(press('Escape'), false)).toBeNull()
    expect(panelKey(press('Tab'), false)).toBeNull()
  })
})

it('says why a page didn’t load, and never offers to ignore a bad certificate', () => {
  expect(whyFailed('ERR_CONNECTION_REFUSED', 'http://localhost:5173/').title).toBe('Nothing answers at localhost:5173')
  const cert = whyFailed('ERR_CERT_AUTHORITY_INVALID', 'https://localhost:8443/')
  expect(cert.title).toBe('The connection isn’t safe')
  expect(whyFailed('BLOCKED', 'http://127.0.0.1:47317/').retry).toBe(false)
  expect(whyFailed('ERR_SOMETHING_NEW', 'https://a.b/').text).toContain('ERR_SOMETHING_NEW')
  expect(shortUrl('https://www.example.com/')).toBe('example.com')
})
