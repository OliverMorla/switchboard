import { Search } from 'lucide-react'
import { useStore } from '@/lib/store'
import { Kbd } from './Kbd'
import { Pane } from './Pane'
import { Rail } from './Rail'

const GRID: Record<number, string> = {
  1: 'grid-cols-1 grid-rows-1',
  2: 'grid-cols-2 grid-rows-1',
  3: 'grid-cols-3 grid-rows-1',
  4: 'grid-cols-2 grid-rows-2'
}

export function Desktop() {
  const panes = useStore((s) => s.panes)
  return (
    <div className="flex h-full">
      <Rail />
      <main className="flex min-w-0 flex-1 flex-col">
        <TopBar />
        <div className={`grid min-h-0 flex-1 gap-2 pr-2 pb-2 ${GRID[panes.length]}`}>
          {panes.map((id, i) => (
            <Pane key={`${i}:${id ?? 'empty'}`} index={i} id={id} />
          ))}
        </div>
      </main>
    </div>
  )
}

function TopBar() {
  const conn = useStore((s) => s.conn)
  return (
    <header className="drag flex h-[var(--titlebar)] flex-none items-center gap-3 pr-[calc(var(--wco-right)+8px)]">
      <button
        className="no-drag group flex h-[30px] w-full max-w-[420px] items-center gap-2.5 rounded-[9px] bg-raise/70 px-3 text-[12.5px] text-smoke shadow-[inset_0_0_0_1px_var(--color-rail)] transition-colors hover:bg-raise hover:text-fog"
        onClick={() => useStore.setState({ palette: 'all' })}
      >
        <Search size={13.5} />
        <span className="flex-1 text-left">Jump to a line, project or command</span>
        <Kbd s={{ a: 'palette' }} />
      </button>
      <div className="flex-1" />
      {conn !== 'open' && (
        <span className="label no-drag !text-flame">{conn === 'connecting' ? 'Connecting…' : conn === 'unpaired' ? 'Pairing needed' : 'Hub offline · retrying'}</span>
      )}
    </header>
  )
}
