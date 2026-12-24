import { MOTION_DEFAULTS, MOTION_GROUPS } from '@/lib/motion'
import { setUi, useStore } from '@/lib/store'
import { useMotion } from './ui/motion'
import { Group, Row, Section, Switch } from './ui'

/**
 * Settings → Motion: animations on or off, kind by kind, on this device. lib/motion.ts works out what
 * may move from these and the system's reduce-motion setting.
 */
/** Animations on or off on this device (the setup guide shows it too). */
export function AnimationsRow() {
  const on = useStore((s) => s.ui.motion)
  const m = useMotion()
  const hint = m.heldBySystem ? 'Off for now: your system asks for less motion. Turn off “Follow the system setting” to choose here.' : 'Off keeps everything instant.'
  return (
    <Row label="Animations" hint={hint}>
      <Switch label="Animations" on={on} onChange={(v) => setUi({ motion: v })} />
    </Row>
  )
}

export function MotionTab() {
  const ui = useStore((s) => s.ui)
  const m = useMotion()
  const systemHint = m.reduced
    ? ui.motionSystem
      ? 'Your system asks for less motion, so animations are off.'
      : 'Your system asks for less motion; the switches here decide instead.'
    : 'Animations stop whenever your system asks for less motion.'
  return (
    <Section title="Motion" hint="How much moves. Applies to this device only.">
      <Group>
        <Row label="Follow the system setting" hint={systemHint}>
          <Switch label="Follow the system setting" on={ui.motionSystem} onChange={(v) => setUi({ motionSystem: v })} />
        </Row>
        <AnimationsRow />
      </Group>
      <div className="mt-4" role="group" aria-label="Kinds of animation">
        <Group>
        {MOTION_GROUPS.map((g) => (
          <Row key={g.id} label={g.label} hint={g.hint}>
            <Switch label={g.label} on={m.all && ui[g.key]} disabled={!m.all} onChange={(v) => setUi({ [g.key]: v })} />
          </Row>
        ))}
      </Group>
      </div>
      <div className="mt-4 px-4">
        <Row label="Reset" hint="Every kind on, following the system setting.">
          <button className="btn" onClick={() => setUi({ ...MOTION_DEFAULTS })}>
            Turn all back on
          </button>
        </Row>
      </div>
    </Section>
  )
}
