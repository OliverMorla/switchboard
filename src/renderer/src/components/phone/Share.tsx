import { useState } from 'react'
import { FileText, Image as ImageIcon, Inbox as InboxIcon, Plus } from 'lucide-react'
import { hub } from '@/lib/client'
import { openDrops } from '@/lib/drops'
import { settleShare, useShare, type Shared } from '@/lib/share'
import { showSession, toast, useStore } from '@/lib/store'
import { offerDraft } from './Composer'
import { Mark } from './Mark'
import { NewLine } from './NewLine'
import { Sheet, SheetRow } from './Sheet'

/**
 * Something shared to Switchboard from another app (Android): pick the line it's for, or start one. It lands
 * in that line's composer, where you can read it, change it, and send it yourself.
 */
export function ShareSheet() {
  const share = useShare()
  const sessions = useStore((s) => s.sessions)
  const [starting, setStarting] = useState(false)
  const [saving, setSaving] = useState(false)
  const inbox = useStore((s) => s.drops !== null)
  // Into the Inbox instead of a line: for your computer to pick up.
  const toInbox = async (): Promise<void> => {
    if (!share || saving) return
    setSaving(true)
    try {
      if (share.text) await hub.dropText(share.text)
      for (const f of share.files) await hub.dropFile(f)
      settleShare()
      toast('Saved to your Inbox', 'info', { label: 'Open', run: openDrops })
    } catch (e) {
      toast((e as Error).message, 'error')
    } finally {
      setSaving(false)
    }
  }
  const lines = Object.values(sessions)
    .filter((s) => s.state !== 'exited')
    .sort((a, b) => (b.usedAt ?? b.lastActiveAt) - (a.usedAt ?? a.lastActiveAt))
  const place = (id: string): void => {
    if (!share) return
    offerDraft(id, { text: share.text, files: share.files })
    settleShare()
    setStarting(false)
    showSession(id, 0)
  }
  return (
    <>
      <Sheet open={!!share && !starting} onClose={settleShare} title="Send to a line">
        {share && <What share={share} />}
        {inbox && (
          <SheetRow icon={<InboxIcon size={20} />} hint="For your other devices" onClick={() => void toInbox()}>
            {saving ? 'Saving…' : 'Save to Inbox'}
          </SheetRow>
        )}
        <SheetRow icon={<Plus size={20} />} onClick={() => setStarting(true)}>
          New line
        </SheetRow>
        {lines.map((s) => (
          <SheetRow key={s.id} icon={<Mark s={s} />} hint={`@${s.name}`} onClick={() => place(s.id)}>
            {s.title}
          </SheetRow>
        ))}
      </Sheet>
      <NewLine open={!!share && starting} onClose={() => setStarting(false)} onOpened={place} />
    </>
  )
}

/** What came, so you know what you're placing. */
function What({ share }: { share: Shared }) {
  const shown = share.files.slice(0, 3)
  return (
    <div className="mb-3 flex flex-col gap-2 rounded-[16px] bg-raise-2 px-4 py-3">
      {share.text && <p className="line-clamp-4 text-[0.9375rem] leading-[1.45] break-words whitespace-pre-wrap text-chalk">{share.text}</p>}
      {shown.length > 0 && (
        <ul className="flex flex-col gap-1 text-[0.9375rem] leading-[1.4] text-fog" aria-label="Files">
          {shown.map((f, i) => (
            <li key={i} className="flex min-w-0 items-center gap-2">
              {f.type.startsWith('image/') ? <ImageIcon size={16} className="flex-none" aria-hidden /> : <FileText size={16} className="flex-none" aria-hidden />}
              <span className="truncate">{f.name}</span>
            </li>
          ))}
          {share.files.length > shown.length && <li>and {share.files.length - shown.length} more</li>}
        </ul>
      )}
      {share.dropped > 0 && (
        <p className="text-[0.9375rem] leading-[1.4] text-fog">
          {share.dropped === 1 ? 'One file was' : `${share.dropped} files were`} too big for this phone to keep. Send {share.dropped === 1 ? 'it' : 'them'} from the line with +.
        </p>
      )}
    </div>
  )
}
