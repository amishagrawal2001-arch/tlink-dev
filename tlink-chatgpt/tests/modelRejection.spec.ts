import { classifyModelRejection } from '../src/providers/modelRejection'

const json = (value: unknown): string => JSON.stringify(value)

describe('classifyModelRejection — real model errors are still recognised', () => {
    it.each([
        ['OpenAI model_not_found', 404, 'gpt-x', { error: { message: 'The model `gpt-x` does not exist or you do not have access to it.', type: 'invalid_request_error', code: 'model_not_found' } }, 'is not available on this account'],
        ['Groq decommissioned', 400, 'llama3-70b-8192', { error: { message: 'The model `llama3-70b-8192` has been decommissioned and is no longer supported.', type: 'invalid_request_error', code: 'model_decommissioned' } }, 'has been decommissioned'],
        ['Groq terms required', 400, 'qwen-qwq', { error: { message: 'The model `qwen-qwq` requires terms acceptance.', code: 'model_terms_required' } }, 'requires terms acceptance (open the provider console to accept)'],
        ['Groq whisper on chat', 400, 'whisper-large-v3', { error: { message: 'The model `whisper-large-v3` does not support chat completions' } }, 'does not support chat completions'],
        ['Anthropic not_found_error', 404, 'claude-x', { type: 'error', error: { type: 'not_found_error', message: 'model: claude-x' } }, 'is not available on this account'],
        ['Gemini model 404', 404, 'gemini-9', { error: { code: 404, message: 'models/gemini-9 is not found for API version v1beta, or is not supported for generateContent.', status: 'NOT_FOUND' } }, 'is not available on this account'],
        ['403 no access to the model', 403, 'gpt-4.1', { error: { message: 'Project does not have access to model gpt-4.1' } }, 'is not available on this account'],
    ])('%s', (_label, status, model, body, reason) => {
        expect(classifyModelRejection(json(body), status, model)).toBe(reason)
    })
})

describe('classifyModelRejection — wrong URL or other errors never blacklist the model', () => {
    it.each([
        ['nginx 404 page', 404, '<html><head><title>404 Not Found</title></head><body><center><h1>404 Not Found</h1></center><hr><center>nginx</center></body></html>'],
        ['plain-text 404', 404, '404 page not found'],
        ['FastAPI 404 (missing /v1)', 404, json({ detail: 'Not Found' })],
        ['gateway JSON 404 not about a model', 404, json({ error: { message: 'Not Found', type: 'invalid_request_error' } })],
        ['Google HTML 404', 404, '<!DOCTYPE html><html lang=en><title>Error 404 (Not Found)!!1</title>'],
        ['bad API key', 401, json({ error: { message: 'Invalid API Key', code: 'invalid_api_key' } })],
        ['forbidden without a model reason', 403, json({ error: { message: 'Forbidden' } })],
        ['rate limit', 429, json({ error: { message: 'Rate limit reached for model `llama-3.3-70b`', code: 'rate_limit_exceeded' } })],
        ['server error', 500, json({ error: { message: 'model unavailable' } })],
        ['bad request about something else', 400, json({ error: { message: '\'messages\' must contain the word \'json\'' } })],
        ['empty body', 404, ''],
    ])('%s', (_label, status, body) => {
        expect(classifyModelRejection(body, status, 'llama-3.3-70b')).toBeNull()
    })
})
