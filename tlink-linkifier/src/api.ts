import { BaseTerminalTabComponent } from 'tlink-terminal'

export abstract class LinkHandler {
    regex!: RegExp
    priority = 1

    /**
     * For text that is all over the place in a terminal, such as IP addresses:
     * a link only while a key is held (Cmd on macOS, Ctrl elsewhere), so that a
     * click in the terminal doesn't open anything.
     */
    needsKey = false

    /** Whether text that matches `regex` is a link after all. */
    accepts (_text: string): boolean {
        return true
    }

    /** Whether there are such links in this tab. */
    appliesTo (_tab: BaseTerminalTabComponent<any>): boolean {
        return true
    }

    convert (uri: string, _tab?: BaseTerminalTabComponent<any>): Promise<string>|string {
        return uri
    }

    verify (_uri: string, _tab?: BaseTerminalTabComponent<any>): Promise<boolean>|boolean {
        return true
    }

    abstract handle (uri: string, tab?: BaseTerminalTabComponent<any>): void

    private _fullMatchRegex: RegExp | null = null
    get fullMatchRegex (): RegExp {
        if (!this._fullMatchRegex) {
            this._fullMatchRegex = new RegExp(`^${this.regex.source}$`)
        }
        return this._fullMatchRegex
    }
}
