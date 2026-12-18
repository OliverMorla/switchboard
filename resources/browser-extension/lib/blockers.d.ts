import type { Blocker } from './mode.js'
export function frameHosts(): string[]
export function findBlockers(
  api: {
    runtime: { id: string }
    scripting: { executeScript(o: { target: { tabId: number; allFrames: boolean }; func: () => string[] }): Promise<{ result?: unknown }[]> }
    management: { get(id: string): Promise<{ name: string }> }
  },
  tabId: number
): Promise<Blocker[]>
