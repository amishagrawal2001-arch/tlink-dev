import { ConversationStore, deferredSwitchAction, deviceConversationKey, GENERAL_DEVICE_KEY, SyncFs } from '../src/utils/conversationStore'

function memoryFs (): SyncFs & { files: Map<string, string> } {
    const files = new Map<string, string>()
    return {
        files,
        existsSync: p => files.has(p),
        readFileSync: p => {
            const value = files.get(p)
            if (value === undefined) { throw new Error(`ENOENT ${p}`) }
            return value
        },
        writeFileSync: (p, data) => { files.set(p, data) },
        renameSync: (from, to) => {
            const value = files.get(from)
            if (value === undefined) { throw new Error(`ENOENT ${from}`) }
            files.delete(from)
            files.set(to, value)
        },
        mkdirSync: () => undefined,
        unlinkSync: p => { files.delete(p) },
    }
}

const msg = (content: string) => ({ id: content, role: 'user', label: 'You', content })

describe('deviceConversationKey', () => {
    it('keys by SSH host, case-insensitively', () => {
        expect(deviceConversationKey({ host: 'LA-Q5130-05', profileId: 'ssh:abc', title: 'la' })).toEqual({ key: 'host:la-q5130-05', label: 'LA-Q5130-05' })
    })

    it('falls back to the profile for tabs without a host', () => {
        expect(deviceConversationKey({ profileId: 'local:default', title: 'zsh' })).toEqual({ key: 'profile:local:default', label: 'zsh' })
    })

    it('uses General when no terminal is selected', () => {
        expect(deviceConversationKey(null)).toEqual({ key: GENERAL_DEVICE_KEY, label: 'General' })
        expect(deviceConversationKey({ host: '  ' })).toEqual({ key: GENERAL_DEVICE_KEY, label: 'General' })
    })
})

describe('deferredSwitchAction', () => {
    it('switches when the user picked another terminal during the reply', () => {
        expect(deferredSwitchAction(true, 'host:r1', 'host:r2')).toBe('switch')
        expect(deferredSwitchAction(true, GENERAL_DEVICE_KEY, 'host:r2')).toBe('switch')
    })

    it('moves a General conversation to the device the chat connected to', () => {
        expect(deferredSwitchAction(false, GENERAL_DEVICE_KEY, 'host:r2')).toBe('adopt')
    })

    it('keeps a device conversation when the chat selected another terminal', () => {
        expect(deferredSwitchAction(false, 'host:r1', 'host:r2')).toBe('keep')
        expect(deferredSwitchAction(false, 'host:r1', GENERAL_DEVICE_KEY)).toBe('keep')
    })

    it('does nothing when the device ended up unchanged', () => {
        expect(deferredSwitchAction(true, 'host:r1', 'host:r1')).toBe('keep')
    })
})

describe('ConversationStore', () => {
    it('saves and loads a conversation, writing via a temp file', () => {
        const fs = memoryFs()
        const store = new ConversationStore('/cfg/ai-chat', fs)
        const meta = store.create('c1', { key: 'host:r1', label: 'r1' }, 1000)
        const saved = store.save({ ...meta, title: 'BGP check', updatedAt: 2000 }, [msg('a'), msg('b')])
        expect(saved.messageCount).toBe(2)
        expect(store.load('c1')).toEqual([msg('a'), msg('b')])
        expect([...fs.files.keys()].some(k => k.endsWith('.tmp'))).toBe(false)
        expect(store.list()).toEqual([saved])
    })

    it('keeps conversations per device, newest first', () => {
        const store = new ConversationStore('/cfg/ai-chat', memoryFs())
        store.save({ ...store.create('a1', { key: 'host:r1', label: 'r1' }, 1), updatedAt: 10 }, [msg('x')])
        store.save({ ...store.create('a2', { key: 'host:r1', label: 'r1' }, 2), updatedAt: 30 }, [msg('y')])
        store.save({ ...store.create('b1', { key: 'host:r2', label: 'r2' }, 3), updatedAt: 20 }, [msg('z')])
        expect(store.listForDevice('host:r1').map(m => m.id)).toEqual(['a2', 'a1'])
        expect(store.latestForDevice('host:r2')?.id).toBe('b1')
        expect(store.latestForDevice('host:nope')).toBeUndefined()
    })

    it('two tabs (two store instances) do not drop each other\'s conversations from the index', () => {
        const fs = memoryFs()
        const tabA = new ConversationStore('/cfg/ai-chat', fs)
        const tabB = new ConversationStore('/cfg/ai-chat', fs)
        tabA.save(tabA.create('a', { key: 'host:r1', label: 'r1' }, 1), [msg('from A')])
        tabB.save(tabB.create('b', { key: 'host:r2', label: 'r2' }, 2), [msg('from B')])
        tabA.save({ ...tabA.create('a', { key: 'host:r1', label: 'r1' }, 1), updatedAt: 5 }, [msg('from A'), msg('again')])
        expect(tabA.list().map(m => m.id).sort()).toEqual(['a', 'b'])
        expect(tabB.load('b')).toEqual([msg('from B')])
    })

    it('re-saving a conversation replaces its index entry', () => {
        const store = new ConversationStore('/cfg/ai-chat', memoryFs())
        const meta = store.create('c', { key: 'general', label: 'General' }, 1)
        store.save(meta, [msg('1')])
        store.save({ ...meta, title: 'Renamed' }, [msg('1'), msg('2')])
        expect(store.list()).toHaveLength(1)
        expect(store.list()[0]).toEqual(expect.objectContaining({ title: 'Renamed', messageCount: 2 }))
    })

    it('removes a conversation', () => {
        const store = new ConversationStore('/cfg/ai-chat', memoryFs())
        store.save(store.create('c', { key: 'general', label: 'General' }, 1), [msg('1')])
        store.remove('c')
        expect(store.list()).toEqual([])
        expect(store.load('c')).toEqual([])
    })

    it('tolerates a missing or corrupt index and conversation file', () => {
        const fs = memoryFs()
        const store = new ConversationStore('/cfg/ai-chat', fs)
        expect(store.list()).toEqual([])
        fs.files.set('/cfg/ai-chat/index.json', '{not json')
        expect(store.list()).toEqual([])
        fs.files.set('/cfg/ai-chat/conversations/x.json', 'nope')
        expect(store.load('x')).toEqual([])
    })

    it('rejects ids that could escape the folder', () => {
        const store = new ConversationStore('/cfg/ai-chat', memoryFs())
        expect(() => store.load('../config')).toThrow(/Invalid conversation id/)
        expect(() => store.create('a/b', { key: 'general', label: 'General' }, 1)).toThrow(/Invalid conversation id/)
    })
})
