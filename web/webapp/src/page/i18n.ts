// The pages' text: `locales/en.json`, overridden by the locale the server negotiated and wrote into `<html lang>`
// (crates/server/src/ui/locale.rs). Changing it reloads the page, so nothing here is reactive.
import en from './locales/en.json'

type Tree = { [key: string]: string | Tree }
type Paths<T> = { [K in keyof T & string]: T[K] extends string ? K : `${K}.${Paths<T[K]>}` }[keyof T & string]
export type Key = Paths<typeof en>

const translations = import.meta.glob<Tree>(['./locales/*.json', '!./locales/en.json'], { import: 'default' })
let translated: Tree = {}

/** The locale this page is in */
export const locale = () => document.documentElement.lang

/** Loads the page's translations; English until then, and for whatever they leave out. */
export async function loadTranslations (code = locale()) {
    translated = await translations[`./locales/${code}.json`]?.().catch(() => undefined) ?? {}
}

function lookup (tree: Tree, key: string) {
    let node: string | Tree | undefined = tree
    for (const part of key.split('.')) {
        node = typeof node === 'object' ? node[part] : undefined
    }
    return typeof node === 'string' ? node : undefined
}

/** A UI string, with each `%{name}` filled in from `params` */
export function tr (key: Key, params: Record<string, string | number> = {}) {
    const text = lookup(translated, key) ?? lookup(en, key) ?? key
    return text.replace(/%\{(\w+)\}/g, (mark, name) => String(params[name] ?? mark))
}

/** The text before and after `%{name}`, for wrapping that part in markup */
export function around (key: Key, name: string): [string, string] {
    const [before, after = ''] = tr(key).split(`%{${name}}`)
    return [before, after]
}
