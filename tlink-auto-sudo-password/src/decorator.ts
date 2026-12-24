import colors from 'ansi-colors'
import { Injectable } from '@angular/core'
import { TerminalDecorator, BaseTerminalTabComponent, XTermFrontend, SessionMiddleware } from 'tlink-terminal'
import { SSHProfile, SSHTabComponent, PasswordStorageService } from 'tlink-ssh'

/**
 * The user a sudo prompt asks for, or null. Only a prompt that is the last
 * thing printed counts (sudo waits for input there): the same text inside
 * a log line or a file being shown is followed by more output.
 */
export function sudoPromptUser (output: string): string|null {
    return /(?:^|[\r\n])\[sudo\] password for ([^:\r\n]+):[ \t]*$/.exec(output)?.[1] ?? null
}

export class AutoSudoPasswordMiddleware extends SessionMiddleware {
    private pendingPasswordToPaste: string | null = null
    /** Goes up with everything printed or typed: a password that was still being loaded then comes too late. */
    private activity = 0

    constructor (
        private profile: SSHProfile,
        private ps: PasswordStorageService,
    ) { super() }

    // Names whose password it is: from a nested `ssh` on the server, the same
    // prompt text can come from another machine.
    private get pasteHint (): string {
        return `${colors.black.bgBlackBright(' NexTerm ')} ${colors.gray(`Press Enter to type the saved password of ${this.profile.options.user}@${this.profile.options.host}`)}`
    }

    private get pasteHintLength (): number {
        return colors.stripColor(this.pasteHint).length
    }

    feedFromSession (data: Buffer): void {
        if (data.length) {
            // sudo prints nothing while it waits. Whatever this is, sudo is gone (it
            // timed out) and the password would go to the shell.
            this.activity++
            this.takeBackOffer()
        }
        const username = sudoPromptUser(data.toString('utf-8'))
        if (username) {
            this.handlePrompt(username)
        }
        this.outputToTerminal.next(data)
    }

    feedFromTerminal (data: Buffer): void {
        this.activity++
        const password = this.takeBackOffer()
        if (password && data.length === 1 && data[0] === 13) { // Enter key
            this.outputToSession.next(Buffer.from(password + '\n'))
            return
        }
        this.outputToSession.next(data)
    }

    /** Removes the hint from the screen; returns the password it was about, if there was one. */
    private takeBackOffer (): string|null {
        const password = this.pendingPasswordToPaste
        if (password) {
            this.pendingPasswordToPaste = null
            const backspaces = Buffer.alloc(this.pasteHintLength, 8) // backspace
            const spaces = Buffer.alloc(this.pasteHintLength, 32) // space
            this.outputToTerminal.next(Buffer.concat([backspaces, spaces, backspaces]))
        }
        return password
    }

    async handlePrompt (username: string): Promise<void> {
        const { activity } = this
        // Only for the user this profile logs in as: the saved password is that account's.
        const pw = await this.loadPassword(username)
        if (pw && activity === this.activity) {
            this.outputToTerminal.next(Buffer.from(this.pasteHint))
            this.pendingPasswordToPaste = pw
        }
    }

    async loadPassword (username: string): Promise<string| null> {
        if (this.profile.options.user !== username) {
            return null
        }
        return this.ps.loadPassword(this.profile, username)
    }
}

@Injectable()
export class AutoSudoPasswordDecorator extends TerminalDecorator {
    constructor (
        private ps: PasswordStorageService,
    ) {
        super()
    }

    private attachToSession (tab: SSHTabComponent) {
        if (!tab.session) {
            return
        }
        tab.session.middleware.unshift(new AutoSudoPasswordMiddleware(tab.profile, this.ps))
    }

    attach (tab: BaseTerminalTabComponent<any>): void {
        if (!(tab.frontend instanceof XTermFrontend) || !(tab instanceof SSHTabComponent)) {
            return
        }

        setTimeout(() => {
            this.attachToSession(tab)
            this.subscribeUntilDetached(tab, tab.sessionChanged$.subscribe(() => {
                this.attachToSession(tab)
            }))
        })
    }
}
