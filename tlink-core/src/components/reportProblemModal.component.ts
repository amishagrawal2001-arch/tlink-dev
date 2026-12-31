import { Component, Inject, OnDestroy } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'
import * as os from 'os'
import { randomId } from '../utils/randomId'
import { TlinkLicenseService } from '../../../tlink-license-client/src/lib/tlink-license.service'
import { PlatformService } from '../api/platform'
import { HostAppService, Platform } from '../api/hostApp'
import { BOOTSTRAP_DATA, BootstrapData } from '../api/mainProcess'
import {
    buildProblemReport,
    describeSendError,
    formatDiagnostics,
    formatProblemReport,
    isPlausibleEmail,
    MAX_DESCRIPTION_LENGTH,
    ProblemReportPayload,
    recentErrors,
} from '../utils/problemReport'

type State = 'editing' | 'sending' | 'sent' | 'failed'

interface Draft {
    description: string
    email: string
    includeDiagnostics: boolean
    clientReportId: string
}

/** What the user typed, kept if they close the dialog without sending. */
let savedDraft: Draft | null = null

/**
 * "Report a problem": the user's own words plus, if they agree, what the
 * app knows about itself, sent privately to the Tyllink server. If it can't
 * be sent, the user can copy the whole report instead.
 */
@Component({
    standalone: false,
    templateUrl: './reportProblemModal.component.pug',
    styleUrls: ['./reportProblemModal.component.scss'],
})
export class ReportProblemModalComponent implements OnDestroy {
    readonly maxLength = MAX_DESCRIPTION_LENGTH
    description = ''
    email = ''
    includeDiagnostics = true
    showDiagnostics = false
    state: State = 'editing'
    errorMessage = ''
    reportId = ''
    copied: 'report' | 'id' | null = null
    readonly sendShortcut: string
    /** The same id on every retry, so the server can drop a duplicate. */
    private clientReportId = randomId()
    private fingerprint: string | null = null
    private copiedTimer?: ReturnType<typeof setTimeout>

    // eslint-disable-next-line @typescript-eslint/max-params -- Angular dependency injection
    constructor (
        private modal: NgbActiveModal,
        private license: TlinkLicenseService,
        private platform: PlatformService,
        hostApp: HostAppService,
        @Inject(BOOTSTRAP_DATA) private bootstrapData: BootstrapData,
    ) {
        this.sendShortcut = hostApp.platform === Platform.macOS ? '⌘↩' : 'Ctrl+Enter'
        this.email = license.userEmail ?? ''
        if (savedDraft) {
            this.description = savedDraft.description
            this.email = savedDraft.email
            this.includeDiagnostics = savedDraft.includeDiagnostics
            this.clientReportId = savedDraft.clientReportId
        }
        license.getDeviceFingerprint().then(fp => {
            this.fingerprint = fp || null
        }).catch(() => null)
    }

    get emailValid (): boolean {
        return !this.email.trim() || isPlausibleEmail(this.email)
    }

    get canSend (): boolean {
        return !!this.description.trim() && this.emailValid && this.state !== 'sending'
    }

    /** Exactly what goes to the server, built fresh from the form. */
    get payload (): ProblemReportPayload {
        return buildProblemReport({
            clientReportId: this.clientReportId,
            description: this.description,
            contactEmail: this.email,
            includeDiagnostics: this.includeDiagnostics,
            app: {
                name: 'NexTerm',
                version: this.platform.getAppVersion(),
                platform: process.platform,
                arch: process.arch,
                osRelease: this.platform.getOSRelease(),
                locale: navigator.language,
                plugins: this.bootstrapData.installedPlugins.filter(x => !x.isBuiltin).map(x => x.name),
            },
            license: {
                deviceId: this.license.deviceId,
                licenseId: this.license.licenseId,
                productCode: this.license.productCode,
                status: this.license.isLocalTrial ? 'trial' : this.license.licenseStatus,
                licenseType: this.license.licenseType,
                deviceFingerprint: this.fingerprint,
            },
            recentErrors: recentErrors.list(),
            homeDir: os.homedir(),
        })
    }

    get diagnosticsText (): string {
        return formatDiagnostics(this.payload)
    }

    async send (): Promise<void> {
        if (!this.canSend) {
            return
        }
        this.state = 'sending'
        this.errorMessage = ''
        try {
            const result = await this.license.submitProblemReport(this.payload)
            this.reportId = result.id
            this.state = 'sent'
        } catch (e: any) {
            this.errorMessage = describeSendError(e)
            this.state = 'failed'
            // Keep the error and the buttons in view.
            this.showDiagnostics = false
        }
    }

    /** Back to the form after a failure, with everything the user typed. */
    edit (): void {
        this.state = 'editing'
    }

    copyReport (): void {
        this.platform.setClipboard({ text: formatProblemReport(this.payload) })
        this.flashCopied('report')
    }

    copyReportId (): void {
        this.platform.setClipboard({ text: this.reportId })
        this.flashCopied('id')
    }

    onKeyDown (event: KeyboardEvent): void {
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && this.state === 'editing') {
            event.preventDefault()
            this.send()
        }
    }

    close (): void {
        this.modal.close(this.state === 'sent' ? this.reportId : null)
    }

    /** Closed by any means (Esc too): keep an unsent report for next time. */
    ngOnDestroy (): void {
        clearTimeout(this.copiedTimer)
        savedDraft = this.state !== 'sent' && this.description.trim()
            ? {
                description: this.description,
                email: this.email,
                includeDiagnostics: this.includeDiagnostics,
                clientReportId: this.clientReportId,
            }
            : null
    }

    private flashCopied (what: 'report' | 'id'): void {
        this.copied = what
        clearTimeout(this.copiedTimer)
        this.copiedTimer = setTimeout(() => {
            this.copied = null
        }, 2000)
    }
}
