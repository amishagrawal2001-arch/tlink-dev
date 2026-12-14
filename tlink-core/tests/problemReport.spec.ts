import {
    buildProblemReport,
    describeLogCall,
    describeSendError,
    formatDiagnostics,
    formatProblemReport,
    installRecentErrorCapture,
    isPlausibleEmail,
    MAX_DESCRIPTION_LENGTH,
    MAX_ERROR_LENGTH,
    MAX_PAYLOAD_BYTES,
    MAX_RECENT_ERRORS,
    ProblemReportInput,
    RecentErrorLog,
    scrubDiagnostics,
} from '../src/utils/problemReport'

// Token-shaped values are built here, never written out whole, so the repo
// holds nothing a secret scanner would flag.
const fakeToken = (prefix: string, length: number) => prefix + 'Ab3'.repeat(Math.ceil(length / 3)).slice(0, length)
const fakeJwt = () => ['eyJ' + 'hbGciOiJIUzI1', 'eyJ' + 'zdWIiOiIxMjM0', 'c2lnbmF0dXJlX3ZhbHVl'].join('.')

function input (overrides: Partial<ProblemReportInput> = {}): ProblemReportInput {
    return {
        clientReportId: '00000000-0000-4000-8000-000000000001',
        description: '  The SFTP panel stays empty after connecting.  ',
        contactEmail: '  user@example.com ',
        includeDiagnostics: true,
        app: {
            name: 'NexTerm',
            version: '2.1.13',
            platform: 'darwin',
            arch: 'arm64',
            osRelease: '25.6.0',
            locale: 'en-US',
            plugins: ['tlink-extra'],
        },
        license: {
            deviceId: 'dev-1',
            licenseId: 'lic-1',
            productCode: 'NEXTERM',
            status: 'active',
            licenseType: 'INDIVIDUAL',
            deviceFingerprint: 'ab'.repeat(32),
        },
        recentErrors: [],
        ...overrides,
    }
}

describe('scrubDiagnostics', () => {
    it('removes bearer tokens and JWTs', () => {
        const token = fakeToken('', 32)
        const out = scrubDiagnostics(`GET /x failed, headers {"Authorization":"Bearer ${token}"} id ${fakeJwt()}`)
        expect(out).not.toContain(token)
        expect(out).not.toContain('eyJhbGci')
        expect(out).toContain('"Authorization":"Bearer [removed]"')
        expect(scrubDiagnostics('authorization: Basic YWRtaW46TGFiMnBhc3M5')).toBe('authorization: Basic [removed]')
    })

    it('removes provider keys', () => {
        for (const key of [fakeToken('gh' + 'p_', 36), fakeToken('sk-' + 'ant-', 40), fakeToken('xox' + 'b-', 24)]) {
            expect(scrubDiagnostics(`using ${key} now`)).toBe('using [removed] now')
        }
    })

    it('removes the password from a URL and keeps the user and host', () => {
        const out = scrubDiagnostics('connect ssh://admin:Hunt3r2pass@192.0.2.10:22 failed')
        expect(out).toBe('connect ssh://admin:[removed]@192.0.2.10:22 failed')
    })

    it('removes secret query parameters and keeps the others', () => {
        const out = scrubDiagnostics('fetch https://api.example.com/v1/x?page=2&token=abc123def&sort=asc')
        expect(out).toBe('fetch https://api.example.com/v1/x?page=2&token=[removed]&sort=asc')
    })

    it('removes key = value and JSON secrets', () => {
        expect(scrubDiagnostics('login failed: password=Lab2pass9 user=root')).toBe('login failed: password=[removed] user=root')
        expect(scrubDiagnostics('{"user":"root","password":"Lab2pass9"}')).toBe('{"user":"root","password":"[removed]"}')
        expect(scrubDiagnostics('snmp community: n0tpublic')).toBe('snmp community: [removed]')
    })

    it('removes a private key block, even a cut-off one', () => {
        const begin = '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----'
        const end = '-----END OPENSSH ' + 'PRIVATE KEY-----'
        expect(scrubDiagnostics(`key: ${begin}\nb3BlbnNzaC1rZXk\n${end} done`)).toBe('key: [private key removed] done')
        expect(scrubDiagnostics(`key: ${begin}\nb3BlbnNzaC1rZXk`)).toBe('key: [private key removed]')
    })

    it('leaves ordinary errors alone', () => {
        for (const text of [
            'Failed to connect to qfx-01 port 22: Connection refused',
            'Password prompt not detected after 10s',
            'TypeError: Cannot read properties of undefined (reading \'token\')',
            'at SSHSession.start (ssh.ts:120:5)',
        ]) {
            expect(scrubDiagnostics(text)).toBe(text)
        }
    })

    it('is idempotent', () => {
        const once = scrubDiagnostics('password=Lab2pass9 token: abcdef12')
        expect(scrubDiagnostics(once)).toBe(once)
    })
})

describe('describeLogCall', () => {
    it('drops %c styling and its CSS arguments', () => {
        expect(describeLogCall(['%c[license:http] ✗ POST support/reports', 'color:#dc2626;font-weight:600', 'request timed out']))
            .toBe('[license:http] ✗ POST support/reports request timed out')
    })

    it('uses an error\'s stack and short JSON for objects', () => {
        const error = new Error('boom')
        expect(describeLogCall(['Failed:', error])).toContain('Error: boom\n')
        expect(describeLogCall(['state', { a: 1 }])).toBe('state {"a":1}')
        expect(describeLogCall([{ big: 'x'.repeat(600) }]).length).toBeLessThanOrEqual(501)
    })

    it('survives objects JSON can\'t write', () => {
        const loop: any = {}
        loop.self = loop
        expect(describeLogCall(['loop', loop])).toBe('loop [object Object]')
    })
})

describe('RecentErrorLog', () => {
    it('keeps the newest entries, oldest first', () => {
        const log = new RecentErrorLog()
        for (let i = 0; i < MAX_RECENT_ERRORS + 5; i++) {
            log.add('error', [`error ${i}`], new Date(Date.UTC(2026, 11, 14, 0, 0, i)))
        }
        const list = log.list()
        expect(list).toHaveLength(MAX_RECENT_ERRORS)
        expect(list[0].message).toBe('error 5')
        expect(list[list.length - 1]).toEqual({ time: '2026-12-14T00:01:44.000Z', level: 'error', message: `error ${MAX_RECENT_ERRORS + 4}` })
    })

    it('shortens long messages and skips empty ones', () => {
        const log = new RecentErrorLog()
        log.add('warn', ['x'.repeat(MAX_ERROR_LENGTH + 50)])
        log.add('warn', [''])
        expect(log.list()).toHaveLength(1)
        expect(log.list()[0].message).toHaveLength(MAX_ERROR_LENGTH + 1)
    })
})

describe('installRecentErrorCapture', () => {
    it('records errors and warnings and still prints them', () => {
        const printed: any[][] = []
        const target = {
            error: (...args: any[]) => { printed.push(['error', ...args]) },
            warn: (...args: any[]) => { printed.push(['warn', ...args]) },
        }
        const log = new RecentErrorLog()
        const undo = installRecentErrorCapture(log, target)
        target.error('SSH failed', 42)
        target.warn('slow')
        expect(printed).toEqual([['error', 'SSH failed', 42], ['warn', 'slow']])
        expect(log.list().map(e => [e.level, e.message])).toEqual([['error', 'SSH failed 42'], ['warn', 'slow']])

        undo()
        target.error('after')
        expect(log.list()).toHaveLength(2)
        expect(printed).toHaveLength(3)
    })

    it('does not recurse when describing an argument logs again', () => {
        const target = { error: (..._args: any[]) => undefined, warn: (..._args: any[]) => undefined }
        const log = new RecentErrorLog()
        installRecentErrorCapture(log, target)
        const noisy = { toJSON: () => { target.error('inside'); return 'noisy' } }
        target.error('outer', noisy)
        expect(log.list().map(e => e.message)).toEqual(['outer "noisy"'])
    })

    it('records uncaught errors and rejections', () => {
        const listeners: Record<string, (event: any) => void> = {}
        const events = { addEventListener: (type: string, fn: (event: any) => void) => { listeners[type] = fn } }
        const log = new RecentErrorLog()
        installRecentErrorCapture(log, { error: () => undefined, warn: () => undefined }, events)
        listeners.error({ error: new Error('kaboom') })
        listeners.unhandledrejection({ reason: 'no route' })
        const messages = log.list().map(e => e.message)
        expect(messages[0]).toContain('Error: kaboom')
        expect(messages[1]).toBe('Unhandled promise rejection: no route')
    })
})

describe('buildProblemReport', () => {
    it('sends trimmed text in the server\'s field names', () => {
        const payload = buildProblemReport(input({ recentErrors: [{ time: 't', level: 'error', message: 'password=Lab2pass9' }] }))
        expect(payload.description).toBe('The SFTP panel stays empty after connecting.')
        expect(payload.contact_email).toBe('user@example.com')
        expect(payload.app).toEqual({ name: 'NexTerm', version: '2.1.13', platform: 'darwin', arch: 'arm64', os_release: '25.6.0', locale: 'en-US', plugins: ['tlink-extra'] })
        expect(payload.license?.device_fingerprint).toBe('ab'.repeat(32))
        expect(payload.diagnostics?.recent_errors).toEqual([{ time: 't', level: 'error', message: 'password=[removed]' }])
    })

    it('sends only the words and the app without diagnostics', () => {
        const payload = buildProblemReport(input({ includeDiagnostics: false, contactEmail: '  ', recentErrors: [{ time: 't', level: 'error', message: 'x' }] }))
        expect(payload.contact_email).toBeNull()
        expect(payload.license).toBeNull()
        expect(payload.diagnostics).toBeNull()
        expect(payload.app.version).toBe('2.1.13')
    })

    it('writes the home folder as ~ in error messages', () => {
        const payload = buildProblemReport(input({
            homeDir: '/Users/someone/',
            recentErrors: [{ time: 't', level: 'error', message: 'Error reading /Users/someone/.ssh/config, cwd /Users/someone, not /Users/someone2/x or /Users/someone.bak' }],
        }))
        expect(payload.diagnostics?.recent_errors[0].message).toBe('Error reading ~/.ssh/config, cwd ~, not /Users/someone2/x or /Users/someone.bak')
    })

    it('limits the description', () => {
        const payload = buildProblemReport(input({ description: 'y'.repeat(MAX_DESCRIPTION_LENGTH + 10) }))
        expect(payload.description).toHaveLength(MAX_DESCRIPTION_LENGTH)
    })

    it('drops the oldest errors to stay under the size limit', () => {
        // Three bytes a character: 100 of these would be about 600 KB.
        const recentErrors = Array.from({ length: MAX_RECENT_ERRORS }, (_, i) => ({
            time: `t${i}`, level: 'error' as const, message: `${i} ` + '€'.repeat(MAX_ERROR_LENGTH - 5),
        }))
        const payload = buildProblemReport(input({ recentErrors }))
        const size = new TextEncoder().encode(JSON.stringify(payload)).length
        const kept = payload.diagnostics!.recent_errors
        expect(size).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES)
        expect(kept.length).toBeGreaterThan(10)
        expect(kept.length).toBeLessThan(MAX_RECENT_ERRORS)
        expect(kept[kept.length - 1].time).toBe(`t${MAX_RECENT_ERRORS - 1}`)
    })
})

describe('formatting', () => {
    it('shows the user what goes with their words', () => {
        const text = formatDiagnostics(buildProblemReport(input({ recentErrors: [{ time: '2026-12-14T00:00:00.000Z', level: 'warn', message: 'slow' }] })))
        expect(text).toContain('App: NexTerm 2.1.13')
        expect(text).toContain('License: active (INDIVIDUAL)')
        expect(text).toContain('Recent errors and warnings (1):\n[2026-12-14T00:00:00.000Z] warn: slow')
    })

    it('leaves the license and errors out when diagnostics are off', () => {
        const text = formatDiagnostics(buildProblemReport(input({ includeDiagnostics: false })))
        expect(text).toContain('Plugins added: tlink-extra')
        expect(text).not.toMatch(/License|Device|Recent errors/)
    })

    it('copies the whole report as text', () => {
        const text = formatProblemReport(buildProblemReport(input()))
        expect(text.startsWith('NexTerm problem report 00000000-0000-4000-8000-000000000001\n')).toBe(true)
        expect(text).toContain('What happened:\nThe SFTP panel stays empty after connecting.\n')
        expect(text).toContain('Email for replies: user@example.com')
    })
})

describe('isPlausibleEmail', () => {
    it('accepts addresses and refuses other text', () => {
        expect(isPlausibleEmail('user@example.com')).toBe(true)
        expect(isPlausibleEmail(' user@example.co.uk ')).toBe(true)
        expect(isPlausibleEmail('user@localhost')).toBe(false)
        expect(isPlausibleEmail('not an email')).toBe(false)
    })
})

describe('describeSendError', () => {
    it('says what went wrong in plain words', () => {
        expect(describeSendError({ code: 'TIMEOUT' })).toBe('The Tyllink server took too long to answer.')
        expect(describeSendError({ code: 'NETWORK' })).toContain('Couldn\'t reach the Tyllink server')
        expect(describeSendError({ status: 404 })).toBe('The Tyllink server doesn\'t take problem reports yet.')
        expect(describeSendError({ status: 413 })).toContain('Untick "Include diagnostics"')
        expect(describeSendError({ status: 429, retryAfter: 90 })).toBe('Too many reports from this device. Try again in 2 minutes.')
        expect(describeSendError({ status: 429, retryAfter: 60 })).toBe('Too many reports from this device. Try again in 1 minute.')
        expect(describeSendError({ status: 429 })).toBe('Too many reports from this device. Try again later.')
        expect(describeSendError({ status: 422, detail: 'description is empty' })).toBe('The server didn\'t accept the report: description is empty')
        expect(describeSendError({ status: 502 })).toBe('The Tyllink server had a problem (502).')
    })
})
