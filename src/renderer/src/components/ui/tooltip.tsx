import * as React from 'react'
import { Tooltip as TooltipPrimitive } from 'radix-ui'
import { cn } from '@/lib/utils'

/**
 * shadcn/ui's Tooltip (Radix), dressed like the app's menus: the raised surface, a thin outline and
 * the same quick ease-out in, quicker out (`.sb-tooltip` in styles.css; Settings → Motion → Tooltips).
 * Shows on hover after a short wait and at once on keyboard focus; Escape hides it. Never on touch:
 * Radix ignores touch pointers, so a tap on a phone just presses the button.
 *
 * Mostly through `Tip`: `<Tip label="Close"><button aria-label="Close">…</button></Tip>`. The label is
 * shown, not named: an icon-only control keeps its own `aria-label`.
 */
function TooltipProvider({ delayDuration = 400, skipDelayDuration = 300, ...props }: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return <TooltipPrimitive.Provider data-slot="tooltip-provider" delayDuration={delayDuration} skipDelayDuration={skipDelayDuration} {...props} />
}

function Tooltip({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  return <TooltipPrimitive.Root data-slot="tooltip" {...props} />
}

function TooltipTrigger({ ...props }: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  return <TooltipPrimitive.Trigger data-slot="tooltip-trigger" {...props} />
}

type ContentProps = React.ComponentProps<typeof TooltipPrimitive.Content> & {
  /** Where the tooltip is put: the fullscreen element when something is fullscreen (body portals don't show there). */
  container?: React.ComponentProps<typeof TooltipPrimitive.Portal>['container']
}

// z-[70]: above toasts (60) and the remote screen viewer (55).
function TooltipContent({ className, sideOffset = 6, container, children, ...props }: ContentProps) {
  // Read when it opens (Tip re-renders then): in fullscreen only the fullscreen element is drawn.
  const into = container ?? (typeof document !== 'undefined' ? document.fullscreenElement : null) ?? undefined
  return (
    <TooltipPrimitive.Portal container={into}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={8}
        className={cn('sb-tooltip z-[70] w-fit max-w-[280px] rounded-[8px] bg-raise px-2.5 py-1.5 text-meta leading-snug whitespace-pre-line text-chalk shadow-[0_0_0_1px_var(--color-rail-2),var(--sb-shadow)]', className)}
        {...props}
      >
        {children}
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

type TipProps = {
  /** What it says. Nothing (empty, null, false) = no tooltip, the child as it is. */
  label: React.ReactNode
  /** One element that takes a ref and pointer/focus handlers: a button, a link, a span. */
  children: React.ReactElement
  side?: React.ComponentProps<typeof TooltipPrimitive.Content>['side']
  align?: React.ComponentProps<typeof TooltipPrimitive.Content>['align']
  container?: ContentProps['container']
}

/**
 * A tooltip around one control. Replaces `title=`. The control is always inside the same tree, with
 * or without a label, so a label that comes and goes never remounts it (focus and pointer capture stay).
 */
function Tip({ label, children, side, align, container }: TipProps) {
  const [open, setOpen] = React.useState(false)
  const has = !(label === undefined || label === null || label === false || label === '')
  return (
    <Tooltip open={open && has} onOpenChange={setOpen}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {has && (
        <TooltipContent side={side} align={align} container={container}>
          {label}
        </TooltipContent>
      )}
    </Tooltip>
  )
}

export { Tip, Tooltip, TooltipTrigger, TooltipContent, TooltipProvider }
