import { isPort } from './connectionForm'

/** The parts of a profile the jump host check reads. */
export interface JumpHostCandidate {
    id?: string
    type?: string
    options?: { jumpHost?: string | null }
}

/**
 * The SSH profiles that `selfId` can use as its jump host. Compared by id:
 * the profile editor works on a copy, so the profile itself would otherwise
 * be offered. Also leaves out a profile whose own chain of jump hosts comes
 * back to this one, or goes round in a loop: connecting through it would
 * never end.
 */
export function jumpHostChoices<T extends JumpHostCandidate> (profiles: T[], selfId: string | undefined): T[] {
    const byId = new Map<string, T>()
    for (const profile of profiles) {
        if (profile.id) {
            byId.set(profile.id, profile)
        }
    }
    const chainIsUsable = (start: T): boolean => {
        const seen = new Set<string>()
        let current: T | undefined = start
        while (current) {
            if (current.id) {
                if (current.id === selfId || seen.has(current.id)) {
                    return false
                }
                seen.add(current.id)
            }
            const next = current.options?.jumpHost
            current = next ? byId.get(next) : undefined
        }
        return true
    }
    return profiles.filter(p => p.type === 'ssh' && (!selfId || p.id !== selfId) && chainIsUsable(p))
}

/**
 * Whether a listener bound to `host` only takes connections from this
 * computer. An empty address binds every interface.
 */
export function isLoopbackAddress (host: string | null | undefined): boolean {
    const address = (host ?? '').trim().toLowerCase().replace(/^\[(.*)\]$/, '$1')
    return address === 'localhost'
        || address === '::1'
        || /^127(\.\d{1,3}){3}$/.test(address)
        || /^::ffff:127(\.\d{1,3}){3}$/.test(address)
}

/** A known host's key fingerprint as OpenSSH shows it: `SHA256:` and unpadded base64. */
export function knownHostFingerprint (digest: string): string {
    return `SHA256:${digest.replace(/=+$/, '')}`
}

/** Why a port forward can't work, or null. An empty listen address means every address. */
export function forwardProblem (fw: { type: string, port: number, targetAddress: string, targetPort: number }): string|null {
    const hasTarget = fw.type !== 'Dynamic'
    if (!isPort(fw.port) || hasTarget && !isPort(fw.targetPort)) {
        return 'A port has to be a number from 1 to 65535.'
    }
    return hasTarget && !fw.targetAddress.trim() ? 'Enter the address to forward to.' : null
}
