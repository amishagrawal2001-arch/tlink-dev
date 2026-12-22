import { inspect } from 'util'
import { Injectable } from '@angular/core'
import { ConsoleLogger, Logger } from 'tlink-core'
import { ElectronService } from '../services/electron.service'

/** Where a logger's lines go besides the developer console. */
type LogSink = (level: string, source: string, args: any[]) => void

/** One line of text for the log file: errors with their stack, objects as `util.inspect` shows them. */
export function logText (args: any[]): string {
    return args.map(arg => {
        if (typeof arg === 'string') {
            return arg
        }
        if (arg instanceof Error) {
            return arg.stack ?? `${arg.name}: ${arg.message}`
        }
        return inspect(arg, { depth: 3, breakLength: Infinity, maxArrayLength: 20, maxStringLength: 2000 })
    }).join(' ')
}

/**
 * A window's lines go to the main process, which writes the app's log file
 * (Settings → Show log file). Debug lines stay in the developer console.
 */
function makeLogFileSink (electron: ElectronService): LogSink {
    return (level, source, args) => {
        if (level !== 'info' && level !== 'warn' && level !== 'error') {
            return
        }
        try {
            electron.ipcRenderer.send('app:log', level, source, logText(args))
        } catch {
            // The log never stops the app
        }
    }
}

export class WinstonAndConsoleLogger extends ConsoleLogger {
    constructor (private sink: LogSink|null, name: string) {
        super(name)
    }

    protected doLog (level: string, ...args: any[]): void {
        super.doLog(level, ...args)
        this.sink?.(level, this.name, args)
    }
}

@Injectable({ providedIn: 'root' })
export class ElectronLogService {
    private sink: LogSink|null

    /** @hidden */
    constructor (electron: ElectronService) {
        // Outside a window (tests) there's no main process to send to
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- missing outside Electron
        this.sink = electron.ipcRenderer ? makeLogFileSink(electron) : null
    }

    create (name: string): Logger {
        return new WinstonAndConsoleLogger(this.sink, name)
    }
}
