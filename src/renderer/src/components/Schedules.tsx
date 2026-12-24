import { useState } from 'react'
import { Pause, Play, Plus, Trash2, Zap } from 'lucide-react'
import type { ScheduleInfo, ScheduleRepeat } from '@shared/protocol'
import { hub } from '@/lib/client'
import { useProjectList } from '@/lib/lines'
import { toast, useProfiles, useStore } from '@/lib/store'
import { Field, Section } from './ui'
import { Tip } from './ui/tooltip'

// One empty list, so the selector returns the same thing each time (a fresh [] re-renders forever).
const NO_SCHEDULES: ScheduleInfo[] = []

const REPEATS: { id: ScheduleRepeat; label: string }[] = [
  { id: 'once', label: 'Once' },
  { id: 'daily', label: 'Every day' },
  { id: 'weekdays', label: 'Weekdays' }
]

const pad = (n: number): string => String(n).padStart(2, '0')
const today = (d = new Date()): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** "Every day at 09:00", "Weekdays at 18:30", "Once, 24 Dec at 07:00". */
export function scheduleWhen(s: Pick<ScheduleInfo, 'repeat' | 'time' | 'date'>): string {
  if (s.repeat === 'daily') return `Every day at ${s.time}`
  if (s.repeat === 'weekdays') return `Weekdays at ${s.time}`
  const d = s.date ? new Date(`${s.date}T${s.time}`) : null
  return `Once, ${d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : s.date} at ${s.time}`
}

/** "today 09:00", "Tue 09:00", "24 Dec 09:00". */
function nextLabel(at: number): string {
  const d = new Date(at)
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return `today ${time}`
  if (days === 1) return `tomorrow ${time}`
  if (days < 7) return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`
}

/** Settings → Schedules: prompts that open a line by themselves at a set time. */
export function SchedulesTab() {
  const list = useStore((s) => s.hub?.schedules ?? NO_SCHEDULES)
  const [adding, setAdding] = useState(false)

  return (
    <Section
      title="Schedules"
      hint="Opens a line at a set time and gives it your prompt. Times are this computer’s. If it’s off when one is due, it runs at the next start."
    >
      <div className="space-y-2">
        {list.length === 0 && !adding && <p className="text-ui text-smoke">Nothing scheduled yet.</p>}
        {list.map((s) => (
          <ScheduleRow key={s.id} s={s} />
        ))}
      </div>
      {adding ? (
        <div className="mt-4">
          <ScheduleForm onDone={() => setAdding(false)} />
        </div>
      ) : (
        <button className="btn mt-4" onClick={() => setAdding(true)}>
          <Plus size={14} aria-hidden /> New schedule
        </button>
      )}
    </Section>
  )
}

function ScheduleRow({ s }: { s: ScheduleInfo }) {
  const profiles = useProfiles()
  const agent = profiles.find((p) => p.id === s.profileId)
  const status = s.done ? 'Done' : s.paused ? 'Paused' : s.nextAt ? `Next: ${nextLabel(s.nextAt)}` : 'Not scheduled'
  const act = (m: 'pause' | 'resume' | 'run' | 'delete'): void => {
    void hub
      .ask((rid) =>
        m === 'run' ? { t: 'runSchedule', rid, id: s.id } : m === 'delete' ? { t: 'deleteSchedule', rid, id: s.id } : { t: 'pauseSchedule', rid, id: s.id, paused: m === 'pause' }
      )
      .then((r) => r?.message && toast(r.message))
  }
  return (
    <div className="flex items-start gap-3 rounded-[11px] bg-raise/60 px-4 py-3 shadow-[inset_0_0_0_1px_var(--color-rail)]">
      <div className="min-w-0 flex-1">
        <div className="text-ui text-chalk">
          {scheduleWhen(s)} · {s.projectName ?? 'General'} · {agent?.name ?? s.profileId}
        </div>
        <div className="mt-0.5 line-clamp-2 text-ui text-fog">{s.prompt}</div>
        <div className="mt-1 text-meta text-smoke">
          {status}
          {s.lastRunAt ? ` · last ran ${new Date(s.lastRunAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : ''}
        </div>
      </div>
      <div className="flex flex-none items-center gap-1">
        <Tip label="Run now">
          <button className="icon-btn" aria-label="Run now" onClick={() => act('run')}>
            <Zap size={14} />
          </button>
        </Tip>
        {!s.done && (
          <Tip label={s.paused ? 'Resume' : 'Pause'}>
            <button className="icon-btn" aria-label={s.paused ? 'Resume schedule' : 'Pause schedule'} onClick={() => act(s.paused ? 'resume' : 'pause')}>
              {s.paused ? <Play size={14} /> : <Pause size={14} />}
            </button>
          </Tip>
        )}
        <Tip label="Delete">
          <button className="icon-btn" aria-label="Delete schedule" onClick={() => act('delete')}>
            <Trash2 size={14} />
          </button>
        </Tip>
      </div>
    </div>
  )
}

/** A new schedule: prompt, where, which agent, and when. Starts in the project picked in "Start in". */
export function ScheduleForm({ onDone }: { onDone: () => void }) {
  const profiles = useProfiles()
  const projects = useProjectList()
  const defaultId = useStore((s) => s.defaultProfileId)
  const start = useStore((s) => s.startIn)
  const [prompt, setPrompt] = useState('')
  const [profileId, setProfileId] = useState(defaultId || profiles[0]?.id || '')
  const [projectId, setProjectId] = useState(start.kind === 'project' ? start.id : '')
  const [repeat, setRepeat] = useState<ScheduleRepeat>('weekdays')
  const [time, setTime] = useState('09:00')
  const [date, setDate] = useState(today())
  const [busy, setBusy] = useState(false)

  const save = async (): Promise<void> => {
    setBusy(true)
    const r = await hub.ask((rid) => ({ t: 'saveSchedule', rid, schedule: { prompt, profileId, projectId: projectId || undefined, repeat, time, date: repeat === 'once' ? date : undefined, paused: false } }))
    setBusy(false)
    if (!r) return
    if (r.message) toast(r.message)
    onDone()
  }

  return (
    <form
      className="space-y-4 rounded-[12px] bg-raise/60 p-5 shadow-[inset_0_0_0_1px_var(--color-rail)]"
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <Field label="Prompt">
        <textarea className="field !h-auto min-h-[88px] py-2 leading-relaxed" value={prompt} required placeholder="Run the tests and fix anything that fails." onChange={(e) => setPrompt(e.target.value)} />
      </Field>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Project">
          <select className="field" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
            <option value="">General (no project)</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Agent">
          <select className="field" value={profileId} onChange={(e) => setProfileId(e.target.value)}>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-ui text-fog">Repeat</legend>
        <div className="flex flex-wrap gap-1.5" role="radiogroup">
          {REPEATS.map((r) => (
            <label key={r.id} className={`btn !h-8 cursor-pointer has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 ${repeat === r.id ? 'btn-primary' : ''}`}>
              <input type="radio" name="repeat" className="sr-only" checked={repeat === r.id} onChange={() => setRepeat(r.id)} />
              {r.label}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label="Time">
          <input type="time" className="field" value={time} required onChange={(e) => setTime(e.target.value)} />
        </Field>
        {repeat === 'once' && (
          <Field label="Date">
            <input type="date" className="field" value={date} min={today()} required onChange={(e) => setDate(e.target.value)} />
          </Field>
        )}
      </div>
      <div className="flex items-center justify-end gap-2">
        <button type="button" className="btn btn-ghost" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy || !prompt.trim() || !profileId}>
          {busy ? 'Saving…' : 'Schedule'}
        </button>
      </div>
    </form>
  )
}
