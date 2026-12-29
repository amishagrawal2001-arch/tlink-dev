import { ConfigProvider } from 'tlink-core'

/** @hidden */
export class SSHConfigProvider extends ConfigProvider {
    defaults = {
        ssh: {
            warnOnClose: false,
            winSCPPath: null,
            agentType: 'auto',
            agentPath: null,
            x11Display: null,
            knownHosts: [],
            verifyHostKeys: true,
            autoImportConfig: true,
        },
        hotkeys: {
            'restart-ssh-session': [],
            'launch-winscp': [],
            'ssh-snippets': [],
            'ssh-help': [],
        },
    }

    platformDefaults = { }
}
