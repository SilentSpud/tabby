/* eslint-disable solid/no-innerhtml -- command icons are SVG markup supplied by command providers (plugin code) */
import { createSignal, For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { firstBy } from 'thenby'
import { useService } from '../di'
import { useTranslate } from '../ui'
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
        <div class='mt-auto mb-auto'>
            <div class='tabby-logo' />
            <h1 class='tabby-title'>Tabby<sup>α</sup></h1>

            <div class='list-group mb-4'>
                <For each={commands()}>{command =>
                    <a class='list-group-item list-group-item-action d-flex pt-3 pb-3' onClick={() => command.run?.()}>
                        <div class='d-flex align-self-center' innerHTML={command.icon ?? ''} />
                        <span>{command.label}</span>
                    </a>
                }</For>
            </div>
        </div>

        <footer class='d-flex align-items-center'>
            <div class='btn-group me-auto'>
                <button class='btn btn-link' onClick={() => homeBase.openGitHub()}>
                    <i class='nf nf-fa-github' />
                    <span>GitHub</span>
                </button>
                <button class='btn btn-link' onClick={() => homeBase.reportBug()}>
                    <i class='nf nf-fa-bug' />
                    <span>{t('Report a problem')}</span>
                </button>
            </div>
            <div class='form-control-static selectable no-drag'>
                {t('Version: {version}', { version: homeBase.appVersion })}
            </div>
        </footer>
    </start-page>
}
