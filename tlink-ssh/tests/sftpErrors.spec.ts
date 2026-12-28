import { noFileAccessMessage, sftpNoReplyMessage } from '../src/sftpErrors'

describe('sftpNoReplyMessage', () => {
    it('names the host and the wait', () => {
        const message = sftpNoReplyMessage('switch-1', 15000)
        expect(message).toContain('No answer from switch-1 to the SFTP request after 15 s')
        // A server without SFTP says so at once: this isn't one
        expect(message).not.toContain('sftp-server')
    })

    it('copes with a missing host', () => {
        expect(sftpNoReplyMessage('', 30000)).toContain('No answer from the server to the SFTP request after 30 s')
    })
})

describe('noFileAccessMessage', () => {
    it('names the host, the reason and how to turn SFTP on', () => {
        const message = noFileAccessMessage('switch-1', 'unknown command')
        expect(message).toContain('switch-1 doesn\'t offer SFTP')
        expect(message).toContain('(unknown command)')
        expect(message).toContain('set system services ssh sftp-server')
        expect(message).toContain('Subsystem')
    })
})
