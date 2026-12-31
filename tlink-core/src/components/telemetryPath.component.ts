import { ChangeDetectionStrategy, Component, ElementRef, Input } from '@angular/core'

/** A long path that wraps after a "/", not in the middle of a word. Copying it gives the plain path. */
@Component({
    standalone: false,
    selector: 'telemetry-path',
    template: '',
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TelemetryPathComponent {
    @Input() set path (path: string) {
        const parts = path.split(/(?<=\/)(?=[^/])/)
        this.element.nativeElement.replaceChildren(...parts.flatMap((part, i) => i ? [document.createElement('wbr'), part] : [part]))
    }

    constructor (private element: ElementRef<HTMLElement>) { }
}
