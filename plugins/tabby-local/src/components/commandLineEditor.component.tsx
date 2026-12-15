import * as shellQuote from 'shell-quote'
import { For, Show, createSignal, untrack } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { Button, Input, InputGroup, Label, PathInput, ToggleGroup, useTranslate } from 'tabby-core'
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

    const setCommandLine = (value: string) => {
        setCommand(value)
        const parsed = parseCommandLine(value)
        props.update(o => {
            o.command = parsed.command
            o.args = parsed.args
        })
    }

    const switchToCommand = () => {
        setCommand(quoteCommandLine(props.options))
        setArgvMode(false)
    }

    // A mode switch, not a disclosure: both modes edit the same command and replace each other
    const setMode = (split: boolean) => split ? setArgvMode(true) : switchToCommand()

    return <div class='command-line-editor'>
        <div class='tw:mb-1.5 tw:flex tw:items-center tw:gap-2'>
            <Label>{argvMode() ? t('Program') : t('Command line')}</Label>
            <ToggleGroup
                class='command-line-mode tw:ms-auto'
                aria-label={t('Command line format')}
                value={argvMode()}
                options={[
                    { value: false, label: t('Single line') },
                    { value: true, label: t('Separate arguments') },
                ]}
                onChange={setMode}
            />
        </div>

        <Show when={!argvMode()}>
            <PathInput
                mode='file'
                class='tw:mb-4'
                inputClass='tw:font-mono'
                aria-label={t('Command line')}
                value={command()}
                defaultPath={props.options.command}
                onInput={setCommandLine}
                // Swaps the program and keeps the arguments
                onPick={path => setCommandLine(quoteCommandLine({ command: path, args: props.options.args }))}
            />
        </Show>

        <Show when={argvMode()}>
            <PathInput
                mode='file'
                class='tw:mb-4'
                inputClass='tw:font-mono'
                aria-label={t('Program')}
                value={props.options.command}
                onInput={value => props.update(o => { o.command = value })}
            />

            <div class='tw:mb-4'>
                <Label class='tw:block tw:mb-1.5'>{t('Arguments')}</Label>
                <div class='tw:flex tw:flex-col tw:gap-2'>
                    <For each={props.options.args ?? []} keyed={false}>{(arg, i) =>
                        <InputGroup>
                            <Input
                                class='tw:font-mono'
                                value={arg()}
                                onInput={e => {
                                    const value = e.currentTarget.value
                                    props.update(o => { o.args[i] = value })
                                }}
                            />
                            <Button variant='secondary' size='icon' title={t('Remove')} aria-label={t('Remove')} onClick={() => props.update(o => { o.args.splice(i, 1) })}>
                                <i class='nf nf-fw nf-fa-trash' />
                            </Button>
                        </InputGroup>
                    }</For>
                </div>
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
