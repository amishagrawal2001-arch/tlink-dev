import colors from 'ansi-colors'
import deepClone from 'clone-deep'
import { isEncryptedSecret, Logger } from 'tlink-core'
import { SessionMiddleware } from '../api/middleware'

export interface LoginScript {
    expect: string
    send: string
    isRegex?: boolean
    optional?: boolean
}

export interface LoginScriptsOptions {
    scripts?: LoginScript[]
}

/**
 * What a login script sends is stored encrypted for this computer (it's
 * often a password). One encrypted on another computer (config sync, a
 * restored backup) can't be read here: typing the ciphertext would send
 * garbage, or worse, to the server. Such a script is skipped with a notice.
 */
const UNREADABLE_NOTICE = 'Login script skipped: it was saved on another computer and can\'t be read here. Type it yourself, or enter it again in the profile.'

/** How much of the output before a chunk is kept, for a prompt that arrives in pieces. */
const MAX_PROMPT_LENGTH = 1024

export class LoginScriptProcessor extends SessionMiddleware {
    private remainingScripts: LoginScript[] = []
    private expressions = new Map<LoginScript, RegExp>()
    /** The end of the output since the last script ran. */
    private recentOutput = ''
    /** Shown after the first output. */
    private startNotices: string[] = []
    /** When a script last sent something; null if none did. */
    sentAt: number|null = null
    /** Scripts whose `send` is still encrypted (see UNREADABLE_NOTICE). */
    private unreadable = new Set<LoginScript>()

    private escapeSeqMap = {
        a: '\x07',
        b: '\x08',
        e: '\x1b',
        f: '\x0c',
        n: '\x0a',
        r: '\x0d',
        t: '\x09',
        v: '\x0b',
    }

    constructor (
        private logger: Logger,
        options: LoginScriptsOptions,
    ) {
        super()
        this.remainingScripts = deepClone(options.scripts ?? [])
        for (const script of this.remainingScripts) {
            if (!script.isRegex) {
                script.expect = this.unescape(script.expect)
            } else if (script.expect) {
                try {
                    this.expressions.set(script, new RegExp(script.expect, 'g'))
                } catch (error) {
                    this.logger.warn('Skipping login script with an invalid regular expression:', error)
                    this.startNotices.push(`Login script skipped: "${script.expect}" is not a valid regular expression.`)
                    this.remainingScripts = this.remainingScripts.filter(x => x !== script)
                    continue
                }
            }
            if (isEncryptedSecret(script.send)) {
                this.unreadable.add(script)
            } else {
                script.send = this.unescape(script.send)
            }
        }
    }

    feedFromSession (data: Buffer): void {
        const skipped = this.remainingScripts.length ? this.runMatchingScripts(data.toString()) : false

        super.feedFromSession(data)
        // After the output that triggered it, so the notice sits under the prompt.
        if (skipped) {
            this.showNotice(UNREADABLE_NOTICE)
        }
        if (this.startNotices.length && data.length) {
            this.startNotices.forEach(notice => this.showNotice(notice))
            this.startNotices = []
        }
    }

    feedFromTerminal (data: Buffer): void {
        // Whoever types something is past the prompts that may or may not come. Enter
        // alone wakes up a console, and what starts with ESC can be the terminal's answer.
        if (this.remainingScripts.length && data[0] !== 0x1b && /[^\r\n]/.test(data.toString())) {
            const firstRequired = this.remainingScripts.findIndex(x => !x.optional)
            this.remainingScripts = firstRequired === -1 ? [] : this.remainingScripts.slice(firstRequired)
        }
        super.feedFromTerminal(data)
    }

    /** Returns whether one of them couldn't be sent. */
    private runMatchingScripts (output: string): boolean {
        let skipped = false
        let sentAfter = -1
        let missed: LoginScript[] = []

        for (const script of this.remainingScripts) {
            if (!script.expect) {
                continue
            }
            const end = this.findPrompt(script, output)
            if (end !== -1) {
                // The optional ones before it had their chance
                const passed = missed
                this.remainingScripts = this.remainingScripts.filter(x => !passed.includes(x))
                missed = []
                this.recentOutput = ''
                sentAfter = end
                skipped = this.run(script) || skipped
            } else if (script.optional) {
                missed.push(script)
            } else {
                break
            }
        }

        this.recentOutput = (this.recentOutput + output.substring(Math.max(sentAfter, 0))).slice(-MAX_PROMPT_LENGTH)
        return skipped
    }

    /** Where in the output the script's prompt ends, or -1. It can have started in the output before. */
    private findPrompt (script: LoginScript, output: string): number {
        const end = this.findEnd(script, output, -1)
        if (end !== -1 || !this.recentOutput) {
            return end
        }
        const before = this.recentOutput.length
        const endInBoth = this.findEnd(script, this.recentOutput + output, before)
        return endInBoth === -1 ? -1 : endInBoth - before
    }

    /** The end of the first match in the text that ends after `position`, or -1. */
    private findEnd (script: LoginScript, text: string, position: number): number {
        const expression = this.expressions.get(script)
        if (!expression) {
            const start = text.indexOf(script.expect, position - script.expect.length + 1)
            return start === -1 ? -1 : start + script.expect.length
        }
        for (const match of text.matchAll(expression)) {
            const end = (match.index ?? 0) + match[0].length
            if (end > position) {
                return end
            }
        }
        return -1
    }

    executeUnconditionalScripts (): void {
        let skipped = false
        for (const script of this.remainingScripts) {
            if (!script.expect) {
                skipped = this.run(script) || skipped
            } else {
                break
            }
        }
        if (skipped) {
            this.showNotice(UNREADABLE_NOTICE)
        }
    }

    /** Sends `script` and removes it from the queue; true if it was skipped as unreadable. */
    private run (script: LoginScript): boolean {
        this.remainingScripts = this.remainingScripts.filter(x => x !== script)
        if (this.unreadable.has(script)) {
            this.logger.warn('Skipping login script encrypted on another computer, expecting:', script.expect)
            return true
        }
        // Not what it sends: that's often a password.
        this.logger.info('Executing login script', script.expect ? `expecting: ${script.expect}` : '(unconditional)')
        this.sentAt = Date.now()
        this.outputToSession.next(Buffer.from(script.send + '\n'))
        return false
    }

    private showNotice (notice: string): void {
        this.outputToTerminal.next(Buffer.from(`\r\n${colors.dim(notice)}\r\n`))
    }

    unescape (line: string): string {
        return line.replace(/\\(x[\da-fA-F]{2}|u[\da-fA-F]{4}|.)/g, (_match, g) => {
            if (g.length > 1) {
                return String.fromCharCode(parseInt(g.substring(1), 16))
            }
            return this.escapeSeqMap[g] || g
        })
    }
}
