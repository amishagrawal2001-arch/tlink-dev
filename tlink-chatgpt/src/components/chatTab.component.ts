/* eslint-disable @typescript-eslint/explicit-module-boundary-types,
                  @typescript-eslint/prefer-nullish-coalescing,
                  @typescript-eslint/no-unnecessary-condition,
                  @typescript-eslint/init-declarations,
                  @typescript-eslint/no-dynamic-delete,
                  @typescript-eslint/prefer-destructuring,
                  @typescript-eslint/no-unnecessary-type-assertion,
                  @typescript-eslint/no-type-alias,
                  @typescript-eslint/array-type,
                  @typescript-eslint/max-params,
                  @typescript-eslint/prefer-optional-chain,
                  @stylistic/lines-between-class-members,
                  curly */
// NOTE: the rule-disables above (except explicit-module-boundary-types)
// acknowledge pre-existing lint debt across this 6200-line file. They
// are scoped to this file only; other plugins are unaffected. Fixing
// the ~140 individual sites belongs in a separate cleanup pass.
import { AfterViewInit, Component, ElementRef, HostBinding, HostListener, Injector, NgZone, ViewChild } from '@angular/core'
import { DomSanitizer, SafeHtml } from '@angular/platform-browser'
import { randomUUID } from 'crypto'
import { ipcRenderer, webUtils } from 'electron'
import { existsSync, mkdirSync, promises as fs, readFileSync, statSync } from 'fs'
import * as os from 'os'
import * as path from 'path'
import { AppService, BaseTabComponent, isEncryptedSecret, NotificationsService, openSecret, PartialProfile, PlatformService, Profile, ProfilesService, readableSecret, SplitTabComponent } from 'tlink-core'
import { chatExportTitle, configChangesMarkdown, isSafeChatLinkHref, renderChatMarkdown } from '../utils/markdown.utils'
import { smallModelNote } from '../utils/modelSize'
import { createOllamaContextMemory, ollamaChatFetch } from '../providers/ollamaNative'
import { GuideChunk, helpAnswerSources, helpAnswerText, HELP_NOT_COVERED, HELP_USAGE, HelpSource, helpProviderDeps, helpSources, helpSystemPrompt, parseGuide, parseHelpCommand, pickHelpExcerpts, searchGuide } from '../utils/helpGuide'
import { formatModelBytes, OLLAMA_UPLOAD_CONTEXTS, OLLAMA_UPLOAD_DEFAULT_CONTEXT, ollamaModelInstalled, ollamaModelNameProblem, ollamaRootFromBaseUrl, OllamaUploadProgress, OllamaUploadResult, suggestOllamaModelName, uploadOllamaModel } from '../providers/ollamaUpload'
import { blockedCommandHint, canAutoRunCommand, checkCommandSafety as checkCommandSafetyForPrefixes, cleanModelCommand, CommandSafetyVerdict, intersectAllowlists, isConfigKeywordVerdict, matchesAllowedPrefix, RISK_ORDER, splitCodeSpanCommands } from '../utils/commandSafety'
import { checkCliConfigLines, cliErrors, cliPromptKind, cliWarnings, CONFIG_PLATFORM_LABELS, configDiff, ConfigPlatform, configPlatformFor, EOS_DIFF_COMMAND, eosSessionName, eosStageCommands, eosTimer, extractUnifiedDiff, inConfigModeCommand, indentCliLines, IOS_ARCHIVE_COMMAND, IOS_LAST_CHANGE_COMMAND, IOS_TIMER_STATUS_COMMAND, iosArchiveReady, iosLastChange, iosRevertCommand, iosTimerPending, IOSXR_CONFIGURE_COMMAND, IOSXR_DIFF_COMMAND, IOSXR_MAX_CONFIRM_MINUTES, iosxrDiff, NXOS_CONFIGURE_COMMAND, NXOS_SAVE_COMMAND, nxosDualStagePrompt, platformConfirmMinutes, RUNNING_CONFIG_COMMAND, runningConfigLines, savedToStartup, selfUndoName, trialCommitCommand, trialCommitPlatform, trialCommitProblem, trialConfirmed } from '../utils/cliConfig'
import { checkConfigLines, clampConfirmMinutes, cliCommand, COMMIT_CONFIRM_DEFAULT_MINUTES, COMMIT_CONFIRM_MAX_MINUTES, commitCheckResult, commitComment, commitConfirmedResult, commitResult, CONFIG_COMPARE_COMMAND, CONFIG_MAX_LINES, CONFIG_TOOL_NAMES, configStepCommands, ConfigStep, diffStats, extractCompare, junosPromptKind, loadErrors, loadSection, sessionError, stageCommands, stagePath } from '../utils/junosConfig'
import { onlyWrittenToolCalls, parseWholeReplyToolCalls, startsWithToolCall, trailingTextToolCall, withoutToolNames, writtenToolCallNames } from '../utils/inlineToolCall'
import { NO_FINAL_ANSWER_NOTE, expiredChangesNote, incompleteCallNote, pendingChangeNote, planLeftNote, repeatedCallNote, replayedAssistantContent, roundLimitNote, withoutAgentNotes, withoutCopiedAppNotes, withoutRetriedQuestions, writtenCallNote } from '../utils/agentNotes'
import { cardSummary, joinTitles, partlyCommittedStep, sortTogether, togetherTitles } from '../utils/configTogether'
import { interpretRawCompletion } from '../utils/rawCompletion'
import { adaptCommandWithFilters, currentPromptLine, FULL_SCREEN_NOT_SENT, isShellPrompt, showsFullScreenProgram } from '../utils/terminalMode'
import { describeTerminal, listOpenTerminals, matchTerminalTarget, meansEveryDevice, OpenTerminal, skippableTargets, userNamedTarget } from '../utils/terminalTargetMatch'
import { INSECURE_KEY_TRANSPORT_MESSAGE, requestSendsKeyInsecurely } from '../utils/keyTransport'
import { extractSuggestedCommandLines } from '../utils/suggestedCommands'
import { agentOffCommandReply, isTypedCommand } from '../utils/typedCommand'
import { appendCapped } from '../utils/outputCapture'
import { heldOutputMessage, startTerminalScreen, terminalNeedsScreen, terminalNotStarted, awaitingFirstOutput, terminalOutputHeld } from '../utils/heldOutput'
import { costOf, formatUsd, rateFor } from '../utils/pricing'
import { BAD_DEVICE_LABEL, detectDeviceInfo, detectDeviceOs, DeviceOs, isBareCliPrompt, isDeviceCliPrompt, isPromptLine, terminalDeviceOs } from '../utils/deviceDetect'
import { stepPromptHistory } from '../utils/promptHistory'
import { afterPrompt, buildTerminalAskPrompt, extractLastCommand, readTerminalTail, TerminalAskKind } from '../utils/terminalAsk'
import { trimBothOf, trimEndOf } from '../utils/textEnds'
import { McpServerStatus, McpService } from '../mcp/mcp.service'
import { formatKeyValueLines, importMcpServersJson, isMcpServerSetUp, isMcpToolOffered, parseKeyValueLines, toggleOfferedTool } from '../mcp/config'
import { coerceMcpArgs, formatMcpResult, isMcpToolName, mcpResultHeadline } from '../mcp/tools'
import { buildMcpLoginHint, findMcpLoginFailures, isJunosMcpServer, junosTypedLines, readJunosDeviceLogin } from '../mcp/loginHints'
import { checkPresetFolder, describeMcpRunProblem, describePresetServer, describeRuntimeCheck, explainMcpStartError, findMcpPreset, findSamePresetServer, FolderCheck, MCP_PRESETS, McpPreset, mcpPresetCommand, mcpServerFromPreset, presetAlreadyAdded, presetDataFile, presetErrorNote, presetRuntime, presetTryAsking, resolvePresetFolder } from '../mcp/presets'
import { bundledUvDir, pathHasProgram } from '../mcp/bundledUv'
import { findProgramVersion, forgetLoginPath, resolveLoginPath } from '../mcp/transports'
import { ChatShortcut, chatShortcutFor, chatShortcutLabel } from '../utils/chatShortcuts'
import { terminalInput } from '../utils/terminalInput'
import { systemCaBundle } from '../mcp/caBundle'
import { McpServerConfig, McpTool, RemovedMcpServer } from '../mcp/types'
import { ConversationMeta, ConversationSnapshot, ConversationStore, deferredSwitchAction, deviceConversationKey, GENERAL_DEVICE_KEY, mergeConversationMessages, messageIds } from '../utils/conversationStore'
import { claimConfigChanges, ConfigChangeOwner, ConfigChangeSettledBy, ConfigChangeStatus, mergeConfigChanges, restoredConfigChange, settledConfigChangeAnswer, StoredConfigChange } from '../utils/configChangeStore'
import { keptPlansFor, withKeptPlanEntry } from '../utils/keptPlanStore'
import { BatchCommandResult, BatchCommandStatus, batchHasOutput, batchRejectedByShell, buildBatchAnalysisPrompt, cleanCapturedOutput, commandFinished, CommandWaitOptions, describeRunTarget, noResponse, shellRejectedCommand } from '../utils/runAll'
import { stripTerminalControls, TerminalTextCleaner } from '../utils/terminalText'
import { RemovedItem, removeItems, restoreItems } from '../utils/removeUndo'
import { assistantConfigPaths, fieldsForProviderSwitch, keepsTypedBaseUrl, missingApiKeyMessage, ModelListSummary, modelListSummary, nameAfterProviderSwitch, SharedProviderConfig, sharedProviderConfig, shownModelName } from '../utils/sharedProviderConfig'
import { defaultProfilesToAdd, isMislabeledOllamaProfile } from '../utils/defaultProfiles'
import { applyReasoningEffort, normalizeReasoningEffort, REASONING_EFFORT_LEVELS, supportsReasoningEffort } from '../providers/reasoning'
import { addUsage, describeStreamEnd, readEventStream as readChatEventStream, StreamUsage, usageFromPayload } from '../providers/eventStream'
import { createRequestTimers, describeTimeout } from '../providers/requestTimers'
import { classifyModelRejection } from '../providers/modelRejection'
import { applySamplingParams } from '../providers/openaiParams'
import { detectSecrets, mapStringsDeep, PASSWORD_KINDS, redactSecrets, summarizeMatches, SecretMatch } from '../utils/secret-scrubber'
import { PasswordStorageService, SSHProfile } from 'tlink-ssh'
import { BaseTerminalTabComponent } from 'tlink-terminal'
import { Subscription, take } from 'rxjs'
import {
    buildTargetMatcher as buildIntentTargetMatcher,
    cleanConnectionTarget as cleanIntentConnectionTarget,
    ConnectionProtocol,
    extractPatternTargetFromPhrase as extractIntentPatternTargetFromPhrase,
    getConnectionProtocol as getIntentConnectionProtocol,
    getDisconnectProtocol as getIntentDisconnectProtocol,
    isBareConnectionSyntax as isIntentBareConnectionSyntax,
    isDisconnectAllPrompt as isIntentDisconnectAllPrompt,
    isReconnectIntent as isIntentReconnectIntent,
    maskTypedCredentials,
    normalizeGroupTarget as normalizeIntentGroupTarget,
    normalizeOpenTargets as normalizeIntentOpenTargets,
    parseDisconnectTargets as parseIntentDisconnectTargets,
    ParsedSshCredentials,
    ParsedSshHost,
    parseGroupTarget as parseIntentGroupTarget,
    parseHostTargets as parseIntentHostTargets,
    parseHostToken as parseIntentHostToken,
    parseSshCredentials as parseIntentSshCredentials,
    splitTargets as splitIntentTargets,
} from '../utils/connectionIntent.util'
import type {
    ChatProviderClient,
    ChatProviderDeps,
    ChatProviderRegistry,
    FetchContext,
} from '../providers/chatProvider'
import {
    CHAT_REQUEST_MAX_RETRIES,
    CHAT_REQUEST_RETRY_BASE_DELAY_MS,
    CHAT_NONSTREAM_TIMEOUT_MS,
    firstByteTimeout,
    CHAT_REQUEST_TIMEOUT_MS,
    CHAT_STREAM_IDLE_TIMEOUT_MS,
} from '../providers/constants'
import { createOpenAiProvider } from '../providers/openai'
import { anthropicHeaders, createAnthropicProvider } from '../providers/anthropic'
import {
    AgentToolOutcome,
    ANTHROPIC_AGENT_MIN_MAX_TOKENS,
    anthropicStopNotice,
    anthropicToolResultsMessage,
    appendAnthropicUserText,
    buildAnthropicAgentBody,
    OpenAiToolDefinition,
    parseAnthropicAgentReply,
    toAnthropicMessages,
    toAnthropicTools,
} from '../providers/anthropicAgent'
import { createAnthropicStreamAssembler, createOpenAiStreamAssembler, StreamAssembler } from '../providers/streamAssembly'
import { incompleteToolCalls, openAiStopNotice } from '../providers/agentStops'
import {
    AGENT_PLAN_MAX_STEPS,
    AgentRunStatus,
    addTrailHint,
    AgentTrail,
    AgentTrailHint,
    AgentTrailStep,
    announcesNextStep,
    asksAboutDeviceState,
    asksToConfigure,
    asksToRemove,
    ConfigProposalCount,
    withUntouchedDevicesNote,
    asksToWriteCode,
    asksToRunCommands,
    countDeviceRead,
    describeAgentToolCall,
    describeRunOutcome,
    DEVICE_REJECTED_HINT,
    DeviceReadCount,
    deviceRejection,
    isClosingPlanUpdate,
    multiDeviceAnswerHint,
    normalizeAgentTrail,
    OUTPUT_CUT_HINT,
    fitCaptured,
    updatePartialOutputs,
    withPartialOutputNote,
    normalizePlanSteps,
    stepDetail,
    stepOutputs,
    storedTrail,
    summarizeAgentSteps,
    targetList,
    toolCallSignature,
    toolResultForModel,
    toolUseHistoryNote,
    toolUseLines,
    trimMiddle,
    withNothingReadNote,
    withNothingCheckedNote,
    withNothingChangedNote,
    stillPendingNote,
    namesDeviceTool,
    withUnappliedConfigNote,
    trackUnappliedConfig,
    configLines,
    withoutEchoedAppNote,
    argTrue,
    listFromText,
} from '../utils/agentProgress'
import { analyzeHealth, Finding, followUpCommands, formatFindings, HEALTH_CHECKS, HealthCommand, healthCommands, supportedChecks, withUnreportedFindingsNote } from '../utils/networkHealth'
import { buildTopology, caseFixedLines, checkGivenLinks, DEFAULT_PLAN_OPTIONS, formatKeptPlan, formatPlan, formatTopology, hostnameFromPrompt, linksFromArgs, linksTheUserNamed, parseJunosDeviceConfig, parseLldpLocal, parseLldpNeighbors, planUnderlay, PlanOptions, planRemovalLines, removalLinesNotCovered, TopologyDevice, TopologyLink, withKeptPlan, withUnappliedPlanNote } from '../utils/topology'
import { createGeminiProvider } from '../providers/gemini'
import { cachedTabbyHealth, createTabbyProvider, DEFAULT_TABBY_BASE_URL, resolveTabbyModel, TABBY_EMPTY_REPLY_MESSAGE, tabbyAgentUnavailableMessage, tabbyAuthMessage, tabbyRootUrl, tabbyUnreachableMessage } from '../providers/tabby'
import { buildNetworkSystemPrompt } from '../prompts/networkSystemPrompt'

// Current models, from each provider's deprecations page (2026-12): gpt-4o-mini
// shuts down 2027-01-14, llama-3.3-70b-versatile and gemini-2.5-flash are gone.
const DEFAULT_OPENAI_MODEL = 'gpt-6-luna'
/** Sent once when the model ends its turn with no text after tool results. */
const AGENT_ANSWER_NUDGE = 'You ended your turn without a reply. Using the tool results above, give your final answer now.'
// Before the last round of a run that used tools: its tool calls could never
// be answered, so ask for what was found instead of "Checking that next."
const TOOL_CHOICE_NONE_PROVIDERS: string[] = ['openai', 'groq', 'ollama']
const AGENT_RUN_LISTED_NUDGE = 'Auto-run is on: allowlisted read-only commands run without asking the user, and the app asks the user about any other command itself. Run the commands you listed now with the tools, then give your answer.'
const AGENT_NEXT_STEP_NUDGE = 'You said what you would run next but made no tool call, so nothing ran. Make the call now, or give your final answer.'
/** Asked once when the user asked for a change, a plan is ready and the model only wrote its lines. */
function applyPlanNudge (target: string): string {
    return `The underlay plan is ready and configuration changes are on. Apply it now: call propose_config_change with from_plan: true and target "${target}". The app shows the user each change to approve, so don't ask for approval in text.`
}
/** Asked once when the user asked to remove a kept underlay and the model answered with devices left. */
function removePlanNudge (left: string[]): string {
    return `The underlay is still on ${left.join(', ')}: nothing was changed there in this turn. Remove it now: call propose_config_change with from_plan: true and target "${left[0]}"${left.length > 1 ? ` (then ${left.slice(1).map(title => `"${title}"`).join(', ')})` : ''}; the app sends the delete lines. The app shows the user each change to approve, so don't ask for approval in text.`
}
/** Asked once when a question about the devices' state gets an answer with nothing run on them. */
const WRITE_THE_SCRIPT_HINT = 'The user asked for a script, not for this to run now. Write the script in your answer as a code block, with how to run it and what it changes; don\'t run its commands on the devices.'
const AGENT_CHECK_NOW_NUDGE = 'Nothing has been run on the devices in this turn, so their state now is unknown: output from earlier in this chat may be out of date. Call check_network_health now (targets: the devices asked about, or ["all"]), then answer from its findings.'
/** Asked once when a turn ends with a change committed in it and not yet kept or rolled back. */
function configFinishNudge (terminal: string): string {
    return `The configuration change on ${terminal} is applied but not confirmed: the device rolls it back by itself unless it is confirmed. Check it now with read-only commands (for example the running configuration and status of what you changed), then call confirm_config_change to keep it, or rollback_config_change if something is wrong.`
}

const AGENT_TEXT_TOOL_CALL_NUDGE = 'Tools run only when you call them through the tool-calling interface; the tool call you wrote as text was not run. Make the call now, or give your final answer.'
/** How long a terminal that has printed nothing yet gets to show its prompt before a command goes in. */
const FIRST_PROMPT_WAIT_MS = 10000
/** The end of a committed change's result; a planned underlay change says what comes next instead. */
const CHECK_THEN_CONFIRM = 'Check it now with read-only commands, then call confirm_config_change to keep it, or rollback_config_change.'
// The user's message names the configuration statements to delete ("delete protocols bgp group X").
const NAMES_CONFIG_STATEMENTS = /\b(?:protocols|policy-options|policy-statement|routing-options)\b|\bgroup\s+[A-Za-z0-9_-]+/i
const AGENT_LAST_ROUND_NUDGE = 'This is your last step: no more tools can run. Using the tool results above, give your findings so far and say what you would check next.'
const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-120b'
const DEFAULT_ANTHROPIC_MODEL = 'claude-sonnet-5-5'
const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash'
// Aligned with tlink-ai-assistant's default so the sidebar and the chat tab
// pull/expect the same model by default. Users had two plugins fighting over
// which 4.7 GB vs 2 GB download to kick off; keeping them in lock-step here
// lets the first install satisfy both. LEGACY_OLLAMA_MODEL stays pointed at
// the old llama tag so pre-existing profiles migrate cleanly.
const DEFAULT_OLLAMA_MODEL = 'qwen2.5-coder:3b'
const DEFAULT_TLINK_AGENTIC_MODEL = 'auto'
const LEGACY_OLLAMA_MODEL = 'llama3.1:8b-instruct'
// 512 was too low for current reasoning-capable models (Claude's
// extended-thinking budget can swallow the entire reply budget on a
// single turn — the whole chat renders as raw envelope). 2048 is a
// safer default that still bounds cost per turn.
const DEFAULT_MAX_TOKENS = 2048
const DEFAULT_TEMPERATURE = 0.2

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1'
const DEFAULT_GROQ_BASE_URL = 'https://api.groq.com/openai/v1'
const DEFAULT_ANTHROPIC_BASE_URL = 'https://api.anthropic.com/v1'
const DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1'
const DEFAULT_OLLAMA_BASE_URL = 'http://localhost:11434/v1'
const DEFAULT_TLINK_AGENTIC_BASE_URL = 'http://localhost:3052/v1'

// ChatProvider union lives in src/types/chat.ts and is re-exported
// below (near EffectiveChatSettings) so the provider-registry
// modules in src/providers/ can reference it without importing the
// whole component.
type AgentIntent = 'auto' | 'code' | 'translate' | 'summarize' | 'vision' | 'audio' | 'default'

/**
 * Trust metadata attached to a message. For user messages it records
 * whether the scrubber redacted anything before send; for assistant
 * messages it records which provider/model generated the reply so the
 * user can tell local-from-cloud at a glance - see the trust badge in
 * .message-header (chatTab.component.pug).
 */
interface MessageTrust {
    kind: 'local' | 'cloud' | 'custom'
    provider?: string      // provider id (e.g. 'openai', 'ollama')
    providerLabel?: string // display name
    model?: string
    host?: string          // hostname of baseUrl
    scrubbed?: boolean     // user messages only: true if scrubber redacted secrets
    scrubbedCount?: number // how many secrets were redacted
    sentUnscrubbed?: boolean // user chose "Send as-is" despite detection
}

interface ChatMessage {
    id: string
    role: 'user' | 'assistant' | 'error'
    label: string
    content: string
    trust?: MessageTrust
    usage?: {
        input?: number
        output?: number
    }
    // Model id captured at response time so cost estimates can look
    // up pricing without depending on the currently-selected profile
    // (which might have changed since this message was sent).
    model?: string
    provider?: string
    /** Agent runs: the plan and the tool calls made for this answer. */
    agentTrail?: AgentTrail
    /** An error that resending the prompt can't fix: no Retry button. */
    noRetry?: boolean
    /** A /help question or its answer: kept out of the conversation the model sees. */
    help?: boolean
    /** The user guide sections a help answer came from. */
    helpSources?: HelpSource[]
}

interface ChatProfile {
    id: string
    name: string
    provider: ChatProvider
    apiKey: string
    model: string
    baseUrl: string
    systemPrompt: string
    temperature: number
    maxTokens: number
    reasoningEffort: ReasoningEffort
}

// Re-exported from src/types/chat.ts so modules under src/providers/
// (which implement the ChatProvider interface per-provider) can
// import the shape without pulling the whole component back in.
// Local aliases let existing in-file references work unchanged.
export type { EffectiveChatSettings, ChatProvider } from '../types/chat'
import type {
    EffectiveChatSettings as _EffectiveChatSettings,
    ChatProvider as _ChatProvider,
    ReasoningEffort,
} from '../types/chat'
type EffectiveChatSettings = _EffectiveChatSettings
type ChatProvider = _ChatProvider

// FetchContext moved to src/providers/chatProvider.ts so provider
// files can import it without pulling in this component. Imported
// at the top of this file with the other provider types.

type OllamaPullState = 'started' | 'in-progress' | 'failed'

interface ProviderDefinition {
    id: ChatProvider
    label: string
    defaultModel: string
    defaultBaseUrl: string
    requiresApiKey: boolean
    envPrefix: string
    // Static well-known model ids, shown in the Model datalist even before
    // the live /models probe runs (or when it needs an API key the user
    // hasn't entered yet). Live results merge in and take precedence.
    knownModels?: string[]
}

interface EnvOverrides {
    apiKey?: string
    model?: string
    baseUrl?: string
    systemPrompt?: string
    temperature?: number
    maxTokens?: number
}

interface AgentSettings {
    enabled: boolean
    maxRounds: number
    intent: AgentIntent
    autoRunSafeCommands: boolean
    /** Switched off by the app (a provider that can't run it was picked), not by the user: comes back on with a provider that can. */
    autoDisabled: boolean
    /** The agent may change Junos configuration: the user approves each diff; commit confirmed undoes it unless confirmed. */
    allowConfigChanges: boolean
    /** Minutes Junos waits for the confirmation before it rolls the change back by itself. */
    commitConfirmMinutes: number
    /** Commit each change once it checks out, without the card's Approve; the device still undoes it unless confirmed. */
    autoApproveConfigChanges: boolean
}

/** One agent round's reply, read from whichever API answered. */
interface AgentRound {
    text: string
    toolCalls: any[]
    /** Set when this turn's tool calls must not run (cut off, declined). */
    stopNotice?: string
    /** The message that records this assistant turn in the loop's history. */
    assistantMessage: (text: string, toolCalls: any[]) => Record<string, any>
}

/** Request and response shapes of one provider API, for the agent loop. */
interface AgentWire {
    endpoint: string
    headers: Record<string, string>
    messages: Record<string, any>[]
    /** Recover a tool call written as plain JSON text (small local models). */
    recoverInlineToolCalls: boolean
    /** Rounds are requested as streams (text shows as it's written). */
    streaming: boolean
    /** A model repeating the call it just got the results of is asked once more, without tools (Ollama). */
    answerWithoutTools: boolean
    /**
     * `lastRound`: no tool may be called (the run's round limit).
     * `noTools`: the same, for one round (see answerWithoutTools).
     */
    buildBody: (messages: Record<string, any>[], options?: { lastRound?: boolean, noTools?: boolean }) => Record<string, any>
    /** Rebuilds a streamed round into the non-streamed reply shape. */
    createAssembler: () => StreamAssembler
    /** Reads a reply in the non-streamed shape; null when it isn't one. */
    parseRound: (reply: unknown) => AgentRound | null
    toolResultMessages: (results: AgentToolOutcome[]) => Record<string, any>[]
    /** Add a user instruction to the conversation, in this API's shape. */
    appendUserText: (messages: Record<string, any>[], text: string) => void
}

interface AgentRunProgress {
    trail: AgentTrail
    onTrail?: (trail: AgentTrail) => void
    deviceReads: DeviceReadCount
    /** Terminals whose latest output lost lines to fit, for a note under the answer. */
    partialOutputs: Set<string>
    /** Configuration lines the run couldn't apply, shown under the answer if it leaves them out. */
    unappliedConfig: Set<string>
    /** Each device's findings from its latest health check, listed under the answer if it leaves them out. */
    healthFindings: Map<string, Finding[]>
    /** The latest plan's lines by device when they can't be applied, shown under the answer if it leaves them out. */
    unappliedPlan?: Map<string, string[]>
    /** The user asked about the open devices' state now (what's wrong, is BGP up). */
    askedAboutState?: boolean
    /** Every planned change is kept: the plan's devices and links, shown under the answer. */
    keptPlan?: string
    /** propose_config_change calls in this run: how many showed a change, how many failed. */
    configProposals?: ConfigProposalCount
    /** The open devices this run's tools worked on, by title: an answer's claims about any other get a note. */
    touchedDevices: Set<string>
}

/**
 * A configuration change the agent proposed: shown as a card with the diff,
 * approved there, then committed with commit confirmed and kept or rolled
 * back. See utils/junosConfig.ts for the steps.
 */
interface ConfigChange {
    id: string
    /**
     * The terminal its steps run in. A card restored after AI Chat restarted
     * has none until Keep change or Roll back now finds the device's terminal.
     */
    tab?: BaseTerminalTabComponent<any>
    /** The device (deviceConversationKey), to find its terminal again. */
    deviceKey: string
    terminal: string
    /** Junos (commit confirmed), EOS (a session with commit timer) or IOS (revert timer). */
    platform: ConfigPlatform
    /** Junos at a shell prompt: the app starts `cli` for the change (confirm / rollback are one `cli -c`). Otherwise typed at the CLI. */
    mode: 'shell' | 'cli'
    lines: string[]
    summary: string
    diff: string
    diffLines: { text: string, kind: string }[]
    stats?: string
    checkMessages: string
    status: ConfigChangeStatus
    minutes: number
    createdAt: number
    deadline?: number
    /** Time left before Junos rolls it back, as m:ss. */
    remaining?: string
    /** IOS: the newest change before the preview, to notice someone else's. */
    commitBefore?: string
    /** Junos and EOS: the session with the lines loaded is open, waiting for the approval. */
    held?: boolean
    /** The card shows only its first line (unset: finished cards do). */
    collapsed?: boolean
    /** The staged `load set` file, at a shell prompt. */
    path?: string
    /** EOS: the session that holds the change. */
    session?: string
    /** IOS: the running configuration before the change, for the diff. */
    before?: string[]
    note?: string
    /** When it was kept or rolled back, and by whom (the user, the agent, the device's timer). */
    settledAt?: number
    settledBy?: ConfigChangeSettledBy
    approve?: (approved: boolean) => void
    /**
     * One plan's changes on several devices, shown together: each is checked
     * first, then they commit together once every card is answered (Approve
     * all, or each card's own Approve / Cancel).
     */
    group?: string
    /** In a group: this card's answer, while it waits for the other cards. */
    groupAnswer?: 'approved' | 'cancelled'
    /** Committed without the card's Approve (AI Chat settings). */
    autoApproved?: boolean
    timer?: ReturnType<typeof setInterval>
}

/** A change with a terminal to type into. */
type AttachedConfigChange = ConfigChange & { tab: BaseTerminalTabComponent<any> }

/** What is saved of a change: no terminal, no running configuration. */
function storedConfigChangeOf (change: ConfigChange): StoredConfigChange {
    return {
        id: change.id,
        deviceKey: change.deviceKey,
        terminal: change.terminal,
        platform: change.platform,
        mode: change.mode,
        lines: change.lines,
        summary: change.summary,
        diff: change.diff,
        diffLines: change.diffLines,
        ...change.stats !== undefined ? { stats: change.stats } : {},
        checkMessages: change.checkMessages,
        status: change.status,
        minutes: change.minutes,
        createdAt: change.createdAt,
        ...change.deadline !== undefined ? { deadline: change.deadline } : {},
        ...change.session !== undefined ? { session: change.session } : {},
        ...change.note !== undefined ? { note: change.note } : {},
        ...change.settledAt !== undefined ? { settledAt: change.settledAt } : {},
        ...change.settledBy !== undefined ? { settledBy: change.settledBy } : {},
        ...change.collapsed !== undefined ? { collapsed: change.collapsed } : {},
    }
}

/** Whether a process still runs (another window's renderer). */
function processRunning (pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch (err) {
        return (err as { code?: string } | null)?.code === 'EPERM'
    }
}

/** A time of day, as the cards show deadlines. */
function configClock (time: number): string {
    return new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

/** After the commit step: waiting for confirmation, or finished with this result for the agent. */
type ConfigCommitOutcome = { kind: 'pending' } | { kind: 'done', result: AgentToolExecutionResult }

interface AgentToolExecutionResult {
    ok: boolean
    message: string
    data?: unknown
    terminate?: boolean
    summary?: string
    /** Shown under the answer; not sent to the model (see runAgentToolCalls). */
    trailHints?: AgentTrailHint[]
    /** check_network_health's findings by device, for the answer's note; not sent to the model. */
    healthFindings?: Map<string, Finding[]>
    /** A plan's lines by device that can't be applied (configuration changes off), for the answer; not sent to the model. */
    unappliedPlan?: Map<string, string[]>
    /** Every planned change is kept: the plan for under the answer; not sent to the model. */
    keptPlan?: string
}

type DeviceVendor = 'juniper' | 'cisco' | 'arista'
type DeviceVariant = DeviceOs

interface NetworkAssistantSettings {
    enabled: boolean
    vendor: DeviceVendor
    variant: DeviceVariant
    deviceLabel: string
    osVersion: string
    site: string
    role: string
    includeLastOutput: boolean
    allowCommandRun: boolean
    // When false, skip the "Run command in selected terminal?" dialog.
    // High-risk commands still prompt regardless, because an un-reviewable
    // high-risk send is the kind of foot-gun that shouldn't have a toggle.
    requireConfirmation: boolean
    dryRunCommandMode: boolean
    autoTroubleshootAfterCommand: boolean
    allowlistByVariant: CommandAllowlist
    redactSensitiveData: boolean
    autoAppendRunbookOutput: boolean
    favoriteQuickActionsByVariant: Partial<Record<DeviceVariant, string[]>>
}

interface NetworkOption {
    id: string
    label: string
}

interface TerminalTarget {
    id: string
    title: string
    tab: BaseTerminalTabComponent<any>
}

/** One terminal's part of a check_network_health / discover_topology run. */
interface CommandSetRun {
    target: TerminalTarget
    variant: DeviceVariant
    platform?: ConfigPlatform
    /** Output by command key; a command not run has no entry. */
    outputs: Record<string, string>
    /** Why some or all of it didn't run. */
    notes: string[]
}

interface DirectConnectionRequest {
    credentials: ParsedSshCredentials
    /** From the agent's open_connection call, not typed by the user. */
    requestedByAgent?: boolean
}

interface SuggestedCommand {
    id: string
    command: string
    safe: boolean
    risk: 'low' | 'medium' | 'high'
    reason?: string
    /** Set by Run all. */
    status?: BatchCommandStatus
    /** Seconds Run all has been waiting on this command (shown while it runs). */
    elapsedS?: number
    /** Output captured by Run all (echo and trailing prompt removed). */
    output?: string
    outputOpen?: boolean
}

type CommandAllowlist = Partial<Record<DeviceVariant, string[]>>

interface PendingCommandAnalysis {
    command: string
    /** Output received since the command was sent (its own buffer — see appendTerminalOutput). */
    output: string
    startedAt: number
}

interface QuickAction {
    id: string
    label: string
    command: string
    description?: string
}

interface QuickQuestion {
    id: string
    label: string
    prompt: string
}

interface ActivityEntry {
    id: string
    time: string
    timestamp?: number
    type: 'command' | 'runbook' | 'summary' | 'info'
    title: string
    detail?: string
    tags?: string
}

interface ActivityFilters {
    query: string
    type: ActivityEntry['type'] | 'all'
    tag: string
    timeWindowMinutes?: number | null
}

interface RunbookPack {
    id: string
    label: string
    description: string
    commands: string[]
    notes?: string
}

const NETWORK_ASSISTANT_DEFAULTS: NetworkAssistantSettings = {
    enabled: true,
    vendor: 'juniper',
    variant: 'junos',
    deviceLabel: '',
    osVersion: '',
    site: '',
    role: '',
    includeLastOutput: true,
    allowCommandRun: true,
    requireConfirmation: true,
    dryRunCommandMode: false,
    autoTroubleshootAfterCommand: true,
    allowlistByVariant: {},
    redactSensitiveData: false,
    autoAppendRunbookOutput: false,
    favoriteQuickActionsByVariant: {},
}

const AGENT_DEFAULTS: AgentSettings = {
    enabled: false,
    maxRounds: 10,
    intent: 'auto',
    autoRunSafeCommands: false,
    autoDisabled: false,
    allowConfigChanges: false,
    commitConfirmMinutes: COMMIT_CONFIRM_DEFAULT_MINUTES,
    autoApproveConfigChanges: false,
}

const NETWORK_OUTPUT_MAX_CHARS = 6000
const COMMAND_OUTPUT_MAX_CHARS = 8000
// An agent run keeps far more: the model gets a fitted copy (fitOutput), which
// can keep every interface of a large switch's show interfaces only if the
// capture still has them. At 8000, all but the last few were dropped unseen.
const AGENT_RUN_CAPTURE_MAX_CHARS = 400_000
const RUNBOOK_OUTPUT_MAX_CHARS = 4000
const COMMAND_ANALYSIS_DEBOUNCE_MS = 800
// 8s was too short for Junos "show interfaces * extensive" on large
// chassis — command renders for 10-15s, our wait expired first and
// we'd fire the auto-analysis with zero captured output, then
// mislead the model with a stale-context fallback. 20s covers most
// slow reads without feeling dead.
const COMMAND_ANALYSIS_MAX_WAIT_MS = 20000
const SESSION_LOG_SUMMARY_MAX_BYTES = 120_000
// CHAT_REQUEST_* constants moved to src/providers/constants.ts so
// provider files share the same timeout/retry budget. Imported at
// the top of this file.
const CHAT_HISTORY_MAX_MESSAGES = 200
const CHAT_HISTORY_PERSIST_DEBOUNCE_MS = 250
const AGENT_MAX_ROUNDS_LIMIT = 30
/** The config default before agent runs could plan and wait for output. */
const LEGACY_AGENT_DEFAULT_ROUNDS = 4
const AGENT_TOOL_RESULT_MAX_CHARS = 12000
/** How much of an MCP call's arguments the approval dialog shows. */
const MCP_APPROVAL_ARGS_MAX = 6000
/** More MCP tools than this and Settings → MCP cautions about small models (see mcpManyToolsWarning). */
const MCP_MANY_TOOLS = 20
/** Tool-result fields the redactor leaves alone (terminal ids the model passes back). */
const AGENT_RESULT_ID_KEYS: ReadonlySet<string> = new Set(['id', 'activeTerminalId', 'targetId'])
const AGENT_MULTI_RUN_MAX_TERMINALS = 20
/** Plan and step markers shown in the agent trail. */
const AGENT_STATUS_MARKS: Record<string, string> = {
    pending: '○',
    in_progress: '▸',
    done: '✓',
    running: '…',
    failed: '✕',
}

const DEVICE_VENDORS: NetworkOption[] = [
    { id: 'juniper', label: 'Juniper' },
    { id: 'cisco', label: 'Cisco' },
    { id: 'arista', label: 'Arista' },
]

const DEVICE_VARIANTS: Record<DeviceVendor, NetworkOption[]> = {
    juniper: [
        { id: 'junos', label: 'Junos' },
        { id: 'evo', label: 'EVO' },
        { id: 'onie', label: 'ONIE' },
    ],
    cisco: [
        { id: 'ios', label: 'IOS' },
        { id: 'ios-xe', label: 'IOS XE' },
        { id: 'ios-xr', label: 'IOS XR' },
        { id: 'nx-os', label: 'NX-OS' },
    ],
    arista: [
        { id: 'eos', label: 'EOS' },
    ],
}

// Bare `request` is not allowlisted: on Junos/evo it reaches zeroize, halt,
// software install, FPC offline and PFE/shell execution.
// Covers Ollama loading the small extractor model on first use.
const LOCAL_TARGET_EXTRACTOR_TIMEOUT_MS = 15_000

// Run all: a command is done when output has been idle 2.5 s, or 0.4 s after
// it ends at a prompt; 30 s at most per command.
const RUN_ALL_WAIT = { idleMs: 2500, promptSettleMs: 400, maxMs: 30_000 }
// A reply at least this long that repeats its last tool call is taken as the answer.
const REPEAT_ANSWER_MIN_CHARS = 400
// A commit on Junos Evolved can take a minute; nothing prints until it ends.
const CONFIG_STEP_WAIT: CommandWaitOptions = { idleMs: 2500, promptSettleMs: 400, maxMs: 180_000 }
// IOS: the whole running configuration is read before and after a change.
const RUNNING_CONFIG_MAX_CHARS = 4_000_000
// Longest the agent's Keep or Roll back waits for one already running (the user's click) to finish.
const CONFIG_STEP_WAIT_MS = 120_000
const CONFIG_OPEN_STATUSES: ConfigChangeStatus[] = ['checking', 'awaiting-approval', 'committing', 'pending-confirm', 'confirming', 'rolling-back']
const CONFIG_STATUS_LABELS: Record<ConfigChangeStatus, string> = {
    checking: 'Checking…',
    'awaiting-approval': 'Waiting for your approval',
    committing: 'Committing…',
    'pending-confirm': 'Committed, not confirmed',
    confirming: 'Confirming…',
    'rolling-back': 'Rolling back…',
    confirmed: 'Kept',
    'rolled-back': 'Rolled back',
    expired: 'Rolled back by the device',
    cancelled: 'Cancelled',
    failed: 'Not committed',
    'no-change': 'No change needed',
    unprotected: 'Applied, no automatic rollback',
}

/** `text` ending in a full stop, so a sentence can follow it. */
function asSentence (text: string): string {
    return /[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`
}

/** A diff compared without spacing differences. */
function normalizeDiff (diff: string): string {
    return diff.split('\n').map(line => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n')
}

/** Why a configuration step didn't finish, for the model and the card. */
function configRunProblem (status: AgentRunStatus, output: string): string {
    return status === 'timeout'
        ? `no prompt came back within ${CONFIG_STEP_WAIT.maxMs / 60_000} minutes`
        : describeRunOutcome(status, output)
}
const RUN_ALL_ANALYSIS_MAX_CHARS = 16_000

const SAFE_COMMAND_PREFIXES: Record<DeviceVariant, string[]> = {
    junos: ['show', 'monitor', 'request support information', 'ping', 'traceroute'],
    evo: ['show', 'monitor', 'request support information', 'ping', 'traceroute', 'ip', 'ifconfig', 'ethtool', 'uname', 'uptime', 'dmesg'],
    onie: ['onie-show', 'ip', 'ifconfig', 'ethtool', 'uname', 'uptime', 'dmesg', 'ls', 'cat'],
    ios: ['show', 'ping', 'traceroute'],
    'ios-xe': ['show', 'ping', 'traceroute'],
    'ios-xr': ['show', 'admin show', 'ping', 'traceroute'],
    'nx-os': ['show', 'ping', 'traceroute'],
    eos: ['show', 'ping', 'traceroute'],
}

const QUICK_ACTIONS_BY_VARIANT: Record<DeviceVariant, QuickAction[]> = {
    junos: [
        { id: 'junos-interfaces-terse', label: 'Interfaces terse', command: 'show interfaces terse' },
        { id: 'junos-bgp-summary', label: 'BGP summary', command: 'show bgp summary' },
        { id: 'junos-chassis-alarms', label: 'Chassis alarms', command: 'show chassis alarms' },
        { id: 'junos-lldp', label: 'LLDP neighbors', command: 'show lldp neighbors' },
    ],
    evo: [
        { id: 'evo-ip-link', label: 'IP link', command: 'ip link show' },
        { id: 'evo-ip-route', label: 'IP route', command: 'ip route show' },
        { id: 'evo-dmesg', label: 'Kernel logs', command: 'dmesg | tail -n 50' },
    ],
    onie: [
        { id: 'onie-show', label: 'ONIE show', command: 'onie-show' },
        { id: 'onie-ip-addr', label: 'IP addr', command: 'ip addr show' },
        { id: 'onie-dmesg', label: 'Kernel logs', command: 'dmesg | tail -n 50' },
    ],
    ios: [
        { id: 'ios-int-status', label: 'Interface status', command: 'show interfaces status' },
        { id: 'ios-bgp', label: 'BGP summary', command: 'show ip bgp summary' },
        { id: 'ios-cdp', label: 'CDP neighbors', command: 'show cdp neighbors' },
        { id: 'ios-version', label: 'Version', command: 'show version' },
    ],
    'ios-xe': [
        { id: 'iosxe-int-status', label: 'Interface status', command: 'show interfaces status' },
        { id: 'iosxe-bgp', label: 'BGP summary', command: 'show ip bgp summary' },
        { id: 'iosxe-lldp', label: 'LLDP neighbors', command: 'show lldp neighbors' },
        { id: 'iosxe-version', label: 'Version', command: 'show version' },
    ],
    'ios-xr': [
        { id: 'iosxr-int-brief', label: 'Interfaces brief', command: 'show interfaces brief' },
        { id: 'iosxr-bgp', label: 'BGP summary', command: 'show bgp summary' },
        { id: 'iosxr-lldp', label: 'LLDP neighbors', command: 'show lldp neighbors' },
        { id: 'iosxr-platform', label: 'Platform', command: 'show platform' },
    ],
    'nx-os': [
        { id: 'nxos-int-status', label: 'Interface status', command: 'show interface status' },
        { id: 'nxos-bgp', label: 'BGP summary', command: 'show bgp summary' },
        { id: 'nxos-cdp', label: 'CDP neighbors', command: 'show cdp neighbors' },
        { id: 'nxos-system', label: 'System resources', command: 'show system resources' },
    ],
    eos: [
        { id: 'eos-int-status', label: 'Interface status', command: 'show interfaces status' },
        { id: 'eos-bgp', label: 'BGP summary', command: 'show ip bgp summary' },
        { id: 'eos-lldp', label: 'LLDP neighbors', command: 'show lldp neighbors' },
        { id: 'eos-version', label: 'Version', command: 'show version' },
    ],
}

const QUICK_QUESTIONS: QuickQuestion[] = [
    { id: 'qq-open-ssh', label: 'Open SSH', prompt: 'open ssh connection' },
    { id: 'qq-open-telnet', label: 'Open Telnet', prompt: 'open telnet connection' },
    { id: 'qq-summary', label: 'Summarize output', prompt: 'Summarize the latest terminal output.' },
    { id: 'qq-interface-status', label: 'Interface status', prompt: 'Check interface status and highlight any down links.' },
    { id: 'qq-bgp-check', label: 'BGP check', prompt: 'Check BGP summary and highlight any issues.' },
]

const RUNBOOKS_BY_VARIANT: Record<DeviceVariant, RunbookPack[]> = {
    junos: [
        {
            id: 'junos-interface',
            label: 'Interface health',
            description: 'Status, optics, and error counters.',
            commands: [
                'show interfaces terse',
                'show interfaces diagnostics optics',
                'show interfaces extensive | match "Physical|Input errors|Output errors|CRC"',
            ],
            notes: [
                'Objective: Monitor the health of network interfaces on a device.',
                '',
                'Commands:',
                '1) show interfaces terse',
                '   Purpose: Display a concise view of all interfaces, including their status and IP addresses.',
                '   Output: Interface status (up/down), IP address (if configured), Protocol (if configured).',
                '   Example:',
                '     Interface            IP Address      Status      Protocol',
                '     Gi0/0                10.1.1.1       up          up',
                '     Gi0/1                unassigned     down        down',
                '',
                '2) show interfaces diagnostics optics',
                '   Purpose: Display detailed information about the interface optics including temperature, voltage, and signal levels.',
                '   Output: Interface name, optical signal levels (Rx/Tx), temperature, voltage.',
                '   Example:',
                '     Interface: Gi0/0',
                '     Optical Signal Levels:',
                '       Rx: -3.5 dBm',
                '       Tx: -3.5 dBm',
                '     Temperature: 25.0 C',
                '     Voltage: 3.3V',
                '',
                '3) show interfaces extensive | match "Physical|Input errors|Output errors|CRC"',
                '   Purpose: Display interface statistics including physical, input, output, and CRC errors.',
                '   Output: Interface name, physical errors, input errors, output errors, CRC errors.',
                '   Example:',
                '     Interface: Gi0/0',
                '     Physical errors: 0',
                '     Input errors: 0',
                '     Output errors: 0',
                '     CRC errors: 0',
                '',
                'Troubleshooting steps:',
                '1) Check status using show interfaces terse. If an interface is down, investigate the reason.',
                '2) Use diagnostics optics to check signal levels and temperature. If signal levels are low or temperature is high, suspect hardware.',
                '3) Use the extensive match to check errors. If errors exist, investigate the cause and take corrective action.',
            ].join('\n'),
        },
        {
            id: 'junos-bgp',
            label: 'BGP summary',
            description: 'Peer state and route counts.',
            commands: [
                'show bgp summary',
                'show route summary',
            ],
        },
        {
            id: 'junos-lldp',
            label: 'LLDP neighbors',
            description: 'Neighbor discovery.',
            commands: [
                'show lldp neighbors',
                'show lldp neighbors detail',
            ],
        },
        {
            id: 'junos-system',
            label: 'System health',
            description: 'Alarms, environment, uptime.',
            commands: [
                'show chassis alarms',
                'show chassis environment',
                'show system uptime',
            ],
        },
    ],
    evo: [
        {
            id: 'evo-interface',
            label: 'Interface health',
            description: 'Link state and counters.',
            commands: [
                'ip link show',
                'ip -s link',
                'ethtool -S <interface>',
            ],
        },
        {
            id: 'evo-routing',
            label: 'Routing summary',
            description: 'Routes and neighbors.',
            commands: [
                'ip route show',
                'ip -6 route show',
            ],
        },
        {
            id: 'evo-system',
            label: 'System health',
            description: 'Kernel messages and load.',
            commands: [
                'uptime',
                'dmesg | tail -n 50',
            ],
        },
    ],
    onie: [
        {
            id: 'onie-system',
            label: 'System health',
            description: 'Basic OS info and logs.',
            commands: [
                'onie-show',
                'uname -a',
                'dmesg | tail -n 50',
            ],
        },
        {
            id: 'onie-interface',
            label: 'Interface health',
            description: 'Link state and addressing.',
            commands: [
                'ip link show',
                'ip addr show',
            ],
        },
    ],
    ios: [
        {
            id: 'ios-interface',
            label: 'Interface health',
            description: 'Status and errors.',
            commands: [
                'show interfaces status',
                'show interfaces counters errors',
            ],
        },
        {
            id: 'ios-bgp',
            label: 'BGP summary',
            description: 'IPv4/IPv6 peers.',
            commands: [
                'show ip bgp summary',
                'show bgp ipv6 unicast summary',
            ],
        },
        {
            id: 'ios-lldp',
            label: 'LLDP/CDP neighbors',
            description: 'Neighbor discovery.',
            commands: [
                'show lldp neighbors',
                'show cdp neighbors',
            ],
        },
        {
            id: 'ios-system',
            label: 'System health',
            description: 'Version, CPU, memory.',
            commands: [
                'show version',
                'show processes cpu sorted',
                'show processes memory summary',
            ],
        },
    ],
    'ios-xe': [
        {
            id: 'iosxe-interface',
            label: 'Interface health',
            description: 'Status and errors.',
            commands: [
                'show interfaces status',
                'show interfaces counters errors',
            ],
        },
        {
            id: 'iosxe-bgp',
            label: 'BGP summary',
            description: 'IPv4/IPv6 peers.',
            commands: [
                'show ip bgp summary',
                'show bgp ipv6 unicast summary',
            ],
        },
        {
            id: 'iosxe-lldp',
            label: 'LLDP/CDP neighbors',
            description: 'Neighbor discovery.',
            commands: [
                'show lldp neighbors',
                'show cdp neighbors',
            ],
        },
        {
            id: 'iosxe-system',
            label: 'System health',
            description: 'Version, CPU, memory.',
            commands: [
                'show version',
                'show processes cpu sorted',
                'show processes memory summary',
            ],
        },
    ],
    'ios-xr': [
        {
            id: 'iosxr-interface',
            label: 'Interface health',
            description: 'Status and counters.',
            commands: [
                'show interfaces brief',
                'show interfaces counters',
            ],
        },
        {
            id: 'iosxr-bgp',
            label: 'BGP summary',
            description: 'IPv4/IPv6 peers.',
            commands: [
                'show bgp summary',
                'show bgp ipv6 unicast summary',
            ],
        },
        {
            id: 'iosxr-lldp',
            label: 'LLDP neighbors',
            description: 'Neighbor discovery.',
            commands: [
                'show lldp neighbors',
                'show lldp neighbors detail',
            ],
        },
        {
            id: 'iosxr-system',
            label: 'System health',
            description: 'Platform and resources.',
            commands: [
                'show platform',
                'show processes cpu',
                'show processes memory',
            ],
        },
    ],
    'nx-os': [
        {
            id: 'nxos-interface',
            label: 'Interface health',
            description: 'Status and errors.',
            commands: [
                'show interface status',
                'show interface counters errors',
            ],
        },
        {
            id: 'nxos-bgp',
            label: 'BGP summary',
            description: 'IPv4/IPv6 peers.',
            commands: [
                'show bgp summary',
                'show bgp ipv6 unicast summary',
            ],
        },
        {
            id: 'nxos-lldp',
            label: 'LLDP/CDP neighbors',
            description: 'Neighbor discovery.',
            commands: [
                'show lldp neighbors',
                'show cdp neighbors',
            ],
        },
        {
            id: 'nxos-system',
            label: 'System health',
            description: 'Version and resources.',
            commands: [
                'show version',
                'show system resources',
            ],
        },
    ],
    eos: [
        {
            id: 'eos-interface',
            label: 'Interface health',
            description: 'Status and errors.',
            commands: [
                'show interfaces status',
                'show interfaces counters errors',
            ],
        },
        {
            id: 'eos-bgp',
            label: 'BGP summary',
            description: 'IPv4/IPv6 peers.',
            commands: [
                'show ip bgp summary',
                'show ipv6 bgp summary',
            ],
        },
        {
            id: 'eos-lldp',
            label: 'LLDP neighbors',
            description: 'Neighbor discovery.',
            commands: [
                'show lldp neighbors',
                'show lldp neighbors detail',
            ],
        },
        {
            id: 'eos-system',
            label: 'System health',
            description: 'Version and environment.',
            commands: [
                'show version',
                'show processes top once',
                'show environment all',
            ],
        },
    ],
}

const PROVIDER_BY_ID: Record<ChatProvider, ProviderDefinition> = {
    openai: {
        id: 'openai',
        label: 'OpenAI',
        defaultModel: DEFAULT_OPENAI_MODEL,
        defaultBaseUrl: DEFAULT_OPENAI_BASE_URL,
        requiresApiKey: true,
        envPrefix: 'OPENAI',
        knownModels: [
            'gpt-6-luna', 'gpt-6.1-terra',
            'gpt-4.1', 'gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4o', 'gpt-4o-mini',
        ],
    },
    'openai-compatible': {
        id: 'openai-compatible',
        label: 'OpenAI-compatible',
        defaultModel: DEFAULT_OPENAI_MODEL,
        defaultBaseUrl: DEFAULT_OPENAI_BASE_URL,
        requiresApiKey: false,
        envPrefix: 'OPENAI_COMPAT',
    },
    groq: {
        id: 'groq',
        label: 'Groq',
        defaultModel: DEFAULT_GROQ_MODEL,
        defaultBaseUrl: DEFAULT_GROQ_BASE_URL,
        requiresApiKey: true,
        envPrefix: 'GROQ',
        // Groq rotates its catalog fast — these are the ids most likely
        // to still be alive as a seed. The live /models probe overrides
        // them as soon as an API key is present, and a soft warning
        // flags a selected model that isn't in the live list.
        knownModels: [
            'openai/gpt-oss-120b',
            'openai/gpt-oss-20b',
        ],
    },
    anthropic: {
        id: 'anthropic',
        label: 'Anthropic',
        defaultModel: DEFAULT_ANTHROPIC_MODEL,
        defaultBaseUrl: DEFAULT_ANTHROPIC_BASE_URL,
        requiresApiKey: true,
        envPrefix: 'ANTHROPIC',
        knownModels: [
            'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5',
            'claude-fable-5-2',
            'claude-opus-4-5', 'claude-sonnet-4-5', 'claude-haiku-4-5',
            'claude-3-5-sonnet-20241022', 'claude-3-5-haiku-20241022',
            'claude-3-opus-20240229',
        ],
    },
    gemini: {
        id: 'gemini',
        label: 'Google Gemini',
        defaultModel: DEFAULT_GEMINI_MODEL,
        defaultBaseUrl: DEFAULT_GEMINI_BASE_URL,
        requiresApiKey: true,
        envPrefix: 'GEMINI',
        knownModels: [
            'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite',
        ],
    },
    ollama: {
        id: 'ollama',
        label: 'Ollama (Local)',
        defaultModel: DEFAULT_OLLAMA_MODEL,
        defaultBaseUrl: DEFAULT_OLLAMA_BASE_URL,
        requiresApiKey: false,
        envPrefix: 'OLLAMA',
    },
    'tlink-agentic': {
        id: 'tlink-agentic',
        label: 'NexTerm Agentic',
        defaultModel: DEFAULT_TLINK_AGENTIC_MODEL,
        defaultBaseUrl: DEFAULT_TLINK_AGENTIC_BASE_URL,
        requiresApiKey: false,
        envPrefix: 'TLINK_AGENTIC',
    },
    tabby: {
        id: 'tabby',
        label: 'Self-hosted AI',
        // Tabby answers with the chat model it was started with.
        defaultModel: 'default',
        defaultBaseUrl: DEFAULT_TABBY_BASE_URL,
        // Only once Tabby has an admin account; the hint says where to get it.
        requiresApiKey: false,
        envPrefix: 'TABBY',
    },
}

const PROVIDER_ORDER: ChatProvider[] = ['ollama', 'tabby', 'tlink-agentic', 'openai', 'openai-compatible', 'groq', 'anthropic', 'gemini']

function getProviderDefinition (provider: ChatProvider | string): ProviderDefinition {
    return PROVIDER_BY_ID[provider as ChatProvider] ?? PROVIDER_BY_ID.openai
}

function normalizeProvider (provider: ChatProvider | string | undefined | null): ChatProvider {
    if (!provider) {
        return 'openai'
    }
    if (provider === 'tlink-agent' || provider === 'tlink-proxy') {
        return 'tlink-agentic'
    }
    return provider in PROVIDER_BY_ID ? (provider as ChatProvider) : 'openai'
}

function generateId (): string {
    return randomUUID().replace(/-/g, '').slice(0, 12)
}

/** Time-ordered and unique enough for a file name (matches the store's id check). */
function newConversationId (): string {
    return `${Date.now().toString(36)}-${generateId()}`
}

/** First line of the first prompt, shortened, as the conversation's name. */
function conversationTitle (text: string): string {
    const firstLine = text.trim().split(/\r?\n/)[0].replace(/\s+/g, ' ')
    return firstLine.length > 60 ? `${firstLine.slice(0, 57)}…` : firstLine || 'New conversation'
}

/** Tool-call arguments as comparable text (OpenAI sends a JSON string, Anthropic an object). */
/** Parsed JSON, or undefined when the text isn't JSON. */
function parseJsonPayload (text: string): any {
    try {
        return JSON.parse(text)
    } catch {
        return undefined
    }
}

function getEnvValue (name: string): string | null {
    const value = process.env[name]
    if (!value) {
        return null
    }
    const trimmed = value.trim()
    return trimmed.length ? trimmed : null
}

function getEnvNumberMaybe (name: string): number | null {
    const value = getEnvValue(name)
    if (!value) {
        return null
    }
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
}

function normalizeBaseUrl (value: string, fallback: string): string {
    const trimmed = value.trim()
    const base = trimmed || fallback
    return base.replace(/\/$/, '')
}

/** Whether a path is a folder (true), something else (false), or missing (null). */
function folderKind (folder: string): boolean | null {
    try {
        return statSync(folder).isDirectory()
    } catch {
        return null
    }
}

/** A folder holds a git repository: `.git` is a folder, or a file in a worktree. */
function hasGitFolder (folder: string): boolean {
    return existsSync(path.join(folder, '.git'))
}

/** @hidden */
/** How soon a model missing from the installed list makes AI Chat list them again. */
const OLLAMA_MODELS_RECHECK_MS = 3000

@Component({
    standalone: false,
    selector: 'chat-tab',
    templateUrl: './chatTab.component.pug',
    styleUrls: ['./chatTab.component.scss'],
})

export class ChatTabComponent extends BaseTabComponent implements AfterViewInit {
    @HostBinding('class.chat-tab-host') hostClass = true
    @HostBinding('style.--chat-bg') chatBg = 'var(--body-bg)'
    @HostBinding('style.--chat-fg') chatFg = 'var(--theme-fg)'
    @HostBinding('style.--chat-muted') chatMuted = 'var(--theme-fg-more)'
    // A tint of the text colour, so borders show on any surface. It was
    // --theme-bg-more-2, the same colour as the panels and cards it framed,
    // so pills, chips, pickers and cards lost their outline in both themes.
    @HostBinding('style.--chat-border') chatBorder = 'color-mix(in srgb, var(--chat-fg) 18%, transparent)'
    @HostBinding('style.--chat-header-bg') chatHeaderBg = 'var(--theme-bg-more)'
    @HostBinding('style.--chat-header-fg') chatHeaderFg = 'var(--chat-fg)'
    @HostBinding('style.--chat-panel-bg') chatPanelBg = 'var(--theme-bg-more-2)'
    @HostBinding('style.--chat-input-bg') chatInputBg = 'var(--theme-bg)'
    @HostBinding('style.--chat-input-fg') chatInputFg = 'var(--chat-fg)'
    @HostBinding('style.--chat-accent') chatAccent = 'var(--theme-primary)'
    @HostBinding('style.--chat-user-bg') chatUserBg = 'var(--theme-primary)'
    @HostBinding('style.--chat-user-fg') chatUserFg = 'var(--theme-primary-fg)'
    @HostBinding('style.--chat-assistant-bg') chatAssistantBg = 'var(--theme-bg-more)'
    @HostBinding('style.--chat-assistant-fg') chatAssistantFg = 'var(--chat-fg)'
    @HostBinding('style.--chat-error-bg') chatErrorBg = 'rgba(255, 0, 0, 0.08)'
    @HostBinding('style.--chat-error-fg') chatErrorFg = 'var(--theme-danger)'

    @ViewChild('messagesContainer') messagesRef?: ElementRef<HTMLElement>
    /** Shown when the user has scrolled up, away from the newest messages. */
    showJumpToLatest = false
    /** Keep the newest message in view; false while the user reads further up. */
    private followLatest = true
    /** Where the user left the list, to put it back when the tab shows again. */
    private messagesScrollTop = 0
    private messagesResize?: ResizeObserver
    private readonly zone: NgZone
    @ViewChild('draftInput') draftInputRef?: ElementRef<HTMLTextAreaElement>
    @ViewChild('activitySearch') activitySearchRef?: ElementRef<HTMLInputElement>
    @ViewChild('terminalSelect') terminalSelectRef?: ElementRef<HTMLSelectElement>
    @ViewChild('profileNameInput') profileNameInputRef?: ElementRef<HTMLInputElement>
    @ViewChild('modelChipsContainer') modelChipsContainerRef?: ElementRef<HTMLElement>
    @ViewChild('chatSearchInput') chatSearchInputRef?: ElementRef<HTMLInputElement>

    messages: ChatMessage[] = []
    draft = ''

    // Prompt history for ↑/↓ recall in the input. Capped so a
    // marathon session doesn't eat memory. promptHistoryStash holds
    // whatever the user was typing before they hit ↑, so the newest
    // ↓ step restores it.
    private promptHistory: string[] = []
    private promptHistoryCursor = -1
    private promptHistoryStash = ''
    private static readonly PROMPT_HISTORY_LIMIT = 50
    sending = false
    showSettings = false
    // Collapsed state: drawer slides off-screen, leaving only its
    // left-edge handle visible so the user can bring it back without
    // fully closing it (and losing dirty-state context).
    settingsCollapsed = false
    // Which tab the settings drawer shows. Lets the three cards
    // (AI Provider / Network Context / Quick Questions) coexist without
    // the user scrolling through all of them to find the one they want.
    activeSettingsTab: 'provider' | 'context' | 'shortcuts' | 'mcp' = 'provider'
    // Dirty-tracking baselines. JSON snapshot of the form at the last
    // save (or at open). The footer bar + per-tab dot indicator compare
    // the current form against this baseline to detect unsaved edits.
    // Shortcuts auto-saves so it never contributes to a dirty state.
    private providerBaseline = ''
    private contextBaseline = ''

    profiles: ChatProfile[] = []
    activeProfileId = ''
    profileForm: ChatProfile = this.createProfile('ollama')
    providers = PROVIDER_ORDER.map(provider => getProviderDefinition(provider))

    envPrefix = ''
    envHasApiKey = false
    envModel = ''
    envBaseUrl = ''
    envSystemPromptSet = false
    envApiKeyPlaceholder = ''
    envSystemPromptPlaceholder = 'Optional system prompt'
    apiKeyHint = 'API key is stored per profile.'

    /** The saved key is still encrypted: it was saved on another computer, or the keychain refused access. */
    get apiKeyUnreadable (): boolean {
        return isEncryptedSecret(this.profileForm.apiKey)
    }

    activeProfileName = ''
    activeProviderLabel = ''
    providerDefaultsModel = DEFAULT_OLLAMA_MODEL
    providerDefaultsBaseUrl = DEFAULT_OLLAMA_BASE_URL

    effectiveModel = DEFAULT_OLLAMA_MODEL
    effectiveBaseUrl = DEFAULT_OLLAMA_BASE_URL

    // Installed-model autocomplete for the profile Model field. Populated
    // from Ollama's /api/tags when the active profile uses the ollama
    // provider. Also drives the "model not installed" warning below the
    // field — same warning shape as tlink-ai-assistant's sidebar settings.
    ollamaInstalledModels: string[] = []
    ollamaInstalledModelsLoading = false
    // "Upload your own model" (Ollama provider): a GGUF file sent to the
    // profile's Ollama server and made into a model there.
    ownModelOpen = false
    ownModelFile: { path: string, name: string, size: number } | null = null
    ownModelName = ''
    ownModelContext = OLLAMA_UPLOAD_DEFAULT_CONTEXT
    ownModelTemplateFrom = ''
    ownModelProgress: OllamaUploadProgress | null = null
    ownModelResult: { ok: boolean, text: string } | null = null
    readonly ownModelContexts = OLLAMA_UPLOAD_CONTEXTS
    private ownModelAbort: AbortController | null = null
    private ownModelProgressShownAt = 0
    private ollamaInstalledModelsLastBase = ''
    private ollamaInstalledModelsFetchedAt = 0
    private ollamaModelRecheckTimer: ReturnType<typeof setTimeout> | undefined = undefined

    // Header status pill — single source of truth for whether the active
    // provider is reachable. 'unknown' before the first probe lands so we
    // don't false-colour the dot red/green on cold start.
    providerHealth: 'unknown' | 'online' | 'offline' | 'slow' = 'unknown'
    providerLatencyMs: number | null = null
    systemPromptSet = false
    missingApiKey = false
    agentModeSupported = true
    agentModeActive = false
    /** Why Agent mode can't run on the current provider ('' when it can), shown where it's offered. */
    agentUnsupportedReason = ''
    /** Set while the Self-hosted AI server runs its chat model itself, which can't call tools. */
    private selfHostedAgentBlock = ''
    /** The chat model the Self-hosted AI server runs, from its health check ('' until known). */
    selfHostedChatModel = ''
    /** Set when the model's name says it's small: shown in the header while the agent is on. */
    smallModelHint = ''
    /** Ollama context sizes this tab asked for, per model (see ollamaNative). */
    private ollamaContext = createOllamaContextMemory()

    networkForm: NetworkAssistantSettings = { ...NETWORK_ASSISTANT_DEFAULTS, autoAppendRunbookOutput: false }
    /** Configuration changes the agent proposed in this tab, as cards above the input. */
    configChanges: ConfigChange[] = []
    // Every change id this window has shown, so the saved file drops the cards it removes.
    private knownConfigChangeIds = new Set<string>()
    private configChangesSaveQueued = false
    readonly commitConfirmMaxMinutes = COMMIT_CONFIRM_MAX_MINUTES
    agentForm: AgentSettings = { ...AGENT_DEFAULTS }
    agentIntentOptions: { id: AgentIntent, label: string }[] = [
        { id: 'auto', label: 'Auto' },
        { id: 'code', label: 'Code / Command' },
        { id: 'translate', label: 'Translate' },
        { id: 'summarize', label: 'Summarize' },
        { id: 'vision', label: 'Vision' },
        { id: 'audio', label: 'Audio' },
        { id: 'default', label: 'General' },
    ]

    networkVendors = DEVICE_VENDORS
    networkVariants = DEVICE_VARIANTS.juniper

    terminalTargets: TerminalTarget[] = []
    activeTerminalId = ''
    lastTerminalTitle = ''
    suggestedCommands: SuggestedCommand[] = []
    suggestedCommandsCollapsed = false
    /**
     * What Delete (one message) or Clear (all of them) took out last, for
     * the Undo line under the messages. Kept until the next message is
     * sent, the next Delete or Clear, or another conversation is opened.
     */
    chatUndo: { text: string, removed: RemovedItem<ChatMessage>[], suggestedCommands: SuggestedCommand[] } | null = null
    terminalOutput = ''
    runbookPacks: RunbookPack[] = []
    quickActions: QuickAction[] = []
    quickQuestions: QuickQuestion[] = QUICK_QUESTIONS.map(question => ({ ...question }))
    pinnedQuickActions: QuickAction[] = []
    parsedSummary = ''
    runningRunbookId = ''
    allowlistText = ''
    runbookOutputBuffer = ''
    runbookOutputTruncated = false
    lastRunbookOutput = ''
    lastRunbookLabel = ''
    lastRunbookAt = 0
    activityLog: ActivityEntry[] = []
    exportMenuOpen = false
    summarizingLog = false
    activityFilterQuery = ''
    activityFilterType: ActivityEntry['type'] | 'all' = 'all'
    activityFilterTag = ''
    activityFilterWindowMinutes: number | null = null
    redactionPreview = ''
    redactionPreviewVisible = false
    quickQuestionEditMode = false
    providerDiagnosticsRunning = false
    providerDiagnosticsStatus: 'idle' | 'success' | 'error' = 'idle'
    providerDiagnosticsMessage = ''

    // Per-provider remote model cache. Populated on API-key blur or
    // provider change by probing the provider's /models endpoint, so the
    // Model field can offer real suggestions instead of forcing the user
    // to look them up on the vendor's website. Keyed by provider id.
    remoteModelsByProvider: Record<string, string[]> = {}
    remoteModelsLoading: Record<string, boolean> = {}
    remoteModelsError: Record<string, string> = {}
    // Parallel map of per-model metadata from the /models probe —
    // context_window, owned_by, max_completion_tokens. Powers the chip
    // tooltip so users can compare models without leaving the picker.
    // Keyed by provider id → model id → { ... }.
    remoteModelsMetaByProvider: Record<string, Record<string, {
        context?: number
        maxOut?: number
        ownedBy?: string
    }>> = {}

    // Persistent per-provider blacklist of ids the server told us we
    // can't use (decommissioned, terms-locked, no chat completions,
    // not in this account). Written to the chat store, hydrated on
    // load — so the picker never re-surfaces a known-bad id after a
    // restart. Users can clear it from Settings if they ever regain
    // access to a model (not exposed yet; see Clear-blacklist TODO).
    modelBlacklist: Record<string, string[]> = {}

    // Set by fetchPayload's model-rejection path, read by Test Connection
    // so the badge surfaces "<model>: has been decommissioned" instead
    // of the generic "No response payload returned" that silent:true
    // otherwise collapses to.
    private lastRequestFailureReason = ''

    // Per-turn token usage captured from the stream (Anthropic's
    // message_delta or OpenAI's include_usage final chunk). Written
    // to the newly-appended assistant message so the usage line
    // persists with the chat history, not just the last turn.
    /** Token usage summed over every request of the current turn (agent mode makes several). */
    private turnUsage?: StreamUsage

    // Terminal-output length at the moment the previous assistant
    // reply completed. A bare-confirmation reply ("yea", "yes", "go")
    // that arrives with the current length unchanged means the user
    // agreed to run commands but never did — short-circuit the send
    // so the model can't fabricate an analysis of output it doesn't
    // have.
    private terminalOutputReceived = 0
    runAllInProgress = false
    /** Run all finished and its analysis is queued (see conversationBusy). */
    private runAllAnalysisPending = false
    runAllDone = 0
    runAllTotal = 0
    private runAllStopRequested = false
    /** A Run-all command got no response: the rest aren't sent to that terminal. */
    private runAllUnanswered = false
    /** Output of the Run-all command currently executing. */
    private runAllCapture: { output: string, lastDataAt: number, startedAt: number, command: string, promptBefore: boolean } | null = null
    private readonly deviceContextByTab = new WeakMap<BaseTerminalTabComponent<any>, { output: string, parsedSummary: string }>()
    /** The device type a terminal's output last showed, once its banner or `show version` scrolled away. */
    private readonly detectedOsByTab = new WeakMap<BaseTerminalTabComponent<any>, DeviceOs>()
    /** Terminals the user said may be typed into while full-screen (tmux, screen). */
    private readonly fullScreenTypingAllowed = new WeakSet<BaseTerminalTabComponent<any>>()
    /** Held terminals are shown one at a time (a run on several targets starts them together). */
    // The reply this turn is writing. Notes posted meanwhile ("Already
    // connected", "Opening…") go above it, so the answer stays last.
    private replyInProgressId: string | null = null
    private heldTerminalQueue: Promise<unknown> = Promise.resolve()
    // Commands the chat sent that were still running when it stopped waiting:
    // until that terminal is back at a prompt, a new command would be typed
    // into the old one as input.
    private readonly commandsStillRunning = new WeakMap<BaseTerminalTabComponent<any>, string>()
    private autoDetectedDeviceLabel = false
    private autoDetectedOsVersion = false
    private terminalOutputReceivedAtLastReply = 0

    private activeTerminal?: BaseTerminalTabComponent<any>
    private terminalOutputSubscription?: Subscription
    private terminalIdByTab = new WeakMap<BaseTerminalTabComponent<any>, string>()
    private lastTerminalTab?: BaseTerminalTabComponent<any>
    private parseTimeout?: number
    private commandAnalysisTimeout?: number
    private pendingCommandAnalysis?: PendingCommandAnalysis
    private activityFilterPersistTimeout?: number
    private quickQuestionPersistTimeout?: number
    private chatHistoryPersistTimeout?: number
    private conversationStore?: ConversationStore
    /** Conversation shown in the chat (may be new and not yet written). */
    currentConversation?: ConversationMeta
    /** What this window last read or wrote of it, to tell another window's saves from its own. */
    private conversationBase?: ConversationSnapshot
    /** Picker contents: this device's conversations, and General/earlier ones. */
    deviceConversations: ConversationMeta[] = []
    otherConversations: ConversationMeta[] = []
    /** The device changed during a reply or Run all; settled once idle. */
    private conversationSwitchPending = false
    /** That change (or one of them) was the user's own terminal pick. */
    private pendingSwitchPickedByUser = false
    /** True while the user changes the target terminal themselves. */
    private terminalPickInProgress = false
    private lastProvider: ChatProvider = 'openai'
    private ollamaPullInProgress = false
    private activeRequestController?: AbortController
    private activeRequestAbortReason: 'cancelled' | 'timeout' | null = null
    /** The last disconnect confirmation was cancelled (read by the agent's disconnect tool). */
    private lastDisconnectCancelled = false
    /** The user declined the agent's last open_connection request. */
    private lastConnectCancelled = false
    /** Bumped on every Stop; lets a local intent detect Stop during its extractor call. */
    private stopRequestCount = 0
    /** discover_topology's last underlay plan: config lines by terminal title, for propose_config_change from_plan. */
    private topologyPlan = new Map<string, string[]>()
    /** The latest plan's devices and links, for under the answer once every change is kept. */
    private keptPlanSummary = ''
    /**
     * The kept plan's delete lines by terminal title, to remove it again when
     * asked; a device leaves once a kept change has deleted all of them. Saved
     * by device (setKeptPlanRemoval) and read again when each run starts.
     */
    private keptPlanRemoval = new Map<string, string[]>()
    /** The user's message in this run asks to take configuration out while a kept plan is on the devices. */
    private removalAsked = false
    /** Devices whose kept-plan removal was committed in this run. */
    private removalCommitted = new Set<string>()
    /** Removals that leave part of the kept plan, refused once (sent again, they go through). */
    private partialRemovalSent = new Set<string>()
    /** run_terminal_command calls refused once because the selected terminal isn't one this run changed. */
    private selectedRunRefused = new Set<string>()
    /** A check or keep refused once in this run because planned devices were still left to apply. */
    private midPlanRefused = false
    /** Planned devices whose change the user cancelled in this run: not asked for again. */
    private planDeclined = new Set<string>()
    /** Groups of changes that are all checked and shown: Approve all is offered for them. */
    private readyConfigGroups = new Set<string>()
    /** When the current agent run started. */
    private agentRunStartedAt = 0
    /** Changes that timed out and rolled back, already told to the user (by id). Only ones settled after the tab opened. */
    private expiryReported = new Set<string>()
    private readonly expiryWatchSince = Date.now()
    /** Terminals whose planned lines were committed (propose_config_change from_plan). */
    private planApplied = new Set<string>()
    /** When each terminal's health check last read its output. */
    private healthCheckedAt = new Map<string, number>()
    /** Planned-lines-minus-a-few calls refused once (sent again, they go through). */
    private planSubsetSent = new Set<string>()
    private tabClosed = false
    /** The configuration change panel shows only its bar; it opens again when a change needs the user. */
    configPanelFolded = false
    private lastAgentCompatibilityWarningForProvider = ''

    constructor (
        private notifications: NotificationsService,
        private app: AppService,
        private platform: PlatformService,
        private profilesService: ProfilesService,
        private passwordStorage: PasswordStorageService,
        private sanitizer: DomSanitizer,
        private hostElement: ElementRef<HTMLElement>,
        private mcp: McpService,
        injector: Injector,
    ) {
        super(injector)
        this.zone = injector.get(NgZone)
        this.setTitle('AI Chat')
        this.icon = null
    }

    ngAfterViewInit (): void {
        const element = this.messagesRef?.nativeElement
        if (!element) {
            return
        }
        this.zone.runOutsideAngular(() => {
            element.addEventListener('scroll', () => this.onMessagesScroll(element), { passive: true })
            // A chat restored at startup loads while its tab is hidden, where
            // scrolling does nothing, and a hidden list forgets its place:
            // when it gets a size again, go to the newest message (or back
            // to where the user was reading).
            this.messagesResize = new ResizeObserver(() => {
                if (element.clientHeight > 0) {
                    element.scrollTop = this.followLatest ? element.scrollHeight : this.messagesScrollTop
                }
            })
            this.messagesResize.observe(element)
        })
    }

    /** "Jump to latest": back to the newest message, and stay there. */
    jumpToLatest (): void {
        this.followLatest = true
        this.showJumpToLatest = false
        const element = this.messagesRef?.nativeElement
        element?.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
    }

    private onMessagesScroll (element: HTMLElement): void {
        if (!element.clientHeight) {
            return
        }
        const fromBottom = element.scrollHeight - element.scrollTop - element.clientHeight
        this.followLatest = fromBottom < 80
        this.messagesScrollTop = element.scrollTop
        const show = fromBottom > element.clientHeight / 2
        if (show !== this.showJumpToLatest) {
            this.zone.run(() => {
                this.showJumpToLatest = show
            })
        }
    }

    /**
     * Memoized markdown-render cache keyed by message id + content length.
     * Streaming AI responses re-enter the template getter every change-
     * detection pass; marked is fast but not free. Cache on id+len so
     * a growing stream re-renders when new tokens arrive but idle
     * messages don't re-parse every CD cycle.
     */
    private _renderedCache = new Map<string, { key: string; html: SafeHtml }>()

    /**
     * Return the rendered chat body for a message. Assistant messages
     * run through marked (markdown + code-block wrappers); user and
     * error messages stay as escaped plain text so user prompts aren't
     * accidentally interpreted as markdown and errors aren't HTML-
     * injected.
     */
    renderMessageBody (message: { id?: string; role: string; content: string }): SafeHtml | string {
        const content = String(message.content ?? '')
        if (message.role !== 'assistant') {
            return content
        }
        const id = message.id || `anon:${content.slice(0, 20)}`
        const key = `${id}:${content.length}`
        const cached = this._renderedCache.get(id)
        if (cached && cached.key === key) {
            return cached.html
        }
        const html = this.sanitizer.bypassSecurityTrustHtml(renderChatMarkdown(content))
        this._renderedCache.set(id, { key, html })
        return html
    }

    /**
     * Build the trust chip's visible text for a message's header.
     * Returns null when there's nothing to show (no trust metadata, or
     * a local message with nothing worth badging).
     */
    getTrustChipText (message: ChatMessage): string | null {
        const t = message.trust
        if (!t) {return null}
        if (message.role === 'user') {
            if (t.scrubbed) {
                return `Scrubbed * ${t.scrubbedCount || 0} redacted`
            }
            if (t.sentUnscrubbed) {
                return `Secrets kept * ${t.scrubbedCount || 0} detected`
            }
            return null
        }
        if (message.role === 'assistant') {
            const kindLabel = t.kind === 'local' ? 'Local' : t.kind === 'cloud' ? 'Cloud' : 'Custom'
            const model = t.model ? ` * ${t.model}` : ''
            return `${kindLabel}${model}`
        }
        return null
    }

    getTrustChipTooltip (message: ChatMessage): string {
        const t = message.trust
        if (!t) {return ''}
        if (message.role === 'user' && t.scrubbed) {
            return `${t.scrubbedCount} secret(s) were redacted before sending to ${t.providerLabel || t.provider || 'the provider'}.`
        }
        if (message.role === 'user' && t.sentUnscrubbed) {
            return `WARNING: ${t.scrubbedCount} potential secret(s) were detected and sent unredacted to ${t.providerLabel || t.provider}.`
        }
        if (message.role === 'assistant') {
            const parts = [
                t.providerLabel || t.provider || 'Unknown provider',
                t.host ? `(${t.host})` : '',
                t.model ? `model: ${t.model}` : '',
            ].filter(Boolean)
            return parts.join(' ')
        }
        return ''
    }

    getTrustChipClass (message: ChatMessage): string {
        const t = message.trust
        if (!t) {return ''}
        if (message.role === 'user') {
            if (t.scrubbed) {return 'trust-chip trust-chip-good'}
            if (t.sentUnscrubbed) {return 'trust-chip trust-chip-warn'}
            return 'trust-chip'
        }
        if (message.role === 'assistant') {
            if (t.kind === 'local') {return 'trust-chip trust-chip-local'}
            if (t.kind === 'cloud') {return 'trust-chip trust-chip-cloud'}
            return 'trust-chip trust-chip-custom'
        }
        return 'trust-chip'
    }

    /**
     * Delegated click handler for Copy / Run buttons rendered inside
     * assistant markdown code blocks by `renderChatMarkdown`.
     *
     * One listener on `.assistant-prose` handles every code block in the
     * message - this survives streaming re-renders without
     * `ngAfterViewChecked` DOM post-processing.
     */
    handleAssistantClick (event: MouseEvent): void {
        const target = event.target as HTMLElement | null
        if (!target) {return}
        // A plain link click would navigate the whole app window (which has
        // Node integration) to a model-chosen page. Open it externally instead.
        const link = target.closest('a[href]')
        if (link) {
            event.preventDefault()
            event.stopPropagation()
            const href = link.getAttribute('href') ?? ''
            if (isSafeChatLinkHref(href)) {
                this.platform.openExternal(href)
            }
            return
        }
        const btn = target.closest('[data-chat-action]')
        if (!btn) {return}
        event.preventDefault()
        event.stopPropagation()
        const action = btn.getAttribute('data-chat-action')
        const wrapper = btn.closest('.code-block-wrapper')
        const codeEl = wrapper?.querySelector('pre > code') as HTMLElement | null
        const code = codeEl?.innerText ?? codeEl?.textContent ?? ''
        if (!code.trim()) {
            console.warn('[chat-tab] handleAssistantClick: empty code block')
            return
        }
        if (action === 'copy') {
            this.copyCodeBlockText(code)
        } else if (action === 'run') {
            void this.runCodeBlockText(code)
        }
    }

    private copyCodeBlockText (code: string): void {
        try {
            this.platform.setClipboard({ text: code })
            const preview = code.length > 60 ? `${code.slice(0, 57)}...` : code
            this.notifications.notice(`Copied: ${preview}`)
        } catch (err) {
            console.error('[chat-tab] copyCodeBlockText failed', err)
            this.notifications.error(`Copy failed: ${String((err)?.message || err)}`)
        }
    }

    private async runCodeBlockText (code: string): Promise<void> {
        // Trim trailing whitespace but keep internal newlines - a
        // multi-line shell block (e.g. `cd foo\nnpm test`) goes to the
        // terminal as-is, letting the shell handle each line.
        const trimmed = cleanModelCommand(code.replace(/\s+$/, ''))
        if (!trimmed) {
            this.notifications.notice('Nothing to run: the block holds only comments.')
            return
        }
        // Every line is checked; a multi-line block comes back as 'medium'
        // and a flagged one as not safe, so runSuggestedCommand confirms
        // both (a flagged one with "Run anyway").
        const safety = this.checkCommandSafety(trimmed)
        await this.runSuggestedCommand(trimmed, safety.safe, 'Code block', safety.risk, safety.reason)
    }

    ngOnDestroy (): void {
        // Closing the tab must stop an agent run (it keeps issuing commands
        // otherwise), stop following the terminal, and not lose pending saves.
        this.tabClosed = true
        clearTimeout(this.ollamaModelRecheckTimer)
        this.cancelActiveRequest()
        // A committed, unconfirmed change rolls back on the device by itself.
        for (const change of this.configChanges) {
            this.stopConfigCountdown(change)
            change.approve?.(false)
        }
        this.terminalOutputSubscription?.unsubscribe()
        this.terminalOutputSubscription = undefined
        this.messagesResize?.disconnect()
        const pendingSaves: [number | undefined, () => void][] = [
            [this.chatHistoryPersistTimeout, () => this.persistChatHistory()],
            [this.quickQuestionPersistTimeout, () => this.persistQuickQuestions()],
            [this.activityFilterPersistTimeout, () => this.persistActivityFilters()],
        ]
        for (const [handle, save] of pendingSaves) {
            if (handle) {
                window.clearTimeout(handle)
                save()
            }
        }
        for (const handle of [this.commandAnalysisTimeout, this.parseTimeout]) {
            if (handle) {
                window.clearTimeout(handle)
            }
        }
        super.ngOnDestroy()
    }

    ngOnInit (): void {
        this.setupTerminalTracking()
        this.restoreConfigChanges()
        this.loadMcpServers()
        this.subscribeUntilDestroyed(this.mcp.status$, status => {
            this.mcpStatus = status
        })
        if (this.config.store) {
            this.initializeFromConfig()
        } else {
            this.refreshEffectiveSettings()
        }
        this.subscribeUntilDestroyed(this.config.ready$, () => {
            this.initializeFromConfig()
        })
        this.subscribeUntilDestroyed(this.config.changed$, () => {
            this.takeSavedSelfHostedTokens()
        })
    }

    /**
     * Signing in under Settings → Self-hosted AI saves the server's API token
     * into the AI Chat profiles that use it. Take it into this tab's copies:
     * the next profile save here writes them back, old token included. The
     * open form follows unless its API key field was edited.
     */
    private takeSavedSelfHostedTokens (): void {
        const saved = this.config.store ? this.getChatStore().profiles : undefined
        if (!Array.isArray(saved)) {
            return
        }
        let changed = false
        for (const profile of this.profiles) {
            if (profile.provider !== 'tabby') {
                continue
            }
            const stored = saved.find((candidate: any) => candidate?.id === profile.id)
            if (!stored || typeof stored.apiKey !== 'string' || stored.apiKey === profile.apiKey) {
                continue
            }
            const previous = profile.apiKey
            profile.apiKey = stored.apiKey
            changed = true
            if (profile.id === this.activeProfileId && this.profileForm.id === profile.id && this.profileForm.apiKey === previous) {
                const wasDirty = this.isProviderDirty
                this.profileForm.apiKey = stored.apiKey
                if (!wasDirty) {
                    this.captureProviderBaseline()
                }
            }
        }
        if (changed) {
            this.resetProviderDiagnostics()
            this.refreshEffectiveSettings()
        }
    }

    private markReady: () => void = () => null
    /**
     * Resolves once the tab has loaded its profiles and conversation (a tab
     * opened by a hotkey is set up only when Angular first renders it).
     */
    readonly ready = new Promise<void>(resolve => {
        this.markReady = resolve
    })

    /** A shortcut as this system writes it, for tooltips. */
    shortcutLabel (shortcut: ChatShortcut): string {
        return chatShortcutLabel(shortcut, process.platform)
    }

    @HostListener('document:keydown', ['$event'])
    onGlobalKeydown (event: KeyboardEvent): void {
        // These are document-level listeners; act only while this chat tab
        // is the focused tab, not from a terminal or another tab.
        if (!this.hasFocus) {
            return
        }
        if (event.key === 'Escape' && this.exportMenuOpen) {
            this.closeExportMenu()
            return
        }
        // Keys clear of the app's hotkeys on each system (chatShortcuts.ts).
        const shortcut = chatShortcutFor(event, process.platform)
        if (shortcut === 'terminal-selector') {
            if (!this.isEditableTarget(event.target)) {
                event.preventDefault()
                this.focusTerminalSelector()
            }
            return
        }
        if (shortcut === 'settings') {
            event.preventDefault()
            this.toggleSettings()
            return
        }
        if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) {
            return
        }
        if (this.isEditableTarget(event.target)) {
            return
        }
        event.preventDefault()
        this.focusActivitySearch()
    }

    @HostListener('document:click', ['$event'])
    onGlobalClick (event: MouseEvent): void {
        if (!this.exportMenuOpen) {
            return
        }
        const target = event.target as HTMLElement | null
        if (target?.closest('.activity-export')) {
            return
        }
        this.closeExportMenu()
    }

    async send (): Promise<void> {
        const prompt = this.getDraftValue().trim()
        if (!prompt || this.sending) {
            return
        }
        // Push into recall history (dedupe immediate repeats, cap at
        // PROMPT_HISTORY_LIMIT). Cursor reset so the next ↑ opens
        // fresh from the newest entry.
        if (this.promptHistory[this.promptHistory.length - 1] !== prompt) {
            this.promptHistory.push(prompt)
            if (this.promptHistory.length > ChatTabComponent.PROMPT_HISTORY_LIMIT) {
                this.promptHistory.shift()
            }
        }
        this.promptHistoryCursor = -1
        this.promptHistoryStash = ''
        this.draft = ''
        if (this.draftInputRef?.nativeElement) {
            this.draftInputRef.nativeElement.value = ''
        }
        await this.sendPrompt(prompt)
    }

    sendQuickQuestion (question: QuickQuestion): void {
        if (this.sending) {
            return
        }
        const prompt = question.prompt.trim()
        if (!prompt.length) {
            return
        }
        this.draft = prompt
        if (this.draftInputRef?.nativeElement) {
            this.draftInputRef.nativeElement.value = prompt
            this.draftInputRef.nativeElement.focus()
        }
        this.send()
    }

    /**
     * The Generate / Explain command hotkeys. Moves to the terminal they were
     * pressed in (so to that device's conversation), builds the request from
     * its selection, last command or recent output, and sends it. While a
     * reply is still streaming the request waits in the input instead: the
     * conversation switch is deferred until then too, and sending now would
     * land in the previous device's conversation.
     */
    askAboutTerminal (kind: TerminalAskKind, source?: BaseTerminalTabComponent<any>): void {
        if (source && source !== this.activeTerminal) {
            this.pickTerminal(source)
        }
        const frontend = (source ?? this.activeTerminal)?.frontend
        // The scrollback, or (a terminal still starting up has no frontend
        // yet) the output this tab has recorded for it.
        const tail = (lines: number) => readTerminalTail(frontend, lines)
            || (this.terminalOutput || '').split('\n').filter(line => line.trim()).slice(-lines).join('\n')
        const prompt = buildTerminalAskPrompt(kind, {
            selection: String(frontend?.getSelection() ?? ''),
            lastCommand: extractLastCommand(tail(10)),
            recentOutput: tail(20),
        })
        if (!prompt) {
            this.appendMessage('error', 'No terminal selection, command or output to work from. Select text in a terminal or run a command first.')
            return
        }
        this.draft = prompt
        const input = this.draftInputRef?.nativeElement
        if (input) {
            input.value = prompt
            input.focus()
        }
        // While a reply or Run all writes to the shown conversation, a
        // switch to this terminal's conversation is deferred, so sending now
        // would land in the wrong one.
        if (this.conversationBusy || this.conversationSwitchPending) {
            this.notifications.notice('AI Chat is busy. Your request is in the input; press Enter to send it when it finishes.')
            return
        }
        // Idle, but showing another device's conversation (e.g. one kept
        // after a terminal change): the request is about this terminal.
        const device = this.currentDevice()
        if (this.currentConversation && this.currentConversation.deviceKey !== device.key) {
            this.openLatestConversation(device)
        }
        void this.send()
    }

    toggleQuickQuestionEditMode (): void {
        this.quickQuestionEditMode = !this.quickQuestionEditMode
    }

    addQuickQuestion (): void {
        this.quickQuestions = [
            ...this.quickQuestions,
            { id: generateId(), label: 'New question', prompt: '' },
        ]
        this.persistQuickQuestions()
    }

    removeQuickQuestion (question: QuickQuestion): void {
        this.quickQuestions = this.quickQuestions.filter(item => item.id !== question.id)
        this.persistQuickQuestions()
    }

    resetQuickQuestions (): void {
        this.quickQuestions = QUICK_QUESTIONS.map(entry => ({ ...entry }))
        this.persistQuickQuestions()
    }

    onQuickQuestionChange (): void {
        this.scheduleQuickQuestionPersist()
    }

    getVisibleQuickQuestions (): QuickQuestion[] {
        return this.quickQuestions.filter(question => question.label.trim().length)
    }

    /**
     * One-click context chips above the input. Prepends a short block
     * describing some aspect of the active terminal into `draft`, then
     * refocuses so the user can keep typing. Mirrors the sidebar's
     * attachContext() so both plugins feel the same.
     *
     * 'last-cmd'    — regex-extracts the last prompt-looking line from
     *                  `terminalOutput` (the buffer this tab already
     *                  keeps in sync with the active terminal).
     * 'last-output' — last ~80 lines of `terminalOutput`.
     * 'selection'   — current xterm selection via activeTerminal.frontend.
     */
    attachContext (kind: 'last-cmd' | 'last-output' | 'selection'): void {
        let block = ''
        let empty = ''
        try {
            switch (kind) {
                case 'last-cmd': {
                    const output = (this.terminalOutput || '').trim()
                    if (!output) {
                        empty = 'No terminal output to extract a command from — run something first.'
                        break
                    }
                    const lines = output.split('\n').filter(l => l.trim())
                    let cmd = ''
                    for (let i = lines.length - 1; i >= 0; i--) {
                        cmd = afterPrompt(lines[i])
                        if (cmd) { break }
                    }
                    if (!cmd) {
                        empty = 'Could not detect a shell prompt in the recent output.'
                        break
                    }
                    block = `Last command I ran: \`${cmd}\`\n\n`
                    break
                }
                case 'last-output': {
                    const lines = (this.terminalOutput || '').split('\n').slice(-80).join('\n').trim()
                    if (!lines) {
                        empty = 'No terminal output to attach — run a command first.'
                        break
                    }
                    block = `Recent terminal output:\n\n\`\`\`\n${lines}\n\`\`\`\n\n`
                    break
                }
                case 'selection': {
                    const sel = ((this.activeTerminal as any)?.frontend?.getSelection?.() || '').trim()
                    if (!sel) {
                        empty = 'No text selected in the active terminal. Highlight something first.'
                        break
                    }
                    block = `From my terminal selection:\n\n\`\`\`\n${sel}\n\`\`\`\n\n`
                    break
                }
            }
        } catch (err) {
            console.warn('[chat-tab] attachContext failed', { kind, err })
            empty = 'Could not read that context from the terminal.'
        }

        if (!block) {
            this.appendMessage('error', empty)
            return
        }

        this.draft = block + (this.draft || '')
        // Yield a tick so Angular's [(ngModel)] updates the textarea before
        // we move the caret and refocus.
        setTimeout(() => {
            const el = this.draftInputRef?.nativeElement
            if (el) {
                el.focus()
                el.selectionStart = el.selectionEnd = el.value.length
            }
        }, 0)
    }

    onInputKeydown (event: KeyboardEvent): void {
        // An input method (Chinese, Japanese, Korean…) is still composing:
        // its Enter picks the characters, it doesn't send. 229: Chromium's
        // keyCode for keys the input method takes, kept for older builds.
        if (event.isComposing || event.keyCode === 229) {
            return
        }
        if (event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault()
            this.send()
            return
        }
        // ↑/↓ recall previous prompts when the caret is at the edge of
        // the textarea — matches most shell/chat conventions. Doesn't
        // interfere with multi-line editing: the arrow key only steals
        // focus when there's nothing to the (up-arrow: above, down-
        // arrow: below) in the draft.
        const target = event.target as HTMLTextAreaElement | null
        if (!target || !this.promptHistory.length) { return }
        const atTop = target.selectionStart === 0 && target.selectionEnd === 0
        const atBottom = target.selectionStart === target.value.length
            && target.selectionEnd === target.value.length
        if (event.key === 'ArrowUp' && atTop) {
            event.preventDefault()
            this.recallPrompt(-1)
        } else if (event.key === 'ArrowDown' && atBottom) {
            event.preventDefault()
            this.recallPrompt(1)
        }
    }

    onDraftInput (event: Event): void {
        const target = event.target as HTMLTextAreaElement | null
        this.draft = target?.value ?? ''
        // User edits reset the recall cursor so the next ↑ starts from
        // the newest entry again.
        this.promptHistoryCursor = -1
    }

    /**
     * Walk through promptHistory with ↑/↓. direction=-1 goes older,
     * +1 goes newer. At the end of the newer walk, restores the draft
     * from before recall started.
     */
    private recallPrompt (direction: -1 | 1): void {
        if (!this.promptHistory.length) { return }
        if (this.promptHistoryCursor === -1) {
            this.promptHistoryStash = this.draft
        }
        const step = stepPromptHistory(this.promptHistory.length, this.promptHistoryCursor, direction)
        this.promptHistoryCursor = step.cursor
        if (step.cursor === -1) {
            if (step.restoreDraft) {
                this.draft = this.promptHistoryStash
            }
            return
        }
        this.draft = this.promptHistory[this.promptHistoryCursor]
        // Move caret to end after recall.
        setTimeout(() => {
            const el = this.draftInputRef?.nativeElement
            if (el) { el.selectionStart = el.selectionEnd = el.value.length }
        }, 0)
    }

    /**
     * Resend the user prompt that preceded a specific error message.
     * The error entry is removed; a fresh assistant turn runs. If no
     * user prompt is found before the error, do nothing.
     */
    retryErrorMessage (errorId: string): void {
        if (this.sending) { return }
        const errorIdx = this.messages.findIndex(m => m.id === errorId && m.role === 'error')
        if (errorIdx === -1) { return }
        let userIdx = -1
        for (let i = errorIdx - 1; i >= 0; i--) {
            if (this.messages[i].role === 'user') { userIdx = i; break }
        }
        if (userIdx === -1) { return }
        const prompt = this.messages[userIdx].content
        this.messages = this.messages.slice(0, userIdx)
        this.scheduleChatHistoryPersist()
        this.draft = prompt
        void this.send()
    }

    /**
     * Drop the last assistant message and resend its originating user
     * prompt. Useful when the answer was off-target or truncated and
     * the user wants another spin without retyping.
     */
    regenerateLastResponse (): void {
        if (this.sending) { return }
        // Find the last assistant message and the user message that
        // preceded it.
        let lastAssistantIdx = -1
        for (let i = this.messages.length - 1; i >= 0; i--) {
            if (this.messages[i].role === 'assistant') { lastAssistantIdx = i; break }
        }
        if (lastAssistantIdx === -1) { return }
        let userIdx = -1
        for (let i = lastAssistantIdx - 1; i >= 0; i--) {
            if (this.messages[i].role === 'user') { userIdx = i; break }
        }
        if (userIdx === -1) { return }
        const prompt = this.messages[userIdx].content
        // Drop the assistant message (and the user message — send() will
        // re-append it) so the new turn replaces, not stacks.
        this.messages = this.messages.slice(0, userIdx)
        this.scheduleChatHistoryPersist()
        this.draft = prompt
        void this.send()
    }

    clear (): void {
        const { removed } = removeItems(this.messages, this.messages)
        this.chatUndo = removed.length ? { text: 'Conversation cleared.', removed, suggestedCommands: this.suggestedCommands } : null
        this.messages = []
        this.suggestedCommands = []
        // Finished configuration cards go with the conversation; one waiting or counting down stays.
        this.configChanges = this.configChanges.filter(change => CONFIG_OPEN_STATUSES.includes(change.status))
        this.scheduleConfigChangesSave()
        this.scheduleChatHistoryPersist()
        this.scrollToBottom()
    }

    /** Delete one message: it leaves the chat and what the AI is sent from now on. Undo puts it back. */
    deleteMessage (message: ChatMessage): void {
        if (this.sending || this.runAllInProgress) {
            return
        }
        const { kept, removed } = removeItems(this.messages, [message])
        if (!removed.length) {
            return
        }
        this.messages = kept
        this.chatUndo = { text: 'Message deleted.', removed, suggestedCommands: [] }
        this.scheduleChatHistoryPersist()
    }

    /** Put back what the last Delete or Clear took out, where it was. */
    undoChatRemoval (): void {
        const undo = this.chatUndo
        if (!undo || this.sending || this.runAllInProgress) {
            return
        }
        this.chatUndo = null
        this.messages = restoreItems(this.messages, undo.removed, message => message.id)
        if (undo.suggestedCommands.length && !this.suggestedCommands.length) {
            this.suggestedCommands = undo.suggestedCommands
        }
        this.scheduleChatHistoryPersist()
        this.scrollToBottom()
    }

    /** A method, not an inline check, so TS doesn't narrow away a Stop that lands during an await. */
    private isAgentRunCancelled (): boolean {
        return this.activeRequestAbortReason === 'cancelled' || this.tabClosed
    }

    cancelActiveRequest (): void {
        // No in-flight request is normal while the agent runs tool calls
        // between rounds; the cancelled flag still stops the next round.
        if (!this.sending) {
            return
        }
        this.stopRequestCount++
        this.activeRequestAbortReason = 'cancelled'
        this.activeRequestController?.abort()
    }

    clearActivityLog (): void {
        this.activityLog = []
    }

    toggleExportMenu (): void {
        this.exportMenuOpen = !this.exportMenuOpen
    }

    closeExportMenu (): void {
        this.exportMenuOpen = false
    }

    clearActivityFilters (): void {
        this.applyActivityFilters()
        this.scheduleActivityFilterPersist()
    }

    clearFiltersAndExportAllCsv (): void {
        this.clearActivityFilters()
        this.exportActivityLogCsv()
    }

    clearFiltersAndExportAllJson (): void {
        this.clearActivityFilters()
        this.exportActivityLogJson()
    }

    resetActivityFiltersToSaved (): void {
        this.loadActivityFilters(this.activeProfileId)
    }

    focusActivitySearch (): void {
        const focusInput = (): void => {
            const input = this.activitySearchRef?.nativeElement
            if (input) {
                input.focus()
                input.select()
            }
        }

        if (!this.showSettings) {
            this.showSettings = true
            this.loadProfiles()
            window.setTimeout(() => focusInput(), 0)
            return
        }

        focusInput()
    }

    focusTerminalSelector (): void {
        const focusSelect = (): void => {
            const select = this.terminalSelectRef?.nativeElement
            if (select) {
                select.focus()
                select.scrollIntoView({ block: 'center' })
            }
        }

        window.setTimeout(() => focusSelect(), 0)
    }

    onActivityFilterChange (): void {
        this.scheduleActivityFilterPersist()
    }

    setActivityType (type: ActivityEntry['type'] | 'all'): void {
        if (type === 'all') {
            this.activityFilterType = 'all'
        } else {
            this.activityFilterType = this.activityFilterType === type ? 'all' : type
        }
        this.scheduleActivityFilterPersist()
    }

    isActivityTypeActive (type: ActivityEntry['type'] | 'all'): boolean {
        return this.activityFilterType === type
    }

    setActivityTimeWindow (minutes: number | null): void {
        if (minutes === null) {
            this.activityFilterWindowMinutes = null
        } else {
            this.activityFilterWindowMinutes = this.activityFilterWindowMinutes === minutes ? null : minutes
        }
        this.scheduleActivityFilterPersist()
    }

    isActivityTimeWindowActive (minutes: number | null): boolean {
        return this.activityFilterWindowMinutes === minutes
    }

    getActivityTags (entry: ActivityEntry): string[] {
        return entry.tags
            ? entry.tags.split(',').map(tag => tag.trim()).filter(Boolean)
            : []
    }

    applyActivityTag (tag: string): void {
        const normalized = tag.trim()
        if (!normalized) {
            return
        }
        if (this.isActivityTagActive(normalized)) {
            this.activityFilterTag = ''
            this.scheduleActivityFilterPersist()
            return
        }
        this.activityFilterTag = normalized
        this.scheduleActivityFilterPersist()
    }

    isActivityTagActive (tag: string): boolean {
        return this.activityFilterTag.trim().toLowerCase() === tag.trim().toLowerCase()
    }

    get filteredActivityLog (): ActivityEntry[] {
        const query = this.activityFilterQuery.trim().toLowerCase()
        const tagQuery = this.activityFilterTag.trim().toLowerCase()
        const typeFilter = this.activityFilterType
        const windowMinutes = this.activityFilterWindowMinutes
        const threshold = windowMinutes ? Date.now() - windowMinutes * 60 * 1000 : null

        if (!query && !tagQuery && typeFilter === 'all' && windowMinutes === null) {
            return this.activityLog
        }

        return this.activityLog.filter(entry => {
            if (typeFilter !== 'all' && entry.type !== typeFilter) {
                return false
            }

            if (threshold !== null) {
                const timestamp = this.getActivityTimestamp(entry)
                if (!timestamp || timestamp < threshold) {
                    return false
                }
            }

            if (tagQuery) {
                const tags = (entry.tags ?? '').toLowerCase()
                if (!tags || !this.matchesAllTokens(tags, tagQuery)) {
                    return false
                }
            }

            if (!query) {
                return true
            }

            const haystack = [
                entry.title,
                entry.detail ?? '',
                entry.tags ?? '',
                entry.type,
            ].join(' ').toLowerCase()

            return this.matchesAllTokens(haystack, query)
        })
    }

    get activityLogMeta (): string {
        if (!this.activityLog.length) {
            return 'No activity yet'
        }
        const filteredCount = this.filteredActivityLog.length
        if (this.isActivityFilterActive()) {
            return `${filteredCount} of ${this.activityLog.length} entries`
        }
        return `${this.activityLog.length} entries`
    }

    get activityTypeCounts (): { type: ActivityEntry['type'] | 'all', label: string, count: number }[] {
        const total = this.activityLog.length
        const counts: Record<ActivityEntry['type'], number> = {
            command: 0,
            runbook: 0,
            summary: 0,
            info: 0,
        }
        for (const entry of this.activityLog) {
            counts[entry.type] += 1
        }
        return [
            { type: 'all', label: 'All', count: total },
            { type: 'command', label: 'Commands', count: counts.command },
            { type: 'runbook', label: 'Runbooks', count: counts.runbook },
            { type: 'summary', label: 'Summaries', count: counts.summary },
            { type: 'info', label: 'Info', count: counts.info },
        ]
    }

    isActivityFilterActive (): boolean {
        return this.activityFilterType !== 'all'
            || this.activityFilterQuery.trim().length > 0
            || this.activityFilterTag.trim().length > 0
            || this.activityFilterWindowMinutes !== null
    }

    exportActivityLogCsv (): void {
        const csv = this.buildActivityCsv(this.activityLog)
        this.platform.setClipboard({ text: csv })
        this.notifications.notice('Activity log copied as CSV')
    }

    exportFilteredActivityLogCsv (): void {
        const csv = this.buildActivityCsv(this.filteredActivityLog)
        this.platform.setClipboard({ text: csv })
        this.notifications.notice('Filtered activity log copied as CSV')
    }

    exportActivityLogJson (): void {
        const payload = JSON.stringify(this.activityLog, null, 2)
        this.platform.setClipboard({ text: payload })
        this.notifications.notice('Activity log copied as JSON')
    }

    exportFilteredActivityLogJson (): void {
        const payload = JSON.stringify(this.filteredActivityLog, null, 2)
        this.platform.setClipboard({ text: payload })
        this.notifications.notice('Filtered activity log copied as JSON')
    }

    exportFilteredActivitySummary (): void {
        const summary = this.buildActivitySummary(this.filteredActivityLog, true, true, false, false)
        this.platform.setClipboard({ text: summary })
        this.notifications.notice('Filtered activity summary copied')
    }

    exportFilteredActivitySummaryNoTags (): void {
        const summary = this.buildActivitySummary(this.filteredActivityLog, true, false, false, false)
        this.platform.setClipboard({ text: summary })
        this.notifications.notice('Filtered activity summary (no tags) copied')
    }

    exportFilteredActivitySummaryTitlesOnly (): void {
        const summary = this.buildActivitySummary(this.filteredActivityLog, true, false, false, true)
        this.platform.setClipboard({ text: summary })
        this.notifications.notice('Filtered activity summary (titles only) copied')
    }

    exportFilteredActivitySummaryTimeTitleOnly (): void {
        const summary = this.buildActivitySummary(this.filteredActivityLog, true, false, true, false)
        this.platform.setClipboard({ text: summary })
        this.notifications.notice('Filtered activity summary (time + title) copied')
    }

    toggleSettings (): void {
        this.showSettings = !this.showSettings
        this.mcpRemoved = null
        this.mcpRestoreMessage = ''
        if (this.showSettings) {
            this.loadMcpServers()
            // Re-opening always expands the drawer; leaving it closed
            // in a collapsed state would be confusing on next open.
            this.settingsCollapsed = false
            this.loadProfiles()
            this.captureContextBaseline()
            void this.loadOllamaInstalledModels()
        }
    }

    toggleSettingsCollapsed (): void {
        this.settingsCollapsed = !this.settingsCollapsed
    }

    // Dedicated close — the drawer's X calls this instead of
    // toggleSettings so a stray double-fire can't reopen it.
    closeSettings (): void {
        this.showSettings = false
        this.mcpRemoved = null
        this.mcpRestoreMessage = ''
    }

    // Arrow-key tab navigation per WAI-ARIA tabs pattern.
    onTabKeydown (event: KeyboardEvent): void {
        const order: Array<'provider' | 'context' | 'shortcuts' | 'mcp'> = ['provider', 'context', 'shortcuts', 'mcp']
        const current = order.indexOf(this.activeSettingsTab)
        let next = current
        if (event.key === 'ArrowRight') {
            next = (current + 1) % order.length
        } else if (event.key === 'ArrowLeft') {
            next = (current - 1 + order.length) % order.length
        } else if (event.key === 'Home') {
            next = 0
        } else if (event.key === 'End') {
            next = order.length - 1
        } else {
            return
        }
        event.preventDefault()
        this.activeSettingsTab = order[next]
    }

    // Footer's Save dispatches to the current tab's save handler.
    // Shortcuts auto-saves so the footer is hidden there.
    saveActiveTab (): void {
        if (this.activeSettingsTab === 'provider') {
            this.saveSettings()
        } else if (this.activeSettingsTab === 'context') {
            this.saveNetworkSettings()
        }
    }

    discardActiveTab (): void {
        if (this.activeSettingsTab === 'provider') {
            this.discardProviderChanges()
        } else if (this.activeSettingsTab === 'context') {
            this.discardContextChanges()
        }
    }

    get activeTabDirty (): boolean {
        if (this.activeSettingsTab === 'provider') {
            return this.isProviderDirty
        }
        if (this.activeSettingsTab === 'context') {
            return this.isContextDirty
        }
        return false
    }

    onProfileChange (): void {
        // Guard against silent data loss: switching profile mid-edit used
        // to wipe profileForm with no warning, even though the footer bar
        // declared "Unsaved changes." If dirty, confirm; cancel reverts
        // the dropdown selection.
        const previousProfileId = this.profileForm.id
        if (previousProfileId && previousProfileId !== this.activeProfileId
            && (this.isProviderDirty || this.isContextDirty)) {
            const ok = window.confirm('You have unsaved changes on this profile. Discard and switch?')
            if (!ok) {
                this.activeProfileId = previousProfileId
                return
            }
        }
        this.loadActiveProfileForm()
        this.loadActivityFilters(this.activeProfileId)
        this.resetProviderDiagnostics()
        this.modelListExpanded = null
        this.apiKeyVisible = false
        this.persistProfiles()
        this.refreshEffectiveSettings()
        // Context baseline captures profileForm.systemPrompt, so it has
        // to re-snapshot on every profile switch — otherwise the Context
        // tab compares the new profile against the old baseline and
        // wrongly declares itself dirty.
        this.captureContextBaseline()
    }

    onProviderChange (): void {
        const provider = normalizeProvider(this.profileForm.provider)
        const nextDefinition = getProviderDefinition(provider)
        const previousDefinition = getProviderDefinition(this.lastProvider)

        // Switching provider nearly always means the old model id is
        // meaningless on the new one (Ollama tag names, OpenAI gpt-*,
        // Anthropic claude-*, Groq llama-* all have their own
        // namespaces). Snap to what the AI settings tab saved for the new
        // provider, as a new profile does, else its default; the API key
        // too, so a profile switched to Self-hosted AI gets the token from
        // signing in there. A key typed for the old provider never stays.
        const switched = provider !== this.lastProvider
        const fields = fieldsForProviderSwitch(
            { baseUrl: this.profileForm.baseUrl, previousDefaultBaseUrl: previousDefinition.defaultBaseUrl, keepTyped: !switched || keepsTypedBaseUrl(this.lastProvider, provider) },
            nextDefinition,
            switched ? this.getSharedProviderConfig(provider) : sharedProviderConfig(null, provider),
        )
        this.profileForm.model = fields.model
        this.profileForm.baseUrl = fields.baseUrl
        if (switched) {
            this.profileForm.apiKey = fields.apiKey
            this.profileForm.name = nameAfterProviderSwitch(
                this.profileForm.name,
                { previous: previousDefinition.label, next: nextDefinition.label },
                base => this.createProfileName(base, this.profileForm.id),
            )
        }

        this.profileForm.provider = provider
        this.lastProvider = provider
        this.resetProviderDiagnostics()
        this.modelListExpanded = null
        this.apiKeyVisible = false

        // Flip Agent Mode off automatically when switching to a
        // provider that can't run it (Tabby, Gemini). The toggle
        // used to stay on and quietly fall back to plain chat with a
        // warning banner — now it matches reality. Remember that the
        // app did it, so picking a provider that can run it turns it
        // back on instead of leaving it off for good.
        const providerLabel = nextDefinition.label
        if (this.agentForm.enabled && !this.supportsAgentProvider(provider)) {
            this.agentForm.enabled = false
            this.agentForm.autoDisabled = true
            this.persistAgentSettings(`Agent mode is off: ${providerLabel} can't run it. It comes back on when you pick a provider that can.`)
        } else if (this.agentForm.autoDisabled && this.supportsAgentProvider(provider)) {
            this.agentForm.enabled = true
            this.agentForm.autoDisabled = false
            this.persistAgentSettings(`Agent mode is back on for ${providerLabel}.`)
        }

        this.refreshEffectiveSettings()

        // Opportunistic prefetch: if the new provider already has a key
        // typed in (common when the user is comparing two providers),
        // populate the model datalist without waiting for another blur.
        if (provider !== 'ollama' && this.profileForm.apiKey?.trim()) {
            void this.refreshModelsForCurrentProvider()
        }
    }

    onNetworkVendorChange (): void {
        const { vendor } = this.networkForm
        this.networkVariants = DEVICE_VARIANTS[vendor] ?? []
        if (!this.networkVariants.find(option => option.id === this.networkForm.variant)) {
            this.networkForm.variant = (this.networkVariants[0]?.id as DeviceVariant) ?? 'junos'
        }
        this.refreshQuickActions()
        this.refreshRunbookPacks()
        this.refreshEffectiveSettings()
        if (this.redactionPreviewVisible) {
            this.updateRedactionPreview()
        }
    }

    onNetworkSettingsChange (): void {
        if (!this.networkForm.enabled) {
            this.suggestedCommands = []
        }
        this.refreshAllowlistText()
        this.refreshQuickActions()
        this.refreshRunbookPacks()
        this.refreshEffectiveSettings()
        if (this.redactionPreviewVisible) {
            this.updateRedactionPreview()
        }
    }

    onAgentSettingsChange (): void {
        this.agentForm = this.normalizeAgentSettings(this.agentForm)
        this.persistAgentSettings()
        this.refreshEffectiveSettings()
    }

    /** The header's Agent button: shown on and off, so the state is always visible and one click away. */
    toggleAgentMode (): void {
        this.agentForm.enabled = !this.agentForm.enabled
        this.onAgentSettingsChange()
    }

    get agentPillTitle (): string {
        return this.agentForm.enabled
            ? 'Agent mode on: the assistant can run commands in the terminal. Click to turn off.'
            : 'Agent mode off: the assistant can\'t run commands and only sees the terminal text. Click to turn on.'
    }

    onAllowlistChange (): void {
        const items = this.allowlistText
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean)
        this.setAllowlistForVariant(this.networkForm.variant, items)
        this.refreshEffectiveSettings()
    }

    resetAllowlist (): void {
        this.setAllowlistForVariant(this.networkForm.variant, [])
        this.refreshAllowlistText()
        this.refreshEffectiveSettings()
    }

    onTerminalTargetChange (): void {
        const target = this.terminalTargets.find(candidate => candidate.id === this.activeTerminalId)
        this.pickTerminal(target?.tab)
    }

    useLastTerminal (): void {
        if (this.lastTerminalTab) {
            this.pickTerminal(this.lastTerminalTab)
        }
    }

    clearCapturedOutput (): void {
        this.terminalOutput = ''
        this.clearPendingCommandAnalysis()
    }

    saveNetworkSettings (): void {
        this.persistNetworkSettings('Network assistant saved')
        this.refreshEffectiveSettings()
        if (this.redactionPreviewVisible) {
            this.updateRedactionPreview()
        }
        this.captureContextBaseline()
    }

    addProfile (): void {
        // Always seed a new profile with the local, no-API-key provider
        // (Ollama) so + Add has a predictable starting point regardless of
        // what the Provider dropdown was last set to on the active profile.
        // The user can switch the Provider from the dropdown afterward.
        const newProfile = this.createProfile('ollama')
        this.profiles = [...this.profiles, newProfile]
        this.activeProfileId = newProfile.id
        this.profileForm = { ...newProfile }
        this.lastProvider = newProfile.provider
        this.loadActivityFilters(newProfile.id)
        this.resetProviderDiagnostics()
        this.persistProfiles('Chat profile added')
        this.refreshEffectiveSettings()
        this.captureProviderBaseline()
        // Drop focus into Profile Name with the auto-generated name
        // pre-selected, so the user can immediately type a custom name
        // instead of hunting for the field and clearing it first.
        setTimeout(() => {
            const input = this.profileNameInputRef?.nativeElement
            if (input) {
                input.focus()
                input.select()
            }
        }, 0)
    }

    deleteProfile (): void {
        if (this.profiles.length <= 1) {
            this.notifications.error('At least one chat profile is required')
            return
        }

        const index = this.profiles.findIndex(profile => profile.id === this.activeProfileId)
        if (index === -1) {
            return
        }
        this.profiles.splice(index, 1)
        const nextProfile = this.profiles[Math.max(0, index - 1)]
        this.activeProfileId = nextProfile.id
        this.profileForm = { ...nextProfile }
        this.lastProvider = nextProfile.provider
        this.loadActivityFilters(this.activeProfileId)
        this.resetProviderDiagnostics()
        this.persistProfiles('Chat profile removed')
        this.refreshEffectiveSettings()
        // Form was just overwritten with nextProfile — rebaseline both
        // tabs so the footer doesn't show a phantom "Unsaved changes"
        // for a profile the user hasn't touched.
        this.captureProviderBaseline()
        this.captureContextBaseline()
        this.modelListExpanded = null
    }

    saveSettings (): void {
        const index = this.profiles.findIndex(profile => profile.id === this.activeProfileId)
        if (index === -1) {
            return
        }

        const validationError = this.validateProfileInput(this.profileForm)
        if (validationError) {
            this.notifications.error(validationError)
            return
        }

        const normalized = this.normalizeProfile(this.profileForm, this.activeProfileId)
        this.profiles[index] = normalized
        this.profileForm = { ...normalized }
        this.lastProvider = normalized.provider
        this.resetProviderDiagnostics()
        this.persistProfiles('Chat profile saved')
        this.refreshEffectiveSettings()
        this.captureProviderBaseline()
        this.captureContextBaseline()
    }

    clearApiKey (): void {
        this.profileForm.apiKey = ''
        this.saveSettings()
    }

    /**
     * Copy all profiles to the clipboard as pretty-printed JSON so the
     * user can back them up or move them to another workstation. Each
     * entry carries name/provider/model/baseUrl/temperature/maxTokens —
     * api keys are stripped so the export isn't a secrets leak.
     */
    async exportProfiles (): Promise<void> {
        const scrubbed = this.profiles.map(profile => ({
            name: profile.name,
            provider: profile.provider,
            model: profile.model,
            baseUrl: profile.baseUrl,
            systemPrompt: profile.systemPrompt,
            temperature: profile.temperature,
            maxTokens: profile.maxTokens,
            reasoningEffort: profile.reasoningEffort,
        }))
        const json = JSON.stringify({ version: 1, profiles: scrubbed }, null, 2)
        try {
            this.platform.setClipboard({ text: json })
            this.notifications.notice(`Copied ${scrubbed.length} profile(s) to clipboard (API keys not included)`)
        } catch (err) {
            this.notifications.error(`Export failed: ${String(err)}`)
        }
    }

    /**
     * Read clipboard JSON and merge profiles. Existing profiles with
     * the same name are skipped so re-importing is idempotent and
     * won't silently overwrite a key the user set on the destination
     * machine.
     */
    async importProfiles (): Promise<void> {
        let text = ''
        try {
            text = await navigator.clipboard.readText()
        } catch (err) {
            this.notifications.error(`Clipboard read failed: ${String(err)}`)
            return
        }
        if (!text.trim()) {
            this.notifications.error('Clipboard is empty')
            return
        }
        let parsed: unknown
        try {
            parsed = JSON.parse(text)
        } catch {
            this.notifications.error('Clipboard does not contain valid JSON')
            return
        }
        const list = (parsed as { profiles?: unknown[] })?.profiles
        if (!Array.isArray(list)) {
            this.notifications.error('Clipboard JSON has no "profiles" array')
            return
        }
        const existingNames = new Set(this.profiles.map(p => p.name))
        let added = 0
        let skipped = 0
        for (const raw of list) {
            if (!raw || typeof raw !== 'object') { skipped += 1; continue }
            const incoming = raw as Partial<ChatProfile>
            if (!incoming.name || existingNames.has(incoming.name)) { skipped += 1; continue }
            // Fresh id: a reused id would alias an existing profile's
            // chat history (and deleting one would wipe the other's).
            const normalized = this.normalizeProfile({ ...incoming, id: generateId() })
            this.profiles = [...this.profiles, normalized]
            existingNames.add(normalized.name)
            added += 1
        }
        if (added) {
            this.persistProfiles(`Imported ${added} profile(s)${skipped ? `, skipped ${skipped} duplicate/invalid` : ''}`)
        } else {
            this.notifications.notice(`Nothing imported (${skipped} duplicate/invalid)`)
        }
    }

    getProviderLabel (provider: ChatProvider): string {
        return getProviderDefinition(provider).label
    }

    async testProviderConnection (): Promise<void> {
        const settings = this.getEffectiveSettings()
        const validationError = this.validateEffectiveSettings(settings)
        if (validationError) {
            this.providerDiagnosticsStatus = 'error'
            this.providerDiagnosticsMessage = validationError
            this.notifications.error(validationError)
            return
        }

        this.providerDiagnosticsRunning = true
        this.providerDiagnosticsStatus = 'idle'
        this.providerDiagnosticsMessage = 'Testing provider connection...'

        const startedAt = Date.now()
        try {
            const summary = await this.runProviderDiagnostics(settings)
            const latency = Date.now() - startedAt
            this.providerDiagnosticsStatus = 'success'
            this.providerDiagnosticsMessage = `${summary} (${latency} ms)`
            this.notifications.notice(this.providerDiagnosticsMessage)
        } catch (error) {
            const detail = error instanceof Error ? error.message : String(error)
            this.providerDiagnosticsStatus = 'error'
            this.providerDiagnosticsMessage = detail
            this.notifications.error('Provider test failed', detail)
        } finally {
            this.providerDiagnosticsRunning = false
        }
    }

    private resetProviderDiagnostics (): void {
        this.providerDiagnosticsStatus = 'idle'
        this.providerDiagnosticsMessage = ''
    }

    private validateProfileInput (profile: ChatProfile): string | null {
        const provider = normalizeProvider(profile.provider)
        const definition = getProviderDefinition(provider)
        const settings: EffectiveChatSettings = {
            provider,
            providerLabel: definition.label,
            profileName: profile.name || definition.label,
            apiKey: profile.apiKey ?? '',
            model: profile.model ?? '',
            baseUrl: normalizeBaseUrl(profile.baseUrl ?? '', definition.defaultBaseUrl),
            systemPrompt: profile.systemPrompt ?? '',
            temperature: this.normalizeTemperature(profile.temperature),
            maxTokens: this.normalizeMaxTokens(profile.maxTokens),
            reasoningEffort: normalizeReasoningEffort(profile.reasoningEffort),
            apiKeyRequired: definition.requiresApiKey,
        }
        return this.validateEffectiveSettings(settings)
    }

    private validateEffectiveSettings (settings: EffectiveChatSettings): string | null {
        if (!settings.model.trim()) {
            return 'Model is required'
        }
        if (!settings.baseUrl.trim()) {
            return 'Base URL is required'
        }
        try {
            // eslint-disable-next-line no-new
            new URL(settings.baseUrl)
        } catch {
            return 'Base URL must be a valid URL'
        }
        if (settings.apiKeyRequired && !settings.apiKey.trim()) {
            return `${settings.providerLabel} API key is required`
        }
        return null
    }

    private async runProviderDiagnostics (settings: EffectiveChatSettings): Promise<string> {
        return this.getProviderClient(settings.provider).diagnose(settings)
    }

    // Per-provider diagnose/request/probe methods now live under
    // src/providers/<provider>.ts. The registry built by
    // buildProviderRegistry wires them with the deps bundle from
    // buildProviderDeps().

    private loadProfiles (): void {
        const store = this.getChatStore()
        const rawProfiles = Array.isArray(store.profiles) ? store.profiles : []

        if (!rawProfiles.length) {
            if (this.hasLegacyProfileData(store)) {
                const migrated = this.createProfileFromLegacy(store)
                store.profiles = [migrated]
                store.activeProfileId = migrated.id
            } else {
                const defaultProfile = this.createProfile('ollama')
                store.profiles = [defaultProfile]
                store.activeProfileId = defaultProfile.id
            }
            this.config.save()
        }

        const storedProfiles = Array.isArray(store.profiles) ? store.profiles : []
        this.profiles = storedProfiles.map(profile => this.normalizeProfile(profile))

        if (!this.profiles.length) {
            this.profiles = [this.createProfile('ollama')]
        }

        // One-shot migration: profiles saved under the old 512 default
        // cap thinking-capable models at an unusable budget. Nudge any
        // saved value < 1024 up to the new 2048 default. Persist the
        // bump so the user doesn't see it drift back next load.
        // Flagged so it runs once: without the flag it reset a deliberately
        // chosen value below 1024 on every launch.
        if (!store.maxTokensMigrated) {
            for (const profile of this.profiles) {
                if (profile.maxTokens < 1024) {
                    profile.maxTokens = DEFAULT_MAX_TOKENS
                }
            }
            store.profiles = this.profiles
            store.maxTokensMigrated = true
            this.config.save()
        }

        // A ready profile for each provider that has none (local ones work
        // as they are, cloud ones need only the API key), once.
        if (!store.defaultProfilesAdded) {
            for (const profile of this.profiles) {
                if (isMislabeledOllamaProfile(profile, { baseUrl: DEFAULT_OLLAMA_BASE_URL, model: DEFAULT_OLLAMA_MODEL })) {
                    profile.provider = 'ollama'
                    profile.name = this.createProfileName(getProviderDefinition('ollama').label, profile.id)
                }
            }
            for (const provider of defaultProfilesToAdd(this.profiles.map(profile => profile.provider), false)) {
                this.profiles.push(this.createProfile(provider))
            }
            store.profiles = this.profiles
            store.defaultProfilesAdded = true
            this.config.save()
        }

        const activeId = store.activeProfileId || this.profiles[0].id
        this.activeProfileId = this.findProfile(activeId) ? activeId : this.profiles[0].id
        this.loadActiveProfileForm()

        // Hydrate the per-provider model blacklist so a decommissioned
        // or terms-locked id the user hit last session doesn't come
        // back on this session's first /models probe.
        const rawBlacklist = (store as Record<string, unknown>).modelBlacklist
        if (rawBlacklist && typeof rawBlacklist === 'object') {
            const next: Record<string, string[]> = {}
            for (const [provider, list] of Object.entries(rawBlacklist)) {
                if (Array.isArray(list)) {
                    next[provider] = list.filter((v): v is string => typeof v === 'string')
                }
            }
            this.modelBlacklist = next
        }

        // Warm the live-models cache on load when the active cloud
        // profile already has an API key. Without this the first Test
        // Connection after reload has no replacement to swap into if
        // the saved model is dead, and the "Switched to X" message
        // silently loses its suffix. Fire-and-forget.
        const activeProvider = this.profileForm.provider
        if (activeProvider !== 'ollama'
            && activeProvider !== 'gemini'
            && this.profileForm.apiKey?.trim()) {
            void this.refreshModelsForCurrentProvider()
        }
    }

    private loadActiveProfileForm (): void {
        const active = this.getActiveProfile()
        this.profileForm = { ...active }
        this.lastProvider = active.provider
        this.captureProviderBaseline()
    }

    // Capture the current form as the clean baseline. Called on open, on
    // active-profile switch, and after every successful save.
    private captureProviderBaseline (): void {
        this.providerBaseline = JSON.stringify(this.profileForm)
    }

    private captureContextBaseline (): void {
        this.contextBaseline = JSON.stringify({
            network: this.networkForm,
            agent: this.agentForm,
            allowlistText: this.allowlistText,
            systemPrompt: this.profileForm.systemPrompt,
        })
    }

    get isProviderDirty (): boolean {
        return this.providerBaseline !== '' && this.providerBaseline !== JSON.stringify(this.profileForm)
    }

    get isContextDirty (): boolean {
        if (this.contextBaseline === '') { return false }
        return this.contextBaseline !== JSON.stringify({
            network: this.networkForm,
            agent: this.agentForm,
            allowlistText: this.allowlistText,
            systemPrompt: this.profileForm.systemPrompt,
        })
    }

    // Snap the form back to the last-saved baseline, discarding edits.
    discardProviderChanges (): void {
        if (!this.providerBaseline) { return }
        try {
            this.profileForm = JSON.parse(this.providerBaseline) as ChatProfile
            this.lastProvider = this.profileForm.provider
            this.resetProviderDiagnostics()
        } catch {
            // Baseline was malformed somehow; fall back to the last saved
            // profile on disk so the user isn't left with a broken form.
            this.loadActiveProfileForm()
        }
        // Env hints, API-key placeholder and Test-Connection endpoint
        // are all derived state — recompute so discarding a Provider
        // switch doesn't leave them pointing at the discarded provider.
        this.refreshEffectiveSettings()
        this.modelListExpanded = null
    }

    discardContextChanges (): void {
        if (!this.contextBaseline) { return }
        try {
            const snapshot = JSON.parse(this.contextBaseline) as {
                network: typeof this.networkForm
                agent: typeof this.agentForm
                allowlistText: string
                systemPrompt: string
            }
            this.networkForm = { ...snapshot.network }
            this.agentForm = { ...snapshot.agent }
            this.allowlistText = snapshot.allowlistText
            this.profileForm.systemPrompt = snapshot.systemPrompt
        } catch {
            // Baseline parse failed; leave fields as-is.
        }
    }

    private persistProfiles (noticeMessage?: string): void {
        const store = this.getChatStore()

        store.profiles = this.profiles
        store.activeProfileId = this.activeProfileId
        this.config.save()
        if (noticeMessage) {
            this.notifications.notice(noticeMessage)
        }
    }

    private getConversationStore (): ConversationStore | undefined {
        if (!this.conversationStore) {
            const configPath = this.platform.getConfigPath()
            const root = configPath ? path.dirname(configPath) : process.env.TLINK_CONFIG_DIRECTORY
            if (!root) {
                return undefined
            }
            this.conversationStore = new ConversationStore(path.join(root, 'ai-chat'))
        }
        return this.conversationStore
    }

    /** Device of the active terminal (SSH host, else its profile), or General. */
    private currentDevice (): { key: string, label: string } {
        const tab = this.activeTerminal
        const profile = tab?.profile as PartialProfile<Profile> | undefined
        return deviceConversationKey(tab ? { host: profile?.options?.host, profileId: profile?.id, title: tab.title } : null)
    }

    private initConversations (): void {
        this.migrateHistoryFromConfig()
        this.openLatestConversation(this.currentDevice())
    }

    /** Show the device's most recent conversation, or a new one. */
    private openLatestConversation (device: { key: string, label: string }): void {
        const store = this.getConversationStore()
        if (!store) {
            return
        }
        this.flushChatHistory()
        this.currentConversation = store.latestForDevice(device.key)
            ?? store.create(newConversationId(), device)
        this.loadConversationMessages()
    }

    openConversation (id: string): void {
        const store = this.getConversationStore()
        const meta = [...this.deviceConversations, ...this.otherConversations].find(entry => entry.id === id)
        if (!store || !meta || meta.id === this.currentConversation?.id || this.sending || this.runAllInProgress) {
            return
        }
        this.flushChatHistory()
        this.currentConversation = meta
        this.loadConversationMessages()
    }

    agentMark (status: string): string {
        return AGENT_STATUS_MARKS[status] ?? '•'
    }

    agentStepsSummary (message: ChatMessage): string {
        const running = this.sending && message === this.messages[this.messages.length - 1]
        return message.agentTrail ? summarizeAgentSteps(message.agentTrail, running) : ''
    }

    get otherConversationsLabel (): string {
        return this.otherConversations.every(entry => entry.deviceKey === GENERAL_DEVICE_KEY) ? 'General / earlier chats' : 'Other conversations'
    }

    /**
     * Keeps <option>s alive across list re-reads; rebuilding them left the
     * <select> showing the first conversation instead of the one picked.
     */
    trackConversation (_index: number, conversation: ConversationMeta): string {
        return conversation.id
    }

    startNewConversation (): void {
        const store = this.getConversationStore()
        if (!store || this.sending || this.runAllInProgress) {
            return
        }
        this.flushChatHistory()
        const device = this.currentDevice()
        this.currentConversation = store.create(newConversationId(), device)
        this.loadConversationMessages()
        this.draftInputRef?.nativeElement.focus()
    }

    private loadConversationMessages (): void {
        const store = this.getConversationStore()
        const meta = this.currentConversation
        const stored = store && meta ? store.read(meta.id) : undefined
        if (stored) {
            this.currentConversation = stored.meta
        }
        const raw = stored?.messages ?? []
        this.chatUndo = null
        // Not saved yet (a new conversation): no other window can have saved it.
        this.conversationBase = { updatedAt: stored?.meta.updatedAt ?? -1, messageIds: messageIds(raw) }
        this.messages = raw
            .map(entry => this.normalizeChatMessage(entry as Partial<ChatMessage>))
            .filter((entry): entry is ChatMessage => !!entry)
            .slice(-CHAT_HISTORY_MAX_MESSAGES)
        const lastAssistant = [...this.messages].reverse().find(message => message.role === 'assistant')
        this.suggestedCommands = lastAssistant ? this.parseSuggestedCommands(lastAssistant.content) : []
        this.refreshConversationLists()
        this.scrollToBottom()
    }

    private refreshConversationLists (): void {
        const store = this.getConversationStore()
        const current = this.currentConversation
        if (!store || !current) {
            this.deviceConversations = []
            this.otherConversations = []
            return
        }
        const device = this.currentDevice()
        const own = store.listForDevice(device.key)
        const others = device.key === GENERAL_DEVICE_KEY ? [] : store.listForDevice(GENERAL_DEVICE_KEY)
        // A new conversation isn't on disk yet; still show it as selected.
        const listed = [...own, ...others].some(entry => entry.id === current.id)
        this.deviceConversations = listed || current.deviceKey !== device.key ? own : [current, ...own]
        this.otherConversations = listed || current.deviceKey === device.key ? others : [current, ...others]
    }

    /**
     * Terminal changed. Show that device's conversation — but not during a
     * reply or Run all (swapping the message list would drop the reply);
     * then it happens once they finish.
     */
    private onDeviceChanged (): void {
        if (!this.currentConversation) {
            return
        }
        const device = this.currentDevice()
        if (device.key === this.currentConversation.deviceKey) {
            this.conversationSwitchPending = false
            this.pendingSwitchPickedByUser = false
            this.refreshConversationLists()
            return
        }
        if (this.conversationBusy) {
            // The latest change decides: a terminal the user picked and the
            // agent (or a closed tab) then moved away from isn't their pick.
            this.conversationSwitchPending = true
            this.pendingSwitchPickedByUser = this.terminalPickInProgress
            return
        }
        this.conversationSwitchPending = false
        this.pendingSwitchPickedByUser = false
        this.openLatestConversation(device)
    }

    /**
     * Something is about to write to the shown conversation: a reply, Run
     * all, or Run all's analysis, which waits for a reply to finish and must
     * still land in the conversation the commands ran for.
     */
    private get conversationBusy (): boolean {
        return this.sending || this.runAllInProgress || this.runAllAnalysisPending
    }

    private applyPendingConversationSwitch (): void {
        const current = this.currentConversation
        if (!this.conversationSwitchPending || this.conversationBusy || !current) {
            return
        }
        const pickedByUser = this.pendingSwitchPickedByUser
        this.conversationSwitchPending = false
        this.pendingSwitchPickedByUser = false
        const device = this.currentDevice()
        const action = deferredSwitchAction(pickedByUser, current.deviceKey, device.key)
        if (action === 'switch') {
            this.openLatestConversation(device)
            return
        }
        if (action === 'adopt') {
            this.currentConversation = { ...current, deviceKey: device.key, deviceLabel: device.label }
            this.persistChatHistory()
        }
        this.refreshConversationLists()
    }

    /** The user's own terminal pick (dropdown, "Use last terminal"). */
    private pickTerminal (tab?: BaseTerminalTabComponent<any>): void {
        this.terminalPickInProgress = true
        try {
            this.setActiveTerminal(tab)
        } finally {
            this.terminalPickInProgress = false
        }
    }

    /**
     * One-time move of the per-AI-profile history in config.yaml into
     * conversation files (as General conversations), then drop it from the
     * config. If any write fails, the config copy is kept.
     */
    private migrateHistoryFromConfig (): void {
        const chatStore = this.getChatStore()
        const conversations = this.getConversationStore()
        if (chatStore.historyMigratedToFiles || !conversations) {
            return
        }
        const byProfile = (chatStore.chatHistoryByProfile ?? {}) as Record<string, unknown>
        try {
            for (const [profileId, raw] of Object.entries(byProfile)) {
                const messages = (Array.isArray(raw) ? raw : [])
                    .map(entry => this.normalizeChatMessage(entry as Partial<ChatMessage>))
                    .filter((entry): entry is ChatMessage => !!entry)
                if (!messages.length) {
                    continue
                }
                const name = this.findProfile(profileId)?.name ?? 'Earlier chat'
                const meta = conversations.create(newConversationId(), { key: GENERAL_DEVICE_KEY, label: 'General' })
                conversations.save({ ...meta, title: `${name} (before conversations)` }, messages.map(message => this.toStoredMessage(message)))
            }
        } catch (err) {
            console.warn('[chat-tab] chat history migration failed; keeping it in config.yaml', err)
            return
        }
        chatStore.chatHistoryByProfile = {}
        chatStore.historyMigratedToFiles = true
        this.config.save()
    }

    private normalizeChatMessage (message: Partial<ChatMessage>): ChatMessage | null {
        if (!message || (message.role !== 'user' && message.role !== 'assistant' && message.role !== 'error')) {
            return null
        }
        const content = typeof message.content === 'string' ? message.content : ''
        if (!content.trim().length) {
            return null
        }
        // Preserve persisted model/provider/usage so the per-turn token
        // footer and cost estimate survive chat-history reloads instead
        // of only showing for the live session.
        const usage = message.usage && (typeof message.usage.input === 'number' || typeof message.usage.output === 'number')
            ? {
                ...(typeof message.usage.input === 'number' ? { input: message.usage.input } : {}),
                ...(typeof message.usage.output === 'number' ? { output: message.usage.output } : {}),
            }
            : undefined
        const agentTrail = message.role === 'assistant' ? normalizeAgentTrail(message.agentTrail) : undefined
        return {
            id: message.id || generateId(),
            role: message.role,
            label: message.label || (message.role === 'user' ? 'You' : message.role === 'assistant' ? 'Assistant' : 'Error'),
            content,
            ...(message.trust ? { trust: message.trust } : {}),
            ...(typeof message.model === 'string' ? { model: message.model } : {}),
            ...(typeof message.provider === 'string' ? { provider: message.provider } : {}),
            ...(usage ? { usage } : {}),
            ...agentTrail ? { agentTrail } : {},
            ...message.role === 'error' && message.noRetry === true ? { noRetry: true } : {},
            ...message.help === true ? { help: true } : {},
            ...message.role === 'assistant' && Array.isArray(message.helpSources)
                ? {
                    helpSources: message.helpSources
                        .filter(source => typeof source?.sectionId === 'string' && typeof source.title === 'string')
                        .map(source => ({ sectionId: source.sectionId, subTitle: typeof source.subTitle === 'string' ? source.subTitle : '', title: source.title })),
                }
                : {},
        }
    }

    private scheduleChatHistoryPersist (): void {
        if (this.chatHistoryPersistTimeout) {
            window.clearTimeout(this.chatHistoryPersistTimeout)
        }
        this.chatHistoryPersistTimeout = window.setTimeout(() => {
            this.chatHistoryPersistTimeout = undefined
            this.persistChatHistory()
        }, CHAT_HISTORY_PERSIST_DEBOUNCE_MS)
    }

    /** Write a pending debounced save now (before switching conversation or closing). */
    private flushChatHistory (): void {
        if (this.chatHistoryPersistTimeout) {
            window.clearTimeout(this.chatHistoryPersistTimeout)
            this.chatHistoryPersistTimeout = undefined
            this.persistChatHistory()
        }
    }

    private toStoredMessage (message: ChatMessage): Record<string, unknown> {
        return {
            id: message.id || generateId(),
            role: message.role,
            label: message.label,
            content: message.content,
            // Metadata the per-turn footer, cost estimate and trust chip rely
            // on; normalizeChatMessage reads them back.
            ...(message.trust ? { trust: message.trust } : {}),
            ...(message.model ? { model: message.model } : {}),
            ...(message.provider ? { provider: message.provider } : {}),
            ...(message.usage ? { usage: message.usage } : {}),
            ...message.agentTrail ? { agentTrail: storedTrail(message.agentTrail) } : {},
            ...message.noRetry ? { noRetry: true } : {},
            ...message.help ? { help: true } : {},
            ...message.helpSources?.length ? { helpSources: message.helpSources } : {},
        }
    }

    private persistChatHistory (): void {
        const store = this.getConversationStore()
        const meta = this.currentConversation
        if (!store || !meta) {
            return
        }
        const stored = this.messages
            .filter(message => message.content.trim().length > 0)
            .slice(-CHAT_HISTORY_MAX_MESSAGES)
            .map(message => this.toStoredMessage(message))
        // A new conversation is written only once it has messages.
        if (!stored.length && !meta.messageCount) {
            return
        }
        const firstUser = this.messages.find(message => message.role === 'user')
        const base = this.conversationBase
        try {
            const saved = store.save({
                ...meta,
                title: firstUser ? conversationTitle(firstUser.content) : meta.title,
                updatedAt: Date.now(),
            }, stored, { base, maxMessages: CHAT_HISTORY_MAX_MESSAGES })
            this.currentConversation = saved.meta
            this.conversationBase = { updatedAt: saved.meta.updatedAt, messageIds: messageIds(saved.messages) }
            if (saved.merged && base) {
                this.showMergedMessages(saved.messages, base.messageIds)
            }
        } catch (err) {
            console.error('[chat-tab] saving conversation failed', err)
            return
        }
        this.refreshConversationLists()
    }

    /**
     * Another window had added to (or cleared) this conversation; the save
     * merged both. Show the result the same way merged, keeping this
     * window's own message objects and the ones it hasn't saved: a reply
     * still streaming (empty so far) is updated by id.
     */
    private showMergedMessages (merged: unknown[], baseIds: string[]): void {
        const own = new Set<unknown>(this.messages)
        this.messages = mergeConversationMessages(baseIds, this.messages, merged)
            .map(entry => own.has(entry) ? entry as ChatMessage : this.normalizeChatMessage(entry as Partial<ChatMessage>))
            .filter((entry): entry is ChatMessage => !!entry)
    }

    /**
     * Pick up what another window saved to the shown conversation: on window
     * focus, and before sending (so the model sees it too). Not during a
     * reply or Run all; their saves merge instead.
     */
    private syncConversationFromStore (): void {
        const store = this.getConversationStore()
        const meta = this.currentConversation
        if (!store || !meta || this.conversationBusy) {
            return
        }
        // This window's unsaved changes first (merged, if need be).
        this.flushChatHistory()
        const stored = store.read(meta.id)
        if (stored && stored.meta.updatedAt !== this.conversationBase?.updatedAt) {
            this.loadConversationMessages()
            return
        }
        this.refreshConversationLists()
    }

    @HostListener('window:focus')
    onWindowFocus (): void {
        this.syncConversationFromStore()
    }

    private createProfileFromLegacy (store: Record<string, unknown>): ChatProfile {
        return this.normalizeProfile({
            id: generateId(),
            name: 'OpenAI',
            provider: 'openai',
            apiKey: typeof store.apiKey === 'string' ? store.apiKey : '',
            model: typeof store.model === 'string' ? store.model : '',
            baseUrl: typeof store.baseUrl === 'string' ? store.baseUrl : '',
            systemPrompt: typeof store.systemPrompt === 'string' ? store.systemPrompt : '',
            temperature: typeof store.temperature === 'number' ? store.temperature : DEFAULT_TEMPERATURE,
            maxTokens: typeof store.maxTokens === 'number' ? store.maxTokens : DEFAULT_MAX_TOKENS,
        })
    }

    /**
     * Fetch /api/tags from the active profile's Ollama baseUrl and cache
     * the installed-model names. Used by the datalist on the Model input
     * and by isOllamaModelInstalled() to drive the warning. Cheap to call
     * repeatedly — skips the network when the baseUrl hasn't changed since
     * last successful fetch and the user isn't pulling.
     */
    async loadOllamaInstalledModels (force = false): Promise<void> {
        if (this.profileForm.provider !== 'ollama') {
            this.ollamaInstalledModels = []
            return
        }
        const base = trimEndOf((this.profileForm.baseUrl || DEFAULT_OLLAMA_BASE_URL).trim(), /\//)
        // A model pulled elsewhere (AI Assistant settings, a terminal) isn't in
        // the list yet: look again rather than warn it isn't installed.
        const wanted = (this.profileForm.model || '').trim()
        const maybeStale = !!wanted && !ollamaModelInstalled(wanted, this.ollamaInstalledModels)
            && Date.now() - this.ollamaInstalledModelsFetchedAt > OLLAMA_MODELS_RECHECK_MS
        if (!force && !maybeStale && base === this.ollamaInstalledModelsLastBase && this.ollamaInstalledModels.length) {
            return
        }
        // Ollama's /api/tags lives on the ROOT, not under /v1 — strip the
        // suffix some users leave on the baseUrl so we don't 404 the probe.
        const probeBase = base.replace(/\/v1$/, '')
        this.ollamaInstalledModelsLoading = true
        const started = performance.now()
        try {
            const res = await fetch(`${probeBase}/api/tags`, { method: 'GET' })
            const latency = Math.round(performance.now() - started)
            this.providerLatencyMs = latency
            if (!res.ok) {
                this.providerHealth = 'offline'
                return
            }
            const data = await res.json()
            const names = Array.isArray(data?.models) ? data.models.map((m: any) => m?.name).filter(Boolean) : []
            this.ollamaInstalledModels = names
            this.ollamaInstalledModelsLastBase = base
            this.ollamaInstalledModelsFetchedAt = Date.now()
            // >500ms round-trip for a localhost /api/tags call is a signal
            // the box is under load or the server's slow — amber dot rather
            // than green, so the user has a hint before a chat stalls.
            this.providerHealth = latency > 500 ? 'slow' : 'online'
        } catch {
            this.providerHealth = 'offline'
            this.providerLatencyMs = null
            // Leave the previous list in place on network failure — the user
            // may have just stopped Ollama and we don't want the warning to
            // falsely tell them nothing is installed.
        } finally {
            this.ollamaInstalledModelsLoading = false
        }
    }

    /** The Model field changed: re-list the server's models once typing pauses. */
    onProfileModelChange (): void {
        clearTimeout(this.ollamaModelRecheckTimer)
        this.ollamaModelRecheckTimer = setTimeout(() => void this.loadOllamaInstalledModels(), 600)
    }

    toggleOwnModel (): void {
        this.ownModelOpen = !this.ownModelOpen
        if (this.ownModelOpen) {
            // For the template list and the "replaces a model" note.
            void this.loadOllamaInstalledModels(true)
        }
    }

    onOwnModelFilePicked (event: Event): void {
        const input = event.target as HTMLInputElement
        const file = input.files?.[0]
        // So picking the same file again still fires (change).
        input.value = ''
        if (!file) {
            return
        }
        let filePath = ''
        try {
            filePath = webUtils.getPathForFile(file)
        } catch {
            filePath = ''
        }
        if (!filePath) {
            this.ownModelResult = { ok: false, text: 'Can\'t tell where that file is on disk. Pick it again.' }
            return
        }
        this.ownModelFile = { path: filePath, name: file.name, size: file.size }
        this.ownModelName = suggestOllamaModelName(file.name)
        this.ownModelResult = null
    }

    get ownModelUploading (): boolean {
        return !!this.ownModelAbort
    }

    get ownModelNameProblem (): string {
        return this.ownModelFile ? ollamaModelNameProblem(this.ownModelName) : ''
    }

    /** Ollama has a model of that name already: uploading replaces it. */
    get ownModelReplaces (): boolean {
        return !!this.ownModelName.trim() && ollamaModelInstalled(this.ownModelName, this.ollamaInstalledModels)
    }

    get ownModelTarget (): string {
        return ollamaRootFromBaseUrl(this.profileForm.baseUrl || DEFAULT_OLLAMA_BASE_URL)
    }

    get ownModelFileSize (): string {
        return this.ownModelFile ? formatModelBytes(this.ownModelFile.size) : ''
    }

    get ownModelPercent (): number {
        const progress = this.ownModelProgress
        return progress?.total ? Math.min(100, Math.floor(progress.done / progress.total * 100)) : 0
    }

    get ownModelProgressText (): string {
        const progress = this.ownModelProgress
        if (!progress) {
            return ''
        }
        if (progress.phase === 'checking') {
            return `Checking the file… ${this.ownModelPercent}%`
        }
        if (progress.phase === 'uploading') {
            return `Sending to Ollama… ${formatModelBytes(progress.done)} of ${formatModelBytes(progress.total)} (${this.ownModelPercent}%)`
        }
        return `Creating the model${progress.status ? `: ${progress.status}` : '…'}`
    }

    ownModelContextLabel (size: number): string {
        return `${size.toLocaleString()} tokens${size === OLLAMA_UPLOAD_DEFAULT_CONTEXT ? ' (recommended)' : ''}`
    }

    async uploadOwnModel (): Promise<void> {
        const file = this.ownModelFile
        if (!file || this.ownModelUploading || this.ownModelNameProblem) {
            return
        }
        const controller = new AbortController()
        this.ownModelAbort = controller
        this.ownModelResult = null
        this.ownModelProgress = { phase: 'checking', done: 0, total: file.size }
        this.ownModelProgressShownAt = 0
        try {
            const result = await uploadOllamaModel({
                baseUrl: this.profileForm.baseUrl || DEFAULT_OLLAMA_BASE_URL,
                filePath: file.path,
                name: this.ownModelName.trim(),
                numCtx: Number(this.ownModelContext) || OLLAMA_UPLOAD_DEFAULT_CONTEXT,
                templateFrom: this.ownModelTemplateFrom || undefined,
            }, progress => this.showOwnModelProgress(progress), { signal: controller.signal })
            this.zone.run(() => {
                this.profileForm.model = result.name
                this.ownModelFile = null
                this.ownModelResult = { ok: true, text: this.ownModelReadyText(result) }
            })
            void this.loadOllamaInstalledModels(true)
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            this.zone.run(() => {
                this.ownModelResult = { ok: false, text: message }
            })
        } finally {
            this.zone.run(() => {
                this.ownModelAbort = null
                this.ownModelProgress = null
            })
        }
    }

    cancelOwnModelUpload (): void {
        this.ownModelAbort?.abort()
    }

    /** At most about five redraws a second: a big file reports thousands of chunks. */
    private showOwnModelProgress (progress: OllamaUploadProgress): void {
        const now = Date.now()
        const changedPhase = progress.phase !== this.ownModelProgress?.phase || progress.status !== this.ownModelProgress?.status
        if (!changedPhase && now - this.ownModelProgressShownAt < 200 && progress.done < progress.total) {
            return
        }
        this.ownModelProgressShownAt = now
        this.zone.run(() => {
            this.ownModelProgress = progress
        })
    }

    private ownModelReadyText (result: OllamaUploadResult): string {
        const ready = `${result.name} is ready and set as this profile's model: press Save profile to keep it.`
        return result.canCallTools
            ? `${ready} It can call tools, so Agent mode can use it.`
            : `${ready} It can't call tools, so Agent mode won't work with it. To fix that, upload it again with Chat template set to the model you fine-tuned from.`
    }

    /**
     * Label for a profile in the Active profile dropdown. Avoids the
     * "Ollama (Local) (Ollama (Local))" nesting that happens when the
     * user never renamed a profile — profile.name defaults to the
     * provider's display label on creation, so appending it a second
     * time reads as a typo.
     *
     * For the ACTIVE profile the label follows the live profileForm so
     * the dropdown reflects an unsaved rename or provider switch the
     * user can see in the fields below — otherwise the label can say
     * "myprofile1 (Ollama)" while the Provider dropdown already shows
     * OpenAI, which looks like a bug.
     */
    formatProfileOptionLabel (profile: ChatProfile): string {
        const source = profile.id === this.activeProfileId
            ? { name: this.profileForm.name, provider: this.profileForm.provider }
            : { name: profile.name, provider: profile.provider }
        const providerLabel = getProviderDefinition(source.provider).label
        if (!source.name || source.name === providerLabel) {
            return providerLabel
        }
        // When the name already carries the provider label as a prefix
        // (eg "Ollama (Local) 2" — the duplicate-name pattern that
        // createProfileName builds), skip the trailing parenthetical so
        // we don't render "Ollama (Local) 2 (Ollama (Local))".
        if (source.name.startsWith(providerLabel)) {
            return source.name
        }
        return `${source.name} (${providerLabel})`
    }

    /**
     * Current provider's Model-picker suggestions, for the pug template's
     * datalist binding. When a live /models probe has returned results,
     * it IS the truth — surfacing extra ids from the static knownModels
     * seed would re-expose models the account can't actually use (Groq
     * decommissions models and ties catalog access to account tier).
     * Falls back to the static seed only when there is no live list yet.
     */
    /** The models listed under the Model field, and the line that opens the list (modelListSummary). */
    get modelList (): ModelListSummary {
        const provider = this.profileForm.provider
        return modelListSummary(provider, {
            ollamaInstalled: this.ollamaInstalledModels,
            remote: this.remoteModelsByProvider[provider] ?? [],
            known: getProviderDefinition(provider).knownModels ?? [],
            selfHostedChatModel: this.selfHostedChatModel,
        })
    }

    get currentProviderRemoteModels (): string[] {
        return this.modelList.names
    }

    /** The model the chat header names: a Self-hosted AI profile on "default" shows the server's chat model. */
    get identityModel (): string {
        return shownModelName(this.profileForm.provider, this.profileForm.model || this.providerDefaultsModel, this.selfHostedChatModel)
    }

    /** The model button to mark as chosen: on Self-hosted AI, "default" is the one chat model the server runs. */
    modelChipActive (name: string): boolean {
        const model = this.profileForm.model.trim()
        return model === name || this.profileForm.provider === 'tabby' && /^(default)?$/i.test(model) && this.modelList.names[0] === name
    }

    // Collapsible-chip picker state (see .model-suggest in the pug):
    // open/closed by the user, or null for the provider's default
    // (open for a local server's own models).
    modelListExpanded: boolean | null = null

    get modelListOpen (): boolean {
        return this.modelListExpanded ?? this.modelList.openByDefault
    }

    // Index of the chip that has keyboard focus. -1 == none. Used by
    // arrow-key navigation inside the chip list.
    modelListFocusedIndex = -1

    // "Eye" toggle on the API Key field so users can verify what they
    // pasted. Resets to hidden on every profile/provider switch.
    apiKeyVisible = false

    // Chat-search state. filteredMessages is the view the pug loop
    // binds to; it falls back to the full list when the search is
    // empty or closed.
    chatSearchOpen = false
    chatSearchQuery = ''

    /**
     * "Live" when the remote /models probe has returned results for the
     * current provider; "Known" when only the static knownModels list is
     * available. Empty when there is nothing to show (handled by the
     * surrounding *ngIf).
     */
    get modelListSourceLabel (): string {
        return this.modelList.source
    }

    /**
     * Fill the Model field from a suggestion chip. Closes a cloud list so
     * the user doesn't have to; a local server's models stay in view.
     */
    selectSuggestedModel (name: string): void {
        this.profileForm.model = name
        this.modelListExpanded = null
        this.modelListFocusedIndex = -1
    }

    /**
     * One-line token usage for a message footer. Empty when the
     * stream never emitted usage (older providers, non-OpenAI-compat
     * shims that drop stream_options, etc.) so the footer stays
     * invisible.
     */
    formatMessageUsage (message: ChatMessage): string {
        const usage = message.usage
        if (!usage) { return '' }
        const parts: string[] = []
        if (typeof usage.input === 'number') { parts.push(`${usage.input.toLocaleString()} in`) }
        if (typeof usage.output === 'number') { parts.push(`${usage.output.toLocaleString()} out`) }
        const cost = this.estimateMessageCost(message)
        if (cost) { parts.push(cost) }
        return parts.join(' · ')
    }

    /**
     * Rough per-turn cost in USD. Returns a "$0.0042"-style string or
     * '' when we don't have usage or a pricing entry for the model.
     * Ollama/tlink-agentic return '' because they're local/free.
     */
    private estimateMessageCost (message: ChatMessage): string {
        const { usage, model } = message
        if (!usage || !model || !this.isBilledMessage(message)) { return '' }
        const rate = rateFor(model)
        return rate ? formatUsd(costOf(rate, usage)) : ''
    }

    /** Local models (Ollama, any localhost endpoint) and tlink-agentic are not billed. */
    private isBilledMessage (message: ChatMessage): boolean {
        return message.provider !== 'ollama'
            && message.provider !== 'tlink-agentic'
            && message.provider !== 'tabby'
            && message.trust?.kind !== 'local'
    }

    /**
     * Running session total across all assistant messages that carry
     * usage. Powers the small chip in the context row.
     */
    get sessionCostEstimate (): string {
        let total = 0
        for (const message of this.messages) {
            if (message.role !== 'assistant' || !message.usage || !message.model || !this.isBilledMessage(message)) { continue }
            const rate = rateFor(message.model)
            if (rate) {
                total += costOf(rate, message.usage)
            }
        }
        return formatUsd(total)
    }

    /**
     * Under the Model field in settings: what the chosen model costs, e.g.
     * "$4.00 in / $20.00 out per 1M tokens · 50k in + 5k out ≈ $0.300".
     * Self-hosted providers have no per-token charge; a model without a
     * price entry (or the NexTerm Agentic gateway, which picks) shows nothing.
     */
    get modelCostPreview (): string {
        const provider = this.profileForm.provider
        if (provider === 'ollama' || provider === 'tabby') {
            return 'Free · self-hosted, no per-token charge'
        }
        if (provider === 'tlink-agentic') {
            return ''
        }
        const model = (this.profileForm.model || this.envModel || this.providerDefaultsModel || '').trim()
        const rate = model ? rateFor(model) : null
        if (!rate) {
            return ''
        }
        const perMillion = (usd: number) => `$${usd.toFixed(2)}`
        const tier = rate.longPrompt ? ` (prompts up to ${rate.longPrompt.above / 1000}K tokens)` : ''
        return `${perMillion(rate.input)} in / ${perMillion(rate.output)} out per 1M tokens${tier} · 50k in + 5k out ≈ ${formatUsd(costOf(rate, { input: 50_000, output: 5_000 }))}`
    }

    /**
     * Tooltip text for a model chip — the model id plus any metadata
     * the /models probe surfaced. Format: id \n owner \n ctx N (max
     * M out). Falls back to just the id when no metadata is cached.
     */
    modelChipTooltip (name: string): string {
        const meta = this.remoteModelsMetaByProvider[this.profileForm.provider]?.[name]
        if (!meta) { return name }
        const lines: string[] = [name]
        if (meta.ownedBy) { lines.push(meta.ownedBy) }
        if (meta.context) {
            const ctx = `ctx ${meta.context.toLocaleString()}`
            if (meta.maxOut) {
                lines.push(`${ctx} · max ${meta.maxOut.toLocaleString()} out`)
            } else {
                lines.push(ctx)
            }
        }
        return lines.join('\n')
    }

    /**
     * Open/close the chip picker. On open, scrolls focus to the
     * currently-selected model so arrow keys start from the right
     * place.
     */
    toggleModelList (): void {
        this.modelListExpanded = !this.modelListOpen
        if (this.modelListExpanded) {
            const models = this.currentProviderRemoteModels
            const current = models.indexOf(this.profileForm.model)
            this.modelListFocusedIndex = current >= 0 ? current : 0
            setTimeout(() => {
                this.modelChipsContainerRef?.nativeElement?.focus()
            }, 0)
        } else {
            this.modelListFocusedIndex = -1
        }
    }

    /**
     * Arrow / Enter / Escape navigation inside the expanded chip grid.
     * Keeps focus visible via the .is-focused class so users can pick a
     * model without the mouse.
     */
    onModelChipKeydown (event: KeyboardEvent): void {
        const models = this.currentProviderRemoteModels
        if (!models.length) { return }

        const commit = (): void => {
            const target = event.target as HTMLElement | null
            target?.closest('.model-suggest-chips')
                ?.querySelector(`[data-chip-index="${this.modelListFocusedIndex}"]`)
                ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }

        switch (event.key) {
            case 'ArrowRight':
            case 'ArrowDown':
                event.preventDefault()
                this.modelListFocusedIndex = Math.min(models.length - 1, Math.max(0, this.modelListFocusedIndex + 1))
                commit()
                return
            case 'ArrowLeft':
            case 'ArrowUp':
                event.preventDefault()
                this.modelListFocusedIndex = Math.max(0, this.modelListFocusedIndex - 1)
                commit()
                return
            case 'Home':
                event.preventDefault()
                this.modelListFocusedIndex = 0
                commit()
                return
            case 'End':
                event.preventDefault()
                this.modelListFocusedIndex = models.length - 1
                commit()
                return
            case 'Enter':
            case ' ':
                if (this.modelListFocusedIndex >= 0) {
                    event.preventDefault()
                    this.selectSuggestedModel(models[this.modelListFocusedIndex])
                }
                return
            case 'Escape':
                event.preventDefault()
                this.modelListExpanded = false
                this.modelListFocusedIndex = -1
                return
        }
    }

    /**
     * True when a live /models probe has returned results for the
     * current provider AND the selected model isn't in that list. We
     * only flag this once we have live truth — the static knownModels
     * seed is best-effort and shouldn't drive warnings. Ollama has its
     * own "not installed" warning further down.
     */
    get selectedModelNotInLiveList (): boolean {
        if (this.profileForm.provider === 'ollama') { return false }
        const remote = this.remoteModelsByProvider[this.profileForm.provider] ?? []
        if (!remote.length) { return false }
        const model = this.profileForm.model.trim()
        // Self-hosted AI's "default" is the chat model the server runs.
        if (!model || this.profileForm.provider === 'tabby' && model.toLowerCase() === 'default') { return false }
        return !remote.includes(model)
    }

    /**
     * Switch to the first model in the live list — one click out of the
     * "selected model was decommissioned" hole without the user having
     * to scan 20+ model ids.
     */
    pickFirstLiveModel (): void {
        const remote = this.remoteModelsByProvider[this.profileForm.provider] ?? []
        if (remote.length) {
            this.profileForm.model = remote[0]
        }
    }

    /** True while a /models probe is in flight for the current provider. */
    get currentProviderModelsLoading (): boolean {
        return !!this.remoteModelsLoading[this.profileForm.provider]
    }

    /** Non-empty when the last /models probe failed; drives the inline error banner. */
    get currentProviderModelsError (): string {
        return this.remoteModelsError[this.profileForm.provider] ?? ''
    }

    /**
     * Fired when the user tabs out of the API Key field. Immediately
     * probes the provider's /models endpoint so the datalist populates
     * without an extra click. Ollama has its own refresh (installed
     * models come from /api/tags) — delegate there.
     */
    onApiKeyBlur (): void {
        const provider = this.profileForm.provider
        if (provider === 'ollama') {
            void this.loadOllamaInstalledModels(true)
            return
        }
        if (!this.profileForm.apiKey?.trim()) { return }
        void this.refreshModelsForCurrentProvider()
    }

    /**
     * Probe the current provider's /models endpoint and cache the result
     * in `remoteModelsByProvider`. On failure, stash the message in
     * `remoteModelsError` so the pug template can render it inline. Pure
     * best-effort — never throws, since chat still works without the hint.
     */
    async refreshModelsForCurrentProvider (): Promise<void> {
        const provider = this.profileForm.provider
        if (provider === 'ollama') {
            await this.loadOllamaInstalledModels(true)
            return
        }

        const definition = getProviderDefinition(provider)
        // listModels uses the effective settings, which include an API key
        // from the environment; the gate has to accept that key too.
        const apiKey = (this.getEnvOverrides(provider).apiKey ?? readableSecret(this.profileForm.apiKey)).trim()
        if (definition.requiresApiKey && !apiKey && provider !== 'gemini') {
            this.remoteModelsError[provider] = 'Enter an API key to load models.'
            return
        }

        const settings = this.getEffectiveSettings()
        this.remoteModelsLoading[provider] = true
        this.remoteModelsError[provider] = ''
        try {
            // Dispatch to the ChatProvider client. Each provider's
            // listModels returns { models, meta?, error? } so the
            // branching logic that used to live here is now owned by
            // the provider implementation itself.
            const result = await this.getProviderClient(provider).listModels(settings)
            if (result.error) {
                this.remoteModelsError[provider] = result.error
                return
            }
            this.remoteModelsByProvider[provider] = result.models
            this.remoteModelsMetaByProvider[provider] = result.meta ?? {}
            this.notifications.notice(`Loaded ${result.models.length} ${definition.label} ${result.models.length === 1 ? 'model' : 'models'}`)
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err)
            this.remoteModelsError[provider] = message.substring(0, 300)
            this.notifications.error(`Could not load models: ${message.substring(0, 200)}`)
        } finally {
            this.remoteModelsLoading[provider] = false
        }
    }

    // probeOpenAiModels, probeAnthropicModels and
    // filterAndStructureModelsPayload moved under src/providers/
    // (openai.ts, anthropic.ts and the pure modelsPayload.ts).

    /** CSS class for the header status dot. */
    getProviderDotClass (): string {
        switch (this.providerHealth) {
            case 'online':  return 'dot--ok'
            case 'slow':    return 'dot--warn'
            case 'offline': return 'dot--err'
            default:        return 'dot--unknown'
        }
    }

    /** Short label shown inside the pill + tooltip text. */
    getProviderStatusText (): string {
        if (this.providerHealth === 'unknown') { return 'Checking…' }
        if (this.providerHealth === 'offline') { return 'Offline' }
        const label = this.providerHealth === 'slow' ? 'Slow' : 'Online'
        return this.providerLatencyMs !== null ? `${label} · ${this.providerLatencyMs}ms` : label
    }

    /** True when the exact tag typed in the Model field is installed. */
    isOllamaModelInstalled (name: string | undefined | null): boolean {
        if (!name) { return false }
        // Ollama lists a model saved without a tag as name:latest.
        return ollamaModelInstalled(name, this.ollamaInstalledModels)
    }

    /**
     * Shown next to the Model field when the Ollama provider is selected,
     * a name is typed, but it isn't on the server. Hidden when we haven't
     * successfully listed yet (don't false-warn on a cold start / offline
     * ollama).
     */
    shouldShowOllamaModelMissing (): boolean {
        if (this.profileForm.provider !== 'ollama') { return false }
        if (this.ollamaInstalledModels.length === 0) { return false }
        const name = (this.profileForm.model || '').trim()
        if (!name) { return false }
        return !this.isOllamaModelInstalled(name)
    }

    private createProfile (provider: ChatProvider): ChatProfile {
        const definition = getProviderDefinition(provider)
        const shared = this.getSharedProviderConfig(provider)
        return {
            id: generateId(),
            name: this.createProfileName(definition.label),
            provider,
            apiKey: shared.apiKey || '',
            model: shared.model || definition.defaultModel,
            baseUrl: shared.baseUrl || definition.defaultBaseUrl,
            systemPrompt: '',
            temperature: DEFAULT_TEMPERATURE,
            maxTokens: DEFAULT_MAX_TOKENS,
            reasoningEffort: '',
        }
    }

    /**
     * What the user set for this provider in the AI settings tab (URL, API
     * key, model), so a new profile starts from it; empty strings when
     * nothing is saved there, and callers fall back to AI Chat's defaults.
     * See sharedProviderConfig for where that is and why not the config.
     */
    private getSharedProviderConfig (provider: ChatProvider): SharedProviderConfig {
        const configPath = this.platform.getConfigPath()
        const env = { APPDATA: process.env.APPDATA, HOME: process.env.HOME }
        const configDir = configPath ? path.dirname(configPath) : process.env.TLINK_CONFIG_DIRECTORY
        const files = assistantConfigPaths({ configDir, env, cwd: process.cwd() }, (...parts) => path.join(...parts))
        for (const file of files) {
            try {
                const shared = sharedProviderConfig(JSON.parse(readFileSync(file, 'utf8')), provider)
                // AI settings stores its keys encrypted for this computer, like config.yaml.
                const cipher = { encrypt: (plain: string) => this.platform.encryptSecretData(plain), decrypt: (data: string) => this.platform.decryptSecretData(data) }
                return { ...shared, apiKey: readableSecret(openSecret(cipher, shared.apiKey)) }
            } catch {
                // No such file (nothing saved there), or not JSON: try the next.
            }
        }
        return sharedProviderConfig(null, provider)
    }

    /** `base`, numbered when another profile has it; `exceptId`: a profile whose own name doesn't count (the one being renamed). */
    private createProfileName (base: string, exceptId?: string): string {
        const existing = new Set(this.profiles.filter(profile => profile.id !== exceptId).map(profile => profile.name))
        if (!existing.has(base)) {
            return base
        }
        let index = 2
        let name = `${base} ${index}`
        while (existing.has(name)) {
            index += 1
            name = `${base} ${index}`
        }
        return name
    }

    private hasLegacyProfileData (store: Record<string, unknown>): boolean {
        const apiKey = typeof store.apiKey === 'string' ? store.apiKey.trim() : ''
        const model = typeof store.model === 'string' ? store.model.trim() : ''
        const baseUrl = typeof store.baseUrl === 'string' ? store.baseUrl.trim() : ''
        const systemPrompt = typeof store.systemPrompt === 'string' ? store.systemPrompt.trim() : ''
        const temperature = typeof store.temperature === 'number' ? store.temperature : null
        const maxTokens = typeof store.maxTokens === 'number' ? store.maxTokens : null

        if (apiKey || systemPrompt) {
            return true
        }
        if (model && model !== DEFAULT_OLLAMA_MODEL) {
            return true
        }
        if (baseUrl) {
            const normalized = normalizeBaseUrl(baseUrl, DEFAULT_OLLAMA_BASE_URL)
            if (normalized !== DEFAULT_OLLAMA_BASE_URL) {
                return true
            }
        }
        if (temperature !== null && temperature !== DEFAULT_TEMPERATURE) {
            return true
        }
        if (maxTokens !== null && maxTokens !== DEFAULT_MAX_TOKENS) {
            return true
        }
        return false
    }

    private normalizeProfile (profile: Partial<ChatProfile>, fallbackId?: string): ChatProfile {
        const provider = normalizeProvider(profile.provider)
        const definition = getProviderDefinition(provider)

        const nameValue = typeof profile.name === 'string' ? profile.name.trim() : ''
        const modelValue = typeof profile.model === 'string' ? profile.model.trim() : ''
        const baseValue = typeof profile.baseUrl === 'string' ? profile.baseUrl.trim() : ''
        const systemPromptValue = typeof profile.systemPrompt === 'string' ? profile.systemPrompt.trim() : ''
        const apiKeyValue = typeof profile.apiKey === 'string' ? profile.apiKey.trim() : ''

        const normalizedModel = provider === 'ollama' && modelValue === LEGACY_OLLAMA_MODEL
            ? definition.defaultModel
            : (modelValue || definition.defaultModel)

        return {
            id: profile.id || fallbackId || generateId(),
            name: nameValue || definition.label,
            provider,
            apiKey: apiKeyValue,
            model: normalizedModel,
            baseUrl: normalizeBaseUrl(baseValue || definition.defaultBaseUrl, definition.defaultBaseUrl),
            systemPrompt: systemPromptValue,
            temperature: this.normalizeTemperature(Number(profile.temperature ?? DEFAULT_TEMPERATURE)),
            maxTokens: this.normalizeMaxTokens(Number(profile.maxTokens ?? DEFAULT_MAX_TOKENS)),
            reasoningEffort: normalizeReasoningEffort(profile.reasoningEffort),
        }
    }

    private findProfile (profileId: string): ChatProfile | undefined {
        return this.profiles.find(profile => profile.id === profileId)
    }

    private getActiveProfile (): ChatProfile {
        return this.findProfile(this.activeProfileId) ?? this.profiles[0]
    }

    private refreshEffectiveSettings (): void {
        const settings = this.getEffectiveSettings()
        const providerDefinition = getProviderDefinition(settings.provider)

        this.activeProfileName = settings.profileName
        this.activeProviderLabel = providerDefinition.label
        this.providerDefaultsModel = providerDefinition.defaultModel
        this.providerDefaultsBaseUrl = providerDefinition.defaultBaseUrl
        this.effectiveModel = settings.model
        this.effectiveBaseUrl = settings.baseUrl
        this.systemPromptSet = !!settings.systemPrompt || this.networkForm.enabled
        this.missingApiKey = settings.apiKeyRequired && !settings.apiKey
        this.updateAgentSupport(settings.provider)
        void this.refreshSelfHostedAgentSupport(settings)
        this.smallModelHint = smallModelNote(settings.model)

        this.updateEnvStatus(providerDefinition)

        // Refresh the installed-model list so the datalist + "not installed"
        // warning reflect the new profile's baseUrl. Fire-and-forget; the
        // render re-runs when the array updates via Angular change detection.
        void this.loadOllamaInstalledModels()
    }

    private supportsAgentProvider (provider: ChatProvider): boolean {
        return provider === 'openai'
            || provider === 'openai-compatible'
            || provider === 'groq'
            || provider === 'ollama'
            || provider === 'tlink-agentic'
            || provider === 'anthropic'
            // Only when it passes chat on to a model server (see tabby.ts).
            || provider === 'tabby' && !this.selfHostedAgentBlock
    }

    /** Why Agent mode can't run on this provider; '' when it can. */
    private agentUnavailableReason (provider: ChatProvider): string {
        if (this.supportsAgentProvider(provider)) {
            return ''
        }
        if (provider === 'tabby') {
            return this.selfHostedAgentBlock
        }
        return `Agent mode isn't available for ${getProviderDefinition(provider).label}, so AI Chat answers in regular chat. It works with Ollama, Self-hosted AI, OpenAI-compatible servers, OpenAI, Groq, Anthropic and NexTerm Agentic.`
    }

    private updateAgentSupport (provider: ChatProvider): void {
        this.agentModeSupported = this.supportsAgentProvider(provider)
        this.agentModeActive = this.agentForm.enabled && this.agentModeSupported
        this.agentUnsupportedReason = this.agentUnavailableReason(provider)
    }

    /**
     * Asks a Self-hosted AI server whether it runs its chat model itself:
     * Tabby then answers any request that offers tools with an empty reply,
     * so Agent mode isn't offered. A server that can't be reached doesn't
     * block it; the chat request reports that problem itself.
     */
    private async refreshSelfHostedAgentSupport (settings: EffectiveChatSettings): Promise<void> {
        if (settings.provider !== 'tabby') {
            return
        }
        const health = await cachedTabbyHealth(settings)
        this.selfHostedChatModel = health?.chatModel ?? ''
        const block = health?.chatRunsLocally ? tabbyAgentUnavailableMessage(health.chatModel) : ''
        if (block !== this.selfHostedAgentBlock) {
            this.selfHostedAgentBlock = block
            this.updateAgentSupport(this.getEffectiveSettings().provider)
        }
        // As a switch to Gemini does: Agent mode goes off instead of a
        // warning, and comes back with a provider that can run it.
        if (block && this.agentForm.enabled && this.getEffectiveSettings().provider === 'tabby') {
            this.agentForm.enabled = false
            this.agentForm.autoDisabled = true
            const model = health?.chatModel ? shownModelName('tabby', 'default', health.chatModel) : 'its chat model'
            this.persistAgentSettings(`Agent mode is off: this Self-hosted AI server runs ${model} itself, which can't use tools. It comes back on when you pick a provider that can.`)
            this.updateAgentSupport('tabby')
        }
    }

    /** Tabby takes OpenAI's tool calls at /v1, and needs a real model name when it passes chat on. */
    private async selfHostedAgentSettings (settings: EffectiveChatSettings): Promise<EffectiveChatSettings> {
        const named = settings.model.trim() && settings.model.trim().toLowerCase() !== 'default'
        return {
            ...settings,
            baseUrl: `${tabbyRootUrl(settings.baseUrl)}/v1`,
            model: resolveTabbyModel(settings.model, named ? undefined : await cachedTabbyHealth(settings)),
        }
    }

    private updateEnvStatus (providerDefinition: ProviderDefinition): void {
        const envOverrides = this.getEnvOverrides(providerDefinition.id)
        const prefix = providerDefinition.envPrefix

        this.envPrefix = prefix
        this.envHasApiKey = !!envOverrides.apiKey
        this.envModel = envOverrides.model ?? ''
        this.envBaseUrl = envOverrides.baseUrl ?? ''
        this.envSystemPromptSet = !!envOverrides.systemPrompt
        this.envApiKeyPlaceholder = this.envHasApiKey && prefix ? `Using ${prefix}_API_KEY` : ''
        this.envSystemPromptPlaceholder = this.envSystemPromptSet && prefix
            ? `Using ${prefix}_SYSTEM_PROMPT`
            : 'Optional system prompt'

        const baseHint = providerDefinition.id === 'tabby'
            ? 'API token for the AI server: signing in under Settings → Self-hosted AI fills it in. Needed once the server has an account.'
            : providerDefinition.requiresApiKey
                ? 'API key is stored per profile.'
                : 'API key is optional for this provider.'

        this.apiKeyHint = prefix
            ? `${baseHint} Environment variable ${prefix}_API_KEY overrides if set.`
            : baseHint
    }

    private normalizeTemperature (value: number): number {
        if (!Number.isFinite(value)) {
            return DEFAULT_TEMPERATURE
        }
        return Math.max(0, Math.min(2, value))
    }

    private normalizeMaxTokens (value: number): number {
        if (!Number.isFinite(value)) {
            return DEFAULT_MAX_TOKENS
        }
        return Math.max(1, Math.floor(value))
    }

    private getEnvOverrides (provider: ChatProvider): EnvOverrides {
        const definition = getProviderDefinition(provider)
        const prefix = definition.envPrefix
        if (!prefix) {
            return {}
        }

        const apiKey = getEnvValue(`${prefix}_API_KEY`) || undefined
        const model = getEnvValue(`${prefix}_MODEL`) || undefined
        const baseUrl = getEnvValue(`${prefix}_BASE_URL`) || undefined
        const systemPrompt = getEnvValue(`${prefix}_SYSTEM_PROMPT`) || undefined
        const temperature = getEnvNumberMaybe(`${prefix}_TEMPERATURE`) ?? undefined
        const maxTokens = getEnvNumberMaybe(`${prefix}_MAX_TOKENS`) ?? undefined

        return {
            apiKey,
            model,
            baseUrl,
            systemPrompt,
            temperature,
            maxTokens,
        }
    }

    private getEffectiveSettings (): EffectiveChatSettings {
        // Prefer the live profileForm over the saved copy — the user
        // expects a Provider switch, model change, or API-key paste to
        // take effect for Test Connection, labels, and the chat request
        // itself without clicking Save first. Fall back to the stored
        // profile only when the form got out of sync.
        const activeProfile = this.profileForm.id === this.activeProfileId
            ? this.profileForm
            : this.getActiveProfile()
        const provider = normalizeProvider(activeProfile.provider)
        const providerDefinition = getProviderDefinition(provider)
        const envOverrides = this.getEnvOverrides(provider)

        // A key still encrypted couldn't be read on this computer: treated as not set.
        const apiKey = envOverrides.apiKey ?? readableSecret(activeProfile.apiKey)
        const model = envOverrides.model ?? activeProfile.model
        const baseUrl = normalizeBaseUrl(envOverrides.baseUrl ?? activeProfile.baseUrl, providerDefinition.defaultBaseUrl)
        const systemPrompt = envOverrides.systemPrompt ?? activeProfile.systemPrompt
        const temperature = this.normalizeTemperature(envOverrides.temperature ?? activeProfile.temperature)
        const maxTokens = this.normalizeMaxTokens(envOverrides.maxTokens ?? activeProfile.maxTokens)

        return {
            provider,
            providerLabel: providerDefinition.label,
            profileName: activeProfile.name,
            apiKey,
            model: model.trim() || providerDefinition.defaultModel,
            baseUrl,
            systemPrompt: systemPrompt.trim(),
            temperature,
            maxTokens,
            reasoningEffort: normalizeReasoningEffort(activeProfile.reasoningEffort),
            apiKeyRequired: providerDefinition.requiresApiKey,
        }
    }

    private getConversationHistory (): ChatMessage[] {
        const knownTools = this.agentToolNameSet()
        return withoutRetriedQuestions(this.messages
            .filter(message => {
                if (message.role !== 'user' && message.role !== 'assistant') {
                    return false
                }
                // /help questions and answers are about the app, not the devices.
                return !message.help
            })
            .map(message => {
                if (message.role !== 'assistant') {
                    return message
                }
                // Without the app's notes and tool calls written as text: a
                // 3B model copied both (see agentNotes.ts).
                const content = replayedAssistantContent(message.content, knownTools)
                // Only a reply's text is replayed, so say which commands
                // were behind it; see toolUseHistoryNote.
                const note = toolUseHistoryNote(message.agentTrail)
                const replayed = note ? (content.trim() ? `${content}\n\n${note}` : note) : content
                return replayed === message.content ? message : { ...message, content: replayed }
            })
            .filter(message => message.content.trim().length > 0))
    }

    private buildOpenAiMessages (
        systemPrompt: string,
        redactor?: (value: string) => string,
    ): { role: string, content: string }[] {
        const history = this.getConversationHistory().map(message => ({
            role: message.role,
            content: this.redactHistoryContent(message, redactor),
        }))

        return [
            ...(systemPrompt ? [{ role: 'system', content: redactor ? redactor(systemPrompt) : systemPrompt }] : []),
            ...history,
        ]
    }

    private buildGeminiContents (
        redactor?: (value: string) => string,
    ): { role: string, parts: { text: string }[] }[] {
        return this.getConversationHistory().map(message => ({
            role: message.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: this.redactHistoryContent(message, redactor) }],
        }))
    }

    private async requestCompletion (
        onStreamChunk?: (content: string) => void,
        onAgentTrail?: (trail: AgentTrail) => void,
    ): Promise<string | null> {
        const settings = this.getEffectiveSettings()
        if (settings.apiKeyRequired && !settings.apiKey) {
            const message = missingApiKeyMessage(settings.providerLabel, getProviderDefinition(settings.provider).envPrefix)
            this.appendMessage('error', message)
            this.notifications.error(message)
            return null
        }

        if (this.agentForm.enabled) {
            await this.refreshSelfHostedAgentSupport(settings)
            if (this.supportsAgentProvider(settings.provider)) {
                this.lastAgentCompatibilityWarningForProvider = ''
                return this.requestAgentCompletion(settings, onStreamChunk, onAgentTrail)
            }
            if (this.lastAgentCompatibilityWarningForProvider !== settings.provider) {
                const warning = this.agentUnavailableReason(settings.provider)
                this.notifications.notice(warning)
                this.lastAgentCompatibilityWarningForProvider = settings.provider
            }
        } else {
            this.lastAgentCompatibilityWarningForProvider = ''
        }

        return this.getProviderClient(settings.provider).complete(settings, onStreamChunk)
    }

    /**
     * Resolve a ChatProviderClient for the given provider id. The
     * registry is built lazily (on first lookup) because providers
     * reference component methods that are only valid after
     * construction. Unknown ids fall through to the OpenAI-shape
     * client — same behaviour as the old switch's default branch.
     */
    private getProviderClient (provider: string): ChatProviderClient {
        if (!this._providerRegistry) {
            this._providerRegistry = this.buildProviderRegistry()
        }
        return this._providerRegistry[provider] ?? this._providerRegistry['openai']
    }

    private _providerRegistry?: ChatProviderRegistry

    /**
     * Build the registry by handing each per-provider factory the
     * same deps bundle. Phase-2 extraction: implementations live in
     * src/providers/<provider>.ts; this method only wires them.
     * Adding a new provider:
     *   1. add its id to the ChatProvider union + the
     *      PROVIDER_BY_ID table
     *   2. implement `create<Name>Provider(deps)` in
     *      `src/providers/<name>.ts`
     *   3. add its row here
     */
    private buildProviderRegistry (deps: ChatProviderDeps = this.buildProviderDeps()): ChatProviderRegistry {
        // OpenAI-shape client covers OpenAI, Groq, Ollama,
        // OpenAI-compatible, tlink-agentic — same /chat/completions
        // wire format, differentiated only by base URL + auth header.
        const openAiLike = createOpenAiProvider(deps)
        const anthropic = createAnthropicProvider(deps)
        const gemini = createGeminiProvider(deps)
        return {
            openai: openAiLike,
            'openai-compatible': openAiLike,
            groq: openAiLike,
            ollama: openAiLike,
            'tlink-agentic': openAiLike,
            anthropic,
            gemini,
            tabby: createTabbyProvider(deps),
        }
    }

    /**
     * Bundle of component-owned callbacks the provider factories
     * need (conversation history, prompt building, redactor,
     * fetchPayload, failure-reason slot, blacklist). Captured as
     * arrow functions so `this` points at the component when the
     * provider calls them later.
     */
    private buildProviderDeps (): ChatProviderDeps {
        return {
            getRedactor: settings => this.getRedactor(settings),
            buildEffectiveSystemPrompt: (systemPrompt, redactor) =>
                this.buildEffectiveSystemPrompt(systemPrompt, redactor),
            buildOpenAiMessages: (systemPrompt, redactor) =>
                this.buildOpenAiMessages(systemPrompt, redactor),
            buildGeminiContents: redactor =>
                this.buildGeminiContents(redactor),
            getConversationHistory: () => this.getConversationHistory(),
            getAgentIntent: () =>
                this.normalizeAgentIntent(this.agentForm.intent),
            fetchPayload: (url, init, context) =>
                this.fetchPayload(url, init, context),
            getLastRequestFailureReason: () => this.lastRequestFailureReason,
            resetLastRequestFailureReason: () => {
                this.lastRequestFailureReason = ''
            },
            handleRawResponse: (payloadText, emptyProblem) => this.handleRawResponse(payloadText, emptyProblem),
            getModelBlacklist: provider => this.modelBlacklist[provider] ?? [],
        }
    }

    private getAgentToolDefinitions (): OpenAiToolDefinition[] {
        return [
            ...this.builtinAgentToolDefinitions(),
            ...this.agentForm.allowConfigChanges ? this.configToolDefinitions() : [],
            ...this.mcp.toolDefinitions(),
        ]
    }

    private builtinAgentToolDefinitions (): OpenAiToolDefinition[] {
        return [
            {
                type: 'function',
                'function': {
                    name: 'list_terminal_targets',
                    description: 'List available terminal tabs and connection states.',
                    parameters: {
                        type: 'object',
                        properties: {},
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'select_terminal_target',
                    description: 'Select an active terminal by id, title, or host hint.',
                    parameters: {
                        type: 'object',
                        properties: {
                            targetId: { type: 'string' },
                            target: { type: 'string' },
                            targetTitle: { type: 'string' },
                        },
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'get_terminal_output',
                    description: 'Get the latest terminal output text and parsed summary.',
                    parameters: {
                        type: 'object',
                        properties: {
                            maxChars: { type: 'integer', minimum: 200, maximum: NETWORK_OUTPUT_MAX_CHARS },
                        },
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'run_terminal_command',
                    description: 'Run a read-only diagnostic command in the selected terminal. Waits for the command to finish and returns its output, so get_terminal_output is not needed afterwards.',
                    parameters: {
                        type: 'object',
                        properties: {
                            command: { type: 'string' },
                            note: { type: 'string' },
                        },
                        required: ['command'],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'run_on_terminals',
                    description: 'Run the same read-only command on several open terminals at once (e.g. check BGP on all core routers) and get each terminal\'s output. Use it instead of selecting and running on each device in turn. Call list_terminal_targets first for the ids, or pass ["all"] for every open terminal.',
                    parameters: {
                        type: 'object',
                        properties: {
                            command: { type: 'string' },
                            targets: {
                                type: 'array',
                                description: 'Terminal ids, titles, or hosts; ["all"] for every open terminal.',
                                items: { type: 'string' },
                                minItems: 1,
                                maxItems: AGENT_MULTI_RUN_MAX_TERMINALS,
                            },
                        },
                        required: ['command', 'targets'],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'check_network_health',
                    description: 'Troubleshoot devices: runs read-only checks on each and returns the problems found, worked out from the output by the app. links: ports down but configured, flapping, error counters, and optics of down ports; bgp: peers not established or flapping, with the link they use and the last error; alarms: chassis and system alarms; routes: route churn over 10 s, hidden and holddown routes, kernel queue; forwarding: routing table vs forwarding table vs PFE. Junos and Junos EVO get all checks; EOS, IOS, NX-OS and IOS XR get links, bgp and routes.',
                    parameters: {
                        type: 'object',
                        properties: {
                            targets: {
                                type: 'array',
                                description: 'Terminal ids, titles, or hosts; ["all"] for every open terminal. Default: the selected terminal.',
                                items: { type: 'string' },
                                maxItems: AGENT_MULTI_RUN_MAX_TERMINALS,
                            },
                            checks: {
                                type: 'array',
                                description: 'Leave out to run all of them, which is best for "what\'s wrong" or anything unstable. Name some only to look at just those (bgp also runs links; alarms always run).',
                                items: { type: 'string', 'enum': [...HEALTH_CHECKS] },
                            },
                        },
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'discover_topology',
                    description: 'Map the cabling of the open terminals from their LLDP neighbors: the links between them, and neighbors with no open terminal. One terminal is enough to see what it is connected to. With plan: true (Junos), also plan an eBGP underlay over those links: /31 addresses, loopbacks and AS numbers, keeping what the devices already have and leaving out ports that are in use; apply it with propose_config_change and from_plan: true. Pass links instead of using LLDP when the user gives the cabling.',
                    parameters: {
                        type: 'object',
                        properties: {
                            targets: {
                                type: 'array',
                                description: 'Terminal ids, titles, or hosts. Default: ["all"].',
                                items: { type: 'string' },
                                maxItems: AGENT_MULTI_RUN_MAX_TERMINALS,
                            },
                            plan: { type: 'boolean', description: 'Also plan the underlay configuration.' },
                            links: {
                                type: 'array',
                                description: 'Only when the user states the cabling (ports at both ends); never guess it. Leave out to read it from LLDP. Device names as the terminals are titled.',
                                items: {
                                    type: 'object',
                                    properties: { a: { type: 'string' }, a_port: { type: 'string' }, b: { type: 'string' }, b_port: { type: 'string' } },
                                    required: ['a', 'a_port', 'b', 'b_port'],
                                    additionalProperties: false,
                                },
                            },
                            p2p_pool: { type: 'string', description: `Prefix for the link /31s. Default ${DEFAULT_PLAN_OPTIONS.p2pPool}.` },
                            loopback_pool: { type: 'string', description: `Prefix for loopbacks. Default ${DEFAULT_PLAN_OPTIONS.loopbackPool}.` },
                            asn_start: { type: 'integer', description: `First AS number for devices without one. Default ${DEFAULT_PLAN_OPTIONS.asnStart}.` },
                            bgp_group: { type: 'string', description: `BGP group name. Default ${DEFAULT_PLAN_OPTIONS.group}.` },
                        },
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'update_plan',
                    description: 'Show the user your plan for a task with several steps, and update it as steps finish. Call it first (in the same turn as your first action) when the task needs 3 or more steps, e.g. a problem to check across devices; skip it for a single question.',
                    parameters: {
                        type: 'object',
                        properties: {
                            steps: {
                                type: 'array',
                                items: {
                                    type: 'object',
                                    properties: {
                                        step: { type: 'string' },
                                        status: { type: 'string', 'enum': ['pending', 'in_progress', 'done'] },
                                    },
                                    required: ['step', 'status'],
                                    additionalProperties: false,
                                },
                                minItems: 1,
                                maxItems: AGENT_PLAN_MAX_STEPS,
                            },
                        },
                        required: ['steps'],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'open_connection',
                    description: 'Open or reconnect SSH/Telnet sessions by host. The user is asked first and types any password at the login prompt.',
                    parameters: {
                        type: 'object',
                        properties: {
                            protocol: { type: 'string', 'enum': ['ssh', 'telnet'] },
                            target: { type: 'string' },
                            username: { type: 'string' },
                            port: { type: 'integer', minimum: 1, maximum: 65535 },
                        },
                        required: ['protocol', 'target'],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'disconnect_connection',
                    description: 'Disconnect SSH/Telnet sessions by host or disconnect all sessions.',
                    parameters: {
                        type: 'object',
                        properties: {
                            protocol: { type: 'string', 'enum': ['ssh', 'telnet'] },
                            target: { type: 'string' },
                            all: { type: 'boolean' },
                        },
                        required: ['protocol'],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'task_complete',
                    description: 'Call when the task is complete and include a concise summary.',
                    parameters: {
                        type: 'object',
                        properties: {
                            summary: { type: 'string' },
                        },
                        additionalProperties: false,
                    },
                },
            },
        ]
    }

    private async requestAgentCompletion (
        settings: EffectiveChatSettings,
        onStreamChunk?: (content: string) => void,
        onTrail?: (trail: AgentTrail) => void,
    ): Promise<string | null> {
        const progress: AgentRunProgress = { trail: { plan: [], steps: [] }, onTrail, deviceReads: { tried: 0, read: 0 }, partialOutputs: new Set(), unappliedConfig: new Set(), healthFindings: new Map(), touchedDevices: new Set() }
        progress.askedAboutState = this.terminalTargets.length > 0 && asksAboutDeviceState(this.latestUserText())
        const startedAt = Date.now()
        this.agentRunStartedAt = startedAt
        // Saved: kept before the app restarted, or in another window.
        this.keptPlanRemoval = this.savedKeptPlans() ?? this.keptPlanRemoval
        this.removalAsked = this.keptPlanRemoval.size > 0 && asksToRemove(this.latestUserText())
        this.removalCommitted = new Set()
        this.selectedRunRefused = new Set()
        this.midPlanRefused = false
        this.planDeclined = new Set()
        const answer = await this.runAgentRounds(settings, progress, onStreamChunk).finally(() => {
            this.removalAsked = false
        })
        if (answer === null) {
            return null
        }
        const claims = this.withClaimsNote(withoutToolNames(answer, this.agentToolNameSet(), this.latestUserText()), progress, startedAt)
        const noted = withPartialOutputNote(withNothingCheckedNote(withNothingReadNote(withUnappliedConfigNote(withUnappliedPlanNote(withKeptPlan(withNothingChangedNote(withUnreportedFindingsNote(claims, progress.healthFindings), progress.configProposals), progress.keptPlan), progress.unappliedPlan), progress.unappliedConfig), progress.deviceReads), progress.deviceReads, !!progress.askedAboutState), progress.partialOutputs)
        return this.withExpiredChangesNote(this.withPendingConfigNote(this.withPlanLeftNote(noted), startedAt))
    }

    /** Changes the devices rolled back by themselves (not kept in time) that no answer has told the user about yet. */
    private unreportedExpiredChanges (): { id: string, terminal: string, lines: string[], at?: string }[] {
        return this.configChanges
            .filter(change => change.status === 'expired' && !this.expiryReported.has(change.id) && (change.settledAt ?? 0) >= this.expiryWatchSince)
            .map(change => ({
                id: change.id,
                terminal: change.terminal,
                lines: change.lines,
                ...change.settledAt ? { at: new Date(change.settledAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } : {},
            }))
    }

    /**
     * The answer with a note on changes that rolled back by themselves since
     * the last answer. Always added: llama3.1:8b's answer said "rolled back"
     * about the wrong thing and still called the rolled-back line configured.
     */
    private withExpiredChangesNote (answer: string): string {
        const expired = this.unreportedExpiredChanges()
        for (const item of expired) {
            this.expiryReported.add(item.id)
        }
        const note = expiredChangesNote(expired)
        return note ? `${answer}\n\n_${note}_` : answer
    }

    /**
     * The answer with a note naming the open devices it says something about
     * (their change, BGP, alarms) that nothing in this run touched. Left to the
     * run-wide notes when nothing was read at all.
     */
    private withClaimsNote (answer: string, progress: AgentRunProgress, startedAt: number): string {
        const { tried, read } = progress.deviceReads
        if (read === 0 && (tried > 0 || progress.askedAboutState)) {
            return answer
        }
        const touched = new Set(progress.touchedDevices)
        for (const change of this.configChanges) {
            if (change.createdAt >= startedAt || (change.settledAt ?? 0) >= startedAt) {
                touched.add(change.terminal)
            }
        }
        return withUntouchedDevicesNote(answer, this.terminalTargets.map(target => target.title), touched)
    }

    /** The open devices a tool call worked on, by title (configuration changes are counted from their cards). */
    private devicesAddressed (toolName: string, args: Record<string, any>): string[] {
        if (isMcpToolName(toolName)) {
            const text = JSON.stringify(args ?? {}).toLowerCase()
            return this.terminalTargets.map(target => target.title).filter(title => title && text.includes(title.toLowerCase()))
        }
        const named = targetList(args.targets)
        if ((CONFIG_TOOL_NAMES as readonly string[]).includes(toolName)) {
            // Only the devices it names: a change made elsewhere is counted from its card.
            const one = typeof args.target === 'string' && args.target.trim() ? [args.target.trim()] : []
            return this.resolveAgentTargets([...one, ...named].filter(name => !/^(all|\*)$/i.test(name))).targets.map(target => target.title)
        }
        if (!['get_terminal_output', 'run_terminal_command', 'run_on_terminals', 'check_network_health', 'discover_topology'].includes(toolName)) {
            return []
        }
        if (named.some(name => /^(all|\*)$/i.test(name)) || !named.length && toolName === 'discover_topology') {
            return this.resolveAgentTargets(['all']).targets.map(target => target.title)
        }
        if (named.length) {
            return this.resolveAgentTargets(named).targets.map(target => target.title)
        }
        const terminal = this.getTerminalForRun()
        if (!terminal) {
            return []
        }
        return [this.terminalTargets.find(candidate => candidate.tab === terminal)?.title ?? terminal.title ?? ''].filter(Boolean)
    }

    /** The agent loop: model rounds and their tool calls, until an answer or a limit. */
    private async runAgentRounds (
        profileSettings: EffectiveChatSettings,
        progress: AgentRunProgress,
        onStreamChunk?: (content: string) => void,
    ): Promise<string | null> {
        const settings = profileSettings.provider === 'tabby' ? await this.selfHostedAgentSettings(profileSettings) : profileSettings
        // Tabby says "needs its API token" with a 401, and "the model failed" with an empty reply.
        const selfHosted = settings.provider === 'tabby'
        const describeHttpError = selfHosted
            ? (status: number) => status === 401 || status === 403 ? tabbyAuthMessage(tabbyRootUrl(settings.baseUrl), !!settings.apiKey.trim()) : undefined
            : undefined
        const emptyProblem = selfHosted ? TABBY_EMPTY_REPLY_MESSAGE : undefined
        const redactor = this.getRedactor(settings)
        const systemPrompt = this.buildEffectiveSystemPrompt(settings.systemPrompt, redactor)
        // The enabled MCP servers' tools join this run's (connecting them first).
        const mcpProblems = this.mcp.hasEnabledServers ? await this.connectMcpServers(progress) : []
        if (this.isAgentRunCancelled()) {
            return null
        }
        const wire = settings.provider === 'anthropic'
            ? this.anthropicAgentWire(settings, systemPrompt, redactor)
            : this.openAiAgentWire(settings, systemPrompt, redactor)
        const { messages } = wire
        const { maxRounds } = this.normalizeAgentSettings(this.agentForm)
        for (const problem of mcpProblems) {
            progress.trail.steps.push({ text: `MCP server "${problem.server}" unavailable`, status: 'failed', detail: stepDetail(describeMcpRunProblem(problem.error)) })
        }
        progress.onTrail?.(progress.trail)

        let latestAssistantText = ''
        // Guard against a confused model emitting the same tool call
        // over and over — burns maxRounds and runs the same side
        // effect each time. Track the last signature and break if we
        // see it twice in a row.
        let lastToolCallSignature = ''
        // Tools have run this turn, and whether the model was already asked
        // once for the answer it left out.
        let toolsRan = false
        let askedForAnswer = false
        // A tool call written as text after prose, a next step only
        // announced, or permission asked for commands that auto-run: asked
        // once each to make the call.
        let askedForRealCall = false
        const askedToContinue = { nextStep: false, runListed: false }
        // A change committed in this run, left unconfirmed: asked once to check and keep or undo it.
        const runStartedAt = Date.now()
        let askedToFinishChange = false
        // Asked once to answer with no tools on offer, after repeating a call.
        let askedWithoutTools = false
        // Asked once to check the devices, for a question about their state answered with nothing run.
        let askedToCheck = false
        // Asked once to apply a ready plan the user asked for, instead of writing its lines.
        // planApplied's size when the model was last asked to apply the plan: asked again only after it applied another device.
        let applyPlanAskedAt = -1
        // Asked once to remove a kept plan from the devices the answer left it on.
        let askedToRemovePlan = false
        let noToolsNextRound = false
        const limitNote = roundLimitNote(maxRounds)

        for (let round = 1; round <= maxRounds; round++) {
            // Stop between rounds. Pressing Stop only cancels the
            // in-flight fetch; without this check the next round's call
            // would still go out. Early-exit cleanly.
            if (this.isAgentRunCancelled()) {
                return latestAssistantText.length ? latestAssistantText : null
            }

            // The round limit: ask for the findings so far, and offer no
            // tool calls (a model may ignore the request; the API won't).
            const lastRound = round === maxRounds && toolsRan
            if (lastRound) {
                wire.appendUserText(messages, AGENT_LAST_ROUND_NUDGE)
            }

            const noTools = noToolsNextRound
            noToolsNextRound = false

            const assembler = wire.createAssembler()
            const payloadText = await this.fetchPayload(wire.endpoint, {
                method: 'POST',
                headers: wire.headers,
                body: JSON.stringify(wire.buildBody(messages, { lastRound, noTools })),
            }, {
                provider: settings.provider,
                model: settings.model,
                baseUrl: settings.baseUrl,
                maxRetries: settings.provider === 'ollama' ? 0 : CHAT_REQUEST_MAX_RETRIES,
                timeoutMs: firstByteTimeout(settings.provider, CHAT_NONSTREAM_TIMEOUT_MS),
                // Streamed rounds show their text while it is written.
                ...wire.streaming && onStreamChunk ? { onStreamChunk } : {},
                ...describeHttpError ? { describeHttpError } : {},
                onStreamEvent: assembler.onEvent,
                onAttempt: assembler.reset,
            })

            if (payloadText === null) {
                return null
            }

            // A server can ignore `stream: true` and answer with plain JSON.
            const reply = wire.parseRound(assembler.hasEvents() ? assembler.result() : parseJsonPayload(payloadText))
            if (!reply) {
                return this.handleRawResponse(payloadText, emptyProblem)
            }
            // Without copies of the app's notes (see agentNotes.ts): a call
            // followed by one is still the whole reply, and is recovered.
            let assistantText = withoutCopiedAppNotes(withoutAgentNotes(withoutEchoedAppNote(reply.text)))
            let toolCalls = reply.toolCalls
            const textBefore = latestAssistantText
            let writtenCall: { prose: string, name: string } | null = null
            let recoveredFromText = false

            // Small-model fallback: models below ~7B (qwen2.5-coder:3b was
            // the trigger case) sometimes "describe" a tool call by
            // printing `{"name": "<tool>", "parameters": {...}}` as plain
            // text instead of emitting a proper `tool_calls` field. The
            // agent loop would otherwise treat that JSON as a final reply
            // and stop. Recover it only when the whole reply is that JSON
            // (never JSON quoted inside prose), with a known tool name and
            // object args, then drop the text so raw JSON isn't shown.
            if (wire.recoverInlineToolCalls && !toolCalls.length && assistantText.length) {
                const recovered = this.recoverInlineToolCalls(assistantText)
                if (recovered) {
                    toolCalls = recovered
                    assistantText = ''
                    recoveredFromText = true
                    // The JSON was already streamed to the screen.
                    onStreamChunk?.(latestAssistantText)
                } else {
                    // Calls written as text in prose: never run (they could be
                    // quoted output); asked below to make them properly. One
                    // at the end is cut from what's shown.
                    const known = this.agentToolNameSet()
                    writtenCall = trailingTextToolCall(assistantText, known)
                    if (writtenCall) {
                        assistantText = writtenCall.prose
                    } else {
                        const names = writtenToolCallNames(assistantText, known)
                        writtenCall = names.length ? { prose: assistantText, name: names[0] } : null
                    }
                }
            }

            if (assistantText.length) {
                latestAssistantText = assistantText
                onStreamChunk?.(latestAssistantText)
            }

            // Cut off or declined mid-turn, or a call whose arguments arrived
            // incomplete: never run a half-written call.
            const broken = incompleteToolCalls(toolCalls)
            // A reply that only repeated one whole tool call until the token
            // limit (see onceIfRepeated) is that call, not a cut-off reply:
            // "raise Max Tokens" was the wrong advice for a model looping.
            const repeatedToLimit = recoveredFromText && reply.stopNotice === openAiStopNotice('length')
            // Calls written as text until the token limit, after the output
            // they ask for came back: a small model looping. Asked for the
            // answer without tools, like a repeated call (see below).
            if (reply.stopNotice === openAiStopNotice('length') && !recoveredFromText && !reply.toolCalls.length
                && wire.answerWithoutTools && !askedWithoutTools && toolsRan && round < maxRounds
                && startsWithToolCall(reply.text, this.agentToolNameSet())) {
                askedWithoutTools = true
                noToolsNextRound = true
                latestAssistantText = textBefore
                onStreamChunk?.(latestAssistantText)
                continue
            }
            const stopNotice = (repeatedToLimit ? undefined : reply.stopNotice) ?? (broken.length
                ? incompleteCallNote(broken)
                : undefined)
            if (stopNotice) {
                return latestAssistantText.length ? `${latestAssistantText}\n\n_${stopNotice}_` : stopNotice
            }

            if (!toolCalls.length && writtenCall) {
                if (!askedForRealCall && round < maxRounds) {
                    askedForRealCall = true
                    messages.push(reply.assistantMessage(assistantText, []))
                    wire.appendUserText(messages, AGENT_TEXT_TOOL_CALL_NUDGE)
                    continue
                }
                const note = writtenCallNote(writtenCall.name)
                // Nothing but calls written as text: the note alone, so what the
                // run found (listed under the answer) isn't buried under them.
                const onlyCalls = onlyWrittenToolCalls(latestAssistantText, this.agentToolNameSet())
                return latestAssistantText.length && !onlyCalls ? `${latestAssistantText}\n\n_${note}_` : note
            }

            if (!toolCalls.length) {
                // After tool results, a reply with no text (Claude can end
                // its turn that way) isn't an answer: the text so far is an
                // earlier round's ("Checking both routers."). Ask once.
                if (toolsRan && !assistantText.length) {
                    if (!askedForAnswer && round < maxRounds) {
                        askedForAnswer = true
                        wire.appendUserText(messages, AGENT_ANSWER_NUDGE)
                        continue
                    }
                    const note = NO_FINAL_ANSWER_NOTE
                    return latestAssistantText.length ? `${latestAssistantText}\n\n_${note}_` : note
                }
                // An answer about the devices with nothing run on them: a
                // small model reported "no issues" and "BGP established" from
                // nowhere. Its answer isn't kept in the conversation.
                const nothingRead = progress.deviceReads.tried === 0 && progress.deviceReads.read === 0
                if (nothingRead && !askedToCheck && !lastRound && !noTools && round < maxRounds && this.terminalTargets.length > 0
                    && (progress.askedAboutState || namesDeviceTool(assistantText)) && !assistantText.trim().endsWith('?')) {
                    askedToCheck = true
                    latestAssistantText = textBefore
                    onStreamChunk?.(latestAssistantText)
                    wire.appendUserText(messages, AGENT_CHECK_NOW_NUDGE)
                    continue
                }
                // llama3.1:8b wrote each device's planned lines and "Once you
                // confirm the changes, we can apply them" instead of the calls.
                const planTarget = this.nextUnappliedPlanDevice()
                if (planTarget && this.planApplied.size > applyPlanAskedAt && !lastRound && !noTools && round < maxRounds && asksToConfigure(this.latestUserText())) {
                    applyPlanAskedAt = this.planApplied.size
                    messages.push(reply.assistantMessage(assistantText, []))
                    wire.appendUserText(messages, applyPlanNudge(planTarget))
                    continue
                }
                // llama3.1:8b, asked to remove a kept underlay from three switches, changed one and answered.
                const removalLeft = this.removalLeft(runStartedAt)
                if (removalLeft.length && !askedToRemovePlan && !lastRound && !noTools && round < maxRounds) {
                    askedToRemovePlan = true
                    messages.push(reply.assistantMessage(assistantText, []))
                    wire.appendUserText(messages, removePlanNudge(removalLeft))
                    continue
                }
                // After the plan's other devices (above): checking or keeping one
                // first stopped llama3.1:8b after the first of three switches.
                const unconfirmed = this.configChanges.find(change => change.status === 'pending-confirm' && change.createdAt >= runStartedAt)
                if (unconfirmed && !askedToFinishChange && !lastRound && round < maxRounds) {
                    askedToFinishChange = true
                    messages.push(reply.assistantMessage(assistantText, []))
                    wire.appendUserText(messages, configFinishNudge(unconfirmed.terminal))
                    continue
                }
                const nudge = !lastRound && round < maxRounds ? this.continueNudge(assistantText, askedToContinue) : undefined
                if (nudge) {
                    messages.push(reply.assistantMessage(assistantText, []))
                    wire.appendUserText(messages, nudge)
                    continue
                }
                if (latestAssistantText.length) {
                    return lastRound ? `${latestAssistantText}\n\n_${limitNote}_` : latestAssistantText
                }
                return this.handleRawResponse(payloadText, emptyProblem)
            }

            // Infinite-loop short-circuit: if THIS round's tool calls
            // are identical to the previous round's (same tool + same
            // args, in order), break out. A confused model can parrot
            // the same call for 12 rounds; that's usually the point to
            // ask the user, not loop harder.
            const callSignature = toolCalls
                .map((c: any) => toolCallSignature(c?.function?.name ?? '', c?.function?.arguments))
                .join('|')
            if (callSignature && callSignature === lastToolCallSignature) {
                // A full answer with a stray repeat of its last check: the answer is the reply.
                if (assistantText.trim().length >= REPEAT_ANSWER_MIN_CHARS) {
                    return latestAssistantText
                }
                // qwen2.5-coder 3B on Ollama asked again for the output it
                // had just been given, after nearly every command. With no
                // tools on offer it answered from that output. The repeated
                // call isn't run, or added to the conversation.
                if (wire.answerWithoutTools && !askedWithoutTools && toolsRan && round < maxRounds) {
                    askedWithoutTools = true
                    noToolsNextRound = true
                    continue
                }
                const small = smallModelNote(settings.model)
                const stuckMsg = repeatedCallNote(toolCalls[0]?.function?.name, small || 'Rephrase or try a different approach.')
                return latestAssistantText.length ? `${latestAssistantText}\n\n_${stuckMsg}_` : stuckMsg
            }
            lastToolCallSignature = callSignature

            // The last round's results would never reach the model: don't
            // run calls with effects (commands on devices) for nothing.
            const toolNames = toolCalls.map((call: any) => String(call?.function?.name ?? ''))
            const acting = toolNames.filter(name => name !== 'update_plan' && name !== 'task_complete')
            if (round === maxRounds && acting.length) {
                const note = roundLimitNote(maxRounds, [...new Set(acting)])
                return latestAssistantText.length ? `${latestAssistantText}\n\n_${note}_` : note
            }

            messages.push(reply.assistantMessage(assistantText, toolCalls))
            const execution = await this.runAgentToolCalls(toolCalls, redactor, progress)
            messages.push(...wire.toolResultMessages(execution.outcomes))
            toolsRan ||= execution.outcomes.length > 0

            if (isClosingPlanUpdate(toolNames, assistantText, progress.trail.plan)) {
                return latestAssistantText
            }

            if (execution.taskCompleted) {
                if (execution.completionSummary.length) {
                    return execution.completionSummary
                }
                if (latestAssistantText.length) {
                    return latestAssistantText
                }
                return 'Agent task completed.'
            }
        }

        return latestAssistantText.length ? `${latestAssistantText}\n\n_${limitNote}_` : limitNote
    }

    /** What to tell a model whose reply stops short of running what it named (once each), or undefined. */
    private continueNudge (text: string, asked: { nextStep: boolean, runListed: boolean }): string | undefined {
        if (!asked.runListed && this.agentAutoRunsSafeCommands() && asksToRunCommands(text)) {
            asked.runListed = true
            return AGENT_RUN_LISTED_NUDGE
        }
        if (!asked.nextStep && announcesNextStep(text)) {
            asked.nextStep = true
            return AGENT_NEXT_STEP_NUDGE
        }
        return undefined
    }

    /** Runs one round's tool calls in order, listing each in the trail. */
    private async runAgentToolCalls (
        toolCalls: any[],
        redactor: ((value: string) => string) | undefined,
        progress: AgentRunProgress,
    ): Promise<{ outcomes: AgentToolOutcome[], taskCompleted: boolean, completionSummary: string }> {
        const outcomes: AgentToolOutcome[] = []
        let taskCompleted = false
        let completionSummary = ''
        for (const toolCall of toolCalls) {
            // Stop / tab close mid-round: don't run the remaining calls.
            // The round-start check then ends the loop.
            if (this.isAgentRunCancelled()) {
                break
            }
            const toolName = String(toolCall?.function?.name || '').trim()
            const parsed = this.parseAgentToolArgs(toolCall?.function?.arguments)
            const args = this.withEveryDeviceAsked(toolName, parsed)
            const call = args === parsed ? toolCall : { ...toolCall, 'function': { ...toolCall.function, arguments: JSON.stringify(args) } }
            const shown = describeAgentToolCall(toolName, args)
            // from_plan sends the kept underlay's delete lines when the user asked to remove it.
            if (shown && toolName === 'propose_config_change' && argTrue(args.from_plan) && this.removalAsked) {
                shown.text = shown.text.replace(/^Apply the underlay plan/, 'Remove the kept underlay')
            }
            const step: AgentTrailStep | undefined = shown ? { ...shown, status: 'running' } : undefined
            if (step) {
                progress.trail.steps.push(step)
                progress.onTrail?.(progress.trail)
            }
            const result = toolName === 'update_plan'
                ? this.applyAgentPlan(progress, args)
                : await this.executeAgentToolCall(call)
            if (step) {
                step.status = result.ok ? 'done' : 'failed'
                step.detail = stepDetail(result.message)
                const outputs = stepOutputs(result.data)
                if (outputs.length) {
                    step.outputs = outputs
                }
            }
            countDeviceRead(progress.deviceReads, toolName, { ok: result.ok, isMcpTool: isMcpToolName(toolName) })
            // A configuration tool's answer tells how that device's change stands, even when it refuses.
            if (result.ok || (CONFIG_TOOL_NAMES as readonly string[]).includes(toolName)) {
                for (const device of this.devicesAddressed(toolName, args)) {
                    progress.touchedDevices.add(device)
                }
            }
            updatePartialOutputs(progress.partialOutputs, result.data)
            trackUnappliedConfig(progress.unappliedConfig, { toolName, args }, result)
            const { trailHints, healthFindings, unappliedPlan, keptPlan, ...forModel } = result
            if (toolName === 'propose_config_change') {
                const proposals = progress.configProposals ??= { shown: 0, failed: 0, unchanged: 0 }
                proposals[result.ok ? 'shown' : 'failed']++
                if (result.ok && /^(?:No change needed|Nothing changed on)\b/.test(result.message)) {
                    proposals.unchanged = (proposals.unchanged ?? 0) + 1
                }
            }
            if (keptPlan) {
                progress.keptPlan = keptPlan
            }
            for (const [device, findings] of healthFindings ?? []) {
                progress.healthFindings.set(device, findings)
            }
            if (unappliedPlan) {
                progress.unappliedPlan = unappliedPlan
            }
            for (const hint of trailHints ?? []) {
                addTrailHint(progress.trail, hint)
            }
            if (step || trailHints?.length) {
                progress.onTrail?.(progress.trail)
            }
            if (result.terminate) {
                taskCompleted = true
                completionSummary = String(result.summary || '').trim()
            }
            // Tool results carry raw terminal output (config dumps etc.):
            // before they reach a non-local provider they get the same
            // redaction as the history (secrets, and IPs / host names when
            // "Redact sensitive data" is on). Terminal ids stay readable:
            // an id like "k3j9x2ab" would otherwise be masked as a host.
            outcomes.push({
                id: String(toolCall?.id || generateId()),
                content: this.serializeAgentToolResult(redactor ? mapStringsDeep(forModel, redactor, AGENT_RESULT_ID_KEYS) : forModel),
                isError: !result.ok,
            })
        }
        return { outcomes, taskCompleted, completionSummary }
    }

    /** update_plan: show the model's plan above its answer. */
    private applyAgentPlan (progress: AgentRunProgress, args: Record<string, any>): AgentToolExecutionResult {
        const plan = normalizePlanSteps(args.steps)
        if (!plan) {
            return { ok: false, message: 'steps must be a non-empty list of {step, status} items.' }
        }
        progress.trail.plan = plan
        progress.onTrail?.(progress.trail)
        return { ok: true, message: 'Plan shown to the user.' }
    }

    /** OpenAI chat-completions tool calling (OpenAI, Groq, Ollama, compatible servers). */
    private openAiAgentWire (
        settings: EffectiveChatSettings,
        systemPrompt: string,
        redactor?: (value: string) => string,
    ): AgentWire {
        const headers: Record<string, string> = {
            'Content-Type': 'application/json',
        }
        if (settings.apiKey) {
            headers.Authorization = `Bearer ${settings.apiKey}`
        }
        const tools = this.getAgentToolDefinitions()
        const intent = this.normalizeAgentIntent(this.agentForm.intent)
        // tlink-agentic's server is only known to handle non-streamed
        // tool calls; everything else streams.
        const streaming = settings.provider !== 'tlink-agentic'
        return {
            endpoint: `${settings.baseUrl}/chat/completions`,
            headers,
            messages: this.buildOpenAiMessages(systemPrompt, redactor).map(message => ({ ...message })),
            recoverInlineToolCalls: true,
            streaming,
            answerWithoutTools: settings.provider === 'ollama',
            buildBody: (messages, options) => {
                const noToolCalls = !!(options?.lastRound || options?.noTools)
                const body: Record<string, any> = {
                    model: settings.model,
                    stream: streaming,
                    // OpenAI/Groq report usage in a stream only when asked.
                    ...streaming ? { stream_options: { include_usage: true } } : {},
                    messages,
                    tools,
                    // "none" only where it's known to be accepted (for Ollama,
                    // ollamaNative.ts leaves the tools out); elsewhere the
                    // last-round note asks, and a call made anyway isn't run.
                    tool_choice: noToolCalls && TOOL_CHOICE_NONE_PROVIDERS.includes(settings.provider) ? 'none' : 'auto',
                }
                applySamplingParams(body, settings)
                applyReasoningEffort(body, settings)
                if (settings.provider === 'tlink-agentic' && intent !== 'auto') {
                    body.intent = intent
                }
                return body
            },
            createAssembler: createOpenAiStreamAssembler,
            parseRound: reply => {
                if (!reply || typeof reply !== 'object') {
                    return null
                }
                const choice = (reply as any).choices?.[0]
                const message = choice?.message
                return {
                    text: this.extractOpenAiMessageContent(message).trim(),
                    toolCalls: Array.isArray(message?.tool_calls) ? message.tool_calls : [],
                    stopNotice: openAiStopNotice(typeof choice?.finish_reason === 'string' ? choice.finish_reason : ''),
                    // No empty tool_calls: OpenAI rejects `[]`.
                    assistantMessage: (text, toolCalls) => ({ role: 'assistant', content: text, ...toolCalls.length ? { tool_calls: toolCalls } : {} }),
                }
            },
            toolResultMessages: results => results.map(result => ({
                role: 'tool',
                tool_call_id: result.id,
                content: result.content,
            })),
            appendUserText: (messages, text) => {
                messages.push({ role: 'user', content: text })
            },
        }
    }

    /** Anthropic Messages API tool use (see providers/anthropicAgent.ts). */
    private anthropicAgentWire (
        settings: EffectiveChatSettings,
        systemPrompt: string,
        redactor?: (value: string) => string,
    ): AgentWire {
        const tools = toAnthropicTools(this.getAgentToolDefinitions())
        const maxTokens = Math.max(settings.maxTokens, ANTHROPIC_AGENT_MIN_MAX_TOKENS)
        return {
            endpoint: `${settings.baseUrl}/messages`,
            headers: anthropicHeaders(settings.apiKey),
            // The system prompt is a top-level field here; history comes
            // from the same scrubbed builder the OpenAI shape uses.
            messages: toAnthropicMessages(this.buildOpenAiMessages('', redactor)),
            recoverInlineToolCalls: false,
            streaming: true,
            answerWithoutTools: false,
            buildBody: (messages, options) => buildAnthropicAgentBody({ model: settings.model, maxTokens, system: systemPrompt, stream: true, noToolCalls: options?.lastRound || options?.noTools }, tools, messages),
            createAssembler: createAnthropicStreamAssembler,
            parseRound: payload => {
                const reply = parseAnthropicAgentReply(payload)
                if (!reply) {
                    return null
                }
                return {
                    text: reply.text,
                    toolCalls: reply.toolCalls,
                    stopNotice: anthropicStopNotice(reply.stopReason, maxTokens),
                    // Replayed exactly as returned, thinking blocks included.
                    assistantMessage: () => reply.assistantMessage,
                }
            },
            toolResultMessages: results => results.length ? [anthropicToolResultsMessage(results)] : [],
            appendUserText: appendAnthropicUserText,
        }
    }

    private extractOpenAiMessageContent (message: any): string {
        if (!message) {
            return ''
        }
        if (typeof message.content === 'string') {
            return message.content
        }
        if (Array.isArray(message.content)) {
            return message.content
                .map(part => {
                    if (typeof part === 'string') {
                        return part
                    }
                    if (typeof part?.text === 'string') {
                        return part.text
                    }
                    return ''
                })
                .filter(Boolean)
                .join('\n')
        }
        return ''
    }

    private parseAgentToolArgs (rawArgs: unknown): Record<string, any> {
        if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
            return rawArgs as Record<string, any>
        }
        if (typeof rawArgs === 'string' && rawArgs.trim().length) {
            try {
                const parsed = JSON.parse(rawArgs)
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    return parsed
                }
            } catch {
                // Keep empty object when parsing fails.
            }
        }
        return {}
    }

    private static readonly KNOWN_AGENT_TOOLS = new Set([
        'list_terminal_targets',
        'select_terminal_target',
        'get_terminal_output',
        'run_terminal_command',
        'run_on_terminals',
        'check_network_health',
        'discover_topology',
        'open_connection',
        'disconnect_connection',
        'update_plan',
        'task_complete',
    ])

    private agentToolNameSet (): Set<string> {
        return new Set([
            ...ChatTabComponent.KNOWN_AGENT_TOOLS,
            ...this.agentForm.allowConfigChanges ? CONFIG_TOOL_NAMES : [],
            ...this.mcp.toolNames(),
        ])
    }

    /**
     * tool_calls from a reply that is nothing but tool calls written as
     * JSON (see parseWholeReplyToolCalls). Returns null otherwise.
     */
    private recoverInlineToolCalls (text: string): any[] | null {
        const calls = parseWholeReplyToolCalls(text, this.agentToolNameSet())
        return calls?.map(call => ({
            id: generateId(),
            type: 'function',
            'function': {
                name: call.name,
                arguments: JSON.stringify(call.args),
            },
        })) ?? null
    }

    private async executeAgentToolCall (toolCall: any): Promise<AgentToolExecutionResult> {
        const toolName = String(toolCall?.function?.name || '').trim()
        const args = this.parseAgentToolArgs(toolCall?.function?.arguments)
        const midPlan = this.midPlanRefusal(toolName)
        if (midPlan) {
            return { ok: false, message: midPlan }
        }

        try {
            switch (toolName) {
                case 'list_terminal_targets':
                    return await this.agentToolListTerminalTargets()
                case 'select_terminal_target':
                    return await this.agentToolSelectTerminalTarget(args)
                case 'get_terminal_output':
                    return await this.agentToolGetTerminalOutput(args)
                case 'run_terminal_command':
                    return await this.agentToolRunTerminalCommand(args)
                case 'run_on_terminals':
                    return await this.agentToolRunOnTerminals(args)
                case 'check_network_health':
                    return await this.agentToolCheckNetworkHealth(args)
                case 'discover_topology':
                    return await this.agentToolDiscoverTopology(args)
                case 'open_connection':
                    return await this.agentToolOpenConnection(args)
                case 'disconnect_connection':
                    return await this.agentToolDisconnectConnection(args)
                case 'propose_config_change': {
                    const planned = this.withPlannedLines(args)
                    if ('error' in planned) {
                        return { ok: false, message: planned.error }
                    }
                    // The plan (or the kept underlay's removal) on several devices: shown and committed together.
                    const together = this.changeTogetherTitles(planned)
                    if (together.length > 1) {
                        return await this.proposeTogether(planned.args, together, args, planned.removal ? 'removal' : 'plan')
                    }
                    const result = await this.agentToolProposeConfig(planned.args)
                    if (planned.removal && result.ok && result.message.includes(CHECK_THEN_CONFIRM)) {
                        return { ...result, message: result.message.replace(CHECK_THEN_CONFIRM, this.removalNextStep(planned.removal)) }
                    }
                    return planned.planned && result.ok && result.message.includes(CHECK_THEN_CONFIRM)
                        ? { ...result, message: result.message.replace(CHECK_THEN_CONFIRM, this.planNextStep(planned.planned)) }
                        : result
                }
                case 'confirm_config_change': {
                    const result = await this.forEachConfigTarget(args, each => this.agentToolConfirmConfig(each))
                    if (!result.ok) {
                        return result
                    }
                    const done = this.planDone()
                    const pending = stillPendingNote(this.configChanges.filter(change => change.status === 'pending-confirm').map(change => change.terminal))
                    return { ...result, message: `${result.message}${done.note}${pending}`, ...done.keptPlan ? { keptPlan: done.keptPlan } : {} }
                }
                case 'rollback_config_change':
                    return await this.forEachConfigTarget(args, each => this.agentToolRollbackConfig(each))
                case 'task_complete':
                    return {
                        ok: true,
                        message: 'Task marked complete.',
                        terminate: true,
                        summary: typeof args.summary === 'string' ? args.summary : '',
                    }
                default:
                    if (isMcpToolName(toolName)) {
                        return await this.agentToolMcpCall(toolName, args)
                    }
                    return {
                        ok: false,
                        message: `Unsupported tool: ${toolName || 'unknown'}`,
                    }
            }
        } catch (error) {
            return {
                ok: false,
                message: error instanceof Error ? error.message : String(error),
            }
        }
    }

    /**
     * Connect the enabled MCP servers before a run. A first `npx …` start
     * can take a minute, so it shows in the trail, and Stop ends the wait.
     */
    private async connectMcpServers (progress: AgentRunProgress): Promise<{ server: string, error: string }[]> {
        const step: AgentTrailStep | undefined = this.mcp.allEnabledConnected ? undefined : { text: 'Connect MCP servers', status: 'running' }
        if (step) {
            progress.trail.steps.push(step)
            progress.onTrail?.(progress.trail)
        }
        let poll: ReturnType<typeof setInterval> | undefined
        const stopped = new Promise<null>(resolve => {
            poll = setInterval(() => {
                if (this.isAgentRunCancelled()) {
                    resolve(null)
                }
            }, 250)
        })
        try {
            const problems = await Promise.race([this.mcp.prepare(), stopped]) ?? []
            if (step) {
                // Failed only if none connected: each server that didn't gets its own step.
                step.status = problems.length && problems.length >= this.mcp.usableServerCount ? 'failed' : 'done'
                progress.onTrail?.(progress.trail)
            }
            return problems
        } finally {
            clearInterval(poll)
        }
    }

    /** A tool from one of the user's MCP servers (Settings → MCP). Asks first unless "Always allow"ed. */
    private async agentToolMcpCall (name: string, modelArgs: Record<string, any>): Promise<AgentToolExecutionResult> {
        const resolved = this.mcp.resolveTool(name)
        if (!resolved) {
            return { ok: false, message: `Unknown MCP tool: ${name}. Its server may have been turned off or removed.` }
        }
        const { server, tool } = resolved
        // Before the approval prompt, so the user sees what will be sent.
        const args = coerceMcpArgs(tool.inputSchema, modelArgs)
        // Dry-run means nothing runs. With "Allow command run" off, MCP tools
        // still work but always ask, even ones the user chose to always allow.
        if (this.networkForm.dryRunCommandMode) {
            return {
                ok: false,
                message: `Dry-run mode is on, so the MCP tool ${tool.name} (${server.name}) was not called. Tell the user what you would call and with which arguments.`,
                data: { server: server.name, tool: tool.name, mode: 'dry-run' },
            }
        }
        if (!server.autoApprove.includes(tool.name) || !this.networkForm.allowCommandRun) {
            const choice = await this.confirmMcpCall(server, tool, args)
            if (choice === 'cancel') {
                return { ok: false, message: `The user declined to run the MCP tool ${tool.name} (${server.name}).`, data: { server: server.name, tool: tool.name, mode: 'declined' } }
            }
            if (choice === 'always') {
                this.mcp.allowAlways(server.id, tool.name)
                this.loadMcpServers()
            }
        }
        this.addActivity('info', `MCP tool: ${server.name} / ${tool.name}`, trimMiddle(JSON.stringify(args), 400))
        try {
            const result = await this.mcp.callTool(server.id, { tool: tool.name, args, shouldCancel: () => this.isAgentRunCancelled() })
            const output = formatMcpResult(result)
            const firstLine = mcpResultHeadline(output)
            const login = this.mcpLoginHints(server, output, !!result.isError, args)
            const pathNote = result.isError ? presetErrorNote(server, { output, args, tool: tool.name }) : ''
            const notes = pathNote ? [...login.notes, pathNote] : login.notes
            // One device, and it refused the login: the call failed, whatever the server's flag says.
            const refused = login.hints.length === 1 && !Array.isArray(args.router_names)
            return {
                ok: !result.isError && !refused,
                message: refused
                    ? `${login.hints[0].device} refused the MCP server's login.`
                    : login.hints.length
                        ? `Login refused on ${login.hints.map(hint => hint.device).join(', ')}; see the output for the rest.`
                        : result.isError ? `The tool reported an error: ${trimMiddle(firstLine, 300)}` : trimMiddle(firstLine || 'Done.', 300),
                data: {
                    server: server.name,
                    tool: tool.name,
                    output: trimMiddle(output, AGENT_TOOL_RESULT_MAX_CHARS - 1500),
                    ...notes.length ? { note: notes.join(' ') } : {},
                },
                ...login.hints.length ? { trailHints: login.hints } : {},
            }
        } catch (error) {
            return { ok: false, message: `The MCP call failed: ${error instanceof Error ? error.message : String(error)}` }
        }
    }

    /**
     * A device refused the MCP server's own login: a card under the answer
     * says what to fix (with the key commands, for Juniper's server), the
     * model gets a note so it doesn't guess, and Settings → MCP remembers it.
     */
    private mcpLoginHints (server: McpServerConfig, output: string, isError: boolean, args: Record<string, any>): { hints: AgentTrailHint[], notes: string[] } {
        const failures = findMcpLoginFailures(output, isError, args)
        if (!failures.length) {
            const device = typeof args.router_name === 'string' ? args.router_name : ''
            this.mcp.noteLoginSuccess(server.id, device)
            return { hints: [], notes: [] }
        }
        const junos = isJunosMcpServer(server, this.mcp.statusOf(server.id).serverName)
        const hints: AgentTrailHint[] = []
        const notes: string[] = []
        for (const failure of failures) {
            const login = junos && failure.device ? readJunosDeviceLogin(server.command, failure.device) : null
            const { hint, modelNote } = buildMcpLoginHint({ server: server.name, failure, junos, login })
            hints.push(hint)
            notes.push(modelNote)
            this.mcp.noteLoginFailure(server.id, hint.device)
        }
        this.addActivity('info', `MCP: ${hints.map(hint => hint.device).join(', ')} refused the "${server.name}" server's login`, hints[0].text)
        return { hints, notes }
    }

    private async confirmMcpCall (server: McpServerConfig, tool: McpTool, args: Record<string, any>): Promise<'run' | 'always' | 'cancel'> {
        let argsText = '{}'
        try {
            argsText = JSON.stringify(args, null, 2)
        } catch {
            argsText = String(args) // eslint-disable-line @typescript-eslint/no-base-to-string
        }
        const hints = tool.annotations ?? {}
        const detail = [`Server: ${server.name} (${server.transport === 'stdio' ? 'runs on this computer' : server.url})`]
        const description = (tool.description ?? '').trim().split('\n')[0]
        if (description) {
            detail.push(`Tool: ${trimMiddle(description, 300)}`)
        }
        if (hints.readOnlyHint === true) {
            detail.push('The server marks this tool read-only.')
        } else if (hints.destructiveHint === true) {
            detail.push('The server marks this tool as able to change or delete data.')
        }
        // Long arguments can't all be shown: say so up front (an injected
        // payload could sit in the hidden middle) and default to Cancel.
        const hidden = Math.max(0, argsText.length - MCP_APPROVAL_ARGS_MAX)
        if (hidden) {
            detail.push('', `The arguments are ${argsText.length} characters long; ${hidden} in the middle are not shown. Cancel unless you expected input this long.`)
        }
        detail.push('', 'Arguments:', trimMiddle(argsText, MCP_APPROVAL_ARGS_MAX))
        const response = await this.platform.showMessageBox({
            type: 'warning',
            message: `Run the MCP tool "${tool.name}"?`,
            detail: detail.join('\n'),
            buttons: ['Run', 'Always allow this tool', 'Cancel'],
            defaultId: hidden ? 2 : 0,
            cancelId: 2,
        })
        return response.response === 0 ? 'run' : response.response === 1 ? 'always' : 'cancel'
    }

    // --- Settings → MCP ---------------------------------------------------

    mcpServers: McpServerConfig[] = []
    mcpStatus: Record<string, McpServerStatus> = {}
    /** The env / headers text areas, per server id. */
    mcpEnvText: Record<string, string> = {}
    mcpHeadersText: Record<string, string> = {}
    mcpImportOpen = false
    mcpImportText = ''
    mcpImportMessage = ''
    /** Settings → MCP, Recently removed (newest first), and what the last Restore said. */
    mcpRecentlyRemoved: RemovedMcpServer[] = []
    mcpRestoreMessage = ''

    /** Ready-made servers for the "Add a ready-made server" dropdown. */
    readonly mcpPresets = MCP_PRESETS
    /** The dropdown's choice: a preset id, or '' for none. */
    mcpPresetId = ''
    mcpPresetFolder = ''
    mcpPresetAllowChanges = false
    mcpPresetFolderCheck: FolderCheck = { error: '', warning: '', folder: '' }
    /** The picked preset's `node --version` or `uvx --version` on the login PATH: undefined while it's checked, null when there's none. */
    mcpRuntimeVersion: string | null | undefined = undefined
    /** The uvx found is the app's own: the login shell's PATH has none. */
    mcpRuntimeBuiltIn = false
    /** Counts runtime checks, so a slow one for an earlier pick doesn't land on the current one. */
    private mcpRuntimeCheckId = 0
    /** A runtime check found nothing: the next one reads the login PATH again (the user may have installed it). */
    private mcpRuntimeMissing = false
    /** The server just added from a preset, for the "Added" note under the dropdown. */
    mcpPresetAdded: { serverId: string, presetId: string, existed: boolean, folder: string } | null = null
    /** The server last removed in Settings → MCP, for Undo (until the next remove or Settings closes). */
    mcpRemoved: { server: McpServerConfig, index: number } | null = null

    get selectedMcpPreset (): McpPreset | undefined {
        return findMcpPreset(this.mcpPresetId)
    }

    /** The Node.js or uv check for the picked preset, or null before it's done. */
    get mcpPresetRuntimeCheck (): { ok: boolean, text: string } | null {
        const preset = this.selectedMcpPreset
        if (!preset || this.mcpRuntimeVersion === undefined) {
            return null
        }
        return describeRuntimeCheck(preset, this.mcpRuntimeVersion, this.mcpRuntimeBuiltIn)
    }

    /** "Node.js" or "uv", for "Checking for …". */
    get mcpPresetRuntimeName (): string {
        const preset = this.selectedMcpPreset
        return preset ? presetRuntime(preset).name : ''
    }

    /**
     * The folder the picked preset gets, as typed: resolved, and for git the
     * repository's top folder when it's in one.
     */
    private mcpPresetFolderToUse (): string {
        const preset = this.selectedMcpPreset
        const folder = resolvePresetFolder(this.mcpPresetFolder)
        if (!preset?.folder || !folder) {
            return folder
        }
        return this.checkMcpPresetFolder(preset, folder).folder || folder
    }

    private checkMcpPresetFolder (preset: McpPreset, folder: string): FolderCheck {
        return checkPresetFolder(folder, { isDirectory: folderKind, kind: preset.folder, hasGit: hasGitFolder })
    }

    /** AI Chat's own data folder (next to its saved chats), for presets that keep a file. */
    private aiChatDataDir (): string {
        const configPath = this.platform.getConfigPath()
        const root = configPath ? path.dirname(configPath) : process.env.TLINK_CONFIG_DIRECTORY
        return path.join(root ?? os.homedir(), 'ai-chat')
    }

    /** Where the picked preset keeps its data ('' when it doesn't). */
    get mcpPresetDataFile (): string {
        const preset = this.selectedMcpPreset
        return preset ? presetDataFile(preset, this.aiChatDataDir()) : ''
    }

    /** The command the picked preset will run, once it has what it needs. */
    get mcpPresetCommandPreview (): string {
        const preset = this.selectedMcpPreset
        if (!preset || preset.folder && !this.mcpPresetFolder.trim()) {
            return ''
        }
        return mcpPresetCommand(preset, { folder: this.mcpPresetFolderToUse(), allowChanges: this.mcpPresetAllowChanges })
    }

    /** Saved servers made from the picked ready-made one, and what to tell the user about them. */
    get mcpPresetAlready (): { servers: McpServerConfig[], note: string } {
        const preset = this.selectedMcpPreset
        return preset ? presetAlreadyAdded(preset, this.mcpServers) : { servers: [], note: '' }
    }

    /** The picked preset has no folder and is already added: there's nothing to add, at most one to turn on. */
    get mcpPresetNothingToAdd (): boolean {
        return !!this.selectedMcpPreset && !this.selectedMcpPreset.folder && this.mcpPresetAlready.servers.length > 0
    }

    get mcpPresetAlreadyOn (): boolean {
        return this.mcpPresetAlready.servers.some(server => server.enabled)
    }

    get mcpPresetAddedServer (): McpServerConfig | undefined {
        const added = this.mcpPresetAdded
        return added ? this.mcpServers.find(server => server.id === added.serverId) : undefined
    }

    get mcpPresetAddedTitle (): string {
        const server = this.mcpPresetAddedServer
        if (!server) {
            return ''
        }
        return this.mcpPresetAdded?.existed ? `Already added as "${server.name}": it's turned on.` : `Added "${server.name}" and turned it on.`
    }

    get mcpPresetAddedTryAsking (): string[] {
        const added = this.mcpPresetAdded
        return added ? presetTryAsking(findMcpPreset(added.presetId), added.folder) : []
    }

    /** A "Try asking" example: into the message box (not sent), with Settings closed. */
    tryMcpPrompt (prompt: string): void {
        this.draft = prompt
        this.closeSettings()
        window.setTimeout(() => {
            const input = this.draftInputRef?.nativeElement
            if (input) {
                input.value = prompt
                input.focus()
            }
        }, 0)
    }

    /**
     * Settings → MCP: a caution when the model is offered many MCP tools.
     * Small local models (an 8B Llama, say) stop calling tools at all once
     * there are a couple of dozen; turning off unneeded ones fixes that.
     */
    get mcpManyToolsWarning (): string {
        const count = this.mcp.offeredToolCount()
        return count > MCP_MANY_TOOLS
            ? `The AI is offered ${count} MCP tools. Small local models often stop using tools when there are this many: turn off servers or tools you don't need (click a tool to turn it off).`
            : ''
    }

    mcpToolOffered (server: McpServerConfig, tool: string): boolean {
        return isMcpToolOffered(server, tool)
    }

    mcpToolTitle (server: McpServerConfig, tool: McpTool): string {
        const state = isMcpToolOffered(server, tool.name) ? 'Offered to the AI; click to turn it off.' : 'Off: the AI isn\'t offered it; click to offer it.'
        return `${state}\n${tool.description ?? tool.name}`
    }

    toggleMcpTool (server: McpServerConfig, tool: string): void {
        const listed = this.mcpStatusOf(server).tools.map(item => item.name)
        this.onMcpServerChange({ ...server, offeredTools: toggleOfferedTool(server, tool, listed) })
    }

    /** The ready-made server a saved one was made from, for its card. */
    mcpServerPresetLabel (server: McpServerConfig): string {
        return describePresetServer(server)
    }

    onMcpPresetPicked (): void {
        this.mcpPresetFolder = ''
        this.mcpPresetAllowChanges = false
        this.mcpPresetFolderCheck = { error: '', warning: '', folder: '' }
        this.mcpPresetAdded = null
        const preset = this.selectedMcpPreset
        if (preset) {
            // Checked each time one is picked, so installing Node.js or uv
            // and picking again works: after a miss the login shell's PATH is
            // read again, since an installer may have just added to it.
            const checkId = ++this.mcpRuntimeCheckId
            this.mcpRuntimeVersion = undefined
            if (this.mcpRuntimeMissing) {
                forgetLoginPath()
            }
            const program = presetRuntime(preset).program
            void Promise.all([findProgramVersion(program), resolveLoginPath()]).then(([version, loginPath]) => {
                this.mcpRuntimeMissing = version === null
                if (checkId === this.mcpRuntimeCheckId) {
                    this.mcpRuntimeBuiltIn = program === 'uvx' && version !== null && !!bundledUvDir() && !pathHasProgram(loginPath, 'uvx')
                    this.mcpRuntimeVersion = version
                }
            })
        }
    }

    onMcpPresetFolderChange (): void {
        const preset = this.selectedMcpPreset
        const folder = resolvePresetFolder(this.mcpPresetFolder)
        this.mcpPresetFolderCheck = preset && folder ? this.checkMcpPresetFolder(preset, folder) : { error: '', warning: '', folder: '' }
    }

    async browseMcpPresetFolder (): Promise<void> {
        const folder = await this.platform.pickDirectory()
        if (folder) {
            this.mcpPresetFolder = folder
            this.onMcpPresetFolderChange()
        }
    }

    cancelMcpPreset (): void {
        this.mcpPresetId = ''
        this.onMcpPresetPicked()
    }

    /**
     * Add the picked preset, turned on, and start it so its tools show. The
     * user saw the command it runs, so it starts without the start question.
     * The same command already added is turned on (and tested) instead of
     * added twice.
     */
    async addMcpPreset (): Promise<void> {
        const preset = this.selectedMcpPreset
        if (!preset) {
            return
        }
        let folder = ''
        if (preset.folder) {
            this.mcpPresetFolderCheck = this.checkMcpPresetFolder(preset, resolvePresetFolder(this.mcpPresetFolder))
            if (this.mcpPresetFolderCheck.error) {
                return
            }
            folder = this.mcpPresetFolderCheck.folder
        }
        const dataDir = this.aiChatDataDir()
        if (preset.dataFile) {
            try {
                // The server writes its file there, but won't make the folder.
                mkdirSync(dataDir, { recursive: true })
            } catch (error) {
                this.mcpPresetFolderCheck = { error: `Couldn't make ${dataDir}: ${error instanceof Error ? error.message : String(error)}`, warning: '', folder: '' }
                return
            }
        }
        const candidate = mcpServerFromPreset(preset, { folder, allowChanges: this.mcpPresetAllowChanges, dataDir, systemCertificates: systemCaBundle() !== null })
        const existing = findSamePresetServer(this.mcp.getServers(), candidate)
        if (existing) {
            this.mcp.updateServer({ ...existing, enabled: true }, { approveCommand: true })
        } else {
            this.mcp.addServers([candidate], { approveCommand: true })
        }
        const serverId = existing?.id ?? candidate.id
        this.loadMcpServers()
        this.mcpPresetId = ''
        this.onMcpPresetPicked()
        this.mcpPresetAdded = { serverId, presetId: preset.id, existed: !!existing, folder }
        await this.mcp.connect(serverId, true)
    }

    /**
     * The picked preset is already added but turned off: turn that one on and
     * start it. Its command may have been edited or imported since, so the
     * usual start question applies.
     */
    async turnOnMcpPresetServer (): Promise<void> {
        const preset = this.selectedMcpPreset
        const server = this.mcpPresetAlready.servers[0] as McpServerConfig | undefined
        if (!preset || !server) {
            return
        }
        this.mcp.updateServer({ ...server, enabled: true })
        this.loadMcpServers()
        this.mcpPresetId = ''
        this.onMcpPresetPicked()
        this.mcpPresetAdded = { serverId: server.id, presetId: preset.id, existed: true, folder: '' }
        await this.mcp.connect(server.id, true)
    }

    mcpStatusOf (server: McpServerConfig): McpServerStatus {
        return this.mcpStatus[server.id] ?? { state: 'off', tools: [] }
    }

    mcpStatusText (server: McpServerConfig): string {
        if (server.enabled && !isMcpServerSetUp(server)) {
            return server.transport === 'http'
                ? 'Not set up: enter the server\'s URL. Agent mode skips it until then.'
                : 'Not set up: enter the command that starts the server. Agent mode skips it until then.'
        }
        const status = this.mcpStatusOf(server)
        switch (status.state) {
            case 'connecting':
                // `npx -y` and `uvx` download the package the first time.
                return /^(npx|uvx)\s/.test(server.command.trim()) ? 'Starting… The first start downloads the server, which can take a minute.' : 'Connecting…'
            case 'connected': {
                const offered = status.tools.filter(tool => isMcpToolOffered(server, tool.name)).length
                const count = `${status.tools.length} tool${status.tools.length === 1 ? '' : 's'}${offered < status.tools.length ? `, ${offered} offered to the AI` : ''}`
                return `Connected${status.serverName ? ` to ${status.serverName}` : ''}: ${count}`
            }
            case 'error': {
                const error = status.error ?? 'Error'
                const explained = explainMcpStartError(error)
                return explained ? `${explained}\n\n${error}` : error
            }
            default:
                return server.enabled ? 'Not connected yet: connects when Agent mode first needs it, or use Test.' : 'Off'
        }
    }

    /** Settings → MCP: the last device that refused this server's own login. */
    mcpLoginWarning (server: McpServerConfig): string {
        const failure = this.mcp.lastLoginFailure(server.id)
        if (!failure) {
            return ''
        }
        const time = failure.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        return `Last call: ${failure.device} refused this server's login (${time}). The server logs in with its own credentials, not your terminal's; the chat answer has what to fix.`
    }

    /** The open terminal tab for a hint's device, by its address or name; a connected one first. */
    hintTerminal (hint: AgentTrailHint): TerminalTarget | undefined {
        const names = [hint.host, hint.device].filter((value): value is string => !!value).map(value => value.toLowerCase())
        const matches = this.terminalTargets.filter(target => {
            const host = String((target.tab.profile as PartialProfile<Profile> | undefined)?.options?.host ?? '').trim().toLowerCase()
            return !!host && names.includes(host)
        })
        return matches.find(target => target.tab.session?.open) ?? matches[0]
    }

    copyHintCommands (hint: AgentTrailHint): void {
        if (!hint.commands?.length) {
            return
        }
        this.platform.setClipboard({ text: hint.commands.join('\n') })
        this.notifications.notice('Copied: paste them at the device\'s CLI')
    }

    /**
     * Type a hint's fix into the device's terminal, after showing exactly what
     * will be typed: it changes the device's configuration. At a Junos CLI
     * prompt the lines go one by one; at the shell (root logs in there) they
     * go as one `cli -c '…'`.
     */
    async typeHintCommands (hint: AgentTrailHint): Promise<void> {
        const target = this.hintTerminal(hint)
        const commands = hint.commands ?? []
        if (!target || !commands.length) {
            return
        }
        const tab = target.tab
        if (!tab.session?.open) {
            this.notifications.error(`${target.title || 'The terminal'} is not connected. Reconnect it and try again.`)
            return
        }
        if (!await this.ensureTerminalOutput(tab)) {
            this.notifications.error(heldOutputMessage(target.title || 'The terminal'))
            return
        }
        const typed = junosTypedLines(commands, isShellPrompt(this.terminalPromptLine(tab)))
        const { response } = await this.platform.showMessageBox({
            type: 'warning',
            message: `Change ${hint.device}'s configuration?`,
            detail: [
                `Terminal: ${this.describeTerminalTab(tab)}`,
                '',
                `This adds the "${hint.server}" MCP server's SSH key to the device, so the server can log in. Your existing logins keep working.`,
                'The terminal should be at the device\'s prompt (not in an editor or a pager).',
                '',
                'AI Chat will type:',
                ...typed,
            ].join('\n'),
            buttons: ['Cancel', 'Type them'],
            defaultId: 0,
            cancelId: 0,
        })
        if (response !== 1) {
            return
        }
        if (!await this.confirmTypingInto(tab, typed.join('\n'))) {
            this.notifications.notice('Not sent: the terminal is showing a full-screen program.')
            return
        }
        for (const [index, line] of typed.entries()) {
            if (index) {
                // Give `configure` time to enter configuration mode before the next line.
                await new Promise(resolve => setTimeout(resolve, 800))
            }
            tab.sendInput(`${line}\r`)
        }
        this.addActivity('command', `Added the "${hint.server}" MCP server's key on ${hint.device}`, `Terminal: ${target.title || 'Terminal'}`)
        this.notifications.notice(`Typed into ${target.title || 'the terminal'}. When the commit finishes, ask again.`)
    }

    trackMcpServer (_index: number, server: McpServerConfig): string {
        return server.id
    }

    private loadMcpServers (): void {
        this.mcpServers = this.mcp.getServers()
        this.mcpRecentlyRemoved = this.mcp.getRemovedServers()
        this.mcpEnvText = {}
        this.mcpHeadersText = {}
        for (const server of this.mcpServers) {
            this.mcpEnvText[server.id] = formatKeyValueLines(server.env, '=')
            this.mcpHeadersText[server.id] = formatKeyValueLines(server.headers, ':')
        }
    }

    /**
     * A field of one server changed (they save on leaving the field, like
     * Shortcuts). Saved by server, against the saved list, so a stale copy
     * in another tab or window can't undo other changes. A cleared name gets
     * a placeholder.
     */
    onMcpServerChange (server: McpServerConfig, options: { approveCommand?: boolean } = {}): void {
        const updated = this.mcpServerFromForm(server)
        const stored = this.mcp.getServers().find(item => item.id === updated.id)
        // A command or environment typed here is the user's own, so starting
        // it needs no question (McpService asks about imported / synced ones).
        const typedHere = !stored || stored.command !== updated.command || JSON.stringify(stored.env) !== JSON.stringify(updated.env)
        this.mcp.updateServer(updated, { approveCommand: options.approveCommand ?? typedHere })
        this.loadMcpServers()
    }

    addMcpServer (): void {
        this.mcp.addServers([{
            id: `mcp-${Date.now().toString(36)}`,
            name: 'server',
            enabled: true,
            transport: 'stdio',
            command: '',
            env: {},
            url: '',
            headers: {},
            autoApprove: [],
        }])
        this.loadMcpServers()
    }

    /** Remove a server; Undo puts it back as it was (its "Always allow" tools too). */
    removeMcpServer (server: McpServerConfig): void {
        const saved = this.mcp.getServers()
        const index = saved.findIndex(item => item.id === server.id)
        this.mcpRemoved = index === -1 ? null : { server: saved[index], index }
        this.mcpRestoreMessage = ''
        this.mcp.removeServer(server.id)
        this.loadMcpServers()
    }

    undoRemoveMcpServer (): void {
        const removed = this.mcpRemoved
        if (!removed) {
            return
        }
        this.mcpRemoved = null
        this.mcpRestoreMessage = ''
        this.mcp.restoreServer(removed.server, removed.index)
        this.loadMcpServers()
    }

    /** Recently removed → Restore. One already in the list again isn't added twice. */
    restoreRemovedMcpServer (server: RemovedMcpServer): void {
        if (this.mcpRemoved?.server.id === server.id) {
            this.mcpRemoved = null
        }
        const restored = this.mcp.restoreRemovedServer(server.id)
        this.loadMcpServers()
        if (!restored || restored.id === server.id) {
            this.mcpRestoreMessage = ''
        } else if (restored.name === server.name) {
            this.mcpRestoreMessage = `"${server.name}" is already in the list again (same command), so it wasn't added twice.`
        } else {
            this.mcpRestoreMessage = `"${server.name}" runs the same command as "${restored.name}", which is already in the list, so it wasn't added again.`
        }
    }

    /** Recently removed → Forget: gone for good, with its environment and headers. */
    forgetRemovedMcpServer (server: RemovedMcpServer): void {
        if (this.mcpRemoved?.server.id === server.id) {
            this.mcpRemoved = null
        }
        this.mcp.forgetRemovedServer(server.id)
        this.loadMcpServers()
        this.mcpRestoreMessage = ''
    }

    /** What a removed server ran: its ready-made name, else its command or URL. */
    mcpRemovedDetail (server: McpServerConfig): string {
        return describePresetServer(server) || (server.transport === 'http' ? server.url : server.command)
    }

    removeMcpAutoApprove (server: McpServerConfig, tool: string): void {
        this.onMcpServerChange({ ...server, autoApprove: server.autoApprove.filter(item => item !== tool) })
    }

    async testMcpServer (server: McpServerConfig): Promise<void> {
        // Test is the user starting this command on purpose.
        this.onMcpServerChange(server, { approveCommand: true })
        await this.mcp.connect(server.id, true)
    }

    importMcpJson (): void {
        try {
            const { servers, warnings } = importMcpServersJson(this.mcpImportText)
            if (!servers.length) {
                this.mcpImportMessage = warnings.join(' ') || 'No servers found in that JSON.'
                return
            }
            this.mcp.addServers(servers)
            this.loadMcpServers()
            this.mcpImportText = ''
            this.mcpImportOpen = false
            this.mcpImportMessage = `Added ${servers.length} server${servers.length === 1 ? '' : 's'}.${warnings.length ? ` ${warnings.join(' ')}` : ''}`
        } catch (error) {
            this.mcpImportMessage = error instanceof Error ? error.message : String(error)
        }
    }

    /** The server as edited: env / headers from their text areas once those exist for it. */
    private mcpServerFromForm (server: McpServerConfig): McpServerConfig {
        const envText = this.mcpEnvText[server.id] as string | undefined
        const headersText = this.mcpHeadersText[server.id] as string | undefined
        return {
            ...server,
            name: server.name.trim() || 'server',
            env: envText === undefined ? server.env : parseKeyValueLines(envText, '='),
            headers: headersText === undefined ? server.headers : parseKeyValueLines(headersText, ':'),
        }
    }

    private async agentToolListTerminalTargets (): Promise<AgentToolExecutionResult> {
        return {
            ok: true,
            message: `Found ${this.terminalTargets.length} terminal target(s).`,
            data: {
                activeTerminalId: this.activeTerminalId || null,
                terminals: this.terminalTargets.map(target => {
                    const profile = target.tab.profile as PartialProfile<Profile> | undefined
                    return {
                        id: target.id,
                        title: target.title,
                        active: target.id === this.activeTerminalId,
                        connected: !!target.tab.session?.open,
                        profileType: profile?.type ?? '',
                        profileName: profile?.name ?? '',
                        host: profile?.options?.host ?? '',
                    }
                }),
            },
        }
    }

    /** Match candidates for each terminal: title, profile name, host, profile id. */
    private terminalMatchCandidates (): { id: string, fields: string[] }[] {
        return this.terminalTargets.map(target => {
            const profile = target.tab.profile as PartialProfile<Profile> | undefined
            return {
                id: target.id,
                fields: [target.title, profile?.name, profile?.options?.host, profile?.id].map(value => String(value ?? '')),
            }
        })
    }

    private async agentToolSelectTerminalTarget (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const lookup = String(args.targetId || args.target || args.targetTitle || '').trim()
        if (!lookup.length) {
            return {
                ok: false,
                message: 'targetId or target is required.',
            }
        }

        const match = matchTerminalTarget(lookup, this.terminalMatchCandidates())
        if (match.kind === 'ambiguous') {
            const titles = this.terminalTargets.filter(t => match.ids.includes(t.id)).map(t => `"${t.title}" (${t.id})`)
            return {
                ok: false,
                message: `"${lookup}" matches several terminals: ${titles.join(', ')}. Call select_terminal_target again with an exact title or id.`,
            }
        }
        const selected = match.kind === 'match' ? this.terminalTargets.find(t => t.id === match.id) : undefined
        if (!selected) {
            return {
                ok: false,
                message: `No terminal target matched "${lookup}". ${this.openTerminalsHint('select')}`,
            }
        }

        const previous = this.activeTerminal
        this.setActiveTerminal(selected.tab)
        if (previous !== selected.tab) {
            // The user's Run clicks and the next agent commands now go here.
            const now = this.describeTerminalTab(selected.tab, selected.title)
            this.addActivity('info', `AI Chat switched the selected terminal to ${now}`, previous ? `Was: ${this.describeTerminalTab(previous)}` : undefined)
            this.notifications.notice(`AI Chat switched the selected terminal to ${now}`)
        }
        return {
            ok: true,
            message: `Selected terminal "${selected.title}".`,
            data: {
                activeTerminalId: this.activeTerminalId,
                title: selected.title,
            },
        }
    }

    private async agentToolGetTerminalOutput (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const requestedMax = Number(args.maxChars)
        const maxChars = Number.isFinite(requestedMax)
            ? Math.max(200, Math.min(NETWORK_OUTPUT_MAX_CHARS, Math.floor(requestedMax)))
            : 1500
        // Tell the model when we clamped, so it doesn't think it's
        // seeing the full tail when it isn't. Previous behaviour was
        // silent — ask for 10k, get 6k with no notice.
        const clamped = Number.isFinite(requestedMax) && requestedMax > maxChars
        const output = this.terminalOutput.slice(-maxChars).trim()
        // Nothing captured since the chat started following this terminal
        // (after a restart, say) isn't a blank screen: read what it shows.
        const screen = output.length || !this.activeTerminal ? '' : this.terminalScreenText(this.activeTerminal, maxChars)
        if (screen) {
            return {
                ok: true,
                message: 'No new output since AI Chat started following this terminal, so this is what its screen shows now.',
                data: {
                    output: screen,
                    parsedSummary: this.parsedSummary.trim(),
                },
            }
        }
        if (!output.length) {
            return {
                ok: true,
                message: 'No terminal output captured yet, and nothing is on its screen.',
                data: {
                    output: '',
                    parsedSummary: this.parsedSummary.trim(),
                },
            }
        }

        const baseMsg = `Returned ${Math.min(output.length, maxChars)} characters of terminal output.`
        return {
            ok: true,
            message: clamped
                ? `${baseMsg} (maxChars clamped from ${Math.floor(requestedMax)} to ${maxChars}.)`
                : baseMsg,
            data: {
                output,
                parsedSummary: this.parsedSummary.trim(),
            },
        }
    }

    private agentCommandArg (args: Record<string, any>): string {
        return cleanModelCommand(this.stripWrappingQuotes(String(args.command || '').trim()))
    }

    private async agentToolRunTerminalCommand (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const command = this.agentCommandArg(args)
        if (!command.length) {
            return { ok: false, message: 'command is required.' }
        }
        const terminal = this.getTerminalForRun()
        if (!terminal) {
            return { ok: false, message: 'No terminal selected. Open a terminal tab and pick it from the header, then retry.' }
        }
        const target = this.terminalTargets.find(candidate => candidate.tab === terminal)
        // After changes on other devices, a command for one of them went to the selected terminal
        // (llama3.1:8b: show configuration interfaces … on a switch the turn never touched).
        const title = target?.title ?? terminal.title ?? 'Terminal'
        const changed = [...new Set(this.configChanges.filter(change => change.createdAt >= this.agentRunStartedAt).map(change => change.terminal))]
        const key = `${title}\n${command}`
        if (changed.length && !changed.includes(title) && !userNamedTarget(title, this.latestUserText()) && !this.selectedRunRefused.has(key)) {
            this.selectedRunRefused.add(key)
            return { ok: false, message: `Not run: run_terminal_command runs on the selected terminal, ${title}, and this turn changed ${changed.join(', ')}. To run it there, use run_on_terminals with targets ${JSON.stringify(changed)}. To run it on ${title} after all, send the same call again.` }
        }
        return this.agentRunCommand(command, [target ?? { id: '', title, tab: terminal }])
    }

    private async agentToolRunOnTerminals (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const command = this.agentCommandArg(args)
        if (!command.length) {
            return { ok: false, message: 'command is required.' }
        }
        const lookups = targetList(args.targets)
        if (!lookups.length) {
            return { ok: false, message: 'targets is required: terminal ids, titles or hosts, or ["all"].' }
        }
        const resolved = this.resolveAgentTargets(lookups)
        if (resolved.errors.length) {
            const selected = this.selectedTargetForUnknownName(lookups)
            if (selected) {
                const result = await this.agentRunCommand(command, [selected])
                return { ...result, message: `No open terminal is named "${lookups[0]}" and the user didn't name it, so this ran on the selected terminal "${selected.title}". ${result.message}` }
            }
            // Told to "use a name from this list", llama3.1 8B checked the open
            // switches instead of spine-07 and answered as if it had.
            const skipped = skippableTargets(
                lookups,
                lookup => matchTerminalTarget(lookup, this.terminalMatchCandidates()).kind,
                lookup => userNamedTarget(lookup, this.userTextForTargets()),
            )
            if (skipped && resolved.targets.length <= AGENT_MULTI_RUN_MAX_TERMINALS) {
                const names = skipped.map(name => `"${name}"`).join(', ')
                const result = await this.agentRunCommand(command, resolved.targets)
                return { ...result, message: `${names} ${skipped.length === 1 ? 'is not an open terminal' : 'are not open terminals'}, so this ran on the other ${resolved.targets.length}. ${result.message}` }
            }
            const notOpen = this.userNamedButNotOpen(lookups)
            if (notOpen.length) {
                const names = notOpen.map(name => `"${name}"`).join(', ')
                return {
                    ok: false,
                    message: `${names} ${notOpen.length === 1 ? 'is not an open terminal' : 'are not open terminals'}. Tell the user, and that they can open it (or you can, with open_connection); don't run the command on other devices in its place. Open terminals: ${listOpenTerminals(this.openTerminals())}.`,
                }
            }
            return { ok: false, message: `${resolved.errors.join(' ')} ${this.openTerminalsHint('run')}` }
        }
        if (resolved.targets.length > AGENT_MULTI_RUN_MAX_TERMINALS) {
            return { ok: false, message: `Too many terminals (${resolved.targets.length}); run on at most ${AGENT_MULTI_RUN_MAX_TERMINALS} at once.` }
        }
        return this.agentRunCommand(command, resolved.targets)
    }

    /** The agent's configuration tools, offered only with "Allow configuration changes" on. */
    private configToolDefinitions (): OpenAiToolDefinition[] {
        const target = { type: 'string', description: 'Terminal id, title or host. Default: the selected terminal.' }
        const targets = { type: 'array', items: { type: 'string' }, description: 'Several terminals at once (each with a change waiting), or ["all"]. Instead of target.' }
        return [
            {
                type: 'function',
                'function': {
                    name: 'propose_config_change',
                    description: `Change a device's configuration (Junos, Arista EOS, Cisco IOS / IOS XE, NX-OS 10.1 or later, IOS XR). Give the lines in the device's own syntax: Junos set/delete statements; for the others the configuration-mode lines in the order they're typed (interface Ethernet1, description …, exit), without configure terminal, end, commit or write memory. ${this.agentForm.autoApproveConfigChanges ? 'The app applies it once the device accepts it (the user turned off approving each change)' : 'The app shows the user the change to approve, then applies it'} so the device rolls it back by itself after ${clampConfirmMinutes(this.agentForm.commitConfirmMinutes)} minutes (IOS XR: at most ${IOSXR_MAX_CONFIRM_MINUTES}) unless confirmed (Junos, NX-OS and IOS XR commit confirmed, EOS commit timer, IOS revert timer). Then check the result with read-only commands and call confirm_config_change, or rollback_config_change.`,
                    parameters: {
                        type: 'object',
                        properties: {
                            lines: {
                                type: 'array',
                                description: 'The lines in order (required unless from_plan is true). Junos: "delete interfaces et-0/0/1 unit 0 family ethernet-switching", "set interfaces et-0/0/1 unit 0 family inet address 192.0.2.1/31". EOS / IOS: "interface Ethernet1", "no switchport", "ip address 192.0.2.1/31", "exit".',
                                items: { type: 'string' },
                                minItems: 1,
                                maxItems: CONFIG_MAX_LINES,
                            },
                            from_plan: { type: 'boolean', description: 'true to apply the lines discover_topology planned for this target, instead of lines. The app also loads the plan on its other devices and commits them all together, so one call applies the whole plan. Not for removing configuration: pass delete lines in lines.' },
                            summary: { type: 'string', description: 'One line for the user (and the Junos commit comment), e.g. "IPv4 on et-0/0/1, drop VLAN v100".' },
                            target,
                        },
                        required: ['summary'],
                        additionalProperties: false,
                    },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'confirm_config_change',
                    description: 'Keep the change propose_config_change applied (Junos: commit; EOS: commit the session; IOS: configure confirm; on EOS and IOS it is also saved with write memory). Call it once read-only checks show the change works.',
                    parameters: { type: 'object', properties: { target, targets }, additionalProperties: false },
                },
            },
            {
                type: 'function',
                'function': {
                    name: 'rollback_config_change',
                    description: 'Undo the change propose_config_change applied, before it is confirmed (Junos: rollback 1 and commit; EOS: abort the session; IOS: configure revert now).',
                    parameters: { type: 'object', properties: { target, targets, reason: { type: 'string' } }, additionalProperties: false },
                },
            },
        ]
    }

    /** The terminal a configuration tool names, else the selected one. */
    private configTarget (args: Record<string, any>): { target?: TerminalTarget, error?: string } {
        const named = typeof args.target === 'string' ? args.target.trim() : ''
        // Small models also send `targets`; with one name it's the target, with several it's refused
        // rather than falling back to the selected terminal (which may be another device).
        const listed = named ? [] : targetList(args.targets)
        if (listed.length > 1) {
            return { error: `One device at a time: pass target, one of ${listed.join(', ')}.` }
        }
        const lookup = named || (listed[0] ?? '')
        if (lookup) {
            const resolved = this.resolveAgentTargets([lookup])
            if (resolved.errors.length || !resolved.targets.length) {
                return { error: `${resolved.errors.join(' ')} ${this.openTerminalsHint('config')}` }
            }
            return { target: resolved.targets[0] }
        }
        const terminal = this.getTerminalForRun()
        if (!terminal) {
            return { error: 'No terminal selected. Pass target, or ask the user to pick the device\'s terminal in the header.' }
        }
        return { target: this.terminalTargets.find(candidate => candidate.tab === terminal) ?? { id: '', title: terminal.title || 'Terminal', tab: terminal } }
    }

    /**
     * propose_config_change's arguments with from_plan resolved: the lines
     * discover_topology planned for the target, exactly as planned (lines the
     * model also sent are ignored, so a small model can't garble them).
     */
    private withPlannedLines (args: Record<string, any>): { args: Record<string, any>, planned?: string, removal?: string } | { error: string } {
        if (!argTrue(args.from_plan)) {
            const removal = this.ownLinesRemoval(args)
            if (removal) {
                return removal
            }
            // The planned lines copied into lines (gemma4 does): the same change, with the same next steps.
            // Once each: the same line sent twice is still the plan.
            const given = [...new Set(configLines(args.lines))]
            const { target } = given.length && this.topologyPlan.size ? this.configTarget(args) : { target: undefined }
            const plan = target ? this.topologyPlan.get(target.title) : undefined
            const same = plan?.length === given.length && plan.every(line => given.includes(line))
            if (same && target) {
                return { args, planned: target.title }
            }
            // The plan with a few lines dropped (gemma4 left out a link address): most likely a copying slip.
            const missing = plan?.filter(line => !given.includes(line)) ?? []
            const slip = target && plan && given.every(line => plan.includes(line)) && missing.length && missing.length <= 3 && given.length * 2 >= plan.length
            const key = `${target?.title}\n${[...given].sort().join('\n')}`
            if (slip && !this.planSubsetSent.has(key)) {
                this.planSubsetSent.add(key)
                return { error: `These are the planned lines for ${target.title} without ${missing.length === 1 ? 'this one' : `these ${missing.length}`}: ${missing.join('; ')}. To apply the plan exactly, call propose_config_change with from_plan: true and target "${target.title}". To leave ${missing.length === 1 ? 'it' : 'them'} out on purpose, send the same call again.` }
            }
            return { args }
        }
        const listed = typeof args.target === 'string' && args.target.trim() ? [] : targetList(args.targets)
        const remaining = [...this.topologyPlan.keys()].filter(title => !this.planApplied.has(title))
        // Removing a kept underlay: from_plan sends its delete lines, device by device.
        const removing = this.removalAsked ? this.removalScope().filter(title => !this.removalCommitted.has(title)) : []
        if (removing.length && !(typeof args.target === 'string' && args.target.trim())) {
            const summary = typeof args.summary === 'string' ? args.summary : ''
            const named = listed.map(name => this.resolveAgentTargets([name]).targets[0]?.title).filter((title): title is string => !!title)
            args = { ...args, target: named.find(title => removing.includes(title)) ?? removing.find(title => userNamedTarget(title, summary)) ?? removing[0], targets: undefined }
        }
        if (!removing.length && !listed.length && !(typeof args.target === 'string' && args.target.trim()) && remaining.length) {
            // No device named: qwen2.5-coder:3b sent each leaf's change that way
            // ("Underlay configuration for leaf-1" as the summary), and it went
            // to the selected switch. The device the summary names, else the next.
            const summary = typeof args.summary === 'string' ? args.summary : ''
            args = { ...args, target: remaining.find(title => userNamedTarget(title, summary)) ?? remaining[0], targets: undefined }
        }
        if (listed.length > 1) {
            // Several named: the first one with planned lines not applied yet; the result names the next.
            const titles = listed.map(name => this.resolveAgentTargets([name]).targets[0]?.title).filter((title): title is string => !!title)
            const next = titles.find(title => this.topologyPlan.has(title) && !this.planApplied.has(title))
            if (next) {
                args = { ...args, target: next, targets: undefined }
            }
        }
        const { target, error } = this.configTarget(args)
        if (!target) {
            return { error: error ?? 'No terminal.' }
        }
        // Asked to remove it: the kept underlay's delete lines, even while the plan is still open on other devices.
        const keptRemoval = this.removalAsked ? this.keptPlanRemoval.get(target.title) ?? [] : []
        if (keptRemoval.length) {
            const summary = cardSummary(args.summary, { title: target.title, titles: [...this.keptPlanRemoval.keys()] }, 'Remove the underlay (kept plan)')
            return { args: { ...args, target: target.title, targets: undefined, from_plan: undefined, lines: keptRemoval, summary }, removal: target.title }
        }
        // Committed already (with the plan's other devices) and waiting for the check: not sent twice.
        const open = this.planApplied.has(target.title) ? this.openConfigChange(target.tab) : undefined
        if (open?.status === 'pending-confirm') {
            const applied = [...this.planApplied]
            const left = [...this.topologyPlan.keys()].filter(title => !this.planApplied.has(title) && !this.planDeclined.has(title))
            return {
                error: `The underlay plan is already committed on ${target.title} and waits for the check; it isn't sent twice. ${left.length
                    ? `Still to apply: propose_config_change with from_plan: true and target "${left[0]}".`
                    : `Now run check_network_health with checks ["bgp", "links"] and targets ${JSON.stringify(applied)}, then call confirm_config_change with those targets, or rollback_config_change.`}`,
            }
        }
        const lines = this.topologyPlan.get(target.title)
        if (!lines) {
            const planned = [...this.topologyPlan.keys()]
            if (planned.length) {
                return { error: `No planned lines for ${target.title}. The plan covers ${planned.join(', ')}: pass one of them as target.` }
            }
            // Asked to remove a kept underlay, llama3.1:8b called this with from_plan on each switch.
            const removal = this.keptPlanRemoval.get(target.title) ?? []
            if (removal.length && this.removalAsked) {
                const summary = cardSummary(args.summary, { title: target.title, titles: [...this.keptPlanRemoval.keys()] }, 'Remove the underlay (kept plan)')
                return { args: { ...args, target: target.title, targets: undefined, from_plan: undefined, lines: removal, summary }, removal: target.title }
            }
            if (removal.length) {
                return { error: `Nothing is planned now: the underlay plan on ${target.title} was applied and kept. To remove it, call propose_config_change with target "${target.title}" and these lines (without from_plan): ${removal.join('; ')}` }
            }
            return { error: `Nothing is planned for ${target.title}. To plan an underlay, run discover_topology with plan: true first. To remove configuration, read it (show configuration ... | display set) and pass the delete lines in lines, without from_plan.` }
        }
        const summary = cardSummary(args.summary, { title: target.title, titles: [...this.topologyPlan.keys()] }, 'Underlay links and BGP (from the plan)')
        return { args: { ...args, target: target.title, targets: undefined, lines, summary }, planned: target.title }
    }

    /**
     * The model's own delete lines for a device the kept underlay is on, when
     * the user asked to remove it: marked as its removal, or refused once when
     * they leave part of it (llama3.1:8b deleted the BGP group and left the
     * export policy, then wrote the policy's name in lower case) unless the
     * user named the statements to delete.
     */
    private ownLinesRemoval (args: Record<string, any>): { args: Record<string, any>, removal: string } | { error: string } | undefined {
        if (!this.removalAsked) {
            return undefined
        }
        const checked = checkConfigLines(args.lines)
        if (!checked.ok || !checked.lines.every(line => /^delete\s/.test(line))) {
            return undefined
        }
        const { target } = this.configTarget(args)
        const left = target ? this.keptPlanRemoval.get(target.title) : undefined
        if (!target || !left) {
            return undefined
        }
        const uncovered = removalLinesNotCovered(left, checked.lines)
        const key = `${target.title}\n${[...checked.lines].sort().join('\n')}`
        if (uncovered.length && !NAMES_CONFIG_STATEMENTS.test(this.latestUserText()) && !this.partialRemovalSent.has(key)) {
            this.partialRemovalSent.add(key)
            return { error: `These lines leave part of the underlay kept on ${target.title}: ${uncovered.join('; ')}. To remove all of it, call propose_config_change with from_plan: true and target "${target.title}" (the app sends the plan's delete lines). To leave that part on purpose, send the same call again.` }
        }
        return { args, removal: target.title }
    }

    /** The devices the kept underlay is to be removed from: the ones the user's message names, else all. */
    private removalScope (): string[] {
        const all = [...this.keptPlanRemoval.keys()]
        const text = this.latestUserText()
        const named = all.filter(title => userNamedTarget(title, text))
        return named.length ? named : all
    }

    /** After a removal is committed on `title`: the next device, or check and confirm them all. */
    private removalNextStep (title: string): string {
        this.removalCommitted.add(title)
        const left = this.removalScope().filter(item => !this.removalCommitted.has(item))
        if (left.length) {
            return `Removing the kept underlay: next, propose_config_change with from_plan: true and target "${left[0]}"${left.length > 1 ? ` (then ${left.slice(1).map(item => `"${item}"`).join(', ')})` : ''}. Check and confirm the changes after that.`
        }
        const done = [...this.removalCommitted]
        return `The underlay is removed on ${done.join(', ')}, not confirmed yet. Now run check_network_health with checks ["bgp"] and targets ${JSON.stringify(done)}. If nothing is wrong, call confirm_config_change with targets ${JSON.stringify(done)}, else rollback_config_change for the device at fault.`
    }

    /** Devices the user asked to remove the kept underlay from that this run made no change on. */
    private removalLeft (since: number): string[] {
        if (!this.removalAsked || !this.agentForm.allowConfigChanges) {
            return []
        }
        const tried = new Set(this.configChanges.filter(change => change.createdAt >= since).map(change => change.terminal))
        return this.removalScope().filter(title => !this.removalCommitted.has(title) && !tried.has(title))
    }

    /** What the model is told when the user asks to remove configuration while a kept underlay is on the devices. */
    private keptPlanRemovalContext (): string {
        if (!this.removalAsked || !this.keptPlanRemoval.size) {
            return ''
        }
        return [
            `Underlay kept earlier from discover_topology's plan, still configured on: ${[...this.keptPlanRemoval.keys()].join(', ')}. To remove it, call propose_config_change with from_plan: true and target each device in turn; the app sends these delete lines:`,
            ...[...this.keptPlanRemoval].map(([title, lines]) => `${title}: ${lines.join('; ')}`),
            'Then check them and call confirm_config_change for each.',
        ].join('\n')
    }

    /** A kept change that deleted some or all of the kept underlay on its device. */
    private noteKeptRemoval (change: ConfigChange): void {
        // A planned change kept: its delete lines, so it can be removed again before the rest of the plan is kept.
        const planned = this.topologyPlan.get(change.terminal)
        if (planned && planned.length === change.lines.length && planned.every(line => change.lines.includes(line))) {
            const removal = planRemovalLines(planned)
            if (removal.length) {
                this.setKeptPlanRemoval(change.terminal, removal)
            }
            return
        }
        const left = this.keptPlanRemoval.get(change.terminal)
        if (!left) {
            return
        }
        const rest = removalLinesNotCovered(left, change.lines)
        if (rest.length < left.length) {
            this.setKeptPlanRemoval(change.terminal, rest)
        }
    }

    /** What is left of the kept underlay on `title` (none: it's gone), here and in the saved file. */
    private setKeptPlanRemoval (title: string, lines: string[]): void {
        if (lines.length) {
            this.keptPlanRemoval.set(title, lines)
        } else {
            this.keptPlanRemoval.delete(title)
        }
        const store = this.getConversationStore()
        if (!store) {
            return
        }
        const target = this.terminalTargets.find(item => item.title === title)
        const deviceKey = target ? this.deviceKeyOf(target.tab) : this.configChanges.find(change => change.terminal === title)?.deviceKey ?? GENERAL_DEVICE_KEY
        try {
            store.updateKeptPlans(saved => withKeptPlanEntry(saved, { deviceKey, terminal: title, lines, keptAt: Date.now() }))
        } catch (err) {
            console.error('[chat-tab] saving the kept underlay failed', err)
        }
    }

    /** The saved kept underlay for the terminals open now, by title; undefined when it can't be read. */
    private savedKeptPlans (): Map<string, string[]> | undefined {
        const store = this.getConversationStore()
        if (!store) {
            return undefined
        }
        try {
            return keptPlansFor(store.readKeptPlans(), this.terminalTargets.map(target => ({ title: target.title, deviceKey: this.deviceKeyOf(target.tab) })))
        } catch (err) {
            console.error('[chat-tab] reading the kept underlay failed', err)
            return undefined
        }
    }

    /**
     * confirm / rollback for several terminals (`targets`, or ["all"]: every
     * change waiting for confirmation), one after another; one target as before.
     */
    private async forEachConfigTarget (args: Record<string, any>, run: (args: Record<string, any>) => Promise<AgentToolExecutionResult>): Promise<AgentToolExecutionResult> {
        // Both together (qwen2.5-coder:3b sent target "spine-1" and targets ["leaf-1", "leaf-2"]): all of them.
        const one = typeof args.target === 'string' && args.target.trim() ? [args.target.trim()] : []
        const listed = [...new Map([...one, ...targetList(args.targets)].map(name => [name.toLowerCase(), name])).values()]
        const names = listed.some(name => /^(all|\*)$/i.test(name))
            ? [...new Set(this.configChanges.filter(change => change.status === 'pending-confirm').map(change => change.terminal))]
            : listed
        if (names.length < 2) {
            return run({ ...args, targets: undefined, ...names.length ? { target: names[0] } : {} })
        }
        const results: AgentToolExecutionResult[] = []
        for (const name of names) {
            results.push(await run({ ...args, targets: undefined, target: name }))
        }
        return { ok: results.every(result => result.ok), message: results.map(result => result.message).join(' ') }
    }

    /**
     * The planned devices this run applied, and those it still has to: only
     * the ones the user named when they named some. Empty when the run
     * applied none (a check asked for later isn't held up by an older plan).
     */
    private planProgressThisRun (): { applied: string[], left: string[] } {
        if (!this.agentForm.allowConfigChanges || !this.topologyPlan.size) {
            return { applied: [], left: [] }
        }
        const appliedNow = this.configChanges.some(change => change.createdAt >= this.agentRunStartedAt && this.planApplied.has(change.terminal)
            && (change.status === 'pending-confirm' || change.status === 'confirmed'))
        if (!appliedNow) {
            return { applied: [], left: [] }
        }
        const text = this.latestUserText()
        const planned = [...this.topologyPlan.keys()]
        const named = planned.filter(title => userNamedTarget(title, text))
        const scope = named.length ? named : planned
        return { applied: planned.filter(title => this.planApplied.has(title)), left: scope.filter(title => !this.planApplied.has(title) && !this.planDeclined.has(title)) }
    }

    /**
     * The first check or keep in a run while planned devices are left: refused
     * once and pointed at the next one (sent again, it goes through).
     * llama3.1:8b applied the first of three switches, then checked it (BGP
     * down: the other ends weren't configured yet) or kept it, and answered.
     */
    private midPlanRefusal (toolName: string): string | undefined {
        if (this.midPlanRefused || !['check_network_health', 'run_on_terminals', 'run_terminal_command', 'confirm_config_change'].includes(toolName)) {
            return undefined
        }
        const { applied, left } = this.planProgressThisRun()
        if (!left.length) {
            return undefined
        }
        this.midPlanRefused = true
        const keep = toolName === 'confirm_config_change'
        const then = left.length > 1 ? ` (then ${left.slice(1).map(title => `"${title}"`).join(', ')})` : ''
        return `${keep ? 'Not kept yet' : 'Not run yet'}: the underlay plan is applied on ${applied.join(', ')} but not yet on ${left.join(', ')}. BGP on these links comes up only once both ends are configured, so ${keep ? 'keep the changes after one check of all of them' : 'a check now finds the peers down'}. Next: call propose_config_change with from_plan: true and target "${left[0]}"${then}. To make this call now after all, send it again.`
    }

    /** The answer with a note when the run applied the plan on some planned devices and stopped. */
    private withPlanLeftNote (answer: string): string {
        const { applied, left } = this.planProgressThisRun()
        const note = planLeftNote(applied, left)
        return note ? `${answer}\n\n_${note}_` : answer
    }

    /** The first planned device with no change applied yet, when configuration changes are on. */
    private nextUnappliedPlanDevice (): string | undefined {
        if (!this.agentForm.allowConfigChanges) {
            return undefined
        }
        return [...this.topologyPlan.keys()].find(title => !this.planApplied.has(title) && !this.planDeclined.has(title))
    }

    /** Once every planned change is kept: what the answer should say, and the plan for under it (once). */
    private planDone (): { note: string, keptPlan?: string } {
        const applied = [...this.planApplied]
        if (!applied.length || applied.length < this.topologyPlan.size) {
            return { note: '' }
        }
        const kept = applied.every(title => this.configChanges.some(change => change.terminal === title && change.status === 'confirmed'))
        if (!kept) {
            return { note: '' }
        }
        const keptPlan = this.keptPlanSummary
        for (const [title, lines] of this.topologyPlan) {
            this.setKeptPlanRemoval(title, planRemovalLines(lines))
        }
        this.planApplied = new Set()
        this.topologyPlan = new Map()
        this.keptPlanSummary = ''
        return {
            note: ' All planned changes are kept. Each device\'s AS number, loopback and link addresses are listed under your answer from the plan, so don\'t list addresses yourself: say the changes are kept, say whether the BGP sessions are established (from the health check), and name any link the plan left out and why.',
            keptPlan,
        }
    }

    /**
     * What to do after a planned change is committed: BGP on a link comes up
     * only once both ends are configured, so the other planned devices come
     * first, then one check, then each change is confirmed.
     */
    private planNextStep (title: string): string {
        this.planApplied.add(title)
        const remaining = [...this.topologyPlan.keys()].filter(item => !this.planApplied.has(item) && !this.planDeclined.has(item))
        if (remaining.length) {
            return `Underlay plan: BGP on these links comes up only once both ends are configured, so don't check BGP or confirm yet. Next: propose_config_change with from_plan: true and target "${remaining[0]}"${remaining.length > 1 ? ` (then ${remaining.slice(1).map(item => `"${item}"`).join(', ')})` : ''}.`
        }
        const pending = this.configChanges
            .filter(change => change.status === 'pending-confirm' && change.deadline)
            .map(change => `${change.terminal} at ${new Date(change.deadline!).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`)
        const applied = [...this.planApplied]
        return `Underlay plan: all planned devices are configured (${applied.join(', ')}). Now run check_network_health with checks ["bgp", "links"] and targets ${JSON.stringify(applied)}. If the peers are Established, call confirm_config_change with targets ${JSON.stringify(applied)}, else rollback_config_change for the device at fault.${pending.length ? ` They roll back by themselves: ${pending.join(', ')}.` : ''}`
    }

    /**
     * The devices one propose_config_change from_plan call changes together:
     * the called one first, then the planned devices (or those to remove the
     * kept underlay from) still left in the user's scope. One device: [].
     */
    private changeTogetherTitles (planned: { planned?: string, removal?: string }): string[] {
        const first = planned.planned ?? planned.removal
        if (!first || !this.agentForm.allowConfigChanges) {
            return []
        }
        let left: string[]
        if (planned.removal) {
            left = this.removalScope().filter(title => !this.removalCommitted.has(title))
        } else {
            const all = [...this.topologyPlan.keys()]
            const text = this.latestUserText()
            const named = all.filter(title => userNamedTarget(title, text))
            left = (named.length ? named : all).filter(title => !this.planApplied.has(title) && !this.planDeclined.has(title))
        }
        // Open terminals only, and none with a change still open there (it would be refused).
        return togetherTitles(first, left, title => {
            const target = this.terminalTargets.find(item => item.title === title)
            return !!target && !this.openConfigChange(target.tab)
        })
    }

    /**
     * One plan's changes on several devices: each loaded and checked in turn,
     * the cards shown together, then committed together once every card is
     * answered, so the devices' undo timers start at the same time.
     * `first` is the called device's resolved arguments.
     */
    private async proposeTogether (first: Record<string, any>, titles: string[], args: Record<string, any>, kind: 'plan' | 'removal'): Promise<AgentToolExecutionResult> {
        const group = generateId().replace(/[^a-z0-9]/gi, '').slice(0, 12)
        const ended = new Map<string, AgentToolExecutionResult>()
        const changes: AttachedConfigChange[] = []
        const waiting: AttachedConfigChange[] = []
        const stopped = (thrown: unknown): string => `Stopped: ${thrown instanceof Error ? thrown.message : String(thrown)}`
        try {
            for (const [index, title] of titles.entries()) {
                if (this.isAgentRunCancelled()) {
                    break
                }
                const resolved = index === 0 ? { args: first } : this.withPlannedLines({ ...args, target: title, targets: undefined, lines: undefined, from_plan: true })
                if ('error' in resolved) {
                    ended.set(title, { ok: false, message: resolved.error })
                    continue
                }
                const change = await this.prepareConfigChange(resolved.args, group)
                if ('ok' in change) {
                    ended.set(title, change)
                    continue
                }
                changes.push(change)
                try {
                    const result = await this.previewForApproval(change)
                    if (result) {
                        ended.set(title, result)
                    } else {
                        waiting.push(change)
                    }
                } catch (thrown) {
                    ended.set(title, this.failConfigChange(change, stopped(thrown)))
                }
            }
            this.readyConfigGroups.add(group)
            if (waiting.length && !this.agentForm.autoApproveConfigChanges) {
                this.notifications.notice(waiting.length > 1
                    ? `Review the ${waiting.length} configuration changes in AI Chat: Approve all commits them together.`
                    : `Review the configuration change for ${waiting[0].terminal} in AI Chat.`)
            }
            const answers = await Promise.all(waiting.map(change => this.awaitConfigApproval(change)))
            const results = await Promise.all(waiting.map((change, index) => this.commitApproved(change, answers[index]).catch(thrown => this.failConfigChange(change, stopped(thrown)))))
            waiting.forEach((change, index) => ended.set(change.terminal, results[index]))
        } finally {
            this.readyConfigGroups.delete(group)
            await Promise.all(changes.map(change => this.cleanUpConfigChange(change)))
        }
        return this.togetherResult(titles, ended, kind)
    }

    /** proposeTogether's answer: each device's outcome, then one next step for all of them. */
    private togetherResult (titles: string[], ended: Map<string, AgentToolExecutionResult>, kind: 'plan' | 'removal'): AgentToolExecutionResult {
        const sorted = sortTogether(titles, ended, CHECK_THEN_CONFIRM)
        const { committed, unchanged, declined, failed } = sorted
        const outcomes = titles.map(title => {
            const result = ended.get(title)
            return result ? result.message.replace(CHECK_THEN_CONFIRM, '').trim() : `${title}: not tried (stopped).`
        })
        if (kind === 'plan') {
            for (const title of declined) {
                this.planDeclined.add(title)
            }
        }
        // Each committed device counts as done (in order); the last one's step names what comes next.
        let next = ''
        for (const title of committed) {
            next = kind === 'plan' ? this.planNextStep(title) : this.removalNextStep(title)
        }
        next = partlyCommittedStep(sorted, kind) || next
        const lead = `The ${kind === 'plan' ? 'underlay plan' : 'underlay removal'} on ${joinTitles(titles)}, ${this.agentForm.autoApproveConfigChanges ? 'committed together without asking (AI Chat settings)' : 'shown together for one approval'}:`
        return {
            ok: committed.length > 0 || unchanged.length === titles.length,
            message: [lead, ...outcomes, next].filter(Boolean).join(' '),
            data: {
                committed,
                ...declined.length ? { declined } : {},
                ...failed.length ? { failed } : {},
                ...!committed.length && declined.length === titles.length ? { mode: 'declined' } : {},
            },
        }
    }

    /** The change on `tab` that is still being made or waits for confirmation. */
    private openConfigChange (tab: BaseTerminalTabComponent<any>): ConfigChange | undefined {
        return this.configChanges.find(change => this.configChangeOnTab(change, tab) && CONFIG_OPEN_STATUSES.includes(change.status))
    }

    /** propose_config_change: preview, the user's approval, then a commit the device undoes by itself unless confirmed. */
    private async agentToolProposeConfig (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const change = await this.prepareConfigChange(args)
        if ('ok' in change) {
            return change
        }
        try {
            return await this.proposeConfigChange(change)
        } catch (thrown) {
            return this.failConfigChange(change, `Stopped: ${thrown instanceof Error ? thrown.message : String(thrown)}`)
        } finally {
            await this.cleanUpConfigChange(change)
        }
    }

    /**
     * propose_config_change's checks (settings, target, lines, prompt), then
     * its card, about to be checked on the device; or why not.
     */
    private async prepareConfigChange (args: Record<string, any>, group?: string): Promise<AttachedConfigChange | AgentToolExecutionResult> {
        if (!this.agentForm.allowConfigChanges) {
            return { ok: false, message: 'Configuration changes are off. Give the user the lines in a text code block; they can turn on "Allow configuration changes" in AI Chat settings (Agent mode).', data: { unappliedConfig: configLines(args.lines) } }
        }
        if (!this.networkForm.allowCommandRun) {
            return { ok: false, message: 'Not run: "Allow command run" is off in settings. Give the user the lines to apply themselves.', data: { unappliedConfig: configLines(args.lines) } }
        }
        if (this.networkForm.dryRunCommandMode) {
            return { ok: false, message: 'Dry-run mode is on, so nothing was sent to the device. Show the user the lines in a text code block instead.', data: { mode: 'dry-run', unappliedConfig: configLines(args.lines) } }
        }
        const { target, error } = this.configTarget(args)
        if (!target) {
            return { ok: false, message: error ?? 'No terminal.' }
        }
        // Restored at start-up and not shown since: commands start it, so a change does too.
        if (terminalNotStarted(target.tab)) {
            await this.showHeldTerminal(target.tab)
        }
        if (!target.tab.session?.open) {
            return { ok: false, message: `${target.title} is disconnected. Reconnect with open_connection first.` }
        }
        if (!await this.ensureTerminalOutput(target.tab)) {
            return { ok: false, message: heldOutputMessage(target.title) }
        }
        let variant = this.variantForTerminal(target.tab)
        let platform = configPlatformFor(variant)
        // IOS / EOS lines for a terminal the app takes for something else, with nothing in its output
        // that says what it is: ask the device (show version), as the user would.
        const fitsPlatform = platform === 'junos' ? checkConfigLines(args.lines).ok : platform ? checkCliConfigLines(args.lines).ok : false
        if (!fitsPlatform && (!platform || platform === 'junos') && !this.detectedOsByTab.has(target.tab) && checkCliConfigLines(args.lines).ok) {
            if (await this.askDeviceType(target.tab, target.title)) {
                variant = this.variantForTerminal(target.tab)
                platform = configPlatformFor(variant)
            }
        }
        if (!platform) {
            return { ok: false, message: `${target.title} runs ${this.getVariantLabel(variant)}. Configuration changes work on Junos, Arista EOS, Cisco IOS / IOS XE, NX-OS (10.1 or later) and IOS XR here: give the user the lines in a text code block.`, data: { unappliedConfig: configLines(args.lines) } }
        }
        const checked = platform === 'junos' ? checkConfigLines(args.lines) : checkCliConfigLines(args.lines)
        if (!checked.ok) {
            // Lines for another kind of device: say what the app takes this one for.
            const other = platform === 'junos' ? checkCliConfigLines(args.lines).ok : checkConfigLines(args.lines).ok
            const hint = other
                ? ` The app treats ${target.title} as ${this.getVariantLabel(variant)}, from the Device type setting or its output. If it's another kind of device, run show version on it first so the app can tell, then call propose_config_change again.`
                : ''
            return { ok: false, message: `${checked.error}${hint}` }
        }
        const open = this.openConfigChange(target.tab)
        if (open) {
            return { ok: false, message: `${target.title} already has a change ${open.status === 'pending-confirm' ? 'committed and not confirmed yet' : 'in progress'}. Call confirm_config_change or rollback_config_change for it first.` }
        }
        // A tab that was never shown has no screen to read the prompt from.
        const promptLine = this.terminalPromptLine(target.tab).trim() || await this.probePromptLine(target.tab)
        const at = this.configModeAt(target.title, promptLine, platform)
        if ('error' in at) {
            return { ok: false, message: at.error }
        }
        const change: AttachedConfigChange = {
            id: generateId().replace(/[^a-z0-9]/gi, '').slice(0, 12),
            tab: target.tab,
            deviceKey: this.deviceKeyOf(target.tab),
            terminal: target.title,
            platform,
            mode: at.mode,
            lines: checked.lines,
            summary: typeof args.summary === 'string' ? args.summary.trim().slice(0, 200) : '',
            diff: '',
            diffLines: [],
            checkMessages: '',
            status: 'checking',
            minutes: platformConfirmMinutes(platform, this.agentForm.commitConfirmMinutes),
            createdAt: Date.now(),
            ...group ? { group } : {},
        }
        // A group keeps all its cards (older finished ones still go).
        this.configChanges = [...this.configChanges.filter(item => CONFIG_OPEN_STATUSES.includes(item.status) || (group && item.group === group) || this.configChanges.indexOf(item) >= this.configChanges.length - 3), change]
        this.addActivity('info', `Configuration change on ${change.terminal}: checking`, change.lines.join('\n'))
        this.scheduleConfigChangesSave()
        return change
    }

    /** After a change's steps: close what its preview left open on the device. */
    private async cleanUpConfigChange (change: AttachedConfigChange): Promise<void> {
        change.approve = undefined
        await this.releaseHeldSession(change)
        if (change.platform === 'junos') {
            await this.leaveJunosSession(change)
        }
        if (change.path) {
            await this.removeStagedConfig(change)
        }
    }

    /**
     * What a terminal at a bare CLI prompt (`switch#`, `switch>`; Junos shows
     * `user@host>`) runs, from `show version`. Read-only; `terminal length 0`
     * first so IOS doesn't page it. Null if it can't tell.
     */
    private async askDeviceType (tab: BaseTerminalTabComponent<any>, title: string): Promise<DeviceOs | null> {
        const promptLine = this.terminalPromptLine(tab).trim() || await this.probePromptLine(tab)
        if (!isBareCliPrompt(promptLine)) {
            return null
        }
        this.addActivity('info', `Checking what ${title} runs`, 'show version')
        const options = { wait: CONFIG_STEP_WAIT, cancelled: () => this.tabClosed }
        if ((await this.captureCommandOutput(tab, 'terminal length 0', options)).status !== 'done') {
            return null
        }
        const version = await this.captureCommandOutput(tab, 'show version', options)
        const detected = version.status === 'done' ? detectDeviceOs(version.output) : null
        if (detected) {
            this.detectedOsByTab.set(tab, detected)
        }
        return detected
    }

    /** How a change is made at this prompt (Junos: shell or CLI), or why not here. */
    private configModeAt (title: string, promptLine: string, platform: ConfigPlatform): { mode: 'shell' | 'cli' } | { error: string } {
        if (platform === 'junos') {
            const kind = junosPromptKind(promptLine, isShellPrompt(promptLine))
            if (kind === 'config') {
                return { error: `${title} is in configuration mode (its prompt ends in #), maybe with the user's own uncommitted edits. Ask the user to commit or leave it (exit), then try again.` }
            }
            if (kind === 'unknown') {
                return { error: `${title} isn't at a Junos or shell prompt (it shows "${trimMiddle(promptLine, 60)}"). Ask the user to log in or finish what is running there.` }
            }
            return { mode: kind }
        }
        const kind = cliPromptKind(promptLine)
        if (kind === 'config') {
            return { error: `${title} is in configuration mode (${trimMiddle(promptLine, 40)}), maybe in the middle of the user's own change. Ask the user to finish it (end), then try again.` }
        }
        if (kind === 'user') {
            return { error: `${title} is at user EXEC (its prompt ends in >), and configuration needs privileged EXEC. Ask the user to run enable there, then try again.` }
        }
        if (kind === 'unknown') {
            return { error: `${title} isn't at the ${CONFIG_PLATFORM_LABELS[platform]} prompt (it shows "${trimMiddle(promptLine, 60)}"). Ask the user to log in or finish what is running there.` }
        }
        return { mode: 'cli' }
    }

    private async proposeConfigChange (change: AttachedConfigChange): Promise<AgentToolExecutionResult> {
        const ended = await this.previewForApproval(change)
        if (ended) {
            return ended
        }
        if (!this.agentForm.autoApproveConfigChanges) {
            this.notifications.notice(`Review the configuration change for ${change.terminal} in AI Chat.`)
        }
        return this.commitApproved(change, await this.awaitConfigApproval(change))
    }

    /**
     * The change loaded and checked on the device, its card waiting for the
     * approval (null); or what ended it there (no difference, a failed check).
     */
    private async previewForApproval (change: AttachedConfigChange): Promise<AgentToolExecutionResult | null> {
        const where = change.terminal
        const preview = await this.previewChange(change)
        if (!preview.ok) {
            return this.failConfigChange(change, preview.error)
        }
        // IOS and NX-OS have no diff before the change; the card shows the lines.
        if (!change.diff && change.platform !== 'ios' && change.platform !== 'nxos') {
            this.setConfigStatus(change, 'no-change')
            // A delete of something the device doesn't have changes nothing either: not "already has it".
            const deletes = change.lines.filter(line => /^(?:delete|deactivate)\s/.test(line))
            if (deletes.length) {
                const fixed = caseFixedLines(deletes, [...this.keptPlanRemoval.values()].flat())
                const spelling = fixed.size
                    ? ` Junos names are case-sensitive: ${[...fixed].map(([sent, known]) => `"${known}", not "${sent}"`).join('; ')}.`
                    : ' It doesn\'t have that configuration (any more). If you meant something it has, read its names (show configuration | display set | match <name>): Junos names are case-sensitive.'
                // The kept underlay isn't on it any more (removed by hand): nothing to remove there.
                const kept = this.keptPlanRemoval.get(where)
                if (kept && !removalLinesNotCovered(kept, deletes).length) {
                    this.setKeptPlanRemoval(where, [])
                }
                change.note = `${deletes.length === change.lines.length ? 'none of these lines matched' : 'the delete lines matched nothing in'} ${where}'s configuration, so nothing changed.`
                return { ok: true, message: `Nothing changed on ${where}: ${deletes.length === change.lines.length ? 'none of these lines matched its configuration' : 'the delete lines matched nothing in its configuration'}.${spelling} Nothing was committed.` }
            }
            change.note = `${where} already has this configuration.`
            return { ok: true, message: `No change needed: ${where} already has this configuration. Nothing was committed.` }
        }
        if (!preview.checkOk) {
            this.setConfigStatus(change, 'failed')
            change.note = 'commit check failed, so nothing was committed.'
            return {
                ok: false,
                message: `commit check failed on ${where}; nothing was committed.`,
                data: { diff: change.diff, errors: change.checkMessages, hint: 'Fix the lines (often a statement that has to be deleted first) and call propose_config_change again.' },
            }
        }
        this.setConfigStatus(change, 'awaiting-approval')
        this.configPanelFolded = false
        return null
    }

    /** After the card's answer: commit it so the device undoes it unless confirmed, or drop it. */
    private async commitApproved (change: AttachedConfigChange, approved: boolean): Promise<AgentToolExecutionResult> {
        const where = change.terminal
        if (!approved) {
            await this.releaseHeldSession(change)
            this.setConfigStatus(change, 'cancelled')
            change.note = `You cancelled it; nothing was ${change.platform === 'ios' ? 'changed' : 'committed'}.`
            return { ok: false, message: `The user declined the change on ${where}; nothing was ${change.platform === 'ios' ? 'changed' : 'committed'}. Ask what they want changed instead.`, data: { mode: 'declined' } }
        }
        this.setConfigStatus(change, 'committing')
        const outcome = change.platform === 'eos'
            ? await this.commitEosChange(change)
            : change.platform === 'ios'
                ? await this.commitIosChange(change)
                : trialCommitPlatform(change.platform) ? await this.commitTrialChange(change) : await this.commitJunosChange(change)
        if (outcome.kind === 'done') {
            return outcome.result
        }
        this.setConfigStatus(change, 'pending-confirm')
        this.configPanelFolded = false
        this.startConfigCountdown(change)
        await this.removeStagedConfig(change)
        const at = new Date(change.deadline ?? Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        const how = selfUndoName(change.platform, change.minutes)
        const done = change.platform === 'ios' ? 'Applied' : 'Committed'
        this.addActivity('command', `Configuration ${done.toLowerCase()} on ${where} (${how})`, change.diff || change.lines.join('\n'))
        return {
            ok: true,
            message: `${done} on ${where} with ${how}: it rolls back by itself at ${at} unless confirmed. ${CHECK_THEN_CONFIRM}`,
            data: { diff: change.diff, rollsBackAt: at },
        }
    }

    private previewChange (change: AttachedConfigChange): Promise<{ ok: true, checkOk: boolean } | { ok: false, error: string }> {
        switch (change.platform) {
            case 'eos':
                return this.previewEosChange(change)
            case 'ios':
                return this.previewIosChange(change)
            case 'nxos':
                return this.previewNxosChange(change)
            case 'iosxr':
                return this.previewIosxrChange(change)
            default:
                return this.previewConfigChange(change)
        }
    }

    /** The device rolls the change back by itself `minutes` after `startedAt` unless it's confirmed. */
    private setConfigDeadline (change: ConfigChange, minutes: number, startedAt = Date.now()): void {
        change.minutes = minutes
        change.deadline = startedAt + minutes * 60_000
    }

    /**
     * Junos: commit confirmed in the session the preview opened. It held the
     * lock, so the device commits exactly the diff the user approved.
     */
    private async commitJunosChange (change: AttachedConfigChange): Promise<ConfigCommitOutcome> {
        const where = change.terminal
        if (await this.junosPromptAt(change) !== 'config') {
            await this.releaseHeldSession(change)
            return { kind: 'done', result: this.failConfigChange(change, `${where} left configuration mode while the change waited for approval, so nothing was committed. Propose it again.`) }
        }
        change.held = false
        const commit = await this.runConfigStep(change, 'commit')
        await this.leaveJunosSession(change)
        if (!commit.ok) {
            return { kind: 'done', result: this.failConfigChange(change, commit.error) }
        }
        const result = commitConfirmedResult(commit.output)
        if (!result.ok) {
            change.checkMessages = result.messages
            return { kind: 'done', result: this.failConfigChange(change, `The commit failed on ${where}; nothing was changed. ${result.messages.split('\n').pop() ?? ''}`.trim()) }
        }
        this.setConfigDeadline(change, result.minutes)
        return { kind: 'pending' }
    }

    /** One command of a change on IOS or EOS, typed into its terminal. */
    private configCommand (change: AttachedConfigChange, command: string, maxChars?: number): Promise<{ output: string, status: AgentRunStatus }> {
        return this.captureCommandOutput(change.tab, command, { wait: CONFIG_STEP_WAIT, cancelled: () => this.tabClosed, maxChars })
    }

    /**
     * Type IOS or EOS commands one at a time. At the first error (`% …`)
     * type `cleanup(index)` and stop; when no prompt comes back, just stop.
     */
    private async runCliCommands (
        change: AttachedConfigChange,
        commands: string[],
        cleanup: (index: number) => string[] = () => [],
    ): Promise<{ ok: true, outputs: string[], warnings: string[] } | { ok: false, error: string, rejected: boolean }> {
        const outputs: string[] = []
        const warnings: string[] = []
        for (const [index, command] of commands.entries()) {
            const run = await this.configCommand(change, command)
            outputs.push(run.output)
            if (run.status !== 'done') {
                return { ok: false, rejected: false, error: `${change.terminal}: ${configRunProblem(run.status, run.output)} at "${command}"; it may still be in configuration mode.` }
            }
            const errors = cliErrors(run.output)
            if (errors.length) {
                for (const step of cleanup(index)) {
                    await this.configCommand(change, step)
                }
                return { ok: false, rejected: true, error: asSentence(`${change.terminal} rejected "${command}": ${errors.slice(0, 2).join(' ')}`) }
            }
            warnings.push(...cliWarnings(run.output).map(warning => `${command}: ${warning}`))
        }
        return { ok: true, outputs, warnings }
    }

    /** EOS: after an error in a session, leave it and throw it away (nothing to do when the session didn't open). */
    private eosCleanup (session: string): (index: number) => string[] {
        return index => index === 0 ? [] : ['end', `configure session ${session} abort`]
    }

    /**
     * EOS: type the lines in a configuration session and read its diff. The
     * session stays open for the approval; nothing is committed.
     */
    private async previewEosChange (change: AttachedConfigChange): Promise<{ ok: true, checkOk: boolean } | { ok: false, error: string }> {
        await this.configCommand(change, 'terminal length 0')
        const session = eosSessionName(change.id)
        const staged = await this.runCliCommands(change, eosStageCommands(session, change.lines), this.eosCleanup(session))
        if (!staged.ok) {
            return { ok: false, error: `${staged.error} Nothing was committed.` }
        }
        change.session = session
        change.held = true
        this.setConfigDiff(change, extractUnifiedDiff(staged.outputs[staged.outputs.length - 1]))
        change.checkMessages = staged.warnings.length ? `Warnings from EOS:\n${staged.warnings.join('\n')}` : ''
        if (!change.diff) {
            await this.releaseHeldSession(change)
        }
        return { ok: true, checkOk: true }
    }

    /**
     * EOS: commit timer in the session the preview opened, once its diff is
     * still the approved one (a session commit replaces the running
     * configuration, so a change made meanwhile would be lost).
     */
    private async commitEosChange (change: AttachedConfigChange): Promise<ConfigCommitOutcome> {
        const where = change.terminal
        const fail = async (error: string): Promise<ConfigCommitOutcome> => {
            await this.releaseHeldSession(change)
            return { kind: 'done', result: this.failConfigChange(change, error) }
        }
        if (cliPromptKind(await this.promptOnScreen(change.tab)) !== 'config') {
            return fail(`${where} left the configuration session while the change waited for approval, so nothing was committed. Propose it again.`)
        }
        const check = await this.runCliCommands(change, [EOS_DIFF_COMMAND])
        if (!check.ok) {
            return fail(`${check.error} Nothing was committed.`)
        }
        if (normalizeDiff(extractUnifiedDiff(check.outputs[0])) !== normalizeDiff(change.diff)) {
            return fail(`The configuration on ${where} changed after the preview, so nothing was committed. Propose the change again to see the new diff.`)
        }
        const startedAt = Date.now()
        change.held = false
        const commit = await this.runCliCommands(change, [`commit timer ${eosTimer(change.minutes)}`], () => ['abort'])
        if (!commit.ok) {
            return { kind: 'done', result: this.failConfigChange(change, `The commit failed on ${where}; nothing was changed. ${commit.error}`) }
        }
        this.setConfigDeadline(change, change.minutes, startedAt)
        return { kind: 'pending' }
    }

    /** IOS: check the archive (the revert timer needs it) and keep the running configuration for the diff. Nothing is changed. */
    private async previewIosChange (change: AttachedConfigChange): Promise<{ ok: true, checkOk: boolean } | { ok: false, error: string }> {
        const where = change.terminal
        await this.configCommand(change, 'terminal length 0')
        const archive = await this.configCommand(change, IOS_ARCHIVE_COMMAND)
        if (archive.status !== 'done') {
            return { ok: false, error: `${where}: ${configRunProblem(archive.status, archive.output)} (show archive).` }
        }
        if (!iosArchiveReady(archive.output)) {
            return { ok: false, error: `${where} has no configuration archive path, which IOS needs to undo a change by itself (configure terminal revert timer). Nothing was changed. Ask the user to add one (archive, then path flash:tlink-archive, then maximum 5), or give them the lines to apply themselves.` }
        }
        const running = await this.readRunningConfig(change)
        if (!running.ok) {
            return running
        }
        change.before = running.lines
        change.commitBefore = running.lastChange
        return { ok: true, checkOk: true }
    }

    /**
     * NX-OS: keep the running configuration for the diff, then type the lines
     * in a two-stage session (configure dual-stage), left open for the
     * approval; nothing is committed. NX-OS shows no diff before the commit.
     */
    private async previewNxosChange (change: AttachedConfigChange): Promise<{ ok: true, checkOk: boolean } | { ok: false, error: string }> {
        const where = change.terminal
        await this.configCommand(change, 'terminal length 0')
        const running = await this.readRunningConfig(change)
        if (!running.ok) {
            return running
        }
        change.before = running.lines
        const open = await this.runCliCommands(change, [NXOS_CONFIGURE_COMMAND])
        if (!open.ok) {
            return {
                ok: false,
                error: open.rejected
                    ? `${where} refused configure dual-stage, which the app needs to commit with a timer (two-stage commit: NX-OS 10.1 or later, the network-admin role, one such session at a time). Nothing was changed. ${open.error}`
                    : `${open.error} Nothing was changed.`,
            }
        }
        const prompt = await this.promptOnScreen(change.tab)
        if (!nxosDualStagePrompt(prompt)) {
            // Lines typed in plain configuration mode would apply at once, with no timer.
            if (cliPromptKind(prompt) === 'config') {
                await this.configCommand(change, 'end')
            }
            return { ok: false, error: `${where} didn't open a two-stage configuration session (it shows "${trimMiddle(prompt, 40)}"), so nothing was typed or changed.` }
        }
        change.held = true
        const staged = await this.runCliCommands(change, change.lines)
        if (!staged.ok) {
            return { ok: false, error: `${staged.error} Nothing was committed.` }
        }
        change.checkMessages = staged.warnings.length ? `Warnings from NX-OS:\n${staged.warnings.join('\n')}` : ''
        return { ok: true, checkOk: true }
    }

    /**
     * IOS XR: type the lines in an exclusive configuration session and read
     * what a commit would change. The session stays open for the approval,
     * holding the configuration lock; nothing is committed.
     */
    private async previewIosxrChange (change: AttachedConfigChange): Promise<{ ok: true, checkOk: boolean } | { ok: false, error: string }> {
        const where = change.terminal
        await this.configCommand(change, 'terminal length 0')
        const open = await this.runCliCommands(change, [IOSXR_CONFIGURE_COMMAND])
        if (!open.ok) {
            return {
                ok: false,
                error: open.rejected
                    ? `${where} refused configure exclusive, maybe because another session holds the configuration lock (show configuration sessions lists them). Nothing was changed. ${open.error}`
                    : `${open.error} Nothing was changed.`,
            }
        }
        const prompt = await this.promptOnScreen(change.tab)
        if (cliPromptKind(prompt) !== 'config') {
            return { ok: false, error: `${where} didn't enter configuration mode (it shows "${trimMiddle(prompt, 40)}"), so nothing was typed or changed.` }
        }
        change.held = true
        const staged = await this.runCliCommands(change, [...change.lines, IOSXR_DIFF_COMMAND])
        if (!staged.ok) {
            return { ok: false, error: `${staged.error} Nothing was committed.` }
        }
        this.setConfigDiff(change, iosxrDiff(staged.outputs[staged.outputs.length - 1]))
        change.checkMessages = staged.warnings.length ? `Warnings from IOS XR:\n${staged.warnings.join('\n')}` : ''
        if (!change.diff) {
            await this.releaseHeldSession(change)
        }
        return { ok: true, checkOk: true }
    }

    /**
     * Still in the configuration session where the trial commit is typed and
     * confirmed: NX-OS's two-stage session (checked when it opened; Cisco
     * documents only its top-level prompt, and the lines may end in a
     * sub-mode) or IOS XR's configuration mode.
     */
    private async inTrialSession (change: AttachedConfigChange): Promise<{ inside: boolean, prompt: string }> {
        const prompt = await this.promptOnScreen(change.tab)
        return { prompt, inside: cliPromptKind(prompt) === 'config' }
    }

    /**
     * NX-OS and IOS XR: commit confirmed in the session the preview opened.
     * The terminal stays in that session: NX-OS rolls a trial back as soon as
     * the session leaves it, and the confirming commit is typed there.
     */
    private async commitTrialChange (change: AttachedConfigChange): Promise<ConfigCommitOutcome> {
        const where = change.terminal
        if (!(await this.inTrialSession(change)).inside) {
            change.held = false
            return { kind: 'done', result: this.failConfigChange(change, `${where} left the configuration session while the change waited for approval, so nothing was committed. Propose it again.`) }
        }
        const startedAt = Date.now()
        const commit = await this.configCommand(change, trialCommitCommand(change.minutes))
        if (commit.status !== 'done') {
            // Still held: leaving the session discards the lines (and, on NX-OS, a trial).
            return { kind: 'done', result: this.failConfigChange(change, `${where}: ${configRunProblem(commit.status, commit.output)} at commit confirmed. If it was committed anyway, ${where} rolls it back by itself within ${change.minutes} minute${change.minutes === 1 ? '' : 's'}.`) }
        }
        const problem = trialCommitProblem(commit.output)
        if (problem) {
            change.checkMessages = problem
            return { kind: 'done', result: this.failConfigChange(change, asSentence(`The commit failed on ${where}; nothing was changed. ${problem}`)) }
        }
        change.held = false
        this.setConfigDeadline(change, change.minutes, startedAt)
        if (change.platform !== 'nxos') {
            return { kind: 'pending' }
        }
        const after = await this.readRunningConfig(change)
        if (!after.ok || !change.before) {
            change.note = 'Couldn\'t read the running configuration afterwards, so the diff isn\'t shown.'
            return { kind: 'pending' }
        }
        this.setConfigDiff(change, configDiff(change.before, after.lines))
        if (change.diff) {
            return { kind: 'pending' }
        }
        const confirm = await this.confirmTrialChange(change)
        this.setConfigStatus(change, 'no-change')
        change.note = `${where} already had this configuration.`
        return { kind: 'done', result: { ok: true, message: `No change needed: ${where} already had this configuration, so nothing changed${confirm.ok ? '' : ' (the trial runs out by itself)'}.` } }
    }

    /**
     * NX-OS and IOS XR: commit in the session the trial runs in (Confirming
     * commit for trial session.), then end. On IOS XR, lines typed in that
     * session since would be committed too, so it has to show no changes.
     */
    private async confirmTrialChange (change: AttachedConfigChange): Promise<{ ok: true } | { ok: false, messages: string, gone?: boolean }> {
        const where = change.terminal
        const session = await this.inTrialSession(change)
        let entered = false
        if (!session.inside) {
            if (change.platform === 'nxos') {
                return { ok: false, gone: true, messages: `${where} isn't in the two-stage configuration session any more (it shows "${trimMiddle(session.prompt, 40)}"), and NX-OS rolls a trial commit back as soon as the session leaves it, so the change is gone.` }
            }
            if (cliPromptKind(session.prompt) !== 'exec') {
                return { ok: false, messages: `${where} isn't at the IOS XR prompt (it shows "${trimMiddle(session.prompt, 40)}")` }
            }
            // IOS XR: confirm from a new configuration session.
            const enter = await this.runCliCommands(change, ['configure'])
            if (!enter.ok) {
                return { ok: false, messages: enter.error }
            }
            entered = true
        }
        if (change.platform === 'iosxr') {
            const pending = await this.runCliCommands(change, [IOSXR_DIFF_COMMAND])
            if (!pending.ok || iosxrDiff(pending.outputs[0])) {
                if (entered) {
                    await this.configCommand(change, 'abort')
                }
                return { ok: false, messages: pending.ok ? `${where} has uncommitted lines in its configuration session that commit would apply too; abort them there (or commit them yourself), then keep the change` : pending.error }
            }
        }
        const commit = await this.configCommand(change, 'commit')
        const problem = commit.status !== 'done' ? configRunProblem(commit.status, commit.output) : trialCommitProblem(commit.output)
        if (problem || !trialConfirmed(commit.output) && !/\bcommit(ted)?\b/i.test(commit.output)) {
            if (entered) {
                await this.configCommand(change, 'abort')
            }
            return { ok: false, messages: problem || `commit didn't say it confirmed the trial (${trimMiddle(commit.output.trim() || 'no output', 120)})` }
        }
        await this.configCommand(change, 'end')
        return { ok: true }
    }

    /** IOS: the running configuration as lines, and its `Last configuration change` line. */
    private async readRunningConfig (change: AttachedConfigChange): Promise<{ ok: true, lines: string[], lastChange: string } | { ok: false, error: string }> {
        const run = await this.configCommand(change, RUNNING_CONFIG_COMMAND, RUNNING_CONFIG_MAX_CHARS)
        if (run.status !== 'done') {
            return { ok: false, error: `${change.terminal}: ${configRunProblem(run.status, run.output)} (show running-config).` }
        }
        if (run.output.length >= RUNNING_CONFIG_MAX_CHARS - 1000) {
            return { ok: false, error: `The running configuration on ${change.terminal} is too large to compare (over ${RUNNING_CONFIG_MAX_CHARS / 1_000_000} MB).` }
        }
        const lines = runningConfigLines(run.output)
        if (!lines.length) {
            return { ok: false, error: `${change.terminal} didn't show its running configuration.` }
        }
        return { ok: true, lines, lastChange: iosLastChange(run.output) }
    }

    /**
     * IOS: configure terminal revert timer, the lines, end. A rejected line
     * reverts at once; afterwards the diff of the running configuration.
     */
    private async commitIosChange (change: AttachedConfigChange): Promise<ConfigCommitOutcome> {
        const where = change.terminal
        const fail = (error: string): ConfigCommitOutcome => ({ kind: 'done', result: this.failConfigChange(change, error) })
        const head = await this.configCommand(change, IOS_LAST_CHANGE_COMMAND)
        if (head.status !== 'done') {
            return fail(`${where}: ${configRunProblem(head.status, head.output)}; nothing was changed.`)
        }
        const last = iosLastChange(head.output)
        if (last !== change.commitBefore) {
            return fail(`Someone changed the configuration on ${where} after the preview (${last.replace(/^!\s*/, '') || 'unknown change'}), so nothing was changed. Propose the change again.`)
        }
        const startedAt = Date.now()
        const start = await this.runCliCommands(change, [iosRevertCommand(change.minutes)], () => ['end'])
        if (!start.ok) {
            return fail(`IOS didn't start the revert timer, so nothing was changed. ${start.error}`)
        }
        this.setConfigDeadline(change, change.minutes, startedAt)
        const applied = await this.runCliCommands(change, change.lines, () => ['end'])
        if (!applied.ok) {
            const revert = applied.rejected ? await this.runCliCommands(change, ['configure revert now']) : undefined
            if (revert?.ok) {
                return fail(`${applied.error} The change was undone at once (configure revert now), so the configuration is as it was.`)
            }
            // The timer still runs: the switch reverts by itself at the deadline.
            this.setConfigStatus(change, 'pending-confirm')
            change.note = `${applied.error} It wasn't undone yet; roll it back now, or the switch reverts it by itself.`
            this.startConfigCountdown(change)
            return { kind: 'done', result: { ok: false, message: `${applied.error} Undoing it didn't work, so the switch reverts it by itself when the timer runs out; call rollback_config_change to try again now.` } }
        }
        await this.configCommand(change, 'end')
        const timer = await this.configCommand(change, IOS_TIMER_STATUS_COMMAND)
        if (timer.status === 'done' && !iosTimerPending(timer.output)) {
            this.setConfigStatus(change, 'unprotected')
            change.note = 'Applied, but IOS reports no revert timer, so it won\'t undo the change by itself. It is in the running configuration only (not saved).'
            this.addActivity('info', `Configuration applied on ${where} without a revert timer`, change.lines.join('\n'))
            return { kind: 'done', result: { ok: false, message: `Applied on ${where}, but IOS reports no revert timer pending, so it won't undo the change by itself. It is in the running configuration and not saved. Check it with read-only commands and tell the user; to undo it they can restore the archived configuration (configure replace with the newest file in show archive).` } }
        }
        const after = await this.readRunningConfig(change)
        if (after.ok && change.before) {
            this.setConfigDiff(change, configDiff(change.before, after.lines))
            if (!change.diff) {
                const confirm = await this.runCliCommands(change, ['configure confirm'])
                this.setConfigStatus(change, 'no-change')
                change.note = `${where} already had this configuration.`
                return { kind: 'done', result: { ok: true, message: `No change needed: ${where} already had this configuration, so nothing changed${confirm.ok ? '' : ' (the revert timer runs out by itself)'}.` } }
            }
        } else {
            change.note = 'Couldn\'t read the running configuration afterwards, so the diff isn\'t shown.'
        }
        return { kind: 'pending' }
    }

    private failConfigChange (change: ConfigChange, error: string): AgentToolExecutionResult {
        this.setConfigStatus(change, 'failed')
        change.note = error
        this.addActivity('info', `Configuration change on ${change.terminal} not committed`, error)
        return { ok: false, message: error, ...change.diff ? { data: { diff: change.diff } } : {} }
    }

    /**
     * Junos: load the lines once in an exclusive session, read the diff and
     * commit check. With a diff that passes, the session stays open for the
     * approval; nothing is committed.
     */
    private async previewConfigChange (change: AttachedConfigChange): Promise<{ ok: true, checkOk: boolean } | { ok: false, error: string }> {
        if (change.mode === 'shell') {
            change.path = stagePath(change.id)
            for (const command of stageCommands(change.path, change.lines)) {
                const staged = await this.captureCommandOutput(change.tab, command, { wait: CONFIG_STEP_WAIT, cancelled: () => this.tabClosed })
                if (staged.status !== 'done' || /no such file|permission denied|cannot create|read-only file system|not found/i.test(staged.output)) {
                    return { ok: false, error: `Couldn't write the change to ${change.path} on ${change.terminal}: ${trimMiddle(staged.output || staged.status, 200)}` }
                }
            }
            // A `cli -c` session ends with its command: start the CLI, so the
            // session can stay open while the user reviews the diff.
            const cli = await this.captureCommandOutput(change.tab, 'cli', { wait: CONFIG_STEP_WAIT, cancelled: () => this.tabClosed })
            if (cli.status !== 'done' || await this.junosPromptAt(change) !== 'cli') {
                return { ok: false, error: `Couldn't start the Junos CLI (cli) on ${change.terminal}: ${trimMiddle(cli.output || cli.status, 200)}` }
            }
        }
        const open = await this.runConfigStep(change, 'open')
        if (!open.ok) {
            return open
        }
        change.held = true
        this.setConfigDiff(change, extractCompare(open.outputs[open.commands.indexOf(CONFIG_COMPARE_COMMAND)] ?? ''))
        const result = commitCheckResult(open.outputs[open.commands.indexOf('commit check')] ?? '')
        change.checkMessages = change.diff ? result.messages : ''
        if (!change.diff || !result.ok) {
            await this.releaseHeldSession(change)
        }
        return { ok: true, checkOk: result.ok }
    }

    private setConfigDiff (change: ConfigChange, diff: string): void {
        change.diff = diff
        change.diffLines = diff ? diff.split('\n').map(text => ({ text, kind: text.startsWith('+') ? 'add' : text.startsWith('-') ? 'del' : /^\S/.test(text) ? 'hdr' : '' })) : []
        const stats = diffStats(diff)
        change.stats = diff ? `+${stats.added} −${stats.removed}` : ''
    }

    /**
     * One Junos step. confirm and rollback at a shell prompt are one `cli -c`;
     * everything else is typed at the Junos CLI a command at a time, stopping
     * (and leaving configuration mode without committing) at the first error.
     */
    private async runConfigStep (change: AttachedConfigChange, step: ConfigStep): Promise<{ ok: true, output: string, outputs: string[], commands: string[] } | { ok: false, error: string }> {
        const comment = commitComment(change.summary, step === 'confirm' ? 'confirmed' : step === 'rollback' ? 'rolled back' : '')
        const commands = configStepCommands(step, change.mode === 'shell' ? { path: change.path, minutes: change.minutes, comment } : { lines: change.lines, minutes: change.minutes, comment })
        const wait = { wait: CONFIG_STEP_WAIT, cancelled: () => this.tabClosed }
        if (change.mode === 'shell' && (step === 'confirm' || step === 'rollback')) {
            const run = await this.captureCommandOutput(change.tab, cliCommand(commands), wait)
            if (run.status !== 'done') {
                return { ok: false, error: `${change.terminal}: ${configRunProblem(run.status, run.output)} (${step}).` }
            }
            const refused = sessionError(run.output)
            if (refused) {
                return { ok: false, error: `${change.terminal} refused a configuration session: ${refused}` }
            }
            return { ok: true, output: run.output, outputs: [run.output], commands: [cliCommand(commands)] }
        }
        const outputs: string[] = []
        for (const [index, command] of commands.entries()) {
            const run = await this.captureCommandOutput(change.tab, command, wait)
            outputs.push(run.output)
            if (run.status !== 'done') {
                return { ok: false, error: `${change.terminal}: ${configRunProblem(run.status, run.output)} at "${command}"; it may still be in configuration mode.` }
            }
            if (index === 0 && command === 'configure exclusive') {
                const refused = sessionError(run.output)
                if (refused) {
                    return { ok: false, error: `${change.terminal} refused a configuration session: ${refused}` }
                }
            }
            const isLoad = index > 0 && (command.startsWith('load set ') || change.lines.includes(command))
            const errors = isLoad ? loadErrors(command.startsWith('load set ') ? loadSection(run.output) : run.output) : []
            if (errors.length) {
                await this.leaveConfigMode(change)
                return { ok: false, error: `${change.terminal} rejected ${command.startsWith('load set ') ? 'the lines' : `"${command}"`}: ${errors.slice(0, 3).join('; ')}` }
            }
            // A failed commit leaves the edits in the session: throw them
            // away before leaving, so exit doesn't stop to ask.
            if (/^commit (confirmed|comment)/.test(command) && /^error:/m.test(run.output)) {
                await this.leaveConfigMode(change)
                break
            }
        }
        return { ok: true, output: outputs.join('\n'), outputs, commands }
    }

    /** Throw the session's edits away and return to operational mode, when the terminal is in configuration mode. */
    private async leaveConfigMode (change: AttachedConfigChange): Promise<void> {
        if (await this.junosPromptAt(change) !== 'config') {
            return
        }
        for (const command of configStepCommands('discard', {})) {
            await this.captureCommandOutput(change.tab, command, { wait: CONFIG_STEP_WAIT, cancelled: () => this.tabClosed })
        }
    }

    /**
     * Junos: back to where the change started, nothing left loaded: out of
     * configuration mode, and out of the CLI the app started at a shell prompt.
     * Goes by the prompt on screen, so `exit` never logs the user out. When AI
     * Chat is closing, the keys are sent without waiting for the device.
     */
    private async leaveJunosSession (change: AttachedConfigChange): Promise<void> {
        if (!change.tab.session?.open) {
            return
        }
        if (this.tabClosed) {
            const at = await this.junosPromptAt(change)
            const keys = [...at === 'config' ? configStepCommands('discard', {}) : [], ...change.mode === 'shell' && (at === 'config' || at === 'cli') ? ['exit'] : []]
            this.sendKeysToTab(change.tab, keys)
            return
        }
        await this.leaveConfigMode(change)
        if (change.mode === 'shell' && await this.junosPromptAt(change) === 'cli') {
            await this.captureCommandOutput(change.tab, 'exit', { wait: CONFIG_STEP_WAIT, cancelled: () => this.tabClosed })
        }
    }

    /** Where a Junos terminal is now, from its prompt. */
    private async junosPromptAt (change: AttachedConfigChange): Promise<'shell' | 'cli' | 'config' | 'unknown'> {
        const line = await this.promptOnScreen(change.tab)
        return junosPromptKind(line, isShellPrompt(line))
    }

    /** The prompt line on `tab`'s screen; when none is drawn (a tab never shown), press Enter and read it. */
    private async promptOnScreen (tab: BaseTerminalTabComponent<any>): Promise<string> {
        const buffer = (tab as any).frontend?.xterm?.buffer?.active
        const line = buffer?.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true)
        if (typeof line === 'string' && line.trim()) {
            return line.trim()
        }
        return this.tabClosed ? '' : (await this.probePromptLine(tab)).trim()
    }

    /** Type lines into `tab` without waiting for the device (AI Chat is closing). */
    private sendKeysToTab (tab: BaseTerminalTabComponent<any>, keys: string[]): void {
        if (!keys.length) {
            return
        }
        try {
            tab.sendInput(keys.map(key => `${key}\r`).join(''))
        } catch {
            // The terminal is gone too; the device drops the session with it.
        }
    }

    /**
     * Close the session a preview left open for the approval, throwing the
     * lines away (Junos rollback 0 and exit; EOS, NX-OS and IOS XR abort).
     */
    private async releaseHeldSession (change: AttachedConfigChange): Promise<void> {
        if (!change.held) {
            return
        }
        change.held = false
        if (!change.tab.session?.open) {
            return
        }
        if (change.platform === 'junos') {
            await this.leaveJunosSession(change)
        } else if (this.tabClosed) {
            this.sendKeysToTab(change.tab, ['abort'])
        } else {
            // EOS throws the session away; NX-OS and IOS XR discard the lines and leave configuration mode.
            await this.configCommand(change, 'abort')
        }
    }

    /** Press Enter in `tab` and read the prompt that comes back ('' when none does). */
    private async probePromptLine (tab: BaseTerminalTabComponent<any>): Promise<string> {
        if (this.terminalBusyWith(tab) !== undefined) {
            return ''
        }
        const cleaner = new TerminalTextCleaner()
        let text = ''
        const subscription = tab.output$.subscribe(data => {
            text = appendCapped(text, cleaner.push(data), 4000)
        })
        try {
            tab.sendInput('\r')
            for (let waited = 0; waited < 3000; waited += 150) {
                await this.delay(150)
                if (isPromptLine(currentPromptLine(text))) {
                    break
                }
            }
        } finally {
            subscription.unsubscribe()
        }
        return currentPromptLine(text)
    }

    private async removeStagedConfig (change: AttachedConfigChange): Promise<void> {
        const staged = change.path
        if (!staged || change.mode !== 'shell' || this.tabClosed || !change.tab.session?.open) {
            return
        }
        change.path = undefined
        await this.captureCommandOutput(change.tab, `rm -f ${staged}`, { wait: CONFIG_STEP_WAIT, cancelled: () => this.tabClosed })
    }

    /**
     * Wait for Approve or Cancel on the change's card; Stop counts as Cancel.
     * With "Commit changes without asking" on, approved at once.
     */
    private awaitConfigApproval (change: ConfigChange): Promise<boolean> {
        if (this.agentForm.autoApproveConfigChanges) {
            const approved = !this.isAgentRunCancelled()
            if (approved) {
                change.autoApproved = true
                change.note = 'Committed without asking ("Commit changes without asking" is on in AI Chat settings).'
            }
            return Promise.resolve(approved)
        }
        return new Promise<boolean>(resolve => {
            const poll: { timer?: ReturnType<typeof setInterval> } = {}
            const finish = (approved: boolean): void => {
                clearInterval(poll.timer)
                change.approve = undefined
                if (change.group) {
                    change.groupAnswer = approved ? 'approved' : 'cancelled'
                }
                resolve(approved)
            }
            change.approve = finish
            poll.timer = setInterval(() => {
                if (this.isAgentRunCancelled()) {
                    finish(false)
                }
            }, 250)
        })
    }

    /** The card's Approve / Cancel. After Stop, Approve counts as Cancel. */
    answerConfigChange (change: ConfigChange, approved: boolean): void {
        change.approve?.(approved && !this.isAgentRunCancelled())
    }

    /** The group whose cards are all checked and shown, with some still to answer: the bar offers Approve all. */
    get approvableConfigGroup (): { group: string, total: number, waiting: number } | undefined {
        for (const group of this.readyConfigGroups) {
            const cards = this.configChanges.filter(change => change.group === group)
            const waiting = cards.filter(change => change.status === 'awaiting-approval' && !change.groupAnswer && change.approve).length
            if (cards.length > 1 && waiting) {
                return { group, total: cards.length, waiting }
            }
        }
        return undefined
    }

    /** Approve all: every card of the group still waiting for an answer. */
    approveAllConfigChanges (group: string): void {
        for (const change of this.configChanges) {
            if (change.group === group && change.status === 'awaiting-approval' && !change.groupAnswer) {
                this.answerConfigChange(change, true)
            }
        }
    }

    /** The other devices of a change's group that may still commit with it, by title. */
    private groupPeers (change: ConfigChange): string[] {
        return change.group
            ? this.configChanges.filter(item => item.group === change.group && item !== change && item.groupAnswer !== 'cancelled' && !this.configChangeFinished(item)).map(item => item.terminal)
            : []
    }

    /** A group card answered while others still wait: what happens next. */
    configGroupWaitHint (change: ConfigChange): string {
        const waiting = this.configChanges.filter(item => item.group === change.group && item.status === 'awaiting-approval' && !item.groupAnswer).map(item => item.terminal)
        const others = waiting.length ? `once ${joinTitles(waiting)} ${waiting.length === 1 ? 'is' : 'are'} answered` : 'now'
        return change.groupAnswer === 'approved'
            ? `Approved: commits together with the others ${others}.`
            : `Cancelled: nothing is committed here. The other approved changes commit ${others}.`
    }

    private startConfigCountdown (change: ConfigChange): void {
        const tick = (): void => {
            const left = Math.max(0, (change.deadline ?? 0) - Date.now())
            change.remaining = `${Math.floor(left / 60_000)}:${String(Math.floor(left % 60_000 / 1000)).padStart(2, '0')}`
            if (left > 0) {
                return
            }
            this.stopConfigCountdown(change)
            if (change.status === 'pending-confirm') {
                this.setConfigStatus(change, 'expired', 'device')
                change.note = `Not confirmed within ${change.minutes} minute${change.minutes === 1 ? '' : 's'}, so ${change.terminal} rolled it back by itself.${trialCommitPlatform(change.platform) ? ' Its terminal may still be in configuration mode: end leaves it.' : ''}`
                this.addActivity('info', `Configuration change on ${change.terminal} rolled back by the device`, change.note)
            }
        }
        tick()
        change.timer = setInterval(tick, 1000)
    }

    private stopConfigCountdown (change: ConfigChange): void {
        if (change.timer) {
            clearInterval(change.timer)
            change.timer = undefined
        }
    }

    /**
     * A committed, unconfirmed change for confirm/rollback; else, for the
     * newest change on that terminal, what the step finds (kept already,
     * rolled back, never committed), or why there's nothing. A step that
     * is still running on it (the user clicked Keep change while the agent
     * was checking) is waited for first.
     */
    private async pendingConfigChange (args: Record<string, any>, action: 'keep' | 'rollback'): Promise<{ change?: ConfigChange, settled?: AgentToolExecutionResult, error?: string }> {
        const { target, error } = this.configTarget(args)
        const named = typeof args.target === 'string' && Boolean(args.target.trim())
        const pick = (): ConfigChange | undefined => {
            const pending = this.configChanges.filter(change => change.status === 'pending-confirm')
            const onTarget = target ? pending.find(item => this.configChangeOnTab(item, target.tab)) : undefined
            // One pending change and no target named: that one.
            return onTarget ?? (!named && pending.length === 1 ? pending[0] : undefined)
        }
        const newest = (): ConfigChange | undefined => {
            const candidates = target
                ? this.configChanges.filter(item => this.configChangeOnTab(item, target.tab))
                : named ? [] : this.configChanges
            return [...candidates].sort((a, b) => b.createdAt - a.createdAt)[0]
        }
        const change = pick()
        if (change) {
            return { change }
        }
        const latest = newest()
        if (latest && (latest.status === 'confirming' || latest.status === 'rolling-back')) {
            await this.configStepFinished(latest)
            // The step failed and the change waits again: it's this one.
            const again = pick()
            if (again) {
                return { change: again }
            }
        }
        const settled = latest && settledConfigChangeAnswer(latest, action)
        if (settled) {
            return { settled: { ok: settled.ok, message: settled.message } }
        }
        return { error: error ?? `No committed, unconfirmed change on ${target?.title ?? 'that terminal'}.` }
    }

    /** Wait while a Keep or Roll back step runs on `change` (at most two minutes). */
    private async configStepFinished (change: ConfigChange): Promise<void> {
        const until = Date.now() + CONFIG_STEP_WAIT_MS
        while ((change.status === 'confirming' || change.status === 'rolling-back') && Date.now() < until) {
            await new Promise(resolve => setTimeout(resolve, 250))
        }
    }

    private async agentToolConfirmConfig (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const { change, settled, error } = await this.pendingConfigChange(args, 'keep')
        if (settled) {
            return settled
        }
        if (!change) {
            return { ok: false, message: error ?? 'No change to confirm.' }
        }
        // A planned change kept before anything checked it: qwen2.5-coder:3b
        // confirmed all three, then ran the health check. The user can still
        // keep it from the card.
        const committedAt = change.deadline ? change.deadline - change.minutes * 60000 : change.createdAt
        if (this.planApplied.has(change.terminal) && (this.healthCheckedAt.get(change.terminal) ?? 0) < committedAt) {
            const applied = [...this.planApplied]
            const at = change.deadline ? ` It rolls back by itself at ${new Date(change.deadline).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} unless confirmed.` : ''
            return { ok: false, message: `Not kept: nothing has checked ${change.terminal} since the change was committed. Run check_network_health with checks ["bgp", "links"] and targets ${JSON.stringify(applied)} first, then confirm.${at}` }
        }
        return this.keepConfigChangeFor(change, 'agent')
    }

    private async agentToolRollbackConfig (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const { change, settled, error } = await this.pendingConfigChange(args, 'rollback')
        if (settled) {
            return settled
        }
        if (!change) {
            return { ok: false, message: error ?? 'No change to roll back.' }
        }
        const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 200) : ''
        const result = await this.undoConfigChange(change, reason, 'agent')
        return { ok: result.ok, message: result.message }
    }

    /** The card's Keep change. */
    async keepConfigChange (change: ConfigChange): Promise<void> {
        const result = await this.keepConfigChangeFor(change, 'user')
        if (!result.ok) {
            this.notifications.error(result.message)
        }
    }

    /** The card's Roll back now. */
    async rollbackConfigChangeNow (change: ConfigChange): Promise<void> {
        const result = await this.undoConfigChange(change, 'you clicked Roll back now', 'user')
        if (!result.ok) {
            this.notifications.error(result.message)
        }
    }

    private async keepConfigChangeFor (change: ConfigChange, by: 'agent' | 'user'): Promise<AgentToolExecutionResult> {
        if (change.status !== 'pending-confirm') {
            return { ok: false, message: `The change on ${change.terminal} isn't waiting for confirmation (${CONFIG_STATUS_LABELS[change.status].toLowerCase()}).` }
        }
        if (Date.now() >= (change.deadline ?? 0)) {
            return { ok: false, message: `Too late: the ${change.minutes} minute${change.minutes === 1 ? ' is' : 's are'} up, so ${change.terminal} rolled the change back by itself.` }
        }
        const attached = await this.attachConfigTab(change, 'click Keep change')
        if ('error' in attached) {
            return { ok: false, message: `${attached.error} It rolls back by itself at ${configClock(change.deadline ?? Date.now())} unless kept.` }
        }
        this.setConfigStatus(change, 'confirming')
        const result = await this.runConfirmStep(attached.change)
        if (!result.ok && result.gone) {
            this.stopConfigCountdown(change)
            this.setConfigStatus(change, 'expired', 'device')
            change.note = result.messages
            return { ok: false, message: `Not kept: ${result.messages}` }
        }
        if (!result.ok) {
            this.setConfigStatus(change, 'pending-confirm')
            change.note = `Confirming failed: ${result.messages}`
            return { ok: false, message: `Confirming failed on ${change.terminal}: ${result.messages}. It still rolls back by itself at the deadline unless confirmed.` }
        }
        this.stopConfigCountdown(change)
        this.setConfigStatus(change, 'confirmed', by)
        const save = change.platform === 'nxos' ? NXOS_SAVE_COMMAND : 'write memory'
        // Junos and IOS XR keep what they commit.
        const saved = change.platform === 'junos' || change.platform === 'iosxr'
            ? ''
            : result.saveProblem ? ` Saving it with ${save} failed (${result.saveProblem}), so it's in the running configuration only.` : ` Saved with ${save}.`
        change.note = `${by === 'agent' ? 'Confirmed by the agent after its checks.' : 'You confirmed it.'}${saved}`
        this.addActivity('command', `Configuration change on ${change.terminal} kept`, change.summary)
        return { ok: true, message: `Confirmed: the change on ${change.terminal} is kept.${saved}` }
    }

    /**
     * Keep a pending change: Junos commit; an EOS session commit or IOS
     * configure confirm, then write memory; NX-OS and IOS XR commit (NX-OS
     * then copy running-config startup-config).
     */
    private async runConfirmStep (change: AttachedConfigChange): Promise<{ ok: true, saveProblem?: string } | { ok: false, messages: string, gone?: boolean }> {
        if (change.platform === 'junos') {
            const run = await this.runConfigStep(change, 'confirm')
            const result = run.ok ? commitResult(run.output) : { ok: false as const, messages: run.error }
            return result.ok ? { ok: true } : result
        }
        if (trialCommitPlatform(change.platform)) {
            const confirmed = await this.confirmTrialChange(change)
            if (!confirmed.ok || change.platform === 'iosxr') {
                return confirmed
            }
            const copy = await this.configCommand(change, NXOS_SAVE_COMMAND)
            return savedToStartup(copy.output) ? { ok: true } : { ok: true, saveProblem: trimMiddle(cliErrors(copy.output)[0] || copy.output || copy.status, 160) }
        }
        const run = await this.runCliCommands(change, [change.platform === 'eos' ? `configure session ${change.session} commit` : 'configure confirm'])
        if (!run.ok) {
            return { ok: false, messages: run.error }
        }
        const save = await this.configCommand(change, 'write memory')
        return savedToStartup(save.output) ? { ok: true } : { ok: true, saveProblem: trimMiddle(cliErrors(save.output)[0] || save.output || save.status, 160) }
    }

    /**
     * Undo a pending change: Junos rollback 1 and commit; EOS session abort;
     * IOS configure revert now; NX-OS abort, which leaves the two-stage
     * session and so rolls the trial back.
     */
    private async runRollbackStep (change: AttachedConfigChange): Promise<{ ok: true } | { ok: false, messages: string }> {
        if (change.platform === 'junos') {
            const run = await this.runConfigStep(change, 'rollback')
            const result = run.ok ? commitResult(run.output) : { ok: false as const, messages: run.error }
            return result.ok ? { ok: true } : result
        }
        if (change.platform === 'nxos') {
            if ((await this.inTrialSession(change)).inside) {
                await this.configCommand(change, 'abort')
            }
            if (!change.before) {
                return { ok: true }
            }
            const now = await this.readRunningConfig(change)
            if (!now.ok) {
                return { ok: false, messages: `${now.error} So the app can't tell whether NX-OS rolled it back; check with show configuration commit list` }
            }
            return configDiff(change.before, now.lines)
                ? { ok: false, messages: 'the running configuration still differs from before the change; check with show configuration commit list' }
                : { ok: true }
        }
        const run = await this.runCliCommands(change, [change.platform === 'eos' ? `configure session ${change.session} abort` : 'configure revert now'])
        return run.ok ? { ok: true } : { ok: false, messages: run.error }
    }

    private async undoConfigChange (change: ConfigChange, reason: string, by: 'agent' | 'user'): Promise<{ ok: boolean, message: string }> {
        if (change.status !== 'pending-confirm') {
            return { ok: false, message: `The change on ${change.terminal} isn't waiting for confirmation (${CONFIG_STATUS_LABELS[change.status].toLowerCase()}).` }
        }
        if (change.platform === 'iosxr') {
            // IOS XR documents no way to end a trial commit early.
            const at = configClock(change.deadline ?? Date.now())
            change.note = `Not kept${reason ? ` (${reason})` : ''}: IOS XR rolls it back by itself at ${at}.`
            return { ok: true, message: `IOS XR can't end a trial commit early, so ${change.terminal} rolls the change back by itself at ${at}. Nothing else to do: don't confirm it, and tell the user it is undone at ${at}.` }
        }
        const attached = await this.attachConfigTab(change, 'click Roll back now')
        if ('error' in attached) {
            return { ok: false, message: `${attached.error} If nothing confirms it, it rolls back by itself at ${configClock(change.deadline ?? Date.now())}.` }
        }
        this.setConfigStatus(change, 'rolling-back')
        const result = await this.runRollbackStep(attached.change)
        if (!result.ok) {
            this.setConfigStatus(change, 'pending-confirm')
            change.note = `Rolling back failed: ${result.messages}`
            return { ok: false, message: `Rolling back failed on ${change.terminal}: ${result.messages}. The device still rolls it back by itself at the deadline.` }
        }
        this.stopConfigCountdown(change)
        this.setConfigStatus(change, 'rolled-back', by)
        change.note = reason ? `Rolled back: ${reason}.` : 'Rolled back.'
        this.addActivity('command', `Configuration change on ${change.terminal} rolled back`, reason)
        return { ok: true, message: `Rolled back on ${change.terminal}: the configuration is as it was before the change.` }
    }

    /** Cards for the configuration changes, newest last. */
    get visibleConfigChanges (): ConfigChange[] {
        return this.configChanges
    }

    /** A card shows only its first line: as the user set it, else once it's finished. */
    configCardCollapsed (change: ConfigChange): boolean {
        return change.collapsed ?? this.configChangeFinished(change)
    }

    toggleConfigCard (change: ConfigChange): void {
        change.collapsed = !this.configCardCollapsed(change)
        this.scheduleConfigChangesSave()
    }

    get finishedConfigChangeCount (): number {
        return this.configChanges.filter(change => this.configChangeFinished(change)).length
    }

    clearFinishedConfigChanges (): void {
        this.configChanges = this.configChanges.filter(change => !this.configChangeFinished(change))
        this.scheduleConfigChangesSave()
    }

    /** The panel bar's count by status: "1 waiting for your approval · 2 not committed". */
    get configPanelTally (): string {
        const counts = new Map<string, number>()
        for (const change of this.configChanges) {
            const label = CONFIG_STATUS_LABELS[change.status].toLowerCase()
            counts.set(label, (counts.get(label) ?? 0) + 1)
        }
        return [...counts].map(([label, count]) => `${count} ${label}`).join(' · ')
    }

    /** The lines as the card lists them (IOS and EOS: indented under their section). */
    configLinesShown (change: ConfigChange): string[] {
        return change.platform === 'junos' ? change.lines : indentCliLines(change.lines)
    }

    configStatusLabel (change: ConfigChange): string {
        if (change.status === 'awaiting-approval' && change.groupAnswer) {
            return change.groupAnswer === 'approved' ? 'Approved, waiting for the others' : 'Cancelled'
        }
        return CONFIG_STATUS_LABELS[change.status]
    }

    /** The line next to Approve: how the change was checked, and that it undoes itself. */
    configApprovalHint (change: ConfigChange): string {
        const peers = this.groupPeers(change)
        const together = peers.length ? `Commits together with ${joinTitles(peers)} once every card is answered (Approve all above answers them all). ` : ''
        return together + this.configCheckHint(change)
    }

    private configCheckHint (change: ConfigChange): string {
        const undo = `Once committed, it rolls back by itself unless confirmed within ${change.minutes} min.`
        switch (change.platform) {
            case 'eos':
                return `EOS accepted every line in a configuration session, open until you approve or cancel; nothing is committed yet. ${undo}`
            case 'ios':
                return `IOS has no preview: it applies these lines in order, and undoes the change at once if it rejects one. If it isn't confirmed within ${change.minutes} min, the device rolls it back by itself.`
            case 'nxos':
                return `NX-OS accepted every line in a two-stage configuration session, open until you approve or cancel; nothing is committed yet. ${undo} Until then the terminal stays in that session; leaving it rolls the change back.`
            case 'iosxr':
                return `IOS XR accepted every line in an exclusive configuration session, open until you approve or cancel; nothing is committed yet. ${undo}`
            default:
                return `commit check passed. Loaded but not committed; the configuration stays locked until you approve or cancel. ${undo}`
        }
    }

    /** The line next to Keep change while a committed change waits. */
    configPendingHint (change: ConfigChange): string {
        const left = `Rolls back by itself in ${change.remaining ?? '…'} unless confirmed.`
        switch (change.platform) {
            case 'nxos':
                return `${left} Leave ${change.terminal} in its configuration session until then: leaving it rolls the change back at once.`
            case 'iosxr':
                return `${left} IOS XR can't end the trial early. Leave ${change.terminal} in configuration mode until then.`
            default:
                return left
        }
    }

    configChangeFinished (change: ConfigChange): boolean {
        return !CONFIG_OPEN_STATUSES.includes(change.status)
    }

    dismissConfigChange (change: ConfigChange): void {
        this.configChanges = this.configChanges.filter(item => item !== change)
        this.scheduleConfigChangesSave()
    }

    /** The device a terminal is connected to, as deviceConversationKey names it. */
    private deviceKeyOf (tab: BaseTerminalTabComponent<any>): string {
        const profile = tab.profile as PartialProfile<Profile> | undefined
        return deviceConversationKey({ host: profile?.options?.host, profileId: profile?.id, title: tab.title }).key
    }

    /**
     * Whether `change` is on `tab`: its own terminal while that is open, else
     * a terminal to the same device (a card restored after AI Chat restarted,
     * or the device connected again in a new tab).
     */
    private configChangeOnTab (change: ConfigChange, tab: BaseTerminalTabComponent<any>): boolean {
        if (change.tab && this.getAllTabs().includes(change.tab)) {
            return change.tab === tab
        }
        return change.deviceKey === GENERAL_DEVICE_KEY ? (tab.title || 'Terminal') === change.terminal : this.deviceKeyOf(tab) === change.deviceKey
    }

    /**
     * A terminal for the confirm or rollback step: the change's own, else an
     * open one to the same device, where the prompt decides again how the
     * step is typed. Otherwise what the user has to do first, then `action`.
     */
    private async attachConfigTab (change: ConfigChange, action: string): Promise<{ change: AttachedConfigChange } | { error: string }> {
        const terminals = this.getAllTabs()
            .filter((tab): tab is BaseTerminalTabComponent<any> => tab instanceof BaseTerminalTabComponent && this.configChangeOnTab(change, tab))
        const tab = terminals.find(item => item.session?.open) ?? terminals[0]
        if (!tab) {
            return { error: `No terminal to ${change.terminal} is open. Connect to it, then ${action} again.` }
        }
        if (!tab.session?.open) {
            return { error: `${change.terminal} is disconnected. Reconnect it, then ${action} again.` }
        }
        if (tab !== change.tab && trialCommitPlatform(change.platform)) {
            // The trial runs in a configuration session; the confirm step looks for it there.
            if (!await this.ensureTerminalOutput(tab)) {
                return { error: heldOutputMessage(change.terminal) }
            }
            change.tab = tab
            change.mode = 'cli'
        } else if (tab !== change.tab) {
            if (!await this.ensureTerminalOutput(tab)) {
                return { error: heldOutputMessage(change.terminal) }
            }
            const promptLine = this.terminalPromptLine(tab).trim() || await this.probePromptLine(tab)
            const at = this.configModeAt(change.terminal, promptLine, change.platform)
            if ('error' in at) {
                return at
            }
            change.tab = tab
            change.mode = at.mode
        }
        return { change: change as AttachedConfigChange }
    }

    /** This window, as the saved cards name it. */
    private get configChangeOwner (): ConfigChangeOwner {
        return { pid: process.pid, app: process.ppid }
    }

    /**
     * The cards saved before AI Chat last closed, as they stand now: a change
     * still within its time counts down again, with Keep change and Roll back
     * now (see restoredConfigChange). Cards another open window shows stay there.
     */
    private restoreConfigChanges (): void {
        const store = this.getConversationStore()
        if (!store) {
            return
        }
        let saved: unknown[]
        try {
            saved = store.readConfigChanges()
        } catch (err) {
            console.error('[chat-tab] reading configuration changes failed', err)
            return
        }
        const now = Date.now()
        const restored: ConfigChange[] = claimConfigChanges(saved, this.configChangeOwner, processRunning)
            .filter(item => !this.configChanges.some(change => change.id === item.id))
            .map(item => restoredConfigChange(item, now))
        if (!restored.length) {
            return
        }
        this.configChanges = [...restored, ...this.configChanges]
        for (const change of restored) {
            if (change.status === 'pending-confirm') {
                this.startConfigCountdown(change)
                this.configPanelFolded = false
            }
        }
        this.saveConfigChanges()
    }

    private saveConfigChanges (): void {
        const store = this.getConversationStore()
        if (!store) {
            return
        }
        const ours = this.configChanges.map(storedConfigChangeOf)
        for (const change of this.configChanges) {
            this.knownConfigChangeIds.add(change.id)
        }
        try {
            store.updateConfigChanges(saved => mergeConfigChanges(saved, ours, {
                known: this.knownConfigChangeIds,
                me: this.configChangeOwner,
                isOpen: status => CONFIG_OPEN_STATUSES.includes(status),
            }))
        } catch (err) {
            console.error('[chat-tab] saving configuration changes failed', err)
        }
    }

    /** Save the cards once the current step is done changing them (a status, then its note). */
    private scheduleConfigChangesSave (): void {
        if (this.configChangesSaveQueued) {
            return
        }
        this.configChangesSaveQueued = true
        void Promise.resolve().then(() => {
            this.configChangesSaveQueued = false
            this.saveConfigChanges()
        })
    }

    private setConfigStatus (change: ConfigChange, status: ConfigChangeStatus, by?: ConfigChangeSettledBy): void {
        change.status = status
        if (status === 'confirmed') {
            this.noteKeptRemoval(change)
        }
        if (by) {
            change.settledAt = Date.now()
            change.settledBy = by
        }
        this.scheduleConfigChangesSave()
    }

    /**
     * After an agent run: a change it committed but didn't confirm gets a
     * line under the answer, whatever the model wrote about it.
     */
    private withPendingConfigNote (answer: string, since: number): string {
        const pending = this.configChanges.filter(change => change.status === 'pending-confirm' && change.createdAt >= since)
        if (!pending.length) {
            return answer
        }
        const lines = pending.map(change => {
            const at = new Date(change.deadline ?? Date.now()).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            return pendingChangeNote(change.terminal, at)
        })
        return `${answer}\n\n_${lines.join(' ')}_`
    }

    /** What the agent does instead of typing configuration commands on a device of this type. */
    private configKeywordHint (variant: DeviceVariant): string {
        if (!this.agentForm.allowConfigChanges) {
            return 'Configuration can\'t be applied from here. Give the user the configuration lines in a text code block to review and apply themselves; they can turn on "Allow configuration changes" in AI Chat settings (Agent mode) to let you apply it.'
        }
        return configPlatformFor(variant)
            ? 'Configuration changes go through propose_config_change (the configuration lines), not run_terminal_command.'
            : `The agent can't change ${this.getVariantLabel(variant)} configuration. Give the user the configuration lines in a text code block to review and apply themselves.`
    }

    /** Terminal lookups to targets; "all" or "*" means every connected terminal. */
    private resolveAgentTargets (lookups: string[]): { targets: TerminalTarget[], errors: string[] } {
        if (lookups.length === 1 && /^(all|\*)$/i.test(lookups[0])) {
            // Tabs restored at start-up and not opened since start when a command is sent.
            const connected = this.terminalTargets.filter(target => target.tab.session?.open || terminalNotStarted(target.tab))
            return connected.length ? { targets: connected, errors: [] } : { targets: [], errors: ['No connected terminals.'] }
        }
        const candidates = this.terminalMatchCandidates()
        const targets: TerminalTarget[] = []
        const errors: string[] = []
        for (const lookup of lookups) {
            const match = matchTerminalTarget(lookup, candidates)
            if (match.kind === 'match') {
                const target = this.terminalTargets.find(candidate => candidate.id === match.id)
                if (target && !targets.includes(target)) {
                    targets.push(target)
                }
            } else if (match.kind === 'ambiguous') {
                errors.push(`"${lookup}" matches several terminals; use an exact title or id.`)
            } else {
                errors.push(`No terminal matched "${lookup}".`)
            }
        }
        return { targets, errors }
    }

    /**
     * Runs one command on the given terminals in parallel and returns each
     * one's output. Applies the same gates as a Run click: "Allow command
     * run", dry-run, and the confirmation (one dialog for all terminals).
     * The agent analyzes the output itself, so no separate auto-analysis is
     * queued.
     */
    private async agentRunCommand (command: string, targets: TerminalTarget[]): Promise<AgentToolExecutionResult> {
        // Terminals restored at start-up and not opened since start their
        // screens first, so the device type, prompt and output come from the device.
        if (this.networkForm.allowCommandRun && !this.networkForm.dryRunCommandMode) {
            for (const target of targets) {
                await this.ensureTerminalOutput(target.tab)
            }
        }
        // Each terminal is checked against the Device type setting's
        // allowlist, narrowed to what its detected device type also allows,
        // and against where it is now: at a device's own prompt `| include A|B`
        // is one filter, in a shell `B` would run.
        const checked = targets.map(target => {
            const variant = this.variantForTerminal(target.tab)
            const deviceCli = isDeviceCliPrompt(this.terminalPromptLine(target.tab))
            return { target, variant, safety: checkCommandSafetyForPrefixes(command, this.allowlistForTerminal(variant), { deviceCli }) }
        })
        const blocked = checked.filter(item => !item.safety.safe)
        if (blocked.length) {
            const [first] = blocked
            const reason = first.safety.reason || 'Command blocked by safety checks.'
            const hint = asksToWriteCode(this.latestUserText())
                ? WRITE_THE_SCRIPT_HINT
                : isConfigKeywordVerdict(first.safety)
                    ? this.configKeywordHint(first.variant)
                    : blockedCommandHint(first.safety, this.allowlistForTerminal(first.variant), command)
            return {
                ok: false,
                message: targets.length > 1
                    ? `Blocked on ${blocked.map(item => `${item.target.title} (${this.getVariantLabel(item.variant)})`).join(', ')}: ${reason}`
                    : reason,
                data: {
                    command,
                    risk: first.safety.risk,
                    ...hint ? { hint } : {},
                    // Config typed as a command: kept to show under the answer if the model leaves it out.
                    ...isConfigKeywordVerdict(first.safety) ? { unappliedConfig: configLines(command) } : {},
                },
            }
        }
        const safety = checked.reduce((worst, item) => RISK_ORDER[item.safety.risk] > RISK_ORDER[worst.risk] ? item.safety : worst, checked[0].safety)
        if (!this.networkForm.allowCommandRun) {
            return { ok: false, message: 'Not run: "Allow command run" is off in settings. Tell the user, or give them the command to run themselves.' }
        }
        // Still held: its screen didn't start when shown (a dry run types nothing, so it never is).
        const held = this.networkForm.dryRunCommandMode ? [] : targets.filter(target => terminalOutputHeld(target.tab))
        const live = targets.filter(target => target.tab.session?.open && !held.includes(target))
        const offline = targets.filter(target => !target.tab.session?.open)
        if (!live.length) {
            return {
                ok: false,
                message: [
                    ...offline.length ? [`Not run: ${offline.map(t => t.title).join(', ')} ${offline.length === 1 ? 'is' : 'are'} disconnected. Reconnect with open_connection or pick another terminal.`] : [],
                    ...held.map(target => heldOutputMessage(target.title)),
                ].join(' '),
            }
        }
        const variantOf = new Map(checked.map(item => [item.target, item.variant]))
        for (const target of live) {
            const variant = variantOf.get(target)!
            if (variant !== this.networkForm.variant) {
                this.addActivity('info', `${target.title}: its output shows ${this.getVariantLabel(variant)}`, `Commands are sent in ${this.getVariantLabel(variant)} form. Only commands both the ${this.getVariantLabel(variant)} and ${this.getVariantLabel(this.networkForm.variant)} allowlists allow count as low risk.`)
            }
        }
        const runs = live.map(target => ({ target, sent: this.prepareCommandFor(target.tab, command, variantOf.get(target)) }))
        const where = live.map(target => target.title).join(', ')

        if (this.networkForm.dryRunCommandMode) {
            this.platform.setClipboard({ text: [...new Set(runs.map(run => run.sent))].join('\n') })
            this.addActivity('info', `Dry run only: Agent - ${command}`, `Terminals: ${where}`)
            this.notifications.notice('Dry-run mode enabled: command copied, not executed')
            return { ok: true, message: 'Dry-run mode is on: the command was copied for the user, not run. No output is available.', data: { command, mode: 'dry-run' } }
        }

        const autoRun = canAutoRunCommand({
            autoRunSafeCommands: this.agentForm.autoRunSafeCommands,
            allowCommandRun: this.networkForm.allowCommandRun,
            dryRunCommandMode: this.networkForm.dryRunCommandMode,
            risk: safety.risk,
        })
        // Only the agent's own auto-run opt-in skips the dialog. "Require
        // confirmation" belongs to the suggestion cards the user clicks; with
        // it off, agent commands used to run without asking.
        if (!autoRun && !await this.confirmAgentRun(runs.map(run => run.sent), live, safety)) {
            return { ok: false, message: `The user declined to run: ${command}`, data: { command, mode: 'declined' } }
        }

        const captured = await Promise.all(runs.map(async run => {
            this.addActivity('command', `Agent run: ${run.sent}`, `Terminal: ${run.target.title}`)
            return {
                terminal: run.target.title,
                deviceType: this.getVariantLabel(variantOf.get(run.target)!),
                sent: run.sent,
                ...await this.captureCommandOutput(run.target.tab, run.sent, { maxChars: AGENT_RUN_CAPTURE_MAX_CHARS }),
            }
        }))
        // It ran, but the device didn't take it: a failed step, and ok: false
        // so the model fixes the command instead of reading the error as data.
        for (const item of captured) {
            if (item.status === 'done' && deviceRejection(item.output)) {
                item.status = 'rejected'
            }
        }
        const perTerminal = Math.floor((AGENT_TOOL_RESULT_MAX_CHARS - 1500) / Math.max(1, targets.length))
        const fitted = captured.map(item => fitCaptured(item.output, perTerminal, item.headDropped))
        const cut = captured.filter((_, index) => fitted[index].lost === 'lines').map(item => item.terminal)
        const results = [
            ...captured.map((item, index) => ({ terminal: item.terminal, deviceType: item.deviceType, sent: item.sent, status: item.status, output: fitted[index].text })),
            ...offline.map(target => ({ terminal: target.title, sent: '', status: 'disconnected' as AgentRunStatus, output: '' })),
            ...held.map(target => ({ terminal: target.title, sent: '', status: 'not-shown' as AgentRunStatus, output: '' })),
        ]
        const ran = captured.some(item => item.status === 'done' || item.status === 'timeout')
        const rejected = captured.some(item => item.status === 'rejected')
        const answered = captured.filter(item => (item.status === 'done' || item.status === 'timeout') && item.output.trim()).length
        return {
            ok: ran,
            // Line counts from what the device sent, not the copy fitted for the model.
            message: results.map((item, index) => `${item.terminal}: ${describeRunOutcome(item.status, captured[index]?.output ?? item.output)}`).join('; '),
            data: {
                command,
                results,
                ...rejected ? { hint: DEVICE_REJECTED_HINT } : {},
                ...answered > 1 ? { answerHint: multiDeviceAnswerHint(answered) } : {},
                ...cut.length ? { cut, cutHint: OUTPUT_CUT_HINT } : {},
            },
        }
    }

    /** Terminals named in a tool's `targets`, or `fallback` when none are. */
    private agentToolTargets (args: Record<string, any>, fallback: 'selected' | 'all'): { targets: TerminalTarget[], error?: string, note?: string } {
        const lookups = targetList(args.targets)
        if (!lookups.length && fallback === 'selected') {
            const terminal = this.getTerminalForRun()
            if (!terminal) {
                return { targets: [], error: 'No terminal selected. Pass targets (terminal titles, or ["all"]).' }
            }
            return { targets: [this.terminalTargets.find(candidate => candidate.tab === terminal) ?? { id: '', title: terminal.title || 'Terminal', tab: terminal }] }
        }
        const resolved = this.resolveAgentTargets(lookups.length ? lookups : ['all'])
        let note: string | undefined
        if (resolved.errors.length) {
            // LLDP neighbors with no open terminal, or made-up names: llama3.1:8b
            // added two to discover_topology, the call failed, and it wrote the
            // LLDP output itself. Names the user typed still fail.
            const skipped = skippableTargets(
                lookups,
                lookup => matchTerminalTarget(lookup, this.terminalMatchCandidates()).kind,
                lookup => userNamedTarget(lookup, this.userTextForTargets()),
            )
            if (!skipped || !resolved.targets.length) {
                return { targets: [], error: `${resolved.errors.join(' ')} ${this.openTerminalsHint('run')}` }
            }
            note = `${skipped.map(name => `"${name}"`).join(', ')} ${skipped.length === 1 ? 'is not an open terminal' : 'are not open terminals'}: left out.`
        }
        if (resolved.targets.length > AGENT_MULTI_RUN_MAX_TERMINALS) {
            return { targets: [], error: `Too many terminals (${resolved.targets.length}); use at most ${AGENT_MULTI_RUN_MAX_TERMINALS}.` }
        }
        return { targets: resolved.targets, ...note ? { note } : {} }
    }

    /**
     * Runs a set of read-only commands on each terminal (its own set for its
     * device type), one after another per terminal and the terminals in
     * parallel, for tools that read the output in code. Same gates as
     * run_on_terminals: "Allow command run", dry run, the allowlist, and one
     * approval for everything (`also` lists commands a second round may add).
     * A later round of the same run passes `approved` and isn't asked again.
     */
    private async agentRunCommandSet (
        targets: TerminalTarget[],
        commandsFor: (platform: ConfigPlatform, run: CommandSetRun) => HealthCommand[],
        options: { also?: string[], approved?: boolean, runs?: CommandSetRun[] } = {},
    ): Promise<{ runs: CommandSetRun[] } | { error: string }> {
        if (!this.networkForm.allowCommandRun) {
            return { error: 'Not run: "Allow command run" is off in settings. Tell the user.' }
        }
        if (this.networkForm.dryRunCommandMode) {
            return { error: 'Dry-run mode is on, so nothing was run and there is no output to check. Tell the user.' }
        }
        for (const target of targets) {
            await this.ensureTerminalOutput(target.tab)
        }
        const runs = options.runs ?? targets.map(target => {
            const variant = this.variantForTerminal(target.tab)
            return { target, variant, platform: configPlatformFor(variant), outputs: {}, notes: [] } as CommandSetRun
        })
        const plans: { run: CommandSetRun, commands: HealthCommand[] }[] = []
        let worstSafety: CommandSafetyVerdict | undefined
        for (const run of runs) {
            if (!run.platform) {
                if (!options.runs) {
                    run.notes.push(`${run.target.title} runs ${this.getVariantLabel(run.variant)}; these checks support Junos, Junos EVO, EOS, IOS / IOS XE, NX-OS and IOS XR.`)
                }
                continue
            }
            if (!run.target.tab.session?.open) {
                if (!options.runs) {
                    run.notes.push(`${run.target.title} is disconnected.`)
                }
                continue
            }
            if (terminalOutputHeld(run.target.tab)) {
                run.notes.push(heldOutputMessage(run.target.title))
                continue
            }
            const deviceCli = isDeviceCliPrompt(this.terminalPromptLine(run.target.tab))
            const allowed: HealthCommand[] = []
            for (const item of commandsFor(run.platform, run)) {
                const safety = checkCommandSafetyForPrefixes(item.command, this.allowlistForTerminal(run.variant), { deviceCli })
                if (!safety.safe) {
                    run.notes.push(`Not run on ${run.target.title} (${safety.reason || 'not allowed'}): ${item.command}`)
                    continue
                }
                if (!worstSafety || RISK_ORDER[safety.risk] > RISK_ORDER[worstSafety.risk]) {
                    worstSafety = safety
                }
                allowed.push(item)
            }
            if (allowed.length) {
                plans.push({ run, commands: allowed })
            }
        }
        if (!plans.length || !worstSafety) {
            return { runs }
        }
        const autoRun = canAutoRunCommand({
            autoRunSafeCommands: this.agentForm.autoRunSafeCommands,
            allowCommandRun: this.networkForm.allowCommandRun,
            dryRunCommandMode: this.networkForm.dryRunCommandMode,
            risk: worstSafety.risk,
        })
        if (!options.approved && !autoRun) {
            const commands = [...plans.flatMap(plan => plan.commands.map(item => item.command)), ...options.also ?? []]
            if (!await this.confirmAgentRun(commands, plans.map(plan => plan.run.target), worstSafety)) {
                return { error: 'The user declined to run the checks.' }
            }
        }
        const stopsAtStart = this.stopRequestCount
        const cancelled = () => this.tabClosed || this.stopRequestCount !== stopsAtStart
        await Promise.all(plans.map(async ({ run, commands }) => {
            for (const item of commands) {
                if (cancelled()) {
                    run.notes.push('Stopped by the user.')
                    return
                }
                if (item.delayMs) {
                    const until = Date.now() + item.delayMs
                    while (Date.now() < until && !cancelled()) {
                        await new Promise(resolve => setTimeout(resolve, Math.min(250, until - Date.now())))
                    }
                    if (cancelled()) {
                        continue
                    }
                }
                const sent = this.prepareCommandFor(run.target.tab, item.command, run.variant)
                this.addActivity('command', `Agent run: ${sent}`, `Terminal: ${run.target.title}`)
                const captured = await this.captureCommandOutput(run.target.tab, sent, { maxChars: AGENT_RUN_CAPTURE_MAX_CHARS, cancelled })
                if (captured.status === 'busy' || captured.status === 'not-shown') {
                    run.notes.push(`${run.target.title} was busy, so the rest wasn't run.`)
                    return
                }
                run.outputs[item.key] = captured.output
            }
        }))
        return { runs }
    }

    private async agentToolCheckNetworkHealth (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const { targets, error, note: targetNote } = this.agentToolTargets(args, 'selected')
        if (error) {
            return { ok: false, message: error }
        }
        const listed = targetList(args.checks).map(item => item.toLowerCase())
        // A BGP session rides a link: its state and optics come with the bgp check.
        const asked = HEALTH_CHECKS.filter(check => listed.includes(check) || check === 'links' && listed.includes('bgp'))
        // Alarms are one command and bear on any problem: llama3.1:8b left them out of "BGP looks unstable".
        const checks = asked.length ? HEALTH_CHECKS.filter(check => asked.includes(check) || check === 'alarms') : HEALTH_CHECKS
        const also = [
            ...checks.includes('bgp') ? ['show bgp neighbor <peer> (for each BGP peer found down, Junos)'] : [],
            ...checks.includes('links') ? ['show interfaces diagnostics optics <port> (for each configured port found down, Junos)'] : [],
        ]
        const first = await this.agentRunCommandSet(targets, platform => healthCommands(platform, checks), { also })
        if ('error' in first) {
            return { ok: false, message: first.error }
        }
        const second = await this.agentRunCommandSet(targets, (platform, run) => followUpCommands(platform, checks, run.outputs), { approved: true, runs: first.runs })
        const runs = 'error' in second ? first.runs : second.runs
        const reports: string[] = []
        const byDevice = new Map<string, Finding[]>()
        const summary: { terminal: string, problems: number, warnings: number }[] = []
        for (const run of runs) {
            if (!run.platform || !Object.keys(run.outputs).length) {
                reports.push(`${run.target.title}: not checked. ${run.notes.join(' ')}`.trim())
                continue
            }
            const findings = analyzeHealth(run.platform, checks, run.outputs)
            byDevice.set(run.target.title, findings)
            this.healthCheckedAt.set(run.target.title, Date.now())
            reports.push([formatFindings(run.target.title, this.getVariantLabel(run.variant), findings), ...run.notes.map(note => `- NOTE ${note}`)].join('\n'))
            summary.push({
                terminal: run.target.title,
                problems: findings.filter(item => item.severity === 'problem').length,
                warnings: findings.filter(item => item.severity === 'warning').length,
            })
        }
        const checked = summary.length
        const skipped = [...new Set(runs.flatMap(run => run.platform ? supportedChecks(run.platform) : []))].filter(check => !checks.includes(check))
        const counts = checked
            ? summary.map(item => `${item.terminal}: ${item.problems} problem${item.problems === 1 ? '' : 's'}, ${item.warnings} warning${item.warnings === 1 ? '' : 's'}`).join('; ')
            : 'Nothing was checked.'
        return {
            ok: checked > 0,
            message: targetNote ? `${targetNote} ${counts}` : counts,
            data: {
                checks,
                output: reports.join('\n\n'),
                hint: `Report the PROBLEM lines first, naming the device and the port or peer, then the WARNING lines; say what was fine in one line. These findings come from the devices' output. To look closer at a problem, call run_terminal_command yourself; never tell the user to use a tool.${skipped.length ? ` Not checked: ${skipped.join(', ')} (call again without checks to run everything).` : ''}`,
            },
            healthFindings: byDevice,
        }
    }

    private async agentToolDiscoverTopology (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        // Only cabling the user wrote: llama3.1:8b made up ge-0/0/0 links when asked for an underlay.
        const { kept: given, dropped } = linksTheUserNamed(linksFromArgs(listFromText(args.links)), this.userTextForTargets())
        const plan = argTrue(args.plan)
        const picked = this.agentToolTargets(args, 'all')
        let { targets, error } = picked
        const targetNote = picked.note
        let links: TopologyLink[] = []
        if (given.length) {
            // The devices named in the links, as terminals.
            const named = this.resolveAgentTargets([...new Set(given.flatMap(link => [link.a.trim(), link.b.trim()]))])
            if (named.errors.length) {
                return { ok: false, message: `${named.errors.join(' ')} Links must name open terminals. ${this.openTerminalsHint('run')}` }
            }
            targets = named.targets
            error = undefined
            const titleOf = (name: string) => this.resolveAgentTargets([name.trim()]).targets[0].title
            links = given.map(link => ({ a: titleOf(link.a), aPort: link.aPort, b: titleOf(link.b), bPort: link.bPort, bothEnds: false }))
        }
        if (error) {
            return { ok: false, message: error }
        }
        if (!given.length && plan && targets.length < 2) {
            return { ok: false, message: 'An underlay plan needs at least two open terminals. Open the other devices\' sessions (or open_connection), or pass links.' }
        }
        const options: PlanOptions = {
            p2pPool: typeof args.p2p_pool === 'string' && args.p2p_pool.trim() ? args.p2p_pool.trim() : DEFAULT_PLAN_OPTIONS.p2pPool,
            loopbackPool: typeof args.loopback_pool === 'string' && args.loopback_pool.trim() ? args.loopback_pool.trim() : DEFAULT_PLAN_OPTIONS.loopbackPool,
            asnStart: Number.isInteger(Number(args.asn_start)) && Number(args.asn_start) > 0 ? Number(args.asn_start) : DEFAULT_PLAN_OPTIONS.asnStart,
            group: typeof args.bgp_group === 'string' && args.bgp_group.trim() ? args.bgp_group.trim() : DEFAULT_PLAN_OPTIONS.group,
        }
        const result = await this.agentRunCommandSet(targets, platform => [
            ...given.length
                ? platform === 'junos' ? [{ key: 'terse', command: 'show interfaces terse' }, { key: 'lldp', command: 'show lldp neighbors' }] : []
                : platform === 'junos'
                    ? [{ key: 'lldpLocal', command: 'show lldp local-information' }, { key: 'lldp', command: 'show lldp neighbors' }]
                    : [{ key: 'lldp', command: 'show lldp neighbors' }],
            ...plan && platform === 'junos'
                ? [
                    { key: 'cfgInterfaces', command: 'show configuration interfaces | display set' },
                    { key: 'cfgRouting', command: 'show configuration routing-options | display set' },
                    { key: 'cfgBgp', command: 'show configuration protocols bgp | display set' },
                    { key: 'cfgPolicies', command: 'show configuration policy-options | display set' },
                ]
                : [],
        ])
        if ('error' in result) {
            return { ok: false, message: result.error }
        }
        const notes = result.runs.flatMap(run => run.notes)
        if (dropped.length) {
            notes.push(`Left out links the user didn't write (${dropped.map(link => `${link.a} ${link.aPort} - ${link.b} ${link.bPort}`).join('; ')}): ${given.length ? 'only the links the user named are used' : 'the cabling was read from LLDP instead'}.`)
        }
        if (given.length) {
            // Cabling from the user (or made up by a small model: llama3.1:8b sent ge-0/0/0 links that
            // don't exist): every port has to be on its device, and LLDP disagreeing is said.
            const check = checkGivenLinks(links, new Map(result.runs.filter(run => run.platform === 'junos').map(run => [run.target.title, { terse: run.outputs.terse, lldp: run.outputs.lldp }])))
            if (check.missing.length) {
                return { ok: false, message: `Not on the devices (show interfaces terse): ${check.missing.join(', ')}. Use the ports the user named, or leave links out to read the cabling from LLDP.` }
            }
            notes.push(...check.notes)
        }
        let text: string
        let found = `${links.length} link${links.length === 1 ? '' : 's'} between the open devices`
        if (!given.length) {
            const devices: TopologyDevice[] = result.runs.filter(run => run.outputs.lldp !== undefined).map(run => {
                const local = parseLldpLocal(run.outputs.lldpLocal)
                const prompt = hostnameFromPrompt(this.terminalPromptLine(run.target.tab))
                const profile = run.target.tab.profile as PartialProfile<Profile> | undefined
                return {
                    terminal: run.target.title,
                    platform: run.platform,
                    names: [run.target.title, profile?.name, profile?.options?.host, prompt, local.systemName].filter((item): item is string => typeof item === 'string' && !!item.trim()),
                    chassisId: local.chassisId,
                    neighbors: parseLldpNeighbors(run.outputs.lldp),
                }
            })
            const noLldp = devices.filter(device => !device.neighbors.length).map(device => device.terminal)
            if (noLldp.length) {
                notes.push(`No LLDP neighbors read on ${noLldp.join(', ')} (LLDP off, or output not recognized).`)
            }
            const topology = buildTopology(devices)
            links = topology.links
            text = formatTopology(topology, devices.map(device => device.terminal))
            found = devices.length === 1 && !links.length
                ? `${topology.unmatched.length} link${topology.unmatched.length === 1 ? '' : 's'} from ${devices[0].terminal} to its neighbors`
                : `${links.length} link${links.length === 1 ? '' : 's'} between the open devices`
        } else {
            text = [`Topology from the links given (${links.length}):`, ...links.map(link => `- ${link.a} ${link.aPort} ↔ ${link.b} ${link.bPort}`)].join('\n')
        }
        let planned = false
        if (plan) {
            const configs = new Map(result.runs.filter(run => run.platform === 'junos' && run.outputs.cfgInterfaces !== undefined).map(run => [run.target.title, parseJunosDeviceConfig({
                interfaces: run.outputs.cfgInterfaces,
                routingOptions: run.outputs.cfgRouting,
                bgp: run.outputs.cfgBgp,
                policies: run.outputs.cfgPolicies,
            })]))
            const underlay = planUnderlay(links, configs, options)
            if ('error' in underlay) {
                text += `\n\nNo plan: ${underlay.error}`
            } else {
                this.topologyPlan = new Map(underlay.devices.filter(device => device.lines.length).map(device => [device.terminal, device.lines]))
                this.keptPlanSummary = formatKeptPlan(underlay)
                this.planApplied = new Set()
                planned = this.topologyPlan.size > 0
                text += `\n\n${formatPlan(underlay, options)}`
                if (result.runs.some(run => run.platform && run.platform !== 'junos')) {
                    text += '\nThe plan covers Junos devices only; links to other devices are left out.'
                }
            }
        }
        const devices = [...this.topologyPlan.keys()]
        let next: { apply: string } | { hint: string } | Record<string, never> = {}
        const unappliedPlan = planned && !this.agentForm.allowConfigChanges ? new Map(this.topologyPlan) : undefined
        if (planned && !this.agentForm.allowConfigChanges) {
            next = { apply: 'Configuration changes are off, so nothing can be applied from here: show the user each device\'s planned lines in a text code block, and say they can turn on "Allow configuration changes" in AI Chat settings (Agent mode) to have them applied with a rollback timer.' }
        } else if (planned) {
            next = { apply: `Show the user the plan. To apply it, call propose_config_change with from_plan: true and target "${devices[0]}", then the same for ${devices.slice(1).map(item => `"${item}"`).join(', ') || 'no other device'}. Each result says what comes next.` }
        } else if (!plan && this.agentForm.allowConfigChanges && links.length) {
            next = { hint: 'To configure these links (addresses, loopbacks, an eBGP underlay), call discover_topology again with plan: true.' }
        }
        return {
            ok: true,
            message: `${given.length || !targetNote ? '' : `${targetNote} `}${found}${plan ? planned ? '; underlay plan ready' : '; nothing to plan' : ''}.`,
            data: { output: [text, ...notes.map(note => `Note: ${note}`)].join('\n'), ...next },
            ...unappliedPlan ? { unappliedPlan } : {},
        }
    }

    private async confirmAgentRun (commands: string[], targets: TerminalTarget[], safety: CommandSafetyVerdict): Promise<boolean> {
        const many = targets.length > 1
        const response = await this.platform.showMessageBox({
            type: 'warning',
            message: many ? `Run this command on ${targets.length} terminals?` : 'Run command in selected terminal?',
            detail: [
                ...many
                    ? ['Terminals:', ...targets.map(target => `- ${this.describeTerminalTab(target.tab, target.title)}`)]
                    : [`Terminal: ${this.describeTerminalTab(targets[0].tab, targets[0].title)}`],
                `Risk: ${safety.risk.toUpperCase()}`,
                safety.reason ? `Safety note: ${safety.reason}` : 'Safety note: Command passed allowlist checks.',
                '',
                ...new Set(commands),
            ].join('\n'),
            // Cancel first and default: Enter or Esc must not run the command.
            buttons: ['Cancel', many ? `Run on ${targets.length}` : 'Run once'],
            defaultId: 0,
            cancelId: 0,
        })
        if (response.response !== 1) {
            this.notifications.notice('Run cancelled.')
            return false
        }
        return true
    }

    /** Pagination bypass, plus `cli -c` when that terminal sits at a Junos shell. */
    private prepareCommandFor (tab: BaseTerminalTabComponent<any>, command: string, variant = this.variantForTerminal(tab)): string {
        const prompt = this.terminalPromptLine(tab)
        const adapted = adaptCommandWithFilters(command, prompt, { variant, paginate: junos => this.applyPaginationBypass(junos, variant) })
        if (adapted.wrapped) {
            this.addActivity('info', 'Terminal is at a shell prompt — sent via Junos CLI', `${prompt} → ${adapted.command}`)
        }
        // A change on trial keeps IOS XR in configuration mode, where show needs do.
        if (variant === 'ios-xr' && cliPromptKind(prompt) === 'config') {
            return inConfigModeCommand('iosxr', adapted.command)
        }
        return adapted.command
    }

    /**
     * The device type for commands the agent sends to this terminal: what its
     * own output shows (login banner, `show version`, prompt), else the
     * Device type setting. One run can span Junos, EVO and Cisco terminals.
     */
    private variantForTerminal (tab: BaseTerminalTabComponent<any>): DeviceVariant {
        const text = readTerminalTail((tab as any).frontend, 2000)
            || (tab === this.activeTerminal ? this.terminalOutput : this.deviceContextByTab.get(tab)?.output ?? '')
        const detected = detectDeviceOs(text)
        if (detected) {
            this.detectedOsByTab.set(tab, detected)
        }
        return terminalDeviceOs(detected ?? this.detectedOsByTab.get(tab) ?? null, this.networkForm.variant)
    }

    /**
     * The allowlist for a terminal whose output shows `variant`: the Device
     * type setting's, narrowed to what `variant` also allows. The remote host
     * writes that output (an `ONIE:/ #` line would add `cat` and `ls`), so
     * detection may narrow the setting but never widen it.
     */
    private allowlistForTerminal (variant: DeviceVariant): string[] {
        const configured = this.getAllowlistForVariant(this.networkForm.variant)
        return variant === this.networkForm.variant ? configured : intersectAllowlists(configured, this.getAllowlistForVariant(variant))
    }

    /** A terminal as dialogs name it: its title, which the remote can set, plus what its profile says it is. */
    private describeTerminalTab (tab: BaseTerminalTabComponent<any>, title?: string): string {
        const profile = tab.profile as PartialProfile<Profile> | undefined
        const options = profile?.options ?? {}
        const text = (value: unknown): string | undefined => typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
        return describeTerminal({
            title: title ?? (tab.title || profile?.name || ''),
            profileType: profile?.type,
            host: text(options.host),
            user: text(options.user),
            port: text(options.port),
        })
    }

    /**
     * The line the terminal's cursor is on (normally its prompt), read from
     * the screen buffer so it works for terminals the chat isn't following.
     */
    private terminalPromptLine (tab: BaseTerminalTabComponent<any>): string {
        const buffer = (tab as any).frontend?.xterm?.buffer?.active
        if (buffer) {
            const line = buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true)
            if (typeof line === 'string' && line.trim()) {
                return line
            }
        }
        const output = tab === this.activeTerminal ? this.terminalOutput : this.deviceContextByTab.get(tab)?.output ?? ''
        return currentPromptLine(output)
    }

    /**
     * Whether `command` may be typed into `tab`. Asks first when the tab is
     * showing a full-screen program (vim, less, top…), where the keystrokes
     * would go to that program instead of the shell. tmux and screen look
     * the same, so the user can allow a terminal for the rest of its life.
     */
    private async confirmTypingInto (tab: BaseTerminalTabComponent<any>, command: string): Promise<boolean> {
        if (!showsFullScreenProgram(tab) || this.fullScreenTypingAllowed.has(tab)) {
            return true
        }
        const title = tab.title || 'The terminal'
        const response = await this.platform.showMessageBox({
            type: 'warning',
            message: `${title} is showing a full-screen program`,
            detail: [
                'An editor, pager or monitor (vim, less, top…) is open there, so the command would be typed into that program instead of the shell. In vim that can change the open file.',
                'tmux and screen look the same. If the terminal is in tmux or screen at a shell prompt, sending is fine.',
                '',
                command,
            ].join('\n'),
            buttons: ['Cancel', 'Send', 'Send, and don\'t ask again for this terminal'],
            defaultId: 0,
            cancelId: 0,
        })
        if (response.response === 2) {
            this.fullScreenTypingAllowed.add(tab)
        }
        if (response.response === 0) {
            this.addActivity('info', `Not sent: ${title} is showing a full-screen program`, command)
            return false
        }
        return true
    }

    /** Send a command and collect what the terminal prints until it finishes. */
    private async captureCommandOutput (
        tab: BaseTerminalTabComponent<any>,
        command: string,
        options: { wait?: CommandWaitOptions, cancelled?: () => boolean, maxChars?: number } = {},
    ): Promise<{ output: string, status: AgentRunStatus, headDropped?: boolean }> {
        const running = this.terminalBusyWith(tab)
        if (running !== undefined) {
            return { output: running, status: 'busy' }
        }
        // Before listening: what it kept since start-up isn't this command's output.
        if (!await this.ensureTerminalOutput(tab)) {
            return { output: heldOutputMessage(tab.title || 'The terminal'), status: 'not-shown' }
        }
        const startedAt = Date.now()
        const capture = { output: '', lastDataAt: startedAt, startedAt, command, promptBefore: this.atPrompt(tab), headDropped: false }
        const maxChars = options.maxChars ?? COMMAND_OUTPUT_MAX_CHARS
        // Keeps a control sequence split across two chunks out of the text.
        const cleaner = new TerminalTextCleaner()
        const subscription = tab.output$.subscribe(data => {
            const cleaned = cleaner.push(data)
            if (cleaned) {
                capture.headDropped ||= capture.output.length + cleaned.length > maxChars
                capture.output = appendCapped(capture.output, cleaned, maxChars)
                capture.lastDataAt = Date.now()
            }
        })
        try {
            if (!await this.confirmTypingInto(tab, command)) {
                return { output: FULL_SCREEN_NOT_SENT, status: 'failed' }
            }
            try {
                tab.sendInput(terminalInput(command, process.platform))
            } catch (err) {
                return { output: String((err as Error | undefined)?.message ?? err), status: 'failed' }
            }
            const status = await this.waitForCapture(capture, options.wait, options.cancelled)
            if (status === 'timeout' || status === 'stopped') {
                this.markStillRunning(tab, command)
            }
            return { output: cleanCapturedOutput(capture.output, command), status, ...capture.headDropped ? { headDropped: true } : {} }
        } finally {
            subscription.unsubscribe()
        }
    }

    /**
     * Remember that `command` is still running in `tab` until a prompt is
     * back or the user types there (Ctrl+C, Enter…): a prompt this app
     * doesn't recognise must not lock the terminal for good.
     */
    private markStillRunning (tab: BaseTerminalTabComponent<any>, command: string): void {
        this.commandsStillRunning.set(tab, command)
        try {
            tab.input$.pipe(take(1)).subscribe(() => {
                if (this.commandsStillRunning.get(tab) === command) {
                    this.commandsStillRunning.delete(tab)
                }
            })
        } catch {
            // No screen yet (input$ throws): the prompt check still clears it.
        }
    }

    /** The last lines on `tab`'s screen, up to its cursor ('' when it isn't drawn). */
    private terminalScreenText (tab: BaseTerminalTabComponent<any>, maxChars: number): string {
        const buffer = (tab as any).frontend?.xterm?.buffer?.active
        if (!buffer) {
            return ''
        }
        const end = buffer.baseY + buffer.cursorY
        const lines: string[] = []
        for (let i = Math.max(0, end - 60); i <= end; i++) {
            lines.push(buffer.getLine(i)?.translateToString(true) ?? '')
        }
        return lines.join('\n').trim().slice(-maxChars)
    }

    /** The command the chat sent to `tab` that is still running there, if it isn't back at a prompt. */
    private terminalBusyWith (tab: BaseTerminalTabComponent<any>): string | undefined {
        const running = this.commandsStillRunning.get(tab)
        if (running !== undefined && this.atPrompt(tab)) {
            this.commandsStillRunning.delete(tab)
            return undefined
        }
        return running
    }

    /** Whether the terminal's cursor is at a prompt, read from the screen when it's drawn. */
    private atPrompt (tab: BaseTerminalTabComponent<any>): boolean {
        const buffer = (tab as any).frontend?.xterm?.buffer?.active
        if (buffer) {
            return isPromptLine(buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true) ?? '')
        }
        return isPromptLine(this.terminalPromptLine(tab))
    }

    private async waitForCapture (
        capture: { output: string, lastDataAt: number, startedAt: number, command: string, promptBefore: boolean },
        wait: CommandWaitOptions = RUN_ALL_WAIT,
        cancelled: () => boolean = () => this.isAgentRunCancelled(),
    ): Promise<AgentRunStatus> {
        for (;;) {
            await this.delay(150)
            if (cancelled()) {
                return 'stopped'
            }
            const now = Date.now()
            const state = { output: capture.output, msSinceLastData: now - capture.lastDataAt, msSinceStart: now - capture.startedAt, command: capture.command, promptBefore: capture.promptBefore }
            if (noResponse(state)) {
                return 'no-response'
            }
            if (commandFinished(state, wait)) {
                return state.msSinceStart < wait.maxMs ? 'done' : 'timeout'
            }
        }
    }

    private async agentToolOpenConnection (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const protocol: ConnectionProtocol = String(args.protocol || '').toLowerCase() === 'telnet' ? 'telnet' : 'ssh'
        const target = String(args.target || args.host || '').trim()
        const username = String(args.username || args.user || '').trim()
        const rawPort = Number(args.port)
        const port = Number.isFinite(rawPort) && rawPort > 0 ? Math.floor(rawPort) : undefined

        if (!target.length) {
            return {
                ok: false,
                message: 'target is required for open_connection.',
            }
        }

        // A password from the model is never used or saved: anything the
        // model read (a MOTD, a file) can steer it, and a saved password
        // would log in silently from then on. The login prompt asks the user.
        const passwordDropped = typeof args.password === 'string' && args.password.trim().length > 0
        const credentials: ParsedSshCredentials = {
            ...(username ? { user: username } : {}),
            ...(port ? { port } : {}),
        }
        this.lastConnectCancelled = false
        const handled = await this.handleDirectHostConnections(protocol, [target], { credentials, requestedByAgent: true })
        const authHost = port ? `${target}:${port}` : target
        if (this.lastConnectCancelled) {
            return { ok: false, message: `The user declined to open a connection to ${authHost}.` }
        }
        const passwordNote = passwordDropped ? ' The password was not used: the user types it at the login prompt.' : ''

        return {
            ok: handled,
            message: handled
                ? `Connection request handled for ${authHost}.${passwordNote}`
                : `Failed to process connection request for ${authHost}.`,
        }
    }

    private async agentToolDisconnectConnection (args: Record<string, any>): Promise<AgentToolExecutionResult> {
        const protocol = String(args.protocol || '').toLowerCase() === 'telnet' ? 'telnet' : 'ssh'
        const target = String(args.target || '').trim()
        const all = !!args.all
        const prompt = all
            ? `close all ${protocol} connections`
            : (target.length ? `close ${protocol} connection to ${target}` : `close ${protocol} connection`)
        this.lastDisconnectCancelled = false
        const handled = await this.handleLocalDisconnectRequest(prompt)
        if (this.lastDisconnectCancelled) {
            return { ok: false, message: 'The user cancelled the disconnect; no connections were closed.' }
        }

        return {
            ok: handled,
            message: handled
                ? `Disconnect request handled for ${all ? `all ${protocol} sessions` : (target || `active ${protocol} session`)}.`
                : `Failed to process disconnect request for ${protocol}.`,
        }
    }

    private serializeAgentToolResult (result: AgentToolExecutionResult): string {
        const stringify = (obj: any): string => {
            try {
                return JSON.stringify(obj)
            } catch {
                return JSON.stringify({
                    ok: obj?.ok,
                    message: String(obj?.message ?? ''),
                    terminate: !!obj?.terminate,
                    summary: obj?.summary ?? '',
                })
            }
        }
        // Command and MCP output as plain text after the JSON, when it fits.
        const plain = toolResultForModel(result, stringify)
        if (plain !== undefined && plain.length <= AGENT_TOOL_RESULT_MAX_CHARS) {
            return plain
        }
        const text = stringify(result)
        if (text.length <= AGENT_TOOL_RESULT_MAX_CHARS) {
            return text
        }
        // Over the cap. CLI output is almost always more informative at
        // the tail (actual rows, the final error) than the head (banner,
        // column names), so trim the long string fields to their tails
        // and re-serialize - that way the LLM still sees a valid JSON
        // envelope with ok/message/data keys instead of a truncated
        // head-cut like `{"ok":true,"data":"Local Inter...`.
        const trimmed: any = { ...result }
        const budget = AGENT_TOOL_RESULT_MAX_CHARS - 600
        const tailTrim = (s: string): string =>
            s.length <= budget ? s : `...(truncated ${s.length - budget} chars from head)\n${s.slice(-budget)}`
        if (typeof trimmed.data === 'string') {
            trimmed.data = tailTrim(trimmed.data)
        }
        if (typeof trimmed.message === 'string' && trimmed.message.length > budget) {
            trimmed.message = tailTrim(trimmed.message)
        }
        const reserialized = stringify(trimmed)
        if (reserialized.length <= AGENT_TOOL_RESULT_MAX_CHARS) {
            return reserialized
        }
        // Last-resort head-cut (e.g. data is a huge nested object we
        // can't easily trim). Keep the JSON envelope intact enough to
        // signal truncation.
        return `${reserialized.slice(0, AGENT_TOOL_RESULT_MAX_CHARS)}...(truncated)`
    }

    // requestOpenAi / requestAnthropic / requestGemini moved to
    // src/providers/openai.ts / anthropic.ts / gemini.ts. The
    // component only exposes `fetchPayload` + friends via the deps
    // bundle built in buildProviderDeps().

    /**
     * Stop pressed while waiting to retry: no request was in flight to
     * abort, and the next attempt would reset the flag, so check it here.
     */
    private retryPauseCancelled (context?: FetchContext): boolean {
        if (this.activeRequestAbortReason !== 'cancelled') {
            return false
        }
        this.activeRequestAbortReason = null
        if (!context?.silent) {
            this.notifications.notice('Chat request cancelled')
        }
        return true
    }

    private async fetchPayload (url: string, init: RequestInit, context?: FetchContext): Promise<string | null> {
        // Every chat, agent and Test Connection request comes through here.
        if (requestSendsKeyInsecurely(url, init.headers)) {
            this.lastRequestFailureReason = INSECURE_KEY_TRANSPORT_MESSAGE
            this.reportRequestFailure(INSECURE_KEY_TRANSPORT_MESSAGE, context?.silent)
            return null
        }
        const timeoutMs = context?.timeoutMs ?? CHAT_REQUEST_TIMEOUT_MS
        const maxRetries = Math.max(0, context?.maxRetries ?? CHAT_REQUEST_MAX_RETRIES)
        let attempt = 0

        while (attempt <= maxRetries) {
            context?.onAttempt?.()
            const controller = new AbortController()
            this.activeRequestController = controller
            this.activeRequestAbortReason = null

            const inputSignal = init.signal
            const onInputAbort = (): void => {
                this.activeRequestAbortReason = 'cancelled'
                controller.abort()
            }
            if (inputSignal) {
                if (inputSignal.aborted) {
                    onInputAbort()
                } else {
                    inputSignal.addEventListener('abort', onInputAbort, { once: true })
                }
            }

            const timers = createRequestTimers(timeoutMs, CHAT_STREAM_IDLE_TIMEOUT_MS, () => {
                this.activeRequestAbortReason = 'timeout'
                controller.abort()
            })

            const cleanupAttempt = (): void => {
                timers.clear()
                if (inputSignal) {
                    inputSignal.removeEventListener('abort', onInputAbort)
                }
                if (this.activeRequestController === controller) {
                    this.activeRequestController = undefined
                }
            }

            let response: Response
            try {
                // Ollama: through /api/chat, with a context window that fits the request.
                response = context?.provider === 'ollama'
                    ? await ollamaChatFetch(url, { ...init, signal: controller.signal }, { memory: this.ollamaContext })
                    : await fetch(url, {
                        ...init,
                        signal: controller.signal,
                    })
            } catch (err) {
                const abortReason = this.activeRequestAbortReason
                cleanupAttempt()
                this.activeRequestAbortReason = null

                if (abortReason === 'cancelled') {
                    if (!context?.silent) {
                        this.notifications.notice('Chat request cancelled')
                    }
                    return null
                }
                if (abortReason === 'timeout') {
                    const detail = describeTimeout(timers.firedKind, timeoutMs, CHAT_STREAM_IDLE_TIMEOUT_MS)
                    this.lastRequestFailureReason = detail
                    this.reportRequestFailure(detail, context?.silent)
                    return null
                }

                if (attempt < maxRetries) {
                    attempt += 1
                    await this.delay(this.getRetryDelayMs(attempt))
                    if (this.retryPauseCancelled(context)) {
                        return null
                    }
                    continue
                }

                // Fetch itself threw (network, CORS, DNS, TLS). Expose
                // the specific error so silent:true callers (Test
                // Connection) can show "Failed to fetch: ..." instead
                // of the generic "No response payload returned."
                this.lastRequestFailureReason = `Network error: ${String(err)}`
                const failure = context?.provider === 'tabby'
                    ? tabbyUnreachableMessage(tabbyRootUrl(context.baseUrl), String(err))
                    : `Chat request failed: ${String(err)}`
                this.reportRequestFailure(failure, context?.silent, String(err))
                return null
            }

            timers.headersReceived()
            let payloadText = ''
            let streamFailure: string | undefined
            try {
                const contentType = response.headers.get('content-type') ?? ''
                if (contentType.includes('text/event-stream') && response.body) {
                    const stream = await readChatEventStream(response.body, {
                        onText: context?.onStreamChunk,
                        onBytes: () => timers.bytesReceived(),
                        onEvent: context?.onStreamEvent,
                    })
                    this.turnUsage = addUsage(this.turnUsage, stream.usage)
                    // A stream cut off at Max tokens, blocked, or ended by an
                    // in-stream error used to look like a complete answer
                    // (or, when empty, like "used all tokens reasoning").
                    const end = describeStreamEnd(stream)
                    streamFailure = end.failure
                    payloadText = end.notice ? `${stream.text}\n\n_— ${end.notice} —_` : stream.text
                    if (payloadText) {
                        context?.onStreamChunk?.(payloadText)
                    }
                } else {
                    payloadText = await response.text()
                    if (response.ok) {
                        this.turnUsage = addUsage(this.turnUsage, usageFromPayload(payloadText))
                    }
                }
            } catch (err) {
                const abortReason = this.activeRequestAbortReason
                cleanupAttempt()
                this.activeRequestAbortReason = null

                if (abortReason === 'cancelled') {
                    if (!context?.silent) {
                        this.notifications.notice('Chat request cancelled')
                    }
                    return null
                }
                if (abortReason === 'timeout') {
                    const detail = describeTimeout(timers.firedKind, timeoutMs, CHAT_STREAM_IDLE_TIMEOUT_MS)
                    this.lastRequestFailureReason = detail
                    this.reportRequestFailure(detail, context?.silent)
                    return null
                }

                if (attempt < maxRetries) {
                    attempt += 1
                    await this.delay(this.getRetryDelayMs(attempt))
                    if (this.retryPauseCancelled(context)) {
                        return null
                    }
                    continue
                }

                this.lastRequestFailureReason = `Response read failed: ${String(err)}`
                this.reportRequestFailure(`Chat request failed: ${String(err)}`, context?.silent, String(err))
                return null
            }

            if (!response.ok) {
                const errorMessage = payloadText.length ? payloadText : `${response.status} ${response.statusText}`
                if (context?.provider === 'ollama' && !context.retry) {
                    const ollamaMessage = this.getOllamaErrorMessage(payloadText) ?? errorMessage
                    if (this.isOllamaModelMissing(ollamaMessage)) {
                        cleanupAttempt()
                        this.activeRequestAbortReason = null
                        const pullState = this.queueOllamaModelPull(context.model, context.baseUrl)
                        const message = pullState === 'started'
                            ? `Ollama model "${context.model}" is downloading. Retry once it finishes.`
                            : pullState === 'in-progress'
                                ? `Ollama model "${context.model}" is downloading. Try again shortly.`
                                : `Ollama model "${context.model}" is not installed.`
                        if (!context.silent) {
                            this.appendMessage('error', message)
                            this.notifications.info(message)
                        }
                        return null
                    }
                }

                if (attempt < maxRetries && this.shouldRetryStatus(response.status)) {
                    cleanupAttempt()
                    this.activeRequestAbortReason = null
                    attempt += 1
                    await this.delay(this.getRetryDelayMs(attempt))
                    if (this.retryPauseCancelled(context)) {
                        return null
                    }
                    continue
                }

                // The provider knows what this status means (e.g. Tabby's
                // 401 = "add your API token"); say that instead of the body.
                const described = context?.describeHttpError?.(response.status, payloadText)
                if (described) {
                    cleanupAttempt()
                    this.activeRequestAbortReason = null
                    this.lastRequestFailureReason = described
                    this.reportRequestFailure(described, context?.silent, errorMessage)
                    return null
                }

                // Model-level rejections (decommissioned, not accessible
                // on this account, no chat completion support, terms
                // not accepted) will never succeed on retry with the
                // same model. Strip the model from the live suggestion
                // list AND the persisted per-provider blacklist AND
                // clear it from profileForm — otherwise Test Connection
                // and the next chat request keep sending the dead id.
                // If a live list has a replacement, swap in the first
                // entry so the user has a working default.
                const modelRejection = classifyModelRejection(payloadText, response.status, context?.model ?? '')
                if (modelRejection && context?.provider && context.provider !== 'ollama') {
                    this.pruneRemoteModel(context.provider, context.model)
                    this.blacklistRemoteModel(context.provider, context.model)
                    const replacement = this.remoteModelsByProvider[context.provider]?.[0] ?? ''
                    const activeIsThisProvider = this.profileForm.provider === context.provider
                        && this.profileForm.model === context.model
                    if (activeIsThisProvider) {
                        this.profileForm.model = replacement
                    }
                    // Kick off a live /models probe in the background
                    // if we don't have one yet, so the NEXT Test or
                    // chat has a real list to pick from. Only for
                    // providers whose active profile matches the
                    // request context (otherwise the key may not match).
                    if (!this.remoteModelsByProvider[context.provider]?.length
                        && activeIsThisProvider
                        && !this.remoteModelsLoading[context.provider]) {
                        void this.refreshModelsForCurrentProvider()
                    }
                    cleanupAttempt()
                    this.activeRequestAbortReason = null
                    const suffix = replacement
                        ? `. Switched to ${replacement}.`
                        : '. Loading model list — try Test Connection again.'
                    const combined = `${context.model}: ${modelRejection}${suffix}`
                    // Expose the specific reason to callers that passed
                    // silent:true (Test Connection) so their badge shows
                    // the real cause instead of a generic failure.
                    this.lastRequestFailureReason = combined
                    this.reportRequestFailure(
                        combined,
                        context?.silent,
                        errorMessage,
                    )
                    return null
                }

                cleanupAttempt()
                this.activeRequestAbortReason = null
                // Non-model-rejection HTTP error (401 bad key, 403
                // forbidden, 429 rate limit, 5xx). Make the body
                // readable in the Test Connection badge too.
                this.lastRequestFailureReason = `HTTP ${response.status}: ${errorMessage.substring(0, 300)}`
                this.reportRequestFailure(errorMessage, context?.silent, errorMessage)
                return null
            }

            if (streamFailure) {
                cleanupAttempt()
                this.activeRequestAbortReason = null
                this.lastRequestFailureReason = streamFailure
                this.reportRequestFailure(streamFailure, context?.silent)
                return null
            }

            cleanupAttempt()
            this.activeRequestAbortReason = null
            return payloadText
        }

        return null
    }

    private reportRequestFailure (message: string, silent?: boolean, detail?: string): void {
        if (silent) {
            return
        }
        this.appendMessage('error', message)
        this.notifications.error('Chat request failed', detail ?? message)
    }

    /**
     * Remove a model id from a provider's cached /models results so the
     * picker and dirty-fallback state stop surfacing it. Does nothing
     * when the provider has no cached list yet.
     */
    private pruneRemoteModel (provider: string, model: string): void {
        const remote = this.remoteModelsByProvider[provider]
        if (!Array.isArray(remote)) { return }
        const next = remote.filter(name => name !== model)
        if (next.length !== remote.length) {
            this.remoteModelsByProvider[provider] = next
        }
    }

    /**
     * Blacklisted ids for the current provider, for the pug template's
     * "cleared earlier" row.
     */
    get currentProviderBlacklist (): string[] {
        return this.modelBlacklist[this.profileForm.provider] ?? []
    }

    /**
     * Remove a single id from the persisted per-provider blacklist —
     * the chip comes back on the next /models probe (one is fired
     * right away so the user sees the change land).
     */
    unblacklistModel (model: string): void {
        const provider = this.profileForm.provider
        const current = this.modelBlacklist[provider]
        if (!Array.isArray(current)) { return }
        const next = current.filter(name => name !== model)
        if (next.length === current.length) { return }
        if (next.length) {
            this.modelBlacklist[provider] = next
        } else {
            delete this.modelBlacklist[provider]
        }
        try {
            const store = this.getChatStore() as Record<string, unknown>
            store.modelBlacklist = this.modelBlacklist
            this.config.save()
        } catch {
            // Non-fatal.
        }
        void this.refreshModelsForCurrentProvider()
    }

    /**
     * Wipe every blacklisted id for the current provider in one go.
     * Same persistence + re-probe as unblacklistModel.
     */
    clearBlacklist (): void {
        const provider = this.profileForm.provider
        if (!this.modelBlacklist[provider]?.length) { return }
        delete this.modelBlacklist[provider]
        try {
            const store = this.getChatStore() as Record<string, unknown>
            store.modelBlacklist = this.modelBlacklist
            this.config.save()
        } catch {
            // Non-fatal.
        }
        void this.refreshModelsForCurrentProvider()
    }

    /**
     * Add a model id to the persisted per-provider blacklist, so next
     * session's /models probe won't re-surface it. Idempotent, saves
     * to the chat store.
     */
    private blacklistRemoteModel (provider: string, model: string): void {
        if (!provider || !model) { return }
        const current = new Set(this.modelBlacklist[provider] ?? [])
        if (current.has(model)) { return }
        current.add(model)
        this.modelBlacklist[provider] = Array.from(current)
        try {
            const store = this.getChatStore() as Record<string, unknown>
            store.modelBlacklist = this.modelBlacklist
            this.config.save()
        } catch {
            // Non-fatal: in-memory blacklist still protects this session.
        }
    }

    private shouldRetryStatus (status: number): boolean {
        return status === 408 || status === 409 || status === 425 || status === 429 || status >= 500
    }

    private getRetryDelayMs (attempt: number): number {
        return CHAT_REQUEST_RETRY_BASE_DELAY_MS * attempt
    }

    private async delay (milliseconds: number): Promise<void> {
        await new Promise(resolve => window.setTimeout(resolve, milliseconds))
    }

    private handleRawResponse (payloadText: string, emptyProblem?: string): string | null {
        const result = interpretRawCompletion(payloadText)
        if ('text' in result) {
            return result.text
        }
        // An API envelope with no answer (empty content after a reasoning
        // loop, a content filter, a Gemini block) used to be shown raw.
        const problem = emptyProblem && !payloadText.trim() ? emptyProblem : result.problem
        this.appendMessage('error', problem)
        this.notifications.error(problem)
        return null
    }

    private getOllamaErrorMessage (payloadText: string): string | null {
        try {
            const payload = JSON.parse(payloadText)
            const message = payload?.error?.message
            return typeof message === 'string' ? message : null
        } catch {
            return null
        }
    }

    private isOllamaModelMissing (message: string): boolean {
        const normalized = message.toLowerCase()
        return normalized.includes('model') && normalized.includes('not found')
    }

    private getOllamaRootUrl (baseUrl: string): string {
        try {
            const url = new URL(baseUrl)
            url.pathname = url.pathname.replace(/\/v1\/?$/, '')
            url.search = ''
            url.hash = ''
            return url.toString().replace(/\/$/, '')
        } catch {
            return baseUrl.replace(/\/v1\/?$/, '')
        }
    }

    private async pullOllamaModel (model: string, baseUrl: string): Promise<boolean> {
        const trimmed = model.trim()
        if (!trimmed.length) {
            return false
        }
        this.notifications.info(`Downloading ${trimmed}...`)
        try {
            const rootUrl = this.getOllamaRootUrl(baseUrl)
            const response = await fetch(`${rootUrl}/api/pull`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    name: trimmed,
                    stream: false,
                }),
            })
            const bodyText = await response.text()
            if (!response.ok) {
                this.notifications.error('Ollama pull failed', bodyText || response.statusText)
                return false
            }
            this.notifications.notice(`${trimmed} is ready`)
            return true
        } catch (err) {
            this.notifications.error('Ollama pull failed', String(err))
            return false
        }
    }

    private queueOllamaModelPull (model: string, baseUrl: string): OllamaPullState {
        if (this.ollamaPullInProgress) {
            return 'in-progress'
        }
        const trimmed = model.trim()
        if (!trimmed.length) {
            return 'failed'
        }
        this.ollamaPullInProgress = true
        void this.pullOllamaModel(trimmed, baseUrl).finally(() => {
            this.ollamaPullInProgress = false
        })
        return 'started'
    }

    private appendMessage (
        role: ChatMessage['role'],
        content: string,
        options?: { parseCommands?: boolean, persist?: boolean, trust?: MessageTrust, noRetry?: boolean, help?: boolean },
    ): string {
        const id = generateId()
        const entry: ChatMessage = {
            id,
            role,
            label: role === 'user' ? 'You' : role === 'assistant' ? (options?.help ? 'Help' : 'Assistant') : 'Error',
            content,
            ...(options?.trust ? { trust: options.trust } : {}),
            ...(options?.noRetry ? { noRetry: true } : {}),
            ...(options?.help ? { help: true } : {}),
        }
        const replyAt = role !== 'user' && this.replyInProgressId ? this.messages.findIndex(message => message.id === this.replyInProgressId) : -1
        this.messages = replyAt < 0 ? [...this.messages, entry] : [...this.messages.slice(0, replyAt), entry, ...this.messages.slice(replyAt)]
        if (role === 'assistant' && (options?.parseCommands ?? true) && content.trim().length) {
            this.mergeSuggestedCommands(this.parseSuggestedCommands(content))
        }
        if (options?.persist !== false) {
            this.scheduleChatHistoryPersist()
        }
        return id
    }

    private updateMessageContent (id: string, content: string, parseCommands = false): void {
        if (!id) {
            return
        }
        let updated = false
        this.messages = this.messages.map(message => {
            if (message.id !== id) {
                return message
            }
            updated = true
            return {
                ...message,
                content,
            }
        })
        if (!updated) {
            return
        }
        if (parseCommands) {
            const message = this.messages.find(item => item.id === id)
            if (message?.role === 'assistant') {
                this.mergeSuggestedCommands(this.parseSuggestedCommands(message.content))
            }
        }
        this.scheduleChatHistoryPersist()
    }

    private removeMessageById (id: string): void {
        if (!id) {
            return
        }
        const before = this.messages.length
        this.messages = this.messages.filter(message => message.id !== id)
        if (this.messages.length !== before) {
            this.scheduleChatHistoryPersist()
        }
    }

    private getDraftValue (): string {
        if (this.draft.length) {
            return this.draft
        }
        return this.draftInputRef?.nativeElement.value ?? ''
    }

    private loadAgentSettings (): void {
        const store = this.getChatStore()
        // One-time: the old default of 4 rounds stopped most multi-step
        // checks half way; agents now plan and get output in one call.
        // A value the user chose (anything but 4) is kept.
        if (!store.agentRoundsMigrated) {
            if (store.agent && Number(store.agent.maxRounds) === LEGACY_AGENT_DEFAULT_ROUNDS) {
                store.agent.maxRounds = AGENT_DEFAULTS.maxRounds
            }
            store.agentRoundsMigrated = true
            this.config.save()
        }
        const raw = (store.agent ?? {}) as Partial<AgentSettings>
        this.agentForm = this.normalizeAgentSettings(raw)
    }

    private normalizeAgentSettings (settings: Partial<AgentSettings>): AgentSettings {
        const rounds = Number(settings.maxRounds ?? AGENT_DEFAULTS.maxRounds)
        const safeRounds = Number.isFinite(rounds)
            ? Math.max(1, Math.min(AGENT_MAX_ROUNDS_LIMIT, Math.floor(rounds)))
            : AGENT_DEFAULTS.maxRounds
        const intent = this.normalizeAgentIntent(settings.intent)

        return {
            enabled: !!settings.enabled,
            maxRounds: safeRounds,
            intent,
            autoRunSafeCommands: !!settings.autoRunSafeCommands,
            // Turning it on by hand ends the app's switch-off.
            autoDisabled: !settings.enabled && !!settings.autoDisabled,
            allowConfigChanges: settings.allowConfigChanges === true,
            commitConfirmMinutes: clampConfirmMinutes(settings.commitConfirmMinutes),
            autoApproveConfigChanges: settings.autoApproveConfigChanges === true,
        }
    }

    private normalizeAgentIntent (intent: AgentIntent | string | undefined | null): AgentIntent {
        const allowed: AgentIntent[] = ['auto', 'code', 'translate', 'summarize', 'vision', 'audio', 'default']
        const normalized = String(intent ?? '').trim().toLowerCase() as AgentIntent
        return allowed.includes(normalized) ? normalized : 'auto'
    }

    private persistAgentSettings (noticeMessage?: string): void {
        const store = this.getChatStore()
        const normalized = this.normalizeAgentSettings(this.agentForm)
        store.agent.enabled = normalized.enabled
        store.agent.maxRounds = normalized.maxRounds
        store.agent.intent = normalized.intent
        store.agent.autoRunSafeCommands = normalized.autoRunSafeCommands
        store.agent.autoDisabled = normalized.autoDisabled
        store.agent.allowConfigChanges = normalized.allowConfigChanges
        store.agent.commitConfirmMinutes = normalized.commitConfirmMinutes
        this.config.save()
        if (noticeMessage) {
            this.notifications.notice(noticeMessage)
        }
    }

    private loadNetworkSettings (): void {
        const store = this.getChatStore()
        const raw = (store.networkAssistant ?? {}) as Partial<NetworkAssistantSettings>
        this.networkForm = {
            ...NETWORK_ASSISTANT_DEFAULTS,
            ...raw,
            autoAppendRunbookOutput: false,
        }
        this.onNetworkVendorChange()
        this.refreshRunbookPacks()
        this.refreshQuickActions()
        this.refreshPinnedQuickActions()
    }

    private loadQuickQuestions (): void {
        const store = this.getChatStore()
        const raw = Array.isArray(store.quickQuestions) ? store.quickQuestions : null
        if (!raw?.length) {
            this.quickQuestions = QUICK_QUESTIONS.map(entry => ({ ...entry }))
            store.quickQuestions = this.quickQuestions
            this.config.save()
            return
        }
        this.quickQuestions = raw.map(entry => this.normalizeQuickQuestion(entry))
    }

    private normalizeQuickQuestion (entry: Partial<QuickQuestion>): QuickQuestion {
        return {
            id: entry.id ?? generateId(),
            label: typeof entry.label === 'string' ? entry.label : '',
            prompt: typeof entry.prompt === 'string' ? entry.prompt : '',
        }
    }

    private persistQuickQuestions (): void {
        const store = this.getChatStore()
        store.quickQuestions = this.quickQuestions.map(question => ({
            id: question.id || generateId(),
            label: question.label ?? '',
            prompt: question.prompt ?? '',
        }))
        this.config.save()
    }

    private persistNetworkSettings (noticeMessage?: string): void {
        const store = this.getChatStore()
        const normalized = { ...this.networkForm, autoAppendRunbookOutput: false }
        store.networkAssistant.enabled = !!normalized.enabled
        store.networkAssistant.vendor = normalized.vendor
        store.networkAssistant.variant = normalized.variant
        store.networkAssistant.deviceLabel = normalized.deviceLabel
        store.networkAssistant.osVersion = normalized.osVersion
        store.networkAssistant.site = normalized.site
        store.networkAssistant.role = normalized.role
        store.networkAssistant.includeLastOutput = !!normalized.includeLastOutput
        store.networkAssistant.allowCommandRun = !!normalized.allowCommandRun
        store.networkAssistant.requireConfirmation = !!normalized.requireConfirmation
        store.networkAssistant.dryRunCommandMode = !!normalized.dryRunCommandMode
        store.networkAssistant.autoTroubleshootAfterCommand = !!normalized.autoTroubleshootAfterCommand
        store.networkAssistant.allowlistByVariant = normalized.allowlistByVariant
        store.networkAssistant.redactSensitiveData = !!normalized.redactSensitiveData
        store.networkAssistant.autoAppendRunbookOutput = false
        store.networkAssistant.favoriteQuickActionsByVariant = normalized.favoriteQuickActionsByVariant
        this.config.save()
        if (noticeMessage) {
            this.notifications.notice(noticeMessage)
        }
    }

    private setupTerminalTracking (): void {
        this.refreshTerminalTargets()
        this.subscribeUntilDestroyed(this.app.tabsChanged$, () => this.refreshTerminalTargets())
        this.subscribeUntilDestroyed(this.app.activeTabChange$, tab => {
            const focusedTab = this.resolveFocusedTab(tab)
            if (focusedTab instanceof BaseTerminalTabComponent) {
                this.lastTerminalTab = focusedTab
                this.lastTerminalTitle = focusedTab.title || 'Terminal'
                if (!this.activeTerminalId) {
                    this.setActiveTerminal(focusedTab)
                }
            }
            this.refreshTerminalTargets()
        })
    }

    private refreshTerminalTargets (): void {
        const terminals = this.getAllTabs()
            .filter(tab => tab instanceof BaseTerminalTabComponent) as BaseTerminalTabComponent<any>[]
        const previousId = this.activeTerminalId
        this.terminalTargets = terminals.map(tab => ({
            id: this.getTerminalId(tab),
            title: tab.title || 'Terminal',
            tab,
        }))

        if (previousId && this.terminalTargets.find(target => target.id === previousId)) {
            return
        }
        if (this.lastTerminalTab && terminals.includes(this.lastTerminalTab)) {
            this.setActiveTerminal(this.lastTerminalTab)
            return
        }
        if (this.terminalTargets.length) {
            this.setActiveTerminal(this.terminalTargets[0].tab)
            return
        }
        this.setActiveTerminal(undefined)
    }

    get activeSessionLogPath (): string {
        return (this.activeTerminal as any)?.sessionLogPath || ''
    }

    get activeSessionLogName (): string {
        const logPath = this.activeSessionLogPath
        return logPath ? path.basename(logPath) : ''
    }

    private getAllTabs (): BaseTabComponent[] {
        const expanded: BaseTabComponent[] = []
        for (const tab of this.app.tabs) {
            if (tab instanceof SplitTabComponent) {
                expanded.push(...tab.getAllTabs())
            } else {
                expanded.push(tab)
            }
        }
        return expanded
    }

    /**
     * Before typing into a terminal: if it was restored at start-up and hasn't
     * been opened since, it keeps what the device prints until its screen
     * starts, while typed input still reaches the device. Show it once so its
     * output comes back, then return to what the user had in front of them.
     * False: it didn't start, and nothing may be typed there.
     */
    private async ensureTerminalOutput (tab: BaseTerminalTabComponent<any>): Promise<boolean> {
        if (terminalNeedsScreen(tab)) {
            const run = this.heldTerminalQueue.then(() => this.showHeldTerminal(tab))
            this.heldTerminalQueue = run.catch(() => undefined)
            if (!await run) {
                return false
            }
        }
        await this.waitForFirstPrompt(tab)
        return true
    }

    /**
     * A session that has printed nothing yet (just started, or restored at
     * start-up) gets up to FIRST_PROMPT_WAIT_MS for a prompt: the prompt says
     * how to send commands. Nothing is typed meanwhile: an Enter could answer
     * a password prompt. Best effort: carries on without it.
     */
    private async waitForFirstPrompt (tab: BaseTerminalTabComponent<any>): Promise<void> {
        const buffer = (tab as any).frontend?.xterm?.buffer?.active
        if (!buffer) {
            return
        }
        const cursor = () => buffer.baseY + buffer.cursorY
        const lines: string[] = []
        for (let index = Math.max(0, cursor() - 50); index <= cursor(); index++) {
            lines.push(buffer.getLine(index)?.translateToString(true) ?? '')
        }
        if (!awaitingFirstOutput(lines)) {
            return
        }
        const until = Date.now() + FIRST_PROMPT_WAIT_MS
        while (!this.terminalPromptLine(tab).trim() && Date.now() < until) {
            await new Promise(resolve => setTimeout(resolve, 100))
        }
    }

    private async showHeldTerminal (tab: BaseTerminalTabComponent<any>): Promise<boolean> {
        if (!terminalNeedsScreen(tab)) {
            return true
        }
        const title = tab.title || 'The terminal'
        const before = this.app.activeTab
        const focusedBefore = before instanceof SplitTabComponent ? before.getFocusedTab() : null
        const parent = this.app.getParentTab(tab)
        const started = await startTerminalScreen({
            started: () => !terminalNeedsScreen(tab) && !!tab.session?.open,
            show: () => this.zone.run(() => {
                this.app.selectTab(parent ?? tab)
                if (parent instanceof SplitTabComponent) {
                    parent.focus(tab)
                }
            }),
            restore: () => this.zone.run(() => {
                if (before && this.app.tabs.includes(before) && this.app.activeTab !== before) {
                    this.app.selectTab(before)
                }
                if (before instanceof SplitTabComponent && focusedBefore && before.getAllTabs().includes(focusedBefore)) {
                    before.focus(focusedBefore)
                }
            }),
        })
        if (started) {
            this.addActivity('info', `Showed ${title} once, so its output reaches AI Chat`, 'It hadn\'t been opened since the app started; until then a terminal keeps what the device prints, and a local one doesn\'t start.')
        } else {
            this.addActivity('info', `Not sent: ${title} didn't start`, heldOutputMessage(title))
        }
        return started
    }

    private restoreChatFocus (): void {
        const parentTab = this.app.getParentTab(this)
        const topLevel = parentTab ?? this
        if (this.app.activeTab !== topLevel) {
            this.app.selectTab(topLevel)
        }
        if (parentTab instanceof SplitTabComponent) {
            parentTab.focus(this)
        }
    }

    private async waitForAssistantResponseRender (): Promise<void> {
        await new Promise(resolve => setTimeout(resolve, 0))
    }

    private resolveFocusedTab (tab: BaseTabComponent | null): BaseTabComponent | null {
        if (tab instanceof SplitTabComponent) {
            return tab.getFocusedTab() ?? tab.getAllTabs()[0] ?? tab
        }
        return tab
    }

    private setActiveTerminal (tab?: BaseTerminalTabComponent<any>): void {
        if (tab !== this.activeTerminal) {
            this.switchDeviceContext(this.activeTerminal, tab)
        }
        const switched = tab !== this.activeTerminal
        this.activeTerminal = tab
        this.activeTerminalId = tab ? this.getTerminalId(tab) : ''
        if (switched) {
            this.onDeviceChanged()
        }
        if (this.terminalOutputSubscription) {
            this.terminalOutputSubscription.unsubscribe()
            this.terminalOutputSubscription = undefined
        }
        this.clearPendingCommandAnalysis()
        if (!tab) {
            return
        }
        this.terminalOutputSubscription = tab.output$.subscribe(data => {
            this.appendTerminalOutput(data)
        })
    }

    /**
     * Captured output, parsed facts and auto-detected label/OS belong to one
     * device. Switching terminals used to keep the previous device's output
     * as context for the new one; now each terminal keeps its own, restored
     * when you switch back. Values the user typed are left alone.
     */
    private switchDeviceContext (from?: BaseTerminalTabComponent<any>, to?: BaseTerminalTabComponent<any>): void {
        if (from) {
            this.deviceContextByTab.set(from, { output: this.terminalOutput, parsedSummary: this.parsedSummary })
        }
        const saved = to ? this.deviceContextByTab.get(to) : undefined
        this.terminalOutput = saved?.output ?? ''
        this.parsedSummary = saved?.parsedSummary ?? ''
        if (this.autoDetectedDeviceLabel) {
            this.networkForm.deviceLabel = ''
            this.autoDetectedDeviceLabel = false
        }
        if (this.autoDetectedOsVersion) {
            this.networkForm.osVersion = ''
            this.autoDetectedOsVersion = false
        }
        if (this.terminalOutput) {
            this.autoDetectDeviceInfo()
        }
    }

    private getTerminalId (tab: BaseTerminalTabComponent<any>): string {
        let id = this.terminalIdByTab.get(tab)
        if (!id) {
            id = generateId()
            this.terminalIdByTab.set(tab, id)
        }
        return id
    }

    private appendTerminalOutput (data: string): void {
        const cleaned = this.stripAnsi(data)
        if (!cleaned) {
            return
        }
        // terminalOutput is a rolling window, trimmed from the front once
        // full, so neither its line count nor its length can tell how much
        // output arrived. A Run's output goes into its own buffer, and
        // terminalOutputReceived counts every character ever appended.
        this.terminalOutput = appendCapped(this.terminalOutput, cleaned, NETWORK_OUTPUT_MAX_CHARS)
        this.terminalOutputReceived += cleaned.length
        if (this.pendingCommandAnalysis) {
            this.pendingCommandAnalysis.output = appendCapped(this.pendingCommandAnalysis.output, cleaned, COMMAND_OUTPUT_MAX_CHARS)
        }

        if (this.runningRunbookId) {
            this.appendRunbookOutput(cleaned)
        }
        this.scheduleParseTerminalOutput()
        if (this.pendingCommandAnalysis) {
            this.schedulePendingCommandAnalysis()
        }
    }

    private refreshRunbookPacks (): void {
        this.runbookPacks = RUNBOOKS_BY_VARIANT[this.networkForm.variant] ?? []
    }

    private refreshQuickActions (): void {
        this.quickActions = QUICK_ACTIONS_BY_VARIANT[this.networkForm.variant] ?? []
        this.refreshPinnedQuickActions()
    }

    private stripAnsi (value: string): string {
        return stripTerminalControls(value)
    }

    /**
     * Replace {device}, {osVersion}, {variant}, {vendor} tokens in a
     * system prompt with the current Network Context values. A token
     * whose field is empty resolves to '' so the user can safely
     * template something like "You're on {device} running {osVersion}"
     * without worrying about dangling placeholders. Also supports
     * {profile} for the current chat profile name.
     */
    private expandPromptVariables (text: string): string {
        const vars: Record<string, string> = {
            device: this.networkForm.deviceLabel.trim(),
            osVersion: this.networkForm.osVersion.trim(),
            variant: this.getVariantLabel(this.networkForm.variant),
            vendor: this.getVendorLabel(this.networkForm.vendor),
            site: this.networkForm.site.trim(),
            role: this.networkForm.role.trim(),
            profile: this.profileForm.name,
            model: this.profileForm.model,
        }
        return text.replace(/\{([a-zA-Z]+)\}/g, (match, key) => vars[key] ?? match)
    }

    private buildEffectiveSystemPrompt (
        basePrompt: string,
        redactor?: (value: string) => string,
    ): string {
        const parts: string[] = []
        if (basePrompt.trim().length) {
            parts.push(this.expandPromptVariables(basePrompt.trim()))
        }
        if (this.networkForm.enabled) {
            parts.push(this.buildNetworkSystemPrompt())
            const context = this.buildNetworkContext(redactor)
            if (context.length) {
                parts.push(context)
            }
        } else {
            // Even outside Network Context mode, give the model a hint
            // about what the user is looking at. Without this, chats like
            // "what's this error?" or "explain the last output" just
            // guess, since the model has no access to the terminal.
            const snapshot = this.buildMinimalTerminalSnapshot(redactor)
            if (snapshot.length) {
                parts.push(snapshot)
            }
        }
        const removal = this.keptPlanRemovalContext()
        if (removal) {
            parts.push(removal)
        }
        const expired = this.unreportedExpiredChanges()
        if (expired.length) {
            // Facts only: llama3.1:8b repeated an example sentence given here as its own finding.
            parts.push([
                'Since your last answer, these changes were not kept in time, so the devices rolled them back by themselves. Their lines are no longer configured:',
                ...expired.map(item => `${item.terminal}${item.at ? ` (rolled back at ${item.at})` : ''}: ${item.lines.slice(0, 5).join('; ')}${item.lines.length > 5 ? `; and ${item.lines.length - 5} more` : ''}`),
            ].join('\n'))
        }
        const combined = parts.join('\n\n')
        return redactor ? redactor(combined) : combined
    }

    private buildMinimalTerminalSnapshot (redactor?: (value: string) => string): string {
        const terminal = this.getTerminalForRun()
        if (!terminal) { return '' }
        const title = String(terminal.title || 'Terminal').trim()
        const output = (this.terminalOutput || '').trim()
        if (!output.length) { return `Current terminal: ${title} (no captured output yet).` }
        // Last ~500 lines or ~6000 chars, whichever is smaller. Tail-cut
        // because, as with the agent path, CLI output is informative at
        // the end (actual data / error) not the head (banner).
        const lines = output.split(/\r?\n/).slice(-500).join('\n')
        const trimmed = lines.length > NETWORK_OUTPUT_MAX_CHARS
            ? lines.slice(-NETWORK_OUTPUT_MAX_CHARS)
            : lines
        const block = `Current terminal: ${title}\nRecent terminal output (tail):\n${trimmed}`
        return redactor ? redactor(block) : block
    }

    private buildNetworkSystemPrompt (): string {
        return buildNetworkSystemPrompt({
            vendorLabel: this.getVendorLabel(this.networkForm.vendor),
            variantLabel: this.getVariantLabel(this.networkForm.variant),
            safePrefixes: this.getAllowlistForVariant(this.networkForm.variant).join(', '),
            inAgentMode: this.agentForm.enabled && this.agentModeSupported,
            autoRun: this.agentAutoRunsSafeCommands(),
            ...this.agentForm.allowConfigChanges ? { configChanges: { minutes: clampConfirmMinutes(this.agentForm.commitConfirmMinutes) } } : {},
            terminals: { list: listOpenTerminals(this.openTerminals()), hasSelected: this.openTerminals().some(terminal => terminal.selected) },
        })
    }

    private openTerminals (): OpenTerminal[] {
        return this.terminalTargets.map(target => ({
            id: target.id,
            title: target.title,
            selected: target.id === this.activeTerminalId,
            connected: !!target.tab.session?.open,
        }))
    }

    /** After a terminal name that matched nothing: the names that do. */
    private openTerminalsHint (tool: 'run' | 'select' | 'config'): string {
        const next = {
            run: 'Use a name or id from this list, or ["all"]; run_terminal_command runs on the selected terminal.',
            select: 'Use a name or id from this list.',
            config: 'Pass target as a name or id from this list, or leave it out for the selected terminal.',
        }[tool]
        return `Open terminals: ${listOpenTerminals(this.openTerminals())}. ${next}`
    }

    /**
     * Small models make up a terminal name when the user named none (llama3.1
     * 8B sent "qfx5130", a switch model, for "check interface status"). One
     * name that matches no open terminal and that the user didn't write means
     * the selected terminal. A device the user named that isn't open stays an
     * error, and configuration changes never get here.
     */
    private userTextForTargets (): string {
        return this.messages.filter(message => message.role === 'user').map(message => String(message.content ?? '')).join('\n')
    }

    /**
     * A health check's arguments with every open terminal as its targets when
     * the user asked about the devices together ("what's wrong on these
     * switches") and named none of them: qwen2.5-coder:3b checked only the
     * selected switch and missed an alarm on another. Other calls, and a
     * question that names a device, keep their arguments.
     */
    private withEveryDeviceAsked (toolName: string, args: Record<string, any>): Record<string, any> {
        const open = this.terminalTargets
        if (toolName !== 'check_network_health' || open.length < 2 || open.length > AGENT_MULTI_RUN_MAX_TERMINALS) {
            return args
        }
        const userText = this.latestUserText()
        if (!meansEveryDevice(userText) || open.some(target => userNamedTarget(target.title, userText))) {
            return args
        }
        const given = targetList(args.targets)
        return given.length === 1 && given[0].toLowerCase() === 'all' ? args : { ...args, targets: ['all'] }
    }

    /** The user's latest message: what this run answers. */
    private latestUserText (): string {
        const latest = [...this.messages].reverse().find(message => message.role === 'user')
        return String(latest?.content ?? '')
    }

    /** Names the user wrote that match no open terminal. */
    private userNamedButNotOpen (lookups: string[]): string[] {
        const candidates = this.terminalMatchCandidates()
        const userText = this.userTextForTargets()
        return lookups.filter(lookup => matchTerminalTarget(lookup, candidates).kind === 'none' && userNamedTarget(lookup, userText))
    }

    private selectedTargetForUnknownName (lookups: string[]): TerminalTarget | undefined {
        if (lookups.length !== 1 || matchTerminalTarget(lookups[0], this.terminalMatchCandidates()).kind !== 'none') {
            return undefined
        }
        if (userNamedTarget(lookups[0], this.userTextForTargets())) {
            return undefined
        }
        const selected = this.terminalTargets.find(target => target.id === this.activeTerminalId)
        return selected?.tab.session?.open ? selected : undefined
    }

    /** Allowlisted (low-risk) agent commands run without a dialog. */
    private agentAutoRunsSafeCommands (): boolean {
        return canAutoRunCommand({
            autoRunSafeCommands: this.agentForm.autoRunSafeCommands,
            allowCommandRun: this.networkForm.allowCommandRun,
            dryRunCommandMode: this.networkForm.dryRunCommandMode,
            risk: 'low',
        })
    }

    private buildNetworkContext (redactor?: (value: string) => string): string {
        const lines: string[] = []
        const deviceLabel = this.networkForm.deviceLabel.trim()
        if (deviceLabel) {
            lines.push(`Device: ${deviceLabel}`)
        }
        const osVersion = this.networkForm.osVersion.trim()
        if (osVersion) {
            lines.push(`OS: ${osVersion}`)
        }
        const site = this.networkForm.site.trim()
        if (site) {
            lines.push(`Site: ${site}`)
        }
        const role = this.networkForm.role.trim()
        if (role) {
            lines.push(`Role: ${role}`)
        }
        lines.push(`Variant: ${this.getVariantLabel(this.networkForm.variant)}`)
        if (this.parsedSummary.trim().length) {
            lines.push('Parsed facts:')
            lines.push(this.parsedSummary.trim())
        }
        if (this.networkForm.includeLastOutput && this.terminalOutput.trim().length) {
            lines.push('Recent terminal output:')
            lines.push(this.terminalOutput.trim())
        }
        const context = lines.length ? `Context:\n${lines.join('\n')}` : ''
        return redactor ? redactor(context) : context
    }

    private getVendorLabel (vendor: DeviceVendor): string {
        return DEVICE_VENDORS.find(option => option.id === vendor)?.label ?? vendor
    }

    private getVariantLabel (variant: DeviceVariant): string {
        // Any vendor's: a terminal's detected type can differ from the setting's vendor.
        const options = Object.values(DEVICE_VARIANTS).flat()
        return options.find(option => option.id === variant)?.label ?? variant
    }

    private parseSuggestedCommands (content: string): SuggestedCommand[] {
        if (!this.networkForm.enabled) {
            return []
        }
        const seen = new Set<string>()
        const cards: SuggestedCommand[] = []
        const lines = extractSuggestedCommandLines(content, value => this.looksLikeCommand(value))
        for (const line of lines.flatMap(item => this.commandsInSuggestedLine(item))) {
            const command = cleanModelCommand(this.stripInlineDescription(this.stripWrappingQuotes(line)))
            if (!command || seen.has(command)) {
                continue
            }
            seen.add(command)
            const check = this.checkCommandSafety(command)
            cards.push({
                id: generateId(),
                command,
                safe: check.safe,
                risk: check.risk,
                reason: check.reason,
            })
        }
        return cards
    }

    /**
     * The commands in one suggested line: one, or each code span of a line
     * like "`a` and `b`, each run twice". Spans that aren't commands (an
     * interface name) are dropped unless none of them look like one.
     */
    private commandsInSuggestedLine (line: string): string[] {
        const parts = splitCodeSpanCommands(line)
        if (parts.length < 2) {
            return parts
        }
        const commands = parts.filter(part => this.looksLikeCommand(part))
        return commands.length ? commands : parts
    }

    /**
     * LLM-suggested commands often land annotated like
     *   `show version (to check the device's operating system and version)`
     * or `show version - check firmware`. The parenthetical/dash tail is a
     * human description, not shell input - sending it to a Junos CLI
     * produces a wall of `syntax error, expecting <command>`. Strip a
     * trailing natural-language description, but keep anything that
     * contains shell metachars so we don't mangle e.g.
     * `grep -E "(foo|bar)" file`.
     */
    private stripInlineDescription (value: string): string {
        let cleaned = value.trim()
        // Trailing "( description )" - only strip if the inside has a space
        // and no shell metachars that would hint at a real argument.
        const paren = cleaned.endsWith(')') ? cleaned.lastIndexOf('(') : -1
        const inside = cleaned.slice(paren + 1, -1)
        if (paren > 0 && /\s/.test(cleaned[paren - 1]) && inside.includes(' ') && inside.length > 1 && !/[)|&;$<>`"']/.test(inside)) {
            cleaned = cleaned.slice(0, paren).trim()
        }
        // Trailing " - description" / " — description" / " – description"
        // (require space-dash-space so flags like `--foo` and `-x` survive).
        const dash = cleaned.slice(cleaned.lastIndexOf('\n') + 1).search(/ [-—–]\s/)
        const description = dash < 0 ? '' : cleaned.slice(cleaned.lastIndexOf('\n') + 1 + dash)
        if (description && !/[|&;$<>`"']/.test(description)) {
            cleaned = cleaned.slice(0, -description.length).trim()
        }
        return cleaned
    }

    private normalizeCommand (value: string): string {
        let normalized = value.toLowerCase().trim()
        if (!normalized.length) {
            return normalized
        }
        normalized = trimBothOf(normalized, /`/).trim()
        normalized = normalized.replace(/^(command|cmd|run|execute)\s*[:=-]?\s+/, '')
        const promptMatch = /^[^\s]+[>#]\s*/.exec(normalized)
        if (promptMatch) {
            normalized = normalized.slice(promptMatch[0].length).trim()
        } else {
            normalized = normalized.replace(/^[$>#]\s+/, '')
        }
        return normalized
    }

    private stripWrappingQuotes (value: string): string {
        let trimmed = value.trim()
        const pairs: [string, string][] = [
            ['"', '"'],
            ['\'', '\''],
            ['`', '`'],
            ['“', '”'],
            ['‘', '’'],
        ]
        for (const [start, end] of pairs) {
            if (trimmed.length >= 2 && trimmed.startsWith(start) && trimmed.endsWith(end)) {
                trimmed = trimmed.slice(start.length, -end.length).trim()
                break
            }
        }
        return trimmed
    }

    private looksLikeCommand (value: string): boolean {
        const normalized = this.normalizeCommand(value)
        if (normalized.startsWith('cli -c')) {
            return normalized.includes('show ')
        }
        return matchesAllowedPrefix(normalized, this.getAllowlistForVariant(this.networkForm.variant))
    }

    private checkCommandSafety (command: string): CommandSafetyVerdict {
        return checkCommandSafetyForPrefixes(command, this.getAllowlistForVariant(this.networkForm.variant))
    }

    private refreshAllowlistText (): void {
        const list = this.getAllowlistForVariant(this.networkForm.variant)
        this.allowlistText = list.join('\n')
    }

    private getAllowlistForVariant (variant: DeviceVariant): string[] {
        const stored = this.networkForm.allowlistByVariant[variant]
        if (stored?.length) {
            return stored
        }
        return SAFE_COMMAND_PREFIXES[variant] ?? []
    }

    private setAllowlistForVariant (variant: DeviceVariant, list: string[]): void {
        if (!this.networkForm.allowlistByVariant) {
            this.networkForm.allowlistByVariant = {}
        }
        if (!list.length) {
            delete this.networkForm.allowlistByVariant[variant]
            return
        }
        this.networkForm.allowlistByVariant[variant] = list
    }

    insertRunbook (pack: RunbookPack): void {
        const content = this.formatRunbookForChat(pack)
        this.draft = this.draft ? `${this.draft}\n\n${content}` : content
        if (this.draftInputRef?.nativeElement) {
            this.draftInputRef.nativeElement.value = this.draft
        }
    }

    async copyRunbook (pack: RunbookPack): Promise<void> {
        this.platform.setClipboard({ text: this.formatRunbookForClipboard(pack) })
        this.notifications.notice('Runbook copied to clipboard')
    }

    async runRunbookPack (pack: RunbookPack): Promise<void> {
        if (!this.networkForm.allowCommandRun) {
            this.notifications.error('Runbook execution is disabled')
            return
        }
        if (this.runningRunbookId) {
            this.notifications.notice('Another runbook is running')
            return
        }
        const terminal = this.getTerminalForRun()
        if (!terminal) {
            this.notifications.error('No terminal selected. Open a terminal tab or pick one in settings.')
            return
        }
        if (!terminal.session?.open) {
            this.notifications.error('Selected terminal is not connected')
            return
        }
        if (this.networkForm.dryRunCommandMode) {
            // Dry run: hand over the commands instead of sending them.
            this.platform.setClipboard({ text: pack.commands.join('\n') })
            this.addActivity('info', `Dry run only: runbook ${pack.label}`, `${pack.commands.length} command(s) copied`)
            this.notifications.notice('Dry-run mode enabled: runbook commands copied, not executed')
            return
        }
        if (!await this.ensureTerminalOutput(terminal)) {
            this.notifications.error(heldOutputMessage(terminal.title || 'The terminal'))
            return
        }
        this.runningRunbookId = pack.id
        this.runbookOutputBuffer = ''
        this.runbookOutputTruncated = false
        this.addActivity('runbook', `Runbook started: ${pack.label}`, `Terminal: ${terminal.title || 'Terminal'}`)

        try {
            for (const rawCommand of pack.commands) {
                // Same preparation as Run: `| no-more`, and `cli -c` at a shell prompt.
                const command = this.adaptToTerminalPrompt(this.applyPaginationBypass(rawCommand))
                const safety = this.checkCommandSafety(command)
                if (!safety.safe) {
                    this.addActivity('info', `Runbook blocked: ${command}`, safety.reason)
                    this.notifications.error(`Blocked: ${safety.reason ?? 'did not pass safety check'}`)
                    continue
                }
                const response = await this.platform.showMessageBox({
                    type: 'warning',
                    message: `Run "${pack.label}" command?`,
                    detail: `Terminal: ${terminal.title || 'unnamed'}\n\n${command}`,
                    buttons: ['Run', 'Skip', 'Cancel'],
                    defaultId: 0,
                    cancelId: 2,
                })
                if (response.response === 2) {
                    this.addActivity('info', `Runbook cancelled: ${pack.label}`, command)
                    this.notifications.notice('Runbook cancelled')
                    break
                }
                if (response.response === 1) {
                    this.addActivity('info', `Runbook skipped: ${command}`, pack.label)
                    continue
                }
                if (this.containsPlaceholder(command)) {
                    this.addActivity('info', `Runbook blocked (placeholder): ${command}`, pack.label)
                    this.notifications.error('Command contains placeholders, edit before running')
                    continue
                }
                if (!await this.confirmTypingInto(terminal, command)) {
                    this.notifications.notice('Runbook stopped: the terminal is showing a full-screen program.')
                    break
                }
                terminal.sendInput(`${command}\r`)
                this.addActivity('command', `Runbook command: ${command}`, pack.label)
            }
        } finally {
            const output = this.runbookOutputBuffer.trim()
            if (output.length) {
                this.lastRunbookOutput = output
                this.lastRunbookLabel = pack.label
                this.lastRunbookAt = Date.now()
                if (this.networkForm.autoAppendRunbookOutput) {
                    this.appendMessage('user', this.formatRunbookOutputForChat(pack.label, output, this.runbookOutputTruncated))
                }
            }
            this.addActivity('runbook', `Runbook finished: ${pack.label}`)
            this.runningRunbookId = ''
        }
    }

    /** Cards Run all executes: those that pass the safety check and aren't blocked. */
    get runAllCandidates (): SuggestedCommand[] {
        return this.suggestedCommands.filter(card => card.safe && !this.getRunBlockReason(card))
    }

    /**
     * Run every runnable suggested command in order, capturing each one's
     * output on its card, then send ONE combined analysis — instead of a
     * model call per command, each re-sending the full context.
     */
    async runAllSuggestedCommands (): Promise<void> {
        if (this.runAllInProgress) {
            return
        }
        const cards = this.runAllCandidates
        if (!cards.length) {
            this.notifications.error('No runnable suggested commands')
            return
        }
        if (!this.networkForm.allowCommandRun) {
            this.notifications.error('Blocked: "Allow command run" is off in settings (Network Context card).')
            return
        }
        const prepare = (card: SuggestedCommand): string =>
            this.adaptToTerminalPrompt(this.applyPaginationBypass(this.stripInlineDescription(this.stripWrappingQuotes(card.command))))
        if (this.networkForm.dryRunCommandMode) {
            const commands = cards.map(prepare)
            this.platform.setClipboard({ text: commands.join('\n') })
            this.addActivity('info', `Dry run only: Run all (${commands.length})`, 'Commands copied')
            this.notifications.notice('Dry-run mode enabled: commands copied, not executed')
            return
        }
        const terminal = this.getTerminalForRun()
        if (!terminal) {
            this.notifications.error('No terminal selected. Open or pick a terminal tab from the header picker, then retry.')
            return
        }
        // A terminal restored at start-up and not opened since is shown once first.
        if (!terminal.session?.open || !await this.ensureTerminalOutput(terminal)) {
            this.notifications.error(terminal.session?.open ? heldOutputMessage(terminal.title || 'The terminal') : `Selected terminal (${terminal.title || 'unnamed'}) is not connected. Reconnect it and retry.`)
            return
        }
        // As for a single card: a multi-line card is never low risk, so it asks.
        if (this.networkForm.requireConfirmation || cards.some(card => card.risk !== 'low')) {
            const response = await this.platform.showMessageBox({
                type: 'warning',
                message: `Run ${cards.length} commands in the selected terminal?`,
                detail: [
                    `Terminal: ${this.describeTerminalTab(terminal)}`,
                    'Each runs after the previous one finishes; one analysis at the end.',
                    '',
                    ...cards.map(card => card.command),
                ].join('\n'),
                buttons: ['Cancel', 'Run all'],
                defaultId: 0,
                cancelId: 0,
            })
            if (response.response !== 1) {
                this.notifications.notice('Run all cancelled.')
                return
            }
        }

        this.clearPendingCommandAnalysis()
        this.runAllInProgress = true
        this.runAllStopRequested = false
        this.runAllUnanswered = false
        this.runAllDone = 0
        this.runAllTotal = cards.length
        for (const card of cards) {
            card.status = undefined
            card.output = undefined
            card.outputOpen = false
        }
        const results: BatchCommandResult[] = []
        this.addActivity('command', `Run all: ${cards.length} commands`, `Terminal: ${terminal.title || 'Terminal'}`)
        // Capture from the terminal the commands go to, not whichever one is
        // active — focusing another terminal mid-run must not break it.
        const cleaner = new TerminalTextCleaner()
        const captureSubscription = terminal.output$.subscribe(data => {
            const cleaned = cleaner.push(data)
            if (cleaned && this.runAllCapture) {
                this.runAllCapture.output = appendCapped(this.runAllCapture.output, cleaned, COMMAND_OUTPUT_MAX_CHARS)
                this.runAllCapture.lastDataAt = Date.now()
            }
        })
        try {
            for (const card of cards) {
                const skipped = this.runAllSkipReason(terminal)
                if (skipped !== undefined) {
                    this.skipRunAllCard(card, results, skipped)
                    continue
                }
                const command = prepare(card)
                // A command earlier in the run can open one (less, top…), too.
                if (!await this.confirmTypingInto(terminal, command)) {
                    card.status = 'skipped'
                    results.push({ command, output: '', status: 'skipped' })
                    this.runAllStopRequested = true
                    continue
                }
                card.status = 'running'
                const startedAt = Date.now()
                this.runAllCapture = { output: '', lastDataAt: startedAt, startedAt, command, promptBefore: this.atPrompt(terminal) }
                try {
                    terminal.sendInput(terminalInput(command, process.platform))
                } catch (err) {
                    card.status = 'failed'
                    card.output = String((err as Error | undefined)?.message ?? err)
                    results.push({ command, output: '', status: 'failed' })
                    // The terminal is gone; skip the rest.
                    this.runAllStopRequested = true
                    continue
                }
                this.addActivity('command', `Run all: ${command}`, `Terminal: ${terminal.title || 'Terminal'}`)
                const status = await this.waitForRunAllCommand(terminal, card)
                const output = cleanCapturedOutput(this.runAllCapture.output, command)
                this.runAllCapture = null
                card.output = status === 'no-response' ? `Nothing came back from ${terminal.title || 'the terminal'}, not even the echo of the command.` : output
                // Shown as failed: a shell on this computer rejected a device command.
                card.status = status === 'done' && shellRejectedCommand(command, output) ? 'failed' : status
                results.push({ command, output, status })
                this.runAllDone += 1
            }
        } finally {
            captureSubscription.unsubscribe()
            this.runAllCapture = null
            this.runAllInProgress = false
        }
        this.runAllAnalysisPending = true
        try {
            await this.analyzeRunAllResults(results, terminal.title || 'the terminal', describeRunTarget(terminal.title || ''))
        } finally {
            this.runAllAnalysisPending = false
        }
        this.applyPendingConversationSwitch()
    }

    stopRunAll (): void {
        this.runAllStopRequested = true
    }

    toggleSuggestionOutput (card: SuggestedCommand): void {
        card.outputOpen = !card.outputOpen
    }

    /** Why the next Run-all command isn't sent ('' once stopped), or undefined to send it. */
    private runAllSkipReason (terminal: BaseTerminalTabComponent<any>): string | undefined {
        if (this.runAllStopRequested || this.tabClosed) {
            return ''
        }
        if (this.runAllUnanswered) {
            return `Not sent: ${terminal.title || 'the terminal'} didn't answer the previous command`
        }
        // An earlier command still running: this one would be its input.
        const running = this.terminalBusyWith(terminal)
        return running === undefined ? undefined : `Not sent: the terminal is still running ${running}`
    }

    private skipRunAllCard (card: SuggestedCommand, results: BatchCommandResult[], reason: string): void {
        card.status = 'skipped'
        card.output = reason || undefined
        results.push({ command: card.command, output: reason, status: 'skipped' })
    }

    /**
     * Wait for the current Run-all command's output to settle. False on
     * timeout, Stop, or tab close; the command may then still be running.
     */
    private async waitForRunAllCommand (terminal: BaseTerminalTabComponent<any>, card: SuggestedCommand): Promise<BatchCommandStatus> {
        const command = this.runAllCapture?.command ?? ''
        while (!this.tabClosed && !this.runAllStopRequested) {
            await this.delay(150)
            const capture = this.runAllCapture
            if (!capture) {
                return 'timeout'
            }
            const now = Date.now()
            const state = { output: capture.output, msSinceLastData: now - capture.lastDataAt, msSinceStart: now - capture.startedAt, command: capture.command, promptBefore: capture.promptBefore }
            card.elapsedS = Math.floor(state.msSinceStart / 1000)
            // Nothing reached a shell, so nothing is running there: don't lock the terminal.
            if (noResponse(state)) {
                this.runAllUnanswered = true
                return 'no-response'
            }
            if (commandFinished(state, RUN_ALL_WAIT)) {
                if (state.msSinceStart < RUN_ALL_WAIT.maxMs) {
                    return 'done'
                }
                break
            }
        }
        this.markStillRunning(terminal, command)
        return 'timeout'
    }

    private async analyzeRunAllResults (results: BatchCommandResult[], terminal: string, where: string): Promise<void> {
        if (this.runAllStopRequested || this.tabClosed) {
            this.addActivity('info', 'Run all stopped; no analysis sent.')
            return
        }
        // Device commands typed into this computer's shell: say so here
        // rather than paying for a model reply that says the same.
        if (batchRejectedByShell(results)) {
            this.reportRunAllInShell(results, terminal)
            return
        }
        // Nothing to analyse: say why here, instead of asking the model.
        if (!batchHasOutput(results)) {
            this.reportRunAllWithoutOutput(results, terminal)
            return
        }
        if (!this.networkForm.autoTroubleshootAfterCommand) {
            return
        }
        // A reply may still be streaming; wait for it before sending.
        const waitStart = Date.now()
        while (this.sending && Date.now() - waitStart < COMMAND_ANALYSIS_MAX_WAIT_MS) {
            await this.delay(500)
        }
        if (this.sending) {
            this.addActivity('info', 'Run all analysis skipped: a reply was still in progress.')
            return
        }
        this.addActivity('summary', `Analyze Run all output (${results.length} commands)`)
        await this.sendPrompt(buildBatchAnalysisPrompt(results, {
            maxCharsPerCommand: COMMAND_OUTPUT_MAX_CHARS,
            maxTotalChars: RUN_ALL_ANALYSIS_MAX_CHARS,
            where,
        }))
    }

    private reportRunAllInShell (results: BatchCommandResult[], terminal: string): void {
        const sent = results.filter(result => result.status !== 'skipped' && result.status !== 'failed')
        const firstLine = sent[0]?.output.split('\n').find(line => line.trim())?.trim() ?? ''
        const message = `${sent.length === 1 ? 'The command' : `None of the ${sent.length} commands`} reached a device: ${terminal} is a shell on this computer, and it ${sent.length === 1 ? 'doesn\'t know it' : 'doesn\'t know them'}${firstLine ? ` (${firstLine})` : ''}. Pick the device's terminal in the header, then run ${sent.length === 1 ? 'it' : 'them'} again.`
        this.addActivity('info', 'Run all: commands went to a local shell', message)
        // Resending the question wouldn't help: the terminal was wrong.
        this.appendMessage('error', message, { noRetry: true })
        this.notifications.error(message)
    }

    private reportRunAllWithoutOutput (results: BatchCommandResult[], terminal: string): void {
        const busy = results.find(result => result.status === 'skipped' && result.output.trim().startsWith('Not sent: the terminal is still running'))
        const message = results.some(result => result.status === 'no-response')
            ? `Nothing came back from ${terminal}, not even the echo of the command. Its connection has probably dropped: press Enter in that tab, or reconnect it, then run again.`
            : busy
                ? `Nothing was sent: ${busy.output.trim().replace(/^Not sent: /, '')}. Press Ctrl+C in that tab (or wait for it to end), then run again.`
                : 'Run all captured no output, so there is nothing to analyse.'
        this.addActivity('info', 'Run all: nothing to analyse', message)
        this.notifications.notice(message)
    }

    async runQuickAction (action: QuickAction): Promise<void> {
        if (this.containsPlaceholder(action.command)) {
            this.notifications.error('Command contains placeholders, edit before running')
            return
        }
        await this.runSuggestedCommand(action.command, true, `Quick action: ${action.label}`)
    }

    toggleQuickActionPinned (action: QuickAction): void {
        const ids = this.getPinnedActionIds(this.networkForm.variant)
        const next = ids.includes(action.id)
            ? ids.filter(id => id !== action.id)
            : [...ids, action.id]
        this.setPinnedActionIds(this.networkForm.variant, next)
        this.refreshPinnedQuickActions()
    }

    isQuickActionPinned (action: QuickAction): boolean {
        return this.getPinnedActionIds(this.networkForm.variant).includes(action.id)
    }

    async summarizeLastRun (): Promise<void> {
        if (this.sending) {
            this.notifications.notice('Wait for the current response to finish')
            return
        }
        if (!this.lastRunbookOutput.trim().length) {
            this.notifications.notice('No runbook output captured yet')
            return
        }
        const label = this.lastRunbookLabel || 'runbook'
        this.addActivity('summary', `Summarize runbook: ${label}`)
        const note = this.runbookOutputTruncated
            ? 'Note: output is truncated to the most recent data.'
            : ''
        const prompt = [
            `Summarize the last runbook output (${label}).`,
            'Focus on anomalies, likely root cause, and next steps.',
            note,
            '',
            this.lastRunbookOutput.trim(),
        ].filter(Boolean).join('\n')

        await this.sendPrompt(prompt)
    }

    async summarizeParsedFacts (): Promise<void> {
        if (this.sending) {
            this.notifications.notice('Wait for the current response to finish')
            return
        }
        if (!this.parsedSummary.trim().length) {
            this.notifications.notice('No parsed facts available yet')
            return
        }
        this.addActivity('summary', 'Summarize parsed facts')
        const prompt = [
            'Summarize the parsed network facts below.',
            'Highlight anomalies, risks, and recommended next checks.',
            '',
            this.parsedSummary.trim(),
        ].join('\n')
        await this.sendPrompt(prompt)
    }

    async summarizeSessionLog (): Promise<void> {
        if (this.sending || this.summarizingLog) {
            this.notifications.notice('Wait for the current response to finish')
            return
        }
        const logPath = this.activeSessionLogPath
        if (!this.activeTerminal || !logPath) {
            this.notifications.error('No session log found for the active terminal. Enable session logging and try again.')
            return
        }
        this.summarizingLog = true
        try {
            const { content, truncated, size } = await this.readSessionLogContent(logPath)
            const cleaned = this.stripAnsi(content).trim()
            if (!cleaned.length) {
                this.notifications.notice('Session log is empty')
                return
            }

            const note = truncated
                ? `Log truncated to the last ${this.formatBytes(SESSION_LOG_SUMMARY_MAX_BYTES)} of ${this.formatBytes(size)}.`
                : ''
            const prompt = [
                `Summarize the current session log (${path.basename(logPath)}).`,
                'Highlight key commands, errors, warnings, and recommended next steps. Keep it concise.',
                note,
                '',
                cleaned,
            ].filter(Boolean).join('\n')

            this.addActivity('summary', 'Summarize session log', path.basename(logPath))
            await this.sendPrompt(prompt)
        } catch (error) {
            const code = (error as { code?: string } | undefined)?.code
            const message = code === 'ENOENT'
                ? 'Session log file not found. Start logging and try again.'
                : 'Failed to read session log for summary'
            this.notifications.error(message)
        } finally {
            this.summarizingLog = false
        }
    }

    private formatRunbookForChat (pack: RunbookPack): string {
        const lines = pack.commands.map(command => `- ${command}`)
        const sections = [`Runbook: ${pack.label}`]
        if (pack.notes?.trim().length) {
            sections.push(pack.notes.trim())
        }
        sections.push(`Commands:\n${lines.join('\n')}`)
        return sections.join('\n\n')
    }

    private formatRunbookForClipboard (pack: RunbookPack): string {
        return pack.commands.join('\n')
    }

    private async readSessionLogContent (logPath: string): Promise<{ content: string, truncated: boolean, size: number }> {
        const stats = await fs.stat(logPath)
        if (!stats.isFile()) {
            throw new Error('Session log is not a file')
        }
        const { size } = stats
        if (size <= SESSION_LOG_SUMMARY_MAX_BYTES) {
            const content = await fs.readFile(logPath, 'utf-8')
            return { content, truncated: false, size }
        }

        const handle = await fs.open(logPath, 'r')
        try {
            const start = Math.max(0, size - SESSION_LOG_SUMMARY_MAX_BYTES)
            const length = Math.min(SESSION_LOG_SUMMARY_MAX_BYTES, size)
            const buffer = Buffer.alloc(length)
            const { bytesRead } = await handle.read(buffer, 0, length, start)
            const content = buffer.slice(0, bytesRead).toString('utf-8')
            return { content, truncated: true, size }
        } finally {
            await handle.close()
        }
    }

    private formatRunbookOutputForChat (label: string, output: string, truncated: boolean): string {
        const suffix = truncated ? '\n\n(Output truncated to most recent data.)' : ''
        return `Runbook output (${label}):\n${output}${suffix}`
    }

    private containsPlaceholder (command: string): boolean {
        const open = command.search(/<[^>]/)
        return open >= 0 && command.includes('>', open + 2)
    }

    private appendRunbookOutput (data: string): void {
        this.runbookOutputBuffer = `${this.runbookOutputBuffer}${data}`
        if (this.runbookOutputBuffer.length > RUNBOOK_OUTPUT_MAX_CHARS) {
            this.runbookOutputBuffer = this.runbookOutputBuffer.slice(-RUNBOOK_OUTPUT_MAX_CHARS)
            this.runbookOutputTruncated = true
        }
    }

    private queueCommandAnalysis (command: string): void {
        if (!this.networkForm.enabled || !this.networkForm.autoTroubleshootAfterCommand) {
            return
        }
        this.pendingCommandAnalysis = {
            command,
            output: '',
            startedAt: Date.now(),
        }
        this.schedulePendingCommandAnalysis()
    }

    private schedulePendingCommandAnalysis (): void {
        if (!this.pendingCommandAnalysis) {
            return
        }
        if (this.commandAnalysisTimeout) {
            window.clearTimeout(this.commandAnalysisTimeout)
        }
        this.commandAnalysisTimeout = window.setTimeout(() => {
            this.commandAnalysisTimeout = undefined
            void this.runPendingCommandAnalysis()
        }, COMMAND_ANALYSIS_DEBOUNCE_MS)
    }

    private clearPendingCommandAnalysis (): void {
        if (this.commandAnalysisTimeout) {
            window.clearTimeout(this.commandAnalysisTimeout)
            this.commandAnalysisTimeout = undefined
        }
        this.pendingCommandAnalysis = undefined
    }

    private async runPendingCommandAnalysis (): Promise<void> {
        const pending = this.pendingCommandAnalysis
        if (!pending) {
            return
        }
        if (this.sending) {
            if (Date.now() - pending.startedAt < COMMAND_ANALYSIS_MAX_WAIT_MS) {
                this.schedulePendingCommandAnalysis()
            } else {
                this.clearPendingCommandAnalysis()
            }
            return
        }
        const output = pending.output.trim()
        if (!output.length && Date.now() - pending.startedAt < COMMAND_ANALYSIS_MAX_WAIT_MS) {
            this.schedulePendingCommandAnalysis()
            return
        }
        this.pendingCommandAnalysis = undefined
        // Skip entirely when the command produced no output within the
        // window. Previous behaviour was to fire "Analyze latest output
        // from: <command>" + "No command-specific output captured. Use
        // recent terminal context instead." — which named a specific
        // command and then handed the model stale context from an
        // earlier command, so the model answered about the wrong thing.
        // If the user wants a generic summary of the current buffer,
        // they can click the "Summarize output" quick action.
        if (!output.trim().length) {
            this.addActivity('info', `No output captured for ${pending.command}; skipping auto-analysis.`)
            return
        }
        this.addActivity('summary', `Analyze command output: ${pending.command}`)
        const prompt = this.buildCommandAnalysisPrompt(pending.command, output)
        await this.sendPrompt(prompt)
    }

    private buildCommandAnalysisPrompt (command: string, output: string): string {
        const lines = [
            `Analyze the latest output from: ${command}.`,
            'Call out likely root cause, evidence, and next steps.',
        ]
        if (output.trim().length) {
            lines.push('', 'Command output:', output.trim())
        } else {
            lines.push('', 'No command-specific output captured. Use recent terminal context instead.')
        }
        return lines.join('\n')
    }

    toggleRedactionPreview (): void {
        this.redactionPreviewVisible = !this.redactionPreviewVisible
        if (this.redactionPreviewVisible) {
            this.updateRedactionPreview()
        }
    }

    updateRedactionPreview (): void {
        const base = this.buildEffectiveSystemPrompt(this.profileForm.systemPrompt)
        // Same redactor the request path uses, so the preview matches what is sent.
        const redactor = this.getRedactor(this.getEffectiveSettings())
        this.redactionPreview = redactor ? redactor(base) : base
    }

    /**
     * Classify an endpoint's trust tier for UI badges:
     *   local  - localhost / 127.0.0.1 (Ollama, llama.cpp, LM Studio)
     *   cloud  - a known branded cloud provider (openai, anthropic, gemini)
     *   custom - a non-local URL we don't recognize
     * Used to decide (a) whether to run the secret scrubber and (b)
     * which trust chip to show on each message.
     */
    private classifyProviderTrust (settings: EffectiveChatSettings): MessageTrust['kind'] {
        if (this.isLocalEndpoint(settings.baseUrl)) {
            return 'local'
        }
        const provider = String(settings.provider || '').toLowerCase()
        if (provider === 'openai' || provider === 'anthropic' || provider === 'gemini' || provider === 'google') {
            return 'cloud'
        }
        return 'custom'
    }

    private getBaseUrlHost (baseUrl: string): string | undefined {
        try {
            return new URL(baseUrl).hostname || undefined
        } catch {
            return undefined
        }
    }

    private buildAssistantTrust (settings: EffectiveChatSettings): MessageTrust {
        return {
            kind: this.classifyProviderTrust(settings),
            provider: settings.provider,
            providerLabel: settings.providerLabel,
            model: shownModelName(settings.provider, settings.model, this.selfHostedChatModel),
            host: this.getBaseUrlHost(settings.baseUrl),
        }
    }

    private buildUserTrust (
        settings: EffectiveChatSettings,
        scrub: Exclude<Awaited<ReturnType<ChatTabComponent['maybeScrubBeforeSend']>>, 'cancelled'>,
    ): MessageTrust | undefined {
        const kind = this.classifyProviderTrust(settings)
        if (!scrub.matches.length && kind === 'local') {
            // Local + no scrubber ran - keep history clean, no badge needed.
            return undefined
        }
        return {
            kind,
            provider: settings.provider,
            providerLabel: settings.providerLabel,
            host: this.getBaseUrlHost(settings.baseUrl),
            scrubbed: scrub.choice === 'redacted' && scrub.matches.length > 0,
            scrubbedCount: scrub.choice === 'redacted' ? scrub.matches.length : 0,
            sentUnscrubbed: scrub.choice === 'kept' && scrub.matches.length > 0,
        }
    }

    /**
     * Scan the outbound prompt for secrets and, for cloud/custom
     * endpoints, ask the user how to handle any matches. Local
     * endpoints bypass scanning entirely - we trust localhost.
     *
     * Returns:
     *   'cancelled' - user aborted; caller returns without sending
     *   { outbound, matches, choice } - what to send (possibly redacted)
     *     and the trust-metadata inputs for both messages
     */
    private async maybeScrubBeforeSend (
        prompt: string,
        settings: EffectiveChatSettings,
    ): Promise<'cancelled' | { outbound: string, matches: SecretMatch[], choice: 'redacted' | 'kept' | 'none' }> {
        const kind = this.classifyProviderTrust(settings)
        if (kind === 'local') {
            return { outbound: prompt, matches: [], choice: 'none' }
        }
        const matches = detectSecrets(prompt)
        if (!matches.length) {
            return { outbound: prompt, matches: [], choice: 'none' }
        }
        const host = this.getBaseUrlHost(settings.baseUrl) || settings.baseUrl
        const summary = summarizeMatches(matches)
        const previewLines = matches.slice(0, 5).map(m => `  * ${m.label}: ${m.preview}`)
        const moreCount = matches.length - previewLines.length
        if (moreCount > 0) {
            previewLines.push(`  * ...and ${moreCount} more`)
        }
        const response = await this.platform.showMessageBox({
            type: 'warning',
            message: `Possible secrets detected (${summary})`,
            detail: [
                `You're about to send a message to ${settings.providerLabel || settings.provider} (${host}).`,
                'It appears to contain sensitive values:',
                '',
                ...previewLines,
                '',
                // Someone typing a device password for the AI to log in with
                // is the usual case; say where it actually goes.
                ...matches.some(match => PASSWORD_KINDS.has(match.kind))
                    ? ['If this is a login: MCP servers log in with their own settings (Settings → MCP), never with a password typed here.', '']
                    : [],
                'Redact them before sending?',
            ].join('\n'),
            buttons: ['Redact & send', 'Send as-is', 'Cancel'],
            defaultId: 0,
            cancelId: 2,
        })
        if (response.response === 2) {
            this.notifications.notice('Send cancelled.')
            return 'cancelled'
        }
        if (response.response === 0) {
            const { redacted } = redactSecrets(prompt, matches)
            this.notifications.notice(`Redacted ${matches.length} secret${matches.length === 1 ? '' : 's'} before sending.`)
            return { outbound: redacted, matches, choice: 'redacted' }
        }
        // Send as-is
        this.notifications.notice('Sending with secrets un-redacted. Trust badge marked.')
        return { outbound: prompt, matches, choice: 'kept' }
    }

    /**
     * Classify a reply as a bare confirmation ("yea", "yes", "go",
     * "do it", "run it", "sure", "ok", "please", 1-3 words total,
     * no new information). We use this to catch the "user confirmed
     * your plan but never actually ran the commands" case where
     * models tend to hallucinate.
     */
    private isBareConfirmation (text: string): boolean {
        const trimmed = trimEndOf(text.trim().toLowerCase(), /[.!?,;]/)
        if (!trimmed || trimmed.split(/\s+/).length > 3) { return false }
        return /^(yes|yea|yeah|yep|y|ok|okay|sure|go|do it|run it|run|please|proceed|affirmative|confirmed|k)$/.test(trimmed)
    }

    /**
     * True when the most recent assistant message explicitly asked
     * the user to run a command and paste the result — the shape that
     * tempts models to fabricate when the user just says "yea".
     */
    private lastReplyExpectsCommandOutput (): boolean {
        const lastAssistant = [...this.messages].reverse().find(message => message.role === 'assistant')
        if (!lastAssistant) { return false }
        const text = lastAssistant.content.toLowerCase()
        // Signals that the model previously staged a run-and-report
        // plan: it suggested commands, asked for paste, or outlined
        // a "next step" involving execution.
        return /\b(paste|share|run|execute)\b/.test(text)
            && /\b(output|result|back|here|command)\b/.test(text)
    }

    private async sendPrompt (prompt: string): Promise<void> {
        this.clearPendingCommandAnalysis()
        // Undo only reaches back to before this message.
        this.chatUndo = null
        // Include what another window added to this conversation.
        this.syncConversationFromStore()

        // "/help <question>": answered from the user guide, not about the devices.
        const helpQuestion = parseHelpCommand(prompt)
        if (helpQuestion !== null) {
            await this.answerHelpQuestion(prompt, helpQuestion)
            return
        }

        // Deterministic hallucination guard. If the user said just
        // "yea"/"yes"/"go" AND the last assistant message asked them
        // to run commands AND no new terminal output has arrived
        // since that message, do NOT call the model. It would fill
        // in plausible-looking analysis for commands that never ran.
        // Instead, surface a clear "no output yet" message as the
        // assistant reply.
        if (this.isBareConfirmation(prompt)
            && !(this.agentForm.enabled && this.agentModeSupported)
            && this.lastReplyExpectsCommandOutput()
            && this.terminalOutputReceived === this.terminalOutputReceivedAtLastReply) {
            this.appendMessage('user', prompt)
            this.appendMessage(
                'assistant',
                'I don\'t have that output yet — please run the command(s) above and share the result (or paste the output). I\'ll analyse once I can see real data.',
            )
            return
        }

        const settings = this.getEffectiveSettings()
        const assistantTrust = this.buildAssistantTrust(settings)
        this.turnUsage = undefined
        // fetchPayload clears activeRequestAbortReason before returning, so
        // Stop is detected by its counter instead.
        const stopsAtStart = this.stopRequestCount

        // Connect/disconnect commands are handled on this machine and never
        // reach the provider: skip the scrub dialog, give the handlers the
        // original text (it may carry the SSH password), and store/show it
        // with the password masked.
        const localIntent = !!this.getDisconnectProtocol(prompt) || !!this.getConnectionProtocol(prompt)

        // Second deterministic guard: a command typed into the chat
        // ("show interface counters") while agent mode can't run it.
        // Nothing would run it, and small models answer with invented
        // output despite the prompt's rules. Say so, and offer the
        // command as a card the user can run, without calling the model.
        if (!localIntent
            && !(this.agentForm.enabled && this.agentModeSupported)
            && isTypedCommand(prompt, this.getAllowlistForVariant(this.networkForm.variant))) {
            this.appendMessage('user', prompt)
            this.appendMessage('assistant', agentOffCommandReply({
                command: prompt.trim(),
                agentSupported: this.agentModeSupported,
                providerLabel: settings.providerLabel,
            }))
            return
        }

        let outboundPrompt = prompt
        let userTrust: MessageTrust | undefined
        if (!localIntent) {
            // Secret-scrubber pass: for cloud providers only, scan the user
            // text for credential shapes before any of it leaves the box.
            const scrubResult = await this.maybeScrubBeforeSend(prompt, settings)
            if (scrubResult === 'cancelled') {
                return
            }
            outboundPrompt = scrubResult.outbound
            userTrust = this.buildUserTrust(settings, scrubResult)
        }

        this.appendMessage('user', localIntent ? maskTypedCredentials(prompt) : outboundPrompt, { trust: userTrust })
        this.suggestedCommands = []
        this.sending = true
        const assistantMessageId = this.appendMessage('assistant', '', {
            parseCommands: false,
            persist: false,
            trust: assistantTrust,
        })
        this.replyInProgressId = assistantMessageId
        this.scrollToBottom()

        try {
            if (await this.handleLocalDisconnectRequest(outboundPrompt)) {
                this.removeMessageById(assistantMessageId)
                return
            }
            if (await this.handleLocalConnectionRequest(outboundPrompt)) {
                this.removeMessageById(assistantMessageId)
                return
            }
            const response = await this.requestCompletion(streamChunk => {
                this.updateMessageContent(assistantMessageId, streamChunk, false)
                this.scrollToBottom()
            }, trail => {
                const target = this.messages.find(message => message.id === assistantMessageId)
                if (target) {
                    target.agentTrail = trail
                }
                this.scrollToBottom()
            })
            if (response) {
                this.updateMessageContent(assistantMessageId, response, true)
            } else {
                const partial = this.messages.find(message => message.id === assistantMessageId)
                if (partial?.content.trim().length) {
                    // Mark the salvaged partial so the user can see
                    // the response was cut short rather than finished
                    // — retry via Regenerate recovers the full one.
                    const marker = this.stopRequestCount !== stopsAtStart
                        ? '\n\n_— stopped —_'
                        : '\n\n_— response truncated (stream interrupted) —_'
                    const salvaged = partial.content.trimEnd() + marker
                    this.updateMessageContent(assistantMessageId, salvaged, true)
                } else if (partial?.agentTrail?.steps.length) {
                    // The agent already acted (commands may have run on
                    // devices) before Stop or the failure: keep that record.
                    const note = this.stopRequestCount !== stopsAtStart
                        ? '_— stopped —_'
                        : '_— the request failed before the agent finished —_'
                    this.updateMessageContent(assistantMessageId, note, true)
                } else {
                    this.removeMessageById(assistantMessageId)
                }
            }
            // Stamp the assistant message with the per-turn token
            // usage + model + provider captured from the stream, so
            // the usage/cost footer survives chat-history reloads
            // instead of only showing for the live turn (and so cost
            // estimates use the model that actually answered, not
            // whatever the user switched to since).
            // Stamp with the settings this turn was sent with — the drawer's
            // profileForm can show a different profile or ignore env overrides.
            const target = this.messages.find(message => message.id === assistantMessageId)
            if (target) {
                if (this.turnUsage) { target.usage = this.turnUsage }
                target.model = settings.model
                target.provider = settings.provider
            }
            // Snapshot the terminal-output length at reply time.
            // Used by the bare-confirmation guard on the NEXT send
            // to detect "user agreed but never ran a command".
            this.terminalOutputReceivedAtLastReply = this.terminalOutputReceived
        } finally {
            this.replyInProgressId = null
            this.sending = false
            this.activeRequestController = undefined
            this.activeRequestAbortReason = null
            this.scrollToBottom()
            this.applyPendingConversationSwitch()
        }
    }

    /** Start a /help question in the input ("Ask about NexTerm" chip). */
    startHelpQuestion (): void {
        if (!parseHelpCommand(this.draft) && !this.draft.trim()) {
            this.draft = '/help '
        } else if (parseHelpCommand(this.draft) === null) {
            this.draft = `/help ${this.draft.trim()}`
        }
        setTimeout(() => {
            const el = this.draftInputRef?.nativeElement
            if (el) {
                el.focus()
                el.selectionStart = el.selectionEnd = el.value.length
            }
        }, 0)
    }

    /** Open the user guide window at a section, scrolled to its subsection. */
    openGuideSection (source: HelpSource): void {
        try {
            ipcRenderer.send('open-help-window', source.sectionId, source.subTitle)
        } catch {
            this.notifications.error('Couldn\'t open the user guide')
        }
    }

    private helpGuide: GuideChunk[] | null = null

    private async loadHelpGuide (): Promise<GuideChunk[]> {
        if (!this.helpGuide?.length) {
            const html: unknown = await ipcRenderer.invoke('help:guide-html')
            this.helpGuide = parseGuide(typeof html === 'string' ? html : '')
        }
        return this.helpGuide
    }

    /**
     * Answer a question about NexTerm from the user guide: the best few
     * sections and the question go to the profile's model (no tools, no
     * conversation history), and the sections are listed under the answer.
     * When the guide has nothing on it, the model isn't asked.
     */
    private async answerHelpQuestion (prompt: string, question: string): Promise<void> {
        if (!question) {
            this.appendMessage('user', prompt, { help: true })
            this.appendMessage('assistant', HELP_USAGE, { help: true, parseCommands: false })
            return
        }
        let guide: GuideChunk[] = []
        try {
            guide = await this.loadHelpGuide()
        } catch (error) {
            this.appendMessage('user', prompt, { help: true })
            this.appendMessage('error', `Couldn't read the user guide: ${error instanceof Error ? error.message : String(error)}`, { noRetry: true })
            return
        }
        const picked = pickHelpExcerpts(searchGuide(guide, question))
        if (!picked.length) {
            this.appendMessage('user', prompt, { help: true })
            this.appendMessage('assistant', HELP_NOT_COVERED, { help: true, parseCommands: false })
            return
        }

        const settings = this.getEffectiveSettings()
        if (settings.apiKeyRequired && !settings.apiKey) {
            this.appendMessage('user', prompt, { help: true })
            this.appendMessage('error', missingApiKeyMessage(settings.providerLabel, getProviderDefinition(settings.provider).envPrefix))
            return
        }
        const scrubResult = await this.maybeScrubBeforeSend(question, settings)
        if (scrubResult === 'cancelled') {
            return
        }
        const outboundQuestion = scrubResult.outbound
        const sources = helpSources(picked)
        const system = helpSystemPrompt(picked.map(match => match.chunk))
        this.turnUsage = undefined
        const stopsAtStart = this.stopRequestCount
        this.appendMessage('user', `/help ${outboundQuestion}`, { help: true, trust: this.buildUserTrust(settings, scrubResult) })
        this.sending = true
        const replyId = this.appendMessage('assistant', '', { parseCommands: false, persist: false, help: true, trust: this.buildAssistantTrust(settings) })
        this.replyInProgressId = replyId
        this.scrollToBottom()

        // The provider's own request code, given the help prompt instead of the conversation.
        const registry = this.buildProviderRegistry(helpProviderDeps(this.buildProviderDeps(), system, outboundQuestion))
        const client = registry[settings.provider] ?? registry.openai
        try {
            const answer = await client.complete(settings, chunk => {
                this.updateMessageContent(replyId, chunk, false)
                this.scrollToBottom()
            })
            const partial = this.messages.find(message => message.id === replyId)?.content.trim() ?? ''
            const text = answer?.trim() ? helpAnswerText(answer) : (partial
                ? `${partial}\n\n${this.stopRequestCount !== stopsAtStart ? '_— stopped —_' : '_— response truncated (stream interrupted) —_'}`
                : '')
            if (!text) {
                this.removeMessageById(replyId)
                return
            }
            this.updateMessageContent(replyId, text, false)
            const target = this.messages.find(message => message.id === replyId)
            if (target) {
                target.helpSources = helpAnswerSources(answer ?? '', sources)
                if (this.turnUsage) { target.usage = this.turnUsage }
                target.model = settings.model
                target.provider = settings.provider
            }
            this.scheduleChatHistoryPersist()
        } finally {
            this.replyInProgressId = null
            this.sending = false
            this.activeRequestController = undefined
            this.activeRequestAbortReason = null
            this.scrollToBottom()
            this.applyPendingConversationSwitch()
        }
    }

    private async handleLocalConnectionRequest (prompt: string): Promise<boolean> {
        const protocol = this.getConnectionProtocol(prompt)
        if (!protocol) {
            return false
        }

        const credentials = protocol === 'ssh' ? this.parseSshCredentials(prompt) : {}
        const groupTarget = this.parseGroupTarget(prompt)
        if (groupTarget) {
            if (this.isReconnectIntent(prompt)) {
                return this.reconnectConnectionsByGroup(groupTarget, protocol)
            }
            return this.handleGroupConnectionRequest(groupTarget, protocol)
        }

        const hostTargets = this.parseHostTargets(prompt, protocol)
        const normalizedTargets = this.normalizeOpenTargets(hostTargets)
        if (this.isReconnectIntent(prompt) && normalizedTargets.directTargets.length) {
            return this.reconnectOrOpenHostConnections(protocol, normalizedTargets.directTargets, credentials)
        }
        if (normalizedTargets.patternTargets.length) {
            await this.openConnectionsByPattern(protocol, normalizedTargets.patternTargets)
            if (!normalizedTargets.directTargets.length && !credentials.user && !credentials.password) {
                return true
            }
        }

        const stopsBefore = this.stopRequestCount
        let targetName = normalizedTargets.directTargets.length ? null : await this.extractTargetWithLocalLlm(prompt)
        if (this.stopRequestCount !== stopsBefore) {
            this.appendMessage('assistant', 'Stopped — no connections were opened.')
            return true
        }
        if (targetName && this.isGroupPhrasePrompt(prompt)) {
            targetName = this.normalizeGroupTarget(targetName)
        }
        if (!normalizedTargets.directTargets.length && !targetName) {
            if (this.isReconnectIntent(prompt)) {
                if (this.activeTerminal?.profile?.type === protocol) {
                    return this.reconnectTerminalTabs([this.activeTerminal], protocol)
                }
                this.appendMessage('assistant', `Tell me which ${protocol.toUpperCase()} connection to reconnect. Example: "reconnect ssh connection to switch-1".`)
                return true
            }
            this.appendMessage('assistant', 'Tell me which group or profile to open. Example: "open ssh connection for device in group/profile FA_UNIT".')
            return true
        }

        if (normalizedTargets.directTargets.length || credentials.user || credentials.password) {
            const targets = normalizedTargets.directTargets.length ? normalizedTargets.directTargets : this.splitTargets(targetName ?? '')
            if (this.isReconnectIntent(prompt)) {
                return this.reconnectOrOpenHostConnections(protocol, targets, credentials)
            }
            return this.handleDirectHostConnections(protocol, targets, { credentials })
        }

        const targetPattern = targetName ? this.extractPatternTargetFromPhrase(targetName) : null
        if (targetPattern) {
            if (this.isReconnectIntent(prompt)) {
                return this.reconnectConnectionsByTargets(protocol, [targetPattern])
            }
            await this.openConnectionsByPattern(protocol, [targetPattern])
            return true
        }

        const profiles = await this.resolveProfilesForTarget(targetName ?? '')
        const matchingProfiles = profiles.filter(profile => profile.type === protocol)
        if (matchingProfiles.length) {
            if (this.isReconnectIntent(prompt)) {
                return this.reconnectConnectionsByProfiles(matchingProfiles, protocol, targetName ?? undefined)
            }
            return this.handleGroupConnectionRequest(targetName ?? '', protocol, matchingProfiles)
        }

        if (this.isReconnectIntent(prompt) && targetName) {
            return this.reconnectConnectionsByTargets(protocol, this.splitTargets(targetName))
        }
        return this.handleDirectHostConnections(protocol, this.splitTargets(targetName ?? ''), { credentials })
    }

    private async handleLocalDisconnectRequest (prompt: string): Promise<boolean> {
        const protocol = this.getDisconnectProtocol(prompt)
        if (!protocol) {
            return false
        }

        const groupTarget = this.parseGroupTarget(prompt)
        if (groupTarget) {
            return this.disconnectConnectionsByGroup(groupTarget, protocol)
        }

        const hostTargets = this.parseDisconnectTargets(prompt, protocol)
        const stopsBefore = this.stopRequestCount
        const targetName = hostTargets.length ? null : await this.extractTargetWithLocalLlm(prompt)
        // Stop aborts the extractor, which then returns null — that must not
        // fall into the "close the active tab" branch below.
        if (this.stopRequestCount !== stopsBefore) {
            this.appendMessage('assistant', 'Stopped — no connections were closed.')
            return true
        }
        if (targetName && this.isGroupPhrasePrompt(prompt)) {
            const normalized = this.normalizeGroupTarget(targetName)
            if (normalized) {
                return this.disconnectConnectionsByGroup(normalized, protocol)
            }
        }

        if (!hostTargets.length && !targetName) {
            if (this.isDisconnectAllPrompt(prompt)) {
                return this.disconnectAllConnections(protocol)
            }
            if (this.activeTerminal?.profile?.type === protocol) {
                return this.disconnectTerminalTabs([this.activeTerminal], protocol)
            }
            this.appendMessage('assistant', `Tell me which ${protocol.toUpperCase()} connection to close. Example: "close ssh connection to switch-1" or "close all ssh connections".`)
            return true
        }

        if (targetName && !hostTargets.length) {
            const profiles = await this.resolveProfilesForTarget(targetName)
            const matchingProfiles = profiles.filter(profile => profile.type === protocol)
            if (matchingProfiles.length) {
                return this.disconnectConnectionsByProfiles(matchingProfiles, protocol, targetName)
            }
        }

        const targets = hostTargets.length ? hostTargets : this.splitTargets(targetName ?? '')
        if (this.isDisconnectAllPrompt(prompt) || targets.some(target => ['*', 'all', 'everything'].includes(target.toLowerCase()))) {
            return this.disconnectAllConnections(protocol)
        }
        return this.disconnectConnectionsByTargets(protocol, targets)
    }

    private async handleGroupConnectionRequest (targetName: string, protocol: ConnectionProtocol, profilesOverride?: PartialProfile<Profile>[]): Promise<boolean> {
        const profiles = profilesOverride ?? (await this.resolveProfilesForTarget(targetName)).filter(profile => profile.type === protocol)
        if (!profiles.length) {
            const message = `No ${protocol.toUpperCase()} profiles found for "${targetName}".`
            this.appendMessage('error', message)
            this.notifications.error(message)
            return true
        }

        const { openTabs, closedProfiles } = this.partitionProfilesByOpenTabs(profiles, protocol)
        if (openTabs.length) {
            this.appendMessage('assistant', `Already connected: ${this.formatTabNames(openTabs)}`)
        }
        if (!closedProfiles.length) {
            return true
        }

        const openedList = closedProfiles.map(profile => profile.name).join(', ')
        const openingMessage = `Opening ${protocol.toUpperCase()} connection${closedProfiles.length === 1 ? '' : 's'}: ${openedList}`

        if (protocol !== 'ssh') {
            const detailLines = closedProfiles.slice(0, 10).map(profile => `- ${profile.name}`)
            if (closedProfiles.length > 10) {
                detailLines.push(`...and ${closedProfiles.length - 10} more`)
            }
            const response = await this.platform.showMessageBox({
                type: 'warning',
                message: closedProfiles.length === 1
                    ? `Open ${protocol.toUpperCase()} connection for "${closedProfiles[0].name}"?`
                    : `Open ${closedProfiles.length} ${protocol.toUpperCase()} connections for "${targetName}"?`,
                detail: detailLines.join('\n'),
                buttons: ['Open', 'Cancel'],
                defaultId: 0,
                cancelId: 1,
            })
            if (response.response !== 0) {
                this.appendMessage('assistant', `${protocol.toUpperCase()} connection request cancelled.`)
                return true
            }
        } else {
            this.appendMessage('assistant', openingMessage)
            await this.waitForAssistantResponseRender()
        }

        for (const profile of closedProfiles) {
            await this.profilesService.launchProfile(profile)
            if (protocol === 'ssh') {
                this.restoreChatFocus()
            }
        }

        if (protocol !== 'ssh') {
            this.appendMessage('assistant', openingMessage)
        }
        return true
    }

    /** Asks before opening connections the agent requested. Cancel is the default. */
    private async confirmAgentConnection (protocol: ConnectionProtocol, targets: ParsedSshHost[], credentials: ParsedSshCredentials): Promise<boolean> {
        const lines = targets.slice(0, 10).map(target => {
            const port = credentials.port ?? target.port ?? (protocol === 'ssh' ? 22 : 23)
            const user = protocol === 'ssh' ? `${credentials.user ?? target.user ?? 'root'}@` : ''
            return `${protocol === 'ssh' ? 'SSH' : 'Telnet'} ${user}${target.host}:${port}`
        })
        if (targets.length > 10) {
            lines.push(`...and ${targets.length - 10} more`)
        }
        const response = await this.platform.showMessageBox({
            type: 'warning',
            message: 'Open a connection AI Chat asked for?',
            detail: [...lines, '', 'Requested by the AI agent, not typed by you.'].join('\n'),
            buttons: ['Cancel', 'Connect'],
            defaultId: 0,
            cancelId: 0,
        })
        return response.response === 1
    }

    /**
     * Open SSH/Telnet tabs for host targets. A request from the agent is
     * confirmed first; one the user typed in their own prompt is not (Telnet
     * still asks, as before).
     */
    private async handleDirectHostConnections (protocol: ConnectionProtocol, targets: string[], request: DirectConnectionRequest): Promise<boolean> {
        const { credentials } = request
        const parsedTargets = targets
            .map(target => this.parseHostToken(target))
            .filter((target): target is ParsedSshHost => !!target)

        if (!parsedTargets.length) {
            const message = `Could not parse ${protocol.toUpperCase()} targets.`
            this.appendMessage('error', message)
            this.notifications.error(message)
            return true
        }

        const { existingTabs, missingTargets } = this.partitionTargetsByExistingTabs(protocol, parsedTargets, credentials)
        if (existingTabs.length) {
            this.appendMessage('assistant', `Already connected: ${this.formatTabNames(existingTabs)}`)
        }
        if (!missingTargets.length) {
            return true
        }

        if (protocol === 'ssh' && credentials.password && !credentials.user && parsedTargets.some(target => !target.user)) {
            const message = 'Password provided but no username found. Please include a username.'
            this.appendMessage('error', message)
            this.notifications.error(message)
            return true
        }

        if (request.requestedByAgent && !await this.confirmAgentConnection(protocol, missingTargets, credentials)) {
            this.lastConnectCancelled = true
            this.addActivity('info', 'Connection not opened: declined', missingTargets.map(target => target.host).join(', '))
            return true
        }
        if (protocol !== 'ssh' && !request.requestedByAgent) {
            const detailLines = parsedTargets.slice(0, 10).map(target => {
                const port = credentials.port ?? target.port ?? 23
                return `- ${target.host}:${port}`
            })
            if (parsedTargets.length > 10) {
                detailLines.push(`...and ${parsedTargets.length - 10} more`)
            }
            const credentialNote = credentials.user || credentials.password
                ? 'Credentials: provided (ignored for Telnet)'
                : 'Credentials: not provided'
            detailLines.push(credentialNote)

            const response = await this.platform.showMessageBox({
                type: 'warning',
                message: parsedTargets.length === 1
                    ? `Open ${protocol.toUpperCase()} connection to "${parsedTargets[0].host}"?`
                    : `Open ${parsedTargets.length} ${protocol.toUpperCase()} connections?`,
                detail: detailLines.join('\n'),
                buttons: ['Open', 'Cancel'],
                defaultId: 0,
                cancelId: 1,
            })
            if (response.response !== 0) {
                this.appendMessage('assistant', `${protocol.toUpperCase()} connection request cancelled.`)
                return true
            }
        } else if (protocol === 'ssh') {
            const openingMessage = `Opening ${protocol.toUpperCase()} connection${missingTargets.length === 1 ? '' : 's'}: ${missingTargets.map(target => target.host).join(', ')}`
            this.appendMessage('assistant', openingMessage)
            await this.waitForAssistantResponseRender()
        }

        const openedNames: string[] = []
        for (const target of missingTargets) {
            const user = credentials.user ?? target.user
            const port = credentials.port ?? target.port
            const profile = protocol === 'ssh'
                ? this.buildDirectSshProfile(target.host, user, port)
                : this.buildDirectTelnetProfile(target.host, port)

            if (protocol === 'ssh' && credentials.password) {
                const fullProfile = this.profilesService.getConfigProxyForProfile<SSHProfile>(profile)
                await this.passwordStorage.savePassword(fullProfile, credentials.password, user)
            }

            await this.profilesService.launchProfile(profile)
            if (protocol === 'ssh') {
                this.restoreChatFocus()
            }
            openedNames.push(profile.name ?? target.host)
        }

        if (protocol !== 'ssh') {
            this.appendMessage('assistant', `Opening ${protocol.toUpperCase()} connection${openedNames.length === 1 ? '' : 's'}: ${openedNames.join(', ')}`)
        }
        return true
    }

    private async disconnectConnectionsByGroup (targetName: string, protocol: ConnectionProtocol): Promise<boolean> {
        const profiles = (await this.resolveProfilesForTarget(targetName)).filter(profile => profile.type === protocol)
        if (!profiles.length) {
            const message = `No ${protocol.toUpperCase()} profiles found for "${targetName}".`
            this.appendMessage('error', message)
            this.notifications.error(message)
            return true
        }
        return this.disconnectConnectionsByProfiles(profiles, protocol, targetName)
    }

    private async reconnectConnectionsByGroup (targetName: string, protocol: ConnectionProtocol): Promise<boolean> {
        const profiles = (await this.resolveProfilesForTarget(targetName)).filter(profile => profile.type === protocol)
        if (!profiles.length) {
            const message = `No ${protocol.toUpperCase()} profiles found for "${targetName}".`
            this.appendMessage('error', message)
            this.notifications.error(message)
            return true
        }
        return this.reconnectConnectionsByProfiles(profiles, protocol, targetName)
    }

    private async disconnectConnectionsByProfiles (profiles: PartialProfile<Profile>[], protocol: ConnectionProtocol, targetName?: string): Promise<boolean> {
        const tabs = this.getTerminalTabsByProtocol(protocol)
        const matches = tabs.filter(tab => profiles.some(profile => this.isProfileMatch(tab.profile, profile)))
        if (!matches.length) {
            const message = `No active ${protocol.toUpperCase()} connections found for "${targetName ?? 'selected profiles'}".`
            this.appendMessage('assistant', message)
            return true
        }
        return this.disconnectTerminalTabs(matches, protocol)
    }

    private async reconnectConnectionsByProfiles (profiles: PartialProfile<Profile>[], protocol: ConnectionProtocol, targetName?: string): Promise<boolean> {
        const { openTabs, closedProfiles } = this.partitionProfilesByOpenTabs(profiles, protocol)
        if (openTabs.length) {
            await this.reconnectTerminalTabs(openTabs, protocol)
        }
        if (closedProfiles.length) {
            await this.handleGroupConnectionRequest(targetName ?? 'selected profiles', protocol, closedProfiles)
        } else if (!openTabs.length) {
            const message = `No active ${protocol.toUpperCase()} connections found for "${targetName ?? 'selected profiles'}".`
            this.appendMessage('assistant', message)
        }
        return true
    }

    private async disconnectConnectionsByTargets (protocol: ConnectionProtocol, targets: string[]): Promise<boolean> {
        const normalizedTargets = targets
            .map(target => this.normalizeCloseTarget(target))
            .filter((target): target is string => !!target)
        if (!normalizedTargets.length) {
            const message = `Could not parse ${protocol.toUpperCase()} targets to close.`
            this.appendMessage('error', message)
            this.notifications.error(message)
            return true
        }

        const matchers = normalizedTargets.map(target => this.buildTargetMatcher(target))
        const tabs = this.getTerminalTabsByProtocol(protocol)
        const matches = tabs.filter(tab => this.tabMatchesTargets(tab, matchers))
        if (!matches.length) {
            const message = `No active ${protocol.toUpperCase()} connections matched: ${normalizedTargets.join(', ')}.`
            this.appendMessage('assistant', message)
            return true
        }
        return this.disconnectTerminalTabs(matches, protocol)
    }

    private async reconnectConnectionsByTargets (protocol: ConnectionProtocol, targets: string[]): Promise<boolean> {
        const normalizedTargets = targets
            .map(target => this.normalizeCloseTarget(target))
            .filter((target): target is string => !!target)
        if (!normalizedTargets.length) {
            const message = `Could not parse ${protocol.toUpperCase()} targets to reconnect.`
            this.appendMessage('error', message)
            this.notifications.error(message)
            return true
        }

        const matchers = normalizedTargets.map(target => this.buildTargetMatcher(target))
        const tabs = this.getTerminalTabsByProtocol(protocol)
        const matches = tabs.filter(tab => this.tabMatchesTargets(tab, matchers))
        if (!matches.length) {
            const message = `No active ${protocol.toUpperCase()} connections matched: ${normalizedTargets.join(', ')}.`
            this.appendMessage('assistant', message)
            return true
        }
        return this.reconnectTerminalTabs(matches, protocol)
    }

    private async reconnectOrOpenHostConnections (protocol: ConnectionProtocol, targets: string[], credentials: ParsedSshCredentials): Promise<boolean> {
        const parsedTargets = targets
            .map(target => this.parseHostToken(target))
            .filter((target): target is ParsedSshHost => !!target)
        if (!parsedTargets.length) {
            const message = `Could not parse ${protocol.toUpperCase()} targets.`
            this.appendMessage('error', message)
            this.notifications.error(message)
            return true
        }

        const { existingTabs, missingTargets } = this.partitionTargetsByExistingTabs(protocol, parsedTargets, credentials)
        if (existingTabs.length) {
            await this.reconnectTerminalTabs(existingTabs, protocol)
        }
        if (missingTargets.length) {
            const targetQueries = missingTargets.map(target => {
                const user = credentials.user ?? target.user
                const port = credentials.port ?? target.port
                return protocol === 'ssh'
                    ? this.buildQuickConnectQuery(target.host, user, port)
                    : (port ? `${target.host}:${port}` : target.host)
            })
            await this.handleDirectHostConnections(protocol, targetQueries, { credentials })
        } else if (!existingTabs.length) {
            const message = `No active ${protocol.toUpperCase()} connections matched: ${parsedTargets.map(target => target.host).join(', ')}.`
            this.appendMessage('assistant', message)
        }
        return true
    }

    private async openConnectionsByPattern (protocol: ConnectionProtocol, targets: string[]): Promise<void> {
        const matchers = targets
            .map(target => this.extractPatternTargetFromPhrase(target) ?? target)
            .map(target => this.buildTargetMatcher(target))
        const profiles = await this.profilesService.getProfiles({ includeBuiltin: true, clone: true })
        const matchedProfiles = profiles
            .filter(profile => profile.type === protocol)
            .filter(profile => this.profileMatchesTargets(profile, matchers))

        if (!matchedProfiles.length) {
            const message = `No ${protocol.toUpperCase()} profiles matched: ${targets.join(', ')}.`
            this.appendMessage('assistant', message)
            return
        }

        const uniqueProfiles = this.dedupeProfiles(matchedProfiles)
        const { openTabs, closedProfiles } = this.partitionProfilesByOpenTabs(uniqueProfiles, protocol)
        if (openTabs.length) {
            this.appendMessage('assistant', `Already connected: ${this.formatTabNames(openTabs)}`)
        }
        if (!closedProfiles.length) {
            return
        }

        const openedList = closedProfiles.map(profile => profile.name).join(', ')
        const openingMessage = `Opening ${protocol.toUpperCase()} connection${closedProfiles.length === 1 ? '' : 's'}: ${openedList}`

        if (protocol !== 'ssh') {
            const detailLines = closedProfiles.slice(0, 10).map(profile => `- ${profile.name}`)
            if (closedProfiles.length > 10) {
                detailLines.push(`...and ${closedProfiles.length - 10} more`)
            }
            const response = await this.platform.showMessageBox({
                type: 'warning',
                message: closedProfiles.length === 1
                    ? `Open ${protocol.toUpperCase()} connection for "${closedProfiles[0].name}"?`
                    : `Open ${closedProfiles.length} ${protocol.toUpperCase()} connections?`,
                detail: detailLines.join('\n'),
                buttons: ['Open', 'Cancel'],
                defaultId: 0,
                cancelId: 1,
            })
            if (response.response !== 0) {
                this.appendMessage('assistant', `${protocol.toUpperCase()} connection request cancelled.`)
                return
            }
        } else {
            this.appendMessage('assistant', openingMessage)
            await this.waitForAssistantResponseRender()
        }

        for (const profile of closedProfiles) {
            await this.profilesService.launchProfile(profile)
            if (protocol === 'ssh') {
                this.restoreChatFocus()
            }
        }

        if (protocol !== 'ssh') {
            this.appendMessage('assistant', openingMessage)
        }
    }

    private profileMatchesTargets (profile: PartialProfile<Profile>, matchers: ((value: string) => boolean)[]): boolean {
        const candidates = this.getProfileCandidates(profile)
        return candidates.some(candidate => matchers.some(match => match(candidate)))
    }

    private getProfileCandidates (profile: PartialProfile<Profile>): string[] {
        const candidates = new Set<string>()
        if (profile.name) {
            candidates.add(profile.name)
        }
        if (profile.id) {
            candidates.add(profile.id)
        }
        if (profile.options?.host) {
            candidates.add(profile.options.host)
        }
        if (profile.group) {
            candidates.add(profile.group)
        }
        return Array.from(candidates).filter(Boolean)
    }

    private dedupeProfiles (profiles: PartialProfile<Profile>[]): PartialProfile<Profile>[] {
        const seen = new Set<string>()
        const deduped: PartialProfile<Profile>[] = []
        for (const profile of profiles) {
            const key = profile.id || `${profile.type}:${profile.name}:${profile.group ?? ''}`
            if (seen.has(key)) {
                continue
            }
            seen.add(key)
            deduped.push(profile)
        }
        return deduped
    }

    private async disconnectAllConnections (protocol: ConnectionProtocol): Promise<boolean> {
        const tabs = this.getTerminalTabsByProtocol(protocol)
        if (!tabs.length) {
            this.appendMessage('assistant', `No active ${protocol.toUpperCase()} connections to close.`)
            return true
        }
        return this.disconnectTerminalTabs(tabs, protocol)
    }

    private async disconnectTerminalTabs (tabs: BaseTerminalTabComponent<any>[], protocol: ConnectionProtocol): Promise<boolean> {
        this.lastDisconnectCancelled = false
        const closingLabel = this.formatTabNames(tabs)
        const plural = tabs.length === 1 ? '' : 's'
        // Every local and agent-driven close ends here; a session closed by
        // a misread prompt can't be undone, so the user always confirms.
        const response = await this.platform.showMessageBox({
            type: 'warning',
            message: `Close ${tabs.length} ${protocol.toUpperCase()} connection${plural}?`,
            detail: closingLabel,
            buttons: ['Close', 'Cancel'],
            defaultId: 0,
            cancelId: 1,
        })
        if (response.response !== 0) {
            this.appendMessage('assistant', 'Cancelled — no connections were closed.')
            // Still "handled" (nothing to send to the model in chat), but the
            // agent's disconnect tool must not report the sessions closed.
            this.lastDisconnectCancelled = true
            return true
        }
        this.appendMessage('assistant', `Closing ${protocol.toUpperCase()} connection${plural}: ${closingLabel}`)
        await this.waitForAssistantResponseRender()

        for (const tab of tabs) {
            await this.disconnectTerminalTab(tab)
            if (protocol === 'ssh') {
                this.restoreChatFocus()
            }
        }
        return true
    }

    private async disconnectTerminalTab (tab: BaseTerminalTabComponent<any>): Promise<void> {
        const { disconnect } = (tab as { disconnect?: () => Promise<void> })
        if (typeof disconnect === 'function') {
            await disconnect.call(tab)
            return
        }
        tab.destroy()
    }

    private async reconnectTerminalTabs (tabs: BaseTerminalTabComponent<any>[], protocol: ConnectionProtocol): Promise<boolean> {
        const reconnectLabel = this.formatTabNames(tabs)
        this.appendMessage('assistant', `Reconnecting ${protocol.toUpperCase()} connection${tabs.length === 1 ? '' : 's'}: ${reconnectLabel}`)
        await this.waitForAssistantResponseRender()

        for (const tab of tabs) {
            await this.reconnectTerminalTab(tab)
            if (protocol === 'ssh') {
                this.restoreChatFocus()
            }
        }
        return true
    }

    private async reconnectTerminalTab (tab: BaseTerminalTabComponent<any>): Promise<void> {
        const { reconnect } = (tab as { reconnect?: () => Promise<void> })
        if (typeof reconnect === 'function') {
            await reconnect.call(tab)
            return
        }
        const profile = tab.profile as PartialProfile<Profile>
        await this.disconnectTerminalTab(tab)
        await this.profilesService.launchProfile(profile)
    }

    private getTerminalTabsByProtocol (protocol: ConnectionProtocol): BaseTerminalTabComponent<any>[] {
        return this.getAllTabs()
            .filter(tab => tab instanceof BaseTerminalTabComponent)
            .filter(tab => (tab as BaseTerminalTabComponent<any>).profile?.type === protocol) as BaseTerminalTabComponent<any>[]
    }

    private partitionProfilesByOpenTabs (profiles: PartialProfile<Profile>[], protocol: ConnectionProtocol): { openTabs: BaseTerminalTabComponent<any>[], closedProfiles: PartialProfile<Profile>[] } {
        const tabs = this.getTerminalTabsByProtocol(protocol)
        const openTabs: BaseTerminalTabComponent<any>[] = []
        const closedProfiles: PartialProfile<Profile>[] = []
        for (const profile of profiles) {
            const match = tabs.find(tab => this.isProfileMatch(tab.profile, profile))
            if (match) {
                if (!openTabs.includes(match)) {
                    openTabs.push(match)
                }
            } else {
                closedProfiles.push(profile)
            }
        }
        return { openTabs, closedProfiles }
    }

    private partitionTargetsByExistingTabs (protocol: ConnectionProtocol, targets: ParsedSshHost[], credentials: ParsedSshCredentials): { existingTabs: BaseTerminalTabComponent<any>[], missingTargets: ParsedSshHost[] } {
        const tabs = this.getTerminalTabsByProtocol(protocol)
        const existingTabs: BaseTerminalTabComponent<any>[] = []
        const missingTargets: ParsedSshHost[] = []
        for (const target of targets) {
            const match = tabs.find(tab => this.tabMatchesHost(tab, target, credentials))
            if (match) {
                if (!existingTabs.includes(match)) {
                    existingTabs.push(match)
                }
            } else {
                missingTargets.push(target)
            }
        }
        return { existingTabs, missingTargets }
    }

    private tabMatchesHost (tab: BaseTerminalTabComponent<any>, target: ParsedSshHost, credentials: ParsedSshCredentials): boolean {
        const profile = tab.profile as PartialProfile<Profile>
        const host = (profile.options?.host ?? '').toLowerCase()
        if (!host || host !== target.host.toLowerCase()) {
            return false
        }
        const expectedPort = credentials.port ?? target.port
        if (expectedPort && profile.options?.port && profile.options.port !== expectedPort) {
            return false
        }
        const expectedUser = credentials.user ?? target.user
        if (expectedUser && profile.options?.user && profile.options.user !== expectedUser) {
            return false
        }
        return true
    }

    private isProfileMatch (tabProfile: PartialProfile<Profile>, profile: PartialProfile<Profile>): boolean {
        if (tabProfile.id && profile.id && tabProfile.id === profile.id) {
            return true
        }
        if (tabProfile.name && profile.name && tabProfile.name === profile.name) {
            return true
        }
        if (tabProfile.group && profile.group && tabProfile.group === profile.group) {
            return true
        }
        const tabHost = tabProfile.options?.host
        const profileHost = profile.options?.host
        if (tabHost && profileHost && tabHost === profileHost) {
            return true
        }
        return false
    }

    private formatTabNames (tabs: BaseTerminalTabComponent<any>[]): string {
        const names = tabs.map(tab => {
            const profile = tab.profile as PartialProfile<Profile> | undefined
            return profile?.name || profile?.options?.host || tab.title || 'Session'
        })
        const limited = names.slice(0, 10)
        if (names.length > 10) {
            limited.push(`...and ${names.length - 10} more`)
        }
        return limited.join(', ')
    }

    private normalizeCloseTarget (value: string): string | null {
        const cleaned = cleanIntentConnectionTarget(value) ?? ''
        if (!cleaned) {
            return null
        }
        return parseIntentHostToken(cleaned)?.host ?? cleaned
    }

    private normalizeOpenTargets (targets: string[]): { directTargets: string[], patternTargets: string[] } {
        return normalizeIntentOpenTargets(targets)
    }

    private extractPatternTargetFromPhrase (value: string): string | null {
        return extractIntentPatternTargetFromPhrase(value)
    }

    private buildTargetMatcher (target: string): (value: string) => boolean {
        return buildIntentTargetMatcher(target)
    }

    private tabMatchesTargets (tab: BaseTerminalTabComponent<any>, matchers: ((value: string) => boolean)[]): boolean {
        const candidates = this.getTabCandidates(tab)
        return candidates.some(candidate => matchers.some(match => match(candidate)))
    }

    private getTabCandidates (tab: BaseTerminalTabComponent<any>): string[] {
        const profile = tab.profile as PartialProfile<Profile> | undefined
        const candidates = new Set<string>()
        if (profile?.name) {
            candidates.add(profile.name)
        }
        if (profile?.id) {
            candidates.add(profile.id)
        }
        if (profile?.options?.host) {
            candidates.add(profile.options.host)
        }
        if (profile?.group) {
            candidates.add(profile.group)
        }
        if (tab.title) {
            candidates.add(tab.title)
        }
        return Array.from(candidates).filter(Boolean)
    }

    private parseGroupTarget (prompt: string): string | null {
        return parseIntentGroupTarget(prompt)
    }

    private parseDisconnectTargets (prompt: string, protocol: ConnectionProtocol): string[] {
        return parseIntentDisconnectTargets(prompt, protocol)
    }

    private normalizeGroupTarget (value: string | null | undefined): string | null {
        return normalizeIntentGroupTarget(value)
    }

    private isGroupPhrasePrompt (prompt: string): boolean {
        return /\bprofile\s+group\b/i.test(prompt) || /\bgroup\b/i.test(prompt)
    }

    private parseHostTargets (prompt: string, protocol: ConnectionProtocol): string[] {
        return parseIntentHostTargets(prompt, protocol)
    }

    private parseSshCredentials (prompt: string): ParsedSshCredentials {
        return parseIntentSshCredentials(prompt)
    }

    private parseHostToken (value: string): ParsedSshHost | null {
        return parseIntentHostToken(value)
    }

    private buildQuickConnectQuery (host: string, user?: string, port?: number): string {
        let query = host
        if (user) {
            query = `${user}@${query}`
        }
        if (port) {
            query = `${query}:${port}`
        }
        return query
    }

    private buildDirectSshProfile (host: string, user?: string, port?: number): PartialProfile<SSHProfile> {
        const query = this.buildQuickConnectQuery(host, user, port)
        return {
            name: query,
            type: 'ssh',
            options: {
                host,
                user: user || 'root',
                port: port ?? 22,
            },
        }
    }

    private buildDirectTelnetProfile (host: string, port?: number): PartialProfile<Profile> {
        return {
            name: port ? `${host}:${port}` : host,
            type: 'telnet',
            options: {
                host,
                port: port ?? 23,
                inputMode: 'readline',
                outputNewlines: 'crlf',
            },
        }
    }

    private splitTargets (value: string): string[] {
        return splitIntentTargets(value)
    }

    private getConnectionProtocol (prompt: string): ConnectionProtocol | null {
        return getIntentConnectionProtocol(prompt)
    }

    private getDisconnectProtocol (prompt: string): ConnectionProtocol | null {
        return getIntentDisconnectProtocol(prompt)
    }

    private isReconnectIntent (prompt: string): boolean {
        return isIntentReconnectIntent(prompt)
    }

    private isDisconnectAllPrompt (prompt: string): boolean {
        return isIntentDisconnectAllPrompt(prompt)
    }

    private cleanConnectionTarget (value: string): string | null {
        return cleanIntentConnectionTarget(value)
    }

    private getOllamaSettingsForExtraction (): EffectiveChatSettings {
        const definition = getProviderDefinition('ollama')
        const envOverrides = this.getEnvOverrides('ollama')
        const ollamaProfile = this.profiles.find(profile => profile.provider === 'ollama')
            ?? (this.getActiveProfile().provider === 'ollama' ? this.getActiveProfile() : undefined)

        const modelValue = (envOverrides.model ?? ollamaProfile?.model ?? definition.defaultModel).trim()
        const normalizedModel = modelValue === LEGACY_OLLAMA_MODEL ? definition.defaultModel : (modelValue || definition.defaultModel)
        const baseValue = (envOverrides.baseUrl ?? ollamaProfile?.baseUrl ?? definition.defaultBaseUrl).trim()

        return {
            provider: 'ollama',
            providerLabel: definition.label,
            profileName: ollamaProfile?.name ?? definition.label,
            apiKey: '',
            model: normalizedModel,
            baseUrl: normalizeBaseUrl(baseValue || definition.defaultBaseUrl, definition.defaultBaseUrl),
            systemPrompt: '',
            temperature: 0,
            maxTokens: 64,
            reasoningEffort: '',
            apiKeyRequired: false,
        }
    }

    private async extractTargetWithLocalLlm (prompt: string): Promise<string | null> {
        const settings = this.getOllamaSettingsForExtraction()
        const payloadText = await this.fetchPayload(`${settings.baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                model: settings.model,
                temperature: 0,
                max_tokens: 64,
                stream: false,
                messages: [
                    {
                        role: 'system',
                        // The old prompt said only "extract the target(s), if none
                        // reply with an empty string". A small local model routinely
                        // answered "ssh" or "connection" for prompts that named no
                        // host, and the caller then opened "Opening SSH connection:
                        // ssh". Spell out the no-host case and name the exact words
                        // to avoid; the component-side isBareConnectionSyntax guard
                        // still catches a model that ignores this.
                        content: 'Extract only the HOST NAMES or DEVICE IDENTIFIERS from the user request (e.g. router1, sw-core-02, 10.0.0.5). Reply with only the host names, comma-separated if multiple. If the user did NOT name a specific host or device, reply with an empty string. NEVER reply with generic words like "ssh", "telnet", "connection", "session", "host", "device" — those are not host names.',
                    },
                    {
                        role: 'user',
                        // The extractor only needs target names; the Ollama
                        // profile may point at a remote host.
                        content: maskTypedCredentials(prompt),
                    },
                ],
            }),
        }, {
            provider: settings.provider,
            model: settings.model,
            baseUrl: settings.baseUrl,
            // A best-effort helper: if Ollama is down, slow, or lacks the
            // model, give up quietly (the caller asks which device) instead
            // of posting "Chat request failed", stalling the chat for 45 s,
            // or starting a ~2 GB model download (retry: true skips the pull).
            silent: true,
            retry: true,
            maxRetries: 0,
            timeoutMs: LOCAL_TARGET_EXTRACTOR_TIMEOUT_MS,
        })

        if (!payloadText) {
            return null
        }

        let content = ''
        try {
            const payload = JSON.parse(payloadText)
            const messageContent = payload?.choices?.[0]?.message?.content ?? payload?.choices?.[0]?.text
            if (typeof messageContent === 'string') {
                content = messageContent
            } else if (payload?.target && typeof payload.target === 'string') {
                content = payload.target
            }
        } catch {
            content = payloadText
        }

        if (!content.trim().length) {
            return null
        }

        const cleaned = this.cleanConnectionTarget(content)
        if (!cleaned) {
            return null
        }
        // Belt-and-suspenders: a small local model will sometimes
        // ignore the system prompt and return "ssh" / "connection"
        // anyway. Treat those as no-target so the caller falls into
        // the "tell me which device" branch instead of trying to
        // open a session to a host literally named "ssh".
        if (isIntentBareConnectionSyntax(cleaned)) {
            return null
        }
        return cleaned
    }

    private async resolveProfilesForTarget (targetName: string): Promise<PartialProfile<Profile>[]> {
        const normalized = targetName.toLowerCase()
        const groups = await this.profilesService.getProfileGroups({ includeProfiles: true, includeNonUserGroup: true })
        const group = groups.find(candidate => {
            const name = (candidate.name ?? '').toLowerCase()
            const id = (candidate.id ?? '').toLowerCase()
            return name === normalized || id === normalized
        })
        if (group?.profiles?.length) {
            return group.profiles
        }
        const profiles = await this.profilesService.getProfiles({ includeBuiltin: true, clone: true })
        return profiles.filter(profile => {
            const name = (profile.name ?? '').toLowerCase()
            const id = (profile.id ?? '').toLowerCase()
            return name === normalized || id === normalized
        })
    }

    private addActivity (type: ActivityEntry['type'], title: string, detail?: string): void {
        const tags = this.buildActivityTags()
        const timestamp = Date.now()
        const entry: ActivityEntry = {
            id: generateId(),
            time: this.formatTimestamp(timestamp),
            timestamp,
            type,
            title,
            detail,
            tags: tags || undefined,
        }
        this.activityLog = [entry, ...this.activityLog].slice(0, 200)
    }

    private buildActivityTags (): string {
        const tags: string[] = []
        const device = this.networkForm.deviceLabel.trim()
        if (device) {
            tags.push(`device=${device}`)
        }
        const role = this.networkForm.role.trim()
        if (role) {
            tags.push(`role=${role}`)
        }
        const site = this.networkForm.site.trim()
        if (site) {
            tags.push(`site=${site}`)
        }
        return tags.join(', ')
    }

    private formatTimestamp (value: number): string {
        const date = new Date(value)
        const hh = String(date.getHours()).padStart(2, '0')
        const mm = String(date.getMinutes()).padStart(2, '0')
        const ss = String(date.getSeconds()).padStart(2, '0')
        return `${hh}:${mm}:${ss}`
    }

    private formatBytes (value: number): string {
        if (value >= 1024 * 1024) {
            return `${(value / (1024 * 1024)).toFixed(1)} MB`
        }
        if (value >= 1024) {
            return `${(value / 1024).toFixed(1)} KB`
        }
        return `${value} B`
    }

    private escapeCsv (value: string): string {
        const needsQuotes = /[",\n]/.test(value)
        const escaped = value.replace(/"/g, '""')
        return needsQuotes ? `"${escaped}"` : escaped
    }

    private buildActivityCsv (entries: ActivityEntry[]): string {
        const rows = [
            ['time', 'type', 'title', 'detail', 'tags'],
            ...entries.map(entry => [
                entry.time,
                entry.type,
                entry.title,
                entry.detail ?? '',
                entry.tags ?? '',
            ]),
        ]
        return rows.map(row => row.map(value => this.escapeCsv(value)).join(',')).join('\n')
    }

    private buildActivitySummary (
        entries: ActivityEntry[],
        includeHeader: boolean,
        includeTags: boolean,
        timeTitleOnly: boolean,
        titlesOnly: boolean,
    ): string {
        const lines: string[] = []
        if (includeHeader) {
            lines.push(`Activity log (${entries.length} entries)`)
        }
        for (const entry of entries) {
            if (titlesOnly) {
                lines.push(entry.title)
                continue
            }
            const base = timeTitleOnly
                ? `[${entry.time}] ${entry.title}`
                : `[${entry.time}] ${entry.type}: ${entry.title}`
            const detail = timeTitleOnly ? '' : entry.detail ? ` — ${entry.detail}` : ''
            const tags = includeTags && entry.tags ? ` (${entry.tags})` : ''
            lines.push(`${base}${detail}${tags}`)
        }
        return lines.join('\n')
    }

    private applyActivityFilters (filters?: Partial<ActivityFilters>): void {
        this.activityFilterQuery = filters?.query ?? ''
        this.activityFilterType = filters?.type ?? 'all'
        this.activityFilterTag = filters?.tag ?? ''
        this.activityFilterWindowMinutes = typeof filters?.timeWindowMinutes === 'number'
            ? filters.timeWindowMinutes
            : null
    }

    private loadActivityFilters (profileId?: string): void {
        if (this.activityFilterPersistTimeout) {
            clearTimeout(this.activityFilterPersistTimeout)
            this.activityFilterPersistTimeout = undefined
        }
        const store = this.getChatStore()
        const filtersByProfile = (store.activityFiltersByProfile ?? {}) as Record<string, ActivityFilters>
        const key = profileId || this.activeProfileId
        const filters = key ? filtersByProfile[key] : undefined
        if (filters) {
            this.applyActivityFilters(filters)
        } else {
            this.applyActivityFilters()
        }
    }

    private persistActivityFilters (): void {
        const store = this.getChatStore()
        const profileId = this.activeProfileId
        if (!profileId) {
            return
        }
        const filtersByProfile = (store.activityFiltersByProfile ?? {}) as Record<string, ActivityFilters>
        const filters: ActivityFilters = {
            query: this.activityFilterQuery.trim(),
            type: this.activityFilterType,
            tag: this.activityFilterTag.trim(),
            timeWindowMinutes: this.activityFilterWindowMinutes,
        }

        if (this.isActivityFilterActive()) {
            filtersByProfile[profileId] = filters
        } else {
            delete filtersByProfile[profileId]
        }

        store.activityFiltersByProfile = filtersByProfile
        this.config.save()
    }

    private initializeFromConfig (): void {
        this.loadProfiles()
        this.loadActivityFilters(this.activeProfileId)
        this.initConversations()
        this.loadAgentSettings()
        this.loadNetworkSettings()
        this.loadQuickQuestions()
        this.refreshEffectiveSettings()
        this.resetProviderDiagnostics()
        this.markReady()
    }

    private getChatStore (): Record<string, any> {
        if (!this.config.store) {
            return (this.config.getDefaults()).chatgpt ?? {}
        }
        if (!this.config.store.chatgpt || typeof this.config.store.chatgpt !== 'object') {
            const defaults = this.config.getDefaults()
            this.config.store.chatgpt = defaults.chatgpt ?? {}
        }
        return this.config.store.chatgpt as Record<string, any>
    }

    private getActivityTimestamp (entry: ActivityEntry): number | null {
        if (typeof entry.timestamp === 'number') {
            return entry.timestamp
        }
        const match = /^(\d{2}):(\d{2}):(\d{2})$/.exec(entry.time)
        if (!match) {
            return null
        }
        const now = new Date()
        const candidate = new Date(now)
        candidate.setHours(Number(match[1]), Number(match[2]), Number(match[3]), 0)
        let timestamp = candidate.getTime()
        if (timestamp - now.getTime() > 60 * 1000) {
            timestamp -= 24 * 60 * 60 * 1000
        }
        return timestamp
    }

    private scheduleActivityFilterPersist (): void {
        if (this.activityFilterPersistTimeout) {
            clearTimeout(this.activityFilterPersistTimeout)
        }
        this.activityFilterPersistTimeout = window.setTimeout(() => {
            this.activityFilterPersistTimeout = undefined
            this.persistActivityFilters()
        }, 300)
    }

    private scheduleQuickQuestionPersist (): void {
        if (this.quickQuestionPersistTimeout) {
            clearTimeout(this.quickQuestionPersistTimeout)
        }
        this.quickQuestionPersistTimeout = window.setTimeout(() => {
            this.quickQuestionPersistTimeout = undefined
            this.persistQuickQuestions()
        }, 300)
    }

    private isEditableTarget (target: EventTarget | null): boolean {
        if (!(target instanceof HTMLElement)) {
            return false
        }
        const tagName = target.tagName.toLowerCase()
        if (tagName === 'input' || tagName === 'textarea' || tagName === 'select') {
            return true
        }
        if (target.isContentEditable) {
            return true
        }
        return !!target.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]')
    }

    private matchesAllTokens (value: string, query: string): boolean {
        return query.split(/\s+/).every(token => value.includes(token))
    }

    private refreshPinnedQuickActions (): void {
        const ids = this.getPinnedActionIds(this.networkForm.variant)
        this.pinnedQuickActions = ids
            .map(id => this.quickActions.find(action => action.id === id))
            .filter((action): action is QuickAction => !!action)
    }

    private getPinnedActionIds (variant: DeviceVariant): string[] {
        return this.networkForm.favoriteQuickActionsByVariant[variant] ?? []
    }

    private setPinnedActionIds (variant: DeviceVariant, ids: string[]): void {
        if (!this.networkForm.favoriteQuickActionsByVariant) {
            this.networkForm.favoriteQuickActionsByVariant = {}
        }
        if (!ids.length) {
            delete this.networkForm.favoriteQuickActionsByVariant[variant]
            return
        }
        this.networkForm.favoriteQuickActionsByVariant[variant] = ids
    }

    /**
     * Applied to everything sent to a non-local provider: system prompt
     * (incl. terminal output context), history, and command analysis.
     * Credentials/device secrets are always scrubbed; IP/hostname masking
     * is the opt-in "Redact sensitive data" setting. Localhost is trusted.
     */
    private getRedactor (settings: EffectiveChatSettings): ((value: string) => string) | undefined {
        if (this.classifyProviderTrust(settings) === 'local') {
            return undefined
        }
        return (value: string) => this.redactTopology(redactSecrets(value).redacted)
    }

    private redactTopology (value: string): string {
        if (!this.networkForm.enabled || !this.networkForm.redactSensitiveData) {
            return value
        }
        return this.redactSensitiveData(value)
    }

    /**
     * A user message the user explicitly sent with "Send as-is" keeps its
     * secrets (topology masking still applies); everything else gets the
     * full redactor.
     */
    private redactHistoryContent (message: ChatMessage, redactor?: (value: string) => string): string {
        if (!redactor) {
            return message.content
        }
        if (message.role === 'user' && message.trust?.sentUnscrubbed) {
            return this.redactTopology(message.content)
        }
        return redactor(message.content)
    }

    private isLocalEndpoint (baseUrl: string): boolean {
        try {
            const url = new URL(baseUrl)
            const host = url.hostname
            return host === 'localhost' || host === '127.0.0.1' || host === '::1'
        } catch {
            return false
        }
    }

    private redactSensitiveData (value: string): string {
        const ipv4 = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g
        const ipv6 = /\b(?:[0-9a-fA-F]{1,4}:){2,7}[0-9a-fA-F]{1,4}(?:%[\w.-]+)?(?:\/\d{1,3})?\b/g
        const hostnameWithDot = /\b[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+\b/g
        const hostnameToken = /\b[a-zA-Z0-9-]*[a-zA-Z][a-zA-Z0-9-]*\d[a-zA-Z0-9-]*\b/g

        return value
            .replace(ipv4, '<ip4>')
            .replace(ipv6, '<ip6>')
            .replace(hostnameWithDot, '<host>')
            .replace(hostnameToken, '<host>')
    }

    private scheduleParseTerminalOutput (): void {
        if (this.parseTimeout) {
            window.clearTimeout(this.parseTimeout)
        }
        this.parseTimeout = window.setTimeout(() => {
            this.parseTimeout = undefined
            this.parsedSummary = this.buildParsedSummary()
            this.autoDetectDeviceInfo()
        }, 300)
    }

    /**
     * Sniff captured terminal output for banner-style device
     * identifiers (JUNOS version, EVO marker, prompt hostname,
     * hostname-derived model) and fill the Network Context fields the
     * user hasn't set yet. Never clobbers values the user has typed —
     * we only write into an empty field.
     */
    private autoDetectDeviceInfo (): void {
        const { hostname, junosVersion } = detectDeviceInfo(this.terminalOutput)
        if (junosVersion) {
            if (!this.networkForm.osVersion.trim() || this.autoDetectedOsVersion) {
                this.networkForm.osVersion = junosVersion
                this.autoDetectedOsVersion = true
            }
            this.networkForm.vendor = 'juniper'
            if (junosVersion.toUpperCase().includes('EVO') && this.networkForm.variant === 'junos') {
                this.networkForm.variant = 'evo'
            }
        }
        // Fill an empty label, follow the prompt while the label is our own
        // guess, and replace bad values the old detector saved ("login").
        const label = this.networkForm.deviceLabel.trim()
        if (hostname && (!label || this.autoDetectedDeviceLabel || BAD_DEVICE_LABEL.test(label))) {
            this.networkForm.deviceLabel = hostname
            this.autoDetectedDeviceLabel = true
        }
    }

    private buildParsedSummary (): string {
        const lines = this.getRecentLines()
        const sections: string[] = []
        const interfaceSummary = this.parseInterfaceSummary(lines)
        if (interfaceSummary) {
            sections.push(interfaceSummary)
        }
        const bgpSummary = this.parseBgpSummary(lines)
        if (bgpSummary) {
            sections.push(bgpSummary)
        }
        const neighborSummary = this.parseNeighborSummary(lines)
        if (neighborSummary) {
            sections.push(neighborSummary)
        }
        const environmentSummary = this.parseEnvironmentSummary(lines)
        if (environmentSummary) {
            sections.push(environmentSummary)
        }
        return sections.join('\n')
    }

    private getRecentLines (): string[] {
        const lines = this.terminalOutput.split(/\r?\n/)
        return lines.slice(Math.max(0, lines.length - 400))
    }

    private parseInterfaceSummary (lines: string[]): string | null {
        switch (this.networkForm.variant) {
            case 'junos':
                return this.parseJunosInterfaces(lines)
            case 'evo':
            case 'onie':
                return this.parseLinuxInterfaces(lines)
            case 'ios':
            case 'ios-xe':
            case 'ios-xr':
            case 'nx-os':
            case 'eos':
                return this.parseCiscoInterfaces(lines)
            default:
                return null
        }
    }

    private parseJunosInterfaces (lines: string[]): string | null {
        let total = 0
        let up = 0
        const down: string[] = []

        for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed || trimmed.startsWith('Interface')) {
                continue
            }
            const parts = trimmed.split(/\s+/)
            if (parts.length < 3) {
                continue
            }
            const name = parts[0]
            if (name.includes('.')) {
                continue
            }
            const admin = parts[1]
            const link = parts[2]
            if ((admin === 'up' || admin === 'down') && (link === 'up' || link === 'down')) {
                total += 1
                if (link === 'up') {
                    up += 1
                } else {
                    down.push(name)
                }
            }
        }

        if (!total) {
            return null
        }
        return this.formatInterfaceSummary(total, up, down)
    }

    private parseLinuxInterfaces (lines: string[]): string | null {
        let total = 0
        let up = 0
        const down: string[] = []
        const regex = /^\d+:\s+([^\s:][^:]*):.*\bstate\s+(\w+)/i

        for (const line of lines) {
            const match = regex.exec(line)
            if (!match) {
                continue
            }
            const name = match[1]
            const state = match[2].toLowerCase()
            total += 1
            if (state === 'up' || state === 'unknown') {
                up += 1
            } else {
                down.push(name)
            }
        }

        if (!total) {
            return null
        }
        return this.formatInterfaceSummary(total, up, down)
    }

    private parseCiscoInterfaces (lines: string[]): string | null {
        const statusKeywords = new Set([
            'connected',
            'notconnect',
            'disabled',
            'err-disabled',
            'inactive',
            'suspended',
            'monitoring',
            'down',
            'up',
        ])
        const downStatuses = new Set(['notconnect', 'disabled', 'err-disabled', 'inactive', 'suspended', 'down'])
        let total = 0
        let up = 0
        const down: string[] = []

        for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed || trimmed.toLowerCase().startsWith('port ')) {
                continue
            }
            const tokens = trimmed.split(/\s+/)
            if (tokens.length < 2) {
                continue
            }
            const port = tokens[0]
            const statusIndex = tokens.findIndex((token, idx) => idx > 0 && statusKeywords.has(token.toLowerCase()))
            if (statusIndex === -1) {
                continue
            }
            const status = tokens[statusIndex].toLowerCase()
            total += 1
            if (status === 'connected' || status === 'up') {
                up += 1
            } else if (downStatuses.has(status)) {
                down.push(port)
            }
        }

        if (!total) {
            return null
        }
        return this.formatInterfaceSummary(total, up, down)
    }

    private formatInterfaceSummary (total: number, up: number, down: string[]): string {
        const downCount = total - up
        const sample = down.slice(0, 5)
        const sampleText = sample.length ? ` Down: ${sample.join(', ')}${down.length > sample.length ? '…' : ''}` : ''
        return `Interfaces: ${up} up / ${downCount} down (${total} total).${sampleText}`
    }

    private parseBgpSummary (lines: string[]): string | null {
        const neighborRegex = /^\s*([0-9a-fA-F:.]+)\s+\d+/i
        let total = 0
        let established = 0
        const down: string[] = []

        for (const line of lines) {
            const trimmed = line.trim()
            const match = neighborRegex.exec(trimmed)
            if (!match) {
                continue
            }
            const neighbor = match[1]
            const tokens = trimmed.split(/\s+/)
            const stateToken = tokens[tokens.length - 1]
            if (!stateToken) {
                continue
            }
            total += 1
            if (/^\d+(\+\d+)?$/.test(stateToken) || /^\d+\/\d+/.test(stateToken)) {
                established += 1
            } else {
                down.push(neighbor)
            }
        }

        if (!total) {
            return null
        }
        const downCount = total - established
        const sample = down.slice(0, 5)
        const sampleText = sample.length ? ` Down: ${sample.join(', ')}${down.length > sample.length ? '…' : ''}` : ''
        return `BGP: ${established} established / ${downCount} down (${total} peers).${sampleText}`
    }

    private parseNeighborSummary (lines: string[]): string | null {
        switch (this.networkForm.variant) {
            case 'junos':
                return this.parseJunosNeighbors(lines)
            case 'ios':
            case 'ios-xe':
            case 'ios-xr':
            case 'nx-os':
            case 'eos':
                return this.parseCiscoNeighbors(lines)
            default:
                return null
        }
    }

    private parseJunosNeighbors (lines: string[]): string | null {
        let total = 0
        const neighbors: string[] = []
        for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed || trimmed.startsWith('Local Interface') || trimmed.startsWith('LLDP')) {
                continue
            }
            const parts = trimmed.split(/\s+/)
            if (parts.length < 2) {
                continue
            }
            const remote = parts[1]
            if (!remote || remote === '-') {
                continue
            }
            total += 1
            if (neighbors.length < 5) {
                neighbors.push(remote)
            }
        }
        if (!total) {
            return null
        }
        const sample = neighbors.length ? ` Sample: ${neighbors.join(', ')}${total > neighbors.length ? '…' : ''}` : ''
        return `Neighbors: ${total} (LLDP).${sample}`
    }

    private parseCiscoNeighbors (lines: string[]): string | null {
        let total = 0
        const neighbors: string[] = []
        for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed || trimmed.toLowerCase().includes('device id')) {
                continue
            }
            const tokens = trimmed.split(/\s+/)
            if (!tokens.length) {
                continue
            }
            const device = tokens[0]
            if (!device || device.includes(':')) {
                continue
            }
            if (device.toLowerCase() === 'total') {
                continue
            }
            total += 1
            if (neighbors.length < 5) {
                neighbors.push(device)
            }
        }
        if (!total) {
            return null
        }
        const sample = neighbors.length ? ` Sample: ${neighbors.join(', ')}${total > neighbors.length ? '…' : ''}` : ''
        return `Neighbors: ${total} (LLDP/CDP).${sample}`
    }

    private parseEnvironmentSummary (lines: string[]): string | null {
        switch (this.networkForm.variant) {
            case 'junos':
                return this.parseJunosEnvironment(lines)
            case 'ios':
            case 'ios-xe':
            case 'ios-xr':
            case 'nx-os':
            case 'eos':
                return this.parseCiscoEnvironment(lines)
            default:
                return null
        }
    }

    private parseJunosEnvironment (lines: string[]): string | null {
        let alarms = 0
        let fans = 0
        let fansOk = 0
        let tempsOk = 0
        let tempsTotal = 0

        for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed) {
                continue
            }
            if (/Alarm|alarms/i.test(trimmed) && /No alarms/i.test(trimmed)) {
                alarms = 0
            }
            if (/Alarm/i.test(trimmed) && /Major|Minor|Critical/i.test(trimmed)) {
                alarms += 1
            }
            if (/Fan/i.test(trimmed) && /\bOK\b/i.test(trimmed)) {
                fans += 1
                fansOk += 1
            } else if (/Fan/i.test(trimmed) && /\b(FAIL|Not OK|Failed)\b/i.test(trimmed)) {
                fans += 1
            }
            if (/Temp|Temperature/i.test(trimmed)) {
                tempsTotal += 1
                if (/\bOK\b/i.test(trimmed)) {
                    tempsOk += 1
                }
            }
        }

        const parts: string[] = []
        if (fans) {
            parts.push(`Fans OK: ${fansOk}/${fans}`)
        }
        if (tempsTotal) {
            parts.push(`Temps OK: ${tempsOk}/${tempsTotal}`)
        }
        if (alarms) {
            parts.push(`Alarms: ${alarms}`)
        }
        if (!parts.length) {
            return null
        }
        return `Environment: ${parts.join(', ')}`
    }

    private parseCiscoEnvironment (lines: string[]): string | null {
        let fans = 0
        let fansOk = 0
        let psu = 0
        let psuOk = 0
        let tempsTotal = 0
        let tempsOk = 0

        for (const line of lines) {
            const trimmed = line.trim()
            if (!trimmed) {
                continue
            }
            if (/fan/i.test(trimmed)) {
                fans += 1
                if (/\bok\b|\bnormal\b|\bgreen\b/i.test(trimmed)) {
                    fansOk += 1
                }
            }
            if (/power|psu/i.test(trimmed)) {
                psu += 1
                if (/\bok\b|\bnormal\b|\bon\b/i.test(trimmed)) {
                    psuOk += 1
                }
            }
            if (/temp|temperature/i.test(trimmed)) {
                tempsTotal += 1
                if (/\bok\b|\bnormal\b/i.test(trimmed)) {
                    tempsOk += 1
                }
            }
        }

        const parts: string[] = []
        if (fans) {
            parts.push(`Fans OK: ${fansOk}/${fans}`)
        }
        if (psu) {
            parts.push(`PSU OK: ${psuOk}/${psu}`)
        }
        if (tempsTotal) {
            parts.push(`Temps OK: ${tempsOk}/${tempsTotal}`)
        }
        if (!parts.length) {
            return null
        }
        return `Environment: ${parts.join(', ')}`
    }

    async copyCommand (command: string): Promise<void> {
        this.platform.setClipboard({ text: command })
        this.notifications.notice('Command copied to clipboard')
    }

    copyMessage (message: ChatMessage): void {
        if (!message.content) {
            return
        }
        this.platform.setClipboard({ text: message.content })
        const label = message.role === 'assistant' ? 'Assistant response' : 'Message'
        this.notifications.notice(`${label} copied to clipboard`)
    }

    toggleSuggestedCommands (): void {
        this.suggestedCommandsCollapsed = !this.suggestedCommandsCollapsed
    }

    clearSuggestedCommands (): void {
        this.suggestedCommands = []
        this.suggestedCommandsCollapsed = false
    }

    /**
     * Merge newly-parsed suggestions into the existing list, deduping
     * by command text. Earlier replacements would wipe the panel on a
     * follow-up turn that didn't itself emit commands; keeping the
     * list sticky means the user can still review the previous set
     * without scrolling back.
     */
    private mergeSuggestedCommands (incoming: SuggestedCommand[]): void {
        if (!incoming.length) { return }
        const existing = new Set(this.suggestedCommands.map(s => s.command))
        const additions = incoming.filter(s => !existing.has(s.command))
        if (!additions.length) { return }
        this.suggestedCommands = [...this.suggestedCommands, ...additions]
    }

    readonly reasoningEffortLevels = REASONING_EFFORT_LEVELS

    /** Show the Reasoning effort field only for models that accept it (gpt-oss). */
    get reasoningEffortSupported (): boolean {
        return supportsReasoningEffort(normalizeProvider(this.profileForm.provider), this.profileForm.model)
    }

    /**
     * Visible message list — filtered when chat-search is active,
     * full list otherwise. Case-insensitive substring match against
     * the message content.
     */
    get filteredMessages (): ChatMessage[] {
        const q = this.chatSearchOpen ? this.chatSearchQuery.trim().toLowerCase() : ''
        if (!q) { return this.messages }
        return this.messages.filter(message => message.content.toLowerCase().includes(q))
    }

    /**
     * Open/close the chat-search input. Clears the query on close so
     * reopening starts fresh. Auto-focuses on open.
     */
    toggleChatSearch (): void {
        this.chatSearchOpen = !this.chatSearchOpen
        if (!this.chatSearchOpen) {
            this.chatSearchQuery = ''
            return
        }
        setTimeout(() => this.chatSearchInputRef?.nativeElement?.focus(), 0)
    }

    /**
     * Copy the current chat as a self-contained markdown transcript
     * to the clipboard: `You:` / `<Assistant model>:` sections, with
     * per-turn token/cost stamps, then the configuration-change cards.
     * Easy to paste into tickets or share.
     */
    async exportChatAsMarkdown (): Promise<void> {
        if (!this.messages.length) {
            this.notifications.notice('Nothing to export yet.')
            return
        }
        const lines: string[] = [
            chatExportTitle(new Date()),
            '',
            `Profile: ${this.profileForm.name} · ${this.profileForm.provider} · ${this.profileForm.model}`,
            '',
        ]
        for (const message of this.messages) {
            if (message.role === 'user') {
                lines.push('## You', '', message.content, '')
            } else if (message.role === 'assistant') {
                const header = message.model
                    ? `## Assistant (${message.model})`
                    : '## Assistant'
                lines.push(header, '', message.content, '')
                const tools = toolUseLines(message.agentTrail)
                if (tools.length) {
                    lines.push('<details><summary>Tools used</summary>', '', ...tools.map(line => `- ${line}`), '', '</details>', '')
                }
                const stats = this.formatMessageUsage(message)
                if (stats) { lines.push(`_${stats}_`, '') }
            } else {
                lines.push('## Error', '', '```', message.content, '```', '')
            }
        }
        lines.push(...configChangesMarkdown(this.configChanges.map(change => ({
            terminal: change.terminal,
            platform: CONFIG_PLATFORM_LABELS[change.platform],
            status: CONFIG_STATUS_LABELS[change.status],
            summary: change.summary,
            diff: change.diff,
            lines: change.lines,
            checkMessages: change.checkMessages,
            note: change.note,
            createdAt: change.createdAt,
            settledAt: change.settledAt,
            settledBy: change.settledBy,
        }))))
        const sessionCost = this.sessionCostEstimate
        if (sessionCost) {
            lines.push('---', `Session total: **${sessionCost}**`, '')
        }
        const changes = this.configChanges.length
        try {
            this.platform.setClipboard({ text: lines.join('\n') })
            this.notifications.notice(`Copied ${this.messages.length} message(s)${changes ? ` and ${changes} configuration change(s)` : ''} to clipboard`)
        } catch (err) {
            this.notifications.error(`Export failed: ${String(err)}`)
        }
    }

    /**
     * Context-chip handler: reveal the suggestions panel (expand if
     * collapsed) and scroll it into view. The user can then interact
     * with the commands without hunting for the panel.
     */
    revealSuggestedCommands (): void {
        this.suggestedCommandsCollapsed = false
        setTimeout(() => {
            const el = this.hostElement.nativeElement.querySelector('.chat-suggestions')
            el?.scrollIntoView({ block: 'end', behavior: 'smooth' })
        }, 0)
    }

    /** The line under a card: why it was flagged, and what Run does with it. */
    getSuggestionNote (suggestion: SuggestedCommand): string {
        if (suggestion.safe) {
            return suggestion.reason ?? ''
        }
        const reason = (suggestion.reason || 'Did not pass the safety check').replace(/\.$/, '')
        return `${reason}. Left out of Run all; Run anyway asks you first.`
    }

    /** Why Run is off for a card (a failed safety check isn't one: it asks first). */
    getRunBlockReason (_suggestion: SuggestedCommand): string {
        if (!this.networkForm.allowCommandRun) {
            return '"Allow command run" is off - enable it in the Network Context card.'
        }
        if (!this.terminalTargets.length) {
            return 'No terminal selected - open or pick a terminal tab from the header.'
        }
        return ''
    }

    async runSuggestedCommand (
        command: string,
        safe: boolean,
        source?: string,
        risk: 'low' | 'medium' | 'high' = 'low',
        reason?: string,
    ): Promise<boolean> {
        // Previously this had three silent `return false` paths that made
        // "nothing happens when I click Run" a real mystery. Each exit
        // now logs AND surfaces a toast so the failure mode is visible.
        console.log('[chat-tab] runSuggestedCommand', { command, safe, risk, allowCommandRun: this.networkForm.allowCommandRun, dryRun: this.networkForm.dryRunCommandMode, targets: this.terminalTargets.length })

        if (!this.networkForm.allowCommandRun) {
            this.notifications.error('Blocked: "Allow command run" is off in settings (Network Context card).')
            return false
        }
        // Before reading its prompt below.
        const runTarget = this.networkForm.dryRunCommandMode ? undefined : this.getTerminalForRun()
        if (runTarget?.session?.open && !await this.ensureTerminalOutput(runTarget)) {
            this.notifications.error(heldOutputMessage(runTarget.title || 'The terminal'))
            return false
        }
        const prepared = this.adaptToTerminalPrompt(this.applyPaginationBypass(this.stripInlineDescription(this.stripWrappingQuotes(command))))
        const label = source ? `${source} - ${prepared}` : `${safe ? 'Run' : 'Run anyway'}: ${prepared}`

        if (this.networkForm.dryRunCommandMode) {
            this.platform.setClipboard({ text: prepared })
            this.addActivity('info', `Dry run only: ${label}`, reason ? `Risk: ${risk}. ${reason}` : `Risk: ${risk}`)
            this.notifications.notice('Dry-run mode enabled: command copied, not executed')
            return true
        }

        const terminal = this.getTerminalForRun()
        if (!terminal) {
            this.notifications.error('No terminal selected. Open or pick a terminal tab from the header picker, then retry.')
            return false
        }
        if (!terminal.session?.open) {
            this.notifications.error(`Selected terminal (${terminal.title || 'unnamed'}) is not connected. Reconnect it and retry.`)
            return false
        }
        // Skip the confirm dialog only when the user has explicitly
        // opted out AND the command is low-risk and passed the safety
        // check. Anything else — a multi-line block, a flagged command —
        // always prompts.
        const needsConfirm = !safe || this.networkForm.requireConfirmation || risk !== 'low'
        if (needsConfirm && !await this.confirmRun(terminal, prepared, safe, risk, reason)) {
            this.notifications.notice('Run cancelled.')
            return false
        }
        if (!await this.confirmTypingInto(terminal, prepared)) {
            this.notifications.notice('Not sent: the terminal is showing a full-screen program.')
            return false
        }
        try {
            terminal.sendInput(terminalInput(prepared, process.platform))
            this.addActivity('command', label, `Terminal: ${terminal.title || 'Terminal'}`)
            this.queueCommandAnalysis(prepared)
            this.notifications.notice(`Sent to ${terminal.title || 'terminal'}`)
            return true
        } catch (err) {
            console.error('[chat-tab] sendInput failed', err)
            this.notifications.error(`Failed to send command: ${String((err)?.message || err)}`)
            return false
        }
    }

    /**
     * Ask before typing a command. One that failed the safety check gets
     * its own wording and a "Run anyway" button: the user may run it, but
     * only on purpose, one command at a time (Run all and the agent never do).
     */
    private async confirmRun (
        terminal: BaseTerminalTabComponent<any>,
        prepared: string,
        safe: boolean,
        risk: 'low' | 'medium' | 'high',
        reason?: string,
    ): Promise<boolean> {
        const detail = safe
            ? [reason ? `Safety note: ${reason}` : 'Safety note: Command passed allowlist checks.']
            : [
                `Flagged: ${reason || 'did not pass the safety check'}`,
                'It will be typed into the terminal exactly as shown below. Check it before you run it.',
            ]
        const response = await this.platform.showMessageBox({
            type: 'warning',
            message: safe ? 'Run command in selected terminal?' : 'Run a command that did not pass the safety check?',
            detail: [
                `Terminal: ${this.describeTerminalTab(terminal)}`,
                `Risk: ${risk.toUpperCase()}`,
                ...detail,
                '',
                prepared,
            ].join('\n'),
            buttons: ['Cancel', safe ? 'Run once' : 'Run anyway'],
            defaultId: 0,
            cancelId: 0,
        })
        return response.response === 1
    }

    private applyPaginationBypass (command: string, variant = this.networkForm.variant): string {
        if ((variant === 'junos' || variant === 'evo') && /^\s*show\b/i.test(command) && !/\|\s*no-?more\b/i.test(command)) {
            return `${command} | no-more`
        }
        return command
    }

    /**
     * A Junos/EVO root login sits at the Linux shell, where `show …` fails
     * with "command not found"; send it as `cli -c '…'` there instead.
     */
    private adaptToTerminalPrompt (command: string): string {
        const prompt = currentPromptLine(this.terminalOutput)
        const adapted = adaptCommandWithFilters(command, prompt, { variant: this.networkForm.variant })
        if (adapted.wrapped) {
            this.addActivity('info', 'Terminal is at a shell prompt — sent via Junos CLI', `${prompt} → ${adapted.command}`)
        }
        return adapted.command
    }

    private getTerminalForRun (): BaseTerminalTabComponent<any> | undefined {
        if (this.activeTerminal && this.terminalTargets.some(target => target.tab === this.activeTerminal)) {
            return this.activeTerminal
        }
        if (this.lastTerminalTab && this.terminalTargets.some(target => target.tab === this.lastTerminalTab)) {
            this.setActiveTerminal(this.lastTerminalTab)
            return this.lastTerminalTab
        }
        const fallback = this.terminalTargets[0]?.tab
        if (fallback) {
            this.setActiveTerminal(fallback)
            return fallback
        }
        return undefined
    }

    private scrollToBottom (): void {
        this.followLatest = true
        const scroll = () => {
            const element = this.messagesRef?.nativeElement
            if (element && this.followLatest) {
                element.scrollTop = element.scrollHeight
            }
        }
        setTimeout(scroll)
        // Long replies (code blocks, tables) finish laying out a moment later.
        setTimeout(scroll, 250)
    }
}
