import type { ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Monitor, Moon, Sun } from 'lucide-react'
import { setTheme, toggleTheme, useTheme, useThemePref, type ThemePref } from '@/lib/theme'

export function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="px-6 pt-6 pb-2 sm:px-8 sm:pt-7">
      <h2 className="text-[1.0625rem] font-semibold tracking-[-0.015em]">{title}</h2>
      {hint && <p className="mt-1 max-w-[520px] text-[0.8125rem] leading-relaxed text-fog">{hint}</p>}
      <div className="mt-5">{children}</div>
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[0.78125rem] font-medium text-fog">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[0.71875rem] leading-snug text-smoke">{hint}</span>}
    </label>
  )
}

export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label?: string }) {
  return (
    <button
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={`relative h-[22px] w-[38px] flex-none rounded-full transition-colors disabled:opacity-50 ${on ? 'bg-flame' : 'bg-rail-2'}`}
    >
      <motion.span
        className="absolute top-[3px] left-[3px] h-4 w-4 rounded-full bg-white shadow-[0_1px_2px_rgb(0_0_0/0.25)]"
        animate={{ x: on ? 16 : 0 }}
        transition={{ type: 'spring', stiffness: 600, damping: 34 }}
      />
    </button>
  )
}

export function Row({ label, hint, hintTone, children }: { label: string; hint?: string; hintTone?: 'danger'; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 phone:flex-wrap phone:gap-y-2.5">
      <div className="flex-1 phone:min-w-[55%]">
        <div className="text-[0.8125rem] text-chalk">{label}</div>
        {hint && (
          <div className={`text-[0.71875rem] ${hintTone === 'danger' ? 'text-danger' : 'text-smoke'}`} role={hintTone === 'danger' ? 'alert' : undefined}>
            {hint}
          </div>
        )}
      </div>
      {children}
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
        <motion.span
          key={theme}
          className="grid place-items-center"
          initial={{ opacity: 0, rotate: -40, scale: 0.8, filter: 'blur(2px)' }}
          animate={{ opacity: 1, rotate: 0, scale: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, rotate: 40, scale: 0.8, filter: 'blur(2px)' }}
          transition={{ duration: 0.18, ease: [0.23, 1, 0.32, 1] }}
        >
          {theme === 'dark' ? <Moon size={15} /> : <Sun size={16} />}
        </motion.span>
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
          className={`flex items-center gap-1.5 rounded-[7px] px-2.5 text-[0.75rem] transition-colors ${pref === t.id ? 'bg-raise-2 text-chalk' : 'text-fog hover:text-chalk'}`}
          onClick={() => setTheme(t.id)}
        >
          {t.icon}
          {t.label}
        </button>
      ))}
    </div>
  )
}
