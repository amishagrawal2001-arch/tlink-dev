/**
 * The proxy field holds one URL, `http://user:pass@corp:3128`. Saved, its
 * password is kept apart (`proxyPassword`) so that it can be encrypted
 * (secretFields.ts) and the address still works on another computer.
 */

export interface ProxyFields {
    proxy?: string
    proxyPassword?: string
}

/** The proxy as typed, in the parts it is saved in. */
export function splitProxy (typed: string): ProxyFields {
    const proxy = typed.trim()
    const match = /^([a-z][\w+.-]*:\/\/[^:/@]*):(.*)@([^@]*)$/i.exec(proxy)
    if (!match) {
        return { proxy: proxy || undefined }
    }
    const [, user, password, address] = match
    return { proxy: `${user}@${address}`, proxyPassword: password || undefined }
}

/** The whole proxy URL. One saved with its password still inside is returned as it is. */
export function joinProxy (fields: { proxy?: string | null, proxyPassword?: string | null }): string {
    const proxy = fields.proxy ?? ''
    // A function: a password can hold a $ sequence.
    return fields.proxyPassword
        ? proxy.replace(/^([^@]*)@/, (_, user) => `${user}:${fields.proxyPassword}@`)
        : proxy
}

export interface ProxyAddress {
    host: string
    port: number
    /** Proxy-Authorization, when the URL has a user. */
    headers: Record<string, string>
}

/** URL.hostname keeps the brackets of an IPv6 address; Node's connect doesn't take them. */
export function bareHost (url: URL): string {
    return url.hostname.replace(/^\[(.*)\]$/, '$1')
}

function decoded (text: string): string {
    try {
        return decodeURIComponent(text)
    } catch {
        return text
    }
}

/** Where to connect to for a proxy URL, and how to sign in there. */
export function proxyAddress (proxy: string): ProxyAddress {
    let url: URL | null = null
    try { url = new URL(proxy.trim()) } catch { /* reported below */ }
    if (!url?.hostname || !/^https?:$/.test(url.protocol)) {
        throw new Error('The proxy has to be an address like http://corp:3128')
    }
    const login = `${decoded(url.username)}:${decoded(url.password)}`
    return {
        host: bareHost(url),
        port: url.port ? Number(url.port) : 80,
        headers: url.username ? { 'Proxy-Authorization': `Basic ${Buffer.from(login).toString('base64')}` } : {},
    }
}
