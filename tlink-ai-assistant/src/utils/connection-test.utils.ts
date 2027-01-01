/** True for Anthropic and for the servers of others that speak its API (MiniMax, GLM). */
export function speaksAnthropic (providerName: string, baseURL: string): boolean {
    return providerName === 'anthropic' || baseURL.includes('/anthropic');
}

/** Headers of the "Test connection" request in the AI settings. */
export function connectionTestHeaders (providerName: string, apiKey: string, baseURL: string): Record<string, string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (!speaksAnthropic(providerName, baseURL)) {
        headers.Authorization = `Bearer ${apiKey}`;
        return headers;
    }
    headers['x-api-key'] = apiKey;
    headers['anthropic-version'] = '2023-06-01';
    if (providerName === 'anthropic') {
        // Without it Anthropic refuses every request from a window, whatever
        // the key. Only there: a server that doesn't know it may refuse it.
        headers['anthropic-dangerous-direct-browser-access'] = 'true';
    }
    return headers;
}
