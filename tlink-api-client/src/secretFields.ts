import { isEncryptedSecret, mapSecretPaths, mapSecretPathsUnfiltered, openSecret, PlatformService, readableSecret, sealSecret, SecretCipher } from 'tlink-core'

/** The secret fields of a request's `auth`. */
const AUTH_SECRET_FIELDS = [
    'token',
    'password',
    'apiKeyValue',
    'oauth2.clientSecret',
    'oauth2.password',
    'oauth2.accessToken',
    'oauth2.refreshToken',
    'awsSigV4.secretAccessKey',
    'awsSigV4.sessionToken',
]

/** Headers whose value is a credential (compared ignoring case). */
const CREDENTIAL_HEADERS = ['authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'api-key', 'x-auth-token']

/** The secret values of the request options at `prefix` ('' for the options themselves). */
function requestSecretPaths (prefix: string): string[] {
    const at = (path: string) => prefix ? `${prefix}.${path}` : path
    return [
        ...AUTH_SECRET_FIELDS.map(field => at(`auth.${field}`)),
        at(`headers.*[key=${CREDENTIAL_HEADERS.join('|')}].value`),
        at('proxyPassword'),
    ]
}

/**
 * More of the options in a history entry: an address can have a key in it,
 * and a login's body has the password. Saved requests keep these readable,
 * they're meant to be used on another computer too.
 */
const HISTORY_OPTION_FIELDS = ['url', 'body', 'formData.*.value', 'graphql.variables']

/**
 * What the API client keeps encrypted in the config (`ConfigProvider.secretPaths`):
 * request credentials in API Client profiles, saved requests and history,
 * addresses, bodies and response previews in history (a login call's
 * request holds the password, its response the token),
 * environment variables marked secret, and cookies.
 */
export const API_CLIENT_SECRET_PATHS = [
    ...requestSecretPaths('profiles.*[type=api-client].options'),
    ...requestSecretPaths('apiClient.collections.*.requests.*.options'),
    ...requestSecretPaths('apiClient.history.*.options'),
    ...HISTORY_OPTION_FIELDS.map(field => `apiClient.history.*.options.${field}`),
    'apiClient.history.*.url',
    'apiClient.history.*.responseSnippet',
    'apiClient.environments.*.variables.*[secret].value',
    'apiClient.cookies.*.value',
]

/** The same in a tab's saved state (`getRecoveryToken`): its profile and its form. */
const RECOVERY_SECRET_PATHS = [...requestSecretPaths('profile.options'), ...requestSecretPaths('savedState')]

export function platformCipher (platform: PlatformService): SecretCipher {
    return {
        encrypt: plain => platform.encryptSecretData(plain),
        decrypt: data => platform.decryptSecretData(data),
    }
}

/**
 * Encrypts, in place, the credentials in a tab's saved state. Saved tab
 * state goes to places that aren't encrypted (localStorage for tab restore,
 * workspaces, split layouts). Returns the same object.
 */
export function sealRecoveryState<T> (state: T, cipher: SecretCipher): T {
    mapSecretPaths(state, RECOVERY_SECRET_PATHS, value => sealSecret(cipher, value))
    return state
}

/**
 * Decrypts, in place, what `sealRecoveryState` encrypted. A value encrypted
 * on another computer (a synced workspace) can't be, and is left empty for
 * the user to enter again. Returns the same object.
 */
export function openRecoveryState<T> (state: T, cipher: SecretCipher): T {
    mapSecretPathsUnfiltered(state, RECOVERY_SECRET_PATHS, value => readableSecret(openSecret(cipher, value)))
    return state
}

/**
 * A copy of request options for the form, with credentials that couldn't be
 * decrypted on this computer (saved on another one, then synced) left empty;
 * `unreadable` says whether there were any. The stored request keeps them
 * until it is saved over.
 */
export function readableRequestOptions<T> (options: T): { options: T, unreadable: boolean } {
    if (!options) {
        return { options, unreadable: false }
    }
    const copy: T = JSON.parse(JSON.stringify(options))
    let unreadable = false
    mapSecretPathsUnfiltered(copy, [...requestSecretPaths(''), ...HISTORY_OPTION_FIELDS], value => {
        if (isEncryptedSecret(value)) {
            unreadable = true
            return ''
        }
        return value
    })
    return { options: copy, unreadable }
}

export const UNREADABLE_CREDENTIALS_MESSAGE = 'Some of this request\'s saved credentials were encrypted on another computer and can\'t be read here. Enter them again.'

/** Shown instead of a history entry's address when it can't be read here. */
export const UNREADABLE_ADDRESS = '(sent on another computer)'
