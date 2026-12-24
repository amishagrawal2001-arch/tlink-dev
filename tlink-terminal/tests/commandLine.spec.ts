import { joinCommandLine, splitCommandLine } from '../../tlink-local/src/commandLine'

describe('the command line of a local profile', () => {
    it('keeps the backslashes of Windows paths', () => {
        for (const [text, args] of [
            ['C:\\Tools\\x.exe -v', ['C:\\Tools\\x.exe', '-v']],
            ['"C:\\Program Files\\a b\\x.exe"  /k "say ""hi"""', ['C:\\Program Files\\a b\\x.exe', '/k', 'say hi']],
            ['cmd.exe /k "C:\\my dir\\\\" next', ['cmd.exe', '/k', 'C:\\my dir\\', 'next']],
            ['x "" \\\\server\\share', ['x', '', '\\\\server\\share']],
            ['x a\\"b', ['x', 'a"b']],
            ['  ', []],
        ] as [string, string[]][]) {
            expect([text, splitCommandLine(text, true)]).toEqual([text, args])
        }
    })

    it('shows a command as a line that means the same again', () => {
        const args = ['C:\\Program Files\\x.exe', 'C:\\dir\\', 'C:\\my dir\\', 'say "hi"', 'a\\\\"b', '', '$HOME', '*.txt']
        expect(splitCommandLine(joinCommandLine(args, true), true)).toEqual(args)
        expect(joinCommandLine(['C:\\Tools\\x.exe', '-v'], true)).toBe('C:\\Tools\\x.exe -v')
        const others = ['/opt/my tool/x', 'it\'s', 'say "hi"', '$HOME', '*.txt', 'a|b', '#1', 'back\\slash']
        expect(splitCommandLine(joinCommandLine(others, false), false)).toEqual(others)
    })

    it('leaves what only a shell would understand as it is', () => {
        expect(splitCommandLine('ls $HOME *.txt | wc', false)).toEqual(['ls', '$HOME', '*.txt', '|', 'wc'])
        expect(splitCommandLine('/bin/zsh -c "echo hi"', false)).toEqual(['/bin/zsh', '-c', 'echo hi'])
    })
})
