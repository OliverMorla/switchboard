/**
 * The browser panel's rules: what it may load, and whether a link opens in it or in your own browser.
 * Pure text work, used by the main process (which enforces it) and by the window (which routes links).
 */
import type { Shortcut } from './shortcuts'

/** Which links open in the panel: local dev servers only, every link, or none. */
export type LinkMode = 'local' | 'all' | 'never'
export type Place = 'panel' | 'browser'

/** What the panel's page is doing, as the main process sees it. */
export interface PageState {
  url: string
  title: string
  loading: boolean
  back: boolean
  forward: boolean
  /** Something has been shown: until then the panel draws its own loading screen. */
  shown: boolean
  /** The page has the keyboard. */
  focused: boolean
  error?: { code: string; url: string }
}

export type PanelKey = 'address' | 'reload' | 'back' | 'forward' | 'leave'

/** What the main process tells the window about its panel. */
export type PanelEvent =
  | { t: 'state'; state: PageState | null }
  /** The page opened a new window or tab. */
  | { t: 'link'; url: string }
  /** The page went to a sign-in page; `opened` in your browser, unless it did so without a click. */
  | { t: 'signin'; url: string; opened: boolean }
  | { t: 'download'; url: string; name: string }
  /** Keys pressed while the page has the keyboard. */
  | { t: 'shortcut'; s: Shortcut }
  | { t: 'key'; k: PanelKey }

/** The hub's own port, and the one it's published at on the tailnet (the defaults). */
export const HUB_PORTS = [47317, 7317]

/** A web address, or null for anything else (file:, javascript:, data:, custom schemes, nonsense). */
export function webUrl(raw: string): URL | null {
  try {
    const u = new URL(raw)
    return (u.protocol === 'http:' || u.protocol === 'https:') && u.hostname ? u : null
  } catch {
    return null
  }
}

const bare = (hostname: string): string => hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
const portOf = (u: URL): number => Number(u.port) || (/^(https|wss):$/.test(u.protocol) ? 443 : 80)

/** "localhost" in any of its spellings: the computer the dev server runs on. */
export function isLoopback(hostname: string): boolean {
  const h = bare(hostname)
  return h === 'localhost' || h.endsWith('.localhost') || /^127(\.\d{1,3}){3}$/.test(h) || h === '0.0.0.0' || h === '::1' || h === '::' || /^::ffff:7f/.test(h)
}

/** This computer, or an address only your own networks reach (home network, tailnet). */
export function isPrivateHost(hostname: string): boolean {
  const h = bare(hostname)
  if (isLoopback(h)) return true
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(h)
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 100 && b >= 64 && b <= 127)
  }
  if (h.includes(':')) return /^f[cd]|^fe[89ab]/.test(h)
  return !h.includes('.') || /\.(local|lan|internal|test|home\.arpa|ts\.net)$/.test(h)
}

const SIGNIN_HOST = /^(accounts?|login|auth|signin|sso|id|idp|oauth|appleid)\.|\.(auth0|okta|onelogin)\.com$|\.accounts\.dev$/
const SIGNIN_PATH = /\/(oauth2?|authori[sz]e|log-?in|sign-?in|sign_in|device|activate|auth|sso|saml2?)(\/|\.|$)/i
/** An OAuth request or answer, wherever it goes. */
const oauthQuery = (q: URLSearchParams): boolean => (q.has('client_id') && (q.has('redirect_uri') || q.has('response_type'))) || q.has('user_code') || (q.has('code') && q.has('state'))

/** A page you sign in to, out on the web. A dev app's own /login is just a page of it. */
export function isSignIn(u: URL): boolean {
  if (isPrivateHost(u.hostname)) return false
  return SIGNIN_HOST.test(bare(u.hostname)) || SIGNIN_PATH.test(u.pathname) || oauthQuery(u.searchParams)
}

/** Switchboard's own pages: the hub's ports on any address (names can point anywhere), and pairing links. */
export function isHubPage(u: URL, ports: Iterable<number> = [], origins: Iterable<string> = []): boolean {
  if (new Set([...HUB_PORTS, ...ports]).has(portOf(u))) return true
  if ([...origins].includes(u.origin)) return true
  const hash = new URLSearchParams(u.hash.slice(1))
  return hash.has('pair') || hash.has('invite')
}

/** Where a clicked link opens. `other` is the choice you get with Ctrl (⌘) held. */
export function linkPlace(url: string, mode: LinkMode, other = false, hubOrigins: Iterable<string> = []): Place {
  const u = webUrl(url)
  // Sign-in pages (and a CLI's own sign-in page on this computer) need the browser you're signed in to.
  if (!u || isHubPage(u, [], hubOrigins) || isSignIn(u) || oauthQuery(u.searchParams)) return 'browser'
  const usual: Place = mode === 'all' || (mode === 'local' && isPrivateHost(u.hostname)) ? 'panel' : 'browser'
  return other ? (usual === 'panel' ? 'browser' : 'panel') : usual
}

/** What was typed in the address bar, as a URL; null when it isn't an address. */
export function typedUrl(text: string): string | null {
  const t = text.trim()
  if (!t || /\s/.test(t)) return null
  // A port, with or without a path: "5173", ":3000/admin".
  if (/^:?\d{2,5}([/?#]|$)/.test(t)) return webUrl(`http://localhost:${t.replace(/^:/, '')}`)?.href ?? null
  // "localhost:3000" looks like a scheme to URL(), so only a real "xyz://" counts as one.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return webUrl(t)?.href ?? null
  if (/^(javascript|data|file|blob|about|mailto|vbscript|view-source|chrome|devtools):/i.test(t)) return null
  const u = webUrl(`http://${t}`)
  if (!u || (!u.hostname.includes('.') && !u.hostname.includes(':') && !u.port && !isLoopback(u.hostname))) return null
  if (!isPrivateHost(u.hostname) && !u.port) u.protocol = 'https:'
  return u.href
}

/**
 * The address that reaches a dev server from here. "localhost" in a line's output is the hub's
 * computer: on this one it stays as it is, on another one it's that port's shared address, or
 * `share` when the port isn't shared yet.
 */
export function reachable(url: string, hub: { local: boolean; ports: { port: number; url: string }[] }): { url: string } | { share: number } {
  const u = webUrl(url)
  if (!u || !isLoopback(u.hostname)) return { url }
  if (hub.local) {
    // 0.0.0.0 and :: mean "every address" to a server; a browser needs one it can open.
    if (['0.0.0.0', '::'].includes(bare(u.hostname))) u.hostname = 'localhost'
    return { url: u.href }
  }
  const port = portOf(u)
  const shared = webUrl(hub.ports.find((p) => p.port === port)?.url ?? '')
  return shared ? { url: new URL(u.pathname + u.search + u.hash, shared).href } : { share: port }
}

/** "localhost:5173/admin": an address without the parts everyone knows. */
export const shortUrl = (url: string): string => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')

/** Why a page didn't load, and what to do about it, from Chromium's error name. */
export function whyFailed(code: string, url: string): { title: string; text: string; retry: boolean } {
  const u = webUrl(url)
  const host = u?.host ?? url
  const local = !!u && isPrivateHost(u.hostname)
  if (code === 'BLOCKED') return { title: 'Not in the panel', text: 'Switchboard’s own pages and pairing links don’t open here.', retry: false }
  if (code === 'CRASHED') return { title: 'This page stopped working', text: `${host} crashed or ran out of memory.`, retry: true }
  if (/CERT|SSL/.test(code))
    return { title: 'The connection isn’t safe', text: `${host} has a certificate this computer doesn’t trust, so the page wasn’t loaded.${local ? ' For a dev server, its http address may work.' : ''}`, retry: true }
  if (/CONNECTION_REFUSED|EMPTY_RESPONSE|CONNECTION_RESET|CONNECTION_CLOSED/.test(code))
    return { title: `Nothing answers at ${host}`, text: local ? 'The dev server may have stopped, or it’s still starting.' : 'The site isn’t responding right now.', retry: true }
  if (/NAME_NOT_RESOLVED|ADDRESS_INVALID|ADDRESS_UNREACHABLE/.test(code)) return { title: `Can’t find ${host}`, text: local ? 'Check the address, and that this computer is on the same network or tailnet.' : 'Check the address for a typo.', retry: true }
  if (/TIMED_OUT/.test(code)) return { title: `${host} took too long`, text: 'It may be busy, or not reachable from this computer.', retry: true }
  if (/INTERNET_DISCONNECTED|NETWORK_CHANGED/.test(code)) return { title: 'You’re offline', text: 'Check this computer’s connection.', retry: true }
  return { title: `${host} didn’t load`, text: `The browser said ${code}.`, retry: true }
}

/** The panel's own keys, the same ones browsers use. */
export function panelKey(e: { code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }, mac: boolean): PanelKey | null {
  if (e.shiftKey) return null
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey
  if (mod && !e.altKey) {
    if (e.code === 'KeyL') return 'address'
    if (e.code === 'KeyR') return 'reload'
    if (mac && e.code === 'BracketLeft') return 'back'
    if (mac && e.code === 'BracketRight') return 'forward'
  }
  if (e.ctrlKey || e.metaKey) return null
  if (e.altKey) return mac ? null : e.code === 'ArrowLeft' ? 'back' : e.code === 'ArrowRight' ? 'forward' : null
  return e.code === 'F5' ? 'reload' : e.code === 'F6' ? 'leave' : null
}
