// The always-ask list: what a rule covers, what it doesn't, addresses that imitate a listed site, and
// the default list itself. The same code runs in the hub and in the extension.
import { describe, expect, it } from 'vitest'
import { alwaysAsk, cleanRule, makeGate, pageKey } from '../resources/browser-extension/lib/always.js'
import { ALWAYS_ASK_DEFAULT, alwaysAskList, cleanEdits, editsFrom } from '../src/main/hub/always-ask'

const hit = (url: string, ...rules: string[]) => alwaysAsk(url, rules)

describe('what a rule covers', () => {
  it('a site: itself and everything under it, on any port, with any case or a final dot', () => {
    for (const u of ['https://paypal.com/', 'https://www.paypal.com/x', 'https://a.b.paypal.com/', 'http://PayPal.com:8443/', 'https://paypal.com./']) expect(hit(u, 'paypal.com'), u).toEqual({ rule: 'paypal.com', why: 'listed', path: false })
    for (const u of ['https://notpaypal.com/', 'https://mypaypal.example/', 'https://shop.example/paypal.com', 'https://shop.example/?to=https://paypal.com/']) expect(hit(u, 'paypal.com'), u).toBeNull()
  })
  it('pages of a site: from the start of the address, whole steps only', () => {
    for (const u of ['https://github.com/settings', 'https://github.com/Settings/keys', 'https://github.com/%73ettings/', 'https://github.com//settings']) expect(hit(u, 'github.com/settings'), u).toEqual({ rule: 'github.com/settings', why: 'listed', path: true })
    for (const u of ['https://github.com/', 'https://github.com/settings-app', 'https://github.com/acme/settings', 'https://other.example/settings']) expect(hit(u, 'github.com/settings'), u).toBeNull()
  })
  it('a page on any site: that step anywhere, also as a file or a single-page app’s route', () => {
    for (const u of ['https://shop.example/login', 'https://shop.example/en/Login/', 'https://shop.example/login.php?next=/', 'https://shop.example/login;jsessionid=1', 'https://shop.example/#/login?x=1', 'https://shop.example/app#!/login']) expect(hit(u, '*/login'), u).toMatchObject({ rule: '*/login', path: true })
    for (const u of ['https://shop.example/blog/login-tips', 'https://shop.example/?page=login', 'https://login.example/', 'https://shop.example/x#login']) expect(hit(u, '*/login'), u).toBeNull()
    expect(hit('https://shop.example/me/settings/security', '*/settings/security')).not.toBeNull()
    expect(hit('https://shop.example/settings/x/security', '*/settings/security')).toBeNull()
  })
  it('an ending: every address under it, not names that only contain it', () => {
    expect(hit('https://ada.bank/', 'bank')).not.toBeNull()
    expect(hit('https://bank.example/', 'bank')).toBeNull()
    expect(hit('https://foodbank/', 'bank')).toBeNull()
  })
  it('only web pages, and nothing with no rules', () => {
    expect(hit('about:blank', '*/login')).toBeNull()
    expect(hit('not an address', 'paypal.com')).toBeNull()
    expect(hit('https://paypal.com/')).toBeNull()
  })
})

describe('addresses that imitate a listed site', () => {
  it('ask, and say which site they look like', () => {
    for (const u of ['https://paypal.com.evil.example/', 'https://paypal-login.example/', 'https://secure.paypal.example/', 'https://paypa1.com/', 'https://www.paypal.co/']) expect(hit(u, 'paypal.com'), u).toEqual({ rule: 'paypal.com', why: 'like', path: false })
    // Letters from other alphabets, written as the browser sends them.
    expect(hit('https://pаypal.com/', 'paypal.com')).toMatchObject({ why: 'letters' })
  })
  it('a real listed site wins over looking like another', () => {
    expect(hit('https://paypal.com/', 'paypal.example', 'paypal.com')).toMatchObject({ rule: 'paypal.com', why: 'listed' })
  })
  it('short names and page rules don’t make ordinary words ask', () => {
    expect(hit('https://wise.example/', 'wise.com')).toBeNull()
    expect(hit('https://github.example/', 'github.com/settings')).toBeNull()
    expect(hit('https://live.example/', 'login.live.com')).toBeNull()
  })
})

describe('what the person types', () => {
  it('becomes a rule', () => {
    expect(['https://www.PayPal.com/', '*.paypal.com', ' paypal.com ', 'paypal.com:443', 'github.com/settings/?x=1', '*/Login/', 'bank', 'münchen.example'].map(cleanRule)).toEqual(['paypal.com', 'paypal.com', 'paypal.com', 'paypal.com', 'github.com/settings', '*/login', 'bank', 'xn--mnchen-3ya.example'])
  })
  it('or nothing, when it isn’t a site or a page', () => {
    for (const x of ['', '*', '*/', '/login', 'two words', 'a@b.example', 'x'.repeat(300), '[::1]', null, 5.5e21]) expect(cleanRule(x), String(x).slice(0, 20)).toBeNull()
  })
})

describe('the default list', () => {
  it('is short, clean, and has no rule twice', () => {
    expect(ALWAYS_ASK_DEFAULT.length).toBeLessThanOrEqual(40)
    expect(ALWAYS_ASK_DEFAULT.map(cleanRule)).toEqual([...ALWAYS_ASK_DEFAULT])
    expect(new Set(ALWAYS_ASK_DEFAULT).size).toBe(ALWAYS_ASK_DEFAULT.length)
  })
  it('asks for sign-in, passwords, payments, banks and account security, and not for ordinary pages', () => {
    for (const u of ['https://shop.example/users/sign_in', 'https://github.com/login/oauth/authorize', 'https://login.microsoftonline.com/x', 'https://vault.bitwarden.com/', 'https://shop.example/checkout', 'https://www.chase.com/', 'https://first.bank/', 'https://site.example/settings/security', 'https://github.com/settings/tokens', 'https://dashboard.stripe.com/']) expect(alwaysAsk(u, ALWAYS_ASK_DEFAULT), u).not.toBeNull()
    for (const u of ['https://www.google.com/search?q=login', 'https://github.com/acme/app/security', 'https://docs.stripe.com/checkout-sessions', 'https://news.example/business/banks', 'http://localhost:3000/', 'https://web.telegram.org/k/']) expect(alwaysAsk(u, ALWAYS_ASK_DEFAULT), u).toBeNull()
  })
  it('keeps the person’s changes as changes, so later additions still reach them', () => {
    const { edits, bad } = editsFrom([...ALWAYS_ASK_DEFAULT.filter((r) => r !== 'wise.com'), '', 'mybank.example', 'MyBank.example/'])
    expect({ edits, bad }).toEqual({ edits: { added: ['mybank.example'], removed: ['wise.com'] }, bad: [] })
    expect(alwaysAskList(edits)).toHaveLength(ALWAYS_ASK_DEFAULT.length)
    expect(editsFrom(Array(301).fill('a.example')).bad).toHaveLength(1)
    expect(cleanEdits({ added: ['ok.example', 7, 'no no'], removed: 'x' })).toEqual({ added: ['ok.example'], removed: [] })
  })
})

describe('the gate on each action', () => {
  const guard = { rules: ['paypal.com', '*/login'], sites: ['https://mine.example'], pages: [pageKey('https://shop.example', '*/login')] }
  const gate = makeGate(['https://mine.example', 'https://shop.example', 'https://news.example', 'https://paypal.com'], guard)
  it('refuses sites not given, listed sites, and listed pages not said yes to', () => {
    expect(gate.refuses('https://other.example/')).toEqual({ origin: 'https://other.example' })
    expect(gate.refuses('https://paypal.com/')).toEqual({ origin: 'https://paypal.com', rule: 'paypal.com' })
    expect(gate.refuses('https://news.example/login')).toEqual({ origin: 'https://news.example', rule: '*/login' })
    expect(gate.refuses('https://news.example/')).toBeNull()
  })
  it('lets through what the person said yes to: a page for its rule, a site for all of it', () => {
    expect(gate.refuses('https://shop.example/login')).toBeNull()
    expect(gate.refuses('https://mine.example/login')).toBeNull()
  })
  it('without a guard is the plain list of sites, and with junk lets nothing in', () => {
    expect(makeGate(['https://shop.example']).refuses('https://shop.example/login')).toBeNull()
    expect(makeGate(undefined).refuses('https://shop.example/')).toEqual({ origin: 'https://shop.example' })
  })
})
