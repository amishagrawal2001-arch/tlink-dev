import { Injectable, NgZone, OnDestroy } from '@angular/core';
import { BehaviorSubject } from 'rxjs';
import { ConfigProviderService } from './config-provider.service';
import { LoggerService } from './logger.service';
import { isTabbyUp, probeTabbyHealth, TabbyHealth, tabbyRootUrl } from '../../utils/tabby-health.utils';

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
 * and the Tabby Server settings card, so both change together.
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
        if (!this.inFlight) {
            this.inFlight = this.probe().finally(() => { this.inFlight = null; });
        }
        return this.inFlight;
    }

    private async probe(): Promise<TabbyStatus> {
        const cfg = this.config.getProviderConfig('tabby');
        const root = tabbyRootUrl(String(cfg?.baseURL || 'http://localhost:8080'));
        let health = await probeTabbyHealth(root, cfg?.apiKey, 2200);
        let running = isTabbyUp(health);
        if (health.state === 'offline' && await this.portAccepts(root)) {
            // The HTTP probe failed hard (proxy, TLS) but something accepts
            // connections on the port: show running rather than a false "stopped".
            running = true;
            health = { state: 'ok' };
        }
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

    private portAccepts(root: string): Promise<boolean> {
        let host = '127.0.0.1';
        let port = 8080;
        try {
            const url = new URL(root);
            host = url.hostname || host;
            port = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
        } catch {
            return Promise.resolve(false);
        }
        const net = (window as any)?.require?.('net');
        if (!net?.createConnection || !Number.isFinite(port) || port <= 0) {
            return Promise.resolve(false);
        }
        return new Promise(resolve => {
            let settled = false;
            const socket = net.createConnection({ host, port });
            const finish = (ok: boolean) => {
                if (settled) { return; }
                settled = true;
                try { socket.destroy(); } catch { /* already closed */ }
                resolve(ok);
            };
            socket.setTimeout(2200);
            socket.once('connect', () => finish(true));
            socket.once('timeout', () => finish(false));
            socket.once('error', () => finish(false));
            socket.once('close', () => finish(false));
        });
    }
}
