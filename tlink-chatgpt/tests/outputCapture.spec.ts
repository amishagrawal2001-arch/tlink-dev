import { appendCapped } from '../src/utils/outputCapture'

describe('appendCapped', () => {
    it('appends while under the cap', () => {
        expect(appendCapped('abc', 'def', 10)).toBe('abcdef')
    })

    it('keeps only the last max characters', () => {
        expect(appendCapped('abcdef', 'ghij', 6)).toBe('efghij')
    })
})

describe('capturing a Run\'s output once the rolling buffer is full (the reported bug)', () => {
    const BUFFER_MAX = 6000
    const line = (n: number): string => `et-0/0/${n}   up    down\n`
    let rolling = ''
    for (let i = 0; i < 1000; i++) {
        rolling = appendCapped(rolling, line(i % 48), BUFFER_MAX)
    }

    it('the old line-count snapshot finds no new output', () => {
        const startLineCount = rolling.split('\n').length
        let after = rolling
        after = appendCapped(after, 'cli -c "show chassis hardware | match Xcvr"\nXcvr 32  REV 01  740-085351\n', BUFFER_MAX)
        // Old getCommandOutputSince: lines.slice(startLineCount) — the buffer
        // dropped lines from the front, so there is nothing past that index.
        expect(after.split('\n').slice(startLineCount).join('\n').trim()).toBe('')
    })

    it('a per-command buffer receives exactly the new output', () => {
        let capture = ''
        const chunk = 'cli -c "show chassis hardware | match Xcvr"\nXcvr 32  REV 01  740-085351\n'
        rolling = appendCapped(rolling, chunk, BUFFER_MAX)
        capture = appendCapped(capture, chunk, 8000)
        expect(capture).toContain('Xcvr 32')
    })
})
