import { Injectable } from '@angular/core'
import { ProfileProvider, NewTabParameters, PartialProfile } from 'tlink-core'
import { APIClientOptions, APIClientProfile, AuthConfig } from './api/interfaces'
import { APIClientTabComponent } from './components/apiClientTab.component'

/**
 * Every field of a request's `auth`. See `REQUEST_OPTION_DEFAULTS`.
 */
const AUTH_DEFAULTS: Record<keyof AuthConfig, unknown> = {
    type: 'none',
    token: null,
    username: null,
    password: null,
    apiKeyName: null,
    apiKeyValue: null,
    apiKeyLocation: null,
    oauth2: null,
    awsSigV4: null,
}

/**
 * Every request option. A profile is opened through a config proxy that only
 * shows the keys listed in `configDefaults`, so a saved request opened from a
 * profile lost every option missing here: all of `auth` but its type, form
 * data, GraphQL, scripts, assertions, TLS, proxy, cookies. Optional ones
 * default to null, which reads the saved value without writing anything into
 * the profile. The Record types make a new option a compile error until it's
 * listed here.
 */
const REQUEST_OPTION_DEFAULTS: Record<keyof APIClientOptions, unknown> = {
    url: 'https://httpbin.org/get',
    method: 'GET',
    headers: [],
    body: '',
    bodyType: 'none',
    bodyColor: null,
    bodyBgColor: null,
    timeout: 30000,
    auth: AUTH_DEFAULTS,
    formData: null,
    binaryPath: null,
    graphql: null,
    extractors: null,
    preScript: null,
    postScript: null,
    assertions: null,
    saveResponseTo: null,
    tls: null,
    proxy: null,
    proxyPassword: null,
    sendCookies: null,
}

@Injectable({ providedIn: 'root' })
export class APIClientProfilesService extends ProfileProvider<APIClientProfile> {
    id = 'api-client'
    name = 'API Client'
    hasTerminal = false
    settingsComponent = undefined

    configDefaults = {
        options: REQUEST_OPTION_DEFAULTS,
    }

    async getBuiltinProfiles (): Promise<PartialProfile<APIClientProfile>[]> {
        return [{
            id: 'api-client:new',
            type: 'api-client',
            name: 'New API Request',
            icon: 'fas fa-globe',
            options: {
                url: 'https://httpbin.org/get',
                method: 'GET',
                headers: [],
                body: '',
                bodyType: 'none',
                timeout: 30000,
                auth: { type: 'none' },
            },
            isBuiltin: true,
            isTemplate: true,
        }]
    }

    async getNewTabParameters (profile: APIClientProfile): Promise<NewTabParameters<APIClientTabComponent>> {
        return {
            type: APIClientTabComponent,
            inputs: { profile },
        }
    }

    getDescription (profile: PartialProfile<APIClientProfile>): string {
        return profile.options?.url ?? 'API Client'
    }

    getSuggestedName (profile: PartialProfile<APIClientProfile>): string | null {
        return profile.options?.url ? `${profile.options.method ?? 'GET'} ${profile.options.url}` : 'API Request'
    }
}
