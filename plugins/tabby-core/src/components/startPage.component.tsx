/* eslint-disable solid/no-innerhtml -- command icons are SVG markup supplied by command providers (plugin code) */
import { createSignal, For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { firstBy } from 'thenby'
import { useService } from '../di'
import { Button, List, listItemClass, useTranslate } from '../ui'
import { HomeBaseService } from '../services/homeBase.service'
import { CommandService } from '../services/commands.service'
import { Command, CommandLocation } from '../api/commands'
import '../ui/elements'
import './startPage.component.scss'

/**
 * Port of `<start-page>`: shown in place of the tab content while no tab is
 * open. Lists the start page commands (new terminal, profiles, settings, ...).
 */
export function StartPage (props: { class?: string }): JSX.Element {
    const homeBase = useService(HomeBaseService)
    const commandService = useService(CommandService)
    const t = useTranslate()
    const [commands, setCommands] = createSignal<Command[]>([])

    commandService.getCommands({}).then(all => {
        setCommands(all
            .filter(x => x.locations.includes(CommandLocation.StartPage))
            .sort(firstBy(x => x.weight ?? 0)))
    }).catch(error => console.error('Could not load start page commands:', error))

    return <start-page class={props.class}>
        <div class='tw:my-auto'>
            <div class='tabby-logo' />
            <h1 class='tabby-title'>Tabby<sup>α</sup></h1>

            <List class='tw:mb-6'>
                <For each={commands()}>{command =>
                    <a class={listItemClass({ action: true }, 'start-page-command tw:py-4')} onClick={() => command.run?.()}>
                        <div class='tw:flex tw:self-center' innerHTML={command.icon ?? ''} />
                        <span>{command.label}</span>
                    </a>
                }</For>
            </List>
        </div>

        <footer class='tw:flex tw:items-center'>
            <div class='tw:flex tw:me-auto'>
                <Button variant='link' onClick={() => homeBase.openGitHub()}>
                    <i class='nf nf-fa-github' />
                    <span>GitHub</span>
                </Button>
                <Button variant='link' onClick={() => homeBase.reportBug()}>
                    <i class='nf nf-fa-bug' />
                    <span>{t('Report a problem')}</span>
                </Button>
            </div>
            <div class='selectable no-drag tw:text-sm'>
                {t('Version: {version}', { version: homeBase.appVersion })}
            </div>
        </footer>
    </start-page>
}
