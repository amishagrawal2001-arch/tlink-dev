/**
 * The license session at start, while running and without its server: who may
 * go on working, and what stays saved.
 *
 * Runs the real service and token storage. Angular, the keychain, the clock
 * and the server are stand-ins.
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
import * as crypto from 'crypto'
import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

const decorator = () => (): void => undefined
jest.mock('@angular/core', () => ({
    Injectable: decorator, Inject: decorator, Optional: decorator, InjectionToken: class {},
    Component: decorator, Input: decorator, Output: decorator, EventEmitter: class { emit (): void { /* nobody listens */ } },
}))

import { TlinkLicenseService } from '../../tlink-license-client/src/lib/tlink-license.service'
import { LicenseTokenStorageService } from '../../tlink-license-client/src/lib/services/tokenStorage.service'
import { ActivationDialogComponent } from '../../tlink-license-client/src/lib/components/activation-dialog/activation-dialog.component'
import { licenseSealedItems } from '../src/licenseFile'
import { licenseKind, refreshRetryDelayMs, serverTime } from '../../tlink-license-client/src/lib/license-policy'

const HOUR = 3600e3
const DAY = 24 * HOUR
const START = Date.UTC(2026, 5, 1, 12)

const keychain = new Map<string, string>()
const local = new Map<string, string>()
const working = {
    getPassword: async (_: string, account: string) => keychain.get(account) ?? null,
    setPassword: async (_: string, account: string, value: string) => { keychain.set(account, value) },
    deletePassword: async (_: string, account: string) => keychain.delete(account),
}
const refused = async (): Promise<never> => { throw new Error('no keychain service') }
const broken = { getPassword: refused, setPassword: refused, deletePassword: refused }
const fingerprint = {
    get: async () => 'f'.repeat(64),
    getLegacy: async () => null,
    getPlatform: () => 'macos',
    getOsVersion: () => '25',
    getPrimaryMac: () => '02:00:00:00:00:01',
}

let keytar: any = working
let services: TlinkLicenseService[] = []
const g = globalThis as any
g.localStorage = {
    getItem: (k: string) => local.get(k) ?? null,
    setItem: (k: string, v: string) => { local.set(k, v) },
    removeItem: (k: string) => { local.delete(k) },
}
g.window = { require: (name: string) => {
    if (name === 'keytar') {return keytar}
    if (name === 'crypto') {return crypto}
    if (name === 'fs') {return fs}
    throw new Error(`not in this test: ${name}`)
} }

const reply = (body: any) => async () => new Response(JSON.stringify(body), { status: 200 })
const offline = async () => { throw new Error('Failed to fetch') }
const silent = (_: string, init: any) => new Promise((_ok, fail) => {
    init.signal.addEventListener('abort', () => fail(new Error('aborted')))
})
const jwt = (claims: any) => ['h', Buffer.from(JSON.stringify(claims)).toString('base64url'), 's'].join('.')
let tokens = 0

/** What the server answers to a sign-in or refresh. Its clock is right, whatever this computer's says. */
function valid (type = 'INDIVIDUAL', more: any = {}, serverNow = Date.now()): any {
    tokens += 1
    return {
        license_status: 'VALID', reason_code: null, device_id: 'dev1', license_id: 'lic1', license_type: type,
        start_date: '2026-06-01', end_date: '2027-06-01',
        access_token: jwt({ exp: Math.floor(serverNow / 1000) + 1800 }), refresh_token: `refresh-${tokens}`,
        access_expires_in_sec: 1800, refresh_expires_in_sec: 86400, ...more,
    }
}
const invalid = (reason: string | null) => ({ license_status: 'INVALID', status: 'INVALID', reason_code: reason })

/** A NexTerm window: its own service on the shared keychain. */
function open (config: any = {}, machine: any = fingerprint): any {
    delete g.__tlinkLicenseServicePrimary
    const service = new TlinkLicenseService({ serverUrl: 'https://license.test/api/v1', ...config }, machine, new LicenseTokenStorageService())
    services.push(service)
    return service
}
function close (service: any): void {
    service.ngOnDestroy()
}
async function signedIn (type = 'INDIVIDUAL', more: any = {}): Promise<any> {
    g.fetch = reply(valid(type, more))
    const service = open()
    await service.bootstrap()
    expect((await service.activateLicense('user@example.com', 'x')).success).toBe(true)
    return service
}
const at = (ms: number): void => { jest.setSystemTime(START + ms) }

beforeEach(() => {
    jest.useFakeTimers({ now: START, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask', 'performance'] })
    keychain.clear()
    local.clear()
    keytar = working
    services = []
    for (const level of ['info', 'warn', 'error', 'group', 'groupEnd'] as const) {
        jest.spyOn(console, level).mockImplementation(() => undefined)
    }
})
afterEach(() => {
    services.forEach(close)
    jest.useRealTimers()
    jest.restoreAllMocks()
})

describe('which license an answer describes', () => {
    test.each([
        ['TRIAL', null, 'INDIVIDUAL', 'TRIAL'],
        ['PAID', null, 'INDIVIDUAL', 'PAID'],
        ['INDIVIDUAL', null, 'INDIVIDUAL', 'PAID'],
        ['ORGANISATION', undefined, 'TEAM', 'PAID'],
        ['ENTERPRISE', null, 'TEAM', 'PAID'],
        ['TEAM', 'PAID', 'TEAM', 'PAID'],
        ['TEAM', 'TRIAL', 'TEAM', 'TRIAL'],
        ['INDIVIDUAL', 'TRIAL', 'INDIVIDUAL', 'TRIAL'],
        [null, null, null, null],
        ['SOMETHING', null, null, null],
    ])('%s / %s', (type, billing, licenseType, billingType) => {
        expect(licenseKind(type, billing)).toEqual({ licenseType, billingType })
    })

    test('the server time comes from its token', () => {
        expect(serverTime(jwt({ exp: 2800 }), 1800)).toBe(1000)
        expect(serverTime(jwt({ iat: 900, exp: 2800 }), 1800)).toBe(900)
        expect(serverTime(jwt({ exp: 2800 }), null)).toBeNull()
        expect(serverTime('not a token', 1800)).toBeNull()
        expect(serverTime(null, 1800)).toBeNull()
    })

    test('retries start after a minute and stay under half an hour', () => {
        expect([1, 2, 3, 6, 50].map(n => refreshRetryDelayMs(n) / 60e3)).toEqual([1, 2, 4, 30, 30])
    })
})

describe.each(['INDIVIDUAL', 'ORGANISATION'])('a paid license (%s)', type => {
    test('works offline after a long weekend, and stays saved', async () => {
        close(await signedIn(type))
        at(90 * HOUR)
        g.fetch = offline
        const s = open()
        expect(await s.bootstrap()).toBe('active')
        expect(s.paidAndWithinSubscription).toBe(true)
        expect(keychain.has('tokens')).toBe(true)
    })

    test('works when the saved sign-in has expired, and asks to sign in again', async () => {
        close(await signedIn(type))
        at(90 * HOUR)
        g.fetch = reply(invalid('INVALID_CREDENTIALS'))
        const s = open()
        expect(await s.bootstrap()).toBe('active')
        expect(s.signInNeeded).toBe(true)
        expect(s.dockPillTooltip).toContain('sign-in has expired')
        expect(keychain.has('tokens')).toBe(true)
        g.fetch = reply(valid(type))
        await s.activateLicense('user@example.com', 'x')
        expect(s.signInNeeded).toBe(false)
    })

    test('goes on after the computer slept for 30 hours', async () => {
        const s = await signedIn(type)
        at(30 * HOUR)
        g.fetch = reply(invalid('INVALID_CREDENTIALS'))
        await s.refreshTick()
        expect(s.licenseStatus).toBe('active')
        expect(s.signInNeeded).toBe(true)
        at(80 * HOUR)
        g.fetch = reply(invalid('SESSION_EXPIRED'))
        await s.triggerHeartbeat()
        expect(s.licenseStatus).toBe('active')
    })

    test('goes on while the server is unreachable for days', async () => {
        const s = await signedIn(type)
        at(49 * HOUR)
        g.fetch = offline
        await s.triggerHeartbeat()
        expect(s.licenseStatus).toBe('active')
    })

    test('ends at its end date', async () => {
        close(await signedIn(type))
        at(370 * DAY)
        g.fetch = offline
        const s = open()
        await s.bootstrap()
        expect(s.shouldBlockApp).toBe(true)
    })

    test.each(['SEAT_REVOKED', 'DEVICE_MISMATCH', 'LICENSE_EXPIRED'])('ends when the server says %s', async reason => {
        const s = await signedIn(type)
        close(s)
        at(HOUR)
        g.fetch = reply(invalid(reason))
        await s.refreshTick()
        expect(s.shouldBlockApp).toBe(true)
        expect(keychain.has('tokens')).toBe(false)

        close(await signedIn(type))
        at(90 * HOUR)
        g.fetch = reply(invalid(reason))
        const next = open()
        await next.bootstrap()
        expect(next.shouldBlockApp).toBe(true)
        expect(next.lastReasonCode).toBe(reason)
    })
})

test('a session saved by an older version, without a billing type, counts as paid', async () => {
    close(await signedIn())
    const saved = JSON.parse(keychain.get('tokens')!)
    keychain.set('tokens', JSON.stringify({ ...saved.bundle, billingType: null }))
    at(90 * HOUR)
    g.fetch = offline
    expect(await open().bootstrap()).toBe('active')
})

test('a license without an end date does not end', async () => {
    close(await signedIn('INDIVIDUAL', { end_date: null }))
    at(400 * DAY)
    g.fetch = offline
    expect(await open().bootstrap()).toBe('active')
})

test('a trial with an account still needs the server every 48 hours', async () => {
    close(await signedIn('TRIAL', { end_date: '2026-07-01' }))
    at(40 * HOUR)
    g.fetch = offline
    const s = open()
    expect(await s.bootstrap()).toBe('active')
    at(50 * HOUR)
    await s.triggerHeartbeat()
    expect(s.shouldBlockApp).toBe(true)

    at(0)
    const second = await signedIn('TRIAL', { end_date: '2026-07-01' })
    at(50 * HOUR)
    g.fetch = reply(invalid('SESSION_EXPIRED'))
    await second.triggerHeartbeat()
    expect(second.shouldBlockApp).toBe(true)
})

test('a server that never answers holds up the start for 3 seconds, not 15', async () => {
    close(await signedIn())
    at(HOUR)
    g.fetch = silent
    const s = open()
    const start = s.bootstrap()
    await jest.advanceTimersByTimeAsync(2900)
    expect(s.licenseStatus).toBe('unknown')
    await jest.advanceTimersByTimeAsync(200)
    expect(await start).toBe('active')
    expect(s.offlineGrace).toBe(false)
    // The answer still counts when it comes.
    await jest.advanceTimersByTimeAsync(13_000)
    expect(s.offlineGrace).toBe(true)
    g.fetch = reply(valid())
    await jest.advanceTimersByTimeAsync(61_000)
    expect(s.offlineGrace).toBe(false)
})

test('a late answer does not undo what the user did meanwhile', async () => {
    close(await signedIn())
    at(HOUR)
    let answer: (x: any) => void = () => undefined
    g.fetch = () => new Promise(resolve => { answer = resolve })
    const s = open()
    const start = s.bootstrap()
    await jest.advanceTimersByTimeAsync(3100)
    await start
    g.fetch = reply({})
    await s.deactivateLicense()
    answer(new Response(JSON.stringify(valid())))
    await jest.advanceTimersByTimeAsync(10)
    expect(s.licenseStatus).toBe('unauthenticated')
    expect(keychain.has('tokens')).toBe(false)
})

describe('without a keychain', () => {
    test('a new install runs on the trial, and has one start date', async () => {
        keytar = broken
        g.fetch = offline
        const first = open()
        expect(await first.bootstrap()).toBe('active')
        expect(first.trialLeft).toBe('30 days')
        at(1.7 * DAY)
        expect(first.trialLeft).toBe('28 days')
        at(29.5 * DAY)
        const last = open()
        expect(await last.bootstrap()).toBe('active')
        expect(last.trialLeft).toBe('12 hours')
        at(31 * DAY)
        const s = open()
        await s.bootstrap()
        expect(s.shouldBlockApp).toBe(true)
        expect(s.blockedReason).toContain('keychain')
    })

    test('signing in works, and says that it was not saved', async () => {
        keytar = broken
        g.fetch = reply(valid())
        const s = open()
        await s.bootstrap()
        const result = await s.activateLicense('user@example.com', 'x')
        expect(result).toMatchObject({ success: true, message: expect.stringContaining('could not save') })
        expect(s.shouldBlockApp).toBe(false)
        await s.deactivateLicense()
        expect(s.licenseStatus).toBe('unauthenticated')
    })

    test.each(['tokens', 'bundle-hmac-key'])('access denied once (%s): says why, and the license is back at the next start', async item => {
        close(await signedIn())
        at(60 * DAY)
        keytar = { ...working, getPassword: async (service: string, account: string) => {
            if (account === item) {throw new Error('User canceled the operation')}
            return working.getPassword(service, account)
        } }
        g.fetch = offline
        const s = open()
        expect(await s.bootstrap()).toBe('unauthenticated')
        expect(s.blockedReason).toContain('Restart NexTerm and allow access')
        close(s)
        keytar = working
        expect(await open().bootstrap()).toBe('active')
    })
})

describe('on a Mac: one key for the license and the saved passwords', () => {
    let folder = ''
    let allowed = true
    let asked: string[] = []
    const seal = (text: string): string => Buffer.from(`sealed ${text}`).toString('base64')
    const platform = {
        getConfigPath: () => path.join(folder, 'config.yaml'),
        encryptSecretData: (plain: string) => allowed ? seal(plain) : null,
        decryptSecretData: (data: string) => {
            const text = Buffer.from(data, 'base64').toString()
            return allowed && text.startsWith('sealed ') ? text.slice(7) : null
        },
    }
    const file = (): string => path.join(folder, 'license.json')
    const items = (): string[] => Object.keys(JSON.parse(fs.readFileSync(file(), 'utf8')).items).sort()
    const start = (): any => open({ sealedItems: licenseSealedItems(platform, 'darwin') })

    beforeEach(() => {
        folder = fs.mkdtempSync(path.join(os.tmpdir(), 'license-'))
        allowed = true
        asked = []
        keytar = { ...working, getPassword: async (service: string, account: string) => {
            // macOS asks only about an item that exists.
            if (keychain.has(account)) {asked.push(account)}
            return working.getPassword(service, account)
        } }
    })
    afterEach(() => { fs.rmSync(folder, { recursive: true }) })

    test('a license from the keychain moves once; after that the keychain is not asked', async () => {
        close(await signedIn())
        // The trial's start is there too; with a license, nobody reads it.
        expect([...keychain.keys()].sort()).toEqual(['bundle-hmac-key', 'clock-hwm', 'tokens', 'trial-start'])
        g.fetch = reply(valid())
        asked = []
        const first = start()
        expect(await first.bootstrap()).toBe('active')
        close(first)
        expect(asked.sort()).toEqual(['bundle-hmac-key', 'clock-hwm', 'tokens'])
        expect([...keychain.keys()]).toEqual(['trial-start'])
        expect(items()).toEqual(['bundle-hmac-key', 'clock-hwm', 'tokens'])
        asked = []
        at(DAY)
        const second = start()
        expect(await second.bootstrap()).toBe('active')
        expect(second.userEmail).toBe('user@example.com')
        expect(asked).toEqual([])
    })

    test('a question denied during the move: nothing is lost, and the next start finishes it', async () => {
        close(await signedIn())
        const allow = keytar
        keytar = { ...allow, getPassword: async (service: string, account: string) => {
            if (account === 'bundle-hmac-key') {throw new Error('User canceled the operation')}
            return allow.getPassword(service, account)
        } }
        const s = start()
        expect(await s.bootstrap()).toBe('unauthenticated')
        expect(s.blockedReason).toContain('Restart NexTerm and allow access')
        close(s)
        keytar = allow
        g.fetch = reply(valid())
        expect(await start().bootstrap()).toBe('active')
        expect([...keychain.keys()]).toEqual(['trial-start'])
    })

    test('the one question denied: says why, keeps the file, and the license is back at the next start', async () => {
        g.fetch = reply(valid())
        const first = start()
        await first.bootstrap()
        await first.activateLicense('user@example.com', 'x')
        close(first)
        const saved = fs.readFileSync(file(), 'utf8')
        allowed = false
        const denied = start()
        expect(await denied.bootstrap()).toBe('unauthenticated')
        expect(denied.blockedReason).toContain('Restart NexTerm and allow access')
        close(denied)
        expect(fs.readFileSync(file(), 'utf8')).toBe(saved)
        allowed = true
        g.fetch = reply(valid())
        expect(await start().bootstrap()).toBe('active')
    })

    test('signing in while access is denied is not undone by the older license in the file', async () => {
        g.fetch = reply(valid())
        const first = start()
        await first.bootstrap()
        await first.activateLicense('user@example.com', 'x')
        close(first)
        allowed = false
        const denied = start()
        await denied.bootstrap()
        expect((await denied.activateLicense('second@example.com', 'x')).success).toBe(true)
        close(denied)
        allowed = true
        const next = start()
        expect(await next.bootstrap()).toBe('active')
        expect(next.userEmail).toBe('second@example.com')
        expect(items()).toContain('tokens')
    })

    test('nothing readable is in the file, and only this user can open it', async () => {
        g.fetch = reply(valid())
        const s = start()
        await s.bootstrap()
        await s.activateLicense('user@example.com', 'x')
        expect(fs.readFileSync(file(), 'utf8')).not.toMatch(/user@example|refresh-/)
        expect(fs.statSync(file()).mode & 0o777).toBe(0o600)
        expect(fs.readdirSync(folder)).toEqual(['license.json'])
    })

    test('signing out removes it, from both places', async () => {
        g.fetch = reply(valid())
        const s = start()
        await s.bootstrap()
        await s.activateLicense('user@example.com', 'x')
        await s.deactivateLicense()
        expect(items()).not.toContain('tokens')
        expect(keychain.has('tokens')).toBe(false)
        close(s)
        const next = start()
        await next.bootstrap()
        expect(next.isLocalTrial).toBe(true)
        expect(next.userEmail).not.toBe('user@example.com')
    })

    test('a file from another computer, or a damaged one, is no reason to refuse anyone', async () => {
        for (const text of [JSON.stringify({ v: 1, items: { tokens: 'b3RoZXI=', 'clock-hwm': 'b3RoZXI=' } }), '{"v":1,"ite']) {
            fs.writeFileSync(file(), text)
            g.fetch = offline
            const s = start()
            expect(await s.bootstrap()).toBe('active')
            expect(s.isLocalTrial).toBe(true)
            close(s)
        }
    })

    test('a folder that cannot be written: the keychain keeps the license, as before', async () => {
        g.fetch = reply(valid())
        const config = { sealedItems: { ...licenseSealedItems(platform, 'darwin')!, file: path.join(folder, 'missing', 'license.json') } }
        const s = open(config)
        await s.bootstrap()
        await s.activateLicense('user@example.com', 'x')
        close(s)
        expect(keychain.has('tokens')).toBe(true)
        expect(await open(config).bootstrap()).toBe('active')
    })

    test('Windows, Linux and the web app keep their own store', () => {
        expect(licenseSealedItems(platform, 'win32')).toBeNull()
        expect(licenseSealedItems(platform, 'linux')).toBeNull()
        expect(licenseSealedItems({ ...platform, getConfigPath: () => null }, 'darwin')).toBeNull()
    })
})

describe('an offline activation code', () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
        modulusLength: 2048,
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    })
    const config = { offlinePublicKey: publicKey }
    const code = (): string => {
        const part = (x: any) => Buffer.from(JSON.stringify(x)).toString('base64url')
        const now = Math.floor(START / 1000)
        const input = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({
            typ: 'offline', email: 'user@example.com', license_id: 'l1', license_type: 'INDIVIDUAL', billing_type: 'PAID',
            end_date: '2027-06-01', device_fingerprint_hash: 'f'.repeat(64), iat: now, exp: now + 180 * 86400,
        })}`
        return `${input}.${crypto.sign('RSA-SHA256', Buffer.from(input), privateKey).toString('base64url')}`
    }
    beforeEach(() => {
        g.fetch = offline
        // The trial is long over.
        keychain.set('trial-start', String(START - 90 * DAY))
    })

    test('survives a start with the clock set wrong', async () => {
        const first = open(config)
        await first.bootstrap()
        expect(await first.redeemOfflineCode(code())).toMatchObject({ success: true })
        close(first)
        at(-6 * HOUR)
        const slow = open(config)
        await slow.bootstrap()
        expect(slow.shouldBlockApp).toBe(true)
        expect(slow.blockedReason).toContain('clock')
        close(slow)
        at(HOUR)
        expect(await open(config).bootstrap()).toBe('active')
    })

    test('survives a start where the machine id cannot be read', async () => {
        const first = open(config)
        await first.redeemOfflineCode(code())
        close(first)
        const s = open(config, { ...fingerprint, get: async () => { throw new Error('Machine identity unavailable') } })
        await s.bootstrap()
        expect(s.blockedReason).toContain('Machine identity unavailable')
        close(s)
        expect(await open(config).bootstrap()).toBe('active')
    })

    test('ends when it expires, and says so at every start', async () => {
        const first = open(config)
        await first.redeemOfflineCode(code())
        close(first)
        for (const day of [181, 182]) {
            at(day * DAY)
            const s = open(config)
            expect(await s.bootstrap()).toBe('unauthenticated')
            expect(s.blockedReason).toContain('expired')
            close(s)
        }
        // A clock set back doesn't bring it back.
        at(170 * DAY)
        keychain.set('clock-hwm', String((START + 182 * DAY) / 1000))
        const s = open(config)
        await s.bootstrap()
        expect(s.shouldBlockApp).toBe(true)
    })

    test('says until when it works, also in the settings, and when to get the next one', async () => {
        const s = open(config)
        expect(s.offlineCodeUntil).toBeNull()
        await s.redeemOfflineCode(code())
        // The settings have a service of their own, which asks the first one.
        const settings = new TlinkLicenseService(null, fingerprint as any, new LicenseTokenStorageService())
        for (const x of [s, settings]) {
            expect(x.offlineCodeUntil).toBe(START + 180 * DAY)
            expect(x.offlineCodeEndsSoon).toBe(false)
        }
        at(174 * DAY)
        expect(settings.offlineCodeEndsSoon).toBe(true)
        at(181 * DAY)
        expect((await s.redeemOfflineCode(code())).message).toContain('at www.tyllink.net, under My Entitlements')
    })

    test('works after the clock was once set 20 days fast, as soon as the server has told the time', async () => {
        at(20 * DAY)
        g.fetch = reply(valid('INDIVIDUAL', {}, START))
        const s = open(config)
        await s.bootstrap()
        await s.activateLicense('user@example.com', 'x')
        await s.deactivateLicense(true)
        close(s)
        at(HOUR)
        const right = open(config)
        await right.bootstrap()
        expect(await right.redeemOfflineCode(code())).toMatchObject({ success: true })
    })
})

describe('two windows', () => {
    test('one window losing its session leaves the sign-in of the other', async () => {
        const a = await signedIn()
        const b = open()
        g.fetch = reply(valid())
        await b.bootstrap()
        await a.deactivateLicense(true)
        const other = valid('INDIVIDUAL', { license_id: 'lic2', device_id: 'dev2' })
        g.fetch = reply(other)
        await a.activateLicense('other@example.com', 'x')
        // The server knows only the new session.
        g.fetch = async (_: string, init: any) => new Response(JSON.stringify(
            JSON.parse(init.body).refresh_token === other.refresh_token ? valid('INDIVIDUAL', { license_id: 'lic2', device_id: 'dev2' }) : invalid('DEVICE_MISMATCH')))
        await b.refreshTick()
        expect(b.licenseStatus).toBe('active')
        expect(b.licenseId).toBe('lic2')
        expect(keychain.has('tokens')).toBe(true)
    })
})

test('an empty server address means the default one', () => {
    const s = open()
    s.serverUrl = '  '
    expect(s.serverUrl).toBe('https://license.test/api/v1')
})

test('the sign-in window opens without the answer of the last time', async () => {
    g.fetch = reply(valid())
    const dialog = new ActivationDialogComponent(open())
    dialog.email = 'me@example.net'
    dialog.password = 'x'
    await dialog.activate()
    expect(dialog.message).toBe('Activation successful')
    dialog.offlineMode = true
    dialog.ngOnChanges({ visible: { currentValue: true } } as any)
    expect([dialog.message, dialog.success, dialog.offlineMode, dialog.email]).toEqual(['', false, false, 'me@example.net'])
})
