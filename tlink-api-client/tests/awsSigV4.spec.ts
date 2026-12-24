import { canonicalPath, signRequest } from '../src/services/awsSigV4'
import { FakeWindow, request, startServer } from './fakes'

/** The made-up account of AWS's own examples, in parts: it looks like a real key to secret scanners. */
const EXAMPLE = {
    accessKeyId: ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join(''),
    secretAccessKey: ['wJalrXUtnFEMI', 'K7MDENG', 'bPxRfiCYEXAMPLEKEY'].join('/'),
    region: 'us-east-1',
    service: 's3',
}

describe('AWS signing', () => {
    afterEach(() => jest.useRealTimers())

    it('gives the signature of the example in the S3 documentation', async () => {
        jest.useFakeTimers({ now: new Date('2013-05-24T00:00:00Z') })
        const { headers } = await signRequest({
            method: 'GET',
            url: 'https://examplebucket.s3.amazonaws.com/?lifecycle',
            // Changed or left out on the way, so signing them would make AWS refuse the request.
            headers: { Cookie: 'a=1', 'Accept-Encoding': 'gzip', 'X-Other': 'x' },
            cfg: EXAMPLE as any,
        })
        expect(headers.Authorization).toContain('SignedHeaders=host;x-amz-content-sha256;x-amz-date, ')
        expect(headers.Authorization).toMatch(/Signature=fea454ca298b7da1c68078a5d1bdbfbbe0d65c699e0f91ac7a200a0136783543$/)
    })

    it('signs the path once for S3, twice for the others', () => {
        const path = (address: string) => new URL(address, 'https://x.test').pathname
        expect(canonicalPath(path('/my file (1)+$.txt'), 's3')).toBe('/my%20file%20%281%29%2B%24.txt')
        expect(canonicalPath(path('/my%20file.txt'), 's3')).toBe('/my%20file.txt')
        expect(canonicalPath(path('/100%/a'), 's3')).toBe('/100%25/a')
        expect(canonicalPath(path('/my file.txt'), 'execute-api')).toBe('/my%2520file.txt')
        expect(canonicalPath(path('/plain/a_b-c.d~e'), 'execute-api')).toBe('/plain/a_b-c.d~e')
    })

    it('signs the content type and the x-amz headers', async () => {
        const server = await startServer((_req, res) => res.end())
        await new FakeWindow().http.execute(request({
            url: `${server.url}/a b`, method: 'POST', bodyType: 'text', body: 'hi',
            headers: [{ key: 'X-Amz-Target', value: 'T.Do', enabled: true }],
            auth: { type: 'awsSigV4', awsSigV4: EXAMPLE } as any,
        }))
        expect(server.received[0].headers.authorization).toContain('SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date;x-amz-target,')
        await server.close()
    })
})
