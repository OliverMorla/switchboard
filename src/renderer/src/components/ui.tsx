import { createContext, useContext, useId, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Monitor, Moon, Sun } from 'lucide-react'
import { setTheme, toggleTheme, useTheme, useThemePref, type ThemePref } from '@/lib/theme'

/** One part of a settings page: its name, a sentence on what it's for, then its rows. Parts in a row are kept
 * apart by space and a hairline (styles.css `.settings-section`). */
export function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="settings-section px-6 py-8 sm:px-8">
      <div className="max-w-[42rem] min-w-0">
        <h2 className="pe-10 text-h2 font-semibold tracking-[-0.015em]">{title}</h2>
        {hint && <p className="mt-1.5 max-w-[65ch] text-body text-pretty wrap-break-word text-fog">{hint}</p>}
        <div className="mt-6 min-w-0">{children}</div>
      </div>
    </section>
  )
}

/** Rows that belong together, in one hairline box with a hairline between them. Put Rows (or anything row-like)
 * straight in it, never another box. */
export function Group({ children, dense, as: Tag = 'div', className = '' }: { children: ReactNode; dense?: boolean; as?: 'div' | 'ul'; className?: string }) {
  return (
    <Tag className={`min-w-0 divide-y divide-rail rounded-[12px] border border-rail bg-screen [&>*]:px-4 ${dense ? '[&>*]:py-2.5' : '[&>*]:py-3.5'} ${className}`}>{children}</Tag>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block min-w-0">
      <span className="mb-2 block text-ui font-medium text-chalk">{label}</span>
      {children}
      {hint && <span className="mt-2 block text-meta text-pretty wrap-break-word text-fog">{hint}</span>}
    </label>
  )
}

/** On: the accent track with the knob in the colour that reads on it. Off: a neutral track with an edge and a
 * dark knob, so the two never look alike, on a phone too (styles.css `.switch`). */
export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  const row = useContext(RowIds)
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      aria-labelledby={label ? undefined : row?.label}
      aria-describedby={row?.hint}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="switch"
    >
      <span aria-hidden="true" />
    </button>
  )
}

/** A setting: its name and what it does on the left, the control on the right; the control goes under the words
 * when there isn't room beside them. */
/** A Row's label and hint, so a Switch in it is named by them without repeating the words. */
const RowIds = createContext<{ label: string; hint?: string } | null>(null)

export function Row({ label, hint, hintTone, children }: { label: string; hint?: ReactNode; hintTone?: 'danger'; children: ReactNode }) {
  const id = useId()
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 sm:gap-x-6">
      <div className="min-w-0 flex-[1_1_10rem]">
        <div id={`${id}l`} className="text-ui font-medium wrap-break-word text-chalk">
          {label}
        </div>
        {hint && (
          <div id={`${id}h`} className={`mt-0.5 text-meta text-pretty wrap-break-word ${hintTone === 'danger' ? 'text-danger' : 'text-fog'}`} role={hintTone === 'danger' ? 'alert' : undefined}>
            {hint}
          </div>
        )}
      </div>
      <div className="flex max-w-full min-w-0 flex-none flex-wrap items-center gap-2">
        <RowIds.Provider value={{ label: `${id}l`, hint: hint ? `${id}h` : undefined }}>{children}</RowIds.Provider>
      </div>
    </div>
  )
}

/** Sun ↔ moon. The icon crossfades with a slight turn so the swap reads as one control changing state. */
export function ThemeToggle({ className = 'icon-btn' }: { className?: string }) {
  const theme = useTheme()
  const next = theme === 'dark' ? 'light' : 'dark'
  return (
    <button className={`${className} relative overflow-hidden`} aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`} onClick={toggleTheme}>
      <AnimatePresence initial={false} mode="popLayout">
        <m.span
          key={theme}
          className="grid place-items-center"
          initial={{ opacity: 0, rotate: -40, scale: 0.8, filter: 'blur(2px)' }}
          animate={{ opacity: 1, rotate: 0, scale: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, rotate: 40, scale: 0.8, filter: 'blur(2px)' }}
          transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
        >
          {theme === 'dark' ? <Moon size={15} /> : <Sun size={16} />}
        </m.span>
      </AnimatePresence>
    </button>
  )
}

const THEMES: { id: ThemePref; label: string; icon: ReactNode }[] = [
  { id: 'system', label: 'System', icon: <Monitor size={13} /> },
  { id: 'light', label: 'Light', icon: <Sun size={13} /> },
  { id: 'dark', label: 'Dark', icon: <Moon size={13} /> }
]

/** System / Light / Dark, as a segmented control. */
export function ThemePicker() {
  const pref = useThemePref()
  return (
    <div className="flex h-8 rounded-[9px] bg-screen p-0.5 shadow-[inset_0_0_0_1px_var(--color-rail)]" role="radiogroup" aria-label="Theme">
      {THEMES.map((t) => (
        <button
          key={t.id}
          role="radio"
          aria-checked={pref === t.id}
          className={`flex items-center gap-1.5 rounded-[7px] px-2.5 text-meta transition-colors ${pref === t.id ? 'bg-raise-2 text-chalk' : 'text-fog hover:text-chalk'}`}
          onClick={() => setTheme(t.id)}
        >
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  )
}
