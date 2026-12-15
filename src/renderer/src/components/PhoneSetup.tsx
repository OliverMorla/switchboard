import { useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Bell, Download, Share, SquarePlus, X } from 'lucide-react'
import { currentSubscription, enablePush, isIos, isStandalone, pushSupport } from '@/lib/push'
import { toast, useStore } from '@/lib/store'

const DISMISSED = 'sb.phoneSetup'

/** Chrome on Android offers its own install prompt; keep it for the Install button. */
type InstallPrompt = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }
let deferred: InstallPrompt | null = null
const waiting = new Set<() => void>()
if (typeof window !== 'undefined')
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferred = e as InstallPrompt
    for (const f of waiting) f()
  })

/**
 * The top of the phone's line list: first "add to Home Screen" (full screen, and on iPhone the only
 * way to get notifications), then "turn on notifications". Each can be put away for good.
 */
export function PhoneSetup() {
  const hasPush = useStore((s) => !!s.hub?.push)
  const [step, setStep] = useState<'install' | 'notify' | null>(null)
  const [canPrompt, setCanPrompt] = useState(!!deferred)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const f = (): void => setCanPrompt(true)
    waiting.add(f)
    return () => void waiting.delete(f)
  }, [])

  useEffect(() => {
    const gone = (localStorage.getItem(DISMISSED) ?? '').split(',')
    const support = pushSupport()
    if (support === 'install' && !gone.includes('install')) return setStep('install')
    if (!isStandalone && canPrompt && !gone.includes('install')) return setStep('install')
    if (support !== 'ready' || !hasPush || gone.includes('notify') || Notification.permission === 'denied') return setStep(null)
    void currentSubscription().then((sub) => setStep(sub && Notification.permission === 'granted' ? null : 'notify'))
  }, [canPrompt, hasPush])

  const dismiss = (): void => {
    const gone = new Set((localStorage.getItem(DISMISSED) ?? '').split(',').filter(Boolean))
    gone.add(step!)
    localStorage.setItem(DISMISSED, [...gone].join(','))
    setStep(null)
  }

  const turnOn = async (): Promise<void> => {
    setBusy(true)
    const err = await enablePush()
    setBusy(false)
    if (err) return toast(err, 'error')
    if (Notification.permission === 'granted') {
      toast('Notifications are on. You’ll hear about lines that need you.')
      setStep(null)
    }
  }

  return (
    <AnimatePresence initial={false}>
      {step && (
        <motion.section
          key={step}
          aria-label={step === 'install' ? 'Add Switchboard to your Home Screen' : 'Turn on notifications'}
          className="relative mb-4 rounded-[16px] bg-raise px-5 py-5 shadow-[inset_0_0_0_1px_var(--color-rail-2)]"
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, height: 0, marginBottom: 0, paddingTop: 0, paddingBottom: 0 }}
          transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
        >
          <button className="icon-btn absolute top-2 right-2 !h-11 !w-11" aria-label="Not now" onClick={dismiss}>
            <X size={16} />
          </button>
          {step === 'install' ? (
            <>
              <h2 className="pr-8 text-[1rem] font-semibold tracking-[-0.01em]">Add Switchboard to your Home Screen</h2>
              <p className="mt-1.5 text-[0.84375rem] leading-relaxed text-fog">
                It opens full screen, like an app{isIos ? ', and it’s the only way an iPhone lets Switchboard notify you' : ''}.
              </p>
              {isIos ? (
                <ol className="mt-4 flex flex-col gap-3 text-[0.875rem]">
                  <li className="flex items-center gap-3">
                    <span className="grid h-8 w-8 flex-none place-items-center rounded-[9px] bg-raise-2 text-chalk">
                      <Share size={16} aria-hidden />
                    </span>
                    <span>
                      Tap <span className="font-medium">Share</span> in Safari’s toolbar
                    </span>
                  </li>
                  <li className="flex items-center gap-3">
                    <span className="grid h-8 w-8 flex-none place-items-center rounded-[9px] bg-raise-2 text-chalk">
                      <SquarePlus size={16} aria-hidden />
                    </span>
                    <span>
                      Choose <span className="font-medium">Add to Home Screen</span>, then <span className="font-medium">Add</span>
                    </span>
                  </li>
                </ol>
              ) : (
                <button
                  className="btn btn-primary mt-4 !h-11 w-full !rounded-[12px]"
                  onClick={() =>
                    void deferred?.prompt().then(() => {
                      deferred = null
                      setCanPrompt(false)
                      setStep(null)
                    })
                  }
                >
                  <Download size={16} /> Install Switchboard
                </button>
              )}
              {isIos && <p className="mt-4 text-[0.78125rem] leading-relaxed text-smoke">Then open it from your Home Screen. It stays paired with this computer.</p>}
            </>
          ) : (
            <>
              <h2 className="pr-8 text-[1rem] font-semibold tracking-[-0.01em]">Know when a line needs you</h2>
              <p className="mt-1.5 text-[0.84375rem] leading-relaxed text-fog">Approvals, questions and finished work reach this phone even when Switchboard is closed.</p>
              <button className="btn btn-primary mt-4 !h-11 w-full !rounded-[12px]" disabled={busy} onClick={() => void turnOn()}>
                <Bell size={16} /> {busy ? 'Turning on…' : 'Turn on notifications'}
              </button>
            </>
          )}
        </motion.section>
      )}
    </AnimatePresence>
  )
}
