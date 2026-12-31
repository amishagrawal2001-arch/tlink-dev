import { Subject } from 'rxjs'
import { ByteLink } from './byteLink'
import { LinkChannel } from './linkChannel'
import { VNCProfileOptions, VNCScaling } from '../api'

/** The part of noVNC's RFB class that is used here. */
interface Rfb extends EventTarget {
    viewOnly: boolean
    scaleViewport: boolean
    resizeSession: boolean
    showDotCursor: boolean
    qualityLevel: number
    compressionLevel: number
    disconnect: () => void
    sendCredentials: (credentials: Credentials) => void
    approveServer: () => void
    sendCtrlAltDel: () => void
    clipboardPasteFrom: (text: string) => void
    focus: () => void
    blur: () => void
    /** Not in its documentation: called with the reason when something fails. */
    _fail?: (details: string) => boolean
}

export interface Credentials { username?: string, password?: string }

/**
 * noVNC finds out while it loads whether the browser can decode H.264, so it
 * comes as a promise; asked for only when it is needed, the plugin itself doesn't.
 */
async function loadRfb (): Promise<new (target: HTMLElement, channel: LinkChannel, options: object) => Rfb> {
    return (await require('@novnc/novnc')).default
}

/** One connection to another computer's screen, shown in an element. */
/** What to tell the user, from what noVNC and the network say. */
export function describeEnd (loginFailed: boolean, reason: string | undefined, wasConnected: boolean): string {
    if (loginFailed) {
        return `The other computer refused the login${reason ? `: ${reason}` : '. Check the password.'}`
    }
    if (wasConnected) {
        return `The connection was lost${reason ? `: ${reason}` : '.'}`
    }
    if (reason && /security type|sub-?auth|auth scheme|VeNCrypt|tunnel/i.test(reason)) {
        return 'The other computer allows only ways to log in that this viewer doesn\'t have, such as TLS. Turn on login with a VNC password there, and go through an SSH profile to keep the connection private.'
    }
    if (reason && /server version/i.test(reason)) {
        return 'What answers there isn\'t a VNC server. Check the port.'
    }
    return reason ?? 'The other computer closed the connection before its screen came. Check the port, and that it lets this computer in.'
}

export class VNCClient {
    connected$ = new Subject<void>()
    /** The server asks for these. */
    credentialsNeeded$ = new Subject<('username' | 'password')[]>()
    /** The server showed its key: go on with acceptServer(), or close. */
    serverKey$ = new Subject<Uint8Array>()
    name$ = new Subject<string>()
    clipboard$ = new Subject<string>()
    /** Once: why it ended, and whether the other side closed it properly. */
    ended$ = new Subject<{ reason: string, clean: boolean }>()

    connected = false
    /** Whether the login failed, rather than the connection. */
    loginFailed = false
    private rfb: Rfb | null = null
    private failure: string | null = null
    private closing = false

    async open (link: ByteLink, target: HTMLElement, { credentials, ...options }: VNCProfileOptions & { credentials: Credentials }): Promise<void> {
        const channel = new LinkChannel(link)
        const RFB = await loadRfb()
        if (this.closing) { // closed while it loaded
            channel.close()
            return
        }
        const rfb = new RFB(target, channel, { shared: options.shared, credentials })
        this.rfb = rfb
        const fail = rfb._fail
        if (fail) {
            rfb._fail = details => {
                // That the connection is gone says nothing about why.
                if (!this.loginFailed && !/^(Connection closed|Unexpected server disconnect)/.test(details)) {
                    this.failure = details
                }
                return fail.call(rfb, details)
            }
        }
        rfb.showDotCursor = true
        rfb.qualityLevel = options.quality
        rfb.compressionLevel = options.compression
        rfb.viewOnly = options.viewOnly
        this.setScaling(options.scaling)

        const on = (event: string, handler: (detail: any) => void) => {
            rfb.addEventListener(event, e => handler((e as CustomEvent).detail))
        }
        on('connect', () => {
            this.connected = true
            this.connected$.next()
        })
        on('credentialsrequired', ({ types }) => this.credentialsNeeded$.next(types))
        on('serververification', ({ publickey }) => this.serverKey$.next(publickey))
        on('securityfailure', ({ reason }) => {
            this.loginFailed = true
            this.failure = reason ?? null
        })
        on('desktopname', ({ name }) => this.name$.next(name))
        on('clipboard', ({ text }) => this.clipboard$.next(text))
        on('disconnect', ({ clean }) => {
            const wasConnected = this.connected
            this.connected = false
            this.rfb = null
            const closedThere = clean && wasConnected && !channel.reason
            this.ended$.next({
                clean: closedThere,
                reason: closedThere ? 'The other computer ended the connection.' : describeEnd(this.loginFailed, this.failure ?? channel.reason, wasConnected),
            })
        })
        channel.deliverEarly()
    }

    setViewOnly (viewOnly: boolean): void {
        if (this.rfb) {
            this.rfb.viewOnly = viewOnly
        }
    }

    setScaling (scaling: VNCScaling): void {
        if (this.rfb) {
            this.rfb.scaleViewport = scaling !== 'actual'
            this.rfb.resizeSession = scaling === 'resize'
        }
    }

    sendCredentials (credentials: Credentials): void {
        this.rfb?.sendCredentials(credentials)
    }

    acceptServer (): void {
        this.rfb?.approveServer()
    }

    sendCtrlAltDel (): void {
        this.rfb?.sendCtrlAltDel()
    }

    sendClipboard (text: string): void {
        this.rfb?.clipboardPasteFrom(text)
    }

    focus (): void {
        this.rfb?.focus()
    }

    blur (): void {
        this.rfb?.blur()
    }

    close (): void {
        this.closing = true
        this.rfb?.disconnect()
    }
}
