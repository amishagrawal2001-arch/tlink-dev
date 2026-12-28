import { Injectable } from '@angular/core'
import { AppService, BaseTabComponent, NewTabParameters, PartialProfile, Profile, ProfileProvider } from 'tlink-core'

import { ChatTabComponent } from './components/chatTab.component'
import { findChatTab } from './launcher'

export interface ChatGPTProfile extends Profile {
    type: 'chatgpt'
    options: Record<string, never>
}

@Injectable({ providedIn: 'root' })
export class ChatGPTProfilesService extends ProfileProvider<ChatGPTProfile> {
    id = 'chatgpt'
    name = 'AI Chat'
    hasTerminal = false

    constructor (private app: AppService) {
        super()
    }

    async getBuiltinProfiles (): Promise<PartialProfile<ChatGPTProfile>[]> {
        return [
            {
                id: 'chatgpt:default',
                type: this.id,
                name: 'AI Chat',
                icon: 'fas fa-comments',
                options: {},
                isBuiltin: true,
            },
        ]
    }

    async getNewTabParameters (_profile: ChatGPTProfile): Promise<NewTabParameters<BaseTabComponent>> {
        return {
            type: ChatTabComponent,
        }
    }

    /** One AI Chat per window: opening the profile again brings it forward. */
    findOpenTab (_profile: PartialProfile<ChatGPTProfile>): BaseTabComponent | null {
        return findChatTab(this.app)
    }

    getDescription (_profile: PartialProfile<ChatGPTProfile>): string {
        return 'AI chat'
    }
}
