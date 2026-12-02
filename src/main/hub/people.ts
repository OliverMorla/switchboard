import crypto from 'node:crypto'
import type { PersonInfo } from '../../shared/protocol'

export interface PersonRecord {
  id: string
  name: string
  color: string
  admin: boolean
  createdAt: number
  shareHistory?: boolean
  pin?: { salt: string; hash: string }
}

export const personInfo = (p: PersonRecord): PersonInfo => ({
  id: p.id,
  name: p.name,
  color: p.color,
  hasPin: !!p.pin,
  admin: p.admin,
  shareHistory: !!p.shareHistory
})

export const PIN_RE = /^\d{4,8}$/

export function hashPin(pin: string, salt = crypto.randomBytes(16).toString('base64url')): { salt: string; hash: string } {
  return { salt, hash: crypto.scryptSync(pin, salt, 32).toString('base64url') }
}

export function checkPin(pin: string, stored: { salt: string; hash: string }): boolean {
  const a = crypto.scryptSync(pin, stored.salt, 32)
  const b = Buffer.from(stored.hash, 'base64url')
  return a.length === b.length && crypto.timingSafeEqual(a, b)
}

/** Five wrong PINs lock a profile for 30 s, doubling each time after that. */
export class Attempts {
  private fails = new Map<string, { n: number; until: number }>()

  /** Milliseconds left before this person may try again (0 = go ahead). */
  wait(id: string, now = Date.now()): number {
    return Math.max(0, (this.fails.get(id)?.until ?? 0) - now)
  }

  fail(id: string, now = Date.now()): void {
    const f = this.fails.get(id) ?? { n: 0, until: 0 }
    f.n++
    if (f.n >= 5) f.until = now + 30_000 * 2 ** Math.min(6, f.n - 5)
    this.fails.set(id, f)
  }

  ok(id: string): void {
    this.fails.delete(id)
  }
}
