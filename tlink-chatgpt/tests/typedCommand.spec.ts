import { agentOffCommandReply, isTypedCommand } from '../src/utils/typedCommand'
import { extractSuggestedCommandLines } from '../src/utils/suggestedCommands'

const evo = ['show', 'monitor', 'request support information', 'ping', 'traceroute', 'ip', 'ifconfig', 'ethtool', 'uname', 'uptime', 'dmesg']

describe('isTypedCommand', () => {
    it('recognises commands typed for the device', () => {
        for (const text of [
            'show interface counters',
            'show interfaces terse | no-more',
            'show interfaces terse | match "down"',
            'cli -c "show bgp summary | no-more"',
            'ping 10.0.0.1 count 5',
            'uptime',
            '  show chassis alarms  ',
            'ip addr show',
        ]) {
            expect(isTypedCommand(text, evo)).toBe(true)
        }
    })

    it('leaves questions and requests in English to the model', () => {
        for (const text of [
            'show me the down links',
            'show all interfaces that are down',
            'ping the core router',
            'show interfaces terse?',
            'ip address of the switch',
            'Check interface status and highlight any down links.',
            'Analyze the latest output from: cli -c "show interfaces terse | no-more".',
            'how can you help in debug ?',
            'write a python program to check interace counter',
            '',
        ]) {
            expect(isTypedCommand(text, evo)).toBe(false)
        }
    })

    it('ignores English inside quotes, as in a match filter', () => {
        expect(isTypedCommand('show log messages | match "link is down"', evo)).toBe(true)
    })

    it('only counts single lines that use a known command prefix', () => {
        expect(isTypedCommand('show interfaces terse\nshow bgp summary', evo)).toBe(false)
        expect(isTypedCommand('rm -rf /tmp/x', evo)).toBe(false)
        expect(isTypedCommand('show interfaces terse', [])).toBe(false)
    })
})

describe('agentOffCommandReply', () => {
    it('says nothing ran and offers the command as a suggestion card', () => {
        const reply = agentOffCommandReply({ command: 'show interface counters', agentSupported: true, providerLabel: 'Ollama' })
        expect(reply).toContain('Agent mode is off, so nothing was run')
        expect(reply).toContain('turn on Agent mode')
        expect(extractSuggestedCommandLines(reply, () => false)).toEqual(['`show interface counters`'])
    })

    it('names the provider when it cannot run agent mode at all', () => {
        const reply = agentOffCommandReply({ command: 'uptime', agentSupported: false, providerLabel: 'Tabby' })
        expect(reply).toContain('Tabby can\'t run commands')
        expect(reply).toContain('switch to a provider that supports Agent mode')
        expect(reply).not.toContain('turn on Agent mode')
    })
})
