// Who may do what (access.ts), without a hub: these run in CI, which has no terminals.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { mayDriveScreen, openedBy, PIN_SESSION_ONLY, refusal, removedWith, sameSignIn, ScreenAskers, USER_ONLY } from '../src/main/hub/access'
import { Push } from '../src/main/hub/push'

const root = path.join(__dirname, '..')
const PASSKEY = { cli: false, passkey: 'k1' }
const PIN = { cli: false }
const SB = { cli: true }

describe('what a passkey session and `sb` may do', () => {
  it('keeps USER_ONLY a superset of PIN_SESSION_ONLY, so a line’s key is no way around it', () => {
    const missing = [...PIN_SESSION_ONLY].filter((t) => !USER_ONLY.has(t))
    expect(missing).toEqual([])
    // The five the review found an agent could still do with a line's key.
    for (const t of ['removePerson', 'telegramLink', 'telegramUnlink', 'pairRemote', 'pairInviteTelegram'] as const) expect(refusal(SB, t)).toMatch(/Only the user/)
  })

  it('keeps `sb` off notifications: its subscription would carry no passkey mark and outlive a Remove', () => {
    for (const t of ['pushSubscribe', 'pushRemove', 'pushTest'] as const) expect(refusal(SB, t)).toMatch(/Only the user/)
    // The phone itself still turns them on.
    expect(refusal(PASSKEY, 'pushSubscribe')).toBeNull()
  })

  it('refuses a passkey session the computer’s settings and what lines run, and lets it work', () => {
    for (const t of ['setAutoContinue', 'remoteAdd', 'setPerf', 'setMemory', 'restartComputer', 'setOptions', 'setPairPin', 'saveProfiles', 'resetPairing'] as const) expect(refusal(PASSKEY, t)).toMatch(/Sign in with your PIN/)
    for (const t of ['approve', 'pushSubscribe', 'create', 'input', 'savePerson', 'stopAll', 'screen', 'wake', 'unlockMachine', 'setPin', 'passkeyRemove', 'passkeyStart'] as const) expect(refusal(PASSKEY, t)).toBeNull()
    // A Mac's password is typed by a person, never by an agent.
    expect(refusal(SB, 'unlockMachine')).not.toBeNull()
    // A PIN session may do all of it.
    for (const t of PIN_SESSION_ONLY) expect(refusal(PIN, t)).toBeNull()
  })

  it('still lets `sb` send everything it sends', () => {
    const sb = fs.readFileSync(path.join(root, 'resources/cli/sb.mjs'), 'utf8')
    const sent = [...new Set([...sb.matchAll(/\bt: '(\w+)'/g)].map((m) => m[1]!))]
    expect(sent.length).toBeGreaterThan(10)
    expect(sent.filter((t) => refusal(SB, t as never))).toEqual([])
  })

  it('has a reason in design.md 8.2 for every message the hub handles', () => {
    const hub = fs.readFileSync(path.join(root, 'src/main/hub/hub.ts'), 'utf8')
    const from = hub.indexOf('  private async handle(c: Client, m: ClientMsg)')
    const body = hub.slice(from, hub.indexOf('\n  private ', from + 10))
    const cases = [...new Set([...body.matchAll(/^\s+case '(\w+)'/gm)].map((m) => m[1]!))]
    expect(cases.length).toBeGreaterThan(100)
    const design = fs.readFileSync(path.join(root, 'docs/design.md'), 'utf8')
    const table = design.slice(design.indexOf('#### What a Face ID session may do'), design.indexOf('**Decided and left as they are**'))
    expect(cases.filter((t) => !table.includes(`\`${t}\``))).toEqual([])
    // And the table agrees with the rule: what it says is refused is.
    for (const t of PIN_SESSION_ONLY) expect(table).toMatch(new RegExp(`\\| \\*\\*PIN\\*\\* \\|[^\\n]*\`${t}\``))
  })
})

describe('what removing a passkey or changing the PIN signs out', () => {
  const key = { id: 'k1', addedChain: 'chain-add' }
  it('a passkey takes what it opened and the sign-in it was added from, nothing else', () => {
    const mine = openedBy(key)
    expect(mine({ passkey: 'k1', chain: 'c9' })).toBe(true)
    expect(mine({ chain: 'chain-add' })).toBe(true)
    expect(mine({ passkey: 'k2', chain: 'c3' })).toBe(false)
    expect(mine({ chain: 'c3' })).toBe(false)
    expect(mine(undefined)).toBe(false)
    expect(openedBy({ id: 'k1' })({ chain: undefined })).toBe(false)
  })

  it('the remover stays when it typed the PIN, never when the passkey opened it', () => {
    // The phone that added it removes it, signed in with the PIN: it stays.
    expect(removedWith(key, { chain: 'chain-add' })({ chain: 'chain-add' })).toBe(false)
    // Removed from the computer: the phone it was added from goes.
    expect(removedWith(key, { chain: 'pc' })({ chain: 'chain-add' })).toBe(true)
    expect(removedWith(key, { chain: 'pc' })({ chain: 'pc' })).toBe(false)
    // A Face ID session removing its own passkey signs itself out too.
    expect(removedWith(key, { chain: 'c9', passkey: 'k1' })({ chain: 'c9', passkey: 'k1' })).toBe(true)
  })

  it('a PIN change keeps only the sign-in that made it', () => {
    const keep = sameSignIn({ chain: 'mine' })
    expect(keep({ chain: 'mine' })).toBe(true)
    expect(keep({ chain: 'other' })).toBe(false)
    expect(keep({})).toBe(false)
    expect(sameSignIn({})({})).toBe(false)
  })

  it('the push store drops the lost phone’s subscription and keeps the rest', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sb-access-'))
    try {
      const push = new Push(dir, 'mailto:test@example.com', async () => ({ status: 201 }))
      const keys = { p256dh: Buffer.alloc(65, 4).toString('base64url'), auth: Buffer.alloc(16, 1).toString('base64url') }
      push.add('ada', 'Lost iPhone', { endpoint: 'https://push.example/lost', ...keys }, { chain: 'c-lost', passkey: 'k1' })
      push.add('ada', 'iPad', { endpoint: 'https://push.example/ipad', ...keys }, { chain: 'c-ipad' })
      push.add('ada', 'Old phone', { endpoint: 'https://push.example/old', ...keys })
      push.add('sam', 'Sam’s phone', { endpoint: 'https://push.example/sam', ...keys }, { passkey: 'k1' })
      expect(push.drop('ada', openedBy(key))).toBe(1)
      expect(push.list('ada').map((s) => s.device)).toEqual(['iPad', 'Old phone'])
      // Another person's subscriptions are never touched.
      expect(push.list('sam')).toHaveLength(1)
      // A PIN change from the iPad: everything else goes, including subscriptions from before marks existed.
      const keep = sameSignIn({ chain: 'c-ipad' })
      expect(push.drop('ada', (s) => !keep(s))).toBe(1)
      expect(push.list('ada').map((s) => s.device)).toEqual(['iPad'])
      // Subscribing again takes the new sign-in's mark.
      push.add('ada', 'iPad', { endpoint: 'https://push.example/ipad', ...keys }, { chain: 'c-new', passkey: 'k9' })
      expect(push.list('ada')[0]).toMatchObject({ chain: 'c-new', passkey: 'k9' })
      // It's on disk.
      expect(JSON.parse(fs.readFileSync(path.join(dir, 'push.json'), 'utf8')).subs.map((s: { device: string }) => s.device)).toEqual(['Sam’s phone', 'iPad'])
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the screen', () => {
  it('is driven only by its viewer while it is still signed in as the admin', () => {
    const viewer = { personId: 'ada' as string | null }
    const other = { personId: 'ada' as string | null }
    expect(mayDriveScreen(viewer, viewer, 'ada')).toBe(true)
    expect(mayDriveScreen(other, viewer, 'ada')).toBe(false)
    expect(mayDriveScreen(viewer, undefined, 'ada')).toBe(false)
    viewer.personId = null
    expect(mayDriveScreen(viewer, viewer, 'ada')).toBe(false)
    viewer.personId = 'sam'
    expect(mayDriveScreen(viewer, viewer, 'ada')).toBe(false)
  })
})

describe('“Always allow” on the computer', () => {
  it('forgets the device ids a removed passkey or an old sign-in asked from, once each', () => {
    const asked = new ScreenAskers()
    asked.asked('phone-1', { chain: 'c-face', passkey: 'k1' })
    asked.asked('phone-1', { chain: 'c-pin' })
    asked.asked('ipad-1', { chain: 'c-ipad' })
    asked.asked('pc-1', { chain: 'c-pc' })
    // Removing k1 (added from c-pin), from the computer.
    expect(asked.forget(removedWith({ id: 'k1', addedChain: 'c-pin' }, { chain: 'c-pc' }))).toEqual(['phone-1'])
    expect(asked.take()).toEqual(['phone-1'])
    expect(asked.take()).toEqual([])
    // A PIN change on the computer forgets the others, not the computer.
    const keep = sameSignIn({ chain: 'c-pc' })
    expect(asked.forget((m) => !keep(m))).toEqual(['ipad-1'])
    expect(asked.take()).toEqual(['ipad-1'])
    // Reset pairing: the desktop app forgets every device at once, so nothing per id is left to send.
    asked.asked('phone-2', { chain: 'c-x' })
    asked.forget(() => true)
    asked.forgetAll()
    expect(asked.take()).toEqual([])
    expect(asked.forget(() => true)).toEqual([])
  })
})
