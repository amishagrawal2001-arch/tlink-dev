import { replaceSavedProfile } from '../src/savedProfile'

const entry = (): any => ({ id: 'gnmi:1', type: 'gnmi', name: 'lab-spine-1', options: { host: 'switch-1', starredPaths: ['/a'] } })

/** Reads the entry each time, as the profile of an open tab does. */
const viewOf = (saved: any): any => Object.defineProperties({}, Object.fromEntries(Object.keys(saved).map(key => [key, { enumerable: true, get: () => saved[key] }])))

describe('saving a profile over its entry', () => {
    test('from a view of the same entry keeps everything', () => {
        const saved = entry()
        replaceSavedProfile(saved, viewOf(saved))
        expect(saved).toEqual(entry())
    })

    test('drops what the new one doesn\'t have', () => {
        const saved = { ...entry(), color: '#ff0000' }
        replaceSavedProfile(saved, { id: 'gnmi:1', type: 'gnmi', name: 'lab-spine-2', options: {} })
        expect(saved).toEqual({ id: 'gnmi:1', type: 'gnmi', name: 'lab-spine-2', options: {} })
    })
})
