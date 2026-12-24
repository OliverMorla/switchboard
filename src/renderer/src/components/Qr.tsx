import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { MotionGroup } from './ui/motion'
import { Copy, ExternalLink, QrCode as QrIcon } from 'lucide-react'
import QRCode from 'qrcode'
import { openLink } from '@/lib/browser'
import { toast } from '@/lib/store'
import { Tip } from './ui/tooltip'

/** A QR code for a link: dark on white with a quiet zone, so phones read it in either theme. */
export function QrCode({ text, size = 168 }: { text: string; size?: number }) {
  const [svg, setSvg] = useState('')
  useEffect(() => {
    let live = true
    void QRCode.toString(text, { type: 'svg', margin: 2, errorCorrectionLevel: 'M', color: { dark: '#0a0a0a', light: '#ffffff' } }).then((s) => live && setSvg(s))
    return () => {
      live = false
    }
  }, [text])
  return (
    <div
      role="img"
      aria-label={`QR code for ${text}`}
      className="overflow-hidden rounded-[10px] bg-white shadow-[0_0_0_1px_var(--color-rail)] [&>svg]:block [&>svg]:h-full [&>svg]:w-full"
      style={{ width: size, height: size }}
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}

/** A link with its QR code, Copy and Open: for opening something on your phone. */
export function QrCard({ url, title, hint }: { url: string; title?: string; hint?: string }) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      {title && <div className="text-ui font-medium text-chalk">{title}</div>}
      <QrCode text={url} />
      <div className="max-w-[240px] truncate font-[family-name:var(--font-term)] text-tag text-smoke" title={url}>
        {url}
      </div>
      {hint && <p className="max-w-[240px] text-meta leading-relaxed text-smoke">{hint}</p>}
      <div className="flex gap-1.5">
        <button
          className="btn !h-7 !text-meta"
          onClick={() => void navigator.clipboard?.writeText(url).then(() => toast('Link copied'), () => toast('Couldn’t copy the link', 'error'))}
        >
          <Copy size={12} /> Copy
        </button>
        <button className="btn !h-7 !text-meta" onClick={() => openLink(url)}>
          <ExternalLink size={12} /> Open
        </button>
      </div>
    </div>
  )
}

/** A small QR button that opens a popover card. */
export function QrPopover({ url, title, hint, label }: { url: string; title?: string; hint?: string; label?: string }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const off = (e: MouseEvent | KeyboardEvent): void => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !box.current?.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', off)
    window.addEventListener('keydown', off)
    return () => {
      window.removeEventListener('mousedown', off)
      window.removeEventListener('keydown', off)
    }
  }, [open])
  return (
    <div className="relative" ref={box}>
      <Tip label={label ?? 'Show QR code'}>
        <button className="icon-btn" aria-label={label ?? 'Show QR code'} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          <QrIcon size={14} />
        </button>
      </Tip>
      <MotionGroup group="overlays">
        <AnimatePresence>
          {open && (
            <m.div
              data-pop
              className="absolute top-full right-0 z-30 mt-1.5 rounded-[14px] bg-panel p-4 shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow-lg)]"
              initial={{ opacity: 0, y: -4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, transition: { duration: 0.12 } }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              <QrCard url={url} title={title} hint={hint} />
            </m.div>
          )}
        </AnimatePresence>
      </MotionGroup>
    </div>
  )
}
