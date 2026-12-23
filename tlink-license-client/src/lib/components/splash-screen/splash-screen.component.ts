import { Component, EventEmitter, Inject, OnDestroy, OnInit, Optional, Output } from '@angular/core'
import { TlinkLicenseConfig, TLINK_LICENSE_CONFIG, DEFAULT_LICENSE_CONFIG } from '../../tlink-license.config'

@Component({
    standalone: false,
    selector: 'tlink-splash-screen',
    template: `
    <div class="tlink-splash" *ngIf="visible">
      <div class="tlink-splash__content">
        <img
          *ngIf="logoUrl"
          class="tlink-splash__logo"
          [src]="logoUrl"
          [alt]="appName" />
        <div *ngIf="!logoUrl" class="tlink-splash__logo-placeholder">
          {{ appName.charAt(0) }}
        </div>
        <h1 class="tlink-splash__name">{{ appName }}</h1>
        <div class="tlink-splash__loader">
          <div class="tlink-splash__loader-bar" [style.animationDuration.ms]="duration"></div>
        </div>
        <p class="tlink-splash__version">v{{ appVersion }}</p>
      </div>
    </div>
  `,
    styles: [`
    :host { display: block; }

    /* Looks like the loading screen before it (app/src/preload.scss), so the two pass for one. */
    .tlink-splash {
      position: fixed;
      inset: 0;
      background: var(--tlink-splash-bg, radial-gradient(#3a66820a 0%, #000e17 30%, black 100%) black);
      display: flex;
      z-index: var(--tlink-splash-z-index, 99999);
      font-family: var(--tlink-font-family, 'Source Sans Pro', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif);
    }

    .tlink-splash__content {
      width: 200px;
      height: 200px;
      margin: auto;
      flex: none;
      text-align: center;
    }

    .tlink-splash__logo {
      display: block;
      width: 120px;
      height: 120px;
      margin: 0 auto;
      object-fit: contain;
    }

    .tlink-splash__logo-placeholder {
      width: 120px;
      height: 120px;
      margin: 0 auto;
      border-radius: 26px;
      background: var(--tlink-primary, #2563eb);
      color: #fff;
      font-size: 54px;
      font-weight: 700;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .tlink-splash__name {
      margin: 0;
      font-size: 32px;
      font-weight: normal;
      line-height: normal;
      color: var(--tlink-splash-color, #a1c5e4);
    }

    .tlink-splash__version {
      margin: 0;
      font-size: 14px;
      color: var(--tlink-splash-muted, #6f8ba3);
    }

    .tlink-splash__loader {
      margin: 10px 50px;
      height: 3px;
      background: var(--tlink-splash-loader-track, rgba(255,255,255,0.1));
      overflow: hidden;
    }

    .tlink-splash__loader-bar {
      height: 100%;
      background: var(--tlink-splash-color, #a1c5e4);
      animation: tlink-splash-progress linear forwards;
      width: 0;
    }

    @keyframes tlink-splash-progress {
      from { width: 0; }
      to { width: 100%; }
    }
  `],
})
export class SplashScreenComponent implements OnInit, OnDestroy {
    @Output() dismissed = new EventEmitter<void>()

    visible = true
    appName: string
    appVersion: string
    logoUrl: string
    duration: number

    private _timer?: ReturnType<typeof setTimeout>

    constructor(
    @Optional() @Inject(TLINK_LICENSE_CONFIG) config?: TlinkLicenseConfig,
    ) {
        const merged = { ...DEFAULT_LICENSE_CONFIG, ...config }
        this.appName = merged.appName!
        this.appVersion = merged.appVersion!
        this.logoUrl = merged.appLogoUrl!
        this.duration = merged.splashDurationMs!
    }

    ngOnInit(): void {
        this._timer = setTimeout(() => {
            this.visible = false
            this.dismissed.emit()
        }, this.duration)
    }

    ngOnDestroy(): void {
        if (this._timer) {clearTimeout(this._timer)}
    }
}
