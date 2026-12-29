import {
    cleanConnectionTarget,
    getConnectionProtocol,
    getDisconnectProtocol,
    isBareConnectionSyntax,
    isConnectionIntent,
    isDisconnectAllPrompt,
    isDisconnectIntent,
    isReconnectIntent,
    maskTypedCredentials,
    MASKED_PASSWORD,
    isSshConnectionIntent,
    normalizeOpenTargets,
    parseDisconnectTargets,
    parseGroupTarget,
    parseHostTargets,
    parseSshCredentials,
    splitTargets,
    stripTrailingActionClause,
    toIntentCommand,
} from '../src/utils/connectionIntent.util'

describe('parseHostTargets (ssh)', () => {
    describe('bare "open ssh connection" — no target', () => {
        // Regression: the last-resort `\bssh\s+(?<target>.+)$` pattern
        // used to greedily capture the word "connection" as a host,
        // so "open ssh connection" routed as a request to connect to
        // a device literally named "connection". The handler then
        // replied with "Opening SSH connection: connection" and tried
        // to open it. These cases must return [] so the caller can
        // ask the user which device to connect to.
        it.each([
            'open ssh connection',
            'open ssh connections',
            'open ssh session',
            'open ssh sessions',
            'open an ssh connection',
            'open a ssh connection',
            'ssh connection',
            'ssh connections',
            'ssh session',
            'ssh sessions',
        ])('returns [] for %p', (prompt) => {
            expect(parseHostTargets(prompt, 'ssh')).toEqual([])
        })
    })

    describe('real targets still parse', () => {
        it('extracts a bare host after `ssh`', () => {
            expect(parseHostTargets('ssh router1', 'ssh')).toEqual(['router1'])
        })

        it('extracts a host from "open ssh connection to X"', () => {
            expect(parseHostTargets('open ssh connection to site-switch5240-01', 'ssh'))
                .toEqual(['site-switch5240-01'])
        })

        it('extracts a host from "ssh to X"', () => {
            expect(parseHostTargets('ssh to router1', 'ssh')).toEqual(['router1'])
        })

        it('extracts multiple hosts after "ssh"', () => {
            expect(parseHostTargets('ssh router1, router2', 'ssh'))
                .toEqual(['router1', 'router2'])
        })

        it('extracts hosts joined with "and"', () => {
            expect(parseHostTargets('ssh router1 and router2', 'ssh'))
                .toEqual(['router1', 'router2'])
        })

        it('does not confuse the trailing action clause with a host', () => {
            // "and check interfaces" is a follow-up ask, not a second
            // host (stripTrailingActionClause handles it).
            expect(parseHostTargets('ssh router1 and check interfaces', 'ssh'))
                .toEqual(['router1'])
        })
    })
})

describe('parseHostTargets (telnet)', () => {
    it('extracts a bare host after `telnet`', () => {
        expect(parseHostTargets('telnet router1', 'telnet')).toEqual(['router1'])
    })

    it('extracts a host from "open telnet connection to X"', () => {
        expect(parseHostTargets('open telnet connection to switch42', 'telnet'))
            .toEqual(['switch42'])
    })
})

describe('parseDisconnectTargets', () => {
    it('returns [] for the bare "close ssh connection" prompt', () => {
        // The disconnect parser has had this guard for a while; the
        // open-side guard mirrors it. Test both so the twins stay in
        // sync.
        expect(parseDisconnectTargets('close ssh connection', 'ssh')).toEqual([])
        expect(parseDisconnectTargets('close ssh connections', 'ssh')).toEqual([])
    })

    it('extracts a host from "close ssh connection to X"', () => {
        expect(parseDisconnectTargets('close ssh connection to router1', 'ssh'))
            .toEqual(['router1'])
    })
})

describe('getConnectionProtocol', () => {
    it('detects ssh from "open ssh connection"', () => {
        expect(getConnectionProtocol('open ssh connection')).toEqual('ssh')
    })

    it('detects telnet when the word telnet appears', () => {
        expect(getConnectionProtocol('open telnet to switch')).toEqual('telnet')
    })

    it('returns null for an unrelated prompt', () => {
        expect(getConnectionProtocol('check bgp summary')).toBeNull()
    })
})

describe('getDisconnectProtocol', () => {
    it('returns null when the intent is not a disconnect', () => {
        expect(getDisconnectProtocol('open ssh connection')).toBeNull()
    })

    it('defaults to ssh when disconnecting with no protocol word', () => {
        expect(getDisconnectProtocol('close all connections')).toEqual('ssh')
    })

    it('picks telnet when telnet is named', () => {
        expect(getDisconnectProtocol('close telnet connection')).toEqual('telnet')
    })
})

describe('intent flags', () => {
    it('isSshConnectionIntent matches "open ssh connection"', () => {
        expect(isSshConnectionIntent('open ssh connection')).toBe(true)
    })

    it('isSshConnectionIntent matches "ssh foo"', () => {
        expect(isSshConnectionIntent('ssh router1')).toBe(true)
    })

    it('isDisconnectIntent matches close/disconnect/kill', () => {
        expect(isDisconnectIntent('close connection')).toBe(true)
        expect(isDisconnectIntent('disconnect ssh')).toBe(true)
        expect(isDisconnectIntent('kill the tab')).toBe(true)
        expect(isDisconnectIntent('open connection')).toBe(false)
    })

    it('isReconnectIntent matches reconnect/reopen/retry', () => {
        expect(isReconnectIntent('reconnect ssh to router1')).toBe(true)
        expect(isReconnectIntent('retry the connection')).toBe(true)
        expect(isReconnectIntent('open ssh connection')).toBe(false)
    })

    it('isDisconnectAllPrompt matches "all connections"', () => {
        expect(isDisconnectAllPrompt('close all connections')).toBe(true)
        expect(isDisconnectAllPrompt('close ssh to router1')).toBe(false)
    })
})

describe('parseGroupTarget', () => {
    it('extracts a group name from "for device in group/profile X"', () => {
        expect(parseGroupTarget('open ssh connection for device in group/profile FA_UNIT'))
            .toEqual('FA_UNIT')
    })

    it('returns null when no group phrasing is present', () => {
        expect(parseGroupTarget('open ssh connection')).toBeNull()
    })
})

describe('parseSshCredentials', () => {
    it('parses user/pass in slash form', () => {
        expect(parseSshCredentials('ssh router1 user/pass admin/secret'))
            .toEqual({ user: 'admin', password: 'secret' })
    })

    it('parses standalone user + password', () => {
        expect(parseSshCredentials('ssh router1 user admin password secret'))
            .toEqual({ user: 'admin', password: 'secret' })
    })

    it('parses a port', () => {
        expect(parseSshCredentials('ssh router1 port 2222'))
            .toEqual({ port: 2222 })
    })

    it('returns {} when no credentials are present', () => {
        expect(parseSshCredentials('open ssh connection')).toEqual({})
    })
})

describe('normalizeOpenTargets', () => {
    it('splits direct hosts and glob patterns', () => {
        expect(normalizeOpenTargets(['router1', 'router*', 'switch?']))
            .toEqual({
                directTargets: ['router1'],
                patternTargets: ['router*', 'switch?'],
            })
    })

    it('treats "starts with X" phrasing as a pattern', () => {
        expect(normalizeOpenTargets(['devices starts with router']))
            .toEqual({
                directTargets: [],
                patternTargets: ['router*'],
            })
    })
})

describe('cleanConnectionTarget', () => {
    it('strips surrounding whitespace and wrapping quotes', () => {
        expect(cleanConnectionTarget('  "router1"  ')).toEqual('router1')
        expect(cleanConnectionTarget("'router1'")).toEqual('router1')
    })

    it('strips trailing punctuation and politeness words', () => {
        expect(cleanConnectionTarget('router1.')).toEqual('router1')
        expect(cleanConnectionTarget('router1 please')).toEqual('router1')
        expect(cleanConnectionTarget('router1 now')).toEqual('router1')
    })

    it('returns null for an empty string', () => {
        expect(cleanConnectionTarget('')).toBeNull()
        expect(cleanConnectionTarget('   ')).toBeNull()
    })
})

describe('isBareConnectionSyntax', () => {
    // This predicate is shared by parseHostTargets (regex fallback
    // guard) and the component's extractTargetWithLocalLlm (filter
    // on the local 20B extractor's reply). Both paths used to let
    // these words through and then opened a connection to a host
    // literally named "ssh" / "connection".
    it.each([
        'ssh',
        'SSH',
        'telnet',
        'connection',
        'Connections',
        'session',
        'sessions',
        'tab',
        'tabs',
        'host',
        'device',
        'devices',
        'ssh connection',
        'SSH Connection',
        'telnet session',
    ])('matches %p', (value) => {
        expect(isBareConnectionSyntax(value)).toBe(true)
    })

    it.each([
        'router1',
        'site-switch5240-01',
        '10.0.0.5',
        'ssh-router1',
        'router-ssh',
        // Valid hosts that happen to contain a syntax word as a
        // substring must still pass through.
        'myssh',
        'sshbox',
    ])('does NOT match %p', (value) => {
        expect(isBareConnectionSyntax(value)).toBe(false)
    })

    it('tolerates null, undefined, and empty strings', () => {
        expect(isBareConnectionSyntax(null)).toBe(false)
        expect(isBareConnectionSyntax(undefined)).toBe(false)
        expect(isBareConnectionSyntax('')).toBe(false)
        expect(isBareConnectionSyntax('   ')).toBe(false)
    })
})

describe('splitTargets', () => {
    it('splits on comma, semicolon, and "and"', () => {
        expect(splitTargets('router1, router2; router3 and router4'))
            .toEqual(['router1', 'router2', 'router3', 'router4'])
    })

    it('strips the trailing action clause before splitting', () => {
        expect(splitTargets('router1, router2 and check interfaces'))
            .toEqual(['router1', 'router2'])
    })
})

describe('stripTrailingActionClause', () => {
    it('removes a follow-up verb clause', () => {
        expect(stripTrailingActionClause('router1 and check interfaces'))
            .toEqual('router1')
    })

    it('leaves plain host lists untouched', () => {
        expect(stripTrailingActionClause('router1 and router2'))
            .toEqual('router1 and router2')
    })
})

describe('local intent routing — questions and pastes are not commands', () => {
    // These used to close or open SSH tabs before the model saw the prompt.
    it.each([
        'Why did my BGP session end?',
        'When does the maintenance window end?',
        'how do I make the flapping stop?',
        'Did all the BGP sessions end after the reboot?',
        'kill the process on port 8080',
        'close the ticket once BGP is stable',
        'check end-to-end latency',
        'stop the flapping on xe-0/0/1',
        'is the ssh session still up?',
        'hostname r1\ninterface Gi0/1\n shutdown\n!\nend',
    ])('%p is not a disconnect', (prompt) => {
        expect(getDisconnectProtocol(prompt)).toBeNull()
    })

    it.each([
        'how do I ssh to a box?',
        'generate ssh keys for the lab',
        'disable ssh root login on this switch',
        'explain telnet',
        'is telnet enabled on this switch?',
        'why can\'t the router connect to 10.0.0.1?',
        'connect to the BGP neighbor',
        'what is ssh',
        'ssh r1\nshow version',
    ])('%p is not a connect', (prompt) => {
        expect(getConnectionProtocol(prompt)).toBeNull()
    })

    it.each([
        'Did all the BGP sessions end after the reboot?',
        'spanning-tree vlan all',
        'show all interfaces',
    ])('%p is not "close all"', (prompt) => {
        expect(isDisconnectAllPrompt(prompt)).toBe(false)
    })
})

describe('local intent routing — explicit commands still work', () => {
    it.each([
        ['close ssh connection', 'ssh'],
        ['close ssh connection to site-switch5240-01', 'ssh'],
        ['close all ssh connections', 'ssh'],
        ['close all connections', 'ssh'],
        ['disconnect router1', 'ssh'],
        ['disconnect telnet session to sw1', 'telnet'],
        ['end the session with r1', 'ssh'],
        ['kill the tab', 'ssh'],
        ['please close the ssh tab', 'ssh'],
        ['can you close all ssh sessions?', 'ssh'],
    ])('%p → disconnect %s', (prompt, protocol) => {
        expect(getDisconnectProtocol(prompt)).toBe(protocol)
    })

    it.each([
        ['open ssh connection', 'ssh'],
        ['open ssh qfx-02', 'ssh'],
        ['open ssh connect for device in group mini_rack', 'ssh'],
        ['open ssh connection for device in group/profile FA_UNIT', 'ssh'],
        ['open a telnet session to sw1', 'telnet'],
        ['ssh router1', 'ssh'],
        ['ssh to r1', 'ssh'],
        ['telnet 10.0.0.1', 'telnet'],
        ['connect to r1', 'ssh'],
        ['connect to spine', 'ssh'],
        ['open connection to r1', 'ssh'],
        ['reconnect ssh connection to site-switch5240-01', 'ssh'],
        ['please ssh to r1', 'ssh'],
        ['could you open ssh to r1?', 'ssh'],
    ])('%p → connect %s', (prompt, protocol) => {
        expect(getConnectionProtocol(prompt)).toBe(protocol)
    })

    it.each([
        'close all ssh connections',
        'close all the open telnet sessions',
        'close everything',
    ])('%p is "close all"', (prompt) => {
        expect(isDisconnectAllPrompt(prompt)).toBe(true)
    })
})

describe('toIntentCommand', () => {
    it('strips politeness and trailing punctuation', () => {
        expect(toIntentCommand('  Could you please ssh to r1?  ')).toBe('ssh to r1')
    })

    it('returns null for multi-line input', () => {
        expect(toIntentCommand('ssh r1\nshow version')).toBeNull()
    })

    it('treats a bare reconnect verb without a target as not a connect', () => {
        expect(isConnectionIntent('reconnect')).toBe(false)
    })
})

describe('maskTypedCredentials', () => {
    it.each([
        ['ssh r1 user admin password Hunter2!x', 'ssh r1 user admin password ••••••'],
        ['ssh r1 user admin pass: Hunter2!x port 2222', 'ssh r1 user admin pass: •••••• port 2222'],
        ['ssh router1 user/pass admin/S3cr3t', 'ssh router1 user/pass admin/••••••'],
        ['open ssh to r1 username, password - admin/S3cr3t', 'open ssh to r1 username, password - admin/••••••'],
    ])('%p', (prompt, masked) => {
        expect(maskTypedCredentials(prompt)).toBe(masked)
    })

    it('leaves a prompt without a password unchanged', () => {
        expect(maskTypedCredentials('ssh r1 user admin')).toBe('ssh r1 user admin')
        expect(maskTypedCredentials('open ssh connection to site-switch5240-01')).toBe('open ssh connection to site-switch5240-01')
    })

    it('does not change the username or host when masking', () => {
        const masked = maskTypedCredentials('ssh admin@r1 password Hunter2!x')
        expect(masked).toContain('admin@r1')
        expect(masked).not.toContain('Hunter2!x')
    })
})

describe('parseSshCredentials — a masked stored prompt', () => {
    it('does not treat the mask as a password (Regenerate re-sends stored text)', () => {
        const stored = maskTypedCredentials('ssh r1 user admin password Hunter2!x')
        expect(stored).toContain(MASKED_PASSWORD)
        expect(parseSshCredentials(stored)).toEqual({ user: 'admin' })
    })
})
