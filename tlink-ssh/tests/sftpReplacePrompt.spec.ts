import { replacePromptText } from '../src/session/sftpReplacePrompt'

describe('replacePromptText', () => {
    it('uses the singular for one file', () => {
        expect(replacePromptText(['notes.txt'])).toEqual({ message: 'Replace 1 existing file?', detail: 'notes.txt' })
    })

    it('lists every name when there are five or fewer', () => {
        const names = ['a', 'b/c', 'd', 'e', 'f']
        const text = replacePromptText(names)
        expect(text.message).toBe('Replace 5 existing files?')
        expect(text.detail.split('\n')).toEqual(names)
    })

    it('lists the first five and counts the rest', () => {
        const names = ['1', '2', '3', '4', '5', '6', '7']
        const text = replacePromptText(names)
        expect(text.message).toBe('Replace 7 existing files?')
        expect(text.detail.split('\n')).toEqual(['1', '2', '3', '4', '5', 'and 2 more'])
    })

    it('does not modify the list it was given', () => {
        const names = ['1', '2', '3', '4', '5', '6']
        replacePromptText(names)
        expect(names).toHaveLength(6)
    })
})
