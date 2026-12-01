import { ConfigService } from './config.service';
export interface Bookmark {
    id: string;
    label: string;
    command: string;
    category: string;
    createdAt: number;
}
export declare class BookmarksService {
    private config;
    constructor(config: ConfigService);
    getAll(): Bookmark[];
    getCategories(): string[];
    add(bookmark: Omit<Bookmark, 'id' | 'createdAt'>): Bookmark;
    update(id: string, changes: Partial<Omit<Bookmark, 'id' | 'createdAt'>>): void;
    remove(id: string): void;
    private generateId;
}
