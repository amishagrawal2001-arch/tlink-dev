import { spawnSync } from 'child_process'
import { scriptCommand, typedCommand } from '../src/scriptCommand'

const SCRIPT = [
    '#!/bin/bash',
    'name="a b"; echo "it\'s $name"',
    'if [ ! -f /no/such ]; then',
    '\techo \'back\\slash\' \'two\\\\\' "q\'q" "$1|$2"',
    'fi',
].join('\r\n') + '\r\n'

/** What a shell does with a command line, or null when this computer doesn't have it. */
function output (shell: string, command: string): string | null {
    const { error, stdout, stderr } = spawnSync(shell, ['-c', command], { encoding: 'utf8' })
    return error ? null : stdout + stderr
}

describe('a script as a command line', () => {
    for (const shell of ['sh', 'bash', 'zsh', 'dash', 'fish']) {
        it(`runs in ${shell}, with its arguments`, () => {
            for (const type of ['bash', 'sh'] as const) {
                const got = output(shell, scriptCommand(SCRIPT, type, ' x "y z" '))
                // dash's echo reads the escapes in its text, so only bash shows them as they are.
                expect(got === null || got.startsWith('it\'s a b\nback\\slash two')).toBe(true)
                if (type === 'bash' && got !== null) {
                    expect(got).toBe('it\'s a b\nback\\slash two\\\\ q\'q x|y z\n')
                }
            }
        })

        it(`runs Python in ${shell}`, () => {
            const got = output(shell, scriptCommand('import sys\nif True:\n    print("it\'s", \'a\\\\b\', sys.argv[1:])\n', 'python', 'x'))
            if (got !== null) {
                expect(got).toBe('it\'s a\\b [\'x\']\n')
            }
        })
    }

    it('is typed line by line, or as one paste where the shell takes those', () => {
        expect(typedCommand('sh -c \'a\nb\'', false)).toBe('sh -c \'a\rb\'\r')
        expect(typedCommand('sh -c \'a\nb\'', true)).toBe('\x1b[200~sh -c \'a\rb\'\x1b[201~\r')
    })
})
