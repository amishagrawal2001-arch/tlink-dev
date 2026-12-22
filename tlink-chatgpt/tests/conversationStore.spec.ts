import { ConversationStore, deferredSwitchAction, deviceConversationKey, GENERAL_DEVICE_KEY, mergeConversationMessages, messageIds, SyncFs } from '../src/utils/conversationStore'

function memoryFs (): SyncFs & { files: Map<string, string>, dirs: Set<string>, modes: Map<string, number> } {
    const files = new Map<string, string>()
    const dirs = new Set<string>()
    // Like the real fs, `mode` applies only to what a call creates.
    const modes = new Map<string, number>()
    return {
        files,
        dirs,
        modes,
        existsSync: p => files.has(p),
        readFileSync: p => {
            const value = files.get(p)
            if (value === undefined) { throw new Error(`ENOENT ${p}`) }
            return value
        },
        writeFileSync: (p, data, options) => {
            if (!files.has(p)) { modes.set(p, options.mode) }
            files.set(p, data)
        },
        renameSync: (from, to) => {
            const value = files.get(from)
            if (value === undefined) { throw new Error(`ENOENT ${from}`) }
            files.delete(from)
            files.set(to, value)
            modes.set(to, modes.get(from) ?? 0o644)
            modes.delete(from)
        },
        mkdirSync: (p, options) => {
            if (dirs.has(p) && !options.recursive) {
                throw Object.assign(new Error(`EEXIST ${p}`), { code: 'EEXIST' })
            }
            if (!dirs.has(p) && options.mode !== undefined) { modes.set(p, options.mode) }
            dirs.add(p)
        },
        chmodSync: (p, mode) => { modes.set(p, mode) },
        rmdirSync: p => {
            if (!dirs.delete(p)) { throw Object.assign(new Error(`ENOENT ${p}`), { code: 'ENOENT' }) }
        },
        unlinkSync: p => { files.delete(p) },
    }
}

const msg = (content: string) => ({ id: content, role: 'user', label: 'You', content })
const reply = (content: string) => ({ id: content, role: 'assistant', label: 'Assistant', content })

describe('deviceConversationKey', () => {
    it('keys by SSH host, case-insensitively', () => {
        expect(deviceConversationKey({ host: 'QFX-01', profileId: 'ssh:abc', title: 'la' })).toEqual({ key: 'host:qfx-01', label: 'QFX-01' })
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
        expect(saved.meta.messageCount).toBe(2)
        expect(saved.merged).toBe(false)
        expect(store.load('c1')).toEqual([msg('a'), msg('b')])
        expect([...fs.files.keys()].some(k => k.endsWith('.tmp'))).toBe(false)
        expect(store.list()).toEqual([saved.meta])
        expect(fs.dirs.has('/cfg/ai-chat/index.lock')).toBe(false)
    })

    it('writes conversations and the index for this user only (0600, folders 0700)', () => {
        const fs = memoryFs()
        const store = new ConversationStore('/cfg/ai-chat', fs)
        store.save(store.create('c1', { key: 'host:r1', label: 'r1' }, 1000), [msg('a')])
        expect(fs.modes.get('/cfg/ai-chat/conversations/c1.json')).toBe(0o600)
        expect(fs.modes.get('/cfg/ai-chat/index.json')).toBe(0o600)
        expect(fs.modes.get('/cfg/ai-chat')).toBe(0o700)
        expect(fs.modes.get('/cfg/ai-chat/conversations')).toBe(0o700)
    })

    it('tightens files and folders an earlier version left readable', () => {
        const fs = memoryFs()
        for (const [path, mode] of [['/cfg/ai-chat', 0o755], ['/cfg/ai-chat/conversations', 0o755]] as const) {
            fs.dirs.add(path)
            fs.modes.set(path, mode)
        }
        fs.files.set('/cfg/ai-chat/conversations/c1.json', '[]')
        fs.modes.set('/cfg/ai-chat/conversations/c1.json', 0o644)
        // A temp file left by a crash keeps its mode when rewritten.
        fs.files.set('/cfg/ai-chat/index.json.tmp', '[]')
        fs.modes.set('/cfg/ai-chat/index.json.tmp', 0o644)
        const store = new ConversationStore('/cfg/ai-chat', fs)
        store.save(store.create('c1', { key: 'host:r1', label: 'r1' }, 1000), [msg('a')])
        expect(fs.modes.get('/cfg/ai-chat/conversations/c1.json')).toBe(0o600)
        expect(fs.modes.get('/cfg/ai-chat/index.json')).toBe(0o600)
        expect(fs.modes.get('/cfg/ai-chat')).toBe(0o700)
        expect(fs.modes.get('/cfg/ai-chat/conversations')).toBe(0o700)
    })

    it('still saves where modes cannot be set', () => {
        const fs = memoryFs()
        fs.chmodSync = () => { throw new Error('EPERM') }
        const store = new ConversationStore('/cfg/ai-chat', fs)
        store.save(store.create('c1', { key: 'host:r1', label: 'r1' }, 1000), [msg('a')])
        expect(store.load('c1')).toEqual([msg('a')])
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

    it('reads a conversation\'s index entry and messages together', () => {
        const store = new ConversationStore('/cfg/ai-chat', memoryFs())
        const meta = { ...store.create('c', { key: 'host:r1', label: 'r1' }, 1), updatedAt: 7 }
        store.save(meta, [msg('1')])
        expect(store.read('c')).toEqual({ meta: { ...meta, messageCount: 1 }, messages: [msg('1')] })
        expect(store.read('unsaved')).toBeUndefined()
    })

    it('keeps the newest maxMessages', () => {
        const store = new ConversationStore('/cfg/ai-chat', memoryFs())
        const saved = store.save(store.create('c', { key: 'general', label: 'General' }, 1), [msg('1'), msg('2'), msg('3')], { maxMessages: 2 })
        expect(saved.messages).toEqual([msg('2'), msg('3')])
        expect(saved.meta.messageCount).toBe(2)
    })

    it('takes over a lock left by a window that crashed', () => {
        const fs = memoryFs()
        fs.dirs.add('/cfg/ai-chat/index.lock')
        const store = new ConversationStore('/cfg/ai-chat', fs, { lockWaitMs: 5 })
        store.save(store.create('c', { key: 'general', label: 'General' }, 1), [msg('1')])
        expect(store.load('c')).toEqual([msg('1')])
        expect(fs.dirs.has('/cfg/ai-chat/index.lock')).toBe(false)
    })
})

describe('two windows on one conversation', () => {
    const device = { key: 'host:r1', label: 'r1' }

    function twoWindows () {
        const fs = memoryFs()
        const first = new ConversationStore('/cfg/ai-chat', fs)
        first.save({ ...first.create('c', device, 1), updatedAt: 10 }, [msg('q1'), msg('a1')])
        const windowA = new ConversationStore('/cfg/ai-chat', fs)
        const windowB = new ConversationStore('/cfg/ai-chat', fs)
        const readA = windowA.read('c')!
        const readB = windowB.read('c')!
        const snapshot = (read: typeof readA) => ({ updatedAt: read.meta.updatedAt, messageIds: messageIds(read.messages) })
        return { windowA, windowB, readA, readB, baseA: snapshot(readA), baseB: snapshot(readB) }
    }

    it('keeps both windows\' turns instead of the last save winning', () => {
        const { windowA, windowB, readA, readB, baseA, baseB } = twoWindows()
        const savedB = windowB.save({ ...readB.meta, updatedAt: 20 }, [msg('q1'), msg('a1'), msg('q2'), msg('a2')], { base: baseB })
        expect(savedB.merged).toBe(false)
        const savedA = windowA.save({ ...readA.meta, updatedAt: 30 }, [msg('q1'), msg('a1'), msg('q3'), msg('a3')], { base: baseA })
        expect(savedA.merged).toBe(true)
        expect(savedA.messages).toEqual(['q1', 'a1', 'q2', 'a2', 'q3', 'a3'].map(msg))
        expect(windowB.read('c')?.messages).toEqual(savedA.messages)
        expect(windowB.read('c')?.meta.messageCount).toBe(6)
    })

    it('saves over its own last save without merging again', () => {
        const { windowA, readA, baseA } = twoWindows()
        const first = windowA.save({ ...readA.meta, updatedAt: 20 }, [msg('q1'), msg('a1'), msg('q2')], { base: baseA })
        const again = windowA.save({ ...first.meta, updatedAt: 30 }, [msg('q1'), msg('a1'), msg('q2'), msg('a2')], {
            base: { updatedAt: first.meta.updatedAt, messageIds: messageIds(first.messages) },
        })
        expect(again.merged).toBe(false)
        expect(again.messages).toEqual(['q1', 'a1', 'q2', 'a2'].map(msg))
    })

    it('a Clear in one window doesn\'t bring back what it cleared, but keeps the other window\'s new turn', () => {
        const { windowA, windowB, readA, readB, baseA, baseB } = twoWindows()
        windowB.save({ ...readB.meta, updatedAt: 20 }, [msg('q1'), msg('a1'), msg('q2')], { base: baseB })
        const cleared = windowA.save({ ...readA.meta, updatedAt: 30 }, [], { base: baseA })
        expect(cleared.messages).toEqual([msg('q2')])
    })
})

describe('mergeConversationMessages', () => {
    const ids = (list: unknown[]) => messageIds(list)

    it('puts the other window\'s new messages before this window\'s', () => {
        expect(ids(mergeConversationMessages(['1'], ['1', 'mine'].map(msg), ['1', 'theirs'].map(msg)))).toEqual(['1', 'theirs', 'mine'])
    })

    it('keeps out what this window removed (Regenerate, Retry) even though the other still has it', () => {
        expect(ids(mergeConversationMessages(['1', '2', '3'], ['1', 'new'].map(msg), ['1', '2', '3', '4'].map(msg)))).toEqual(['1', '4', 'new'])
    })

    it('keeps out what the other window removed', () => {
        expect(ids(mergeConversationMessages(['1', '2'], ['1', '2', 'mine'].map(msg), [msg('1')]))).toEqual(['1', 'mine'])
    })

    it('takes this window\'s copy of a message both have', () => {
        const merged = mergeConversationMessages(['a'], [{ id: 'a', content: 'final answer' }], [{ id: 'a', content: 'partial' }, msg('b')])
        expect(merged).toEqual([{ id: 'a', content: 'final answer' }, msg('b')])
    })

    it('keeps a reply with its question when the other window added a turn in between', () => {
        const merged = mergeConversationMessages(['q1', 'a1', 'q2'], [msg('q1'), reply('a1'), msg('q2'), reply('a2')], [msg('q1'), reply('a1'), msg('q2'), msg('q3'), reply('a3')])
        expect(ids(merged)).toEqual(['q1', 'a1', 'q2', 'a2', 'q3', 'a3'])
    })

    it('puts a whole new turn from this window last', () => {
        const merged = mergeConversationMessages(['q1'], [msg('q1'), msg('mine'), reply('my answer')], [msg('q1'), msg('theirs'), reply('their answer')])
        expect(ids(merged)).toEqual(['q1', 'theirs', 'their answer', 'mine', 'my answer'])
    })

    it('returns this window\'s own objects for its messages', () => {
        const mine = reply('a')
        const merged = mergeConversationMessages(['a'], [mine], [reply('a'), msg('b')])
        expect(merged[0]).toBe(mine)
    })

    it('keeps messages without an id', () => {
        expect(mergeConversationMessages([], [{ content: 'mine' }], [{ content: 'theirs' }])).toEqual([{ content: 'theirs' }, { content: 'mine' }])
    })
})

describe('ConversationStore config changes', () => {
    it('saves the cards owner-only next to the conversations and reads them back', () => {
        const fs = memoryFs()
        const store = new ConversationStore('/cfg/ai-chat', fs)
        expect(store.readConfigChanges()).toEqual([])
        store.updateConfigChanges(saved => [...saved, { id: 'a1' }])
        store.updateConfigChanges(saved => [...saved, { id: 'b2' }])
        expect(store.readConfigChanges()).toEqual([{ id: 'a1' }, { id: 'b2' }])
        expect(fs.modes.get('/cfg/ai-chat/config-changes.json')).toBe(0o600)
        expect(fs.dirs.has('/cfg/ai-chat/index.lock')).toBe(false)
    })

    it('saves the kept underlay in its own file', () => {
        const fs = memoryFs()
        const store = new ConversationStore('/cfg/ai-chat', fs)
        expect(store.readKeptPlans()).toEqual([])
        store.updateKeptPlans(saved => [...saved, { deviceKey: 'host:10.0.0.1' }])
        expect(store.readKeptPlans()).toEqual([{ deviceKey: 'host:10.0.0.1' }])
        expect(store.readConfigChanges()).toEqual([])
        expect(fs.modes.get('/cfg/ai-chat/kept-underlay.json')).toBe(0o600)
    })

    it('reads a damaged file as no cards', () => {
        const fs = memoryFs()
        fs.files.set('/cfg/ai-chat/config-changes.json', '{not json')
        expect(new ConversationStore('/cfg/ai-chat', fs).readConfigChanges()).toEqual([])
        fs.files.set('/cfg/ai-chat/config-changes.json', '{"id":"a1"}')
        expect(new ConversationStore('/cfg/ai-chat', fs).readConfigChanges()).toEqual([])
    })
})
