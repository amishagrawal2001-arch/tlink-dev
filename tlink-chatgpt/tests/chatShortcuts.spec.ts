import { chatShortcutFor, chatShortcutLabel, ShortcutKeys } from '../src/utils/chatShortcuts'

const keys = (key: string, code: string, mods: Partial<ShortcutKeys> = {}): ShortcutKeys =>
    ({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

describe('AI Chat shortcuts, clear of the app\'s hotkeys', () => {
    test('macOS: ⌘⌥T and ⌘⌥, by the physical key (⌥ changes the character)', () => {
        expect(chatShortcutFor(keys('†', 'KeyT', { metaKey: true, altKey: true }), 'darwin')).toBe('terminal-selector')
        expect(chatShortcutFor(keys('≤', 'Comma', { metaKey: true, altKey: true }), 'darwin')).toBe('settings')
        // ⌘⇧, is the app's "combine tabs"; ⌘, its Settings.
        expect(chatShortcutFor(keys(',', 'Comma', { metaKey: true, shiftKey: true }), 'darwin')).toBeNull()
        expect(chatShortcutFor(keys(',', 'Comma', { metaKey: true }), 'darwin')).toBeNull()
        expect(chatShortcutFor(keys('t', 'KeyT', { ctrlKey: true, altKey: true }), 'darwin')).toBeNull()
    })

    test('Windows and Linux: Ctrl+Alt+Shift+T and Ctrl+Alt+,; not Ctrl+Alt+T (switch profile) or Ctrl+Shift+, (combine tabs)', () => {
        for (const platform of ['win32', 'linux']) {
            expect(chatShortcutFor(keys('T', 'KeyT', { ctrlKey: true, altKey: true, shiftKey: true }), platform)).toBe('terminal-selector')
            expect(chatShortcutFor(keys(',', 'Comma', { ctrlKey: true, altKey: true }), platform)).toBe('settings')
            expect(chatShortcutFor(keys('t', 'KeyT', { ctrlKey: true, altKey: true }), platform)).toBeNull()
            expect(chatShortcutFor(keys('<', 'Comma', { ctrlKey: true, shiftKey: true }), platform)).toBeNull()
            expect(chatShortcutFor(keys(',', 'Comma', { ctrlKey: true }), platform)).toBeNull()
        }
    })

    test('Ctrl+Alt typing a character with the comma key (AltGr on Windows) is left to the text box', () => {
        expect(chatShortcutFor(keys('·', 'Comma', { ctrlKey: true, altKey: true }), 'win32')).toBeNull()
    })

    test('labels per system', () => {
        expect(chatShortcutLabel('terminal-selector', 'darwin')).toBe('⌘⌥T')
        expect(chatShortcutLabel('settings', 'darwin')).toBe('⌘⌥,')
        expect(chatShortcutLabel('terminal-selector', 'win32')).toBe('Ctrl+Alt+Shift+T')
        expect(chatShortcutLabel('settings', 'linux')).toBe('Ctrl+Alt+,')
    })
})
