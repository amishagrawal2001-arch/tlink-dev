import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { validateApiKeyFormat } from './provider-shared.types';

/**
 * Password-style API-key input with a visibility toggle and inline format
 * validation. Extracted so every provider gets the same look + behavior
 * (preserves the `is-valid`/`is-invalid` + `.validation-feedback` classes
 * the monolith used). Emits `blurKey` when the user tabs out so parents
 * can trigger a model-list refresh — the fix for the long-standing
 * "typed a key, dropdown stayed empty" gotcha landed in ef00c639.
 */
@Component({
    selector: 'app-api-key-field',
    templateUrl: './api-key-field.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class ApiKeyFieldComponent {
    @Input() providerName = '';
    @Input() label = 'API Key';
    @Input() placeholder = '';
    @Input() required = false;
    @Input() value = '';
    @Input() labelSuffixText = '';

    @Output() valueChange = new EventEmitter<string>();
    @Output() blurKey = new EventEmitter<void>();

    visible = false;

    onInput(v: string): void {
        this.value = v;
        this.valueChange.emit(v);
    }

    onBlur(): void {
        this.blurKey.emit();
    }

    toggle(): void {
        this.visible = !this.visible;
    }

    get validationClass(): string {
        if (!this.value || !this.value.trim()) return '';
        return validateApiKeyFormat(this.providerName, this.value).ok ? 'is-valid' : 'is-invalid';
    }

    get validation(): { ok: boolean; message: string } {
        return validateApiKeyFormat(this.providerName, this.value);
    }
}
