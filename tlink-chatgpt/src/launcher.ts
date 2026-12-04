import { Injectable } from '@angular/core'
import { AppService, HotkeyDescription, HotkeyProvider, SplitTabComponent } from 'tlink-core'
import { BaseTerminalTabComponent } from 'tlink-terminal'

import { ChatTabComponent } from './components/chatTab.component'
import { TerminalAskKind } from './utils/terminalAsk'

/**
 * AI Chat's hotkeys. The ids are the ones the AI Assistant plugin used when
 * it had its own chat, so bindings people changed keep working.
 */
export const CHAT_HOTKEYS: Record<string, 'open' | TerminalAskKind> = {
    'ai-assistant-toggle': 'open',
    'ai-command-generation': 'generate',
    'ai-explain-command': 'explain',
}

/** @hidden */
@Injectable()
export class ChatGPTHotkeyProvider extends HotkeyProvider {
    async provide (): Promise<HotkeyDescription[]> {
        return [
            { id: 'ai-assistant-toggle', name: 'Open AI Chat' },
            { id: 'ai-command-generation', name: 'AI Chat: suggest a command for the current terminal' },
            { id: 'ai-explain-command', name: 'AI Chat: explain the selected or last command' },
        ]
    }
}

/** Opens the AI Chat tab (one, reused) and hands it the hotkey requests. */
@Injectable({ providedIn: 'root' })
export class ChatLauncherService {
    constructor (private app: AppService) { }

    /** Focuses the AI Chat tab, opening one when there's none. */
    open (): ChatTabComponent {
        const existing = this.findChatTab()
        if (existing) {
            const parent = this.app.getParentTab(existing)
            if (parent) {
                parent.focus(existing)
                this.app.selectTab(parent)
            } else {
                this.app.selectTab(existing)
            }
            return existing
        }
        return this.app.openNewTabRaw({ type: ChatTabComponent })
    }

    /** Generate / Explain, about the terminal that had focus when the hotkey was pressed. */
    async askAboutTerminal (kind: TerminalAskKind): Promise<void> {
        const source = this.focusedTerminal()
        const chat = this.open()
        // A tab opened just now sets itself up when Angular first renders it.
        await Promise.race([chat.ready, new Promise(resolve => setTimeout(resolve, 5000))])
        chat.askAboutTerminal(kind, source)
    }

    async handleHotkey (hotkey: string): Promise<void> {
        const action = CHAT_HOTKEYS[hotkey] as 'open' | TerminalAskKind | undefined
        if (action === 'open') {
            this.open()
        } else if (action) {
            await this.askAboutTerminal(action)
        }
    }

    private focusedTerminal (): BaseTerminalTabComponent<any> | undefined {
        const tab = this.app.activeTab
        const focused = tab instanceof SplitTabComponent ? tab.getFocusedTab() : tab
        return focused instanceof BaseTerminalTabComponent ? focused : undefined
    }

    private findChatTab (): ChatTabComponent | null {
        for (const tab of this.app.tabs) {
            if (tab instanceof ChatTabComponent) {
                return tab
            }
            if (tab instanceof SplitTabComponent) {
                const nested = tab.getAllTabs().find(t => t instanceof ChatTabComponent) as ChatTabComponent | undefined
                if (nested) {
                    return nested
                }
            }
        }
        return null
    }
}
