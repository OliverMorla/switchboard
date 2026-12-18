import type { ClientMsg } from '../../shared/protocol'

/**
 * Who may do what, apart from the hub so tests run where CI does (no terminals there). The hub
 * applies these; design.md 8.2 has the reasoning, case by case.
 */

/**
 * What a session opened by a passkey (or by a ticket a passkey made) may not do: change who gets
 * in, or the computer and its settings. A passkey can fall back to the phone's own passcode, so it
 * opens the lines, not the locks. The PIN steps (`setPin`, `passkeyStart`, `passkeyRemove`) ask for
 * the PIN themselves, so they aren't here. Several of these also need the hub's own computer, which a
 * passkey session never is (passkeys need the Tailscale HTTPS address); they're listed anyway, so the
 * rule doesn't depend on that.
 */
export const PIN_SESSION_ONLY = new Set<ClientMsg['t']>([
  // Who gets in
  'setPairPin',
  'resetPairing',
  'setRemote',
  'pairRemote',
  'pairInviteTelegram',
  'telegramLink',
  'telegramUnlink',
  'removePerson',
  'tailscaleFix',
  'sharePort',
  // A drop key reaches the Inbox from anywhere on the tailnet, without signing in.
  'dropKeyCreate',
  'browserPair',
  'browserForget',
  'browserMode',
  // Every site without asking, and what still asks.
  'browserSites',
  'browserAlwaysAsk',
  // Agents and what lines run
  'saveProfiles',
  'remoteAdd',
  'remoteLoad',
  'addAccount',
  'saveTools',
  'adoptTool',
  'installSkills',
  'sendSetup',
  // The computer and its settings
  'setOptions',
  'setAutoContinue',
  'setPerf',
  'setMemory',
  'restartComputer',
  'shutdown',
  'adminShell',
  'cpuSensor',
  'routeHome',
  'homeRoutes'
])

/**
 * What an `sb` connection, so an agent, may not do: answer its own risky steps, the PIN steps, and
 * everything a passkey session may not (an agent in a line that a passkey session opened would
 * otherwise be a way around it). An agent that goes looking can still read the pairing token, so
 * this keeps honest ones honest; it isn't a wall. Notifications too: an agent's own subscription would
 * carry no passkey mark, so it would outlive a Remove and keep getting (and answering) approvals.
 */
// `purgeChats` and `forgetRemoved` wipe in bulk: `sb` has `deleteChats` and `forgetLines`, which ask you first.
// `unlockMachine` carries a Mac's own password: only a person types that, never an agent.
export const USER_ONLY = new Set<ClientMsg['t']>(['approve', 'setPin', 'passkeyStart', 'passkeyAdd', 'passkeyRemove', 'pushSubscribe', 'pushRemove', 'pushTest', 'unlockMachine', 'purgeChats', 'forgetRemoved', ...PIN_SESSION_ONLY])

/** What a connection, a ticket or a push subscription remembers about the sign-in behind it. */
export interface Mark {
  /** The sign-in chain: one per sign-in, kept across reconnects with its ticket. Not a secret. */
  chain?: string
  /** The passkey that opened it, if one did. */
  passkey?: string
}

/**
 * What removing a passkey signs out: everything that passkey opened, and the sign-in it was added
 * from (that device's PIN session, since the PIN was typed there to add it). Other PIN sessions on
 * the same phone (Safari next to the Home Screen app, an older sign-in) can't be told apart from
 * another device's, so they stay: change the PIN for those.
 */
export const openedBy =
  (key: { id: string; addedChain?: string }) =>
  (m: Mark | undefined): boolean =>
    !!m && (m.passkey === key.id || (!!key.addedChain && m.chain === key.addedChain))

/**
 * What removing `key` signs out: everything it opened, except the remover's own sign-in when the
 * remover signed in with the PIN (it just typed it again). A session the passkey opened gets no pass.
 */
export const removedWith = (key: { id: string; addedChain?: string }, remover: Mark) => {
  const mine = openedBy(key)
  const stays = remover.passkey ? () => false : sameSignIn(remover)
  return (m: Mark | undefined): boolean => mine(m) && !stays(m)
}

/** What a PIN change keeps: only what the device changing it signed in with. */
export const sameSignIn =
  (keep: Mark) =>
  (m: Mark | undefined): boolean =>
    !!keep.chain && m?.chain === keep.chain

/** Whether a connection may drive the screen: it is the viewer, and still signed in as the admin. */
export const mayDriveScreen = <C extends { personId: string | null }>(c: C, viewer: C | undefined, adminId: string): boolean => !!viewer && viewer === c && c.personId === adminId

/** Why this connection may not send `t`, or null when it may. The hub asks this before every signed-in message. */
export function refusal(c: { cli: boolean; passkey?: string }, t: ClientMsg['t']): string | null {
  if (c.cli && USER_ONLY.has(t)) return 'Only the user can do this, from Switchboard itself.'
  if (c.passkey && PIN_SESSION_ONLY.has(t)) return 'Sign in with your PIN to change this. Face ID opens your lines, not the settings that decide who gets in.'
  return null
}

/**
 * The devices that asked for the screen, with the sign-in that asked. The desktop app may always
 * allow a device id; removing a passkey or changing the PIN makes it forget the ids those sign-ins used.
 */
export class ScreenAskers {
  private list: { id: string; mark: Mark }[] = []
  /** Forgets waiting for the desktop app to connect. */
  private waiting = new Set<string>()

  asked(id: string, mark: Mark): void {
    this.list = [...this.list.filter((x) => !(x.id === id && x.mark.chain === mark.chain)), { id, mark: { chain: mark.chain, passkey: mark.passkey } }].slice(-200)
  }

  /** The ids `which` covers, taken off the list and held until `take`. */
  forget(which: (m: Mark) => boolean): string[] {
    const ids = [...new Set(this.list.filter((x) => which(x.mark)).map((x) => x.id))]
    this.list = this.list.filter((x) => !ids.includes(x.id))
    for (const id of ids) this.waiting.add(id)
    return ids
  }

  /** Reset pairing: the desktop app forgets every device, so the ids here don't matter anymore. */
  forgetAll(): void {
    this.list = []
    this.waiting.clear()
  }

  /** What the desktop app still has to forget; sent once. */
  take(): string[] {
    const ids = [...this.waiting]
    this.waiting.clear()
    return ids
  }
}
