import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import { TelemetryHistory } from '../src/telemetry/history'

const DAY = 86_400_000

describe('TelemetryHistory', () => {
    let root = ''
    let history: TelemetryHistory
    const owner = { id: 'gnmi:custom:lab', options: { savedHistoryDays: 3 } }
    const folder = (): string => path.join(root, 'test-history', 'gnmi_custom_lab')
    const event = (ms: number, value: unknown, p = '/a') => ({ path: p, timestampNs: ms * 1e6, value, kind: 'update' as const })
    const loaded = async (): Promise<unknown[]> => {
        const got: unknown[] = []
        await history.load(owner, (p, t, v) => got.push([p, Math.round(t / 1e6), v]))
        return got
    }

    beforeEach(() => {
        root = fs.mkdtempSync(path.join(os.tmpdir(), 'telemetry-history-'))
        history = new TelemetryHistory('test-history', () => root)
    })

    test('gives back what was kept, the oldest first', async () => {
        const now = Date.now()
        history.record(owner, event(now - DAY, 1))
        history.record(owner, event(now, 2, '/b'))
        history.flush(owner)
        expect(await loaded()).toEqual([['/a', now - DAY, 1], ['/b', now, 2]])
        expect(history.sizeOf(owner)).toMatchObject({ fileCount: 2 })
    })

    test('keeps nothing without days, or for a profile that isn\'t saved', () => {
        for (const o of [{ ...owner, options: {} }, { ...owner, id: '' }]) {
            history.record(o, event(Date.now(), 1))
            history.flush(o)
        }
        expect(fs.existsSync(path.join(root, 'test-history'))).toBe(false)
    })

    test('old days go while the tab stays open', () => {
        fs.mkdirSync(folder(), { recursive: true })
        fs.writeFileSync(path.join(folder(), '2020-01-01.jsonl'), '{}\n')
        fs.writeFileSync(path.join(folder(), 'notes.txt'), 'not ours')
        history.record(owner, event(Date.now(), 1))
        history.flush(owner)
        expect(fs.readdirSync(folder()).sort()).toEqual([`${new Date().toISOString().slice(0, 10)}.jsonl`, 'notes.txt'])
    })

    test('of a large history only the newest part is read, from a whole line on', async () => {
        const now = Date.now()
        fs.mkdirSync(folder(), { recursive: true })
        const line = (i: number) => JSON.stringify({ p: '/é', t: (now + i) * 1e6, v: i, pad: 'x'.repeat(9950) })
        const file = fs.openSync(path.join(folder(), `${new Date(now).toISOString().slice(0, 10)}.jsonl`), 'w')
        for (let i = 0; i < 5200; i++) { fs.writeSync(file, line(i) + '\n') }
        fs.closeSync(file)
        const values = (await loaded()).map(row => (row as unknown[])[2] as number)
        expect(values.length).toBeGreaterThan(4900)
        expect(values.length).toBeLessThan(5100)
        expect(values.every((v, i) => i === 0 || v === values[i - 1] + 1)).toBe(true)
        expect(values[values.length - 1]).toBe(5199)
    })
})
