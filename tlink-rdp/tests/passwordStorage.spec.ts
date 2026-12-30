import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'

/** The Mac's keychain: `service account` → value, and what macOS asked the user about. */
const keychain = new Map<string, string>()
let asked: string[] = []
let denied = false

jest.mock('keytar', () => ({
    getPassword: async (service: string, account: string) => {
        const name = `${service} ${account}`
        if (!keychain.has(name)) {return null}
        asked.push(name)
        if (denied) {throw new Error('User canceled the operation')}
        return keychain.get(name)
    },
    setPassword: async (service: string, account: string, value: string) => { keychain.set(`${service} ${account}`, value) },
    deletePassword: async (service: string, account: string) => keychain.delete(`${service} ${account}`),
}), { virtual: true })
jest.mock('@angular/core', () => ({ Injectable: () => () => undefined }), { virtual: true })
jest.mock('tlink-core', () => ({ sealedItemsPlace: jest.requireActual('../../tlink-core/src/sealedItems').sealedItemsPlace }), { virtual: true })

import { RDPPasswordStorageService } from '../src/services/passwordStorage.service'

let folder = ''
let hasKey = true
const realPlatform = process.platform
const runOn = (name: string): void => { Object.defineProperty(process, 'platform', { value: name }) }
const file = (): string => path.join(folder, 'rdp-passwords.json')

/** What a start of the app gives: nothing is kept in memory between two of these. */
function start (vault: any = { isEnabled: () => false }): RDPPasswordStorageService {
    const seal = (text: string): string => Buffer.from(`sealed ${text}`).toString('base64')
    return new RDPPasswordStorageService(vault, {
        getConfigPath: () => path.join(folder, 'config.yaml'),
        encryptSecretData: (plain: string) => hasKey ? seal(plain) : null,
        decryptSecretData: (data: string) => hasKey ? Buffer.from(data, 'base64').toString().slice(7) : null,
    } as any)
}
const profile = (user = 'operator', host = 'server-1.example.net', port?: number): any => ({ options: { user, host, port } })
const OLD = 'rdp@server-1.example.net:3389 operator'

beforeEach(() => {
    folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rdp-'))
    keychain.clear()
    asked = []
    denied = false
    hasKey = true
    runOn('darwin')
})
afterEach(() => {
    runOn(realPlatform)
    fs.rmSync(folder, { recursive: true })
})

describe('Remote Desktop passwords on a Mac', () => {
    it('moves a password out of the keychain when it is first used; after that macOS has nothing to ask', async () => {
        keychain.set(OLD, 'first')
        expect(await start().loadPassword(profile())).toBe('first')
        expect(asked).toEqual([OLD])
        expect(keychain.size).toBe(0)
        expect(await start().loadPassword(profile())).toBe('first')
        expect(asked).toEqual([OLD])
    })

    it('saves without the keychain, unreadable, for this user only', async () => {
        await start().savePassword(profile(), 'first')
        expect(keychain.size).toBe(0)
        expect(fs.readFileSync(file(), 'utf8')).not.toContain('first')
        expect(fs.statSync(file()).mode & 0o777).toBe(0o600)
        expect(await start().loadPassword(profile())).toBe('first')
        expect(asked).toEqual([])
    })

    it('keeps the passwords of different users, hosts and ports apart', async () => {
        const all = [profile(), profile('second'), profile('operator', 'server-2.example.net'), profile('operator', 'server-1.example.net', 3390)]
        const storage = start()
        for (const [i, p] of all.entries()) {await storage.savePassword(p, `pass ${i}`)}
        for (const [i, p] of all.entries()) {expect(await start().loadPassword(p)).toBe(`pass ${i}`)}
        await start().deletePassword(all[1])
        expect(await start().loadPassword(all[1])).toBeNull()
        expect(await start().loadPassword(all[0])).toBe('pass 0')
    })

    it('a denied question loses nothing', async () => {
        keychain.set(OLD, 'first')
        denied = true
        await expect(start().loadPassword(profile())).rejects.toThrow()
        expect(keychain.get(OLD)).toBe('first')
        denied = false
        expect(await start().loadPassword(profile())).toBe('first')
    })

    it('without the app\'s key the keychain is used as before', async () => {
        hasKey = false
        await start().savePassword(profile(), 'first')
        expect(keychain.get(OLD)).toBe('first')
        expect(await start().loadPassword(profile())).toBe('first')
        expect(fs.existsSync(file())).toBe(false)
    })

    it('Clear Saved removes it from both places', async () => {
        keychain.set(OLD, 'older')
        await start().savePassword(profile(), 'first')
        keychain.set(OLD, 'older')
        await start().deletePassword(profile())
        expect(keychain.size).toBe(0)
        expect(await start().loadPassword(profile())).toBeNull()
    })
})

it('Windows and Linux keep using their own store', async () => {
    for (const name of ['win32', 'linux']) {
        keychain.clear()
        runOn(name)
        await start().savePassword(profile(), 'first')
        expect(keychain.get(OLD)).toBe('first')
        expect(await start().loadPassword(profile())).toBe('first')
        expect(fs.existsSync(file())).toBe(false)
    }
})

it('says so when there is no user name to save the password under', async () => {
    await expect(start().savePassword(profile(' '), 'first')).rejects.toThrow('Enter the user name first')
    expect(keychain.size).toBe(0)
})

it('with the vault on, only the vault is used', async () => {
    const secrets: any[] = []
    const vault = { isEnabled: () => true, addSecret: async (s: any) => { secrets.push(s) }, getSecret: async () => secrets[0] }
    await start(vault).savePassword(profile(), 'first')
    expect(secrets).toEqual([{ type: 'rdp:password', key: { user: 'operator', host: 'server-1.example.net', port: 3389 }, value: 'first' }])
    expect(await start(vault).loadPassword(profile())).toBe('first')
    expect([keychain.size, fs.existsSync(file())]).toEqual([0, false])
})
