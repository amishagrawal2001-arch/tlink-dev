import { createHash } from 'crypto'
import { OAuth2Config } from '../api/interfaces'

/** How long a token is used when the server doesn't say how long it lasts. */
const ASSUMED_LIFETIME_S = 3600

/** What a token response puts in the config. */
const TOKEN_FIELDS = ['accessToken', 'refreshToken', 'tokenType', 'expiresAt', 'tokenFor'] as const

/**
 * What a token was issued for, with the {{variables}} filled in: switching
 * from a dev to a prod environment changes it. A hash, because the filled-in
 * values can come from secret variables.
 */
function tokenOwner (cfg: OAuth2Config): string {
    const parts = [cfg.grantType, cfg.authUrl, cfg.tokenUrl, cfg.clientId, cfg.scope, cfg.username]
    return createHash('sha256').update(JSON.stringify(parts.map(part => part ?? ''))).digest('hex').slice(0, 16)
}

export function clearToken (cfg: OAuth2Config): void {
    for (const field of TOKEN_FIELDS) {
        cfg[field] = undefined
    }
}

/** Puts the token of `from` on `to`: the request as typed, whose filled-in copy got the token. */
export function copyToken (from: OAuth2Config, to: OAuth2Config): void {
    Object.assign(to, Object.fromEntries(TOKEN_FIELDS.map(field => [field, from[field]])))
}

/** Forgets a token issued for something else. One saved without `tokenFor` (older versions) is kept. */
export function dropForeignToken (cfg: OAuth2Config): void {
    if (cfg.tokenFor && cfg.tokenFor !== tokenOwner(cfg)) {
        clearToken(cfg)
    }
}

export function hasFreshToken (cfg: OAuth2Config): boolean {
    return !!cfg.accessToken && !!cfg.expiresAt && cfg.expiresAt > Date.now() + 30_000
}

/** Stores a token endpoint's answer. A refresh token it doesn't repeat stays valid. */
export function storeToken (cfg: OAuth2Config, answer: Record<string, any>): void {
    const lifetime = Number(answer.expires_in)
    cfg.accessToken = answer.access_token
    cfg.tokenType = answer.token_type ?? 'Bearer'
    if (answer.refresh_token) {
        cfg.refreshToken = answer.refresh_token
    }
    cfg.expiresAt = Date.now() + (lifetime > 0 ? lifetime : ASSUMED_LIFETIME_S) * 1000
    cfg.tokenFor = tokenOwner(cfg)
}

/**
 * What a page the sign-in window goes to means: null when it isn't the
 * redirect URI (compared whole, not by its start: `…/callback.evil.test`
 * isn't `…/callback`), otherwise the code or why there is none. The `state`
 * we sent has to come back.
 */
export function readRedirect (url: string, redirectUri: string, state: string): { code: string } | { error: string } | null {
    const page = (u: URL) => `${u.protocol}//${u.host}${u.pathname}`
    let back: URL | null = null
    try {
        back = new URL(url)
        if (page(back) !== page(new URL(redirectUri))) {
            return null
        }
    } catch {
        return null
    }
    const error = back.searchParams.get('error')
    if (error) {
        return { error: `${error}: ${back.searchParams.get('error_description') ?? ''}` }
    }
    const code = back.searchParams.get('code')
    if (!code) {
        return null
    }
    return back.searchParams.get('state') === state
        ? { code }
        : { error: 'OAuth2 state mismatch — possible CSRF; aborting' }
}
