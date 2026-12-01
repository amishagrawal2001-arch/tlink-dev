import { Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { ModelOption } from './provider-shared.types';

/**
 * Model dropdown with a refresh button and a persistent error banner.
 * Falls back to a free-text input + `<datalist>` when no models are
 * fetched yet, matching the monolith's behavior exactly:
 *  - a dropdown is used while `models` is populated;
 *  - a text input (with the same `datalist` autocomplete) is used
 *    before the list loads, so users can still type a model id by hand.
 * An inline error banner surfaces failed `/models` fetches so empty
 * dropdowns are never silent (added in ef00c639).
 */
@Component({
    selector: 'app-model-picker',
    templateUrl: './model-picker.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class ModelPickerComponent {
    @Input() providerName = '';
    @Input() label = 'Model';
    @Input() required = false;
    @Input() placeholder = '';
    @Input() value: string | undefined = '';
    @Input() models: ModelOption[] = [];
    @Input() loading = false;
    @Input() error = '';
    @Input() validationClass = '';
    @Input() datalistId = '';
    @Input() showRefresh = true;
    /** Extra options to inject at the top of the dropdown (e.g., auto). */
    @Input() leadingOptions: { value: string; label: string }[] = [];
    /** When true, disable the select (used by proxy auto mode). */
    @Input() disabled = false;

    @Output() valueChange = new EventEmitter<string>();
    @Output() refresh = new EventEmitter<void>();

    onSelect(v: string): void {
        this.value = v;
        this.valueChange.emit(v);
    }

    onRefresh(): void {
        if (!this.loading) {
            this.refresh.emit();
        }
    }

    optionLabel(m: ModelOption): string {
        if (m.ownedBy) return `${m.ownedBy} • ${m.id}`;
        if (m.provider) return `${m.provider} • ${m.id}`;
        return m.id;
    }

    isKnown(id: string | undefined): boolean {
        if (!id) return false;
        return this.models.some(m => m.id === id);
    }
}
