import { NgbModal } from '@ng-bootstrap/ng-bootstrap';
import { BookmarksService, Bookmark } from '../services/bookmarks.service';
import { AppService } from '../services/app.service';
import { NotificationsService } from '../services/notifications.service';
export declare class BookmarksPanelComponent {
    private bookmarksService;
    private app;
    private notifications;
    private ngbModal;
    bookmarks: Bookmark[];
    searchQuery: string;
    constructor(bookmarksService: BookmarksService, app: AppService, notifications: NotificationsService, ngbModal: NgbModal);
    get filteredBookmarks(): Bookmark[];
    get categories(): string[];
    getBookmarksByCategory(category: string): Bookmark[];
    refresh(): void;
    executeBookmark(bookmark: Bookmark): void;
    addBookmark(): Promise<void>;
    editBookmark(bookmark: Bookmark, event: Event): Promise<void>;
    removeBookmark(bookmark: Bookmark, event: Event): void;
    private getActiveTerminal;
}
