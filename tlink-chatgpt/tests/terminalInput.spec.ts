import { terminalInput } from '../src/utils/terminalInput'

describe('terminalInput', () => {
    test('Windows: each line break is the Enter key (a bare \\n reverses lines in PowerShell)', () => {
        expect(terminalInput('Get-Date\nGet-Location', 'win32')).toBe('Get-Date\rGet-Location\r')
        expect(terminalInput('a\r\nb', 'win32')).toBe('a\rb\r')
    })

    test('macOS and Linux: as before', () => {
        expect(terminalInput('show version\nshow chassis', 'darwin')).toBe('show version\nshow chassis\r')
        expect(terminalInput('uptime', 'linux')).toBe('uptime\r')
    })
})
