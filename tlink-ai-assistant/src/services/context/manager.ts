import { Injectable } from '@angular/core';
import { LoggerService } from '../core/logger.service';
import { ConfigProviderService } from '../core/config-provider.service';
import { ChatHistoryService } from '../chat/chat-history.service';
import {
    ApiMessage,
    ContextConfig,
    DEFAULT_CONTEXT_CONFIG,
    TokenUsage
} from '../../types/ai.types';

/**
 * 上下文管理器 - 上下文工程的核心组件
 * 负责Token预算管理、压缩触发决策、历史过滤等核心功能
 */
@Injectable({
    providedIn: 'root'
})
export class ContextManager {
    private config: ContextConfig;

    constructor(
        private logger: LoggerService,
        private chatHistoryService: ChatHistoryService,
        private configService: ConfigProviderService
    ) {
        this.config = { ...DEFAULT_CONTEXT_CONFIG };
        // 动态获取当前供应商的上下文限制
        this.updateContextLimit();
        this.logger.info('ContextManager initialized', { config: this.config });
    }

    /**
     * 更新上下文限制（根据当前供应商）
     */
    updateContextLimit(): void {
        const providerContextWindow = this.configService.getActiveProviderContextWindow();
        if (providerContextWindow !== this.config.maxContextTokens) {
            this.config.maxContextTokens = providerContextWindow;
            this.logger.info('Context limit updated', {
                newLimit: providerContextWindow
            });
        }
    }

    /**
     * 计算Token使用量
     */
    calculateTokenUsage(messages: ApiMessage[]): TokenUsage {
        let inputTokens = 0;
        let outputTokens = 0;

        for (const message of messages) {
            const content = typeof message.content === 'string'
                ? message.content
                : JSON.stringify(message.content);

            const messageTokens = this.estimateTokens(content);

            if (message.role === 'user' || message.role === 'system') {
                inputTokens += messageTokens;
            } else if (message.role === 'assistant') {
                outputTokens += messageTokens;
            }
        }

        return {
            input: inputTokens,
            output: outputTokens,
            cacheRead: 0,
            cacheWrite: 0
        };
    }

    /**
     * 计算使用率
     */
    calculateUsageRate(tokenUsage: TokenUsage): number {
        const totalUsed = tokenUsage.input + tokenUsage.output;
        const availableTokens = this.config.maxContextTokens - this.config.reservedOutputTokens;
        return totalUsed / availableTokens;
    }

    /**
     * 判断是否需要管理上下文
     */
    shouldManageContext(sessionId: string): boolean {
        // 动态更新上下文限制
        this.updateContextLimit();

        const session = this.chatHistoryService.loadSession(sessionId);
        if (!session) {
            return false;
        }
        if (!session.messages || session.messages.length < 2) {
            // 消息太少，不需要管理
            return false;
        }
        if (!session.contextInfo?.tokenUsage) {
            // 没有 token 使用统计，检查消息数量
            const messages = session.messages as unknown as ApiMessage[];
            const tokenUsage = this.calculateTokenUsage(messages);
            const usageRate = this.calculateUsageRate(tokenUsage);
            return usageRate >= this.config.pruneThreshold;
        }

        const usageRate = this.calculateUsageRate(session.contextInfo.tokenUsage);

        // 触发条件：使用率超过压缩阈值或裁剪阈值
        return usageRate >= this.config.compactThreshold ||
               usageRate >= this.config.pruneThreshold;
    }

    /**
     * 更新配置
     */
    updateConfig(newConfig: Partial<ContextConfig>): void {
        this.config = { ...this.config, ...newConfig };
        this.logger.info('Context config updated', { config: this.config });
    }

    /**
     * 获取当前配置
     */
    getConfig(): ContextConfig {
        return { ...this.config };
    }

    /**
     * 估算Token数量（简化版）
     */
    private estimateTokens(text: string): number {
        // 粗略估算：1个Token约等于4个字符
        return Math.ceil(text.length / 4);
    }
}
