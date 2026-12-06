import { Injectable, Optional } from '@angular/core';
import { PlatformService } from 'tlink-core';
import { LoggerService } from './logger.service';
import { copySharedDataFiles, isPlainDataFileName, migrateLegacyDataFiles } from '../../utils/data-dir-migration.utils';

/**
 * 数据存储位置配置
 */
export interface DataStorageConfig {
    /** 数据目录路径 */
    dataDir: string;
    /** 是否启用文件存储 */
    enabled: boolean;
}

/**
 * 文件存储服务
 * 将持久化数据从 localStorage 迁移到插件目录的 JSON 文件
 * 实现用户可查看、可备份、可迁移的数据管理
 */
@Injectable({
    providedIn: 'root'
})
export class FileStorageService {
    /** 插件数据目录 */
    private readonly DATA_DIR: string;

    /** 文件后缀名 */
    private readonly FILE_EXTENSION = '.json';

    /** 数据目录是否已初始化 */
    private initialized = false;

    constructor(
        private logger: LoggerService,
        @Optional() private platform?: PlatformService,
    ) {
        // This app's own folder, next to its config. It was the bare home
        // folder (%APPDATA% on Windows), then one folder shared by every copy
        // of the app, so a development build used the installed app's data.
        this.DATA_DIR = this.getPluginDataDirectory();
        this.ensureDataDir();
        // Runs before any other service loads its data (they all inject this one).
        this.copyFromSharedFolder();
        this.migrateLegacyFiles();
        this.logger.info('FileStorageService initialized', { dataDir: this.DATA_DIR });
    }

    /** First start with a per-app folder: take over the shared folder's files (see copySharedDataFiles). */
    private copyFromSharedFolder(): void {
        try {
            const fs = (window as any).require?.('fs') || (global as any).fs;
            if (!fs?.copyFileSync) {
                return;
            }
            const result = copySharedDataFiles(
                this.getSharedDataDirectory(),
                this.DATA_DIR,
                fs,
                (...parts: string[]) => this.joinPath(...parts),
            );
            if (result.moved.length) {
                this.logger.info('Copied AI Assistant data from the shared folder', { files: result.moved, to: this.DATA_DIR });
            }
            if (result.skipped.length) {
                this.logger.warn('Did not copy some files from the shared folder', { skipped: result.skipped });
            }
        } catch (error) {
            this.logger.error('Failed to copy AI Assistant data from the shared folder', { error });
        }
    }

    /** Move files written to the old location (see data-dir-migration.utils). */
    private migrateLegacyFiles(): void {
        try {
            const fs = (window as any).require?.('fs') || (global as any).fs;
            if (!fs?.renameSync) {
                return;
            }
            const result = migrateLegacyDataFiles(
                this.joinPath(this.getLegacyDataDirectory()),
                this.DATA_DIR,
                fs,
                (...parts: string[]) => this.joinPath(...parts),
            );
            if (result.moved.length) {
                this.logger.info('Moved AI Assistant data into its data folder', { files: result.moved, to: this.DATA_DIR });
            }
            if (result.skipped.length) {
                this.logger.warn('Left files in the old location', { skipped: result.skipped });
            }
        } catch (error) {
            this.logger.error('Failed to move AI Assistant data from the old location', { error });
        }
    }

    /** Where data files were written before they moved into the plugin folder. */
    private getLegacyDataDirectory(): string {
        // 优先使用 APPDATA 环境变量（Windows）
        if (process.env.APPDATA) {
            return process.env.APPDATA;
        }
        // Linux/macOS 使用 HOME
        if (process.env.HOME) {
            return process.env.HOME;
        }
        // 回退到当前工作目录
        return process.cwd();
    }

    /**
     * 确保数据目录存在
     */
    private ensureDataDir(): void {
        if (this.initialized) {
            return;
        }

        try {
            const pluginDataDir = this.getPluginDataDirectory();

            if (!this.existsSync(pluginDataDir)) {
                this.mkdirSync(pluginDataDir, { recursive: true });
                this.logger.info('Created plugin data directory', { path: pluginDataDir });
            }

            this.initialized = true;
        } catch (error) {
            this.logger.error('Failed to create data directory', { error });
        }
    }

    /**
     * This app's data folder: `ai-assistant` next to its config file (e.g.
     * ~/Library/Application Support/NexTerm/ai-assistant, or NexTerm-dev for a
     * development build), like AI Chat's `ai-chat`. Without a config path
     * (tests), the shared folder.
     */
    getPluginDataDirectory(): string {
        const configPath = this.platform?.getConfigPath?.() ?? null;
        const configDir = configPath
            ? configPath.replace(/\\/g, '/').replace(/\/[^/]*$/, '')
            : process.env.TLINK_CONFIG_DIRECTORY;
        if (configDir) {
            return this.joinPath(configDir, 'ai-assistant');
        }
        return this.getSharedDataDirectory();
    }

    /** The folder every copy of the app shared before: {APPDATA or HOME}/tlink/plugins/tlink-ai-assistant/data. */
    private getSharedDataDirectory(): string {
        const baseDir = process.env.APPDATA ||
                       process.env.HOME ||
                       process.cwd();
        return this.joinPath(baseDir, 'tlink', 'plugins', 'tlink-ai-assistant', 'data');
    }

    /**
     * 保存数据到 JSON 文件
     */
    save<T>(filename: string, data: T): boolean {
        try {
            const filePath = this.getFilePath(filename);
            const jsonContent = JSON.stringify(data, null, 2);
            this.writeFileSync(filePath, jsonContent, 'utf-8');
            this.logger.debug('Saved data to file', { filename, path: filePath });
            return true;
        } catch (error) {
            this.logger.error('Failed to save data', { filename, error });
            return false;
        }
    }

    /**
     * 从 JSON 文件加载数据
     */
    load<T>(filename: string, defaultValue: T): T {
        try {
            const filePath = this.getFilePath(filename);

            if (this.existsSync(filePath)) {
                const content = this.readFileSync(filePath, 'utf-8');
                return JSON.parse(content) as T;
            }
        } catch (error) {
            this.logger.error('Failed to load data', { filename, error });
        }
        return defaultValue;
    }

    /**
     * 检查文件是否存在
     */
    exists(filename: string): boolean {
        try {
            const filePath = this.getFilePath(filename);
            return this.existsSync(filePath);
        } catch {
            return false;
        }
    }

    /**
     * 删除数据文件
     */
    delete(filename: string): boolean {
        try {
            const filePath = this.getFilePath(filename);

            if (this.existsSync(filePath)) {
                this.unlinkSync(filePath);
                this.logger.debug('Deleted data file', { filename });
                return true;
            }
        } catch (error) {
            this.logger.error('Failed to delete data', { filename, error });
        }
        return false;
    }

    /**
     * 列出所有数据文件
     */
    listFiles(): string[] {
        try {
            const files = this.readdirSync(this.DATA_DIR);
            return files.filter(f => f.endsWith(this.FILE_EXTENSION));
        } catch (error) {
            this.logger.error('Failed to list data files', { error });
            return [];
        }
    }

    /**
     * 列出所有数据文件（带元信息）
     */
    listFilesWithInfo(): Array<{ name: string; size: number; modified: Date }> {
        try {
            const files = this.readdirSync(this.DATA_DIR);
            const result: Array<{ name: string; size: number; modified: Date }> = [];

            for (const file of files) {
                if (file.endsWith(this.FILE_EXTENSION)) {
                    const filePath = this.getFilePath(file);
                    try {
                        const stats = this.statSync(filePath);
                        result.push({
                            name: file,
                            size: stats.size,
                            modified: stats.mtime
                        });
                    } catch {
                        // 忽略无法获取信息的文件
                    }
                }
            }

            return result;
        } catch (error) {
            this.logger.error('Failed to list data files with info', { error });
            return [];
        }
    }

    /**
     * 获取数据目录路径（供用户查看）
     */
    getDataDirectory(): string {
        return this.getPluginDataDirectory();
    }

    /**
     * 导出所有数据为 JSON
     */
    exportAll(): string {
        const files = this.listFilesWithInfo();
        const allData: { [filename: string]: any } = {};

        for (const file of files) {
            try {
                const data = this.load(file.name, null);
                if (data !== null) {
                    // 移除文件扩展名作为键名
                    const key = file.name.replace(this.FILE_EXTENSION, '');
                    allData[key] = data;
                }
            } catch {
                this.logger.warn('Failed to load file for export', { filename: file.name });
            }
        }

        return JSON.stringify({
            exportDate: new Date().toISOString(),
            version: '1.0',
            data: allData
        }, null, 2);
    }

    /**
     * 导入数据
     */
    importAll(jsonContent: string): { success: boolean; imported: string[]; errors: string[] } {
        const result = {
            success: true,
            imported: [] as string[],
            errors: [] as string[]
        };

        try {
            const importData = JSON.parse(jsonContent);

            if (!importData.data || typeof importData.data !== 'object') {
                throw new Error('Invalid import format');
            }

            for (const [key, value] of Object.entries(importData.data)) {
                // Keys become file names in the data folder: only plain names,
                // never a path ("../../.claude" would write outside it).
                if (!isPlainDataFileName(key)) {
                    result.errors.push(`${key}: skipped (not a plain file name)`);
                    continue;
                }
                const filename = `${key}${this.FILE_EXTENSION}`;
                try {
                    const saved = this.save(filename, value);
                    if (saved) {
                        result.imported.push(filename);
                    } else {
                        result.errors.push(`${filename}: save failed`);
                    }
                } catch (error) {
                    result.errors.push(`${filename}: ${error}`);
                }
            }

            result.success = result.errors.length === 0;
        } catch (error) {
            result.success = false;
            result.errors.push(`Import failed: ${error}`);
        }

        return result;
    }

    /**
     * 清除所有数据
     */
    clearAll(): number {
        let cleared = 0;
        const files = this.listFiles();

        for (const file of files) {
            if (this.delete(file)) {
                cleared++;
            }
        }

        this.logger.info('Cleared all data files', { count: cleared });
        return cleared;
    }

    /**
     * 从 localStorage 迁移数据
     * 返回迁移的文件列表
     */
    migrateFromLocalStorage(): string[] {
        const migratedFiles: string[] = [];

        // Define localStorage keys and corresponding file names to migrate
        const migrationMap: { [key: string]: string } = {
            'tabby-ai-assistant-memories': 'memories',
            'tabby-ai-assistant-chat-history': 'chat-sessions',
            'tlink-ai-assistant-memories': 'memories',
            'tlink-ai-assistant-chat-history': 'chat-sessions',
            'ai-assistant-config': 'config',
            'tabby-ai-assistant-context-config': 'context-config',
            'tlink-ai-assistant-context-config': 'context-config',
            'tabby-ai-assistant-auto-compact': 'auto-compact',
            'tlink-ai-assistant-auto-compact': 'auto-compact'
        };

        for (const [localStorageKey, filename] of Object.entries(migrationMap)) {
            try {
                const value = localStorage.getItem(localStorageKey);
                if (value) {
                    const data = JSON.parse(value);
                    const saved = this.save(`${filename}${this.FILE_EXTENSION}`, data);
                    if (saved) {
                        migratedFiles.push(filename);
                        this.logger.info('Migrated from localStorage', {
                            from: localStorageKey,
                            to: `${filename}${this.FILE_EXTENSION}`
                        });
                    }
                }
            } catch (error) {
                this.logger.error('Failed to migrate from localStorage', {
                    key: localStorageKey,
                    error
                });
            }
        }

        return migratedFiles;
    }

    /**
     * 获取文件完整路径
     */
    private getFilePath(filename: string): string {
        // 如果已包含扩展名，直接使用；否则添加扩展名
        const normalizedName = filename.endsWith(this.FILE_EXTENSION)
            ? filename
            : `${filename}${this.FILE_EXTENSION}`;
        return this.joinPath(this.DATA_DIR, normalizedName);
    }

    // ==================== 文件系统操作封装 ====================

    private joinPath(...paths: string[]): string {
        // 使用 path.join 的替代方案
        return paths.map(p => p.replace(/\\/g, '/').replace(/\/+/g, '/')).join('/');
    }

    private existsSync(path: string): boolean {
        try {
            const fs = (window as any).require?.('fs') || (global as any).fs;
            if (fs && fs.existsSync) {
                return fs.existsSync(path);
            }
            // 回退：使用 XMLHttpRequest 检查
            return this.fallbackExistsSync(path);
        } catch {
            return this.fallbackExistsSync(path);
        }
    }

    private fallbackExistsSync(path: string): boolean {
        try {
            const xhr = new XMLHttpRequest();
            xhr.open('HEAD', `file://${path}`, false);
            xhr.send();
            return xhr.status === 200;
        } catch {
            return false;
        }
    }

    private mkdirSync(path: string, options?: { recursive?: boolean }): void {
        try {
            const fs = (window as any).require?.('fs') || (global as any).fs;
            if (fs && fs.mkdirSync) {
                // Node's recursive mkdir keeps absolute paths absolute (the
                // old hand-rolled loop dropped the leading "/" and created
                // folders relative to the working directory).
                fs.mkdirSync(path, { recursive: !!options?.recursive });
            }
        } catch (error) {
            this.logger.error('mkdirSync failed', { path, error });
        }
    }

    private writeFileSync(path: string, data: string, encoding?: string): void {
        try {
            const fs = (window as any).require?.('fs') || (global as any).fs;
            if (fs && fs.writeFileSync) {
                fs.writeFileSync(path, data, encoding || 'utf-8');
            } else {
                this.fallbackWriteFileSync(path, data);
            }
        } catch (error) {
            this.logger.error('writeFileSync failed', { path, error });
            throw error;
        }
    }

    private fallbackWriteFileSync(path: string, data: string): void {
        try {
            // 使用 Node.js 风格的路径（如果是 Electron 环境）
            if ((window as any).process?.versions?.electron) {
                const fs = (window as any).require('fs');
                if (fs) {
                    fs.writeFileSync(path, data, 'utf-8');
                    return;
                }
            }
            // 在纯浏览器环境中，使用 Blob 下载
            const blob = new Blob([data], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = path.split('/').pop() || 'data.json';
            a.click();
            URL.revokeObjectURL(url);
        } catch (error) {
            this.logger.error('fallbackWriteFileSync failed', { error });
        }
    }

    private readFileSync(path: string, encoding?: string): string {
        try {
            const fs = (window as any).require?.('fs') || (global as any).fs;
            if (fs && fs.readFileSync) {
                return fs.readFileSync(path, encoding || 'utf-8');
            }
            return this.fallbackReadFileSync(path);
        } catch (error) {
            this.logger.error('readFileSync failed', { path, error });
            throw error;
        }
    }

    private fallbackReadFileSync(path: string): string {
        return '';
    }

    private unlinkSync(path: string): void {
        try {
            const fs = (window as any).require?.('fs') || (global as any).fs;
            if (fs && fs.unlinkSync) {
                fs.unlinkSync(path);
            }
        } catch (error) {
            this.logger.error('unlinkSync failed', { path, error });
        }
    }

    private readdirSync(path: string): string[] {
        try {
            const fs = (window as any).require?.('fs') || (global as any).fs;
            if (fs && fs.readdirSync) {
                return fs.readdirSync(path);
            }
            return [];
        } catch {
            return [];
        }
    }

    private statSync(path: string): { size: number; mtime: Date } {
        try {
            const fs = (window as any).require?.('fs') || (global as any).fs;
            if (fs && fs.statSync) {
                const stats = fs.statSync(path);
                return { size: stats.size, mtime: stats.mtime };
            }
            return { size: 0, mtime: new Date() };
        } catch {
            return { size: 0, mtime: new Date() };
        }
    }
}
