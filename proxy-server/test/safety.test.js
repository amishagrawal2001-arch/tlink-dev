import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'proxy-test-'));
process.env.USERS_FILE = path.join(folder, 'users.json');
process.env.PROXY_ENV_FILE = path.join(folder, '.env');
process.env.USER_RATE_LIMIT_MAX = '2';
process.env.USAGE_WEBHOOK_HOSTS = 'hooks.example.com, 127.0.0.1:9';

const { checkRateLimit } = await import('../src/users/rate-limit.js');
const { recordRequest, getTelemetry } = await import('../src/providers/telemetry.js');
const { allowedWebhookUrl, isAllowedWebhookUrl } = await import('../src/users/webhook.js');
const { isAllowedOrigin } = await import('../src/cors-origins.js');
const { updateProviderAdminConfig } = await import('../src/providers/config.js');

test.after(() => fs.rmSync(folder, { recursive: true }));

test('a user named __proto__ changes no other object', () => {
    checkRateLimit({ userId: '__proto__', provider: 'polluted' });
    recordRequest('__proto__', false, '__proto__');
    assert.equal({}.polluted, undefined);
    assert.equal({}.requests, undefined);
    assert.deepEqual(Object.keys(getTelemetry().perUser), ['__proto__']);
});

test('the limit counts per user and provider', () => {
    const ask = (userId, provider) => checkRateLimit({ userId, provider }).ok;
    assert.deepEqual([ask('a', 'groq'), ask('a', 'groq'), ask('a', 'groq'), ask('a', 'openai'), ask('b', 'groq')], [true, true, false, true, true]);
});

test('requests are counted per provider and user', () => {
    recordRequest('groq', true, 'a');
    recordRequest('groq', false, 'b');
    const { perProvider, perUser } = JSON.parse(JSON.stringify(getTelemetry()));
    assert.equal(perProvider.groq.requests, 2);
    assert.equal(perProvider.groq.errors, 1);
    assert.equal(perUser.a.requests, 1);
    assert.equal(perUser.b.errors, 1);
});

test('a webhook goes to listed hosts only', () => {
    for (const url of ['https://hooks.example.com/usage', 'http://127.0.0.1:9/x', 'https://HOOKS.example.com:8443/']) {
        assert.equal(isAllowedWebhookUrl(url), true, url);
    }
    for (const url of ['http://127.0.0.1/x', 'http://169.254.169.254/latest', 'https://hooks.example.com.evil.example/', 'https://hooks.example.com@evil.example/', 'file:///etc/passwd', 'hooks.example.com', '', null]) {
        assert.equal(isAllowedWebhookUrl(url), false, String(url));
    }
    assert.equal(allowedWebhookUrl('https://HOOKS.example.com:8443/a b/c?d=1&e=%2F'), 'https://hooks.example.com:8443/a%20b/c?d=1&e=%2F');
    assert.equal(allowedWebhookUrl('http://name:secret@hooks.example.com/usage'), 'http://name:secret@hooks.example.com/usage');
    assert.equal(allowedWebhookUrl('http://hooks.example.com//evil.example/x'), 'http://hooks.example.com//evil.example/x');
});

test('allowed origins: "*" for a part of the name or port, the rest as written', () => {
    const allowed = ['http://localhost:*', 'https://*.example.com', 'https://app.example.net'];
    for (const origin of ['http://localhost:4200', 'https://a.example.com', 'https://app.example.net', undefined]) {
        assert.equal(isAllowedOrigin(origin, allowed), true, String(origin));
    }
    for (const origin of ['https://a.example.com.evil.example', 'https://evil.example/https://a.example.com', 'https://aXexample.com', 'https://appXexample.net', 'http://localhost']) {
        assert.equal(isAllowedOrigin(origin, allowed), false, origin);
    }
    assert.equal(isAllowedOrigin('https://anything.example', ['*']), true);
});

test('provider settings are read from a pasted line and saved once', () => {
    fs.writeFileSync(process.env.PROXY_ENV_FILE, 'PORT=1\nGROQ_DEFAULT_MODEL=old');
    updateProviderAdminConfig({ groqDefaultModel: 'export GROQ_DEFAULT_MODEL = "new model"', openaiDefaultModel: 'gpt-x' });
    assert.equal(fs.readFileSync(process.env.PROXY_ENV_FILE, 'utf8'), 'PORT=1\nGROQ_DEFAULT_MODEL="new model"\nOPENAI_DEFAULT_MODEL=gpt-x\n');
    const started = Date.now();
    updateProviderAdminConfig({ groqDefaultModel: `A=${' '.repeat(100000)}\u2028` });
    assert.ok(Date.now() - started < 1000);
});
