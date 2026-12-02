import { clsx, type ClassValue } from 'clsx'
import { twMerge } from 'tailwind-merge'

/** Join class names, letting later Tailwind classes win (shadcn/ui's `cn`). */
export const cn = (...inputs: ClassValue[]): string => twMerge(clsx(inputs))
