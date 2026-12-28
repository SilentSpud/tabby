/** One row of the fuzzy picker shown by the selector service; `result` is what the pick resolves to. */
export interface SelectorOption<T> {
    name: string
    description?: string
    group?: string
    result?: T
    icon?: string
    freeInputPattern?: string
    freeInputEquivalent?: string
    color?: string
    weight?: number
    /** Called when the option is chosen; receives the typed text for free input options. */
    callback?: (string?) => void
}
