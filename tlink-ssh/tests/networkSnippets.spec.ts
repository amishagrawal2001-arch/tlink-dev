import { getSnippetsForPlatform, NETWORK_SNIPPET_PACKS } from '../src/services/networkSnippets'

describe('network snippet packs', () => {
    it('every platform has snippets, each with a label, a command and a description', () => {
        for (const pack of NETWORK_SNIPPET_PACKS) {
            expect(pack.snippets.length).toBeGreaterThan(0)
            for (const snippet of pack.snippets) {
                expect(snippet.label.trim()).not.toBe('')
                expect(snippet.template.trim()).not.toBe('')
                expect(snippet.description.trim()).not.toBe('')
            }
        }
    })

    it('placeholders are {name} with nothing left half-open', () => {
        for (const pack of NETWORK_SNIPPET_PACKS) {
            for (const { template } of pack.snippets) {
                const stripped = template.replace(/\{[a-z][a-z0-9_-]*\}/gi, '')
                expect(stripped).not.toMatch(/[{}]/)
            }
        }
    })

    it('labels are unique within a platform (the picker lists them by label)', () => {
        for (const pack of NETWORK_SNIPPET_PACKS) {
            const labels = pack.snippets.map(s => s.label)
            expect(new Set(labels).size).toBe(labels.length)
        }
    })

    it('Junos gets Junos commands; unknown or missing platforms get the generic pack', () => {
        expect(getSnippetsForPlatform('junos').some(s => s.template.startsWith('show interfaces terse'))).toBe(true)
        const generic = getSnippetsForPlatform(null)
        expect(generic.length).toBeGreaterThan(0)
        expect(getSnippetsForPlatform('some-new-os')).toBe(generic)
    })

    it('IOS and IOS XE share one pack, as do the POSIX systems', () => {
        expect(getSnippetsForPlatform('ios')).toBe(getSnippetsForPlatform('iosxe'))
        expect(getSnippetsForPlatform('macos')).toBe(getSnippetsForPlatform('linux'))
    })
})
