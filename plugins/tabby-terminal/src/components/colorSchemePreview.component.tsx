import { Show } from 'solid-js'
import type { JSX } from '@solidjs/web'
import { ConfigService, TerminalColorScheme, getCSSFontFamily, useService } from 'tabby-core'
import './colorSchemePreview.component.scss'

export interface ColorSchemePreviewProps {
    scheme: TerminalColorScheme
    /** Bigger, with the configured font size and extra lines (CJK, symlink, Powerline) */
    fontPreview?: boolean
    class?: string
}

/** A fake `ls` in the given color scheme and the configured terminal font (was `color-scheme-preview`) */
export function ColorSchemePreview (props: ColorSchemePreviewProps): JSX.Element {
    const config = useService(ConfigService)
    const terminal = () => config.store.terminal
    const c = (index: number) => props.scheme.colors[index]
    const bold = () => terminal().fontWeightBold

    return <div class={['color-scheme-preview', props.class]}>
        <div
            class='preview'
            style={{
                'font-family': getCSSFontFamily(config.store),
                'font-size': `${props.fontPreview ? terminal().fontSize : 11}px`,
                'font-weight': terminal().fontWeight,
                'background-color': props.scheme.background,
                color: props.scheme.foreground,
                'font-feature-settings': terminal().ligatures ? '"liga" 1' : '"liga" 0',
                'font-variant-ligatures': terminal().ligatures ? 'initial' : 'none',
            }}
        >
            <div>
                <span style={{ color: c(2) }}>john</span>
                <span style={{ color: c(6) }}>@</span>
                <span style={{ color: c(4) }}>doe-pc</span>
                <strong style={{ color: c(1), 'font-weight': bold() }}>$</strong>
                <span> ls</span>
                <span style={{ 'background-color': props.scheme.cursor }}>{' '}</span>
            </div>
            <div>
                <span>-rwxr-xr-x 1 root</span>
                <strong style={{ color: c(3), 'font-weight': bold() }}> Documents</strong>
            </div>
            <div>
                <span>-rwxr-xr-x 1 root{' '}</span>
                <strong style={{ color: c(0), background: c(2), 'font-weight': bold() }}>Downloads</strong>
            </div>
            <div>
                <span>-rwxr-xr-x 1 root{' '}</span>
                <strong style={{ color: c(0), background: c(8), 'font-weight': bold() }}>Pictures</strong>
            </div>
            <div>
                <span>-rwxr-xr-x 1 root</span>
                <strong style={{ color: c(12), 'font-weight': bold() }}> Music</strong>
            </div>
            <Show when={props.fontPreview}>
                <div>
                    <span>-rwxr-xr-x 1 root</span>
                    <span style={{ color: c(2) }}> 実行可能ファイル</span>
                </div>
                <div>
                    <span>-rwxr-xr-x 1 root</span>
                    <span style={{ color: c(6) }}> sym</span>
                    <span> -&gt;</span>
                    <span style={{ color: c(1) }}> link</span>
                </div>
                <div>
                    <span>
                        <strong style={{ 'font-weight': bold() }}>Icons:</strong>
                        <span>{' \ue5fe \ue706 \ue727'}</span>
                    </span>
                    <span>
                        <span>{'  '}</span>
                        <span style={{ 'background-color': c(1), color: c(0) }}>{'\ue0b0 Powerline\u00a0'}</span>
                        <span style={{ color: c(1) }}>{'\ue0b0'}</span>
                    </span>
                </div>
            </Show>
        </div>
    </div>
}
