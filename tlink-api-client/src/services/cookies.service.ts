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
 * We intentionally don't honor Path / Same-Site / HttpOnly / strict
 * expiry — full-fat jars belong in server-side libs. What we do here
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

    /** Build the `Cookie: a=1; b=2` header value for an outgoing host. */
    buildCookieHeader (host: string): string | null {
        // A value encrypted on another computer can't be sent.
        const matches = this.cookies.filter(c => c.enabled && !isEncryptedSecret(c.value) && this.domainMatches(c.domain, host))
        if (!matches.length) {return null}
        return matches.map(c => `${c.name}=${c.value}`).join('; ')
    }

    /**
     * Parse one or more `Set-Cookie` headers (comma-joined or newline-
     * separated, since fetch's headers.get returns them concatenated)
     * and merge into the jar.
     */
    ingestSetCookie (host: string, raw: string | undefined): void {
        if (!raw) {return}
        const lines = this.splitSetCookie(raw)
        for (const line of lines) {
            this.parseAndStore(host, line)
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

    /**
     * Split a `Set-Cookie` blob. Browsers concatenate multiple Set-
     * Cookie response headers into a single comma-separated value
     * (when read via fetch's headers.get). The catch is that an
     * `Expires=...` attribute itself contains a comma in the date,
     * so we split on commas not preceded by an attribute value.
     *
     * Heuristic: split on `, ` only when the next token has the shape
     * `name=value`. Falls back to single-cookie if we can't tell.
     */
    private splitSetCookie (raw: string): string[] {
        const out: string[] = []
        let start = 0
        for (let i = 0; i < raw.length; i++) {
            if (raw[i] === ',' && raw[i + 1] === ' ') {
                // Peek ahead: a new cookie starts with `name=…`. If we
                // see another `=` before a `;`, it's a new cookie.
                const rest = raw.slice(i + 2)
                const semi = rest.indexOf(';')
                const eq = rest.indexOf('=')
                if (eq > 0 && (semi < 0 || eq < semi)) {
                    out.push(raw.slice(start, i))
                    start = i + 2
                }
            }
        }
        out.push(raw.slice(start))
        return out.map(s => s.trim()).filter(Boolean)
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
        for (const attr of semi) {
            const [k, v] = attr.split('=', 2)
            const kk = k.toLowerCase()
            if (kk === 'domain' && v) {domain = v.replace(/^\./, '')} else if (kk === 'secure') {secure = true}
        }

        // Browsers refuse these too: any site could plant a cookie for another.
        if (domain !== host && !this.mayBeSetBy(domain, host)) {return}

        const existing = this.cookies.find(c =>
            c.name === name && this.domainMatches(c.domain, host),
        )
        if (existing) {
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
