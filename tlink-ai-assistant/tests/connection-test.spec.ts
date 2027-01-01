import { connectionTestHeaders } from '../src/utils/connection-test.utils';

const DIRECT = 'anthropic-dangerous-direct-browser-access';

describe('connectionTestHeaders', () => {
    test('Anthropic gets its key header and the one it needs from a window', () => {
        const headers = connectionTestHeaders('anthropic', 'k', 'https://api.anthropic.com');
        expect(headers['x-api-key']).toBe('k');
        expect(headers['anthropic-version']).toBeTruthy();
        expect(headers[DIRECT]).toBe('true');
        expect(headers.Authorization).toBeUndefined();
    });

    test('others that speak the same API don\'t get the window header', () => {
        const headers = connectionTestHeaders('minimax', 'k', 'https://api.example.com/anthropic');
        expect(headers['x-api-key']).toBe('k');
        expect(headers[DIRECT]).toBeUndefined();
    });

    test('everyone else gets the key as Bearer', () => {
        const headers = connectionTestHeaders('groq', 'k', 'https://api.groq.com/openai/v1');
        expect(headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer k' });
    });
});
