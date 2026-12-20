import { sftpNoReplyMessage } from '../src/sftpErrors'

describe('sftpNoReplyMessage', () => {
    it('names the host, the wait and how to turn SFTP on', () => {
        const message = sftpNoReplyMessage('switch-1', 15000)
        expect(message).toContain('No SFTP reply from switch-1 after 15 s')
        expect(message).toContain('set system services ssh sftp-server')
        expect(message).toContain('Subsystem')
        expect(message).not.toMatch(/retry/i)
    })

    it('copes with a missing host', () => {
        expect(sftpNoReplyMessage('', 30000)).toContain('No SFTP reply from the server after 30 s')
    })
})
