import { mapStringsDeep } from '../src/utils/secret-scrubber'

describe('mapStringsDeep', () => {
    it('maps every string but the kept keys', () => {
        const mask = (text: string) => text.replace(/\d+\.\d+\.\d+\.\d+/g, '<ip4>').replace(/k3j9x2ab/g, '<host>')
        const result = {
            ok: true,
            message: 'peer 10.0.0.1 up',
            data: {
                activeTerminalId: 'k3j9x2ab',
                terminals: [{ id: 'k3j9x2ab', title: 'core 10.0.0.2', host: '10.0.0.2' }],
                results: [{ terminal: 'r1', output: 'k3j9x2ab via 10.1.1.1' }],
                count: 2,
            },
        }
        expect(mapStringsDeep(result, mask, new Set(['id', 'activeTerminalId']))).toEqual({
            ok: true,
            message: 'peer <ip4> up',
            data: {
                activeTerminalId: 'k3j9x2ab',
                terminals: [{ id: 'k3j9x2ab', title: 'core <ip4>', host: '<ip4>' }],
                results: [{ terminal: 'r1', output: '<host> via <ip4>' }],
                count: 2,
            },
        })
    })
})
