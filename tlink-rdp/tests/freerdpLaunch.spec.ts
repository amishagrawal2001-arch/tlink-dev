import * as path from 'path'
import { bundledFreeRDPEnv, bundledOpenSSLModulesDir, mostInformativeFailure, scrubFreeRDPOutput } from '../src/services/freerdpLaunch'

const APP_FREERDP = '/Applications/NexTerm.app/Contents/Resources/extras/freerdp/mac/sdl-freerdp'
const MODULES = '/Applications/NexTerm.app/Contents/Resources/extras/freerdp/mac/lib/ossl-modules'

describe('bundledFreeRDPEnv', () => {
    const base = { HOME: '/Users/someone', PATH: '/usr/bin', DYLD_LIBRARY_PATH: '/opt/homebrew/lib' }

    it('points OpenSSL at the bundled legacy provider (MD4 for NTLM) when it is there', () => {
        const env = bundledFreeRDPEnv(APP_FREERDP, base, { audioDisabled: false, exists: p => p === path.join(MODULES, 'legacy.dylib') })
        expect(bundledOpenSSLModulesDir(APP_FREERDP)).toBe(MODULES)
        expect(env.OPENSSL_MODULES).toBe(MODULES)
    })

    it('leaves OPENSSL_MODULES alone when the module is missing', () => {
        const env = bundledFreeRDPEnv(APP_FREERDP, { ...base, OPENSSL_MODULES: '/elsewhere' }, { audioDisabled: false, exists: () => false })
        expect(env.OPENSSL_MODULES).toBe('/elsewhere')
    })

    it('drops DYLD_LIBRARY_PATH so Homebrew copies of its libraries are not loaded next to its own', () => {
        const env = bundledFreeRDPEnv(APP_FREERDP, base, { audioDisabled: false, exists: () => true })
        expect(env).not.toHaveProperty('DYLD_LIBRARY_PATH')
        expect(env.HOME).toBe(base.HOME)
        expect(env.PATH).toBe(base.PATH)
        expect(base.DYLD_LIBRARY_PATH).toBe('/opt/homebrew/lib') // input not mutated
    })

    it('passes the audio switch through', () => {
        expect(bundledFreeRDPEnv(APP_FREERDP, base, { audioDisabled: true, exists: () => true }).FREERDP_AUDIO_DISABLE).toBe('1')
        expect(bundledFreeRDPEnv(APP_FREERDP, base, { audioDisabled: false, exists: () => true })).not.toHaveProperty('FREERDP_AUDIO_DISABLE')
    })
})

describe('mostInformativeFailure', () => {
    const transport = new Error('FreeRDP exited with code 147:\n[ERROR][com.freerdp.core] - [transport_read_layer]: ERRCONNECT_CONNECT_TRANSPORT_FAILED [0x0002000D]')

    it('reports the attempt that names the cause (NLA without MD4), not the last bland one', () => {
        const nla = new Error('FreeRDP exited:\n[WARN][com.freerdp.core.rdp] - [log_build_warn_hash]:  * md4: NTLM support not available\nERRCONNECT_CONNECT_TRANSPORT_FAILED')
        expect(mostInformativeFailure([nla, transport, transport])).toBe(nla)
        expect(mostInformativeFailure([transport, transport, nla])).toBe(nla)
    })

    it('prefers a logon failure over transport errors from later security modes', () => {
        const logon = new Error('ERRCONNECT_LOGON_FAILURE [0x00020014]')
        expect(mostInformativeFailure([logon, transport])).toBe(logon)
    })

    it('falls back to the first attempt (NLA) when none says more', () => {
        const first = new Error('first')
        expect(mostInformativeFailure([first, transport])).toBe(first)
        expect(mostInformativeFailure([])).toBeUndefined()
    })
})

describe('scrubFreeRDPOutput', () => {
    // Built at runtime: no password-shaped literals in the repository.
    const secret = ['hunter', String(2 * 21), '!x'].join('')

    it('hides a /p: argument and the password itself', () => {
        const out = scrubFreeRDPOutput(`args: /v:host /u:me /p:${secret} /cert:ignore\nlogon as me with ${secret}`, secret)
        expect(out).not.toContain(secret)
        expect(out).toContain('/p:***')
        expect(out).toContain('/cert:ignore')
    })

    it('hides /p: even without the password, and keeps other output', () => {
        expect(scrubFreeRDPOutput('/p:whatever ERRCONNECT_LOGON_FAILURE')).toBe('/p:*** ERRCONNECT_LOGON_FAILURE')
    })
})
