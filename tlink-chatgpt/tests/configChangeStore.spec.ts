import { claimConfigChanges, ConfigChangeStatus, mergeConfigChanges, parseStoredConfigChange, restoredConfigChange, settledConfigChangeAnswer, StoredConfigChange } from '../src/utils/configChangeStore'

const OPEN: ConfigChangeStatus[] = ['checking', 'awaiting-approval', 'committing', 'pending-confirm', 'confirming', 'rolling-back']
const isOpen = (status: ConfigChangeStatus) => OPEN.includes(status)
const NOW = Date.UTC(2026, 11, 16, 12, 0, 0)

function change (overrides: Partial<StoredConfigChange> = {}): StoredConfigChange {
    return {
        id: 'abc123',
        deviceKey: 'host:192.0.2.10',
        terminal: 'sw1',
        platform: 'junos',
        mode: 'cli',
        lines: ['set interfaces et-0/0/1 description uplink'],
        summary: 'uplink description',
        diff: '+ description uplink;',
        diffLines: [{ text: '+ description uplink;', kind: 'add' }],
        checkMessages: '',
        status: 'pending-confirm',
        minutes: 5,
        createdAt: NOW - 60_000,
        deadline: NOW + 4 * 60_000,
        ...overrides,
    }
}

describe('parseStoredConfigChange', () => {
    it('reads back what was saved', () => {
        expect(parseStoredConfigChange(JSON.parse(JSON.stringify(change())))).toEqual(change())
    })

    it('rejects anything that is not a saved change', () => {
        for (const bad of [null, 'x', 42, {}, { ...change(), id: 'has space' }, { ...change(), id: 'x'.repeat(13) }, { ...change(), platform: 'nx-os' },
            { ...change(), status: 'done' }, { ...change(), lines: 'set x' }, { ...change(), lines: [1] }, { ...change(), mode: 'other' }, { ...change(), minutes: '5' }]) {
            expect(parseStoredConfigChange(bad)).toBeNull()
        }
    })

    it('reads when and by whom a change was settled, and drops a made-up who', () => {
        const kept = change({ status: 'confirmed', settledAt: NOW, settledBy: 'user' })
        expect(parseStoredConfigChange(JSON.parse(JSON.stringify(kept)))).toEqual(kept)
        const odd = parseStoredConfigChange({ ...kept, settledBy: 'someone', settledAt: 'noon' })
        expect(odd?.settledBy).toBeUndefined()
        expect(odd?.settledAt).toBeUndefined()
    })

    // The session name is typed into the device: never taken from the file.
    it('makes the EOS session name from the id', () => {
        const parsed = parseStoredConfigChange({ ...change({ platform: 'eos' }), session: 'x; reload now' })
        expect(parsed?.session).toBe('tlink-ai-abc123')
        expect(parseStoredConfigChange({ ...change(), session: 'tlink-ai-abc123' })?.session).toBeUndefined()
    })
})

describe('restoredConfigChange', () => {
    it('keeps a committed change waiting while its time runs', () => {
        const restored = restoredConfigChange(change({ owner: { pid: 4242, app: 4200 } }), NOW)
        expect(restored.status).toBe('pending-confirm')
        expect(restored.deadline).toBe(NOW + 4 * 60_000)
        expect(restored.note).toMatch(/^sw1 still rolls it back by itself at .+ unless you click Keep change\.$/)
        expect(restored.owner).toBeUndefined()
    })

    it('says the device rolled it back once the time is up', () => {
        for (const deadline of [NOW, NOW - 1, undefined]) {
            const restored = restoredConfigChange(change({ deadline }), NOW)
            expect(restored.status).toBe('expired')
            expect(restored.note).toBe('Not confirmed within 5 minutes (AI Chat was closed), so sw1 rolled it back by itself.')
        }
        expect(restoredConfigChange(change({ deadline: NOW - 1, minutes: 1 }), NOW).note).toMatch(/within 1 minute \(/)
        expect(restoredConfigChange(change({ deadline: NOW - 1 }), NOW)).toMatchObject({ settledAt: NOW - 1, settledBy: 'device' })
    })

    it('says nothing was committed for a change waiting for approval', () => {
        for (const status of ['checking', 'awaiting-approval'] as ConfigChangeStatus[]) {
            const restored = restoredConfigChange(change({ status, deadline: undefined }), NOW)
            expect(restored.status).toBe('cancelled')
            expect(restored.note).toBe('AI Chat closed before it was approved, so nothing was committed.')
        }
        const eos = restoredConfigChange(parseStoredConfigChange(change({ platform: 'eos', status: 'awaiting-approval' }))!, NOW)
        expect(eos.note).toContain('`configure session tlink-ai-abc123 abort` removes it')
    })

    it('sends the user to the device when a step was cut off', () => {
        expect(restoredConfigChange(change({ status: 'committing' }), NOW)).toMatchObject({ status: 'failed', note: 'AI Chat closed while committing it. Check on sw1 with `show system commit`.' })
        expect(restoredConfigChange(change({ status: 'confirming', platform: 'ios' }), NOW).note).toContain('while confirming it. Check on sw1 with `show archive config rollback timer`')
        expect(restoredConfigChange(change({ status: 'rolling-back', platform: 'eos' }), NOW).note).toContain('while rolling back it')
    })

    it('leaves finished changes as they were', () => {
        for (const status of ['confirmed', 'rolled-back', 'expired', 'cancelled', 'failed', 'no-change', 'unprotected'] as ConfigChangeStatus[]) {
            const before = change({ status, note: 'as it was', collapsed: false })
            expect(restoredConfigChange(before, NOW)).toEqual({ ...before })
        }
    })

    it('tells NX-OS and IOS XR users what is left on the device', () => {
        expect(parseStoredConfigChange(change({ platform: 'nxos' }))?.platform).toBe('nxos')
        expect(parseStoredConfigChange(change({ platform: 'iosxr' }))?.platform).toBe('iosxr')
        expect(restoredConfigChange(change({ platform: 'nxos' }), NOW).note).toContain('If its terminal was closed meanwhile, NX-OS has rolled it back already')
        expect(restoredConfigChange(change({ platform: 'iosxr' }), NOW).note).toMatch(/unless you click Keep change\.$/)
        for (const platform of ['nxos', 'iosxr'] as const) {
            expect(restoredConfigChange(change({ platform, status: 'awaiting-approval' }), NOW).note).toContain('`abort` there throws the lines away')
            expect(restoredConfigChange(change({ platform, status: 'confirming' }), NOW).note).toContain('`show configuration commit list`')
        }
    })

    it('unfolds a change that still waits', () => {
        expect(restoredConfigChange(change({ collapsed: true }), NOW).collapsed).toBeUndefined()
    })
})

describe('claimConfigChanges', () => {
    const alive = (pid: number) => pid === 2 || pid === 5
    const me = { pid: 3, app: 100 }

    it('takes changes no running window of this app shows', () => {
        const saved = [
            change({ id: 'a1' }),
            change({ id: 'b2', owner: { pid: 1, app: 100 } }), // that window closed
            change({ id: 'c3', owner: { pid: 2, app: 100 } }), // another window shows it
            change({ id: 'd4', owner: { pid: 3, app: 100 } }), // this window
            change({ id: 'e5', owner: { pid: 5, app: 90 } }), // before the app restarted; the id is in use again
            { junk: true },
        ]
        expect(claimConfigChanges(saved, me, alive).map(item => item.id)).toEqual(['a1', 'b2', 'd4', 'e5'])
        expect(claimConfigChanges('nope', me, alive)).toEqual([])
    })

    it('reads an owner only when both ids are numbers', () => {
        expect(parseStoredConfigChange({ ...change(), owner: 4 })?.owner).toBeUndefined()
        expect(parseStoredConfigChange({ ...change(), owner: { pid: 4 } })?.owner).toBeUndefined()
        expect(parseStoredConfigChange({ ...change(), owner: { pid: 4, app: 1, extra: 'x' } })?.owner).toEqual({ pid: 4, app: 1 })
    })
})

describe('mergeConfigChanges', () => {
    it('keeps the other windows\' changes and marks this window\'s as its own', () => {
        const other = { pid: 7, app: 1 }
        const me = { pid: 9, app: 1 }
        const saved = [change({ id: 'other', owner: other }), change({ id: 'gone', owner: me }), change({ id: 'mine', owner: me, note: 'old' })]
        const merged = mergeConfigChanges(saved, [change({ id: 'mine', note: 'new' }), change({ id: 'fresh' })], { known: new Set(['gone', 'mine']), me, isOpen })
        expect(merged.map(item => [item.id, item.owner, item.note])).toEqual([['other', other, undefined], ['mine', me, 'new'], ['fresh', me, undefined]])
    })

    it('keeps every open change and the 20 newest finished ones', () => {
        const finished = Array.from({ length: 25 }, (_, i) => change({ id: `f${i}`, status: 'confirmed', createdAt: NOW + i }))
        const merged = mergeConfigChanges([], [change({ id: 'open', createdAt: 0 }), ...finished], { known: new Set(), me: { pid: 1, app: 1 }, isOpen })
        expect(merged).toHaveLength(21)
        expect(merged.map(item => item.id)).toContain('open')
        expect(merged.map(item => item.id)).not.toContain('f4')
        expect(merged.map(item => item.id)).toContain('f5')
    })
})

describe('settledConfigChangeAnswer', () => {
    const at = new Date(NOW).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

    // Seen on real switches: the user clicked Keep change while the agent was
    // checking, and the agent's own Keep was told only "no unconfirmed change".
    it('tells the agent a change the user kept is kept, and that Keep has nothing left to do', () => {
        const kept = change({ status: 'confirmed', settledAt: NOW, settledBy: 'user' })
        expect(settledConfigChangeAnswer(kept, 'keep')).toEqual({ ok: true, message: `Already kept: the change on sw1 was confirmed at ${at} (the user clicked Keep change). Nothing left to confirm.` })
        expect(settledConfigChangeAnswer(kept, 'rollback')).toEqual({ ok: false, message: `The change on sw1 was already kept at ${at} (the user clicked Keep change), so the device won't roll it back. To undo it, propose the reverse change.` })
    })

    it('says who rolled a change back, and that rolling back again is done already', () => {
        const back = change({ status: 'rolled-back', settledAt: NOW, settledBy: 'agent' })
        expect(settledConfigChangeAnswer(back, 'rollback')).toEqual({ ok: true, message: `Already rolled back at ${at} (you rolled it back): the configuration on sw1 is as it was before the change.` })
        expect(settledConfigChangeAnswer(back, 'keep')?.ok).toBe(false)
        expect(settledConfigChangeAnswer(change({ status: 'rolled-back', settledBy: 'user' }), 'keep')?.message)
            .toBe('The change on sw1 was already rolled back (the user clicked Roll back now), so there is nothing to keep. Propose it again if it\'s still wanted.')
    })

    it('counts the device\'s own rollback as done for rollback, not for keep', () => {
        const expired = change({ status: 'expired', settledAt: NOW, settledBy: 'device' })
        expect(settledConfigChangeAnswer(expired, 'keep')).toEqual({ ok: false, message: `The change on sw1 wasn't confirmed in time, so the device already rolled it back at ${at}. Propose it again if it's still wanted.` })
        expect(settledConfigChangeAnswer(expired, 'rollback')).toEqual({ ok: true, message: `Already rolled back: the change on sw1 wasn't confirmed in time, so the device rolled it back by itself at ${at}.` })
    })

    it('says a change that was never committed has nothing to keep', () => {
        expect(settledConfigChangeAnswer(change({ status: 'awaiting-approval' }), 'keep')).toEqual({ ok: false, message: 'The change on sw1 isn\'t committed yet: it\'s waiting for the user\'s approval.' })
        expect(settledConfigChangeAnswer(change({ status: 'cancelled' }), 'rollback')?.ok).toBe(true)
        expect(settledConfigChangeAnswer(change({ status: 'failed', note: 'commit check failed.' }), 'keep'))
            .toEqual({ ok: false, message: 'The change on sw1 wasn\'t committed (commit check failed), so there is nothing to keep.' })
    })

    it('has no answer while the change waits or a step on it runs', () => {
        for (const status of ['pending-confirm', 'confirming', 'rolling-back'] as ConfigChangeStatus[]) {
            expect(settledConfigChangeAnswer(change({ status }), 'keep')).toBeNull()
        }
    })
})
