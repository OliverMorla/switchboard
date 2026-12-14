/**
 * How bright a working lamp is for an output level (0..1), in five steps. The hub reports levels five
 * times a second, and each change the eye can't tell from the last would still redraw the window.
 */
export const workingGlow = (level: number): number => Math.max(0.5, Math.min(1, 0.45 + lampStep(level) * 0.6))

export const lampStep = (level: number): number => Math.round(Math.min(1, Math.max(0, level)) * 4) / 4
