import { Injectable, NgZone, OnDestroy } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { ConfigProviderService } from './config-provider.service';
import { LoggerService } from './logger.service';
import { interpretTabbyHealth, isTabbyUp, probeTabbyHealth, TabbyHealth, tabbyRootUrl } from '../../utils/tabby-health.utils';

export interface TabbyStatus {
    /** False until the first check finishes. */
    checked: boolean;
    running: boolean;
    health: TabbyHealth;
    /** The Tabby root URL that was checked. */
    root: string;
    checkedAt: number;
}

/**
 * One place that knows whether Tabby is running, shared by the toolbar dot
 * and the Self-hosted AI settings card, so both change together.
 *
 * Polls every 30 s while Tabby runs and backs off (30 s → 5 min) while it
 * doesn't, so a machine without Tabby isn't probed constantly. After a
 * Start/Stop/Restart, `refresh(true)` checks every 3 s for a minute, so the
 * new state shows within seconds instead of at the next slow poll.
 */
@Injectable({ providedIn: 'root' })
export class TabbyStatusService implements OnDestroy {
    readonly status$ = new BehaviorSubject<TabbyStatus>({
        checked: false,
        running: false,
        health: { state: 'offline' },
        root: '',
        checkedAt: 0,
    });

    private readonly okIntervalMs = 30_000;
    private readonly backoffMs = [30_000, 60_000, 120_000, 300_000];
    private readonly fastIntervalMs = 3_000;
    private readonly fastWindowMs = 60_000;
    private backoffStep = 0;
    private fastUntil = 0;
    private timer: ReturnType<typeof setTimeout> | null = null;
    private inFlight: Promise<TabbyStatus> | null = null;
    private inFlightKey = '';

    constructor(
        private config: ConfigProviderService,
        private logger: LoggerService,
        private zone: NgZone,
    ) {
        this.schedule(0);
    }

    get current(): TabbyStatus {
        return this.status$.value;
    }

    /**
     * Check now. With `fast`, keep checking every few seconds for a minute
     * (after Start/Stop/Restart, while the state is changing).
     */
    refresh(fast = false): Promise<TabbyStatus> {
        if (fast) {
            this.fastUntil = Date.now() + this.fastWindowMs;
            this.backoffStep = 0;
        }
        return this.check().then(status => {
            this.schedule(this.nextDelay(status));
            return status;
        });
    }

    ngOnDestroy(): void {
        if (this.timer) {
            clearTimeout(this.timer);
        }
    }

    private check(): Promise<TabbyStatus> {
        const cfg = this.config.getProviderConfig('tabby');
        const key = `${String(cfg?.baseURL ?? '')}\n${String(cfg?.apiKey ?? '')}`;
        if (this.inFlight && this.inFlightKey === key) {
            return this.inFlight;
        }
        // None running, or one for settings changed since (its result would
        // show the old server): check with the current ones, after it.
        const previous = this.inFlight;
        const tracked: Promise<TabbyStatus> = (previous ? previous.catch(() => null).then(() => this.probe()) : this.probe())
            .finally(() => {
                if (this.inFlight === tracked) {
                    this.inFlight = null;
                }
            });
        this.inFlight = tracked;
        this.inFlightKey = key;
        return tracked;
    }

    private async probe(): Promise<TabbyStatus> {
        const cfg = this.config.getProviderConfig('tabby');
        const root = tabbyRootUrl(String(cfg?.baseURL || 'http://localhost:8080'));
        let health = await probeTabbyHealth(root, cfg?.apiKey, 2200);
        if (health.state === 'offline') {
            // fetch failed hard (CORS, proxy settings): ask again over Node's
            // http(s). Only a real HTTP reply counts; a port that accepts and
            // drops connections (an SSH forward to a stopped server, Docker's
            // proxy while the container loads) isn't Tabby running.
            health = await this.nodeProbe(root, cfg?.apiKey) ?? health;
        }
        const running = isTabbyUp(health);
        const status: TabbyStatus = { checked: true, running, health, root, checkedAt: Date.now() };
        const previous = this.status$.value;
        if (previous.running !== status.running || previous.health.state !== status.health.state) {
            this.logger.info('Tabby status changed', { running, state: health.state });
        }
        // Emit inside Angular's zone so bound views update.
        this.zone.run(() => this.status$.next(status));
        return status;
    }

    private nextDelay(status: TabbyStatus): number {
        if (Date.now() < this.fastUntil) {
            return this.fastIntervalMs;
        }
        if (status.running) {
            this.backoffStep = 0;
            return this.okIntervalMs;
        }
        const delay = this.backoffMs[Math.min(this.backoffStep, this.backoffMs.length - 1)];
        this.backoffStep = Math.min(this.backoffStep + 1, this.backoffMs.length - 1);
        return delay;
    }

    private schedule(delayMs: number): void {
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timer = setTimeout(() => {
            this.check()
                .catch(error => {
                    this.logger.warn('Tabby status check failed', { error: String(error) });
                    return this.status$.value;
                })
                .then(status => this.schedule(this.nextDelay(status)));
        }, delayMs);
    }

    /** The health check over Node's http(s): no CORS, and IPv6 hosts work. Null when nothing answered over HTTP. */
    private nodeProbe(root: string, token: string | undefined): Promise<TabbyHealth | null> {
        const nodeRequire = (window as any)?.require;
        let url: URL;
        try {
            url = new URL(`${root}/v1/health`);
        } catch {
            return Promise.resolve(null);
        }
        const lib = nodeRequire?.(url.protocol === 'https:' ? 'https' : 'http');
        if (!lib?.request) {
            return Promise.resolve(null);
        }
        return new Promise(resolve => {
            let settled = false;
            const finish = (value: TabbyHealth | null) => {
                if (!settled) {
                    settled = true;
                    resolve(value);
                }
            };
            const request = lib.request(url, { method: 'GET', headers: token ? { Authorization: `Bearer ${token}` } : {} }, (response: any) => {
                let body = '';
                response.setEncoding('utf8');
                response.on('data', (chunk: string) => {
                    if (body.length < 65_536) {
                        body += chunk;
                    }
                });
                response.on('end', () => {
                    let parsed: unknown = null;
                    try {
                        parsed = JSON.parse(body);
                    } catch {
                        parsed = null;
                    }
                    finish(interpretTabbyHealth(response.statusCode ?? 0, parsed, !!token));
                });
                response.on('error', () => finish(null));
            });
            request.setTimeout(2200, () => {
                request.destroy();
                finish(null);
            });
            request.on('error', () => finish(null));
            request.end();
        });
    }
}
