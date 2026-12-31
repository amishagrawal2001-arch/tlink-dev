import type { ConnectableProfile } from 'tlink-core'

/** How the other screen is shown in the tab. */
export type VNCScaling = 'fit' | 'actual' | 'resize'

export interface VNCProfileOptions {
    host: string
    port: number
    /** Only some servers have user names: macOS Screen Sharing, for one. */
    user: string
    /** Id of the SSH profile the connection goes through. */
    sshProfile: string | null
    viewOnly: boolean
    scaling: VNCScaling
    /** 0 (smallest) to 9 (best). */
    quality: number
    /** 0 (fastest) to 9 (smallest). */
    compression: number
    clipboard: boolean
    /** Whether others may stay connected to the same screen. */
    shared: boolean
}

export interface VNCProfile extends ConnectableProfile {
    options: VNCProfileOptions
}

export const VNC_PORT = 5900

/** The address in "user@host:port"; ":1" to ":99" are display numbers, as VNC has always had them. */
export function parseAddress (query: string): { host: string, port: number, user: string } {
    let rest = query.trim().replace(/^vnc:\/\//i, '')
    while (rest.endsWith('/')) {
        rest = rest.slice(0, -1)
    }
    let user = ''
    const at = rest.lastIndexOf('@')
    if (at >= 0) {
        user = rest.slice(0, at)
        rest = rest.slice(at + 1)
    }
    // host, host:1 (display), host:5901, host::80 (a port, however small), [2001:db8::1]:5901, or an IPv6 address alone
    const match = /^\[(.+)\](?:(::?)(\d+))?$/.exec(rest) ?? /^([^:]+)(::?)(\d+)$/.exec(rest)
    const number = parseInt(match?.[3] ?? '0')
    return {
        user,
        host: match ? match[1] : rest,
        port: match?.[2] === '::' || number >= 100 ? number : VNC_PORT + number,
    }
}

export function addressOf (options: Pick<VNCProfileOptions, 'host' | 'port'>): string {
    const host = options.host.includes(':') ? `[${options.host}]` : options.host
    return options.port === VNC_PORT ? host : `${host}:${options.port}`
}
