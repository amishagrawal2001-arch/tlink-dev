import { buildTerminalAskPrompt, extractLastCommand, readTerminalTail } from '../src/utils/terminalAsk'

const fakeFrontend = (lines: string[]) => ({
    xterm: {
        buffer: {
            active: {
                length: lines.length,
                getLine: (index: number) => lines[index] === undefined ? undefined : { translateToString: () => lines[index] },
            },
        },
    },
})

describe('readTerminalTail', () => {
    it('reads the last non-empty lines of the scrollback', () => {
        const frontend = fakeFrontend(['one', '', 'user@host:~$ ls', 'a.txt  b.txt', '   ', 'user@host:~$ '])
        // The last 3 non-blank lines.
        expect(readTerminalTail(frontend, 3)).toBe('user@host:~$ ls\na.txt  b.txt\nuser@host:~$ ')
        expect(readTerminalTail(frontend, 100)).toBe('one\nuser@host:~$ ls\na.txt  b.txt\nuser@host:~$ ')
    })

    it('looks past the blank rows below the prompt on a mostly empty screen', () => {
        // A fresh 24-row screen: two lines of content at the top, the rest blank.
        const screen = ['bash-5.2$ echo hello', 'hello', 'bash-5.2$ ', ...Array(21).fill('')]
        expect(readTerminalTail(fakeFrontend(screen), 10)).toBe('bash-5.2$ echo hello\nhello\nbash-5.2$ ')
        expect(extractLastCommand(readTerminalTail(fakeFrontend(screen), 10))).toBe('echo hello')
    })

    it('is empty without a terminal or its buffer', () => {
        expect(readTerminalTail(undefined, 10)).toBe('')
        expect(readTerminalTail({}, 10)).toBe('')
    })
})

describe('extractLastCommand', () => {
    it('takes the command from the last prompt-looking line', () => {
        expect(extractLastCommand('user@host:~$ ls -la\ntotal 0\nuser@host:~$ git status\nOn branch main')).toBe('git status')
        expect(extractLastCommand('PS C:\\Users\\me> Get-ChildItem')).toBe('Get-ChildItem')
        expect(extractLastCommand('root@srv:~# docker ps')).toBe('docker ps')
    })

    it('skips bracketed lines and returns empty when there is no prompt', () => {
        expect(extractLastCommand('$ [1]+ Done')).toBe('')
        expect(extractLastCommand('just output\nmore output')).toBe('')
    })
})

describe('buildTerminalAskPrompt', () => {
    const empty = { selection: '', lastCommand: '', recentOutput: '' }

    it('prefers the selection, then the last command, then the output', () => {
        expect(buildTerminalAskPrompt('explain', { selection: 'tar -xzvf a.tgz', lastCommand: 'ls', recentOutput: 'x' }))
            .toBe('Please explain in detail what this command does and what each parameter means:\n```\ntar -xzvf a.tgz\n```')
        expect(buildTerminalAskPrompt('explain', { ...empty, lastCommand: 'ls -la', recentOutput: 'x' })).toContain('```\nls -la\n```')
        expect(buildTerminalAskPrompt('explain', { ...empty, recentOutput: 'Segmentation fault' }))
            .toBe('Please explain the recent terminal output:\n```\nSegmentation fault\n```')
    })

    it('asks for the next command with the terminal context', () => {
        expect(buildTerminalAskPrompt('generate', { ...empty, selection: 'find . -name x' })).toMatch(/^Please help me optimize or improve this command:/)
        const next = buildTerminalAskPrompt('generate', { ...empty, lastCommand: 'git status', recentOutput: 'Changes not staged' })
        expect(next).toContain('Recently executed command: git status')
        expect(next).toContain('```\nChanges not staged\n```')
    })

    it('is empty when the terminal has nothing to work from', () => {
        expect(buildTerminalAskPrompt('generate', empty)).toBe('')
        expect(buildTerminalAskPrompt('explain', { selection: '  ', lastCommand: '', recentOutput: '\n' })).toBe('')
    })
})
