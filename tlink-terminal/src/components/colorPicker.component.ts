import { Component, Input, Output, EventEmitter } from '@angular/core'

/** @hidden */
@Component({
    standalone: false,
    selector: 'color-picker',
    templateUrl: './colorPicker.component.pug',
    styleUrls: ['./colorPicker.component.scss'],
})
export class ColorPickerComponent {
    @Input() model: string
    @Input() title: string
    @Input() hint: string
    /** Optional word shown under the swatch, e.g. "Dark" or "Background". */
    @Input() caption?: string
    @Output() modelChange = new EventEmitter<string>()
}
