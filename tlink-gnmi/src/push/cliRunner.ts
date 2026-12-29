import { Observable, Subscription } from 'rxjs'

/** A device's command line, as text in and text out. */
export interface Cli {
    output$: Observable<string>
    closed$: Observable<void>
    write: (text: string) => void
    close: () => Promise<void>
}

/** The device asks something instead of doing it. */
const QUESTION = /(\[(yes|y)[/,](no|n)\]|\((yes|y)[/,]\[?(no|n)\]?(\/cancel)?\)|\[confirm\]|password)\s*(\[\w+\])?\s*[:?]*\s*$/i
/** The prompt of any device, or of a shell. A line of a banner (`#####`) isn't one. */
const ANY_PROMPT = /^(\[[^\]]*\] ?)?[*\w.@~:/() -]*[\w~)] ?[#$%>] ?$|^[%$#] ?$/

/** Silence after a prompt before it counts: more may follow, most of all after a banner. */
export interface Quiet {
    first: number
    each: number
}
const QUIET: Quiet = { first: 700, each: 150 }

/** The text a terminal would show: no colours, and what was written over is gone. */
export function plainText (raw: string): string {
    return raw
        // eslint-disable-next-line no-control-regex
        .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[()][A-Z0-9]|\x1b[=>78cDEHMNOZ]|[\x00\x07\x0e\x0f]/g, '')
        .replace(/\r+\n/g, '\n')
        .split('\n').map(line => {
            const shown = line.slice(line.replace(/\r+$/, '').lastIndexOf('\r') + 1).replace(/\r+$/, '')
            let out = ''
            for (const c of shown) { out = c === '\b' ? out.slice(0, -1) : out + c }
            return out
        }).join('\n')
}

/** How a kind of device shows that it waits. */
export interface PromptLooks {
    prompt: RegExp
    /** Lines it puts above the prompt. */
    context?: RegExp
}

/** Sends commands one at a time, each after the prompt of the one before. */
export class CliRunner {
    /** The line the device waits at. */
    prompt = ''
    /** Everything sent and received, to look at when something goes wrong. */
    transcript = ''
    private buffer = ''
    private gone = false
    private onData: (() => void) | null = null
    private subscriptions: Subscription[]

    constructor (private cli: Cli, private looks: PromptLooks, private quiet = QUIET) {
        this.subscriptions = [
            cli.output$.subscribe(text => {
                this.buffer += text
                this.onData?.()
            }),
            cli.closed$.subscribe(() => {
                this.gone = true
                this.onData?.()
            }),
        ]
    }

    /** What the device says before its first prompt. */
    async start (timeoutMs = 30000): Promise<string> {
        return this.untilPrompt('', { prompt: ANY_PROMPT, quietMs: this.quiet.first, timeoutMs })
    }

    /** The output of a command, without its echo and the prompt. */
    async run (command: string, timeoutMs = 30000): Promise<string> {
        this.buffer = ''
        this.cli.write(`${command}\n`)
        return this.untilPrompt(command, { prompt: this.looks.prompt, quietMs: this.quiet.each, timeoutMs })
    }

    async close (): Promise<void> {
        this.subscriptions.forEach(s => s.unsubscribe())
        await this.cli.close()
    }

    private async untilPrompt (command: string, { prompt, quietMs, timeoutMs }: { prompt: RegExp, quietMs: number, timeoutMs: number }): Promise<string> {
        const what = command ? `"${command}"` : 'the login'
        let quiet: ReturnType<typeof setTimeout> | undefined = undefined
        let limit: ReturnType<typeof setTimeout> | undefined = undefined
        try {
            return await new Promise<string>((resolve, reject) => {
                const look = () => {
                    const lines = plainText(this.buffer).split('\n')
                    const last = lines[lines.length - 1]
                    if (prompt.test(last) && !(command && lines.length === 1)) {
                        this.prompt = last.trim()
                        resolve(this.outputOf(lines, command))
                    } else if (QUESTION.test(last) && !(command && lines.length === 1)) {
                        reject(new Error(`After ${what} the device asks: ${last.trim()}`))
                    }
                }
                this.onData = () => {
                    clearTimeout(quiet)
                    if (this.gone) {
                        reject(new Error(`The device closed the connection after ${what}.`))
                    } else {
                        quiet = setTimeout(look, quietMs)
                    }
                }
                limit = setTimeout(() => {
                    reject(new Error(`The device didn't come back to its prompt after ${what}.`))
                }, timeoutMs)
                this.onData()
            })
        } finally {
            clearTimeout(quiet)
            clearTimeout(limit)
            this.onData = null
            this.transcript += plainText(this.buffer)
        }
    }

    private outputOf (lines: string[], command: string): string {
        const body = lines.slice(command ? 1 : 0, -1)
        const isAbovePrompt = (line: string) => !line.trim() || !!this.looks.context?.test(line.trim())
        while (body.length && isAbovePrompt(body[body.length - 1])) { body.pop() }
        while (body.length && !body[0].trim()) { body.shift() }
        return body.map(line => line.trimEnd()).join('\n')
    }
}
