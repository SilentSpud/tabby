import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

const twMerge = extendTailwindMerge({ prefix: 'tw' })

/** SolidUI's `cn`: joins classes and lets a later Tailwind class override an earlier one */
export function cn (...inputs: ClassValue[]): string {
    return twMerge(clsx(inputs))
}
