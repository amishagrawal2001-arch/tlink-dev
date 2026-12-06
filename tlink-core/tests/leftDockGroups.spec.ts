import { normalizeLeftDockGroups, savedLeftDockGroups } from '../src/leftDockGroups'

const DEFAULT_GROUP = ['websocket', 'share-all-sessions', 'open-shared-session-link', 'profiles', 'session-manager', 'remote-desktop', 'sftp', 'ssh']
const LEGACY_GROUP = ['profiles', 'ai-assistant', 'tabby-url']
const defaults = { group: DEFAULT_GROUP, legacyGroup: LEGACY_GROUP }
const ORDER = [...DEFAULT_GROUP, 'ai-chat', 'tabby-url']

describe('savedLeftDockGroups', () => {
    it('a fresh config (nothing saved): the default group', () => {
        // leftDockGroups defaults to [], leftDockGroup to the default group.
        expect(savedLeftDockGroups({ groups: [], flat: DEFAULT_GROUP }, defaults)).toEqual([DEFAULT_GROUP])
        expect(savedLeftDockGroups({}, defaults)).toEqual([DEFAULT_GROUP])
    })

    it('every group removed (both lists empty) stays empty, not the default again', () => {
        expect(savedLeftDockGroups({ groups: [], flat: [] }, defaults)).toEqual([])
    })

    it('saved groups win over the flat list', () => {
        const groups = [['profiles', 'sftp'], ['ai-chat', 'tabby-url']]
        expect(savedLeftDockGroups({ groups, flat: ['profiles', 'sftp', 'ai-chat', 'tabby-url'] }, defaults)).toEqual(groups)
    })

    it('an older config with only the flat list: one group of it', () => {
        expect(savedLeftDockGroups({ flat: ['ssh', 'sftp'] }, defaults)).toEqual([['ssh', 'sftp']])
    })

    it('the old default group is replaced by the current default', () => {
        expect(savedLeftDockGroups({ groups: [LEGACY_GROUP] }, defaults)).toEqual([DEFAULT_GROUP])
        expect(savedLeftDockGroups({ flat: LEGACY_GROUP }, defaults)).toEqual([DEFAULT_GROUP])
        // Only exactly the old default.
        expect(savedLeftDockGroups({ groups: [['profiles', 'tabby-url']] }, defaults)).toEqual([['profiles', 'tabby-url']])
    })
})

describe('normalizeLeftDockGroups', () => {
    it('drops unknown icons (e.g. the removed ai-assistant) and single-icon groups', () => {
        expect(normalizeLeftDockGroups([['ai-chat', 'ai-assistant']], ORDER, ORDER)).toEqual([])
        expect(normalizeLeftDockGroups([['ai-chat', 'ai-assistant', 'tabby-url']], ORDER, ORDER)).toEqual([['ai-chat', 'tabby-url']])
    })

    it('keeps each icon in its first group only', () => {
        expect(normalizeLeftDockGroups([['ssh', 'sftp'], ['sftp', 'ai-chat', 'tabby-url']], ORDER, ORDER))
            .toEqual([['sftp', 'ssh'], ['ai-chat', 'tabby-url']])
    })

    it('orders icons, and groups, by their place in the dock', () => {
        const order = ['tabby-url', 'ai-chat', 'profiles', 'ssh', 'sftp']
        expect(normalizeLeftDockGroups([['ssh', 'profiles'], ['ai-chat', 'tabby-url']], ORDER, order))
            .toEqual([['tabby-url', 'ai-chat'], ['profiles', 'ssh']])
    })

    it('ignores anything that isn\'t a list of names', () => {
        expect(normalizeLeftDockGroups(['ssh', null, [42, 'ssh', 'sftp']], ORDER, ORDER)).toEqual([['sftp', 'ssh']])
    })
})
