// The types that tested files of other plugins use, without the plugins themselves.
declare module 'tlink-terminal' {
    export interface BaseTerminalTabComponent<P> { profile: P, session: any }
}
declare module 'tlink-core' {
    export class PlatformService { showMessageBox: (options: any) => Promise<{ response: number }>; openExternal: (url: string) => void }
    export class TranslateService { instant: (text: string) => string }
}
