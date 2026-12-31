import { ollamaRootFromBaseUrl, suggestOllamaModelName } from '../src/providers/ollamaUpload'
import { withoutAgentNotes, withoutCopiedAppNotes, withoutPendingChangeNote } from '../src/utils/agentNotes'
import { cleanModelCommand, splitCodeSpanCommands } from '../src/utils/commandSafety'
import { cleanConnectionTarget, MASKED_PASSWORD, maskTypedCredentials, parseDisconnectTargets, parseGroupTarget, parseHostTargets, parseSshCredentials, toIntentCommand } from '../src/utils/connectionIntent.util'
import { htmlToText } from '../src/utils/helpGuide'
import { parseWholeReplyToolCalls, trailingTextToolCall } from '../src/utils/inlineToolCall'
import { extractLastCommand } from '../src/utils/terminalAsk'
import { trimBothOf, trimEndOf } from '../src/utils/textEnds'
import { hostnameFromPrompt, removalLinesNotCovered } from '../src/utils/topology'

const LONG = 100_000

/** Texts that held up the window for a long time when a pattern went over the same characters again and again. */
const LONG_TEXTS = [
    ...[' ', '\t', '_', '`', '|', '-', '/', '.', '"', '\n'].flatMap(c => [c.repeat(LONG), `a${c.repeat(LONG)}b`]),
    `${'x | '.repeat(LONG / 4)}x`,
    `${'user/pass'.repeat(LONG / 10)} `,
    `${'userpass:'.repeat(LONG / 10)} `,
    `password${' '.repeat(LONG)},`,
    'profile '.repeat(LONG / 8),
    'open ssh '.repeat(LONG / 10),
    'PS '.repeat(LONG / 4),
    'The change on '.repeat(LONG / 20),
    `${'```{'.repeat(LONG / 4)}}\`\`\``,
    `delete${' '.repeat(LONG)}\u2028`,
    `\`a\`${', '.repeat(LONG / 2)}x`,
    `${'@a'.repeat(LONG / 2)}>`,
]

describe('long texts', () => {
    const tools = new Set(['run_terminal_command'])
    const functions: Record<string, (text: string) => unknown> = {
        withoutAgentNotes, withoutCopiedAppNotes, withoutPendingChangeNote, cleanModelCommand, splitCodeSpanCommands,
        cleanConnectionTarget, maskTypedCredentials, parseGroupTarget, parseSshCredentials, toIntentCommand,
        parseHostTargets: text => parseHostTargets(text, 'ssh'),
        parseDisconnectTargets: text => parseDisconnectTargets(text, 'ssh'),
        htmlToText, extractLastCommand, hostnameFromPrompt, ollamaRootFromBaseUrl, suggestOllamaModelName,
        parseWholeReplyToolCalls: text => parseWholeReplyToolCalls(text, tools),
        trailingTextToolCall: text => trailingTextToolCall(text, tools),
        removalLinesNotCovered: text => removalLinesNotCovered(['delete protocols bgp'], [text]),
    }

    it.each(Object.keys(functions))('%s reads them quickly', name => {
        const started = Date.now()
        for (const text of LONG_TEXTS) {
            functions[name](text)
        }
        // About 0.1 s here; one pattern that goes back again and again takes far longer
        expect(Date.now() - started).toBeLessThan(4000)
    })

    it('hides the password in a request too long to be one', () => {
        const request = `ssh to ${'r1, '.repeat(5000)}user admin password hunter-2`
        expect(maskTypedCredentials(request)).toBe(request.replace('hunter-2', MASKED_PASSWORD))
        expect(parseHostTargets(request, 'ssh')).toEqual([])
    })
})

describe('the ends of a text', () => {
    it('cuts only what is at the ends', () => {
        expect(trimEndOf('a-b--', /-/)).toBe('a-b')
        expect(trimEndOf('---', /-/)).toBe('')
        expect(trimBothOf('__a_b_', /_/)).toBe('a_b')
        expect(trimBothOf('', /_/)).toBe('')
    })
})

describe('the command on a PowerShell prompt', () => {
    it('is what follows the ">", whatever the path has in it', () => {
        expect(extractLastCommand('PS C:\\Users\\a$b> Get-Date')).toBe('Get-Date')
        expect(extractLastCommand('PS $env> dir')).toBe('dir')
        expect(extractLastCommand('user@host:~$ echo PS a> b')).toBe('echo PS a> b')
    })

    it('is empty when nothing was typed after it', () => {
        expect(extractLastCommand('PS C:\\work$> ')).toBe('')
    })
})
