import { BillingType, LicenseType } from './models/license.models'

/**
 * The license an answer (or a saved session) describes.
 *
 * The Tyllink server sends one field, `license_type`: TRIAL, INDIVIDUAL or
 * ORGANISATION, and no `billing_type`. Without this mapping a paying user had
 * no billing type, so nothing that protects a paid license applied: after two
 * days without the server they were signed out.
 */
export function licenseKind (type: string | null | undefined, billing: string | null | undefined): { licenseType: LicenseType | null, billingType: BillingType | null } {
    switch (type) {
        case 'TRIAL':
        case 'PAID':
            return { licenseType: 'INDIVIDUAL', billingType: type }
        case 'INDIVIDUAL':
            return { licenseType: 'INDIVIDUAL', billingType: billing === 'TRIAL' ? 'TRIAL' : 'PAID' }
        case 'TEAM':
        case 'ORG':
        case 'ORGANISATION':
        case 'ENTERPRISE':
            return { licenseType: 'TEAM', billingType: billing === 'TRIAL' ? 'TRIAL' : 'PAID' }
        default:
            return { licenseType: null, billingType: billing === 'TRIAL' || billing === 'PAID' ? billing : null }
    }
}

/**
 * The server's clock when it issued `accessToken`, in unix seconds, or null
 * when the token doesn't say. This computer's own clock may be wrong.
 */
export function serverTime (accessToken: string | null | undefined, expiresInSec: number | null | undefined): number | null {
    try {
        const payload = (accessToken ?? '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
        const claims = JSON.parse(Buffer.from(payload, 'base64').toString('utf8'))
        const issued = typeof claims.iat === 'number' ? claims.iat : claims.exp - (expiresInSec ?? NaN)
        return Number.isFinite(issued) && issued > 0 ? Math.floor(issued) : null
    } catch {
        return null
    }
}

/** How long to wait after `failures` refreshes in a row without an answer: 1 minute, doubling to 30. */
export function refreshRetryDelayMs (failures: number): number {
    return Math.min(30, 2 ** Math.max(0, failures - 1)) * 60 * 1000
}
