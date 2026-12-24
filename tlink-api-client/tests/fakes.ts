import * as http from 'http'
import { AddressInfo } from 'net'
import { Subject } from 'rxjs'
import { APIClientTabComponent } from '../src/components/apiClientTab.component'
import { APIClientOptions } from '../src/api/interfaces'
import { AssertionsService } from '../src/services/assertions.service'
import { CookiesService } from '../src/services/cookies.service'
import { EnvironmentService } from '../src/services/environment.service'
import { HistoryService } from '../src/services/history.service'
import { HttpClientService } from '../src/services/httpClient.service'
import { OAuth2Service } from '../src/services/oauth2.service'
import { ScriptService } from '../src/services/script.service'

/** The config as the services use it: `store` is what's in the file, live. */
export class FakeConfig {
    changed$ = new Subject<void>()
    saves = 0
    store: any

    constructor (apiClient: any = {}) {
        this.store = { apiClient: { collections: [], environments: [], cookies: [], history: [], ...clone(apiClient) } }
    }

    save (): void {
        this.saves++
        this.changed$.next()
    }

    /** Another window saved the config: this one loads it again, as new objects. */
    changeElsewhere (change: (apiClient: any) => void): void {
        this.store = clone(this.store)
        change(this.store.apiClient)
        this.changed$.next()
    }
}

export function clone<T> (value: T): T {
    return JSON.parse(JSON.stringify(value))
}

export function request (options: Partial<APIClientOptions> = {}): APIClientOptions {
    return {
        url: 'https://api.test/items',
        method: 'GET',
        headers: [],
        body: '',
        bodyType: 'none',
        timeout: 30000,
        auth: { type: 'none' },
        ...options,
    }
}

/** A window of the app: its services, and tabs that share them. */
export class FakeWindow {
    notes: string[] = []
    questions: any[] = []
    /** What the user answers to the next questions; the first button when empty. */
    answers: number[] = []
    prompted: any = null
    /** What the user types in a prompt; null closes it. */
    promptAnswer: string | null = null

    env = new EnvironmentService(this.config as any)
    cookies = new CookiesService(this.config as any)
    history = new HistoryService(this.config as any)
    oauth2 = new OAuth2Service()
    http = new HttpClientService(this.env, this.oauth2, this.cookies)

    platform = {
        showMessageBox: async (question: any) => {
            this.questions.push(question)
            return { response: this.answers.shift() ?? 0 }
        },
        encryptSecretData: (plain: string) => Buffer.from(plain).toString('base64'),
        decryptSecretData: (data: string) => Buffer.from(data, 'base64').toString(),
    }

    constructor (public config = new FakeConfig()) {
        const stored: Record<string, string> = {}
        ;(global as any).window = {
            localStorage: {
                getItem: (key: string) => stored[key] ?? null,
                setItem: (key: string, value: string) => { stored[key] = value },
            },
        }
    }

    openTab (inputs: { options?: any, savedState?: any } = {}): APIClientTabComponent {
        const note = (text: string) => this.notes.push(text)
        const services: Record<string, any> = {
            AssertionsService: new AssertionsService(),
            ConfigService: this.config,
            CookiesService: this.cookies,
            EnvironmentService: this.env,
            HistoryService: this.history,
            HotkeysService: { hotkey$: new Subject() },
            HttpClientService: this.http,
            NgbModal: { open: (component: any) => this.openModal(component) },
            NotificationsService: { info: note, error: note, notice: note },
            OAuth2Service: this.oauth2,
            PlatformService: this.platform,
            ScriptService: new ScriptService(this.env, { confirm: async () => true } as any),
            WebSocketService: { frames$: new Subject(), status$: new Subject(), close: () => null },
        }
        const injector = {
            get: (token: any) => services[token.name] ?? (services[token.name] = new token(this.platform)),
        }
        const tab: any = new (APIClientTabComponent as any)(injector)
        tab.profile = { name: 'API', type: 'api-client', options: inputs.options ?? request() }
        if (inputs.savedState) {
            tab.savedState = inputs.savedState
        }
        tab.ngOnInit()
        return tab
    }

    private openModal (component: any): any {
        this.prompted = component
        return {
            componentInstance: {},
            result: this.promptAnswer === null ? Promise.reject(new Error('closed')) : Promise.resolve({ value: this.promptAnswer }),
        }
    }
}

export interface Received {
    method: string
    url: string
    headers: http.IncomingHttpHeaders
    body: Buffer
}

export interface TestServer {
    url: string
    received: Received[]
    close: () => Promise<void>
}

/** A server on 127.0.0.1 that keeps the requests it gets. */
export async function startServer (answer: (req: Received, res: http.ServerResponse) => void): Promise<TestServer> {
    const received: Received[] = []
    const server = http.createServer((req, res) => {
        const chunks: Buffer[] = []
        req.on('data', c => chunks.push(c))
        req.on('end', () => {
            const one = { method: req.method!, url: req.url!, headers: req.headers, body: Buffer.concat(chunks) }
            received.push(one)
            answer(one, res)
        })
    })
    await listen(server)
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
        received,
        close: () => stop(server),
    }
}

const openSockets = new Map<any, Set<any>>()

/** Listens on a free port of 127.0.0.1; `stop` also ends connections still open. */
export async function listen (server: any): Promise<number> {
    const sockets = new Set<any>()
    openSockets.set(server, sockets)
    server.on('connection', (socket: any) => {
        sockets.add(socket)
        socket.on('close', () => sockets.delete(socket))
    })
    await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', () => resolve()) })
    return (server.address() as AddressInfo).port
}

export async function stop (server: any): Promise<void> {
    openSockets.get(server)?.forEach(socket => socket.destroy())
    await new Promise<void>(resolve => { server.close(() => resolve()) })
}
