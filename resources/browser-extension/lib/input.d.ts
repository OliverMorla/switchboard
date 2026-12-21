export const NOTCH: number
export const TYPE_KEYS: number
export class Interrupted extends Error {
  constructor(done?: number)
  /** Characters typed before it stopped. */
  done: number
}
export function charKey(ch: string): { key: string; code: string; keyCode: number; text: string; shift: boolean } | null
export interface BrowserInput {
  click(tabId: number, x: number, y: number, button?: 'left' | 'right' | 'middle', count?: number): Promise<void>
  press(tabId: number, name: string, mods?: string[], begun?: boolean): Promise<void>
  type(tabId: number, text: string): Promise<void>
  wheel(tabId: number, x: number, y: number, pixels: number): Promise<void>
}
export function createInput(o: {
  cdp: (tabId: number, method: string, params: Record<string, unknown>) => Promise<unknown>
  sleep: (ms: number) => Promise<unknown>
  now?: () => number
  mac?: boolean
}): BrowserInput
export function macCommands(key: string, modifiers: number): string[] | undefined
