import { Component, NgZone, OnDestroy, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { AppService, ConfigService, PlatformService, ProfilesService, SplitTabComponent } from 'tlink-core';
import { ConfigProviderService } from '../../services/core/config-provider.service';
import { LoggerService } from '../../services/core/logger.service';
import { ToastService } from '../../services/core/toast.service';
import { TabbyStatusService } from '../../services/core/tabby-status.service';
import { isTabbyUp, probeTabbyHealth } from '../../utils/tabby-health.utils';
import {
    blockerFor,
    buildCheckScript,
    buildDockerRunCommand,
    buildWaitScript,
    checkWarnings,
    explainTabbyExit,
    parseWaitOutput,
    RemoteTabbyProgress,
    tabbyContainerDown,
    containerState,
    EXIT_MARKER,
    explainDockerFailure,
    gpuNeedsToolkit,
    gpuProblem,
    gpuSelectable,
    viaSh,
    hasStoppedContainer,
    isGpuFailure,
    isRemoteTabbyRunning,
    isStaleTabbyForward,
    parseExecOutput,
    parseRemoteCheck,
    recommendTabbyPlan,
    REMOTE_CHAT_MODELS,
    REMOTE_COMPLETION_MODELS,
    RemoteTabbyCheck,
    RemoteTabbyPlan,
    TABBY_FORWARD_DESCRIPTION,
    toolkitInstallCommand,
    withExitMarker,
} from '../../utils/remote-tabby-install.utils';

/** A connected SSH tab the installer can run commands through. */
interface SshTarget {
    id: string;
    title: string;
    host: string;
    profileId: string;
    tab: any;
}

type Phase = 'idle' | 'checking' | 'checked' | 'installing' | 'connecting' | 'waiting' | 'ready' | 'failed';

const LOG_LINES = 40;
const WAIT_LIMIT_MS = 30 * 60_000;

/**
 * "Install on a remote server" on the Self-hosted AI card.
 *
 * Works through an SSH tab that is already connected, so whatever
 * authentication that session used (password, key, jump host) carries over.
 * Commands run on separate exec channels of that session:
 *  1. a read-only check (OS, Docker, GPU, an existing "tabby" container),
 *  2. after the user confirms the exact command, `docker run` (or
 *     `docker start` for a stopped container),
 *  3. a local port forward localhost:<local> → server 127.0.0.1:<port>,
 *     added to the live session and saved in the SSH profile,
 *  4. waiting until Tabby answers through the forward.
 * Fixes that need sudo (installing Docker, the docker group) are typed into
 * the SSH tab for the user to review and run; nothing here uses sudo.
 */
@Component({
    selector: 'app-remote-tabby-install',
    templateUrl: './remote-tabby-install.component.html',
    styleUrls: ['./remote-tabby-install.component.scss'],
})
export class RemoteTabbyInstallComponent implements OnInit, OnDestroy {
    targets: SshTarget[] = [];
    targetId = '';
    remotePort = 8080;
    localPort = 18080;
    check: RemoteTabbyCheck | null = null;
    plan: RemoteTabbyPlan | null = null;
    phase: Phase = 'idle';
    statusText = '';
    error = '';
    log: string[] = [];
    forwardSaved = false;
    /** Replace an exited "tabby" container instead of starting it again. */
    reinstall = false;
    /** The last install failed on the GPU: the re-check plans for the CPU. */
    gpuFailed = false;
    readonly completionModels = REMOTE_COMPLETION_MODELS;
    readonly chatModels = REMOTE_CHAT_MODELS;
    private waitCancelled = false;
    private destroyed = false;
    private tabsSubscription?: Subscription;
    private targetsTimer?: ReturnType<typeof setInterval>;

    constructor(
        private app: AppService,
        private config: ConfigService,
        private platform: PlatformService,
        private profiles: ProfilesService,
        private aiConfig: ConfigProviderService,
        private logger: LoggerService,
        private toast: ToastService,
        private tabbyStatus: TabbyStatusService,
        private zone: NgZone,
    ) {}

    ngOnInit(): void {
        this.refreshTargets();
        // A tab opened or closed while this page is open.
        this.tabsSubscription = this.app.tabsChanged$.subscribe(() => this.refreshTargets());
        // An SSH session finishes connecting after its tab appears, with no
        // event to listen to: look again every 2 s (outside Angular, so it
        // only redraws when the list actually changes).
        this.zone.runOutsideAngular(() => {
            this.targetsTimer = setInterval(() => this.refreshTargets(), 2000);
        });
    }

    ngOnDestroy(): void {
        this.destroyed = true;
        this.waitCancelled = true;
        this.tabsSubscription?.unsubscribe();
        if (this.targetsTimer) {
            clearInterval(this.targetsTimer);
        }
    }

    get target(): SshTarget | undefined {
        return this.targets.find(t => t.id === this.targetId);
    }

    get busy(): boolean {
        return this.phase === 'checking' || this.phase === 'installing' || this.phase === 'connecting' || this.phase === 'waiting';
    }

    get blocker(): { message: string; fix: string } | null {
        return this.check ? blockerFor(this.check) : null;
    }

    /** Tabby answers, or its container is up (still loading): connect rather than install. */
    get alreadyRunning(): boolean {
        return !!this.check && (isRemoteTabbyRunning(this.check) || containerState(this.check) === 'running');
    }

    get stoppedContainer(): boolean {
        return !!this.check && !this.alreadyRunning && hasStoppedContainer(this.check);
    }

    /** A container a failed `docker run` created but never started. */
    get leftoverContainer(): boolean {
        return !!this.check && containerState(this.check) === 'created';
    }

    /** A crash-looping container: starting it again won't help, so it's replaced. */
    get crashingContainer(): boolean {
        return !!this.check && containerState(this.check) === 'restarting';
    }

    /** GPU present, but Docker can't use it until the NVIDIA Container Toolkit is installed. */
    get needsToolkit(): boolean {
        return !!this.check && gpuNeedsToolkit(this.check);
    }

    /** Why Docker can't use the GPU, other than the toolkit (driver not loaded, snap / rootless Docker). */
    get gpuIssue(): string | null {
        return this.check ? gpuProblem(this.check) : null;
    }

    /** GPU (CUDA) can be chosen. */
    get gpuSelectable(): boolean {
        return !!this.check && gpuSelectable(this.check);
    }

    get toolkitCommand(): string | null {
        return this.check ? toolkitInstallCommand(this.check) : null;
    }

    get localUrl(): string {
        return `http://localhost:${this.localPort}`;
    }

    get primaryActionLabel(): string {
        if (this.alreadyRunning) { return 'Connect to it'; }
        if (this.stoppedContainer && !this.reinstall) { return 'Start the existing container'; }
        if (this.stoppedContainer || this.leftoverContainer || this.crashingContainer) { return 'Replace the container and install'; }
        return 'Install Tabby';
    }

    /** The command Install will run, or the reason it can't be built. */
    get command(): { text: string; error: string } {
        if (this.alreadyRunning) { return { text: '', error: '' }; }
        if (this.stoppedContainer && !this.reinstall) { return { text: 'docker start tabby', error: '' }; }
        if (!this.plan) { return { text: '', error: '' }; }
        try {
            const replace = this.crashingContainer ? 'force' : this.stoppedContainer || this.leftoverContainer;
            return { text: buildDockerRunCommand({ ...this.plan, remotePort: this.remotePort }, replace), error: '' };
        } catch (error) {
            return { text: '', error: error instanceof Error ? error.message : String(error) };
        }
    }

    /**
     * Connected SSH tabs, one entry per server: split panes are looked into
     * (only real split tabs; other tabs can also have a getAllTabs()), and a
     * server open in several tabs, or through several profiles, is listed
     * once. The list only changes when the set of servers does, so an open
     * dropdown isn't disturbed.
     */
    refreshTargets(): void {
        const tabs: any[] = [];
        for (const tab of this.app.tabs as any[]) {
            tabs.push(...(tab instanceof SplitTabComponent ? tab.getAllTabs() : [tab]));
        }
        const byServer = new Map<string, SshTarget>();
        for (const tab of tabs) {
            if (!tab?.sshSession?.open || !tab.sshSession.ssh || tab.profile?.type !== 'ssh') {
                continue;
            }
            const host = String(tab.profile?.options?.host ?? '').trim();
            const profileId = String(tab.profile?.id ?? '');
            // user@host:port: servers behind one address on different ports
            // (rented GPU boxes, NAT'd VMs) are different servers.
            const port = Number(tab.profile?.options?.port) || 22;
            const user = String(tab.profile?.options?.user ?? '').trim();
            const key = host ? `host:${user}@${host.toLowerCase()}:${port}` : `profile:${profileId}`;
            if (!byServer.has(key)) {
                byServer.set(key, {
                    id: key,
                    title: String(tab.title || tab.profile?.name || host || 'SSH'),
                    host,
                    profileId,
                    tab,
                });
            }
        }
        const targets = [...byServer.values()];
        const unchanged = targets.length === this.targets.length
            && targets.every((target, i) => target.id === this.targets[i].id && target.tab === this.targets[i].tab);
        if (unchanged) {
            return;
        }
        this.zone.run(() => {
            const previousTab = this.target?.tab;
            this.targets = targets;
            if (!this.target) {
                // The selected server disconnected (or nothing was selected yet).
                this.targetId = this.targets[0]?.id ?? '';
                if (!this.busy) {
                    this.resetCheck();
                }
            } else if (previousTab && this.target.tab !== previousTab && !this.busy) {
                // Same server, other session: the check came from the old one.
                this.resetCheck();
            }
        });
    }

    onTargetChange(): void {
        this.resetCheck();
    }

    private resetCheck(): void {
        this.check = null;
        this.plan = null;
        this.phase = 'idle';
        this.statusText = '';
        this.error = '';
        this.log = [];
    }

    /** e.g. "Ubuntu 22.04.4 LTS (Linux x86_64), 62 GB RAM, 410 GB free" */
    systemSummary(): string {
        const check = this.check;
        if (!check) { return ''; }
        const name = check.distro ? `${check.distro} (${check.os || 'unknown'})` : (check.os || 'unknown');
        const parts = [name];
        if (check.memoryMiB) { parts.push(`${(check.memoryMiB / 1024).toFixed(0)} GB RAM`); }
        if (check.diskFreeMiB) { parts.push(`${(check.diskFreeMiB / 1024).toFixed(0)} GB free`); }
        return parts.join(', ');
    }

    get warnings(): string[] {
        return this.check ? checkWarnings(this.check, this.alreadyRunning || this.stoppedContainer ? null : this.plan) : [];
    }

    dockerSummary(): string {
        const check = this.check;
        if (!check) { return ''; }
        if (check.docker === 'missing') { return 'not installed'; }
        const version = check.dockerVersion.replace(/^Docker version\s*/i, '').replace(/,.*$/, '');
        if (check.docker === 'stopped') { return `${version || 'installed'}, but its service isn't running`; }
        return check.docker === 'denied' ? `${version || 'installed'}, but your user can't use it without sudo` : (version || 'installed');
    }

    gpuSummary(): string {
        const gpus = this.check?.gpus ?? [];
        if (!gpus.length) {
            const onBus = this.check?.nvidiaPciDrivers.length ?? 0;
            if (onBus) {
                return `${onBus === 1 ? 'an NVIDIA GPU' : `${onBus} NVIDIA GPUs`}, but the NVIDIA driver isn't working (see below); this plan uses the CPU`;
            }
            return 'no NVIDIA GPU found: Tabby will run on the CPU (slow; small models)';
        }
        const names = gpus.map(gpu => `${gpu.name}${gpu.memoryMiB ? ` (${(gpu.memoryMiB / 1024).toFixed(0)} GB)` : ''}`).join(', ');
        if (this.needsToolkit) { return `${names}, but Docker can't use it yet (no NVIDIA Container Toolkit)`; }
        if (this.gpuIssue) { return `${names}, but Docker can't use it (see below)`; }
        if (this.gpuFailed) { return `${names}, but the last GPU start failed (see above); this plan uses the CPU`; }
        return names;
    }

    containerSummary(): string {
        const check = this.check;
        if (!check) { return ''; }
        if (isRemoteTabbyRunning(check)) {
            return `running and answering on port ${this.remotePort}${check.container ? ` (${check.container})` : ''}`;
        }
        switch (containerState(check)) {
            case 'running': return `container running (${check.container}), not answering on port ${this.remotePort} yet: it may still be loading models`;
            case 'created': return 'a "tabby" container from a failed install (never started); Install replaces it';
            case 'restarting': return `crashing: Docker keeps restarting it (${check.container}); Replace removes it and installs again`;
            case 'exited': return `stopped container (${check.container})`;
            default: return 'not installed';
        }
    }

    /** With `keepMessages`, the last error and log stay (re-check after a failed install). */
    async runCheck(keepMessages = false): Promise<void> {
        const error = this.error;
        const log = this.log;
        this.resetCheck();
        if (keepMessages) {
            this.error = error;
            this.log = log;
        } else {
            this.gpuFailed = false;
        }
        this.reinstall = false;
        const target = this.target;
        if (!target) {
            return;
        }
        this.phase = 'checking';
        this.statusText = 'Checking the server…';
        try {
            const { output, code } = await this.exec(target, buildCheckScript(this.remotePort), 30_000);
            if (!this.isSelected(target)) {
                return;
            }
            if (code === null) {
                throw new Error(`The check didn't finish.${output ? ` Output: ${output.slice(-300)}` : ''}`);
            }
            this.check = parseRemoteCheck(output);
            // An existing container keeps the port it was started with.
            if (this.check.containerPort && this.check.container) {
                this.remotePort = this.check.containerPort;
            }
            this.plan = recommendTabbyPlan(this.check, this.remotePort);
            if (this.gpuFailed && this.plan.device === 'cuda') {
                // The GPU looked usable but failed: plan for the CPU so the next
                // click works; GPU stays selectable for a retry after a fix.
                this.plan = recommendTabbyPlan({ ...this.check, gpus: [] }, this.remotePort);
            }
            this.phase = keepMessages && error ? 'failed' : 'checked';
            this.statusText = '';
        } catch (error) {
            this.fail(error);
        }
    }

    /** Exited container: replace it with the settings above instead of starting it. */
    async reinstallContainer(): Promise<void> {
        this.reinstall = true;
        await this.install();
    }

    /** `target` is still the selected server, on the same session. */
    private isSelected(target: SshTarget): boolean {
        return this.target?.id === target.id && this.target.tab === target.tab;
    }

    async install(): Promise<void> {
        const target = this.target;
        if (!target || !this.check || this.blocker) {
            return;
        }
        const { text: command, error } = this.command;
        if (error) {
            this.error = error;
            return;
        }
        this.error = '';
        this.log = [];
        if (command) {
            const confirmed = await this.confirm(
                `Run this on ${target.title}?`,
                [
                    `Server: ${target.host || target.title}`,
                    '',
                    command,
                    '',
                    command.startsWith('docker start')
                        ? 'Starts the Tabby container that is already on the server.'
                        : `${command.startsWith('docker rm -f') ? 'Removes the crashing "tabby" container, then downloads' : command.startsWith('docker rm') ? 'Removes the stopped "tabby" container, then downloads' : 'Downloads'} the Tabby image (a few GB) and starts it. Tabby listens only on the server's 127.0.0.1:${this.remotePort}.`,
                ].join('\n'),
                command.startsWith('docker start') ? 'Start' : 'Install',
            );
            if (!confirmed) {
                this.reinstall = false;
                return;
            }
            // The dialog is async: the selection can change, or the session
            // drop, while it's open. Never run the command anywhere else.
            if (!this.isSelected(target) || !target.tab.sshSession?.open) {
                this.resetCheck();
                this.error = `${target.title} is no longer the selected, connected server, so nothing was run. Check the server again.`;
                return;
            }
            this.phase = 'installing';
            this.statusText = command.startsWith('docker start')
                ? 'Starting the existing container…'
                : 'Downloading the Tabby image and starting the container (the first time takes a few minutes)…';
            try {
                // An image pull can take long; this is a limit on silence, not on the whole run.
                const { output, code } = await this.exec(target, command, 10 * 60_000, text => this.appendLog(text));
                if (code !== 0) {
                    this.phase = 'failed';
                    this.statusText = '';
                    this.error = explainDockerFailure(output);
                    this.gpuFailed = this.plan?.device === 'cuda' && isGpuFailure(output);
                    // Show what the failure left behind (often a created but
                    // never started container) and what can be fixed.
                    await this.runCheck(true);
                    return;
                }
            } catch (failure) {
                this.fail(failure);
                return;
            }
        }
        await this.connectAndWait(target);
    }

    stopWaiting(): void {
        this.waitCancelled = true;
    }

    private async connectAndWait(target: SshTarget): Promise<void> {
        const localPort = Number(this.localPort);
        if (!Number.isInteger(localPort) || localPort < 1024 || localPort > 65535) {
            this.fail(new Error('The local port must be a whole number from 1024 to 65535.'));
            return;
        }
        this.phase = 'connecting';
        this.error = '';
        this.statusText = `Forwarding localhost:${this.localPort} to the server's port ${this.remotePort}…`;
        try {
            await this.ensureForward(target);
        } catch (error) {
            this.fail(error);
            return;
        }

        this.phase = 'waiting';
        this.statusText = 'Waiting for Tabby to answer. The first start downloads the models, which can take several minutes.';
        this.waitCancelled = false;
        const deadline = Date.now() + WAIT_LIMIT_MS;
        let restartsAtStart: number | null = null;
        let forwardMisses = 0;
        while (!this.waitCancelled && !this.destroyed && Date.now() < deadline) {
            if (!target.tab.sshSession?.open) {
                this.fail(new Error('The SSH session closed while waiting. Tabby may still be starting on the server: reconnect, then Check again.'));
                return;
            }
            // Ask the server first: the container's state, Tabby's health
            // there, and its latest output.
            let progress: RemoteTabbyProgress | null = null;
            try {
                progress = parseWaitOutput((await this.exec(target, buildWaitScript(this.remotePort, LOG_LINES), 20_000)).output);
            } catch {
                // No answer this round: fall back to asking through the forward.
            }
            if (progress) {
                const latest = progress;
                restartsAtStart ??= latest.restarts;
                this.zone.run(() => { this.log = latest.log.slice(-LOG_LINES); });
                if (tabbyContainerDown(latest, restartsAtStart)) {
                    this.zone.run(() => {
                        this.phase = 'failed';
                        this.statusText = '';
                        this.error = explainTabbyExit(latest);
                    });
                    this.logger.warn('Remote Tabby container stopped while starting', { status: latest.status, exitCode: latest.exitCode, restarts: latest.restarts });
                    return;
                }
                // Not listening on the server yet: leave the forward alone,
                // whose connections the server would refuse.
                if (latest.health !== null && !isRemoteTabbyRunning({ health: latest.health })) {
                    await new Promise(resolve => setTimeout(resolve, 5000));
                    continue;
                }
            }
            const health = await probeTabbyHealth(this.localUrl, undefined, 4000);
            if (isTabbyUp(health)) {
                this.zone.run(() => {
                    this.phase = 'ready';
                    this.statusText = '';
                });
                void this.tabbyStatus.refresh();
                this.toast.success(`Tabby is running on ${target.title} and reachable at ${this.localUrl}.`);
                return;
            }
            // Tabby answers on the server, but not through the forward.
            if (progress?.health && ++forwardMisses >= 3) {
                this.zone.run(() => {
                    this.phase = 'failed';
                    this.statusText = '';
                    this.error = `Tabby answers on the server's port ${this.remotePort}, but not through localhost:${this.localPort}. Check the forward in the SSH tab's port forwarding (and that the server allows TCP forwarding), then Connect again.`;
                });
                return;
            }
            await new Promise(resolve => setTimeout(resolve, 5000));
        }
        this.zone.run(() => {
            if (this.waitCancelled) {
                this.phase = 'checked';
                this.statusText = 'Stopped waiting. Tabby keeps starting on the server; use Check again to see where it is.';
            } else if (!this.destroyed) {
                this.phase = 'failed';
                this.statusText = '';
                this.error = `Tabby didn't answer within ${WAIT_LIMIT_MS / 60_000} minutes. The log above shows its latest output.`;
            }
        });
    }

    /** localhost:<localPort> → server 127.0.0.1:<remotePort>, live and in the SSH profile. */
    private async ensureForward(target: SshTarget): Promise<void> {
        const session = target.tab.sshSession;
        if (!session?.open) {
            throw new Error('The SSH session is closed. Reconnect it, then Refresh.');
        }
        const matches = (fw: any) => String(fw.type) === 'Local' && Number(fw.port) === this.localPort && Number(fw.targetPort) === this.remotePort;
        // An earlier Tabby forward on the same local port, or to a server
        // port Tabby has left, would keep the new one from listening.
        const stale = (session.forwardedPorts ?? []).filter((fw: any) => isStaleTabbyForward(fw, this.localPort, this.remotePort));
        for (const fw of stale) {
            await session.removePortForward(fw);
        }
        if (!(session.forwardedPorts ?? []).some(matches)) {
            const { ForwardedPort } = (window as any).nodeRequire('tlink-ssh');
            const forward = Object.assign(new ForwardedPort(), {
                type: 'Local',
                host: '127.0.0.1',
                port: this.localPort,
                targetAddress: '127.0.0.1',
                targetPort: this.remotePort,
                description: TABBY_FORWARD_DESCRIPTION,
            });
            try {
                await session.addPortForward(forward);
            } catch (error) {
                if (/EADDRINUSE/i.test(String(error))) {
                    throw new Error(`Local port ${this.localPort} is already in use on this Mac. Pick another local port.`);
                }
                throw error;
            }
        }
        this.forwardSaved = await this.saveForwardToProfile(target.profileId);
    }

    /** Saved profiles only; a quick-connect session keeps the forward until it disconnects. */
    private async saveForwardToProfile(profileId: string): Promise<boolean> {
        const stored = (await this.profiles.getProfiles({ includeBuiltin: false, clone: true })).find(p => p.id === profileId);
        if (!stored) {
            return false;
        }
        const options: any = stored.options ?? {};
        const saved: any[] = Array.isArray(options.forwardedPorts) ? options.forwardedPorts : [];
        // Replaced like the live one, or it comes back on the next connect.
        const forwards = saved.filter(fw => !isStaleTabbyForward(fw, this.localPort, this.remotePort));
        const exists = forwards.some(fw => String(fw.type) === 'Local' && Number(fw.port) === this.localPort && Number(fw.targetPort) === this.remotePort);
        if (!exists || forwards.length !== saved.length) {
            options.forwardedPorts = exists ? forwards : [...forwards, {
                type: 'Local',
                host: '127.0.0.1',
                port: this.localPort,
                targetAddress: '127.0.0.1',
                targetPort: this.remotePort,
                description: TABBY_FORWARD_DESCRIPTION,
            }];
            stored.options = options;
            await this.profiles.writeProfile(stored);
            await this.config.save();
        }
        return true;
    }

    /** Switch the AI Assistant's Tabby provider to the forwarded URL (asks first). */
    async useForTabby(): Promise<void> {
        const current: any = this.aiConfig.getProviderConfig('tabby') ?? {};
        const confirmed = await this.confirm(
            `Use ${this.localUrl} for Tabby?`,
            [
                `The Tabby URL changes from ${current.baseURL || 'http://localhost:8080'} to ${this.localUrl}.`,
                current.apiKey ? 'The current API token belongs to the old server, so it is cleared. Paste the new server\'s token under Providers → Tabby.' : 'Paste the new server\'s token under Providers → Tabby.',
            ].join('\n'),
            'Switch',
        );
        if (!confirmed) {
            return;
        }
        this.aiConfig.setProviderConfig('tabby', { ...current, name: 'tabby', baseURL: this.localUrl, apiKey: '' });
        void this.tabbyStatus.refresh(true);
        this.toast.success(`Tabby now uses ${this.localUrl}. Add its API token under Providers → Tabby.`);
    }

    async openTabbyPage(): Promise<void> {
        try {
            const shell = (window as any).require?.('electron')?.shell;
            if (shell?.openExternal) {
                await shell.openExternal(this.localUrl);
                return;
            }
            window.open(this.localUrl, '_blank', 'noopener');
        } catch (error) {
            this.logger.error('Failed to open the remote Tabby page', error);
        }
    }

    /**
     * Type a command into the SSH tab (no Enter) for the user to review and
     * run. When the tab shows a full-screen program (vim, less, top…: the
     * alternate screen), the keystrokes would go to that program instead of
     * the shell, and in vim's normal mode they are editing commands, so ask
     * first. tmux and screen look the same, hence a question, not a refusal.
     */
    async sendToTerminal(command: string): Promise<void> {
        const target = this.target;
        const tab = target?.tab;
        if (!target || !tab) {
            return;
        }
        // fullScreenProgramActive: tracked by the tab even when "Disable alternate screen" strips the switch.
        if ((tab as any).fullScreenProgramActive === true || (tab as any).frontend?.xterm?.buffer?.active?.type === 'alternate') {
            const result = await this.platform.showMessageBox({
                type: 'warning',
                message: `${target.title} is showing a full-screen program`,
                detail: [
                    'An editor, pager or monitor (vim, less, top…) is open in that SSH tab, so the command would be typed into that program instead of the shell. In vim that can change the open file.',
                    'Leave the program first, or use Copy. If the tab is in tmux or screen at a shell prompt, typing it is fine.',
                    '',
                    command,
                ].join('\n'),
                buttons: ['Cancel', 'Type it anyway'],
                defaultId: 0,
                cancelId: 0,
            });
            // The dialog is async: never type into a tab that is no longer the selected server's.
            if (result.response !== 1 || !this.isSelected(target)) {
                return;
            }
        }
        const parent = this.app.getParentTab(tab) ?? tab;
        this.app.selectTab(parent);
        if (parent !== tab && typeof parent.focus === 'function') {
            parent.focus(tab);
        }
        tab.sendInput(command);
        this.toast.info('The command is typed in the SSH tab. Review it and press Enter there, then Check again.');
    }

    copy(text: string): void {
        this.platform.setClipboard({ text });
        this.toast.success('Copied');
    }

    /**
     * Run a command on `target`'s server over a new exec channel of its SSH
     * session (always that target's: the selection can change meanwhile).
     * Run under sh, whatever the login shell is. `idleMs` is a limit on
     * silence: output restarts it.
     */
    private async exec(target: SshTarget, command: string, idleMs: number, onData?: (text: string) => void): Promise<{ output: string; code: number | null }> {
        const session = target.tab?.sshSession;
        const ssh = session?.ssh;
        if (!session?.open || typeof ssh?.openSessionChannel !== 'function') {
            throw new Error('The SSH session is closed. Reconnect it, then Refresh.');
        }
        const channel = await Promise.race([
            ssh.openSessionChannel().then((opened: any) => ssh.activateChannel(opened)),
            new Promise((_, reject) => setTimeout(() => reject(new Error('The server didn\'t open a channel within 20 s.')), 20_000)),
        ]) as any;
        const decoder = new TextDecoder();
        let raw = '';
        return new Promise((resolve, reject) => {
            const subscriptions: { unsubscribe: () => void }[] = [];
            let settled = false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const finish = (error?: unknown) => {
                if (settled) { return; }
                settled = true;
                clearTimeout(timer);
                subscriptions.forEach(s => s.unsubscribe());
                channel.close().catch(() => null);
                if (error) {
                    reject(error);
                } else {
                    resolve(parseExecOutput(raw + decoder.decode()));
                }
            };
            const armTimer = () => {
                clearTimeout(timer);
                timer = setTimeout(() => finish(new Error(`No output from the server for ${Math.round(idleMs / 1000)} s.`)), idleMs);
            };
            const onChunk = (bytes: Uint8Array) => {
                const text = decoder.decode(bytes, { stream: true });
                raw += text;
                armTimer();
                if (onData) {
                    this.zone.run(() => onData(text));
                }
            };
            subscriptions.push(channel.data$.subscribe(onChunk));
            subscriptions.push(channel.extendedData$.subscribe(([, bytes]: [number, Uint8Array]) => onChunk(bytes)));
            // On a dropped connection the channel completes without a close event.
            subscriptions.push(channel.closed$.subscribe({
                next: () => finish(),
                complete: () => finish(session.open ? undefined : new Error('The SSH session closed. Reconnect it, then Check again.')),
            }));
            armTimer();
            channel.requestExec(viaSh(withExitMarker(command))).catch((error: unknown) => finish(error));
        });
    }

    private appendLog(text: string): void {
        const lines = text.replace(/\r/g, '\n').split('\n')
            .map(line => line.trimEnd())
            .filter(line => line && !line.startsWith(EXIT_MARKER));
        this.log = [...this.log, ...lines].slice(-LOG_LINES);
    }

    private async confirm(message: string, detail: string, action: string): Promise<boolean> {
        const result = await this.platform.showMessageBox({
            type: 'warning',
            message,
            detail,
            buttons: [action, 'Cancel'],
            defaultId: 0,
            cancelId: 1,
        });
        return result.response === 0;
    }

    private fail(error: unknown): void {
        this.zone.run(() => {
            this.phase = 'failed';
            this.statusText = '';
            this.error = error instanceof Error ? error.message : String(error);
        });
        this.logger.warn('Remote Tabby install step failed', { error: String(error) });
    }
}
