import { ConfigProvider } from 'tlink-core'

/** @hidden */
export class SerialConfigProvider extends ConfigProvider {
    defaults = {
        hotkeys: {
            serial: [
                'Alt-K',
            ],
            'restart-serial-session': [],
            'serial-snippets': [],
            'serial-help': [],
        },
    }

    platformDefaults = { }
}
