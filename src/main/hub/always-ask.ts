import { cleanRule, type AlwaysHit } from '../../../resources/browser-extension/lib/always.js'

/**
 * The pages an agent asks about even where all sites are allowed, before the person edits the list.
 * Kept short on purpose: places where one wrong click moves money, opens other accounts or changes who
 * gets in. Well-known services only; a person adds their own bank. Google's sign-in and password pages,
 * the extension stores and the browser's own pages aren't here: those are refused outright
 * (blockedReason). How rules match: resources/browser-extension/lib/always.js.
 */
export const ALWAYS_ASK_DEFAULT: readonly string[] = [
  // Signing in, and giving an app access to an account, on any site
  '*/login',
  '*/signin',
  '*/sign-in',
  '*/sign_in',
  '*/oauth',
  '*/oauth2',
  'login.microsoftonline.com',
  'login.live.com',
  'account.apple.com',
  'appleid.apple.com',
  // Account and security settings
  '*/password',
  '*/settings/security',
  '*/account/security',
  'account.microsoft.com',
  'github.com/settings',
  // Paying
  '*/checkout',
  '*/billing',
  // Password managers
  '1password.com',
  'bitwarden.com',
  'dashlane.com',
  'lastpass.com',
  'pass.proton.me',
  // Money: payments, banks, exchanges
  'paypal.com',
  'venmo.com',
  'wise.com',
  'revolut.com',
  'pay.google.com',
  'dashboard.stripe.com',
  'bank',
  'bankofamerica.com',
  'chase.com',
  'hsbc.com',
  'wellsfargo.com',
  'binance.com',
  'coinbase.com',
  'kraken.com'
]

/** The person's changes to the list. Kept as changes, so a later version's additions still reach them. */
export interface AlwaysAskEdits {
  added: string[]
  removed: string[]
}

const MAX_RULES = 300

export function cleanEdits(v: unknown): AlwaysAskEdits {
  const o = v as Partial<Record<keyof AlwaysAskEdits, unknown>> | undefined
  const list = (x: unknown): string[] => [...new Set((Array.isArray(x) ? x : []).map(cleanRule).filter((r): r is string => !!r))].slice(0, MAX_RULES)
  return { added: list(o?.added), removed: list(o?.removed) }
}

export const alwaysAskList = (e: AlwaysAskEdits): string[] => [...ALWAYS_ASK_DEFAULT.filter((r) => !e.removed.includes(r)), ...e.added.filter((r) => !ALWAYS_ASK_DEFAULT.includes(r))]

/** A whole list as typed, turned into changes; `bad` are the lines that aren't a site or a page. */
export function editsFrom(lines: readonly unknown[]): { edits: AlwaysAskEdits; bad: string[] } {
  const bad: string[] = []
  const want = new Set<string>()
  if (lines.length > MAX_RULES) bad.push(`more than ${MAX_RULES} lines`)
  for (const l of lines.slice(0, MAX_RULES)) {
    if (!String(l ?? '').trim()) continue
    const r = cleanRule(l)
    if (r) want.add(r)
    else bad.push(String(l).trim().slice(0, 80))
  }
  return { edits: { added: [...want].filter((r) => !ALWAYS_ASK_DEFAULT.includes(r)), removed: ALWAYS_ASK_DEFAULT.filter((r) => !want.has(r)) }, bad }
}

/** Why this page asks, for the prompt. */
export function askReason(hit: AlwaysHit): string {
  if (hit.why === 'like') return `Its address looks like ${hit.rule}, but it isn’t that site.`
  if (hit.why === 'letters') return 'Its address has letters that can pass for other ones.'
  return `${hit.rule} is on your always-ask list.`
}
