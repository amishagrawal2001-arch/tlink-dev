import { Inject, Injectable } from '@angular/core'
import { ConfigService, HostAppService, Platform } from 'tlink-core'
import { TerminalDecorator, BaseTerminalTabComponent, XTermFrontend } from 'tlink-terminal'
import type { ILink } from '@xterm/xterm'
import { LinkHandler } from './api'
import { BaseFileHandler } from './handlers'
import { LinkOpenerService } from './linkOpener'
import { findLinks, FoundLink, printedLineAt } from './terminalLinks'

type LinkKey = 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'

interface LinkDetails extends FoundLink<LinkHandler> {
    tab: BaseTerminalTabComponent<any>
    /** What `text` stands for: the whole path of a file. */
    target: string
}

@Injectable()
export class LinkHighlighterDecorator extends TerminalDecorator {
    // eslint-disable-next-line @typescript-eslint/max-params -- Angular DI constructor
    constructor (
        private config: ConfigService,
        private hostApp: HostAppService,
        private linkOpener: LinkOpenerService,
        @Inject(LinkHandler) private handlers: LinkHandler[],
    ) {
        super()
    }

    attach (tab: BaseTerminalTabComponent<any>): void {
        if (!(tab.frontend instanceof XTermFrontend)) {
            // not xterm
            return
        }

        // OSC 8 hyperlinks: the target is hidden behind arbitrary text chosen by the remote side
        tab.frontend.xterm.options.linkHandler = {
            activate: (event, uri) => {
                if (!this.willHandleEvent(event)) {
                    return
                }
                this.linkOpener.open(uri)
            },
        }

        const handlers = this.handlers.filter(handler => handler.appliesTo(tab))
        const { xterm } = tab.frontend
        const provideLinks = async (y: number, wanted: (handler: LinkHandler) => boolean): Promise<ILink[]> => {
            const found = findLinks(printedLineAt(xterm.buffer.active, y - 1), handlers).filter(x => wanted(x.handler))
            const links = await Promise.all(found.map(async ({ handler, text, range }) => {
                const target = await handler.convert(text, tab)
                return await handler.verify(target, tab) ? this.makeLink({ handler, tab, text, range, target }) : null
            }))
            return links.filter((link): link is ILink => !!link)
        }
        // Files last and on their own: a slow disk doesn't hold up the web links
        for (const files of [false, true]) {
            xterm.registerLinkProvider({
                provideLinks: (y, callback) => {
                    provideLinks(y, handler => handler instanceof BaseFileHandler === files).then(callback, error => {
                        console.error('Could not look for links:', error)
                        callback(undefined)
                    })
                },
            })
        }
    }

    private makeLink ({ handler, tab, text, range, target }: LinkDetails): ILink {
        const key = this.keyFor(handler)
        if (!key) {
            return { text, range, activate: () => handler.handle(target, tab) }
        }
        const link: ILink = {
            text,
            range,
            decorations: { underline: false, pointerCursor: false },
            activate: event => {
                if (event[key]) {
                    handler.handle(target, tab)
                }
            },
        }
        // Looks like a link only while the key is held
        const update = (event: Event) => {
            const held = !!(event as Partial<KeyboardEvent>)[key]
            Object.assign(link.decorations!, { underline: held, pointerCursor: held })
        }
        const events = ['keydown', 'keyup', 'blur']
        link.hover = event => {
            events.forEach(name => window.addEventListener(name, update, true))
            // xterm reacts to changes of the decorations only after this
            queueMicrotask(() => update(event))
        }
        link.leave = () => events.forEach(name => window.removeEventListener(name, update, true))
        return link
    }

    private keyFor (handler: LinkHandler): LinkKey | null {
        const { modifier } = this.config.store.clickableLinks
        return modifier ?? (handler.needsKey ? this.hostApp.platform === Platform.macOS ? 'metaKey' : 'ctrlKey' : null)
    }

    private willHandleEvent (event: MouseEvent) {
        const { modifier } = this.config.store.clickableLinks
        return !modifier || event[modifier]
    }
}
