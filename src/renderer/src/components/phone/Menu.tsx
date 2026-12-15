import { useState, type ReactNode } from 'react'
import { Activity as ActivityIcon, Bell, CalendarClock, ChevronLeft, Gauge, History as HistoryIcon, LogOut, Mic, MonitorSmartphone, Moon, RefreshCw, ScreenShare, Search, Settings as Cog, ShieldCheck, Smartphone, Sun, Undo2 } from 'lucide-react'
import { hub } from '@/lib/client'
import { deviceInfo } from '@/lib/device'
import { useHasResources } from '@/lib/resources'
import { useStore } from '@/lib/store'
import { setTheme, useThemePref, type ThemePref } from '@/lib/theme'
import { openActivity } from '../Activity'
import { Avatar } from '../People'
import { openRemoved } from '../Removed'
import { ResourceDetails, ResourceStrip } from '../Resources'
import { Sheet, SheetRow } from './Sheet'
import { MODE_NAME } from '@/lib/modes'

const THEMES: [ThemePref, string, ReactNode][] = [
  ['system', 'Auto', <Smartphone key="a" size={17} aria-hidden />],
  ['light', 'Light', <Sun key="l" size={17} aria-hidden />],
  ['dark', 'Dark', <Moon key="d" size={17} aria-hidden />]
]

/** Everything that isn't a line: the computer, what happened on it, and how this phone behaves. */
export function MenuSheet({ open, onClose, onRefresh }: { open: boolean; onClose: () => void; onRefresh: () => void }) {
  const readings = useHasResources()
  const [usage, setUsage] = useState(false)
  const me = useStore((s) => s.me)
  const many = useStore((s) => s.people.length > 1)
  const h = useStore((s) => s.hub)
  const online = useStore((s) => s.conn === 'open')
  const go = (f: () => void) => (): void => {
    onClose()
    f()
  }
  const set = useStore.setState
  const computer = h?.hostname ?? 'your computer'
  const shut = (): void => {
    setUsage(false)
    onClose()
  }
  return (
    <Sheet open={open} onClose={shut} title={usage ? computer : 'Menu'}>
      {usage ? (
        <div className="px-2">
          <button className="-ml-2 mb-2 flex min-h-11 items-center gap-1 rounded-[12px] pr-4 text-[0.9375rem] text-fog active:bg-raise-2" onClick={() => setUsage(false)}>
            <ChevronLeft size={20} aria-hidden /> Menu
          </button>
          <ResourceDetails large />
        </div>
      ) : (
      <div className="split:grid split:grid-cols-2 split:gap-x-4">
        <div>
          {/* Two across; one when a large text size no longer fits two (8rem is 128 px at the default size). */}
          <div className="mb-3 grid grid-cols-[repeat(auto-fit,minmax(max(8rem,calc((100%_-_8px)/2)),1fr))] gap-2 px-1">
            <Tile icon={<Search size={22} />} onClick={go(() => set({ palette: 'all' }))}>
              Search
            </Tile>
            <Tile icon={<HistoryIcon size={22} />} onClick={go(() => set({ history: '', historyTab: 'chats' }))}>
              Past chats
            </Tile>
            <Tile icon={<ActivityIcon size={22} />} onClick={go(openActivity)}>
              Activity
            </Tile>
            <Tile icon={<CalendarClock size={22} />} onClick={go(() => set({ settings: 'schedules' }))}>
              Scheduled
            </Tile>
          </div>
          {h && (
            <Group title={computer}>
              <SheetRow icon={<RefreshCw size={20} />} hint={online ? undefined : 'Not connected'} onClick={go(onRefresh)}>
                Refresh lines
              </SheetRow>
              {readings && (
                <button className="mb-1 block w-full rounded-[14px] px-3 py-2.5 text-left active:bg-raise-2" onClick={() => setUsage(true)}>
                  <span className="sr-only">How busy {computer} is: </span>
                  <ResourceStrip large />
                </button>
              )}
              {!h.local && h.desktop && me?.admin && (
                <SheetRow icon={<ScreenShare size={20} />} disabled={!online} onClick={go(() => hub.screenStart(deviceInfo()))}>
                  See and control the screen
                </SheetRow>
              )}
              {h.platform === 'win32' && me?.admin && (
                <SheetRow icon={<ShieldCheck size={20} />} disabled={!online} onClick={go(() => void hub.adminShell())}>
                  PowerShell as administrator
                </SheetRow>
              )}
              {(h.api ?? 1) >= 5 && (
                <SheetRow icon={<Gauge size={20} />} hint={h.mode && h.mode !== 'normal' ? `${MODE_NAME[h.mode] ?? 'A'} mode is on` : undefined} onClick={go(() => set({ settings: 'performance' }))}>
                  Modes and specs
                </SheetRow>
              )}
              {(h.api ?? 1) >= 7 && (
                <SheetRow icon={<Undo2 size={20} />} disabled={!online} onClick={go(openRemoved)}>
                  Put back removed lines
                </SheetRow>
              )}
              <SheetRow icon={<MonitorSmartphone size={20} />} onClick={go(() => set({ settings: 'devices' }))}>
                Devices
              </SheetRow>
            </Group>
          )}
        </div>
        <div>
          <Group title="This phone">
            <SheetRow icon={<Bell size={20} />} onClick={go(() => set({ settings: 'notify' }))}>
              Notifications
            </SheetRow>
            <SheetRow icon={<Mic size={20} />} onClick={go(() => set({ settings: 'voice' }))}>
              Voice and microphone
            </SheetRow>
            <SheetRow icon={<Cog size={20} />} onClick={go(() => set({ settings: 'terminal' }))}>
              All settings
            </SheetRow>
          </Group>
          <Themes />
          {many && me && (
            <button className="mt-3 flex min-h-[60px] w-full items-center gap-4 rounded-[14px] px-3 text-left active:bg-raise-2" onClick={go(() => hub.signOut())}>
              <Avatar p={me} size={28} />
              <span className="min-w-0 flex-1">
                <span className="block truncate">{me.name}</span>
                <span className="block text-[0.875rem] text-smoke">Switch profile</span>
              </span>
              <LogOut size={18} className="flex-none text-smoke" aria-hidden />
            </button>
          )}
        </div>
      </div>
      )}
    </Sheet>
  )
}

function Tile({ icon, children, onClick }: { icon: ReactNode; children: ReactNode; onClick: () => void }) {
  return (
    <button className="flex min-h-[84px] flex-col justify-between rounded-[18px] bg-raise-2 p-3.5 text-left font-medium hyphens-auto transition-transform duration-150 active:scale-[0.975] split:min-h-14 split:flex-row split:items-center split:justify-start split:gap-3" onClick={onClick}>
      <span className="text-fog" aria-hidden>
        {icon}
      </span>
      {children}
    </button>
  )
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="pb-2">
      <h3 className="truncate px-3 pt-2 pb-1 text-[0.875rem] text-smoke">{title}</h3>
      {children}
    </section>
  )
}

function Themes() {
  const pref = useThemePref()
  return (
    <div role="radiogroup" aria-label="Theme" className="mx-1 grid grid-cols-3 gap-1 rounded-[14px] bg-raise-2 p-1">
      {THEMES.map(([id, label, icon]) => (
        <button key={id} role="radio" aria-checked={pref === id} className={`flex min-h-11 items-center justify-center gap-2 rounded-[10px] text-[0.9375rem] font-medium ${pref === id ? 'bg-flame text-on-flame' : 'text-fog'}`} onClick={() => setTheme(id)}>
          {icon}
          {label}
        </button>
      ))}
    </div>
  )
}
