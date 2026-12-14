import { For } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { LinkConfirmationService, NativeSelect, useService, useTranslate, type LinkAction, type LinkConfirmation } from 'tabby-core'
import { FormLine, SettingsHeading } from './settingsForm'

/**
 * Settings > Application > "tabby:// links": what each kind of link may do without asking
 * (`linkConfirmations`), where "Don't ask again" answers can be taken back
 */
export function LinkConfirmationSettings (): JSX.Element {
    const t = useTranslate()
    const links = useService(LinkConfirmationService)

    // Functions, so that the text follows a language change
    const rows: { action: LinkAction, title: () => string, description: () => string }[] = [
        { action: 'open', title: () => t('Open a folder in a terminal'), description: () => 'tabby://open' },
        { action: 'profile', title: () => t('Open a profile'), description: () => 'tabby://profile' },
        { action: 'recent', title: () => t('Open a recent profile'), description: () => 'tabby://recent' },
        { action: 'quickConnect', title: () => t('Quick connect to a host'), description: () => 'tabby://quickConnect' },
        { action: 'run', title: () => t('Run a command'), description: () => t('tabby://run links always ask; this also applies to "tabby run" on the command line') },
        { action: 'paste', title: () => t('Paste text into the terminal'), description: () => t('tabby://paste links always ask; this also applies to "tabby paste" on the command line') },
    ]

    return <>
        <SettingsHeading>{t('tabby:// links')}</SettingsHeading>
        <p class='tw:text-muted-foreground'>{t('Any web page can open a tabby:// link. Choose what each kind of link may do; "Don\'t ask again" in the prompt changes these.')}</p>
        <For each={rows}>{row =>
            <FormLine title={row.title()} description={row.description()}>
                <NativeSelect
                    data-testid={`link-confirmation-${row.action}`}
                    onChange={e => links.set(row.action, e.currentTarget.value as LinkConfirmation)}
                >
                    <option value='ask' selected={links.get(row.action) === 'ask'}>{t('Ask')}</option>
                    <option value='allow' selected={links.get(row.action) === 'allow'}>{t('Allow')}</option>
                    <option value='deny' selected={links.get(row.action) === 'deny'}>{t('Block')}</option>
                </NativeSelect>
            </FormLine>
        }</For>
    </>
}
