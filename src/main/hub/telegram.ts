/**
 * Notifications through the user's own Telegram bot. The bot token stays in the hub's
 * config on this computer; only messages Switchboard writes are sent, and incoming
 * messages are accepted only from the one chat that linked itself with /start.
 */

const API = 'https://api.telegram.org'

export interface TgUpdate {
  update_id: number
  message?: { message_id: number; chat: { id: number; type: string; first_name?: string; username?: string; title?: string }; text?: string; reply_to_message?: { message_id: number } }
  callback_query?: { id: string; data?: string; message?: { message_id: number; chat: { id: number } } }
}

export interface TgButton {
  text: string
  data: string
}

async function call<T>(token: string, method: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal
  })
  const j = (await res.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string }
  if (!j.ok) throw new Error(j.description ? `Telegram: ${j.description}` : `Telegram answered ${res.status}.`)
  return j.result as T
}

export const TOKEN_RE = /^\d{5,15}:[A-Za-z0-9_-]{30,60}$/

/** The code after /start in a deep link (`t.me/bot?start=CODE` sends `/start CODE`). */
export const startCode = (text: string | undefined): string | null => /^\/start(?:@\w+)?\s+([A-Za-z0-9_-]{1,64})\s*$/.exec(text ?? '')?.[1] ?? null

/** The link (and QR code) that links Telegram. */
export const startLink = (bot: string, code: string): string => `https://t.me/${bot}?start=${code}`

export class Telegram {
  private abort?: AbortController
  private running = false
  /** Telegram message id → line it was about, so a reply goes to the right line. */
  private about = new Map<number, string>()

  constructor(
    private get: () => { token?: string; chatId?: number; offset?: number },
    private onUpdate: (u: TgUpdate) => void,
    private saveOffset: (n: number) => void
  ) {}

  static async botName(token: string): Promise<string> {
    const me = await call<{ username: string }>(token, 'getMe', {})
    return me.username
  }

  /**
   * Wait for `/start <code>` from a private chat: only the person who opened the link (or scanned
   * the QR code) Switchboard showed can link, not whoever happens to message the bot first.
   */
  static async waitForStart(token: string, code: string, ms: number, signal?: AbortSignal): Promise<{ chatId: number; chat: string; offset: number } | null> {
    const until = Date.now() + ms
    let offset = 0
    while (Date.now() < until && !signal?.aborted) {
      const ups = await call<TgUpdate[]>(token, 'getUpdates', { offset, timeout: 20, allowed_updates: ['message'] }, signal).catch(() => [] as TgUpdate[])
      for (const u of ups) {
        offset = u.update_id + 1
        const m = u.message
        if (m?.chat.type === 'private' && startCode(m.text) === code) {
          return { chatId: m.chat.id, chat: m.chat.username ? `@${m.chat.username}` : m.chat.first_name ?? 'Telegram', offset }
        }
      }
      if (!ups.length) await new Promise((r) => setTimeout(r, 500))
    }
    return null
  }

  get linked(): boolean {
    const c = this.get()
    return !!(c.token && c.chatId)
  }

  async send(text: string, o: { sessionId?: string; buttons?: TgButton[][] } = {}): Promise<void> {
    const c = this.get()
    if (!c.token || !c.chatId) return
    const msg = await call<{ message_id: number }>(c.token, 'sendMessage', {
      chat_id: c.chatId,
      text: text.slice(0, 4000),
      disable_web_page_preview: true,
      ...(o.buttons?.length ? { reply_markup: { inline_keyboard: o.buttons.map((row) => row.map((b) => ({ text: b.text, callback_data: b.data.slice(0, 64) }))) } } : {})
    })
    if (o.sessionId) {
      this.about.set(msg.message_id, o.sessionId)
      if (this.about.size > 300) this.about.delete(this.about.keys().next().value!)
    }
  }

  lineFor(messageId: number | undefined): string | undefined {
    return messageId === undefined ? undefined : this.about.get(messageId)
  }

  answer(callbackId: string, text?: string): void {
    const c = this.get()
    if (c.token) void call(c.token, 'answerCallbackQuery', { callback_query_id: callbackId, ...(text ? { text } : {}) }).catch(() => {})
  }

  /** Long-poll for commands and replies from the linked chat. */
  start(): void {
    if (this.running || !this.linked) return
    this.running = true
    void this.loop()
  }

  stop(): void {
    this.running = false
    this.abort?.abort()
  }

  private async loop(): Promise<void> {
    let backoff = 1000
    while (this.running) {
      const c = this.get()
      if (!c.token || !c.chatId) break
      this.abort = new AbortController()
      try {
        const ups = await call<TgUpdate[]>(c.token, 'getUpdates', { offset: c.offset ?? 0, timeout: 50, allowed_updates: ['message', 'callback_query'] }, this.abort.signal)
        backoff = 1000
        for (const u of ups) {
          this.saveOffset(u.update_id + 1)
          const chat = u.message?.chat.id ?? u.callback_query?.message?.chat.id
          if (chat === c.chatId) this.onUpdate(u)
        }
      } catch {
        if (!this.running) break
        await new Promise((r) => setTimeout(r, backoff))
        backoff = Math.min(backoff * 2, 60_000)
      }
    }
    this.running = false
  }
}
