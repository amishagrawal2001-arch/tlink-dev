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

export class LoginScriptProcessor extends SessionMiddleware {
    private remainingScripts: LoginScript[] = []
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
            }
            if (isEncryptedSecret(script.send)) {
                this.unreadable.add(script)
            } else {
                script.send = this.unescape(script.send)
            }
        }
    }

    feedFromSession (data: Buffer): void {
        const dataString = data.toString()
        let skipped = false

        for (const script of this.remainingScripts) {
            if (!script.expect) {
                continue
            }
            let match = false
            if (script.isRegex) {
                const re = new RegExp(script.expect, 'g')
                match = re.test(dataString)
            } else {
                match = dataString.includes(script.expect)
            }

            if (match) {
                skipped = this.run(script) || skipped
            } else {
                if (script.optional) {
                    this.logger.debug('Skip optional script: ' + script.expect)
                    this.remainingScripts = this.remainingScripts.filter(x => x !== script)
                } else {
                    break
                }
            }
        }

        super.feedFromSession(data)
        // After the output that triggered it, so the notice sits under the prompt.
        if (skipped) {
            this.showUnreadableNotice()
        }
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
            this.showUnreadableNotice()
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
        this.outputToSession.next(Buffer.from(script.send + '\n'))
        return false
    }

    private showUnreadableNotice (): void {
        this.outputToTerminal.next(Buffer.from(`\r\n${colors.dim(UNREADABLE_NOTICE)}\r\n`))
    }

    unescape (line: string): string {
        line = line.replace(/\\((x\d{2})|(u\d{4}))/g, (match, g) => {
            return String.fromCharCode(parseInt(g.substr(1), 16))
        })
        return line.replace(/\\(.)/g, (match, g) => {
            return this.escapeSeqMap[g] || g
        })
    }
}
