import * as fs from 'fs'
import * as path from 'path'
import { GnmiProfileOptions } from '../src/api'
import { deviceSetup, loginCanBeOff, USUAL_PORTS } from '../src/deviceSetup'
import { readyTargets } from '../src/readyProfiles'

const all = (options: Partial<GnmiProfileOptions>, encrypted = true) => deviceSetup(options, encrypted)!.steps.map(s => s.commands).join('\n')

test('every ready-made target has one, for its usual port', () => {
    for (const { options } of readyTargets(t => t)) {
        expect(options!.port).toBe(USUAL_PORTS[options!.vendor!])
        for (const encrypted of [true, false]) {
            expect(all({ vendor: options!.vendor }, encrypted)).toContain(String(options!.port))
        }
    }
    expect(deviceSetup({ vendor: 'other' }, true)).toBe(null)
    expect(deviceSetup({}, true)).toBe(null)
})

test('has the port and the name of the profile', () => {
    expect(all({ vendor: 'juniper-junos', host: ' lab-spine-1 ', port: 50051 })).toMatch(/subject "CN=lab-spine-1" domain-name lab-spine-1\n[\s\S]*set ssl port 50051\n/)
    // A certificate has names and addresses apart.
    expect(all({ vendor: 'juniper-junos', host: '192.0.2.1' })).toContain('ip-address 192.0.2.1')
    expect(all({ vendor: 'juniper-junos', host: '[2001:db8::1]' })).toContain('ipv6-address 2001:db8::1')
    expect(deviceSetup({ vendor: 'nokia-sros', port: 50000 }, true)!.notes.join()).toContain('listening-port 50000')
})

test('without TLS there is no certificate', () => {
    for (const vendor of ['juniper-junos', 'arista', 'cisco-iosxr', 'nokia-srlinux', 'nokia-sros'] as const) {
        expect(all({ vendor }, false)).not.toMatch(/certificate|ssl|tls-/)
        expect(all({ vendor })).not.toMatch(/clear-text port|no-tls|allow-unsecure/)
    }
})

test('without a login only where the device has that, and it says what it opens', () => {
    const without = (vendor: GnmiProfileOptions['vendor'], encrypted: boolean) => deviceSetup({ vendor }, encrypted, false)!
    for (const encrypted of [true, false]) {
        expect(without('nokia-srlinux', encrypted).steps.at(-1)!.commands).toMatch(/metadata-authentication false\ncommit stay$/)
    }
    expect(without('juniper-junos', true).steps.at(-1)!.commands).toMatch(/grpc\n[\s\S]*\nset skip-authentication\n[\s\S]*\ntop\ncommit confirmed 5$/)
    // Whole lines: they work wherever one is in the configuration mode.
    const service = 'set system services extension-service request-response grpc'
    expect(without('juniper-junos', false).steps[0].commands).toBe([`${service} clear-text port 32767`, `${service} skip-authentication`, `${service} max-connections 10`, `${service} grpc-keep-alive 60`, 'commit confirmed 5'].join('\n'))
    // Root over SSH isn't part of telemetry, and never of the usual setup.
    expect(without('juniper-junos', false).steps[1]).toMatchObject({ title: expect.stringContaining('telemetry needs neither'), commands: expect.stringContaining('ssh root-login allow') })
    expect(all({ vendor: 'juniper-junos' }, false)).not.toMatch(/root-login|netconf/)
    expect(without('juniper-junos', false).notes.join()).toMatch(/Everyone who reaches this port[\s\S]*CVE-2026-102012/)
    for (const vendor of ['juniper-junos', 'arista', 'cisco-iosxr', 'cisco-nxos', 'nokia-srlinux', 'nokia-sros'] as const) {
        expect(all({ vendor })).not.toMatch(/skip-auth|metadata-auth/)
        expect(loginCanBeOff(vendor)).toBe(['juniper-junos', 'nokia-srlinux'].includes(vendor))
        if (!loginCanBeOff(vendor)) { expect(without(vendor, true)).toEqual(deviceSetup({ vendor }, true)) }
    }
})

// ─── docs/telemetry-device-setup.md ─────────────────────────────────

const VENDORS: [NonNullable<GnmiProfileOptions['vendor']>, string][] = [
    ['juniper-junos', 'Juniper Junos and Junos OS Evolved'], ['arista', 'Arista EOS'], ['cisco-iosxr', 'Cisco IOS XR'],
    ['cisco-nxos', 'Cisco NX-OS'], ['nokia-srlinux', 'Nokia SR Linux'], ['nokia-sros', 'Nokia SR OS'],
]

function section (vendor: typeof VENDORS[number][0], name: string): string {
    const block = (commands: string) => '```\n' + commands + '\n```\n'
    const variant = (title: string, encrypted: boolean, login = true) => {
        const { steps, check, notes } = deviceSetup({ vendor }, encrypted, login)!
        return [`### ${title}\n`, ...steps.map(s => `${s.title}:\n\n${block(s.commands)}`), ...check ? [`Check it on the device:\n\n${block(check)}`] : [], notes.map(n => `- ${n}`).join('\n') + '\n'].join('\n')
    }
    return [`## ${name}\n`, variant('Encrypted', true), ...vendor === 'cisco-nxos' ? [] : [variant('Not encrypted, for a lab', false)], ...loginCanBeOff(vendor) ? [variant('No login and not encrypted, for a lab', false, false)] : []].join('\n')
}

test('the documentation says the same (UPDATE_DOCS=1 writes it)', () => {
    const file = path.join(__dirname, '../../docs/telemetry-device-setup.md')
    const marker = '<!-- From here on made from tlink-gnmi/src/deviceSetup.ts by its test. -->\n'
    const now = fs.readFileSync(file, 'utf8')
    const wanted = now.split(marker)[0] + marker + '\n' + VENDORS.map(([v, name]) => section(v, name)).join('\n')
    if (process.env.UPDATE_DOCS) {
        fs.writeFileSync(file, wanted)
    } else {
        expect(now).toBe(wanted)
    }
})

// ─── The user guide, app/assets/help.html ───────────────────────────

const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

function guideSetup (vendor: typeof VENDORS[number][0], way: string): string {
    const { steps, check, notes } = deviceSetup({ vendor }, way === 'encrypted', way !== 'nologin')!
    const block = (title: string, commands: string) => `<p>${escaped(title)}:</p>\n<pre>${escaped(commands)}</pre>`
    return ['', ...steps.map(s => block(s.title, s.commands)), ...check ? [block('Check it on the device', check)] : [], '<ul>', ...notes.map(n => `<li>${escaped(n)}</li>`), '</ul>', ''].join('\n')
}

test('the user guide says the same (UPDATE_DOCS=1 writes it)', () => {
    const file = path.join(__dirname, '../../app/assets/help.html')
    const now = fs.readFileSync(file, 'utf8')
    const seen: string[] = []
    const wanted = now.replace(/(<!-- setup:([a-z-]+):(encrypted|clear|nologin) -->)[\s\S]*?(<!-- \/setup -->)/g, (_, start, vendor, way, end) => {
        seen.push(`${vendor}:${way}`)
        return start + guideSetup(vendor, way) + end
    })
    expect(new Set(seen)).toEqual(new Set(VENDORS.flatMap(([v]) => [
        `${v}:encrypted`, ...v === 'cisco-nxos' ? [] : [`${v}:clear`], ...loginCanBeOff(v) ? [`${v}:nologin`] : [],
    ])))
    if (process.env.UPDATE_DOCS) {
        fs.writeFileSync(file, wanted)
    } else {
        expect(now).toBe(wanted)
    }
})
