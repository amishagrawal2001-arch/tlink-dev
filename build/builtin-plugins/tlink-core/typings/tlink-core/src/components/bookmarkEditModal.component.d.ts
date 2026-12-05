import { NgbActiveModal } from '@ng-bootstrap/ng-bootstrap';
import { Observable } from 'rxjs';
export declare class BookmarkEditModalComponent {
    private activeModal;
    label: string;
    command: string;
    category: string;
    isEditing: boolean;
    existingCategories: string[];
    constructor(activeModal: NgbActiveModal);
    categorySearch: (text$: Observable<string>) => Observable<string[]>;
    save(): void;
    dismiss(): void;
}
