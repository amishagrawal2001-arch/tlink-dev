import * as tmp from 'tmp-promise'
import * as path from 'path'
import * as fs from 'fs'
import { Subject, debounceTime, debounce } from 'rxjs'
import { Injectable } from '@angular/core'
import { MenuItemOptions, NotificationsService, TranslateService } from 'tlink-core'
import { SFTPFile, SFTPPanelComponent, SFTPContextMenuItemProvider, SFTPSession } from 'tlink-ssh'
import { ElectronPlatformService } from './services/platform.service'
import { chooseEditOpener, safeLocalFileName } from './editLocally'


/** @hidden */
@Injectable()
export class EditSFTPContextMenu extends SFTPContextMenuItemProvider {
    weight = 0

    constructor (
        private translate: TranslateService,
        private platform: ElectronPlatformService,
        private notifications: NotificationsService,
    ) {
        super()
    }

    async getItems (item: SFTPFile, panel: SFTPPanelComponent): Promise<MenuItemOptions[]> {
        const items: MenuItemOptions[] = [
            {
                click: () => this.platform.setClipboard({
                    text: item.fullPath,
                }),
                label: this.translate.instant('Copy full path'),
            },
        ]
        if (!item.isDirectory) {
            items.push({
                click: () => this.edit(item, panel.sftp),
                label: this.translate.instant('Edit locally'),
            })
        }
        return items
    }

    private async edit (item: SFTPFile, sftp: SFTPSession) {
        // The name and mode come from the server: never trust them to pick a path or make the file runnable
        const fileName = safeLocalFileName(item.name)
        const opener = chooseEditOpener({
            platform: process.platform,
            fileName,
            executable: (item.mode & 0o111) !== 0,
        })
        if (opener === 'refuse') {
            this.notifications.info(this.translate.instant('This file can run as a program, so it was not opened. Download it instead.'))
            return
        }
        const tempDir = path.resolve((await tmp.dir({ unsafeCleanup: true })).path)
        const tempPath = path.join(tempDir, fileName)
        if (path.dirname(tempPath) !== tempDir) {
            return
        }
        // Open-edit is an internal flow — user already invoked it from
        // the SFTP context menu, no need for the global widget noise.
        // (4th param `silent` true, 5th param `filePath` is the temp path.)
        const transfer = await this.platform.startDownload(fileName, 0o600, item.size, true, tempPath)
        if (!transfer) {
            return
        }
        await sftp.download(item.fullPath, transfer)
        // No execute bit, whatever the server's mode was
        fs.chmodSync(tempPath, 0o600)
        this.openForEditing(tempPath, opener)

        const events = new Subject<string>()

        // skip the first burst of events
        setTimeout(() => {
            const watcher = fs.watch(tempPath, event => events.next(event))
            events.pipe(debounceTime(1000), debounce(async event => {
                if (event === 'rename') {
                    watcher.close()
                }
                const upload = await this.platform.startUpload({ multiple: false, silent: true }, [tempPath])
                if (!upload.length) {
                    return
                }
                await sftp.upload(item.fullPath, upload[0])
                await sftp.chmod(item.fullPath, item.mode)
            })).subscribe()
            watcher.on('close', () => events.complete())
            sftp.closed$.subscribe(() => watcher.close())
        }, 1000)
    }

    /** Opens in an editor rather than with the default action, which can run scripts and programs. */
    private openForEditing (filePath: string, opener: 'textEditor'|'notepad'|'default') {
        // Not awaited: notepad only exits when the user closes it, and the watcher must start meanwhile
        const fail = (error: Error) => this.notifications.error(`${this.translate.instant('Could not open the file')}: ${error.message}`)
        if (opener === 'textEditor') {
            this.platform.exec('/usr/bin/open', ['-t', filePath]).catch(fail)
        } else if (opener === 'notepad') {
            const notepad = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'notepad.exe')
            this.platform.exec(notepad, [filePath]).catch(fail)
        } else {
            this.platform.openPath(filePath)
        }
    }
}
