import { detectSecrets, PASSWORD_KINDS, redactSecrets, redactSecretsDeep } from '../src/utils/secret-scrubber'

const redact = (text: string): string => redactSecrets(text).redacted

// Token-shaped fixtures are built at runtime: a literal in the source looks
// like a real token to secret scanners (GitHub push protection blocks it).
const fake = (prefix: string, ...parts: string[]): string => prefix + parts.join('')
const ALNUM = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'
const GITLAB = fake('glpat', '-', ALNUM.slice(0, 20))
const NPM = fake('npm', '_', ALNUM)
const HF = fake('hf', '_', ALNUM.slice(0, 34))
const SENDGRID_ID = fake('SG', '.', ALNUM.slice(0, 22))
const SENDGRID = fake(SENDGRID_ID, '.', ALNUM, 'abcdefg')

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

describe('secret scrubber — tokens and passwords the audit found missing', () => {
    // [label, text, secret value that must disappear, text that must remain]
    it.each([
        ['GitLab PAT', `token ${GITLAB} here`, GITLAB, 'here'],
        ['npm token', `//registry.npmjs.org/:_authToken=${NPM}`, NPM, 'registry.npmjs.org'],
        ['Hugging Face token', `HF ${HF}`, HF, 'HF'],
        ['SendGrid key', `key ${SENDGRID}`, SENDGRID_ID, 'key'],
        ['Azure connection string', 'DefaultEndpointsProtocol=https;AccountName=x;AccountKey=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789+/AbCdEfGhIjKlMnOpQrStUv==;', 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789', 'AccountName=x;AccountKey='],
        ['kubeconfig client key', 'users:\n- name: admin\n  user:\n    client-key-data: LS0tLS1CRUdJTiBSU0EgUFJJVkFURSBLRVktLS0tLQpNSUlF', 'LS0tLS1CRUdJTiBSU0EgUFJJVkFURSBLRVktLS0tLQpNSUlF', 'client-key-data:'],
        ['kubeconfig client certificate', '    client-certificate-data: LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0t', 'LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0t', 'client-certificate-data:'],
        ['kubeconfig token', '    token: eyJhbGciOiJSUzI1NiIsImtpZCI6Ik1hYWFh', 'eyJhbGciOiJSUzI1NiIsImtpZCI6Ik1hYWFh', 'token:'],
        ['Docker config auth', '{"auths":{"registry.example.com":{"auth":"Ym9iOmh1bnRlcjJzZWNyZXQ="}}}', 'Ym9iOmh1bnRlcjJzZWNyZXQ=', 'registry.example.com'],
        ['encrypted PEM key', '-----BEGIN ENCRYPTED PRIVATE KEY-----\nMIIFHzBJBgkqhkiG9w0BBQ0wPDAbBgkqhkiG9w0BBQwwDgQI\n-----END ENCRYPTED PRIVATE KEY-----\nafter', 'MIIFHzBJBgkqhkiG9w0BBQ0wPDAbBgkqhkiG9w0BBQwwDgQI', 'after'],
        ['PGP private key block', '-----BEGIN PGP PRIVATE KEY BLOCK-----\nlQOYBF0abc\n-----END PGP PRIVATE KEY BLOCK-----', 'lQOYBF0abc', '[REDACTED:'],
        ['one-line .netrc', 'machine api.example.com login bob password hunter2secret', 'hunter2secret', 'machine api.example.com login bob password'],
        ['.netrc default entry', 'default login bob password hunter2secret', 'hunter2secret', 'default login bob'],
        ['DB_PASS=', 'export DB_PASS=hunter2secret', 'hunter2secret', 'export DB_PASS='],
        ['MYSQL_PWD=', 'MYSQL_PWD=hunter2secret mysql -u root', 'hunter2secret', 'mysql -u root'],
        ['*_PASSWORD=', 'REDIS_PASSWORD="hunter2secret"', 'hunter2secret', 'REDIS_PASSWORD='],
        ['*_SECRET=', 'JWT_SECRET=hunter2secret', 'hunter2secret', 'JWT_SECRET='],
        ['*_TOKEN=', 'VAULT_TOKEN=hvs.hunter2secret', 'hvs.hunter2secret', 'VAULT_TOKEN='],
        ['PGPASSWORD=', 'PGPASSWORD=hunter2 psql', 'hunter2', 'psql'],
        ['mysql -p<pw>', 'mysql -u root -phunter2secret prod', 'hunter2secret', 'mysql -u root -p'],
        ['--password=', 'mysqldump --password=hunter2secret prod', 'hunter2secret', 'prod'],
        ['--passwd= with a short value', 'tool --passwd=abc123 run', 'abc123', 'tool --passwd='],
        ['--token=', 'kubectl --token=abc123def456 get pods', 'abc123def456', 'get pods'],
        ['curl -u user:pass', 'curl -u bob:hunter2secret https://api.example.com', 'hunter2secret', 'https://api.example.com'],
        ['curl --user', 'curl --user "bob:hunter2secret" https://api.example.com', 'hunter2secret', 'https://api.example.com'],
        ['sshpass -p', 'sshpass -p hunter2secret ssh root@host', 'hunter2secret', 'ssh root@host'],
        ['sshpass -p quoted', 'sshpass -p \'hunter2secret\' ssh root@host', 'hunter2secret', 'ssh root@host'],
        ['Junos plain-text-password-value', 'set system login user bob authentication plain-text-password-value hunter2', 'hunter2', 'authentication plain-text-password-value'],
    ])('%s', (_label, text, secret, keep) => {
        const out = redact(text)
        expect(out).not.toContain(secret)
        expect(out).toContain(keep)
        expect(out).toContain('[REDACTED:')
    })

    it.each([
        'npm_modules and npm_config_cache',
        'from huggingface_hub import hf_hub_download',
        'SG.short.x',
        'the default password is admin',
        'PWD=/Users/bob\nOLDPWD=/tmp\nSSH_AUTH_SOCK=/private/tmp/x',
        'GIT_ASKPASS=/usr/bin/true',
        'mysql -u root -p',
        'curl -u bob https://api.example.com',
        'sshpass -f ~/.pw ssh -p 2222 root@host',
        'token: <none>',
        'Password:',
        'ssh -p 2222 admin@10.0.0.1',
        'BUILD_TOKEN=$CI_TOKEN',
    ])('leaves %p alone', (text) => {
        expect(detectSecrets(text)).toEqual([])
    })
})

describe('secret scrubber — passwords typed in a chat message', () => {
    // [label, message, password that must disappear, text that must remain]
    it.each([
        ['user login/password pair', 'user login/password, root/Lab2pass9', 'Lab2pass9', 'user login/password, root/'],
        ['user and password are', 'user and password are root:Lab2pass9', 'Lab2pass9', 'root:'],
        ['user/pass mid-sentence', 'log in with user/pass netops/S3cret!x please', 'S3cret!x', 'please'],
        ['a weak pair still counts after the cue', 'user/pass: admin/admin', '/admin', 'user/pass: admin/'],
        ['credentials:', 'credentials: root/Lab2pass9', 'Lab2pass9', 'credentials: root/'],
        ['password for root is', 'the password for root is Lab2pass9', 'Lab2pass9', 'the password for root is'],
        ['password:', 'password: hunter2', 'hunter2', 'password:'],
        ['pwd', 'pwd Lab2pass9', 'Lab2pass9', 'pwd'],
        ['with password', 'login as root with password Lab2pass9 then show version', 'Lab2pass9', 'then show version'],
        ['quoted, even a word', 'try password "admin" on it', '"admin"', 'on it'],
        ['a value that contains the word', 'password MyPassword1!', 'MyPassword1!', 'password'],
        ['password- (dash after the word)', 'Use following password- Lab2pass9', 'Lab2pass9', 'Use following password-'],
        ['pass:', 'pass: Lab2pass9', 'Lab2pass9', 'pass:'],
        ['pass- with a space', 'Use following pass- Lab2pass9', 'Lab2pass9', 'Use following pass-'],
        ['pw is', 'the root pw is Lab2pass9', 'Lab2pass9', 'the root pw is'],
        ['pw for root:', 'pw for root: Lab2pass9', 'Lab2pass9', 'pw for root:'],
        ['user <name> pass <value>', 'user root pass Lab2pass9', 'Lab2pass9', 'user root pass'],
        ['login <name> pw <value>', 'login admin, pw Lab2pass9 then show version', 'Lab2pass9', 'then show version'],
    ])('%s', (_label, text, secret, keep) => {
        const out = redact(text)
        expect(out).not.toContain(secret)
        expect(out).toContain(keep)
        expect(out).toContain('[REDACTED:PASSWORD]')
        expect(detectSecrets(text).some(match => PASSWORD_KINDS.has(match.kind))).toBe(true)
    })

    it.each([
        'the default password is admin',
        'The password policy requires 12 characters.',
        'how do I reset the root password on ge-0/0/0?',
        'user/password auth on ge-0/0/0 fails',
        'credentials are in /etc/foo',
        'Password:\nLast login: Mon Dec  8 10:00:00',
        'authentication-order [ password radius ];',
        'pwd /var/tmp',
        'password is <your-password>',
        'password is required',
        'password reset link at https://example.com/reset',
        'Password for root@qfx-01:',
        'Password authentication failed for user root',
        'passwd: password updated successfully',
        'PasswordAuthentication yes',
        'set system root-authentication plain-text-password',
        'user root, password ••••••',
        'show interfaces pw-ether1 terse',
        'pw-class PW1 encapsulation mpls',
        'PASS: test_foo1',
        'PASS tests/secretScrubber.spec.ts (3.2 s)',
        'set interfaces ps0 unit 1 pass-through',
        'pass the output to grep',
        'pass-fail ratio was 9/10',
        'the test should pass: it_works_2',
        'How can I securely enter pass from the app',
        'user root passes the check',
        'login root password prompt',
    ])('leaves %p alone', (text) => {
        expect(detectSecrets(text)).toEqual([])
    })
})
