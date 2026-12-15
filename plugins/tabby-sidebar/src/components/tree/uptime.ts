import type { TranslateService } from 'tabby-core'

/** `42 s`, `12 min`, `3 h 05`, `2 d 4 h`: a row's age, coarser as it grows since it is read at a glance */
export function formatUptime (ms: number, translate: TranslateService): string {
    const seconds = Math.max(0, Math.floor(ms / 1000))
    if (seconds < 60) {
        return `${seconds} s`
    }
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) {
        return `${minutes} min`
    }
    const hours = Math.floor(minutes / 60)
    if (hours < 24) {
        return `${hours} h ${String(minutes % 60).padStart(2, '0')}`
    }
    // Only the day unit is language-bound
    return translate.instant('{d} d {h} h', { d: Math.floor(hours / 24), h: hours % 24 })
}

/** `1m 47s`, `3h 05m`, `2d 04h`: the tooltip's form, to the second, read only while hovering */
export function formatUptimePrecise (ms: number|null, translate: TranslateService): string {
    if (ms === null) {
        return ''
    }
    const seconds = Math.max(0, Math.floor(ms / 1000))
    if (seconds < 60) {
        return `${seconds}s`
    }
    const minutes = Math.floor(seconds / 60)
    if (minutes < 60) {
        return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`
    }
    const hours = Math.floor(minutes / 60)
    if (hours < 24) {
        return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
    }
    return translate.instant('{d}d {h}h', { d: Math.floor(hours / 24), h: String(hours % 24).padStart(2, '0') })
}
