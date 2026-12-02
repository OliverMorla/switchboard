import { keys, type Shortcut } from '@/lib/shortcuts'
import { isTouch } from '@/lib/platform'

export function Kbd({ s, className }: { s: Shortcut; className?: string }) {
  if (isTouch) return null
  return (
    <span className={`kbd ${className ?? ''}`}>
      {keys(s).map((k, i) => (
        <span key={i}>{k}</span>
      ))}
    </span>
  )
}
