export declare class NotificationsService {
    private toastr;
    private constructor();
    notice(text: string): void;
    info(text: string, details?: string): void;
    error(text: string, details?: string): void;
    /** Show a toast that triggers a callback when clicked. */
    actionable(text: string, actionHint: string, callback: () => void, timeOut?: number): void;
}
