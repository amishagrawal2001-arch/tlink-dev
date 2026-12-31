import { Component } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import { BaseComponent, NotificationsService } from 'tlink-core'
import { SFTPFile, SFTPSession } from '../session/sftp'

/** @hidden */
@Component({
    standalone: false,
    templateUrl: './sftpDeleteModal.component.pug',
})
export class SFTPDeleteModalComponent extends BaseComponent {
    sftp: SFTPSession
    item: SFTPFile
    progressMessage = ''
    cancelled = false

    constructor (
        private modalInstance: NgbActiveModal,
        private notifications: NotificationsService,
    ) {
        super()
    }

    async ngOnInit (): Promise<void> {
        this.destroyed$.subscribe(() => this.cancel())
        try {
            await this.run(this.item)
        } catch (error) {
            // Stop at the first failure and say where: the modal must not stay stuck
            this.notifications.error(`Could not delete ${this.progressMessage}: ${error?.message ?? error}`)
        } finally {
            this.modalInstance.close()
        }
    }

    cancel (): void {
        this.cancelled = true
        this.modalInstance.close()
    }

    async run (file: SFTPFile): Promise<void> {
        this.progressMessage = file.fullPath

        if (file.isDirectory) {
            for (const child of await this.sftp.readdir(file.fullPath)) {
                if (this.cancelled) {
                    return
                }
                await this.run(child)
            }
            // A cancelled run leaves the folder partly emptied: don't try to remove it
            if (this.cancelled) {
                return
            }
            this.progressMessage = file.fullPath
            await this.sftp.rmdir(file.fullPath)
        } else {
            await this.sftp.unlink(file.fullPath)
        }
    }
}
