import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { TestResult } from './provider-shared.types';

/**
 * Test-connection button + persistent result banner (added in ef00c639).
 * Replaces the vanishing toast so the user can still read the probe
 * result while editing nearby fields. Caller owns `loading` and `result`
 * and reacts to `test` output. Rendered as a horizontal button beside
 * the parent's Save button and a stacked banner below the form actions.
 *
 * The component has two display modes (selector attributes):
 *  - `<app-test-connection-banner mode="button">` — the clickable action
 *  - `<app-test-connection-banner mode="banner">` — the result banner
 * Placing them separately lets the Save button stay next to the test
 * button on one row while the banner sits below.
 */
@Component({
    selector: 'app-test-connection-banner',
    templateUrl: './test-connection-banner.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class TestConnectionBannerComponent {
    @Input() mode: 'button' | 'banner' = 'button';
    @Input() loading = false;
    @Input() result?: TestResult;
    @Input() buttonLabel = 'Test';
    /** Cloud providers use fa-plug, local providers use fa-wifi. */
    @Input() buttonIcon: 'fa-plug' | 'fa-wifi' = 'fa-plug';
    @Input() buttonClass = 'btn-secondary';

    @Output() test = new EventEmitter<void>();

    onClick(): void {
        if (!this.loading) {
            this.test.emit();
        }
    }
}
