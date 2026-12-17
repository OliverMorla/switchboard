import type { MachineInfo, SendJob } from '@shared/protocol'
import { sizeText } from './drops'

/** A device "Send to…" can send to, and where the file lands there. */
export interface SendTargetInfo {
  name: string
  os: string
  online: boolean
  via: 'switchboard' | 'taildrop'
  /** "Its Inbox", "Downloads, with Taildrop", "The Files app, with Taildrop". */
  lands: string
}

/**
 * Your other devices that can take files: with Switchboard first (into its Inbox), then any that
 * take Taildrop (phones especially). Machines that can do neither aren't listed.
 */
export function sendTargets(machines: MachineInfo[]): SendTargetInfo[] {
  const out: SendTargetInfo[] = []
  for (const m of machines) {
    if (m.tags?.length) continue
    if (m.switchboard) out.push({ name: m.name, os: m.os, online: m.online, via: 'switchboard', lands: 'Its Switchboard Inbox' })
    else if (m.taildrop || (!m.online && /ios|android/i.test(m.os)))
      out.push({ name: m.name, os: m.os, online: m.online && !!m.taildrop, via: 'taildrop', lands: /ios/i.test(m.os) ? 'The Files app, with Taildrop' : /android/i.test(m.os) ? 'Downloads, with Taildrop' : 'Its Downloads folder, with Taildrop' })
  }
  return out.sort((a, b) => Number(b.online) - Number(a.online) || Number(b.via === 'switchboard') - Number(a.via === 'switchboard') || a.name.localeCompare(b.name))
}

/** One line about a transfer: "Checking… 40%", "12 MB of 80 MB", "Sent", "Failed: …". */
export function sendJobText(j: SendJob): string {
  const of = `${sizeText(j.done)} of ${sizeText(j.size)}`
  switch (j.state) {
    case 'checking':
      return `Checking the file… ${j.size ? Math.round((j.done / j.size) * 100) : 0}%`
    case 'sending':
      return j.via === 'taildrop' && !j.done ? 'Sending with Taildrop…' : of
    case 'retrying':
      return `${j.why ?? 'Reconnecting'}, trying again… ${of}`
    case 'sent':
      return j.via === 'taildrop' ? `Sent with Taildrop, ${sizeText(j.size)}` : `In its Inbox, ${sizeText(j.size)} (checked)`
    case 'cancelled':
      return 'Cancelled'
    case 'failed':
      return j.error ?? 'Didn’t send'
  }
}
