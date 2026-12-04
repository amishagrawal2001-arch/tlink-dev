import { Component, ViewEncapsulation, OnInit, Input, inject } from '@angular/core';
import { BaseProviderConfig } from '../../shared/base-provider-config';
import { OllamaModelService, OllamaModel, ModelPullProgress } from '../../../../services/ollama/ollama-model.service';

/**
 * Ollama (local) provider card body. Owns both the normal provider
 * config fields and the Ollama-only "Model Management" section
 * (install / pull / delete / start-stop daemon).
 */
@Component({
    selector: 'app-ollama-config',
    templateUrl: './ollama-config.component.html',
    encapsulation: ViewEncapsulation.None,
})
export class OllamaConfigComponent extends BaseProviderConfig implements OnInit {
    /** True when the Ollama server was reachable the last time the shell
     *  checked — drives the online/offline pill in Model Management. */
    @Input() isOnline = false;

    ollamaModels: OllamaModel[] = [];
    ollamaModelLoading = false;
    ollamaModelPulling: { [modelName: string]: boolean } = {};
    ollamaModelProgress: { [modelName: string]: ModelPullProgress } = {};
    newModelName = '';
    showModelManager = false;

    /** Curated short-list — stays small on purpose; free-text pull
     *  below covers anything else. */
    readonly recommendedOllamaModels: { name: string; size: string; description: string }[] = [
        { name: 'qwen2.5-coder:3b',  size: '~2 GB',  description: 'Small code/terminal assistant. App default — fast, good at shell commands.' },
        { name: 'qwen2.5-coder:7b',  size: '~4.7 GB', description: 'Stronger reasoning. Still runs on 16 GB RAM machines.' },
        { name: 'llama3.1:8b',       size: '~4.7 GB', description: 'General-purpose, strong at explanation. Good second model.' },
        { name: 'mistral:7b',        size: '~4.1 GB', description: 'Balanced general model, popular baseline.' },
        { name: 'phi3.5:3.8b',       size: '~2.2 GB', description: 'Tiny but sharp at Q&A and short-form tasks.' },
    ];

    private ollamaModelService = inject(OllamaModelService);

    ngOnInit(): void {
        if (this.isOnline) {
            this.loadOllamaModels();
        }
    }

    isOllamaModelKnown(name: string | undefined): boolean {
        if (!name) return false;
        return this.ollamaModels.some(model => model.name === name);
    }

    isOllamaModelInstalled(name: string): boolean {
        return this.ollamaModels.some(m => m.name === name);
    }

    /** Return only the currently active Ollama model (if one is selected),
     *  matching the monolith's getActiveOllamaModels() behaviour. */
    getActiveOllamaModels(): OllamaModel[] {
        const activeName = this.config?.model;
        if (!activeName) {
            return this.ollamaModels;
        }
        return this.ollamaModels.filter(m => m.name === activeName);
    }

    async loadOllamaModels(): Promise<void> {
        if (!this.isOnline) {
            return;
        }
        try {
            this.ollamaModelLoading = true;
            const baseURL = this.config?.baseURL || 'http://localhost:11434';
            this.ollamaModelService.setBaseURL(baseURL);
            this.ollamaModels = await this.ollamaModelService.getInstalledModels();
            this.logger.info('Ollama models loaded', { count: this.ollamaModels.length });
            this.ensureOllamaModelSelected();
        } catch (error) {
            this.logger.error('Failed to load Ollama models', error);
            this.toast.error('Failed to load Ollama models');
        } finally {
            this.ollamaModelLoading = false;
        }
    }

    private ensureOllamaModelSelected(): void {
        if (!this.config || this.ollamaModels.length === 0) {
            return;
        }
        const current = (this.config.model || '').trim();
        const isLegacyDefault = !current || current === 'llama3.1';
        if (isLegacyDefault && !this.isOllamaModelKnown(current)) {
            const nextModel = this.ollamaModels[0].name;
            this.config.model = nextModel;
            this.cfgService.setProviderConfig('ollama', this.config);
            this.logger.info('Auto-selected Ollama model', { model: nextModel });
        }
    }

    pullRecommendedOllamaModel(name: string): void {
        if (!name) { return; }
        if (this.isOllamaModelInstalled(name)) {
            this.toast.success(`${name} is already installed.`);
            return;
        }
        if (this.ollamaModelPulling[name]) { return; }
        this.newModelName = name;
        this.pullOllamaModel();
    }

    async pullOllamaModel(): Promise<void> {
        if (!this.newModelName.trim()) {
            this.toast.error('Please enter a model name');
            return;
        }
        const modelName = this.newModelName.trim();
        this.ollamaModelPulling[modelName] = true;
        this.ollamaModelProgress[modelName] = {
            model: modelName,
            status: 'pulling',
            message: 'Starting download...',
            progress: 0,
        };
        try {
            const baseURL = this.config?.baseURL || 'http://localhost:11434';
            this.ollamaModelService.setBaseURL(baseURL);
            this.ollamaModelService.pullModel(modelName).subscribe({
                next: (progress) => {
                    this.ollamaModelProgress[modelName] = progress;
                    if (progress.progress !== undefined && progress.progress > 0) {
                        this.logger.debug('Model pull progress', {
                            model: modelName,
                            progress: progress.progress,
                            status: progress.status,
                            message: progress.message,
                        });
                    }
                },
                complete: () => {
                    this.ollamaModelPulling[modelName] = false;
                    setTimeout(() => {
                        delete this.ollamaModelProgress[modelName];
                    }, 2000);
                    this.toast.success(`Model "${modelName}" downloaded successfully`);
                    this.newModelName = '';
                    this.loadOllamaModels();
                },
                error: (error) => {
                    this.ollamaModelPulling[modelName] = false;
                    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
                    this.toast.error(`Failed to download model: ${errorMessage}`);
                    this.logger.error('Model pull failed', { model: modelName, error });
                    delete this.ollamaModelProgress[modelName];
                },
            });
        } catch (error) {
            this.ollamaModelPulling[modelName] = false;
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            this.toast.error(`Failed to start model download: ${errorMessage}`);
            this.logger.error('Failed to start model pull', { model: modelName, error });
            delete this.ollamaModelProgress[modelName];
        }
    }

    isAnyModelPulling(): boolean {
        return Object.values(this.ollamaModelPulling).some(pulling => pulling === true);
    }

    getPullingModelName(): string | null {
        for (const [modelName, isPulling] of Object.entries(this.ollamaModelPulling)) {
            if (isPulling) { return modelName; }
        }
        return null;
    }

    async deleteOllamaModel(modelName: string): Promise<void> {
        if (!confirm(`Are you sure you want to delete model "${modelName}"? This cannot be undone.`)) {
            return;
        }
        try {
            const baseURL = this.config?.baseURL || 'http://localhost:11434';
            this.ollamaModelService.setBaseURL(baseURL);
            await this.ollamaModelService.deleteModel(modelName);
            this.toast.success(`Model "${modelName}" deleted successfully`);
            await this.loadOllamaModels();
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : 'Unknown error';
            this.toast.error(`Failed to delete model: ${errorMessage}`);
            this.logger.error('Failed to delete model', { model: modelName, error });
        }
    }

    useOllamaModel(modelName: string): void {
        if (this.config) {
            this.config.model = modelName;
            this.saveConfig('Ollama (Local)');
            this.toast.success(`Switched to model "${modelName}"`);
        }
    }

    formatModelSize(bytes: number): string {
        return this.ollamaModelService.formatModelSize(bytes);
    }

    toggleModelManager(): void {
        this.showModelManager = !this.showModelManager;
        if (this.showModelManager) {
            this.loadOllamaModels();
        }
    }

    /** Start Ollama via platform-specific launch candidates (brew, systemctl, /Applications). */
    async startOllama(event?: Event): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        try {
            const win: any = window as any;
            const shell = win?.electron?.shell || win?.require?.('electron')?.shell;
            const fs = win?.require?.('fs');
            const platform = win?.process?.platform;
            const childProcess = win?.require?.('child_process');
            if (!childProcess?.exec) {
                this.toast.error('Unable to start Ollama from here. Please launch it manually.');
                return;
            }
            type Launcher = { kind: string; cmd: string; requires?: () => boolean };
            const candidates: Launcher[] = [];
            if (platform === 'darwin') {
                candidates.push({
                    kind: 'brew services start ollama',
                    cmd: '/opt/homebrew/bin/brew services start ollama 2>/dev/null || /usr/local/bin/brew services start ollama',
                    requires: () => !!fs?.existsSync && (fs.existsSync('/opt/homebrew/bin/ollama') || fs.existsSync('/usr/local/bin/ollama')),
                });
                candidates.push({
                    kind: 'ollama serve (Homebrew)',
                    cmd: 'nohup /opt/homebrew/bin/ollama serve >/tmp/ollama.log 2>&1 & disown',
                    requires: () => !!fs?.existsSync && fs.existsSync('/opt/homebrew/bin/ollama'),
                });
                candidates.push({
                    kind: 'ollama serve (/usr/local)',
                    cmd: 'nohup /usr/local/bin/ollama serve >/tmp/ollama.log 2>&1 & disown',
                    requires: () => !!fs?.existsSync && fs.existsSync('/usr/local/bin/ollama'),
                });
                candidates.push({
                    kind: '/Applications/Ollama.app',
                    cmd: 'open -gj -a Ollama',
                    requires: () => !!fs?.existsSync && fs.existsSync('/Applications/Ollama.app'),
                });
            } else if (platform === 'linux') {
                candidates.push({ kind: 'systemctl --user start ollama', cmd: 'systemctl --user start ollama 2>/dev/null || systemctl start ollama' });
                candidates.push({ kind: 'ollama serve', cmd: 'nohup ollama serve >/tmp/ollama.log 2>&1 & disown' });
            } else if (platform === 'win32') {
                candidates.push({ kind: 'ollama (Windows)', cmd: 'start "" "ollama.exe"' });
            }
            const runnable = candidates.filter(c => !c.requires || c.requires());
            if (runnable.length === 0) {
                if (shell?.openExternal) {
                    await shell.openExternal('https://ollama.com/download');
                }
                this.toast.error('Ollama is not installed. Opened ollama.com/download — install it, then come back and click Start again.');
                return;
            }
            for (const launcher of runnable) {
                const ok = await new Promise<boolean>(resolve => {
                    childProcess.exec(launcher.cmd, { timeout: 8000 }, (err: any) => resolve(!err));
                });
                if (ok) {
                    this.toast.success(`Starting Ollama (${launcher.kind})…`);
                    this.refreshStatus.emit();
                    return;
                }
                this.logger.warn('Ollama start candidate failed', { kind: launcher.kind });
            }
            this.toast.error('None of the Ollama launch paths worked. Try starting it manually with `ollama serve` and check /tmp/ollama.log.');
        } catch (error) {
            this.logger.error('Failed to start Ollama', error);
            this.toast.error('Unable to start Ollama. Please launch it manually.');
        }
    }

    async stopOllama(event?: Event): Promise<void> {
        if (event) {
            event.preventDefault();
            event.stopPropagation();
        }
        try {
            const win: any = window as any;
            const platform = win?.process?.platform;
            const childProcess = win?.require?.('child_process');
            if (!childProcess?.exec) {
                this.toast.error('Unable to stop Ollama from here. Please stop it manually.');
                return;
            }
            let cmd: string;
            if (platform === 'darwin') {
                cmd = '/opt/homebrew/bin/brew services stop ollama 2>/dev/null || /usr/local/bin/brew services stop ollama 2>/dev/null || pkill -f "ollama serve"';
            } else if (platform === 'linux') {
                cmd = 'systemctl --user stop ollama 2>/dev/null || systemctl stop ollama 2>/dev/null || pkill -f "ollama serve"';
            } else if (platform === 'win32') {
                cmd = 'taskkill /IM ollama.exe /F';
            } else {
                this.toast.error('Unsupported platform for automated stop.');
                return;
            }
            const ok = await new Promise<boolean>(resolve => {
                childProcess.exec(cmd, { timeout: 8000 }, (err: any) => resolve(!err));
            });
            if (ok) {
                this.toast.success('Stopped Ollama.');
            } else {
                this.toast.warning('Ollama was not running (or already stopped).');
            }
            this.refreshStatus.emit();
        } catch (error) {
            this.logger.error('Failed to stop Ollama', error);
            this.toast.error('Unable to stop Ollama. Try `pkill -f "ollama serve"` in a terminal.');
        }
    }

    async testConnection(): Promise<void> {
        const baseURL = (this.config?.baseURL || 'http://localhost:11434/v1').replace(/\/+$/, '');
        if (!baseURL) {
            this.toast.error(this.t?.providers?.baseURL + ': ' + this.t?.providers?.testError);
            this.connectionTestResult = { ok: false, message: 'Base URL is required' };
            return;
        }
        this.connectionTestLoading = true;
        this.connectionTestResult = undefined;
        try {
            // Ollama exposes OpenAI-compatible `/v1/models` as well as its native `/api/tags`;
            // probe whichever matches the configured base URL.
            const url = (!/\/v1(\/|$)/.test(baseURL) && !baseURL.endsWith('/models'))
                ? `${baseURL}/api/tags`
                : (baseURL.endsWith('/models') ? baseURL : `${baseURL}/models`);
            const response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(5000) });
            if (response.ok) {
                this.toast.success(`Ollama (Local): ${this.t?.providers?.testSuccess || 'Connected'}`);
                this.connectionTestResult = { ok: true, message: `Reached Ollama (Local) at ${baseURL}` };
                this.refreshStatus.emit();
            } else {
                this.toast.error(`${this.t?.providers?.testFail}: ${response.status}`);
                this.connectionTestResult = { ok: false, message: `HTTP ${response.status} from ${baseURL}` };
            }
        } catch (error) {
            const errorMessage = error instanceof Error ? error.message : (this.t?.providers?.testError || 'Connection error');
            this.toast.error(`Ollama (Local)\n\n${this.t?.providers?.testError || 'Connection error'}\n${errorMessage}`);
            this.connectionTestResult = { ok: false, message: errorMessage };
        } finally {
            this.connectionTestLoading = false;
        }
    }
}
