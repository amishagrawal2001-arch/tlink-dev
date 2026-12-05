import { detectSecrets, redactSecrets, redactSecretsDeep } from '../src/utils/secret-scrubber'

const redact = (text: string): string => redactSecrets(text).redacted

describe('secret scrubber — network-device secrets', () => {
    // [label, config text, secret value that must disappear, text that must remain]
    it.each([
        ['Junos $9$ secret', 'secret "$9$dkf.5n/Ct0IhrSeK"; ## SECRET-DATA', '$9$dkf.5n/Ct0IhrSeK', 'secret'],
        ['Junos encrypted-password', 'encrypted-password "$6$rounds$Zk3aGq9bV7Xp2LmN0sQwE1"; ## SECRET-DATA', '$6$rounds$Zk3aGq9bV7Xp2LmN0sQwE1', 'encrypted-password'],
        ['Cisco enable secret 5', 'enable secret 5 $1$mERr$hx5rVt7rPNoS4wqbXKX7m0', '$1$mERr$hx5rVt7rPNoS4wqbXKX7m0', 'enable secret'],
        ['Cisco enable secret 9', 'enable secret 9 $9$nhEmQVczB7dqsO$X.HsgL6x1il0RxkOSSvyQYwucySCt7qFm4v7pqCxkKM', '$9$nhEmQVczB7dqsO$X.HsgL6x1il0RxkOSSvyQYwucySCt7qFm4v7pqCxkKM', 'enable secret 9'],
        ['Cisco password 7', 'username admin password 7 0822455D0A16544541', '0822455D0A16544541', 'username admin password'],
        ['Cisco plaintext enable password', 'enable password Cisc0Lab!', 'Cisc0Lab!', 'enable password'],
        ['vty password line', 'line vty 0 4\n password LabVty#22\n login', 'LabVty#22', 'line vty 0 4'],
        ['TACACS key 7', 'tacacs server ISE1\n address ipv4 10.1.1.5\n key 7 104D000A061843595F', '104D000A061843595F', 'tacacs server ISE1'],
        ['TACACS plaintext key', 'tacacs-server host 10.1.1.5 key T4cacsKey', 'T4cacsKey', 'tacacs-server host 10.1.1.5 key'],
        ['SNMP community (IOS)', 'snmp-server community n0cR3adOnly RO', 'n0cR3adOnly', 'snmp-server community'],
        ['SNMP community (Junos set)', 'set snmp community "jnpr-ro" authorization read-only', 'jnpr-ro', 'set snmp community'],
        ['SNMP community (Junos hierarchy)', 'snmp {\n    community jnprRO {\n        authorization read-only;\n    }\n}', 'jnprRO', 'authorization read-only'],
        ['pre-shared-key', 'pre-shared-key ascii-text "Ik3Psk-Value"', 'Ik3Psk-Value', 'pre-shared-key ascii-text'],
        ['crypto isakmp key', 'crypto isakmp key IsaKmpS3cret address 203.0.113.9', 'IsaKmpS3cret', 'crypto isakmp key'],
        ['BGP neighbor password', 'neighbor 192.0.2.1 password 0 BgpMd5Pass', 'BgpMd5Pass', 'neighbor 192.0.2.1 password'],
        ['Authorization header', 'Authorization: Bearer abc123DEF456ghi789JKL', 'abc123DEF456ghi789JKL', 'Authorization: Bearer'],
        ['bare bearer token', 'curl -H "x" ... Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6', 'eyJhbGciOiJIUzI1NiIsInR5cCI6', 'curl'],
    ])('%s', (_label, text, secret, keep) => {
        const out = redact(text)
        expect(out).not.toContain(secret)
        expect(out).toContain(keep)
        expect(out).toContain('[REDACTED:')
    })

    it('keeps the keyword and masks only the value', () => {
        expect(redact('enable secret 5 $1$mERr$hx5rVt7rPNoS4wqbXKX7m0')).toBe('enable secret 5 [REDACTED:DEVICE_SECRET]')
        expect(redact('snmp-server community n0cR3adOnly RO')).toBe('snmp-server community [REDACTED:SNMP_COMMUNITY] RO')
    })

    it('masks every secret in a multi-line config dump', () => {
        const config = [
            'hostname r1',
            'enable secret 5 $1$mERr$hx5rVt7rPNoS4wqbXKX7m0',
            'username netops privilege 15 secret 9 $9$abcdefghijkl$mnopqrstuvwxyz0123456789ABCDEF',
            'snmp-server community n0cR3adOnly RO',
            'tacacs-server key T4cacsKey',
            'interface Gi0/1',
            ' description uplink',
        ].join('\n')
        const out = redact(config)
        for (const secret of ['$1$mERr', '$9$abcdefghijkl', 'n0cR3adOnly', 'T4cacsKey']) {
            expect(out).not.toContain(secret)
        }
        expect(out).toContain('hostname r1')
        expect(out).toContain(' description uplink')
    })
})

describe('secret scrubber — leaves ordinary output alone', () => {
    it.each([
        'Interface               Admin Link Proto    Local                 Remote\nge-0/0/0                up    up\nge-0/0/0.0              up    up   inet     10.0.0.1/30',
        'Password:',
        'key chain BGP-KEYS',
        'Peer: 192.0.2.1+179 AS 65001 Local: 192.0.2.2+51234 AS 65000\n  State: Established',
        'The password policy requires 12 characters.',
        'show configuration | display set | match snmp',
    ])('%p', (text) => {
        expect(detectSecrets(text)).toEqual([])
    })
})

describe('secret scrubber — existing token patterns still work', () => {
    it('catches cloud API keys and PEM blocks', () => {
        const text = 'key sk-proj-abcdefghijklmnopqrstuvwx and\n-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----'
        const out = redact(text)
        expect(out).toContain('[REDACTED:OPENAI_KEY]')
        expect(out).toContain('[REDACTED:PRIVATE_KEY]')
    })
})

describe('redactSecretsDeep — agent tool results', () => {
    it('scrubs a config dump inside a tool result before serialization', () => {
        const result = {
            ok: true,
            message: 'Captured 3 lines',
            data: {
                output: 'hostname r1\nenable secret 5 $1$mERr$hx5rVt7rPNoS4wqbXKX7m0\nsnmp-server community n0cR3adOnly RO',
                parsedSummary: 'Device: r1',
                lines: ['tacacs-server key T4cacsKey', 'interface Gi0/1'],
            },
            terminate: false,
        }
        const serialized = JSON.stringify(redactSecretsDeep(result))
        expect(serialized).not.toContain('$1$mERr')
        expect(serialized).not.toContain('n0cR3adOnly')
        expect(serialized).not.toContain('T4cacsKey')
        expect(serialized).toContain('hostname r1')
        expect(serialized).toContain('interface Gi0/1')
    })

    it('shows why scrubbing must happen before JSON.stringify', () => {
        // Line-anchored patterns can't see lines once newlines become `\n` escapes.
        const raw = JSON.stringify({ output: 'x\nsnmp-server community n0cR3adOnly RO' })
        expect(redactSecrets(raw).redacted).toContain('n0cR3adOnly')
    })

    it('leaves non-string values and the original object untouched', () => {
        const input = { ok: true, count: 3, nothing: null, nested: { flag: false } }
        const out = redactSecretsDeep(input)
        expect(out).toEqual(input)
        expect(out).not.toBe(input)
    })
})
