import { nodeFetch } from '../../src/services/nodeFetch'

const running = new Map<string, AbortController>()

/** The app's main process (app/lib/apiRequests.ts), with Node's http for Electron's network code. */
export const ipcRenderer = {
    sent: [] as any[],
    invoke: async (channel: string, id: string, request: any): Promise<any> => {
        if (channel !== 'api-client:send') {throw new Error(channel)}
        ipcRenderer.sent.push(request)
        const controller = new AbortController()
        running.set(id, controller)
        try {
            return await nodeFetch(request.url, { ...request, signal: controller.signal })
        } catch (e: any) {
            return { error: e.message }
        }
    },
    send: (_channel: string, id: string): void => running.get(id)?.abort(),
}
