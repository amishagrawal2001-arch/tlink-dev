import { Injectable } from '@angular/core'
import { NgbModal, NgbModalRef } from '@ng-bootstrap/ng-bootstrap'
import { PlatformService } from '../api/platform'
import { ReportProblemModalComponent } from '../components/reportProblemModal.component'

/** This app's repository: the same one the updater and the help wiki use. */
const PROJECT_REPO_URL = 'https://github.com/amishagrawal2001-arch/tlink-dev'

@Injectable({ providedIn: 'root' })
export class HomeBaseService {
    appVersion: string
    private reportDialog: NgbModalRef | null = null

    /** @hidden */
    private constructor (
        private platform: PlatformService,
        private ngbModal: NgbModal,
    ) {
        this.appVersion = platform.getAppVersion()
    }

    openGitHub (): void {
        // Was github.com/Eugeny/tlink (a rename of upstream's repo), which doesn't exist.
        this.platform.openExternal(PROJECT_REPO_URL)
    }

    /**
     * "Report a problem": a dialog that sends the report privately to the
     * Tyllink server. (It used to open a pre-filled issue on the public
     * GitHub repository, which needed a GitHub account and made every
     * report public.)
     */
    reportBug (): void {
        if (this.reportDialog) {
            return
        }
        const dialog = this.ngbModal.open(ReportProblemModalComponent, { backdrop: 'static', scrollable: true })
        this.reportDialog = dialog
        const forget = () => {
            this.reportDialog = null
        }
        dialog.result.then(forget, forget)
    }
}
