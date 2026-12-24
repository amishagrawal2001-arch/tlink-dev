import { APIClientOptions, AuthConfig, AwsSigV4Config, OAuth2Config } from './api/interfaces'
import { joinProxy } from './services/proxy'

/**
 * Everything the form shows and sends for one request. `saveResponseTo` has
 * no field in it; the proxy's password is part of its `proxy` field.
 */
export interface RequestForm extends Required<Omit<APIClientOptions, 'auth' | 'saveResponseTo' | 'proxyPassword'>> {
    auth: Required<AuthConfig>
}

/**
 * The form for a request: its values, and the default for every field it
 * doesn't have. Opening a request sets all of them, so nothing of the one
 * that was open before (its scripts, client certificate, "Ignore TLS
 * errors") goes along with it. A new option is a compile error until it's
 * listed here. Shares nothing with `options`.
 */
export function requestForm (options: Partial<APIClientOptions> | null | undefined): RequestForm {
    // Options that aren't set are null when they come from a profile.
    const o: Partial<APIClientOptions> = JSON.parse(JSON.stringify(options ?? {}))
    const auth: Partial<AuthConfig> = o.auth ?? {}
    const oauth2: OAuth2Config = { grantType: 'authorization_code', tokenUrl: '', clientId: '', usePkce: true }
    const awsSigV4: AwsSigV4Config = { accessKeyId: '', secretAccessKey: '', service: 'execute-api', region: 'us-east-1' }
    return {
        url: o.url ?? '',
        /* eslint-disable @typescript-eslint/prefer-nullish-coalescing -- empty-string saved values should fall back to defaults */
        method: o.method || 'GET',
        bodyType: o.bodyType || 'none',
        /* eslint-enable @typescript-eslint/prefer-nullish-coalescing */
        headers: o.headers?.length ? o.headers : [{ key: '', value: '', enabled: true }],
        body: o.body ?? '',
        bodyColor: o.bodyColor ?? '',
        bodyBgColor: o.bodyBgColor ?? '',
        formData: o.formData ?? [],
        binaryPath: o.binaryPath ?? '',
        graphql: { query: '', variables: '{\n}\n', operationName: '', ...o.graphql ?? {} },
        extractors: o.extractors ?? [],
        assertions: o.assertions ?? [],
        preScript: o.preScript ?? '',
        postScript: o.postScript ?? '',
        auth: {
            type: auth.type ?? 'none',
            token: auth.token ?? '',
            username: auth.username ?? '',
            password: auth.password ?? '',
            apiKeyName: auth.apiKeyName ?? '',
            apiKeyValue: auth.apiKeyValue ?? '',
            apiKeyLocation: auth.apiKeyLocation ?? 'header',
            oauth2: auth.oauth2 ?? oauth2,
            awsSigV4: auth.awsSigV4 ?? awsSigV4,
        },
        timeout: o.timeout ?? 30000,
        tls: { rejectUnauthorized: undefined, clientCertPath: '', clientKeyPath: '', caPath: '', ...o.tls ?? {} },
        proxy: joinProxy(o),
        sendCookies: o.sendCookies !== false,
    }
}
