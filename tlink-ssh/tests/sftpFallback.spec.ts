// SSHSession.openSFTP: a server that refuses SFTP gets the shell in its place;
// one that doesn't answer, or that has no shell either, gets a message.
import { NEVER, Subject } from 'rxjs'

jest.mock('tlink-core', () => ({ ...require('../../tlink-terminal/tests/stubs/tlinkCore'), Platform: {} }), { virtual: true })
jest.mock('@angular/core', () => require('../../tlink-terminal/tests/stubs/angularCore'), { virtual: true })
jest.mock('@ng-bootstrap/ng-bootstrap', () => ({}), { virtual: true })
jest.mock('mz/fs', () => ({}), { virtual: true })
jest.mock('ansi-colors', () => ({}), { virtual: true })
jest.mock('strip-ansi', () => ({}), { virtual: true })
jest.mock('shell-quote', () => ({}), { virtual: true })
jest.mock('russh', () => ({ AuthenticatedSSHClient: class { } }), { virtual: true })
jest.mock('../src/session/sftp', () => ({ SFTPSession: class { constructor (public files: unknown) { } } }))
jest.mock('../src/session/shellFiles', () => ({ ShellFiles: { open: jest.fn() } }))
jest.mock('../src/session/forwards', () => ({}))
jest.mock('../src/session/x11', () => ({}))
jest.mock('../src/services/passwordStorage.service', () => ({ PasswordStorageService: class { } }))
jest.mock('../src/services/sshKnownHosts.service', () => ({ SSHKnownHostsService: class { } }))
jest.mock('../src/components/hostKeyPromptModal.component', () => ({}))
jest.mock('../src/api', () => ({ PortForwardType: {}, SSHAlgorithmType: {} }))
jest.mock('../src/algorithms', () => ({}))

/* eslint-disable import/first */
import * as russh from 'russh'
import { ShellFiles } from '../src/session/shellFiles'
import { SSHSession } from '../src/session/ssh'

const openShell = ShellFiles.open as unknown as jest.Mock

function session (activateSFTP: () => Promise<unknown>) {
    const it = Object.create(SSHSession.prototype)
    const client = Object.create((russh as any).AuthenticatedSSHClient.prototype)
    Object.assign(client, { openSessionChannel: async () => ({}), activateSFTP: jest.fn(activateSFTP) })
    return Object.assign(it, {
        ssh: client,
        sftpOpening: null,
        profile: { options: { host: 'switch-1', readyTimeout: 50 } },
        logger: { info: jest.fn(), warn: jest.fn() },
        willDestroy: new Subject<void>(),
    })
}

describe('openSFTP', () => {
    beforeEach(() => openShell.mockReset())

    it('uses SFTP when the server has it', async () => {
        const sftp = { closed$: NEVER }
        const it = session(async () => sftp)
        expect((await it.openSFTP()).files).toBe(sftp)
        expect(openShell).not.toHaveBeenCalled()
    })

    it('uses the shell when the server refuses SFTP, and doesn\'t ask again', async () => {
        const files = { closed$: NEVER }
        openShell.mockResolvedValue(files)
        const it = session(async () => { throw new Error('SubsystemRefused') })
        expect((await it.openSFTP()).files).toBe(files)
        expect((await it.openSFTP()).files).toBe(files)
        expect(it.ssh.activateSFTP).toHaveBeenCalledTimes(1)
        expect(openShell).toHaveBeenCalledTimes(1)
    })

    it('says how to turn SFTP on when there\'s no shell either', async () => {
        openShell.mockRejectedValue(new Error('error: unknown command: sh'))
        const it = session(async () => { throw new Error('SubsystemRefused') })
        await expect(it.openSFTP()).rejects.toThrow(/switch-1 doesn't offer SFTP.*\(error: unknown command: sh\).*sftp-server/)
        // The next try starts over: SFTP may have been turned on
        await expect(it.openSFTP()).rejects.toThrow()
        expect(it.ssh.activateSFTP).toHaveBeenCalledTimes(2)
    })

    it('doesn\'t try the shell on a server that doesn\'t answer at all', async () => {
        const it = session(() => new Promise(() => null))
        await expect(it.openSFTP()).rejects.toThrow('No answer from switch-1')
        expect(openShell).not.toHaveBeenCalled()
    })
})
