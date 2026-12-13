const windowsDirectoryRegex = /([a-zA-Z]:[^\:\[\]\?\"\<\>\|]+)/mi

/** A working directory guessed from program output, or null; only absolute `X:\` paths count */
export function guessWindowsCWD (data: string): string|null {
    const match = windowsDirectoryRegex.exec(data)
    if (!match) {
        return null
    }
    const guess = match[0].trim()
    // `e:` (from "Learn more: ") means drive E's own current directory, not where the shell is
    return /^[a-zA-Z]:[\\/]/.test(guess) ? guess : null
}
