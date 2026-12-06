/** The jump host WinSCP tunnels through. */
export interface WinSCPTunnel {
    host: string
    port?: number | string | null
    user?: string | null
    /** A key file in PuTTY format for the tunnel's login. */
    privateKeyFile?: string | null
}

export interface WinSCPTarget {
    host: string
    port?: number | string | null
    user?: string | null
    /** The remote directory to open; `/` when not given. */
    path?: string | null
    tunnel?: WinSCPTunnel | null
}

/** An IPv6 address goes in brackets as is (its colons are the address). */
function urlHost (host: string): string {
    return host.includes(':') && /^[0-9a-f:.]+$/i.test(host) ? `[${host}]` : encodeURIComponent(host)
}

function urlPort (port: number | string | null | undefined): string {
    return encodeURIComponent(String(port ?? 22))
}

/**
 * A WinSCP session URL, `scp://user;x-setting=value@host:port/path`.
 *
 * No password or key passphrase goes in it: the URL is passed on WinSCP's
 * command line, which any local user can read while WinSCP runs, so WinSCP
 * asks for them instead. Every profile value is percent-encoded, so a user
 * or host name can't end its field and add raw WinSCP settings (`;x-…`) or
 * point the session somewhere else.
 */
export function winSCPSessionURL (target: WinSCPTarget): string {
    let userInfo = encodeURIComponent(target.user ?? '')
    const { tunnel } = target
    if (tunnel) {
        userInfo += ';x-tunnel=1'
        userInfo += `;x-tunnelhostname=${encodeURIComponent(tunnel.host)}`
        userInfo += `;x-tunnelportnumber=${urlPort(tunnel.port)}`
        userInfo += `;x-tunnelusername=${encodeURIComponent(tunnel.user ?? '')}`
        if (tunnel.privateKeyFile) {
            userInfo += `;x-tunnelpublickeyfile=${encodeURIComponent(tunnel.privateKeyFile)}`
        }
    }
    const segments = (target.path ?? '/').split('/').map(encodeURIComponent).join('/')
    const path = segments.startsWith('/') ? segments : `/${segments}`
    return `scp://${userInfo}@${urlHost(target.host)}:${urlPort(target.port)}${path}`
}
