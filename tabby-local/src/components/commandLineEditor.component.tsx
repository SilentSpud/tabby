import * as shellQuote from 'shell-quote'
import { For, Show, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { tooltip, useTranslate } from 'tabby-core'
import type { SessionOptions } from '../api'

export interface CommandLineEditorProps {
    /** Read side (`profile.options` of the editor's store) */
    options: SessionOptions
    /** Write side: applies a draft update to `options` */
    update: (fn: (draft: SessionOptions) => void) => void
    /** Start with program + argument fields instead of one command line */
    argvMode?: boolean
}

export function quoteCommandLine (options: Pick<SessionOptions, 'command' | 'args'>): string {
    return shellQuote.quote([options.command, ...options.args ?? []])
}

export function parseCommandLine (command: string): { command: string, args: string[] } {
    const args = shellQuote.parse(command).filter((x): x is string => typeof x === 'string')
    return { command: args[0] ?? '', args: args.slice(1) }
}

/** Edits a shell's command and arguments, as one line or one field per argument (was `command-line-editor`) */
export function CommandLineEditor (props: CommandLineEditorProps): JSX.Element {
    const t = useTranslate()
    const [argvMode, setArgvMode] = createSignal(untrack(() => props.argvMode ?? false))
    const [command, setCommand] = createSignal(untrack(() => quoteCommandLine(props.options)))

    const switchToCommand = () => {
        setCommand(quoteCommandLine(props.options))
        setArgvMode(false)
    }

    return <div class='command-line-editor'>
        <Show when={!argvMode()}>
            <div class='mb-3'>
                <label>{t('Command line')}</label>
                <div class='input-group'>
                    <a
                        class='input-group-text text-decoration-none'
                        href='#'
                        ref={tooltip('Split into unescaped arguments')}
                        onClick={e => { e.preventDefault(); setArgvMode(true) }}
                    >
                        <i class='nf nf-fw nf-fa-caret_right' />
                    </a>
                    <input
                        class='form-control text-monospace'
                        value={command()}
                        onInput={e => {
                            const value = e.currentTarget.value
                            setCommand(value)
                            const parsed = parseCommandLine(value)
                            props.update(o => {
                                o.command = parsed.command
                                o.args = parsed.args
                            })
                        }}
                    />
                </div>
            </div>
        </Show>

        <Show when={argvMode()}>
            <div class='mb-3'>
                <label>{t('Program')}</label>
                <div class='input-group'>
                    <a
                        class='input-group-text text-decoration-none'
                        href='#'
                        ref={tooltip('Combine into a single escaped command')}
                        onClick={e => { e.preventDefault(); switchToCommand() }}
                    >
                        <i class='nf nf-fw nf-fa-caret_down' />
                    </a>
                    <input
                        class='form-control text-monospace'
                        type='text'
                        value={props.options.command}
                        onInput={e => {
                            const value = e.currentTarget.value
                            props.update(o => { o.command = value })
                        }}
                    />
                </div>
            </div>

            <div class='mb-3'>
                <label>{t('Arguments')}</label>
                <For each={props.options.args ?? []} keyed={false}>{(arg, i) =>
                    <div class='input-group'>
                        <input
                            class='form-control text-monospace'
                            type='text'
                            value={arg()}
                            onInput={e => {
                                const value = e.currentTarget.value
                                props.update(o => { o.args[i] = value })
                            }}
                        />
                        <button class='btn btn-secondary' onClick={() => props.update(o => { o.args.splice(i, 1) })}>
                            <i class='nf nf-fw nf-fa-trash' />
                        </button>
                    </div>
                }</For>
                <div class='mt-2'>
                    <button class='btn btn-secondary' onClick={() => props.update(o => {
                        o.args ??= []
                        o.args.push('')
                    })}>
                        <i class='nf nf-fa-plus me-2' />
                        <span>{t('Add')}</span>
                    </button>
                </div>
            </div>
        </Show>
    </div>
}
