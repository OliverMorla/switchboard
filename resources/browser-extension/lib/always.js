// The "always ask" list: pages an agent asks about even when all sites are allowed. Pure, and one copy
// for both sides: Switchboard's hub decides with it, the extension checks each action with it.
//
// A rule is one of:
//   paypal.com            that site and everything under it (www.paypal.com), never notpaypal.com
//   github.com/settings   pages there whose address starts with /settings
//   */login               any site, where /login is one of the steps in the address
//   bank                  every address ending in .bank

const MAX_RULE = 200

const decode = (s) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}
/** `/Users/Sign_in.php?x` → ['users', 'sign_in']; the route after # counts too, for single-page apps. */
const steps = (path) =>
  decode(path)
    .toLowerCase()
    .split('/')
    .map((x) => x.split(';')[0].replace(/\.(?:html?|php|aspx?|jsp|do)$/, ''))
    .filter(Boolean)

const hostOf = (h) => h.toLowerCase().replace(/\.+$/, '')

/** What the person typed, as a rule: `https://www.PayPal.com/` → `paypal.com`. Null when it isn't one. */
export function cleanRule(input) {
  if (typeof input !== 'string') return null
  const s = input
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
  if (!s || s.length > MAX_RULE || /\s/.test(s)) return null
  const cut = s.search(/[/?#]/)
  const path = cut < 0 ? [] : steps(s.slice(cut).split(/[?#]/)[0])
  const head = cut < 0 ? s : s.slice(0, cut)
  const tail = path.length ? `/${path.join('/')}` : ''
  if (head === '*') return tail ? `*${tail}` : null
  let host
  try {
    const u = new URL(`https://${head.replace(/^\*\./, '')}`)
    if (u.username || u.password) return null
    host = hostOf(u.hostname).replace(/^www\.(?=.+\.)/, '')
  } catch {
    return null
  }
  return /^(?:[a-z0-9-]+\.)*[a-z0-9-]+$/.test(host) ? host + tail : null
}

const under = (host, site) => host === site || host.endsWith(`.${site}`)

const inside = (path, part) => path.some((_, i) => part.every((p, j) => path[i + j] === p))

/** Digits that stand in for letters: paypa1, g00gle. */
const plain = (s) => s.replace(/0/g, 'o').replace(/1/g, 'l').replace(/3/g, 'e').replace(/5/g, 's')

/** The name in `paypal.com` or `barclays.co.uk`; '' for a rule with a longer host, or a name too short to go by. */
function brand(site) {
  const l = site.split('.')
  const two = l.length === 2 || (l.length === 3 && l[1].length <= 3 && l[2].length === 2)
  return two && l[0].length >= 5 ? l[0] : ''
}

/** An address made to pass for a listed site: paypal.com.example.net, secure-paypal.net, paypa1.com. */
function imitates(host, site) {
  if (!site.includes('.')) return false
  if (`.${host}`.includes(`.${site}.`)) return true
  const name = brand(site)
  return !!name && host.split(/[.-]/).some((p) => plain(p) === plain(name))
}

/**
 * The rule that makes this page ask, or null. `why`: `listed`; `like` (it imitates a listed site); or
 * `letters` (its address has letters that can pass for others, as in pаypal with a Cyrillic а).
 * `path`: the rule covers some of the site's pages, so a yes to it doesn't cover the rest.
 */
export function alwaysAsk(url, rules) {
  let u
  try {
    u = new URL(url)
  } catch {
    return null
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  const host = hostOf(u.hostname)
  const path = steps(u.pathname)
  if (/^#!?\//.test(u.hash)) path.push(...steps(u.hash.replace(/^#!?/, '').split('?')[0]))
  let part = null
  let like = null
  for (const rule of rules) {
    const cut = rule.indexOf('/')
    const site = cut < 0 ? rule : rule.slice(0, cut)
    const want = cut < 0 ? [] : rule.slice(cut + 1).split('/')
    if (site === '*') {
      if (inside(path, want)) part ??= rule
    } else if (under(host, site)) {
      if (!want.length) return { rule, why: 'listed', path: false }
      if (want.every((p, i) => path[i] === p)) part ??= rule
    } else if (!want.length && imitates(host, site)) like ??= rule
  }
  if (like) return { rule: like, why: 'like', path: false }
  if (host.split('.').some((l) => l.startsWith('xn--'))) return { rule: host, why: 'letters', path: false }
  return part ? { rule: part, why: 'listed', path: true } : null
}

/**
 * What one call from the hub may touch. `allow`: the sites it may use. `guard`, when all sites are
 * allowed: the rules, the sites the person said yes to themselves, and the listed pages they said yes to.
 * `refuses(url)` is null when the page is fine, else the site to ask about and the rule behind it.
 */
export function makeGate(allow, guard) {
  const sites = new Set(Array.isArray(allow) ? allow : [])
  const rules = Array.isArray(guard?.rules) ? guard.rules.filter((r) => typeof r === 'string') : []
  const mine = new Set(Array.isArray(guard?.sites) ? guard.sites : [])
  const pages = new Set(Array.isArray(guard?.pages) ? guard.pages : [])
  return {
    refuses(url) {
      let origin
      try {
        origin = new URL(url).origin
      } catch {
        return { origin: url }
      }
      if (!sites.has(origin)) return { origin }
      if (!guard || mine.has(origin)) return null
      const hit = alwaysAsk(url, rules)
      return hit && !pages.has(pageKey(origin, hit.rule)) ? { origin, rule: hit.rule } : null
    }
  }
}

/** One yes to a listed page: this site, this rule. */
export const pageKey = (origin, rule) => `${origin} ${rule}`
