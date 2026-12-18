import { usePhone } from '@/lib/phone'
import { Activity } from './Activity'
import { BranchSheet } from './BranchPicker'
import { ChildrenDialog } from './Children'
import { CommandPalette } from './CommandPalette'
import { Preview } from './Files'
import { DeleteLineChat } from './DeleteLineChat'
import { History } from './History'
import { InboxDialog } from './Inbox'
import { SendToDialog } from './SendTo'
import { KeyHelp } from './KeyHelp'
import { RemoteScreen } from './RemoteScreen'
import { RemovedDialog } from './Removed'
import { Settings } from './Settings'
import { SetupGuide } from './SetupGuide'
import { Shots } from './Shots'

/** Everything that opens over the lines. Fetched right after the first screen is drawn (App.tsx). */
export function Overlays() {
  const phone = usePhone()
  return (
    <>
      <CommandPalette />
      <Settings />
      <SetupGuide />
      <History />
      <Activity />
      <KeyHelp />
      {phone ? <BranchSheet /> : <ChildrenDialog />}
      <DeleteLineChat />
      <RemovedDialog />
      <InboxDialog />
      <SendToDialog />
      <Shots />
      <Preview />
      <RemoteScreen />
    </>
  )
}
