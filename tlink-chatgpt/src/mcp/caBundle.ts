import { existsSync, mkdirSync, writeFileSync } from 'fs'
import * as path from 'path'
import * as tls from 'tls'

/**
 * The certificate bundle AI Chat writes for Python MCP servers that fetch
 * web pages, named in their SSL_CERT_FILE. Python's HTTP libraries trust
 * only their own list of authorities, so on a network that inspects HTTPS
 * (Zscaler and the like, common at work) every page fails with "certificate
 * verify failed", though browsers and curl work: they trust the
 * inspection's root certificate, which IT installs in the system's store.
 * The bundle is that store plus the usual public authorities.
 */
export const MCP_CA_BUNDLE_FILE = 'mcp-ca-certificates.pem'

type CaSource = (type: 'bundled' | 'system') => string[]

/** The public authorities Node.js ships with plus the system's trusted ones, as PEM; null where Node.js can't list them. */
export function systemCaBundle (getCertificates: CaSource | undefined = (tls as { getCACertificates?: CaSource }).getCACertificates): string | null {
    if (typeof getCertificates !== 'function') {
        return null
    }
    try {
        const certificates = [...new Set([...getCertificates('bundled'), ...getCertificates('system')])]
        return certificates.length ? `${certificates.map(pem => pem.trim()).join('\n')}\n` : null
    } catch {
        return null
    }
}

function writeBundle (file: string, pem: string): void {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, pem, { mode: 0o644 })
}

/**
 * Before a server starts: write the bundle its SSL_CERT_FILE names, if
 * that's AI Chat's bundle, so it follows the system's certificates (IT may
 * replace the inspection's root). Returns the environment to start it
 * with: without SSL_CERT_FILE when there's no bundle there at all (a path
 * synced from another computer, say), since a missing file makes uv and
 * the server trust nothing.
 */
export function refreshCaBundleFor (
    env: Record<string, string>,
    using: { bundle?: () => string | null, write?: (file: string, pem: string) => void, exists?: (file: string) => boolean } = {},
): Record<string, string> {
    const file = env.SSL_CERT_FILE
    if (!file || path.basename(file) !== MCP_CA_BUNDLE_FILE) {
        return env
    }
    const pem = (using.bundle ?? systemCaBundle)()
    try {
        if (pem) {
            (using.write ?? writeBundle)(file, pem)
            return env
        }
    } catch {
        // Kept from last time, if there is one.
    }
    if ((using.exists ?? existsSync)(file)) {
        return env
    }
    return Object.fromEntries(Object.entries(env).filter(([key]) => key !== 'SSL_CERT_FILE'))
}
