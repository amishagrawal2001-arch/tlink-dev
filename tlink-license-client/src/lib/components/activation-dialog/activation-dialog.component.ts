import { Component, EventEmitter, Inject, Input, OnChanges, Optional, Output, SimpleChanges } from '@angular/core'
import { TlinkLicenseService } from '../../tlink-license.service'
import { TlinkLicenseConfig, TLINK_LICENSE_CONFIG, DEFAULT_LICENSE_CONFIG } from '../../tlink-license.config'

@Component({
    standalone: false,
    selector: 'tlink-activation-dialog',
    template: `
    <div class="tlink-overlay" *ngIf="visible" (click)="onOverlayClick($event)">
      <div class="tlink-dialog">
        <button class="tlink-dialog__close" (click)="close()" *ngIf="!blocking">&times;</button>
        <h2 class="tlink-dialog__title">{{ blocking ? 'Sign in required' : 'Sign in to activate' }}</h2>
        <p class="tlink-dialog__subtitle" *ngIf="blocking">
          {{ blockingSubtitle }}
        </p>

        <div class="tlink-dialog__body" *ngIf="!offlineMode">
          <label class="tlink-dialog__label">Email</label>
          <input
            class="tlink-dialog__input"
            type="email"
            autocomplete="email"
            [(ngModel)]="email"
            placeholder="you@example.com"
            [disabled]="activating"
            (keydown.enter)="passwordInput?.focus()"
            #emailInput />

          <label class="tlink-dialog__label">Password</label>
          <input
            class="tlink-dialog__input"
            type="password"
            autocomplete="current-password"
            [(ngModel)]="password"
            placeholder="Your password"
            [disabled]="activating"
            (keydown.enter)="activate()"
            #passwordInput />

          <div class="tlink-dialog__message" *ngIf="message"
               [class.tlink-dialog__message--error]="!success"
               [class.tlink-dialog__message--success]="success">
            {{ message }}
          </div>

          <div class="tlink-dialog__actions">
            <button
              class="tlink-dialog__btn tlink-dialog__btn--primary"
              (click)="activate()"
              [disabled]="activating || !email.trim() || !password">
              {{ activating ? 'Signing in…' : 'Sign in' }}
            </button>
          </div>

          <div class="tlink-dialog__footer">
            <a class="tlink-dialog__link" href="javascript:void(0)" (click)="offlineMode = true; message = ''">
              Have an activation code?
            </a>
            <span style="opacity:0.4; margin: 0 8px;">|</span>
            <a class="tlink-dialog__link" [href]="purchaseUrl" target="_blank" rel="noopener">
              Get a license
            </a>
          </div>

          <!-- Escape hatch: if the user believes their session was
               cleared incorrectly (or they simply want to sign in as
               a different account) they can wipe the local state
               without a working password. Only shown when we're
               blocking — normal sign-in doesn't need this. -->
          <div class="tlink-dialog__footer tlink-dialog__footer--danger" *ngIf="blocking">
            <a class="tlink-dialog__link tlink-dialog__link--danger" href="javascript:void(0)"
               (click)="clearLocalSession()">
              Clear local session and start over
            </a>
          </div>
        </div>

        <div class="tlink-dialog__body" *ngIf="offlineMode">
          <!-- Device fingerprint — shown prominently in offline mode
               because the admin needs it to mint a device-bound code.
               Without this, a user blocked at sign-in has no easy way
               to retrieve the fingerprint (Settings is unreachable
               while the license dialog is blocking).
               -->
          <label class="tlink-dialog__label">Your device fingerprint</label>
          <div class="tlink-dialog__hint">
            On a computer with internet, sign in at {{ licenseService.accountSite }}, open My Entitlements, and
            paste this under <b>No internet? Get an offline activation code</b>.
          </div>
          <div class="tlink-fp-row">
            <input
              class="tlink-dialog__input tlink-fp-input"
              type="text"
              readonly
              [value]="deviceFingerprint || 'Computing…'"
              (focus)="$any($event.target).select()" />
            <button
              class="tlink-dialog__btn tlink-dialog__btn--secondary tlink-fp-copy"
              (click)="copyFingerprint()"
              [disabled]="!deviceFingerprint"
              type="button">
              {{ fingerprintCopied ? 'Copied' : 'Copy' }}
            </button>
          </div>

          <label class="tlink-dialog__label">Activation code</label>
          <textarea
            class="tlink-dialog__input"
            rows="6"
            style="font-family: monospace; font-size: 11px; resize: vertical;"
            [(ngModel)]="offlineCode"
            placeholder="Paste the activation code you got there (a long text starting with eyJ…)"
            [disabled]="activating"></textarea>

          <div class="tlink-dialog__message" *ngIf="message"
               [class.tlink-dialog__message--error]="!success"
               [class.tlink-dialog__message--success]="success">
            {{ message }}
          </div>

          <div class="tlink-dialog__actions">
            <button
              class="tlink-dialog__btn tlink-dialog__btn--primary"
              (click)="redeem()"
              [disabled]="activating || !offlineCode.trim()">
              {{ activating ? 'Verifying…' : 'Activate' }}
            </button>
          </div>

          <div class="tlink-dialog__footer">
            <a class="tlink-dialog__link" href="javascript:void(0)" (click)="offlineMode = false; message = ''">
              ← Back to sign-in
            </a>
          </div>
        </div>

        <!-- Sign-in mode: fingerprint hidden by default (users
             signing in normally don't need it) but revealable via a
             one-click disclosure. Same reasoning as above — if the
             user can't sign in for any reason, they must still be
             able to retrieve the fingerprint without leaving this
             dialog. -->
        <div class="tlink-dialog__fp-disclosure" *ngIf="!offlineMode">
          <a class="tlink-dialog__link" href="javascript:void(0)"
             (click)="showFingerprint = !showFingerprint">
            {{ showFingerprint ? '▾' : '▸' }} Device fingerprint
          </a>
          <div class="tlink-fp-row" *ngIf="showFingerprint">
            <input
              class="tlink-dialog__input tlink-fp-input"
              type="text"
              readonly
              [value]="deviceFingerprint || 'Computing…'"
              (focus)="$any($event.target).select()" />
            <button
              class="tlink-dialog__btn tlink-dialog__btn--secondary tlink-fp-copy"
              (click)="copyFingerprint()"
              [disabled]="!deviceFingerprint"
              type="button">
              {{ fingerprintCopied ? 'Copied' : 'Copy' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  `,
    styles: [`
    :host { display: block; }
    .tlink-overlay { position: fixed; inset: 0; background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center; z-index: var(--tlink-dialog-z-index, 10000); font-family: var(--tlink-font-family, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif); }
    .tlink-dialog { background: var(--tlink-dialog-bg, #fff); color: var(--tlink-dialog-color, #1a1a2e); border-radius: 12px; padding: 32px; width: 420px; max-width: 90vw; position: relative; box-shadow: 0 20px 60px rgba(0,0,0,0.3); }
    .tlink-dialog__close { position: absolute; top: 12px; right: 16px; background: none; border: none; font-size: 24px; cursor: pointer; color: var(--tlink-dialog-muted, #666); line-height: 1; }
    .tlink-dialog__close:hover { color: var(--tlink-dialog-color, #1a1a2e); }
    .tlink-dialog__title { margin: 0 0 8px; font-size: 20px; font-weight: 600; }
    .tlink-dialog__subtitle { color: #dc2626; font-size: 13px; margin: 0 0 16px; }
    .tlink-dialog__label { display: block; margin: 12px 0 6px; font-size: 13px; font-weight: 500; color: var(--tlink-dialog-muted, #666); }
    .tlink-dialog__input { width: 100%; padding: 10px 12px; border: 1px solid var(--tlink-input-border, #ddd); border-radius: 6px; font-size: 14px; box-sizing: border-box; background: var(--tlink-input-bg, #fff); color: var(--tlink-dialog-color, #1a1a2e); }
    .tlink-dialog__input:focus { outline: none; border-color: var(--tlink-primary, #2563eb); box-shadow: 0 0 0 3px rgba(37,99,235,0.1); }
    .tlink-dialog__message { margin-top: 10px; padding: 8px 12px; border-radius: 6px; font-size: 13px; }
    .tlink-dialog__message--error { background: #fef2f2; color: #dc2626; border: 1px solid #fecaca; }
    .tlink-dialog__message--success { background: #f0fdf4; color: #16a34a; border: 1px solid #bbf7d0; }
    .tlink-dialog__actions { display: flex; gap: 10px; margin-top: 20px; }
    .tlink-dialog__btn { padding: 10px 20px; border-radius: 6px; font-size: 14px; font-weight: 500; cursor: pointer; border: none; transition: background 0.15s, opacity 0.15s; }
    .tlink-dialog__btn:disabled { opacity: 0.5; cursor: not-allowed; }
    .tlink-dialog__btn--primary { background: var(--tlink-primary, #2563eb); color: #fff; flex: 1; }
    .tlink-dialog__btn--primary:hover:not(:disabled) { background: var(--tlink-primary-hover, #1d4ed8); }
    .tlink-dialog__footer { margin-top: 16px; text-align: center; }
    .tlink-dialog__link { color: var(--tlink-primary, #2563eb); font-size: 13px; text-decoration: none; cursor: pointer; }
    .tlink-dialog__link:hover { text-decoration: underline; }
    .tlink-dialog__hint { font-size: 11px; color: var(--tlink-dialog-muted, #666); margin: 2px 0 6px; line-height: 1.35; }
    .tlink-fp-row { display: flex; gap: 6px; align-items: center; }
    .tlink-fp-input { font-family: monospace; font-size: 11px; letter-spacing: 0.3px; }
    .tlink-fp-copy { padding: 8px 14px; font-size: 12px; white-space: nowrap; background: var(--tlink-input-bg, #f3f4f6); color: var(--tlink-dialog-color, #1a1a2e); border: 1px solid var(--tlink-input-border, #ddd); }
    .tlink-fp-copy:hover:not(:disabled) { background: var(--tlink-input-border, #e5e7eb); }
    .tlink-dialog__fp-disclosure { margin-top: 14px; padding-top: 10px; border-top: 1px solid var(--tlink-input-border, #eee); font-size: 12px; }
    .tlink-dialog__fp-disclosure .tlink-fp-row { margin-top: 8px; }
    .tlink-dialog__footer--danger { margin-top: 8px; padding-top: 8px; border-top: 1px dashed var(--tlink-input-border, #eee); }
    .tlink-dialog__link--danger { color: #b91c1c; }
  `],
})
export class ActivationDialogComponent implements OnChanges {
    @Input() visible = false
    @Input() blocking = false
    @Output() activated = new EventEmitter<void>()
    @Output() closed = new EventEmitter<void>()

    email = ''
    password = ''
    message = ''
    success = false
    activating = false
    purchaseUrl: string
    offlineMode = false
    offlineCode = ''

    /** Fingerprint of THIS device — required by the admin to mint an
     *  offline activation code bound to a specific machine. Displayed
     *  prominently in offline mode and reveal-on-click in sign-in mode.
     *  Populated asynchronously the first time the dialog opens; kept
     *  cached so subsequent opens are instant. */
    deviceFingerprint = ''
    /** Toggles the fingerprint disclosure in sign-in mode. */
    showFingerprint = false
    /** One-shot "Copied" indicator on the copy button. */
    fingerprintCopied = false

    constructor (
        public licenseService: TlinkLicenseService,
        @Optional() @Inject(TLINK_LICENSE_CONFIG) config?: TlinkLicenseConfig,
    ) {
        const merged = { ...DEFAULT_LICENSE_CONFIG, ...(config ?? {}) }
        this.purchaseUrl = merged.purchaseUrl
    }

    /**
     * Contextual message shown under the "Sign in required" title.
     * Surfaces billingType + endDate + reason so a paying user
     * doesn't just see a generic "session invalid" and assume their
     * paid-until-2027 license got wiped. The reason text uses
     * `dockPillTooltip` because it already covers every reason
     * code with a human-readable string.
     */
    get blockingSubtitle (): string {
        const svc = this.licenseService
        const parts: string[] = []
        if (svc.billingType) {parts.push(svc.billingType)}
        if (svc.endDate) {parts.push(`expires ${svc.endDate}`)}
        const context = parts.length ? ` (${parts.join(' · ')})` : ''
        // dockPillTooltip is human-readable and reason-specific.
        // Fall back to the generic message when we don't have a
        // reason on record.
        const reason = svc.lastReasonCode && svc.lastReasonCode !== 'OK'
            ? svc.dockPillTooltip
            : 'Your license session is no longer valid. Sign in with your account to continue.'
        return `Your license session${context}: ${reason}`
    }

    /**
     * User-facing escape hatch when they're stuck at the blocking
     * dialog with a session they can't rescue (forgot password, no
     * network, etc.). Wipes the local bundle so they're back at
     * the "unauthenticated" state and can either sign in fresh, use
     * an activation code, or install elsewhere. skipServerCall=true
     * because we don't want to also try to deactivate the device
     * server-side — that's what "sign out" does; this is "wipe
     * everything local".
     */
    async clearLocalSession (): Promise<void> {
        this.message = ''
        await this.licenseService.deactivateLicense(true)
        // Force the dialog to re-open with a clean subtitle now that
        // billingType/endDate/reason are all null. The consumer of
        // <tlink-activation-dialog> keeps `visible` bound to
        // shouldBlockApp, which stays true after clear.
        this.email = ''
        this.password = ''
        this.offlineCode = ''
        this.offlineMode = false
    }

    /** Fetch the fingerprint the first time the dialog becomes visible,
     *  so the user isn't waiting on it when they switch to offline mode. */
    ngOnChanges (changes: SimpleChanges): void {
        // We only care that `visible` flipped to true and we haven't
        // computed the fingerprint yet. The linter dislikes both the
        // optional chain (says currentValue is defined) AND the
        // explicit truthy check (says the change entry can be undef),
        // so we bracket-access and coerce.
        // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
        if (!changes['visible']?.currentValue) {return}
        // It opens as new: after a sign-out it still said "Activation successful".
        this.message = ''
        this.success = false
        this.password = ''
        this.offlineMode = false
        if (!this.deviceFingerprint) {
            void this.loadFingerprint()
        }
    }

    private async loadFingerprint (): Promise<void> {
        try {
            this.deviceFingerprint = await this.licenseService.getDeviceFingerprint()
        } catch {
            // Fingerprint compute can fail on locked-down platforms; the
            // input will just show "Computing…" indefinitely. Users can
            // fall back to Settings → License → fingerprint once signed in
            // (or ask the admin to mint an unbound code).
            this.deviceFingerprint = ''
        }
    }

    /** Copy the fingerprint to the clipboard and flash a "Copied"
     *  hint on the button. Non-fatal if the Clipboard API is blocked. */
    async copyFingerprint (): Promise<void> {
        if (!this.deviceFingerprint) {return}
        try {
            await navigator.clipboard.writeText(this.deviceFingerprint)
            this.fingerprintCopied = true
            setTimeout(() => { this.fingerprintCopied = false }, 1500)
        } catch {
            /* clipboard unavailable — user can still triple-click to select */
        }
    }

    async activate (): Promise<void> {
        if (!this.email.trim() || !this.password || this.activating) {return}
        this.activating = true
        this.message = ''

        const result = await this.licenseService.activateLicense(this.email, this.password)
        this.message = result.message
        this.success = result.success
        this.activating = false

        if (result.success) {
            this.password = ''
            this.activated.emit()
        }
    }

    async redeem (): Promise<void> {
        if (!this.offlineCode.trim() || this.activating) {return}
        this.activating = true
        this.message = ''

        const result = await this.licenseService.redeemOfflineCode(this.offlineCode)
        this.message = result.message
        this.success = result.success
        this.activating = false

        if (result.success) {
            this.offlineCode = ''
            this.activated.emit()
        }
    }

    close (): void {
        if (this.blocking) {return}
        this.message = ''
        this.password = ''
        this.closed.emit()
    }

    onOverlayClick (event: MouseEvent): void {
        if (this.blocking) {return}
        if ((event.target as HTMLElement).classList.contains('tlink-overlay')) {
            this.close()
        }
    }
}
