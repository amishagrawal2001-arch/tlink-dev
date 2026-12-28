// The real SFTP panel: what an upload does after its link dropped, also once the panel is closed.
jest.mock('tlink-core', () => ({ FileUpload: class { }, FileDownload: class { }, DirectoryUpload: class { }, DirectoryDownload: class { } }), { virtual: true })
jest.mock('@angular/core', () => {
    const decorator = () => () => null
    return { ...require('../../tlink-terminal/tests/stubs/angularCore'), Optional: decorator, Output: decorator, EventEmitter: class { emit () { /* nobody listens */ } } }
}, { virtual: true })
jest.mock('@ng-bootstrap/ng-bootstrap', () => ({}), { virtual: true })
jest.mock('russh', () => ({}), { virtual: true })
jest.mock('../src/session/ssh', () => ({}))
jest.mock('../src/api', () => ({}))
jest.mock('../src/components/sftpCreateDirectoryModal.component', () => ({}))

import { SFTPPanelComponent } from '../src/components/sftpPanel.component'

class FakeUpload {
    done = 0
    opened = 1
    cancelled = false
    /** The local file is gone. */
    missing = false

    getName () { return 'image.bin' }
    getSize () { return 1000 }
    getModifiedTime () { return 5 }
    getLocalPath () { return '/local/image.bin' }
    getCompletedBytes () { return this.done }
    isComplete () { return this.done === 1000 }
    isCancelled () { return this.cancelled }
    cancel () { this.cancelled = true }
    async startAt (offset: number) { this.done = offset; return true }
    async reopen () {
        if (this.missing) {
            throw new Error('ENOENT: no such file or directory')
        }
        this.opened++
        this.done = 0
        return !this.cancelled
    }
}

/** A connection whose uploads stop after 400 bytes, or finish. */
function connection ({ drops = false } = {}) {
    const sftp = {
        alive: true,
        starts: [] as number[],
        deleted: [] as string[],
        async upload (_path: string, transfer: FakeUpload, { resumeAt }: { resumeAt: number }) {
            sftp.starts.push(resumeAt)
            transfer.done = drops ? 400 : 1000
            if (drops) {
                sftp.alive = false
                throw new Error('The connection was lost')
            }
        },
        uploadResumeOffset: async () => 400,
        stat: async () => ({}),
        readdir: async () => [],
        unlink: async (p: string) => { sftp.deleted.push(p) },
    }
    return { sftp, openSFTP: async () => sftp }
}

let connected: ReturnType<typeof connection>|null = null
let shown: FakeUpload[] = []
let errors: string[] = []

function openPanel () {
    shown = []
    errors = []
    const platform = { showTransfer: (transfer: FakeUpload) => shown.push(transfer) }
    const notifications = { error: (text: string) => errors.push(text), notice: () => null }
    const panel: any = new (SFTPPanelComponent as any)({}, notifications, platform, {}, {}, [])
    panel.navigate = jest.fn(async () => undefined)
    panel.path = '/home/lab'
    connected = connection({ drops: true })
    panel.sftp = connected.sftp
    panel.currentSession = () => connected
    return panel
}

const pass = (ms: number) => jest.advanceTimersByTimeAsync(ms)
beforeEach(() => { jest.useFakeTimers() })
afterEach(() => { jest.useRealTimers() })

async function dropped () {
    const panel = openPanel()
    const transfer = new FakeUpload()
    const result = panel.uploadOne(transfer)
    connected = null
    await pass(5000)
    expect(transfer.cancelled).toBe(false)
    return { panel, transfer, result }
}

it('goes on with the same upload, so a list that shows it keeps showing it', async () => {
    const { panel, transfer, result } = await dropped()
    expect(panel.transferRows).toHaveLength(1)
    panel.ngOnDestroy()
    expect(shown).toEqual([transfer])
    const next = connected = connection()
    await pass(3000)
    await result
    expect(next.sftp.starts).toEqual([400])
    expect(transfer.done).toBe(1000)
    expect(shown).toEqual([transfer])
    expect(errors).toEqual([])
    expect(panel.navigate).not.toHaveBeenCalled()
})

it.each([true, false])('sends nothing more after a cancel while it waits (from the File transfers list: %s)', async fromList => {
    const { panel, transfer, result } = await dropped()
    if (fromList) {
        panel.ngOnDestroy()
        transfer.cancel()
    } else {
        panel.cancelTransfer(panel.transferRows[0])
    }
    await pass(20000)
    const next = connected = connection()
    await pass(3000)
    await result
    expect(next.sftp.starts).toEqual([])
    expect(next.sftp.deleted).toEqual(['/home/lab/image.bin.tlink-upload'])
    expect(errors).toEqual([])
    expect(panel.transferRows.filter((row: any) => row.failed)).toEqual([])
})

it('says why when the local file is gone by then, and leaves no partial file once the panel is closed', async () => {
    const { panel, transfer, result } = await dropped()
    panel.ngOnDestroy()
    transfer.missing = true
    const next = connected = connection()
    await pass(3000)
    await result
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain('no such file')
    expect(errors[0]).not.toContain('Retry')
    expect(transfer.cancelled).toBe(true)
    await pass(100)
    expect(next.sftp.deleted).toEqual(['/home/lab/image.bin.tlink-upload'])
})

it("doesn't delete the partial file of a newer upload to the same place", async () => {
    const { panel } = await dropped()
    panel.cancelTransfer(panel.transferRows[0])
    await pass(3000)
    // Its connection drops too, so it's still at it when the first one's clean-up gets its turn
    const next = connected = connection({ drops: true })
    const newer = new FakeUpload()
    panel.sftp = next.sftp
    const result = panel.uploadOne(newer)
    await pass(3000)
    const last = connected = connection()
    await pass(5000)
    await result
    expect(newer.done).toBe(1000)
    expect([...next.sftp.deleted, ...last.sftp.deleted]).toEqual([])
})
