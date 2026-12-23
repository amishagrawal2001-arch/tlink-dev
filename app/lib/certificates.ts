import * as tls from 'tls'

type CertificateSource = (type: 'system') => string[]

/**
 * The certificate authorities to trust, as PEM: the public ones that come with Node.js, the ones this
 * computer trusts, and any in `extra` (the text of a CA file).
 *
 * Node.js doesn't look at the computer's own list, so on a network that inspects HTTPS (Zscaler and the
 * like, common at work) its connections fail, though browsers work: they trust the inspection's root
 * certificate, which IT installs on the computer. And passing `ca` replaces the whole list, so a CA file
 * on its own would leave the public authorities out.
 */
export function trustedCertificates (extra?: string, fromSystem: CertificateSource | undefined = (tls as { getCACertificates?: CertificateSource }).getCACertificates): string[] {
    let system: string[] = []
    try {
        system = fromSystem?.('system') ?? []
    } catch (error) {
        console.error('Cannot read the certificates this computer trusts:', error)
    }
    return [...new Set([...tls.rootCertificates, ...system, ...extra ? [extra] : []].map(pem => pem.trim()))]
}
