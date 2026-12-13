/** Same shape as `TerminalColorScheme` in tabby-terminal */
export interface ParsedColorScheme {
    name: string
    foreground: string
    background: string
    cursor: string
    colors: string[]
}

/**
 * Parses an Xresources colour scheme (`*.color0: #000000`, with optional
 * `#define NAME value` variables), as found in `schemes/`.
 */
export function parseXresourcesScheme (name: string, content: string): ParsedColorScheme {
    const lines = content.split('\n')

    const variables: Record<string, string> = {}
    lines
        .filter(x => x.startsWith('#define'))
        .map(x => x.split(' ').map(v => v.trim()))
        .forEach(([_, variableName, variableValue]) => {
            variables[variableName] = variableValue
        })

    const values: Record<string, string> = {}
    lines
        .filter(x => x.startsWith('*.'))
        .map(x => x.substring(2))
        .map(x => x.split(':').map(v => v.trim()))
        .forEach(([key, value]) => {
            values[key] = variables[value] ? variables[value] : value
        })

    const colors: string[] = []
    let colorIndex = 0
    while (values[`color${colorIndex}`]) {
        colors.push(values[`color${colorIndex}`])
        colorIndex++
    }

    return {
        name: name.trim(),
        foreground: values.foreground,
        background: values.background,
        cursor: values.cursorColor,
        colors,
    }
}
