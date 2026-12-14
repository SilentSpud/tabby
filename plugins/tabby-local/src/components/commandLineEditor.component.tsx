import * as shellQuote from 'shell-quote'
import { For, Show, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, Input, InputGroup, Label, tooltip, useTranslate } from 'tabby-core'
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
            <div class='tw:mb-4'>
                <Label class='tw:block tw:mb-1.5'>{t('Command line')}</Label>
                <InputGroup>
                    <Button
                        variant='outline'
                        class='tw:bg-accent tw:text-muted-foreground'
                        ref={tooltip('Split into unescaped arguments')}
                        onClick={() => setArgvMode(true)}
                    >
                        <i class='nf nf-fw nf-fa-caret_right' />
                    </Button>
                    <Input
                        class='tw:font-mono'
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
                </InputGroup>
            </div>
        </Show>

        <Show when={argvMode()}>
            <div class='tw:mb-4'>
                <Label class='tw:block tw:mb-1.5'>{t('Program')}</Label>
                <InputGroup>
                    <Button
                        variant='outline'
                        class='tw:bg-accent tw:text-muted-foreground'
                        ref={tooltip('Combine into a single escaped command')}
                        onClick={() => switchToCommand()}
                    >
                        <i class='nf nf-fw nf-fa-caret_down' />
                    </Button>
                    <Input
                        class='tw:font-mono'
                        type='text'
                        value={props.options.command}
                        onInput={e => {
                            const value = e.currentTarget.value
                            props.update(o => { o.command = value })
                        }}
                    />
                </InputGroup>
            </div>

            <div class='tw:mb-4'>
                <Label class='tw:block tw:mb-1.5'>{t('Arguments')}</Label>
                <For each={props.options.args ?? []} keyed={false}>{(arg, i) =>
                    <InputGroup>
                        <Input
                            class='tw:font-mono'
                            type='text'
                            value={arg()}
                            onInput={e => {
                                const value = e.currentTarget.value
                                props.update(o => { o.args[i] = value })
                            }}
                        />
                        <Button variant='secondary' onClick={() => props.update(o => { o.args.splice(i, 1) })}>
                            <i class='nf nf-fw nf-fa-trash' />
                        </Button>
                    </InputGroup>
                }</For>
                <div class='tw:mt-2'>
                    <Button variant='secondary' onClick={() => props.update(o => {
                        o.args ??= []
                        o.args.push('')
                    })}>
                        <i class='nf nf-fa-plus' />
                        <span>{t('Add')}</span>
                    </Button>
                </div>
            </div>
        </Show>
    </div>
}
