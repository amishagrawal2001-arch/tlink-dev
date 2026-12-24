import { Subject } from 'rxjs'

export * from '../../../tlink-core/src/secrets'

export class BaseTabComponent {
    recoveryStateChangedHint = new Subject<void>()
    setTitle (): void { /* not shown */ }
    ngOnDestroy (): void { /* nothing to clean up */ }
}
export class ConfigService {}
export class HotkeysService {}
export class NotificationsService {}
export class PlatformService {}
export class PromptModalComponent {}
export class SyncedCodeService {}
export class TabRecoveryProvider {}
