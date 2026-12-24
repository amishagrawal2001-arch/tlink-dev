import type { WebContents } from 'electron'

/** The address as the browser gets it, or null for one that isn't a web page or an email address. */
export function browserAddress (address: string): string | null {
    try {
        const url = new URL(address)
        return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.href : null
    } catch {
        return null
    }
}

/** Whether `target` is the page a window already shows: a reload, or a place on it. */
export function isSamePage (current: string, target: string): boolean {
    const withoutHash = (address: string) => new URL(address).href.replace(/#.*$/, '')
    try {
        return withoutHash(current) === withoutHash(target)
    } catch {
        return false
    }
}

/**
 * Keeps a window on the app's own page. The main window's page can use Node,
 * and so would any website that replaced it, with every open session gone. A
 * link to another page goes to the browser instead, and so does one that asks
 * for a new window (`target="_blank"`, `window.open`).
 */
export function keepOnOwnPage (contents: WebContents, openInBrowser: (address: string) => unknown): void {
    const open = (target: string) => {
        const address = browserAddress(target)
        if (address) {
            openInBrowser(address)
        } else {
            console.warn('Blocked a link to', target.slice(0, 200))
        }
    }
    contents.on('will-navigate', (event, target) => {
        if (!isSamePage(contents.getURL(), target)) {
            event.preventDefault()
            open(target)
        }
    })
    contents.setWindowOpenHandler(({ url }) => {
        open(url)
        return { action: 'deny' }
    })
}
