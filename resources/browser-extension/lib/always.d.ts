export interface AlwaysHit {
  rule: string
  why: 'listed' | 'like' | 'letters'
  path: boolean
}
export interface Guard {
  rules: string[]
  sites: string[]
  pages: string[]
}
export function cleanRule(input: unknown): string | null
export function alwaysAsk(url: string, rules: readonly string[]): AlwaysHit | null
export function makeGate(allow: unknown, guard?: Guard | null): { refuses(url: string): { origin: string; rule?: string } | null }
export function pageKey(origin: string, rule: string): string
