import { Component, OnDestroy } from '@angular/core'
import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap'

/** Without an answer by then it is a no. */
const SECONDS = 30

/** @hidden */
@Component({
    standalone: false,
    template: `
        <div class="modal-header"><h5 class="m-0">Let someone watch this screen?</h5></div>
        <div class="modal-body">
            <p>Someone at <strong>{{address}}</strong> knows your password and wants to see this screen{{control ? ', and to use your keyboard and pointer' : ''}}.</p>
            <p class="text-muted m-0">Without an answer it is refused in {{seconds}} seconds.</p>
        </div>
        <div class="modal-footer">
            <button type="button" class="btn btn-secondary" (click)="modal.close(false)" autofocus>Refuse</button>
            <button type="button" class="btn btn-primary" (click)="modal.close(true)">Allow</button>
        </div>
    `,
})
export class AllowViewerModalComponent implements OnDestroy {
    address = ''
    control = false
    seconds = SECONDS
    private timer = setInterval(() => {
        this.seconds--
        if (this.seconds <= 0) {
            this.modal.close(false)
        }
    }, 1000)

    constructor (public modal: NgbActiveModal) { }

    ngOnDestroy (): void {
        clearInterval(this.timer)
    }
}
