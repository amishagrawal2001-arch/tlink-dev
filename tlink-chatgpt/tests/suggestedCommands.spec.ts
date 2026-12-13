import { extractSuggestedCommandLines } from '../src/utils/suggestedCommands'
import { matchesAllowedPrefix } from '../src/utils/commandSafety'

const looksLikeCommand = (line: string): boolean => matchesAllowedPrefix(line.replace(/^`+|`+$/g, ''), ['show', 'monitor', 'ping'])

describe('extractSuggestedCommandLines', () => {
    // From an Opus reply on an EVO switch, whose allowlist has `uptime`.
    it('does not turn a sentence that starts with a command name into a card', () => {
        const evo = (line: string): boolean => matchesAllowedPrefix(line.replace(/^`+|`+$/g, ''), ['show', 'monitor', 'uptime', 'cli -c'])
        const reply = [
            '**On the far end** (identify it from cabling records):',
            '',
            '- Uptime and any reboot or line-card event around **Dec 11 13:14 PST**',
            '- Config changes at that time',
            '3. `cli -c \'show interfaces et-0/0/0 | match "Speed|Link-mode|FEC" | no-more\'` confirms the link is running at 400G',
            '- uptime',
        ].join('\n')
        expect(extractSuggestedCommandLines(reply, evo)).toEqual([
            '`cli -c \'show interfaces et-0/0/0 | match "Speed|Link-mode|FEC" | no-more\'` confirms the link is running at 400G',
            'uptime',
        ])
    })

    it('still takes anything under a Suggested commands header', () => {
        expect(extractSuggestedCommandLines('Suggested commands:\n- Show version', looksLikeCommand)).toEqual(['Show version'])
    })

    it('keeps items after a blank line that follows the header (the dropped-everything bug)', () => {
        const reply = 'Here is the plan.\n\nSuggested commands:\n\n- show bgp summary\n- show chassis alarms\n\nThat should do it.'
        expect(extractSuggestedCommandLines(reply, looksLikeCommand)).toEqual(['show bgp summary', 'show chassis alarms'])
    })

    it('recognises bold and heading-styled headers', () => {
        expect(extractSuggestedCommandLines('**Suggested commands:**\n- show version', looksLikeCommand)).toEqual(['show version'])
        expect(extractSuggestedCommandLines('### Suggested commands\n1. show route summary', looksLikeCommand)).toEqual(['show route summary'])
        expect(extractSuggestedCommandLines('Suggested commands (read-only):\n* show lldp neighbors', looksLikeCommand)).toEqual(['show lldp neighbors'])
    })

    it('never turns code-fence markers into commands', () => {
        const reply = 'Suggested commands:\n```bash\nshow interfaces terse\n```'
        expect(extractSuggestedCommandLines(reply, looksLikeCommand)).toEqual(['show interfaces terse'])
    })

    it('skips lead-in lines that end with a colon', () => {
        const reply = 'Suggested commands:\nRun these on the switch:\n- show system uptime'
        expect(extractSuggestedCommandLines(reply, looksLikeCommand)).toEqual(['show system uptime'])
    })

    it('a blank line ends the section once it has items', () => {
        const reply = 'Suggested commands:\n- show version\n\nThe output will tell us the release.'
        expect(extractSuggestedCommandLines(reply, looksLikeCommand)).toEqual(['show version'])
    })

    it('still picks up command-looking lines outside a section', () => {
        const reply = 'Check the peers first.\nshow bgp summary\nThen compare the counters.'
        expect(extractSuggestedCommandLines(reply, looksLikeCommand)).toEqual(['show bgp summary'])
    })

    it('ignores prose that merely starts with an allowlisted word', () => {
        expect(extractSuggestedCommandLines('Shows that all peers are up.\nMonitoring is fine.', looksLikeCommand)).toEqual([])
    })

    it('strips bullet and number markers', () => {
        const reply = 'Suggested commands:\n1) show version\n2. show chassis hardware\n• show system alarms'
        expect(extractSuggestedCommandLines(reply, looksLikeCommand)).toEqual(['show version', 'show chassis hardware', 'show system alarms'])
    })
})
