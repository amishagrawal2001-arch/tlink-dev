// Pure host-key logic for the host key prompt (no Angular), unit-tested in tests/hostKeyCheck.spec.ts.
import type { KnownHost, KnownHostSelector } from './sshKnownHosts.service'

export interface HostKeyCheckResult {
    /**
     * known: this exact key is remembered.
     * new: nothing is remembered for host:port.
     * changed: the remembered key of this type is different.
     * typeChanged: only keys of other types are remembered for host:port. A server that
     * suddenly offers another key type is as suspicious as one with a different key.
     */
    status: 'known'|'new'|'changed'|'typeChanged'
    /** The remembered keys the presented one is being compared with. */
    remembered: KnownHost[]
}

export function checkHostKey (selector: KnownHostSelector, digest: string, rememberedForHost: KnownHost[]): HostKeyCheckResult {
    const forHost = rememberedForHost.filter(x => x.host === selector.host && x.port === selector.port)
    const sameType = forHost.find(x => x.type === selector.type)
    if (sameType) {
        return { status: sameType.digest === digest ? 'known' : 'changed', remembered: [sameType] }
    }
    if (forHost.length) {
        return { status: 'typeChanged', remembered: forHost }
    }
    return { status: 'new', remembered: [] }
}

/** OpenSSH-style fingerprint (what `ssh-keygen -lf` prints) from a base64 SHA-256 digest. */
export function formatFingerprint (digest: string): string {
    return 'SHA256:' + digest.replace(/=+$/, '')
}

export function formatHostPort (host: string, port: number): string {
    // Bracket IPv6 literals so the port isn't read as part of the address
    return host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`
}
