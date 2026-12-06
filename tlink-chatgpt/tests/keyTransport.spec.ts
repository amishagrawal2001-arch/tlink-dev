import { assertSecureKeyTransport, INSECURE_KEY_TRANSPORT_MESSAGE, isLoopbackHost, requestSendsKeyInsecurely, sendsKeyInsecurely } from '../src/utils/keyTransport'

describe('sendsKeyInsecurely — an API key never goes over plain http to another machine', () => {
    it.each([
        'http://10.0.0.5:11434/v1',
        'http://llm.example.com/v1',
        'HTTP://llm.example.com/v1',
        'http://127.0.0.1.evil.example/v1',
        'http://localhost.evil.example/v1',
    ])('refuses %s with a key', (url) => {
        expect(sendsKeyInsecurely(url, 'sk-test')).toBe(true)
        expect(() => assertSecureKeyTransport(url, 'sk-test')).toThrow(INSECURE_KEY_TRANSPORT_MESSAGE)
    })

    it.each([
        ['https with a key', 'https://api.openai.com/v1', 'sk-test'],
        ['localhost', 'http://localhost:11434/v1', 'sk-test'],
        ['127.0.0.1', 'http://127.0.0.1:8080', 'sk-test'],
        ['::1', 'http://[::1]:8080/v1', 'sk-test'],
        ['keyless LAN Ollama', 'http://192.168.1.20:11434/v1', ''],
        ['a whitespace-only key', 'http://192.168.1.20:11434/v1', '   '],
    ])('allows %s', (_label, url, key) => {
        expect(sendsKeyInsecurely(url, key)).toBe(false)
        expect(() => assertSecureKeyTransport(url, key)).not.toThrow()
    })

    it('knows loopback names', () => {
        expect(isLoopbackHost('LOCALHOST')).toBe(true)
        expect(isLoopbackHost('app.localhost')).toBe(true)
        expect(isLoopbackHost('127.0.0.53')).toBe(true)
        expect(isLoopbackHost('[::1]')).toBe(true)
        expect(isLoopbackHost('10.0.0.1')).toBe(false)
        expect(isLoopbackHost('127.example.com')).toBe(false)
    })
})

describe('requestSendsKeyInsecurely — built requests', () => {
    it.each([
        ['Bearer header', { Authorization: 'Bearer sk-test' }],
        ['Anthropic header', { 'x-api-key': 'sk-ant-test' }],
        ['Gemini header', { 'x-goog-api-key': 'AIza-test' }],
        ['Azure header', { 'api-key': 'abc' }],
    ])('refuses a %s over http', (_label, headers) => {
        expect(requestSendsKeyInsecurely('http://10.0.0.5/v1/chat/completions', headers)).toBe(true)
        expect(requestSendsKeyInsecurely('https://10.0.0.5/v1/chat/completions', headers)).toBe(false)
    })

    it('refuses Gemini\'s ?key= over http', () => {
        expect(requestSendsKeyInsecurely('http://gemini.example/v1beta/models/x:generateContent?key=AIza-test', { 'Content-Type': 'application/json' })).toBe(true)
    })

    it('allows a keyless request anywhere', () => {
        expect(requestSendsKeyInsecurely('http://192.168.1.20:11434/v1/chat/completions', { 'Content-Type': 'application/json' })).toBe(false)
        expect(requestSendsKeyInsecurely('http://192.168.1.20:11434/v1/chat/completions')).toBe(false)
    })
})
