import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
export declare class WhatsNewModalComponent {
    private activeModal;
    version: string;
    releaseNotes: string;
    constructor(activeModal: NgbActiveModal);
    close(): void;
}
