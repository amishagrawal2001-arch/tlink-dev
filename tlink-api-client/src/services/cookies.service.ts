import { Injectable } from '@angular/core'
import { isIP } from 'net'
import { BehaviorSubject, Observable } from 'rxjs'
import { ConfigService, isEncryptedSecret } from 'tlink-core'
import { CookieEntry } from '../api/interfaces'

/**
 * Domain-scoped cookie jar.
 *
 * On send, we collect cookies whose domain matches the request host
 * and emit a single `Cookie:` header. After receive, we parse
 * `Set-Cookie` from the response and add/update entries. The user can
 * view + edit + delete via the Cookies tab.
 *
 * We intentionally don't honor Path / Same-Site / HttpOnly, and a cookie
 * isn't dropped when its time is up later — full-fat jars belong in server-side libs. What we do here
 * is enough for the dev workflow (poke an API, see what cookies it
 * sets, replay them).
 */
@Injectable({ providedIn: 'root' })
export class CookiesService {
    private cookiesSubject = new BehaviorSubject<CookieEntry[]>([])

    constructor (private config: ConfigService) {
        this.reload()
        this.config.changed$.subscribe(() => this.reload())
    }

    get cookies$ (): Observable<CookieEntry[]> {
        return this.cookiesSubject.asObservable()
    }

    get cookies (): CookieEntry[] {
        return this.cookiesSubject.value
    }

    /** Build the `Cookie: a=1; b=2` header value for an outgoing request. */
    headerFor (url: URL): string | null {
        // As in browsers, a server on this computer counts as secure.
        const secure = url.protocol === 'https:' || /^(localhost|127\.[\d.]+|\[::1\])$/.test(url.hostname)
        const matches = this.cookies.filter(c =>
            // A value encrypted on another computer can't be sent.
            c.enabled && !isEncryptedSecret(c.value) && (secure || !c.secure) && this.domainMatches(c.domain, url.host),
        )
        return matches.length ? matches.map(c => `${c.name}=${c.value}`).join('; ') : null
    }

    /** Merges the `Set-Cookie` headers of an answer into the jar. */
    received (url: URL, setCookies: string[]): void {
        for (const line of setCookies) {
            this.parseAndStore(url.host, line)
        }
    }

    create (entry: Omit<CookieEntry, 'id'>): CookieEntry {
        const e: CookieEntry = { id: `ck-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, ...entry }
        this.persist([...this.cookies, e])
        return e
    }

    update (entry: CookieEntry): void {
        this.persist(this.cookies.map(c => c.id === entry.id ? { ...entry } : c))
    }

    delete (id: string): void {
        this.persist(this.cookies.filter(c => c.id !== id))
    }

    clearAll (): void {
        this.persist([])
    }

    /**
     * Domain-suffix match. `cookie.domain` of `.example.com` matches
     * `api.example.com`; an exact domain matches itself only. We
     * normalize a leading dot off both sides. `host` can have a port:
     * a domain without one matches any port.
     */
    private domainMatches (cookieDomain: string, host: string): boolean {
        const cd = cookieDomain.replace(/^\./, '').toLowerCase()
        const h = host.toLowerCase()
        const name = h.replace(/:\d+$/, '')
        if (cd === h || cd === name) {return true}
        // 0.0.1 isn't a parent domain of 10.0.0.1.
        if (!isIP(name) && name.endsWith(`.${cd}`)) {return true}
        return false
    }

    /**
     * Whether `host` may set a cookie for `domain`: its own name or a
     * parent of it, but not a whole top-level domain such as `com`.
     */
    private mayBeSetBy (domain: string, host: string): boolean {
        const own = domain.toLowerCase() === host.toLowerCase().replace(/:\d+$/, '')
        return own || domain.includes('.') && this.domainMatches(domain, host)
    }

    /** Parse a single `name=value; Domain=...; Path=/; Secure; …` line. */
    private parseAndStore (host: string, line: string): void {
        const semi = line.split(';').map(s => s.trim())
        const head = semi.shift() ?? ''
        const eq = head.indexOf('=')
        if (eq <= 0) {return}
        const name = head.slice(0, eq)
        const value = head.slice(eq + 1)

        let domain = host
        let secure = false
        let expires: number | null = null
        let maxAge: number | null = null
        for (const attr of semi) {
            const [k, v] = attr.split('=', 2)
            const kk = k.toLowerCase()
            if (kk === 'domain' && v) {domain = v.replace(/^\./, '')} else if (kk === 'secure') {secure = true} else if (kk === 'expires' && v) {expires = Date.parse(v)} else if (kk === 'max-age' && v) {maxAge = Number(v)}
        }

        // Browsers refuse these too: any site could plant a cookie for another.
        if (domain !== host && !this.mayBeSetBy(domain, host)) {return}

        const existing = this.cookies.find(c =>
            c.name === name && this.domainMatches(c.domain, host),
        )
        // This is how a server takes a cookie back, on signing out for example.
        const expired = maxAge !== null && !isNaN(maxAge) ? maxAge <= 0 : expires !== null && expires <= Date.now()
        if (expired) {
            if (existing) {
                this.delete(existing.id)
            }
        } else if (existing && existing.value === value && existing.secure === secure) {
            // Nothing new to save.
        } else if (existing) {
            this.update({ ...existing, value, secure })
        } else {
            this.create({ domain, name, value, enabled: true, secure })
        }
    }

    /** Shows what the config holds now (see storedList.ts). */
    private reload (): void {
        const stored = this.config.store.apiClient?.cookies
        if (Array.isArray(stored) && stored !== this.cookies) {
            this.cookiesSubject.next(stored)
        }
    }

    private persist (next: CookieEntry[]): void {
        if (!this.config.store.apiClient) {
            (this.config.store).apiClient = { collections: [], cookies: [] }
        }
        this.config.store.apiClient.cookies = next
        this.config.save()
        this.reload()
    }
}
