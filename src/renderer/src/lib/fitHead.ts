import { useLayoutEffect, type RefObject } from 'react'

/** A title longer than this may be cut off; a shorter one is always whole. */
const ROOM = 140
/** How many steps styles.css has under `.pane-head[data-tight~=…]`. */
export const STEPS = 8

/**
 * Keeps a line's title readable in its header. What else is there varies (ports, usage, branch…), so
 * no fixed width works: it measures, and takes one more thing out until the title has its room.
 */
export function fitHead(head: HTMLElement): void {
  const fits = (): boolean => {
    const title = head.querySelector<HTMLElement>('[data-title]')
    const left = head.querySelector<HTMLElement>('[data-head-left]')
    if (!left) return true
    return title ? title.clientWidth >= Math.min(title.scrollWidth, ROOM) : left.scrollWidth <= left.clientWidth + 1
  }
  let steps = ''
  head.dataset.tight = steps
  for (let i = 1; i <= STEPS && !fits(); i++) {
    steps += ` ${i}`
    head.dataset.tight = steps
  }
}

export function useFitHead(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const head = ref.current
    if (!head) return
    const fit = (): void => fitHead(head)
    fit()
    // Widths change with the pane, with what's in the header, and once when the fonts arrive.
    const size = new ResizeObserver(fit)
    const content = new MutationObserver(fit)
    size.observe(head)
    content.observe(head, { childList: true, characterData: true, subtree: true })
    void document.fonts.ready.then(fit)
    return () => (size.disconnect(), content.disconnect())
  }, [ref])
}
