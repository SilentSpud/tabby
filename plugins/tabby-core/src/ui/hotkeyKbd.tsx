import { For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Kbd, KbdGroup } from './solidui/kbd'
import { cn } from './solidui/utils'

/** The keys of a keystroke: `Ctrl-Shift-T` → `Ctrl`, `Shift`, `T`; `Ctrl--` is Ctrl and Minus */
export function splitKeystroke (stroke: string): string[] {
    const parts = stroke.split('-')
    const keys: string[] = []
    for (let i = 0; i < parts.length; i++) {
        if (parts[i]) {
            keys.push(parts[i])
        } else if (parts[i + 1] === '') {
            keys.push('-')
            i++
        }
    }
    return keys
}

/** Props of `KeystrokeKbd` */
export interface KeystrokeKbdProps {
    stroke: string
    class?: string
    /** Classes of each key */
    keyClass?: string
}

/** One keystroke: a Kbd per key, grouped */
export function KeystrokeKbd (props: KeystrokeKbdProps): JSX.Element {
    return <KbdGroup class={cn('stroke', props.class)} aria-label={props.stroke}>
        <For each={splitKeystroke(props.stroke)}>{key => <Kbd class={props.keyClass}>{key}</Kbd>}</For>
    </KbdGroup>
}

/** Props of `HotkeyKbd` */
export interface HotkeyKbdProps {
    strokes: string[]
    class?: string
    strokeClass?: string
    keyClass?: string
}

/** A hotkey: its keystrokes in order, each a group of keys */
export function HotkeyKbd (props: HotkeyKbdProps): JSX.Element {
    return <span class={cn('tw:inline-flex tw:flex-wrap tw:items-center tw:gap-2', props.class)}>
        <For each={props.strokes}>{stroke => <KeystrokeKbd stroke={stroke} class={props.strokeClass} keyClass={props.keyClass} />}</For>
    </span>
}
