export const PROTOCOL: number
export function macFor(token: string, nonce: string): Promise<string>
export function originOf(url: string): string | null
export function blockedReason(url: string): string | null
export function keyEvent(name: unknown): { key: string; code: string; keyCode: number; text?: string } | null
export function modifierBits(mods: unknown): number
export function groupColor(hex: unknown): string
export function modName(m: unknown): 'ctrl' | 'alt' | 'shift' | 'meta' | null
export function splitKey(name: unknown, mods?: unknown): { key: string; mods: string[]; bad?: string }
export function newerVersion(a: unknown, b: unknown): boolean
