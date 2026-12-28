import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { describeSetError, gnmicRpcError, parseSetResponse, parseSetValue, setArgs, setEncoding, validateSetChanges } from '../src/services/gnmicOutput'
import { GnmiChangeLogService } from '../src/services/changeLog.service'
import { GnmiProfile } from '../src/api'

jest.mock('@angular/core', () => ({ Injectable: () => () => undefined }))
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { GnmiService } = require('../src/services/gnmi.service')

// What gnmic 0.46 printed for these cases against a fake gNMI target.
const GNMIC_SET_OK = `{
  "source": "127.0.0.1:57411",
  "timestamp": 1797690139884000000,
  "time": "2026-12-19T19:52:19.884+05:30",
  "results": [
    {
      "operation": "UPDATE",
      "path": "interfaces/interface[name=Ethernet1]/config/description"
    }
  ]
}`
const GNMIC_SET_REFUSED = 'target "127.0.0.1:57411" set request failed: target "127.0.0.1:57411" SetRequest failed: rpc error: code = InvalidArgument desc = mtu must be a whole number from 68 to 9216, got 99999\nError: one or more requests failed'

describe('parseSetValue', () => {
    it('reads JSON, and takes anything else as a string', () => {
        expect(parseSetValue('1500')).toBe(1500)
        expect(parseSetValue('true')).toBe(true)
        expect(parseSetValue('"1500"')).toBe('1500')
        expect(parseSetValue(' {"mtu": 9000} ')).toEqual({ mtu: 9000 })
        expect(parseSetValue('uplink to core-1')).toBe('uplink to core-1')
        expect(parseSetValue('  padded  ')).toBe('padded')
    })
})

describe('validateSetChanges', () => {
    it('trims paths and drops the value of a delete', () => {
        expect(validateSetChanges([
            { op: 'update', path: ' /a/b ', value: 1 },
            { op: 'delete', path: '/a/c', value: 'ignored' },
        ])).toEqual([{ op: 'update', path: '/a/b', value: 1 }, { op: 'delete', path: '/a/c' }])
    })

    it('refuses an empty request, a relative or root path, and a missing value', () => {
        expect(() => validateSetChanges([])).toThrow('Nothing to change')
        expect(() => validateSetChanges([{ op: 'delete', path: 'a/b' }])).toThrow('starts with /')
        expect(() => validateSetChanges([{ op: 'delete', path: '/' }])).toThrow('starts with /')
        expect(() => validateSetChanges([{ op: 'update', path: '/a' }])).toThrow('new value for /a')
        expect(() => validateSetChanges([{ op: 'replace', path: '/a', value: '' }])).toThrow('new value for /a')
    })
})

describe('setArgs', () => {
    it('sends values as JSON, paired with their paths, in order', () => {
        expect(setArgs([
            { op: 'update', path: '/i[name=e1]/config/description', value: 'to core' },
            { op: 'replace', path: '/i[name=e2]/config', value: { mtu: 9000 } },
            { op: 'delete', path: '/i[name=e1]/config/mtu' },
            { op: 'update', path: '/system/config/hostname', value: 'r1' },
        ])).toEqual([
            'set',
            '--update-path', '/i[name=e1]/config/description', '--update-value', '"to core"',
            '--replace-path', '/i[name=e2]/config', '--replace-value', '{"mtu":9000}',
            '--delete', '/i[name=e1]/config/mtu',
            '--update-path', '/system/config/hostname', '--update-value', '"r1"',
            '--format', 'json',
        ])
    })
})

describe('parseSetResponse and describeSetError', () => {
    it('reads what the target applied', () => {
        expect(parseSetResponse(GNMIC_SET_OK)).toEqual({
            results: [{ op: 'update', path: '/interfaces/interface[name=Ethernet1]/config/description' }],
            timestampNs: 1797690139884000000,
        })
        expect(parseSetResponse(`[${GNMIC_SET_OK}]`).results).toHaveLength(1)
        expect(() => parseSetResponse('not json')).toThrow('not JSON')
    })

    it('turns gnmic\'s error into the device\'s reason', () => {
        expect(describeSetError(GNMIC_SET_REFUSED)).toBe('The device refused the change (InvalidArgument): mtu must be a whole number from 68 to 9216, got 99999')
        expect(describeSetError('dial tcp 127.0.0.1:1: connect: connection refused\nError: one or more requests failed')).toBe('dial tcp 127.0.0.1:1: connect: connection refused')
    })

    it('finds the gRPC code and the device\'s reason', () => {
        expect(gnmicRpcError('target "t" get request failed: rpc error: code = NotFound desc = /a/b: not found\nError: one or more requests failed')).toEqual({ code: 'NotFound', desc: '/a/b: not found' })
        expect(gnmicRpcError('dial tcp: connection refused')).toBeNull()
    })

    it('sends JSON values with a JSON encoding', () => {
        expect(setEncoding('JSON')).toBe('JSON')
        expect(setEncoding('JSON_IETF')).toBe('JSON_IETF')
        expect(setEncoding('PROTO')).toBe('JSON_IETF')
        expect(setEncoding(undefined)).toBe('JSON_IETF')
    })
})

describe('GnmiService.set', () => {
    let dir: string
    let changeLog: GnmiChangeLogService
    const profile = (writesEnabled?: boolean): GnmiProfile => ({
        id: 'gnmi:test/1', name: 'lab target', type: 'gnmi',
        options: { host: '127.0.0.1', port: 57411, username: 'tester', password: 'pw-not-logged', security: 'insecure', writesEnabled },
    } as GnmiProfile)
    const service = (): any => {
        const s = new GnmiService({ create: () => ({ debug () {}, info () {}, warn () {}, error () {} }) }, { getGnmicPath: () => '/fake/gnmic' }, changeLog, { withLogin: async (p: GnmiProfile) => p })
        return s
    }
    const change = { op: 'update' as const, path: '/interfaces/interface[name=Ethernet1]/config/description', value: 'to core' }

    test('reads the encodings gnmic 0.46 prints', () => {
        const raw = '{"version": "0.8.0", "supported-models": [{"name": "openconfig-system"}], "encodings": ["JSON", "JSON_IETF"]}'
        expect(service().parseCapabilities(raw)).toMatchObject({ gnmiVersion: '0.8.0', supportedEncodings: ['JSON', 'JSON_IETF'] })
    })

    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gnmi-changes-'))
        changeLog = new GnmiChangeLogService()
        changeLog.rootDir = () => dir
    })
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

    it('refuses before running gnmic unless the profile allows changes', async () => {
        for (const writesEnabled of [undefined, false]) {
            const s = service()
            const run = jest.spyOn(s, 'runOneShot')
            await expect(s.set(profile(writesEnabled), [change])).rejects.toThrow('Changes are turned off for lab target')
            expect(run).not.toHaveBeenCalled()
        }
        expect(fs.readdirSync(dir)).toEqual([])
    })

    it('logs the request before sending it, then what the target applied', async () => {
        const s = service()
        const target = profile(true)
        const run = jest.spyOn(s, 'runOneShot').mockImplementation(async (args: any) => {
            // the "sending" line is already on disk when gnmic runs
            expect(changeLog.read(target).map(l => l.event)).toEqual(['sending'])
            expect(args).toEqual(expect.arrayContaining(['-e', 'JSON_IETF', 'set', '--update-value', '"to core"']))
            expect(args).not.toContain('pw-not-logged')
            return GNMIC_SET_OK
        })
        const before = [{ path: change.path, value: 'uplink' }]
        const result = await s.set(target, [change], before)
        expect(run).toHaveBeenCalledTimes(1)
        expect(result.results).toEqual([{ op: 'update', path: change.path }])
        const lines = changeLog.read(target)
        expect(lines.map(l => l.event)).toEqual(['sending', 'applied'])
        expect(lines[0]).toMatchObject({ target: 'lab target', address: '127.0.0.1:57411', username: 'tester', changes: [change], before })
        expect(lines[1].id).toBe(lines[0].id)
        const text = fs.readFileSync(changeLog.fileFor(target), 'utf8')
        expect(text).not.toContain('pw-not-logged')
        expect(fs.statSync(changeLog.fileFor(target)).mode & 0o077).toBe(0)
    })

    it('logs a refused change with the device\'s reason and rethrows it', async () => {
        const s = service()
        const target = profile(true)
        jest.spyOn(s, 'runOneShot').mockRejectedValue(new Error(GNMIC_SET_REFUSED))
        await expect(s.set(target, [change])).rejects.toThrow('The device refused the change (InvalidArgument): mtu must be')
        const lines = changeLog.read(target)
        expect(lines.map(l => l.event)).toEqual(['sending', 'failed'])
        expect(lines[1].error).toContain('InvalidArgument')
    })

    it('sends nothing when the change log can\'t be written', async () => {
        const s = service()
        const blocker = path.join(dir, 'not-a-folder')
        fs.writeFileSync(blocker, '')
        changeLog.rootDir = () => path.join(blocker, 'sub')
        const run = jest.spyOn(s, 'runOneShot')
        await expect(s.set(profile(true), [change])).rejects.toThrow('change log can\'t be written')
        expect(run).not.toHaveBeenCalled()
    })

    it('checks the changes before logging anything', async () => {
        const s = service()
        await expect(s.set(profile(true), [{ op: 'update', path: 'relative/path', value: 1 }])).rejects.toThrow('starts with /')
        expect(fs.readdirSync(dir)).toEqual([])
    })
})
