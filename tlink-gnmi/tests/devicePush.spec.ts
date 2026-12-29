import { Subject } from 'rxjs'
import { deviceSetup } from '../src/deviceSetup'
import { GnmiProfileOptions } from '../src/api'
import { CliRunner, plainText } from '../src/push/cliRunner'
import { PushSession } from '../src/push/pushSession'

type Vendor = NonNullable<GnmiProfileOptions['vendor']>

/** A device: answers each command like the real one would, from a small state. */
class FakeDevice {
    output$ = new Subject<string>()
    closed$ = new Subject<void>()
    sent: string[] = []
    isClosed = false

    constructor (public prompt: string, private answer: (command: string, device: FakeDevice) => string | null, banner = '') {
        setTimeout(() => this.output$.next(`${banner}${this.prompt}`))
    }

    write (text: string): void {
        const command = text.replace(/\n$/, '')
        this.sent.push(command)
        const said = this.answer(command, this)
        if (said === null) { return }
        setTimeout(() => {
            this.output$.next(`${command}\r\n`)
            this.output$.next(said ? `${said.replace(/\n/g, '\r\n')}\r\n${this.prompt}` : this.prompt)
        })
    }

    async close (): Promise<void> {
        this.isClosed = true
    }
}

const quiet = { first: 12, each: 6 }
const push = (vendor: Vendor, device: FakeDevice, options: { encrypted?: boolean, login?: boolean, test?: () => Promise<void> } = {}) => {
    const setup = deviceSetup({ vendor, host: 'switch-1.example.net', port: undefined as any }, options.encrypted ?? false, options.login ?? true)!
    return new PushSession({
        vendor,
        setup,
        openCli: async () => device,
        test: options.test ?? (async () => undefined),
        isFinal: reason => reason === 'refused',
        onChange: () => undefined,
        testForMs: 60,
        testEveryMs: 20,
        quiet,
    })
}

// ─── A Junos device ─────────────────────────────────────────────────

const GRPC = 'system services extension-service request-response grpc'

function junos (start: { shell?: boolean, has?: string[], locked?: boolean, certificate?: boolean, refuses?: RegExp, checkFails?: boolean } = {}) {
    const state = { committed: start.has ?? [], candidate: [] as string[], before: null as string[] | null, trial: false, certificate: !!start.certificate, level: '' }
    const OP = 'root@switch-1> '
    const CONF = '[edit]\r\nroot@switch-1# '
    const at = (path: string) => `${state.level ? `${state.level} ` : ''}${path}`
    const device = new FakeDevice(start.shell ? '[vrf:none] root@switch-1:~# ' : OP, (command, d) => {
        if (start.refuses?.test(command)) { return '              ^\nsyntax error.' }
        if (command === 'cli') { d.prompt = OP; return '' }
        if (command.startsWith('set cli ')) { return 'Screen length set to 0' }
        if (command === 'configure exclusive') {
            if (start.locked) { return 'error: configuration database modified\n  admin terminal pts/1 (pid 4242) on since 2026-12-29 09:00:00 UTC\n      [edit]' }
            state.candidate = [...state.committed]
            d.prompt = CONF
            return 'warning: uncommitted changes will be discarded on exit\nEntering configuration mode\n'
        }
        if (d.prompt === OP) { return '              ^\nunknown command.' }
        let m: RegExpExecArray | null = null
        if ((m = /^edit (.*)$/.exec(command))) { state.level = m[1]; d.prompt = `[edit ${m[1]}]\r\nroot@switch-1# `; return '' }
        if (command === 'top') { state.level = ''; d.prompt = CONF; return '' }
        if ((m = /^set (.*)$/.exec(command))) {
            const path = at(m[1])
            state.candidate = [...state.candidate.filter(x => x !== path && x.replace(/ \S+$/, '') !== path.replace(/ \S+$/, '')), path]
            return ''
        }
        if ((m = /^delete (.*)$/.exec(command))) {
            const path = at(m[1])
            const left = state.candidate.filter(x => !x.startsWith(path))
            const found = left.length < state.candidate.length
            state.candidate = left
            return found ? '' : 'warning: statement not found'
        }
        if (command === 'show | compare') {
            const lines = [...state.committed.filter(x => !state.candidate.includes(x)).map(x => `-  ${x};`), ...state.candidate.filter(x => !state.committed.includes(x)).map(x => `+  ${x};`)]
            return lines.length ? ['[edit system services]', ...lines].join('\n') : ''
        }
        if (command.startsWith('run show security pki')) { return state.certificate ? 'Certificate identifier: nexterm\n  Issued to: switch-1' : '' }
        if (command.startsWith('run request security pki')) { state.certificate = true; return 'Generated' }
        if (command === 'commit check') { return start.checkFails ? '[edit system services]\n  something is missing\nerror: configuration check-out failed' : 'configuration check succeeds' }
        if (command.startsWith('commit')) {
            if (command.startsWith('commit confirmed')) { state.before = state.committed; state.trial = true } else { state.trial = false }
            state.committed = [...state.candidate]
            return state.trial ? 'commit confirmed will be automatically rolled back in 5 minutes unless confirmed\ncommit complete\n\n# commit confirmed will be rolled back in 5 minutes' : 'commit complete'
        }
        if (command === 'rollback 1') { state.candidate = [...state.before!]; return 'load complete' }
        if (command === 'rollback 0') { state.candidate = [...state.committed]; return 'load complete' }
        if (command === 'exit') { d.prompt = OP; return 'Exiting configuration mode' }
        return '              ^\nunknown command.'
    }, 'Last login: Tue Dec 29 01:00:00 2026 from 192.0.2.9\r\n###########\r\n')
    return { device, state }
}

describe('Junos', () => {
    it('shows the difference before anything is used, and keeps it when telemetry works', async () => {
        const { device, state } = junos({ shell: true })
        const p = push('juniper-junos', device)
        await p.compare()
        expect(p.state).toBe('review')
        expect(p.difference).toContain(`+  ${GRPC} clear-text port 32767;`)
        // Where it goes is part of it.
        expect(p.difference).toMatch(/^\[edit system services\]\n/)
        expect(state.committed).toEqual([])
        expect(device.sent.some(c => c.startsWith('commit confirmed'))).toBe(false)
        await p.apply()
        expect(p.state).toBe('kept')
        expect(state.committed).toContain(`${GRPC} clear-text port 32767`)
        expect(state.trial).toBe(false)
        expect(device.isClosed).toBe(true)
        const commits = device.sent.filter(c => c.startsWith('commit'))
        expect(commits.map(c => c.replace(/ comment.*/, ''))).toEqual(['commit check', 'commit check', 'commit confirmed 5', 'commit'])
    })

    it('never pushes what telemetry doesn\'t need (NETCONF, SSH as root)', async () => {
        const { device } = junos()
        const p = push('juniper-junos', device, { login: false })
        await p.compare()
        await p.apply()
        expect(device.sent.join('\n')).toContain('skip-authentication')
        expect(device.sent.join('\n')).not.toMatch(/netconf|root-login/)
    })

    it('makes the certificate only after the user confirmed, and not again when it is there', async () => {
        const without = junos({ has: [`${GRPC} clear-text port 32767`] })
        const p = push('juniper-junos', without.device, { encrypted: true })
        await p.compare()
        expect(p.difference).toMatch(/-.*clear-text port 32767[^]*\+.*ssl port 32767/)
        expect(without.device.sent.some(c => c.startsWith('run request'))).toBe(false)
        await p.apply()
        expect(p.state).toBe('kept')
        expect(without.device.sent.filter(c => c.startsWith('run request'))).toHaveLength(2)
        const withIt = junos({ certificate: true })
        const q = push('juniper-junos', withIt.device, { encrypted: true })
        await q.compare()
        await q.apply()
        expect(q.state).toBe('kept')
        expect(withIt.device.sent.some(c => c.startsWith('run request'))).toBe(false)
    })

    it('leaves it to the user when telemetry doesn\'t work, and undoes it on request', async () => {
        const { device, state } = junos({ has: ['system host-name switch-1'] })
        let tries = 0
        const p = push('juniper-junos', device, { test: async () => { tries++; throw new Error('Nothing listens on this port.') } })
        await p.compare()
        await p.apply()
        expect(p.state).toBe('undecided')
        expect(p.problem).toBe('Nothing listens on this port.')
        expect(tries).toBeGreaterThan(1)
        expect(p.trialEnds! - Date.now()).toBeGreaterThan(290000)
        await p.undo()
        expect(p.state).toBe('undone')
        expect(state.committed).toEqual(['system host-name switch-1'])
        expect(state.trial).toBe(false)
    })

    it('doesn\'t try a refused login again, and keeps it once the user fixed that', async () => {
        const { device, state } = junos()
        let tries = 0
        let works = false
        const p = push('juniper-junos', device, { test: async () => { tries++; if (!works) { throw new Error('refused') } } })
        await p.compare()
        await p.apply()
        expect([p.state, tries]).toEqual(['undecided', 1])
        works = true
        await p.test()
        expect(p.state).toBe('kept')
        expect(state.trial).toBe(false)
    })

    it('says who has the configuration, and changes nothing', async () => {
        const { device, state } = junos({ locked: true })
        const p = push('juniper-junos', device)
        await p.compare()
        expect(p.state).toBe('failed')
        expect(p.problem).toMatch(/Someone else has it open[^]*admin terminal pts\/1/)
        expect(state.committed).toEqual([])
        expect(device.isClosed).toBe(true)
    })

    it('stops at a refused line, with the line, and drops the rest', async () => {
        const { device, state } = junos({ refuses: /max-connections/ })
        const p = push('juniper-junos', device)
        await p.compare()
        expect(p.state).toBe('failed')
        expect(p.problem).toMatch(/refused "set .*max-connections 10":\n\s*\^\nsyntax error/)
        expect(device.sent.slice(-2)).toEqual(['rollback 0', 'exit'])
        expect(state.committed).toEqual([])
    })

    it('has nothing to do when the device has it already', async () => {
        const { device } = junos({ has: [`${GRPC} clear-text port 32767`, `${GRPC} max-connections 10`, `${GRPC} grpc-keep-alive 60`] })
        const p = push('juniper-junos', device)
        await p.compare()
        expect(p.state).toBe('same')
        expect(device.sent.slice(-2)).toEqual(['rollback 0', 'exit'])
    })

    it('a configuration that the device doesn\'t accept isn\'t offered', async () => {
        const { device } = junos({ checkFails: true })
        const p = push('juniper-junos', device)
        await p.compare()
        expect(p.state).toBe('failed')
        expect(p.problem).toContain('something is missing')
    })

    it('cancel leaves the device as it was', async () => {
        const { device, state } = junos()
        const p = push('juniper-junos', device)
        await p.compare()
        await p.cancel()
        expect(p.state).toBe('cancelled')
        expect(state.committed).toEqual([])
        expect(device.isClosed).toBe(true)
    })

    it('closing the form: what wasn\'t confirmed goes, what doesn\'t work is undone, what works is kept', async () => {
        const a = junos()
        const p = push('juniper-junos', a.device)
        await p.compare()
        await p.leaveAlone()
        expect([p.state, a.state.committed]).toEqual(['cancelled', []])

        const b = junos()
        const q = push('juniper-junos', b.device, { test: async () => { throw new Error('no') } })
        await q.compare()
        const applied = q.apply()
        for (let i = 0; i < 200 && q.state !== 'testing'; i++) { await new Promise(r => setTimeout(r, 2)) }
        await q.leaveAlone()
        await applied
        expect([q.state, b.state.committed]).toEqual(['undone', []])

        const c = junos()
        const r = push('juniper-junos', c.device, { test: async () => new Promise(done => setTimeout(done, 30)) })
        await r.compare()
        const works = r.apply()
        await r.leaveAlone()
        await works
        expect(r.state).toBe('kept')

        const d = junos()
        const s = push('juniper-junos', d.device)
        const comparing = s.compare()
        await s.leaveAlone()
        await comparing
        expect([s.state, d.state.committed]).toEqual(['cancelled', []])
    })
})

// ─── The others: which commands, in which order ─────────────────────

const script = (prompt: string, answers: [RegExp, string | ((d: FakeDevice) => string)][]) => new FakeDevice(prompt, (command, d) => {
    const found = answers.find(([pattern]) => pattern.test(command))
    return !found ? '' : typeof found[1] === 'string' ? found[1] : found[1](d)
})
const failing = async () => { throw new Error('refused') }

describe('Arista EOS', () => {
    const eos = (more: [RegExp, string | ((d: FakeDevice) => string)][] = []) => script('switch-1>', [
        ...more,
        [/^enable$/, d => { d.prompt = 'switch-1#'; return '' }],
        [/^configure session \S+$/, d => { d.prompt = 'switch-1(config-s-nexte)#'; return '' }],
        [/^(end|commit timer .*)$/, d => { d.prompt = 'switch-1#'; return '' }],
        [/^show session-config diffs$/, '--- system:/running-config\n+++ session:/nexterm-session-config\n@@ -10,3 +10,5 @@\n+management api gnmi\n+   transport grpc default'],
        [/^dir certificate:$/, 'Directory of certificate:/'],
    ])

    it('works in a session with a timer', async () => {
        const device = eos()
        const p = push('arista', device, { encrypted: true })
        await p.compare()
        expect(p.state).toBe('review')
        expect(p.difference).toBe('+management api gnmi\n+   transport grpc default')
        expect(device.sent.some(c => c.startsWith('security pki'))).toBe(false)
        await p.apply()
        expect(p.state).toBe('kept')
        const session = /^configure session (\S+)$/m.exec(device.sent.join('\n'))![1]
        expect(device.sent.slice(-6).map(c => c.replace(session, 'X').replace(/^(security pki certificate generate).*/, '$1')))
            .toEqual(['dir certificate:', 'security pki certificate generate', 'configure session X', 'commit timer 00:05:00', 'configure session X commit', 'write memory'])
    })

    it('undoes it by its session', async () => {
        const device = eos()
        const p = push('arista', device, { test: failing })
        await p.compare()
        await p.apply()
        await p.undo()
        expect(p.state).toBe('undone')
        expect(device.sent[device.sent.length - 1]).toMatch(/^configure session nexterm-\w+ abort$/)
        expect(device.sent).not.toContain('write memory')
    })

    it('doesn\'t type a password for "enable"', async () => {
        const device = new FakeDevice('switch-1>', (command, d) => {
            setTimeout(() => d.output$.next(`${command}\r\nPassword: `))
            return null
        })
        const p = push('arista', device)
        await p.compare()
        expect(p.state).toBe('failed')
        expect(p.problem).toContain('"enable" the device asks: Password:')
        expect(device.sent).toEqual(['enable'])
    })
})

describe('Cisco IOS XR', () => {
    const xr = (version: string) => script('RP/0/RP0/CPU0:router-1#', [
        [/^show version/, `Cisco IOS XR Software, Version ${version}`],
        [/^configure exclusive$/, d => { d.prompt = 'RP/0/RP0/CPU0:router-1(config)#'; return '' }],
        [/^(end|abort)$/, d => { d.prompt = 'RP/0/RP0/CPU0:router-1#'; return '' }],
        [/^show commit changes diff$/, 'Tue Dec 29 10:00:00.123 UTC\nBuilding configuration...\n!! IOS XR Configuration\n+  grpc\n+   port 57400\n   !\nend'],
        [/^commit$/, '% Confirming commit for trial session.'],
    ])

    it('takes the form of its release, and confirms from configuration mode', async () => {
        const old = xr('7.11.2')
        const p = push('cisco-iosxr', old, { encrypted: true })
        await p.compare()
        expect(p.difference).toBe('+  grpc\n+   port 57400\n   !')
        expect(old.sent).not.toContain('server nexterm')
        await p.apply()
        expect(p.state).toBe('kept')
        expect(old.sent.slice(-3)).toEqual(['commit confirmed 300', 'commit', 'end'])
        const recent = xr('26.4.1')
        const q = push('cisco-iosxr', recent, { encrypted: true })
        await q.compare()
        expect(q.state).toBe('review')
        expect(recent.sent).toContain('server nexterm')
        await q.cancel()
        expect(recent.sent[recent.sent.length - 1]).toBe('abort')
    })

    it('has no form without encryption from 26.4.1 on', async () => {
        const p = push('cisco-iosxr', xr('26.4.1'))
        await p.compare()
        expect(p.state).toBe('failed')
        expect(p.problem).toContain('only the encrypted form')
    })
})

describe('Cisco NX-OS', () => {
    const nxos = (running: string, more: [RegExp, string][] = []) => script('switch-1#', [
        ...more,
        [/^show running-config$/, running],
        [/^configure terminal$/, d => { d.prompt = 'switch-1(config)#'; return '' }],
        [/^end$/, d => { d.prompt = 'switch-1#'; return '' }],
        [/^checkpoint /, '..Done'],
    ])

    it('compares by itself, and goes back to a checkpoint', async () => {
        const device = nxos('feature grpc\ngrpc port 57400')
        const p = push('cisco-nxos', device, { test: failing })
        await p.compare()
        expect(p.difference.split('\n')).toEqual(['+ feature openconfig', '- grpc port 57400', '+ grpc port 50051', '+ grpc gnmi max-concurrent-calls 16'])
        await p.apply()
        expect([p.state, p.trialEnds]).toEqual(['undecided', null])
        await p.undo()
        expect(p.state).toBe('undone')
        const checkpoint = device.sent.find(c => c.startsWith('checkpoint '))!.split(' ')[1]
        expect(device.sent.slice(-2)).toEqual([`rollback running-config checkpoint ${checkpoint}`, `no checkpoint ${checkpoint}`])
    })

    it('goes back at once when a line is refused', async () => {
        const device = nxos('', [[/^feature grpc$/, '% Invalid command at \'^\' marker.']])
        const p = push('cisco-nxos', device)
        await p.compare()
        await p.apply()
        expect([p.state, p.applied]).toEqual(['failed', false])
        expect(device.sent.some(c => c.startsWith('rollback running-config checkpoint'))).toBe(true)
        expect(device.sent.some(c => c.startsWith('copy '))).toBe(false)
    })
})

describe('Nokia', () => {
    it('SR Linux: a private candidate, accepted and saved', async () => {
        const device = script('--{ running }--[  ]--\r\nA:switch-1# ', [
            [/^enter candidate private$/, d => { d.prompt = '--{ candidate private default }--[  ]--\r\nA:switch-1# '; return '' }],
            [/^diff$/, '+     system {\n+         grpc-server mgmt {\n+             port 57400'],
        ])
        const p = push('nokia-srlinux', device)
        await p.compare()
        expect(p.difference).toContain('+             port 57400')
        expect(device.sent).not.toContain('commit stay')
        await p.apply()
        expect(p.state).toBe('kept')
        expect(device.sent.slice(-3)).toEqual(['commit confirmed', 'tools system configuration confirmed-accept', 'save startup'])
    })

    it('SR OS: accepted from the same session, and the classic command line is left first', async () => {
        const device = script('*A:router-1# ', [
            [/^\/!md-cli$/, d => { d.prompt = '[/]\r\nA:admin@router-1# '; return 'INFO: CLI #2052: Switching to the MD-CLI engine' }],
            [/^edit-config private$/, d => { d.prompt = '(pr)[/]\r\nA:admin@router-1# '; return '' }],
            [/^compare$/, '    system {\n+       grpc {\n+           admin-state enable'],
        ])
        const p = push('nokia-sros', device)
        await p.compare()
        expect(p.state).toBe('review')
        await p.apply()
        expect(p.state).toBe('kept')
        expect(device.sent.slice(-5)).toEqual(['commit confirmed 5', 'commit confirmed accept', 'exit all', 'quit-config', 'admin save'])
    })

    it('says what the device refused', async () => {
        const device = script('[/]\r\nA:admin@router-1# ', [
            [/tls-server-profile/, 'MINOR: MGMT_CORE #224: Entry does not exist'],
        ])
        const p = push('nokia-sros', device, { encrypted: true })
        await p.compare()
        expect(p.state).toBe('failed')
        expect(p.problem).toContain('MGMT_CORE #224')
    })
})

describe('the command line', () => {
    it('reads what a terminal would show', () => {
        expect(plainText('\x1b[1mbold\x1b[0m\r\nab\b\bcd\r\n10%\r100%\r\n')).toBe('bold\ncd\n100%\n')
    })

    it('waits for a prompt that comes late, and tells when none does', async () => {
        const device = new FakeDevice('switch-1#', (command, d) => {
            if (command === 'slow') { setTimeout(() => d.output$.next('slow\r\nworking'), 5); setTimeout(() => d.output$.next(' done\r\nswitch-1#'), 60) }
            return null
        })
        const runner = new CliRunner(device, { prompt: /^switch-1#$/ }, quiet)
        await runner.start()
        expect(await runner.run('slow')).toBe('working done')
        await expect(runner.run('never', 200)).rejects.toThrow('didn\'t come back to its prompt after "never"')
    })

    it('tells when the device hangs up', async () => {
        const device = new FakeDevice('switch-1#', (_command, d) => { setTimeout(() => d.closed$.next()); return null })
        const runner = new CliRunner(device, { prompt: /^switch-1#$/ }, quiet)
        await runner.start()
        await expect(runner.run('reload')).rejects.toThrow('closed the connection after "reload"')
    })
})
