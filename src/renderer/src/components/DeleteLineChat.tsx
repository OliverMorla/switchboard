import { useRef } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { chatOfLine } from '@/lib/lineChat'
import { useStore } from '@/lib/store'
import { useTabTrap } from '@/lib/tabTrap'
import { DeleteChat } from './DeleteChat'

const close = (): void => useStore.setState({ deleteChatOf: null })

/** Delete the chat in a line for good, from the line's own menu. The line goes with it. */
export function DeleteLineChat() {
  const s = useStore((st) => st.deleteChatOf)
  const chat = s && chatOfLine(s)
  return (
    <AnimatePresence>
      {chat && (
        <motion.div
          className="fixed inset-0 z-40 flex items-stretch justify-center bg-[var(--sb-overlay)] backdrop-blur-[2px] sm:items-start sm:p-8 sm:pt-[12vh]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          onMouseDown={(e) => e.target === e.currentTarget && close()}
        >
          <Box>
            <DeleteChat chat={{ ...chat, title: s.title }} close={close} />
          </Box>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function Box({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useTabTrap(ref)
  return (
    <motion.div
      ref={ref}
      role="dialog"
      aria-modal="true"
      aria-label="Delete chat for good"
      className="flex w-full max-w-[600px] flex-col overflow-hidden bg-panel pt-[env(safe-area-inset-top)] shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)] sm:max-h-[76vh] sm:rounded-[16px] sm:pt-0"
      initial={{ opacity: 0, scale: 0.985, y: 8 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.99, transition: { duration: 0.12 } }}
      transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
    >
      {children}
    </motion.div>
  )
}
