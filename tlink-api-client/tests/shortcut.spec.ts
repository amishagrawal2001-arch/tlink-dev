import { shortcut } from '../src/shortcut'

describe('shortcut', () => {
    it('names the key this computer has', () => {
        expect(shortcut('Enter', 'MacIntel')).toBe('Cmd+Enter')
        expect(shortcut('Enter', 'Win32')).toBe('Ctrl+Enter')
        expect(shortcut('F', 'Linux x86_64')).toBe('Ctrl+F')
    })
})
