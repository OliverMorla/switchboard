export type BrowserMode = 'auto' | 'direct' | 'compatible'
export interface Blocker {
  id: string
  name?: string
}
export const MODES: readonly BrowserMode[]
export const DEFAULT_MODE: BrowserMode
export function modeOf(v: unknown): BrowserMode
export function nameList(blockers: Blocker[]): string
export function howToFix(blockers: Blocker[]): string
export function directBlocked(blockers: Blocker[]): string
export function scriptNote(mode: BrowserMode, blockers: Blocker[]): string
export function shotRefused(mode: BrowserMode, blockers: Blocker[]): string
export function debuggerBlocked(message: unknown): boolean
