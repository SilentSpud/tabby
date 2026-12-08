/**
 * Text spinner written into the terminal, replacing `cli-spinner` (which needs Node's `readline`
 * and `process.stdout`). Same escape sequences: erase line + cursor to column 1 before each frame.
 */
export class TerminalSpinner {
    text = ''
    private chars = [...'■□▪▫']
    private id: ReturnType<typeof setInterval>|undefined

    constructor (private write: (data: string) => void, private delay = 60) { }

    isSpinning (): boolean {
        return this.id !== undefined
    }

    start (): void {
        let current = 0
        const iteration = () => {
            this.clearLine()
            this.write(`${this.chars[current]} ${this.text}`)
            current = (current + 1) % this.chars.length
        }
        iteration()
        this.id = setInterval(iteration, this.delay)
    }

    stop (clear = false): void {
        if (this.id !== undefined) {
            clearInterval(this.id)
            this.id = undefined
        }
        if (clear) {
            this.clearLine()
        }
    }

    private clearLine () {
        this.write('\x1b[2K\x1b[1G')
    }
}
