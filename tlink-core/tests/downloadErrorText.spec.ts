import { downloadErrorText } from '../src/services/updater.service'

describe('downloadErrorText', () => {
    it('reads as the end of "Downloading version X failed: …"', () => {
        expect(downloadErrorText('The download stalled (no data for 60 s).')).toBe('the download stalled (no data for 60 s)')
        expect(downloadErrorText(new Error('Download failed: HTTP 503'))).toBe('download failed: HTTP 503')
        expect(downloadErrorText('HTTP 403')).toBe('HTTP 403')
        expect(downloadErrorText('net::ERR_INTERNET_DISCONNECTED')).toBe('net::ERR_INTERNET_DISCONNECTED')
    })

    it('makes one line and names a missing reason', () => {
        expect(downloadErrorText('first line\n  second line. ')).toBe('first line second line')
        expect(downloadErrorText('Stopped . . .')).toBe('stopped')
        expect(downloadErrorText('')).toBe('no reason given')
        expect(downloadErrorText(null)).toBe('no reason given')
        expect(downloadErrorText(undefined)).toBe('no reason given')
    })
})
