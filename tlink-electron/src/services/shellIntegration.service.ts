import * as path from 'path'
import * as fs from 'mz/fs'
import { exec } from 'mz/child_process'
import { Injectable } from '@angular/core'
import { HostAppService, Platform } from 'tlink-core'
import { ElectronService } from '../services/electron.service'
import { pointWorkflowAt, shellQuote } from './automatorWorkflow'

/* eslint-disable block-scoped-var */

try {
    var wnr = require('windows-native-registry') // eslint-disable-line @typescript-eslint/no-var-requires, no-var
} catch (_) { }

@Injectable({ providedIn: 'root' })
export class ShellIntegrationService {
    private automatorWorkflows = ['Open NexTerm here.workflow', 'Paste path into NexTerm.workflow']
    // Installed under these names before the app was renamed; replaced on the next start.
    private legacyAutomatorWorkflows = ['Open Tlink here.workflow', 'Paste path into Tlink.workflow']
    private automatorWorkflowsLocation: string
    private automatorWorkflowsDestination: string
    private registryKeys = [
        {
            path: 'Software\\Classes\\Directory\\Background\\shell\\Tlink',
            value: 'Open NexTerm here',
            command: 'open "%V"',
        },
        {
            path: 'SOFTWARE\\Classes\\Directory\\shell\\Tlink',
            value: 'Open NexTerm here',
            command: 'open "%V"',
        },
        {
            path: 'Software\\Classes\\*\\shell\\Tlink',
            value: 'Paste path into NexTerm',
            command: 'paste "%V"',
        },
    ]

    private constructor (
        private electron: ElectronService,
        private hostApp: HostAppService,
    ) {
        if (this.hostApp.platform === Platform.macOS) {
            this.automatorWorkflowsLocation = path.join(
                path.dirname(path.dirname(this.electron.app.getPath('exe'))),
                'Resources',
                'extras',
                'automator-workflows',
            )
            this.automatorWorkflowsDestination = path.join(process.env.HOME!, 'Library', 'Services')
        }
        this.updatePaths()
    }

    async isInstalled (): Promise<boolean> {
        if (this.hostApp.platform === Platform.macOS) {
            return await fs.exists(path.join(this.automatorWorkflowsDestination, this.automatorWorkflows[0]))
                || await this.hasLegacyWorkflows()
        } else if (this.hostApp.platform === Platform.Windows) {
            return !!wnr.getRegistryKey(wnr.HK.CU, this.registryKeys[0].path)
        }
        return true
    }

    async install (): Promise<void> {
        const exe: string = process.env.PORTABLE_EXECUTABLE_FILE ?? this.electron.app.getPath('exe')
        if (this.hostApp.platform === Platform.macOS) {
            await fs.mkdir(this.automatorWorkflowsDestination, { recursive: true })
            await this.removeLegacyWorkflows()
            for (const wf of this.automatorWorkflows) {
                const target = path.join(this.automatorWorkflowsDestination, wf)
                // A fresh copy, not merged into an older install.
                await exec(`rm -rf ${shellQuote(target)} && cp -R ${shellQuote(path.join(this.automatorWorkflowsLocation, wf))} ${shellQuote(this.automatorWorkflowsDestination)}`)
                // Run this app, wherever it's installed.
                const document = path.join(target, 'Contents', 'document.wflow')
                await fs.writeFile(document, pointWorkflowAt(await fs.readFile(document, 'utf8'), exe))
                // The edit voids the bundled signature; a stale signature (and
                // a quarantine flag copied from a downloaded app) would make
                // macOS refuse the Quick Action.
                await exec(`rm -rf ${shellQuote(path.join(target, 'Contents', '_CodeSignature'))} && xattr -dr com.apple.quarantine ${shellQuote(target)} 2>/dev/null || true`)
            }
        } else if (this.hostApp.platform === Platform.Windows) {
            for (const registryKey of this.registryKeys) {
                wnr.createRegistryKey(wnr.HK.CU, registryKey.path)
                wnr.createRegistryKey(wnr.HK.CU, registryKey.path + '\\command')
                wnr.setRegistryValue(wnr.HK.CU, registryKey.path, '', wnr.REG.SZ, registryKey.value)
                wnr.setRegistryValue(wnr.HK.CU, registryKey.path, 'Icon', wnr.REG.SZ, exe)
                wnr.setRegistryValue(wnr.HK.CU, registryKey.path + '\\command', '', wnr.REG.SZ, exe + ' ' + registryKey.command)
            }

            if (wnr.getRegistryKey(wnr.HK.CU, 'Software\\Classes\\Directory\\Background\\shell\\Open Tlink here')) {
                wnr.deleteRegistryKey(wnr.HK.CU, 'Software\\Classes\\Directory\\Background\\shell\\Open Tlink here')
            }
            if (wnr.getRegistryKey(wnr.HK.CU, 'Software\\Classes\\*\\shell\\Paste path into Tlink')) {
                wnr.deleteRegistryKey(wnr.HK.CU, 'Software\\Classes\\*\\shell\\Paste path into Tlink')
            }
        }
    }

    async remove (): Promise<void> {
        if (this.hostApp.platform === Platform.macOS) {
            for (const wf of this.automatorWorkflows) {
                await exec(`rm -rf ${shellQuote(path.join(this.automatorWorkflowsDestination, wf))}`)
            }
            await this.removeLegacyWorkflows()
        } else if (this.hostApp.platform === Platform.Windows) {
            for (const registryKey of this.registryKeys) {
                wnr.deleteRegistryKey(wnr.HK.CU, registryKey.path)
            }
        }
    }

    private async hasLegacyWorkflows (): Promise<boolean> {
        for (const wf of this.legacyAutomatorWorkflows) {
            if (await fs.exists(path.join(this.automatorWorkflowsDestination, wf))) {
                return true
            }
        }
        return false
    }

    private async removeLegacyWorkflows (): Promise<void> {
        for (const wf of this.legacyAutomatorWorkflows) {
            await exec(`rm -rf ${shellQuote(path.join(this.automatorWorkflowsDestination, wf))}`)
        }
    }

    private async updatePaths (): Promise<void> {
        // Update paths in case of an update. On Windows that also relabels
        // the menu items; on macOS, Quick Actions under the old app name are
        // replaced by the new ones.
        if (this.hostApp.platform === Platform.Windows) {
            if (await this.isInstalled()) {
                await this.install()
            }
        } else if (this.hostApp.platform === Platform.macOS && await this.hasLegacyWorkflows()) {
            await this.install()
        }
    }
}
