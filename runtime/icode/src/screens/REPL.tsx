import { c as _c } from "react/compiler-runtime";
import { ABORT_REASON_INTERRUPT } from '../utils/abortReason.js'
// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { feature } from 'bun:bundle';
import { spawnSync } from 'child_process';
import { snapshotOutputTokensForTurn, getCurrentTurnTokenBudget, getTurnOutputTokens, getBudgetContinuationCount, getTotalInputTokens } from '../bootstrap/state.js';
import { parseTokenBudget } from '../utils/tokenBudget.js';
import { count } from '../utils/array.js';
import { dirname, join } from 'path';
import { tmpdir } from 'os';
import figures from 'figures';
// eslint-disable-next-line custom-rules/prefer-use-keybindings -- / n N Esc [ v are bare letters in transcript modal context, same class as g/G/j/k in ScrollKeybindingHandler
import { useInput } from '../ink.js';
import { useSearchInput } from '../hooks/useSearchInput.js';
import { useTerminalSize } from '../hooks/useTerminalSize.js';
import { useSearchHighlight } from '../ink/hooks/use-search-highlight.js';
import type { JumpHandle } from '../components/VirtualMessageList.js';
import { renderMessagesToPlainText } from '../utils/exportRenderer.js';
import { openFileInExternalEditor } from '../utils/editor.js';
import { writeFile } from 'fs/promises';
import { Box, Text, useStdin, useTheme, useTerminalFocus, useTerminalTitle, useTabStatus } from '../ink.js';
import type { TabStatusKind } from '../ink/hooks/use-tab-status.js';
import { LOOM_PRODUCT_NAME } from '../constants/product.js';
import { CostThresholdDialog } from '../components/CostThresholdDialog.js';
import { IdleReturnDialog } from '../components/IdleReturnDialog.js';
import * as React from 'react';
import { useEffect, useMemo, useRef, useState, useCallback, useDeferredValue, useLayoutEffect, type RefObject } from 'react';
import { useNotifications } from '../context/notifications.js';
import { sendNotification } from '../services/notifier.js';
import { startPreventSleep, stopPreventSleep } from '../services/preventSleep.js';
import { useTerminalNotification } from '../ink/useTerminalNotification.js';
import { hasCursorUpViewportYankBug } from '../ink/terminal.js';
import { createFileStateCacheWithSizeLimit, mergeFileStateCaches, READ_FILE_STATE_CACHE_SIZE } from '../utils/fileStateCache.js';
import { updateLastInteractionTime, getLastInteractionTime, getOriginalCwd, getProjectRoot, getSessionId, setCostStateForRestore, getTurnHookDurationMs, getTurnHookCount, resetTurnHookDuration, getTurnToolDurationMs, getTurnToolCount, resetTurnToolDuration, getTurnClassifierDurationMs, getTurnClassifierCount, resetTurnClassifierDuration } from '../bootstrap/state.js';
import { asSessionId, asAgentId } from '../types/ids.js';
import { logForDebugging } from '../utils/debug.js';
import { QueryGuard } from '../utils/QueryGuard.js';
import { isEnvTruthy } from '../utils/envUtils.js';
import { formatTokens, truncateToWidth } from '../utils/format.js';
import { consumeEarlyInput } from '../utils/earlyInput.js';
import { setMemberActive } from '../utils/swarm/teamHelpers.js';
import { isSwarmWorker, generateSandboxRequestId, sendSandboxPermissionRequestViaMailbox, sendSandboxPermissionResponseViaMailbox } from '../utils/swarm/permissionSync.js';
import { registerSandboxPermissionCallback } from '../hooks/useSwarmPermissionPoller.js';
import { getTeamName, getAgentName } from '../utils/teammate.js';
import { WorkerPendingPermission } from '../components/permissions/WorkerPendingPermission.js';
import { injectUserMessageToTeammate, getAllInProcessTeammateTasks } from '../tasks/InProcessTeammateTask/InProcessTeammateTask.js';
import { isLocalAgentTask, queuePendingMessage, appendMessageToLocalAgent, type LocalAgentTaskState } from '../tasks/LocalAgentTask/LocalAgentTask.js';
import { registerLeaderToolUseConfirmQueue, unregisterLeaderToolUseConfirmQueue, registerLeaderSetToolPermissionContext, unregisterLeaderSetToolPermissionContext } from '../utils/swarm/leaderPermissionBridge.js';
import { endInteractionSpan } from '../utils/telemetry/sessionTracing.js';
import { useLogMessages } from '../hooks/useLogMessages.js';
import { useReplBridge } from '../hooks/useReplBridge.js';
import { type Command, type CommandResultDisplay, type ResumeEntrypoint, getCommandName, isCommandEnabled } from '../commands.js';
import type { PromptInputMode, QueuedCommand, VimMode } from '../types/textInputTypes.js';
import { MessageSelector, selectableUserMessagesFilter, messagesAfterAreOnlySynthetic } from '../components/MessageSelector.js';
import { useIdeLogging } from '../hooks/useIdeLogging.js';
import { PermissionRequest, type ToolUseConfirm } from '../components/permissions/PermissionRequest.js';
import { ElicitationDialog } from '../components/mcp/ElicitationDialog.js';
import { PromptDialog } from '../components/hooks/PromptDialog.js';
import type { PromptRequest, PromptResponse } from '../types/hooks.js';
import PromptInput from '../components/PromptInput/PromptInput.js';
import { PromptInputQueuedCommands } from '../components/PromptInput/PromptInputQueuedCommands.js';
import { useRemoteSession } from '../hooks/useRemoteSession.js';
import { useDirectConnect } from '../hooks/useDirectConnect.js';
import type { DirectConnectConfig } from '../server/directConnectManager.js';
import { useSSHSession } from '../hooks/useSSHSession.js';
import { useAssistantHistory } from '../hooks/useAssistantHistory.js';
import type { SSHSession } from '../ssh/createSSHSession.js';
import { SkillImprovementSurvey } from '../components/SkillImprovementSurvey.js';
import { useSkillImprovementSurvey } from '../hooks/useSkillImprovementSurvey.js';
import { useMoreRight } from '../moreright/useMoreRight.js';
import { SpinnerWithVerb, BriefIdleStatus, type SpinnerMode } from '../components/Spinner.js';
import { getSystemPrompt } from '../constants/prompts.js';
import { buildEffectiveSystemPrompt } from '../utils/systemPrompt.js';
import { getSystemContext, getUserContext } from '../context.js';
import { getMemoryFiles } from '../utils/claudemd.js';
import { startBackgroundHousekeeping } from '../utils/backgroundHousekeeping.js';
import { getTotalCost, saveCurrentSessionCosts, resetCostState, getStoredSessionCosts } from '../cost-tracker.js';
import { useCostSummary } from '../costHook.js';
import { useFpsMetrics } from '../context/fpsMetrics.js';
import { useAfterFirstRender } from '../hooks/useAfterFirstRender.js';
import { useDeferredHookMessages } from '../hooks/useDeferredHookMessages.js';
import { setTuiNoticeListener } from '../utils/userNotice.js';
import { addToHistory, removeLastFromHistory, expandPastedTextRefs, parseReferences } from '../history.js';
import { prependModeCharacterToInput } from '../components/PromptInput/inputModes.js';
import { prependToShellHistoryCache } from '../utils/suggestions/shellHistoryCompletion.js';
import { useApiKeyVerification } from '../hooks/useApiKeyVerification.js';
import { GlobalKeybindingHandlers } from '../hooks/useGlobalKeybindings.js';
import { CommandKeybindingHandlers } from '../hooks/useCommandKeybindings.js';
import { KeybindingSetup } from '../keybindings/KeybindingProviderSetup.js';
import { useShortcutDisplay } from '../keybindings/useShortcutDisplay.js';
import { getShortcutDisplay } from '../keybindings/shortcutFormat.js';
import { CancelRequestHandler } from '../hooks/useCancelRequest.js';
import { useBackgroundTaskNavigation } from '../hooks/useBackgroundTaskNavigation.js';
import { useSwarmInitialization } from '../hooks/useSwarmInitialization.js';
import { useTeammateViewAutoExit } from '../hooks/useTeammateViewAutoExit.js';
import { errorMessage } from '../utils/errors.js';
import { isHumanTurn } from '../utils/messagePredicates.js';
import { logError } from '../utils/log.js';
// Dead code elimination: conditional imports
/* eslint-disable custom-rules/no-process-env-top-level, @typescript-eslint/no-require-imports */
const useVoiceIntegration: typeof import('../hooks/useVoiceIntegration.js').useVoiceIntegration = feature('VOICE_MODE') ? require('../hooks/useVoiceIntegration.js').useVoiceIntegration : () => ({
  stripTrailing: () => 0,
  handleKeyEvent: () => {},
  resetAnchor: () => {}
});
const VoiceKeybindingHandler: typeof import('../hooks/useVoiceIntegration.js').VoiceKeybindingHandler = feature('VOICE_MODE') ? require('../hooks/useVoiceIntegration.js').VoiceKeybindingHandler : () => null;
// Frustration detection is ant-only (dogfooding). Conditional require so external
// builds eliminate the module entirely (including its two O(n) useMemos that run
// on every messages change, plus the GrowthBook fetch).
const useFrustrationDetection: typeof import('../components/FeedbackSurvey/useFrustrationDetection.js').useFrustrationDetection = () => ({
  state: 'closed',
  handleTranscriptSelect: () => {}
});
// Ant-only org warning. Conditional require so the org UUID list is
// eliminated from external builds (one UUID is on excluded-strings).
const useAntOrgWarningNotification: typeof import('../hooks/notifs/useAntOrgWarningNotification.js').useAntOrgWarningNotification = () => {};
const getCoordinatorUserContext: (mcpClients: ReadonlyArray<{
  name: string;
}>, scratchpadDir?: string) => {
  [k: string]: string;
} = () => ({});
/* eslint-enable custom-rules/no-process-env-top-level, @typescript-eslint/no-require-imports */
import useCanUseTool from '../hooks/useCanUseTool.js';
import type { ToolPermissionContext, Tool } from '../Tool.js';
import { applyPermissionUpdate, applyPermissionUpdates, persistPermissionUpdate } from '../utils/permissions/PermissionUpdate.js';
import { buildPermissionUpdates } from '../components/permissions/ExitPlanModePermissionRequest/ExitPlanModePermissionRequest.js';
import { stripDangerousPermissionsForAutoMode } from '../utils/permissions/permissionSetup.js';
import { getScratchpadDir, isScratchpadEnabled } from '../utils/permissions/filesystem.js';
import { WEB_FETCH_TOOL_NAME } from '../tools/WebFetchTool/prompt.js';
import { SLEEP_TOOL_NAME } from '../tools/SleepTool/prompt.js';
import { clearSpeculativeChecks } from '../tools/BashTool/bashPermissions.js';
import type { AutoUpdaterResult } from '../utils/autoUpdater.js';
import { getGlobalConfig, saveGlobalConfig, getGlobalConfigWriteCount } from '../utils/config.js';
import { hasConsoleBillingAccess } from '../utils/billing.js';
import { logEvent, type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from 'src/services/analytics/index.js';
import { getFeatureValue_CACHED_MAY_BE_STALE } from 'src/services/analytics/growthbook.js';
import { contentForResubmit, textForResubmit, handleMessageFromStream, type StreamingToolUse, type StreamingThinking, isCompactBoundaryMessage, getMessagesAfterCompactBoundary, getContentText, createUserMessage, createAssistantMessage, createTurnDurationMessage, createAgentsKilledMessage, createApiMetricsMessage, createSystemMessage, createCommandInputMessage, formatCommandInputTags } from '../utils/messages.js';
import { generateSessionTitle } from '../utils/sessionTitle.js';
import { BASH_INPUT_TAG, COMMAND_MESSAGE_TAG, COMMAND_NAME_TAG, LOCAL_COMMAND_STDOUT_TAG } from '../constants/xml.js';
import { escapeXml } from '../utils/xml.js';
import type { ThinkingConfig } from '../utils/thinking.js';
import { gracefulShutdownSync } from '../utils/gracefulShutdown.js';
import { handlePromptSubmit, type PromptInputHelpers } from '../utils/handlePromptSubmit.js';
import { useQueueProcessor } from '../hooks/useQueueProcessor.js';
import { useMailboxBridge } from '../hooks/useMailboxBridge.js';
import { queryCheckpoint, logQueryProfileReport } from '../utils/queryProfiler.js';
import type { Message as MessageType, UserMessage, ProgressMessage, HookResultMessage, PartialCompactDirection } from '../types/message.js';
import { query } from '../query.js';
import { mergeClients, useMergedClients } from '../hooks/useMergedClients.js';
import { getQuerySourceForREPL } from '../utils/promptCategory.js';
import { useMergedTools } from '../hooks/useMergedTools.js';
import { mergeAndFilterTools } from '../utils/toolPool.js';
import { useMergedCommands } from '../hooks/useMergedCommands.js';
import { useSkillsChange } from '../hooks/useSkillsChange.js';
import { useManagePlugins } from '../hooks/useManagePlugins.js';
import { Messages } from '../components/Messages.js';
import { TaskListV2 } from '../components/TaskListV2.js';
import { TeammateViewHeader } from '../components/TeammateViewHeader.js';
import { useTasksV2WithCollapseEffect } from '../hooks/useTasksV2.js';
import { maybeMarkProjectOnboardingComplete } from '../projectOnboardingState.js';
import type { MCPServerConnection } from '../services/mcp/types.js';
import type { ScopedMcpServerConfig } from '../services/mcp/types.js';
import { switchInteractiveSession, type InteractiveIntegrationSessionOwner } from '../services/integrations/InteractiveIntegrationSessionOwner.js';
import { randomUUID, type UUID } from 'crypto';
import { processSessionStartHooks } from '../utils/sessionStart.js';
import { executeSessionEndHooks, getSessionEndHookTimeoutMs } from '../utils/hooks.js';
import { type IDESelection, useIdeSelection } from '../hooks/useIdeSelection.js';
import { getTools, assembleToolPool } from '../tools.js';
import type { AgentDefinition } from '../tools/AgentTool/loadAgentsDir.js';
import { resolveAgentTools } from '../tools/AgentTool/agentToolUtils.js';
import { resumeAgentBackground } from '../tools/AgentTool/resumeAgent.js';
import { useMainLoopModel } from '../hooks/useMainLoopModel.js';
import { useAppState, useSetAppState, useAppStateStore } from '../state/AppState.js';
import type { ContentBlockParam, ImageBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs';
import type { ProcessUserInputContext } from '../utils/processUserInput/processUserInput.js';
import type { PastedContent } from '../utils/config.js';
import { copyPlanForFork, copyPlanForResume, getPlanSlug, setPlanSlug } from '../utils/plans.js';
import { clearSessionMetadata, resetSessionFilePointer, adoptResumedSessionFile, removeTranscriptMessage, restoreSessionMetadata, getCurrentSessionTitle, isEphemeralToolProgress, isLoggableMessage, saveWorktreeState, getAgentTranscript } from '../utils/sessionStorage.js';
import { deserializeMessages } from '../utils/conversationRecovery.js';
import { extractReadFilesFromMessages, extractBashToolsFromMessages } from '../utils/queryHelpers.js';
import { resetMicrocompactState } from '../services/compact/microCompact.js';
import { runPostCompactCleanup } from '../services/compact/postCompactCleanup.js';
import { provisionContentReplacementState, reconstructContentReplacementState, type ContentReplacementRecord } from '../utils/toolResultStorage.js';
import { partialCompactConversation } from '../services/compact/compact.js';
import type { LogOption } from '../types/logs.js';
import type { AgentColorName } from '../tools/AgentTool/agentColorManager.js';
import { fileHistoryMakeSnapshot, type FileHistoryState, fileHistoryRewind, type FileHistorySnapshot, copyFileHistoryForResume, fileHistoryEnabled, fileHistoryHasAnyChanges } from '../utils/fileHistory.js';
import { type AttributionState, incrementPromptCount } from '../utils/commitAttribution.js';
import { recordAttributionSnapshot } from '../utils/sessionStorage.js';
import { computeStandaloneAgentContext, restoreAgentFromSession, restoreSessionStateFromLog, restoreWorktreeForResume, exitRestoredWorktree } from '../utils/sessionRestore.js';
import { isBgSession, updateSessionName, updateSessionActivity } from '../utils/concurrentSessions.js';
import { isInProcessTeammateTask, type InProcessTeammateTaskState } from '../tasks/InProcessTeammateTask/types.js';
import { restoreRemoteAgentTasks } from '../tasks/RemoteAgentTask/RemoteAgentTask.js';
import { useInboxPoller } from '../hooks/useInboxPoller.js';
// Dead code elimination: conditional import for loop mode
/* eslint-disable @typescript-eslint/no-require-imports */
const proactiveModule = feature('PROACTIVE') || feature('KAIROS') ? require('../proactive/index.js') : null;
const PROACTIVE_NO_OP_SUBSCRIBE = (_cb: () => void) => () => {};
const PROACTIVE_FALSE = () => false;
const SUGGEST_BG_PR_NOOP = (_p: string, _n: string): boolean => false;
const useProactive = feature('PROACTIVE') || feature('KAIROS') ? require('../proactive/useProactive.js').useProactive : null;
const useScheduledTasks = feature('AGENT_TRIGGERS') ? require('../hooks/useScheduledTasks.js').useScheduledTasks : null;
/* eslint-enable @typescript-eslint/no-require-imports */
import { isAgentSwarmsEnabled } from '../utils/agentSwarmsEnabled.js';
import { useTaskListWatcher } from '../hooks/useTaskListWatcher.js';
import type { SandboxAskCallback, NetworkHostPattern } from '../utils/sandbox/sandbox-adapter.js';
import { type IDEExtensionInstallationStatus, closeOpenDiffs, getConnectedIdeClient, type IdeType } from '../utils/ide.js';
import { useIDEIntegration } from '../hooks/useIDEIntegration.js';
import exit from '../commands/exit/index.js';
import { ExitFlow } from '../components/ExitFlow.js';
import { getCurrentWorktreeSession } from '../utils/worktree.js';
import { popAllEditable, enqueue, type SetAppState, getCommandQueue, getCommandQueueLength, removeByFilter } from '../utils/messageQueueManager.js';
import { useCommandQueue } from '../hooks/useCommandQueue.js';
import { SessionBackgroundHint } from '../components/SessionBackgroundHint.js';
import { startBackgroundSession } from '../tasks/LocalMainSessionTask.js';
import { useSessionBackgrounding } from '../hooks/useSessionBackgrounding.js';
import { diagnosticTracker } from '../services/diagnosticTracking.js';
import { handleSpeculationAccept, type ActiveSpeculationState } from '../services/PromptSuggestion/speculation.js';
import { IdeOnboardingDialog } from '../components/IdeOnboardingDialog.js';
import { EffortCallout, shouldShowEffortCallout } from '../components/EffortCallout.js';
import type { EffortValue } from '../utils/effort.js';
import { RemoteCallout } from '../components/RemoteCallout.js';
/* eslint-disable custom-rules/no-process-env-top-level, @typescript-eslint/no-require-imports */
const AntModelSwitchCallout = null;
const shouldShowAntModelSwitch = (): boolean => false;
const UndercoverAutoCallout = null;
/* eslint-enable custom-rules/no-process-env-top-level, @typescript-eslint/no-require-imports */
import { activityManager } from '../utils/activityManager.js';
import { createAbortController } from '../utils/abortController.js';
import { MCPConnectionManager } from 'src/services/mcp/MCPConnectionManager.js';
import { useFeedbackSurvey } from 'src/components/FeedbackSurvey/useFeedbackSurvey.js';
import { useMemorySurvey } from 'src/components/FeedbackSurvey/useMemorySurvey.js';
import { usePostCompactSurvey } from 'src/components/FeedbackSurvey/usePostCompactSurvey.js';
import { FeedbackSurvey } from 'src/components/FeedbackSurvey/FeedbackSurvey.js';
import { useInstallMessages } from 'src/hooks/notifs/useInstallMessages.js';
import { useAwaySummary } from 'src/hooks/useAwaySummary.js';
import { useChromeExtensionNotification } from 'src/hooks/useChromeExtensionNotification.js';
import { useOfficialMarketplaceNotification } from 'src/hooks/useOfficialMarketplaceNotification.js';
import { usePromptsFromClaudeInChrome } from 'src/hooks/usePromptsFromClaudeInChrome.js';
import { getTipToShowOnSpinner, recordShownTip } from 'src/services/tips/tipScheduler.js';
import type { Theme } from 'src/utils/theme.js';
import { checkAndDisableBypassPermissionsIfNeeded, checkAndDisableAutoModeIfNeeded, useKickOffCheckAndDisableBypassPermissionsIfNeeded, useKickOffCheckAndDisableAutoModeIfNeeded } from 'src/utils/permissions/bypassPermissionsKillswitch.js';
import { SandboxManager } from 'src/utils/sandbox/sandbox-adapter.js';
import { SANDBOX_NETWORK_ACCESS_TOOL_NAME } from 'src/cli/structuredIO.js';
import { useFileHistorySnapshotInit } from 'src/hooks/useFileHistorySnapshotInit.js';
import { SandboxPermissionRequest } from 'src/components/permissions/SandboxPermissionRequest.js';
import { SandboxViolationExpandedView } from 'src/components/SandboxViolationExpandedView.js';
import { useSettingsErrors } from 'src/hooks/notifs/useSettingsErrors.js';
import { useMcpConnectivityStatus } from 'src/hooks/notifs/useMcpConnectivityStatus.js';
import { useAutoModeUnavailableNotification } from 'src/hooks/notifs/useAutoModeUnavailableNotification.js';
import { AUTO_MODE_DESCRIPTION } from 'src/components/AutoModeOptInDialog.js';
import { useLspInitializationNotification } from 'src/hooks/notifs/useLspInitializationNotification.js';
import { useLspPluginRecommendation } from 'src/hooks/useLspPluginRecommendation.js';
import { LspRecommendationMenu } from 'src/components/LspRecommendation/LspRecommendationMenu.js';
import { useClaudeCodeHintRecommendation } from 'src/hooks/useClaudeCodeHintRecommendation.js';
import { PluginHintMenu } from 'src/components/ClaudeCodeHint/PluginHintMenu.js';
import { DesktopUpsellStartup, shouldShowDesktopUpsellStartup } from 'src/components/DesktopUpsell/DesktopUpsellStartup.js';
import { usePluginInstallationStatus } from 'src/hooks/notifs/usePluginInstallationStatus.js';
import { usePluginAutoupdateNotification } from 'src/hooks/notifs/usePluginAutoupdateNotification.js';
import { performStartupChecks } from 'src/utils/plugins/performStartupChecks.js';
import { UserTextMessage } from 'src/components/messages/UserTextMessage.js';
import { AwsAuthStatusBox } from '../components/AwsAuthStatusBox.js';
import { useRateLimitWarningNotification } from 'src/hooks/notifs/useRateLimitWarningNotification.js';
import { useDeprecationWarningNotification } from 'src/hooks/notifs/useDeprecationWarningNotification.js';
import { useNpmDeprecationNotification } from 'src/hooks/notifs/useNpmDeprecationNotification.js';
import { useIDEStatusIndicator } from 'src/hooks/notifs/useIDEStatusIndicator.js';
import { useModelMigrationNotifications } from 'src/hooks/notifs/useModelMigrationNotifications.js';
import { useCanSwitchToExistingSubscription } from 'src/hooks/notifs/useCanSwitchToExistingSubscription.js';
import { useTeammateLifecycleNotification } from 'src/hooks/notifs/useTeammateShutdownNotification.js';
import { useFastModeNotification } from 'src/hooks/notifs/useFastModeNotification.js';
import { AutoRunIssueNotification, shouldAutoRunIssue, getAutoRunIssueReasonText, getAutoRunCommand, type AutoRunIssueReason } from '../utils/autoRunIssue.js';
import type { HookProgress } from '../types/hooks.js';
import { TungstenLiveMonitor } from '../tools/TungstenTool/TungstenLiveMonitor.js';
/* eslint-disable @typescript-eslint/no-require-imports */
const WebBrowserPanelModule = feature('WEB_BROWSER_TOOL') ? require('../tools/WebBrowserTool/WebBrowserPanel.js') as typeof import('../tools/WebBrowserTool/WebBrowserPanel.js') : null;
/* eslint-enable @typescript-eslint/no-require-imports */
import { IssueFlagBanner } from '../components/PromptInput/IssueFlagBanner.js';
import { useIssueFlagBanner } from '../hooks/useIssueFlagBanner.js';
// M1.4 stub: 原 buddy/CompanionSprite.js，src/buddy/ 已删（feature('BUDDY') 在 Loom=false，JSX 元素永不渲染）
const CompanionSprite = (): React.ReactNode => null;
const CompanionFloatingBubble = (): React.ReactNode => null;
const MIN_COLS_FOR_FULL_SPRITE = 100;
import { DevBar } from '../components/DevBar.js';
// Session manager removed - using AppState now
import type { RemoteSessionConfig } from '../remote/RemoteSessionManager.js';
import { REMOTE_SAFE_COMMANDS } from '../commands.js';
import type { RemoteMessageContent } from '../utils/teleport/api.js';
import { FullscreenLayout, useUnseenDivider, computeUnseenDivider } from '../components/FullscreenLayout.js';
import { isFullscreenEnvEnabled, maybeGetTmuxMouseHint, isMouseTrackingEnabled } from '../utils/fullscreen.js';
import { AlternateScreen } from '../ink/components/AlternateScreen.js';
import { ScrollKeybindingHandler } from '../components/ScrollKeybindingHandler.js';
import { useMessageActions, MessageActionsKeybindings, MessageActionsBar, type MessageActionsState, type MessageActionsNav, type MessageActionCaps } from '../components/messageActions.js';
import { setClipboard } from '../ink/termio/osc.js';
import type { ScrollBoxHandle } from '../ink/components/ScrollBox.js';
import { createAttachmentMessage, getQueuedCommandAttachments } from '../utils/attachments.js';

// Stable empty array for hooks that accept MCPServerConnection[] — avoids
// creating a new [] literal on every render in remote mode, which would
// cause useEffect dependency changes and infinite re-render loops.
const EMPTY_MCP_CLIENTS: MCPServerConnection[] = [];

// Stable stub for useAssistantHistory's non-KAIROS branch — avoids a new
// function identity each render, which would break composedOnScroll's memo.
const HISTORY_STUB = {
  maybeLoadOlder: (_: ScrollBoxHandle) => {}
};
// Window after a user-initiated scroll during which type-into-empty does NOT
// repin to bottom. Josh Rosen's workflow: Claude emits long output → scroll
// up to read the start → start typing → before this fix, snapped to bottom.
// https://anthropic.slack.com/archives/C07VBSHV7EV/p1773545449871739
const RECENT_SCROLL_REPIN_WINDOW_MS = 3000;

// Use LRU cache to prevent unbounded memory growth
// 100 files should be sufficient for most coding sessions while preventing
// memory issues when working across many files in large projects

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1]! + sorted[mid]!) / 2) : sorted[mid]!;
}

/**
 * Small component to display transcript mode footer with dynamic keybinding.
 * Must be rendered inside KeybindingSetup to access keybinding context.
 */
function TranscriptModeFooter(t0) {
  const $ = _c(9);
  const {
    showAllInTranscript,
    virtualScroll,
    searchBadge,
    suppressShowAll: t1,
    status
  } = t0;
  const suppressShowAll = t1 === undefined ? false : t1;
  const toggleShortcut = useShortcutDisplay("app:toggleTranscript", "Global", "ctrl+o");
  const showAllShortcut = useShortcutDisplay("transcript:toggleShowAll", "Transcript", "ctrl+e");
  const t2 = searchBadge ? " \xB7 n/N to navigate" : virtualScroll ? ` · ${figures.arrowUp}${figures.arrowDown} scroll · home/end top/bottom` : suppressShowAll ? "" : ` · ${showAllShortcut} to ${showAllInTranscript ? "collapse" : "show all"}`;
  let t3;
  if ($[0] !== t2 || $[1] !== toggleShortcut) {
    t3 = <Text dimColor={true}>Showing detailed transcript · {toggleShortcut} to toggle{t2}</Text>;
    $[0] = t2;
    $[1] = toggleShortcut;
    $[2] = t3;
  } else {
    t3 = $[2];
  }
  let t4;
  if ($[3] !== searchBadge || $[4] !== status) {
    t4 = status ? <><Box flexGrow={1} /><Text>{status} </Text></> : searchBadge ? <><Box flexGrow={1} /><Text dimColor={true}>{searchBadge.current}/{searchBadge.count}{"  "}</Text></> : null;
    $[3] = searchBadge;
    $[4] = status;
    $[5] = t4;
  } else {
    t4 = $[5];
  }
  let t5;
  if ($[6] !== t3 || $[7] !== t4) {
    t5 = <Box noSelect={true} alignItems="center" alignSelf="center" borderTopDimColor={true} borderBottom={false} borderLeft={false} borderRight={false} borderStyle="single" marginTop={1} paddingLeft={2} width="100%">{t3}{t4}</Box>;
    $[6] = t3;
    $[7] = t4;
    $[8] = t5;
  } else {
    t5 = $[8];
  }
  return t5;
}

/** less-style / bar. 1-row, same border-top styling as TranscriptModeFooter
 *  so swapping them in the bottom slot doesn't shift ScrollBox height.
 *  useSearchInput handles readline editing; we report query changes and
 *  render the counter. Incremental — re-search + highlight per keystroke. */
function TranscriptSearchBar({
  jumpRef,
  count,
  current,
  onClose,
  onCancel,
  setHighlight,
  initialQuery
}: {
  jumpRef: RefObject<JumpHandle | null>;
  count: number;
  current: number;
  /** Enter — commit. Query persists for n/N. */
  onClose: (lastQuery: string) => void;
  /** Esc/ctrl+c/ctrl+g — undo to pre-/ state. */
  onCancel: () => void;
  setHighlight: (query: string) => void;
  // Seed with the previous query (less: / shows last pattern). Mount-fire
  // of the effect re-scans with the same query — idempotent (same matches,
  // nearest-ptr, same highlights). User can edit or clear.
  initialQuery: string;
}): React.ReactNode {
  const {
    query,
    cursorOffset
  } = useSearchInput({
    isActive: true,
    initialQuery,
    onExit: () => onClose(query),
    onCancel
  });
  // Index warm-up runs before the query effect so it measures the real
  // cost — otherwise setSearchQuery fills the cache first and warm
  // reports ~0ms while the user felt the actual lag.
  // First / in a transcript session pays the extractSearchText cost.
  // Subsequent / return 0 immediately (indexWarmed ref in VML).
  // Transcript is frozen at ctrl+o so the cache stays valid.
  // Initial 'building' so warmDone is false on mount — the [query] effect
  // waits for the warm effect's first resolve instead of racing it. With
  // null initial, warmDone would be true on mount → [query] fires →
  // setSearchQuery fills cache → warm reports ~0ms while the user felt
  // the real lag.
  const [indexStatus, setIndexStatus] = React.useState<'building' | {
    ms: number;
  } | null>('building');
  React.useEffect(() => {
    let alive = true;
    const warm = jumpRef.current?.warmSearchIndex;
    if (!warm) {
      setIndexStatus(null); // VML not mounted yet — rare, skip indicator
      return;
    }
    setIndexStatus('building');
    warm().then(ms => {
      if (!alive) return;
      // <20ms = imperceptible. No point showing "indexed in 3ms".
      if (ms < 20) {
        setIndexStatus(null);
      } else {
        setIndexStatus({
          ms
        });
        setTimeout(() => alive && setIndexStatus(null), 2000);
      }
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // mount-only: bar opens once per /
  // Gate the query effect on warm completion. setHighlight stays instant
  // (screen-space overlay, no indexing). setSearchQuery (the scan) waits.
  const warmDone = indexStatus !== 'building';
  useEffect(() => {
    if (!warmDone) return;
    jumpRef.current?.setSearchQuery(query);
    setHighlight(query);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, warmDone]);
  const off = cursorOffset;
  const cursorChar = off < query.length ? query[off] : ' ';
  return <Box borderTopDimColor borderBottom={false} borderLeft={false} borderRight={false} borderStyle="single" marginTop={1} paddingLeft={2} width="100%"
  // applySearchHighlight scans the whole screen buffer. The query
  // text rendered here IS on screen — /foo matches its own 'foo' in
  // the bar. With no content matches that's the ONLY visible match →
  // gets CURRENT → underlined. noSelect makes searchHighlight.ts:76
  // skip these cells (same exclusion as gutters). You can't text-
  // select the bar either; it's transient chrome, fine.
  noSelect>
      <Text>/</Text>
      <Text>{query.slice(0, off)}</Text>
      <Text inverse>{cursorChar}</Text>
      {off < query.length && <Text>{query.slice(off + 1)}</Text>}
      <Box flexGrow={1} />
      {indexStatus === 'building' ? <Text dimColor>indexing… </Text> : indexStatus ? <Text dimColor>indexed in {indexStatus.ms}ms </Text> : count === 0 && query ? <Text color="error">no matches </Text> : count > 0 ?
    // Engine-counted (indexOf on extractSearchText). May drift from
    // render-count for ghost/phantom messages — badge is a rough
    // location hint. scanElement gives exact per-message positions
    // but counting ALL would cost ~1-3ms × matched-messages.
    <Text dimColor>
          {current}/{count}
          {'  '}
        </Text> : null}
    </Box>;
}
const TITLE_ANIMATION_FRAMES = ['⠂', '⠐'];
const TITLE_STATIC_PREFIX = '✳';
const TITLE_ANIMATION_INTERVAL_MS = 960;

/**
 * Sets the terminal tab title, with an animated prefix glyph while a query
 * is running. Isolated from REPL so the 960ms animation tick re-renders only
 * this leaf component (which returns null — pure side-effect) instead of the
 * entire REPL tree. Before extraction, the tick was ~1 REPL render/sec for
 * the duration of every turn, dragging PromptInput and friends along.
 */
function AnimatedTerminalTitle(t0) {
  const $ = _c(6);
  const {
    isAnimating,
    title,
    disabled,
    noPrefix
  } = t0;
  const terminalFocused = useTerminalFocus();
  const [frame, setFrame] = useState(0);
  let t1;
  let t2;
  if ($[0] !== disabled || $[1] !== isAnimating || $[2] !== noPrefix || $[3] !== terminalFocused) {
    t1 = () => {
      if (disabled || noPrefix || !isAnimating || !terminalFocused) {
        return;
      }
      const interval = setInterval(_temp2, TITLE_ANIMATION_INTERVAL_MS, setFrame);
      return () => clearInterval(interval);
    };
    t2 = [disabled, noPrefix, isAnimating, terminalFocused];
    $[0] = disabled;
    $[1] = isAnimating;
    $[2] = noPrefix;
    $[3] = terminalFocused;
    $[4] = t1;
    $[5] = t2;
  } else {
    t1 = $[4];
    t2 = $[5];
  }
  useEffect(t1, t2);
  const prefix = isAnimating ? TITLE_ANIMATION_FRAMES[frame] ?? TITLE_STATIC_PREFIX : TITLE_STATIC_PREFIX;
  useTerminalTitle(disabled ? null : noPrefix ? title : `${prefix} ${title}`);
  return null;
}
function _temp2(setFrame_0) {
  return setFrame_0(_temp);
}
function _temp(f) {
  return (f + 1) % TITLE_ANIMATION_FRAMES.length;
}
type ReplRuntimeBoundaryState = {
  error: Error | null;
};
class ReplRuntimeBoundary extends React.Component<{
  children: React.ReactNode;
}, ReplRuntimeBoundaryState> {
  override state: ReplRuntimeBoundaryState = {
    error: null
  };
  static override getDerivedStateFromError(error: Error): ReplRuntimeBoundaryState {
    return {
      error
    };
  }
  override componentDidCatch(error: Error): void {
    const message = error?.stack ?? error?.message ?? String(error);
    logForDebugging(`[REPL:boundary] ${message}`, {
      level: 'error'
    });
    logError(error);
  }
  override render(): React.ReactNode {
    if (!this.state.error) {
      return this.props.children;
    }
    return <Box flexDirection="column" paddingX={1} paddingY={1}>
        <Text color="warning">REPL entered restored fallback mode.</Text>
        <Text dimColor>{this.state.error.message || String(this.state.error)}</Text>
        <Text dimColor>The main screen subtree failed during startup. This session stays open so missing modules can be restored incrementally.</Text>
      </Box>;
  }
}
export type Props = {
  commands: Command[];
  debug: boolean;
  initialTools: Tool[];
  // Initial messages to populate the REPL with
  initialMessages?: MessageType[];
  // Deferred hook messages promise — REPL renders immediately and injects
  // hook messages when they resolve. Awaited before the first API call.
  pendingHookMessages?: Promise<HookResultMessage[]>;
  initialFileHistorySnapshots?: FileHistorySnapshot[];
  // Content-replacement records from a resumed session's transcript — used to
  // reconstruct contentReplacementState so the same results are re-replaced
  initialContentReplacements?: ContentReplacementRecord[];
  // Initial agent context for session resume (name/color set via /rename or /color)
  initialAgentName?: string;
  initialAgentColor?: AgentColorName;
  mcpClients?: MCPServerConnection[];
  dynamicMcpConfig?: Record<string, ScopedMcpServerConfig>;
  autoConnectIdeFlag?: boolean;
  strictMcpConfig?: boolean;
  systemPrompt?: string;
  appendSystemPrompt?: string;
  identitySystemPrompt?: string;
  // Optional callback invoked before query execution
  // Called after user message is added to conversation but before API call
  // Return false to prevent query execution
  onBeforeQuery?: (input: string, newMessages: MessageType[]) => Promise<boolean>;
  // Optional callback when a turn completes (model finishes responding)
  onTurnComplete?: (messages: MessageType[]) => void | Promise<void>;
  // When true, disables REPL input (hides prompt and prevents message selector)
  disabled?: boolean;
  // Optional agent definition to use for the main thread
  mainThreadAgentDefinition?: AgentDefinition;
  // When true, disables all slash commands
  disableSlashCommands?: boolean;
  // Task list id: when set, enables tasks mode that watches a task list and auto-processes tasks.
  taskListId?: string;
  // Remote session config for --remote mode (uses CCR as execution engine)
  remoteSessionConfig?: RemoteSessionConfig;
  // Direct connect config for `claude connect` mode (connects to a claude server)
  directConnectConfig?: DirectConnectConfig;
  // SSH session for `claude ssh` mode (local REPL, remote tools over ssh)
  sshSession?: SSHSession;
  // Thinking configuration to use when thinking is enabled
  thinkingConfig: ThinkingConfig;
  integrationSessionOwner?: InteractiveIntegrationSessionOwner;
};
export type Screen = 'prompt' | 'transcript';
export function REPL({
  commands: initialCommands,
  debug,
  initialTools,
  initialMessages,
  pendingHookMessages,
  initialFileHistorySnapshots,
  initialContentReplacements,
  initialAgentName,
  initialAgentColor,
  mcpClients: initialMcpClients,
  dynamicMcpConfig: initialDynamicMcpConfig,
  autoConnectIdeFlag,
  strictMcpConfig = false,
  systemPrompt: customSystemPrompt,
  appendSystemPrompt,
  identitySystemPrompt,
  onBeforeQuery,
  onTurnComplete,
  disabled = false,
  mainThreadAgentDefinition: initialMainThreadAgentDefinition,
  disableSlashCommands = false,
  taskListId,
  remoteSessionConfig,
  directConnectConfig,
  sshSession,
  thinkingConfig,
  integrationSessionOwner
}: Props): React.ReactNode {
  const isRemoteSession = !!remoteSessionConfig;

  // Env-var gates hoisted to mount-time — isEnvTruthy does toLowerCase+trim+
  // includes, and these were on the render path (hot during PageUp spam).
  const titleDisabled = useMemo(() => isEnvTruthy(process.env.LOOM_DISABLE_TERMINAL_TITLE), []);
  const moreRightEnabled = useMemo(() => false, []);
  const disableVirtualScroll = useMemo(() => isEnvTruthy(process.env.LOOM_DISABLE_VIRTUAL_SCROLL), []);
  const disableMessageActions = feature('MESSAGE_ACTIONS') ?
  // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
  useMemo(() => isEnvTruthy(process.env.LOOM_DISABLE_MESSAGE_ACTIONS), []) : false;

  // Log REPL mount/unmount lifecycle
  useEffect(() => {
    logForDebugging(`[REPL:mount] REPL mounted, disabled=${disabled}`);
    return () => logForDebugging(`[REPL:unmount] REPL unmounting`);
  }, [disabled]);
  useEffect(() => {
    return () => {
      void integrationSessionOwner?.dispose();
    };
  }, [integrationSessionOwner]);

  // Agent definition is state so /resume can update it mid-session
  const [mainThreadAgentDefinition, setMainThreadAgentDefinition] = useState(initialMainThreadAgentDefinition);
  const toolPermissionContext = useAppState(s => s.toolPermissionContext);
  const verbose = useAppState(s => s.verbose);
  const mcp = useAppState(s => s.mcp);
  const plugins = useAppState(s => s.plugins);
  const agentDefinitions = useAppState(s => s.agentDefinitions);
  const fileHistory = useAppState(s => s.fileHistory);
  const initialMessage = useAppState(s => s.initialMessage);
  const queuedCommands = useCommandQueue();
  // feature() is a build-time constant — dead code elimination removes the hook
  // call entirely in external builds, so this is safe despite looking conditional.
  // These fields contain excluded strings that must not appear in external builds.
  const spinnerTip = useAppState(s => s.spinnerTip);
  const showExpandedTodos = useAppState(s => s.expandedView) === 'tasks';
  const pendingWorkerRequest = useAppState(s => s.pendingWorkerRequest);
  const pendingSandboxRequest = useAppState(s => s.pendingSandboxRequest);
  const teamContext = useAppState(s => s.teamContext);
  const tasks = useAppState(s => s.tasks);
  const workerSandboxPermissions = useAppState(s => s.workerSandboxPermissions);
  const elicitation = useAppState(s => s.elicitation);
  const ultraplanPendingChoice = useAppState(s => s.ultraplanPendingChoice);
  const ultraplanLaunchPending = useAppState(s => s.ultraplanLaunchPending);
  const viewingAgentTaskId = useAppState(s => s.viewingAgentTaskId);
  const setAppState = useSetAppState();

  // Bootstrap: retained local_agent that hasn't loaded disk yet → read
  // sidechain JSONL and UUID-merge with whatever stream has appended so far.
  // Stream appends immediately on retain (no defer); bootstrap fills the
  // prefix. Disk-write-before-yield means live is always a suffix of disk.
  const viewedLocalAgent = viewingAgentTaskId ? tasks[viewingAgentTaskId] : undefined;
  const needsBootstrap = isLocalAgentTask(viewedLocalAgent) && viewedLocalAgent.retain && !viewedLocalAgent.diskLoaded;
  useEffect(() => {
    if (!viewingAgentTaskId || !needsBootstrap) return;
    const taskId = viewingAgentTaskId;
    void getAgentTranscript(asAgentId(taskId)).then(result => {
      setAppState(prev => {
        const t = prev.tasks[taskId];
        if (!isLocalAgentTask(t) || t.diskLoaded || !t.retain) return prev;
        const live = t.messages ?? [];
        const liveUuids = new Set(live.map(m => m.uuid));
        const diskOnly = result ? result.messages.filter(m => !liveUuids.has(m.uuid)) : [];
        return {
          ...prev,
          tasks: {
            ...prev.tasks,
            [taskId]: {
              ...t,
              messages: [...diskOnly, ...live],
              diskLoaded: true
            }
          }
        };
      });
    });
  }, [viewingAgentTaskId, needsBootstrap, setAppState]);
  const store = useAppStateStore();
  const terminal = useTerminalNotification();
  const mainLoopModel = useMainLoopModel();

  // Note: standaloneAgentContext is initialized in main.tsx (via initialState) or
  // ResumeConversation.tsx (via setAppState before rendering REPL) to avoid
  // useEffect-based state initialization on mount (per CLAUDE.md guidelines)

  // Local state for commands (hot-reloadable when skill files change)
  const [localCommands, setLocalCommands] = useState(initialCommands);

  // Watch for skill file changes and reload all commands
  useSkillsChange(isRemoteSession ? undefined : getProjectRoot(), setLocalCommands);

  // Track proactive mode for tools dependency - SleepTool filters by proactive state
  const proactiveActive = React.useSyncExternalStore(proactiveModule?.subscribeToProactiveChanges ?? PROACTIVE_NO_OP_SUBSCRIBE, proactiveModule?.isProactiveActive ?? PROACTIVE_FALSE);

  // BriefTool.isEnabled() reads getUserMsgOptIn() from bootstrap state, which
  // /brief flips mid-session alongside isBriefOnly. The memo below needs a
  // React-visible dep to re-run getTools() when that happens; isBriefOnly is
  // the AppState mirror that triggers the re-render. Without this, toggling
  // /brief mid-session leaves the stale tool list (no SendUserMessage) and
  // the model emits plain text the brief filter hides.
  const isBriefOnly = useAppState(s => s.isBriefOnly);
  const localTools = useMemo(() => getTools(toolPermissionContext), [toolPermissionContext, proactiveActive, isBriefOnly]);
  useKickOffCheckAndDisableBypassPermissionsIfNeeded();
  useKickOffCheckAndDisableAutoModeIfNeeded();
  const [dynamicMcpConfig, setDynamicMcpConfig] = useState<Record<string, ScopedMcpServerConfig> | undefined>(initialDynamicMcpConfig);
  const onChangeDynamicMcpConfig = useCallback((config: Record<string, ScopedMcpServerConfig>) => {
    setDynamicMcpConfig(config);
  }, [setDynamicMcpConfig]);
  const [screen, setScreen] = useState<Screen>('prompt');
  const [showAllInTranscript, setShowAllInTranscript] = useState(false);
  // [ forces the dump-to-scrollback path inside transcript mode. Separate
  // from LOOM_NO_FLICKER=0 (which is process-lifetime) — this is
  // ephemeral, reset on transcript exit. Diagnostic escape hatch so
  // terminal/tmux native cmd-F can search the full flat render.
  const [dumpMode, setDumpMode] = useState(false);
  // v-for-editor render progress. Inline in the footer — notifications
  // render inside PromptInput which isn't mounted in transcript.
  const [editorStatus, setEditorStatus] = useState('');
  // Incremented on transcript exit. Async v-render captures this at start;
  // each status write no-ops if stale (user left transcript mid-render —
  // the stable setState would otherwise stamp a ghost toast into the next
  // session). Also clears any pending 4s auto-clear.
  const editorGenRef = useRef(0);
  const editorTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const editorRenderingRef = useRef(false);
  const {
    addNotification,
    removeNotification
  } = useNotifications();

  // eslint-disable-next-line prefer-const
  let trySuggestBgPRIntercept = SUGGEST_BG_PR_NOOP;
  const mcpClients = useMergedClients(initialMcpClients, mcp.clients);

  // IDE integration
  const [ideSelection, setIDESelection] = useState<IDESelection | undefined>(undefined);
  const [ideToInstallExtension, setIDEToInstallExtension] = useState<IdeType | null>(null);
  const [ideInstallationStatus, setIDEInstallationStatus] = useState<IDEExtensionInstallationStatus | null>(null);
  const [showIdeOnboarding, setShowIdeOnboarding] = useState(false);
  // Dead code elimination: model switch callout state (ant-only)
  const [showModelSwitchCallout, setShowModelSwitchCallout] = useState(() => false);
  const [showEffortCallout, setShowEffortCallout] = useState(() => shouldShowEffortCallout(mainLoopModel));
  const showRemoteCallout = useAppState(s => s.showRemoteCallout);
  const [showDesktopUpsellStartup, setShowDesktopUpsellStartup] = useState(() => shouldShowDesktopUpsellStartup());
  // notifications
  useModelMigrationNotifications();
  useCanSwitchToExistingSubscription();
  useIDEStatusIndicator({
    ideSelection,
    mcpClients,
    ideInstallationStatus
  });
  useMcpConnectivityStatus({
    mcpClients
  });
  useAutoModeUnavailableNotification();
  usePluginInstallationStatus();
  usePluginAutoupdateNotification();
  useSettingsErrors();
  useRateLimitWarningNotification(mainLoopModel);
  useFastModeNotification();
  useDeprecationWarningNotification(mainLoopModel);
  useNpmDeprecationNotification();
  useAntOrgWarningNotification();
  useInstallMessages();
  useChromeExtensionNotification();
  useOfficialMarketplaceNotification();
  useLspInitializationNotification();
  useTeammateLifecycleNotification();
  const {
    recommendation: lspRecommendation,
    handleResponse: handleLspResponse
  } = useLspPluginRecommendation();
  const {
    recommendation: hintRecommendation,
    handleResponse: handleHintResponse
  } = useClaudeCodeHintRecommendation();

  // Memoize the combined initial tools array to prevent reference changes
  const combinedInitialTools = useMemo(() => {
    return [...localTools, ...initialTools];
  }, [localTools, initialTools]);

  // Initialize plugin management
  useManagePlugins({
    enabled: !isRemoteSession
  });
  const tasksV2 = useTasksV2WithCollapseEffect();

  // Start background plugin installations

  // SECURITY: This code is guaranteed to run ONLY after the "trust this folder" dialog
  // has been confirmed by the user. The trust dialog is shown in cli.tsx (line ~387)
  // before the REPL component is rendered. The dialog blocks execution until the user
  // accepts, and only then is the REPL component mounted and this effect runs.
  // This ensures that plugin installations from repository and user settings only
  // happen after explicit user consent to trust the current working directory.
  useEffect(() => {
    if (isRemoteSession) return;
    void performStartupChecks(setAppState);
  }, [setAppState, isRemoteSession]);

  // Allow Claude in Chrome MCP to send prompts through MCP notifications
  // and sync permission mode changes to the Chrome extension
  usePromptsFromClaudeInChrome(isRemoteSession ? EMPTY_MCP_CLIENTS : mcpClients, toolPermissionContext.mode);

  // Initialize swarm features: teammate hooks and context
  // Handles both fresh spawns and resumed teammate sessions
  useSwarmInitialization(setAppState, initialMessages, {
    enabled: !isRemoteSession
  });
  const mergedTools = useMergedTools(combinedInitialTools, mcp.tools, toolPermissionContext);

  // Apply agent tool restrictions if mainThreadAgentDefinition is set
  const {
    tools,
    allowedAgentTypes
  } = useMemo(() => {
    if (!mainThreadAgentDefinition) {
      return {
        tools: mergedTools,
        allowedAgentTypes: undefined as string[] | undefined
      };
    }
    const resolved = resolveAgentTools(mainThreadAgentDefinition, mergedTools, false, true);
    return {
      tools: resolved.resolvedTools,
      allowedAgentTypes: resolved.allowedAgentTypes
    };
  }, [mainThreadAgentDefinition, mergedTools]);

  // Merge commands from local state, plugins, and MCP
  const commandsWithPlugins = useMergedCommands(localCommands, plugins.commands as Command[]);
  const mergedCommands = useMergedCommands(commandsWithPlugins, mcp.commands as Command[]);
  // Filter out all commands if disableSlashCommands is true
  const commands = useMemo(() => disableSlashCommands ? [] : mergedCommands, [disableSlashCommands, mergedCommands]);
  useIdeLogging(isRemoteSession ? EMPTY_MCP_CLIENTS : mcp.clients);
  useIdeSelection(isRemoteSession ? EMPTY_MCP_CLIENTS : mcp.clients, setIDESelection);
  const [streamMode, setStreamMode] = useState<SpinnerMode>('responding');
  // Ref mirror so onSubmit can read the latest value without adding
  // streamMode to its deps. streamMode flips between
  // requesting/responding/tool-use ~10x per turn during streaming; having it
  // in onSubmit's deps was recreating onSubmit on every flip, which
  // cascaded into PromptInput prop churn and downstream useCallback/useMemo
  // invalidation. The only consumers inside callbacks are debug logging and
  // telemetry (handlePromptSubmit.ts), so a stale-by-one-render value is
  // harmless — but ref mirrors sync on every render anyway so it's fresh.
  const streamModeRef = useRef(streamMode);
  streamModeRef.current = streamMode;
  const [streamingToolUses, setStreamingToolUses] = useState<StreamingToolUse[]>([]);
  const [streamingThinking, setStreamingThinking] = useState<StreamingThinking | null>(null);

  // Auto-hide streaming thinking after 30 seconds of being completed
  useEffect(() => {
    if (streamingThinking && !streamingThinking.isStreaming && streamingThinking.streamingEndedAt) {
      const elapsed = Date.now() - streamingThinking.streamingEndedAt;
      const remaining = 30000 - elapsed;
      if (remaining > 0) {
        const timer = setTimeout(setStreamingThinking, remaining, null);
        return () => clearTimeout(timer);
      } else {
        setStreamingThinking(null);
      }
    }
  }, [streamingThinking]);
  const [abortController, setAbortController] = useState<AbortController | null>(null);
  // Ref that always points to the current abort controller, used by the
  // REPL bridge to abort the active query when a remote interrupt arrives.
  const abortControllerRef = useRef<AbortController | null>(null);
  abortControllerRef.current = abortController;

  // Ref for the bridge result callback — set after useReplBridge initializes,
  // read in the onQuery finally block to notify mobile clients that a turn ended.
  const sendBridgeResultRef = useRef<() => void>(() => {});

  // Ref for the synchronous restore callback — set after restoreMessageSync is
  // defined, read in the onQuery finally block for auto-restore on interrupt.
  const restoreMessageSyncRef = useRef<(m: UserMessage) => void>(() => {});

  // Ref to the fullscreen layout's scroll box for keyboard scrolling.
  // Null when fullscreen mode is disabled (ref never attached).
  const scrollRef = useRef<ScrollBoxHandle>(null);
  // Separate ref for the modal slot's inner ScrollBox — passed through
  // FullscreenLayout → ModalContext so Tabs can attach it to its own
  // ScrollBox for tall content (e.g. /status's MCP-server list). NOT
  // keyboard-driven — ScrollKeybindingHandler stays on the outer ref so
  // PgUp/PgDn/wheel always scroll the transcript behind the modal.
  // Plumbing kept for future modal-scroll wiring.
  const modalScrollRef = useRef<ScrollBoxHandle>(null);
  // Timestamp of the last user-initiated scroll (wheel, PgUp/PgDn, ctrl+u,
  // End/Home, G, drag-to-scroll). Stamped in composedOnScroll — the single
  // chokepoint ScrollKeybindingHandler calls for every user scroll action.
  // Programmatic scrolls (repinScroll's scrollToBottom, sticky auto-follow)
  // do NOT go through composedOnScroll, so they don't stamp this. Ref not
  // state: no re-render on every wheel tick.
  const lastUserScrollTsRef = useRef(0);

  // Synchronous state machine for the query lifecycle. Replaces the
  // error-prone dual-state pattern where isLoading (React state, async
  // batched) and isQueryRunning (ref, sync) could desync. See QueryGuard.ts.
  const queryGuard = React.useRef(new QueryGuard()).current;

  // Subscribe to the guard — true during dispatching or running.
  // This is the single source of truth for "is a local query in flight".
  const isQueryActive = React.useSyncExternalStore(queryGuard.subscribe, queryGuard.getSnapshot);

  // Separate loading flag for operations outside the local query guard:
  // remote sessions (useRemoteSession / useDirectConnect) and foregrounded
  // background tasks (useSessionBackgrounding). These don't route through
  // onQuery / queryGuard, so they need their own spinner-visibility state.
  // Initialize true if remote mode with initial prompt (CCR processing it).
  const [isExternalLoading, setIsExternalLoadingRaw] = React.useState(remoteSessionConfig?.hasInitialPrompt ?? false);

  // Derived: any loading source active. Read-only — no setter. Local query
  // loading is driven by queryGuard (reserve/tryStart/end/cancelReservation),
  // external loading by setIsExternalLoading.
  const isLoading = isQueryActive || isExternalLoading;

  // Elapsed time is computed by SpinnerWithVerb from these refs on each
  // animation frame, avoiding a useInterval that re-renders the entire REPL.
  const [userInputOnProcessing, setUserInputOnProcessingRaw] = React.useState<string | undefined>(undefined);
  // messagesRef.current.length at the moment userInputOnProcessing was set.
  // The placeholder hides once displayedMessages grows past this — i.e. the
  // real user message has landed in the visible transcript.
  const userInputBaselineRef = React.useRef(0);
  // True while the submitted prompt is being processed but its user message
  // hasn't reached setMessages yet. setMessages uses this to keep the
  // baseline in sync when unrelated async messages (bridge status, hook
  // results, scheduled tasks) land during that window.
  const userMessagePendingRef = React.useRef(false);

  // Wall-clock time tracking refs for accurate elapsed time calculation
  const loadingStartTimeRef = React.useRef<number>(0);
  const totalPausedMsRef = React.useRef(0);
  const pauseStartTimeRef = React.useRef<number | null>(null);
  const resetTimingRefs = React.useCallback(() => {
    loadingStartTimeRef.current = Date.now();
    totalPausedMsRef.current = 0;
    pauseStartTimeRef.current = null;
  }, []);

  // Reset timing refs inline when isQueryActive transitions false→true.
  // queryGuard.reserve() (in executeUserInput) fires BEFORE processUserInput's
  // first await, but the ref reset in onQuery's try block runs AFTER. During
  // that gap, React renders the spinner with loadingStartTimeRef=0, computing
  // elapsedTimeMs = Date.now() - 0 ≈ 56 years. This inline reset runs on the
  // first render where isQueryActive is observed true — the same render that
  // first shows the spinner — so the ref is correct by the time the spinner
  // reads it. See INC-4549.
  const wasQueryActiveRef = React.useRef(false);
  if (isQueryActive && !wasQueryActiveRef.current) {
    resetTimingRefs();
  }
  wasQueryActiveRef.current = isQueryActive;

  // Wrapper for setIsExternalLoading that resets timing refs on transition
  // to true — SpinnerWithVerb reads these for elapsed time, so they must be
  // reset for remote sessions / foregrounded tasks too (not just local
  // queries, which reset them in onQuery). Without this, a remote-only
  // session would show ~56 years elapsed (Date.now() - 0).
  const setIsExternalLoading = React.useCallback((value: boolean) => {
    setIsExternalLoadingRaw(value);
    if (value) resetTimingRefs();
  }, [resetTimingRefs]);

  // Start time of the first turn that had swarm teammates running
  // Used to compute total elapsed time (including teammate execution) for the deferred message
  const swarmStartTimeRef = React.useRef<number | null>(null);
  const swarmBudgetInfoRef = React.useRef<{
    tokens: number;
    limit: number;
    nudges: number;
  } | undefined>(undefined);

  // Ref to track current focusedInputDialog for use in callbacks
  // This avoids stale closures when checking dialog state in timer callbacks
  const focusedInputDialogRef = React.useRef<ReturnType<typeof getFocusedInputDialog>>(undefined);

  // How long after the last keystroke before deferred dialogs are shown
  const PROMPT_SUPPRESSION_MS = 1500;
  // True when user is actively typing — defers interrupt dialogs so keystrokes
  // don't accidentally dismiss or answer a permission prompt the user hasn't read yet.
  const [isPromptInputActive, setIsPromptInputActive] = React.useState(false);
  const [autoUpdaterResult, setAutoUpdaterResult] = useState<AutoUpdaterResult | null>(null);
  useEffect(() => {
    if (autoUpdaterResult?.notifications) {
      autoUpdaterResult.notifications.forEach(notification => {
        addNotification({
          key: 'auto-updater-notification',
          text: notification,
          priority: 'low'
        });
      });
    }
  }, [autoUpdaterResult, addNotification]);

  // tmux + fullscreen + `mouse off`: one-time hint that wheel won't scroll.
  // We no longer mutate tmux's session-scoped mouse option (it poisoned
  // sibling panes); tmux users already know this tradeoff from vim/less.
  useEffect(() => {
    if (isFullscreenEnvEnabled()) {
      void maybeGetTmuxMouseHint().then(hint => {
        if (hint) {
          addNotification({
            key: 'tmux-mouse-hint',
            text: hint,
            priority: 'low'
          });
        }
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [showUndercoverCallout, setShowUndercoverCallout] = useState(false);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [toolJSX, setToolJSXInternal] = useState<{
    jsx: React.ReactNode | null;
    shouldHidePromptInput: boolean;
    shouldContinueAnimation?: true;
    showSpinner?: boolean;
    isLocalJSXCommand?: boolean;
    isImmediate?: boolean;
  } | null>(null);

  // Track local JSX commands separately so tools can't overwrite them.
  // This enables "immediate" commands (like /btw) to persist while Claude is processing.
  const localJSXCommandRef = useRef<{
    jsx: React.ReactNode | null;
    shouldHidePromptInput: boolean;
    shouldContinueAnimation?: true;
    showSpinner?: boolean;
    isLocalJSXCommand: true;
  } | null>(null);

  // Wrapper for setToolJSX that preserves local JSX commands (like /btw).
  // When a local JSX command is active, we ignore updates from tools
  // unless they explicitly set clearLocalJSX: true (from onDone callbacks).
  //
  // TO ADD A NEW IMMEDIATE COMMAND:
  // 1. Set `immediate: true` in the command definition
  // 2. Set `isLocalJSXCommand: true` when calling setToolJSX in the command's JSX
  // 3. In the onDone callback, use `setToolJSX({ jsx: null, shouldHidePromptInput: false, clearLocalJSX: true })`
  //    to explicitly clear the overlay when the user dismisses it
  const setToolJSX = useCallback((args: {
    jsx: React.ReactNode | null;
    shouldHidePromptInput: boolean;
    shouldContinueAnimation?: true;
    showSpinner?: boolean;
    isLocalJSXCommand?: boolean;
    clearLocalJSX?: boolean;
  } | null) => {
    // If setting a local JSX command, store it in the ref
    if (args?.isLocalJSXCommand) {
      const {
        clearLocalJSX: _,
        ...rest
      } = args;
      localJSXCommandRef.current = {
        ...rest,
        isLocalJSXCommand: true
      };
      setToolJSXInternal(rest);
      return;
    }

    // If there's an active local JSX command in the ref
    if (localJSXCommandRef.current) {
      // Allow clearing only if explicitly requested (from onDone callbacks)
      if (args?.clearLocalJSX) {
        localJSXCommandRef.current = null;
        setToolJSXInternal(null);
        return;
      }
      // Otherwise, keep the local JSX command visible - ignore tool updates
      return;
    }

    // No active local JSX command, allow any update
    if (args?.clearLocalJSX) {
      setToolJSXInternal(null);
      return;
    }
    setToolJSXInternal(args);
  }, []);
  const [toolUseConfirmQueue, setToolUseConfirmQueue] = useState<ToolUseConfirm[]>([]);
  // Sticky footer JSX registered by permission request components (currently
  // only ExitPlanModePermissionRequest). Renders in FullscreenLayout's `bottom`
  // slot so response options stay visible while the user scrolls a long plan.
  const [permissionStickyFooter, setPermissionStickyFooter] = useState<React.ReactNode | null>(null);
  const [sandboxPermissionRequestQueue, setSandboxPermissionRequestQueue] = useState<Array<{
    hostPattern: NetworkHostPattern;
    resolvePromise: (allowConnection: boolean) => void;
  }>>([]);
  const [promptQueue, setPromptQueue] = useState<Array<{
    request: PromptRequest;
    title: string;
    toolInputSummary?: string | null;
    resolve: (response: PromptResponse) => void;
    reject: (error: Error) => void;
  }>>([]);

  // Track bridge cleanup functions for sandbox permission requests so the
  // local dialog handler can cancel the remote prompt when the local user
  // responds first. Keyed by host to support concurrent same-host requests.
  const sandboxBridgeCleanupRef = useRef<Map<string, Array<() => void>>>(new Map());

  // -- Terminal title management
  // Session title (set via /rename or restored on resume) wins over
  // the agent name, which wins over the Haiku-extracted topic;
  // all fall back to the product name.
  const terminalTitleFromRename = useAppState(s => s.settings.terminalTitleFromRename) !== false;
  const sessionTitle = terminalTitleFromRename ? getCurrentSessionTitle(getSessionId()) : undefined;
  const [haikuTitle, setHaikuTitle] = useState<string>();
  // Gates the one-shot Haiku call that generates the tab title. Seeded true
  // on resume (initialMessages present) so we don't re-title a resumed
  // session from mid-conversation context.
  const haikuTitleAttemptedRef = useRef((initialMessages?.length ?? 0) > 0);
  const agentTitle = mainThreadAgentDefinition?.agentType;
  const terminalTitle = sessionTitle ?? agentTitle ?? haikuTitle ?? LOOM_PRODUCT_NAME;
  const isWaitingForApproval = toolUseConfirmQueue.length > 0 || promptQueue.length > 0 || pendingWorkerRequest || pendingSandboxRequest;
  // Local-jsx commands (like /plugin, /config) show user-facing dialogs that
  // wait for input. Require jsx != null — if the flag is stuck true but jsx
  // is null, treat as not-showing so TextInput focus and queue processor
  // aren't deadlocked by a phantom overlay.
  const isShowingLocalJSXCommand = toolJSX?.isLocalJSXCommand === true && toolJSX?.jsx != null;
  const titleIsAnimating = isLoading && !isWaitingForApproval && !isShowingLocalJSXCommand;
  // Title animation state lives in <AnimatedTerminalTitle> so the 960ms tick
  // doesn't re-render REPL. titleDisabled/terminalTitle are still computed
  // here because onQueryImpl reads them (background session description,
  // haiku title extraction gate).

  // Prevent macOS from sleeping while Claude is working
  useEffect(() => {
    if (isLoading && !isWaitingForApproval && !isShowingLocalJSXCommand) {
      startPreventSleep();
      return () => stopPreventSleep();
    }
  }, [isLoading, isWaitingForApproval, isShowingLocalJSXCommand]);
  const sessionStatus: TabStatusKind = isWaitingForApproval || isShowingLocalJSXCommand ? 'waiting' : isLoading ? 'busy' : 'idle';
  const waitingFor = sessionStatus !== 'waiting' ? undefined : toolUseConfirmQueue.length > 0 ? `approve ${toolUseConfirmQueue[0]!.tool.name}` : pendingWorkerRequest ? 'worker request' : pendingSandboxRequest ? 'sandbox request' : isShowingLocalJSXCommand ? 'dialog open' : 'input needed';

  // Push status to the PID file for `claude ps`. Fire-and-forget; ps falls
  // back to transcript-tail derivation when this is missing/stale.
  useEffect(() => {
    if (feature('BG_SESSIONS')) {
      void updateSessionActivity({
        status: sessionStatus,
        waitingFor
      });
    }
  }, [sessionStatus, waitingFor]);

  // 3P default: off — OSC 21337 is ant-only while the spec stabilizes.
  // Gated so we can roll back if the sidebar indicator conflicts with
  // the title spinner in terminals that render both. When the flag is
  // on, the user-facing config setting controls whether it's active.
  const tabStatusGateEnabled = getFeatureValue_CACHED_MAY_BE_STALE('tengu_terminal_sidebar', false);
  const showStatusInTerminalTab = tabStatusGateEnabled && (getGlobalConfig().showStatusInTerminalTab ?? false);
  useTabStatus(titleDisabled || !showStatusInTerminalTab ? null : sessionStatus);

  // Register the leader's setToolUseConfirmQueue for in-process teammates
  useEffect(() => {
    registerLeaderToolUseConfirmQueue(setToolUseConfirmQueue);
    return () => unregisterLeaderToolUseConfirmQueue();
  }, [setToolUseConfirmQueue]);
  const [messages, rawSetMessages] = useState<MessageType[]>(initialMessages ?? []);
  const messagesRef = useRef(messages);
  // Stores the willowMode variant that was shown (or false if no hint shown).
  // Captured at hint_shown time so hint_converted telemetry reports the same
  // variant — the GrowthBook value shouldn't change mid-session, but reading
  // it once guarantees consistency between the paired events.
  const idleHintShownRef = useRef<string | false>(false);
  // Wrap setMessages so messagesRef is always current the instant the
  // call returns — not when React later processes the batch.  Apply the
  // updater eagerly against the ref, then hand React the computed value
  // (not the function).  rawSetMessages batching becomes last-write-wins,
  // and the last write is correct because each call composes against the
  // already-updated ref.  This is the Zustand pattern: ref is source of
  // truth, React state is the render projection.  Without this, paths
  // that queue functional updaters then synchronously read the ref
  // (e.g. handleSpeculationAccept → onQuery) see stale data.
  const setMessages = useCallback((action: React.SetStateAction<MessageType[]>) => {
    const prev = messagesRef.current;
    const next = typeof action === 'function' ? action(messagesRef.current) : action;
    messagesRef.current = next;
    if (next.length < userInputBaselineRef.current) {
      // Shrank (compact/rewind/clear) — clamp so placeholderText's length
      // check can't go stale.
      userInputBaselineRef.current = 0;
    } else if (next.length > prev.length && userMessagePendingRef.current) {
      // Grew while the submitted user message hasn't landed yet. If the
      // added messages don't include it (bridge status, hook results,
      // scheduled tasks landing async during processUserInputBase), bump
      // baseline so the placeholder stays visible. Once the user message
      // lands, stop tracking — later additions (assistant stream) should
      // not re-show the placeholder.
      const delta = next.length - prev.length;
      const added = prev.length === 0 || next[0] === prev[0] ? next.slice(-delta) : next.slice(0, delta);
      if (added.some(isHumanTurn)) {
        userMessagePendingRef.current = false;
      } else {
        userInputBaselineRef.current = next.length;
      }
    }
    rawSetMessages(next);
  }, []);
  // Capture the baseline message count alongside the placeholder text so
  // the render can hide it once displayedMessages grows past the baseline.
  const setUserInputOnProcessing = useCallback((input: string | undefined) => {
    if (input !== undefined) {
      userInputBaselineRef.current = messagesRef.current.length;
      userMessagePendingRef.current = true;
    } else {
      userMessagePendingRef.current = false;
    }
    setUserInputOnProcessingRaw(input);
  }, []);
  // Fullscreen: track the unseen-divider position. dividerIndex changes
  // only ~twice/scroll-session (first scroll-away + repin). pillVisible
  // and stickyPrompt now live in FullscreenLayout — they subscribe to
  // ScrollBox directly so per-frame scroll never re-renders REPL.
  const {
    dividerIndex,
    dividerYRef,
    onScrollAway,
    onRepin,
    jumpToNew,
    shiftDivider
  } = useUnseenDivider(messages.length);
  if (feature('AWAY_SUMMARY')) {
    // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
    useAwaySummary(messages, setMessages, isLoading);
  }
  const [cursor, setCursor] = useState<MessageActionsState | null>(null);
  const cursorNavRef = useRef<MessageActionsNav | null>(null);
  // Memoized so Messages' React.memo holds.
  const unseenDivider = useMemo(() => computeUnseenDivider(messages, dividerIndex),
  // eslint-disable-next-line react-hooks/exhaustive-deps -- length change covers appends; useUnseenDivider's count-drop guard clears dividerIndex on replace/rewind
  [dividerIndex, messages.length]);
  // Re-pin scroll to bottom and clear the unseen-messages baseline. Called
  // on any user-driven return-to-live action (submit, type-into-empty,
  // overlay appear/dismiss).
  const repinScroll = useCallback(() => {
    scrollRef.current?.scrollToBottom();
    onRepin();
    setCursor(null);
  }, [onRepin, setCursor]);
  // Backstop for the submit-handler repin at onSubmit. If a buffered stdin
  // event (wheel/drag) races between handler-fire and state-commit, the
  // handler's scrollToBottom can be undone. This effect fires on the render
  // where the user's message actually lands — tied to React's commit cycle,
  // so it can't race with stdin. Keyed on lastMsg identity (not messages.length)
  // so useAssistantHistory's prepends don't spuriously repin.
  const lastMsg = messages.at(-1);
  const lastMsgIsHuman = lastMsg != null && isHumanTurn(lastMsg);
  useEffect(() => {
    if (lastMsgIsHuman) {
      repinScroll();
    }
  }, [lastMsgIsHuman, lastMsg, repinScroll]);
  // Assistant-chat: lazy-load remote history on scroll-up. No-op unless
  // KAIROS build + config.viewerOnly. feature() is build-time constant so
  // the branch is dead-code-eliminated in non-KAIROS builds (same pattern
  // as useUnseenDivider above).
  const {
    maybeLoadOlder
  } = feature('KAIROS') ?
  // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
  useAssistantHistory({
    config: remoteSessionConfig,
    setMessages,
    scrollRef,
    onPrepend: shiftDivider
  }) : HISTORY_STUB;
  // Compose useUnseenDivider's callbacks with the lazy-load trigger.
  const composedOnScroll = useCallback((sticky: boolean, handle: ScrollBoxHandle) => {
    lastUserScrollTsRef.current = Date.now();
    if (sticky) {
      onRepin();
    } else {
      onScrollAway(handle);
      if (feature('KAIROS')) maybeLoadOlder(handle);
      // Dismiss the companion bubble on scroll — it's absolute-positioned
      // at bottom-right and covers transcript content. Scrolling = user is
      // trying to read something under it.
      if (feature('BUDDY')) {
        setAppState(prev => prev.companionReaction === undefined ? prev : {
          ...prev,
          companionReaction: undefined
        });
      }
    }
  }, [onRepin, onScrollAway, maybeLoadOlder, setAppState]);
  // Deferred SessionStart hook messages — REPL renders immediately and
  // hook messages are injected when they resolve. awaitPendingHooks()
  // must be called before the first API call so the model sees hook context.
  const awaitPendingHooks = useDeferredHookMessages(pendingHookMessages, setMessages);

  // LOOM PATCH（2026-08-05）用户可见通知的 TUI 渲染端
  // （spec docs/specs/2026-08-05-tui-error-notice-visibility-design.md）。
  // error_notice 的原发射口 enqueueSdkEvent 在交互式会话直接 no-op（队列只有 daemon 与
  // --print 两个消费者），于是隧道回落、黑名单停止这类通知在 TUI 下静默消失。此处是那条
  // 链在 TUI 侧的落点：转成 warning 级 system 消息进消息流 —— SystemTextMessage 的默认分支
  // 已按 level 着色渲染，无需新增渲染分支；system 消息也不进模型上下文
  // （normalizeMessagesForAPI 只返回 user/assistant）。
  // 注册当下会把 mount 前积压的通知冲出（启动期的隧道回落属于这一类）。
  useEffect(() => {
    setTuiNoticeListener(frame => {
      setMessages(prev => [...prev, createSystemMessage(frame.message, 'warning')]);
    });
    return () => setTuiNoticeListener(null);
  }, [setMessages]);

  // Deferred messages for the Messages component — renders at transition
  // priority so the reconciler yields every 5ms, keeping input responsive
  // while the expensive message processing pipeline runs.
  const deferredMessages = useDeferredValue(messages);
  const deferredBehind = messages.length - deferredMessages.length;
  if (deferredBehind > 0) {
    logForDebugging(`[useDeferredValue] Messages deferred by ${deferredBehind} (${deferredMessages.length}→${messages.length})`);
  }

  // Frozen state for transcript mode - stores lengths instead of cloning arrays for memory efficiency
  const [frozenTranscriptState, setFrozenTranscriptState] = useState<{
    messagesLength: number;
    streamingToolUsesLength: number;
  } | null>(null);
  // Initialize input with any early input that was captured before REPL was ready.
  // Using lazy initialization ensures cursor offset is set correctly in PromptInput.
  const [inputValue, setInputValueRaw] = useState(() => consumeEarlyInput());
  const inputValueRef = useRef(inputValue);
  inputValueRef.current = inputValue;
  const insertTextRef = useRef<{
    insert: (text: string) => void;
    setInputWithCursor: (value: string, cursor: number) => void;
    cursorOffset: number;
  } | null>(null);

  // Wrap setInputValue to co-locate suppression state updates.
  // Both setState calls happen in the same synchronous context so React
  // batches them into a single render, eliminating the extra render that
  // the previous useEffect → setState pattern caused.
  const setInputValue = useCallback((value: string) => {
    if (trySuggestBgPRIntercept(inputValueRef.current, value)) return;
    // In fullscreen mode, typing into an empty prompt re-pins scroll to
    // bottom. Only fires on empty→non-empty so scrolling up to reference
    // something while composing a message doesn't yank the view back on
    // every keystroke. Restores the pre-fullscreen muscle memory of
    // typing to snap back to the end of the conversation.
    // Skipped if the user scrolled within the last 3s — they're actively
    // reading, not lost. lastUserScrollTsRef starts at 0 so the first-
    // ever keypress (no scroll yet) always repins.
    if (inputValueRef.current === '' && value !== '' && Date.now() - lastUserScrollTsRef.current >= RECENT_SCROLL_REPIN_WINDOW_MS) {
      repinScroll();
    }
    // Sync ref immediately (like setMessages) so callers that read
    // inputValueRef before React commits — e.g. the auto-restore finally
    // block's `=== ''` guard — see the fresh value, not the stale render.
    inputValueRef.current = value;
    setInputValueRaw(value);
    setIsPromptInputActive(value.trim().length > 0);
  }, [setIsPromptInputActive, repinScroll, trySuggestBgPRIntercept]);

  // Schedule a timeout to stop suppressing dialogs after the user stops typing.
  // Only manages the timeout — the immediate activation is handled by setInputValue above.
  useEffect(() => {
    if (inputValue.trim().length === 0) return;
    const timer = setTimeout(setIsPromptInputActive, PROMPT_SUPPRESSION_MS, false);
    return () => clearTimeout(timer);
  }, [inputValue]);
  const [inputMode, setInputMode] = useState<PromptInputMode>('prompt');
  const [stashedPrompt, setStashedPrompt] = useState<{
    text: string;
    cursorOffset: number;
    pastedContents: Record<number, PastedContent>;
  } | undefined>();

  // Callback to filter commands based on CCR's available slash commands
  const handleRemoteInit = useCallback((remoteSlashCommands: string[]) => {
    const remoteCommandSet = new Set(remoteSlashCommands);
    // Keep commands that CCR lists OR that are in the local-safe set
    setLocalCommands(prev => prev.filter(cmd => remoteCommandSet.has(cmd.name) || REMOTE_SAFE_COMMANDS.has(cmd)));
  }, [setLocalCommands]);
  const [inProgressToolUseIDs, setInProgressToolUseIDs] = useState<Set<string>>(new Set());
  const hasInterruptibleToolInProgressRef = useRef(false);

  // Remote session hook - manages WebSocket connection and message handling for --remote mode
  const remoteSession = useRemoteSession({
    config: remoteSessionConfig,
    setMessages,
    setIsLoading: setIsExternalLoading,
    onInit: handleRemoteInit,
    setToolUseConfirmQueue,
    tools: combinedInitialTools,
    setStreamingToolUses,
    setStreamMode,
    setInProgressToolUseIDs
  });

  // Direct connect hook - manages WebSocket to a claude server for `claude connect` mode
  const directConnect = useDirectConnect({
    config: directConnectConfig,
    setMessages,
    setIsLoading: setIsExternalLoading,
    setToolUseConfirmQueue,
    tools: combinedInitialTools
  });

  // SSH session hook - manages ssh child process for `claude ssh` mode.
  // Same callback shape as useDirectConnect; only the transport under the
  // hood differs (ChildProcess stdin/stdout vs WebSocket).
  const sshRemote = useSSHSession({
    session: sshSession,
    setMessages,
    setIsLoading: setIsExternalLoading,
    setToolUseConfirmQueue,
    tools: combinedInitialTools
  });

  // Use whichever remote mode is active
  const activeRemote = sshRemote.isRemoteMode ? sshRemote : directConnect.isRemoteMode ? directConnect : remoteSession;
  const [pastedContents, setPastedContents] = useState<Record<number, PastedContent>>({});
  const [submitCount, setSubmitCount] = useState(0);
  // Ref instead of state to avoid triggering React re-renders on every
  // streaming text_delta. The spinner reads this via its animation timer.
  const responseLengthRef = useRef(0);
  // API performance metrics ref for ant-only spinner display (TTFT/OTPS).
  // Accumulates metrics from all API requests in a turn for P50 aggregation.
  const apiMetricsRef = useRef<Array<{
    ttftMs: number;
    firstTokenTime: number;
    lastTokenTime: number;
    responseLengthBaseline: number;
    // Tracks responseLengthRef at the time of the last content addition.
    // Updated by both streaming deltas and subagent message content.
    // lastTokenTime is also updated at the same time, so the OTPS
    // denominator correctly includes subagent processing time.
    endResponseLength: number;
  }>>([]);
  const setResponseLength = useCallback((f: (prev: number) => number) => {
    const prev = responseLengthRef.current;
    responseLengthRef.current = f(prev);
    // When content is added (not a compaction reset), update the latest
    // metrics entry so OTPS reflects all content generation activity.
    // Updating lastTokenTime here ensures the denominator includes both
    // streaming time AND subagent execution time, preventing inflation.
    if (responseLengthRef.current > prev) {
      const entries = apiMetricsRef.current;
      if (entries.length > 0) {
        const lastEntry = entries.at(-1)!;
        lastEntry.lastTokenTime = Date.now();
        lastEntry.endResponseLength = responseLengthRef.current;
      }
    }
  }, []);

  // Streaming text display: set state directly per delta (Ink's 16ms render
  // throttle batches rapid updates). Cleared on message arrival (messages.ts)
  // so displayedMessages switches from deferredMessages to messages atomically.
  const [streamingText, setStreamingText] = useState<string | null>(null);
  const reducedMotion = useAppState(s => s.settings.prefersReducedMotion) ?? false;
  const showStreamingText = !reducedMotion && !hasCursorUpViewportYankBug();
  const onStreamingText = useCallback((f: (current: string | null) => string | null) => {
    if (!showStreamingText) return;
    setStreamingText(f);
  }, [showStreamingText]);

  // Hide the in-progress source line so text streams line-by-line, not
  // char-by-char. lastIndexOf returns -1 when no newline, giving '' → null.
  // Guard on showStreamingText so toggling reducedMotion mid-stream
  // immediately hides the streaming preview.
  const visibleStreamingText = streamingText && showStreamingText ? streamingText.substring(0, streamingText.lastIndexOf('\n') + 1) || null : null;
  const [lastQueryCompletionTime, setLastQueryCompletionTime] = useState(0);
  const [spinnerMessage, setSpinnerMessage] = useState<string | null>(null);
  const [spinnerColor, setSpinnerColor] = useState<keyof Theme | null>(null);
  const [spinnerShimmerColor, setSpinnerShimmerColor] = useState<keyof Theme | null>(null);
  const [isMessageSelectorVisible, setIsMessageSelectorVisible] = useState(false);
  const [messageSelectorPreselect, setMessageSelectorPreselect] = useState<UserMessage | undefined>(undefined);
  const [showCostDialog, setShowCostDialog] = useState(false);
  const [conversationId, setConversationId] = useState(randomUUID());

  // Idle-return dialog: shown when user submits after a long idle gap
  const [idleReturnPending, setIdleReturnPending] = useState<{
    input: string;
    idleMinutes: number;
  } | null>(null);
  const skipIdleCheckRef = useRef(false);
  const lastQueryCompletionTimeRef = useRef(lastQueryCompletionTime);
  lastQueryCompletionTimeRef.current = lastQueryCompletionTime;

  // Aggregate tool result budget: per-conversation decision tracking.
  // When the GrowthBook flag is on, query.ts enforces the budget; when
  // off (undefined), enforcement is skipped entirely. Stale entries after
  // /clear, rewind, or compact are harmless (tool_use_ids are UUIDs, stale
  // keys are never looked up). Memory is bounded by total replacement count
  // × ~2KB preview over the REPL lifetime — negligible.
  //
  // Lazy init via useState initializer — useRef(expr) evaluates expr on every
  // render (React ignores it after first, but the computation still runs).
  // For large resumed sessions, reconstruction does O(messages × blocks)
  // work; we only want that once.
  const [contentReplacementStateRef] = useState(() => ({
    current: provisionContentReplacementState(initialMessages, initialContentReplacements)
  }));
  const [haveShownCostDialog, setHaveShownCostDialog] = useState(getGlobalConfig().hasAcknowledgedCostThreshold);
  const [vimMode, setVimMode] = useState<VimMode>('INSERT');
  const [showBashesDialog, setShowBashesDialog] = useState<string | boolean>(false);
  const [isSearchingHistory, setIsSearchingHistory] = useState(false);
  const [isHelpOpen, setIsHelpOpen] = useState(false);

  // showBashesDialog is REPL-level so it survives PromptInput unmounting.
  // When ultraplan approval fires while the pill dialog is open, PromptInput
  // unmounts (focusedInputDialog → 'ultraplan-choice') but this stays true;
  // after accepting, PromptInput remounts into an empty "No tasks" dialog
  // (the completed ultraplan task has been filtered out). Close it here.
  useEffect(() => {
    if (ultraplanPendingChoice && showBashesDialog) {
      setShowBashesDialog(false);
    }
  }, [ultraplanPendingChoice, showBashesDialog]);
  const isTerminalFocused = useTerminalFocus();
  const terminalFocusRef = useRef(isTerminalFocused);
  terminalFocusRef.current = isTerminalFocused;
  const [theme] = useTheme();

  // resetLoadingState runs twice per turn (onQueryImpl tail + onQuery finally).
  // Without this guard, both calls pick a tip → two recordShownTip → two
  // saveGlobalConfig writes back-to-back. Reset at submit in onSubmit.
  const tipPickedThisTurnRef = React.useRef(false);
  const pickNewSpinnerTip = useCallback(() => {
    if (tipPickedThisTurnRef.current) return;
    tipPickedThisTurnRef.current = true;
    const newMessages = messagesRef.current.slice(bashToolsProcessedIdx.current);
    for (const tool of extractBashToolsFromMessages(newMessages)) {
      bashTools.current.add(tool);
    }
    bashToolsProcessedIdx.current = messagesRef.current.length;
    void getTipToShowOnSpinner({
      theme,
      readFileState: readFileState.current,
      bashTools: bashTools.current
    }).then(async tip => {
      if (tip) {
        const content = await tip.content({
          theme
        });
        setAppState(prev => ({
          ...prev,
          spinnerTip: content
        }));
        recordShownTip(tip);
      } else {
        setAppState(prev => {
          if (prev.spinnerTip === undefined) return prev;
          return {
            ...prev,
            spinnerTip: undefined
          };
        });
      }
    });
  }, [setAppState, theme]);

  // Resets UI loading state. Does NOT call onTurnComplete - that should be
  // called explicitly only when a query turn actually completes.
  const resetLoadingState = useCallback(() => {
    // isLoading is now derived from queryGuard — no setter call needed.
    // queryGuard.end() (onQuery finally) or cancelReservation() (executeUserInput
    // finally) have already transitioned the guard to idle by the time this runs.
    // External loading (remote/backgrounding) is reset separately by those hooks.
    setIsExternalLoading(false);
    setUserInputOnProcessing(undefined);
    responseLengthRef.current = 0;
    apiMetricsRef.current = [];
    setStreamingText(null);
    setStreamingToolUses([]);
    setSpinnerMessage(null);
    setSpinnerColor(null);
    setSpinnerShimmerColor(null);
    pickNewSpinnerTip();
    endInteractionSpan();
    // Speculative bash classifier checks are only valid for the current
    // turn's commands — clear after each turn to avoid accumulating
    // Promise chains for unconsumed checks (denied/aborted paths).
    clearSpeculativeChecks();
  }, [pickNewSpinnerTip]);

  // Session backgrounding — hook is below, after getToolUseContext

  const hasRunningTeammates = useMemo(() => getAllInProcessTeammateTasks(tasks).some(t => t.status === 'running'), [tasks]);

  // Show deferred turn duration message once all swarm teammates finish
  useEffect(() => {
    if (!hasRunningTeammates && swarmStartTimeRef.current !== null) {
      const totalMs = Date.now() - swarmStartTimeRef.current;
      const deferredBudget = swarmBudgetInfoRef.current;
      swarmStartTimeRef.current = null;
      swarmBudgetInfoRef.current = undefined;
      setMessages(prev => [...prev, createTurnDurationMessage(totalMs, deferredBudget,
      // Count only what recordTranscript will persist — ephemeral
      // progress ticks and non-ant attachments are filtered by
      // isLoggableMessage and never reach disk. Using raw prev.length
      // would make checkResumeConsistency report false delta<0 for
      // every turn that ran a progress-emitting tool.
      count(prev, isLoggableMessage))]);
    }
  }, [hasRunningTeammates, setMessages]);

  // Show auto permissions warning when entering auto mode
  // (either via Shift+Tab toggle or on startup). Debounced to avoid
  // flashing when the user is cycling through modes quickly.
  // Only shown 3 times total across sessions.
  const safeYoloMessageShownRef = useRef(false);
  useEffect(() => {
    if (feature('TRANSCRIPT_CLASSIFIER')) {
      if (toolPermissionContext.mode !== 'auto') {
        safeYoloMessageShownRef.current = false;
        return;
      }
      if (safeYoloMessageShownRef.current) return;
      const config = getGlobalConfig();
      const count = config.autoPermissionsNotificationCount ?? 0;
      if (count >= 3) return;
      const timer = setTimeout((ref, setMessages) => {
        ref.current = true;
        saveGlobalConfig(prev => {
          const prevCount = prev.autoPermissionsNotificationCount ?? 0;
          if (prevCount >= 3) return prev;
          return {
            ...prev,
            autoPermissionsNotificationCount: prevCount + 1
          };
        });
        setMessages(prev => [...prev, createSystemMessage(AUTO_MODE_DESCRIPTION, 'warning')]);
      }, 800, safeYoloMessageShownRef, setMessages);
      return () => clearTimeout(timer);
    }
  }, [toolPermissionContext.mode, setMessages]);

  // If worktree creation was slow and sparse-checkout isn't configured,
  // nudge the user toward settings.worktree.sparsePaths.
  const worktreeTipShownRef = useRef(false);
  useEffect(() => {
    if (worktreeTipShownRef.current) return;
    const wt = getCurrentWorktreeSession();
    if (!wt?.creationDurationMs || wt.usedSparsePaths) return;
    if (wt.creationDurationMs < 15_000) return;
    worktreeTipShownRef.current = true;
    const secs = Math.round(wt.creationDurationMs / 1000);
    setMessages(prev => [...prev, createSystemMessage(`Worktree creation took ${secs}s. For large repos, set \`worktree.sparsePaths\` in .claude/settings.json to check out only the directories you need — e.g. \`{"worktree": {"sparsePaths": ["src", "packages/foo"]}}\`.`, 'info')]);
  }, [setMessages]);

  // Hide spinner when the only in-progress tool is Sleep
  const onlySleepToolActive = useMemo(() => {
    const lastAssistant = messages.findLast(m => m.type === 'assistant');
    if (lastAssistant?.type !== 'assistant') return false;
    const inProgressToolUses = lastAssistant.message.content.filter(b => b.type === 'tool_use' && inProgressToolUseIDs.has(b.id));
    return inProgressToolUses.length > 0 && inProgressToolUses.every(b => b.type === 'tool_use' && b.name === SLEEP_TOOL_NAME);
  }, [messages, inProgressToolUseIDs]);
  const {
    onBeforeQuery: mrOnBeforeQuery,
    onTurnComplete: mrOnTurnComplete,
    render: mrRender
  } = useMoreRight({
    enabled: moreRightEnabled,
    setMessages,
    inputValue,
    setInputValue,
    setToolJSX
  });
  const showSpinner = (!toolJSX || toolJSX.showSpinner === true) && toolUseConfirmQueue.length === 0 && promptQueue.length === 0 && (
  // Show spinner during input processing, API call, while teammates are running,
  // or while pending task notifications are queued (prevents spinner bounce between consecutive notifications)
  isLoading || userInputOnProcessing || hasRunningTeammates ||
  // Keep spinner visible while task notifications are queued for processing.
  // Without this, the spinner briefly disappears between consecutive notifications
  // (e.g., multiple background agents completing in rapid succession) because
  // isLoading goes false momentarily between processing each one.
  getCommandQueueLength() > 0) &&
  // Hide spinner when waiting for leader to approve permission request
  !pendingWorkerRequest && !onlySleepToolActive && (
  // Hide spinner when streaming text is visible (the text IS the feedback),
  // but keep it when isBriefOnly suppresses the streaming text display
  !visibleStreamingText || isBriefOnly);

  // Check if any permission or ask question prompt is currently visible
  // This is used to prevent the survey from opening while prompts are active
  const hasActivePrompt = toolUseConfirmQueue.length > 0 || promptQueue.length > 0 || sandboxPermissionRequestQueue.length > 0 || elicitation.queue.length > 0 || workerSandboxPermissions.queue.length > 0;
  const feedbackSurveyOriginal = useFeedbackSurvey(messages, isLoading, submitCount, 'session', hasActivePrompt);
  const skillImprovementSurvey = useSkillImprovementSurvey(setMessages);
  const showIssueFlagBanner = useIssueFlagBanner(messages, submitCount);

  // Wrap feedback survey handler to trigger auto-run /issue
  const feedbackSurvey = useMemo(() => ({
    ...feedbackSurveyOriginal,
    handleSelect: (selected: 'dismissed' | 'bad' | 'fine' | 'good') => {
      const showedTranscriptPrompt = feedbackSurveyOriginal.handleSelect(selected);
      // Auto-run /issue for "bad" if transcript prompt wasn't shown
      if (selected === 'bad' && !showedTranscriptPrompt && shouldAutoRunIssue('feedback_survey_bad')) {
        setAutoRunIssueReason('feedback_survey_bad');
      }
    }
  }), [feedbackSurveyOriginal]);

  // Post-compact survey: shown after compaction if feature gate is enabled
  const postCompactSurvey = usePostCompactSurvey(messages, isLoading, hasActivePrompt, {
    enabled: !isRemoteSession
  });

  // Memory survey: shown when the assistant mentions memory and a memory file
  // was read this conversation
  const memorySurvey = useMemorySurvey(messages, isLoading, hasActivePrompt, {
    enabled: !isRemoteSession
  });

  // Frustration detection: show transcript sharing prompt after detecting frustrated messages
  const frustrationDetection = useFrustrationDetection(messages, isLoading, hasActivePrompt, feedbackSurvey.state !== 'closed' || postCompactSurvey.state !== 'closed' || memorySurvey.state !== 'closed');

  // Initialize IDE integration
  useIDEIntegration({
    autoConnectIdeFlag,
    ideToInstallExtension,
    setDynamicMcpConfig,
    setShowIdeOnboarding,
    setIDEInstallationState: setIDEInstallationStatus
  });
  useFileHistorySnapshotInit(initialFileHistorySnapshots, fileHistory, fileHistoryState => setAppState(prev => ({
    ...prev,
    fileHistory: fileHistoryState
  })));
  const resume = useCallback(async (sessionId: UUID, log: LogOption, entrypoint: ResumeEntrypoint) => {
    const resumeStart = performance.now();
    try {
      // Deserialize messages to properly clean up the conversation
      // This filters unresolved tool uses and adds a synthetic assistant message if needed
      const messages = deserializeMessages(log.messages);

      // coordinator module removed; gate preserved for M1.9 cleanup
      if (feature('COORDINATOR_MODE')) {
        // coordinator mode matching removed with src/coordinator/
      }

      // Fire SessionEnd hooks for the current session before starting the
      // resumed one, mirroring the /clear flow in conversation.ts.
      const sessionEndTimeoutMs = getSessionEndHookTimeoutMs();
      await executeSessionEndHooks('resume', {
        getAppState: () => store.getState(),
        setAppState,
        signal: AbortSignal.timeout(sessionEndTimeoutMs),
        timeoutMs: sessionEndTimeoutMs
      });

      // Process session start hooks for resume
      const hookMessages = await processSessionStartHooks('resume', {
        sessionId,
        agentType: mainThreadAgentDefinition?.agentType,
        model: mainLoopModel
      });

      // Append hook messages to the conversation
      messages.push(...hookMessages);
      // For forks, generate a new plan slug and copy the plan content so the
      // original and forked sessions don't clobber each other's plan files.
      // For regular resumes, reuse the original session's plan slug.
      if (entrypoint === 'fork') {
        void copyPlanForFork(log, asSessionId(sessionId));
      } else {
        void copyPlanForResume(log, asSessionId(sessionId));
      }

      // Restore file history and attribution state from the resumed conversation
      restoreSessionStateFromLog(log, setAppState);
      if (log.fileHistorySnapshots) {
        void copyFileHistoryForResume(log);
      }

      // Restore agent setting from the resumed conversation
      // Always reset to the new session's values (or clear if none),
      // matching the standaloneAgentContext pattern below
      const {
        agentDefinition: restoredAgent
      } = restoreAgentFromSession(log.agentSetting, initialMainThreadAgentDefinition, agentDefinitions);
      setMainThreadAgentDefinition(restoredAgent);
      setAppState(prev => ({
        ...prev,
        agent: restoredAgent?.agentType
      }));

      // Restore standalone agent context from the resumed conversation
      // Always reset to the new session's values (or clear if none)
      setAppState(prev => ({
        ...prev,
        standaloneAgentContext: computeStandaloneAgentContext(log.agentName, log.agentColor)
      }));
      void updateSessionName(log.agentName);

      // Restore read file state from the message history
      restoreReadFileState(messages, log.projectPath ?? getOriginalCwd());

      // Clear any active loading state (no queryId since we're not in a query)
      resetLoadingState();
      setAbortController(null);
      setConversationId(sessionId);

      // Get target session's costs BEFORE saving current session
      // (saveCurrentSessionCosts overwrites the config, so we need to read first)
      const targetSessionCosts = getStoredSessionCosts(sessionId);

      // Save current session's costs before switching to avoid losing accumulated costs
      saveCurrentSessionCosts();

      // Reset cost state for clean slate before restoring target session
      resetCostState();

      // Switch session (id + project dir atomically). fullPath may point to
      // a different project (cross-worktree, /branch); null derives from
      // current originalCwd.
      await switchInteractiveSession({
        sessionId: asSessionId(sessionId),
        projectDir: log.fullPath ? dirname(log.fullPath) : null,
        onSessionChanged: integrationSessionOwner ? id => integrationSessionOwner.ensureSession(id) : undefined
      });
      // Rename asciicast recording to match the resumed session ID
      const {
        renameRecordingForSession
      } = await import('../utils/asciicast.js');
      await renameRecordingForSession();
      await resetSessionFilePointer();

      // Clear then restore session metadata so it's re-appended on exit via
      // reAppendSessionMetadata. clearSessionMetadata must be called first:
      // restoreSessionMetadata only sets-if-truthy, so without the clear,
      // a session without an agent name would inherit the previous session's
      // cached name and write it to the wrong transcript on first message.
      clearSessionMetadata();
      restoreSessionMetadata(log);
      // Resumed sessions shouldn't re-title from mid-conversation context
      // (same reasoning as the useRef seed), and the previous session's
      // Haiku title shouldn't carry over.
      haikuTitleAttemptedRef.current = true;
      setHaikuTitle(undefined);

      // Exit any worktree a prior /resume entered, then cd into the one
      // this session was in. Without the exit, resuming from worktree B
      // to non-worktree C leaves cwd/currentWorktreeSession stale;
      // resuming B→C where C is also a worktree fails entirely
      // (getCurrentWorktreeSession guard blocks the switch).
      //
      // Skipped for /branch: forkLog doesn't carry worktreeSession, so
      // this would kick the user out of a worktree they're still working
      // in. Same fork skip as processResumedConversation for the adopt —
      // fork materializes its own file via recordTranscript on REPL mount.
      if (entrypoint !== 'fork') {
        exitRestoredWorktree();
        restoreWorktreeForResume(log.worktreeSession);
        adoptResumedSessionFile();
        void restoreRemoteAgentTasks({
          abortController: new AbortController(),
          getAppState: () => store.getState(),
          setAppState
        });
      } else {
        // Fork: same re-persist as /clear (conversation.ts). The clear
        // above wiped currentSessionWorktree, forkLog doesn't carry it,
        // and the process is still in the same worktree.
        const ws = getCurrentWorktreeSession();
        if (ws) saveWorktreeState(ws);
      }

      // Persist the current mode so future resumes know what mode this session was in
      if (feature('COORDINATOR_MODE')) {
        /* eslint-disable @typescript-eslint/no-require-imports */
        const { saveMode } = require('../utils/sessionStorage.js');
        /* eslint-enable @typescript-eslint/no-require-imports */
        saveMode('normal');
      }

      // Restore target session's costs from the data we read earlier
      if (targetSessionCosts) {
        setCostStateForRestore(targetSessionCosts);
      }

      // Reconstruct replacement state for the resumed session. Runs after
      // setSessionId so any NEW replacements post-resume write to the
      // resumed session's tool-results dir. Gated on ref.current: the
      // initial mount already read the feature flag, so we don't re-read
      // it here (mid-session flag flips stay unobservable in both
      // directions).
      //
      // Skipped for in-session /branch: the existing ref is already correct
      // (branch preserves tool_use_ids), so there's no need to reconstruct.
      // createFork() does write content-replacement entries to the forked
      // JSONL with the fork's sessionId, so `claude -r {forkId}` also works.
      if (contentReplacementStateRef.current && entrypoint !== 'fork') {
        contentReplacementStateRef.current = reconstructContentReplacementState(messages, log.contentReplacements ?? []);
      }

      // Reset messages to the provided initial messages
      // Use a callback to ensure we're not dependent on stale state
      setMessages(() => messages);

      // Clear any active tool JSX
      setToolJSX(null);

      // Clear input to ensure no residual state
      setInputValue('');
      logEvent('tengu_session_resumed', {
        entrypoint: entrypoint as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        success: true,
        resume_duration_ms: Math.round(performance.now() - resumeStart)
      });
    } catch (error) {
      logEvent('tengu_session_resumed', {
        entrypoint: entrypoint as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        success: false
      });
      throw error;
    }
  }, [resetLoadingState, setAppState, integrationSessionOwner]);

  // Lazy init: useRef(createX()) would call createX on every render and
  // discard the result. LRUCache construction inside FileStateCache is
  // expensive (~170ms), so we use useState's lazy initializer to create
  // it exactly once, then feed that stable reference into useRef.
  const [initialReadFileState] = useState(() => createFileStateCacheWithSizeLimit(READ_FILE_STATE_CACHE_SIZE));
  const readFileState = useRef(initialReadFileState);
  const bashTools = useRef(new Set<string>());
  const bashToolsProcessedIdx = useRef(0);
  // Session-scoped skill discovery tracking (feeds was_discovered on
  // tengu_skill_tool_invocation). Must persist across getToolUseContext
  // rebuilds within a session: turn-0 discovery writes via processUserInput
  // before onQuery builds its own context, and discovery on turn N must
  // still attribute a SkillTool call on turn N+k. Cleared in clearConversation.
  const discoveredSkillNamesRef = useRef(new Set<string>());
  // Session-level dedup for nested_memory CLAUDE.md attachments.
  // readFileState is a 100-entry LRU; once it evicts a CLAUDE.md path,
  // the next discovery cycle re-injects it. Cleared in clearConversation.
  const loadedNestedMemoryPathsRef = useRef(new Set<string>());

  // Helper to restore read file state from messages (used for resume flows)
  // This allows Claude to edit files that were read in previous sessions
  const restoreReadFileState = useCallback((messages: MessageType[], cwd: string) => {
    const extracted = extractReadFilesFromMessages(messages, cwd, READ_FILE_STATE_CACHE_SIZE);
    readFileState.current = mergeFileStateCaches(readFileState.current, extracted);
    for (const tool of extractBashToolsFromMessages(messages)) {
      bashTools.current.add(tool);
    }
  }, []);

  // Extract read file state from initialMessages on mount
  // This handles CLI flag resume (--resume-session) and ResumeConversation screen
  // where messages are passed as props rather than through the resume callback
  useEffect(() => {
    if (initialMessages && initialMessages.length > 0) {
      restoreReadFileState(initialMessages, getOriginalCwd());
      void restoreRemoteAgentTasks({
        abortController: new AbortController(),
        getAppState: () => store.getState(),
        setAppState
      });
    }
    // Only run on mount - initialMessages shouldn't change during component lifetime
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const {
    status: apiKeyStatus,
    reverify
  } = useApiKeyVerification();

  // Auto-run /issue state
  const [autoRunIssueReason, setAutoRunIssueReason] = useState<AutoRunIssueReason | null>(null);
  // Ref to track if autoRunIssue was triggered this survey cycle,
  // so we can suppress the [1] follow-up prompt even after
  // autoRunIssueReason is cleared.
  // State for exit feedback flow
  const [exitFlow, setExitFlow] = useState<React.ReactNode>(null);
  const [isExiting, setIsExiting] = useState(false);

  // Calculate if cost dialog should be shown
  const showingCostDialog = !isLoading && showCostDialog;

  // Determine which dialog should have focus (if any)
  // Permission and interactive dialogs can show even when toolJSX is set,
  // as long as shouldContinueAnimation is true. This prevents deadlocks when
  // agents set background hints while waiting for user interaction.
  function getFocusedInputDialog(): 'message-selector' | 'sandbox-permission' | 'tool-permission' | 'prompt' | 'worker-sandbox-permission' | 'elicitation' | 'cost' | 'idle-return' | 'init-onboarding' | 'ide-onboarding' | 'model-switch' | 'undercover-callout' | 'effort-callout' | 'remote-callout' | 'lsp-recommendation' | 'plugin-hint' | 'desktop-upsell' | 'ultraplan-choice' | 'ultraplan-launch' | undefined {
    // Exit states always take precedence
    if (isExiting || exitFlow) return undefined;

    // High priority dialogs (always show regardless of typing)
    if (isMessageSelectorVisible) return 'message-selector';

    // Suppress interrupt dialogs while user is actively typing
    if (isPromptInputActive) return undefined;
    if (sandboxPermissionRequestQueue[0]) return 'sandbox-permission';

    // Permission/interactive dialogs (show unless blocked by toolJSX)
    const allowDialogsWithAnimation = !toolJSX || toolJSX.shouldContinueAnimation;
    if (allowDialogsWithAnimation && toolUseConfirmQueue[0]) return 'tool-permission';
    if (allowDialogsWithAnimation && promptQueue[0]) return 'prompt';
    // Worker sandbox permission prompts (network access) from swarm workers
    if (allowDialogsWithAnimation && workerSandboxPermissions.queue[0]) return 'worker-sandbox-permission';
    if (allowDialogsWithAnimation && elicitation.queue[0]) return 'elicitation';
    if (allowDialogsWithAnimation && showingCostDialog) return 'cost';
    if (allowDialogsWithAnimation && idleReturnPending) return 'idle-return';
    if (feature('ULTRAPLAN') && allowDialogsWithAnimation && !isLoading && ultraplanPendingChoice) return 'ultraplan-choice';
    if (feature('ULTRAPLAN') && allowDialogsWithAnimation && !isLoading && ultraplanLaunchPending) return 'ultraplan-launch';

    // Onboarding dialogs (special conditions)
    if (allowDialogsWithAnimation && showIdeOnboarding) return 'ide-onboarding';

    // Model switch callout (ant-only, eliminated from external builds)

    // Effort callout (shown once for Opus 4.6 users when effort is enabled)
    if (allowDialogsWithAnimation && showEffortCallout) return 'effort-callout';

    // Remote callout (shown once before first bridge enable)
    if (allowDialogsWithAnimation && showRemoteCallout) return 'remote-callout';

    // LSP plugin recommendation (lowest priority - non-blocking suggestion)
    if (allowDialogsWithAnimation && lspRecommendation) return 'lsp-recommendation';

    // Plugin hint from CLI/SDK stderr (same priority band as LSP rec)
    if (allowDialogsWithAnimation && hintRecommendation) return 'plugin-hint';

    // Desktop app upsell (max 3 launches, lowest priority)
    if (allowDialogsWithAnimation && showDesktopUpsellStartup) return 'desktop-upsell';
    return undefined;
  }
  const focusedInputDialog = getFocusedInputDialog();

  // True when permission prompts exist but are hidden because the user is typing
  const hasSuppressedDialogs = isPromptInputActive && (sandboxPermissionRequestQueue[0] || toolUseConfirmQueue[0] || promptQueue[0] || workerSandboxPermissions.queue[0] || elicitation.queue[0] || showingCostDialog);

  // Keep ref in sync so timer callbacks can read the current value
  focusedInputDialogRef.current = focusedInputDialog;

  // Immediately capture pause/resume when focusedInputDialog changes
  // This ensures accurate timing even under high system load, rather than
  // relying on the 100ms polling interval to detect state changes
  useEffect(() => {
    if (!isLoading) return;
    const isPaused = focusedInputDialog === 'tool-permission';
    const now = Date.now();
    if (isPaused && pauseStartTimeRef.current === null) {
      // Just entered pause state - record the exact moment
      pauseStartTimeRef.current = now;
    } else if (!isPaused && pauseStartTimeRef.current !== null) {
      // Just exited pause state - accumulate paused time immediately
      totalPausedMsRef.current += now - pauseStartTimeRef.current;
      pauseStartTimeRef.current = null;
    }
  }, [focusedInputDialog, isLoading]);

  // Re-pin scroll to bottom whenever the permission overlay appears or
  // dismisses. Overlay now renders below messages inside the same
  // ScrollBox (no remount), so we need an explicit scrollToBottom for:
  //  - appear: user may have been scrolled up (sticky broken) — the
  //    dialog is blocking and must be visible
  //  - dismiss: user may have scrolled up to read context during the
  //    overlay, and onScroll was suppressed so the pill state is stale
  // useLayoutEffect so the re-pin commits before the Ink frame renders —
  // no 1-frame flash of the wrong scroll position.
  const prevDialogRef = useRef(focusedInputDialog);
  useLayoutEffect(() => {
    const was = prevDialogRef.current === 'tool-permission';
    const now = focusedInputDialog === 'tool-permission';
    if (was !== now) repinScroll();
    prevDialogRef.current = focusedInputDialog;
  }, [focusedInputDialog, repinScroll]);
  function onCancel() {
    if (focusedInputDialog === 'elicitation') {
      // Elicitation dialog handles its own Escape, and closing it shouldn't affect any loading state.
      return;
    }
    logForDebugging(`[onCancel] focusedInputDialog=${focusedInputDialog} streamMode=${streamMode}`);

    // Pause proactive mode so the user gets control back.
    // It will resume when they submit their next input (see onSubmit).
    if (feature('PROACTIVE') || feature('KAIROS')) {
      proactiveModule?.pauseProactive();
    }
    queryGuard.forceEnd();
    skipIdleCheckRef.current = false;

    // Preserve partially-streamed text so the user can read what was
    // generated before pressing Esc. Pushed before resetLoadingState clears
    // streamingText, and before query.ts yields the async interrupt marker,
    // giving final order [user, partial-assistant, [Request interrupted by user]].
    if (streamingText?.trim()) {
      setMessages(prev => [...prev, createAssistantMessage({
        content: streamingText
      })]);
    }
    resetLoadingState();

    // Clear any active token budget so the backstop doesn't fire on
    // a stale budget if the query generator hasn't exited yet.
    if (feature('TOKEN_BUDGET')) {
      snapshotOutputTokensForTurn(null);
    }
    if (focusedInputDialog === 'tool-permission') {
      // Tool use confirm handles the abort signal itself
      toolUseConfirmQueue[0]?.onAbort();
      setToolUseConfirmQueue([]);
    } else if (focusedInputDialog === 'prompt') {
      // Reject all pending prompts and clear the queue
      for (const item of promptQueue) {
        item.reject(new Error('Prompt cancelled by user'));
      }
      setPromptQueue([]);
      abortController?.abort('user-cancel');
    } else if (activeRemote.isRemoteMode) {
      // Remote mode: send interrupt signal to CCR
      activeRemote.cancelRequest();
    } else {
      abortController?.abort('user-cancel');
    }

    // Clear the controller so subsequent Escape presses don't see a stale
    // aborted signal. Without this, canCancelRunningTask is false (signal
    // defined but .aborted === true), so isActive becomes false if no other
    // activating conditions hold — leaving the Escape keybinding inactive.
    setAbortController(null);

    // forceEnd() skips the finally path — fire directly (aborted=true).
    void mrOnTurnComplete(messagesRef.current, true);
  }

  // Function to handle queued command when canceling a permission request
  const handleQueuedCommandOnCancel = useCallback(() => {
    const result = popAllEditable(inputValue, 0);
    if (!result) return;
    setInputValue(result.text);
    setInputMode('prompt');

    // Restore images from queued commands to pastedContents
    if (result.images.length > 0) {
      setPastedContents(prev => {
        const newContents = {
          ...prev
        };
        for (const image of result.images) {
          newContents[image.id] = image;
        }
        return newContents;
      });
    }
  }, [setInputValue, setInputMode, inputValue, setPastedContents]);

  // CancelRequestHandler props - rendered inside KeybindingSetup
  const cancelRequestProps = {
    setToolUseConfirmQueue,
    onCancel,
    onAgentsKilled: () => setMessages(prev => [...prev, createAgentsKilledMessage()]),
    isMessageSelectorVisible: isMessageSelectorVisible || !!showBashesDialog,
    screen,
    abortSignal: abortController?.signal,
    popCommandFromQueue: handleQueuedCommandOnCancel,
    vimMode,
    isLocalJSXCommand: toolJSX?.isLocalJSXCommand,
    isSearchingHistory,
    isHelpOpen,
    inputMode,
    inputValue,
    streamMode
  };
  useEffect(() => {
    const totalCost = getTotalCost();
    if (totalCost >= 5 /* $5 */ && !showCostDialog && !haveShownCostDialog) {
      logEvent('tengu_cost_threshold_reached', {});
      // Mark as shown even if the dialog won't render (no console billing
      // access). Otherwise this effect re-fires on every message change for
      // the rest of the session — 200k+ spurious events observed.
      setHaveShownCostDialog(true);
      if (hasConsoleBillingAccess()) {
        setShowCostDialog(true);
      }
    }
  }, [messages, showCostDialog, haveShownCostDialog]);
  const sandboxAskCallback: SandboxAskCallback = useCallback(async (hostPattern: NetworkHostPattern) => {
    // If running as a swarm worker, forward the request to the leader via mailbox
    if (isAgentSwarmsEnabled() && isSwarmWorker()) {
      const requestId = generateSandboxRequestId();

      // Send the request to the leader via mailbox
      const sent = await sendSandboxPermissionRequestViaMailbox(hostPattern.host, requestId);
      return new Promise(resolveShouldAllowHost => {
        if (!sent) {
          // If we couldn't send via mailbox, fall back to local handling
          setSandboxPermissionRequestQueue(prev => [...prev, {
            hostPattern,
            resolvePromise: resolveShouldAllowHost
          }]);
          return;
        }

        // Register the callback for when the leader responds
        registerSandboxPermissionCallback({
          requestId,
          host: hostPattern.host,
          resolve: resolveShouldAllowHost
        });

        // Update AppState to show pending indicator
        setAppState(prev => ({
          ...prev,
          pendingSandboxRequest: {
            requestId,
            host: hostPattern.host
          }
        }));
      });
    }

    // Normal flow for non-workers: show local UI and optionally race
    // against the REPL bridge (Remote Control) if connected.
    return new Promise(resolveShouldAllowHost => {
      let resolved = false;
      function resolveOnce(allow: boolean): void {
        if (resolved) return;
        resolved = true;
        resolveShouldAllowHost(allow);
      }

      // Queue the local sandbox permission dialog
      setSandboxPermissionRequestQueue(prev => [...prev, {
        hostPattern,
        resolvePromise: resolveOnce
      }]);

      // When the REPL bridge is connected, also forward the sandbox
      // permission request as a can_use_tool control_request so the
      // remote user (e.g. on loom.aicoda.tech) can approve it too.
      if (feature('BRIDGE_MODE')) {
        const bridgeCallbacks = store.getState().replBridgePermissionCallbacks;
        if (bridgeCallbacks) {
          const bridgeRequestId = randomUUID();
          bridgeCallbacks.sendRequest(bridgeRequestId, SANDBOX_NETWORK_ACCESS_TOOL_NAME, {
            host: hostPattern.host
          }, randomUUID(), `Allow network connection to ${hostPattern.host}?`);
          const unsubscribe = bridgeCallbacks.onResponse(bridgeRequestId, response => {
            unsubscribe();
            const allow = response.behavior === 'allow';
            // Resolve ALL pending requests for the same host, not just
            // this one — mirrors the local dialog handler pattern.
            setSandboxPermissionRequestQueue(queue => {
              queue.filter(item => item.hostPattern.host === hostPattern.host).forEach(item => item.resolvePromise(allow));
              return queue.filter(item => item.hostPattern.host !== hostPattern.host);
            });
            // Clean up all sibling bridge subscriptions for this host
            // (other concurrent same-host requests) before deleting.
            const siblingCleanups = sandboxBridgeCleanupRef.current.get(hostPattern.host);
            if (siblingCleanups) {
              for (const fn of siblingCleanups) {
                fn();
              }
              sandboxBridgeCleanupRef.current.delete(hostPattern.host);
            }
          });

          // Register cleanup so the local dialog handler can cancel
          // the remote prompt and unsubscribe when the local user
          // responds first.
          const cleanup = () => {
            unsubscribe();
            bridgeCallbacks.cancelRequest(bridgeRequestId);
          };
          const existing = sandboxBridgeCleanupRef.current.get(hostPattern.host) ?? [];
          existing.push(cleanup);
          sandboxBridgeCleanupRef.current.set(hostPattern.host, existing);
        }
      }
    });
  }, [setAppState, store]);

  // #34044: if user explicitly set sandbox.enabled=true but deps are missing,
  // isSandboxingEnabled() returns false silently. Surface the reason once at
  // mount so users know their security config isn't being enforced. Full
  // reason goes to debug log; notification points to /sandbox for details.
  // addNotification is stable (useCallback) so the effect fires once.
  useEffect(() => {
    const reason = SandboxManager.getSandboxUnavailableReason();
    if (!reason) return;
    if (SandboxManager.isSandboxRequired()) {
      process.stderr.write(`\nError: sandbox required but unavailable: ${reason}\n` + `  sandbox.failIfUnavailable is set — refusing to start without a working sandbox.\n\n`);
      gracefulShutdownSync(1, 'other');
      return;
    }
    logForDebugging(`sandbox disabled: ${reason}`, {
      level: 'warn'
    });
    addNotification({
      key: 'sandbox-unavailable',
      jsx: <>
          <Text color="warning">sandbox disabled</Text>
          <Text dimColor> · /sandbox</Text>
        </>,
      priority: 'medium'
    });
  }, [addNotification]);
  if (SandboxManager.isSandboxingEnabled()) {
    // If sandboxing is enabled (setting.sandbox is defined, initialise the manager)
    SandboxManager.initialize(sandboxAskCallback).catch(err => {
      // Initialization/validation failed - display error and exit
      process.stderr.write(`\n❌ Sandbox Error: ${errorMessage(err)}\n`);
      gracefulShutdownSync(1, 'other');
    });
  }
  const setToolPermissionContext = useCallback((context: ToolPermissionContext, options?: {
    preserveMode?: boolean;
  }) => {
    setAppState(prev => ({
      ...prev,
      toolPermissionContext: {
        ...context,
        // Preserve the coordinator's mode only when explicitly requested.
        // Workers' getAppState() returns a transformed context with mode
        // 'acceptEdits' that must not leak into the coordinator's actual
        // state via permission-rule updates — those call sites pass
        // { preserveMode: true }. User-initiated mode changes (e.g.,
        // selecting "allow all edits") must NOT be overridden.
        mode: options?.preserveMode ? prev.toolPermissionContext.mode : context.mode
      }
    }));

    // When permission context changes, recheck all queued items
    // This handles the case where approving item1 with "don't ask again"
    // should auto-approve other queued items that now match the updated rules
    setImmediate(setToolUseConfirmQueue => {
      // Use setToolUseConfirmQueue callback to get current queue state
      // instead of capturing it in the closure, to avoid stale closure issues
      setToolUseConfirmQueue(currentQueue => {
        currentQueue.forEach(item => {
          void item.recheckPermission();
        });
        return currentQueue;
      });
    }, setToolUseConfirmQueue);
  }, [setAppState, setToolUseConfirmQueue]);

  // Register the leader's setToolPermissionContext for in-process teammates
  useEffect(() => {
    registerLeaderSetToolPermissionContext(setToolPermissionContext);
    return () => unregisterLeaderSetToolPermissionContext();
  }, [setToolPermissionContext]);
  const canUseTool = useCanUseTool(setToolUseConfirmQueue, setToolPermissionContext);
  const requestPrompt = useCallback((title: string, toolInputSummary?: string | null) => (request: PromptRequest): Promise<PromptResponse> => new Promise<PromptResponse>((resolve, reject) => {
    setPromptQueue(prev => [...prev, {
      request,
      title,
      toolInputSummary,
      resolve,
      reject
    }]);
  }), []);
  const getToolUseContext = useCallback((messages: MessageType[], newMessages: MessageType[], abortController: AbortController, mainLoopModel: string): ProcessUserInputContext => {
    // Read mutable values fresh from the store rather than closure-capturing
    // useAppState() snapshots. Same values today (closure is refreshed by the
    // render between turns); decouples freshness from React's render cycle for
    // a future headless conversation loop. Same pattern refreshTools() uses.
    const s = store.getState();

    // Compute tools fresh from store.getState() rather than the closure-
    // captured `tools`. useManageMCPConnections populates appState.mcp
    // async as servers connect — the store may have newer MCP state than
    // the closure captured at render time. Also doubles as refreshTools()
    // for mid-query tool list updates.
    const computeTools = () => {
      const state = store.getState();
      const integrationTools = integrationSessionOwner?.getIntegrationTools(combinedInitialTools) ?? [];
      const assembled = assembleToolPool(state.toolPermissionContext, state.mcp.tools, integrationTools);
      const merged = mergeAndFilterTools(combinedInitialTools, assembled, state.toolPermissionContext.mode);
      if (!mainThreadAgentDefinition) return merged;
      return resolveAgentTools(mainThreadAgentDefinition, merged, false, true).resolvedTools;
    };
    return {
      abortController,
      options: {
        commands,
        tools: computeTools(),
        debug,
        verbose: s.verbose,
        mainLoopModel,
        thinkingConfig: s.thinkingEnabled !== false ? thinkingConfig : {
          type: 'disabled'
        },
        // Merge fresh from store rather than closing over useMergedClients'
        // memoized output. initialMcpClients is a prop (session-constant).
        mcpClients: mergeClients(initialMcpClients, s.mcp.clients),
        mcpResources: s.mcp.resources,
        ideInstallationStatus: ideInstallationStatus,
        isNonInteractiveSession: false,
        dynamicMcpConfig,
        theme,
        agentDefinitions: allowedAgentTypes ? {
          ...s.agentDefinitions,
          allowedAgentTypes
        } : s.agentDefinitions,
        customSystemPrompt,
        appendSystemPrompt,
        identitySystemPrompt,
        refreshTools: computeTools
      },
      getAppState: () => store.getState(),
      setAppState,
      messages,
      setMessages,
      updateFileHistoryState(updater: (prev: FileHistoryState) => FileHistoryState) {
        // Perf: skip the setState when the updater returns the same reference
        // (e.g. fileHistoryTrackEdit returns `state` when the file is already
        // tracked). Otherwise every no-op call would notify all store listeners.
        setAppState(prev => {
          const updated = updater(prev.fileHistory);
          if (updated === prev.fileHistory) return prev;
          return {
            ...prev,
            fileHistory: updated
          };
        });
      },
      updateAttributionState(updater: (prev: AttributionState) => AttributionState) {
        setAppState(prev => {
          const updated = updater(prev.attribution);
          if (updated === prev.attribution) return prev;
          return {
            ...prev,
            attribution: updated
          };
        });
      },
      openMessageSelector: () => {
        if (!disabled) {
          setIsMessageSelectorVisible(true);
        }
      },
      onChangeAPIKey: reverify,
      readFileState: readFileState.current,
      setToolJSX,
      addNotification,
      appendSystemMessage: msg => setMessages(prev => [...prev, msg]),
      sendOSNotification: opts => {
        void sendNotification(opts, terminal);
      },
      onChangeDynamicMcpConfig,
      onInstallIDEExtension: setIDEToInstallExtension,
      nestedMemoryAttachmentTriggers: new Set<string>(),
      loadedNestedMemoryPaths: loadedNestedMemoryPathsRef.current,
      dynamicSkillDirTriggers: new Set<string>(),
      discoveredSkillNames: discoveredSkillNamesRef.current,
      setResponseLength,
      pushApiMetricsEntry: undefined,
      setStreamMode,
      onCompactProgress: event => {
        switch (event.type) {
          case 'hooks_start':
            setSpinnerColor('claudeBlue_FOR_SYSTEM_SPINNER');
            setSpinnerShimmerColor('claudeBlueShimmer_FOR_SYSTEM_SPINNER');
            setSpinnerMessage(event.hookType === 'pre_compact' ? 'Running PreCompact hooks\u2026' : event.hookType === 'post_compact' ? 'Running PostCompact hooks\u2026' : 'Running SessionStart hooks\u2026');
            break;
          case 'compact_start':
            setSpinnerMessage('Compacting conversation');
            break;
          case 'compact_end':
            setSpinnerMessage(null);
            setSpinnerColor(null);
            setSpinnerShimmerColor(null);
            break;
        }
      },
      setInProgressToolUseIDs,
      setHasInterruptibleToolInProgress: (v: boolean) => {
        hasInterruptibleToolInProgressRef.current = v;
      },
      resume,
      onSessionChanged: integrationSessionOwner ? id => integrationSessionOwner.ensureSession(id) : undefined,
      setConversationId,
      requestPrompt: feature('HOOK_PROMPTS') ? requestPrompt : undefined,
      contentReplacementState: contentReplacementStateRef.current
    };
  }, [commands, combinedInitialTools, mainThreadAgentDefinition, debug, initialMcpClients, ideInstallationStatus, dynamicMcpConfig, theme, allowedAgentTypes, store, setAppState, reverify, addNotification, setMessages, onChangeDynamicMcpConfig, resume, requestPrompt, disabled, customSystemPrompt, appendSystemPrompt, identitySystemPrompt, setConversationId, integrationSessionOwner]);

  // Session backgrounding (Ctrl+B to background/foreground)
  const handleBackgroundQuery = useCallback(() => {
    // Stop the foreground query so the background one takes over
    abortController?.abort('background');
    // Aborting subagents may produce task-completed notifications.
    // Clear task notifications so the queue processor doesn't immediately
    // start a new foreground query; forward them to the background session.
    const removedNotifications = removeByFilter(cmd => cmd.mode === 'task-notification');
    void (async () => {
      const toolUseContext = getToolUseContext(messagesRef.current, [], new AbortController(), mainLoopModel);
      const [defaultSystemPrompt, userContext, systemContext] = await Promise.all([getSystemPrompt(toolUseContext.options.tools, mainLoopModel, Array.from(toolPermissionContext.additionalWorkingDirectories.keys()), toolUseContext.options.mcpClients), getUserContext(), getSystemContext()]);
      const systemPrompt = buildEffectiveSystemPrompt({
        mainThreadAgentDefinition,
        toolUseContext,
        customSystemPrompt,
        defaultSystemPrompt,
        appendSystemPrompt,
        identitySystemPrompt,
      });
      toolUseContext.renderedSystemPrompt = systemPrompt;
      const notificationAttachments = await getQueuedCommandAttachments(removedNotifications).catch(() => []);
      const notificationMessages = notificationAttachments.map(createAttachmentMessage);

      // Deduplicate: if the query loop already yielded a notification into
      // messagesRef before we removed it from the queue, skip duplicates.
      // We use prompt text for dedup because source_uuid is not set on
      // task-notification QueuedCommands (enqueuePendingNotification callers
      // don't pass uuid), so it would always be undefined.
      const existingPrompts = new Set<string>();
      for (const m of messagesRef.current) {
        if (m.type === 'attachment' && m.attachment.type === 'queued_command' && m.attachment.commandMode === 'task-notification' && typeof m.attachment.prompt === 'string') {
          existingPrompts.add(m.attachment.prompt);
        }
      }
      const uniqueNotifications = notificationMessages.filter(m => m.attachment.type === 'queued_command' && (typeof m.attachment.prompt !== 'string' || !existingPrompts.has(m.attachment.prompt)));
      startBackgroundSession({
        messages: [...messagesRef.current, ...uniqueNotifications],
        queryParams: {
          systemPrompt,
          userContext,
          systemContext,
          canUseTool,
          toolUseContext,
          querySource: getQuerySourceForREPL()
        },
        description: terminalTitle,
        setAppState,
        agentDefinition: mainThreadAgentDefinition
      });
    })();
  }, [abortController, mainLoopModel, toolPermissionContext, mainThreadAgentDefinition, getToolUseContext, customSystemPrompt, appendSystemPrompt, identitySystemPrompt, canUseTool, setAppState]);
  const {
    handleBackgroundSession
  } = useSessionBackgrounding({
    setMessages,
    setIsLoading: setIsExternalLoading,
    resetLoadingState,
    setAbortController,
    onBackgroundQuery: handleBackgroundQuery
  });
  const onQueryEvent = useCallback((event: Parameters<typeof handleMessageFromStream>[0]) => {
    handleMessageFromStream(event, newMessage => {
      if (isCompactBoundaryMessage(newMessage)) {
        // Fullscreen: keep pre-compact messages for scrollback. query.ts
        // slices at the boundary for API calls, Messages.tsx skips the
        // boundary filter in fullscreen, and useLogMessages treats this
        // as an incremental append (first uuid unchanged). Cap at one
        // compact-interval of scrollback — normalizeMessages/applyGrouping
        // are O(n) per render, so drop everything before the previous
        // boundary to keep n bounded across multi-day sessions.
        if (isFullscreenEnvEnabled()) {
          setMessages(old => [...getMessagesAfterCompactBoundary(old, {
            includeSnipped: true
          }), newMessage]);
        } else {
          setMessages(() => [newMessage]);
        }
        // Bump conversationId so Messages.tsx row keys change and
        // stale memoized rows remount with post-compact content.
        setConversationId(randomUUID());
        // Compaction succeeded — clear the context-blocked flag so ticks resume
        if (feature('PROACTIVE') || feature('KAIROS')) {
          proactiveModule?.setContextBlocked(false);
        }
      } else if (newMessage.type === 'progress' && isEphemeralToolProgress(newMessage.data.type)) {
        // Replace the previous ephemeral progress tick for the same tool
        // call instead of appending. Sleep/Bash emit a tick per second and
        // only the last one is rendered; appending blows up the messages
        // array (13k+ observed) and the transcript (120MB of sleep_progress
        // lines). useLogMessages tracks length, so same-length replacement
        // also skips the transcript write.
        // agent_progress / hook_progress / skill_progress are NOT ephemeral
        // — each carries distinct state the UI needs (e.g. subagent tool
        // history). Replacing those leaves the AgentTool UI stuck at
        // "Initializing…" because it renders the full progress trail.
        setMessages(oldMessages => {
          const last = oldMessages.at(-1);
          if (last?.type === 'progress' && last.parentToolUseID === newMessage.parentToolUseID && last.data.type === newMessage.data.type) {
            const copy = oldMessages.slice();
            copy[copy.length - 1] = newMessage;
            return copy;
          }
          return [...oldMessages, newMessage];
        });
      } else {
        setMessages(oldMessages => [...oldMessages, newMessage]);
      }
      // Block ticks on API errors to prevent tick → error → tick
      // runaway loops (e.g., auth failure, rate limit, blocking limit).
      // Cleared on compact boundary (above) or successful response (below).
      if (feature('PROACTIVE') || feature('KAIROS')) {
        if (newMessage.type === 'assistant' && 'isApiErrorMessage' in newMessage && newMessage.isApiErrorMessage) {
          proactiveModule?.setContextBlocked(true);
        } else if (newMessage.type === 'assistant') {
          proactiveModule?.setContextBlocked(false);
        }
      }
    }, newContent => {
      // setResponseLength handles updating both responseLengthRef (for
      // spinner animation) and apiMetricsRef (endResponseLength/lastTokenTime
      // for OTPS). No separate metrics update needed here.
      setResponseLength(length => length + newContent.length);
    }, setStreamMode, setStreamingToolUses, tombstonedMessage => {
      setMessages(oldMessages => oldMessages.filter(m => m !== tombstonedMessage));
      void removeTranscriptMessage(tombstonedMessage.uuid);
    }, setStreamingThinking, metrics => {
      const now = Date.now();
      const baseline = responseLengthRef.current;
      apiMetricsRef.current.push({
        ...metrics,
        firstTokenTime: now,
        lastTokenTime: now,
        responseLengthBaseline: baseline,
        endResponseLength: baseline
      });
    }, onStreamingText);
  }, [setMessages, setResponseLength, setStreamMode, setStreamingToolUses, setStreamingThinking, onStreamingText]);
  const onQueryImpl = useCallback(async (messagesIncludingNewMessages: MessageType[], newMessages: MessageType[], abortController: AbortController, shouldQuery: boolean, additionalAllowedTools: string[], mainLoopModelParam: string, effort?: EffortValue) => {
    // Prepare IDE integration for new prompt. Read mcpClients fresh from
    // store — useManageMCPConnections may have populated it since the
    // render that captured this closure (same pattern as computeTools).
    if (shouldQuery) {
      const freshClients = mergeClients(initialMcpClients, store.getState().mcp.clients);
      void diagnosticTracker.handleQueryStart(freshClients);
      const ideClient = getConnectedIdeClient(freshClients);
      if (ideClient) {
        void closeOpenDiffs(ideClient);
      }
    }

    // Mark onboarding as complete when any user message is sent to Claude
    void maybeMarkProjectOnboardingComplete();

    // Extract a session title from the first real user message. One-shot
    // via ref (was tengu_birch_mist experiment: first-message-only to save
    // Haiku calls). The ref replaces the old `messages.length <= 1` check,
    // which was broken by SessionStart hook messages (prepended via
    // useDeferredHookMessages) and attachment messages (appended by
    // processTextPrompt) — both pushed length past 1 on turn one, so the
    // title silently fell through to the "Loom" default.
    if (!titleDisabled && !sessionTitle && !agentTitle && !haikuTitleAttemptedRef.current) {
      const firstUserMessage = newMessages.find(m => m.type === 'user' && !m.isMeta);
      const text = firstUserMessage?.type === 'user' ? getContentText(firstUserMessage.message.content) : null;
      // Skip synthetic breadcrumbs — slash-command output, prompt-skill
      // expansions (/commit → <command-message>), local-command headers
      // (/help → <command-name>), and bash-mode (!cmd → <bash-input>).
      // None of these are the user's topic; wait for real prose.
      if (text && !text.startsWith(`<${LOCAL_COMMAND_STDOUT_TAG}>`) && !text.startsWith(`<${COMMAND_MESSAGE_TAG}>`) && !text.startsWith(`<${COMMAND_NAME_TAG}>`) && !text.startsWith(`<${BASH_INPUT_TAG}>`)) {
        haikuTitleAttemptedRef.current = true;
        void generateSessionTitle(text, new AbortController().signal).then(title => {
          if (title) setHaikuTitle(title);else haikuTitleAttemptedRef.current = false;
        }, () => {
          haikuTitleAttemptedRef.current = false;
        });
      }
    }

    // Apply slash-command-scoped allowedTools (from skill frontmatter) to the
    // store once per turn. This also covers the reset: the next non-skill turn
    // passes [] and clears it. Must run before the !shouldQuery gate: forked
    // commands (executeForkedSlashCommand) return shouldQuery=false, and
    // createGetAppStateWithAllowedTools in forkedAgent.ts reads this field, so
    // stale skill tools would otherwise leak into forked agent permissions.
    // Previously this write was hidden inside getToolUseContext's getAppState
    // (~85 calls/turn); hoisting it here makes getAppState a pure read and stops
    // ephemeral contexts (permission dialog, BackgroundTasksDialog) from
    // accidentally clearing it mid-turn.
    store.setState(prev => {
      const cur = prev.toolPermissionContext.alwaysAllowRules.command;
      if (cur === additionalAllowedTools || cur?.length === additionalAllowedTools.length && cur.every((v, i) => v === additionalAllowedTools[i])) {
        return prev;
      }
      return {
        ...prev,
        toolPermissionContext: {
          ...prev.toolPermissionContext,
          alwaysAllowRules: {
            ...prev.toolPermissionContext.alwaysAllowRules,
            command: additionalAllowedTools
          }
        }
      };
    });

    // The last message is an assistant message if the user input was a bash command,
    // or if the user input was an invalid slash command.
    if (!shouldQuery) {
      // Manual /compact sets messages directly (shouldQuery=false) bypassing
      // handleMessageFromStream. Clear context-blocked if a compact boundary
      // is present so proactive ticks resume after compaction.
      if (newMessages.some(isCompactBoundaryMessage)) {
        // Bump conversationId so Messages.tsx row keys change and
        // stale memoized rows remount with post-compact content.
        setConversationId(randomUUID());
        if (feature('PROACTIVE') || feature('KAIROS')) {
          proactiveModule?.setContextBlocked(false);
        }
      }
      resetLoadingState();
      setAbortController(null);
      return;
    }
    // Backstop for future local-session boundaries: no model turn may assemble
    // tools from a runtime whose owner key differs from bootstrap state.
    await integrationSessionOwner?.ensureSession(getSessionId());
    const toolUseContext = getToolUseContext(messagesIncludingNewMessages, newMessages, abortController, mainLoopModelParam);
    // getToolUseContext reads tools/mcpClients fresh from store.getState()
    // (via computeTools/mergeClients). Use those rather than the closure-
    // captured `tools`/`mcpClients` — useManageMCPConnections may have
    // flushed new MCP state between the render that captured this closure
    // and now. Turn 1 via processInitialMessage is the main beneficiary.
    const {
      tools: freshTools,
      mcpClients: freshMcpClients
    } = toolUseContext.options;

    // Scope the skill's effort override to this turn's context only —
    // wrapping getAppState keeps the override out of the global store so
    // background agents and UI subscribers (Spinner, LogoV2) never see it.
    if (effort !== undefined) {
      const previousGetAppState = toolUseContext.getAppState;
      toolUseContext.getAppState = () => ({
        ...previousGetAppState(),
        effortValue: effort
      });
    }
    queryCheckpoint('query_context_loading_start');
    const [,, defaultSystemPrompt, baseUserContext, systemContext] = await Promise.all([
    // IMPORTANT: do this after setMessages() above, to avoid UI jank
    checkAndDisableBypassPermissionsIfNeeded(toolPermissionContext, setAppState),
    // Gated on TRANSCRIPT_CLASSIFIER so GrowthBook kill switch runs wherever auto mode is built in
    feature('TRANSCRIPT_CLASSIFIER') ? checkAndDisableAutoModeIfNeeded(toolPermissionContext, setAppState, store.getState().fastMode) : undefined, getSystemPrompt(freshTools, mainLoopModelParam, Array.from(toolPermissionContext.additionalWorkingDirectories.keys()), freshMcpClients), getUserContext(), getSystemContext()]);
    const userContext = {
      ...baseUserContext,
      ...getCoordinatorUserContext(freshMcpClients, isScratchpadEnabled() ? getScratchpadDir() : undefined),
      ...((feature('PROACTIVE') || feature('KAIROS')) && proactiveModule?.isProactiveActive() && !terminalFocusRef.current ? {
        terminalFocus: 'The terminal is unfocused \u2014 the user is not actively watching.'
      } : {})
    };
    queryCheckpoint('query_context_loading_end');
    const systemPrompt = buildEffectiveSystemPrompt({
      mainThreadAgentDefinition,
      toolUseContext,
      customSystemPrompt,
      defaultSystemPrompt,
      appendSystemPrompt,
      identitySystemPrompt,
    });
    toolUseContext.renderedSystemPrompt = systemPrompt;
    queryCheckpoint('query_query_start');
    resetTurnHookDuration();
    resetTurnToolDuration();
    resetTurnClassifierDuration();
    for await (const event of query({
      messages: messagesIncludingNewMessages,
      systemPrompt,
      userContext,
      systemContext,
      canUseTool,
      toolUseContext,
      querySource: getQuerySourceForREPL()
    })) {
      onQueryEvent(event);
    }
    if (feature('BUDDY')) {
      void fireCompanionObserver(messagesRef.current, reaction => setAppState(prev => prev.companionReaction === reaction ? prev : {
        ...prev,
        companionReaction: reaction
      }));
    }
    queryCheckpoint('query_end');

    // Capture ant-only API metrics before resetLoadingState clears the ref.
    // For multi-request turns (tool use loops), compute P50 across all requests.
    resetLoadingState();

    // Log query profiling report if enabled
    logQueryProfileReport();

    // Signal that a query turn has completed successfully
    await onTurnComplete?.(messagesRef.current);
  }, [initialMcpClients, resetLoadingState, getToolUseContext, toolPermissionContext, setAppState, customSystemPrompt, onTurnComplete, appendSystemPrompt, identitySystemPrompt, canUseTool, mainThreadAgentDefinition, onQueryEvent, sessionTitle, titleDisabled, integrationSessionOwner]);
  const onQuery = useCallback(async (newMessages: MessageType[], abortController: AbortController, shouldQuery: boolean, additionalAllowedTools: string[], mainLoopModelParam: string, onBeforeQueryCallback?: (input: string, newMessages: MessageType[]) => Promise<boolean>, input?: string, effort?: EffortValue): Promise<void> => {
    // If this is a teammate, mark them as active when starting a turn
    if (isAgentSwarmsEnabled()) {
      const teamName = getTeamName();
      const agentName = getAgentName();
      if (teamName && agentName) {
        // Fire and forget - turn starts immediately, write happens in background
        void setMemberActive(teamName, agentName, true);
      }
    }

    // Concurrent guard via state machine. tryStart() atomically checks
    // and transitions idle→running, returning the generation number.
    // Returns null if already running — no separate check-then-set.
    const thisGeneration = queryGuard.tryStart();
    if (thisGeneration === null) {
      logEvent('tengu_concurrent_onquery_detected', {});

      // Extract and enqueue user message text, skipping meta messages
      // (e.g. expanded skill content, tick prompts) that should not be
      // replayed as user-visible text.
      newMessages.filter((m): m is UserMessage => m.type === 'user' && !m.isMeta).map(_ => getContentText(_.message.content)).filter(_ => _ !== null).forEach((msg, i) => {
        enqueue({
          value: msg,
          mode: 'prompt'
        });
        if (i === 0) {
          logEvent('tengu_concurrent_onquery_enqueued', {});
        }
      });
      return;
    }
    try {
      // isLoading is derived from queryGuard — tryStart() above already
      // transitioned dispatching→running, so no setter call needed here.
      resetTimingRefs();
      setMessages(oldMessages => [...oldMessages, ...newMessages]);
      responseLengthRef.current = 0;
      if (feature('TOKEN_BUDGET')) {
        const parsedBudget = input ? parseTokenBudget(input) : null;
        snapshotOutputTokensForTurn(parsedBudget ?? getCurrentTurnTokenBudget());
      }
      apiMetricsRef.current = [];
      setStreamingToolUses([]);
      setStreamingText(null);

      // messagesRef is updated synchronously by the setMessages wrapper
      // above, so it already includes newMessages from the append at the
      // top of this try block.  No reconstruction needed, no waiting for
      // React's scheduler (previously cost 20-56ms per prompt; the 56ms
      // case was a GC pause caught during the await).
      const latestMessages = messagesRef.current;
      if (input) {
        await mrOnBeforeQuery(input, latestMessages, newMessages.length);
      }

      // Pass full conversation history to callback
      if (onBeforeQueryCallback && input) {
        const shouldProceed = await onBeforeQueryCallback(input, latestMessages);
        if (!shouldProceed) {
          return;
        }
      }
      await onQueryImpl(latestMessages, newMessages, abortController, shouldQuery, additionalAllowedTools, mainLoopModelParam, effort);
    } finally {
      // queryGuard.end() atomically checks generation and transitions
      // running→idle. Returns false if a newer query owns the guard
      // (cancel+resubmit race where the stale finally fires as a microtask).
      if (queryGuard.end(thisGeneration)) {
        setLastQueryCompletionTime(Date.now());
        skipIdleCheckRef.current = false;
        // Always reset loading state in finally - this ensures cleanup even
        // if onQueryImpl throws. onTurnComplete is called separately in
        // onQueryImpl only on successful completion.
        resetLoadingState();
        await mrOnTurnComplete(messagesRef.current, abortController.signal.aborted);

        // Notify bridge clients that the turn is complete so mobile apps
        // can stop the spark animation and show post-turn UI.
        sendBridgeResultRef.current();

        // Auto-hide tungsten panel content at turn end (ant-only), but keep
        // tungstenActiveSession set so the pill stays in the footer and the user
        // can reopen the panel. Background tmux tasks (e.g. /hunter) run for
        // minutes — wiping the session made the pill disappear entirely, forcing
        // the user to re-invoke Tmux just to peek. Skip on abort so the panel
        // stays open for inspection (matches the turn-duration guard below).

        // Capture budget info before clearing (ant-only)
        let budgetInfo: {
          tokens: number;
          limit: number;
          nudges: number;
        } | undefined;
        if (feature('TOKEN_BUDGET')) {
          if (getCurrentTurnTokenBudget() !== null && getCurrentTurnTokenBudget()! > 0 && !abortController.signal.aborted) {
            budgetInfo = {
              tokens: getTurnOutputTokens(),
              limit: getCurrentTurnTokenBudget()!,
              nudges: getBudgetContinuationCount()
            };
          }
          snapshotOutputTokensForTurn(null);
        }

        // Add turn duration message for turns longer than 30s or with a budget
        // Skip if user aborted or if in loop mode (too noisy between ticks)
        // Defer if swarm teammates are still running (show when they finish)
        const turnDurationMs = Date.now() - loadingStartTimeRef.current - totalPausedMsRef.current;
        if ((turnDurationMs > 30000 || budgetInfo !== undefined) && !abortController.signal.aborted && !proactiveActive) {
          const hasRunningSwarmAgents = getAllInProcessTeammateTasks(store.getState().tasks).some(t => t.status === 'running');
          if (hasRunningSwarmAgents) {
            // Only record start time on the first deferred turn
            if (swarmStartTimeRef.current === null) {
              swarmStartTimeRef.current = loadingStartTimeRef.current;
            }
            // Always update budget — later turns may carry the actual budget
            if (budgetInfo) {
              swarmBudgetInfoRef.current = budgetInfo;
            }
          } else {
            setMessages(prev => [...prev, createTurnDurationMessage(turnDurationMs, budgetInfo, count(prev, isLoggableMessage))]);
          }
        }
        // Clear the controller so CancelRequestHandler's canCancelRunningTask
        // reads false at the idle prompt. Without this, the stale non-aborted
        // controller makes ctrl+c fire onCancel() (aborting nothing) instead of
        // propagating to the double-press exit flow.
        setAbortController(null);
      }

      // Auto-restore: if the user interrupted before any meaningful response
      // arrived, rewind the conversation and restore their prompt — same as
      // opening the message selector and picking the last message.
      // This runs OUTSIDE the queryGuard.end() check because onCancel calls
      // forceEnd(), which bumps the generation so end() returns false above.
      // Guards: reason === 'user-cancel' (onCancel/Esc; programmatic aborts
      // use 'background'/'interrupt' and must not rewind — note abort() with
      // no args sets reason to a DOMException, not undefined), !isActive (no
      // newer query started — cancel+resubmit race), empty input (don't
      // clobber text typed during loading), no queued commands (user queued
      // B while A was loading → they've moved on, don't restore A; also
      // avoids removeLastFromHistory removing B's entry instead of A's),
      // not viewing a teammate (messagesRef is the main conversation — the
      // old Up-arrow quick-restore had this guard, preserve it).
      if (abortController.signal.reason === 'user-cancel' && !queryGuard.isActive && inputValueRef.current === '' && getCommandQueueLength() === 0 && !store.getState().viewingAgentTaskId) {
        const msgs = messagesRef.current;
        const lastUserMsg = msgs.findLast(selectableUserMessagesFilter);
        if (lastUserMsg) {
          const idx = msgs.lastIndexOf(lastUserMsg);
          if (messagesAfterAreOnlySynthetic(msgs, idx)) {
            // The submit is being undone — undo its history entry too,
            // otherwise Up-arrow shows the restored text twice.
            removeLastFromHistory();
            restoreMessageSyncRef.current(lastUserMsg);
          }
        }
      }
    }
  }, [onQueryImpl, setAppState, resetLoadingState, queryGuard, mrOnBeforeQuery, mrOnTurnComplete]);

  // Handle initial message (from CLI args or plan mode exit with context clear)
  // This effect runs when isLoading becomes false and there's a pending message
  const initialMessageRef = useRef(false);
  useEffect(() => {
    const pending = initialMessage;
    if (!pending || isLoading || initialMessageRef.current) return;

    // Mark as processing to prevent re-entry
    initialMessageRef.current = true;
    async function processInitialMessage(initialMsg: NonNullable<typeof pending>) {
      // Clear context if requested (plan mode exit)
      if (initialMsg.clearContext) {
        // Preserve the plan slug before clearing context, so the new session
        // can access the same plan file after regenerateSessionId()
        const oldPlanSlug = initialMsg.message.planContent ? getPlanSlug() : undefined;
        const {
          clearInteractiveConversation
        } = await import('../commands/clear/interactive.js');
        await clearInteractiveConversation({
          clearOptions: {
            setMessages,
            readFileState: readFileState.current,
            discoveredSkillNames: discoveredSkillNamesRef.current,
            loadedNestedMemoryPaths: loadedNestedMemoryPathsRef.current,
            getAppState: () => store.getState(),
            setAppState,
            setConversationId
          },
          integrationSessionOwner
        });
        haikuTitleAttemptedRef.current = false;
        setHaikuTitle(undefined);
        bashTools.current.clear();
        bashToolsProcessedIdx.current = 0;

        // Restore the plan slug for the new session so getPlan() finds the file
        if (oldPlanSlug) {
          setPlanSlug(getSessionId(), oldPlanSlug);
        }
      }

      // Atomically: clear initial message, set permission mode and rules, and store plan for verification
      const shouldStorePlanForVerification = false;
      setAppState(prev => {
        // Build and apply permission updates (mode + allowedPrompts rules)
        let updatedToolPermissionContext = initialMsg.mode ? applyPermissionUpdates(prev.toolPermissionContext, buildPermissionUpdates(initialMsg.mode, initialMsg.allowedPrompts)) : prev.toolPermissionContext;
        // For auto, override the mode (buildPermissionUpdates maps
        // it to 'default' via toExternalPermissionMode) and strip dangerous rules
        if (feature('TRANSCRIPT_CLASSIFIER') && initialMsg.mode === 'auto') {
          updatedToolPermissionContext = stripDangerousPermissionsForAutoMode({
            ...updatedToolPermissionContext,
            mode: 'auto',
            prePlanMode: undefined
          });
        }
        return {
          ...prev,
          initialMessage: null,
          toolPermissionContext: updatedToolPermissionContext,
          ...(shouldStorePlanForVerification && {
            pendingPlanVerification: {
              plan: initialMsg.message.planContent!,
              verificationStarted: false,
              verificationCompleted: false
            }
          })
        };
      });

      // Create file history snapshot for code rewind
      if (fileHistoryEnabled()) {
        void fileHistoryMakeSnapshot((updater: (prev: FileHistoryState) => FileHistoryState) => {
          setAppState(prev => ({
            ...prev,
            fileHistory: updater(prev.fileHistory)
          }));
        }, initialMsg.message.uuid);
      }

      // Ensure SessionStart hook context is available before the first API
      // call. onSubmit calls this internally but the onQuery path below
      // bypasses onSubmit — hoist here so both paths see hook messages.
      await awaitPendingHooks();

      // Route all initial prompts through onSubmit to ensure UserPromptSubmit hooks fire
      // TODO: Simplify by always routing through onSubmit once it supports
      // ContentBlockParam arrays (images) as input
      const content = initialMsg.message.message.content;

      // Route all string content through onSubmit to ensure hooks fire
      // For complex content (images, etc.), fall back to direct onQuery
      // Plan messages bypass onSubmit to preserve planContent metadata for rendering
      if (typeof content === 'string' && !initialMsg.message.planContent) {
        // Route through onSubmit for proper processing including UserPromptSubmit hooks
        void onSubmit(content, {
          setCursorOffset: () => {},
          clearBuffer: () => {},
          resetHistory: () => {}
        });
      } else {
        // Plan messages or complex content (images, etc.) - send directly to model
        // Plan messages use onQuery to preserve planContent metadata for rendering
        // TODO: Once onSubmit supports ContentBlockParam arrays, remove this branch
        const newAbortController = createAbortController();
        setAbortController(newAbortController);
        void onQuery([initialMsg.message], newAbortController, true,
        // shouldQuery
        [],
        // additionalAllowedTools
        mainLoopModel);
      }

      // Reset ref after a delay to allow new initial messages
      setTimeout(ref => {
        ref.current = false;
      }, 100, initialMessageRef);
    }
    void processInitialMessage(pending);
  }, [initialMessage, isLoading, setMessages, setAppState, onQuery, mainLoopModel, tools, integrationSessionOwner]);
  const onSubmit = useCallback(async (input: string, helpers: PromptInputHelpers, speculationAccept?: {
    state: ActiveSpeculationState;
    speculationSessionTimeSavedMs: number;
    setAppState: SetAppState;
  }, options?: {
    fromKeybinding?: boolean;
  }) => {
    // Re-pin scroll to bottom on submit so the user always sees the new
    // exchange (matches OpenCode's auto-scroll behavior).
    repinScroll();

    // Resume loop mode if paused
    if (feature('PROACTIVE') || feature('KAIROS')) {
      proactiveModule?.resumeProactive();
    }

    // Handle immediate commands - these bypass the queue and execute right away
    // even while Claude is processing. Commands opt-in via `immediate: true`.
    // Commands triggered via keybindings are always treated as immediate.
    if (!speculationAccept && input.trim().startsWith('/')) {
      // Expand [Pasted text #N] refs so immediate commands (e.g. /btw) receive
      // the pasted content, not the placeholder. The non-immediate path gets
      // this expansion later in handlePromptSubmit.
      const trimmedInput = expandPastedTextRefs(input, pastedContents).trim();
      const spaceIndex = trimmedInput.indexOf(' ');
      const commandName = spaceIndex === -1 ? trimmedInput.slice(1) : trimmedInput.slice(1, spaceIndex);
      const commandArgs = spaceIndex === -1 ? '' : trimmedInput.slice(spaceIndex + 1).trim();

      // Find matching command - treat as immediate if:
      // 1. Command has `immediate: true`, OR
      // 2. Command was triggered via keybinding (fromKeybinding option)
      const matchingCommand = commands.find(cmd => isCommandEnabled(cmd) && (cmd.name === commandName || cmd.aliases?.includes(commandName) || getCommandName(cmd) === commandName));
      if (matchingCommand?.name === 'clear' && idleHintShownRef.current) {
        logEvent('tengu_idle_return_action', {
          action: 'hint_converted' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          variant: idleHintShownRef.current as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          idleMinutes: Math.round((Date.now() - lastQueryCompletionTimeRef.current) / 60_000),
          messageCount: messagesRef.current.length,
          totalInputTokens: getTotalInputTokens()
        });
        idleHintShownRef.current = false;
      }
      const shouldTreatAsImmediate = queryGuard.isActive && (matchingCommand?.immediate || options?.fromKeybinding);
      if (matchingCommand && shouldTreatAsImmediate && matchingCommand.type === 'local-jsx') {
        // Only clear input if the submitted text matches what's in the prompt.
        // When a command keybinding fires, input is "/<command>" but the actual
        // input value is the user's existing text - don't clear it in that case.
        if (input.trim() === inputValueRef.current.trim()) {
          setInputValue('');
          helpers.setCursorOffset(0);
          helpers.clearBuffer();
          setPastedContents({});
        }
        const pastedTextRefs = parseReferences(input).filter(r => pastedContents[r.id]?.type === 'text');
        const pastedTextCount = pastedTextRefs.length;
        const pastedTextBytes = pastedTextRefs.reduce((sum, r) => sum + (pastedContents[r.id]?.content.length ?? 0), 0);
        logEvent('tengu_paste_text', {
          pastedTextCount,
          pastedTextBytes
        });
        logEvent('tengu_immediate_command_executed', {
          commandName: matchingCommand.name as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          fromKeybinding: options?.fromKeybinding ?? false
        });

        // Execute the command directly
        const executeImmediateCommand = async (): Promise<void> => {
          let doneWasCalled = false;
          const onDone = (result?: string, doneOptions?: {
            display?: CommandResultDisplay;
            metaMessages?: string[];
          }): void => {
            doneWasCalled = true;
            setToolJSX({
              jsx: null,
              shouldHidePromptInput: false,
              clearLocalJSX: true
            });
            const newMessages: MessageType[] = [];
            if (result && doneOptions?.display !== 'skip') {
              addNotification({
                key: `immediate-${matchingCommand.name}`,
                text: result,
                priority: 'immediate'
              });
              // In fullscreen the command just showed as a centered modal
              // pane — the notification above is enough feedback. Adding
              // "❯ /config" + "⎿ dismissed" to the transcript is clutter
              // (those messages are type:system subtype:local_command —
              // user-visible but NOT sent to the model, so skipping them
              // doesn't change model context). Outside fullscreen the
              // transcript entry stays so scrollback shows what ran.
              if (!isFullscreenEnvEnabled()) {
                newMessages.push(createCommandInputMessage(formatCommandInputTags(getCommandName(matchingCommand), commandArgs)), createCommandInputMessage(`<${LOCAL_COMMAND_STDOUT_TAG}>${escapeXml(result)}</${LOCAL_COMMAND_STDOUT_TAG}>`));
              }
            }
            // Inject meta messages (model-visible, user-hidden) into the transcript
            if (doneOptions?.metaMessages?.length) {
              newMessages.push(...doneOptions.metaMessages.map(content => createUserMessage({
                content,
                isMeta: true
              })));
            }
            if (newMessages.length) {
              setMessages(prev => [...prev, ...newMessages]);
            }
            // Restore stashed prompt after local-jsx command completes.
            // The normal stash restoration path (below) is skipped because
            // local-jsx commands return early from onSubmit.
            if (stashedPrompt !== undefined) {
              setInputValue(stashedPrompt.text);
              helpers.setCursorOffset(stashedPrompt.cursorOffset);
              setPastedContents(stashedPrompt.pastedContents);
              setStashedPrompt(undefined);
            }
          };

          // Build context for the command (reuses existing getToolUseContext).
          // Read messages via ref to keep onSubmit stable across message
          // updates — matches the pattern at L2384/L2400/L2662 and avoids
          // pinning stale REPL render scopes in downstream closures.
          const context = getToolUseContext(messagesRef.current, [], createAbortController(), mainLoopModel);
          const mod = await matchingCommand.load();
          const jsx = await mod.call(onDone, context, commandArgs);

          // Skip if onDone already fired — prevents stuck isLocalJSXCommand
          // (see processSlashCommand.tsx local-jsx case for full mechanism).
          if (jsx && !doneWasCalled) {
            // shouldHidePromptInput: false keeps Notifications mounted
            // so the onDone result isn't lost
            setToolJSX({
              jsx,
              shouldHidePromptInput: false,
              isLocalJSXCommand: true
            });
          }
        };
        void executeImmediateCommand();
        return; // Always return early - don't add to history or queue
      }
    }

    // Remote mode: skip empty input early before any state mutations
    if (activeRemote.isRemoteMode && !input.trim()) {
      return;
    }

    // Idle-return: prompt returning users to start fresh when the
    // conversation is large and the cache is cold. tengu_willow_mode
    // controls treatment: "dialog" (blocking), "hint" (notification), "off".
    {
      const willowMode = getFeatureValue_CACHED_MAY_BE_STALE('tengu_willow_mode', 'off');
      const idleThresholdMin = Number(process.env.LOOM_IDLE_THRESHOLD_MINUTES ?? 75);
      const tokenThreshold = Number(process.env.LOOM_IDLE_TOKEN_THRESHOLD ?? 100_000);
      if (willowMode !== 'off' && !getGlobalConfig().idleReturnDismissed && !skipIdleCheckRef.current && !speculationAccept && !input.trim().startsWith('/') && lastQueryCompletionTimeRef.current > 0 && getTotalInputTokens() >= tokenThreshold) {
        const idleMs = Date.now() - lastQueryCompletionTimeRef.current;
        const idleMinutes = idleMs / 60_000;
        if (idleMinutes >= idleThresholdMin && willowMode === 'dialog') {
          setIdleReturnPending({
            input,
            idleMinutes
          });
          setInputValue('');
          helpers.setCursorOffset(0);
          helpers.clearBuffer();
          return;
        }
      }
    }

    // Add to history for direct user submissions.
    // Queued command processing (executeQueuedInput) doesn't call onSubmit,
    // so notifications and already-queued user input won't be added to history here.
    // Skip history for keybinding-triggered commands (user didn't type the command).
    if (!options?.fromKeybinding) {
      addToHistory({
        display: speculationAccept ? input : prependModeCharacterToInput(input, inputMode),
        pastedContents: speculationAccept ? {} : pastedContents
      });
      // Add the just-submitted command to the front of the ghost-text
      // cache so it's suggested immediately (not after the 60s TTL).
      if (inputMode === 'bash') {
        prependToShellHistoryCache(input.trim());
      }
    }

    // Restore stash if present, but NOT for slash commands or when loading.
    // - Slash commands (especially interactive ones like /model, /context) hide
    //   the prompt and show a picker UI. Restoring the stash during a command would
    //   place the text in a hidden input, and the user would lose it by typing the
    //   next command. Instead, preserve the stash so it survives across command runs.
    // - When loading, the submitted input will be queued and handlePromptSubmit
    //   will clear the input field (onInputChange('')), which would clobber the
    //   restored stash. Defer restoration to after handlePromptSubmit (below).
    //   Remote mode is exempt: it sends via WebSocket and returns early without
    //   calling handlePromptSubmit, so there's no clobbering risk — restore eagerly.
    // In both deferred cases, the stash is restored after await handlePromptSubmit.
    const isSlashCommand = !speculationAccept && input.trim().startsWith('/');
    // Submit runs "now" (not queued) when not already loading, or when
    // accepting speculation, or in remote mode (which sends via WS and
    // returns early without calling handlePromptSubmit).
    const submitsNow = !isLoading || speculationAccept || activeRemote.isRemoteMode;
    if (stashedPrompt !== undefined && !isSlashCommand && submitsNow) {
      setInputValue(stashedPrompt.text);
      helpers.setCursorOffset(stashedPrompt.cursorOffset);
      setPastedContents(stashedPrompt.pastedContents);
      setStashedPrompt(undefined);
    } else if (submitsNow) {
      if (!options?.fromKeybinding) {
        // Clear input when not loading or accepting speculation.
        // Preserve input for keybinding-triggered commands.
        setInputValue('');
        helpers.setCursorOffset(0);
      }
      setPastedContents({});
    }
    if (submitsNow) {
      setInputMode('prompt');
      setIDESelection(undefined);
      setSubmitCount(_ => _ + 1);
      helpers.clearBuffer();
      tipPickedThisTurnRef.current = false;

      // Show the placeholder in the same React batch as setInputValue('').
      // Skip for slash/bash (they have their own echo), speculation and remote
      // mode (both setMessages directly with no gap to bridge).
      if (!isSlashCommand && inputMode === 'prompt' && !speculationAccept && !activeRemote.isRemoteMode) {
        setUserInputOnProcessing(input);
        // showSpinner includes userInputOnProcessing, so the spinner appears
        // on this render. Reset timing refs now (before queryGuard.reserve()
        // would) so elapsed time doesn't read as Date.now() - 0. The
        // isQueryActive transition above does the same reset — idempotent.
        resetTimingRefs();
      }

      // Increment prompt count for attribution tracking and save snapshot
      // The snapshot persists promptCount so it survives compaction
      if (feature('COMMIT_ATTRIBUTION')) {
        setAppState(prev => ({
          ...prev,
          attribution: incrementPromptCount(prev.attribution, snapshot => {
            void recordAttributionSnapshot(snapshot).catch(error => {
              logForDebugging(`Attribution: Failed to save snapshot: ${error}`);
            });
          })
        }));
      }
    }

    // Handle speculation acceptance
    if (speculationAccept) {
      const {
        queryRequired
      } = await handleSpeculationAccept(speculationAccept.state, speculationAccept.speculationSessionTimeSavedMs, speculationAccept.setAppState, input, {
        setMessages,
        readFileState,
        cwd: getOriginalCwd()
      });
      if (queryRequired) {
        const newAbortController = createAbortController();
        setAbortController(newAbortController);
        void onQuery([], newAbortController, true, [], mainLoopModel);
      }
      return;
    }

    // Remote mode: send input via stream-json instead of local query.
    // Permission requests from the remote are bridged into toolUseConfirmQueue
    // and rendered using the standard PermissionRequest component.
    //
    // local-jsx slash commands (e.g. /agents, /config) render UI in THIS
    // process — they have no remote equivalent. Let those fall through to
    // handlePromptSubmit so they execute locally. Prompt commands and
    // plain text go to the remote.
    if (activeRemote.isRemoteMode && !(isSlashCommand && commands.find(c => {
      const name = input.trim().slice(1).split(/\s/)[0];
      return isCommandEnabled(c) && (c.name === name || c.aliases?.includes(name!) || getCommandName(c) === name);
    })?.type === 'local-jsx')) {
      // Build content blocks when there are pasted attachments (images)
      const pastedValues = Object.values(pastedContents);
      const imageContents = pastedValues.filter(c => c.type === 'image');
      const imagePasteIds = imageContents.length > 0 ? imageContents.map(c => c.id) : undefined;
      let messageContent: string | ContentBlockParam[] = input.trim();
      let remoteContent: RemoteMessageContent = input.trim();
      if (pastedValues.length > 0) {
        const contentBlocks: ContentBlockParam[] = [];
        const remoteBlocks: Array<{
          type: string;
          [key: string]: unknown;
        }> = [];
        const trimmedInput = input.trim();
        if (trimmedInput) {
          contentBlocks.push({
            type: 'text',
            text: trimmedInput
          });
          remoteBlocks.push({
            type: 'text',
            text: trimmedInput
          });
        }
        for (const pasted of pastedValues) {
          if (pasted.type === 'image') {
            const source = {
              type: 'base64' as const,
              media_type: (pasted.mediaType ?? 'image/png') as 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp',
              data: pasted.content
            };
            contentBlocks.push({
              type: 'image',
              source
            });
            remoteBlocks.push({
              type: 'image',
              source
            });
          } else {
            contentBlocks.push({
              type: 'text',
              text: pasted.content
            });
            remoteBlocks.push({
              type: 'text',
              text: pasted.content
            });
          }
        }
        messageContent = contentBlocks;
        remoteContent = remoteBlocks;
      }

      // Create and add user message to UI
      // Note: empty input already handled by early return above
      const userMessage = createUserMessage({
        content: messageContent,
        imagePasteIds
      });
      setMessages(prev => [...prev, userMessage]);

      // Send to remote session
      await activeRemote.sendMessage(remoteContent, {
        uuid: userMessage.uuid
      });
      return;
    }

    // Ensure SessionStart hook context is available before the first API call.
    await awaitPendingHooks();
    await handlePromptSubmit({
      input,
      helpers,
      queryGuard,
      isExternalLoading,
      mode: inputMode,
      commands,
      onInputChange: setInputValue,
      setPastedContents,
      setToolJSX,
      getToolUseContext,
      messages: messagesRef.current,
      mainLoopModel,
      pastedContents,
      ideSelection,
      setUserInputOnProcessing,
      setAbortController,
      abortController,
      onQuery,
      setAppState,
      querySource: getQuerySourceForREPL(),
      onBeforeQuery,
      canUseTool,
      addNotification,
      setMessages,
      // Read via ref so streamMode can be dropped from onSubmit deps —
      // handlePromptSubmit only uses it for debug log + telemetry event.
      streamMode: streamModeRef.current,
      hasInterruptibleToolInProgress: hasInterruptibleToolInProgressRef.current
    });

    // Restore stash that was deferred above. Two cases:
    // - Slash command: handlePromptSubmit awaited the full command execution
    //   (including interactive pickers). Restoring now places the stash back in
    //   the visible input.
    // - Loading (queued): handlePromptSubmit enqueued + cleared input, then
    //   returned quickly. Restoring now places the stash back after the clear.
    if ((isSlashCommand || isLoading) && stashedPrompt !== undefined) {
      setInputValue(stashedPrompt.text);
      helpers.setCursorOffset(stashedPrompt.cursorOffset);
      setPastedContents(stashedPrompt.pastedContents);
      setStashedPrompt(undefined);
    }
  }, [queryGuard,
  // isLoading is read at the !isLoading checks above for input-clearing
  // and submitCount gating. It's derived from isQueryActive || isExternalLoading,
  // so including it here ensures the closure captures the fresh value.
  isLoading, isExternalLoading, inputMode, commands, setInputValue, setInputMode, setPastedContents, setSubmitCount, setIDESelection, setToolJSX, getToolUseContext,
  // messages is read via messagesRef.current inside the callback to
  // keep onSubmit stable across message updates (see L2384/L2400/L2662).
  // Without this, each setMessages call (~30× per turn) recreates
  // onSubmit, pinning the REPL render scope (1776B) + that render's
  // messages array in downstream closures (PromptInput, handleAutoRunIssue).
  // Heap analysis showed ~9 REPL scopes and ~15 messages array versions
  // accumulating after #20174/#20175, all traced to this dep.
  mainLoopModel, pastedContents, ideSelection, setUserInputOnProcessing, setAbortController, addNotification, onQuery, stashedPrompt, setStashedPrompt, setAppState, onBeforeQuery, canUseTool, remoteSession, setMessages, awaitPendingHooks, repinScroll]);

  // Callback for when user submits input while viewing a teammate's transcript
  const onAgentSubmit = useCallback(async (input: string, task: InProcessTeammateTaskState | LocalAgentTaskState, helpers: PromptInputHelpers) => {
    if (isLocalAgentTask(task)) {
      appendMessageToLocalAgent(task.id, createUserMessage({
        content: input
      }), setAppState);
      if (task.status === 'running') {
        queuePendingMessage(task.id, input, setAppState);
      } else {
        void resumeAgentBackground({
          agentId: task.id,
          prompt: input,
          toolUseContext: getToolUseContext(messagesRef.current, [], new AbortController(), mainLoopModel),
          canUseTool
        }).catch(err => {
          logForDebugging(`resumeAgentBackground failed: ${errorMessage(err)}`);
          addNotification({
            key: `resume-agent-failed-${task.id}`,
            jsx: <Text color="error">
                  Failed to resume agent: {errorMessage(err)}
                </Text>,
            priority: 'low'
          });
        });
      }
    } else {
      injectUserMessageToTeammate(task.id, input, setAppState);
    }
    setInputValue('');
    helpers.setCursorOffset(0);
    helpers.clearBuffer();
  }, [setAppState, setInputValue, getToolUseContext, canUseTool, mainLoopModel, addNotification]);

  // Handlers for auto-run /issue or /good-claude (defined after onSubmit)
  const handleAutoRunIssue = useCallback(() => {
    const command = autoRunIssueReason ? getAutoRunCommand(autoRunIssueReason) : '/issue';
    setAutoRunIssueReason(null); // Clear the state
    onSubmit(command, {
      setCursorOffset: () => {},
      clearBuffer: () => {},
      resetHistory: () => {}
    }).catch(err => {
      logForDebugging(`Auto-run ${command} failed: ${errorMessage(err)}`);
    });
  }, [onSubmit, autoRunIssueReason]);
  const handleCancelAutoRunIssue = useCallback(() => {
    setAutoRunIssueReason(null);
  }, []);

  // onSubmit is unstable (deps include `messages` which changes every turn).
  // `handleOpenRateLimitOptions` is prop-drilled to every MessageRow, and each
  // MessageRow fiber pins the closure (and transitively the entire REPL render
  // scope, ~1.8KB) at mount time. Using a ref keeps this callback stable so
  // old REPL scopes can be GC'd — saves ~35MB over a 1000-turn session.
  const onSubmitRef = useRef(onSubmit);
  onSubmitRef.current = onSubmit;
  const handleOpenRateLimitOptions = useCallback(() => {
    void onSubmitRef.current('/rate-limit-options', {
      setCursorOffset: () => {},
      clearBuffer: () => {},
      resetHistory: () => {}
    });
  }, []);
  const handleExit = useCallback(async () => {
    setIsExiting(true);
    // In bg sessions, always detach instead of kill — even when a worktree is
    // active. Without this guard, the worktree branch below short-circuits into
    // ExitFlow (which calls gracefulShutdown) before exit.tsx is ever loaded.
    if (feature('BG_SESSIONS') && isBgSession()) {
      spawnSync('tmux', ['detach-client'], {
        stdio: 'ignore'
      });
      setIsExiting(false);
      return;
    }
    const showWorktree = getCurrentWorktreeSession() !== null;
    if (showWorktree) {
      setExitFlow(<ExitFlow showWorktree onDone={() => {}} onCancel={() => {
        setExitFlow(null);
        setIsExiting(false);
      }} />);
      return;
    }
    const exitMod = await exit.load();
    const exitFlowResult = await exitMod.call(() => {});
    setExitFlow(exitFlowResult);
    // If call() returned without killing the process (bg session detach),
    // clear isExiting so the UI is usable on reattach. No-op on the normal
    // path — gracefulShutdown's process.exit() means we never get here.
    if (exitFlowResult === null) {
      setIsExiting(false);
    }
  }, []);
  const handleShowMessageSelector = useCallback(() => {
    setIsMessageSelectorVisible(prev => !prev);
  }, []);

  // Rewind conversation state to just before `message`: slice messages,
  // reset conversation ID, microcompact state, permission mode, prompt suggestion.
  // Does NOT touch the prompt input. Index is computed from messagesRef (always
  // fresh via the setMessages wrapper) so callers don't need to worry about
  // stale closures.
  const rewindConversationTo = useCallback((message: UserMessage) => {
    const prev = messagesRef.current;
    const messageIndex = prev.lastIndexOf(message);
    if (messageIndex === -1) return;
    logEvent('tengu_conversation_rewind', {
      preRewindMessageCount: prev.length,
      postRewindMessageCount: messageIndex,
      messagesRemoved: prev.length - messageIndex,
      rewindToMessageIndex: messageIndex
    });
    setMessages(prev.slice(0, messageIndex));
    // Careful, this has to happen after setMessages
    setConversationId(randomUUID());
    // Reset cached microcompact state so stale pinned cache edits
    // don't reference tool_use_ids from truncated messages
    resetMicrocompactState();
    if (feature('CONTEXT_COLLAPSE')) {
      // Rewind truncates the REPL array. Commits whose archived span
      // was past the rewind point can't be projected anymore
      // (projectView silently skips them) but the staged queue and ID
      // maps reference stale uuids. Simplest safe reset: drop
      // everything. The ctx-agent will re-stage on the next
      // threshold crossing.
      /* eslint-disable @typescript-eslint/no-require-imports */
      ;
      (require('../services/contextCollapse/index.js') as typeof import('../services/contextCollapse/index.js')).resetContextCollapse();
      /* eslint-enable @typescript-eslint/no-require-imports */
    }

    // Restore state from the message we're rewinding to
    setAppState(prev => ({
      ...prev,
      // Restore permission mode from the message
      toolPermissionContext: message.permissionMode && prev.toolPermissionContext.mode !== message.permissionMode ? {
        ...prev.toolPermissionContext,
        mode: message.permissionMode
      } : prev.toolPermissionContext,
      // Clear stale prompt suggestion from previous conversation state
      promptSuggestion: {
        text: null,
        promptId: null,
        shownAt: 0,
        acceptedAt: 0,
        generationRequestId: null
      }
    }));
  }, [setMessages, setAppState]);

  // Synchronous rewind + input population. Used directly by auto-restore on
  // interrupt (so React batches with the abort's setMessages → single render,
  // no flicker). MessageSelector wraps this in setImmediate via handleRestoreMessage.
  const restoreMessageSync = useCallback((message: UserMessage) => {
    rewindConversationTo(message);
    const r = textForResubmit(message);
    if (r) {
      setInputValue(r.text);
      setInputMode(r.mode);
    }

    // Restore pasted images
    const resubmitContent = contentForResubmit(message);
    if (Array.isArray(resubmitContent) && resubmitContent.some(block => block.type === 'image')) {
      const imageBlocks: Array<ImageBlockParam> = resubmitContent.filter(block => block.type === 'image');
      if (imageBlocks.length > 0) {
        const newPastedContents: Record<number, PastedContent> = {};
        imageBlocks.forEach((block, index) => {
          if (block.source.type === 'base64') {
            const id = message.imagePasteIds?.[index] ?? index + 1;
            newPastedContents[id] = {
              id,
              type: 'image',
              content: block.source.data,
              mediaType: block.source.media_type
            };
          }
        });
        setPastedContents(newPastedContents);
      }
    }
  }, [rewindConversationTo, setInputValue]);
  restoreMessageSyncRef.current = restoreMessageSync;

  // MessageSelector path: defer via setImmediate so the "Interrupted" message
  // renders to static output before rewind — otherwise it remains vestigial
  // at the top of the screen.
  const handleRestoreMessage = useCallback(async (message: UserMessage) => {
    setImmediate((restore, message) => restore(message), restoreMessageSync, message);
  }, [restoreMessageSync]);

  // Not memoized — hook stores caps via ref, reads latest closure at dispatch.
  // 24-char prefix: deriveUUID preserves first 24, renderable uuid prefix-matches raw source.
  const findRawIndex = (uuid: string) => {
    const prefix = uuid.slice(0, 24);
    return messages.findIndex(m => m.uuid.slice(0, 24) === prefix);
  };
  const messageActionCaps: MessageActionCaps = {
    copy: text =>
    // setClipboard RETURNS OSC 52 — caller must stdout.write (tmux side-effects load-buffer, but that's tmux-only).
    void setClipboard(text).then(raw => {
      if (raw) process.stdout.write(raw);
      addNotification({
        // Same key as text-selection copy — repeated copies replace toast, don't queue.
        key: 'selection-copied',
        text: 'copied',
        color: 'success',
        priority: 'immediate',
        timeoutMs: 2000
      });
    }),
    edit: async msg => {
      // Same skip-confirm check as /rewind: lossless → direct, else confirm dialog.
      const rawIdx = findRawIndex(msg.uuid);
      const raw = rawIdx >= 0 ? messages[rawIdx] : undefined;
      if (!raw || !selectableUserMessagesFilter(raw)) return;
      const noFileChanges = !(await fileHistoryHasAnyChanges(fileHistory, raw.uuid));
      const onlySynthetic = messagesAfterAreOnlySynthetic(messages, rawIdx);
      if (noFileChanges && onlySynthetic) {
        // rewindConversationTo's setMessages races stream appends — cancel first (idempotent).
        onCancel();
        // handleRestoreMessage also restores pasted images.
        void handleRestoreMessage(raw);
      } else {
        // Dialog path: onPreRestore (= onCancel) fires when user CONFIRMS, not on nevermind.
        setMessageSelectorPreselect(raw);
        setIsMessageSelectorVisible(true);
      }
    }
  };
  const {
    enter: enterMessageActions,
    handlers: messageActionHandlers
  } = useMessageActions(cursor, setCursor, cursorNavRef, messageActionCaps);
  async function onInit() {
    try {
      // Always verify API key on startup, so we can show the user an error in the
      // bottom right corner of the screen if the API key is invalid.
      void reverify();

      // Populate readFileState with CLAUDE.md files at startup
      const memoryFiles = await getMemoryFiles();
      if (memoryFiles.length > 0) {
        const fileList = memoryFiles.map(f => `  [${f.type}] ${f.path} (${f.content.length} chars)${f.parent ? ` (included by ${f.parent})` : ''}`).join('\n');
        logForDebugging(`Loaded ${memoryFiles.length} CLAUDE.md/rules files:\n${fileList}`);
      } else {
        logForDebugging('No CLAUDE.md/rules files found');
      }
      for (const file of memoryFiles) {
        // When the injected content doesn't match disk (stripped HTML comments,
        // stripped frontmatter, MEMORY.md truncation), cache the RAW disk bytes
        // with isPartialView so Edit/Write require a real Read first while
        // getChangedFiles + nested_memory dedup still work.
        readFileState.current.set(file.path, {
          content: file.contentDiffersFromDisk ? file.rawContent ?? file.content : file.content,
          timestamp: Date.now(),
          offset: undefined,
          limit: undefined,
          isPartialView: file.contentDiffersFromDisk
        });
      }

      // Initial message handling is done via the initialMessage effect
    } catch (error) {
      const initError = error instanceof Error ? error : new Error(String(error));
      logForDebugging(`[REPL:init] ${initError.stack ?? initError.message}`, {
        level: 'error'
      });
      logError(initError);
      addNotification({
        key: 'restored-repl-init-failed',
        jsx: <>
            <Text color="warning">startup degraded</Text>
            <Text dimColor> · REPL init failed, running in fallback mode</Text>
          </>,
        priority: 'high'
      });
    }
  }

  // Register cost summary tracker
  useCostSummary(useFpsMetrics());

  // Record transcripts locally, for debugging and conversation recovery
  // Don't record conversation if we only have initial messages; optimizes
  // the case where user resumes a conversation then quites before doing
  // anything else
  useLogMessages(messages, messages.length === initialMessages?.length);

  // REPL Bridge: replicate user/assistant messages to the bridge session
  // for remote access via loom.aicoda.tech. No-op in external builds or when not enabled.
  const {
    sendBridgeResult
  } = useReplBridge(messages, setMessages, abortControllerRef, commands, mainLoopModel);
  sendBridgeResultRef.current = sendBridgeResult;
  useAfterFirstRender();

  // Track prompt queue usage for analytics. Fire once per transition from
  // empty to non-empty, not on every length change -- otherwise a render loop
  // (concurrent onQuery thrashing, etc.) spams saveGlobalConfig, which hits
  // ELOCKED under concurrent sessions and falls back to unlocked writes.
  // That write storm is the primary trigger for ~/.loom.json corruption
  // (GH #3117).
  const hasCountedQueueUseRef = useRef(false);
  useEffect(() => {
    if (queuedCommands.length < 1) {
      hasCountedQueueUseRef.current = false;
      return;
    }
    if (hasCountedQueueUseRef.current) return;
    hasCountedQueueUseRef.current = true;
    saveGlobalConfig(current => ({
      ...current,
      promptQueueUseCount: (current.promptQueueUseCount ?? 0) + 1
    }));
  }, [queuedCommands.length]);

  // Process queued commands when query completes and queue has items

  const executeQueuedInput = useCallback(async (queuedCommands: QueuedCommand[]) => {
    await handlePromptSubmit({
      helpers: {
        setCursorOffset: () => {},
        clearBuffer: () => {},
        resetHistory: () => {}
      },
      queryGuard,
      commands,
      onInputChange: () => {},
      setPastedContents: () => {},
      setToolJSX,
      getToolUseContext,
      messages,
      mainLoopModel,
      ideSelection,
      setUserInputOnProcessing,
      setAbortController,
      onQuery,
      setAppState,
      querySource: getQuerySourceForREPL(),
      onBeforeQuery,
      canUseTool,
      addNotification,
      setMessages,
      queuedCommands
    });
  }, [queryGuard, commands, setToolJSX, getToolUseContext, messages, mainLoopModel, ideSelection, setUserInputOnProcessing, canUseTool, setAbortController, onQuery, addNotification, setAppState, onBeforeQuery]);
  useQueueProcessor({
    executeQueuedInput,
    hasActiveLocalJsxUI: isShowingLocalJSXCommand,
    queryGuard
  });

  // We'll use the global lastInteractionTime from state.ts

  // Update last interaction time when input changes.
  // Must be immediate because useEffect runs after the Ink render cycle flush.
  useEffect(() => {
    activityManager.recordUserActivity();
    updateLastInteractionTime(true);
  }, [inputValue, submitCount]);
  useEffect(() => {
    if (submitCount === 1) {
      startBackgroundHousekeeping();
    }
  }, [submitCount]);

  // Show notification when Claude is done responding and user is idle
  useEffect(() => {
    // Don't set up notification if Claude is busy
    if (isLoading) return;

    // Only enable notifications after the first new interaction in this session
    if (submitCount === 0) return;

    // No query has completed yet
    if (lastQueryCompletionTime === 0) return;

    // Set timeout to check idle state
    const timer = setTimeout((lastQueryCompletionTime, isLoading, toolJSX, focusedInputDialogRef, terminal) => {
      // Check if user has interacted since the response ended
      const lastUserInteraction = getLastInteractionTime();
      if (lastUserInteraction > lastQueryCompletionTime) {
        // User has interacted since Claude finished - they're not idle, don't notify
        return;
      }

      // User hasn't interacted since response ended, check other conditions
      const idleTimeSinceResponse = Date.now() - lastQueryCompletionTime;
      if (!isLoading && !toolJSX &&
      // Use ref to get current dialog state, avoiding stale closure
      focusedInputDialogRef.current === undefined && idleTimeSinceResponse >= getGlobalConfig().messageIdleNotifThresholdMs) {
        void sendNotification({
          message: `${LOOM_PRODUCT_NAME} is waiting for your input`,
          notificationType: 'idle_prompt'
        }, terminal);
      }
    }, getGlobalConfig().messageIdleNotifThresholdMs, lastQueryCompletionTime, isLoading, toolJSX, focusedInputDialogRef, terminal);
    return () => clearTimeout(timer);
  }, [isLoading, toolJSX, submitCount, lastQueryCompletionTime, terminal]);

  // Idle-return hint: show notification when idle threshold is exceeded.
  // Timer fires after the configured idle period; notification persists until
  // dismissed or the user submits.
  useEffect(() => {
    if (lastQueryCompletionTime === 0) return;
    if (isLoading) return;
    const willowMode: string = getFeatureValue_CACHED_MAY_BE_STALE('tengu_willow_mode', 'off');
    if (willowMode !== 'hint' && willowMode !== 'hint_v2') return;
    if (getGlobalConfig().idleReturnDismissed) return;
    const tokenThreshold = Number(process.env.LOOM_IDLE_TOKEN_THRESHOLD ?? 100_000);
    if (getTotalInputTokens() < tokenThreshold) return;
    const idleThresholdMs = Number(process.env.LOOM_IDLE_THRESHOLD_MINUTES ?? 75) * 60_000;
    const elapsed = Date.now() - lastQueryCompletionTime;
    const remaining = idleThresholdMs - elapsed;
    const timer = setTimeout((lqct, addNotif, msgsRef, mode, hintRef) => {
      if (msgsRef.current.length === 0) return;
      const totalTokens = getTotalInputTokens();
      const formattedTokens = formatTokens(totalTokens);
      const idleMinutes = (Date.now() - lqct) / 60_000;
      addNotif({
        key: 'idle-return-hint',
        jsx: mode === 'hint_v2' ? <>
                <Text dimColor>new task? </Text>
                <Text color="suggestion">/clear</Text>
                <Text dimColor> to save </Text>
                <Text color="suggestion">{formattedTokens} tokens</Text>
              </> : <Text color="warning">
                new task? /clear to save {formattedTokens} tokens
              </Text>,
        priority: 'medium',
        // Persist until submit — the hint fires at T+75min idle, user may
        // not return for hours. removeNotification in useEffect cleanup
        // handles dismissal. 0x7FFFFFFF = setTimeout max (~24.8 days).
        timeoutMs: 0x7fffffff
      });
      hintRef.current = mode;
      logEvent('tengu_idle_return_action', {
        action: 'hint_shown' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        variant: mode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        idleMinutes: Math.round(idleMinutes),
        messageCount: msgsRef.current.length,
        totalInputTokens: totalTokens
      });
    }, Math.max(0, remaining), lastQueryCompletionTime, addNotification, messagesRef, willowMode, idleHintShownRef);
    return () => {
      clearTimeout(timer);
      removeNotification('idle-return-hint');
      idleHintShownRef.current = false;
    };
  }, [lastQueryCompletionTime, isLoading, addNotification, removeNotification]);

  // Submits incoming prompts from teammate messages or tasks mode as new turns
  // Returns true if submission succeeded, false if a query is already running
  const handleIncomingPrompt = useCallback((content: string, options?: {
    isMeta?: boolean;
  }): boolean => {
    if (queryGuard.isActive) return false;

    // Defer to user-queued commands — user input always takes priority
    // over system messages (teammate messages, task list items, etc.)
    // Read from the module-level store at call time (not the render-time
    // snapshot) to avoid a stale closure — this callback's deps don't
    // include the queue.
    if (getCommandQueue().some(cmd => cmd.mode === 'prompt' || cmd.mode === 'bash')) {
      return false;
    }
    const newAbortController = createAbortController();
    setAbortController(newAbortController);

    // Create a user message with the formatted content (includes XML wrapper)
    const userMessage = createUserMessage({
      content,
      isMeta: options?.isMeta ? true : undefined
    });
    void onQuery([userMessage], newAbortController, true, [], mainLoopModel);
    return true;
  }, [onQuery, mainLoopModel, store]);

  // Voice input integration (VOICE_MODE builds only)
  const voice = feature('VOICE_MODE') ?
  // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
  useVoiceIntegration({
    setInputValueRaw,
    inputValueRef,
    insertTextRef
  }) : {
    stripTrailing: () => 0,
    handleKeyEvent: () => {},
    resetAnchor: () => {},
    interimRange: null
  };
  useInboxPoller({
    enabled: isAgentSwarmsEnabled(),
    isLoading,
    focusedInputDialog,
    onSubmitMessage: handleIncomingPrompt
  });
  useMailboxBridge({
    isLoading,
    onSubmitMessage: handleIncomingPrompt
  });

  // Scheduled tasks from .claude/scheduled_tasks.json (CronCreate/Delete/List)
  if (feature('AGENT_TRIGGERS')) {
    // Assistant mode bypasses the isLoading gate (the proactive tick →
    // Sleep → tick loop would otherwise starve the scheduler).
    // kairosEnabled is set once in initialState (main.tsx) and never mutated — no
    // subscription needed. The tengu_kairos_cron runtime gate is checked inside
    // useScheduledTasks's effect (not here) since wrapping a hook call in a dynamic
    // condition would break rules-of-hooks.
    const assistantMode = store.getState().kairosEnabled;
    // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
    useScheduledTasks!({
      isLoading,
      assistantMode,
      setMessages
    });
  }

  // Note: Permission polling is now handled by useInboxPoller
  // - Workers receive permission responses via mailbox messages
  // - Leaders receive permission requests via mailbox messages


  // Abort the current operation when a 'now' priority message arrives
  // (e.g. from a chat UI client via UDS).
  useEffect(() => {
    if (queuedCommands.some(cmd => cmd.priority === 'now')) {
      abortControllerRef.current?.abort(ABORT_REASON_INTERRUPT);
    }
  }, [queuedCommands]);

  // Initial load
  useEffect(() => {
    void onInit().catch(error => {
      const initError = error instanceof Error ? error : new Error(String(error));
      logForDebugging(`[REPL:init:unhandled] ${initError.stack ?? initError.message}`, {
        level: 'error'
      });
      logError(initError);
    });

    // Cleanup on unmount
    return () => {
      void diagnosticTracker.shutdown();
    };
    // TODO: fix this
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for suspend/resume events
  const {
    internal_eventEmitter
  } = useStdin();
  const [remountKey, setRemountKey] = useState(0);
  useEffect(() => {
    const handleSuspend = () => {
      // Print suspension instructions
      process.stdout.write(`\n${LOOM_PRODUCT_NAME} has been suspended. Run \`fg\` to bring ${LOOM_PRODUCT_NAME} back.\nNote: ctrl + z now suspends ${LOOM_PRODUCT_NAME}, ctrl + _ undoes input.\n`);
    };
    const handleResume = () => {
      // Force complete component tree replacement instead of terminal clear
      // Ink now handles line count reset internally on SIGCONT
      setRemountKey(prev => prev + 1);
    };
    internal_eventEmitter?.on('suspend', handleSuspend);
    internal_eventEmitter?.on('resume', handleResume);
    return () => {
      internal_eventEmitter?.off('suspend', handleSuspend);
      internal_eventEmitter?.off('resume', handleResume);
    };
  }, [internal_eventEmitter]);

  // Derive stop hook spinner suffix from messages state
  const stopHookSpinnerSuffix = useMemo(() => {
    if (!isLoading) return null;

    // Find stop hook progress messages
    const progressMsgs = messages.filter((m): m is ProgressMessage<HookProgress> => m.type === 'progress' && m.data.type === 'hook_progress' && (m.data.hookEvent === 'Stop' || m.data.hookEvent === 'SubagentStop'));
    if (progressMsgs.length === 0) return null;

    // Get the most recent stop hook execution
    const currentToolUseID = progressMsgs.at(-1)?.toolUseID;
    if (!currentToolUseID) return null;

    // Check if there's already a summary message for this execution (hooks completed)
    const hasSummaryForCurrentExecution = messages.some(m => m.type === 'system' && m.subtype === 'stop_hook_summary' && m.toolUseID === currentToolUseID);
    if (hasSummaryForCurrentExecution) return null;
    const currentHooks = progressMsgs.filter(p => p.toolUseID === currentToolUseID);
    const total = currentHooks.length;

    // Count completed hooks
    const completedCount = count(messages, m => {
      if (m.type !== 'attachment') return false;
      const attachment = m.attachment;
      return 'hookEvent' in attachment && (attachment.hookEvent === 'Stop' || attachment.hookEvent === 'SubagentStop') && 'toolUseID' in attachment && attachment.toolUseID === currentToolUseID;
    });

    // Check if any hook has a custom status message
    const customMessage = currentHooks.find(p => p.data.statusMessage)?.data.statusMessage;
    if (customMessage) {
      // Use custom message with progress counter if multiple hooks
      return total === 1 ? `${customMessage}…` : `${customMessage}… ${completedCount}/${total}`;
    }

    // Fall back to default behavior
    const hookType = currentHooks[0]?.data.hookEvent === 'SubagentStop' ? 'subagent stop' : 'stop';
    return total === 1 ? `running ${hookType} hook` : `running stop hooks… ${completedCount}/${total}`;
  }, [messages, isLoading]);

  // Callback to capture frozen state when entering transcript mode
  const handleEnterTranscript = useCallback(() => {
    setFrozenTranscriptState({
      messagesLength: messages.length,
      streamingToolUsesLength: streamingToolUses.length
    });
  }, [messages.length, streamingToolUses.length]);

  // Callback to clear frozen state when exiting transcript mode
  const handleExitTranscript = useCallback(() => {
    setFrozenTranscriptState(null);
  }, []);

  // Props for GlobalKeybindingHandlers component (rendered inside KeybindingSetup)
  const virtualScrollActive = isFullscreenEnvEnabled() && !disableVirtualScroll;

  // Transcript search state. Hooks must be unconditional so they live here
  // (not inside the `if (screen === 'transcript')` branch below); isActive
  // gates the useInput. Query persists across bar open/close so n/N keep
  // working after Enter dismisses the bar (less semantics).
  const jumpRef = useRef<JumpHandle | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCount, setSearchCount] = useState(0);
  const [searchCurrent, setSearchCurrent] = useState(0);
  const onSearchMatchesChange = useCallback((count: number, current: number) => {
    setSearchCount(count);
    setSearchCurrent(current);
  }, []);
  useInput((input, key, event) => {
    if (key.ctrl || key.meta) return;
    // No Esc handling here — less has no navigating mode. Search state
    // (highlights, n/N) is just state. Esc/q/ctrl+c → transcript:exit
    // (ungated). Highlights clear on exit via the screen-change effect.
    if (input === '/') {
      // Capture scrollTop NOW — typing is a preview, 0-matches snaps
      // back here. Synchronous ref write, fires before the bar's
      // mount-effect calls setSearchQuery.
      jumpRef.current?.setAnchor();
      setSearchOpen(true);
      event.stopImmediatePropagation();
      return;
    }
    // Held-key batching: tokenizer coalesces to 'nnn'. Same uniform-batch
    // pattern as modalPagerAction in ScrollKeybindingHandler.tsx. Each
    // repeat is a step (n isn't idempotent like g).
    const c = input[0];
    if ((c === 'n' || c === 'N') && input === c.repeat(input.length) && searchCount > 0) {
      const fn = c === 'n' ? jumpRef.current?.nextMatch : jumpRef.current?.prevMatch;
      if (fn) for (let i = 0; i < input.length; i++) fn();
      event.stopImmediatePropagation();
    }
  },
  // Search needs virtual scroll (jumpRef drives VirtualMessageList). [
  // kills it, so !dumpMode — after [ there's nothing to jump in.
  {
    isActive: screen === 'transcript' && virtualScrollActive && !searchOpen && !dumpMode
  });
  const {
    setQuery: setHighlight,
    scanElement,
    setPositions
  } = useSearchHighlight();

  // Resize → abort search. Positions are (msg, query, WIDTH)-keyed —
  // cached positions are stale after a width change (new layout, new
  // wrapping). Clearing searchQuery triggers VML's setSearchQuery('')
  // which clears positionsCache + setPositions(null). Bar closes.
  // User hits / again → fresh everything.
  const transcriptCols = useTerminalSize().columns;
  const prevColsRef = React.useRef(transcriptCols);
  React.useEffect(() => {
    if (prevColsRef.current !== transcriptCols) {
      prevColsRef.current = transcriptCols;
      if (searchQuery || searchOpen) {
        setSearchOpen(false);
        setSearchQuery('');
        setSearchCount(0);
        setSearchCurrent(0);
        jumpRef.current?.disarmSearch();
        setHighlight('');
      }
    }
  }, [transcriptCols, searchQuery, searchOpen, setHighlight]);

  // Transcript escape hatches. Bare letters in modal context (no prompt
  // competing for input) — same class as g/G/j/k in ScrollKeybindingHandler.
  useInput((input, key, event) => {
    if (key.ctrl || key.meta) return;
    if (input === 'q') {
      // less: q quits the pager. ctrl+o toggles; q is the lineage exit.
      handleExitTranscript();
      event.stopImmediatePropagation();
      return;
    }
    if (input === '[' && !dumpMode) {
      // Force dump-to-scrollback. Also expand + uncap — no point dumping
      // a subset. Terminal/tmux cmd-F can now find anything. Guard here
      // (not in isActive) so v still works post-[ — dump-mode footer at
      // ~4898 wires editorStatus, confirming v is meant to stay live.
      setDumpMode(true);
      setShowAllInTranscript(true);
      event.stopImmediatePropagation();
    } else if (input === 'v') {
      // less-style: v opens the file in $VISUAL/$EDITOR. Render the full
      // transcript (same path /export uses), write to tmp, hand off.
      // openFileInExternalEditor handles alt-screen suspend/resume for
      // terminal editors; GUI editors spawn detached.
      event.stopImmediatePropagation();
      // Drop double-taps: the render is async and a second press before it
      // completes would run a second parallel render (double memory, two
      // tempfiles, two editor spawns). editorGenRef only guards
      // transcript-exit staleness, not same-session concurrency.
      if (editorRenderingRef.current) return;
      editorRenderingRef.current = true;
      // Capture generation + make a staleness-aware setter. Each write
      // checks gen (transcript exit bumps it → late writes from the
      // async render go silent).
      const gen = editorGenRef.current;
      const setStatus = (s: string): void => {
        if (gen !== editorGenRef.current) return;
        clearTimeout(editorTimerRef.current);
        setEditorStatus(s);
      };
      setStatus(`rendering ${deferredMessages.length} messages…`);
      void (async () => {
        try {
          // Width = terminal minus vim's line-number gutter (4 digits +
          // space + slack). Floor at 80. PassThrough has no .columns so
          // without this Ink defaults to 80. Trailing-space strip: right-
          // aligned timestamps still leave a flexbox spacer run at EOL.
          // eslint-disable-next-line custom-rules/prefer-use-terminal-size -- one-shot at keypress time, not a reactive render dep
          const w = Math.max(80, (process.stdout.columns ?? 80) - 6);
          const raw = await renderMessagesToPlainText(deferredMessages, tools, w);
          const text = raw.replace(/[ \t]+$/gm, '');
          const path = join(tmpdir(), `cc-transcript-${Date.now()}.txt`);
          await writeFile(path, text);
          const opened = openFileInExternalEditor(path);
          setStatus(opened ? `opening ${path}` : `wrote ${path} · no $VISUAL/$EDITOR set`);
        } catch (e) {
          setStatus(`render failed: ${e instanceof Error ? e.message : String(e)}`);
        }
        editorRenderingRef.current = false;
        if (gen !== editorGenRef.current) return;
        editorTimerRef.current = setTimeout(s => s(''), 4000, setEditorStatus);
      })();
    }
  },
  // !searchOpen: typing 'v' or '[' in the search bar is search input, not
  // a command. No !dumpMode here — v should work after [ (the [ handler
  // guards itself inline).
  {
    isActive: screen === 'transcript' && virtualScrollActive && !searchOpen
  });

  // Fresh `less` per transcript entry. Prevents stale highlights matching
  // unrelated normal-mode text (overlay is alt-screen-global) and avoids
  // surprise n/N on re-entry. Same exit resets [ dump mode — each ctrl+o
  // entry is a fresh instance.
  const inTranscript = screen === 'transcript' && virtualScrollActive;
  useEffect(() => {
    if (!inTranscript) {
      setSearchQuery('');
      setSearchCount(0);
      setSearchCurrent(0);
      setSearchOpen(false);
      editorGenRef.current++;
      clearTimeout(editorTimerRef.current);
      setDumpMode(false);
      setEditorStatus('');
    }
  }, [inTranscript]);
  useEffect(() => {
    setHighlight(inTranscript ? searchQuery : '');
    // Clear the position-based CURRENT (yellow) overlay too. setHighlight
    // only clears the scan-based inverse. Without this, the yellow box
    // persists at its last screen coords after ctrl-c exits transcript.
    if (!inTranscript) setPositions(null);
  }, [inTranscript, searchQuery, setHighlight, setPositions]);
  const globalKeybindingProps = {
    screen,
    setScreen,
    showAllInTranscript,
    setShowAllInTranscript,
    messageCount: messages.length,
    onEnterTranscript: handleEnterTranscript,
    onExitTranscript: handleExitTranscript,
    virtualScrollActive,
    // Bar-open is a mode (owns keystrokes — j/k type, Esc cancels).
    // Navigating (query set, bar closed) is NOT — Esc exits transcript,
    // same as less q with highlights still visible. useSearchInput
    // doesn't stopPropagation, so without this gate transcript:exit
    // would fire on the same Esc that cancels the bar (child registers
    // first, fires first, bubbles).
    searchBarOpen: searchOpen
  };

  // Use frozen lengths to slice arrays, avoiding memory overhead of cloning
  const transcriptMessages = frozenTranscriptState ? deferredMessages.slice(0, frozenTranscriptState.messagesLength) : deferredMessages;
  const transcriptStreamingToolUses = frozenTranscriptState ? streamingToolUses.slice(0, frozenTranscriptState.streamingToolUsesLength) : streamingToolUses;

  // Handle shift+down for teammate navigation and background task management.
  // Guard onOpenBackgroundTasks when a local-jsx dialog (e.g. /mcp) is open —
  // otherwise Shift+Down stacks BackgroundTasksDialog on top and deadlocks input.
  useBackgroundTaskNavigation({
    onOpenBackgroundTasks: isShowingLocalJSXCommand ? undefined : () => setShowBashesDialog(true)
  });
  // Auto-exit viewing mode when teammate completes or errors
  useTeammateViewAutoExit();
  if (screen === 'transcript') {
    // Virtual scroll replaces the 30-message cap: everything is scrollable
    // and memory is bounded by the viewport. Without it, wrapping transcript
    // in a ScrollBox would mount all messages (~250 MB on long sessions —
    // the exact problem), so the kill switch and non-fullscreen paths must
    // fall through to the legacy render: no alt screen, dump to terminal
    // scrollback, 30-cap + Ctrl+E. Reusing scrollRef is safe — normal-mode
    // and transcript-mode are mutually exclusive (this early return), so
    // only one ScrollBox is ever mounted at a time.
    const transcriptScrollRef = isFullscreenEnvEnabled() && !disableVirtualScroll && !dumpMode ? scrollRef : undefined;
    const transcriptMessagesElement = <Messages messages={transcriptMessages} tools={tools} commands={commands} verbose={true} toolJSX={null} toolUseConfirmQueue={[]} inProgressToolUseIDs={inProgressToolUseIDs} isMessageSelectorVisible={false} conversationId={conversationId} screen={screen} agentDefinitions={agentDefinitions} streamingToolUses={transcriptStreamingToolUses} showAllInTranscript={showAllInTranscript} onOpenRateLimitOptions={handleOpenRateLimitOptions} isLoading={isLoading} hidePastThinking={true} streamingThinking={streamingThinking} scrollRef={transcriptScrollRef} jumpRef={jumpRef} onSearchMatchesChange={onSearchMatchesChange} scanElement={scanElement} setPositions={setPositions} disableRenderCap={dumpMode} />;
    const transcriptToolJSX = toolJSX && <Box flexDirection="column" width="100%">
        {toolJSX.jsx}
      </Box>;
    const transcriptReturn = <KeybindingSetup>
        <AnimatedTerminalTitle isAnimating={titleIsAnimating} title={terminalTitle} disabled={titleDisabled} noPrefix={showStatusInTerminalTab} />
        <GlobalKeybindingHandlers {...globalKeybindingProps} />
        {feature('VOICE_MODE') ? <VoiceKeybindingHandler voiceHandleKeyEvent={voice.handleKeyEvent} stripTrailing={voice.stripTrailing} resetAnchor={voice.resetAnchor} isActive={!toolJSX?.isLocalJSXCommand} /> : null}
        <CommandKeybindingHandlers onSubmit={onSubmit} isActive={!toolJSX?.isLocalJSXCommand} />
        {transcriptScrollRef ?
      // ScrollKeybindingHandler must mount before CancelRequestHandler so
      // ctrl+c-with-selection copies instead of cancelling the active task.
      // Its raw useInput handler only stops propagation when a selection
      // exists — without one, ctrl+c falls through to CancelRequestHandler.
      <ScrollKeybindingHandler scrollRef={scrollRef}
      // Yield wheel/ctrl+u/d to UltraplanChoiceDialog's own scroll
      // handler while the modal is showing.
      isActive={focusedInputDialog !== 'ultraplan-choice'}
      // g/G/j/k/ctrl+u/ctrl+d would eat keystrokes the search bar
      // wants. Off while searching.
      isModal={!searchOpen}
      // Manual scroll exits the search context — clear the yellow
      // current-match marker. Positions are (msg, rowOffset)-keyed;
      // j/k changes scrollTop so rowOffset is stale → wrong row
      // gets yellow. Next n/N re-establishes via step()→jump().
      onScroll={() => jumpRef.current?.disarmSearch()} /> : null}
        <CancelRequestHandler {...cancelRequestProps} />
        {transcriptScrollRef ? <FullscreenLayout scrollRef={scrollRef} scrollable={<>
                {transcriptMessagesElement}
                {transcriptToolJSX}
                <SandboxViolationExpandedView />
              </>} bottom={searchOpen ? <TranscriptSearchBar jumpRef={jumpRef}
      // Seed was tried (c01578c8) — broke /hello muscle
      // memory (cursor lands after 'foo', /hello → foohello).
      // Cancel-restore handles the 'don't lose prior search'
      // concern differently (onCancel re-applies searchQuery).
      initialQuery="" count={searchCount} current={searchCurrent} onClose={q => {
        // Enter — commit. 0-match guard: junk query shouldn't
        // persist (badge hidden, n/N dead anyway).
        setSearchQuery(searchCount > 0 ? q : '');
        setSearchOpen(false);
        // onCancel path: bar unmounts before its useEffect([query])
        // can fire with ''. Without this, searchCount stays stale
        // (n guard at :4956 passes) and VML's matches[] too
        // (nextMatch walks the old array). Phantom nav, no
        // highlight. onExit (Enter, q non-empty) still commits.
        if (!q) {
          setSearchCount(0);
          setSearchCurrent(0);
          jumpRef.current?.setSearchQuery('');
        }
      }} onCancel={() => {
        // Esc/ctrl+c/ctrl+g — undo. Bar's effect last fired
        // with whatever was typed. searchQuery (REPL state)
        // is unchanged since / (onClose = commit, didn't run).
        // Two VML calls: '' restores anchor (0-match else-
        // branch), then searchQuery re-scans from anchor's
        // nearest. Both synchronous — one React batch.
        // setHighlight explicit: REPL's sync-effect dep is
        // searchQuery (unchanged), wouldn't re-fire.
        setSearchOpen(false);
        jumpRef.current?.setSearchQuery('');
        jumpRef.current?.setSearchQuery(searchQuery);
        setHighlight(searchQuery);
      }} setHighlight={setHighlight} /> : <TranscriptModeFooter showAllInTranscript={showAllInTranscript} virtualScroll={true} status={editorStatus || undefined} searchBadge={searchQuery && searchCount > 0 ? {
        current: searchCurrent,
        count: searchCount
      } : undefined} />} /> : <>
            {transcriptMessagesElement}
            {transcriptToolJSX}
            <SandboxViolationExpandedView />
            <TranscriptModeFooter showAllInTranscript={showAllInTranscript} virtualScroll={false} suppressShowAll={dumpMode} status={editorStatus || undefined} />
          </>}
      </KeybindingSetup>;
    // The virtual-scroll branch (FullscreenLayout above) needs
    // <AlternateScreen>'s <Box height={rows}> constraint — without it,
    // ScrollBox's flexGrow has no ceiling, viewport = content height,
    // scrollTop pins at 0, and Ink's screen buffer sizes to the full
    // spacer (200×5k+ rows on long sessions). Same root type + props as
    // normal mode's wrap below so React reconciles and the alt buffer
    // stays entered across toggle. The 30-cap dump branch stays
    // unwrapped — it wants native terminal scrollback.
    if (transcriptScrollRef) {
      return <AlternateScreen mouseTracking={isMouseTrackingEnabled()}>
          {transcriptReturn}
        </AlternateScreen>;
    }
    return transcriptReturn;
  }

  // Get viewed agent task (inlined from selectors for explicit data flow).
  // viewedAgentTask: teammate OR local_agent — drives the boolean checks
  // below. viewedTeammateTask: teammate-only narrowed, for teammate-specific
  // field access (inProgressToolUseIDs).
  const viewedTask = viewingAgentTaskId ? tasks[viewingAgentTaskId] : undefined;
  const viewedTeammateTask = viewedTask && isInProcessTeammateTask(viewedTask) ? viewedTask : undefined;
  const viewedAgentTask = viewedTeammateTask ?? (viewedTask && isLocalAgentTask(viewedTask) ? viewedTask : undefined);

  // Bypass useDeferredValue when streaming text is showing so Messages renders
  // the final message in the same frame streaming text clears. Also bypass when
  // not loading — deferredMessages only matters during streaming (keeps input
  // responsive); after the turn ends, showing messages immediately prevents a
  // jitter gap where the spinner is gone but the answer hasn't appeared yet.
  // Only reducedMotion users keep the deferred path during loading.
  const usesSyncMessages = showStreamingText || !isLoading;
  // When viewing an agent, never fall through to leader — empty until
  // bootstrap/stream fills. Closes the see-leader-type-agent footgun.
  const displayedMessages = viewedAgentTask ? viewedAgentTask.messages ?? [] : usesSyncMessages ? messages : deferredMessages;
  // Show the placeholder until the real user message appears in
  // displayedMessages. userInputOnProcessing stays set for the whole turn
  // (cleared in resetLoadingState); this length check hides it once
  // displayedMessages grows past the baseline captured at submit time.
  // Covers both gaps: before setMessages is called (processUserInput), and
  // while deferredMessages lags behind messages. Suppressed when viewing an
  // agent — displayedMessages is a different array there, and onAgentSubmit
  // doesn't use the placeholder anyway.
  const placeholderText = userInputOnProcessing && !viewedAgentTask && displayedMessages.length <= userInputBaselineRef.current ? userInputOnProcessing : undefined;
  const toolPermissionOverlay = focusedInputDialog === 'tool-permission' ? <PermissionRequest key={toolUseConfirmQueue[0]?.toolUseID} onDone={() => setToolUseConfirmQueue(([_, ...tail]) => tail)} onReject={handleQueuedCommandOnCancel} toolUseConfirm={toolUseConfirmQueue[0]!} toolUseContext={getToolUseContext(messages, messages, abortController ?? createAbortController(), mainLoopModel)} verbose={verbose} workerBadge={toolUseConfirmQueue[0]?.workerBadge} setStickyFooter={isFullscreenEnvEnabled() ? setPermissionStickyFooter : undefined} /> : null;

  // Narrow terminals: companion collapses to a one-liner that REPL stacks
  // on its own row (above input in fullscreen, below in scrollback) instead
  // of row-beside. Wide terminals keep the row layout with sprite on the right.
  const companionNarrow = transcriptCols < MIN_COLS_FOR_FULL_SPRITE;
  // Hide the sprite when PromptInput early-returns BackgroundTasksDialog.
  // The sprite sits as a row sibling of PromptInput, so the dialog's Pane
  // divider draws at useTerminalSize() width but only gets terminalWidth -
  // spriteWidth — divider stops short and dialog text wraps early. Don't
  // check footerSelection: pill FOCUS (arrow-down to tasks pill) must keep
  // the sprite visible so arrow-right can navigate to it.
  const companionVisible = !toolJSX?.shouldHidePromptInput && !focusedInputDialog && !showBashesDialog;

  // In fullscreen, ALL local-jsx slash commands float in the modal slot —
  // FullscreenLayout wraps them in an absolute-positioned bottom-anchored
  // pane (▔ divider, ModalContext). Pane/Dialog inside detect the context
  // and skip their own top-level frame. Non-fullscreen keeps the inline
  // render paths below. Commands that used to route through bottom
  // (immediate: /model, /mcp, /btw, ...) and scrollable (non-immediate:
  // /config, /theme, /diff, ...) both go here now.
  const toolJsxCentered = isFullscreenEnvEnabled() && toolJSX?.isLocalJSXCommand === true;
  const centeredModal: React.ReactNode = toolJsxCentered ? toolJSX!.jsx : null;

  // <AlternateScreen> at the root: everything below is inside its
  // <Box height={rows}>. Handlers/contexts are zero-height so ScrollBox's
  // flexGrow in FullscreenLayout resolves against this Box. The transcript
  // early return above wraps its virtual-scroll branch the same way; only
  // the 30-cap dump branch stays unwrapped for native terminal scrollback.
  const mainReturn = <KeybindingSetup>
      <AnimatedTerminalTitle isAnimating={titleIsAnimating} title={terminalTitle} disabled={titleDisabled} noPrefix={showStatusInTerminalTab} />
      <GlobalKeybindingHandlers {...globalKeybindingProps} />
      {feature('VOICE_MODE') ? <VoiceKeybindingHandler voiceHandleKeyEvent={voice.handleKeyEvent} stripTrailing={voice.stripTrailing} resetAnchor={voice.resetAnchor} isActive={!toolJSX?.isLocalJSXCommand} /> : null}
      <CommandKeybindingHandlers onSubmit={onSubmit} isActive={!toolJSX?.isLocalJSXCommand} />
      {/* ScrollKeybindingHandler must mount before CancelRequestHandler so
          ctrl+c-with-selection copies instead of cancelling the active task.
          Its raw useInput handler only stops propagation when a selection
          exists — without one, ctrl+c falls through to CancelRequestHandler.
          PgUp/PgDn/wheel always scroll the transcript behind the modal —
          the modal's inner ScrollBox is not keyboard-driven. onScroll
          stays suppressed while a modal is showing so scroll doesn't
          stamp divider/pill state. */}
      <ScrollKeybindingHandler scrollRef={scrollRef} isActive={isFullscreenEnvEnabled() && (centeredModal != null || !focusedInputDialog || focusedInputDialog === 'tool-permission')} onScroll={centeredModal || toolPermissionOverlay || viewedAgentTask ? undefined : composedOnScroll} />
      {feature('MESSAGE_ACTIONS') && isFullscreenEnvEnabled() && !disableMessageActions ? <MessageActionsKeybindings handlers={messageActionHandlers} isActive={cursor !== null} /> : null}
      <CancelRequestHandler {...cancelRequestProps} />
      <MCPConnectionManager key={remountKey} dynamicMcpConfig={dynamicMcpConfig} isStrictMcpConfig={strictMcpConfig}>
        <FullscreenLayout scrollRef={scrollRef} overlay={toolPermissionOverlay} bottomFloat={feature('BUDDY') && companionVisible && !companionNarrow ? <CompanionFloatingBubble /> : undefined} modal={centeredModal} modalScrollRef={modalScrollRef} dividerYRef={dividerYRef} hidePill={!!viewedAgentTask} hideSticky={!!viewedTeammateTask} newMessageCount={unseenDivider?.count ?? 0} onPillClick={() => {
        setCursor(null);
        jumpToNew(scrollRef.current);
      }} scrollable={<>
              <TeammateViewHeader />
              <Messages messages={displayedMessages} tools={tools} commands={commands} verbose={verbose} toolJSX={toolJSX} toolUseConfirmQueue={toolUseConfirmQueue} inProgressToolUseIDs={viewedTeammateTask ? viewedTeammateTask.inProgressToolUseIDs ?? new Set() : inProgressToolUseIDs} isMessageSelectorVisible={isMessageSelectorVisible} conversationId={conversationId} screen={screen} streamingToolUses={streamingToolUses} showAllInTranscript={showAllInTranscript} agentDefinitions={agentDefinitions} onOpenRateLimitOptions={handleOpenRateLimitOptions} isLoading={isLoading} streamingText={isLoading && !viewedAgentTask ? visibleStreamingText : null} isBriefOnly={viewedAgentTask ? false : isBriefOnly} unseenDivider={viewedAgentTask ? undefined : unseenDivider} scrollRef={isFullscreenEnvEnabled() ? scrollRef : undefined} trackStickyPrompt={isFullscreenEnvEnabled() ? true : undefined} cursor={cursor} setCursor={setCursor} cursorNavRef={cursorNavRef} />
              <AwsAuthStatusBox />
              {/* Hide the processing placeholder while a modal is showing —
                  it would sit at the last visible transcript row right above
                  the ▔ divider, showing "❯ /config" as redundant clutter
                  (the modal IS the /config UI). Outside modals it stays so
                  the user sees their input echoed while Claude processes. */}
              {!disabled && placeholderText && !centeredModal && <UserTextMessage param={{
          text: placeholderText,
          type: 'text'
        }} addMargin={true} verbose={verbose} />}
              {toolJSX && !(toolJSX.isLocalJSXCommand && toolJSX.isImmediate) && !toolJsxCentered && <Box flexDirection="column" width="100%">
                    {toolJSX.jsx}
                  </Box>}
              {feature('WEB_BROWSER_TOOL') ? WebBrowserPanelModule && <WebBrowserPanelModule.WebBrowserPanel /> : null}
              <Box flexGrow={1} />
              {showSpinner && <SpinnerWithVerb mode={streamMode} spinnerTip={spinnerTip} responseLengthRef={responseLengthRef} apiMetricsRef={apiMetricsRef} overrideMessage={spinnerMessage} spinnerSuffix={stopHookSpinnerSuffix} verbose={verbose} loadingStartTimeRef={loadingStartTimeRef} totalPausedMsRef={totalPausedMsRef} pauseStartTimeRef={pauseStartTimeRef} overrideColor={spinnerColor} overrideShimmerColor={spinnerShimmerColor} hasActiveTools={inProgressToolUseIDs.size > 0} leaderIsIdle={!isLoading} />}
              {!showSpinner && !isLoading && !userInputOnProcessing && !hasRunningTeammates && isBriefOnly && !viewedAgentTask && <BriefIdleStatus />}
              {isFullscreenEnvEnabled() && <PromptInputQueuedCommands />}
            </>} bottom={<Box flexDirection={feature('BUDDY') && companionNarrow ? 'column' : 'row'} width="100%" alignItems={feature('BUDDY') && companionNarrow ? undefined : 'flex-end'}>
              {feature('BUDDY') && companionNarrow && isFullscreenEnvEnabled() && companionVisible ? <CompanionSprite /> : null}
              <Box flexDirection="column" flexGrow={1}>
                {permissionStickyFooter}
                {/* Immediate local-jsx commands (/btw, /sandbox, /assistant,
                  /issue) render here, NOT inside scrollable. They stay mounted
                  while the main conversation streams behind them, so ScrollBox
                  relayouts on each new message would drag them around. bottom
                  is flexShrink={0} outside the ScrollBox — it never moves.
                  Non-immediate local-jsx (/diff, /status, /theme, ~40 others)
                  stays in scrollable: the main loop is paused so no jiggle,
                  and their tall content (DiffDetailView renders up to 400
                  lines with no internal scroll) needs the outer ScrollBox. */}
                {toolJSX?.isLocalJSXCommand && toolJSX.isImmediate && !toolJsxCentered && <Box flexDirection="column" width="100%">
                      {toolJSX.jsx}
                    </Box>}
                {!showSpinner && !toolJSX?.isLocalJSXCommand && showExpandedTodos && tasksV2 && tasksV2.length > 0 && <Box width="100%" flexDirection="column">
                      <TaskListV2 tasks={tasksV2} isStandalone={true} />
                    </Box>}
                {focusedInputDialog === 'sandbox-permission' && <SandboxPermissionRequest key={sandboxPermissionRequestQueue[0]!.hostPattern.host} hostPattern={sandboxPermissionRequestQueue[0]!.hostPattern} onUserResponse={(response: {
            allow: boolean;
            persistToSettings: boolean;
          }) => {
            const {
              allow,
              persistToSettings
            } = response;
            const currentRequest = sandboxPermissionRequestQueue[0];
            if (!currentRequest) return;
            const approvedHost = currentRequest.hostPattern.host;
            if (persistToSettings) {
              const update = {
                type: 'addRules' as const,
                rules: [{
                  toolName: WEB_FETCH_TOOL_NAME,
                  ruleContent: `domain:${approvedHost}`
                }],
                behavior: (allow ? 'allow' : 'deny') as 'allow' | 'deny',
                destination: 'localSettings' as const
              };
              setAppState(prev => ({
                ...prev,
                toolPermissionContext: applyPermissionUpdate(prev.toolPermissionContext, update)
              }));
              persistPermissionUpdate(update);

              // Immediately update sandbox in-memory config to prevent race conditions
              // where pending requests slip through before settings change is detected
              SandboxManager.refreshConfig();
            }

            // Resolve ALL pending requests for the same host (not just the first one)
            // This handles the case where multiple parallel requests came in for the same domain
            setSandboxPermissionRequestQueue(queue => {
              queue.filter(item => item.hostPattern.host === approvedHost).forEach(item => item.resolvePromise(allow));
              return queue.filter(item => item.hostPattern.host !== approvedHost);
            });

            // Clean up bridge subscriptions and cancel remote prompts
            // for this host since the local user already responded.
            const cleanups = sandboxBridgeCleanupRef.current.get(approvedHost);
            if (cleanups) {
              for (const fn of cleanups) {
                fn();
              }
              sandboxBridgeCleanupRef.current.delete(approvedHost);
            }
          }} />}
                {focusedInputDialog === 'prompt' && <PromptDialog key={promptQueue[0]!.request.prompt} title={promptQueue[0]!.title} toolInputSummary={promptQueue[0]!.toolInputSummary} request={promptQueue[0]!.request} onRespond={selectedKey => {
            const item = promptQueue[0];
            if (!item) return;
            item.resolve({
              prompt_response: item.request.prompt,
              selected: selectedKey
            });
            setPromptQueue(([, ...tail]) => tail);
          }} onAbort={() => {
            const item = promptQueue[0];
            if (!item) return;
            item.reject(new Error('Prompt cancelled by user'));
            setPromptQueue(([, ...tail]) => tail);
          }} />}
                {/* Show pending indicator on worker while waiting for leader approval */}
                {pendingWorkerRequest && <WorkerPendingPermission toolName={pendingWorkerRequest.toolName} description={pendingWorkerRequest.description} />}
                {/* Show pending indicator for sandbox permission on worker side */}
                {pendingSandboxRequest && <WorkerPendingPermission toolName="Network Access" description={`Waiting for leader to approve network access to ${pendingSandboxRequest.host}`} />}
                {/* Worker sandbox permission requests from swarm workers */}
                {focusedInputDialog === 'worker-sandbox-permission' && <SandboxPermissionRequest key={workerSandboxPermissions.queue[0]!.requestId} hostPattern={{
            host: workerSandboxPermissions.queue[0]!.host,
            port: undefined
          } as NetworkHostPattern} onUserResponse={(response: {
            allow: boolean;
            persistToSettings: boolean;
          }) => {
            const {
              allow,
              persistToSettings
            } = response;
            const currentRequest = workerSandboxPermissions.queue[0];
            if (!currentRequest) return;
            const approvedHost = currentRequest.host;

            // Send response via mailbox to the worker
            void sendSandboxPermissionResponseViaMailbox(currentRequest.workerName, currentRequest.requestId, approvedHost, allow, teamContext?.teamName);
            if (persistToSettings && allow) {
              const update = {
                type: 'addRules' as const,
                rules: [{
                  toolName: WEB_FETCH_TOOL_NAME,
                  ruleContent: `domain:${approvedHost}`
                }],
                behavior: 'allow' as const,
                destination: 'localSettings' as const
              };
              setAppState(prev => ({
                ...prev,
                toolPermissionContext: applyPermissionUpdate(prev.toolPermissionContext, update)
              }));
              persistPermissionUpdate(update);
              SandboxManager.refreshConfig();
            }

            // Remove from queue
            setAppState(prev => ({
              ...prev,
              workerSandboxPermissions: {
                ...prev.workerSandboxPermissions,
                queue: prev.workerSandboxPermissions.queue.slice(1)
              }
            }));
          }} />}
                {focusedInputDialog === 'elicitation' && <ElicitationDialog key={elicitation.queue[0]!.serverName + ':' + String(elicitation.queue[0]!.requestId)} event={elicitation.queue[0]!} onResponse={(action, content) => {
            const currentRequest = elicitation.queue[0];
            if (!currentRequest) return;
            // Call respond callback to resolve Promise
            currentRequest.respond({
              action,
              content
            });
            // For URL accept, keep in queue for phase 2
            const isUrlAccept = currentRequest.params.mode === 'url' && action === 'accept';
            if (!isUrlAccept) {
              setAppState(prev => ({
                ...prev,
                elicitation: {
                  queue: prev.elicitation.queue.slice(1)
                }
              }));
            }
          }} onWaitingDismiss={action => {
            const currentRequest = elicitation.queue[0];
            // Remove from queue
            setAppState(prev => ({
              ...prev,
              elicitation: {
                queue: prev.elicitation.queue.slice(1)
              }
            }));
            currentRequest?.onWaitingDismiss?.(action);
          }} />}
                {focusedInputDialog === 'cost' && <CostThresholdDialog onDone={() => {
            setShowCostDialog(false);
            setHaveShownCostDialog(true);
            saveGlobalConfig(current => ({
              ...current,
              hasAcknowledgedCostThreshold: true
            }));
            logEvent('tengu_cost_threshold_acknowledged', {});
          }} />}
                {focusedInputDialog === 'idle-return' && idleReturnPending && <IdleReturnDialog idleMinutes={idleReturnPending.idleMinutes} totalInputTokens={getTotalInputTokens()} onDone={async action => {
            const pending = idleReturnPending;
            setIdleReturnPending(null);
            logEvent('tengu_idle_return_action', {
              action: action as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
              idleMinutes: Math.round(pending.idleMinutes),
              messageCount: messagesRef.current.length,
              totalInputTokens: getTotalInputTokens()
            });
            if (action === 'dismiss') {
              setInputValue(pending.input);
              return;
            }
            if (action === 'never') {
              saveGlobalConfig(current => {
                if (current.idleReturnDismissed) return current;
                return {
                  ...current,
                  idleReturnDismissed: true
                };
              });
            }
            if (action === 'clear') {
              const {
                clearInteractiveConversation
              } = await import('../commands/clear/interactive.js');
              await clearInteractiveConversation({
                clearOptions: {
                  setMessages,
                  readFileState: readFileState.current,
                  discoveredSkillNames: discoveredSkillNamesRef.current,
                  loadedNestedMemoryPaths: loadedNestedMemoryPathsRef.current,
                  getAppState: () => store.getState(),
                  setAppState,
                  setConversationId
                },
                integrationSessionOwner
              });
              haikuTitleAttemptedRef.current = false;
              setHaikuTitle(undefined);
              bashTools.current.clear();
              bashToolsProcessedIdx.current = 0;
            }
            skipIdleCheckRef.current = true;
            void onSubmitRef.current(pending.input, {
              setCursorOffset: () => {},
              clearBuffer: () => {},
              resetHistory: () => {}
            });
          }} />}
                {focusedInputDialog === 'ide-onboarding' && <IdeOnboardingDialog onDone={() => setShowIdeOnboarding(false)} installationStatus={ideInstallationStatus} />}
                {focusedInputDialog === 'effort-callout' && <EffortCallout model={mainLoopModel} onDone={selection => {
            setShowEffortCallout(false);
            if (selection !== 'dismiss') {
              setAppState(prev => ({
                ...prev,
                effortValue: selection
              }));
            }
          }} />}
                {focusedInputDialog === 'remote-callout' && <RemoteCallout onDone={selection => {
            setAppState(prev => {
              if (!prev.showRemoteCallout) return prev;
              return {
                ...prev,
                showRemoteCallout: false,
                ...(selection === 'enable' && {
                  replBridgeEnabled: true,
                  replBridgeExplicit: true,
                  replBridgeOutboundOnly: false
                })
              };
            });
          }} />}

                {exitFlow}

                {focusedInputDialog === 'plugin-hint' && hintRecommendation && <PluginHintMenu pluginName={hintRecommendation.pluginName} pluginDescription={hintRecommendation.pluginDescription} marketplaceName={hintRecommendation.marketplaceName} sourceCommand={hintRecommendation.sourceCommand} onResponse={handleHintResponse} />}

                {focusedInputDialog === 'lsp-recommendation' && lspRecommendation && <LspRecommendationMenu pluginName={lspRecommendation.pluginName} pluginDescription={lspRecommendation.pluginDescription} fileExtension={lspRecommendation.fileExtension} onResponse={handleLspResponse} />}

                {focusedInputDialog === 'desktop-upsell' && <DesktopUpsellStartup onDone={() => setShowDesktopUpsellStartup(false)} />}

                {feature('ULTRAPLAN') ? focusedInputDialog === 'ultraplan-choice' && ultraplanPendingChoice && <UltraplanChoiceDialog plan={ultraplanPendingChoice.plan} sessionId={ultraplanPendingChoice.sessionId} taskId={ultraplanPendingChoice.taskId} setMessages={setMessages} readFileState={readFileState.current} getAppState={() => store.getState()} setConversationId={setConversationId} /> : null}

                {feature('ULTRAPLAN') ? focusedInputDialog === 'ultraplan-launch' && ultraplanLaunchPending && <UltraplanLaunchDialog onChoice={(choice, opts) => {
            const blurb = ultraplanLaunchPending.blurb;
            setAppState(prev => prev.ultraplanLaunchPending ? {
              ...prev,
              ultraplanLaunchPending: undefined
            } : prev);
            if (choice === 'cancel') return;
            // Command's onDone used display:'skip', so add the
            // echo here — gives immediate feedback before the
            // ~5s teleportToRemote resolves.
            setMessages(prev => [...prev, createCommandInputMessage(formatCommandInputTags('ultraplan', blurb))]);
            const appendStdout = (msg: string) => setMessages(prev => [...prev, createCommandInputMessage(`<${LOCAL_COMMAND_STDOUT_TAG}>${escapeXml(msg)}</${LOCAL_COMMAND_STDOUT_TAG}>`)]);
            // Defer the second message if a query is mid-turn
            // so it lands after the assistant reply, not
            // between the user's prompt and the reply.
            const appendWhenIdle = (msg: string) => {
              if (!queryGuard.isActive) {
                appendStdout(msg);
                return;
              }
              const unsub = queryGuard.subscribe(() => {
                if (queryGuard.isActive) return;
                unsub();
                // Skip if the user stopped ultraplan while we
                // were waiting — avoids a stale "Monitoring
                // <url>" message for a session that's gone.
                if (!store.getState().ultraplanSessionUrl) return;
                appendStdout(msg);
              });
            };
            void launchUltraplan({
              blurb,
              getAppState: () => store.getState(),
              setAppState,
              signal: createAbortController().signal,
              disconnectedBridge: opts?.disconnectedBridge,
              onSessionReady: appendWhenIdle
            }).then(appendStdout).catch(logError);
          }} /> : null}

                {mrRender()}

                {!toolJSX?.shouldHidePromptInput && !focusedInputDialog && !isExiting && !disabled && !cursor && <>
                      {autoRunIssueReason && <AutoRunIssueNotification onRun={handleAutoRunIssue} onCancel={handleCancelAutoRunIssue} reason={getAutoRunIssueReasonText(autoRunIssueReason)} />}
                      {postCompactSurvey.state !== 'closed' ? <FeedbackSurvey state={postCompactSurvey.state} lastResponse={postCompactSurvey.lastResponse} handleSelect={postCompactSurvey.handleSelect} inputValue={inputValue} setInputValue={setInputValue} /> : memorySurvey.state !== 'closed' ? <FeedbackSurvey state={memorySurvey.state} lastResponse={memorySurvey.lastResponse} handleSelect={memorySurvey.handleSelect} handleTranscriptSelect={memorySurvey.handleTranscriptSelect} inputValue={inputValue} setInputValue={setInputValue} message={`How well did ${LOOM_PRODUCT_NAME} use its memory? (optional)`} /> : <FeedbackSurvey state={feedbackSurvey.state} lastResponse={feedbackSurvey.lastResponse} handleSelect={feedbackSurvey.handleSelect} handleTranscriptSelect={feedbackSurvey.handleTranscriptSelect} inputValue={inputValue} setInputValue={setInputValue} />}
                      {/* Frustration-triggered transcript sharing prompt */}
                      {frustrationDetection.state !== 'closed' && <FeedbackSurvey state={frustrationDetection.state} lastResponse={null} handleSelect={() => {}} handleTranscriptSelect={frustrationDetection.handleTranscriptSelect} inputValue={inputValue} setInputValue={setInputValue} />}
                      {/* Skill improvement survey - appears when improvements detected (ant-only) */}
                      {showIssueFlagBanner && <IssueFlagBanner />}
                      {}
                      <PromptInput debug={debug} ideSelection={ideSelection} hasSuppressedDialogs={!!hasSuppressedDialogs} isLocalJSXCommandActive={isShowingLocalJSXCommand} getToolUseContext={getToolUseContext} toolPermissionContext={toolPermissionContext} setToolPermissionContext={setToolPermissionContext} apiKeyStatus={apiKeyStatus} commands={commands} agents={agentDefinitions.activeAgents} isLoading={isLoading} onExit={handleExit} verbose={verbose} messages={messages} onAutoUpdaterResult={setAutoUpdaterResult} autoUpdaterResult={autoUpdaterResult} input={inputValue} onInputChange={setInputValue} mode={inputMode} onModeChange={setInputMode} stashedPrompt={stashedPrompt} setStashedPrompt={setStashedPrompt} submitCount={submitCount} onShowMessageSelector={handleShowMessageSelector} onMessageActionsEnter={
            // Works during isLoading — edit cancels first; uuid selection survives appends.
            feature('MESSAGE_ACTIONS') && isFullscreenEnvEnabled() && !disableMessageActions ? enterMessageActions : undefined} mcpClients={mcpClients} pastedContents={pastedContents} setPastedContents={setPastedContents} vimMode={vimMode} setVimMode={setVimMode} showBashesDialog={showBashesDialog} setShowBashesDialog={setShowBashesDialog} onSubmit={onSubmit} onAgentSubmit={onAgentSubmit} isSearchingHistory={isSearchingHistory} setIsSearchingHistory={setIsSearchingHistory} helpOpen={isHelpOpen} setHelpOpen={setIsHelpOpen} insertTextRef={feature('VOICE_MODE') ? insertTextRef : undefined} voiceInterimRange={voice.interimRange} />
                      <SessionBackgroundHint onBackgroundSession={handleBackgroundSession} isLoading={isLoading} />
                    </>}
                {cursor &&
          // inputValue is REPL state; typed text survives the round-trip.
          <MessageActionsBar cursor={cursor} />}
                {focusedInputDialog === 'message-selector' && <MessageSelector messages={messages} preselectedMessage={messageSelectorPreselect} onPreRestore={onCancel} onRestoreCode={async (message: UserMessage) => {
            await fileHistoryRewind((updater: (prev: FileHistoryState) => FileHistoryState) => {
              setAppState(prev => ({
                ...prev,
                fileHistory: updater(prev.fileHistory)
              }));
            }, message.uuid);
          }} onSummarize={async (message: UserMessage, feedback?: string, direction: PartialCompactDirection = 'from') => {
            // Project snipped messages so the compact model
            // doesn't summarize content that was intentionally removed.
            const compactMessages = getMessagesAfterCompactBoundary(messages);
            const messageIndex = compactMessages.indexOf(message);
            if (messageIndex === -1) {
              // Selected a snipped or pre-compact message that the
              // selector still shows (REPL keeps full history for
              // scrollback). Surface why nothing happened instead
              // of silently no-oping.
              setMessages(prev => [...prev, createSystemMessage('That message is no longer in the active context (snipped or pre-compact). Choose a more recent message.', 'warning')]);
              return;
            }
            const newAbortController = createAbortController();
            const context = getToolUseContext(compactMessages, [], newAbortController, mainLoopModel);
            const appState = context.getAppState();
            const defaultSysPrompt = await getSystemPrompt(context.options.tools, context.options.mainLoopModel, Array.from(appState.toolPermissionContext.additionalWorkingDirectories.keys()), context.options.mcpClients);
            const systemPrompt = buildEffectiveSystemPrompt({
              mainThreadAgentDefinition: undefined,
              toolUseContext: context,
              customSystemPrompt: context.options.customSystemPrompt,
              defaultSystemPrompt: defaultSysPrompt,
              appendSystemPrompt: context.options.appendSystemPrompt,
              identitySystemPrompt: context.options.identitySystemPrompt,
            });
            const [userContext, systemContext] = await Promise.all([getUserContext(), getSystemContext()]);
            const result = await partialCompactConversation(compactMessages, messageIndex, context, {
              systemPrompt,
              userContext,
              systemContext,
              toolUseContext: context,
              forkContextMessages: compactMessages
            }, feedback, direction);
            const kept = result.messagesToKeep ?? [];
            const ordered = direction === 'up_to' ? [...result.summaryMessages, ...kept] : [...kept, ...result.summaryMessages];
            const postCompact = [result.boundaryMarker, ...ordered, ...result.attachments, ...result.hookResults];
            // Fullscreen 'from' keeps scrollback; 'up_to' must not
            // (old[0] unchanged + grown array means incremental
            // useLogMessages path, so boundary never persisted).
            // Find by uuid since old is raw REPL history and snipped
            // entries can shift the projected messageIndex.
            if (isFullscreenEnvEnabled() && direction === 'from') {
              setMessages(old => {
                const rawIdx = old.findIndex(m => m.uuid === message.uuid);
                return [...old.slice(0, rawIdx === -1 ? 0 : rawIdx), ...postCompact];
              });
            } else {
              setMessages(postCompact);
            }
            // Partial compact bypasses handleMessageFromStream — clear
            // the context-blocked flag so proactive ticks resume.
            if (feature('PROACTIVE') || feature('KAIROS')) {
              proactiveModule?.setContextBlocked(false);
            }
            setConversationId(randomUUID());
            runPostCompactCleanup(context.options.querySource);
            if (direction === 'from') {
              const r = textForResubmit(message);
              if (r) {
                setInputValue(r.text);
                setInputMode(r.mode);
              }
            }

            // Show notification with ctrl+o hint
            const historyShortcut = getShortcutDisplay('app:toggleTranscript', 'Global', 'ctrl+o');
            addNotification({
              key: 'summarize-ctrl-o-hint',
              text: `Conversation summarized (${historyShortcut} for history)`,
              priority: 'medium',
              timeoutMs: 8000
            });
          }} onRestoreMessage={handleRestoreMessage} onClose={() => {
            setIsMessageSelectorVisible(false);
            setMessageSelectorPreselect(undefined);
          }} />}
              </Box>
              {feature('BUDDY') && !(companionNarrow && isFullscreenEnvEnabled()) && companionVisible ? <CompanionSprite /> : null}
            </Box>} />
      </MCPConnectionManager>
    </KeybindingSetup>;
  const stabilizedReturn = <ReplRuntimeBoundary>{mainReturn}</ReplRuntimeBoundary>;
  if (isFullscreenEnvEnabled()) {
    return <AlternateScreen mouseTracking={isMouseTrackingEnabled()}>
        {stabilizedReturn}
      </AlternateScreen>;
  }
  return stabilizedReturn;
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6W10sInNvdXJjZXMiOlsiUkVQTC50c3giXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IHsgYyBhcyBfYyB9IGZyb20gXCJyZWFjdC9jb21waWxlci1ydW50aW1lXCI7XG4vLyBiaW9tZS1pZ25vcmUtYWxsIGFzc2lzdC9zb3VyY2Uvb3JnYW5pemVJbXBvcnRzOiBBTlQtT05MWSBpbXBvcnQgbWFya2VycyBtdXN0IG5vdCBiZSByZW9yZGVyZWRcbmltcG9ydCB7IGZlYXR1cmUgfSBmcm9tICdidW46YnVuZGxlJztcbmltcG9ydCB7IHNwYXduU3luYyB9IGZyb20gJ2NoaWxkX3Byb2Nlc3MnO1xuaW1wb3J0IHsgc25hcHNob3RPdXRwdXRUb2tlbnNGb3JUdXJuLCBnZXRDdXJyZW50VHVyblRva2VuQnVkZ2V0LCBnZXRUdXJuT3V0cHV0VG9rZW5zLCBnZXRCdWRnZXRDb250aW51YXRpb25Db3VudCwgZ2V0VG90YWxJbnB1dFRva2VucyB9IGZyb20gJy4uL2Jvb3RzdHJhcC9zdGF0ZS5qcyc7XG5pbXBvcnQgeyBwYXJzZVRva2VuQnVkZ2V0IH0gZnJvbSAnLi4vdXRpbHMvdG9rZW5CdWRnZXQuanMnO1xuaW1wb3J0IHsgY291bnQgfSBmcm9tICcuLi91dGlscy9hcnJheS5qcyc7XG5pbXBvcnQgeyBkaXJuYW1lLCBqb2luIH0gZnJvbSAncGF0aCc7XG5pbXBvcnQgeyB0bXBkaXIgfSBmcm9tICdvcyc7XG5pbXBvcnQgZmlndXJlcyBmcm9tICdmaWd1cmVzJztcbi8vIGVzbGludC1kaXNhYmxlLW5leHQtbGluZSBjdXN0b20tcnVsZXMvcHJlZmVyLXVzZS1rZXliaW5kaW5ncyAtLSAvIG4gTiBFc2MgWyB2IGFyZSBiYXJlIGxldHRlcnMgaW4gdHJhbnNjcmlwdCBtb2RhbCBjb250ZXh0LCBzYW1lIGNsYXNzIGFzIGcvRy9qL2sgaW4gU2Nyb2xsS2V5YmluZGluZ0hhbmRsZXJcbmltcG9ydCB7IHVzZUlucHV0IH0gZnJvbSAnLi4vaW5rLmpzJztcbmltcG9ydCB7IHVzZVNlYXJjaElucHV0IH0gZnJvbSAnLi4vaG9va3MvdXNlU2VhcmNoSW5wdXQuanMnO1xuaW1wb3J0IHsgdXNlVGVybWluYWxTaXplIH0gZnJvbSAnLi4vaG9va3MvdXNlVGVybWluYWxTaXplLmpzJztcbmltcG9ydCB7IHVzZVNlYXJjaEhpZ2hsaWdodCB9IGZyb20gJy4uL2luay9ob29rcy91c2Utc2VhcmNoLWhpZ2hsaWdodC5qcyc7XG5pbXBvcnQgdHlwZSB7IEp1bXBIYW5kbGUgfSBmcm9tICcuLi9jb21wb25lbnRzL1ZpcnR1YWxNZXNzYWdlTGlzdC5qcyc7XG5pbXBvcnQgeyByZW5kZXJNZXNzYWdlc1RvUGxhaW5UZXh0IH0gZnJvbSAnLi4vdXRpbHMvZXhwb3J0UmVuZGVyZXIuanMnO1xuaW1wb3J0IHsgb3BlbkZpbGVJbkV4dGVybmFsRWRpdG9yIH0gZnJvbSAnLi4vdXRpbHMvZWRpdG9yLmpzJztcbmltcG9ydCB7IHdyaXRlRmlsZSB9IGZyb20gJ2ZzL3Byb21pc2VzJztcbmltcG9ydCB7IEJveCwgVGV4dCwgdXNlU3RkaW4sIHVzZVRoZW1lLCB1c2VUZXJtaW5hbEZvY3VzLCB1c2VUZXJtaW5hbFRpdGxlLCB1c2VUYWJTdGF0dXMgfSBmcm9tICcuLi9pbmsuanMnO1xuaW1wb3J0IHR5cGUgeyBUYWJTdGF0dXNLaW5kIH0gZnJvbSAnLi4vaW5rL2hvb2tzL3VzZS10YWItc3RhdHVzLmpzJztcbmltcG9ydCB7IExPT01fUFJPRFVDVF9OQU1FIH0gZnJvbSAnLi4vY29uc3RhbnRzL3Byb2R1Y3QuanMnO1xuaW1wb3J0IHsgQ29zdFRocmVzaG9sZERpYWxvZyB9IGZyb20gJy4uL2NvbXBvbmVudHMvQ29zdFRocmVzaG9sZERpYWxvZy5qcyc7XG5pbXBvcnQgeyBJZGxlUmV0dXJuRGlhbG9nIH0gZnJvbSAnLi4vY29tcG9uZW50cy9JZGxlUmV0dXJuRGlhbG9nLmpzJztcbmltcG9ydCAqIGFzIFJlYWN0IGZyb20gJ3JlYWN0JztcbmltcG9ydCB7IHVzZUVmZmVjdCwgdXNlTWVtbywgdXNlUmVmLCB1c2VTdGF0ZSwgdXNlQ2FsbGJhY2ssIHVzZURlZmVycmVkVmFsdWUsIHVzZUxheW91dEVmZmVjdCwgdHlwZSBSZWZPYmplY3QgfSBmcm9tICdyZWFjdCc7XG5pbXBvcnQgeyB1c2VOb3RpZmljYXRpb25zIH0gZnJvbSAnLi4vY29udGV4dC9ub3RpZmljYXRpb25zLmpzJztcbmltcG9ydCB7IHNlbmROb3RpZmljYXRpb24gfSBmcm9tICcuLi9zZXJ2aWNlcy9ub3RpZmllci5qcyc7XG5pbXBvcnQgeyBzdGFydFByZXZlbnRTbGVlcCwgc3RvcFByZXZlbnRTbGVlcCB9IGZyb20gJy4uL3NlcnZpY2VzL3ByZXZlbnRTbGVlcC5qcyc7XG5pbXBvcnQgeyB1c2VUZXJtaW5hbE5vdGlmaWNhdGlvbiB9IGZyb20gJy4uL2luay91c2VUZXJtaW5hbE5vdGlmaWNhdGlvbi5qcyc7XG5pbXBvcnQgeyBoYXNDdXJzb3JVcFZpZXdwb3J0WWFua0J1ZyB9IGZyb20gJy4uL2luay90ZXJtaW5hbC5qcyc7XG5pbXBvcnQgeyBjcmVhdGVGaWxlU3RhdGVDYWNoZVdpdGhTaXplTGltaXQsIG1lcmdlRmlsZVN0YXRlQ2FjaGVzLCBSRUFEX0ZJTEVfU1RBVEVfQ0FDSEVfU0laRSB9IGZyb20gJy4uL3V0aWxzL2ZpbGVTdGF0ZUNhY2hlLmpzJztcbmltcG9ydCB7IHVwZGF0ZUxhc3RJbnRlcmFjdGlvblRpbWUsIGdldExhc3RJbnRlcmFjdGlvblRpbWUsIGdldE9yaWdpbmFsQ3dkLCBnZXRQcm9qZWN0Um9vdCwgZ2V0U2Vzc2lvbklkLCBzd2l0Y2hTZXNzaW9uLCBzZXRDb3N0U3RhdGVGb3JSZXN0b3JlLCBnZXRUdXJuSG9va0R1cmF0aW9uTXMsIGdldFR1cm5Ib29rQ291bnQsIHJlc2V0VHVybkhvb2tEdXJhdGlvbiwgZ2V0VHVyblRvb2xEdXJhdGlvbk1zLCBnZXRUdXJuVG9vbENvdW50LCByZXNldFR1cm5Ub29sRHVyYXRpb24sIGdldFR1cm5DbGFzc2lmaWVyRHVyYXRpb25NcywgZ2V0VHVybkNsYXNzaWZpZXJDb3VudCwgcmVzZXRUdXJuQ2xhc3NpZmllckR1cmF0aW9uIH0gZnJvbSAnLi4vYm9vdHN0cmFwL3N0YXRlLmpzJztcbmltcG9ydCB7IGFzU2Vzc2lvbklkLCBhc0FnZW50SWQgfSBmcm9tICcuLi90eXBlcy9pZHMuanMnO1xuaW1wb3J0IHsgbG9nRm9yRGVidWdnaW5nIH0gZnJvbSAnLi4vdXRpbHMvZGVidWcuanMnO1xuaW1wb3J0IHsgUXVlcnlHdWFyZCB9IGZyb20gJy4uL3V0aWxzL1F1ZXJ5R3VhcmQuanMnO1xuaW1wb3J0IHsgaXNFbnZUcnV0aHkgfSBmcm9tICcuLi91dGlscy9lbnZVdGlscy5qcyc7XG5pbXBvcnQgeyBmb3JtYXRUb2tlbnMsIHRydW5jYXRlVG9XaWR0aCB9IGZyb20gJy4uL3V0aWxzL2Zvcm1hdC5qcyc7XG5pbXBvcnQgeyBjb25zdW1lRWFybHlJbnB1dCB9IGZyb20gJy4uL3V0aWxzL2Vhcmx5SW5wdXQuanMnO1xuaW1wb3J0IHsgc2V0TWVtYmVyQWN0aXZlIH0gZnJvbSAnLi4vdXRpbHMvc3dhcm0vdGVhbUhlbHBlcnMuanMnO1xuaW1wb3J0IHsgaXNTd2FybVdvcmtlciwgZ2VuZXJhdGVTYW5kYm94UmVxdWVzdElkLCBzZW5kU2FuZGJveFBlcm1pc3Npb25SZXF1ZXN0VmlhTWFpbGJveCwgc2VuZFNhbmRib3hQZXJtaXNzaW9uUmVzcG9uc2VWaWFNYWlsYm94IH0gZnJvbSAnLi4vdXRpbHMvc3dhcm0vcGVybWlzc2lvblN5bmMuanMnO1xuaW1wb3J0IHsgcmVnaXN0ZXJTYW5kYm94UGVybWlzc2lvbkNhbGxiYWNrIH0gZnJvbSAnLi4vaG9va3MvdXNlU3dhcm1QZXJtaXNzaW9uUG9sbGVyLmpzJztcbmltcG9ydCB7IGdldFRlYW1OYW1lLCBnZXRBZ2VudE5hbWUgfSBmcm9tICcuLi91dGlscy90ZWFtbWF0ZS5qcyc7XG5pbXBvcnQgeyBXb3JrZXJQZW5kaW5nUGVybWlzc2lvbiB9IGZyb20gJy4uL2NvbXBvbmVudHMvcGVybWlzc2lvbnMvV29ya2VyUGVuZGluZ1Blcm1pc3Npb24uanMnO1xuaW1wb3J0IHsgaW5qZWN0VXNlck1lc3NhZ2VUb1RlYW1tYXRlLCBnZXRBbGxJblByb2Nlc3NUZWFtbWF0ZVRhc2tzIH0gZnJvbSAnLi4vdGFza3MvSW5Qcm9jZXNzVGVhbW1hdGVUYXNrL0luUHJvY2Vzc1RlYW1tYXRlVGFzay5qcyc7XG5pbXBvcnQgeyBpc0xvY2FsQWdlbnRUYXNrLCBxdWV1ZVBlbmRpbmdNZXNzYWdlLCBhcHBlbmRNZXNzYWdlVG9Mb2NhbEFnZW50LCB0eXBlIExvY2FsQWdlbnRUYXNrU3RhdGUgfSBmcm9tICcuLi90YXNrcy9Mb2NhbEFnZW50VGFzay9Mb2NhbEFnZW50VGFzay5qcyc7XG5pbXBvcnQgeyByZWdpc3RlckxlYWRlclRvb2xVc2VDb25maXJtUXVldWUsIHVucmVnaXN0ZXJMZWFkZXJUb29sVXNlQ29uZmlybVF1ZXVlLCByZWdpc3RlckxlYWRlclNldFRvb2xQZXJtaXNzaW9uQ29udGV4dCwgdW5yZWdpc3RlckxlYWRlclNldFRvb2xQZXJtaXNzaW9uQ29udGV4dCB9IGZyb20gJy4uL3V0aWxzL3N3YXJtL2xlYWRlclBlcm1pc3Npb25CcmlkZ2UuanMnO1xuaW1wb3J0IHsgZW5kSW50ZXJhY3Rpb25TcGFuIH0gZnJvbSAnLi4vdXRpbHMvdGVsZW1ldHJ5L3Nlc3Npb25UcmFjaW5nLmpzJztcbmltcG9ydCB7IHVzZUxvZ01lc3NhZ2VzIH0gZnJvbSAnLi4vaG9va3MvdXNlTG9nTWVzc2FnZXMuanMnO1xuaW1wb3J0IHsgdXNlUmVwbEJyaWRnZSB9IGZyb20gJy4uL2hvb2tzL3VzZVJlcGxCcmlkZ2UuanMnO1xuaW1wb3J0IHsgdHlwZSBDb21tYW5kLCB0eXBlIENvbW1hbmRSZXN1bHREaXNwbGF5LCB0eXBlIFJlc3VtZUVudHJ5cG9pbnQsIGdldENvbW1hbmROYW1lLCBpc0NvbW1hbmRFbmFibGVkIH0gZnJvbSAnLi4vY29tbWFuZHMuanMnO1xuaW1wb3J0IHR5cGUgeyBQcm9tcHRJbnB1dE1vZGUsIFF1ZXVlZENvbW1hbmQsIFZpbU1vZGUgfSBmcm9tICcuLi90eXBlcy90ZXh0SW5wdXRUeXBlcy5qcyc7XG5pbXBvcnQgeyBNZXNzYWdlU2VsZWN0b3IsIHNlbGVjdGFibGVVc2VyTWVzc2FnZXNGaWx0ZXIsIG1lc3NhZ2VzQWZ0ZXJBcmVPbmx5U3ludGhldGljIH0gZnJvbSAnLi4vY29tcG9uZW50cy9NZXNzYWdlU2VsZWN0b3IuanMnO1xuaW1wb3J0IHsgdXNlSWRlTG9nZ2luZyB9IGZyb20gJy4uL2hvb2tzL3VzZUlkZUxvZ2dpbmcuanMnO1xuaW1wb3J0IHsgUGVybWlzc2lvblJlcXVlc3QsIHR5cGUgVG9vbFVzZUNvbmZpcm0gfSBmcm9tICcuLi9jb21wb25lbnRzL3Blcm1pc3Npb25zL1Blcm1pc3Npb25SZXF1ZXN0LmpzJztcbmltcG9ydCB7IEVsaWNpdGF0aW9uRGlhbG9nIH0gZnJvbSAnLi4vY29tcG9uZW50cy9tY3AvRWxpY2l0YXRpb25EaWFsb2cuanMnO1xuaW1wb3J0IHsgUHJvbXB0RGlhbG9nIH0gZnJvbSAnLi4vY29tcG9uZW50cy9ob29rcy9Qcm9tcHREaWFsb2cuanMnO1xuaW1wb3J0IHR5cGUgeyBQcm9tcHRSZXF1ZXN0LCBQcm9tcHRSZXNwb25zZSB9IGZyb20gJy4uL3R5cGVzL2hvb2tzLmpzJztcbmltcG9ydCBQcm9tcHRJbnB1dCBmcm9tICcuLi9jb21wb25lbnRzL1Byb21wdElucHV0L1Byb21wdElucHV0LmpzJztcbmltcG9ydCB7IFByb21wdElucHV0UXVldWVkQ29tbWFuZHMgfSBmcm9tICcuLi9jb21wb25lbnRzL1Byb21wdElucHV0L1Byb21wdElucHV0UXVldWVkQ29tbWFuZHMuanMnO1xuaW1wb3J0IHsgdXNlUmVtb3RlU2Vzc2lvbiB9IGZyb20gJy4uL2hvb2tzL3VzZVJlbW90ZVNlc3Npb24uanMnO1xuaW1wb3J0IHsgdXNlRGlyZWN0Q29ubmVjdCB9IGZyb20gJy4uL2hvb2tzL3VzZURpcmVjdENvbm5lY3QuanMnO1xuaW1wb3J0IHR5cGUgeyBEaXJlY3RDb25uZWN0Q29uZmlnIH0gZnJvbSAnLi4vc2VydmVyL2RpcmVjdENvbm5lY3RNYW5hZ2VyLmpzJztcbmltcG9ydCB7IHVzZVNTSFNlc3Npb24gfSBmcm9tICcuLi9ob29rcy91c2VTU0hTZXNzaW9uLmpzJztcbmltcG9ydCB7IHVzZUFzc2lzdGFudEhpc3RvcnkgfSBmcm9tICcuLi9ob29rcy91c2VBc3Npc3RhbnRIaXN0b3J5LmpzJztcbmltcG9ydCB0eXBlIHsgU1NIU2Vzc2lvbiB9IGZyb20gJy4uL3NzaC9jcmVhdGVTU0hTZXNzaW9uLmpzJztcbmltcG9ydCB7IFNraWxsSW1wcm92ZW1lbnRTdXJ2ZXkgfSBmcm9tICcuLi9jb21wb25lbnRzL1NraWxsSW1wcm92ZW1lbnRTdXJ2ZXkuanMnO1xuaW1wb3J0IHsgdXNlU2tpbGxJbXByb3ZlbWVudFN1cnZleSB9IGZyb20gJy4uL2hvb2tzL3VzZVNraWxsSW1wcm92ZW1lbnRTdXJ2ZXkuanMnO1xuaW1wb3J0IHsgdXNlTW9yZVJpZ2h0IH0gZnJvbSAnLi4vbW9yZXJpZ2h0L3VzZU1vcmVSaWdodC5qcyc7XG5pbXBvcnQgeyBTcGlubmVyV2l0aFZlcmIsIEJyaWVmSWRsZVN0YXR1cywgdHlwZSBTcGlubmVyTW9kZSB9IGZyb20gJy4uL2NvbXBvbmVudHMvU3Bpbm5lci5qcyc7XG5pbXBvcnQgeyBnZXRTeXN0ZW1Qcm9tcHQgfSBmcm9tICcuLi9jb25zdGFudHMvcHJvbXB0cy5qcyc7XG5pbXBvcnQgeyBidWlsZEVmZmVjdGl2ZVN5c3RlbVByb21wdCB9IGZyb20gJy4uL3V0aWxzL3N5c3RlbVByb21wdC5qcyc7XG5pbXBvcnQgeyBnZXRTeXN0ZW1Db250ZXh0LCBnZXRVc2VyQ29udGV4dCB9IGZyb20gJy4uL2NvbnRleHQuanMnO1xuaW1wb3J0IHsgZ2V0TWVtb3J5RmlsZXMgfSBmcm9tICcuLi91dGlscy9jbGF1ZGVtZC5qcyc7XG5pbXBvcnQgeyBzdGFydEJhY2tncm91bmRIb3VzZWtlZXBpbmcgfSBmcm9tICcuLi91dGlscy9iYWNrZ3JvdW5kSG91c2VrZWVwaW5nLmpzJztcbmltcG9ydCB7IGdldFRvdGFsQ29zdCwgc2F2ZUN1cnJlbnRTZXNzaW9uQ29zdHMsIHJlc2V0Q29zdFN0YXRlLCBnZXRTdG9yZWRTZXNzaW9uQ29zdHMgfSBmcm9tICcuLi9jb3N0LXRyYWNrZXIuanMnO1xuaW1wb3J0IHsgdXNlQ29zdFN1bW1hcnkgfSBmcm9tICcuLi9jb3N0SG9vay5qcyc7XG5pbXBvcnQgeyB1c2VGcHNNZXRyaWNzIH0gZnJvbSAnLi4vY29udGV4dC9mcHNNZXRyaWNzLmpzJztcbmltcG9ydCB7IHVzZUFmdGVyRmlyc3RSZW5kZXIgfSBmcm9tICcuLi9ob29rcy91c2VBZnRlckZpcnN0UmVuZGVyLmpzJztcbmltcG9ydCB7IHVzZURlZmVycmVkSG9va01lc3NhZ2VzIH0gZnJvbSAnLi4vaG9va3MvdXNlRGVmZXJyZWRIb29rTWVzc2FnZXMuanMnO1xuaW1wb3J0IHsgYWRkVG9IaXN0b3J5LCByZW1vdmVMYXN0RnJvbUhpc3RvcnksIGV4cGFuZFBhc3RlZFRleHRSZWZzLCBwYXJzZVJlZmVyZW5jZXMgfSBmcm9tICcuLi9oaXN0b3J5LmpzJztcbmltcG9ydCB7IHByZXBlbmRNb2RlQ2hhcmFjdGVyVG9JbnB1dCB9IGZyb20gJy4uL2NvbXBvbmVudHMvUHJvbXB0SW5wdXQvaW5wdXRNb2Rlcy5qcyc7XG5pbXBvcnQgeyBwcmVwZW5kVG9TaGVsbEhpc3RvcnlDYWNoZSB9IGZyb20gJy4uL3V0aWxzL3N1Z2dlc3Rpb25zL3NoZWxsSGlzdG9yeUNvbXBsZXRpb24uanMnO1xuaW1wb3J0IHsgdXNlQXBpS2V5VmVyaWZpY2F0aW9uIH0gZnJvbSAnLi4vaG9va3MvdXNlQXBpS2V5VmVyaWZpY2F0aW9uLmpzJztcbmltcG9ydCB7IEdsb2JhbEtleWJpbmRpbmdIYW5kbGVycyB9IGZyb20gJy4uL2hvb2tzL3VzZUdsb2JhbEtleWJpbmRpbmdzLmpzJztcbmltcG9ydCB7IENvbW1hbmRLZXliaW5kaW5nSGFuZGxlcnMgfSBmcm9tICcuLi9ob29rcy91c2VDb21tYW5kS2V5YmluZGluZ3MuanMnO1xuaW1wb3J0IHsgS2V5YmluZGluZ1NldHVwIH0gZnJvbSAnLi4va2V5YmluZGluZ3MvS2V5YmluZGluZ1Byb3ZpZGVyU2V0dXAuanMnO1xuaW1wb3J0IHsgdXNlU2hvcnRjdXREaXNwbGF5IH0gZnJvbSAnLi4va2V5YmluZGluZ3MvdXNlU2hvcnRjdXREaXNwbGF5LmpzJztcbmltcG9ydCB7IGdldFNob3J0Y3V0RGlzcGxheSB9IGZyb20gJy4uL2tleWJpbmRpbmdzL3Nob3J0Y3V0Rm9ybWF0LmpzJztcbmltcG9ydCB7IENhbmNlbFJlcXVlc3RIYW5kbGVyIH0gZnJvbSAnLi4vaG9va3MvdXNlQ2FuY2VsUmVxdWVzdC5qcyc7XG5pbXBvcnQgeyB1c2VCYWNrZ3JvdW5kVGFza05hdmlnYXRpb24gfSBmcm9tICcuLi9ob29rcy91c2VCYWNrZ3JvdW5kVGFza05hdmlnYXRpb24uanMnO1xuaW1wb3J0IHsgdXNlU3dhcm1Jbml0aWFsaXphdGlvbiB9IGZyb20gJy4uL2hvb2tzL3VzZVN3YXJtSW5pdGlhbGl6YXRpb24uanMnO1xuaW1wb3J0IHsgdXNlVGVhbW1hdGVWaWV3QXV0b0V4aXQgfSBmcm9tICcuLi9ob29rcy91c2VUZWFtbWF0ZVZpZXdBdXRvRXhpdC5qcyc7XG5pbXBvcnQgeyBlcnJvck1lc3NhZ2UgfSBmcm9tICcuLi91dGlscy9lcnJvcnMuanMnO1xuaW1wb3J0IHsgaXNIdW1hblR1cm4gfSBmcm9tICcuLi91dGlscy9tZXNzYWdlUHJlZGljYXRlcy5qcyc7XG5pbXBvcnQgeyBsb2dFcnJvciB9IGZyb20gJy4uL3V0aWxzL2xvZy5qcyc7XG4vLyBEZWFkIGNvZGUgZWxpbWluYXRpb246IGNvbmRpdGlvbmFsIGltcG9ydHNcbi8qIGVzbGludC1kaXNhYmxlIGN1c3RvbS1ydWxlcy9uby1wcm9jZXNzLWVudi10b3AtbGV2ZWwsIEB0eXBlc2NyaXB0LWVzbGludC9uby1yZXF1aXJlLWltcG9ydHMgKi9cbmNvbnN0IHVzZVZvaWNlSW50ZWdyYXRpb246IHR5cGVvZiBpbXBvcnQoJy4uL2hvb2tzL3VzZVZvaWNlSW50ZWdyYXRpb24uanMnKS51c2VWb2ljZUludGVncmF0aW9uID0gZmVhdHVyZSgnVk9JQ0VfTU9ERScpID8gcmVxdWlyZSgnLi4vaG9va3MvdXNlVm9pY2VJbnRlZ3JhdGlvbi5qcycpLnVzZVZvaWNlSW50ZWdyYXRpb24gOiAoKSA9PiAoe1xuICBzdHJpcFRyYWlsaW5nOiAoKSA9PiAwLFxuICBoYW5kbGVLZXlFdmVudDogKCkgPT4ge30sXG4gIHJlc2V0QW5jaG9yOiAoKSA9PiB7fVxufSk7XG5jb25zdCBWb2ljZUtleWJpbmRpbmdIYW5kbGVyOiB0eXBlb2YgaW1wb3J0KCcuLi9ob29rcy91c2VWb2ljZUludGVncmF0aW9uLmpzJykuVm9pY2VLZXliaW5kaW5nSGFuZGxlciA9IGZlYXR1cmUoJ1ZPSUNFX01PREUnKSA/IHJlcXVpcmUoJy4uL2hvb2tzL3VzZVZvaWNlSW50ZWdyYXRpb24uanMnKS5Wb2ljZUtleWJpbmRpbmdIYW5kbGVyIDogKCkgPT4gbnVsbDtcbi8vIEZydXN0cmF0aW9uIGRldGVjdGlvbiBpcyBhbnQtb25seSAoZG9nZm9vZGluZykuIENvbmRpdGlvbmFsIHJlcXVpcmUgc28gZXh0ZXJuYWxcbi8vIGJ1aWxkcyBlbGltaW5hdGUgdGhlIG1vZHVsZSBlbnRpcmVseSAoaW5jbHVkaW5nIGl0cyB0d28gTyhuKSB1c2VNZW1vcyB0aGF0IHJ1blxuLy8gb24gZXZlcnkgbWVzc2FnZXMgY2hhbmdlLCBwbHVzIHRoZSBHcm93dGhCb29rIGZldGNoKS5cbmNvbnN0IHVzZUZydXN0cmF0aW9uRGV0ZWN0aW9uOiB0eXBlb2YgaW1wb3J0KCcuLi9jb21wb25lbnRzL0ZlZWRiYWNrU3VydmV5L3VzZUZydXN0cmF0aW9uRGV0ZWN0aW9uLmpzJykudXNlRnJ1c3RyYXRpb25EZXRlY3Rpb24gPSAoKSA9PiAoe1xuICBzdGF0ZTogJ2Nsb3NlZCcsXG4gIGhhbmRsZVRyYW5zY3JpcHRTZWxlY3Q6ICgpID0+IHt9XG59KTtcbi8vIEFudC1vbmx5IG9yZyB3YXJuaW5nLiBDb25kaXRpb25hbCByZXF1aXJlIHNvIHRoZSBvcmcgVVVJRCBsaXN0IGlzXG4vLyBlbGltaW5hdGVkIGZyb20gZXh0ZXJuYWwgYnVpbGRzIChvbmUgVVVJRCBpcyBvbiBleGNsdWRlZC1zdHJpbmdzKS5cbmNvbnN0IHVzZUFudE9yZ1dhcm5pbmdOb3RpZmljYXRpb246IHR5cGVvZiBpbXBvcnQoJy4uL2hvb2tzL25vdGlmcy91c2VBbnRPcmdXYXJuaW5nTm90aWZpY2F0aW9uLmpzJykudXNlQW50T3JnV2FybmluZ05vdGlmaWNhdGlvbiA9ICgpID0+IHt9O1xuY29uc3QgZ2V0Q29vcmRpbmF0b3JVc2VyQ29udGV4dDogKG1jcENsaWVudHM6IFJlYWRvbmx5QXJyYXk8e1xuICBuYW1lOiBzdHJpbmc7XG59Piwgc2NyYXRjaHBhZERpcj86IHN0cmluZykgPT4ge1xuICBbazogc3RyaW5nXTogc3RyaW5nO1xufSA9ICgpID0+ICh7fSk7XG4vKiBlc2xpbnQtZW5hYmxlIGN1c3RvbS1ydWxlcy9uby1wcm9jZXNzLWVudi10b3AtbGV2ZWwsIEB0eXBlc2NyaXB0LWVzbGludC9uby1yZXF1aXJlLWltcG9ydHMgKi9cbmltcG9ydCB1c2VDYW5Vc2VUb29sIGZyb20gJy4uL2hvb2tzL3VzZUNhblVzZVRvb2wuanMnO1xuaW1wb3J0IHR5cGUgeyBUb29sUGVybWlzc2lvbkNvbnRleHQsIFRvb2wgfSBmcm9tICcuLi9Ub29sLmpzJztcbmltcG9ydCB7IGFwcGx5UGVybWlzc2lvblVwZGF0ZSwgYXBwbHlQZXJtaXNzaW9uVXBkYXRlcywgcGVyc2lzdFBlcm1pc3Npb25VcGRhdGUgfSBmcm9tICcuLi91dGlscy9wZXJtaXNzaW9ucy9QZXJtaXNzaW9uVXBkYXRlLmpzJztcbmltcG9ydCB7IGJ1aWxkUGVybWlzc2lvblVwZGF0ZXMgfSBmcm9tICcuLi9jb21wb25lbnRzL3Blcm1pc3Npb25zL0V4aXRQbGFuTW9kZVBlcm1pc3Npb25SZXF1ZXN0L0V4aXRQbGFuTW9kZVBlcm1pc3Npb25SZXF1ZXN0LmpzJztcbmltcG9ydCB7IHN0cmlwRGFuZ2Vyb3VzUGVybWlzc2lvbnNGb3JBdXRvTW9kZSB9IGZyb20gJy4uL3V0aWxzL3Blcm1pc3Npb25zL3Blcm1pc3Npb25TZXR1cC5qcyc7XG5pbXBvcnQgeyBnZXRTY3JhdGNocGFkRGlyLCBpc1NjcmF0Y2hwYWRFbmFibGVkIH0gZnJvbSAnLi4vdXRpbHMvcGVybWlzc2lvbnMvZmlsZXN5c3RlbS5qcyc7XG5pbXBvcnQgeyBXRUJfRkVUQ0hfVE9PTF9OQU1FIH0gZnJvbSAnLi4vdG9vbHMvV2ViRmV0Y2hUb29sL3Byb21wdC5qcyc7XG5pbXBvcnQgeyBTTEVFUF9UT09MX05BTUUgfSBmcm9tICcuLi90b29scy9TbGVlcFRvb2wvcHJvbXB0LmpzJztcbmltcG9ydCB7IGNsZWFyU3BlY3VsYXRpdmVDaGVja3MgfSBmcm9tICcuLi90b29scy9CYXNoVG9vbC9iYXNoUGVybWlzc2lvbnMuanMnO1xuaW1wb3J0IHR5cGUgeyBBdXRvVXBkYXRlclJlc3VsdCB9IGZyb20gJy4uL3V0aWxzL2F1dG9VcGRhdGVyLmpzJztcbmltcG9ydCB7IGdldEdsb2JhbENvbmZpZywgc2F2ZUdsb2JhbENvbmZpZywgZ2V0R2xvYmFsQ29uZmlnV3JpdGVDb3VudCB9IGZyb20gJy4uL3V0aWxzL2NvbmZpZy5qcyc7XG5pbXBvcnQgeyBoYXNDb25zb2xlQmlsbGluZ0FjY2VzcyB9IGZyb20gJy4uL3V0aWxzL2JpbGxpbmcuanMnO1xuaW1wb3J0IHsgbG9nRXZlbnQsIHR5cGUgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyB9IGZyb20gJ3NyYy9zZXJ2aWNlcy9hbmFseXRpY3MvaW5kZXguanMnO1xuaW1wb3J0IHsgZ2V0RmVhdHVyZVZhbHVlX0NBQ0hFRF9NQVlfQkVfU1RBTEUgfSBmcm9tICdzcmMvc2VydmljZXMvYW5hbHl0aWNzL2dyb3d0aGJvb2suanMnO1xuaW1wb3J0IHsgdGV4dEZvclJlc3VibWl0LCBoYW5kbGVNZXNzYWdlRnJvbVN0cmVhbSwgdHlwZSBTdHJlYW1pbmdUb29sVXNlLCB0eXBlIFN0cmVhbWluZ1RoaW5raW5nLCBpc0NvbXBhY3RCb3VuZGFyeU1lc3NhZ2UsIGdldE1lc3NhZ2VzQWZ0ZXJDb21wYWN0Qm91bmRhcnksIGdldENvbnRlbnRUZXh0LCBjcmVhdGVVc2VyTWVzc2FnZSwgY3JlYXRlQXNzaXN0YW50TWVzc2FnZSwgY3JlYXRlVHVybkR1cmF0aW9uTWVzc2FnZSwgY3JlYXRlQWdlbnRzS2lsbGVkTWVzc2FnZSwgY3JlYXRlQXBpTWV0cmljc01lc3NhZ2UsIGNyZWF0ZVN5c3RlbU1lc3NhZ2UsIGNyZWF0ZUNvbW1hbmRJbnB1dE1lc3NhZ2UsIGZvcm1hdENvbW1hbmRJbnB1dFRhZ3MgfSBmcm9tICcuLi91dGlscy9tZXNzYWdlcy5qcyc7XG5pbXBvcnQgeyBnZW5lcmF0ZVNlc3Npb25UaXRsZSB9IGZyb20gJy4uL3V0aWxzL3Nlc3Npb25UaXRsZS5qcyc7XG5pbXBvcnQgeyBCQVNIX0lOUFVUX1RBRywgQ09NTUFORF9NRVNTQUdFX1RBRywgQ09NTUFORF9OQU1FX1RBRywgTE9DQUxfQ09NTUFORF9TVERPVVRfVEFHIH0gZnJvbSAnLi4vY29uc3RhbnRzL3htbC5qcyc7XG5pbXBvcnQgeyBlc2NhcGVYbWwgfSBmcm9tICcuLi91dGlscy94bWwuanMnO1xuaW1wb3J0IHR5cGUgeyBUaGlua2luZ0NvbmZpZyB9IGZyb20gJy4uL3V0aWxzL3RoaW5raW5nLmpzJztcbmltcG9ydCB7IGdyYWNlZnVsU2h1dGRvd25TeW5jIH0gZnJvbSAnLi4vdXRpbHMvZ3JhY2VmdWxTaHV0ZG93bi5qcyc7XG5pbXBvcnQgeyBoYW5kbGVQcm9tcHRTdWJtaXQsIHR5cGUgUHJvbXB0SW5wdXRIZWxwZXJzIH0gZnJvbSAnLi4vdXRpbHMvaGFuZGxlUHJvbXB0U3VibWl0LmpzJztcbmltcG9ydCB7IHVzZVF1ZXVlUHJvY2Vzc29yIH0gZnJvbSAnLi4vaG9va3MvdXNlUXVldWVQcm9jZXNzb3IuanMnO1xuaW1wb3J0IHsgdXNlTWFpbGJveEJyaWRnZSB9IGZyb20gJy4uL2hvb2tzL3VzZU1haWxib3hCcmlkZ2UuanMnO1xuaW1wb3J0IHsgcXVlcnlDaGVja3BvaW50LCBsb2dRdWVyeVByb2ZpbGVSZXBvcnQgfSBmcm9tICcuLi91dGlscy9xdWVyeVByb2ZpbGVyLmpzJztcbmltcG9ydCB0eXBlIHsgTWVzc2FnZSBhcyBNZXNzYWdlVHlwZSwgVXNlck1lc3NhZ2UsIFByb2dyZXNzTWVzc2FnZSwgSG9va1Jlc3VsdE1lc3NhZ2UsIFBhcnRpYWxDb21wYWN0RGlyZWN0aW9uIH0gZnJvbSAnLi4vdHlwZXMvbWVzc2FnZS5qcyc7XG5pbXBvcnQgeyBxdWVyeSB9IGZyb20gJy4uL3F1ZXJ5LmpzJztcbmltcG9ydCB7IG1lcmdlQ2xpZW50cywgdXNlTWVyZ2VkQ2xpZW50cyB9IGZyb20gJy4uL2hvb2tzL3VzZU1lcmdlZENsaWVudHMuanMnO1xuaW1wb3J0IHsgZ2V0UXVlcnlTb3VyY2VGb3JSRVBMIH0gZnJvbSAnLi4vdXRpbHMvcHJvbXB0Q2F0ZWdvcnkuanMnO1xuaW1wb3J0IHsgdXNlTWVyZ2VkVG9vbHMgfSBmcm9tICcuLi9ob29rcy91c2VNZXJnZWRUb29scy5qcyc7XG5pbXBvcnQgeyBtZXJnZUFuZEZpbHRlclRvb2xzIH0gZnJvbSAnLi4vdXRpbHMvdG9vbFBvb2wuanMnO1xuaW1wb3J0IHsgdXNlTWVyZ2VkQ29tbWFuZHMgfSBmcm9tICcuLi9ob29rcy91c2VNZXJnZWRDb21tYW5kcy5qcyc7XG5pbXBvcnQgeyB1c2VTa2lsbHNDaGFuZ2UgfSBmcm9tICcuLi9ob29rcy91c2VTa2lsbHNDaGFuZ2UuanMnO1xuaW1wb3J0IHsgdXNlTWFuYWdlUGx1Z2lucyB9IGZyb20gJy4uL2hvb2tzL3VzZU1hbmFnZVBsdWdpbnMuanMnO1xuaW1wb3J0IHsgTWVzc2FnZXMgfSBmcm9tICcuLi9jb21wb25lbnRzL01lc3NhZ2VzLmpzJztcbmltcG9ydCB7IFRhc2tMaXN0VjIgfSBmcm9tICcuLi9jb21wb25lbnRzL1Rhc2tMaXN0VjIuanMnO1xuaW1wb3J0IHsgVGVhbW1hdGVWaWV3SGVhZGVyIH0gZnJvbSAnLi4vY29tcG9uZW50cy9UZWFtbWF0ZVZpZXdIZWFkZXIuanMnO1xuaW1wb3J0IHsgdXNlVGFza3NWMldpdGhDb2xsYXBzZUVmZmVjdCB9IGZyb20gJy4uL2hvb2tzL3VzZVRhc2tzVjIuanMnO1xuaW1wb3J0IHsgbWF5YmVNYXJrUHJvamVjdE9uYm9hcmRpbmdDb21wbGV0ZSB9IGZyb20gJy4uL3Byb2plY3RPbmJvYXJkaW5nU3RhdGUuanMnO1xuaW1wb3J0IHR5cGUgeyBNQ1BTZXJ2ZXJDb25uZWN0aW9uIH0gZnJvbSAnLi4vc2VydmljZXMvbWNwL3R5cGVzLmpzJztcbmltcG9ydCB0eXBlIHsgU2NvcGVkTWNwU2VydmVyQ29uZmlnIH0gZnJvbSAnLi4vc2VydmljZXMvbWNwL3R5cGVzLmpzJztcbmltcG9ydCB7IHJhbmRvbVVVSUQsIHR5cGUgVVVJRCB9IGZyb20gJ2NyeXB0byc7XG5pbXBvcnQgeyBwcm9jZXNzU2Vzc2lvblN0YXJ0SG9va3MgfSBmcm9tICcuLi91dGlscy9zZXNzaW9uU3RhcnQuanMnO1xuaW1wb3J0IHsgZXhlY3V0ZVNlc3Npb25FbmRIb29rcywgZ2V0U2Vzc2lvbkVuZEhvb2tUaW1lb3V0TXMgfSBmcm9tICcuLi91dGlscy9ob29rcy5qcyc7XG5pbXBvcnQgeyB0eXBlIElERVNlbGVjdGlvbiwgdXNlSWRlU2VsZWN0aW9uIH0gZnJvbSAnLi4vaG9va3MvdXNlSWRlU2VsZWN0aW9uLmpzJztcbmltcG9ydCB7IGdldFRvb2xzLCBhc3NlbWJsZVRvb2xQb29sIH0gZnJvbSAnLi4vdG9vbHMuanMnO1xuaW1wb3J0IHR5cGUgeyBBZ2VudERlZmluaXRpb24gfSBmcm9tICcuLi90b29scy9BZ2VudFRvb2wvbG9hZEFnZW50c0Rpci5qcyc7XG5pbXBvcnQgeyByZXNvbHZlQWdlbnRUb29scyB9IGZyb20gJy4uL3Rvb2xzL0FnZW50VG9vbC9hZ2VudFRvb2xVdGlscy5qcyc7XG5pbXBvcnQgeyByZXN1bWVBZ2VudEJhY2tncm91bmQgfSBmcm9tICcuLi90b29scy9BZ2VudFRvb2wvcmVzdW1lQWdlbnQuanMnO1xuaW1wb3J0IHsgdXNlTWFpbkxvb3BNb2RlbCB9IGZyb20gJy4uL2hvb2tzL3VzZU1haW5Mb29wTW9kZWwuanMnO1xuaW1wb3J0IHsgdXNlQXBwU3RhdGUsIHVzZVNldEFwcFN0YXRlLCB1c2VBcHBTdGF0ZVN0b3JlIH0gZnJvbSAnLi4vc3RhdGUvQXBwU3RhdGUuanMnO1xuaW1wb3J0IHR5cGUgeyBDb250ZW50QmxvY2tQYXJhbSwgSW1hZ2VCbG9ja1BhcmFtIH0gZnJvbSAnQGFudGhyb3BpYy1haS9zZGsvcmVzb3VyY2VzL21lc3NhZ2VzLm1qcyc7XG5pbXBvcnQgdHlwZSB7IFByb2Nlc3NVc2VySW5wdXRDb250ZXh0IH0gZnJvbSAnLi4vdXRpbHMvcHJvY2Vzc1VzZXJJbnB1dC9wcm9jZXNzVXNlcklucHV0LmpzJztcbmltcG9ydCB0eXBlIHsgUGFzdGVkQ29udGVudCB9IGZyb20gJy4uL3V0aWxzL2NvbmZpZy5qcyc7XG5pbXBvcnQgeyBjb3B5UGxhbkZvckZvcmssIGNvcHlQbGFuRm9yUmVzdW1lLCBnZXRQbGFuU2x1Zywgc2V0UGxhblNsdWcgfSBmcm9tICcuLi91dGlscy9wbGFucy5qcyc7XG5pbXBvcnQgeyBjbGVhclNlc3Npb25NZXRhZGF0YSwgcmVzZXRTZXNzaW9uRmlsZVBvaW50ZXIsIGFkb3B0UmVzdW1lZFNlc3Npb25GaWxlLCByZW1vdmVUcmFuc2NyaXB0TWVzc2FnZSwgcmVzdG9yZVNlc3Npb25NZXRhZGF0YSwgZ2V0Q3VycmVudFNlc3Npb25UaXRsZSwgaXNFcGhlbWVyYWxUb29sUHJvZ3Jlc3MsIGlzTG9nZ2FibGVNZXNzYWdlLCBzYXZlV29ya3RyZWVTdGF0ZSwgZ2V0QWdlbnRUcmFuc2NyaXB0IH0gZnJvbSAnLi4vdXRpbHMvc2Vzc2lvblN0b3JhZ2UuanMnO1xuaW1wb3J0IHsgZGVzZXJpYWxpemVNZXNzYWdlcyB9IGZyb20gJy4uL3V0aWxzL2NvbnZlcnNhdGlvblJlY292ZXJ5LmpzJztcbmltcG9ydCB7IGV4dHJhY3RSZWFkRmlsZXNGcm9tTWVzc2FnZXMsIGV4dHJhY3RCYXNoVG9vbHNGcm9tTWVzc2FnZXMgfSBmcm9tICcuLi91dGlscy9xdWVyeUhlbHBlcnMuanMnO1xuaW1wb3J0IHsgcmVzZXRNaWNyb2NvbXBhY3RTdGF0ZSB9IGZyb20gJy4uL3NlcnZpY2VzL2NvbXBhY3QvbWljcm9Db21wYWN0LmpzJztcbmltcG9ydCB7IHJ1blBvc3RDb21wYWN0Q2xlYW51cCB9IGZyb20gJy4uL3NlcnZpY2VzL2NvbXBhY3QvcG9zdENvbXBhY3RDbGVhbnVwLmpzJztcbmltcG9ydCB7IHByb3Zpc2lvbkNvbnRlbnRSZXBsYWNlbWVudFN0YXRlLCByZWNvbnN0cnVjdENvbnRlbnRSZXBsYWNlbWVudFN0YXRlLCB0eXBlIENvbnRlbnRSZXBsYWNlbWVudFJlY29yZCB9IGZyb20gJy4uL3V0aWxzL3Rvb2xSZXN1bHRTdG9yYWdlLmpzJztcbmltcG9ydCB7IHBhcnRpYWxDb21wYWN0Q29udmVyc2F0aW9uIH0gZnJvbSAnLi4vc2VydmljZXMvY29tcGFjdC9jb21wYWN0LmpzJztcbmltcG9ydCB0eXBlIHsgTG9nT3B0aW9uIH0gZnJvbSAnLi4vdHlwZXMvbG9ncy5qcyc7XG5pbXBvcnQgdHlwZSB7IEFnZW50Q29sb3JOYW1lIH0gZnJvbSAnLi4vdG9vbHMvQWdlbnRUb29sL2FnZW50Q29sb3JNYW5hZ2VyLmpzJztcbmltcG9ydCB7IGZpbGVIaXN0b3J5TWFrZVNuYXBzaG90LCB0eXBlIEZpbGVIaXN0b3J5U3RhdGUsIGZpbGVIaXN0b3J5UmV3aW5kLCB0eXBlIEZpbGVIaXN0b3J5U25hcHNob3QsIGNvcHlGaWxlSGlzdG9yeUZvclJlc3VtZSwgZmlsZUhpc3RvcnlFbmFibGVkLCBmaWxlSGlzdG9yeUhhc0FueUNoYW5nZXMgfSBmcm9tICcuLi91dGlscy9maWxlSGlzdG9yeS5qcyc7XG5pbXBvcnQgeyB0eXBlIEF0dHJpYnV0aW9uU3RhdGUsIGluY3JlbWVudFByb21wdENvdW50IH0gZnJvbSAnLi4vdXRpbHMvY29tbWl0QXR0cmlidXRpb24uanMnO1xuaW1wb3J0IHsgcmVjb3JkQXR0cmlidXRpb25TbmFwc2hvdCB9IGZyb20gJy4uL3V0aWxzL3Nlc3Npb25TdG9yYWdlLmpzJztcbmltcG9ydCB7IGNvbXB1dGVTdGFuZGFsb25lQWdlbnRDb250ZXh0LCByZXN0b3JlQWdlbnRGcm9tU2Vzc2lvbiwgcmVzdG9yZVNlc3Npb25TdGF0ZUZyb21Mb2csIHJlc3RvcmVXb3JrdHJlZUZvclJlc3VtZSwgZXhpdFJlc3RvcmVkV29ya3RyZWUgfSBmcm9tICcuLi91dGlscy9zZXNzaW9uUmVzdG9yZS5qcyc7XG5pbXBvcnQgeyBpc0JnU2Vzc2lvbiwgdXBkYXRlU2Vzc2lvbk5hbWUsIHVwZGF0ZVNlc3Npb25BY3Rpdml0eSB9IGZyb20gJy4uL3V0aWxzL2NvbmN1cnJlbnRTZXNzaW9ucy5qcyc7XG5pbXBvcnQgeyBpc0luUHJvY2Vzc1RlYW1tYXRlVGFzaywgdHlwZSBJblByb2Nlc3NUZWFtbWF0ZVRhc2tTdGF0ZSB9IGZyb20gJy4uL3Rhc2tzL0luUHJvY2Vzc1RlYW1tYXRlVGFzay90eXBlcy5qcyc7XG5pbXBvcnQgeyByZXN0b3JlUmVtb3RlQWdlbnRUYXNrcyB9IGZyb20gJy4uL3Rhc2tzL1JlbW90ZUFnZW50VGFzay9SZW1vdGVBZ2VudFRhc2suanMnO1xuaW1wb3J0IHsgdXNlSW5ib3hQb2xsZXIgfSBmcm9tICcuLi9ob29rcy91c2VJbmJveFBvbGxlci5qcyc7XG4vLyBEZWFkIGNvZGUgZWxpbWluYXRpb246IGNvbmRpdGlvbmFsIGltcG9ydCBmb3IgbG9vcCBtb2RlXG4vKiBlc2xpbnQtZGlzYWJsZSBAdHlwZXNjcmlwdC1lc2xpbnQvbm8tcmVxdWlyZS1pbXBvcnRzICovXG5jb25zdCBwcm9hY3RpdmVNb2R1bGUgPSBmZWF0dXJlKCdQUk9BQ1RJVkUnKSB8fCBmZWF0dXJlKCdLQUlST1MnKSA/IHJlcXVpcmUoJy4uL3Byb2FjdGl2ZS9pbmRleC5qcycpIDogbnVsbDtcbmNvbnN0IFBST0FDVElWRV9OT19PUF9TVUJTQ1JJQkUgPSAoX2NiOiAoKSA9PiB2b2lkKSA9PiAoKSA9PiB7fTtcbmNvbnN0IFBST0FDVElWRV9GQUxTRSA9ICgpID0+IGZhbHNlO1xuY29uc3QgU1VHR0VTVF9CR19QUl9OT09QID0gKF9wOiBzdHJpbmcsIF9uOiBzdHJpbmcpOiBib29sZWFuID0+IGZhbHNlO1xuY29uc3QgdXNlUHJvYWN0aXZlID0gZmVhdHVyZSgnUFJPQUNUSVZFJykgfHwgZmVhdHVyZSgnS0FJUk9TJykgPyByZXF1aXJlKCcuLi9wcm9hY3RpdmUvdXNlUHJvYWN0aXZlLmpzJykudXNlUHJvYWN0aXZlIDogbnVsbDtcbmNvbnN0IHVzZVNjaGVkdWxlZFRhc2tzID0gZmVhdHVyZSgnQUdFTlRfVFJJR0dFUlMnKSA/IHJlcXVpcmUoJy4uL2hvb2tzL3VzZVNjaGVkdWxlZFRhc2tzLmpzJykudXNlU2NoZWR1bGVkVGFza3MgOiBudWxsO1xuLyogZXNsaW50LWVuYWJsZSBAdHlwZXNjcmlwdC1lc2xpbnQvbm8tcmVxdWlyZS1pbXBvcnRzICovXG5pbXBvcnQgeyBpc0FnZW50U3dhcm1zRW5hYmxlZCB9IGZyb20gJy4uL3V0aWxzL2FnZW50U3dhcm1zRW5hYmxlZC5qcyc7XG5pbXBvcnQgeyB1c2VUYXNrTGlzdFdhdGNoZXIgfSBmcm9tICcuLi9ob29rcy91c2VUYXNrTGlzdFdhdGNoZXIuanMnO1xuaW1wb3J0IHR5cGUgeyBTYW5kYm94QXNrQ2FsbGJhY2ssIE5ldHdvcmtIb3N0UGF0dGVybiB9IGZyb20gJy4uL3V0aWxzL3NhbmRib3gvc2FuZGJveC1hZGFwdGVyLmpzJztcbmltcG9ydCB7IHR5cGUgSURFRXh0ZW5zaW9uSW5zdGFsbGF0aW9uU3RhdHVzLCBjbG9zZU9wZW5EaWZmcywgZ2V0Q29ubmVjdGVkSWRlQ2xpZW50LCB0eXBlIElkZVR5cGUgfSBmcm9tICcuLi91dGlscy9pZGUuanMnO1xuaW1wb3J0IHsgdXNlSURFSW50ZWdyYXRpb24gfSBmcm9tICcuLi9ob29rcy91c2VJREVJbnRlZ3JhdGlvbi5qcyc7XG5pbXBvcnQgZXhpdCBmcm9tICcuLi9jb21tYW5kcy9leGl0L2luZGV4LmpzJztcbmltcG9ydCB7IEV4aXRGbG93IH0gZnJvbSAnLi4vY29tcG9uZW50cy9FeGl0Rmxvdy5qcyc7XG5pbXBvcnQgeyBnZXRDdXJyZW50V29ya3RyZWVTZXNzaW9uIH0gZnJvbSAnLi4vdXRpbHMvd29ya3RyZWUuanMnO1xuaW1wb3J0IHsgcG9wQWxsRWRpdGFibGUsIGVucXVldWUsIHR5cGUgU2V0QXBwU3RhdGUsIGdldENvbW1hbmRRdWV1ZSwgZ2V0Q29tbWFuZFF1ZXVlTGVuZ3RoLCByZW1vdmVCeUZpbHRlciB9IGZyb20gJy4uL3V0aWxzL21lc3NhZ2VRdWV1ZU1hbmFnZXIuanMnO1xuaW1wb3J0IHsgdXNlQ29tbWFuZFF1ZXVlIH0gZnJvbSAnLi4vaG9va3MvdXNlQ29tbWFuZFF1ZXVlLmpzJztcbmltcG9ydCB7IFNlc3Npb25CYWNrZ3JvdW5kSGludCB9IGZyb20gJy4uL2NvbXBvbmVudHMvU2Vzc2lvbkJhY2tncm91bmRIaW50LmpzJztcbmltcG9ydCB7IHN0YXJ0QmFja2dyb3VuZFNlc3Npb24gfSBmcm9tICcuLi90YXNrcy9Mb2NhbE1haW5TZXNzaW9uVGFzay5qcyc7XG5pbXBvcnQgeyB1c2VTZXNzaW9uQmFja2dyb3VuZGluZyB9IGZyb20gJy4uL2hvb2tzL3VzZVNlc3Npb25CYWNrZ3JvdW5kaW5nLmpzJztcbmltcG9ydCB7IGRpYWdub3N0aWNUcmFja2VyIH0gZnJvbSAnLi4vc2VydmljZXMvZGlhZ25vc3RpY1RyYWNraW5nLmpzJztcbmltcG9ydCB7IGhhbmRsZVNwZWN1bGF0aW9uQWNjZXB0LCB0eXBlIEFjdGl2ZVNwZWN1bGF0aW9uU3RhdGUgfSBmcm9tICcuLi9zZXJ2aWNlcy9Qcm9tcHRTdWdnZXN0aW9uL3NwZWN1bGF0aW9uLmpzJztcbmltcG9ydCB7IElkZU9uYm9hcmRpbmdEaWFsb2cgfSBmcm9tICcuLi9jb21wb25lbnRzL0lkZU9uYm9hcmRpbmdEaWFsb2cuanMnO1xuaW1wb3J0IHsgRWZmb3J0Q2FsbG91dCwgc2hvdWxkU2hvd0VmZm9ydENhbGxvdXQgfSBmcm9tICcuLi9jb21wb25lbnRzL0VmZm9ydENhbGxvdXQuanMnO1xuaW1wb3J0IHR5cGUgeyBFZmZvcnRWYWx1ZSB9IGZyb20gJy4uL3V0aWxzL2VmZm9ydC5qcyc7XG5pbXBvcnQgeyBSZW1vdGVDYWxsb3V0IH0gZnJvbSAnLi4vY29tcG9uZW50cy9SZW1vdGVDYWxsb3V0LmpzJztcbi8qIGVzbGludC1kaXNhYmxlIGN1c3RvbS1ydWxlcy9uby1wcm9jZXNzLWVudi10b3AtbGV2ZWwsIEB0eXBlc2NyaXB0LWVzbGludC9uby1yZXF1aXJlLWltcG9ydHMgKi9cbmNvbnN0IEFudE1vZGVsU3dpdGNoQ2FsbG91dCA9IG51bGw7XG5jb25zdCBzaG91bGRTaG93QW50TW9kZWxTd2l0Y2ggPSAoKTogYm9vbGVhbiA9PiBmYWxzZTtcbmNvbnN0IFVuZGVyY292ZXJBdXRvQ2FsbG91dCA9IG51bGw7XG4vKiBlc2xpbnQtZW5hYmxlIGN1c3RvbS1ydWxlcy9uby1wcm9jZXNzLWVudi10b3AtbGV2ZWwsIEB0eXBlc2NyaXB0LWVzbGludC9uby1yZXF1aXJlLWltcG9ydHMgKi9cbmltcG9ydCB7IGFjdGl2aXR5TWFuYWdlciB9IGZyb20gJy4uL3V0aWxzL2FjdGl2aXR5TWFuYWdlci5qcyc7XG5pbXBvcnQgeyBjcmVhdGVBYm9ydENvbnRyb2xsZXIgfSBmcm9tICcuLi91dGlscy9hYm9ydENvbnRyb2xsZXIuanMnO1xuaW1wb3J0IHsgTUNQQ29ubmVjdGlvbk1hbmFnZXIgfSBmcm9tICdzcmMvc2VydmljZXMvbWNwL01DUENvbm5lY3Rpb25NYW5hZ2VyLmpzJztcbmltcG9ydCB7IHVzZUZlZWRiYWNrU3VydmV5IH0gZnJvbSAnc3JjL2NvbXBvbmVudHMvRmVlZGJhY2tTdXJ2ZXkvdXNlRmVlZGJhY2tTdXJ2ZXkuanMnO1xuaW1wb3J0IHsgdXNlTWVtb3J5U3VydmV5IH0gZnJvbSAnc3JjL2NvbXBvbmVudHMvRmVlZGJhY2tTdXJ2ZXkvdXNlTWVtb3J5U3VydmV5LmpzJztcbmltcG9ydCB7IHVzZVBvc3RDb21wYWN0U3VydmV5IH0gZnJvbSAnc3JjL2NvbXBvbmVudHMvRmVlZGJhY2tTdXJ2ZXkvdXNlUG9zdENvbXBhY3RTdXJ2ZXkuanMnO1xuaW1wb3J0IHsgRmVlZGJhY2tTdXJ2ZXkgfSBmcm9tICdzcmMvY29tcG9uZW50cy9GZWVkYmFja1N1cnZleS9GZWVkYmFja1N1cnZleS5qcyc7XG5pbXBvcnQgeyB1c2VJbnN0YWxsTWVzc2FnZXMgfSBmcm9tICdzcmMvaG9va3Mvbm90aWZzL3VzZUluc3RhbGxNZXNzYWdlcy5qcyc7XG5pbXBvcnQgeyB1c2VBd2F5U3VtbWFyeSB9IGZyb20gJ3NyYy9ob29rcy91c2VBd2F5U3VtbWFyeS5qcyc7XG5pbXBvcnQgeyB1c2VDaHJvbWVFeHRlbnNpb25Ob3RpZmljYXRpb24gfSBmcm9tICdzcmMvaG9va3MvdXNlQ2hyb21lRXh0ZW5zaW9uTm90aWZpY2F0aW9uLmpzJztcbmltcG9ydCB7IHVzZU9mZmljaWFsTWFya2V0cGxhY2VOb3RpZmljYXRpb24gfSBmcm9tICdzcmMvaG9va3MvdXNlT2ZmaWNpYWxNYXJrZXRwbGFjZU5vdGlmaWNhdGlvbi5qcyc7XG5pbXBvcnQgeyB1c2VQcm9tcHRzRnJvbUNsYXVkZUluQ2hyb21lIH0gZnJvbSAnc3JjL2hvb2tzL3VzZVByb21wdHNGcm9tQ2xhdWRlSW5DaHJvbWUuanMnO1xuaW1wb3J0IHsgZ2V0VGlwVG9TaG93T25TcGlubmVyLCByZWNvcmRTaG93blRpcCB9IGZyb20gJ3NyYy9zZXJ2aWNlcy90aXBzL3RpcFNjaGVkdWxlci5qcyc7XG5pbXBvcnQgdHlwZSB7IFRoZW1lIH0gZnJvbSAnc3JjL3V0aWxzL3RoZW1lLmpzJztcbmltcG9ydCB7IGNoZWNrQW5kRGlzYWJsZUJ5cGFzc1Blcm1pc3Npb25zSWZOZWVkZWQsIGNoZWNrQW5kRGlzYWJsZUF1dG9Nb2RlSWZOZWVkZWQsIHVzZUtpY2tPZmZDaGVja0FuZERpc2FibGVCeXBhc3NQZXJtaXNzaW9uc0lmTmVlZGVkLCB1c2VLaWNrT2ZmQ2hlY2tBbmREaXNhYmxlQXV0b01vZGVJZk5lZWRlZCB9IGZyb20gJ3NyYy91dGlscy9wZXJtaXNzaW9ucy9ieXBhc3NQZXJtaXNzaW9uc0tpbGxzd2l0Y2guanMnO1xuaW1wb3J0IHsgU2FuZGJveE1hbmFnZXIgfSBmcm9tICdzcmMvdXRpbHMvc2FuZGJveC9zYW5kYm94LWFkYXB0ZXIuanMnO1xuaW1wb3J0IHsgU0FOREJPWF9ORVRXT1JLX0FDQ0VTU19UT09MX05BTUUgfSBmcm9tICdzcmMvY2xpL3N0cnVjdHVyZWRJTy5qcyc7XG5pbXBvcnQgeyB1c2VGaWxlSGlzdG9yeVNuYXBzaG90SW5pdCB9IGZyb20gJ3NyYy9ob29rcy91c2VGaWxlSGlzdG9yeVNuYXBzaG90SW5pdC5qcyc7XG5pbXBvcnQgeyBTYW5kYm94UGVybWlzc2lvblJlcXVlc3QgfSBmcm9tICdzcmMvY29tcG9uZW50cy9wZXJtaXNzaW9ucy9TYW5kYm94UGVybWlzc2lvblJlcXVlc3QuanMnO1xuaW1wb3J0IHsgU2FuZGJveFZpb2xhdGlvbkV4cGFuZGVkVmlldyB9IGZyb20gJ3NyYy9jb21wb25lbnRzL1NhbmRib3hWaW9sYXRpb25FeHBhbmRlZFZpZXcuanMnO1xuaW1wb3J0IHsgdXNlU2V0dGluZ3NFcnJvcnMgfSBmcm9tICdzcmMvaG9va3Mvbm90aWZzL3VzZVNldHRpbmdzRXJyb3JzLmpzJztcbmltcG9ydCB7IHVzZU1jcENvbm5lY3Rpdml0eVN0YXR1cyB9IGZyb20gJ3NyYy9ob29rcy9ub3RpZnMvdXNlTWNwQ29ubmVjdGl2aXR5U3RhdHVzLmpzJztcbmltcG9ydCB7IHVzZUF1dG9Nb2RlVW5hdmFpbGFibGVOb3RpZmljYXRpb24gfSBmcm9tICdzcmMvaG9va3Mvbm90aWZzL3VzZUF1dG9Nb2RlVW5hdmFpbGFibGVOb3RpZmljYXRpb24uanMnO1xuaW1wb3J0IHsgQVVUT19NT0RFX0RFU0NSSVBUSU9OIH0gZnJvbSAnc3JjL2NvbXBvbmVudHMvQXV0b01vZGVPcHRJbkRpYWxvZy5qcyc7XG5pbXBvcnQgeyB1c2VMc3BJbml0aWFsaXphdGlvbk5vdGlmaWNhdGlvbiB9IGZyb20gJ3NyYy9ob29rcy9ub3RpZnMvdXNlTHNwSW5pdGlhbGl6YXRpb25Ob3RpZmljYXRpb24uanMnO1xuaW1wb3J0IHsgdXNlTHNwUGx1Z2luUmVjb21tZW5kYXRpb24gfSBmcm9tICdzcmMvaG9va3MvdXNlTHNwUGx1Z2luUmVjb21tZW5kYXRpb24uanMnO1xuaW1wb3J0IHsgTHNwUmVjb21tZW5kYXRpb25NZW51IH0gZnJvbSAnc3JjL2NvbXBvbmVudHMvTHNwUmVjb21tZW5kYXRpb24vTHNwUmVjb21tZW5kYXRpb25NZW51LmpzJztcbmltcG9ydCB7IHVzZUNsYXVkZUNvZGVIaW50UmVjb21tZW5kYXRpb24gfSBmcm9tICdzcmMvaG9va3MvdXNlQ2xhdWRlQ29kZUhpbnRSZWNvbW1lbmRhdGlvbi5qcyc7XG5pbXBvcnQgeyBQbHVnaW5IaW50TWVudSB9IGZyb20gJ3NyYy9jb21wb25lbnRzL0NsYXVkZUNvZGVIaW50L1BsdWdpbkhpbnRNZW51LmpzJztcbmltcG9ydCB7IERlc2t0b3BVcHNlbGxTdGFydHVwLCBzaG91bGRTaG93RGVza3RvcFVwc2VsbFN0YXJ0dXAgfSBmcm9tICdzcmMvY29tcG9uZW50cy9EZXNrdG9wVXBzZWxsL0Rlc2t0b3BVcHNlbGxTdGFydHVwLmpzJztcbmltcG9ydCB7IHVzZVBsdWdpbkluc3RhbGxhdGlvblN0YXR1cyB9IGZyb20gJ3NyYy9ob29rcy9ub3RpZnMvdXNlUGx1Z2luSW5zdGFsbGF0aW9uU3RhdHVzLmpzJztcbmltcG9ydCB7IHVzZVBsdWdpbkF1dG91cGRhdGVOb3RpZmljYXRpb24gfSBmcm9tICdzcmMvaG9va3Mvbm90aWZzL3VzZVBsdWdpbkF1dG91cGRhdGVOb3RpZmljYXRpb24uanMnO1xuaW1wb3J0IHsgcGVyZm9ybVN0YXJ0dXBDaGVja3MgfSBmcm9tICdzcmMvdXRpbHMvcGx1Z2lucy9wZXJmb3JtU3RhcnR1cENoZWNrcy5qcyc7XG5pbXBvcnQgeyBVc2VyVGV4dE1lc3NhZ2UgfSBmcm9tICdzcmMvY29tcG9uZW50cy9tZXNzYWdlcy9Vc2VyVGV4dE1lc3NhZ2UuanMnO1xuaW1wb3J0IHsgQXdzQXV0aFN0YXR1c0JveCB9IGZyb20gJy4uL2NvbXBvbmVudHMvQXdzQXV0aFN0YXR1c0JveC5qcyc7XG5pbXBvcnQgeyB1c2VSYXRlTGltaXRXYXJuaW5nTm90aWZpY2F0aW9uIH0gZnJvbSAnc3JjL2hvb2tzL25vdGlmcy91c2VSYXRlTGltaXRXYXJuaW5nTm90aWZpY2F0aW9uLmpzJztcbmltcG9ydCB7IHVzZURlcHJlY2F0aW9uV2FybmluZ05vdGlmaWNhdGlvbiB9IGZyb20gJ3NyYy9ob29rcy9ub3RpZnMvdXNlRGVwcmVjYXRpb25XYXJuaW5nTm90aWZpY2F0aW9uLmpzJztcbmltcG9ydCB7IHVzZU5wbURlcHJlY2F0aW9uTm90aWZpY2F0aW9uIH0gZnJvbSAnc3JjL2hvb2tzL25vdGlmcy91c2VOcG1EZXByZWNhdGlvbk5vdGlmaWNhdGlvbi5qcyc7XG5pbXBvcnQgeyB1c2VJREVTdGF0dXNJbmRpY2F0b3IgfSBmcm9tICdzcmMvaG9va3Mvbm90aWZzL3VzZUlERVN0YXR1c0luZGljYXRvci5qcyc7XG5pbXBvcnQgeyB1c2VNb2RlbE1pZ3JhdGlvbk5vdGlmaWNhdGlvbnMgfSBmcm9tICdzcmMvaG9va3Mvbm90aWZzL3VzZU1vZGVsTWlncmF0aW9uTm90aWZpY2F0aW9ucy5qcyc7XG5pbXBvcnQgeyB1c2VDYW5Td2l0Y2hUb0V4aXN0aW5nU3Vic2NyaXB0aW9uIH0gZnJvbSAnc3JjL2hvb2tzL25vdGlmcy91c2VDYW5Td2l0Y2hUb0V4aXN0aW5nU3Vic2NyaXB0aW9uLmpzJztcbmltcG9ydCB7IHVzZVRlYW1tYXRlTGlmZWN5Y2xlTm90aWZpY2F0aW9uIH0gZnJvbSAnc3JjL2hvb2tzL25vdGlmcy91c2VUZWFtbWF0ZVNodXRkb3duTm90aWZpY2F0aW9uLmpzJztcbmltcG9ydCB7IHVzZUZhc3RNb2RlTm90aWZpY2F0aW9uIH0gZnJvbSAnc3JjL2hvb2tzL25vdGlmcy91c2VGYXN0TW9kZU5vdGlmaWNhdGlvbi5qcyc7XG5pbXBvcnQgeyBBdXRvUnVuSXNzdWVOb3RpZmljYXRpb24sIHNob3VsZEF1dG9SdW5Jc3N1ZSwgZ2V0QXV0b1J1bklzc3VlUmVhc29uVGV4dCwgZ2V0QXV0b1J1bkNvbW1hbmQsIHR5cGUgQXV0b1J1bklzc3VlUmVhc29uIH0gZnJvbSAnLi4vdXRpbHMvYXV0b1J1bklzc3VlLmpzJztcbmltcG9ydCB0eXBlIHsgSG9va1Byb2dyZXNzIH0gZnJvbSAnLi4vdHlwZXMvaG9va3MuanMnO1xuaW1wb3J0IHsgVHVuZ3N0ZW5MaXZlTW9uaXRvciB9IGZyb20gJy4uL3Rvb2xzL1R1bmdzdGVuVG9vbC9UdW5nc3RlbkxpdmVNb25pdG9yLmpzJztcbi8qIGVzbGludC1kaXNhYmxlIEB0eXBlc2NyaXB0LWVzbGludC9uby1yZXF1aXJlLWltcG9ydHMgKi9cbmNvbnN0IFdlYkJyb3dzZXJQYW5lbE1vZHVsZSA9IGZlYXR1cmUoJ1dFQl9CUk9XU0VSX1RPT0wnKSA/IHJlcXVpcmUoJy4uL3Rvb2xzL1dlYkJyb3dzZXJUb29sL1dlYkJyb3dzZXJQYW5lbC5qcycpIGFzIHR5cGVvZiBpbXBvcnQoJy4uL3Rvb2xzL1dlYkJyb3dzZXJUb29sL1dlYkJyb3dzZXJQYW5lbC5qcycpIDogbnVsbDtcbi8qIGVzbGludC1lbmFibGUgQHR5cGVzY3JpcHQtZXNsaW50L25vLXJlcXVpcmUtaW1wb3J0cyAqL1xuaW1wb3J0IHsgSXNzdWVGbGFnQmFubmVyIH0gZnJvbSAnLi4vY29tcG9uZW50cy9Qcm9tcHRJbnB1dC9Jc3N1ZUZsYWdCYW5uZXIuanMnO1xuaW1wb3J0IHsgdXNlSXNzdWVGbGFnQmFubmVyIH0gZnJvbSAnLi4vaG9va3MvdXNlSXNzdWVGbGFnQmFubmVyLmpzJztcbi8vIE0xLjQgc3R1Yjog5Y6fIGJ1ZGR5L0NvbXBhbmlvblNwcml0ZS5qc++8jHNyYy9idWRkeS8g5bey5Yig77yIZmVhdHVyZSgnQlVERFknKSDlnKggTG9vbT1mYWxzZe+8jEpTWCDlhYPntKDmsLjkuI3muLLmn5PvvIlcbmNvbnN0IENvbXBhbmlvblNwcml0ZSA9ICgpOiBSZWFjdC5SZWFjdE5vZGUgPT4gbnVsbDtcbmNvbnN0IENvbXBhbmlvbkZsb2F0aW5nQnViYmxlID0gKCk6IFJlYWN0LlJlYWN0Tm9kZSA9PiBudWxsO1xuY29uc3QgTUlOX0NPTFNfRk9SX0ZVTExfU1BSSVRFID0gMTAwO1xuaW1wb3J0IHsgRGV2QmFyIH0gZnJvbSAnLi4vY29tcG9uZW50cy9EZXZCYXIuanMnO1xuLy8gU2Vzc2lvbiBtYW5hZ2VyIHJlbW92ZWQgLSB1c2luZyBBcHBTdGF0ZSBub3dcbmltcG9ydCB0eXBlIHsgUmVtb3RlU2Vzc2lvbkNvbmZpZyB9IGZyb20gJy4uL3JlbW90ZS9SZW1vdGVTZXNzaW9uTWFuYWdlci5qcyc7XG5pbXBvcnQgeyBSRU1PVEVfU0FGRV9DT01NQU5EUyB9IGZyb20gJy4uL2NvbW1hbmRzLmpzJztcbmltcG9ydCB0eXBlIHsgUmVtb3RlTWVzc2FnZUNvbnRlbnQgfSBmcm9tICcuLi91dGlscy90ZWxlcG9ydC9hcGkuanMnO1xuaW1wb3J0IHsgRnVsbHNjcmVlbkxheW91dCwgdXNlVW5zZWVuRGl2aWRlciwgY29tcHV0ZVVuc2VlbkRpdmlkZXIgfSBmcm9tICcuLi9jb21wb25lbnRzL0Z1bGxzY3JlZW5MYXlvdXQuanMnO1xuaW1wb3J0IHsgaXNGdWxsc2NyZWVuRW52RW5hYmxlZCwgbWF5YmVHZXRUbXV4TW91c2VIaW50LCBpc01vdXNlVHJhY2tpbmdFbmFibGVkIH0gZnJvbSAnLi4vdXRpbHMvZnVsbHNjcmVlbi5qcyc7XG5pbXBvcnQgeyBBbHRlcm5hdGVTY3JlZW4gfSBmcm9tICcuLi9pbmsvY29tcG9uZW50cy9BbHRlcm5hdGVTY3JlZW4uanMnO1xuaW1wb3J0IHsgU2Nyb2xsS2V5YmluZGluZ0hhbmRsZXIgfSBmcm9tICcuLi9jb21wb25lbnRzL1Njcm9sbEtleWJpbmRpbmdIYW5kbGVyLmpzJztcbmltcG9ydCB7IHVzZU1lc3NhZ2VBY3Rpb25zLCBNZXNzYWdlQWN0aW9uc0tleWJpbmRpbmdzLCBNZXNzYWdlQWN0aW9uc0JhciwgdHlwZSBNZXNzYWdlQWN0aW9uc1N0YXRlLCB0eXBlIE1lc3NhZ2VBY3Rpb25zTmF2LCB0eXBlIE1lc3NhZ2VBY3Rpb25DYXBzIH0gZnJvbSAnLi4vY29tcG9uZW50cy9tZXNzYWdlQWN0aW9ucy5qcyc7XG5pbXBvcnQgeyBzZXRDbGlwYm9hcmQgfSBmcm9tICcuLi9pbmsvdGVybWlvL29zYy5qcyc7XG5pbXBvcnQgdHlwZSB7IFNjcm9sbEJveEhhbmRsZSB9IGZyb20gJy4uL2luay9jb21wb25lbnRzL1Njcm9sbEJveC5qcyc7XG5pbXBvcnQgeyBjcmVhdGVBdHRhY2htZW50TWVzc2FnZSwgZ2V0UXVldWVkQ29tbWFuZEF0dGFjaG1lbnRzIH0gZnJvbSAnLi4vdXRpbHMvYXR0YWNobWVudHMuanMnO1xuXG4vLyBTdGFibGUgZW1wdHkgYXJyYXkgZm9yIGhvb2tzIHRoYXQgYWNjZXB0IE1DUFNlcnZlckNvbm5lY3Rpb25bXSDigJQgYXZvaWRzXG4vLyBjcmVhdGluZyBhIG5ldyBbXSBsaXRlcmFsIG9uIGV2ZXJ5IHJlbmRlciBpbiByZW1vdGUgbW9kZSwgd2hpY2ggd291bGRcbi8vIGNhdXNlIHVzZUVmZmVjdCBkZXBlbmRlbmN5IGNoYW5nZXMgYW5kIGluZmluaXRlIHJlLXJlbmRlciBsb29wcy5cbmNvbnN0IEVNUFRZX01DUF9DTElFTlRTOiBNQ1BTZXJ2ZXJDb25uZWN0aW9uW10gPSBbXTtcblxuLy8gU3RhYmxlIHN0dWIgZm9yIHVzZUFzc2lzdGFudEhpc3RvcnkncyBub24tS0FJUk9TIGJyYW5jaCDigJQgYXZvaWRzIGEgbmV3XG4vLyBmdW5jdGlvbiBpZGVudGl0eSBlYWNoIHJlbmRlciwgd2hpY2ggd291bGQgYnJlYWsgY29tcG9zZWRPblNjcm9sbCdzIG1lbW8uXG5jb25zdCBISVNUT1JZX1NUVUIgPSB7XG4gIG1heWJlTG9hZE9sZGVyOiAoXzogU2Nyb2xsQm94SGFuZGxlKSA9PiB7fVxufTtcbi8vIFdpbmRvdyBhZnRlciBhIHVzZXItaW5pdGlhdGVkIHNjcm9sbCBkdXJpbmcgd2hpY2ggdHlwZS1pbnRvLWVtcHR5IGRvZXMgTk9UXG4vLyByZXBpbiB0byBib3R0b20uIEpvc2ggUm9zZW4ncyB3b3JrZmxvdzogQ2xhdWRlIGVtaXRzIGxvbmcgb3V0cHV0IOKGkiBzY3JvbGxcbi8vIHVwIHRvIHJlYWQgdGhlIHN0YXJ0IOKGkiBzdGFydCB0eXBpbmcg4oaSIGJlZm9yZSB0aGlzIGZpeCwgc25hcHBlZCB0byBib3R0b20uXG4vLyBodHRwczovL2FudGhyb3BpYy5zbGFjay5jb20vYXJjaGl2ZXMvQzA3VkJTSFY3RVYvcDE3NzM1NDU0NDk4NzE3MzlcbmNvbnN0IFJFQ0VOVF9TQ1JPTExfUkVQSU5fV0lORE9XX01TID0gMzAwMDtcblxuLy8gVXNlIExSVSBjYWNoZSB0byBwcmV2ZW50IHVuYm91bmRlZCBtZW1vcnkgZ3Jvd3RoXG4vLyAxMDAgZmlsZXMgc2hvdWxkIGJlIHN1ZmZpY2llbnQgZm9yIG1vc3QgY29kaW5nIHNlc3Npb25zIHdoaWxlIHByZXZlbnRpbmdcbi8vIG1lbW9yeSBpc3N1ZXMgd2hlbiB3b3JraW5nIGFjcm9zcyBtYW55IGZpbGVzIGluIGxhcmdlIHByb2plY3RzXG5cbmZ1bmN0aW9uIG1lZGlhbih2YWx1ZXM6IG51bWJlcltdKTogbnVtYmVyIHtcbiAgY29uc3Qgc29ydGVkID0gWy4uLnZhbHVlc10uc29ydCgoYSwgYikgPT4gYSAtIGIpO1xuICBjb25zdCBtaWQgPSBNYXRoLmZsb29yKHNvcnRlZC5sZW5ndGggLyAyKTtcbiAgcmV0dXJuIHNvcnRlZC5sZW5ndGggJSAyID09PSAwID8gTWF0aC5yb3VuZCgoc29ydGVkW21pZCAtIDFdISArIHNvcnRlZFttaWRdISkgLyAyKSA6IHNvcnRlZFttaWRdITtcbn1cblxuLyoqXG4gKiBTbWFsbCBjb21wb25lbnQgdG8gZGlzcGxheSB0cmFuc2NyaXB0IG1vZGUgZm9vdGVyIHdpdGggZHluYW1pYyBrZXliaW5kaW5nLlxuICogTXVzdCBiZSByZW5kZXJlZCBpbnNpZGUgS2V5YmluZGluZ1NldHVwIHRvIGFjY2VzcyBrZXliaW5kaW5nIGNvbnRleHQuXG4gKi9cbmZ1bmN0aW9uIFRyYW5zY3JpcHRNb2RlRm9vdGVyKHQwKSB7XG4gIGNvbnN0ICQgPSBfYyg5KTtcbiAgY29uc3Qge1xuICAgIHNob3dBbGxJblRyYW5zY3JpcHQsXG4gICAgdmlydHVhbFNjcm9sbCxcbiAgICBzZWFyY2hCYWRnZSxcbiAgICBzdXBwcmVzc1Nob3dBbGw6IHQxLFxuICAgIHN0YXR1c1xuICB9ID0gdDA7XG4gIGNvbnN0IHN1cHByZXNzU2hvd0FsbCA9IHQxID09PSB1bmRlZmluZWQgPyBmYWxzZSA6IHQxO1xuICBjb25zdCB0b2dnbGVTaG9ydGN1dCA9IHVzZVNob3J0Y3V0RGlzcGxheShcImFwcDp0b2dnbGVUcmFuc2NyaXB0XCIsIFwiR2xvYmFsXCIsIFwiY3RybCtvXCIpO1xuICBjb25zdCBzaG93QWxsU2hvcnRjdXQgPSB1c2VTaG9ydGN1dERpc3BsYXkoXCJ0cmFuc2NyaXB0OnRvZ2dsZVNob3dBbGxcIiwgXCJUcmFuc2NyaXB0XCIsIFwiY3RybCtlXCIpO1xuICBjb25zdCB0MiA9IHNlYXJjaEJhZGdlID8gXCIgXFx4Qjcgbi9OIHRvIG5hdmlnYXRlXCIgOiB2aXJ0dWFsU2Nyb2xsID8gYCDCtyAke2ZpZ3VyZXMuYXJyb3dVcH0ke2ZpZ3VyZXMuYXJyb3dEb3dufSBzY3JvbGwgwrcgaG9tZS9lbmQgdG9wL2JvdHRvbWAgOiBzdXBwcmVzc1Nob3dBbGwgPyBcIlwiIDogYCDCtyAke3Nob3dBbGxTaG9ydGN1dH0gdG8gJHtzaG93QWxsSW5UcmFuc2NyaXB0ID8gXCJjb2xsYXBzZVwiIDogXCJzaG93IGFsbFwifWA7XG4gIGxldCB0MztcbiAgaWYgKCRbMF0gIT09IHQyIHx8ICRbMV0gIT09IHRvZ2dsZVNob3J0Y3V0KSB7XG4gICAgdDMgPSA8VGV4dCBkaW1Db2xvcj17dHJ1ZX0+U2hvd2luZyBkZXRhaWxlZCB0cmFuc2NyaXB0IMK3IHt0b2dnbGVTaG9ydGN1dH0gdG8gdG9nZ2xle3QyfTwvVGV4dD47XG4gICAgJFswXSA9IHQyO1xuICAgICRbMV0gPSB0b2dnbGVTaG9ydGN1dDtcbiAgICAkWzJdID0gdDM7XG4gIH0gZWxzZSB7XG4gICAgdDMgPSAkWzJdO1xuICB9XG4gIGxldCB0NDtcbiAgaWYgKCRbM10gIT09IHNlYXJjaEJhZGdlIHx8ICRbNF0gIT09IHN0YXR1cykge1xuICAgIHQ0ID0gc3RhdHVzID8gPD48Qm94IGZsZXhHcm93PXsxfSAvPjxUZXh0PntzdGF0dXN9IDwvVGV4dD48Lz4gOiBzZWFyY2hCYWRnZSA/IDw+PEJveCBmbGV4R3Jvdz17MX0gLz48VGV4dCBkaW1Db2xvcj17dHJ1ZX0+e3NlYXJjaEJhZGdlLmN1cnJlbnR9L3tzZWFyY2hCYWRnZS5jb3VudH17XCIgIFwifTwvVGV4dD48Lz4gOiBudWxsO1xuICAgICRbM10gPSBzZWFyY2hCYWRnZTtcbiAgICAkWzRdID0gc3RhdHVzO1xuICAgICRbNV0gPSB0NDtcbiAgfSBlbHNlIHtcbiAgICB0NCA9ICRbNV07XG4gIH1cbiAgbGV0IHQ1O1xuICBpZiAoJFs2XSAhPT0gdDMgfHwgJFs3XSAhPT0gdDQpIHtcbiAgICB0NSA9IDxCb3ggbm9TZWxlY3Q9e3RydWV9IGFsaWduSXRlbXM9XCJjZW50ZXJcIiBhbGlnblNlbGY9XCJjZW50ZXJcIiBib3JkZXJUb3BEaW1Db2xvcj17dHJ1ZX0gYm9yZGVyQm90dG9tPXtmYWxzZX0gYm9yZGVyTGVmdD17ZmFsc2V9IGJvcmRlclJpZ2h0PXtmYWxzZX0gYm9yZGVyU3R5bGU9XCJzaW5nbGVcIiBtYXJnaW5Ub3A9ezF9IHBhZGRpbmdMZWZ0PXsyfSB3aWR0aD1cIjEwMCVcIj57dDN9e3Q0fTwvQm94PjtcbiAgICAkWzZdID0gdDM7XG4gICAgJFs3XSA9IHQ0O1xuICAgICRbOF0gPSB0NTtcbiAgfSBlbHNlIHtcbiAgICB0NSA9ICRbOF07XG4gIH1cbiAgcmV0dXJuIHQ1O1xufVxuXG4vKiogbGVzcy1zdHlsZSAvIGJhci4gMS1yb3csIHNhbWUgYm9yZGVyLXRvcCBzdHlsaW5nIGFzIFRyYW5zY3JpcHRNb2RlRm9vdGVyXG4gKiAgc28gc3dhcHBpbmcgdGhlbSBpbiB0aGUgYm90dG9tIHNsb3QgZG9lc24ndCBzaGlmdCBTY3JvbGxCb3ggaGVpZ2h0LlxuICogIHVzZVNlYXJjaElucHV0IGhhbmRsZXMgcmVhZGxpbmUgZWRpdGluZzsgd2UgcmVwb3J0IHF1ZXJ5IGNoYW5nZXMgYW5kXG4gKiAgcmVuZGVyIHRoZSBjb3VudGVyLiBJbmNyZW1lbnRhbCDigJQgcmUtc2VhcmNoICsgaGlnaGxpZ2h0IHBlciBrZXlzdHJva2UuICovXG5mdW5jdGlvbiBUcmFuc2NyaXB0U2VhcmNoQmFyKHtcbiAganVtcFJlZixcbiAgY291bnQsXG4gIGN1cnJlbnQsXG4gIG9uQ2xvc2UsXG4gIG9uQ2FuY2VsLFxuICBzZXRIaWdobGlnaHQsXG4gIGluaXRpYWxRdWVyeVxufToge1xuICBqdW1wUmVmOiBSZWZPYmplY3Q8SnVtcEhhbmRsZSB8IG51bGw+O1xuICBjb3VudDogbnVtYmVyO1xuICBjdXJyZW50OiBudW1iZXI7XG4gIC8qKiBFbnRlciDigJQgY29tbWl0LiBRdWVyeSBwZXJzaXN0cyBmb3Igbi9OLiAqL1xuICBvbkNsb3NlOiAobGFzdFF1ZXJ5OiBzdHJpbmcpID0+IHZvaWQ7XG4gIC8qKiBFc2MvY3RybCtjL2N0cmwrZyDigJQgdW5kbyB0byBwcmUtLyBzdGF0ZS4gKi9cbiAgb25DYW5jZWw6ICgpID0+IHZvaWQ7XG4gIHNldEhpZ2hsaWdodDogKHF1ZXJ5OiBzdHJpbmcpID0+IHZvaWQ7XG4gIC8vIFNlZWQgd2l0aCB0aGUgcHJldmlvdXMgcXVlcnkgKGxlc3M6IC8gc2hvd3MgbGFzdCBwYXR0ZXJuKS4gTW91bnQtZmlyZVxuICAvLyBvZiB0aGUgZWZmZWN0IHJlLXNjYW5zIHdpdGggdGhlIHNhbWUgcXVlcnkg4oCUIGlkZW1wb3RlbnQgKHNhbWUgbWF0Y2hlcyxcbiAgLy8gbmVhcmVzdC1wdHIsIHNhbWUgaGlnaGxpZ2h0cykuIFVzZXIgY2FuIGVkaXQgb3IgY2xlYXIuXG4gIGluaXRpYWxRdWVyeTogc3RyaW5nO1xufSk6IFJlYWN0LlJlYWN0Tm9kZSB7XG4gIGNvbnN0IHtcbiAgICBxdWVyeSxcbiAgICBjdXJzb3JPZmZzZXRcbiAgfSA9IHVzZVNlYXJjaElucHV0KHtcbiAgICBpc0FjdGl2ZTogdHJ1ZSxcbiAgICBpbml0aWFsUXVlcnksXG4gICAgb25FeGl0OiAoKSA9PiBvbkNsb3NlKHF1ZXJ5KSxcbiAgICBvbkNhbmNlbFxuICB9KTtcbiAgLy8gSW5kZXggd2FybS11cCBydW5zIGJlZm9yZSB0aGUgcXVlcnkgZWZmZWN0IHNvIGl0IG1lYXN1cmVzIHRoZSByZWFsXG4gIC8vIGNvc3Qg4oCUIG90aGVyd2lzZSBzZXRTZWFyY2hRdWVyeSBmaWxscyB0aGUgY2FjaGUgZmlyc3QgYW5kIHdhcm1cbiAgLy8gcmVwb3J0cyB+MG1zIHdoaWxlIHRoZSB1c2VyIGZlbHQgdGhlIGFjdHVhbCBsYWcuXG4gIC8vIEZpcnN0IC8gaW4gYSB0cmFuc2NyaXB0IHNlc3Npb24gcGF5cyB0aGUgZXh0cmFjdFNlYXJjaFRleHQgY29zdC5cbiAgLy8gU3Vic2VxdWVudCAvIHJldHVybiAwIGltbWVkaWF0ZWx5IChpbmRleFdhcm1lZCByZWYgaW4gVk1MKS5cbiAgLy8gVHJhbnNjcmlwdCBpcyBmcm96ZW4gYXQgY3RybCtvIHNvIHRoZSBjYWNoZSBzdGF5cyB2YWxpZC5cbiAgLy8gSW5pdGlhbCAnYnVpbGRpbmcnIHNvIHdhcm1Eb25lIGlzIGZhbHNlIG9uIG1vdW50IOKAlCB0aGUgW3F1ZXJ5XSBlZmZlY3RcbiAgLy8gd2FpdHMgZm9yIHRoZSB3YXJtIGVmZmVjdCdzIGZpcnN0IHJlc29sdmUgaW5zdGVhZCBvZiByYWNpbmcgaXQuIFdpdGhcbiAgLy8gbnVsbCBpbml0aWFsLCB3YXJtRG9uZSB3b3VsZCBiZSB0cnVlIG9uIG1vdW50IOKGkiBbcXVlcnldIGZpcmVzIOKGklxuICAvLyBzZXRTZWFyY2hRdWVyeSBmaWxscyBjYWNoZSDihpIgd2FybSByZXBvcnRzIH4wbXMgd2hpbGUgdGhlIHVzZXIgZmVsdFxuICAvLyB0aGUgcmVhbCBsYWcuXG4gIGNvbnN0IFtpbmRleFN0YXR1cywgc2V0SW5kZXhTdGF0dXNdID0gUmVhY3QudXNlU3RhdGU8J2J1aWxkaW5nJyB8IHtcbiAgICBtczogbnVtYmVyO1xuICB9IHwgbnVsbD4oJ2J1aWxkaW5nJyk7XG4gIFJlYWN0LnVzZUVmZmVjdCgoKSA9PiB7XG4gICAgbGV0IGFsaXZlID0gdHJ1ZTtcbiAgICBjb25zdCB3YXJtID0ganVtcFJlZi5jdXJyZW50Py53YXJtU2VhcmNoSW5kZXg7XG4gICAgaWYgKCF3YXJtKSB7XG4gICAgICBzZXRJbmRleFN0YXR1cyhudWxsKTsgLy8gVk1MIG5vdCBtb3VudGVkIHlldCDigJQgcmFyZSwgc2tpcCBpbmRpY2F0b3JcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgc2V0SW5kZXhTdGF0dXMoJ2J1aWxkaW5nJyk7XG4gICAgd2FybSgpLnRoZW4obXMgPT4ge1xuICAgICAgaWYgKCFhbGl2ZSkgcmV0dXJuO1xuICAgICAgLy8gPDIwbXMgPSBpbXBlcmNlcHRpYmxlLiBObyBwb2ludCBzaG93aW5nIFwiaW5kZXhlZCBpbiAzbXNcIi5cbiAgICAgIGlmIChtcyA8IDIwKSB7XG4gICAgICAgIHNldEluZGV4U3RhdHVzKG51bGwpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgc2V0SW5kZXhTdGF0dXMoe1xuICAgICAgICAgIG1zXG4gICAgICAgIH0pO1xuICAgICAgICBzZXRUaW1lb3V0KCgpID0+IGFsaXZlICYmIHNldEluZGV4U3RhdHVzKG51bGwpLCAyMDAwKTtcbiAgICAgIH1cbiAgICB9KTtcbiAgICByZXR1cm4gKCkgPT4ge1xuICAgICAgYWxpdmUgPSBmYWxzZTtcbiAgICB9O1xuICAgIC8vIGVzbGludC1kaXNhYmxlLW5leHQtbGluZSByZWFjdC1ob29rcy9leGhhdXN0aXZlLWRlcHNcbiAgfSwgW10pOyAvLyBtb3VudC1vbmx5OiBiYXIgb3BlbnMgb25jZSBwZXIgL1xuICAvLyBHYXRlIHRoZSBxdWVyeSBlZmZlY3Qgb24gd2FybSBjb21wbGV0aW9uLiBzZXRIaWdobGlnaHQgc3RheXMgaW5zdGFudFxuICAvLyAoc2NyZWVuLXNwYWNlIG92ZXJsYXksIG5vIGluZGV4aW5nKS4gc2V0U2VhcmNoUXVlcnkgKHRoZSBzY2FuKSB3YWl0cy5cbiAgY29uc3Qgd2FybURvbmUgPSBpbmRleFN0YXR1cyAhPT0gJ2J1aWxkaW5nJztcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBpZiAoIXdhcm1Eb25lKSByZXR1cm47XG4gICAganVtcFJlZi5jdXJyZW50Py5zZXRTZWFyY2hRdWVyeShxdWVyeSk7XG4gICAgc2V0SGlnaGxpZ2h0KHF1ZXJ5KTtcbiAgICAvLyBlc2xpbnQtZGlzYWJsZS1uZXh0LWxpbmUgcmVhY3QtaG9va3MvZXhoYXVzdGl2ZS1kZXBzXG4gIH0sIFtxdWVyeSwgd2FybURvbmVdKTtcbiAgY29uc3Qgb2ZmID0gY3Vyc29yT2Zmc2V0O1xuICBjb25zdCBjdXJzb3JDaGFyID0gb2ZmIDwgcXVlcnkubGVuZ3RoID8gcXVlcnlbb2ZmXSA6ICcgJztcbiAgcmV0dXJuIDxCb3ggYm9yZGVyVG9wRGltQ29sb3IgYm9yZGVyQm90dG9tPXtmYWxzZX0gYm9yZGVyTGVmdD17ZmFsc2V9IGJvcmRlclJpZ2h0PXtmYWxzZX0gYm9yZGVyU3R5bGU9XCJzaW5nbGVcIiBtYXJnaW5Ub3A9ezF9IHBhZGRpbmdMZWZ0PXsyfSB3aWR0aD1cIjEwMCVcIlxuICAvLyBhcHBseVNlYXJjaEhpZ2hsaWdodCBzY2FucyB0aGUgd2hvbGUgc2NyZWVuIGJ1ZmZlci4gVGhlIHF1ZXJ5XG4gIC8vIHRleHQgcmVuZGVyZWQgaGVyZSBJUyBvbiBzY3JlZW4g4oCUIC9mb28gbWF0Y2hlcyBpdHMgb3duICdmb28nIGluXG4gIC8vIHRoZSBiYXIuIFdpdGggbm8gY29udGVudCBtYXRjaGVzIHRoYXQncyB0aGUgT05MWSB2aXNpYmxlIG1hdGNoIOKGklxuICAvLyBnZXRzIENVUlJFTlQg4oaSIHVuZGVybGluZWQuIG5vU2VsZWN0IG1ha2VzIHNlYXJjaEhpZ2hsaWdodC50czo3NlxuICAvLyBza2lwIHRoZXNlIGNlbGxzIChzYW1lIGV4Y2x1c2lvbiBhcyBndXR0ZXJzKS4gWW91IGNhbid0IHRleHQtXG4gIC8vIHNlbGVjdCB0aGUgYmFyIGVpdGhlcjsgaXQncyB0cmFuc2llbnQgY2hyb21lLCBmaW5lLlxuICBub1NlbGVjdD5cbiAgICAgIDxUZXh0Pi88L1RleHQ+XG4gICAgICA8VGV4dD57cXVlcnkuc2xpY2UoMCwgb2ZmKX08L1RleHQ+XG4gICAgICA8VGV4dCBpbnZlcnNlPntjdXJzb3JDaGFyfTwvVGV4dD5cbiAgICAgIHtvZmYgPCBxdWVyeS5sZW5ndGggJiYgPFRleHQ+e3F1ZXJ5LnNsaWNlKG9mZiArIDEpfTwvVGV4dD59XG4gICAgICA8Qm94IGZsZXhHcm93PXsxfSAvPlxuICAgICAge2luZGV4U3RhdHVzID09PSAnYnVpbGRpbmcnID8gPFRleHQgZGltQ29sb3I+aW5kZXhpbmfigKYgPC9UZXh0PiA6IGluZGV4U3RhdHVzID8gPFRleHQgZGltQ29sb3I+aW5kZXhlZCBpbiB7aW5kZXhTdGF0dXMubXN9bXMgPC9UZXh0PiA6IGNvdW50ID09PSAwICYmIHF1ZXJ5ID8gPFRleHQgY29sb3I9XCJlcnJvclwiPm5vIG1hdGNoZXMgPC9UZXh0PiA6IGNvdW50ID4gMCA/XG4gICAgLy8gRW5naW5lLWNvdW50ZWQgKGluZGV4T2Ygb24gZXh0cmFjdFNlYXJjaFRleHQpLiBNYXkgZHJpZnQgZnJvbVxuICAgIC8vIHJlbmRlci1jb3VudCBmb3IgZ2hvc3QvcGhhbnRvbSBtZXNzYWdlcyDigJQgYmFkZ2UgaXMgYSByb3VnaFxuICAgIC8vIGxvY2F0aW9uIGhpbnQuIHNjYW5FbGVtZW50IGdpdmVzIGV4YWN0IHBlci1tZXNzYWdlIHBvc2l0aW9uc1xuICAgIC8vIGJ1dCBjb3VudGluZyBBTEwgd291bGQgY29zdCB+MS0zbXMgw5cgbWF0Y2hlZC1tZXNzYWdlcy5cbiAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICB7Y3VycmVudH0ve2NvdW50fVxuICAgICAgICAgIHsnICAnfVxuICAgICAgICA8L1RleHQ+IDogbnVsbH1cbiAgICA8L0JveD47XG59XG5jb25zdCBUSVRMRV9BTklNQVRJT05fRlJBTUVTID0gWyfioIInLCAn4qCQJ107XG5jb25zdCBUSVRMRV9TVEFUSUNfUFJFRklYID0gJ+Kcsyc7XG5jb25zdCBUSVRMRV9BTklNQVRJT05fSU5URVJWQUxfTVMgPSA5NjA7XG5cbi8qKlxuICogU2V0cyB0aGUgdGVybWluYWwgdGFiIHRpdGxlLCB3aXRoIGFuIGFuaW1hdGVkIHByZWZpeCBnbHlwaCB3aGlsZSBhIHF1ZXJ5XG4gKiBpcyBydW5uaW5nLiBJc29sYXRlZCBmcm9tIFJFUEwgc28gdGhlIDk2MG1zIGFuaW1hdGlvbiB0aWNrIHJlLXJlbmRlcnMgb25seVxuICogdGhpcyBsZWFmIGNvbXBvbmVudCAod2hpY2ggcmV0dXJucyBudWxsIOKAlCBwdXJlIHNpZGUtZWZmZWN0KSBpbnN0ZWFkIG9mIHRoZVxuICogZW50aXJlIFJFUEwgdHJlZS4gQmVmb3JlIGV4dHJhY3Rpb24sIHRoZSB0aWNrIHdhcyB+MSBSRVBMIHJlbmRlci9zZWMgZm9yXG4gKiB0aGUgZHVyYXRpb24gb2YgZXZlcnkgdHVybiwgZHJhZ2dpbmcgUHJvbXB0SW5wdXQgYW5kIGZyaWVuZHMgYWxvbmcuXG4gKi9cbmZ1bmN0aW9uIEFuaW1hdGVkVGVybWluYWxUaXRsZSh0MCkge1xuICBjb25zdCAkID0gX2MoNik7XG4gIGNvbnN0IHtcbiAgICBpc0FuaW1hdGluZyxcbiAgICB0aXRsZSxcbiAgICBkaXNhYmxlZCxcbiAgICBub1ByZWZpeFxuICB9ID0gdDA7XG4gIGNvbnN0IHRlcm1pbmFsRm9jdXNlZCA9IHVzZVRlcm1pbmFsRm9jdXMoKTtcbiAgY29uc3QgW2ZyYW1lLCBzZXRGcmFtZV0gPSB1c2VTdGF0ZSgwKTtcbiAgbGV0IHQxO1xuICBsZXQgdDI7XG4gIGlmICgkWzBdICE9PSBkaXNhYmxlZCB8fCAkWzFdICE9PSBpc0FuaW1hdGluZyB8fCAkWzJdICE9PSBub1ByZWZpeCB8fCAkWzNdICE9PSB0ZXJtaW5hbEZvY3VzZWQpIHtcbiAgICB0MSA9ICgpID0+IHtcbiAgICAgIGlmIChkaXNhYmxlZCB8fCBub1ByZWZpeCB8fCAhaXNBbmltYXRpbmcgfHwgIXRlcm1pbmFsRm9jdXNlZCkge1xuICAgICAgICByZXR1cm47XG4gICAgICB9XG4gICAgICBjb25zdCBpbnRlcnZhbCA9IHNldEludGVydmFsKF90ZW1wMiwgVElUTEVfQU5JTUFUSU9OX0lOVEVSVkFMX01TLCBzZXRGcmFtZSk7XG4gICAgICByZXR1cm4gKCkgPT4gY2xlYXJJbnRlcnZhbChpbnRlcnZhbCk7XG4gICAgfTtcbiAgICB0MiA9IFtkaXNhYmxlZCwgbm9QcmVmaXgsIGlzQW5pbWF0aW5nLCB0ZXJtaW5hbEZvY3VzZWRdO1xuICAgICRbMF0gPSBkaXNhYmxlZDtcbiAgICAkWzFdID0gaXNBbmltYXRpbmc7XG4gICAgJFsyXSA9IG5vUHJlZml4O1xuICAgICRbM10gPSB0ZXJtaW5hbEZvY3VzZWQ7XG4gICAgJFs0XSA9IHQxO1xuICAgICRbNV0gPSB0MjtcbiAgfSBlbHNlIHtcbiAgICB0MSA9ICRbNF07XG4gICAgdDIgPSAkWzVdO1xuICB9XG4gIHVzZUVmZmVjdCh0MSwgdDIpO1xuICBjb25zdCBwcmVmaXggPSBpc0FuaW1hdGluZyA/IFRJVExFX0FOSU1BVElPTl9GUkFNRVNbZnJhbWVdID8/IFRJVExFX1NUQVRJQ19QUkVGSVggOiBUSVRMRV9TVEFUSUNfUFJFRklYO1xuICB1c2VUZXJtaW5hbFRpdGxlKGRpc2FibGVkID8gbnVsbCA6IG5vUHJlZml4ID8gdGl0bGUgOiBgJHtwcmVmaXh9ICR7dGl0bGV9YCk7XG4gIHJldHVybiBudWxsO1xufVxuZnVuY3Rpb24gX3RlbXAyKHNldEZyYW1lXzApIHtcbiAgcmV0dXJuIHNldEZyYW1lXzAoX3RlbXApO1xufVxuZnVuY3Rpb24gX3RlbXAoZikge1xuICByZXR1cm4gKGYgKyAxKSAlIFRJVExFX0FOSU1BVElPTl9GUkFNRVMubGVuZ3RoO1xufVxudHlwZSBSZXBsUnVudGltZUJvdW5kYXJ5U3RhdGUgPSB7XG4gIGVycm9yOiBFcnJvciB8IG51bGw7XG59O1xuY2xhc3MgUmVwbFJ1bnRpbWVCb3VuZGFyeSBleHRlbmRzIFJlYWN0LkNvbXBvbmVudDx7XG4gIGNoaWxkcmVuOiBSZWFjdC5SZWFjdE5vZGU7XG59LCBSZXBsUnVudGltZUJvdW5kYXJ5U3RhdGU+IHtcbiAgb3ZlcnJpZGUgc3RhdGU6IFJlcGxSdW50aW1lQm91bmRhcnlTdGF0ZSA9IHtcbiAgICBlcnJvcjogbnVsbFxuICB9O1xuICBzdGF0aWMgb3ZlcnJpZGUgZ2V0RGVyaXZlZFN0YXRlRnJvbUVycm9yKGVycm9yOiBFcnJvcik6IFJlcGxSdW50aW1lQm91bmRhcnlTdGF0ZSB7XG4gICAgcmV0dXJuIHtcbiAgICAgIGVycm9yXG4gICAgfTtcbiAgfVxuICBvdmVycmlkZSBjb21wb25lbnREaWRDYXRjaChlcnJvcjogRXJyb3IpOiB2b2lkIHtcbiAgICBjb25zdCBtZXNzYWdlID0gZXJyb3I/LnN0YWNrID8/IGVycm9yPy5tZXNzYWdlID8/IFN0cmluZyhlcnJvcik7XG4gICAgbG9nRm9yRGVidWdnaW5nKGBbUkVQTDpib3VuZGFyeV0gJHttZXNzYWdlfWAsIHtcbiAgICAgIGxldmVsOiAnZXJyb3InXG4gICAgfSk7XG4gICAgbG9nRXJyb3IoZXJyb3IpO1xuICB9XG4gIG92ZXJyaWRlIHJlbmRlcigpOiBSZWFjdC5SZWFjdE5vZGUge1xuICAgIGlmICghdGhpcy5zdGF0ZS5lcnJvcikge1xuICAgICAgcmV0dXJuIHRoaXMucHJvcHMuY2hpbGRyZW47XG4gICAgfVxuICAgIHJldHVybiA8Qm94IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIiBwYWRkaW5nWD17MX0gcGFkZGluZ1k9ezF9PlxuICAgICAgICA8VGV4dCBjb2xvcj1cIndhcm5pbmdcIj5SRVBMIGVudGVyZWQgcmVzdG9yZWQgZmFsbGJhY2sgbW9kZS48L1RleHQ+XG4gICAgICAgIDxUZXh0IGRpbUNvbG9yPnt0aGlzLnN0YXRlLmVycm9yLm1lc3NhZ2UgfHwgU3RyaW5nKHRoaXMuc3RhdGUuZXJyb3IpfTwvVGV4dD5cbiAgICAgICAgPFRleHQgZGltQ29sb3I+VGhlIG1haW4gc2NyZWVuIHN1YnRyZWUgZmFpbGVkIGR1cmluZyBzdGFydHVwLiBUaGlzIHNlc3Npb24gc3RheXMgb3BlbiBzbyBtaXNzaW5nIG1vZHVsZXMgY2FuIGJlIHJlc3RvcmVkIGluY3JlbWVudGFsbHkuPC9UZXh0PlxuICAgICAgPC9Cb3g+O1xuICB9XG59XG5leHBvcnQgdHlwZSBQcm9wcyA9IHtcbiAgY29tbWFuZHM6IENvbW1hbmRbXTtcbiAgZGVidWc6IGJvb2xlYW47XG4gIGluaXRpYWxUb29sczogVG9vbFtdO1xuICAvLyBJbml0aWFsIG1lc3NhZ2VzIHRvIHBvcHVsYXRlIHRoZSBSRVBMIHdpdGhcbiAgaW5pdGlhbE1lc3NhZ2VzPzogTWVzc2FnZVR5cGVbXTtcbiAgLy8gRGVmZXJyZWQgaG9vayBtZXNzYWdlcyBwcm9taXNlIOKAlCBSRVBMIHJlbmRlcnMgaW1tZWRpYXRlbHkgYW5kIGluamVjdHNcbiAgLy8gaG9vayBtZXNzYWdlcyB3aGVuIHRoZXkgcmVzb2x2ZS4gQXdhaXRlZCBiZWZvcmUgdGhlIGZpcnN0IEFQSSBjYWxsLlxuICBwZW5kaW5nSG9va01lc3NhZ2VzPzogUHJvbWlzZTxIb29rUmVzdWx0TWVzc2FnZVtdPjtcbiAgaW5pdGlhbEZpbGVIaXN0b3J5U25hcHNob3RzPzogRmlsZUhpc3RvcnlTbmFwc2hvdFtdO1xuICAvLyBDb250ZW50LXJlcGxhY2VtZW50IHJlY29yZHMgZnJvbSBhIHJlc3VtZWQgc2Vzc2lvbidzIHRyYW5zY3JpcHQg4oCUIHVzZWQgdG9cbiAgLy8gcmVjb25zdHJ1Y3QgY29udGVudFJlcGxhY2VtZW50U3RhdGUgc28gdGhlIHNhbWUgcmVzdWx0cyBhcmUgcmUtcmVwbGFjZWRcbiAgaW5pdGlhbENvbnRlbnRSZXBsYWNlbWVudHM/OiBDb250ZW50UmVwbGFjZW1lbnRSZWNvcmRbXTtcbiAgLy8gSW5pdGlhbCBhZ2VudCBjb250ZXh0IGZvciBzZXNzaW9uIHJlc3VtZSAobmFtZS9jb2xvciBzZXQgdmlhIC9yZW5hbWUgb3IgL2NvbG9yKVxuICBpbml0aWFsQWdlbnROYW1lPzogc3RyaW5nO1xuICBpbml0aWFsQWdlbnRDb2xvcj86IEFnZW50Q29sb3JOYW1lO1xuICBtY3BDbGllbnRzPzogTUNQU2VydmVyQ29ubmVjdGlvbltdO1xuICBkeW5hbWljTWNwQ29uZmlnPzogUmVjb3JkPHN0cmluZywgU2NvcGVkTWNwU2VydmVyQ29uZmlnPjtcbiAgYXV0b0Nvbm5lY3RJZGVGbGFnPzogYm9vbGVhbjtcbiAgc3RyaWN0TWNwQ29uZmlnPzogYm9vbGVhbjtcbiAgc3lzdGVtUHJvbXB0Pzogc3RyaW5nO1xuICBhcHBlbmRTeXN0ZW1Qcm9tcHQ/OiBzdHJpbmc7XG4gIC8vIE9wdGlvbmFsIGNhbGxiYWNrIGludm9rZWQgYmVmb3JlIHF1ZXJ5IGV4ZWN1dGlvblxuICAvLyBDYWxsZWQgYWZ0ZXIgdXNlciBtZXNzYWdlIGlzIGFkZGVkIHRvIGNvbnZlcnNhdGlvbiBidXQgYmVmb3JlIEFQSSBjYWxsXG4gIC8vIFJldHVybiBmYWxzZSB0byBwcmV2ZW50IHF1ZXJ5IGV4ZWN1dGlvblxuICBvbkJlZm9yZVF1ZXJ5PzogKGlucHV0OiBzdHJpbmcsIG5ld01lc3NhZ2VzOiBNZXNzYWdlVHlwZVtdKSA9PiBQcm9taXNlPGJvb2xlYW4+O1xuICAvLyBPcHRpb25hbCBjYWxsYmFjayB3aGVuIGEgdHVybiBjb21wbGV0ZXMgKG1vZGVsIGZpbmlzaGVzIHJlc3BvbmRpbmcpXG4gIG9uVHVybkNvbXBsZXRlPzogKG1lc3NhZ2VzOiBNZXNzYWdlVHlwZVtdKSA9PiB2b2lkIHwgUHJvbWlzZTx2b2lkPjtcbiAgLy8gV2hlbiB0cnVlLCBkaXNhYmxlcyBSRVBMIGlucHV0IChoaWRlcyBwcm9tcHQgYW5kIHByZXZlbnRzIG1lc3NhZ2Ugc2VsZWN0b3IpXG4gIGRpc2FibGVkPzogYm9vbGVhbjtcbiAgLy8gT3B0aW9uYWwgYWdlbnQgZGVmaW5pdGlvbiB0byB1c2UgZm9yIHRoZSBtYWluIHRocmVhZFxuICBtYWluVGhyZWFkQWdlbnREZWZpbml0aW9uPzogQWdlbnREZWZpbml0aW9uO1xuICAvLyBXaGVuIHRydWUsIGRpc2FibGVzIGFsbCBzbGFzaCBjb21tYW5kc1xuICBkaXNhYmxlU2xhc2hDb21tYW5kcz86IGJvb2xlYW47XG4gIC8vIFRhc2sgbGlzdCBpZDogd2hlbiBzZXQsIGVuYWJsZXMgdGFza3MgbW9kZSB0aGF0IHdhdGNoZXMgYSB0YXNrIGxpc3QgYW5kIGF1dG8tcHJvY2Vzc2VzIHRhc2tzLlxuICB0YXNrTGlzdElkPzogc3RyaW5nO1xuICAvLyBSZW1vdGUgc2Vzc2lvbiBjb25maWcgZm9yIC0tcmVtb3RlIG1vZGUgKHVzZXMgQ0NSIGFzIGV4ZWN1dGlvbiBlbmdpbmUpXG4gIHJlbW90ZVNlc3Npb25Db25maWc/OiBSZW1vdGVTZXNzaW9uQ29uZmlnO1xuICAvLyBEaXJlY3QgY29ubmVjdCBjb25maWcgZm9yIGBjbGF1ZGUgY29ubmVjdGAgbW9kZSAoY29ubmVjdHMgdG8gYSBjbGF1ZGUgc2VydmVyKVxuICBkaXJlY3RDb25uZWN0Q29uZmlnPzogRGlyZWN0Q29ubmVjdENvbmZpZztcbiAgLy8gU1NIIHNlc3Npb24gZm9yIGBjbGF1ZGUgc3NoYCBtb2RlIChsb2NhbCBSRVBMLCByZW1vdGUgdG9vbHMgb3ZlciBzc2gpXG4gIHNzaFNlc3Npb24/OiBTU0hTZXNzaW9uO1xuICAvLyBUaGlua2luZyBjb25maWd1cmF0aW9uIHRvIHVzZSB3aGVuIHRoaW5raW5nIGlzIGVuYWJsZWRcbiAgdGhpbmtpbmdDb25maWc6IFRoaW5raW5nQ29uZmlnO1xufTtcbmV4cG9ydCB0eXBlIFNjcmVlbiA9ICdwcm9tcHQnIHwgJ3RyYW5zY3JpcHQnO1xuZXhwb3J0IGZ1bmN0aW9uIFJFUEwoe1xuICBjb21tYW5kczogaW5pdGlhbENvbW1hbmRzLFxuICBkZWJ1ZyxcbiAgaW5pdGlhbFRvb2xzLFxuICBpbml0aWFsTWVzc2FnZXMsXG4gIHBlbmRpbmdIb29rTWVzc2FnZXMsXG4gIGluaXRpYWxGaWxlSGlzdG9yeVNuYXBzaG90cyxcbiAgaW5pdGlhbENvbnRlbnRSZXBsYWNlbWVudHMsXG4gIGluaXRpYWxBZ2VudE5hbWUsXG4gIGluaXRpYWxBZ2VudENvbG9yLFxuICBtY3BDbGllbnRzOiBpbml0aWFsTWNwQ2xpZW50cyxcbiAgZHluYW1pY01jcENvbmZpZzogaW5pdGlhbER5bmFtaWNNY3BDb25maWcsXG4gIGF1dG9Db25uZWN0SWRlRmxhZyxcbiAgc3RyaWN0TWNwQ29uZmlnID0gZmFsc2UsXG4gIHN5c3RlbVByb21wdDogY3VzdG9tU3lzdGVtUHJvbXB0LFxuICBhcHBlbmRTeXN0ZW1Qcm9tcHQsXG4gIG9uQmVmb3JlUXVlcnksXG4gIG9uVHVybkNvbXBsZXRlLFxuICBkaXNhYmxlZCA9IGZhbHNlLFxuICBtYWluVGhyZWFkQWdlbnREZWZpbml0aW9uOiBpbml0aWFsTWFpblRocmVhZEFnZW50RGVmaW5pdGlvbixcbiAgZGlzYWJsZVNsYXNoQ29tbWFuZHMgPSBmYWxzZSxcbiAgdGFza0xpc3RJZCxcbiAgcmVtb3RlU2Vzc2lvbkNvbmZpZyxcbiAgZGlyZWN0Q29ubmVjdENvbmZpZyxcbiAgc3NoU2Vzc2lvbixcbiAgdGhpbmtpbmdDb25maWdcbn06IFByb3BzKTogUmVhY3QuUmVhY3ROb2RlIHtcbiAgY29uc3QgaXNSZW1vdGVTZXNzaW9uID0gISFyZW1vdGVTZXNzaW9uQ29uZmlnO1xuXG4gIC8vIEVudi12YXIgZ2F0ZXMgaG9pc3RlZCB0byBtb3VudC10aW1lIOKAlCBpc0VudlRydXRoeSBkb2VzIHRvTG93ZXJDYXNlK3RyaW0rXG4gIC8vIGluY2x1ZGVzLCBhbmQgdGhlc2Ugd2VyZSBvbiB0aGUgcmVuZGVyIHBhdGggKGhvdCBkdXJpbmcgUGFnZVVwIHNwYW0pLlxuICBjb25zdCB0aXRsZURpc2FibGVkID0gdXNlTWVtbygoKSA9PiBpc0VudlRydXRoeShwcm9jZXNzLmVudi5DTEFVREVfQ09ERV9ESVNBQkxFX1RFUk1JTkFMX1RJVExFKSwgW10pO1xuICBjb25zdCBtb3JlUmlnaHRFbmFibGVkID0gdXNlTWVtbygoKSA9PiBmYWxzZSwgW10pO1xuICBjb25zdCBkaXNhYmxlVmlydHVhbFNjcm9sbCA9IHVzZU1lbW8oKCkgPT4gaXNFbnZUcnV0aHkocHJvY2Vzcy5lbnYuQ0xBVURFX0NPREVfRElTQUJMRV9WSVJUVUFMX1NDUk9MTCksIFtdKTtcbiAgY29uc3QgZGlzYWJsZU1lc3NhZ2VBY3Rpb25zID0gZmVhdHVyZSgnTUVTU0FHRV9BQ1RJT05TJykgP1xuICAvLyBiaW9tZS1pZ25vcmUgbGludC9jb3JyZWN0bmVzcy91c2VIb29rQXRUb3BMZXZlbDogZmVhdHVyZSgpIGlzIGEgY29tcGlsZS10aW1lIGNvbnN0YW50XG4gIHVzZU1lbW8oKCkgPT4gaXNFbnZUcnV0aHkocHJvY2Vzcy5lbnYuQ0xBVURFX0NPREVfRElTQUJMRV9NRVNTQUdFX0FDVElPTlMpLCBbXSkgOiBmYWxzZTtcblxuICAvLyBMb2cgUkVQTCBtb3VudC91bm1vdW50IGxpZmVjeWNsZVxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGxvZ0ZvckRlYnVnZ2luZyhgW1JFUEw6bW91bnRdIFJFUEwgbW91bnRlZCwgZGlzYWJsZWQ9JHtkaXNhYmxlZH1gKTtcbiAgICByZXR1cm4gKCkgPT4gbG9nRm9yRGVidWdnaW5nKGBbUkVQTDp1bm1vdW50XSBSRVBMIHVubW91bnRpbmdgKTtcbiAgfSwgW2Rpc2FibGVkXSk7XG5cbiAgLy8gQWdlbnQgZGVmaW5pdGlvbiBpcyBzdGF0ZSBzbyAvcmVzdW1lIGNhbiB1cGRhdGUgaXQgbWlkLXNlc3Npb25cbiAgY29uc3QgW21haW5UaHJlYWRBZ2VudERlZmluaXRpb24sIHNldE1haW5UaHJlYWRBZ2VudERlZmluaXRpb25dID0gdXNlU3RhdGUoaW5pdGlhbE1haW5UaHJlYWRBZ2VudERlZmluaXRpb24pO1xuICBjb25zdCB0b29sUGVybWlzc2lvbkNvbnRleHQgPSB1c2VBcHBTdGF0ZShzID0+IHMudG9vbFBlcm1pc3Npb25Db250ZXh0KTtcbiAgY29uc3QgdmVyYm9zZSA9IHVzZUFwcFN0YXRlKHMgPT4gcy52ZXJib3NlKTtcbiAgY29uc3QgbWNwID0gdXNlQXBwU3RhdGUocyA9PiBzLm1jcCk7XG4gIGNvbnN0IHBsdWdpbnMgPSB1c2VBcHBTdGF0ZShzID0+IHMucGx1Z2lucyk7XG4gIGNvbnN0IGFnZW50RGVmaW5pdGlvbnMgPSB1c2VBcHBTdGF0ZShzID0+IHMuYWdlbnREZWZpbml0aW9ucyk7XG4gIGNvbnN0IGZpbGVIaXN0b3J5ID0gdXNlQXBwU3RhdGUocyA9PiBzLmZpbGVIaXN0b3J5KTtcbiAgY29uc3QgaW5pdGlhbE1lc3NhZ2UgPSB1c2VBcHBTdGF0ZShzID0+IHMuaW5pdGlhbE1lc3NhZ2UpO1xuICBjb25zdCBxdWV1ZWRDb21tYW5kcyA9IHVzZUNvbW1hbmRRdWV1ZSgpO1xuICAvLyBmZWF0dXJlKCkgaXMgYSBidWlsZC10aW1lIGNvbnN0YW50IOKAlCBkZWFkIGNvZGUgZWxpbWluYXRpb24gcmVtb3ZlcyB0aGUgaG9va1xuICAvLyBjYWxsIGVudGlyZWx5IGluIGV4dGVybmFsIGJ1aWxkcywgc28gdGhpcyBpcyBzYWZlIGRlc3BpdGUgbG9va2luZyBjb25kaXRpb25hbC5cbiAgLy8gVGhlc2UgZmllbGRzIGNvbnRhaW4gZXhjbHVkZWQgc3RyaW5ncyB0aGF0IG11c3Qgbm90IGFwcGVhciBpbiBleHRlcm5hbCBidWlsZHMuXG4gIGNvbnN0IHNwaW5uZXJUaXAgPSB1c2VBcHBTdGF0ZShzID0+IHMuc3Bpbm5lclRpcCk7XG4gIGNvbnN0IHNob3dFeHBhbmRlZFRvZG9zID0gdXNlQXBwU3RhdGUocyA9PiBzLmV4cGFuZGVkVmlldykgPT09ICd0YXNrcyc7XG4gIGNvbnN0IHBlbmRpbmdXb3JrZXJSZXF1ZXN0ID0gdXNlQXBwU3RhdGUocyA9PiBzLnBlbmRpbmdXb3JrZXJSZXF1ZXN0KTtcbiAgY29uc3QgcGVuZGluZ1NhbmRib3hSZXF1ZXN0ID0gdXNlQXBwU3RhdGUocyA9PiBzLnBlbmRpbmdTYW5kYm94UmVxdWVzdCk7XG4gIGNvbnN0IHRlYW1Db250ZXh0ID0gdXNlQXBwU3RhdGUocyA9PiBzLnRlYW1Db250ZXh0KTtcbiAgY29uc3QgdGFza3MgPSB1c2VBcHBTdGF0ZShzID0+IHMudGFza3MpO1xuICBjb25zdCB3b3JrZXJTYW5kYm94UGVybWlzc2lvbnMgPSB1c2VBcHBTdGF0ZShzID0+IHMud29ya2VyU2FuZGJveFBlcm1pc3Npb25zKTtcbiAgY29uc3QgZWxpY2l0YXRpb24gPSB1c2VBcHBTdGF0ZShzID0+IHMuZWxpY2l0YXRpb24pO1xuICBjb25zdCB1bHRyYXBsYW5QZW5kaW5nQ2hvaWNlID0gdXNlQXBwU3RhdGUocyA9PiBzLnVsdHJhcGxhblBlbmRpbmdDaG9pY2UpO1xuICBjb25zdCB1bHRyYXBsYW5MYXVuY2hQZW5kaW5nID0gdXNlQXBwU3RhdGUocyA9PiBzLnVsdHJhcGxhbkxhdW5jaFBlbmRpbmcpO1xuICBjb25zdCB2aWV3aW5nQWdlbnRUYXNrSWQgPSB1c2VBcHBTdGF0ZShzID0+IHMudmlld2luZ0FnZW50VGFza0lkKTtcbiAgY29uc3Qgc2V0QXBwU3RhdGUgPSB1c2VTZXRBcHBTdGF0ZSgpO1xuXG4gIC8vIEJvb3RzdHJhcDogcmV0YWluZWQgbG9jYWxfYWdlbnQgdGhhdCBoYXNuJ3QgbG9hZGVkIGRpc2sgeWV0IOKGkiByZWFkXG4gIC8vIHNpZGVjaGFpbiBKU09OTCBhbmQgVVVJRC1tZXJnZSB3aXRoIHdoYXRldmVyIHN0cmVhbSBoYXMgYXBwZW5kZWQgc28gZmFyLlxuICAvLyBTdHJlYW0gYXBwZW5kcyBpbW1lZGlhdGVseSBvbiByZXRhaW4gKG5vIGRlZmVyKTsgYm9vdHN0cmFwIGZpbGxzIHRoZVxuICAvLyBwcmVmaXguIERpc2std3JpdGUtYmVmb3JlLXlpZWxkIG1lYW5zIGxpdmUgaXMgYWx3YXlzIGEgc3VmZml4IG9mIGRpc2suXG4gIGNvbnN0IHZpZXdlZExvY2FsQWdlbnQgPSB2aWV3aW5nQWdlbnRUYXNrSWQgPyB0YXNrc1t2aWV3aW5nQWdlbnRUYXNrSWRdIDogdW5kZWZpbmVkO1xuICBjb25zdCBuZWVkc0Jvb3RzdHJhcCA9IGlzTG9jYWxBZ2VudFRhc2sodmlld2VkTG9jYWxBZ2VudCkgJiYgdmlld2VkTG9jYWxBZ2VudC5yZXRhaW4gJiYgIXZpZXdlZExvY2FsQWdlbnQuZGlza0xvYWRlZDtcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBpZiAoIXZpZXdpbmdBZ2VudFRhc2tJZCB8fCAhbmVlZHNCb290c3RyYXApIHJldHVybjtcbiAgICBjb25zdCB0YXNrSWQgPSB2aWV3aW5nQWdlbnRUYXNrSWQ7XG4gICAgdm9pZCBnZXRBZ2VudFRyYW5zY3JpcHQoYXNBZ2VudElkKHRhc2tJZCkpLnRoZW4ocmVzdWx0ID0+IHtcbiAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4ge1xuICAgICAgICBjb25zdCB0ID0gcHJldi50YXNrc1t0YXNrSWRdO1xuICAgICAgICBpZiAoIWlzTG9jYWxBZ2VudFRhc2sodCkgfHwgdC5kaXNrTG9hZGVkIHx8ICF0LnJldGFpbikgcmV0dXJuIHByZXY7XG4gICAgICAgIGNvbnN0IGxpdmUgPSB0Lm1lc3NhZ2VzID8/IFtdO1xuICAgICAgICBjb25zdCBsaXZlVXVpZHMgPSBuZXcgU2V0KGxpdmUubWFwKG0gPT4gbS51dWlkKSk7XG4gICAgICAgIGNvbnN0IGRpc2tPbmx5ID0gcmVzdWx0ID8gcmVzdWx0Lm1lc3NhZ2VzLmZpbHRlcihtID0+ICFsaXZlVXVpZHMuaGFzKG0udXVpZCkpIDogW107XG4gICAgICAgIHJldHVybiB7XG4gICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICB0YXNrczoge1xuICAgICAgICAgICAgLi4ucHJldi50YXNrcyxcbiAgICAgICAgICAgIFt0YXNrSWRdOiB7XG4gICAgICAgICAgICAgIC4uLnQsXG4gICAgICAgICAgICAgIG1lc3NhZ2VzOiBbLi4uZGlza09ubHksIC4uLmxpdmVdLFxuICAgICAgICAgICAgICBkaXNrTG9hZGVkOiB0cnVlXG4gICAgICAgICAgICB9XG4gICAgICAgICAgfVxuICAgICAgICB9O1xuICAgICAgfSk7XG4gICAgfSk7XG4gIH0sIFt2aWV3aW5nQWdlbnRUYXNrSWQsIG5lZWRzQm9vdHN0cmFwLCBzZXRBcHBTdGF0ZV0pO1xuICBjb25zdCBzdG9yZSA9IHVzZUFwcFN0YXRlU3RvcmUoKTtcbiAgY29uc3QgdGVybWluYWwgPSB1c2VUZXJtaW5hbE5vdGlmaWNhdGlvbigpO1xuICBjb25zdCBtYWluTG9vcE1vZGVsID0gdXNlTWFpbkxvb3BNb2RlbCgpO1xuXG4gIC8vIE5vdGU6IHN0YW5kYWxvbmVBZ2VudENvbnRleHQgaXMgaW5pdGlhbGl6ZWQgaW4gbWFpbi50c3ggKHZpYSBpbml0aWFsU3RhdGUpIG9yXG4gIC8vIFJlc3VtZUNvbnZlcnNhdGlvbi50c3ggKHZpYSBzZXRBcHBTdGF0ZSBiZWZvcmUgcmVuZGVyaW5nIFJFUEwpIHRvIGF2b2lkXG4gIC8vIHVzZUVmZmVjdC1iYXNlZCBzdGF0ZSBpbml0aWFsaXphdGlvbiBvbiBtb3VudCAocGVyIENMQVVERS5tZCBndWlkZWxpbmVzKVxuXG4gIC8vIExvY2FsIHN0YXRlIGZvciBjb21tYW5kcyAoaG90LXJlbG9hZGFibGUgd2hlbiBza2lsbCBmaWxlcyBjaGFuZ2UpXG4gIGNvbnN0IFtsb2NhbENvbW1hbmRzLCBzZXRMb2NhbENvbW1hbmRzXSA9IHVzZVN0YXRlKGluaXRpYWxDb21tYW5kcyk7XG5cbiAgLy8gV2F0Y2ggZm9yIHNraWxsIGZpbGUgY2hhbmdlcyBhbmQgcmVsb2FkIGFsbCBjb21tYW5kc1xuICB1c2VTa2lsbHNDaGFuZ2UoaXNSZW1vdGVTZXNzaW9uID8gdW5kZWZpbmVkIDogZ2V0UHJvamVjdFJvb3QoKSwgc2V0TG9jYWxDb21tYW5kcyk7XG5cbiAgLy8gVHJhY2sgcHJvYWN0aXZlIG1vZGUgZm9yIHRvb2xzIGRlcGVuZGVuY3kgLSBTbGVlcFRvb2wgZmlsdGVycyBieSBwcm9hY3RpdmUgc3RhdGVcbiAgY29uc3QgcHJvYWN0aXZlQWN0aXZlID0gUmVhY3QudXNlU3luY0V4dGVybmFsU3RvcmUocHJvYWN0aXZlTW9kdWxlPy5zdWJzY3JpYmVUb1Byb2FjdGl2ZUNoYW5nZXMgPz8gUFJPQUNUSVZFX05PX09QX1NVQlNDUklCRSwgcHJvYWN0aXZlTW9kdWxlPy5pc1Byb2FjdGl2ZUFjdGl2ZSA/PyBQUk9BQ1RJVkVfRkFMU0UpO1xuXG4gIC8vIEJyaWVmVG9vbC5pc0VuYWJsZWQoKSByZWFkcyBnZXRVc2VyTXNnT3B0SW4oKSBmcm9tIGJvb3RzdHJhcCBzdGF0ZSwgd2hpY2hcbiAgLy8gL2JyaWVmIGZsaXBzIG1pZC1zZXNzaW9uIGFsb25nc2lkZSBpc0JyaWVmT25seS4gVGhlIG1lbW8gYmVsb3cgbmVlZHMgYVxuICAvLyBSZWFjdC12aXNpYmxlIGRlcCB0byByZS1ydW4gZ2V0VG9vbHMoKSB3aGVuIHRoYXQgaGFwcGVuczsgaXNCcmllZk9ubHkgaXNcbiAgLy8gdGhlIEFwcFN0YXRlIG1pcnJvciB0aGF0IHRyaWdnZXJzIHRoZSByZS1yZW5kZXIuIFdpdGhvdXQgdGhpcywgdG9nZ2xpbmdcbiAgLy8gL2JyaWVmIG1pZC1zZXNzaW9uIGxlYXZlcyB0aGUgc3RhbGUgdG9vbCBsaXN0IChubyBTZW5kVXNlck1lc3NhZ2UpIGFuZFxuICAvLyB0aGUgbW9kZWwgZW1pdHMgcGxhaW4gdGV4dCB0aGUgYnJpZWYgZmlsdGVyIGhpZGVzLlxuICBjb25zdCBpc0JyaWVmT25seSA9IHVzZUFwcFN0YXRlKHMgPT4gcy5pc0JyaWVmT25seSk7XG4gIGNvbnN0IGxvY2FsVG9vbHMgPSB1c2VNZW1vKCgpID0+IGdldFRvb2xzKHRvb2xQZXJtaXNzaW9uQ29udGV4dCksIFt0b29sUGVybWlzc2lvbkNvbnRleHQsIHByb2FjdGl2ZUFjdGl2ZSwgaXNCcmllZk9ubHldKTtcbiAgdXNlS2lja09mZkNoZWNrQW5kRGlzYWJsZUJ5cGFzc1Blcm1pc3Npb25zSWZOZWVkZWQoKTtcbiAgdXNlS2lja09mZkNoZWNrQW5kRGlzYWJsZUF1dG9Nb2RlSWZOZWVkZWQoKTtcbiAgY29uc3QgW2R5bmFtaWNNY3BDb25maWcsIHNldER5bmFtaWNNY3BDb25maWddID0gdXNlU3RhdGU8UmVjb3JkPHN0cmluZywgU2NvcGVkTWNwU2VydmVyQ29uZmlnPiB8IHVuZGVmaW5lZD4oaW5pdGlhbER5bmFtaWNNY3BDb25maWcpO1xuICBjb25zdCBvbkNoYW5nZUR5bmFtaWNNY3BDb25maWcgPSB1c2VDYWxsYmFjaygoY29uZmlnOiBSZWNvcmQ8c3RyaW5nLCBTY29wZWRNY3BTZXJ2ZXJDb25maWc+KSA9PiB7XG4gICAgc2V0RHluYW1pY01jcENvbmZpZyhjb25maWcpO1xuICB9LCBbc2V0RHluYW1pY01jcENvbmZpZ10pO1xuICBjb25zdCBbc2NyZWVuLCBzZXRTY3JlZW5dID0gdXNlU3RhdGU8U2NyZWVuPigncHJvbXB0Jyk7XG4gIGNvbnN0IFtzaG93QWxsSW5UcmFuc2NyaXB0LCBzZXRTaG93QWxsSW5UcmFuc2NyaXB0XSA9IHVzZVN0YXRlKGZhbHNlKTtcbiAgLy8gWyBmb3JjZXMgdGhlIGR1bXAtdG8tc2Nyb2xsYmFjayBwYXRoIGluc2lkZSB0cmFuc2NyaXB0IG1vZGUuIFNlcGFyYXRlXG4gIC8vIGZyb20gQ0xBVURFX0NPREVfTk9fRkxJQ0tFUj0wICh3aGljaCBpcyBwcm9jZXNzLWxpZmV0aW1lKSDigJQgdGhpcyBpc1xuICAvLyBlcGhlbWVyYWwsIHJlc2V0IG9uIHRyYW5zY3JpcHQgZXhpdC4gRGlhZ25vc3RpYyBlc2NhcGUgaGF0Y2ggc29cbiAgLy8gdGVybWluYWwvdG11eCBuYXRpdmUgY21kLUYgY2FuIHNlYXJjaCB0aGUgZnVsbCBmbGF0IHJlbmRlci5cbiAgY29uc3QgW2R1bXBNb2RlLCBzZXREdW1wTW9kZV0gPSB1c2VTdGF0ZShmYWxzZSk7XG4gIC8vIHYtZm9yLWVkaXRvciByZW5kZXIgcHJvZ3Jlc3MuIElubGluZSBpbiB0aGUgZm9vdGVyIOKAlCBub3RpZmljYXRpb25zXG4gIC8vIHJlbmRlciBpbnNpZGUgUHJvbXB0SW5wdXQgd2hpY2ggaXNuJ3QgbW91bnRlZCBpbiB0cmFuc2NyaXB0LlxuICBjb25zdCBbZWRpdG9yU3RhdHVzLCBzZXRFZGl0b3JTdGF0dXNdID0gdXNlU3RhdGUoJycpO1xuICAvLyBJbmNyZW1lbnRlZCBvbiB0cmFuc2NyaXB0IGV4aXQuIEFzeW5jIHYtcmVuZGVyIGNhcHR1cmVzIHRoaXMgYXQgc3RhcnQ7XG4gIC8vIGVhY2ggc3RhdHVzIHdyaXRlIG5vLW9wcyBpZiBzdGFsZSAodXNlciBsZWZ0IHRyYW5zY3JpcHQgbWlkLXJlbmRlciDigJRcbiAgLy8gdGhlIHN0YWJsZSBzZXRTdGF0ZSB3b3VsZCBvdGhlcndpc2Ugc3RhbXAgYSBnaG9zdCB0b2FzdCBpbnRvIHRoZSBuZXh0XG4gIC8vIHNlc3Npb24pLiBBbHNvIGNsZWFycyBhbnkgcGVuZGluZyA0cyBhdXRvLWNsZWFyLlxuICBjb25zdCBlZGl0b3JHZW5SZWYgPSB1c2VSZWYoMCk7XG4gIGNvbnN0IGVkaXRvclRpbWVyUmVmID0gdXNlUmVmPFJldHVyblR5cGU8dHlwZW9mIHNldFRpbWVvdXQ+IHwgdW5kZWZpbmVkPih1bmRlZmluZWQpO1xuICBjb25zdCBlZGl0b3JSZW5kZXJpbmdSZWYgPSB1c2VSZWYoZmFsc2UpO1xuICBjb25zdCB7XG4gICAgYWRkTm90aWZpY2F0aW9uLFxuICAgIHJlbW92ZU5vdGlmaWNhdGlvblxuICB9ID0gdXNlTm90aWZpY2F0aW9ucygpO1xuXG4gIC8vIGVzbGludC1kaXNhYmxlLW5leHQtbGluZSBwcmVmZXItY29uc3RcbiAgbGV0IHRyeVN1Z2dlc3RCZ1BSSW50ZXJjZXB0ID0gU1VHR0VTVF9CR19QUl9OT09QO1xuICBjb25zdCBtY3BDbGllbnRzID0gdXNlTWVyZ2VkQ2xpZW50cyhpbml0aWFsTWNwQ2xpZW50cywgbWNwLmNsaWVudHMpO1xuXG4gIC8vIElERSBpbnRlZ3JhdGlvblxuICBjb25zdCBbaWRlU2VsZWN0aW9uLCBzZXRJREVTZWxlY3Rpb25dID0gdXNlU3RhdGU8SURFU2VsZWN0aW9uIHwgdW5kZWZpbmVkPih1bmRlZmluZWQpO1xuICBjb25zdCBbaWRlVG9JbnN0YWxsRXh0ZW5zaW9uLCBzZXRJREVUb0luc3RhbGxFeHRlbnNpb25dID0gdXNlU3RhdGU8SWRlVHlwZSB8IG51bGw+KG51bGwpO1xuICBjb25zdCBbaWRlSW5zdGFsbGF0aW9uU3RhdHVzLCBzZXRJREVJbnN0YWxsYXRpb25TdGF0dXNdID0gdXNlU3RhdGU8SURFRXh0ZW5zaW9uSW5zdGFsbGF0aW9uU3RhdHVzIHwgbnVsbD4obnVsbCk7XG4gIGNvbnN0IFtzaG93SWRlT25ib2FyZGluZywgc2V0U2hvd0lkZU9uYm9hcmRpbmddID0gdXNlU3RhdGUoZmFsc2UpO1xuICAvLyBEZWFkIGNvZGUgZWxpbWluYXRpb246IG1vZGVsIHN3aXRjaCBjYWxsb3V0IHN0YXRlIChhbnQtb25seSlcbiAgY29uc3QgW3Nob3dNb2RlbFN3aXRjaENhbGxvdXQsIHNldFNob3dNb2RlbFN3aXRjaENhbGxvdXRdID0gdXNlU3RhdGUoKCkgPT4gZmFsc2UpO1xuICBjb25zdCBbc2hvd0VmZm9ydENhbGxvdXQsIHNldFNob3dFZmZvcnRDYWxsb3V0XSA9IHVzZVN0YXRlKCgpID0+IHNob3VsZFNob3dFZmZvcnRDYWxsb3V0KG1haW5Mb29wTW9kZWwpKTtcbiAgY29uc3Qgc2hvd1JlbW90ZUNhbGxvdXQgPSB1c2VBcHBTdGF0ZShzID0+IHMuc2hvd1JlbW90ZUNhbGxvdXQpO1xuICBjb25zdCBbc2hvd0Rlc2t0b3BVcHNlbGxTdGFydHVwLCBzZXRTaG93RGVza3RvcFVwc2VsbFN0YXJ0dXBdID0gdXNlU3RhdGUoKCkgPT4gc2hvdWxkU2hvd0Rlc2t0b3BVcHNlbGxTdGFydHVwKCkpO1xuICAvLyBub3RpZmljYXRpb25zXG4gIHVzZU1vZGVsTWlncmF0aW9uTm90aWZpY2F0aW9ucygpO1xuICB1c2VDYW5Td2l0Y2hUb0V4aXN0aW5nU3Vic2NyaXB0aW9uKCk7XG4gIHVzZUlERVN0YXR1c0luZGljYXRvcih7XG4gICAgaWRlU2VsZWN0aW9uLFxuICAgIG1jcENsaWVudHMsXG4gICAgaWRlSW5zdGFsbGF0aW9uU3RhdHVzXG4gIH0pO1xuICB1c2VNY3BDb25uZWN0aXZpdHlTdGF0dXMoe1xuICAgIG1jcENsaWVudHNcbiAgfSk7XG4gIHVzZUF1dG9Nb2RlVW5hdmFpbGFibGVOb3RpZmljYXRpb24oKTtcbiAgdXNlUGx1Z2luSW5zdGFsbGF0aW9uU3RhdHVzKCk7XG4gIHVzZVBsdWdpbkF1dG91cGRhdGVOb3RpZmljYXRpb24oKTtcbiAgdXNlU2V0dGluZ3NFcnJvcnMoKTtcbiAgdXNlUmF0ZUxpbWl0V2FybmluZ05vdGlmaWNhdGlvbihtYWluTG9vcE1vZGVsKTtcbiAgdXNlRmFzdE1vZGVOb3RpZmljYXRpb24oKTtcbiAgdXNlRGVwcmVjYXRpb25XYXJuaW5nTm90aWZpY2F0aW9uKG1haW5Mb29wTW9kZWwpO1xuICB1c2VOcG1EZXByZWNhdGlvbk5vdGlmaWNhdGlvbigpO1xuICB1c2VBbnRPcmdXYXJuaW5nTm90aWZpY2F0aW9uKCk7XG4gIHVzZUluc3RhbGxNZXNzYWdlcygpO1xuICB1c2VDaHJvbWVFeHRlbnNpb25Ob3RpZmljYXRpb24oKTtcbiAgdXNlT2ZmaWNpYWxNYXJrZXRwbGFjZU5vdGlmaWNhdGlvbigpO1xuICB1c2VMc3BJbml0aWFsaXphdGlvbk5vdGlmaWNhdGlvbigpO1xuICB1c2VUZWFtbWF0ZUxpZmVjeWNsZU5vdGlmaWNhdGlvbigpO1xuICBjb25zdCB7XG4gICAgcmVjb21tZW5kYXRpb246IGxzcFJlY29tbWVuZGF0aW9uLFxuICAgIGhhbmRsZVJlc3BvbnNlOiBoYW5kbGVMc3BSZXNwb25zZVxuICB9ID0gdXNlTHNwUGx1Z2luUmVjb21tZW5kYXRpb24oKTtcbiAgY29uc3Qge1xuICAgIHJlY29tbWVuZGF0aW9uOiBoaW50UmVjb21tZW5kYXRpb24sXG4gICAgaGFuZGxlUmVzcG9uc2U6IGhhbmRsZUhpbnRSZXNwb25zZVxuICB9ID0gdXNlQ2xhdWRlQ29kZUhpbnRSZWNvbW1lbmRhdGlvbigpO1xuXG4gIC8vIE1lbW9pemUgdGhlIGNvbWJpbmVkIGluaXRpYWwgdG9vbHMgYXJyYXkgdG8gcHJldmVudCByZWZlcmVuY2UgY2hhbmdlc1xuICBjb25zdCBjb21iaW5lZEluaXRpYWxUb29scyA9IHVzZU1lbW8oKCkgPT4ge1xuICAgIHJldHVybiBbLi4ubG9jYWxUb29scywgLi4uaW5pdGlhbFRvb2xzXTtcbiAgfSwgW2xvY2FsVG9vbHMsIGluaXRpYWxUb29sc10pO1xuXG4gIC8vIEluaXRpYWxpemUgcGx1Z2luIG1hbmFnZW1lbnRcbiAgdXNlTWFuYWdlUGx1Z2lucyh7XG4gICAgZW5hYmxlZDogIWlzUmVtb3RlU2Vzc2lvblxuICB9KTtcbiAgY29uc3QgdGFza3NWMiA9IHVzZVRhc2tzVjJXaXRoQ29sbGFwc2VFZmZlY3QoKTtcblxuICAvLyBTdGFydCBiYWNrZ3JvdW5kIHBsdWdpbiBpbnN0YWxsYXRpb25zXG5cbiAgLy8gU0VDVVJJVFk6IFRoaXMgY29kZSBpcyBndWFyYW50ZWVkIHRvIHJ1biBPTkxZIGFmdGVyIHRoZSBcInRydXN0IHRoaXMgZm9sZGVyXCIgZGlhbG9nXG4gIC8vIGhhcyBiZWVuIGNvbmZpcm1lZCBieSB0aGUgdXNlci4gVGhlIHRydXN0IGRpYWxvZyBpcyBzaG93biBpbiBjbGkudHN4IChsaW5lIH4zODcpXG4gIC8vIGJlZm9yZSB0aGUgUkVQTCBjb21wb25lbnQgaXMgcmVuZGVyZWQuIFRoZSBkaWFsb2cgYmxvY2tzIGV4ZWN1dGlvbiB1bnRpbCB0aGUgdXNlclxuICAvLyBhY2NlcHRzLCBhbmQgb25seSB0aGVuIGlzIHRoZSBSRVBMIGNvbXBvbmVudCBtb3VudGVkIGFuZCB0aGlzIGVmZmVjdCBydW5zLlxuICAvLyBUaGlzIGVuc3VyZXMgdGhhdCBwbHVnaW4gaW5zdGFsbGF0aW9ucyBmcm9tIHJlcG9zaXRvcnkgYW5kIHVzZXIgc2V0dGluZ3Mgb25seVxuICAvLyBoYXBwZW4gYWZ0ZXIgZXhwbGljaXQgdXNlciBjb25zZW50IHRvIHRydXN0IHRoZSBjdXJyZW50IHdvcmtpbmcgZGlyZWN0b3J5LlxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGlmIChpc1JlbW90ZVNlc3Npb24pIHJldHVybjtcbiAgICB2b2lkIHBlcmZvcm1TdGFydHVwQ2hlY2tzKHNldEFwcFN0YXRlKTtcbiAgfSwgW3NldEFwcFN0YXRlLCBpc1JlbW90ZVNlc3Npb25dKTtcblxuICAvLyBBbGxvdyBDbGF1ZGUgaW4gQ2hyb21lIE1DUCB0byBzZW5kIHByb21wdHMgdGhyb3VnaCBNQ1Agbm90aWZpY2F0aW9uc1xuICAvLyBhbmQgc3luYyBwZXJtaXNzaW9uIG1vZGUgY2hhbmdlcyB0byB0aGUgQ2hyb21lIGV4dGVuc2lvblxuICB1c2VQcm9tcHRzRnJvbUNsYXVkZUluQ2hyb21lKGlzUmVtb3RlU2Vzc2lvbiA/IEVNUFRZX01DUF9DTElFTlRTIDogbWNwQ2xpZW50cywgdG9vbFBlcm1pc3Npb25Db250ZXh0Lm1vZGUpO1xuXG4gIC8vIEluaXRpYWxpemUgc3dhcm0gZmVhdHVyZXM6IHRlYW1tYXRlIGhvb2tzIGFuZCBjb250ZXh0XG4gIC8vIEhhbmRsZXMgYm90aCBmcmVzaCBzcGF3bnMgYW5kIHJlc3VtZWQgdGVhbW1hdGUgc2Vzc2lvbnNcbiAgdXNlU3dhcm1Jbml0aWFsaXphdGlvbihzZXRBcHBTdGF0ZSwgaW5pdGlhbE1lc3NhZ2VzLCB7XG4gICAgZW5hYmxlZDogIWlzUmVtb3RlU2Vzc2lvblxuICB9KTtcbiAgY29uc3QgbWVyZ2VkVG9vbHMgPSB1c2VNZXJnZWRUb29scyhjb21iaW5lZEluaXRpYWxUb29scywgbWNwLnRvb2xzLCB0b29sUGVybWlzc2lvbkNvbnRleHQpO1xuXG4gIC8vIEFwcGx5IGFnZW50IHRvb2wgcmVzdHJpY3Rpb25zIGlmIG1haW5UaHJlYWRBZ2VudERlZmluaXRpb24gaXMgc2V0XG4gIGNvbnN0IHtcbiAgICB0b29scyxcbiAgICBhbGxvd2VkQWdlbnRUeXBlc1xuICB9ID0gdXNlTWVtbygoKSA9PiB7XG4gICAgaWYgKCFtYWluVGhyZWFkQWdlbnREZWZpbml0aW9uKSB7XG4gICAgICByZXR1cm4ge1xuICAgICAgICB0b29sczogbWVyZ2VkVG9vbHMsXG4gICAgICAgIGFsbG93ZWRBZ2VudFR5cGVzOiB1bmRlZmluZWQgYXMgc3RyaW5nW10gfCB1bmRlZmluZWRcbiAgICAgIH07XG4gICAgfVxuICAgIGNvbnN0IHJlc29sdmVkID0gcmVzb2x2ZUFnZW50VG9vbHMobWFpblRocmVhZEFnZW50RGVmaW5pdGlvbiwgbWVyZ2VkVG9vbHMsIGZhbHNlLCB0cnVlKTtcbiAgICByZXR1cm4ge1xuICAgICAgdG9vbHM6IHJlc29sdmVkLnJlc29sdmVkVG9vbHMsXG4gICAgICBhbGxvd2VkQWdlbnRUeXBlczogcmVzb2x2ZWQuYWxsb3dlZEFnZW50VHlwZXNcbiAgICB9O1xuICB9LCBbbWFpblRocmVhZEFnZW50RGVmaW5pdGlvbiwgbWVyZ2VkVG9vbHNdKTtcblxuICAvLyBNZXJnZSBjb21tYW5kcyBmcm9tIGxvY2FsIHN0YXRlLCBwbHVnaW5zLCBhbmQgTUNQXG4gIGNvbnN0IGNvbW1hbmRzV2l0aFBsdWdpbnMgPSB1c2VNZXJnZWRDb21tYW5kcyhsb2NhbENvbW1hbmRzLCBwbHVnaW5zLmNvbW1hbmRzIGFzIENvbW1hbmRbXSk7XG4gIGNvbnN0IG1lcmdlZENvbW1hbmRzID0gdXNlTWVyZ2VkQ29tbWFuZHMoY29tbWFuZHNXaXRoUGx1Z2lucywgbWNwLmNvbW1hbmRzIGFzIENvbW1hbmRbXSk7XG4gIC8vIEZpbHRlciBvdXQgYWxsIGNvbW1hbmRzIGlmIGRpc2FibGVTbGFzaENvbW1hbmRzIGlzIHRydWVcbiAgY29uc3QgY29tbWFuZHMgPSB1c2VNZW1vKCgpID0+IGRpc2FibGVTbGFzaENvbW1hbmRzID8gW10gOiBtZXJnZWRDb21tYW5kcywgW2Rpc2FibGVTbGFzaENvbW1hbmRzLCBtZXJnZWRDb21tYW5kc10pO1xuICB1c2VJZGVMb2dnaW5nKGlzUmVtb3RlU2Vzc2lvbiA/IEVNUFRZX01DUF9DTElFTlRTIDogbWNwLmNsaWVudHMpO1xuICB1c2VJZGVTZWxlY3Rpb24oaXNSZW1vdGVTZXNzaW9uID8gRU1QVFlfTUNQX0NMSUVOVFMgOiBtY3AuY2xpZW50cywgc2V0SURFU2VsZWN0aW9uKTtcbiAgY29uc3QgW3N0cmVhbU1vZGUsIHNldFN0cmVhbU1vZGVdID0gdXNlU3RhdGU8U3Bpbm5lck1vZGU+KCdyZXNwb25kaW5nJyk7XG4gIC8vIFJlZiBtaXJyb3Igc28gb25TdWJtaXQgY2FuIHJlYWQgdGhlIGxhdGVzdCB2YWx1ZSB3aXRob3V0IGFkZGluZ1xuICAvLyBzdHJlYW1Nb2RlIHRvIGl0cyBkZXBzLiBzdHJlYW1Nb2RlIGZsaXBzIGJldHdlZW5cbiAgLy8gcmVxdWVzdGluZy9yZXNwb25kaW5nL3Rvb2wtdXNlIH4xMHggcGVyIHR1cm4gZHVyaW5nIHN0cmVhbWluZzsgaGF2aW5nIGl0XG4gIC8vIGluIG9uU3VibWl0J3MgZGVwcyB3YXMgcmVjcmVhdGluZyBvblN1Ym1pdCBvbiBldmVyeSBmbGlwLCB3aGljaFxuICAvLyBjYXNjYWRlZCBpbnRvIFByb21wdElucHV0IHByb3AgY2h1cm4gYW5kIGRvd25zdHJlYW0gdXNlQ2FsbGJhY2svdXNlTWVtb1xuICAvLyBpbnZhbGlkYXRpb24uIFRoZSBvbmx5IGNvbnN1bWVycyBpbnNpZGUgY2FsbGJhY2tzIGFyZSBkZWJ1ZyBsb2dnaW5nIGFuZFxuICAvLyB0ZWxlbWV0cnkgKGhhbmRsZVByb21wdFN1Ym1pdC50cyksIHNvIGEgc3RhbGUtYnktb25lLXJlbmRlciB2YWx1ZSBpc1xuICAvLyBoYXJtbGVzcyDigJQgYnV0IHJlZiBtaXJyb3JzIHN5bmMgb24gZXZlcnkgcmVuZGVyIGFueXdheSBzbyBpdCdzIGZyZXNoLlxuICBjb25zdCBzdHJlYW1Nb2RlUmVmID0gdXNlUmVmKHN0cmVhbU1vZGUpO1xuICBzdHJlYW1Nb2RlUmVmLmN1cnJlbnQgPSBzdHJlYW1Nb2RlO1xuICBjb25zdCBbc3RyZWFtaW5nVG9vbFVzZXMsIHNldFN0cmVhbWluZ1Rvb2xVc2VzXSA9IHVzZVN0YXRlPFN0cmVhbWluZ1Rvb2xVc2VbXT4oW10pO1xuICBjb25zdCBbc3RyZWFtaW5nVGhpbmtpbmcsIHNldFN0cmVhbWluZ1RoaW5raW5nXSA9IHVzZVN0YXRlPFN0cmVhbWluZ1RoaW5raW5nIHwgbnVsbD4obnVsbCk7XG5cbiAgLy8gQXV0by1oaWRlIHN0cmVhbWluZyB0aGlua2luZyBhZnRlciAzMCBzZWNvbmRzIG9mIGJlaW5nIGNvbXBsZXRlZFxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGlmIChzdHJlYW1pbmdUaGlua2luZyAmJiAhc3RyZWFtaW5nVGhpbmtpbmcuaXNTdHJlYW1pbmcgJiYgc3RyZWFtaW5nVGhpbmtpbmcuc3RyZWFtaW5nRW5kZWRBdCkge1xuICAgICAgY29uc3QgZWxhcHNlZCA9IERhdGUubm93KCkgLSBzdHJlYW1pbmdUaGlua2luZy5zdHJlYW1pbmdFbmRlZEF0O1xuICAgICAgY29uc3QgcmVtYWluaW5nID0gMzAwMDAgLSBlbGFwc2VkO1xuICAgICAgaWYgKHJlbWFpbmluZyA+IDApIHtcbiAgICAgICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KHNldFN0cmVhbWluZ1RoaW5raW5nLCByZW1haW5pbmcsIG51bGwpO1xuICAgICAgICByZXR1cm4gKCkgPT4gY2xlYXJUaW1lb3V0KHRpbWVyKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHNldFN0cmVhbWluZ1RoaW5raW5nKG51bGwpO1xuICAgICAgfVxuICAgIH1cbiAgfSwgW3N0cmVhbWluZ1RoaW5raW5nXSk7XG4gIGNvbnN0IFthYm9ydENvbnRyb2xsZXIsIHNldEFib3J0Q29udHJvbGxlcl0gPSB1c2VTdGF0ZTxBYm9ydENvbnRyb2xsZXIgfCBudWxsPihudWxsKTtcbiAgLy8gUmVmIHRoYXQgYWx3YXlzIHBvaW50cyB0byB0aGUgY3VycmVudCBhYm9ydCBjb250cm9sbGVyLCB1c2VkIGJ5IHRoZVxuICAvLyBSRVBMIGJyaWRnZSB0byBhYm9ydCB0aGUgYWN0aXZlIHF1ZXJ5IHdoZW4gYSByZW1vdGUgaW50ZXJydXB0IGFycml2ZXMuXG4gIGNvbnN0IGFib3J0Q29udHJvbGxlclJlZiA9IHVzZVJlZjxBYm9ydENvbnRyb2xsZXIgfCBudWxsPihudWxsKTtcbiAgYWJvcnRDb250cm9sbGVyUmVmLmN1cnJlbnQgPSBhYm9ydENvbnRyb2xsZXI7XG5cbiAgLy8gUmVmIGZvciB0aGUgYnJpZGdlIHJlc3VsdCBjYWxsYmFjayDigJQgc2V0IGFmdGVyIHVzZVJlcGxCcmlkZ2UgaW5pdGlhbGl6ZXMsXG4gIC8vIHJlYWQgaW4gdGhlIG9uUXVlcnkgZmluYWxseSBibG9jayB0byBub3RpZnkgbW9iaWxlIGNsaWVudHMgdGhhdCBhIHR1cm4gZW5kZWQuXG4gIGNvbnN0IHNlbmRCcmlkZ2VSZXN1bHRSZWYgPSB1c2VSZWY8KCkgPT4gdm9pZD4oKCkgPT4ge30pO1xuXG4gIC8vIFJlZiBmb3IgdGhlIHN5bmNocm9ub3VzIHJlc3RvcmUgY2FsbGJhY2sg4oCUIHNldCBhZnRlciByZXN0b3JlTWVzc2FnZVN5bmMgaXNcbiAgLy8gZGVmaW5lZCwgcmVhZCBpbiB0aGUgb25RdWVyeSBmaW5hbGx5IGJsb2NrIGZvciBhdXRvLXJlc3RvcmUgb24gaW50ZXJydXB0LlxuICBjb25zdCByZXN0b3JlTWVzc2FnZVN5bmNSZWYgPSB1c2VSZWY8KG06IFVzZXJNZXNzYWdlKSA9PiB2b2lkPigoKSA9PiB7fSk7XG5cbiAgLy8gUmVmIHRvIHRoZSBmdWxsc2NyZWVuIGxheW91dCdzIHNjcm9sbCBib3ggZm9yIGtleWJvYXJkIHNjcm9sbGluZy5cbiAgLy8gTnVsbCB3aGVuIGZ1bGxzY3JlZW4gbW9kZSBpcyBkaXNhYmxlZCAocmVmIG5ldmVyIGF0dGFjaGVkKS5cbiAgY29uc3Qgc2Nyb2xsUmVmID0gdXNlUmVmPFNjcm9sbEJveEhhbmRsZT4obnVsbCk7XG4gIC8vIFNlcGFyYXRlIHJlZiBmb3IgdGhlIG1vZGFsIHNsb3QncyBpbm5lciBTY3JvbGxCb3gg4oCUIHBhc3NlZCB0aHJvdWdoXG4gIC8vIEZ1bGxzY3JlZW5MYXlvdXQg4oaSIE1vZGFsQ29udGV4dCBzbyBUYWJzIGNhbiBhdHRhY2ggaXQgdG8gaXRzIG93blxuICAvLyBTY3JvbGxCb3ggZm9yIHRhbGwgY29udGVudCAoZS5nLiAvc3RhdHVzJ3MgTUNQLXNlcnZlciBsaXN0KS4gTk9UXG4gIC8vIGtleWJvYXJkLWRyaXZlbiDigJQgU2Nyb2xsS2V5YmluZGluZ0hhbmRsZXIgc3RheXMgb24gdGhlIG91dGVyIHJlZiBzb1xuICAvLyBQZ1VwL1BnRG4vd2hlZWwgYWx3YXlzIHNjcm9sbCB0aGUgdHJhbnNjcmlwdCBiZWhpbmQgdGhlIG1vZGFsLlxuICAvLyBQbHVtYmluZyBrZXB0IGZvciBmdXR1cmUgbW9kYWwtc2Nyb2xsIHdpcmluZy5cbiAgY29uc3QgbW9kYWxTY3JvbGxSZWYgPSB1c2VSZWY8U2Nyb2xsQm94SGFuZGxlPihudWxsKTtcbiAgLy8gVGltZXN0YW1wIG9mIHRoZSBsYXN0IHVzZXItaW5pdGlhdGVkIHNjcm9sbCAod2hlZWwsIFBnVXAvUGdEbiwgY3RybCt1LFxuICAvLyBFbmQvSG9tZSwgRywgZHJhZy10by1zY3JvbGwpLiBTdGFtcGVkIGluIGNvbXBvc2VkT25TY3JvbGwg4oCUIHRoZSBzaW5nbGVcbiAgLy8gY2hva2Vwb2ludCBTY3JvbGxLZXliaW5kaW5nSGFuZGxlciBjYWxscyBmb3IgZXZlcnkgdXNlciBzY3JvbGwgYWN0aW9uLlxuICAvLyBQcm9ncmFtbWF0aWMgc2Nyb2xscyAocmVwaW5TY3JvbGwncyBzY3JvbGxUb0JvdHRvbSwgc3RpY2t5IGF1dG8tZm9sbG93KVxuICAvLyBkbyBOT1QgZ28gdGhyb3VnaCBjb21wb3NlZE9uU2Nyb2xsLCBzbyB0aGV5IGRvbid0IHN0YW1wIHRoaXMuIFJlZiBub3RcbiAgLy8gc3RhdGU6IG5vIHJlLXJlbmRlciBvbiBldmVyeSB3aGVlbCB0aWNrLlxuICBjb25zdCBsYXN0VXNlclNjcm9sbFRzUmVmID0gdXNlUmVmKDApO1xuXG4gIC8vIFN5bmNocm9ub3VzIHN0YXRlIG1hY2hpbmUgZm9yIHRoZSBxdWVyeSBsaWZlY3ljbGUuIFJlcGxhY2VzIHRoZVxuICAvLyBlcnJvci1wcm9uZSBkdWFsLXN0YXRlIHBhdHRlcm4gd2hlcmUgaXNMb2FkaW5nIChSZWFjdCBzdGF0ZSwgYXN5bmNcbiAgLy8gYmF0Y2hlZCkgYW5kIGlzUXVlcnlSdW5uaW5nIChyZWYsIHN5bmMpIGNvdWxkIGRlc3luYy4gU2VlIFF1ZXJ5R3VhcmQudHMuXG4gIGNvbnN0IHF1ZXJ5R3VhcmQgPSBSZWFjdC51c2VSZWYobmV3IFF1ZXJ5R3VhcmQoKSkuY3VycmVudDtcblxuICAvLyBTdWJzY3JpYmUgdG8gdGhlIGd1YXJkIOKAlCB0cnVlIGR1cmluZyBkaXNwYXRjaGluZyBvciBydW5uaW5nLlxuICAvLyBUaGlzIGlzIHRoZSBzaW5nbGUgc291cmNlIG9mIHRydXRoIGZvciBcImlzIGEgbG9jYWwgcXVlcnkgaW4gZmxpZ2h0XCIuXG4gIGNvbnN0IGlzUXVlcnlBY3RpdmUgPSBSZWFjdC51c2VTeW5jRXh0ZXJuYWxTdG9yZShxdWVyeUd1YXJkLnN1YnNjcmliZSwgcXVlcnlHdWFyZC5nZXRTbmFwc2hvdCk7XG5cbiAgLy8gU2VwYXJhdGUgbG9hZGluZyBmbGFnIGZvciBvcGVyYXRpb25zIG91dHNpZGUgdGhlIGxvY2FsIHF1ZXJ5IGd1YXJkOlxuICAvLyByZW1vdGUgc2Vzc2lvbnMgKHVzZVJlbW90ZVNlc3Npb24gLyB1c2VEaXJlY3RDb25uZWN0KSBhbmQgZm9yZWdyb3VuZGVkXG4gIC8vIGJhY2tncm91bmQgdGFza3MgKHVzZVNlc3Npb25CYWNrZ3JvdW5kaW5nKS4gVGhlc2UgZG9uJ3Qgcm91dGUgdGhyb3VnaFxuICAvLyBvblF1ZXJ5IC8gcXVlcnlHdWFyZCwgc28gdGhleSBuZWVkIHRoZWlyIG93biBzcGlubmVyLXZpc2liaWxpdHkgc3RhdGUuXG4gIC8vIEluaXRpYWxpemUgdHJ1ZSBpZiByZW1vdGUgbW9kZSB3aXRoIGluaXRpYWwgcHJvbXB0IChDQ1IgcHJvY2Vzc2luZyBpdCkuXG4gIGNvbnN0IFtpc0V4dGVybmFsTG9hZGluZywgc2V0SXNFeHRlcm5hbExvYWRpbmdSYXddID0gUmVhY3QudXNlU3RhdGUocmVtb3RlU2Vzc2lvbkNvbmZpZz8uaGFzSW5pdGlhbFByb21wdCA/PyBmYWxzZSk7XG5cbiAgLy8gRGVyaXZlZDogYW55IGxvYWRpbmcgc291cmNlIGFjdGl2ZS4gUmVhZC1vbmx5IOKAlCBubyBzZXR0ZXIuIExvY2FsIHF1ZXJ5XG4gIC8vIGxvYWRpbmcgaXMgZHJpdmVuIGJ5IHF1ZXJ5R3VhcmQgKHJlc2VydmUvdHJ5U3RhcnQvZW5kL2NhbmNlbFJlc2VydmF0aW9uKSxcbiAgLy8gZXh0ZXJuYWwgbG9hZGluZyBieSBzZXRJc0V4dGVybmFsTG9hZGluZy5cbiAgY29uc3QgaXNMb2FkaW5nID0gaXNRdWVyeUFjdGl2ZSB8fCBpc0V4dGVybmFsTG9hZGluZztcblxuICAvLyBFbGFwc2VkIHRpbWUgaXMgY29tcHV0ZWQgYnkgU3Bpbm5lcldpdGhWZXJiIGZyb20gdGhlc2UgcmVmcyBvbiBlYWNoXG4gIC8vIGFuaW1hdGlvbiBmcmFtZSwgYXZvaWRpbmcgYSB1c2VJbnRlcnZhbCB0aGF0IHJlLXJlbmRlcnMgdGhlIGVudGlyZSBSRVBMLlxuICBjb25zdCBbdXNlcklucHV0T25Qcm9jZXNzaW5nLCBzZXRVc2VySW5wdXRPblByb2Nlc3NpbmdSYXddID0gUmVhY3QudXNlU3RhdGU8c3RyaW5nIHwgdW5kZWZpbmVkPih1bmRlZmluZWQpO1xuICAvLyBtZXNzYWdlc1JlZi5jdXJyZW50Lmxlbmd0aCBhdCB0aGUgbW9tZW50IHVzZXJJbnB1dE9uUHJvY2Vzc2luZyB3YXMgc2V0LlxuICAvLyBUaGUgcGxhY2Vob2xkZXIgaGlkZXMgb25jZSBkaXNwbGF5ZWRNZXNzYWdlcyBncm93cyBwYXN0IHRoaXMg4oCUIGkuZS4gdGhlXG4gIC8vIHJlYWwgdXNlciBtZXNzYWdlIGhhcyBsYW5kZWQgaW4gdGhlIHZpc2libGUgdHJhbnNjcmlwdC5cbiAgY29uc3QgdXNlcklucHV0QmFzZWxpbmVSZWYgPSBSZWFjdC51c2VSZWYoMCk7XG4gIC8vIFRydWUgd2hpbGUgdGhlIHN1Ym1pdHRlZCBwcm9tcHQgaXMgYmVpbmcgcHJvY2Vzc2VkIGJ1dCBpdHMgdXNlciBtZXNzYWdlXG4gIC8vIGhhc24ndCByZWFjaGVkIHNldE1lc3NhZ2VzIHlldC4gc2V0TWVzc2FnZXMgdXNlcyB0aGlzIHRvIGtlZXAgdGhlXG4gIC8vIGJhc2VsaW5lIGluIHN5bmMgd2hlbiB1bnJlbGF0ZWQgYXN5bmMgbWVzc2FnZXMgKGJyaWRnZSBzdGF0dXMsIGhvb2tcbiAgLy8gcmVzdWx0cywgc2NoZWR1bGVkIHRhc2tzKSBsYW5kIGR1cmluZyB0aGF0IHdpbmRvdy5cbiAgY29uc3QgdXNlck1lc3NhZ2VQZW5kaW5nUmVmID0gUmVhY3QudXNlUmVmKGZhbHNlKTtcblxuICAvLyBXYWxsLWNsb2NrIHRpbWUgdHJhY2tpbmcgcmVmcyBmb3IgYWNjdXJhdGUgZWxhcHNlZCB0aW1lIGNhbGN1bGF0aW9uXG4gIGNvbnN0IGxvYWRpbmdTdGFydFRpbWVSZWYgPSBSZWFjdC51c2VSZWY8bnVtYmVyPigwKTtcbiAgY29uc3QgdG90YWxQYXVzZWRNc1JlZiA9IFJlYWN0LnVzZVJlZigwKTtcbiAgY29uc3QgcGF1c2VTdGFydFRpbWVSZWYgPSBSZWFjdC51c2VSZWY8bnVtYmVyIHwgbnVsbD4obnVsbCk7XG4gIGNvbnN0IHJlc2V0VGltaW5nUmVmcyA9IFJlYWN0LnVzZUNhbGxiYWNrKCgpID0+IHtcbiAgICBsb2FkaW5nU3RhcnRUaW1lUmVmLmN1cnJlbnQgPSBEYXRlLm5vdygpO1xuICAgIHRvdGFsUGF1c2VkTXNSZWYuY3VycmVudCA9IDA7XG4gICAgcGF1c2VTdGFydFRpbWVSZWYuY3VycmVudCA9IG51bGw7XG4gIH0sIFtdKTtcblxuICAvLyBSZXNldCB0aW1pbmcgcmVmcyBpbmxpbmUgd2hlbiBpc1F1ZXJ5QWN0aXZlIHRyYW5zaXRpb25zIGZhbHNl4oaSdHJ1ZS5cbiAgLy8gcXVlcnlHdWFyZC5yZXNlcnZlKCkgKGluIGV4ZWN1dGVVc2VySW5wdXQpIGZpcmVzIEJFRk9SRSBwcm9jZXNzVXNlcklucHV0J3NcbiAgLy8gZmlyc3QgYXdhaXQsIGJ1dCB0aGUgcmVmIHJlc2V0IGluIG9uUXVlcnkncyB0cnkgYmxvY2sgcnVucyBBRlRFUi4gRHVyaW5nXG4gIC8vIHRoYXQgZ2FwLCBSZWFjdCByZW5kZXJzIHRoZSBzcGlubmVyIHdpdGggbG9hZGluZ1N0YXJ0VGltZVJlZj0wLCBjb21wdXRpbmdcbiAgLy8gZWxhcHNlZFRpbWVNcyA9IERhdGUubm93KCkgLSAwIOKJiCA1NiB5ZWFycy4gVGhpcyBpbmxpbmUgcmVzZXQgcnVucyBvbiB0aGVcbiAgLy8gZmlyc3QgcmVuZGVyIHdoZXJlIGlzUXVlcnlBY3RpdmUgaXMgb2JzZXJ2ZWQgdHJ1ZSDigJQgdGhlIHNhbWUgcmVuZGVyIHRoYXRcbiAgLy8gZmlyc3Qgc2hvd3MgdGhlIHNwaW5uZXIg4oCUIHNvIHRoZSByZWYgaXMgY29ycmVjdCBieSB0aGUgdGltZSB0aGUgc3Bpbm5lclxuICAvLyByZWFkcyBpdC4gU2VlIElOQy00NTQ5LlxuICBjb25zdCB3YXNRdWVyeUFjdGl2ZVJlZiA9IFJlYWN0LnVzZVJlZihmYWxzZSk7XG4gIGlmIChpc1F1ZXJ5QWN0aXZlICYmICF3YXNRdWVyeUFjdGl2ZVJlZi5jdXJyZW50KSB7XG4gICAgcmVzZXRUaW1pbmdSZWZzKCk7XG4gIH1cbiAgd2FzUXVlcnlBY3RpdmVSZWYuY3VycmVudCA9IGlzUXVlcnlBY3RpdmU7XG5cbiAgLy8gV3JhcHBlciBmb3Igc2V0SXNFeHRlcm5hbExvYWRpbmcgdGhhdCByZXNldHMgdGltaW5nIHJlZnMgb24gdHJhbnNpdGlvblxuICAvLyB0byB0cnVlIOKAlCBTcGlubmVyV2l0aFZlcmIgcmVhZHMgdGhlc2UgZm9yIGVsYXBzZWQgdGltZSwgc28gdGhleSBtdXN0IGJlXG4gIC8vIHJlc2V0IGZvciByZW1vdGUgc2Vzc2lvbnMgLyBmb3JlZ3JvdW5kZWQgdGFza3MgdG9vIChub3QganVzdCBsb2NhbFxuICAvLyBxdWVyaWVzLCB3aGljaCByZXNldCB0aGVtIGluIG9uUXVlcnkpLiBXaXRob3V0IHRoaXMsIGEgcmVtb3RlLW9ubHlcbiAgLy8gc2Vzc2lvbiB3b3VsZCBzaG93IH41NiB5ZWFycyBlbGFwc2VkIChEYXRlLm5vdygpIC0gMCkuXG4gIGNvbnN0IHNldElzRXh0ZXJuYWxMb2FkaW5nID0gUmVhY3QudXNlQ2FsbGJhY2soKHZhbHVlOiBib29sZWFuKSA9PiB7XG4gICAgc2V0SXNFeHRlcm5hbExvYWRpbmdSYXcodmFsdWUpO1xuICAgIGlmICh2YWx1ZSkgcmVzZXRUaW1pbmdSZWZzKCk7XG4gIH0sIFtyZXNldFRpbWluZ1JlZnNdKTtcblxuICAvLyBTdGFydCB0aW1lIG9mIHRoZSBmaXJzdCB0dXJuIHRoYXQgaGFkIHN3YXJtIHRlYW1tYXRlcyBydW5uaW5nXG4gIC8vIFVzZWQgdG8gY29tcHV0ZSB0b3RhbCBlbGFwc2VkIHRpbWUgKGluY2x1ZGluZyB0ZWFtbWF0ZSBleGVjdXRpb24pIGZvciB0aGUgZGVmZXJyZWQgbWVzc2FnZVxuICBjb25zdCBzd2FybVN0YXJ0VGltZVJlZiA9IFJlYWN0LnVzZVJlZjxudW1iZXIgfCBudWxsPihudWxsKTtcbiAgY29uc3Qgc3dhcm1CdWRnZXRJbmZvUmVmID0gUmVhY3QudXNlUmVmPHtcbiAgICB0b2tlbnM6IG51bWJlcjtcbiAgICBsaW1pdDogbnVtYmVyO1xuICAgIG51ZGdlczogbnVtYmVyO1xuICB9IHwgdW5kZWZpbmVkPih1bmRlZmluZWQpO1xuXG4gIC8vIFJlZiB0byB0cmFjayBjdXJyZW50IGZvY3VzZWRJbnB1dERpYWxvZyBmb3IgdXNlIGluIGNhbGxiYWNrc1xuICAvLyBUaGlzIGF2b2lkcyBzdGFsZSBjbG9zdXJlcyB3aGVuIGNoZWNraW5nIGRpYWxvZyBzdGF0ZSBpbiB0aW1lciBjYWxsYmFja3NcbiAgY29uc3QgZm9jdXNlZElucHV0RGlhbG9nUmVmID0gUmVhY3QudXNlUmVmPFJldHVyblR5cGU8dHlwZW9mIGdldEZvY3VzZWRJbnB1dERpYWxvZz4+KHVuZGVmaW5lZCk7XG5cbiAgLy8gSG93IGxvbmcgYWZ0ZXIgdGhlIGxhc3Qga2V5c3Ryb2tlIGJlZm9yZSBkZWZlcnJlZCBkaWFsb2dzIGFyZSBzaG93blxuICBjb25zdCBQUk9NUFRfU1VQUFJFU1NJT05fTVMgPSAxNTAwO1xuICAvLyBUcnVlIHdoZW4gdXNlciBpcyBhY3RpdmVseSB0eXBpbmcg4oCUIGRlZmVycyBpbnRlcnJ1cHQgZGlhbG9ncyBzbyBrZXlzdHJva2VzXG4gIC8vIGRvbid0IGFjY2lkZW50YWxseSBkaXNtaXNzIG9yIGFuc3dlciBhIHBlcm1pc3Npb24gcHJvbXB0IHRoZSB1c2VyIGhhc24ndCByZWFkIHlldC5cbiAgY29uc3QgW2lzUHJvbXB0SW5wdXRBY3RpdmUsIHNldElzUHJvbXB0SW5wdXRBY3RpdmVdID0gUmVhY3QudXNlU3RhdGUoZmFsc2UpO1xuICBjb25zdCBbYXV0b1VwZGF0ZXJSZXN1bHQsIHNldEF1dG9VcGRhdGVyUmVzdWx0XSA9IHVzZVN0YXRlPEF1dG9VcGRhdGVyUmVzdWx0IHwgbnVsbD4obnVsbCk7XG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKGF1dG9VcGRhdGVyUmVzdWx0Py5ub3RpZmljYXRpb25zKSB7XG4gICAgICBhdXRvVXBkYXRlclJlc3VsdC5ub3RpZmljYXRpb25zLmZvckVhY2gobm90aWZpY2F0aW9uID0+IHtcbiAgICAgICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgICAgICBrZXk6ICdhdXRvLXVwZGF0ZXItbm90aWZpY2F0aW9uJyxcbiAgICAgICAgICB0ZXh0OiBub3RpZmljYXRpb24sXG4gICAgICAgICAgcHJpb3JpdHk6ICdsb3cnXG4gICAgICAgIH0pO1xuICAgICAgfSk7XG4gICAgfVxuICB9LCBbYXV0b1VwZGF0ZXJSZXN1bHQsIGFkZE5vdGlmaWNhdGlvbl0pO1xuXG4gIC8vIHRtdXggKyBmdWxsc2NyZWVuICsgYG1vdXNlIG9mZmA6IG9uZS10aW1lIGhpbnQgdGhhdCB3aGVlbCB3b24ndCBzY3JvbGwuXG4gIC8vIFdlIG5vIGxvbmdlciBtdXRhdGUgdG11eCdzIHNlc3Npb24tc2NvcGVkIG1vdXNlIG9wdGlvbiAoaXQgcG9pc29uZWRcbiAgLy8gc2libGluZyBwYW5lcyk7IHRtdXggdXNlcnMgYWxyZWFkeSBrbm93IHRoaXMgdHJhZGVvZmYgZnJvbSB2aW0vbGVzcy5cbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBpZiAoaXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpKSB7XG4gICAgICB2b2lkIG1heWJlR2V0VG11eE1vdXNlSGludCgpLnRoZW4oaGludCA9PiB7XG4gICAgICAgIGlmIChoaW50KSB7XG4gICAgICAgICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgICAgICAgIGtleTogJ3RtdXgtbW91c2UtaGludCcsXG4gICAgICAgICAgICB0ZXh0OiBoaW50LFxuICAgICAgICAgICAgcHJpb3JpdHk6ICdsb3cnXG4gICAgICAgICAgfSk7XG4gICAgICAgIH1cbiAgICAgIH0pO1xuICAgIH1cbiAgICAvLyBlc2xpbnQtZGlzYWJsZS1uZXh0LWxpbmUgcmVhY3QtaG9va3MvZXhoYXVzdGl2ZS1kZXBzXG4gIH0sIFtdKTtcbiAgY29uc3QgW3Nob3dVbmRlcmNvdmVyQ2FsbG91dCwgc2V0U2hvd1VuZGVyY292ZXJDYWxsb3V0XSA9IHVzZVN0YXRlKGZhbHNlKTtcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICAvLyBlc2xpbnQtZGlzYWJsZS1uZXh0LWxpbmUgcmVhY3QtaG9va3MvZXhoYXVzdGl2ZS1kZXBzXG4gIH0sIFtdKTtcbiAgY29uc3QgW3Rvb2xKU1gsIHNldFRvb2xKU1hJbnRlcm5hbF0gPSB1c2VTdGF0ZTx7XG4gICAganN4OiBSZWFjdC5SZWFjdE5vZGUgfCBudWxsO1xuICAgIHNob3VsZEhpZGVQcm9tcHRJbnB1dDogYm9vbGVhbjtcbiAgICBzaG91bGRDb250aW51ZUFuaW1hdGlvbj86IHRydWU7XG4gICAgc2hvd1NwaW5uZXI/OiBib29sZWFuO1xuICAgIGlzTG9jYWxKU1hDb21tYW5kPzogYm9vbGVhbjtcbiAgICBpc0ltbWVkaWF0ZT86IGJvb2xlYW47XG4gIH0gfCBudWxsPihudWxsKTtcblxuICAvLyBUcmFjayBsb2NhbCBKU1ggY29tbWFuZHMgc2VwYXJhdGVseSBzbyB0b29scyBjYW4ndCBvdmVyd3JpdGUgdGhlbS5cbiAgLy8gVGhpcyBlbmFibGVzIFwiaW1tZWRpYXRlXCIgY29tbWFuZHMgKGxpa2UgL2J0dykgdG8gcGVyc2lzdCB3aGlsZSBDbGF1ZGUgaXMgcHJvY2Vzc2luZy5cbiAgY29uc3QgbG9jYWxKU1hDb21tYW5kUmVmID0gdXNlUmVmPHtcbiAgICBqc3g6IFJlYWN0LlJlYWN0Tm9kZSB8IG51bGw7XG4gICAgc2hvdWxkSGlkZVByb21wdElucHV0OiBib29sZWFuO1xuICAgIHNob3VsZENvbnRpbnVlQW5pbWF0aW9uPzogdHJ1ZTtcbiAgICBzaG93U3Bpbm5lcj86IGJvb2xlYW47XG4gICAgaXNMb2NhbEpTWENvbW1hbmQ6IHRydWU7XG4gIH0gfCBudWxsPihudWxsKTtcblxuICAvLyBXcmFwcGVyIGZvciBzZXRUb29sSlNYIHRoYXQgcHJlc2VydmVzIGxvY2FsIEpTWCBjb21tYW5kcyAobGlrZSAvYnR3KS5cbiAgLy8gV2hlbiBhIGxvY2FsIEpTWCBjb21tYW5kIGlzIGFjdGl2ZSwgd2UgaWdub3JlIHVwZGF0ZXMgZnJvbSB0b29sc1xuICAvLyB1bmxlc3MgdGhleSBleHBsaWNpdGx5IHNldCBjbGVhckxvY2FsSlNYOiB0cnVlIChmcm9tIG9uRG9uZSBjYWxsYmFja3MpLlxuICAvL1xuICAvLyBUTyBBREQgQSBORVcgSU1NRURJQVRFIENPTU1BTkQ6XG4gIC8vIDEuIFNldCBgaW1tZWRpYXRlOiB0cnVlYCBpbiB0aGUgY29tbWFuZCBkZWZpbml0aW9uXG4gIC8vIDIuIFNldCBgaXNMb2NhbEpTWENvbW1hbmQ6IHRydWVgIHdoZW4gY2FsbGluZyBzZXRUb29sSlNYIGluIHRoZSBjb21tYW5kJ3MgSlNYXG4gIC8vIDMuIEluIHRoZSBvbkRvbmUgY2FsbGJhY2ssIHVzZSBgc2V0VG9vbEpTWCh7IGpzeDogbnVsbCwgc2hvdWxkSGlkZVByb21wdElucHV0OiBmYWxzZSwgY2xlYXJMb2NhbEpTWDogdHJ1ZSB9KWBcbiAgLy8gICAgdG8gZXhwbGljaXRseSBjbGVhciB0aGUgb3ZlcmxheSB3aGVuIHRoZSB1c2VyIGRpc21pc3NlcyBpdFxuICBjb25zdCBzZXRUb29sSlNYID0gdXNlQ2FsbGJhY2soKGFyZ3M6IHtcbiAgICBqc3g6IFJlYWN0LlJlYWN0Tm9kZSB8IG51bGw7XG4gICAgc2hvdWxkSGlkZVByb21wdElucHV0OiBib29sZWFuO1xuICAgIHNob3VsZENvbnRpbnVlQW5pbWF0aW9uPzogdHJ1ZTtcbiAgICBzaG93U3Bpbm5lcj86IGJvb2xlYW47XG4gICAgaXNMb2NhbEpTWENvbW1hbmQ/OiBib29sZWFuO1xuICAgIGNsZWFyTG9jYWxKU1g/OiBib29sZWFuO1xuICB9IHwgbnVsbCkgPT4ge1xuICAgIC8vIElmIHNldHRpbmcgYSBsb2NhbCBKU1ggY29tbWFuZCwgc3RvcmUgaXQgaW4gdGhlIHJlZlxuICAgIGlmIChhcmdzPy5pc0xvY2FsSlNYQ29tbWFuZCkge1xuICAgICAgY29uc3Qge1xuICAgICAgICBjbGVhckxvY2FsSlNYOiBfLFxuICAgICAgICAuLi5yZXN0XG4gICAgICB9ID0gYXJncztcbiAgICAgIGxvY2FsSlNYQ29tbWFuZFJlZi5jdXJyZW50ID0ge1xuICAgICAgICAuLi5yZXN0LFxuICAgICAgICBpc0xvY2FsSlNYQ29tbWFuZDogdHJ1ZVxuICAgICAgfTtcbiAgICAgIHNldFRvb2xKU1hJbnRlcm5hbChyZXN0KTtcbiAgICAgIHJldHVybjtcbiAgICB9XG5cbiAgICAvLyBJZiB0aGVyZSdzIGFuIGFjdGl2ZSBsb2NhbCBKU1ggY29tbWFuZCBpbiB0aGUgcmVmXG4gICAgaWYgKGxvY2FsSlNYQ29tbWFuZFJlZi5jdXJyZW50KSB7XG4gICAgICAvLyBBbGxvdyBjbGVhcmluZyBvbmx5IGlmIGV4cGxpY2l0bHkgcmVxdWVzdGVkIChmcm9tIG9uRG9uZSBjYWxsYmFja3MpXG4gICAgICBpZiAoYXJncz8uY2xlYXJMb2NhbEpTWCkge1xuICAgICAgICBsb2NhbEpTWENvbW1hbmRSZWYuY3VycmVudCA9IG51bGw7XG4gICAgICAgIHNldFRvb2xKU1hJbnRlcm5hbChudWxsKTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgLy8gT3RoZXJ3aXNlLCBrZWVwIHRoZSBsb2NhbCBKU1ggY29tbWFuZCB2aXNpYmxlIC0gaWdub3JlIHRvb2wgdXBkYXRlc1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIC8vIE5vIGFjdGl2ZSBsb2NhbCBKU1ggY29tbWFuZCwgYWxsb3cgYW55IHVwZGF0ZVxuICAgIGlmIChhcmdzPy5jbGVhckxvY2FsSlNYKSB7XG4gICAgICBzZXRUb29sSlNYSW50ZXJuYWwobnVsbCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHNldFRvb2xKU1hJbnRlcm5hbChhcmdzKTtcbiAgfSwgW10pO1xuICBjb25zdCBbdG9vbFVzZUNvbmZpcm1RdWV1ZSwgc2V0VG9vbFVzZUNvbmZpcm1RdWV1ZV0gPSB1c2VTdGF0ZTxUb29sVXNlQ29uZmlybVtdPihbXSk7XG4gIC8vIFN0aWNreSBmb290ZXIgSlNYIHJlZ2lzdGVyZWQgYnkgcGVybWlzc2lvbiByZXF1ZXN0IGNvbXBvbmVudHMgKGN1cnJlbnRseVxuICAvLyBvbmx5IEV4aXRQbGFuTW9kZVBlcm1pc3Npb25SZXF1ZXN0KS4gUmVuZGVycyBpbiBGdWxsc2NyZWVuTGF5b3V0J3MgYGJvdHRvbWBcbiAgLy8gc2xvdCBzbyByZXNwb25zZSBvcHRpb25zIHN0YXkgdmlzaWJsZSB3aGlsZSB0aGUgdXNlciBzY3JvbGxzIGEgbG9uZyBwbGFuLlxuICBjb25zdCBbcGVybWlzc2lvblN0aWNreUZvb3Rlciwgc2V0UGVybWlzc2lvblN0aWNreUZvb3Rlcl0gPSB1c2VTdGF0ZTxSZWFjdC5SZWFjdE5vZGUgfCBudWxsPihudWxsKTtcbiAgY29uc3QgW3NhbmRib3hQZXJtaXNzaW9uUmVxdWVzdFF1ZXVlLCBzZXRTYW5kYm94UGVybWlzc2lvblJlcXVlc3RRdWV1ZV0gPSB1c2VTdGF0ZTxBcnJheTx7XG4gICAgaG9zdFBhdHRlcm46IE5ldHdvcmtIb3N0UGF0dGVybjtcbiAgICByZXNvbHZlUHJvbWlzZTogKGFsbG93Q29ubmVjdGlvbjogYm9vbGVhbikgPT4gdm9pZDtcbiAgfT4+KFtdKTtcbiAgY29uc3QgW3Byb21wdFF1ZXVlLCBzZXRQcm9tcHRRdWV1ZV0gPSB1c2VTdGF0ZTxBcnJheTx7XG4gICAgcmVxdWVzdDogUHJvbXB0UmVxdWVzdDtcbiAgICB0aXRsZTogc3RyaW5nO1xuICAgIHRvb2xJbnB1dFN1bW1hcnk/OiBzdHJpbmcgfCBudWxsO1xuICAgIHJlc29sdmU6IChyZXNwb25zZTogUHJvbXB0UmVzcG9uc2UpID0+IHZvaWQ7XG4gICAgcmVqZWN0OiAoZXJyb3I6IEVycm9yKSA9PiB2b2lkO1xuICB9Pj4oW10pO1xuXG4gIC8vIFRyYWNrIGJyaWRnZSBjbGVhbnVwIGZ1bmN0aW9ucyBmb3Igc2FuZGJveCBwZXJtaXNzaW9uIHJlcXVlc3RzIHNvIHRoZVxuICAvLyBsb2NhbCBkaWFsb2cgaGFuZGxlciBjYW4gY2FuY2VsIHRoZSByZW1vdGUgcHJvbXB0IHdoZW4gdGhlIGxvY2FsIHVzZXJcbiAgLy8gcmVzcG9uZHMgZmlyc3QuIEtleWVkIGJ5IGhvc3QgdG8gc3VwcG9ydCBjb25jdXJyZW50IHNhbWUtaG9zdCByZXF1ZXN0cy5cbiAgY29uc3Qgc2FuZGJveEJyaWRnZUNsZWFudXBSZWYgPSB1c2VSZWY8TWFwPHN0cmluZywgQXJyYXk8KCkgPT4gdm9pZD4+PihuZXcgTWFwKCkpO1xuXG4gIC8vIC0tIFRlcm1pbmFsIHRpdGxlIG1hbmFnZW1lbnRcbiAgLy8gU2Vzc2lvbiB0aXRsZSAoc2V0IHZpYSAvcmVuYW1lIG9yIHJlc3RvcmVkIG9uIHJlc3VtZSkgd2lucyBvdmVyXG4gIC8vIHRoZSBhZ2VudCBuYW1lLCB3aGljaCB3aW5zIG92ZXIgdGhlIEhhaWt1LWV4dHJhY3RlZCB0b3BpYztcbiAgLy8gYWxsIGZhbGwgYmFjayB0byB0aGUgcHJvZHVjdCBuYW1lLlxuICBjb25zdCB0ZXJtaW5hbFRpdGxlRnJvbVJlbmFtZSA9IHVzZUFwcFN0YXRlKHMgPT4gcy5zZXR0aW5ncy50ZXJtaW5hbFRpdGxlRnJvbVJlbmFtZSkgIT09IGZhbHNlO1xuICBjb25zdCBzZXNzaW9uVGl0bGUgPSB0ZXJtaW5hbFRpdGxlRnJvbVJlbmFtZSA/IGdldEN1cnJlbnRTZXNzaW9uVGl0bGUoZ2V0U2Vzc2lvbklkKCkpIDogdW5kZWZpbmVkO1xuICBjb25zdCBbaGFpa3VUaXRsZSwgc2V0SGFpa3VUaXRsZV0gPSB1c2VTdGF0ZTxzdHJpbmc+KCk7XG4gIC8vIEdhdGVzIHRoZSBvbmUtc2hvdCBIYWlrdSBjYWxsIHRoYXQgZ2VuZXJhdGVzIHRoZSB0YWIgdGl0bGUuIFNlZWRlZCB0cnVlXG4gIC8vIG9uIHJlc3VtZSAoaW5pdGlhbE1lc3NhZ2VzIHByZXNlbnQpIHNvIHdlIGRvbid0IHJlLXRpdGxlIGEgcmVzdW1lZFxuICAvLyBzZXNzaW9uIGZyb20gbWlkLWNvbnZlcnNhdGlvbiBjb250ZXh0LlxuICBjb25zdCBoYWlrdVRpdGxlQXR0ZW1wdGVkUmVmID0gdXNlUmVmKChpbml0aWFsTWVzc2FnZXM/Lmxlbmd0aCA/PyAwKSA+IDApO1xuICBjb25zdCBhZ2VudFRpdGxlID0gbWFpblRocmVhZEFnZW50RGVmaW5pdGlvbj8uYWdlbnRUeXBlO1xuICBjb25zdCB0ZXJtaW5hbFRpdGxlID0gc2Vzc2lvblRpdGxlID8/IGFnZW50VGl0bGUgPz8gaGFpa3VUaXRsZSA/PyBMT09NX1BST0RVQ1RfTkFNRTtcbiAgY29uc3QgaXNXYWl0aW5nRm9yQXBwcm92YWwgPSB0b29sVXNlQ29uZmlybVF1ZXVlLmxlbmd0aCA+IDAgfHwgcHJvbXB0UXVldWUubGVuZ3RoID4gMCB8fCBwZW5kaW5nV29ya2VyUmVxdWVzdCB8fCBwZW5kaW5nU2FuZGJveFJlcXVlc3Q7XG4gIC8vIExvY2FsLWpzeCBjb21tYW5kcyAobGlrZSAvcGx1Z2luLCAvY29uZmlnKSBzaG93IHVzZXItZmFjaW5nIGRpYWxvZ3MgdGhhdFxuICAvLyB3YWl0IGZvciBpbnB1dC4gUmVxdWlyZSBqc3ggIT0gbnVsbCDigJQgaWYgdGhlIGZsYWcgaXMgc3R1Y2sgdHJ1ZSBidXQganN4XG4gIC8vIGlzIG51bGwsIHRyZWF0IGFzIG5vdC1zaG93aW5nIHNvIFRleHRJbnB1dCBmb2N1cyBhbmQgcXVldWUgcHJvY2Vzc29yXG4gIC8vIGFyZW4ndCBkZWFkbG9ja2VkIGJ5IGEgcGhhbnRvbSBvdmVybGF5LlxuICBjb25zdCBpc1Nob3dpbmdMb2NhbEpTWENvbW1hbmQgPSB0b29sSlNYPy5pc0xvY2FsSlNYQ29tbWFuZCA9PT0gdHJ1ZSAmJiB0b29sSlNYPy5qc3ggIT0gbnVsbDtcbiAgY29uc3QgdGl0bGVJc0FuaW1hdGluZyA9IGlzTG9hZGluZyAmJiAhaXNXYWl0aW5nRm9yQXBwcm92YWwgJiYgIWlzU2hvd2luZ0xvY2FsSlNYQ29tbWFuZDtcbiAgLy8gVGl0bGUgYW5pbWF0aW9uIHN0YXRlIGxpdmVzIGluIDxBbmltYXRlZFRlcm1pbmFsVGl0bGU+IHNvIHRoZSA5NjBtcyB0aWNrXG4gIC8vIGRvZXNuJ3QgcmUtcmVuZGVyIFJFUEwuIHRpdGxlRGlzYWJsZWQvdGVybWluYWxUaXRsZSBhcmUgc3RpbGwgY29tcHV0ZWRcbiAgLy8gaGVyZSBiZWNhdXNlIG9uUXVlcnlJbXBsIHJlYWRzIHRoZW0gKGJhY2tncm91bmQgc2Vzc2lvbiBkZXNjcmlwdGlvbixcbiAgLy8gaGFpa3UgdGl0bGUgZXh0cmFjdGlvbiBnYXRlKS5cblxuICAvLyBQcmV2ZW50IG1hY09TIGZyb20gc2xlZXBpbmcgd2hpbGUgQ2xhdWRlIGlzIHdvcmtpbmdcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBpZiAoaXNMb2FkaW5nICYmICFpc1dhaXRpbmdGb3JBcHByb3ZhbCAmJiAhaXNTaG93aW5nTG9jYWxKU1hDb21tYW5kKSB7XG4gICAgICBzdGFydFByZXZlbnRTbGVlcCgpO1xuICAgICAgcmV0dXJuICgpID0+IHN0b3BQcmV2ZW50U2xlZXAoKTtcbiAgICB9XG4gIH0sIFtpc0xvYWRpbmcsIGlzV2FpdGluZ0ZvckFwcHJvdmFsLCBpc1Nob3dpbmdMb2NhbEpTWENvbW1hbmRdKTtcbiAgY29uc3Qgc2Vzc2lvblN0YXR1czogVGFiU3RhdHVzS2luZCA9IGlzV2FpdGluZ0ZvckFwcHJvdmFsIHx8IGlzU2hvd2luZ0xvY2FsSlNYQ29tbWFuZCA/ICd3YWl0aW5nJyA6IGlzTG9hZGluZyA/ICdidXN5JyA6ICdpZGxlJztcbiAgY29uc3Qgd2FpdGluZ0ZvciA9IHNlc3Npb25TdGF0dXMgIT09ICd3YWl0aW5nJyA/IHVuZGVmaW5lZCA6IHRvb2xVc2VDb25maXJtUXVldWUubGVuZ3RoID4gMCA/IGBhcHByb3ZlICR7dG9vbFVzZUNvbmZpcm1RdWV1ZVswXSEudG9vbC5uYW1lfWAgOiBwZW5kaW5nV29ya2VyUmVxdWVzdCA/ICd3b3JrZXIgcmVxdWVzdCcgOiBwZW5kaW5nU2FuZGJveFJlcXVlc3QgPyAnc2FuZGJveCByZXF1ZXN0JyA6IGlzU2hvd2luZ0xvY2FsSlNYQ29tbWFuZCA/ICdkaWFsb2cgb3BlbicgOiAnaW5wdXQgbmVlZGVkJztcblxuICAvLyBQdXNoIHN0YXR1cyB0byB0aGUgUElEIGZpbGUgZm9yIGBjbGF1ZGUgcHNgLiBGaXJlLWFuZC1mb3JnZXQ7IHBzIGZhbGxzXG4gIC8vIGJhY2sgdG8gdHJhbnNjcmlwdC10YWlsIGRlcml2YXRpb24gd2hlbiB0aGlzIGlzIG1pc3Npbmcvc3RhbGUuXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKGZlYXR1cmUoJ0JHX1NFU1NJT05TJykpIHtcbiAgICAgIHZvaWQgdXBkYXRlU2Vzc2lvbkFjdGl2aXR5KHtcbiAgICAgICAgc3RhdHVzOiBzZXNzaW9uU3RhdHVzLFxuICAgICAgICB3YWl0aW5nRm9yXG4gICAgICB9KTtcbiAgICB9XG4gIH0sIFtzZXNzaW9uU3RhdHVzLCB3YWl0aW5nRm9yXSk7XG5cbiAgLy8gM1AgZGVmYXVsdDogb2ZmIOKAlCBPU0MgMjEzMzcgaXMgYW50LW9ubHkgd2hpbGUgdGhlIHNwZWMgc3RhYmlsaXplcy5cbiAgLy8gR2F0ZWQgc28gd2UgY2FuIHJvbGwgYmFjayBpZiB0aGUgc2lkZWJhciBpbmRpY2F0b3IgY29uZmxpY3RzIHdpdGhcbiAgLy8gdGhlIHRpdGxlIHNwaW5uZXIgaW4gdGVybWluYWxzIHRoYXQgcmVuZGVyIGJvdGguIFdoZW4gdGhlIGZsYWcgaXNcbiAgLy8gb24sIHRoZSB1c2VyLWZhY2luZyBjb25maWcgc2V0dGluZyBjb250cm9scyB3aGV0aGVyIGl0J3MgYWN0aXZlLlxuICBjb25zdCB0YWJTdGF0dXNHYXRlRW5hYmxlZCA9IGdldEZlYXR1cmVWYWx1ZV9DQUNIRURfTUFZX0JFX1NUQUxFKCd0ZW5ndV90ZXJtaW5hbF9zaWRlYmFyJywgZmFsc2UpO1xuICBjb25zdCBzaG93U3RhdHVzSW5UZXJtaW5hbFRhYiA9IHRhYlN0YXR1c0dhdGVFbmFibGVkICYmIChnZXRHbG9iYWxDb25maWcoKS5zaG93U3RhdHVzSW5UZXJtaW5hbFRhYiA/PyBmYWxzZSk7XG4gIHVzZVRhYlN0YXR1cyh0aXRsZURpc2FibGVkIHx8ICFzaG93U3RhdHVzSW5UZXJtaW5hbFRhYiA/IG51bGwgOiBzZXNzaW9uU3RhdHVzKTtcblxuICAvLyBSZWdpc3RlciB0aGUgbGVhZGVyJ3Mgc2V0VG9vbFVzZUNvbmZpcm1RdWV1ZSBmb3IgaW4tcHJvY2VzcyB0ZWFtbWF0ZXNcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICByZWdpc3RlckxlYWRlclRvb2xVc2VDb25maXJtUXVldWUoc2V0VG9vbFVzZUNvbmZpcm1RdWV1ZSk7XG4gICAgcmV0dXJuICgpID0+IHVucmVnaXN0ZXJMZWFkZXJUb29sVXNlQ29uZmlybVF1ZXVlKCk7XG4gIH0sIFtzZXRUb29sVXNlQ29uZmlybVF1ZXVlXSk7XG4gIGNvbnN0IFttZXNzYWdlcywgcmF3U2V0TWVzc2FnZXNdID0gdXNlU3RhdGU8TWVzc2FnZVR5cGVbXT4oaW5pdGlhbE1lc3NhZ2VzID8/IFtdKTtcbiAgY29uc3QgbWVzc2FnZXNSZWYgPSB1c2VSZWYobWVzc2FnZXMpO1xuICAvLyBTdG9yZXMgdGhlIHdpbGxvd01vZGUgdmFyaWFudCB0aGF0IHdhcyBzaG93biAob3IgZmFsc2UgaWYgbm8gaGludCBzaG93bikuXG4gIC8vIENhcHR1cmVkIGF0IGhpbnRfc2hvd24gdGltZSBzbyBoaW50X2NvbnZlcnRlZCB0ZWxlbWV0cnkgcmVwb3J0cyB0aGUgc2FtZVxuICAvLyB2YXJpYW50IOKAlCB0aGUgR3Jvd3RoQm9vayB2YWx1ZSBzaG91bGRuJ3QgY2hhbmdlIG1pZC1zZXNzaW9uLCBidXQgcmVhZGluZ1xuICAvLyBpdCBvbmNlIGd1YXJhbnRlZXMgY29uc2lzdGVuY3kgYmV0d2VlbiB0aGUgcGFpcmVkIGV2ZW50cy5cbiAgY29uc3QgaWRsZUhpbnRTaG93blJlZiA9IHVzZVJlZjxzdHJpbmcgfCBmYWxzZT4oZmFsc2UpO1xuICAvLyBXcmFwIHNldE1lc3NhZ2VzIHNvIG1lc3NhZ2VzUmVmIGlzIGFsd2F5cyBjdXJyZW50IHRoZSBpbnN0YW50IHRoZVxuICAvLyBjYWxsIHJldHVybnMg4oCUIG5vdCB3aGVuIFJlYWN0IGxhdGVyIHByb2Nlc3NlcyB0aGUgYmF0Y2guICBBcHBseSB0aGVcbiAgLy8gdXBkYXRlciBlYWdlcmx5IGFnYWluc3QgdGhlIHJlZiwgdGhlbiBoYW5kIFJlYWN0IHRoZSBjb21wdXRlZCB2YWx1ZVxuICAvLyAobm90IHRoZSBmdW5jdGlvbikuICByYXdTZXRNZXNzYWdlcyBiYXRjaGluZyBiZWNvbWVzIGxhc3Qtd3JpdGUtd2lucyxcbiAgLy8gYW5kIHRoZSBsYXN0IHdyaXRlIGlzIGNvcnJlY3QgYmVjYXVzZSBlYWNoIGNhbGwgY29tcG9zZXMgYWdhaW5zdCB0aGVcbiAgLy8gYWxyZWFkeS11cGRhdGVkIHJlZi4gIFRoaXMgaXMgdGhlIFp1c3RhbmQgcGF0dGVybjogcmVmIGlzIHNvdXJjZSBvZlxuICAvLyB0cnV0aCwgUmVhY3Qgc3RhdGUgaXMgdGhlIHJlbmRlciBwcm9qZWN0aW9uLiAgV2l0aG91dCB0aGlzLCBwYXRoc1xuICAvLyB0aGF0IHF1ZXVlIGZ1bmN0aW9uYWwgdXBkYXRlcnMgdGhlbiBzeW5jaHJvbm91c2x5IHJlYWQgdGhlIHJlZlxuICAvLyAoZS5nLiBoYW5kbGVTcGVjdWxhdGlvbkFjY2VwdCDihpIgb25RdWVyeSkgc2VlIHN0YWxlIGRhdGEuXG4gIGNvbnN0IHNldE1lc3NhZ2VzID0gdXNlQ2FsbGJhY2soKGFjdGlvbjogUmVhY3QuU2V0U3RhdGVBY3Rpb248TWVzc2FnZVR5cGVbXT4pID0+IHtcbiAgICBjb25zdCBwcmV2ID0gbWVzc2FnZXNSZWYuY3VycmVudDtcbiAgICBjb25zdCBuZXh0ID0gdHlwZW9mIGFjdGlvbiA9PT0gJ2Z1bmN0aW9uJyA/IGFjdGlvbihtZXNzYWdlc1JlZi5jdXJyZW50KSA6IGFjdGlvbjtcbiAgICBtZXNzYWdlc1JlZi5jdXJyZW50ID0gbmV4dDtcbiAgICBpZiAobmV4dC5sZW5ndGggPCB1c2VySW5wdXRCYXNlbGluZVJlZi5jdXJyZW50KSB7XG4gICAgICAvLyBTaHJhbmsgKGNvbXBhY3QvcmV3aW5kL2NsZWFyKSDigJQgY2xhbXAgc28gcGxhY2Vob2xkZXJUZXh0J3MgbGVuZ3RoXG4gICAgICAvLyBjaGVjayBjYW4ndCBnbyBzdGFsZS5cbiAgICAgIHVzZXJJbnB1dEJhc2VsaW5lUmVmLmN1cnJlbnQgPSAwO1xuICAgIH0gZWxzZSBpZiAobmV4dC5sZW5ndGggPiBwcmV2Lmxlbmd0aCAmJiB1c2VyTWVzc2FnZVBlbmRpbmdSZWYuY3VycmVudCkge1xuICAgICAgLy8gR3JldyB3aGlsZSB0aGUgc3VibWl0dGVkIHVzZXIgbWVzc2FnZSBoYXNuJ3QgbGFuZGVkIHlldC4gSWYgdGhlXG4gICAgICAvLyBhZGRlZCBtZXNzYWdlcyBkb24ndCBpbmNsdWRlIGl0IChicmlkZ2Ugc3RhdHVzLCBob29rIHJlc3VsdHMsXG4gICAgICAvLyBzY2hlZHVsZWQgdGFza3MgbGFuZGluZyBhc3luYyBkdXJpbmcgcHJvY2Vzc1VzZXJJbnB1dEJhc2UpLCBidW1wXG4gICAgICAvLyBiYXNlbGluZSBzbyB0aGUgcGxhY2Vob2xkZXIgc3RheXMgdmlzaWJsZS4gT25jZSB0aGUgdXNlciBtZXNzYWdlXG4gICAgICAvLyBsYW5kcywgc3RvcCB0cmFja2luZyDigJQgbGF0ZXIgYWRkaXRpb25zIChhc3Npc3RhbnQgc3RyZWFtKSBzaG91bGRcbiAgICAgIC8vIG5vdCByZS1zaG93IHRoZSBwbGFjZWhvbGRlci5cbiAgICAgIGNvbnN0IGRlbHRhID0gbmV4dC5sZW5ndGggLSBwcmV2Lmxlbmd0aDtcbiAgICAgIGNvbnN0IGFkZGVkID0gcHJldi5sZW5ndGggPT09IDAgfHwgbmV4dFswXSA9PT0gcHJldlswXSA/IG5leHQuc2xpY2UoLWRlbHRhKSA6IG5leHQuc2xpY2UoMCwgZGVsdGEpO1xuICAgICAgaWYgKGFkZGVkLnNvbWUoaXNIdW1hblR1cm4pKSB7XG4gICAgICAgIHVzZXJNZXNzYWdlUGVuZGluZ1JlZi5jdXJyZW50ID0gZmFsc2U7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICB1c2VySW5wdXRCYXNlbGluZVJlZi5jdXJyZW50ID0gbmV4dC5sZW5ndGg7XG4gICAgICB9XG4gICAgfVxuICAgIHJhd1NldE1lc3NhZ2VzKG5leHQpO1xuICB9LCBbXSk7XG4gIC8vIENhcHR1cmUgdGhlIGJhc2VsaW5lIG1lc3NhZ2UgY291bnQgYWxvbmdzaWRlIHRoZSBwbGFjZWhvbGRlciB0ZXh0IHNvXG4gIC8vIHRoZSByZW5kZXIgY2FuIGhpZGUgaXQgb25jZSBkaXNwbGF5ZWRNZXNzYWdlcyBncm93cyBwYXN0IHRoZSBiYXNlbGluZS5cbiAgY29uc3Qgc2V0VXNlcklucHV0T25Qcm9jZXNzaW5nID0gdXNlQ2FsbGJhY2soKGlucHV0OiBzdHJpbmcgfCB1bmRlZmluZWQpID0+IHtcbiAgICBpZiAoaW5wdXQgIT09IHVuZGVmaW5lZCkge1xuICAgICAgdXNlcklucHV0QmFzZWxpbmVSZWYuY3VycmVudCA9IG1lc3NhZ2VzUmVmLmN1cnJlbnQubGVuZ3RoO1xuICAgICAgdXNlck1lc3NhZ2VQZW5kaW5nUmVmLmN1cnJlbnQgPSB0cnVlO1xuICAgIH0gZWxzZSB7XG4gICAgICB1c2VyTWVzc2FnZVBlbmRpbmdSZWYuY3VycmVudCA9IGZhbHNlO1xuICAgIH1cbiAgICBzZXRVc2VySW5wdXRPblByb2Nlc3NpbmdSYXcoaW5wdXQpO1xuICB9LCBbXSk7XG4gIC8vIEZ1bGxzY3JlZW46IHRyYWNrIHRoZSB1bnNlZW4tZGl2aWRlciBwb3NpdGlvbi4gZGl2aWRlckluZGV4IGNoYW5nZXNcbiAgLy8gb25seSB+dHdpY2Uvc2Nyb2xsLXNlc3Npb24gKGZpcnN0IHNjcm9sbC1hd2F5ICsgcmVwaW4pLiBwaWxsVmlzaWJsZVxuICAvLyBhbmQgc3RpY2t5UHJvbXB0IG5vdyBsaXZlIGluIEZ1bGxzY3JlZW5MYXlvdXQg4oCUIHRoZXkgc3Vic2NyaWJlIHRvXG4gIC8vIFNjcm9sbEJveCBkaXJlY3RseSBzbyBwZXItZnJhbWUgc2Nyb2xsIG5ldmVyIHJlLXJlbmRlcnMgUkVQTC5cbiAgY29uc3Qge1xuICAgIGRpdmlkZXJJbmRleCxcbiAgICBkaXZpZGVyWVJlZixcbiAgICBvblNjcm9sbEF3YXksXG4gICAgb25SZXBpbixcbiAgICBqdW1wVG9OZXcsXG4gICAgc2hpZnREaXZpZGVyXG4gIH0gPSB1c2VVbnNlZW5EaXZpZGVyKG1lc3NhZ2VzLmxlbmd0aCk7XG4gIGlmIChmZWF0dXJlKCdBV0FZX1NVTU1BUlknKSkge1xuICAgIC8vIGJpb21lLWlnbm9yZSBsaW50L2NvcnJlY3RuZXNzL3VzZUhvb2tBdFRvcExldmVsOiBmZWF0dXJlKCkgaXMgYSBjb21waWxlLXRpbWUgY29uc3RhbnRcbiAgICB1c2VBd2F5U3VtbWFyeShtZXNzYWdlcywgc2V0TWVzc2FnZXMsIGlzTG9hZGluZyk7XG4gIH1cbiAgY29uc3QgW2N1cnNvciwgc2V0Q3Vyc29yXSA9IHVzZVN0YXRlPE1lc3NhZ2VBY3Rpb25zU3RhdGUgfCBudWxsPihudWxsKTtcbiAgY29uc3QgY3Vyc29yTmF2UmVmID0gdXNlUmVmPE1lc3NhZ2VBY3Rpb25zTmF2IHwgbnVsbD4obnVsbCk7XG4gIC8vIE1lbW9pemVkIHNvIE1lc3NhZ2VzJyBSZWFjdC5tZW1vIGhvbGRzLlxuICBjb25zdCB1bnNlZW5EaXZpZGVyID0gdXNlTWVtbygoKSA9PiBjb21wdXRlVW5zZWVuRGl2aWRlcihtZXNzYWdlcywgZGl2aWRlckluZGV4KSxcbiAgLy8gZXNsaW50LWRpc2FibGUtbmV4dC1saW5lIHJlYWN0LWhvb2tzL2V4aGF1c3RpdmUtZGVwcyAtLSBsZW5ndGggY2hhbmdlIGNvdmVycyBhcHBlbmRzOyB1c2VVbnNlZW5EaXZpZGVyJ3MgY291bnQtZHJvcCBndWFyZCBjbGVhcnMgZGl2aWRlckluZGV4IG9uIHJlcGxhY2UvcmV3aW5kXG4gIFtkaXZpZGVySW5kZXgsIG1lc3NhZ2VzLmxlbmd0aF0pO1xuICAvLyBSZS1waW4gc2Nyb2xsIHRvIGJvdHRvbSBhbmQgY2xlYXIgdGhlIHVuc2Vlbi1tZXNzYWdlcyBiYXNlbGluZS4gQ2FsbGVkXG4gIC8vIG9uIGFueSB1c2VyLWRyaXZlbiByZXR1cm4tdG8tbGl2ZSBhY3Rpb24gKHN1Ym1pdCwgdHlwZS1pbnRvLWVtcHR5LFxuICAvLyBvdmVybGF5IGFwcGVhci9kaXNtaXNzKS5cbiAgY29uc3QgcmVwaW5TY3JvbGwgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgc2Nyb2xsUmVmLmN1cnJlbnQ/LnNjcm9sbFRvQm90dG9tKCk7XG4gICAgb25SZXBpbigpO1xuICAgIHNldEN1cnNvcihudWxsKTtcbiAgfSwgW29uUmVwaW4sIHNldEN1cnNvcl0pO1xuICAvLyBCYWNrc3RvcCBmb3IgdGhlIHN1Ym1pdC1oYW5kbGVyIHJlcGluIGF0IG9uU3VibWl0LiBJZiBhIGJ1ZmZlcmVkIHN0ZGluXG4gIC8vIGV2ZW50ICh3aGVlbC9kcmFnKSByYWNlcyBiZXR3ZWVuIGhhbmRsZXItZmlyZSBhbmQgc3RhdGUtY29tbWl0LCB0aGVcbiAgLy8gaGFuZGxlcidzIHNjcm9sbFRvQm90dG9tIGNhbiBiZSB1bmRvbmUuIFRoaXMgZWZmZWN0IGZpcmVzIG9uIHRoZSByZW5kZXJcbiAgLy8gd2hlcmUgdGhlIHVzZXIncyBtZXNzYWdlIGFjdHVhbGx5IGxhbmRzIOKAlCB0aWVkIHRvIFJlYWN0J3MgY29tbWl0IGN5Y2xlLFxuICAvLyBzbyBpdCBjYW4ndCByYWNlIHdpdGggc3RkaW4uIEtleWVkIG9uIGxhc3RNc2cgaWRlbnRpdHkgKG5vdCBtZXNzYWdlcy5sZW5ndGgpXG4gIC8vIHNvIHVzZUFzc2lzdGFudEhpc3RvcnkncyBwcmVwZW5kcyBkb24ndCBzcHVyaW91c2x5IHJlcGluLlxuICBjb25zdCBsYXN0TXNnID0gbWVzc2FnZXMuYXQoLTEpO1xuICBjb25zdCBsYXN0TXNnSXNIdW1hbiA9IGxhc3RNc2cgIT0gbnVsbCAmJiBpc0h1bWFuVHVybihsYXN0TXNnKTtcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBpZiAobGFzdE1zZ0lzSHVtYW4pIHtcbiAgICAgIHJlcGluU2Nyb2xsKCk7XG4gICAgfVxuICB9LCBbbGFzdE1zZ0lzSHVtYW4sIGxhc3RNc2csIHJlcGluU2Nyb2xsXSk7XG4gIC8vIEFzc2lzdGFudC1jaGF0OiBsYXp5LWxvYWQgcmVtb3RlIGhpc3Rvcnkgb24gc2Nyb2xsLXVwLiBOby1vcCB1bmxlc3NcbiAgLy8gS0FJUk9TIGJ1aWxkICsgY29uZmlnLnZpZXdlck9ubHkuIGZlYXR1cmUoKSBpcyBidWlsZC10aW1lIGNvbnN0YW50IHNvXG4gIC8vIHRoZSBicmFuY2ggaXMgZGVhZC1jb2RlLWVsaW1pbmF0ZWQgaW4gbm9uLUtBSVJPUyBidWlsZHMgKHNhbWUgcGF0dGVyblxuICAvLyBhcyB1c2VVbnNlZW5EaXZpZGVyIGFib3ZlKS5cbiAgY29uc3Qge1xuICAgIG1heWJlTG9hZE9sZGVyXG4gIH0gPSBmZWF0dXJlKCdLQUlST1MnKSA/XG4gIC8vIGJpb21lLWlnbm9yZSBsaW50L2NvcnJlY3RuZXNzL3VzZUhvb2tBdFRvcExldmVsOiBmZWF0dXJlKCkgaXMgYSBjb21waWxlLXRpbWUgY29uc3RhbnRcbiAgdXNlQXNzaXN0YW50SGlzdG9yeSh7XG4gICAgY29uZmlnOiByZW1vdGVTZXNzaW9uQ29uZmlnLFxuICAgIHNldE1lc3NhZ2VzLFxuICAgIHNjcm9sbFJlZixcbiAgICBvblByZXBlbmQ6IHNoaWZ0RGl2aWRlclxuICB9KSA6IEhJU1RPUllfU1RVQjtcbiAgLy8gQ29tcG9zZSB1c2VVbnNlZW5EaXZpZGVyJ3MgY2FsbGJhY2tzIHdpdGggdGhlIGxhenktbG9hZCB0cmlnZ2VyLlxuICBjb25zdCBjb21wb3NlZE9uU2Nyb2xsID0gdXNlQ2FsbGJhY2soKHN0aWNreTogYm9vbGVhbiwgaGFuZGxlOiBTY3JvbGxCb3hIYW5kbGUpID0+IHtcbiAgICBsYXN0VXNlclNjcm9sbFRzUmVmLmN1cnJlbnQgPSBEYXRlLm5vdygpO1xuICAgIGlmIChzdGlja3kpIHtcbiAgICAgIG9uUmVwaW4oKTtcbiAgICB9IGVsc2Uge1xuICAgICAgb25TY3JvbGxBd2F5KGhhbmRsZSk7XG4gICAgICBpZiAoZmVhdHVyZSgnS0FJUk9TJykpIG1heWJlTG9hZE9sZGVyKGhhbmRsZSk7XG4gICAgICAvLyBEaXNtaXNzIHRoZSBjb21wYW5pb24gYnViYmxlIG9uIHNjcm9sbCDigJQgaXQncyBhYnNvbHV0ZS1wb3NpdGlvbmVkXG4gICAgICAvLyBhdCBib3R0b20tcmlnaHQgYW5kIGNvdmVycyB0cmFuc2NyaXB0IGNvbnRlbnQuIFNjcm9sbGluZyA9IHVzZXIgaXNcbiAgICAgIC8vIHRyeWluZyB0byByZWFkIHNvbWV0aGluZyB1bmRlciBpdC5cbiAgICAgIGlmIChmZWF0dXJlKCdCVUREWScpKSB7XG4gICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gcHJldi5jb21wYW5pb25SZWFjdGlvbiA9PT0gdW5kZWZpbmVkID8gcHJldiA6IHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIGNvbXBhbmlvblJlYWN0aW9uOiB1bmRlZmluZWRcbiAgICAgICAgfSk7XG4gICAgICB9XG4gICAgfVxuICB9LCBbb25SZXBpbiwgb25TY3JvbGxBd2F5LCBtYXliZUxvYWRPbGRlciwgc2V0QXBwU3RhdGVdKTtcbiAgLy8gRGVmZXJyZWQgU2Vzc2lvblN0YXJ0IGhvb2sgbWVzc2FnZXMg4oCUIFJFUEwgcmVuZGVycyBpbW1lZGlhdGVseSBhbmRcbiAgLy8gaG9vayBtZXNzYWdlcyBhcmUgaW5qZWN0ZWQgd2hlbiB0aGV5IHJlc29sdmUuIGF3YWl0UGVuZGluZ0hvb2tzKClcbiAgLy8gbXVzdCBiZSBjYWxsZWQgYmVmb3JlIHRoZSBmaXJzdCBBUEkgY2FsbCBzbyB0aGUgbW9kZWwgc2VlcyBob29rIGNvbnRleHQuXG4gIGNvbnN0IGF3YWl0UGVuZGluZ0hvb2tzID0gdXNlRGVmZXJyZWRIb29rTWVzc2FnZXMocGVuZGluZ0hvb2tNZXNzYWdlcywgc2V0TWVzc2FnZXMpO1xuXG4gIC8vIERlZmVycmVkIG1lc3NhZ2VzIGZvciB0aGUgTWVzc2FnZXMgY29tcG9uZW50IOKAlCByZW5kZXJzIGF0IHRyYW5zaXRpb25cbiAgLy8gcHJpb3JpdHkgc28gdGhlIHJlY29uY2lsZXIgeWllbGRzIGV2ZXJ5IDVtcywga2VlcGluZyBpbnB1dCByZXNwb25zaXZlXG4gIC8vIHdoaWxlIHRoZSBleHBlbnNpdmUgbWVzc2FnZSBwcm9jZXNzaW5nIHBpcGVsaW5lIHJ1bnMuXG4gIGNvbnN0IGRlZmVycmVkTWVzc2FnZXMgPSB1c2VEZWZlcnJlZFZhbHVlKG1lc3NhZ2VzKTtcbiAgY29uc3QgZGVmZXJyZWRCZWhpbmQgPSBtZXNzYWdlcy5sZW5ndGggLSBkZWZlcnJlZE1lc3NhZ2VzLmxlbmd0aDtcbiAgaWYgKGRlZmVycmVkQmVoaW5kID4gMCkge1xuICAgIGxvZ0ZvckRlYnVnZ2luZyhgW3VzZURlZmVycmVkVmFsdWVdIE1lc3NhZ2VzIGRlZmVycmVkIGJ5ICR7ZGVmZXJyZWRCZWhpbmR9ICgke2RlZmVycmVkTWVzc2FnZXMubGVuZ3RofeKGkiR7bWVzc2FnZXMubGVuZ3RofSlgKTtcbiAgfVxuXG4gIC8vIEZyb3plbiBzdGF0ZSBmb3IgdHJhbnNjcmlwdCBtb2RlIC0gc3RvcmVzIGxlbmd0aHMgaW5zdGVhZCBvZiBjbG9uaW5nIGFycmF5cyBmb3IgbWVtb3J5IGVmZmljaWVuY3lcbiAgY29uc3QgW2Zyb3plblRyYW5zY3JpcHRTdGF0ZSwgc2V0RnJvemVuVHJhbnNjcmlwdFN0YXRlXSA9IHVzZVN0YXRlPHtcbiAgICBtZXNzYWdlc0xlbmd0aDogbnVtYmVyO1xuICAgIHN0cmVhbWluZ1Rvb2xVc2VzTGVuZ3RoOiBudW1iZXI7XG4gIH0gfCBudWxsPihudWxsKTtcbiAgLy8gSW5pdGlhbGl6ZSBpbnB1dCB3aXRoIGFueSBlYXJseSBpbnB1dCB0aGF0IHdhcyBjYXB0dXJlZCBiZWZvcmUgUkVQTCB3YXMgcmVhZHkuXG4gIC8vIFVzaW5nIGxhenkgaW5pdGlhbGl6YXRpb24gZW5zdXJlcyBjdXJzb3Igb2Zmc2V0IGlzIHNldCBjb3JyZWN0bHkgaW4gUHJvbXB0SW5wdXQuXG4gIGNvbnN0IFtpbnB1dFZhbHVlLCBzZXRJbnB1dFZhbHVlUmF3XSA9IHVzZVN0YXRlKCgpID0+IGNvbnN1bWVFYXJseUlucHV0KCkpO1xuICBjb25zdCBpbnB1dFZhbHVlUmVmID0gdXNlUmVmKGlucHV0VmFsdWUpO1xuICBpbnB1dFZhbHVlUmVmLmN1cnJlbnQgPSBpbnB1dFZhbHVlO1xuICBjb25zdCBpbnNlcnRUZXh0UmVmID0gdXNlUmVmPHtcbiAgICBpbnNlcnQ6ICh0ZXh0OiBzdHJpbmcpID0+IHZvaWQ7XG4gICAgc2V0SW5wdXRXaXRoQ3Vyc29yOiAodmFsdWU6IHN0cmluZywgY3Vyc29yOiBudW1iZXIpID0+IHZvaWQ7XG4gICAgY3Vyc29yT2Zmc2V0OiBudW1iZXI7XG4gIH0gfCBudWxsPihudWxsKTtcblxuICAvLyBXcmFwIHNldElucHV0VmFsdWUgdG8gY28tbG9jYXRlIHN1cHByZXNzaW9uIHN0YXRlIHVwZGF0ZXMuXG4gIC8vIEJvdGggc2V0U3RhdGUgY2FsbHMgaGFwcGVuIGluIHRoZSBzYW1lIHN5bmNocm9ub3VzIGNvbnRleHQgc28gUmVhY3RcbiAgLy8gYmF0Y2hlcyB0aGVtIGludG8gYSBzaW5nbGUgcmVuZGVyLCBlbGltaW5hdGluZyB0aGUgZXh0cmEgcmVuZGVyIHRoYXRcbiAgLy8gdGhlIHByZXZpb3VzIHVzZUVmZmVjdCDihpIgc2V0U3RhdGUgcGF0dGVybiBjYXVzZWQuXG4gIGNvbnN0IHNldElucHV0VmFsdWUgPSB1c2VDYWxsYmFjaygodmFsdWU6IHN0cmluZykgPT4ge1xuICAgIGlmICh0cnlTdWdnZXN0QmdQUkludGVyY2VwdChpbnB1dFZhbHVlUmVmLmN1cnJlbnQsIHZhbHVlKSkgcmV0dXJuO1xuICAgIC8vIEluIGZ1bGxzY3JlZW4gbW9kZSwgdHlwaW5nIGludG8gYW4gZW1wdHkgcHJvbXB0IHJlLXBpbnMgc2Nyb2xsIHRvXG4gICAgLy8gYm90dG9tLiBPbmx5IGZpcmVzIG9uIGVtcHR54oaSbm9uLWVtcHR5IHNvIHNjcm9sbGluZyB1cCB0byByZWZlcmVuY2VcbiAgICAvLyBzb21ldGhpbmcgd2hpbGUgY29tcG9zaW5nIGEgbWVzc2FnZSBkb2Vzbid0IHlhbmsgdGhlIHZpZXcgYmFjayBvblxuICAgIC8vIGV2ZXJ5IGtleXN0cm9rZS4gUmVzdG9yZXMgdGhlIHByZS1mdWxsc2NyZWVuIG11c2NsZSBtZW1vcnkgb2ZcbiAgICAvLyB0eXBpbmcgdG8gc25hcCBiYWNrIHRvIHRoZSBlbmQgb2YgdGhlIGNvbnZlcnNhdGlvbi5cbiAgICAvLyBTa2lwcGVkIGlmIHRoZSB1c2VyIHNjcm9sbGVkIHdpdGhpbiB0aGUgbGFzdCAzcyDigJQgdGhleSdyZSBhY3RpdmVseVxuICAgIC8vIHJlYWRpbmcsIG5vdCBsb3N0LiBsYXN0VXNlclNjcm9sbFRzUmVmIHN0YXJ0cyBhdCAwIHNvIHRoZSBmaXJzdC1cbiAgICAvLyBldmVyIGtleXByZXNzIChubyBzY3JvbGwgeWV0KSBhbHdheXMgcmVwaW5zLlxuICAgIGlmIChpbnB1dFZhbHVlUmVmLmN1cnJlbnQgPT09ICcnICYmIHZhbHVlICE9PSAnJyAmJiBEYXRlLm5vdygpIC0gbGFzdFVzZXJTY3JvbGxUc1JlZi5jdXJyZW50ID49IFJFQ0VOVF9TQ1JPTExfUkVQSU5fV0lORE9XX01TKSB7XG4gICAgICByZXBpblNjcm9sbCgpO1xuICAgIH1cbiAgICAvLyBTeW5jIHJlZiBpbW1lZGlhdGVseSAobGlrZSBzZXRNZXNzYWdlcykgc28gY2FsbGVycyB0aGF0IHJlYWRcbiAgICAvLyBpbnB1dFZhbHVlUmVmIGJlZm9yZSBSZWFjdCBjb21taXRzIOKAlCBlLmcuIHRoZSBhdXRvLXJlc3RvcmUgZmluYWxseVxuICAgIC8vIGJsb2NrJ3MgYD09PSAnJ2AgZ3VhcmQg4oCUIHNlZSB0aGUgZnJlc2ggdmFsdWUsIG5vdCB0aGUgc3RhbGUgcmVuZGVyLlxuICAgIGlucHV0VmFsdWVSZWYuY3VycmVudCA9IHZhbHVlO1xuICAgIHNldElucHV0VmFsdWVSYXcodmFsdWUpO1xuICAgIHNldElzUHJvbXB0SW5wdXRBY3RpdmUodmFsdWUudHJpbSgpLmxlbmd0aCA+IDApO1xuICB9LCBbc2V0SXNQcm9tcHRJbnB1dEFjdGl2ZSwgcmVwaW5TY3JvbGwsIHRyeVN1Z2dlc3RCZ1BSSW50ZXJjZXB0XSk7XG5cbiAgLy8gU2NoZWR1bGUgYSB0aW1lb3V0IHRvIHN0b3Agc3VwcHJlc3NpbmcgZGlhbG9ncyBhZnRlciB0aGUgdXNlciBzdG9wcyB0eXBpbmcuXG4gIC8vIE9ubHkgbWFuYWdlcyB0aGUgdGltZW91dCDigJQgdGhlIGltbWVkaWF0ZSBhY3RpdmF0aW9uIGlzIGhhbmRsZWQgYnkgc2V0SW5wdXRWYWx1ZSBhYm92ZS5cbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBpZiAoaW5wdXRWYWx1ZS50cmltKCkubGVuZ3RoID09PSAwKSByZXR1cm47XG4gICAgY29uc3QgdGltZXIgPSBzZXRUaW1lb3V0KHNldElzUHJvbXB0SW5wdXRBY3RpdmUsIFBST01QVF9TVVBQUkVTU0lPTl9NUywgZmFsc2UpO1xuICAgIHJldHVybiAoKSA9PiBjbGVhclRpbWVvdXQodGltZXIpO1xuICB9LCBbaW5wdXRWYWx1ZV0pO1xuICBjb25zdCBbaW5wdXRNb2RlLCBzZXRJbnB1dE1vZGVdID0gdXNlU3RhdGU8UHJvbXB0SW5wdXRNb2RlPigncHJvbXB0Jyk7XG4gIGNvbnN0IFtzdGFzaGVkUHJvbXB0LCBzZXRTdGFzaGVkUHJvbXB0XSA9IHVzZVN0YXRlPHtcbiAgICB0ZXh0OiBzdHJpbmc7XG4gICAgY3Vyc29yT2Zmc2V0OiBudW1iZXI7XG4gICAgcGFzdGVkQ29udGVudHM6IFJlY29yZDxudW1iZXIsIFBhc3RlZENvbnRlbnQ+O1xuICB9IHwgdW5kZWZpbmVkPigpO1xuXG4gIC8vIENhbGxiYWNrIHRvIGZpbHRlciBjb21tYW5kcyBiYXNlZCBvbiBDQ1IncyBhdmFpbGFibGUgc2xhc2ggY29tbWFuZHNcbiAgY29uc3QgaGFuZGxlUmVtb3RlSW5pdCA9IHVzZUNhbGxiYWNrKChyZW1vdGVTbGFzaENvbW1hbmRzOiBzdHJpbmdbXSkgPT4ge1xuICAgIGNvbnN0IHJlbW90ZUNvbW1hbmRTZXQgPSBuZXcgU2V0KHJlbW90ZVNsYXNoQ29tbWFuZHMpO1xuICAgIC8vIEtlZXAgY29tbWFuZHMgdGhhdCBDQ1IgbGlzdHMgT1IgdGhhdCBhcmUgaW4gdGhlIGxvY2FsLXNhZmUgc2V0XG4gICAgc2V0TG9jYWxDb21tYW5kcyhwcmV2ID0+IHByZXYuZmlsdGVyKGNtZCA9PiByZW1vdGVDb21tYW5kU2V0LmhhcyhjbWQubmFtZSkgfHwgUkVNT1RFX1NBRkVfQ09NTUFORFMuaGFzKGNtZCkpKTtcbiAgfSwgW3NldExvY2FsQ29tbWFuZHNdKTtcbiAgY29uc3QgW2luUHJvZ3Jlc3NUb29sVXNlSURzLCBzZXRJblByb2dyZXNzVG9vbFVzZUlEc10gPSB1c2VTdGF0ZTxTZXQ8c3RyaW5nPj4obmV3IFNldCgpKTtcbiAgY29uc3QgaGFzSW50ZXJydXB0aWJsZVRvb2xJblByb2dyZXNzUmVmID0gdXNlUmVmKGZhbHNlKTtcblxuICAvLyBSZW1vdGUgc2Vzc2lvbiBob29rIC0gbWFuYWdlcyBXZWJTb2NrZXQgY29ubmVjdGlvbiBhbmQgbWVzc2FnZSBoYW5kbGluZyBmb3IgLS1yZW1vdGUgbW9kZVxuICBjb25zdCByZW1vdGVTZXNzaW9uID0gdXNlUmVtb3RlU2Vzc2lvbih7XG4gICAgY29uZmlnOiByZW1vdGVTZXNzaW9uQ29uZmlnLFxuICAgIHNldE1lc3NhZ2VzLFxuICAgIHNldElzTG9hZGluZzogc2V0SXNFeHRlcm5hbExvYWRpbmcsXG4gICAgb25Jbml0OiBoYW5kbGVSZW1vdGVJbml0LFxuICAgIHNldFRvb2xVc2VDb25maXJtUXVldWUsXG4gICAgdG9vbHM6IGNvbWJpbmVkSW5pdGlhbFRvb2xzLFxuICAgIHNldFN0cmVhbWluZ1Rvb2xVc2VzLFxuICAgIHNldFN0cmVhbU1vZGUsXG4gICAgc2V0SW5Qcm9ncmVzc1Rvb2xVc2VJRHNcbiAgfSk7XG5cbiAgLy8gRGlyZWN0IGNvbm5lY3QgaG9vayAtIG1hbmFnZXMgV2ViU29ja2V0IHRvIGEgY2xhdWRlIHNlcnZlciBmb3IgYGNsYXVkZSBjb25uZWN0YCBtb2RlXG4gIGNvbnN0IGRpcmVjdENvbm5lY3QgPSB1c2VEaXJlY3RDb25uZWN0KHtcbiAgICBjb25maWc6IGRpcmVjdENvbm5lY3RDb25maWcsXG4gICAgc2V0TWVzc2FnZXMsXG4gICAgc2V0SXNMb2FkaW5nOiBzZXRJc0V4dGVybmFsTG9hZGluZyxcbiAgICBzZXRUb29sVXNlQ29uZmlybVF1ZXVlLFxuICAgIHRvb2xzOiBjb21iaW5lZEluaXRpYWxUb29sc1xuICB9KTtcblxuICAvLyBTU0ggc2Vzc2lvbiBob29rIC0gbWFuYWdlcyBzc2ggY2hpbGQgcHJvY2VzcyBmb3IgYGNsYXVkZSBzc2hgIG1vZGUuXG4gIC8vIFNhbWUgY2FsbGJhY2sgc2hhcGUgYXMgdXNlRGlyZWN0Q29ubmVjdDsgb25seSB0aGUgdHJhbnNwb3J0IHVuZGVyIHRoZVxuICAvLyBob29kIGRpZmZlcnMgKENoaWxkUHJvY2VzcyBzdGRpbi9zdGRvdXQgdnMgV2ViU29ja2V0KS5cbiAgY29uc3Qgc3NoUmVtb3RlID0gdXNlU1NIU2Vzc2lvbih7XG4gICAgc2Vzc2lvbjogc3NoU2Vzc2lvbixcbiAgICBzZXRNZXNzYWdlcyxcbiAgICBzZXRJc0xvYWRpbmc6IHNldElzRXh0ZXJuYWxMb2FkaW5nLFxuICAgIHNldFRvb2xVc2VDb25maXJtUXVldWUsXG4gICAgdG9vbHM6IGNvbWJpbmVkSW5pdGlhbFRvb2xzXG4gIH0pO1xuXG4gIC8vIFVzZSB3aGljaGV2ZXIgcmVtb3RlIG1vZGUgaXMgYWN0aXZlXG4gIGNvbnN0IGFjdGl2ZVJlbW90ZSA9IHNzaFJlbW90ZS5pc1JlbW90ZU1vZGUgPyBzc2hSZW1vdGUgOiBkaXJlY3RDb25uZWN0LmlzUmVtb3RlTW9kZSA/IGRpcmVjdENvbm5lY3QgOiByZW1vdGVTZXNzaW9uO1xuICBjb25zdCBbcGFzdGVkQ29udGVudHMsIHNldFBhc3RlZENvbnRlbnRzXSA9IHVzZVN0YXRlPFJlY29yZDxudW1iZXIsIFBhc3RlZENvbnRlbnQ+Pih7fSk7XG4gIGNvbnN0IFtzdWJtaXRDb3VudCwgc2V0U3VibWl0Q291bnRdID0gdXNlU3RhdGUoMCk7XG4gIC8vIFJlZiBpbnN0ZWFkIG9mIHN0YXRlIHRvIGF2b2lkIHRyaWdnZXJpbmcgUmVhY3QgcmUtcmVuZGVycyBvbiBldmVyeVxuICAvLyBzdHJlYW1pbmcgdGV4dF9kZWx0YS4gVGhlIHNwaW5uZXIgcmVhZHMgdGhpcyB2aWEgaXRzIGFuaW1hdGlvbiB0aW1lci5cbiAgY29uc3QgcmVzcG9uc2VMZW5ndGhSZWYgPSB1c2VSZWYoMCk7XG4gIC8vIEFQSSBwZXJmb3JtYW5jZSBtZXRyaWNzIHJlZiBmb3IgYW50LW9ubHkgc3Bpbm5lciBkaXNwbGF5IChUVEZUL09UUFMpLlxuICAvLyBBY2N1bXVsYXRlcyBtZXRyaWNzIGZyb20gYWxsIEFQSSByZXF1ZXN0cyBpbiBhIHR1cm4gZm9yIFA1MCBhZ2dyZWdhdGlvbi5cbiAgY29uc3QgYXBpTWV0cmljc1JlZiA9IHVzZVJlZjxBcnJheTx7XG4gICAgdHRmdE1zOiBudW1iZXI7XG4gICAgZmlyc3RUb2tlblRpbWU6IG51bWJlcjtcbiAgICBsYXN0VG9rZW5UaW1lOiBudW1iZXI7XG4gICAgcmVzcG9uc2VMZW5ndGhCYXNlbGluZTogbnVtYmVyO1xuICAgIC8vIFRyYWNrcyByZXNwb25zZUxlbmd0aFJlZiBhdCB0aGUgdGltZSBvZiB0aGUgbGFzdCBjb250ZW50IGFkZGl0aW9uLlxuICAgIC8vIFVwZGF0ZWQgYnkgYm90aCBzdHJlYW1pbmcgZGVsdGFzIGFuZCBzdWJhZ2VudCBtZXNzYWdlIGNvbnRlbnQuXG4gICAgLy8gbGFzdFRva2VuVGltZSBpcyBhbHNvIHVwZGF0ZWQgYXQgdGhlIHNhbWUgdGltZSwgc28gdGhlIE9UUFNcbiAgICAvLyBkZW5vbWluYXRvciBjb3JyZWN0bHkgaW5jbHVkZXMgc3ViYWdlbnQgcHJvY2Vzc2luZyB0aW1lLlxuICAgIGVuZFJlc3BvbnNlTGVuZ3RoOiBudW1iZXI7XG4gIH0+PihbXSk7XG4gIGNvbnN0IHNldFJlc3BvbnNlTGVuZ3RoID0gdXNlQ2FsbGJhY2soKGY6IChwcmV2OiBudW1iZXIpID0+IG51bWJlcikgPT4ge1xuICAgIGNvbnN0IHByZXYgPSByZXNwb25zZUxlbmd0aFJlZi5jdXJyZW50O1xuICAgIHJlc3BvbnNlTGVuZ3RoUmVmLmN1cnJlbnQgPSBmKHByZXYpO1xuICAgIC8vIFdoZW4gY29udGVudCBpcyBhZGRlZCAobm90IGEgY29tcGFjdGlvbiByZXNldCksIHVwZGF0ZSB0aGUgbGF0ZXN0XG4gICAgLy8gbWV0cmljcyBlbnRyeSBzbyBPVFBTIHJlZmxlY3RzIGFsbCBjb250ZW50IGdlbmVyYXRpb24gYWN0aXZpdHkuXG4gICAgLy8gVXBkYXRpbmcgbGFzdFRva2VuVGltZSBoZXJlIGVuc3VyZXMgdGhlIGRlbm9taW5hdG9yIGluY2x1ZGVzIGJvdGhcbiAgICAvLyBzdHJlYW1pbmcgdGltZSBBTkQgc3ViYWdlbnQgZXhlY3V0aW9uIHRpbWUsIHByZXZlbnRpbmcgaW5mbGF0aW9uLlxuICAgIGlmIChyZXNwb25zZUxlbmd0aFJlZi5jdXJyZW50ID4gcHJldikge1xuICAgICAgY29uc3QgZW50cmllcyA9IGFwaU1ldHJpY3NSZWYuY3VycmVudDtcbiAgICAgIGlmIChlbnRyaWVzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgY29uc3QgbGFzdEVudHJ5ID0gZW50cmllcy5hdCgtMSkhO1xuICAgICAgICBsYXN0RW50cnkubGFzdFRva2VuVGltZSA9IERhdGUubm93KCk7XG4gICAgICAgIGxhc3RFbnRyeS5lbmRSZXNwb25zZUxlbmd0aCA9IHJlc3BvbnNlTGVuZ3RoUmVmLmN1cnJlbnQ7XG4gICAgICB9XG4gICAgfVxuICB9LCBbXSk7XG5cbiAgLy8gU3RyZWFtaW5nIHRleHQgZGlzcGxheTogc2V0IHN0YXRlIGRpcmVjdGx5IHBlciBkZWx0YSAoSW5rJ3MgMTZtcyByZW5kZXJcbiAgLy8gdGhyb3R0bGUgYmF0Y2hlcyByYXBpZCB1cGRhdGVzKS4gQ2xlYXJlZCBvbiBtZXNzYWdlIGFycml2YWwgKG1lc3NhZ2VzLnRzKVxuICAvLyBzbyBkaXNwbGF5ZWRNZXNzYWdlcyBzd2l0Y2hlcyBmcm9tIGRlZmVycmVkTWVzc2FnZXMgdG8gbWVzc2FnZXMgYXRvbWljYWxseS5cbiAgY29uc3QgW3N0cmVhbWluZ1RleHQsIHNldFN0cmVhbWluZ1RleHRdID0gdXNlU3RhdGU8c3RyaW5nIHwgbnVsbD4obnVsbCk7XG4gIGNvbnN0IHJlZHVjZWRNb3Rpb24gPSB1c2VBcHBTdGF0ZShzID0+IHMuc2V0dGluZ3MucHJlZmVyc1JlZHVjZWRNb3Rpb24pID8/IGZhbHNlO1xuICBjb25zdCBzaG93U3RyZWFtaW5nVGV4dCA9ICFyZWR1Y2VkTW90aW9uICYmICFoYXNDdXJzb3JVcFZpZXdwb3J0WWFua0J1ZygpO1xuICBjb25zdCBvblN0cmVhbWluZ1RleHQgPSB1c2VDYWxsYmFjaygoZjogKGN1cnJlbnQ6IHN0cmluZyB8IG51bGwpID0+IHN0cmluZyB8IG51bGwpID0+IHtcbiAgICBpZiAoIXNob3dTdHJlYW1pbmdUZXh0KSByZXR1cm47XG4gICAgc2V0U3RyZWFtaW5nVGV4dChmKTtcbiAgfSwgW3Nob3dTdHJlYW1pbmdUZXh0XSk7XG5cbiAgLy8gSGlkZSB0aGUgaW4tcHJvZ3Jlc3Mgc291cmNlIGxpbmUgc28gdGV4dCBzdHJlYW1zIGxpbmUtYnktbGluZSwgbm90XG4gIC8vIGNoYXItYnktY2hhci4gbGFzdEluZGV4T2YgcmV0dXJucyAtMSB3aGVuIG5vIG5ld2xpbmUsIGdpdmluZyAnJyDihpIgbnVsbC5cbiAgLy8gR3VhcmQgb24gc2hvd1N0cmVhbWluZ1RleHQgc28gdG9nZ2xpbmcgcmVkdWNlZE1vdGlvbiBtaWQtc3RyZWFtXG4gIC8vIGltbWVkaWF0ZWx5IGhpZGVzIHRoZSBzdHJlYW1pbmcgcHJldmlldy5cbiAgY29uc3QgdmlzaWJsZVN0cmVhbWluZ1RleHQgPSBzdHJlYW1pbmdUZXh0ICYmIHNob3dTdHJlYW1pbmdUZXh0ID8gc3RyZWFtaW5nVGV4dC5zdWJzdHJpbmcoMCwgc3RyZWFtaW5nVGV4dC5sYXN0SW5kZXhPZignXFxuJykgKyAxKSB8fCBudWxsIDogbnVsbDtcbiAgY29uc3QgW2xhc3RRdWVyeUNvbXBsZXRpb25UaW1lLCBzZXRMYXN0UXVlcnlDb21wbGV0aW9uVGltZV0gPSB1c2VTdGF0ZSgwKTtcbiAgY29uc3QgW3NwaW5uZXJNZXNzYWdlLCBzZXRTcGlubmVyTWVzc2FnZV0gPSB1c2VTdGF0ZTxzdHJpbmcgfCBudWxsPihudWxsKTtcbiAgY29uc3QgW3NwaW5uZXJDb2xvciwgc2V0U3Bpbm5lckNvbG9yXSA9IHVzZVN0YXRlPGtleW9mIFRoZW1lIHwgbnVsbD4obnVsbCk7XG4gIGNvbnN0IFtzcGlubmVyU2hpbW1lckNvbG9yLCBzZXRTcGlubmVyU2hpbW1lckNvbG9yXSA9IHVzZVN0YXRlPGtleW9mIFRoZW1lIHwgbnVsbD4obnVsbCk7XG4gIGNvbnN0IFtpc01lc3NhZ2VTZWxlY3RvclZpc2libGUsIHNldElzTWVzc2FnZVNlbGVjdG9yVmlzaWJsZV0gPSB1c2VTdGF0ZShmYWxzZSk7XG4gIGNvbnN0IFttZXNzYWdlU2VsZWN0b3JQcmVzZWxlY3QsIHNldE1lc3NhZ2VTZWxlY3RvclByZXNlbGVjdF0gPSB1c2VTdGF0ZTxVc2VyTWVzc2FnZSB8IHVuZGVmaW5lZD4odW5kZWZpbmVkKTtcbiAgY29uc3QgW3Nob3dDb3N0RGlhbG9nLCBzZXRTaG93Q29zdERpYWxvZ10gPSB1c2VTdGF0ZShmYWxzZSk7XG4gIGNvbnN0IFtjb252ZXJzYXRpb25JZCwgc2V0Q29udmVyc2F0aW9uSWRdID0gdXNlU3RhdGUocmFuZG9tVVVJRCgpKTtcblxuICAvLyBJZGxlLXJldHVybiBkaWFsb2c6IHNob3duIHdoZW4gdXNlciBzdWJtaXRzIGFmdGVyIGEgbG9uZyBpZGxlIGdhcFxuICBjb25zdCBbaWRsZVJldHVyblBlbmRpbmcsIHNldElkbGVSZXR1cm5QZW5kaW5nXSA9IHVzZVN0YXRlPHtcbiAgICBpbnB1dDogc3RyaW5nO1xuICAgIGlkbGVNaW51dGVzOiBudW1iZXI7XG4gIH0gfCBudWxsPihudWxsKTtcbiAgY29uc3Qgc2tpcElkbGVDaGVja1JlZiA9IHVzZVJlZihmYWxzZSk7XG4gIGNvbnN0IGxhc3RRdWVyeUNvbXBsZXRpb25UaW1lUmVmID0gdXNlUmVmKGxhc3RRdWVyeUNvbXBsZXRpb25UaW1lKTtcbiAgbGFzdFF1ZXJ5Q29tcGxldGlvblRpbWVSZWYuY3VycmVudCA9IGxhc3RRdWVyeUNvbXBsZXRpb25UaW1lO1xuXG4gIC8vIEFnZ3JlZ2F0ZSB0b29sIHJlc3VsdCBidWRnZXQ6IHBlci1jb252ZXJzYXRpb24gZGVjaXNpb24gdHJhY2tpbmcuXG4gIC8vIFdoZW4gdGhlIEdyb3d0aEJvb2sgZmxhZyBpcyBvbiwgcXVlcnkudHMgZW5mb3JjZXMgdGhlIGJ1ZGdldDsgd2hlblxuICAvLyBvZmYgKHVuZGVmaW5lZCksIGVuZm9yY2VtZW50IGlzIHNraXBwZWQgZW50aXJlbHkuIFN0YWxlIGVudHJpZXMgYWZ0ZXJcbiAgLy8gL2NsZWFyLCByZXdpbmQsIG9yIGNvbXBhY3QgYXJlIGhhcm1sZXNzICh0b29sX3VzZV9pZHMgYXJlIFVVSURzLCBzdGFsZVxuICAvLyBrZXlzIGFyZSBuZXZlciBsb29rZWQgdXApLiBNZW1vcnkgaXMgYm91bmRlZCBieSB0b3RhbCByZXBsYWNlbWVudCBjb3VudFxuICAvLyDDlyB+MktCIHByZXZpZXcgb3ZlciB0aGUgUkVQTCBsaWZldGltZSDigJQgbmVnbGlnaWJsZS5cbiAgLy9cbiAgLy8gTGF6eSBpbml0IHZpYSB1c2VTdGF0ZSBpbml0aWFsaXplciDigJQgdXNlUmVmKGV4cHIpIGV2YWx1YXRlcyBleHByIG9uIGV2ZXJ5XG4gIC8vIHJlbmRlciAoUmVhY3QgaWdub3JlcyBpdCBhZnRlciBmaXJzdCwgYnV0IHRoZSBjb21wdXRhdGlvbiBzdGlsbCBydW5zKS5cbiAgLy8gRm9yIGxhcmdlIHJlc3VtZWQgc2Vzc2lvbnMsIHJlY29uc3RydWN0aW9uIGRvZXMgTyhtZXNzYWdlcyDDlyBibG9ja3MpXG4gIC8vIHdvcms7IHdlIG9ubHkgd2FudCB0aGF0IG9uY2UuXG4gIGNvbnN0IFtjb250ZW50UmVwbGFjZW1lbnRTdGF0ZVJlZl0gPSB1c2VTdGF0ZSgoKSA9PiAoe1xuICAgIGN1cnJlbnQ6IHByb3Zpc2lvbkNvbnRlbnRSZXBsYWNlbWVudFN0YXRlKGluaXRpYWxNZXNzYWdlcywgaW5pdGlhbENvbnRlbnRSZXBsYWNlbWVudHMpXG4gIH0pKTtcbiAgY29uc3QgW2hhdmVTaG93bkNvc3REaWFsb2csIHNldEhhdmVTaG93bkNvc3REaWFsb2ddID0gdXNlU3RhdGUoZ2V0R2xvYmFsQ29uZmlnKCkuaGFzQWNrbm93bGVkZ2VkQ29zdFRocmVzaG9sZCk7XG4gIGNvbnN0IFt2aW1Nb2RlLCBzZXRWaW1Nb2RlXSA9IHVzZVN0YXRlPFZpbU1vZGU+KCdJTlNFUlQnKTtcbiAgY29uc3QgW3Nob3dCYXNoZXNEaWFsb2csIHNldFNob3dCYXNoZXNEaWFsb2ddID0gdXNlU3RhdGU8c3RyaW5nIHwgYm9vbGVhbj4oZmFsc2UpO1xuICBjb25zdCBbaXNTZWFyY2hpbmdIaXN0b3J5LCBzZXRJc1NlYXJjaGluZ0hpc3RvcnldID0gdXNlU3RhdGUoZmFsc2UpO1xuICBjb25zdCBbaXNIZWxwT3Blbiwgc2V0SXNIZWxwT3Blbl0gPSB1c2VTdGF0ZShmYWxzZSk7XG5cbiAgLy8gc2hvd0Jhc2hlc0RpYWxvZyBpcyBSRVBMLWxldmVsIHNvIGl0IHN1cnZpdmVzIFByb21wdElucHV0IHVubW91bnRpbmcuXG4gIC8vIFdoZW4gdWx0cmFwbGFuIGFwcHJvdmFsIGZpcmVzIHdoaWxlIHRoZSBwaWxsIGRpYWxvZyBpcyBvcGVuLCBQcm9tcHRJbnB1dFxuICAvLyB1bm1vdW50cyAoZm9jdXNlZElucHV0RGlhbG9nIOKGkiAndWx0cmFwbGFuLWNob2ljZScpIGJ1dCB0aGlzIHN0YXlzIHRydWU7XG4gIC8vIGFmdGVyIGFjY2VwdGluZywgUHJvbXB0SW5wdXQgcmVtb3VudHMgaW50byBhbiBlbXB0eSBcIk5vIHRhc2tzXCIgZGlhbG9nXG4gIC8vICh0aGUgY29tcGxldGVkIHVsdHJhcGxhbiB0YXNrIGhhcyBiZWVuIGZpbHRlcmVkIG91dCkuIENsb3NlIGl0IGhlcmUuXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKHVsdHJhcGxhblBlbmRpbmdDaG9pY2UgJiYgc2hvd0Jhc2hlc0RpYWxvZykge1xuICAgICAgc2V0U2hvd0Jhc2hlc0RpYWxvZyhmYWxzZSk7XG4gICAgfVxuICB9LCBbdWx0cmFwbGFuUGVuZGluZ0Nob2ljZSwgc2hvd0Jhc2hlc0RpYWxvZ10pO1xuICBjb25zdCBpc1Rlcm1pbmFsRm9jdXNlZCA9IHVzZVRlcm1pbmFsRm9jdXMoKTtcbiAgY29uc3QgdGVybWluYWxGb2N1c1JlZiA9IHVzZVJlZihpc1Rlcm1pbmFsRm9jdXNlZCk7XG4gIHRlcm1pbmFsRm9jdXNSZWYuY3VycmVudCA9IGlzVGVybWluYWxGb2N1c2VkO1xuICBjb25zdCBbdGhlbWVdID0gdXNlVGhlbWUoKTtcblxuICAvLyByZXNldExvYWRpbmdTdGF0ZSBydW5zIHR3aWNlIHBlciB0dXJuIChvblF1ZXJ5SW1wbCB0YWlsICsgb25RdWVyeSBmaW5hbGx5KS5cbiAgLy8gV2l0aG91dCB0aGlzIGd1YXJkLCBib3RoIGNhbGxzIHBpY2sgYSB0aXAg4oaSIHR3byByZWNvcmRTaG93blRpcCDihpIgdHdvXG4gIC8vIHNhdmVHbG9iYWxDb25maWcgd3JpdGVzIGJhY2stdG8tYmFjay4gUmVzZXQgYXQgc3VibWl0IGluIG9uU3VibWl0LlxuICBjb25zdCB0aXBQaWNrZWRUaGlzVHVyblJlZiA9IFJlYWN0LnVzZVJlZihmYWxzZSk7XG4gIGNvbnN0IHBpY2tOZXdTcGlubmVyVGlwID0gdXNlQ2FsbGJhY2soKCkgPT4ge1xuICAgIGlmICh0aXBQaWNrZWRUaGlzVHVyblJlZi5jdXJyZW50KSByZXR1cm47XG4gICAgdGlwUGlja2VkVGhpc1R1cm5SZWYuY3VycmVudCA9IHRydWU7XG4gICAgY29uc3QgbmV3TWVzc2FnZXMgPSBtZXNzYWdlc1JlZi5jdXJyZW50LnNsaWNlKGJhc2hUb29sc1Byb2Nlc3NlZElkeC5jdXJyZW50KTtcbiAgICBmb3IgKGNvbnN0IHRvb2wgb2YgZXh0cmFjdEJhc2hUb29sc0Zyb21NZXNzYWdlcyhuZXdNZXNzYWdlcykpIHtcbiAgICAgIGJhc2hUb29scy5jdXJyZW50LmFkZCh0b29sKTtcbiAgICB9XG4gICAgYmFzaFRvb2xzUHJvY2Vzc2VkSWR4LmN1cnJlbnQgPSBtZXNzYWdlc1JlZi5jdXJyZW50Lmxlbmd0aDtcbiAgICB2b2lkIGdldFRpcFRvU2hvd09uU3Bpbm5lcih7XG4gICAgICB0aGVtZSxcbiAgICAgIHJlYWRGaWxlU3RhdGU6IHJlYWRGaWxlU3RhdGUuY3VycmVudCxcbiAgICAgIGJhc2hUb29sczogYmFzaFRvb2xzLmN1cnJlbnRcbiAgICB9KS50aGVuKGFzeW5jIHRpcCA9PiB7XG4gICAgICBpZiAodGlwKSB7XG4gICAgICAgIGNvbnN0IGNvbnRlbnQgPSBhd2FpdCB0aXAuY29udGVudCh7XG4gICAgICAgICAgdGhlbWVcbiAgICAgICAgfSk7XG4gICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIHNwaW5uZXJUaXA6IGNvbnRlbnRcbiAgICAgICAgfSkpO1xuICAgICAgICByZWNvcmRTaG93blRpcCh0aXApO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiB7XG4gICAgICAgICAgaWYgKHByZXYuc3Bpbm5lclRpcCA9PT0gdW5kZWZpbmVkKSByZXR1cm4gcHJldjtcbiAgICAgICAgICByZXR1cm4ge1xuICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgIHNwaW5uZXJUaXA6IHVuZGVmaW5lZFxuICAgICAgICAgIH07XG4gICAgICAgIH0pO1xuICAgICAgfVxuICAgIH0pO1xuICB9LCBbc2V0QXBwU3RhdGUsIHRoZW1lXSk7XG5cbiAgLy8gUmVzZXRzIFVJIGxvYWRpbmcgc3RhdGUuIERvZXMgTk9UIGNhbGwgb25UdXJuQ29tcGxldGUgLSB0aGF0IHNob3VsZCBiZVxuICAvLyBjYWxsZWQgZXhwbGljaXRseSBvbmx5IHdoZW4gYSBxdWVyeSB0dXJuIGFjdHVhbGx5IGNvbXBsZXRlcy5cbiAgY29uc3QgcmVzZXRMb2FkaW5nU3RhdGUgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgLy8gaXNMb2FkaW5nIGlzIG5vdyBkZXJpdmVkIGZyb20gcXVlcnlHdWFyZCDigJQgbm8gc2V0dGVyIGNhbGwgbmVlZGVkLlxuICAgIC8vIHF1ZXJ5R3VhcmQuZW5kKCkgKG9uUXVlcnkgZmluYWxseSkgb3IgY2FuY2VsUmVzZXJ2YXRpb24oKSAoZXhlY3V0ZVVzZXJJbnB1dFxuICAgIC8vIGZpbmFsbHkpIGhhdmUgYWxyZWFkeSB0cmFuc2l0aW9uZWQgdGhlIGd1YXJkIHRvIGlkbGUgYnkgdGhlIHRpbWUgdGhpcyBydW5zLlxuICAgIC8vIEV4dGVybmFsIGxvYWRpbmcgKHJlbW90ZS9iYWNrZ3JvdW5kaW5nKSBpcyByZXNldCBzZXBhcmF0ZWx5IGJ5IHRob3NlIGhvb2tzLlxuICAgIHNldElzRXh0ZXJuYWxMb2FkaW5nKGZhbHNlKTtcbiAgICBzZXRVc2VySW5wdXRPblByb2Nlc3NpbmcodW5kZWZpbmVkKTtcbiAgICByZXNwb25zZUxlbmd0aFJlZi5jdXJyZW50ID0gMDtcbiAgICBhcGlNZXRyaWNzUmVmLmN1cnJlbnQgPSBbXTtcbiAgICBzZXRTdHJlYW1pbmdUZXh0KG51bGwpO1xuICAgIHNldFN0cmVhbWluZ1Rvb2xVc2VzKFtdKTtcbiAgICBzZXRTcGlubmVyTWVzc2FnZShudWxsKTtcbiAgICBzZXRTcGlubmVyQ29sb3IobnVsbCk7XG4gICAgc2V0U3Bpbm5lclNoaW1tZXJDb2xvcihudWxsKTtcbiAgICBwaWNrTmV3U3Bpbm5lclRpcCgpO1xuICAgIGVuZEludGVyYWN0aW9uU3BhbigpO1xuICAgIC8vIFNwZWN1bGF0aXZlIGJhc2ggY2xhc3NpZmllciBjaGVja3MgYXJlIG9ubHkgdmFsaWQgZm9yIHRoZSBjdXJyZW50XG4gICAgLy8gdHVybidzIGNvbW1hbmRzIOKAlCBjbGVhciBhZnRlciBlYWNoIHR1cm4gdG8gYXZvaWQgYWNjdW11bGF0aW5nXG4gICAgLy8gUHJvbWlzZSBjaGFpbnMgZm9yIHVuY29uc3VtZWQgY2hlY2tzIChkZW5pZWQvYWJvcnRlZCBwYXRocykuXG4gICAgY2xlYXJTcGVjdWxhdGl2ZUNoZWNrcygpO1xuICB9LCBbcGlja05ld1NwaW5uZXJUaXBdKTtcblxuICAvLyBTZXNzaW9uIGJhY2tncm91bmRpbmcg4oCUIGhvb2sgaXMgYmVsb3csIGFmdGVyIGdldFRvb2xVc2VDb250ZXh0XG5cbiAgY29uc3QgaGFzUnVubmluZ1RlYW1tYXRlcyA9IHVzZU1lbW8oKCkgPT4gZ2V0QWxsSW5Qcm9jZXNzVGVhbW1hdGVUYXNrcyh0YXNrcykuc29tZSh0ID0+IHQuc3RhdHVzID09PSAncnVubmluZycpLCBbdGFza3NdKTtcblxuICAvLyBTaG93IGRlZmVycmVkIHR1cm4gZHVyYXRpb24gbWVzc2FnZSBvbmNlIGFsbCBzd2FybSB0ZWFtbWF0ZXMgZmluaXNoXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKCFoYXNSdW5uaW5nVGVhbW1hdGVzICYmIHN3YXJtU3RhcnRUaW1lUmVmLmN1cnJlbnQgIT09IG51bGwpIHtcbiAgICAgIGNvbnN0IHRvdGFsTXMgPSBEYXRlLm5vdygpIC0gc3dhcm1TdGFydFRpbWVSZWYuY3VycmVudDtcbiAgICAgIGNvbnN0IGRlZmVycmVkQnVkZ2V0ID0gc3dhcm1CdWRnZXRJbmZvUmVmLmN1cnJlbnQ7XG4gICAgICBzd2FybVN0YXJ0VGltZVJlZi5jdXJyZW50ID0gbnVsbDtcbiAgICAgIHN3YXJtQnVkZ2V0SW5mb1JlZi5jdXJyZW50ID0gdW5kZWZpbmVkO1xuICAgICAgc2V0TWVzc2FnZXMocHJldiA9PiBbLi4ucHJldiwgY3JlYXRlVHVybkR1cmF0aW9uTWVzc2FnZSh0b3RhbE1zLCBkZWZlcnJlZEJ1ZGdldCxcbiAgICAgIC8vIENvdW50IG9ubHkgd2hhdCByZWNvcmRUcmFuc2NyaXB0IHdpbGwgcGVyc2lzdCDigJQgZXBoZW1lcmFsXG4gICAgICAvLyBwcm9ncmVzcyB0aWNrcyBhbmQgbm9uLWFudCBhdHRhY2htZW50cyBhcmUgZmlsdGVyZWQgYnlcbiAgICAgIC8vIGlzTG9nZ2FibGVNZXNzYWdlIGFuZCBuZXZlciByZWFjaCBkaXNrLiBVc2luZyByYXcgcHJldi5sZW5ndGhcbiAgICAgIC8vIHdvdWxkIG1ha2UgY2hlY2tSZXN1bWVDb25zaXN0ZW5jeSByZXBvcnQgZmFsc2UgZGVsdGE8MCBmb3JcbiAgICAgIC8vIGV2ZXJ5IHR1cm4gdGhhdCByYW4gYSBwcm9ncmVzcy1lbWl0dGluZyB0b29sLlxuICAgICAgY291bnQocHJldiwgaXNMb2dnYWJsZU1lc3NhZ2UpKV0pO1xuICAgIH1cbiAgfSwgW2hhc1J1bm5pbmdUZWFtbWF0ZXMsIHNldE1lc3NhZ2VzXSk7XG5cbiAgLy8gU2hvdyBhdXRvIHBlcm1pc3Npb25zIHdhcm5pbmcgd2hlbiBlbnRlcmluZyBhdXRvIG1vZGVcbiAgLy8gKGVpdGhlciB2aWEgU2hpZnQrVGFiIHRvZ2dsZSBvciBvbiBzdGFydHVwKS4gRGVib3VuY2VkIHRvIGF2b2lkXG4gIC8vIGZsYXNoaW5nIHdoZW4gdGhlIHVzZXIgaXMgY3ljbGluZyB0aHJvdWdoIG1vZGVzIHF1aWNrbHkuXG4gIC8vIE9ubHkgc2hvd24gMyB0aW1lcyB0b3RhbCBhY3Jvc3Mgc2Vzc2lvbnMuXG4gIGNvbnN0IHNhZmVZb2xvTWVzc2FnZVNob3duUmVmID0gdXNlUmVmKGZhbHNlKTtcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBpZiAoZmVhdHVyZSgnVFJBTlNDUklQVF9DTEFTU0lGSUVSJykpIHtcbiAgICAgIGlmICh0b29sUGVybWlzc2lvbkNvbnRleHQubW9kZSAhPT0gJ2F1dG8nKSB7XG4gICAgICAgIHNhZmVZb2xvTWVzc2FnZVNob3duUmVmLmN1cnJlbnQgPSBmYWxzZTtcbiAgICAgICAgcmV0dXJuO1xuICAgICAgfVxuICAgICAgaWYgKHNhZmVZb2xvTWVzc2FnZVNob3duUmVmLmN1cnJlbnQpIHJldHVybjtcbiAgICAgIGNvbnN0IGNvbmZpZyA9IGdldEdsb2JhbENvbmZpZygpO1xuICAgICAgY29uc3QgY291bnQgPSBjb25maWcuYXV0b1Blcm1pc3Npb25zTm90aWZpY2F0aW9uQ291bnQgPz8gMDtcbiAgICAgIGlmIChjb3VudCA+PSAzKSByZXR1cm47XG4gICAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKHJlZiwgc2V0TWVzc2FnZXMpID0+IHtcbiAgICAgICAgcmVmLmN1cnJlbnQgPSB0cnVlO1xuICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKHByZXYgPT4ge1xuICAgICAgICAgIGNvbnN0IHByZXZDb3VudCA9IHByZXYuYXV0b1Blcm1pc3Npb25zTm90aWZpY2F0aW9uQ291bnQgPz8gMDtcbiAgICAgICAgICBpZiAocHJldkNvdW50ID49IDMpIHJldHVybiBwcmV2O1xuICAgICAgICAgIHJldHVybiB7XG4gICAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgICAgYXV0b1Blcm1pc3Npb25zTm90aWZpY2F0aW9uQ291bnQ6IHByZXZDb3VudCArIDFcbiAgICAgICAgICB9O1xuICAgICAgICB9KTtcbiAgICAgICAgc2V0TWVzc2FnZXMocHJldiA9PiBbLi4ucHJldiwgY3JlYXRlU3lzdGVtTWVzc2FnZShBVVRPX01PREVfREVTQ1JJUFRJT04sICd3YXJuaW5nJyldKTtcbiAgICAgIH0sIDgwMCwgc2FmZVlvbG9NZXNzYWdlU2hvd25SZWYsIHNldE1lc3NhZ2VzKTtcbiAgICAgIHJldHVybiAoKSA9PiBjbGVhclRpbWVvdXQodGltZXIpO1xuICAgIH1cbiAgfSwgW3Rvb2xQZXJtaXNzaW9uQ29udGV4dC5tb2RlLCBzZXRNZXNzYWdlc10pO1xuXG4gIC8vIElmIHdvcmt0cmVlIGNyZWF0aW9uIHdhcyBzbG93IGFuZCBzcGFyc2UtY2hlY2tvdXQgaXNuJ3QgY29uZmlndXJlZCxcbiAgLy8gbnVkZ2UgdGhlIHVzZXIgdG93YXJkIHNldHRpbmdzLndvcmt0cmVlLnNwYXJzZVBhdGhzLlxuICBjb25zdCB3b3JrdHJlZVRpcFNob3duUmVmID0gdXNlUmVmKGZhbHNlKTtcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBpZiAod29ya3RyZWVUaXBTaG93blJlZi5jdXJyZW50KSByZXR1cm47XG4gICAgY29uc3Qgd3QgPSBnZXRDdXJyZW50V29ya3RyZWVTZXNzaW9uKCk7XG4gICAgaWYgKCF3dD8uY3JlYXRpb25EdXJhdGlvbk1zIHx8IHd0LnVzZWRTcGFyc2VQYXRocykgcmV0dXJuO1xuICAgIGlmICh3dC5jcmVhdGlvbkR1cmF0aW9uTXMgPCAxNV8wMDApIHJldHVybjtcbiAgICB3b3JrdHJlZVRpcFNob3duUmVmLmN1cnJlbnQgPSB0cnVlO1xuICAgIGNvbnN0IHNlY3MgPSBNYXRoLnJvdW5kKHd0LmNyZWF0aW9uRHVyYXRpb25NcyAvIDEwMDApO1xuICAgIHNldE1lc3NhZ2VzKHByZXYgPT4gWy4uLnByZXYsIGNyZWF0ZVN5c3RlbU1lc3NhZ2UoYFdvcmt0cmVlIGNyZWF0aW9uIHRvb2sgJHtzZWNzfXMuIEZvciBsYXJnZSByZXBvcywgc2V0IFxcYHdvcmt0cmVlLnNwYXJzZVBhdGhzXFxgIGluIC5jbGF1ZGUvc2V0dGluZ3MuanNvbiB0byBjaGVjayBvdXQgb25seSB0aGUgZGlyZWN0b3JpZXMgeW91IG5lZWQg4oCUIGUuZy4gXFxge1wid29ya3RyZWVcIjoge1wic3BhcnNlUGF0aHNcIjogW1wic3JjXCIsIFwicGFja2FnZXMvZm9vXCJdfX1cXGAuYCwgJ2luZm8nKV0pO1xuICB9LCBbc2V0TWVzc2FnZXNdKTtcblxuICAvLyBIaWRlIHNwaW5uZXIgd2hlbiB0aGUgb25seSBpbi1wcm9ncmVzcyB0b29sIGlzIFNsZWVwXG4gIGNvbnN0IG9ubHlTbGVlcFRvb2xBY3RpdmUgPSB1c2VNZW1vKCgpID0+IHtcbiAgICBjb25zdCBsYXN0QXNzaXN0YW50ID0gbWVzc2FnZXMuZmluZExhc3QobSA9PiBtLnR5cGUgPT09ICdhc3Npc3RhbnQnKTtcbiAgICBpZiAobGFzdEFzc2lzdGFudD8udHlwZSAhPT0gJ2Fzc2lzdGFudCcpIHJldHVybiBmYWxzZTtcbiAgICBjb25zdCBpblByb2dyZXNzVG9vbFVzZXMgPSBsYXN0QXNzaXN0YW50Lm1lc3NhZ2UuY29udGVudC5maWx0ZXIoYiA9PiBiLnR5cGUgPT09ICd0b29sX3VzZScgJiYgaW5Qcm9ncmVzc1Rvb2xVc2VJRHMuaGFzKGIuaWQpKTtcbiAgICByZXR1cm4gaW5Qcm9ncmVzc1Rvb2xVc2VzLmxlbmd0aCA+IDAgJiYgaW5Qcm9ncmVzc1Rvb2xVc2VzLmV2ZXJ5KGIgPT4gYi50eXBlID09PSAndG9vbF91c2UnICYmIGIubmFtZSA9PT0gU0xFRVBfVE9PTF9OQU1FKTtcbiAgfSwgW21lc3NhZ2VzLCBpblByb2dyZXNzVG9vbFVzZUlEc10pO1xuICBjb25zdCB7XG4gICAgb25CZWZvcmVRdWVyeTogbXJPbkJlZm9yZVF1ZXJ5LFxuICAgIG9uVHVybkNvbXBsZXRlOiBtck9uVHVybkNvbXBsZXRlLFxuICAgIHJlbmRlcjogbXJSZW5kZXJcbiAgfSA9IHVzZU1vcmVSaWdodCh7XG4gICAgZW5hYmxlZDogbW9yZVJpZ2h0RW5hYmxlZCxcbiAgICBzZXRNZXNzYWdlcyxcbiAgICBpbnB1dFZhbHVlLFxuICAgIHNldElucHV0VmFsdWUsXG4gICAgc2V0VG9vbEpTWFxuICB9KTtcbiAgY29uc3Qgc2hvd1NwaW5uZXIgPSAoIXRvb2xKU1ggfHwgdG9vbEpTWC5zaG93U3Bpbm5lciA9PT0gdHJ1ZSkgJiYgdG9vbFVzZUNvbmZpcm1RdWV1ZS5sZW5ndGggPT09IDAgJiYgcHJvbXB0UXVldWUubGVuZ3RoID09PSAwICYmIChcbiAgLy8gU2hvdyBzcGlubmVyIGR1cmluZyBpbnB1dCBwcm9jZXNzaW5nLCBBUEkgY2FsbCwgd2hpbGUgdGVhbW1hdGVzIGFyZSBydW5uaW5nLFxuICAvLyBvciB3aGlsZSBwZW5kaW5nIHRhc2sgbm90aWZpY2F0aW9ucyBhcmUgcXVldWVkIChwcmV2ZW50cyBzcGlubmVyIGJvdW5jZSBiZXR3ZWVuIGNvbnNlY3V0aXZlIG5vdGlmaWNhdGlvbnMpXG4gIGlzTG9hZGluZyB8fCB1c2VySW5wdXRPblByb2Nlc3NpbmcgfHwgaGFzUnVubmluZ1RlYW1tYXRlcyB8fFxuICAvLyBLZWVwIHNwaW5uZXIgdmlzaWJsZSB3aGlsZSB0YXNrIG5vdGlmaWNhdGlvbnMgYXJlIHF1ZXVlZCBmb3IgcHJvY2Vzc2luZy5cbiAgLy8gV2l0aG91dCB0aGlzLCB0aGUgc3Bpbm5lciBicmllZmx5IGRpc2FwcGVhcnMgYmV0d2VlbiBjb25zZWN1dGl2ZSBub3RpZmljYXRpb25zXG4gIC8vIChlLmcuLCBtdWx0aXBsZSBiYWNrZ3JvdW5kIGFnZW50cyBjb21wbGV0aW5nIGluIHJhcGlkIHN1Y2Nlc3Npb24pIGJlY2F1c2VcbiAgLy8gaXNMb2FkaW5nIGdvZXMgZmFsc2UgbW9tZW50YXJpbHkgYmV0d2VlbiBwcm9jZXNzaW5nIGVhY2ggb25lLlxuICBnZXRDb21tYW5kUXVldWVMZW5ndGgoKSA+IDApICYmXG4gIC8vIEhpZGUgc3Bpbm5lciB3aGVuIHdhaXRpbmcgZm9yIGxlYWRlciB0byBhcHByb3ZlIHBlcm1pc3Npb24gcmVxdWVzdFxuICAhcGVuZGluZ1dvcmtlclJlcXVlc3QgJiYgIW9ubHlTbGVlcFRvb2xBY3RpdmUgJiYgKFxuICAvLyBIaWRlIHNwaW5uZXIgd2hlbiBzdHJlYW1pbmcgdGV4dCBpcyB2aXNpYmxlICh0aGUgdGV4dCBJUyB0aGUgZmVlZGJhY2spLFxuICAvLyBidXQga2VlcCBpdCB3aGVuIGlzQnJpZWZPbmx5IHN1cHByZXNzZXMgdGhlIHN0cmVhbWluZyB0ZXh0IGRpc3BsYXlcbiAgIXZpc2libGVTdHJlYW1pbmdUZXh0IHx8IGlzQnJpZWZPbmx5KTtcblxuICAvLyBDaGVjayBpZiBhbnkgcGVybWlzc2lvbiBvciBhc2sgcXVlc3Rpb24gcHJvbXB0IGlzIGN1cnJlbnRseSB2aXNpYmxlXG4gIC8vIFRoaXMgaXMgdXNlZCB0byBwcmV2ZW50IHRoZSBzdXJ2ZXkgZnJvbSBvcGVuaW5nIHdoaWxlIHByb21wdHMgYXJlIGFjdGl2ZVxuICBjb25zdCBoYXNBY3RpdmVQcm9tcHQgPSB0b29sVXNlQ29uZmlybVF1ZXVlLmxlbmd0aCA+IDAgfHwgcHJvbXB0UXVldWUubGVuZ3RoID4gMCB8fCBzYW5kYm94UGVybWlzc2lvblJlcXVlc3RRdWV1ZS5sZW5ndGggPiAwIHx8IGVsaWNpdGF0aW9uLnF1ZXVlLmxlbmd0aCA+IDAgfHwgd29ya2VyU2FuZGJveFBlcm1pc3Npb25zLnF1ZXVlLmxlbmd0aCA+IDA7XG4gIGNvbnN0IGZlZWRiYWNrU3VydmV5T3JpZ2luYWwgPSB1c2VGZWVkYmFja1N1cnZleShtZXNzYWdlcywgaXNMb2FkaW5nLCBzdWJtaXRDb3VudCwgJ3Nlc3Npb24nLCBoYXNBY3RpdmVQcm9tcHQpO1xuICBjb25zdCBza2lsbEltcHJvdmVtZW50U3VydmV5ID0gdXNlU2tpbGxJbXByb3ZlbWVudFN1cnZleShzZXRNZXNzYWdlcyk7XG4gIGNvbnN0IHNob3dJc3N1ZUZsYWdCYW5uZXIgPSB1c2VJc3N1ZUZsYWdCYW5uZXIobWVzc2FnZXMsIHN1Ym1pdENvdW50KTtcblxuICAvLyBXcmFwIGZlZWRiYWNrIHN1cnZleSBoYW5kbGVyIHRvIHRyaWdnZXIgYXV0by1ydW4gL2lzc3VlXG4gIGNvbnN0IGZlZWRiYWNrU3VydmV5ID0gdXNlTWVtbygoKSA9PiAoe1xuICAgIC4uLmZlZWRiYWNrU3VydmV5T3JpZ2luYWwsXG4gICAgaGFuZGxlU2VsZWN0OiAoc2VsZWN0ZWQ6ICdkaXNtaXNzZWQnIHwgJ2JhZCcgfCAnZmluZScgfCAnZ29vZCcpID0+IHtcbiAgICAgIGNvbnN0IHNob3dlZFRyYW5zY3JpcHRQcm9tcHQgPSBmZWVkYmFja1N1cnZleU9yaWdpbmFsLmhhbmRsZVNlbGVjdChzZWxlY3RlZCk7XG4gICAgICAvLyBBdXRvLXJ1biAvaXNzdWUgZm9yIFwiYmFkXCIgaWYgdHJhbnNjcmlwdCBwcm9tcHQgd2Fzbid0IHNob3duXG4gICAgICBpZiAoc2VsZWN0ZWQgPT09ICdiYWQnICYmICFzaG93ZWRUcmFuc2NyaXB0UHJvbXB0ICYmIHNob3VsZEF1dG9SdW5Jc3N1ZSgnZmVlZGJhY2tfc3VydmV5X2JhZCcpKSB7XG4gICAgICAgIHNldEF1dG9SdW5Jc3N1ZVJlYXNvbignZmVlZGJhY2tfc3VydmV5X2JhZCcpO1xuICAgICAgfVxuICAgIH1cbiAgfSksIFtmZWVkYmFja1N1cnZleU9yaWdpbmFsXSk7XG5cbiAgLy8gUG9zdC1jb21wYWN0IHN1cnZleTogc2hvd24gYWZ0ZXIgY29tcGFjdGlvbiBpZiBmZWF0dXJlIGdhdGUgaXMgZW5hYmxlZFxuICBjb25zdCBwb3N0Q29tcGFjdFN1cnZleSA9IHVzZVBvc3RDb21wYWN0U3VydmV5KG1lc3NhZ2VzLCBpc0xvYWRpbmcsIGhhc0FjdGl2ZVByb21wdCwge1xuICAgIGVuYWJsZWQ6ICFpc1JlbW90ZVNlc3Npb25cbiAgfSk7XG5cbiAgLy8gTWVtb3J5IHN1cnZleTogc2hvd24gd2hlbiB0aGUgYXNzaXN0YW50IG1lbnRpb25zIG1lbW9yeSBhbmQgYSBtZW1vcnkgZmlsZVxuICAvLyB3YXMgcmVhZCB0aGlzIGNvbnZlcnNhdGlvblxuICBjb25zdCBtZW1vcnlTdXJ2ZXkgPSB1c2VNZW1vcnlTdXJ2ZXkobWVzc2FnZXMsIGlzTG9hZGluZywgaGFzQWN0aXZlUHJvbXB0LCB7XG4gICAgZW5hYmxlZDogIWlzUmVtb3RlU2Vzc2lvblxuICB9KTtcblxuICAvLyBGcnVzdHJhdGlvbiBkZXRlY3Rpb246IHNob3cgdHJhbnNjcmlwdCBzaGFyaW5nIHByb21wdCBhZnRlciBkZXRlY3RpbmcgZnJ1c3RyYXRlZCBtZXNzYWdlc1xuICBjb25zdCBmcnVzdHJhdGlvbkRldGVjdGlvbiA9IHVzZUZydXN0cmF0aW9uRGV0ZWN0aW9uKG1lc3NhZ2VzLCBpc0xvYWRpbmcsIGhhc0FjdGl2ZVByb21wdCwgZmVlZGJhY2tTdXJ2ZXkuc3RhdGUgIT09ICdjbG9zZWQnIHx8IHBvc3RDb21wYWN0U3VydmV5LnN0YXRlICE9PSAnY2xvc2VkJyB8fCBtZW1vcnlTdXJ2ZXkuc3RhdGUgIT09ICdjbG9zZWQnKTtcblxuICAvLyBJbml0aWFsaXplIElERSBpbnRlZ3JhdGlvblxuICB1c2VJREVJbnRlZ3JhdGlvbih7XG4gICAgYXV0b0Nvbm5lY3RJZGVGbGFnLFxuICAgIGlkZVRvSW5zdGFsbEV4dGVuc2lvbixcbiAgICBzZXREeW5hbWljTWNwQ29uZmlnLFxuICAgIHNldFNob3dJZGVPbmJvYXJkaW5nLFxuICAgIHNldElERUluc3RhbGxhdGlvblN0YXRlOiBzZXRJREVJbnN0YWxsYXRpb25TdGF0dXNcbiAgfSk7XG4gIHVzZUZpbGVIaXN0b3J5U25hcHNob3RJbml0KGluaXRpYWxGaWxlSGlzdG9yeVNuYXBzaG90cywgZmlsZUhpc3RvcnksIGZpbGVIaXN0b3J5U3RhdGUgPT4gc2V0QXBwU3RhdGUocHJldiA9PiAoe1xuICAgIC4uLnByZXYsXG4gICAgZmlsZUhpc3Rvcnk6IGZpbGVIaXN0b3J5U3RhdGVcbiAgfSkpKTtcbiAgY29uc3QgcmVzdW1lID0gdXNlQ2FsbGJhY2soYXN5bmMgKHNlc3Npb25JZDogVVVJRCwgbG9nOiBMb2dPcHRpb24sIGVudHJ5cG9pbnQ6IFJlc3VtZUVudHJ5cG9pbnQpID0+IHtcbiAgICBjb25zdCByZXN1bWVTdGFydCA9IHBlcmZvcm1hbmNlLm5vdygpO1xuICAgIHRyeSB7XG4gICAgICAvLyBEZXNlcmlhbGl6ZSBtZXNzYWdlcyB0byBwcm9wZXJseSBjbGVhbiB1cCB0aGUgY29udmVyc2F0aW9uXG4gICAgICAvLyBUaGlzIGZpbHRlcnMgdW5yZXNvbHZlZCB0b29sIHVzZXMgYW5kIGFkZHMgYSBzeW50aGV0aWMgYXNzaXN0YW50IG1lc3NhZ2UgaWYgbmVlZGVkXG4gICAgICBjb25zdCBtZXNzYWdlcyA9IGRlc2VyaWFsaXplTWVzc2FnZXMobG9nLm1lc3NhZ2VzKTtcblxuICAgICAgLy8gY29vcmRpbmF0b3IgbW9kdWxlIHJlbW92ZWQ7IGdhdGUgcHJlc2VydmVkIGZvciBNMS45IGNsZWFudXBcbiAgICAgIGlmIChmZWF0dXJlKCdDT09SRElOQVRPUl9NT0RFJykpIHtcbiAgICAgICAgLy8gY29vcmRpbmF0b3IgbW9kZSBtYXRjaGluZyByZW1vdmVkIHdpdGggc3JjL2Nvb3JkaW5hdG9yL1xuICAgICAgfVxuXG4gICAgICAvLyBGaXJlIFNlc3Npb25FbmQgaG9va3MgZm9yIHRoZSBjdXJyZW50IHNlc3Npb24gYmVmb3JlIHN0YXJ0aW5nIHRoZVxuICAgICAgLy8gcmVzdW1lZCBvbmUsIG1pcnJvcmluZyB0aGUgL2NsZWFyIGZsb3cgaW4gY29udmVyc2F0aW9uLnRzLlxuICAgICAgY29uc3Qgc2Vzc2lvbkVuZFRpbWVvdXRNcyA9IGdldFNlc3Npb25FbmRIb29rVGltZW91dE1zKCk7XG4gICAgICBhd2FpdCBleGVjdXRlU2Vzc2lvbkVuZEhvb2tzKCdyZXN1bWUnLCB7XG4gICAgICAgIGdldEFwcFN0YXRlOiAoKSA9PiBzdG9yZS5nZXRTdGF0ZSgpLFxuICAgICAgICBzZXRBcHBTdGF0ZSxcbiAgICAgICAgc2lnbmFsOiBBYm9ydFNpZ25hbC50aW1lb3V0KHNlc3Npb25FbmRUaW1lb3V0TXMpLFxuICAgICAgICB0aW1lb3V0TXM6IHNlc3Npb25FbmRUaW1lb3V0TXNcbiAgICAgIH0pO1xuXG4gICAgICAvLyBQcm9jZXNzIHNlc3Npb24gc3RhcnQgaG9va3MgZm9yIHJlc3VtZVxuICAgICAgY29uc3QgaG9va01lc3NhZ2VzID0gYXdhaXQgcHJvY2Vzc1Nlc3Npb25TdGFydEhvb2tzKCdyZXN1bWUnLCB7XG4gICAgICAgIHNlc3Npb25JZCxcbiAgICAgICAgYWdlbnRUeXBlOiBtYWluVGhyZWFkQWdlbnREZWZpbml0aW9uPy5hZ2VudFR5cGUsXG4gICAgICAgIG1vZGVsOiBtYWluTG9vcE1vZGVsXG4gICAgICB9KTtcblxuICAgICAgLy8gQXBwZW5kIGhvb2sgbWVzc2FnZXMgdG8gdGhlIGNvbnZlcnNhdGlvblxuICAgICAgbWVzc2FnZXMucHVzaCguLi5ob29rTWVzc2FnZXMpO1xuICAgICAgLy8gRm9yIGZvcmtzLCBnZW5lcmF0ZSBhIG5ldyBwbGFuIHNsdWcgYW5kIGNvcHkgdGhlIHBsYW4gY29udGVudCBzbyB0aGVcbiAgICAgIC8vIG9yaWdpbmFsIGFuZCBmb3JrZWQgc2Vzc2lvbnMgZG9uJ3QgY2xvYmJlciBlYWNoIG90aGVyJ3MgcGxhbiBmaWxlcy5cbiAgICAgIC8vIEZvciByZWd1bGFyIHJlc3VtZXMsIHJldXNlIHRoZSBvcmlnaW5hbCBzZXNzaW9uJ3MgcGxhbiBzbHVnLlxuICAgICAgaWYgKGVudHJ5cG9pbnQgPT09ICdmb3JrJykge1xuICAgICAgICB2b2lkIGNvcHlQbGFuRm9yRm9yayhsb2csIGFzU2Vzc2lvbklkKHNlc3Npb25JZCkpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgdm9pZCBjb3B5UGxhbkZvclJlc3VtZShsb2csIGFzU2Vzc2lvbklkKHNlc3Npb25JZCkpO1xuICAgICAgfVxuXG4gICAgICAvLyBSZXN0b3JlIGZpbGUgaGlzdG9yeSBhbmQgYXR0cmlidXRpb24gc3RhdGUgZnJvbSB0aGUgcmVzdW1lZCBjb252ZXJzYXRpb25cbiAgICAgIHJlc3RvcmVTZXNzaW9uU3RhdGVGcm9tTG9nKGxvZywgc2V0QXBwU3RhdGUpO1xuICAgICAgaWYgKGxvZy5maWxlSGlzdG9yeVNuYXBzaG90cykge1xuICAgICAgICB2b2lkIGNvcHlGaWxlSGlzdG9yeUZvclJlc3VtZShsb2cpO1xuICAgICAgfVxuXG4gICAgICAvLyBSZXN0b3JlIGFnZW50IHNldHRpbmcgZnJvbSB0aGUgcmVzdW1lZCBjb252ZXJzYXRpb25cbiAgICAgIC8vIEFsd2F5cyByZXNldCB0byB0aGUgbmV3IHNlc3Npb24ncyB2YWx1ZXMgKG9yIGNsZWFyIGlmIG5vbmUpLFxuICAgICAgLy8gbWF0Y2hpbmcgdGhlIHN0YW5kYWxvbmVBZ2VudENvbnRleHQgcGF0dGVybiBiZWxvd1xuICAgICAgY29uc3Qge1xuICAgICAgICBhZ2VudERlZmluaXRpb246IHJlc3RvcmVkQWdlbnRcbiAgICAgIH0gPSByZXN0b3JlQWdlbnRGcm9tU2Vzc2lvbihsb2cuYWdlbnRTZXR0aW5nLCBpbml0aWFsTWFpblRocmVhZEFnZW50RGVmaW5pdGlvbiwgYWdlbnREZWZpbml0aW9ucyk7XG4gICAgICBzZXRNYWluVGhyZWFkQWdlbnREZWZpbml0aW9uKHJlc3RvcmVkQWdlbnQpO1xuICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiAoe1xuICAgICAgICAuLi5wcmV2LFxuICAgICAgICBhZ2VudDogcmVzdG9yZWRBZ2VudD8uYWdlbnRUeXBlXG4gICAgICB9KSk7XG5cbiAgICAgIC8vIFJlc3RvcmUgc3RhbmRhbG9uZSBhZ2VudCBjb250ZXh0IGZyb20gdGhlIHJlc3VtZWQgY29udmVyc2F0aW9uXG4gICAgICAvLyBBbHdheXMgcmVzZXQgdG8gdGhlIG5ldyBzZXNzaW9uJ3MgdmFsdWVzIChvciBjbGVhciBpZiBub25lKVxuICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiAoe1xuICAgICAgICAuLi5wcmV2LFxuICAgICAgICBzdGFuZGFsb25lQWdlbnRDb250ZXh0OiBjb21wdXRlU3RhbmRhbG9uZUFnZW50Q29udGV4dChsb2cuYWdlbnROYW1lLCBsb2cuYWdlbnRDb2xvcilcbiAgICAgIH0pKTtcbiAgICAgIHZvaWQgdXBkYXRlU2Vzc2lvbk5hbWUobG9nLmFnZW50TmFtZSk7XG5cbiAgICAgIC8vIFJlc3RvcmUgcmVhZCBmaWxlIHN0YXRlIGZyb20gdGhlIG1lc3NhZ2UgaGlzdG9yeVxuICAgICAgcmVzdG9yZVJlYWRGaWxlU3RhdGUobWVzc2FnZXMsIGxvZy5wcm9qZWN0UGF0aCA/PyBnZXRPcmlnaW5hbEN3ZCgpKTtcblxuICAgICAgLy8gQ2xlYXIgYW55IGFjdGl2ZSBsb2FkaW5nIHN0YXRlIChubyBxdWVyeUlkIHNpbmNlIHdlJ3JlIG5vdCBpbiBhIHF1ZXJ5KVxuICAgICAgcmVzZXRMb2FkaW5nU3RhdGUoKTtcbiAgICAgIHNldEFib3J0Q29udHJvbGxlcihudWxsKTtcbiAgICAgIHNldENvbnZlcnNhdGlvbklkKHNlc3Npb25JZCk7XG5cbiAgICAgIC8vIEdldCB0YXJnZXQgc2Vzc2lvbidzIGNvc3RzIEJFRk9SRSBzYXZpbmcgY3VycmVudCBzZXNzaW9uXG4gICAgICAvLyAoc2F2ZUN1cnJlbnRTZXNzaW9uQ29zdHMgb3ZlcndyaXRlcyB0aGUgY29uZmlnLCBzbyB3ZSBuZWVkIHRvIHJlYWQgZmlyc3QpXG4gICAgICBjb25zdCB0YXJnZXRTZXNzaW9uQ29zdHMgPSBnZXRTdG9yZWRTZXNzaW9uQ29zdHMoc2Vzc2lvbklkKTtcblxuICAgICAgLy8gU2F2ZSBjdXJyZW50IHNlc3Npb24ncyBjb3N0cyBiZWZvcmUgc3dpdGNoaW5nIHRvIGF2b2lkIGxvc2luZyBhY2N1bXVsYXRlZCBjb3N0c1xuICAgICAgc2F2ZUN1cnJlbnRTZXNzaW9uQ29zdHMoKTtcblxuICAgICAgLy8gUmVzZXQgY29zdCBzdGF0ZSBmb3IgY2xlYW4gc2xhdGUgYmVmb3JlIHJlc3RvcmluZyB0YXJnZXQgc2Vzc2lvblxuICAgICAgcmVzZXRDb3N0U3RhdGUoKTtcblxuICAgICAgLy8gU3dpdGNoIHNlc3Npb24gKGlkICsgcHJvamVjdCBkaXIgYXRvbWljYWxseSkuIGZ1bGxQYXRoIG1heSBwb2ludCB0b1xuICAgICAgLy8gYSBkaWZmZXJlbnQgcHJvamVjdCAoY3Jvc3Mtd29ya3RyZWUsIC9icmFuY2gpOyBudWxsIGRlcml2ZXMgZnJvbVxuICAgICAgLy8gY3VycmVudCBvcmlnaW5hbEN3ZC5cbiAgICAgIHN3aXRjaFNlc3Npb24oYXNTZXNzaW9uSWQoc2Vzc2lvbklkKSwgbG9nLmZ1bGxQYXRoID8gZGlybmFtZShsb2cuZnVsbFBhdGgpIDogbnVsbCk7XG4gICAgICAvLyBSZW5hbWUgYXNjaWljYXN0IHJlY29yZGluZyB0byBtYXRjaCB0aGUgcmVzdW1lZCBzZXNzaW9uIElEXG4gICAgICBjb25zdCB7XG4gICAgICAgIHJlbmFtZVJlY29yZGluZ0ZvclNlc3Npb25cbiAgICAgIH0gPSBhd2FpdCBpbXBvcnQoJy4uL3V0aWxzL2FzY2lpY2FzdC5qcycpO1xuICAgICAgYXdhaXQgcmVuYW1lUmVjb3JkaW5nRm9yU2Vzc2lvbigpO1xuICAgICAgYXdhaXQgcmVzZXRTZXNzaW9uRmlsZVBvaW50ZXIoKTtcblxuICAgICAgLy8gQ2xlYXIgdGhlbiByZXN0b3JlIHNlc3Npb24gbWV0YWRhdGEgc28gaXQncyByZS1hcHBlbmRlZCBvbiBleGl0IHZpYVxuICAgICAgLy8gcmVBcHBlbmRTZXNzaW9uTWV0YWRhdGEuIGNsZWFyU2Vzc2lvbk1ldGFkYXRhIG11c3QgYmUgY2FsbGVkIGZpcnN0OlxuICAgICAgLy8gcmVzdG9yZVNlc3Npb25NZXRhZGF0YSBvbmx5IHNldHMtaWYtdHJ1dGh5LCBzbyB3aXRob3V0IHRoZSBjbGVhcixcbiAgICAgIC8vIGEgc2Vzc2lvbiB3aXRob3V0IGFuIGFnZW50IG5hbWUgd291bGQgaW5oZXJpdCB0aGUgcHJldmlvdXMgc2Vzc2lvbidzXG4gICAgICAvLyBjYWNoZWQgbmFtZSBhbmQgd3JpdGUgaXQgdG8gdGhlIHdyb25nIHRyYW5zY3JpcHQgb24gZmlyc3QgbWVzc2FnZS5cbiAgICAgIGNsZWFyU2Vzc2lvbk1ldGFkYXRhKCk7XG4gICAgICByZXN0b3JlU2Vzc2lvbk1ldGFkYXRhKGxvZyk7XG4gICAgICAvLyBSZXN1bWVkIHNlc3Npb25zIHNob3VsZG4ndCByZS10aXRsZSBmcm9tIG1pZC1jb252ZXJzYXRpb24gY29udGV4dFxuICAgICAgLy8gKHNhbWUgcmVhc29uaW5nIGFzIHRoZSB1c2VSZWYgc2VlZCksIGFuZCB0aGUgcHJldmlvdXMgc2Vzc2lvbidzXG4gICAgICAvLyBIYWlrdSB0aXRsZSBzaG91bGRuJ3QgY2Fycnkgb3Zlci5cbiAgICAgIGhhaWt1VGl0bGVBdHRlbXB0ZWRSZWYuY3VycmVudCA9IHRydWU7XG4gICAgICBzZXRIYWlrdVRpdGxlKHVuZGVmaW5lZCk7XG5cbiAgICAgIC8vIEV4aXQgYW55IHdvcmt0cmVlIGEgcHJpb3IgL3Jlc3VtZSBlbnRlcmVkLCB0aGVuIGNkIGludG8gdGhlIG9uZVxuICAgICAgLy8gdGhpcyBzZXNzaW9uIHdhcyBpbi4gV2l0aG91dCB0aGUgZXhpdCwgcmVzdW1pbmcgZnJvbSB3b3JrdHJlZSBCXG4gICAgICAvLyB0byBub24td29ya3RyZWUgQyBsZWF2ZXMgY3dkL2N1cnJlbnRXb3JrdHJlZVNlc3Npb24gc3RhbGU7XG4gICAgICAvLyByZXN1bWluZyBC4oaSQyB3aGVyZSBDIGlzIGFsc28gYSB3b3JrdHJlZSBmYWlscyBlbnRpcmVseVxuICAgICAgLy8gKGdldEN1cnJlbnRXb3JrdHJlZVNlc3Npb24gZ3VhcmQgYmxvY2tzIHRoZSBzd2l0Y2gpLlxuICAgICAgLy9cbiAgICAgIC8vIFNraXBwZWQgZm9yIC9icmFuY2g6IGZvcmtMb2cgZG9lc24ndCBjYXJyeSB3b3JrdHJlZVNlc3Npb24sIHNvXG4gICAgICAvLyB0aGlzIHdvdWxkIGtpY2sgdGhlIHVzZXIgb3V0IG9mIGEgd29ya3RyZWUgdGhleSdyZSBzdGlsbCB3b3JraW5nXG4gICAgICAvLyBpbi4gU2FtZSBmb3JrIHNraXAgYXMgcHJvY2Vzc1Jlc3VtZWRDb252ZXJzYXRpb24gZm9yIHRoZSBhZG9wdCDigJRcbiAgICAgIC8vIGZvcmsgbWF0ZXJpYWxpemVzIGl0cyBvd24gZmlsZSB2aWEgcmVjb3JkVHJhbnNjcmlwdCBvbiBSRVBMIG1vdW50LlxuICAgICAgaWYgKGVudHJ5cG9pbnQgIT09ICdmb3JrJykge1xuICAgICAgICBleGl0UmVzdG9yZWRXb3JrdHJlZSgpO1xuICAgICAgICByZXN0b3JlV29ya3RyZWVGb3JSZXN1bWUobG9nLndvcmt0cmVlU2Vzc2lvbik7XG4gICAgICAgIGFkb3B0UmVzdW1lZFNlc3Npb25GaWxlKCk7XG4gICAgICAgIHZvaWQgcmVzdG9yZVJlbW90ZUFnZW50VGFza3Moe1xuICAgICAgICAgIGFib3J0Q29udHJvbGxlcjogbmV3IEFib3J0Q29udHJvbGxlcigpLFxuICAgICAgICAgIGdldEFwcFN0YXRlOiAoKSA9PiBzdG9yZS5nZXRTdGF0ZSgpLFxuICAgICAgICAgIHNldEFwcFN0YXRlXG4gICAgICAgIH0pO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgLy8gRm9yazogc2FtZSByZS1wZXJzaXN0IGFzIC9jbGVhciAoY29udmVyc2F0aW9uLnRzKS4gVGhlIGNsZWFyXG4gICAgICAgIC8vIGFib3ZlIHdpcGVkIGN1cnJlbnRTZXNzaW9uV29ya3RyZWUsIGZvcmtMb2cgZG9lc24ndCBjYXJyeSBpdCxcbiAgICAgICAgLy8gYW5kIHRoZSBwcm9jZXNzIGlzIHN0aWxsIGluIHRoZSBzYW1lIHdvcmt0cmVlLlxuICAgICAgICBjb25zdCB3cyA9IGdldEN1cnJlbnRXb3JrdHJlZVNlc3Npb24oKTtcbiAgICAgICAgaWYgKHdzKSBzYXZlV29ya3RyZWVTdGF0ZSh3cyk7XG4gICAgICB9XG5cbiAgICAgIC8vIFBlcnNpc3QgdGhlIGN1cnJlbnQgbW9kZSBzbyBmdXR1cmUgcmVzdW1lcyBrbm93IHdoYXQgbW9kZSB0aGlzIHNlc3Npb24gd2FzIGluXG4gICAgICBpZiAoZmVhdHVyZSgnQ09PUkRJTkFUT1JfTU9ERScpKSB7XG4gICAgICAgIC8qIGVzbGludC1kaXNhYmxlIEB0eXBlc2NyaXB0LWVzbGludC9uby1yZXF1aXJlLWltcG9ydHMgKi9cbiAgICAgICAgY29uc3QgeyBzYXZlTW9kZSB9ID0gcmVxdWlyZSgnLi4vdXRpbHMvc2Vzc2lvblN0b3JhZ2UuanMnKTtcbiAgICAgICAgLyogZXNsaW50LWVuYWJsZSBAdHlwZXNjcmlwdC1lc2xpbnQvbm8tcmVxdWlyZS1pbXBvcnRzICovXG4gICAgICAgIHNhdmVNb2RlKCdub3JtYWwnKTtcbiAgICAgIH1cblxuICAgICAgLy8gUmVzdG9yZSB0YXJnZXQgc2Vzc2lvbidzIGNvc3RzIGZyb20gdGhlIGRhdGEgd2UgcmVhZCBlYXJsaWVyXG4gICAgICBpZiAodGFyZ2V0U2Vzc2lvbkNvc3RzKSB7XG4gICAgICAgIHNldENvc3RTdGF0ZUZvclJlc3RvcmUodGFyZ2V0U2Vzc2lvbkNvc3RzKTtcbiAgICAgIH1cblxuICAgICAgLy8gUmVjb25zdHJ1Y3QgcmVwbGFjZW1lbnQgc3RhdGUgZm9yIHRoZSByZXN1bWVkIHNlc3Npb24uIFJ1bnMgYWZ0ZXJcbiAgICAgIC8vIHNldFNlc3Npb25JZCBzbyBhbnkgTkVXIHJlcGxhY2VtZW50cyBwb3N0LXJlc3VtZSB3cml0ZSB0byB0aGVcbiAgICAgIC8vIHJlc3VtZWQgc2Vzc2lvbidzIHRvb2wtcmVzdWx0cyBkaXIuIEdhdGVkIG9uIHJlZi5jdXJyZW50OiB0aGVcbiAgICAgIC8vIGluaXRpYWwgbW91bnQgYWxyZWFkeSByZWFkIHRoZSBmZWF0dXJlIGZsYWcsIHNvIHdlIGRvbid0IHJlLXJlYWRcbiAgICAgIC8vIGl0IGhlcmUgKG1pZC1zZXNzaW9uIGZsYWcgZmxpcHMgc3RheSB1bm9ic2VydmFibGUgaW4gYm90aFxuICAgICAgLy8gZGlyZWN0aW9ucykuXG4gICAgICAvL1xuICAgICAgLy8gU2tpcHBlZCBmb3IgaW4tc2Vzc2lvbiAvYnJhbmNoOiB0aGUgZXhpc3RpbmcgcmVmIGlzIGFscmVhZHkgY29ycmVjdFxuICAgICAgLy8gKGJyYW5jaCBwcmVzZXJ2ZXMgdG9vbF91c2VfaWRzKSwgc28gdGhlcmUncyBubyBuZWVkIHRvIHJlY29uc3RydWN0LlxuICAgICAgLy8gY3JlYXRlRm9yaygpIGRvZXMgd3JpdGUgY29udGVudC1yZXBsYWNlbWVudCBlbnRyaWVzIHRvIHRoZSBmb3JrZWRcbiAgICAgIC8vIEpTT05MIHdpdGggdGhlIGZvcmsncyBzZXNzaW9uSWQsIHNvIGBjbGF1ZGUgLXIge2ZvcmtJZH1gIGFsc28gd29ya3MuXG4gICAgICBpZiAoY29udGVudFJlcGxhY2VtZW50U3RhdGVSZWYuY3VycmVudCAmJiBlbnRyeXBvaW50ICE9PSAnZm9yaycpIHtcbiAgICAgICAgY29udGVudFJlcGxhY2VtZW50U3RhdGVSZWYuY3VycmVudCA9IHJlY29uc3RydWN0Q29udGVudFJlcGxhY2VtZW50U3RhdGUobWVzc2FnZXMsIGxvZy5jb250ZW50UmVwbGFjZW1lbnRzID8/IFtdKTtcbiAgICAgIH1cblxuICAgICAgLy8gUmVzZXQgbWVzc2FnZXMgdG8gdGhlIHByb3ZpZGVkIGluaXRpYWwgbWVzc2FnZXNcbiAgICAgIC8vIFVzZSBhIGNhbGxiYWNrIHRvIGVuc3VyZSB3ZSdyZSBub3QgZGVwZW5kZW50IG9uIHN0YWxlIHN0YXRlXG4gICAgICBzZXRNZXNzYWdlcygoKSA9PiBtZXNzYWdlcyk7XG5cbiAgICAgIC8vIENsZWFyIGFueSBhY3RpdmUgdG9vbCBKU1hcbiAgICAgIHNldFRvb2xKU1gobnVsbCk7XG5cbiAgICAgIC8vIENsZWFyIGlucHV0IHRvIGVuc3VyZSBubyByZXNpZHVhbCBzdGF0ZVxuICAgICAgc2V0SW5wdXRWYWx1ZSgnJyk7XG4gICAgICBsb2dFdmVudCgndGVuZ3Vfc2Vzc2lvbl9yZXN1bWVkJywge1xuICAgICAgICBlbnRyeXBvaW50OiBlbnRyeXBvaW50IGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICAgIHN1Y2Nlc3M6IHRydWUsXG4gICAgICAgIHJlc3VtZV9kdXJhdGlvbl9tczogTWF0aC5yb3VuZChwZXJmb3JtYW5jZS5ub3coKSAtIHJlc3VtZVN0YXJ0KVxuICAgICAgfSk7XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGxvZ0V2ZW50KCd0ZW5ndV9zZXNzaW9uX3Jlc3VtZWQnLCB7XG4gICAgICAgIGVudHJ5cG9pbnQ6IGVudHJ5cG9pbnQgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgc3VjY2VzczogZmFsc2VcbiAgICAgIH0pO1xuICAgICAgdGhyb3cgZXJyb3I7XG4gICAgfVxuICB9LCBbcmVzZXRMb2FkaW5nU3RhdGUsIHNldEFwcFN0YXRlXSk7XG5cbiAgLy8gTGF6eSBpbml0OiB1c2VSZWYoY3JlYXRlWCgpKSB3b3VsZCBjYWxsIGNyZWF0ZVggb24gZXZlcnkgcmVuZGVyIGFuZFxuICAvLyBkaXNjYXJkIHRoZSByZXN1bHQuIExSVUNhY2hlIGNvbnN0cnVjdGlvbiBpbnNpZGUgRmlsZVN0YXRlQ2FjaGUgaXNcbiAgLy8gZXhwZW5zaXZlICh+MTcwbXMpLCBzbyB3ZSB1c2UgdXNlU3RhdGUncyBsYXp5IGluaXRpYWxpemVyIHRvIGNyZWF0ZVxuICAvLyBpdCBleGFjdGx5IG9uY2UsIHRoZW4gZmVlZCB0aGF0IHN0YWJsZSByZWZlcmVuY2UgaW50byB1c2VSZWYuXG4gIGNvbnN0IFtpbml0aWFsUmVhZEZpbGVTdGF0ZV0gPSB1c2VTdGF0ZSgoKSA9PiBjcmVhdGVGaWxlU3RhdGVDYWNoZVdpdGhTaXplTGltaXQoUkVBRF9GSUxFX1NUQVRFX0NBQ0hFX1NJWkUpKTtcbiAgY29uc3QgcmVhZEZpbGVTdGF0ZSA9IHVzZVJlZihpbml0aWFsUmVhZEZpbGVTdGF0ZSk7XG4gIGNvbnN0IGJhc2hUb29scyA9IHVzZVJlZihuZXcgU2V0PHN0cmluZz4oKSk7XG4gIGNvbnN0IGJhc2hUb29sc1Byb2Nlc3NlZElkeCA9IHVzZVJlZigwKTtcbiAgLy8gU2Vzc2lvbi1zY29wZWQgc2tpbGwgZGlzY292ZXJ5IHRyYWNraW5nIChmZWVkcyB3YXNfZGlzY292ZXJlZCBvblxuICAvLyB0ZW5ndV9za2lsbF90b29sX2ludm9jYXRpb24pLiBNdXN0IHBlcnNpc3QgYWNyb3NzIGdldFRvb2xVc2VDb250ZXh0XG4gIC8vIHJlYnVpbGRzIHdpdGhpbiBhIHNlc3Npb246IHR1cm4tMCBkaXNjb3Zlcnkgd3JpdGVzIHZpYSBwcm9jZXNzVXNlcklucHV0XG4gIC8vIGJlZm9yZSBvblF1ZXJ5IGJ1aWxkcyBpdHMgb3duIGNvbnRleHQsIGFuZCBkaXNjb3Zlcnkgb24gdHVybiBOIG11c3RcbiAgLy8gc3RpbGwgYXR0cmlidXRlIGEgU2tpbGxUb29sIGNhbGwgb24gdHVybiBOK2suIENsZWFyZWQgaW4gY2xlYXJDb252ZXJzYXRpb24uXG4gIGNvbnN0IGRpc2NvdmVyZWRTa2lsbE5hbWVzUmVmID0gdXNlUmVmKG5ldyBTZXQ8c3RyaW5nPigpKTtcbiAgLy8gU2Vzc2lvbi1sZXZlbCBkZWR1cCBmb3IgbmVzdGVkX21lbW9yeSBDTEFVREUubWQgYXR0YWNobWVudHMuXG4gIC8vIHJlYWRGaWxlU3RhdGUgaXMgYSAxMDAtZW50cnkgTFJVOyBvbmNlIGl0IGV2aWN0cyBhIENMQVVERS5tZCBwYXRoLFxuICAvLyB0aGUgbmV4dCBkaXNjb3ZlcnkgY3ljbGUgcmUtaW5qZWN0cyBpdC4gQ2xlYXJlZCBpbiBjbGVhckNvbnZlcnNhdGlvbi5cbiAgY29uc3QgbG9hZGVkTmVzdGVkTWVtb3J5UGF0aHNSZWYgPSB1c2VSZWYobmV3IFNldDxzdHJpbmc+KCkpO1xuXG4gIC8vIEhlbHBlciB0byByZXN0b3JlIHJlYWQgZmlsZSBzdGF0ZSBmcm9tIG1lc3NhZ2VzICh1c2VkIGZvciByZXN1bWUgZmxvd3MpXG4gIC8vIFRoaXMgYWxsb3dzIENsYXVkZSB0byBlZGl0IGZpbGVzIHRoYXQgd2VyZSByZWFkIGluIHByZXZpb3VzIHNlc3Npb25zXG4gIGNvbnN0IHJlc3RvcmVSZWFkRmlsZVN0YXRlID0gdXNlQ2FsbGJhY2soKG1lc3NhZ2VzOiBNZXNzYWdlVHlwZVtdLCBjd2Q6IHN0cmluZykgPT4ge1xuICAgIGNvbnN0IGV4dHJhY3RlZCA9IGV4dHJhY3RSZWFkRmlsZXNGcm9tTWVzc2FnZXMobWVzc2FnZXMsIGN3ZCwgUkVBRF9GSUxFX1NUQVRFX0NBQ0hFX1NJWkUpO1xuICAgIHJlYWRGaWxlU3RhdGUuY3VycmVudCA9IG1lcmdlRmlsZVN0YXRlQ2FjaGVzKHJlYWRGaWxlU3RhdGUuY3VycmVudCwgZXh0cmFjdGVkKTtcbiAgICBmb3IgKGNvbnN0IHRvb2wgb2YgZXh0cmFjdEJhc2hUb29sc0Zyb21NZXNzYWdlcyhtZXNzYWdlcykpIHtcbiAgICAgIGJhc2hUb29scy5jdXJyZW50LmFkZCh0b29sKTtcbiAgICB9XG4gIH0sIFtdKTtcblxuICAvLyBFeHRyYWN0IHJlYWQgZmlsZSBzdGF0ZSBmcm9tIGluaXRpYWxNZXNzYWdlcyBvbiBtb3VudFxuICAvLyBUaGlzIGhhbmRsZXMgQ0xJIGZsYWcgcmVzdW1lICgtLXJlc3VtZS1zZXNzaW9uKSBhbmQgUmVzdW1lQ29udmVyc2F0aW9uIHNjcmVlblxuICAvLyB3aGVyZSBtZXNzYWdlcyBhcmUgcGFzc2VkIGFzIHByb3BzIHJhdGhlciB0aGFuIHRocm91Z2ggdGhlIHJlc3VtZSBjYWxsYmFja1xuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGlmIChpbml0aWFsTWVzc2FnZXMgJiYgaW5pdGlhbE1lc3NhZ2VzLmxlbmd0aCA+IDApIHtcbiAgICAgIHJlc3RvcmVSZWFkRmlsZVN0YXRlKGluaXRpYWxNZXNzYWdlcywgZ2V0T3JpZ2luYWxDd2QoKSk7XG4gICAgICB2b2lkIHJlc3RvcmVSZW1vdGVBZ2VudFRhc2tzKHtcbiAgICAgICAgYWJvcnRDb250cm9sbGVyOiBuZXcgQWJvcnRDb250cm9sbGVyKCksXG4gICAgICAgIGdldEFwcFN0YXRlOiAoKSA9PiBzdG9yZS5nZXRTdGF0ZSgpLFxuICAgICAgICBzZXRBcHBTdGF0ZVxuICAgICAgfSk7XG4gICAgfVxuICAgIC8vIE9ubHkgcnVuIG9uIG1vdW50IC0gaW5pdGlhbE1lc3NhZ2VzIHNob3VsZG4ndCBjaGFuZ2UgZHVyaW5nIGNvbXBvbmVudCBsaWZldGltZVxuICAgIC8vIGVzbGludC1kaXNhYmxlLW5leHQtbGluZSByZWFjdC1ob29rcy9leGhhdXN0aXZlLWRlcHNcbiAgfSwgW10pO1xuICBjb25zdCB7XG4gICAgc3RhdHVzOiBhcGlLZXlTdGF0dXMsXG4gICAgcmV2ZXJpZnlcbiAgfSA9IHVzZUFwaUtleVZlcmlmaWNhdGlvbigpO1xuXG4gIC8vIEF1dG8tcnVuIC9pc3N1ZSBzdGF0ZVxuICBjb25zdCBbYXV0b1J1bklzc3VlUmVhc29uLCBzZXRBdXRvUnVuSXNzdWVSZWFzb25dID0gdXNlU3RhdGU8QXV0b1J1bklzc3VlUmVhc29uIHwgbnVsbD4obnVsbCk7XG4gIC8vIFJlZiB0byB0cmFjayBpZiBhdXRvUnVuSXNzdWUgd2FzIHRyaWdnZXJlZCB0aGlzIHN1cnZleSBjeWNsZSxcbiAgLy8gc28gd2UgY2FuIHN1cHByZXNzIHRoZSBbMV0gZm9sbG93LXVwIHByb21wdCBldmVuIGFmdGVyXG4gIC8vIGF1dG9SdW5Jc3N1ZVJlYXNvbiBpcyBjbGVhcmVkLlxuICAvLyBTdGF0ZSBmb3IgZXhpdCBmZWVkYmFjayBmbG93XG4gIGNvbnN0IFtleGl0Rmxvdywgc2V0RXhpdEZsb3ddID0gdXNlU3RhdGU8UmVhY3QuUmVhY3ROb2RlPihudWxsKTtcbiAgY29uc3QgW2lzRXhpdGluZywgc2V0SXNFeGl0aW5nXSA9IHVzZVN0YXRlKGZhbHNlKTtcblxuICAvLyBDYWxjdWxhdGUgaWYgY29zdCBkaWFsb2cgc2hvdWxkIGJlIHNob3duXG4gIGNvbnN0IHNob3dpbmdDb3N0RGlhbG9nID0gIWlzTG9hZGluZyAmJiBzaG93Q29zdERpYWxvZztcblxuICAvLyBEZXRlcm1pbmUgd2hpY2ggZGlhbG9nIHNob3VsZCBoYXZlIGZvY3VzIChpZiBhbnkpXG4gIC8vIFBlcm1pc3Npb24gYW5kIGludGVyYWN0aXZlIGRpYWxvZ3MgY2FuIHNob3cgZXZlbiB3aGVuIHRvb2xKU1ggaXMgc2V0LFxuICAvLyBhcyBsb25nIGFzIHNob3VsZENvbnRpbnVlQW5pbWF0aW9uIGlzIHRydWUuIFRoaXMgcHJldmVudHMgZGVhZGxvY2tzIHdoZW5cbiAgLy8gYWdlbnRzIHNldCBiYWNrZ3JvdW5kIGhpbnRzIHdoaWxlIHdhaXRpbmcgZm9yIHVzZXIgaW50ZXJhY3Rpb24uXG4gIGZ1bmN0aW9uIGdldEZvY3VzZWRJbnB1dERpYWxvZygpOiAnbWVzc2FnZS1zZWxlY3RvcicgfCAnc2FuZGJveC1wZXJtaXNzaW9uJyB8ICd0b29sLXBlcm1pc3Npb24nIHwgJ3Byb21wdCcgfCAnd29ya2VyLXNhbmRib3gtcGVybWlzc2lvbicgfCAnZWxpY2l0YXRpb24nIHwgJ2Nvc3QnIHwgJ2lkbGUtcmV0dXJuJyB8ICdpbml0LW9uYm9hcmRpbmcnIHwgJ2lkZS1vbmJvYXJkaW5nJyB8ICdtb2RlbC1zd2l0Y2gnIHwgJ3VuZGVyY292ZXItY2FsbG91dCcgfCAnZWZmb3J0LWNhbGxvdXQnIHwgJ3JlbW90ZS1jYWxsb3V0JyB8ICdsc3AtcmVjb21tZW5kYXRpb24nIHwgJ3BsdWdpbi1oaW50JyB8ICdkZXNrdG9wLXVwc2VsbCcgfCAndWx0cmFwbGFuLWNob2ljZScgfCAndWx0cmFwbGFuLWxhdW5jaCcgfCB1bmRlZmluZWQge1xuICAgIC8vIEV4aXQgc3RhdGVzIGFsd2F5cyB0YWtlIHByZWNlZGVuY2VcbiAgICBpZiAoaXNFeGl0aW5nIHx8IGV4aXRGbG93KSByZXR1cm4gdW5kZWZpbmVkO1xuXG4gICAgLy8gSGlnaCBwcmlvcml0eSBkaWFsb2dzIChhbHdheXMgc2hvdyByZWdhcmRsZXNzIG9mIHR5cGluZylcbiAgICBpZiAoaXNNZXNzYWdlU2VsZWN0b3JWaXNpYmxlKSByZXR1cm4gJ21lc3NhZ2Utc2VsZWN0b3InO1xuXG4gICAgLy8gU3VwcHJlc3MgaW50ZXJydXB0IGRpYWxvZ3Mgd2hpbGUgdXNlciBpcyBhY3RpdmVseSB0eXBpbmdcbiAgICBpZiAoaXNQcm9tcHRJbnB1dEFjdGl2ZSkgcmV0dXJuIHVuZGVmaW5lZDtcbiAgICBpZiAoc2FuZGJveFBlcm1pc3Npb25SZXF1ZXN0UXVldWVbMF0pIHJldHVybiAnc2FuZGJveC1wZXJtaXNzaW9uJztcblxuICAgIC8vIFBlcm1pc3Npb24vaW50ZXJhY3RpdmUgZGlhbG9ncyAoc2hvdyB1bmxlc3MgYmxvY2tlZCBieSB0b29sSlNYKVxuICAgIGNvbnN0IGFsbG93RGlhbG9nc1dpdGhBbmltYXRpb24gPSAhdG9vbEpTWCB8fCB0b29sSlNYLnNob3VsZENvbnRpbnVlQW5pbWF0aW9uO1xuICAgIGlmIChhbGxvd0RpYWxvZ3NXaXRoQW5pbWF0aW9uICYmIHRvb2xVc2VDb25maXJtUXVldWVbMF0pIHJldHVybiAndG9vbC1wZXJtaXNzaW9uJztcbiAgICBpZiAoYWxsb3dEaWFsb2dzV2l0aEFuaW1hdGlvbiAmJiBwcm9tcHRRdWV1ZVswXSkgcmV0dXJuICdwcm9tcHQnO1xuICAgIC8vIFdvcmtlciBzYW5kYm94IHBlcm1pc3Npb24gcHJvbXB0cyAobmV0d29yayBhY2Nlc3MpIGZyb20gc3dhcm0gd29ya2Vyc1xuICAgIGlmIChhbGxvd0RpYWxvZ3NXaXRoQW5pbWF0aW9uICYmIHdvcmtlclNhbmRib3hQZXJtaXNzaW9ucy5xdWV1ZVswXSkgcmV0dXJuICd3b3JrZXItc2FuZGJveC1wZXJtaXNzaW9uJztcbiAgICBpZiAoYWxsb3dEaWFsb2dzV2l0aEFuaW1hdGlvbiAmJiBlbGljaXRhdGlvbi5xdWV1ZVswXSkgcmV0dXJuICdlbGljaXRhdGlvbic7XG4gICAgaWYgKGFsbG93RGlhbG9nc1dpdGhBbmltYXRpb24gJiYgc2hvd2luZ0Nvc3REaWFsb2cpIHJldHVybiAnY29zdCc7XG4gICAgaWYgKGFsbG93RGlhbG9nc1dpdGhBbmltYXRpb24gJiYgaWRsZVJldHVyblBlbmRpbmcpIHJldHVybiAnaWRsZS1yZXR1cm4nO1xuICAgIGlmIChmZWF0dXJlKCdVTFRSQVBMQU4nKSAmJiBhbGxvd0RpYWxvZ3NXaXRoQW5pbWF0aW9uICYmICFpc0xvYWRpbmcgJiYgdWx0cmFwbGFuUGVuZGluZ0Nob2ljZSkgcmV0dXJuICd1bHRyYXBsYW4tY2hvaWNlJztcbiAgICBpZiAoZmVhdHVyZSgnVUxUUkFQTEFOJykgJiYgYWxsb3dEaWFsb2dzV2l0aEFuaW1hdGlvbiAmJiAhaXNMb2FkaW5nICYmIHVsdHJhcGxhbkxhdW5jaFBlbmRpbmcpIHJldHVybiAndWx0cmFwbGFuLWxhdW5jaCc7XG5cbiAgICAvLyBPbmJvYXJkaW5nIGRpYWxvZ3MgKHNwZWNpYWwgY29uZGl0aW9ucylcbiAgICBpZiAoYWxsb3dEaWFsb2dzV2l0aEFuaW1hdGlvbiAmJiBzaG93SWRlT25ib2FyZGluZykgcmV0dXJuICdpZGUtb25ib2FyZGluZyc7XG5cbiAgICAvLyBNb2RlbCBzd2l0Y2ggY2FsbG91dCAoYW50LW9ubHksIGVsaW1pbmF0ZWQgZnJvbSBleHRlcm5hbCBidWlsZHMpXG5cbiAgICAvLyBFZmZvcnQgY2FsbG91dCAoc2hvd24gb25jZSBmb3IgT3B1cyA0LjYgdXNlcnMgd2hlbiBlZmZvcnQgaXMgZW5hYmxlZClcbiAgICBpZiAoYWxsb3dEaWFsb2dzV2l0aEFuaW1hdGlvbiAmJiBzaG93RWZmb3J0Q2FsbG91dCkgcmV0dXJuICdlZmZvcnQtY2FsbG91dCc7XG5cbiAgICAvLyBSZW1vdGUgY2FsbG91dCAoc2hvd24gb25jZSBiZWZvcmUgZmlyc3QgYnJpZGdlIGVuYWJsZSlcbiAgICBpZiAoYWxsb3dEaWFsb2dzV2l0aEFuaW1hdGlvbiAmJiBzaG93UmVtb3RlQ2FsbG91dCkgcmV0dXJuICdyZW1vdGUtY2FsbG91dCc7XG5cbiAgICAvLyBMU1AgcGx1Z2luIHJlY29tbWVuZGF0aW9uIChsb3dlc3QgcHJpb3JpdHkgLSBub24tYmxvY2tpbmcgc3VnZ2VzdGlvbilcbiAgICBpZiAoYWxsb3dEaWFsb2dzV2l0aEFuaW1hdGlvbiAmJiBsc3BSZWNvbW1lbmRhdGlvbikgcmV0dXJuICdsc3AtcmVjb21tZW5kYXRpb24nO1xuXG4gICAgLy8gUGx1Z2luIGhpbnQgZnJvbSBDTEkvU0RLIHN0ZGVyciAoc2FtZSBwcmlvcml0eSBiYW5kIGFzIExTUCByZWMpXG4gICAgaWYgKGFsbG93RGlhbG9nc1dpdGhBbmltYXRpb24gJiYgaGludFJlY29tbWVuZGF0aW9uKSByZXR1cm4gJ3BsdWdpbi1oaW50JztcblxuICAgIC8vIERlc2t0b3AgYXBwIHVwc2VsbCAobWF4IDMgbGF1bmNoZXMsIGxvd2VzdCBwcmlvcml0eSlcbiAgICBpZiAoYWxsb3dEaWFsb2dzV2l0aEFuaW1hdGlvbiAmJiBzaG93RGVza3RvcFVwc2VsbFN0YXJ0dXApIHJldHVybiAnZGVza3RvcC11cHNlbGwnO1xuICAgIHJldHVybiB1bmRlZmluZWQ7XG4gIH1cbiAgY29uc3QgZm9jdXNlZElucHV0RGlhbG9nID0gZ2V0Rm9jdXNlZElucHV0RGlhbG9nKCk7XG5cbiAgLy8gVHJ1ZSB3aGVuIHBlcm1pc3Npb24gcHJvbXB0cyBleGlzdCBidXQgYXJlIGhpZGRlbiBiZWNhdXNlIHRoZSB1c2VyIGlzIHR5cGluZ1xuICBjb25zdCBoYXNTdXBwcmVzc2VkRGlhbG9ncyA9IGlzUHJvbXB0SW5wdXRBY3RpdmUgJiYgKHNhbmRib3hQZXJtaXNzaW9uUmVxdWVzdFF1ZXVlWzBdIHx8IHRvb2xVc2VDb25maXJtUXVldWVbMF0gfHwgcHJvbXB0UXVldWVbMF0gfHwgd29ya2VyU2FuZGJveFBlcm1pc3Npb25zLnF1ZXVlWzBdIHx8IGVsaWNpdGF0aW9uLnF1ZXVlWzBdIHx8IHNob3dpbmdDb3N0RGlhbG9nKTtcblxuICAvLyBLZWVwIHJlZiBpbiBzeW5jIHNvIHRpbWVyIGNhbGxiYWNrcyBjYW4gcmVhZCB0aGUgY3VycmVudCB2YWx1ZVxuICBmb2N1c2VkSW5wdXREaWFsb2dSZWYuY3VycmVudCA9IGZvY3VzZWRJbnB1dERpYWxvZztcblxuICAvLyBJbW1lZGlhdGVseSBjYXB0dXJlIHBhdXNlL3Jlc3VtZSB3aGVuIGZvY3VzZWRJbnB1dERpYWxvZyBjaGFuZ2VzXG4gIC8vIFRoaXMgZW5zdXJlcyBhY2N1cmF0ZSB0aW1pbmcgZXZlbiB1bmRlciBoaWdoIHN5c3RlbSBsb2FkLCByYXRoZXIgdGhhblxuICAvLyByZWx5aW5nIG9uIHRoZSAxMDBtcyBwb2xsaW5nIGludGVydmFsIHRvIGRldGVjdCBzdGF0ZSBjaGFuZ2VzXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKCFpc0xvYWRpbmcpIHJldHVybjtcbiAgICBjb25zdCBpc1BhdXNlZCA9IGZvY3VzZWRJbnB1dERpYWxvZyA9PT0gJ3Rvb2wtcGVybWlzc2lvbic7XG4gICAgY29uc3Qgbm93ID0gRGF0ZS5ub3coKTtcbiAgICBpZiAoaXNQYXVzZWQgJiYgcGF1c2VTdGFydFRpbWVSZWYuY3VycmVudCA9PT0gbnVsbCkge1xuICAgICAgLy8gSnVzdCBlbnRlcmVkIHBhdXNlIHN0YXRlIC0gcmVjb3JkIHRoZSBleGFjdCBtb21lbnRcbiAgICAgIHBhdXNlU3RhcnRUaW1lUmVmLmN1cnJlbnQgPSBub3c7XG4gICAgfSBlbHNlIGlmICghaXNQYXVzZWQgJiYgcGF1c2VTdGFydFRpbWVSZWYuY3VycmVudCAhPT0gbnVsbCkge1xuICAgICAgLy8gSnVzdCBleGl0ZWQgcGF1c2Ugc3RhdGUgLSBhY2N1bXVsYXRlIHBhdXNlZCB0aW1lIGltbWVkaWF0ZWx5XG4gICAgICB0b3RhbFBhdXNlZE1zUmVmLmN1cnJlbnQgKz0gbm93IC0gcGF1c2VTdGFydFRpbWVSZWYuY3VycmVudDtcbiAgICAgIHBhdXNlU3RhcnRUaW1lUmVmLmN1cnJlbnQgPSBudWxsO1xuICAgIH1cbiAgfSwgW2ZvY3VzZWRJbnB1dERpYWxvZywgaXNMb2FkaW5nXSk7XG5cbiAgLy8gUmUtcGluIHNjcm9sbCB0byBib3R0b20gd2hlbmV2ZXIgdGhlIHBlcm1pc3Npb24gb3ZlcmxheSBhcHBlYXJzIG9yXG4gIC8vIGRpc21pc3Nlcy4gT3ZlcmxheSBub3cgcmVuZGVycyBiZWxvdyBtZXNzYWdlcyBpbnNpZGUgdGhlIHNhbWVcbiAgLy8gU2Nyb2xsQm94IChubyByZW1vdW50KSwgc28gd2UgbmVlZCBhbiBleHBsaWNpdCBzY3JvbGxUb0JvdHRvbSBmb3I6XG4gIC8vICAtIGFwcGVhcjogdXNlciBtYXkgaGF2ZSBiZWVuIHNjcm9sbGVkIHVwIChzdGlja3kgYnJva2VuKSDigJQgdGhlXG4gIC8vICAgIGRpYWxvZyBpcyBibG9ja2luZyBhbmQgbXVzdCBiZSB2aXNpYmxlXG4gIC8vICAtIGRpc21pc3M6IHVzZXIgbWF5IGhhdmUgc2Nyb2xsZWQgdXAgdG8gcmVhZCBjb250ZXh0IGR1cmluZyB0aGVcbiAgLy8gICAgb3ZlcmxheSwgYW5kIG9uU2Nyb2xsIHdhcyBzdXBwcmVzc2VkIHNvIHRoZSBwaWxsIHN0YXRlIGlzIHN0YWxlXG4gIC8vIHVzZUxheW91dEVmZmVjdCBzbyB0aGUgcmUtcGluIGNvbW1pdHMgYmVmb3JlIHRoZSBJbmsgZnJhbWUgcmVuZGVycyDigJRcbiAgLy8gbm8gMS1mcmFtZSBmbGFzaCBvZiB0aGUgd3Jvbmcgc2Nyb2xsIHBvc2l0aW9uLlxuICBjb25zdCBwcmV2RGlhbG9nUmVmID0gdXNlUmVmKGZvY3VzZWRJbnB1dERpYWxvZyk7XG4gIHVzZUxheW91dEVmZmVjdCgoKSA9PiB7XG4gICAgY29uc3Qgd2FzID0gcHJldkRpYWxvZ1JlZi5jdXJyZW50ID09PSAndG9vbC1wZXJtaXNzaW9uJztcbiAgICBjb25zdCBub3cgPSBmb2N1c2VkSW5wdXREaWFsb2cgPT09ICd0b29sLXBlcm1pc3Npb24nO1xuICAgIGlmICh3YXMgIT09IG5vdykgcmVwaW5TY3JvbGwoKTtcbiAgICBwcmV2RGlhbG9nUmVmLmN1cnJlbnQgPSBmb2N1c2VkSW5wdXREaWFsb2c7XG4gIH0sIFtmb2N1c2VkSW5wdXREaWFsb2csIHJlcGluU2Nyb2xsXSk7XG4gIGZ1bmN0aW9uIG9uQ2FuY2VsKCkge1xuICAgIGlmIChmb2N1c2VkSW5wdXREaWFsb2cgPT09ICdlbGljaXRhdGlvbicpIHtcbiAgICAgIC8vIEVsaWNpdGF0aW9uIGRpYWxvZyBoYW5kbGVzIGl0cyBvd24gRXNjYXBlLCBhbmQgY2xvc2luZyBpdCBzaG91bGRuJ3QgYWZmZWN0IGFueSBsb2FkaW5nIHN0YXRlLlxuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBsb2dGb3JEZWJ1Z2dpbmcoYFtvbkNhbmNlbF0gZm9jdXNlZElucHV0RGlhbG9nPSR7Zm9jdXNlZElucHV0RGlhbG9nfSBzdHJlYW1Nb2RlPSR7c3RyZWFtTW9kZX1gKTtcblxuICAgIC8vIFBhdXNlIHByb2FjdGl2ZSBtb2RlIHNvIHRoZSB1c2VyIGdldHMgY29udHJvbCBiYWNrLlxuICAgIC8vIEl0IHdpbGwgcmVzdW1lIHdoZW4gdGhleSBzdWJtaXQgdGhlaXIgbmV4dCBpbnB1dCAoc2VlIG9uU3VibWl0KS5cbiAgICBpZiAoZmVhdHVyZSgnUFJPQUNUSVZFJykgfHwgZmVhdHVyZSgnS0FJUk9TJykpIHtcbiAgICAgIHByb2FjdGl2ZU1vZHVsZT8ucGF1c2VQcm9hY3RpdmUoKTtcbiAgICB9XG4gICAgcXVlcnlHdWFyZC5mb3JjZUVuZCgpO1xuICAgIHNraXBJZGxlQ2hlY2tSZWYuY3VycmVudCA9IGZhbHNlO1xuXG4gICAgLy8gUHJlc2VydmUgcGFydGlhbGx5LXN0cmVhbWVkIHRleHQgc28gdGhlIHVzZXIgY2FuIHJlYWQgd2hhdCB3YXNcbiAgICAvLyBnZW5lcmF0ZWQgYmVmb3JlIHByZXNzaW5nIEVzYy4gUHVzaGVkIGJlZm9yZSByZXNldExvYWRpbmdTdGF0ZSBjbGVhcnNcbiAgICAvLyBzdHJlYW1pbmdUZXh0LCBhbmQgYmVmb3JlIHF1ZXJ5LnRzIHlpZWxkcyB0aGUgYXN5bmMgaW50ZXJydXB0IG1hcmtlcixcbiAgICAvLyBnaXZpbmcgZmluYWwgb3JkZXIgW3VzZXIsIHBhcnRpYWwtYXNzaXN0YW50LCBbUmVxdWVzdCBpbnRlcnJ1cHRlZCBieSB1c2VyXV0uXG4gICAgaWYgKHN0cmVhbWluZ1RleHQ/LnRyaW0oKSkge1xuICAgICAgc2V0TWVzc2FnZXMocHJldiA9PiBbLi4ucHJldiwgY3JlYXRlQXNzaXN0YW50TWVzc2FnZSh7XG4gICAgICAgIGNvbnRlbnQ6IHN0cmVhbWluZ1RleHRcbiAgICAgIH0pXSk7XG4gICAgfVxuICAgIHJlc2V0TG9hZGluZ1N0YXRlKCk7XG5cbiAgICAvLyBDbGVhciBhbnkgYWN0aXZlIHRva2VuIGJ1ZGdldCBzbyB0aGUgYmFja3N0b3AgZG9lc24ndCBmaXJlIG9uXG4gICAgLy8gYSBzdGFsZSBidWRnZXQgaWYgdGhlIHF1ZXJ5IGdlbmVyYXRvciBoYXNuJ3QgZXhpdGVkIHlldC5cbiAgICBpZiAoZmVhdHVyZSgnVE9LRU5fQlVER0VUJykpIHtcbiAgICAgIHNuYXBzaG90T3V0cHV0VG9rZW5zRm9yVHVybihudWxsKTtcbiAgICB9XG4gICAgaWYgKGZvY3VzZWRJbnB1dERpYWxvZyA9PT0gJ3Rvb2wtcGVybWlzc2lvbicpIHtcbiAgICAgIC8vIFRvb2wgdXNlIGNvbmZpcm0gaGFuZGxlcyB0aGUgYWJvcnQgc2lnbmFsIGl0c2VsZlxuICAgICAgdG9vbFVzZUNvbmZpcm1RdWV1ZVswXT8ub25BYm9ydCgpO1xuICAgICAgc2V0VG9vbFVzZUNvbmZpcm1RdWV1ZShbXSk7XG4gICAgfSBlbHNlIGlmIChmb2N1c2VkSW5wdXREaWFsb2cgPT09ICdwcm9tcHQnKSB7XG4gICAgICAvLyBSZWplY3QgYWxsIHBlbmRpbmcgcHJvbXB0cyBhbmQgY2xlYXIgdGhlIHF1ZXVlXG4gICAgICBmb3IgKGNvbnN0IGl0ZW0gb2YgcHJvbXB0UXVldWUpIHtcbiAgICAgICAgaXRlbS5yZWplY3QobmV3IEVycm9yKCdQcm9tcHQgY2FuY2VsbGVkIGJ5IHVzZXInKSk7XG4gICAgICB9XG4gICAgICBzZXRQcm9tcHRRdWV1ZShbXSk7XG4gICAgICBhYm9ydENvbnRyb2xsZXI/LmFib3J0KCd1c2VyLWNhbmNlbCcpO1xuICAgIH0gZWxzZSBpZiAoYWN0aXZlUmVtb3RlLmlzUmVtb3RlTW9kZSkge1xuICAgICAgLy8gUmVtb3RlIG1vZGU6IHNlbmQgaW50ZXJydXB0IHNpZ25hbCB0byBDQ1JcbiAgICAgIGFjdGl2ZVJlbW90ZS5jYW5jZWxSZXF1ZXN0KCk7XG4gICAgfSBlbHNlIHtcbiAgICAgIGFib3J0Q29udHJvbGxlcj8uYWJvcnQoJ3VzZXItY2FuY2VsJyk7XG4gICAgfVxuXG4gICAgLy8gQ2xlYXIgdGhlIGNvbnRyb2xsZXIgc28gc3Vic2VxdWVudCBFc2NhcGUgcHJlc3NlcyBkb24ndCBzZWUgYSBzdGFsZVxuICAgIC8vIGFib3J0ZWQgc2lnbmFsLiBXaXRob3V0IHRoaXMsIGNhbkNhbmNlbFJ1bm5pbmdUYXNrIGlzIGZhbHNlIChzaWduYWxcbiAgICAvLyBkZWZpbmVkIGJ1dCAuYWJvcnRlZCA9PT0gdHJ1ZSksIHNvIGlzQWN0aXZlIGJlY29tZXMgZmFsc2UgaWYgbm8gb3RoZXJcbiAgICAvLyBhY3RpdmF0aW5nIGNvbmRpdGlvbnMgaG9sZCDigJQgbGVhdmluZyB0aGUgRXNjYXBlIGtleWJpbmRpbmcgaW5hY3RpdmUuXG4gICAgc2V0QWJvcnRDb250cm9sbGVyKG51bGwpO1xuXG4gICAgLy8gZm9yY2VFbmQoKSBza2lwcyB0aGUgZmluYWxseSBwYXRoIOKAlCBmaXJlIGRpcmVjdGx5IChhYm9ydGVkPXRydWUpLlxuICAgIHZvaWQgbXJPblR1cm5Db21wbGV0ZShtZXNzYWdlc1JlZi5jdXJyZW50LCB0cnVlKTtcbiAgfVxuXG4gIC8vIEZ1bmN0aW9uIHRvIGhhbmRsZSBxdWV1ZWQgY29tbWFuZCB3aGVuIGNhbmNlbGluZyBhIHBlcm1pc3Npb24gcmVxdWVzdFxuICBjb25zdCBoYW5kbGVRdWV1ZWRDb21tYW5kT25DYW5jZWwgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgY29uc3QgcmVzdWx0ID0gcG9wQWxsRWRpdGFibGUoaW5wdXRWYWx1ZSwgMCk7XG4gICAgaWYgKCFyZXN1bHQpIHJldHVybjtcbiAgICBzZXRJbnB1dFZhbHVlKHJlc3VsdC50ZXh0KTtcbiAgICBzZXRJbnB1dE1vZGUoJ3Byb21wdCcpO1xuXG4gICAgLy8gUmVzdG9yZSBpbWFnZXMgZnJvbSBxdWV1ZWQgY29tbWFuZHMgdG8gcGFzdGVkQ29udGVudHNcbiAgICBpZiAocmVzdWx0LmltYWdlcy5sZW5ndGggPiAwKSB7XG4gICAgICBzZXRQYXN0ZWRDb250ZW50cyhwcmV2ID0+IHtcbiAgICAgICAgY29uc3QgbmV3Q29udGVudHMgPSB7XG4gICAgICAgICAgLi4ucHJldlxuICAgICAgICB9O1xuICAgICAgICBmb3IgKGNvbnN0IGltYWdlIG9mIHJlc3VsdC5pbWFnZXMpIHtcbiAgICAgICAgICBuZXdDb250ZW50c1tpbWFnZS5pZF0gPSBpbWFnZTtcbiAgICAgICAgfVxuICAgICAgICByZXR1cm4gbmV3Q29udGVudHM7XG4gICAgICB9KTtcbiAgICB9XG4gIH0sIFtzZXRJbnB1dFZhbHVlLCBzZXRJbnB1dE1vZGUsIGlucHV0VmFsdWUsIHNldFBhc3RlZENvbnRlbnRzXSk7XG5cbiAgLy8gQ2FuY2VsUmVxdWVzdEhhbmRsZXIgcHJvcHMgLSByZW5kZXJlZCBpbnNpZGUgS2V5YmluZGluZ1NldHVwXG4gIGNvbnN0IGNhbmNlbFJlcXVlc3RQcm9wcyA9IHtcbiAgICBzZXRUb29sVXNlQ29uZmlybVF1ZXVlLFxuICAgIG9uQ2FuY2VsLFxuICAgIG9uQWdlbnRzS2lsbGVkOiAoKSA9PiBzZXRNZXNzYWdlcyhwcmV2ID0+IFsuLi5wcmV2LCBjcmVhdGVBZ2VudHNLaWxsZWRNZXNzYWdlKCldKSxcbiAgICBpc01lc3NhZ2VTZWxlY3RvclZpc2libGU6IGlzTWVzc2FnZVNlbGVjdG9yVmlzaWJsZSB8fCAhIXNob3dCYXNoZXNEaWFsb2csXG4gICAgc2NyZWVuLFxuICAgIGFib3J0U2lnbmFsOiBhYm9ydENvbnRyb2xsZXI/LnNpZ25hbCxcbiAgICBwb3BDb21tYW5kRnJvbVF1ZXVlOiBoYW5kbGVRdWV1ZWRDb21tYW5kT25DYW5jZWwsXG4gICAgdmltTW9kZSxcbiAgICBpc0xvY2FsSlNYQ29tbWFuZDogdG9vbEpTWD8uaXNMb2NhbEpTWENvbW1hbmQsXG4gICAgaXNTZWFyY2hpbmdIaXN0b3J5LFxuICAgIGlzSGVscE9wZW4sXG4gICAgaW5wdXRNb2RlLFxuICAgIGlucHV0VmFsdWUsXG4gICAgc3RyZWFtTW9kZVxuICB9O1xuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGNvbnN0IHRvdGFsQ29zdCA9IGdldFRvdGFsQ29zdCgpO1xuICAgIGlmICh0b3RhbENvc3QgPj0gNSAvKiAkNSAqLyAmJiAhc2hvd0Nvc3REaWFsb2cgJiYgIWhhdmVTaG93bkNvc3REaWFsb2cpIHtcbiAgICAgIGxvZ0V2ZW50KCd0ZW5ndV9jb3N0X3RocmVzaG9sZF9yZWFjaGVkJywge30pO1xuICAgICAgLy8gTWFyayBhcyBzaG93biBldmVuIGlmIHRoZSBkaWFsb2cgd29uJ3QgcmVuZGVyIChubyBjb25zb2xlIGJpbGxpbmdcbiAgICAgIC8vIGFjY2VzcykuIE90aGVyd2lzZSB0aGlzIGVmZmVjdCByZS1maXJlcyBvbiBldmVyeSBtZXNzYWdlIGNoYW5nZSBmb3JcbiAgICAgIC8vIHRoZSByZXN0IG9mIHRoZSBzZXNzaW9uIOKAlCAyMDBrKyBzcHVyaW91cyBldmVudHMgb2JzZXJ2ZWQuXG4gICAgICBzZXRIYXZlU2hvd25Db3N0RGlhbG9nKHRydWUpO1xuICAgICAgaWYgKGhhc0NvbnNvbGVCaWxsaW5nQWNjZXNzKCkpIHtcbiAgICAgICAgc2V0U2hvd0Nvc3REaWFsb2codHJ1ZSk7XG4gICAgICB9XG4gICAgfVxuICB9LCBbbWVzc2FnZXMsIHNob3dDb3N0RGlhbG9nLCBoYXZlU2hvd25Db3N0RGlhbG9nXSk7XG4gIGNvbnN0IHNhbmRib3hBc2tDYWxsYmFjazogU2FuZGJveEFza0NhbGxiYWNrID0gdXNlQ2FsbGJhY2soYXN5bmMgKGhvc3RQYXR0ZXJuOiBOZXR3b3JrSG9zdFBhdHRlcm4pID0+IHtcbiAgICAvLyBJZiBydW5uaW5nIGFzIGEgc3dhcm0gd29ya2VyLCBmb3J3YXJkIHRoZSByZXF1ZXN0IHRvIHRoZSBsZWFkZXIgdmlhIG1haWxib3hcbiAgICBpZiAoaXNBZ2VudFN3YXJtc0VuYWJsZWQoKSAmJiBpc1N3YXJtV29ya2VyKCkpIHtcbiAgICAgIGNvbnN0IHJlcXVlc3RJZCA9IGdlbmVyYXRlU2FuZGJveFJlcXVlc3RJZCgpO1xuXG4gICAgICAvLyBTZW5kIHRoZSByZXF1ZXN0IHRvIHRoZSBsZWFkZXIgdmlhIG1haWxib3hcbiAgICAgIGNvbnN0IHNlbnQgPSBhd2FpdCBzZW5kU2FuZGJveFBlcm1pc3Npb25SZXF1ZXN0VmlhTWFpbGJveChob3N0UGF0dGVybi5ob3N0LCByZXF1ZXN0SWQpO1xuICAgICAgcmV0dXJuIG5ldyBQcm9taXNlKHJlc29sdmVTaG91bGRBbGxvd0hvc3QgPT4ge1xuICAgICAgICBpZiAoIXNlbnQpIHtcbiAgICAgICAgICAvLyBJZiB3ZSBjb3VsZG4ndCBzZW5kIHZpYSBtYWlsYm94LCBmYWxsIGJhY2sgdG8gbG9jYWwgaGFuZGxpbmdcbiAgICAgICAgICBzZXRTYW5kYm94UGVybWlzc2lvblJlcXVlc3RRdWV1ZShwcmV2ID0+IFsuLi5wcmV2LCB7XG4gICAgICAgICAgICBob3N0UGF0dGVybixcbiAgICAgICAgICAgIHJlc29sdmVQcm9taXNlOiByZXNvbHZlU2hvdWxkQWxsb3dIb3N0XG4gICAgICAgICAgfV0pO1xuICAgICAgICAgIHJldHVybjtcbiAgICAgICAgfVxuXG4gICAgICAgIC8vIFJlZ2lzdGVyIHRoZSBjYWxsYmFjayBmb3Igd2hlbiB0aGUgbGVhZGVyIHJlc3BvbmRzXG4gICAgICAgIHJlZ2lzdGVyU2FuZGJveFBlcm1pc3Npb25DYWxsYmFjayh7XG4gICAgICAgICAgcmVxdWVzdElkLFxuICAgICAgICAgIGhvc3Q6IGhvc3RQYXR0ZXJuLmhvc3QsXG4gICAgICAgICAgcmVzb2x2ZTogcmVzb2x2ZVNob3VsZEFsbG93SG9zdFxuICAgICAgICB9KTtcblxuICAgICAgICAvLyBVcGRhdGUgQXBwU3RhdGUgdG8gc2hvdyBwZW5kaW5nIGluZGljYXRvclxuICAgICAgICBzZXRBcHBTdGF0ZShwcmV2ID0+ICh7XG4gICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICBwZW5kaW5nU2FuZGJveFJlcXVlc3Q6IHtcbiAgICAgICAgICAgIHJlcXVlc3RJZCxcbiAgICAgICAgICAgIGhvc3Q6IGhvc3RQYXR0ZXJuLmhvc3RcbiAgICAgICAgICB9XG4gICAgICAgIH0pKTtcbiAgICAgIH0pO1xuICAgIH1cblxuICAgIC8vIE5vcm1hbCBmbG93IGZvciBub24td29ya2Vyczogc2hvdyBsb2NhbCBVSSBhbmQgb3B0aW9uYWxseSByYWNlXG4gICAgLy8gYWdhaW5zdCB0aGUgUkVQTCBicmlkZ2UgKFJlbW90ZSBDb250cm9sKSBpZiBjb25uZWN0ZWQuXG4gICAgcmV0dXJuIG5ldyBQcm9taXNlKHJlc29sdmVTaG91bGRBbGxvd0hvc3QgPT4ge1xuICAgICAgbGV0IHJlc29sdmVkID0gZmFsc2U7XG4gICAgICBmdW5jdGlvbiByZXNvbHZlT25jZShhbGxvdzogYm9vbGVhbik6IHZvaWQge1xuICAgICAgICBpZiAocmVzb2x2ZWQpIHJldHVybjtcbiAgICAgICAgcmVzb2x2ZWQgPSB0cnVlO1xuICAgICAgICByZXNvbHZlU2hvdWxkQWxsb3dIb3N0KGFsbG93KTtcbiAgICAgIH1cblxuICAgICAgLy8gUXVldWUgdGhlIGxvY2FsIHNhbmRib3ggcGVybWlzc2lvbiBkaWFsb2dcbiAgICAgIHNldFNhbmRib3hQZXJtaXNzaW9uUmVxdWVzdFF1ZXVlKHByZXYgPT4gWy4uLnByZXYsIHtcbiAgICAgICAgaG9zdFBhdHRlcm4sXG4gICAgICAgIHJlc29sdmVQcm9taXNlOiByZXNvbHZlT25jZVxuICAgICAgfV0pO1xuXG4gICAgICAvLyBXaGVuIHRoZSBSRVBMIGJyaWRnZSBpcyBjb25uZWN0ZWQsIGFsc28gZm9yd2FyZCB0aGUgc2FuZGJveFxuICAgICAgLy8gcGVybWlzc2lvbiByZXF1ZXN0IGFzIGEgY2FuX3VzZV90b29sIGNvbnRyb2xfcmVxdWVzdCBzbyB0aGVcbiAgICAgIC8vIHJlbW90ZSB1c2VyIChlLmcuIG9uIGNsYXVkZS5haSkgY2FuIGFwcHJvdmUgaXQgdG9vLlxuICAgICAgaWYgKGZlYXR1cmUoJ0JSSURHRV9NT0RFJykpIHtcbiAgICAgICAgY29uc3QgYnJpZGdlQ2FsbGJhY2tzID0gc3RvcmUuZ2V0U3RhdGUoKS5yZXBsQnJpZGdlUGVybWlzc2lvbkNhbGxiYWNrcztcbiAgICAgICAgaWYgKGJyaWRnZUNhbGxiYWNrcykge1xuICAgICAgICAgIGNvbnN0IGJyaWRnZVJlcXVlc3RJZCA9IHJhbmRvbVVVSUQoKTtcbiAgICAgICAgICBicmlkZ2VDYWxsYmFja3Muc2VuZFJlcXVlc3QoYnJpZGdlUmVxdWVzdElkLCBTQU5EQk9YX05FVFdPUktfQUNDRVNTX1RPT0xfTkFNRSwge1xuICAgICAgICAgICAgaG9zdDogaG9zdFBhdHRlcm4uaG9zdFxuICAgICAgICAgIH0sIHJhbmRvbVVVSUQoKSwgYEFsbG93IG5ldHdvcmsgY29ubmVjdGlvbiB0byAke2hvc3RQYXR0ZXJuLmhvc3R9P2ApO1xuICAgICAgICAgIGNvbnN0IHVuc3Vic2NyaWJlID0gYnJpZGdlQ2FsbGJhY2tzLm9uUmVzcG9uc2UoYnJpZGdlUmVxdWVzdElkLCByZXNwb25zZSA9PiB7XG4gICAgICAgICAgICB1bnN1YnNjcmliZSgpO1xuICAgICAgICAgICAgY29uc3QgYWxsb3cgPSByZXNwb25zZS5iZWhhdmlvciA9PT0gJ2FsbG93JztcbiAgICAgICAgICAgIC8vIFJlc29sdmUgQUxMIHBlbmRpbmcgcmVxdWVzdHMgZm9yIHRoZSBzYW1lIGhvc3QsIG5vdCBqdXN0XG4gICAgICAgICAgICAvLyB0aGlzIG9uZSDigJQgbWlycm9ycyB0aGUgbG9jYWwgZGlhbG9nIGhhbmRsZXIgcGF0dGVybi5cbiAgICAgICAgICAgIHNldFNhbmRib3hQZXJtaXNzaW9uUmVxdWVzdFF1ZXVlKHF1ZXVlID0+IHtcbiAgICAgICAgICAgICAgcXVldWUuZmlsdGVyKGl0ZW0gPT4gaXRlbS5ob3N0UGF0dGVybi5ob3N0ID09PSBob3N0UGF0dGVybi5ob3N0KS5mb3JFYWNoKGl0ZW0gPT4gaXRlbS5yZXNvbHZlUHJvbWlzZShhbGxvdykpO1xuICAgICAgICAgICAgICByZXR1cm4gcXVldWUuZmlsdGVyKGl0ZW0gPT4gaXRlbS5ob3N0UGF0dGVybi5ob3N0ICE9PSBob3N0UGF0dGVybi5ob3N0KTtcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgICAgLy8gQ2xlYW4gdXAgYWxsIHNpYmxpbmcgYnJpZGdlIHN1YnNjcmlwdGlvbnMgZm9yIHRoaXMgaG9zdFxuICAgICAgICAgICAgLy8gKG90aGVyIGNvbmN1cnJlbnQgc2FtZS1ob3N0IHJlcXVlc3RzKSBiZWZvcmUgZGVsZXRpbmcuXG4gICAgICAgICAgICBjb25zdCBzaWJsaW5nQ2xlYW51cHMgPSBzYW5kYm94QnJpZGdlQ2xlYW51cFJlZi5jdXJyZW50LmdldChob3N0UGF0dGVybi5ob3N0KTtcbiAgICAgICAgICAgIGlmIChzaWJsaW5nQ2xlYW51cHMpIHtcbiAgICAgICAgICAgICAgZm9yIChjb25zdCBmbiBvZiBzaWJsaW5nQ2xlYW51cHMpIHtcbiAgICAgICAgICAgICAgICBmbigpO1xuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgIHNhbmRib3hCcmlkZ2VDbGVhbnVwUmVmLmN1cnJlbnQuZGVsZXRlKGhvc3RQYXR0ZXJuLmhvc3QpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH0pO1xuXG4gICAgICAgICAgLy8gUmVnaXN0ZXIgY2xlYW51cCBzbyB0aGUgbG9jYWwgZGlhbG9nIGhhbmRsZXIgY2FuIGNhbmNlbFxuICAgICAgICAgIC8vIHRoZSByZW1vdGUgcHJvbXB0IGFuZCB1bnN1YnNjcmliZSB3aGVuIHRoZSBsb2NhbCB1c2VyXG4gICAgICAgICAgLy8gcmVzcG9uZHMgZmlyc3QuXG4gICAgICAgICAgY29uc3QgY2xlYW51cCA9ICgpID0+IHtcbiAgICAgICAgICAgIHVuc3Vic2NyaWJlKCk7XG4gICAgICAgICAgICBicmlkZ2VDYWxsYmFja3MuY2FuY2VsUmVxdWVzdChicmlkZ2VSZXF1ZXN0SWQpO1xuICAgICAgICAgIH07XG4gICAgICAgICAgY29uc3QgZXhpc3RpbmcgPSBzYW5kYm94QnJpZGdlQ2xlYW51cFJlZi5jdXJyZW50LmdldChob3N0UGF0dGVybi5ob3N0KSA/PyBbXTtcbiAgICAgICAgICBleGlzdGluZy5wdXNoKGNsZWFudXApO1xuICAgICAgICAgIHNhbmRib3hCcmlkZ2VDbGVhbnVwUmVmLmN1cnJlbnQuc2V0KGhvc3RQYXR0ZXJuLmhvc3QsIGV4aXN0aW5nKTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH0pO1xuICB9LCBbc2V0QXBwU3RhdGUsIHN0b3JlXSk7XG5cbiAgLy8gIzM0MDQ0OiBpZiB1c2VyIGV4cGxpY2l0bHkgc2V0IHNhbmRib3guZW5hYmxlZD10cnVlIGJ1dCBkZXBzIGFyZSBtaXNzaW5nLFxuICAvLyBpc1NhbmRib3hpbmdFbmFibGVkKCkgcmV0dXJucyBmYWxzZSBzaWxlbnRseS4gU3VyZmFjZSB0aGUgcmVhc29uIG9uY2UgYXRcbiAgLy8gbW91bnQgc28gdXNlcnMga25vdyB0aGVpciBzZWN1cml0eSBjb25maWcgaXNuJ3QgYmVpbmcgZW5mb3JjZWQuIEZ1bGxcbiAgLy8gcmVhc29uIGdvZXMgdG8gZGVidWcgbG9nOyBub3RpZmljYXRpb24gcG9pbnRzIHRvIC9zYW5kYm94IGZvciBkZXRhaWxzLlxuICAvLyBhZGROb3RpZmljYXRpb24gaXMgc3RhYmxlICh1c2VDYWxsYmFjaykgc28gdGhlIGVmZmVjdCBmaXJlcyBvbmNlLlxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGNvbnN0IHJlYXNvbiA9IFNhbmRib3hNYW5hZ2VyLmdldFNhbmRib3hVbmF2YWlsYWJsZVJlYXNvbigpO1xuICAgIGlmICghcmVhc29uKSByZXR1cm47XG4gICAgaWYgKFNhbmRib3hNYW5hZ2VyLmlzU2FuZGJveFJlcXVpcmVkKCkpIHtcbiAgICAgIHByb2Nlc3Muc3RkZXJyLndyaXRlKGBcXG5FcnJvcjogc2FuZGJveCByZXF1aXJlZCBidXQgdW5hdmFpbGFibGU6ICR7cmVhc29ufVxcbmAgKyBgICBzYW5kYm94LmZhaWxJZlVuYXZhaWxhYmxlIGlzIHNldCDigJQgcmVmdXNpbmcgdG8gc3RhcnQgd2l0aG91dCBhIHdvcmtpbmcgc2FuZGJveC5cXG5cXG5gKTtcbiAgICAgIGdyYWNlZnVsU2h1dGRvd25TeW5jKDEsICdvdGhlcicpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBsb2dGb3JEZWJ1Z2dpbmcoYHNhbmRib3ggZGlzYWJsZWQ6ICR7cmVhc29ufWAsIHtcbiAgICAgIGxldmVsOiAnd2FybidcbiAgICB9KTtcbiAgICBhZGROb3RpZmljYXRpb24oe1xuICAgICAga2V5OiAnc2FuZGJveC11bmF2YWlsYWJsZScsXG4gICAgICBqc3g6IDw+XG4gICAgICAgICAgPFRleHQgY29sb3I9XCJ3YXJuaW5nXCI+c2FuZGJveCBkaXNhYmxlZDwvVGV4dD5cbiAgICAgICAgICA8VGV4dCBkaW1Db2xvcj4gwrcgL3NhbmRib3g8L1RleHQ+XG4gICAgICAgIDwvPixcbiAgICAgIHByaW9yaXR5OiAnbWVkaXVtJ1xuICAgIH0pO1xuICB9LCBbYWRkTm90aWZpY2F0aW9uXSk7XG4gIGlmIChTYW5kYm94TWFuYWdlci5pc1NhbmRib3hpbmdFbmFibGVkKCkpIHtcbiAgICAvLyBJZiBzYW5kYm94aW5nIGlzIGVuYWJsZWQgKHNldHRpbmcuc2FuZGJveCBpcyBkZWZpbmVkLCBpbml0aWFsaXNlIHRoZSBtYW5hZ2VyKVxuICAgIFNhbmRib3hNYW5hZ2VyLmluaXRpYWxpemUoc2FuZGJveEFza0NhbGxiYWNrKS5jYXRjaChlcnIgPT4ge1xuICAgICAgLy8gSW5pdGlhbGl6YXRpb24vdmFsaWRhdGlvbiBmYWlsZWQgLSBkaXNwbGF5IGVycm9yIGFuZCBleGl0XG4gICAgICBwcm9jZXNzLnN0ZGVyci53cml0ZShgXFxu4p2MIFNhbmRib3ggRXJyb3I6ICR7ZXJyb3JNZXNzYWdlKGVycil9XFxuYCk7XG4gICAgICBncmFjZWZ1bFNodXRkb3duU3luYygxLCAnb3RoZXInKTtcbiAgICB9KTtcbiAgfVxuICBjb25zdCBzZXRUb29sUGVybWlzc2lvbkNvbnRleHQgPSB1c2VDYWxsYmFjaygoY29udGV4dDogVG9vbFBlcm1pc3Npb25Db250ZXh0LCBvcHRpb25zPzoge1xuICAgIHByZXNlcnZlTW9kZT86IGJvb2xlYW47XG4gIH0pID0+IHtcbiAgICBzZXRBcHBTdGF0ZShwcmV2ID0+ICh7XG4gICAgICAuLi5wcmV2LFxuICAgICAgdG9vbFBlcm1pc3Npb25Db250ZXh0OiB7XG4gICAgICAgIC4uLmNvbnRleHQsXG4gICAgICAgIC8vIFByZXNlcnZlIHRoZSBjb29yZGluYXRvcidzIG1vZGUgb25seSB3aGVuIGV4cGxpY2l0bHkgcmVxdWVzdGVkLlxuICAgICAgICAvLyBXb3JrZXJzJyBnZXRBcHBTdGF0ZSgpIHJldHVybnMgYSB0cmFuc2Zvcm1lZCBjb250ZXh0IHdpdGggbW9kZVxuICAgICAgICAvLyAnYWNjZXB0RWRpdHMnIHRoYXQgbXVzdCBub3QgbGVhayBpbnRvIHRoZSBjb29yZGluYXRvcidzIGFjdHVhbFxuICAgICAgICAvLyBzdGF0ZSB2aWEgcGVybWlzc2lvbi1ydWxlIHVwZGF0ZXMg4oCUIHRob3NlIGNhbGwgc2l0ZXMgcGFzc1xuICAgICAgICAvLyB7IHByZXNlcnZlTW9kZTogdHJ1ZSB9LiBVc2VyLWluaXRpYXRlZCBtb2RlIGNoYW5nZXMgKGUuZy4sXG4gICAgICAgIC8vIHNlbGVjdGluZyBcImFsbG93IGFsbCBlZGl0c1wiKSBtdXN0IE5PVCBiZSBvdmVycmlkZGVuLlxuICAgICAgICBtb2RlOiBvcHRpb25zPy5wcmVzZXJ2ZU1vZGUgPyBwcmV2LnRvb2xQZXJtaXNzaW9uQ29udGV4dC5tb2RlIDogY29udGV4dC5tb2RlXG4gICAgICB9XG4gICAgfSkpO1xuXG4gICAgLy8gV2hlbiBwZXJtaXNzaW9uIGNvbnRleHQgY2hhbmdlcywgcmVjaGVjayBhbGwgcXVldWVkIGl0ZW1zXG4gICAgLy8gVGhpcyBoYW5kbGVzIHRoZSBjYXNlIHdoZXJlIGFwcHJvdmluZyBpdGVtMSB3aXRoIFwiZG9uJ3QgYXNrIGFnYWluXCJcbiAgICAvLyBzaG91bGQgYXV0by1hcHByb3ZlIG90aGVyIHF1ZXVlZCBpdGVtcyB0aGF0IG5vdyBtYXRjaCB0aGUgdXBkYXRlZCBydWxlc1xuICAgIHNldEltbWVkaWF0ZShzZXRUb29sVXNlQ29uZmlybVF1ZXVlID0+IHtcbiAgICAgIC8vIFVzZSBzZXRUb29sVXNlQ29uZmlybVF1ZXVlIGNhbGxiYWNrIHRvIGdldCBjdXJyZW50IHF1ZXVlIHN0YXRlXG4gICAgICAvLyBpbnN0ZWFkIG9mIGNhcHR1cmluZyBpdCBpbiB0aGUgY2xvc3VyZSwgdG8gYXZvaWQgc3RhbGUgY2xvc3VyZSBpc3N1ZXNcbiAgICAgIHNldFRvb2xVc2VDb25maXJtUXVldWUoY3VycmVudFF1ZXVlID0+IHtcbiAgICAgICAgY3VycmVudFF1ZXVlLmZvckVhY2goaXRlbSA9PiB7XG4gICAgICAgICAgdm9pZCBpdGVtLnJlY2hlY2tQZXJtaXNzaW9uKCk7XG4gICAgICAgIH0pO1xuICAgICAgICByZXR1cm4gY3VycmVudFF1ZXVlO1xuICAgICAgfSk7XG4gICAgfSwgc2V0VG9vbFVzZUNvbmZpcm1RdWV1ZSk7XG4gIH0sIFtzZXRBcHBTdGF0ZSwgc2V0VG9vbFVzZUNvbmZpcm1RdWV1ZV0pO1xuXG4gIC8vIFJlZ2lzdGVyIHRoZSBsZWFkZXIncyBzZXRUb29sUGVybWlzc2lvbkNvbnRleHQgZm9yIGluLXByb2Nlc3MgdGVhbW1hdGVzXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgcmVnaXN0ZXJMZWFkZXJTZXRUb29sUGVybWlzc2lvbkNvbnRleHQoc2V0VG9vbFBlcm1pc3Npb25Db250ZXh0KTtcbiAgICByZXR1cm4gKCkgPT4gdW5yZWdpc3RlckxlYWRlclNldFRvb2xQZXJtaXNzaW9uQ29udGV4dCgpO1xuICB9LCBbc2V0VG9vbFBlcm1pc3Npb25Db250ZXh0XSk7XG4gIGNvbnN0IGNhblVzZVRvb2wgPSB1c2VDYW5Vc2VUb29sKHNldFRvb2xVc2VDb25maXJtUXVldWUsIHNldFRvb2xQZXJtaXNzaW9uQ29udGV4dCk7XG4gIGNvbnN0IHJlcXVlc3RQcm9tcHQgPSB1c2VDYWxsYmFjaygodGl0bGU6IHN0cmluZywgdG9vbElucHV0U3VtbWFyeT86IHN0cmluZyB8IG51bGwpID0+IChyZXF1ZXN0OiBQcm9tcHRSZXF1ZXN0KTogUHJvbWlzZTxQcm9tcHRSZXNwb25zZT4gPT4gbmV3IFByb21pc2U8UHJvbXB0UmVzcG9uc2U+KChyZXNvbHZlLCByZWplY3QpID0+IHtcbiAgICBzZXRQcm9tcHRRdWV1ZShwcmV2ID0+IFsuLi5wcmV2LCB7XG4gICAgICByZXF1ZXN0LFxuICAgICAgdGl0bGUsXG4gICAgICB0b29sSW5wdXRTdW1tYXJ5LFxuICAgICAgcmVzb2x2ZSxcbiAgICAgIHJlamVjdFxuICAgIH1dKTtcbiAgfSksIFtdKTtcbiAgY29uc3QgZ2V0VG9vbFVzZUNvbnRleHQgPSB1c2VDYWxsYmFjaygobWVzc2FnZXM6IE1lc3NhZ2VUeXBlW10sIG5ld01lc3NhZ2VzOiBNZXNzYWdlVHlwZVtdLCBhYm9ydENvbnRyb2xsZXI6IEFib3J0Q29udHJvbGxlciwgbWFpbkxvb3BNb2RlbDogc3RyaW5nKTogUHJvY2Vzc1VzZXJJbnB1dENvbnRleHQgPT4ge1xuICAgIC8vIFJlYWQgbXV0YWJsZSB2YWx1ZXMgZnJlc2ggZnJvbSB0aGUgc3RvcmUgcmF0aGVyIHRoYW4gY2xvc3VyZS1jYXB0dXJpbmdcbiAgICAvLyB1c2VBcHBTdGF0ZSgpIHNuYXBzaG90cy4gU2FtZSB2YWx1ZXMgdG9kYXkgKGNsb3N1cmUgaXMgcmVmcmVzaGVkIGJ5IHRoZVxuICAgIC8vIHJlbmRlciBiZXR3ZWVuIHR1cm5zKTsgZGVjb3VwbGVzIGZyZXNobmVzcyBmcm9tIFJlYWN0J3MgcmVuZGVyIGN5Y2xlIGZvclxuICAgIC8vIGEgZnV0dXJlIGhlYWRsZXNzIGNvbnZlcnNhdGlvbiBsb29wLiBTYW1lIHBhdHRlcm4gcmVmcmVzaFRvb2xzKCkgdXNlcy5cbiAgICBjb25zdCBzID0gc3RvcmUuZ2V0U3RhdGUoKTtcblxuICAgIC8vIENvbXB1dGUgdG9vbHMgZnJlc2ggZnJvbSBzdG9yZS5nZXRTdGF0ZSgpIHJhdGhlciB0aGFuIHRoZSBjbG9zdXJlLVxuICAgIC8vIGNhcHR1cmVkIGB0b29sc2AuIHVzZU1hbmFnZU1DUENvbm5lY3Rpb25zIHBvcHVsYXRlcyBhcHBTdGF0ZS5tY3BcbiAgICAvLyBhc3luYyBhcyBzZXJ2ZXJzIGNvbm5lY3Qg4oCUIHRoZSBzdG9yZSBtYXkgaGF2ZSBuZXdlciBNQ1Agc3RhdGUgdGhhblxuICAgIC8vIHRoZSBjbG9zdXJlIGNhcHR1cmVkIGF0IHJlbmRlciB0aW1lLiBBbHNvIGRvdWJsZXMgYXMgcmVmcmVzaFRvb2xzKClcbiAgICAvLyBmb3IgbWlkLXF1ZXJ5IHRvb2wgbGlzdCB1cGRhdGVzLlxuICAgIGNvbnN0IGNvbXB1dGVUb29scyA9ICgpID0+IHtcbiAgICAgIGNvbnN0IHN0YXRlID0gc3RvcmUuZ2V0U3RhdGUoKTtcbiAgICAgIGNvbnN0IGFzc2VtYmxlZCA9IGFzc2VtYmxlVG9vbFBvb2woc3RhdGUudG9vbFBlcm1pc3Npb25Db250ZXh0LCBzdGF0ZS5tY3AudG9vbHMpO1xuICAgICAgY29uc3QgbWVyZ2VkID0gbWVyZ2VBbmRGaWx0ZXJUb29scyhjb21iaW5lZEluaXRpYWxUb29scywgYXNzZW1ibGVkLCBzdGF0ZS50b29sUGVybWlzc2lvbkNvbnRleHQubW9kZSk7XG4gICAgICBpZiAoIW1haW5UaHJlYWRBZ2VudERlZmluaXRpb24pIHJldHVybiBtZXJnZWQ7XG4gICAgICByZXR1cm4gcmVzb2x2ZUFnZW50VG9vbHMobWFpblRocmVhZEFnZW50RGVmaW5pdGlvbiwgbWVyZ2VkLCBmYWxzZSwgdHJ1ZSkucmVzb2x2ZWRUb29scztcbiAgICB9O1xuICAgIHJldHVybiB7XG4gICAgICBhYm9ydENvbnRyb2xsZXIsXG4gICAgICBvcHRpb25zOiB7XG4gICAgICAgIGNvbW1hbmRzLFxuICAgICAgICB0b29sczogY29tcHV0ZVRvb2xzKCksXG4gICAgICAgIGRlYnVnLFxuICAgICAgICB2ZXJib3NlOiBzLnZlcmJvc2UsXG4gICAgICAgIG1haW5Mb29wTW9kZWwsXG4gICAgICAgIHRoaW5raW5nQ29uZmlnOiBzLnRoaW5raW5nRW5hYmxlZCAhPT0gZmFsc2UgPyB0aGlua2luZ0NvbmZpZyA6IHtcbiAgICAgICAgICB0eXBlOiAnZGlzYWJsZWQnXG4gICAgICAgIH0sXG4gICAgICAgIC8vIE1lcmdlIGZyZXNoIGZyb20gc3RvcmUgcmF0aGVyIHRoYW4gY2xvc2luZyBvdmVyIHVzZU1lcmdlZENsaWVudHMnXG4gICAgICAgIC8vIG1lbW9pemVkIG91dHB1dC4gaW5pdGlhbE1jcENsaWVudHMgaXMgYSBwcm9wIChzZXNzaW9uLWNvbnN0YW50KS5cbiAgICAgICAgbWNwQ2xpZW50czogbWVyZ2VDbGllbnRzKGluaXRpYWxNY3BDbGllbnRzLCBzLm1jcC5jbGllbnRzKSxcbiAgICAgICAgbWNwUmVzb3VyY2VzOiBzLm1jcC5yZXNvdXJjZXMsXG4gICAgICAgIGlkZUluc3RhbGxhdGlvblN0YXR1czogaWRlSW5zdGFsbGF0aW9uU3RhdHVzLFxuICAgICAgICBpc05vbkludGVyYWN0aXZlU2Vzc2lvbjogZmFsc2UsXG4gICAgICAgIGR5bmFtaWNNY3BDb25maWcsXG4gICAgICAgIHRoZW1lLFxuICAgICAgICBhZ2VudERlZmluaXRpb25zOiBhbGxvd2VkQWdlbnRUeXBlcyA/IHtcbiAgICAgICAgICAuLi5zLmFnZW50RGVmaW5pdGlvbnMsXG4gICAgICAgICAgYWxsb3dlZEFnZW50VHlwZXNcbiAgICAgICAgfSA6IHMuYWdlbnREZWZpbml0aW9ucyxcbiAgICAgICAgY3VzdG9tU3lzdGVtUHJvbXB0LFxuICAgICAgICBhcHBlbmRTeXN0ZW1Qcm9tcHQsXG4gICAgICAgIHJlZnJlc2hUb29sczogY29tcHV0ZVRvb2xzXG4gICAgICB9LFxuICAgICAgZ2V0QXBwU3RhdGU6ICgpID0+IHN0b3JlLmdldFN0YXRlKCksXG4gICAgICBzZXRBcHBTdGF0ZSxcbiAgICAgIG1lc3NhZ2VzLFxuICAgICAgc2V0TWVzc2FnZXMsXG4gICAgICB1cGRhdGVGaWxlSGlzdG9yeVN0YXRlKHVwZGF0ZXI6IChwcmV2OiBGaWxlSGlzdG9yeVN0YXRlKSA9PiBGaWxlSGlzdG9yeVN0YXRlKSB7XG4gICAgICAgIC8vIFBlcmY6IHNraXAgdGhlIHNldFN0YXRlIHdoZW4gdGhlIHVwZGF0ZXIgcmV0dXJucyB0aGUgc2FtZSByZWZlcmVuY2VcbiAgICAgICAgLy8gKGUuZy4gZmlsZUhpc3RvcnlUcmFja0VkaXQgcmV0dXJucyBgc3RhdGVgIHdoZW4gdGhlIGZpbGUgaXMgYWxyZWFkeVxuICAgICAgICAvLyB0cmFja2VkKS4gT3RoZXJ3aXNlIGV2ZXJ5IG5vLW9wIGNhbGwgd291bGQgbm90aWZ5IGFsbCBzdG9yZSBsaXN0ZW5lcnMuXG4gICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4ge1xuICAgICAgICAgIGNvbnN0IHVwZGF0ZWQgPSB1cGRhdGVyKHByZXYuZmlsZUhpc3RvcnkpO1xuICAgICAgICAgIGlmICh1cGRhdGVkID09PSBwcmV2LmZpbGVIaXN0b3J5KSByZXR1cm4gcHJldjtcbiAgICAgICAgICByZXR1cm4ge1xuICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgIGZpbGVIaXN0b3J5OiB1cGRhdGVkXG4gICAgICAgICAgfTtcbiAgICAgICAgfSk7XG4gICAgICB9LFxuICAgICAgdXBkYXRlQXR0cmlidXRpb25TdGF0ZSh1cGRhdGVyOiAocHJldjogQXR0cmlidXRpb25TdGF0ZSkgPT4gQXR0cmlidXRpb25TdGF0ZSkge1xuICAgICAgICBzZXRBcHBTdGF0ZShwcmV2ID0+IHtcbiAgICAgICAgICBjb25zdCB1cGRhdGVkID0gdXBkYXRlcihwcmV2LmF0dHJpYnV0aW9uKTtcbiAgICAgICAgICBpZiAodXBkYXRlZCA9PT0gcHJldi5hdHRyaWJ1dGlvbikgcmV0dXJuIHByZXY7XG4gICAgICAgICAgcmV0dXJuIHtcbiAgICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgICBhdHRyaWJ1dGlvbjogdXBkYXRlZFxuICAgICAgICAgIH07XG4gICAgICAgIH0pO1xuICAgICAgfSxcbiAgICAgIG9wZW5NZXNzYWdlU2VsZWN0b3I6ICgpID0+IHtcbiAgICAgICAgaWYgKCFkaXNhYmxlZCkge1xuICAgICAgICAgIHNldElzTWVzc2FnZVNlbGVjdG9yVmlzaWJsZSh0cnVlKTtcbiAgICAgICAgfVxuICAgICAgfSxcbiAgICAgIG9uQ2hhbmdlQVBJS2V5OiByZXZlcmlmeSxcbiAgICAgIHJlYWRGaWxlU3RhdGU6IHJlYWRGaWxlU3RhdGUuY3VycmVudCxcbiAgICAgIHNldFRvb2xKU1gsXG4gICAgICBhZGROb3RpZmljYXRpb24sXG4gICAgICBhcHBlbmRTeXN0ZW1NZXNzYWdlOiBtc2cgPT4gc2V0TWVzc2FnZXMocHJldiA9PiBbLi4ucHJldiwgbXNnXSksXG4gICAgICBzZW5kT1NOb3RpZmljYXRpb246IG9wdHMgPT4ge1xuICAgICAgICB2b2lkIHNlbmROb3RpZmljYXRpb24ob3B0cywgdGVybWluYWwpO1xuICAgICAgfSxcbiAgICAgIG9uQ2hhbmdlRHluYW1pY01jcENvbmZpZyxcbiAgICAgIG9uSW5zdGFsbElERUV4dGVuc2lvbjogc2V0SURFVG9JbnN0YWxsRXh0ZW5zaW9uLFxuICAgICAgbmVzdGVkTWVtb3J5QXR0YWNobWVudFRyaWdnZXJzOiBuZXcgU2V0PHN0cmluZz4oKSxcbiAgICAgIGxvYWRlZE5lc3RlZE1lbW9yeVBhdGhzOiBsb2FkZWROZXN0ZWRNZW1vcnlQYXRoc1JlZi5jdXJyZW50LFxuICAgICAgZHluYW1pY1NraWxsRGlyVHJpZ2dlcnM6IG5ldyBTZXQ8c3RyaW5nPigpLFxuICAgICAgZGlzY292ZXJlZFNraWxsTmFtZXM6IGRpc2NvdmVyZWRTa2lsbE5hbWVzUmVmLmN1cnJlbnQsXG4gICAgICBzZXRSZXNwb25zZUxlbmd0aCxcbiAgICAgIHB1c2hBcGlNZXRyaWNzRW50cnk6IHVuZGVmaW5lZCxcbiAgICAgIHNldFN0cmVhbU1vZGUsXG4gICAgICBvbkNvbXBhY3RQcm9ncmVzczogZXZlbnQgPT4ge1xuICAgICAgICBzd2l0Y2ggKGV2ZW50LnR5cGUpIHtcbiAgICAgICAgICBjYXNlICdob29rc19zdGFydCc6XG4gICAgICAgICAgICBzZXRTcGlubmVyQ29sb3IoJ2NsYXVkZUJsdWVfRk9SX1NZU1RFTV9TUElOTkVSJyk7XG4gICAgICAgICAgICBzZXRTcGlubmVyU2hpbW1lckNvbG9yKCdjbGF1ZGVCbHVlU2hpbW1lcl9GT1JfU1lTVEVNX1NQSU5ORVInKTtcbiAgICAgICAgICAgIHNldFNwaW5uZXJNZXNzYWdlKGV2ZW50Lmhvb2tUeXBlID09PSAncHJlX2NvbXBhY3QnID8gJ1J1bm5pbmcgUHJlQ29tcGFjdCBob29rc1xcdTIwMjYnIDogZXZlbnQuaG9va1R5cGUgPT09ICdwb3N0X2NvbXBhY3QnID8gJ1J1bm5pbmcgUG9zdENvbXBhY3QgaG9va3NcXHUyMDI2JyA6ICdSdW5uaW5nIFNlc3Npb25TdGFydCBob29rc1xcdTIwMjYnKTtcbiAgICAgICAgICAgIGJyZWFrO1xuICAgICAgICAgIGNhc2UgJ2NvbXBhY3Rfc3RhcnQnOlxuICAgICAgICAgICAgc2V0U3Bpbm5lck1lc3NhZ2UoJ0NvbXBhY3RpbmcgY29udmVyc2F0aW9uJyk7XG4gICAgICAgICAgICBicmVhaztcbiAgICAgICAgICBjYXNlICdjb21wYWN0X2VuZCc6XG4gICAgICAgICAgICBzZXRTcGlubmVyTWVzc2FnZShudWxsKTtcbiAgICAgICAgICAgIHNldFNwaW5uZXJDb2xvcihudWxsKTtcbiAgICAgICAgICAgIHNldFNwaW5uZXJTaGltbWVyQ29sb3IobnVsbCk7XG4gICAgICAgICAgICBicmVhaztcbiAgICAgICAgfVxuICAgICAgfSxcbiAgICAgIHNldEluUHJvZ3Jlc3NUb29sVXNlSURzLFxuICAgICAgc2V0SGFzSW50ZXJydXB0aWJsZVRvb2xJblByb2dyZXNzOiAodjogYm9vbGVhbikgPT4ge1xuICAgICAgICBoYXNJbnRlcnJ1cHRpYmxlVG9vbEluUHJvZ3Jlc3NSZWYuY3VycmVudCA9IHY7XG4gICAgICB9LFxuICAgICAgcmVzdW1lLFxuICAgICAgc2V0Q29udmVyc2F0aW9uSWQsXG4gICAgICByZXF1ZXN0UHJvbXB0OiBmZWF0dXJlKCdIT09LX1BST01QVFMnKSA/IHJlcXVlc3RQcm9tcHQgOiB1bmRlZmluZWQsXG4gICAgICBjb250ZW50UmVwbGFjZW1lbnRTdGF0ZTogY29udGVudFJlcGxhY2VtZW50U3RhdGVSZWYuY3VycmVudFxuICAgIH07XG4gIH0sIFtjb21tYW5kcywgY29tYmluZWRJbml0aWFsVG9vbHMsIG1haW5UaHJlYWRBZ2VudERlZmluaXRpb24sIGRlYnVnLCBpbml0aWFsTWNwQ2xpZW50cywgaWRlSW5zdGFsbGF0aW9uU3RhdHVzLCBkeW5hbWljTWNwQ29uZmlnLCB0aGVtZSwgYWxsb3dlZEFnZW50VHlwZXMsIHN0b3JlLCBzZXRBcHBTdGF0ZSwgcmV2ZXJpZnksIGFkZE5vdGlmaWNhdGlvbiwgc2V0TWVzc2FnZXMsIG9uQ2hhbmdlRHluYW1pY01jcENvbmZpZywgcmVzdW1lLCByZXF1ZXN0UHJvbXB0LCBkaXNhYmxlZCwgY3VzdG9tU3lzdGVtUHJvbXB0LCBhcHBlbmRTeXN0ZW1Qcm9tcHQsIHNldENvbnZlcnNhdGlvbklkXSk7XG5cbiAgLy8gU2Vzc2lvbiBiYWNrZ3JvdW5kaW5nIChDdHJsK0IgdG8gYmFja2dyb3VuZC9mb3JlZ3JvdW5kKVxuICBjb25zdCBoYW5kbGVCYWNrZ3JvdW5kUXVlcnkgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgLy8gU3RvcCB0aGUgZm9yZWdyb3VuZCBxdWVyeSBzbyB0aGUgYmFja2dyb3VuZCBvbmUgdGFrZXMgb3ZlclxuICAgIGFib3J0Q29udHJvbGxlcj8uYWJvcnQoJ2JhY2tncm91bmQnKTtcbiAgICAvLyBBYm9ydGluZyBzdWJhZ2VudHMgbWF5IHByb2R1Y2UgdGFzay1jb21wbGV0ZWQgbm90aWZpY2F0aW9ucy5cbiAgICAvLyBDbGVhciB0YXNrIG5vdGlmaWNhdGlvbnMgc28gdGhlIHF1ZXVlIHByb2Nlc3NvciBkb2Vzbid0IGltbWVkaWF0ZWx5XG4gICAgLy8gc3RhcnQgYSBuZXcgZm9yZWdyb3VuZCBxdWVyeTsgZm9yd2FyZCB0aGVtIHRvIHRoZSBiYWNrZ3JvdW5kIHNlc3Npb24uXG4gICAgY29uc3QgcmVtb3ZlZE5vdGlmaWNhdGlvbnMgPSByZW1vdmVCeUZpbHRlcihjbWQgPT4gY21kLm1vZGUgPT09ICd0YXNrLW5vdGlmaWNhdGlvbicpO1xuICAgIHZvaWQgKGFzeW5jICgpID0+IHtcbiAgICAgIGNvbnN0IHRvb2xVc2VDb250ZXh0ID0gZ2V0VG9vbFVzZUNvbnRleHQobWVzc2FnZXNSZWYuY3VycmVudCwgW10sIG5ldyBBYm9ydENvbnRyb2xsZXIoKSwgbWFpbkxvb3BNb2RlbCk7XG4gICAgICBjb25zdCBbZGVmYXVsdFN5c3RlbVByb21wdCwgdXNlckNvbnRleHQsIHN5c3RlbUNvbnRleHRdID0gYXdhaXQgUHJvbWlzZS5hbGwoW2dldFN5c3RlbVByb21wdCh0b29sVXNlQ29udGV4dC5vcHRpb25zLnRvb2xzLCBtYWluTG9vcE1vZGVsLCBBcnJheS5mcm9tKHRvb2xQZXJtaXNzaW9uQ29udGV4dC5hZGRpdGlvbmFsV29ya2luZ0RpcmVjdG9yaWVzLmtleXMoKSksIHRvb2xVc2VDb250ZXh0Lm9wdGlvbnMubWNwQ2xpZW50cyksIGdldFVzZXJDb250ZXh0KCksIGdldFN5c3RlbUNvbnRleHQoKV0pO1xuICAgICAgY29uc3Qgc3lzdGVtUHJvbXB0ID0gYnVpbGRFZmZlY3RpdmVTeXN0ZW1Qcm9tcHQoe1xuICAgICAgICBtYWluVGhyZWFkQWdlbnREZWZpbml0aW9uLFxuICAgICAgICB0b29sVXNlQ29udGV4dCxcbiAgICAgICAgY3VzdG9tU3lzdGVtUHJvbXB0LFxuICAgICAgICBkZWZhdWx0U3lzdGVtUHJvbXB0LFxuICAgICAgICBhcHBlbmRTeXN0ZW1Qcm9tcHRcbiAgICAgIH0pO1xuICAgICAgdG9vbFVzZUNvbnRleHQucmVuZGVyZWRTeXN0ZW1Qcm9tcHQgPSBzeXN0ZW1Qcm9tcHQ7XG4gICAgICBjb25zdCBub3RpZmljYXRpb25BdHRhY2htZW50cyA9IGF3YWl0IGdldFF1ZXVlZENvbW1hbmRBdHRhY2htZW50cyhyZW1vdmVkTm90aWZpY2F0aW9ucykuY2F0Y2goKCkgPT4gW10pO1xuICAgICAgY29uc3Qgbm90aWZpY2F0aW9uTWVzc2FnZXMgPSBub3RpZmljYXRpb25BdHRhY2htZW50cy5tYXAoY3JlYXRlQXR0YWNobWVudE1lc3NhZ2UpO1xuXG4gICAgICAvLyBEZWR1cGxpY2F0ZTogaWYgdGhlIHF1ZXJ5IGxvb3AgYWxyZWFkeSB5aWVsZGVkIGEgbm90aWZpY2F0aW9uIGludG9cbiAgICAgIC8vIG1lc3NhZ2VzUmVmIGJlZm9yZSB3ZSByZW1vdmVkIGl0IGZyb20gdGhlIHF1ZXVlLCBza2lwIGR1cGxpY2F0ZXMuXG4gICAgICAvLyBXZSB1c2UgcHJvbXB0IHRleHQgZm9yIGRlZHVwIGJlY2F1c2Ugc291cmNlX3V1aWQgaXMgbm90IHNldCBvblxuICAgICAgLy8gdGFzay1ub3RpZmljYXRpb24gUXVldWVkQ29tbWFuZHMgKGVucXVldWVQZW5kaW5nTm90aWZpY2F0aW9uIGNhbGxlcnNcbiAgICAgIC8vIGRvbid0IHBhc3MgdXVpZCksIHNvIGl0IHdvdWxkIGFsd2F5cyBiZSB1bmRlZmluZWQuXG4gICAgICBjb25zdCBleGlzdGluZ1Byb21wdHMgPSBuZXcgU2V0PHN0cmluZz4oKTtcbiAgICAgIGZvciAoY29uc3QgbSBvZiBtZXNzYWdlc1JlZi5jdXJyZW50KSB7XG4gICAgICAgIGlmIChtLnR5cGUgPT09ICdhdHRhY2htZW50JyAmJiBtLmF0dGFjaG1lbnQudHlwZSA9PT0gJ3F1ZXVlZF9jb21tYW5kJyAmJiBtLmF0dGFjaG1lbnQuY29tbWFuZE1vZGUgPT09ICd0YXNrLW5vdGlmaWNhdGlvbicgJiYgdHlwZW9mIG0uYXR0YWNobWVudC5wcm9tcHQgPT09ICdzdHJpbmcnKSB7XG4gICAgICAgICAgZXhpc3RpbmdQcm9tcHRzLmFkZChtLmF0dGFjaG1lbnQucHJvbXB0KTtcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgY29uc3QgdW5pcXVlTm90aWZpY2F0aW9ucyA9IG5vdGlmaWNhdGlvbk1lc3NhZ2VzLmZpbHRlcihtID0+IG0uYXR0YWNobWVudC50eXBlID09PSAncXVldWVkX2NvbW1hbmQnICYmICh0eXBlb2YgbS5hdHRhY2htZW50LnByb21wdCAhPT0gJ3N0cmluZycgfHwgIWV4aXN0aW5nUHJvbXB0cy5oYXMobS5hdHRhY2htZW50LnByb21wdCkpKTtcbiAgICAgIHN0YXJ0QmFja2dyb3VuZFNlc3Npb24oe1xuICAgICAgICBtZXNzYWdlczogWy4uLm1lc3NhZ2VzUmVmLmN1cnJlbnQsIC4uLnVuaXF1ZU5vdGlmaWNhdGlvbnNdLFxuICAgICAgICBxdWVyeVBhcmFtczoge1xuICAgICAgICAgIHN5c3RlbVByb21wdCxcbiAgICAgICAgICB1c2VyQ29udGV4dCxcbiAgICAgICAgICBzeXN0ZW1Db250ZXh0LFxuICAgICAgICAgIGNhblVzZVRvb2wsXG4gICAgICAgICAgdG9vbFVzZUNvbnRleHQsXG4gICAgICAgICAgcXVlcnlTb3VyY2U6IGdldFF1ZXJ5U291cmNlRm9yUkVQTCgpXG4gICAgICAgIH0sXG4gICAgICAgIGRlc2NyaXB0aW9uOiB0ZXJtaW5hbFRpdGxlLFxuICAgICAgICBzZXRBcHBTdGF0ZSxcbiAgICAgICAgYWdlbnREZWZpbml0aW9uOiBtYWluVGhyZWFkQWdlbnREZWZpbml0aW9uXG4gICAgICB9KTtcbiAgICB9KSgpO1xuICB9LCBbYWJvcnRDb250cm9sbGVyLCBtYWluTG9vcE1vZGVsLCB0b29sUGVybWlzc2lvbkNvbnRleHQsIG1haW5UaHJlYWRBZ2VudERlZmluaXRpb24sIGdldFRvb2xVc2VDb250ZXh0LCBjdXN0b21TeXN0ZW1Qcm9tcHQsIGFwcGVuZFN5c3RlbVByb21wdCwgY2FuVXNlVG9vbCwgc2V0QXBwU3RhdGVdKTtcbiAgY29uc3Qge1xuICAgIGhhbmRsZUJhY2tncm91bmRTZXNzaW9uXG4gIH0gPSB1c2VTZXNzaW9uQmFja2dyb3VuZGluZyh7XG4gICAgc2V0TWVzc2FnZXMsXG4gICAgc2V0SXNMb2FkaW5nOiBzZXRJc0V4dGVybmFsTG9hZGluZyxcbiAgICByZXNldExvYWRpbmdTdGF0ZSxcbiAgICBzZXRBYm9ydENvbnRyb2xsZXIsXG4gICAgb25CYWNrZ3JvdW5kUXVlcnk6IGhhbmRsZUJhY2tncm91bmRRdWVyeVxuICB9KTtcbiAgY29uc3Qgb25RdWVyeUV2ZW50ID0gdXNlQ2FsbGJhY2soKGV2ZW50OiBQYXJhbWV0ZXJzPHR5cGVvZiBoYW5kbGVNZXNzYWdlRnJvbVN0cmVhbT5bMF0pID0+IHtcbiAgICBoYW5kbGVNZXNzYWdlRnJvbVN0cmVhbShldmVudCwgbmV3TWVzc2FnZSA9PiB7XG4gICAgICBpZiAoaXNDb21wYWN0Qm91bmRhcnlNZXNzYWdlKG5ld01lc3NhZ2UpKSB7XG4gICAgICAgIC8vIEZ1bGxzY3JlZW46IGtlZXAgcHJlLWNvbXBhY3QgbWVzc2FnZXMgZm9yIHNjcm9sbGJhY2suIHF1ZXJ5LnRzXG4gICAgICAgIC8vIHNsaWNlcyBhdCB0aGUgYm91bmRhcnkgZm9yIEFQSSBjYWxscywgTWVzc2FnZXMudHN4IHNraXBzIHRoZVxuICAgICAgICAvLyBib3VuZGFyeSBmaWx0ZXIgaW4gZnVsbHNjcmVlbiwgYW5kIHVzZUxvZ01lc3NhZ2VzIHRyZWF0cyB0aGlzXG4gICAgICAgIC8vIGFzIGFuIGluY3JlbWVudGFsIGFwcGVuZCAoZmlyc3QgdXVpZCB1bmNoYW5nZWQpLiBDYXAgYXQgb25lXG4gICAgICAgIC8vIGNvbXBhY3QtaW50ZXJ2YWwgb2Ygc2Nyb2xsYmFjayDigJQgbm9ybWFsaXplTWVzc2FnZXMvYXBwbHlHcm91cGluZ1xuICAgICAgICAvLyBhcmUgTyhuKSBwZXIgcmVuZGVyLCBzbyBkcm9wIGV2ZXJ5dGhpbmcgYmVmb3JlIHRoZSBwcmV2aW91c1xuICAgICAgICAvLyBib3VuZGFyeSB0byBrZWVwIG4gYm91bmRlZCBhY3Jvc3MgbXVsdGktZGF5IHNlc3Npb25zLlxuICAgICAgICBpZiAoaXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpKSB7XG4gICAgICAgICAgc2V0TWVzc2FnZXMob2xkID0+IFsuLi5nZXRNZXNzYWdlc0FmdGVyQ29tcGFjdEJvdW5kYXJ5KG9sZCwge1xuICAgICAgICAgICAgaW5jbHVkZVNuaXBwZWQ6IHRydWVcbiAgICAgICAgICB9KSwgbmV3TWVzc2FnZV0pO1xuICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgIHNldE1lc3NhZ2VzKCgpID0+IFtuZXdNZXNzYWdlXSk7XG4gICAgICAgIH1cbiAgICAgICAgLy8gQnVtcCBjb252ZXJzYXRpb25JZCBzbyBNZXNzYWdlcy50c3ggcm93IGtleXMgY2hhbmdlIGFuZFxuICAgICAgICAvLyBzdGFsZSBtZW1vaXplZCByb3dzIHJlbW91bnQgd2l0aCBwb3N0LWNvbXBhY3QgY29udGVudC5cbiAgICAgICAgc2V0Q29udmVyc2F0aW9uSWQocmFuZG9tVVVJRCgpKTtcbiAgICAgICAgLy8gQ29tcGFjdGlvbiBzdWNjZWVkZWQg4oCUIGNsZWFyIHRoZSBjb250ZXh0LWJsb2NrZWQgZmxhZyBzbyB0aWNrcyByZXN1bWVcbiAgICAgICAgaWYgKGZlYXR1cmUoJ1BST0FDVElWRScpIHx8IGZlYXR1cmUoJ0tBSVJPUycpKSB7XG4gICAgICAgICAgcHJvYWN0aXZlTW9kdWxlPy5zZXRDb250ZXh0QmxvY2tlZChmYWxzZSk7XG4gICAgICAgIH1cbiAgICAgIH0gZWxzZSBpZiAobmV3TWVzc2FnZS50eXBlID09PSAncHJvZ3Jlc3MnICYmIGlzRXBoZW1lcmFsVG9vbFByb2dyZXNzKG5ld01lc3NhZ2UuZGF0YS50eXBlKSkge1xuICAgICAgICAvLyBSZXBsYWNlIHRoZSBwcmV2aW91cyBlcGhlbWVyYWwgcHJvZ3Jlc3MgdGljayBmb3IgdGhlIHNhbWUgdG9vbFxuICAgICAgICAvLyBjYWxsIGluc3RlYWQgb2YgYXBwZW5kaW5nLiBTbGVlcC9CYXNoIGVtaXQgYSB0aWNrIHBlciBzZWNvbmQgYW5kXG4gICAgICAgIC8vIG9ubHkgdGhlIGxhc3Qgb25lIGlzIHJlbmRlcmVkOyBhcHBlbmRpbmcgYmxvd3MgdXAgdGhlIG1lc3NhZ2VzXG4gICAgICAgIC8vIGFycmF5ICgxM2srIG9ic2VydmVkKSBhbmQgdGhlIHRyYW5zY3JpcHQgKDEyME1CIG9mIHNsZWVwX3Byb2dyZXNzXG4gICAgICAgIC8vIGxpbmVzKS4gdXNlTG9nTWVzc2FnZXMgdHJhY2tzIGxlbmd0aCwgc28gc2FtZS1sZW5ndGggcmVwbGFjZW1lbnRcbiAgICAgICAgLy8gYWxzbyBza2lwcyB0aGUgdHJhbnNjcmlwdCB3cml0ZS5cbiAgICAgICAgLy8gYWdlbnRfcHJvZ3Jlc3MgLyBob29rX3Byb2dyZXNzIC8gc2tpbGxfcHJvZ3Jlc3MgYXJlIE5PVCBlcGhlbWVyYWxcbiAgICAgICAgLy8g4oCUIGVhY2ggY2FycmllcyBkaXN0aW5jdCBzdGF0ZSB0aGUgVUkgbmVlZHMgKGUuZy4gc3ViYWdlbnQgdG9vbFxuICAgICAgICAvLyBoaXN0b3J5KS4gUmVwbGFjaW5nIHRob3NlIGxlYXZlcyB0aGUgQWdlbnRUb29sIFVJIHN0dWNrIGF0XG4gICAgICAgIC8vIFwiSW5pdGlhbGl6aW5n4oCmXCIgYmVjYXVzZSBpdCByZW5kZXJzIHRoZSBmdWxsIHByb2dyZXNzIHRyYWlsLlxuICAgICAgICBzZXRNZXNzYWdlcyhvbGRNZXNzYWdlcyA9PiB7XG4gICAgICAgICAgY29uc3QgbGFzdCA9IG9sZE1lc3NhZ2VzLmF0KC0xKTtcbiAgICAgICAgICBpZiAobGFzdD8udHlwZSA9PT0gJ3Byb2dyZXNzJyAmJiBsYXN0LnBhcmVudFRvb2xVc2VJRCA9PT0gbmV3TWVzc2FnZS5wYXJlbnRUb29sVXNlSUQgJiYgbGFzdC5kYXRhLnR5cGUgPT09IG5ld01lc3NhZ2UuZGF0YS50eXBlKSB7XG4gICAgICAgICAgICBjb25zdCBjb3B5ID0gb2xkTWVzc2FnZXMuc2xpY2UoKTtcbiAgICAgICAgICAgIGNvcHlbY29weS5sZW5ndGggLSAxXSA9IG5ld01lc3NhZ2U7XG4gICAgICAgICAgICByZXR1cm4gY29weTtcbiAgICAgICAgICB9XG4gICAgICAgICAgcmV0dXJuIFsuLi5vbGRNZXNzYWdlcywgbmV3TWVzc2FnZV07XG4gICAgICAgIH0pO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgc2V0TWVzc2FnZXMob2xkTWVzc2FnZXMgPT4gWy4uLm9sZE1lc3NhZ2VzLCBuZXdNZXNzYWdlXSk7XG4gICAgICB9XG4gICAgICAvLyBCbG9jayB0aWNrcyBvbiBBUEkgZXJyb3JzIHRvIHByZXZlbnQgdGljayDihpIgZXJyb3Ig4oaSIHRpY2tcbiAgICAgIC8vIHJ1bmF3YXkgbG9vcHMgKGUuZy4sIGF1dGggZmFpbHVyZSwgcmF0ZSBsaW1pdCwgYmxvY2tpbmcgbGltaXQpLlxuICAgICAgLy8gQ2xlYXJlZCBvbiBjb21wYWN0IGJvdW5kYXJ5IChhYm92ZSkgb3Igc3VjY2Vzc2Z1bCByZXNwb25zZSAoYmVsb3cpLlxuICAgICAgaWYgKGZlYXR1cmUoJ1BST0FDVElWRScpIHx8IGZlYXR1cmUoJ0tBSVJPUycpKSB7XG4gICAgICAgIGlmIChuZXdNZXNzYWdlLnR5cGUgPT09ICdhc3Npc3RhbnQnICYmICdpc0FwaUVycm9yTWVzc2FnZScgaW4gbmV3TWVzc2FnZSAmJiBuZXdNZXNzYWdlLmlzQXBpRXJyb3JNZXNzYWdlKSB7XG4gICAgICAgICAgcHJvYWN0aXZlTW9kdWxlPy5zZXRDb250ZXh0QmxvY2tlZCh0cnVlKTtcbiAgICAgICAgfSBlbHNlIGlmIChuZXdNZXNzYWdlLnR5cGUgPT09ICdhc3Npc3RhbnQnKSB7XG4gICAgICAgICAgcHJvYWN0aXZlTW9kdWxlPy5zZXRDb250ZXh0QmxvY2tlZChmYWxzZSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9LCBuZXdDb250ZW50ID0+IHtcbiAgICAgIC8vIHNldFJlc3BvbnNlTGVuZ3RoIGhhbmRsZXMgdXBkYXRpbmcgYm90aCByZXNwb25zZUxlbmd0aFJlZiAoZm9yXG4gICAgICAvLyBzcGlubmVyIGFuaW1hdGlvbikgYW5kIGFwaU1ldHJpY3NSZWYgKGVuZFJlc3BvbnNlTGVuZ3RoL2xhc3RUb2tlblRpbWVcbiAgICAgIC8vIGZvciBPVFBTKS4gTm8gc2VwYXJhdGUgbWV0cmljcyB1cGRhdGUgbmVlZGVkIGhlcmUuXG4gICAgICBzZXRSZXNwb25zZUxlbmd0aChsZW5ndGggPT4gbGVuZ3RoICsgbmV3Q29udGVudC5sZW5ndGgpO1xuICAgIH0sIHNldFN0cmVhbU1vZGUsIHNldFN0cmVhbWluZ1Rvb2xVc2VzLCB0b21ic3RvbmVkTWVzc2FnZSA9PiB7XG4gICAgICBzZXRNZXNzYWdlcyhvbGRNZXNzYWdlcyA9PiBvbGRNZXNzYWdlcy5maWx0ZXIobSA9PiBtICE9PSB0b21ic3RvbmVkTWVzc2FnZSkpO1xuICAgICAgdm9pZCByZW1vdmVUcmFuc2NyaXB0TWVzc2FnZSh0b21ic3RvbmVkTWVzc2FnZS51dWlkKTtcbiAgICB9LCBzZXRTdHJlYW1pbmdUaGlua2luZywgbWV0cmljcyA9PiB7XG4gICAgICBjb25zdCBub3cgPSBEYXRlLm5vdygpO1xuICAgICAgY29uc3QgYmFzZWxpbmUgPSByZXNwb25zZUxlbmd0aFJlZi5jdXJyZW50O1xuICAgICAgYXBpTWV0cmljc1JlZi5jdXJyZW50LnB1c2goe1xuICAgICAgICAuLi5tZXRyaWNzLFxuICAgICAgICBmaXJzdFRva2VuVGltZTogbm93LFxuICAgICAgICBsYXN0VG9rZW5UaW1lOiBub3csXG4gICAgICAgIHJlc3BvbnNlTGVuZ3RoQmFzZWxpbmU6IGJhc2VsaW5lLFxuICAgICAgICBlbmRSZXNwb25zZUxlbmd0aDogYmFzZWxpbmVcbiAgICAgIH0pO1xuICAgIH0sIG9uU3RyZWFtaW5nVGV4dCk7XG4gIH0sIFtzZXRNZXNzYWdlcywgc2V0UmVzcG9uc2VMZW5ndGgsIHNldFN0cmVhbU1vZGUsIHNldFN0cmVhbWluZ1Rvb2xVc2VzLCBzZXRTdHJlYW1pbmdUaGlua2luZywgb25TdHJlYW1pbmdUZXh0XSk7XG4gIGNvbnN0IG9uUXVlcnlJbXBsID0gdXNlQ2FsbGJhY2soYXN5bmMgKG1lc3NhZ2VzSW5jbHVkaW5nTmV3TWVzc2FnZXM6IE1lc3NhZ2VUeXBlW10sIG5ld01lc3NhZ2VzOiBNZXNzYWdlVHlwZVtdLCBhYm9ydENvbnRyb2xsZXI6IEFib3J0Q29udHJvbGxlciwgc2hvdWxkUXVlcnk6IGJvb2xlYW4sIGFkZGl0aW9uYWxBbGxvd2VkVG9vbHM6IHN0cmluZ1tdLCBtYWluTG9vcE1vZGVsUGFyYW06IHN0cmluZywgZWZmb3J0PzogRWZmb3J0VmFsdWUpID0+IHtcbiAgICAvLyBQcmVwYXJlIElERSBpbnRlZ3JhdGlvbiBmb3IgbmV3IHByb21wdC4gUmVhZCBtY3BDbGllbnRzIGZyZXNoIGZyb21cbiAgICAvLyBzdG9yZSDigJQgdXNlTWFuYWdlTUNQQ29ubmVjdGlvbnMgbWF5IGhhdmUgcG9wdWxhdGVkIGl0IHNpbmNlIHRoZVxuICAgIC8vIHJlbmRlciB0aGF0IGNhcHR1cmVkIHRoaXMgY2xvc3VyZSAoc2FtZSBwYXR0ZXJuIGFzIGNvbXB1dGVUb29scykuXG4gICAgaWYgKHNob3VsZFF1ZXJ5KSB7XG4gICAgICBjb25zdCBmcmVzaENsaWVudHMgPSBtZXJnZUNsaWVudHMoaW5pdGlhbE1jcENsaWVudHMsIHN0b3JlLmdldFN0YXRlKCkubWNwLmNsaWVudHMpO1xuICAgICAgdm9pZCBkaWFnbm9zdGljVHJhY2tlci5oYW5kbGVRdWVyeVN0YXJ0KGZyZXNoQ2xpZW50cyk7XG4gICAgICBjb25zdCBpZGVDbGllbnQgPSBnZXRDb25uZWN0ZWRJZGVDbGllbnQoZnJlc2hDbGllbnRzKTtcbiAgICAgIGlmIChpZGVDbGllbnQpIHtcbiAgICAgICAgdm9pZCBjbG9zZU9wZW5EaWZmcyhpZGVDbGllbnQpO1xuICAgICAgfVxuICAgIH1cblxuICAgIC8vIE1hcmsgb25ib2FyZGluZyBhcyBjb21wbGV0ZSB3aGVuIGFueSB1c2VyIG1lc3NhZ2UgaXMgc2VudCB0byBDbGF1ZGVcbiAgICB2b2lkIG1heWJlTWFya1Byb2plY3RPbmJvYXJkaW5nQ29tcGxldGUoKTtcblxuICAgIC8vIEV4dHJhY3QgYSBzZXNzaW9uIHRpdGxlIGZyb20gdGhlIGZpcnN0IHJlYWwgdXNlciBtZXNzYWdlLiBPbmUtc2hvdFxuICAgIC8vIHZpYSByZWYgKHdhcyB0ZW5ndV9iaXJjaF9taXN0IGV4cGVyaW1lbnQ6IGZpcnN0LW1lc3NhZ2Utb25seSB0byBzYXZlXG4gICAgLy8gSGFpa3UgY2FsbHMpLiBUaGUgcmVmIHJlcGxhY2VzIHRoZSBvbGQgYG1lc3NhZ2VzLmxlbmd0aCA8PSAxYCBjaGVjayxcbiAgICAvLyB3aGljaCB3YXMgYnJva2VuIGJ5IFNlc3Npb25TdGFydCBob29rIG1lc3NhZ2VzIChwcmVwZW5kZWQgdmlhXG4gICAgLy8gdXNlRGVmZXJyZWRIb29rTWVzc2FnZXMpIGFuZCBhdHRhY2htZW50IG1lc3NhZ2VzIChhcHBlbmRlZCBieVxuICAgIC8vIHByb2Nlc3NUZXh0UHJvbXB0KSDigJQgYm90aCBwdXNoZWQgbGVuZ3RoIHBhc3QgMSBvbiB0dXJuIG9uZSwgc28gdGhlXG4gICAgLy8gdGl0bGUgc2lsZW50bHkgZmVsbCB0aHJvdWdoIHRvIHRoZSBcIkNsYXVkZSBDb2RlXCIgZGVmYXVsdC5cbiAgICBpZiAoIXRpdGxlRGlzYWJsZWQgJiYgIXNlc3Npb25UaXRsZSAmJiAhYWdlbnRUaXRsZSAmJiAhaGFpa3VUaXRsZUF0dGVtcHRlZFJlZi5jdXJyZW50KSB7XG4gICAgICBjb25zdCBmaXJzdFVzZXJNZXNzYWdlID0gbmV3TWVzc2FnZXMuZmluZChtID0+IG0udHlwZSA9PT0gJ3VzZXInICYmICFtLmlzTWV0YSk7XG4gICAgICBjb25zdCB0ZXh0ID0gZmlyc3RVc2VyTWVzc2FnZT8udHlwZSA9PT0gJ3VzZXInID8gZ2V0Q29udGVudFRleHQoZmlyc3RVc2VyTWVzc2FnZS5tZXNzYWdlLmNvbnRlbnQpIDogbnVsbDtcbiAgICAgIC8vIFNraXAgc3ludGhldGljIGJyZWFkY3J1bWJzIOKAlCBzbGFzaC1jb21tYW5kIG91dHB1dCwgcHJvbXB0LXNraWxsXG4gICAgICAvLyBleHBhbnNpb25zICgvY29tbWl0IOKGkiA8Y29tbWFuZC1tZXNzYWdlPiksIGxvY2FsLWNvbW1hbmQgaGVhZGVyc1xuICAgICAgLy8gKC9oZWxwIOKGkiA8Y29tbWFuZC1uYW1lPiksIGFuZCBiYXNoLW1vZGUgKCFjbWQg4oaSIDxiYXNoLWlucHV0PikuXG4gICAgICAvLyBOb25lIG9mIHRoZXNlIGFyZSB0aGUgdXNlcidzIHRvcGljOyB3YWl0IGZvciByZWFsIHByb3NlLlxuICAgICAgaWYgKHRleHQgJiYgIXRleHQuc3RhcnRzV2l0aChgPCR7TE9DQUxfQ09NTUFORF9TVERPVVRfVEFHfT5gKSAmJiAhdGV4dC5zdGFydHNXaXRoKGA8JHtDT01NQU5EX01FU1NBR0VfVEFHfT5gKSAmJiAhdGV4dC5zdGFydHNXaXRoKGA8JHtDT01NQU5EX05BTUVfVEFHfT5gKSAmJiAhdGV4dC5zdGFydHNXaXRoKGA8JHtCQVNIX0lOUFVUX1RBR30+YCkpIHtcbiAgICAgICAgaGFpa3VUaXRsZUF0dGVtcHRlZFJlZi5jdXJyZW50ID0gdHJ1ZTtcbiAgICAgICAgdm9pZCBnZW5lcmF0ZVNlc3Npb25UaXRsZSh0ZXh0LCBuZXcgQWJvcnRDb250cm9sbGVyKCkuc2lnbmFsKS50aGVuKHRpdGxlID0+IHtcbiAgICAgICAgICBpZiAodGl0bGUpIHNldEhhaWt1VGl0bGUodGl0bGUpO2Vsc2UgaGFpa3VUaXRsZUF0dGVtcHRlZFJlZi5jdXJyZW50ID0gZmFsc2U7XG4gICAgICAgIH0sICgpID0+IHtcbiAgICAgICAgICBoYWlrdVRpdGxlQXR0ZW1wdGVkUmVmLmN1cnJlbnQgPSBmYWxzZTtcbiAgICAgICAgfSk7XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gQXBwbHkgc2xhc2gtY29tbWFuZC1zY29wZWQgYWxsb3dlZFRvb2xzIChmcm9tIHNraWxsIGZyb250bWF0dGVyKSB0byB0aGVcbiAgICAvLyBzdG9yZSBvbmNlIHBlciB0dXJuLiBUaGlzIGFsc28gY292ZXJzIHRoZSByZXNldDogdGhlIG5leHQgbm9uLXNraWxsIHR1cm5cbiAgICAvLyBwYXNzZXMgW10gYW5kIGNsZWFycyBpdC4gTXVzdCBydW4gYmVmb3JlIHRoZSAhc2hvdWxkUXVlcnkgZ2F0ZTogZm9ya2VkXG4gICAgLy8gY29tbWFuZHMgKGV4ZWN1dGVGb3JrZWRTbGFzaENvbW1hbmQpIHJldHVybiBzaG91bGRRdWVyeT1mYWxzZSwgYW5kXG4gICAgLy8gY3JlYXRlR2V0QXBwU3RhdGVXaXRoQWxsb3dlZFRvb2xzIGluIGZvcmtlZEFnZW50LnRzIHJlYWRzIHRoaXMgZmllbGQsIHNvXG4gICAgLy8gc3RhbGUgc2tpbGwgdG9vbHMgd291bGQgb3RoZXJ3aXNlIGxlYWsgaW50byBmb3JrZWQgYWdlbnQgcGVybWlzc2lvbnMuXG4gICAgLy8gUHJldmlvdXNseSB0aGlzIHdyaXRlIHdhcyBoaWRkZW4gaW5zaWRlIGdldFRvb2xVc2VDb250ZXh0J3MgZ2V0QXBwU3RhdGVcbiAgICAvLyAofjg1IGNhbGxzL3R1cm4pOyBob2lzdGluZyBpdCBoZXJlIG1ha2VzIGdldEFwcFN0YXRlIGEgcHVyZSByZWFkIGFuZCBzdG9wc1xuICAgIC8vIGVwaGVtZXJhbCBjb250ZXh0cyAocGVybWlzc2lvbiBkaWFsb2csIEJhY2tncm91bmRUYXNrc0RpYWxvZykgZnJvbVxuICAgIC8vIGFjY2lkZW50YWxseSBjbGVhcmluZyBpdCBtaWQtdHVybi5cbiAgICBzdG9yZS5zZXRTdGF0ZShwcmV2ID0+IHtcbiAgICAgIGNvbnN0IGN1ciA9IHByZXYudG9vbFBlcm1pc3Npb25Db250ZXh0LmFsd2F5c0FsbG93UnVsZXMuY29tbWFuZDtcbiAgICAgIGlmIChjdXIgPT09IGFkZGl0aW9uYWxBbGxvd2VkVG9vbHMgfHwgY3VyPy5sZW5ndGggPT09IGFkZGl0aW9uYWxBbGxvd2VkVG9vbHMubGVuZ3RoICYmIGN1ci5ldmVyeSgodiwgaSkgPT4gdiA9PT0gYWRkaXRpb25hbEFsbG93ZWRUb29sc1tpXSkpIHtcbiAgICAgICAgcmV0dXJuIHByZXY7XG4gICAgICB9XG4gICAgICByZXR1cm4ge1xuICAgICAgICAuLi5wcmV2LFxuICAgICAgICB0b29sUGVybWlzc2lvbkNvbnRleHQ6IHtcbiAgICAgICAgICAuLi5wcmV2LnRvb2xQZXJtaXNzaW9uQ29udGV4dCxcbiAgICAgICAgICBhbHdheXNBbGxvd1J1bGVzOiB7XG4gICAgICAgICAgICAuLi5wcmV2LnRvb2xQZXJtaXNzaW9uQ29udGV4dC5hbHdheXNBbGxvd1J1bGVzLFxuICAgICAgICAgICAgY29tbWFuZDogYWRkaXRpb25hbEFsbG93ZWRUb29sc1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfTtcbiAgICB9KTtcblxuICAgIC8vIFRoZSBsYXN0IG1lc3NhZ2UgaXMgYW4gYXNzaXN0YW50IG1lc3NhZ2UgaWYgdGhlIHVzZXIgaW5wdXQgd2FzIGEgYmFzaCBjb21tYW5kLFxuICAgIC8vIG9yIGlmIHRoZSB1c2VyIGlucHV0IHdhcyBhbiBpbnZhbGlkIHNsYXNoIGNvbW1hbmQuXG4gICAgaWYgKCFzaG91bGRRdWVyeSkge1xuICAgICAgLy8gTWFudWFsIC9jb21wYWN0IHNldHMgbWVzc2FnZXMgZGlyZWN0bHkgKHNob3VsZFF1ZXJ5PWZhbHNlKSBieXBhc3NpbmdcbiAgICAgIC8vIGhhbmRsZU1lc3NhZ2VGcm9tU3RyZWFtLiBDbGVhciBjb250ZXh0LWJsb2NrZWQgaWYgYSBjb21wYWN0IGJvdW5kYXJ5XG4gICAgICAvLyBpcyBwcmVzZW50IHNvIHByb2FjdGl2ZSB0aWNrcyByZXN1bWUgYWZ0ZXIgY29tcGFjdGlvbi5cbiAgICAgIGlmIChuZXdNZXNzYWdlcy5zb21lKGlzQ29tcGFjdEJvdW5kYXJ5TWVzc2FnZSkpIHtcbiAgICAgICAgLy8gQnVtcCBjb252ZXJzYXRpb25JZCBzbyBNZXNzYWdlcy50c3ggcm93IGtleXMgY2hhbmdlIGFuZFxuICAgICAgICAvLyBzdGFsZSBtZW1vaXplZCByb3dzIHJlbW91bnQgd2l0aCBwb3N0LWNvbXBhY3QgY29udGVudC5cbiAgICAgICAgc2V0Q29udmVyc2F0aW9uSWQocmFuZG9tVVVJRCgpKTtcbiAgICAgICAgaWYgKGZlYXR1cmUoJ1BST0FDVElWRScpIHx8IGZlYXR1cmUoJ0tBSVJPUycpKSB7XG4gICAgICAgICAgcHJvYWN0aXZlTW9kdWxlPy5zZXRDb250ZXh0QmxvY2tlZChmYWxzZSk7XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIHJlc2V0TG9hZGluZ1N0YXRlKCk7XG4gICAgICBzZXRBYm9ydENvbnRyb2xsZXIobnVsbCk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IHRvb2xVc2VDb250ZXh0ID0gZ2V0VG9vbFVzZUNvbnRleHQobWVzc2FnZXNJbmNsdWRpbmdOZXdNZXNzYWdlcywgbmV3TWVzc2FnZXMsIGFib3J0Q29udHJvbGxlciwgbWFpbkxvb3BNb2RlbFBhcmFtKTtcbiAgICAvLyBnZXRUb29sVXNlQ29udGV4dCByZWFkcyB0b29scy9tY3BDbGllbnRzIGZyZXNoIGZyb20gc3RvcmUuZ2V0U3RhdGUoKVxuICAgIC8vICh2aWEgY29tcHV0ZVRvb2xzL21lcmdlQ2xpZW50cykuIFVzZSB0aG9zZSByYXRoZXIgdGhhbiB0aGUgY2xvc3VyZS1cbiAgICAvLyBjYXB0dXJlZCBgdG9vbHNgL2BtY3BDbGllbnRzYCDigJQgdXNlTWFuYWdlTUNQQ29ubmVjdGlvbnMgbWF5IGhhdmVcbiAgICAvLyBmbHVzaGVkIG5ldyBNQ1Agc3RhdGUgYmV0d2VlbiB0aGUgcmVuZGVyIHRoYXQgY2FwdHVyZWQgdGhpcyBjbG9zdXJlXG4gICAgLy8gYW5kIG5vdy4gVHVybiAxIHZpYSBwcm9jZXNzSW5pdGlhbE1lc3NhZ2UgaXMgdGhlIG1haW4gYmVuZWZpY2lhcnkuXG4gICAgY29uc3Qge1xuICAgICAgdG9vbHM6IGZyZXNoVG9vbHMsXG4gICAgICBtY3BDbGllbnRzOiBmcmVzaE1jcENsaWVudHNcbiAgICB9ID0gdG9vbFVzZUNvbnRleHQub3B0aW9ucztcblxuICAgIC8vIFNjb3BlIHRoZSBza2lsbCdzIGVmZm9ydCBvdmVycmlkZSB0byB0aGlzIHR1cm4ncyBjb250ZXh0IG9ubHkg4oCUXG4gICAgLy8gd3JhcHBpbmcgZ2V0QXBwU3RhdGUga2VlcHMgdGhlIG92ZXJyaWRlIG91dCBvZiB0aGUgZ2xvYmFsIHN0b3JlIHNvXG4gICAgLy8gYmFja2dyb3VuZCBhZ2VudHMgYW5kIFVJIHN1YnNjcmliZXJzIChTcGlubmVyLCBMb2dvVjIpIG5ldmVyIHNlZSBpdC5cbiAgICBpZiAoZWZmb3J0ICE9PSB1bmRlZmluZWQpIHtcbiAgICAgIGNvbnN0IHByZXZpb3VzR2V0QXBwU3RhdGUgPSB0b29sVXNlQ29udGV4dC5nZXRBcHBTdGF0ZTtcbiAgICAgIHRvb2xVc2VDb250ZXh0LmdldEFwcFN0YXRlID0gKCkgPT4gKHtcbiAgICAgICAgLi4ucHJldmlvdXNHZXRBcHBTdGF0ZSgpLFxuICAgICAgICBlZmZvcnRWYWx1ZTogZWZmb3J0XG4gICAgICB9KTtcbiAgICB9XG4gICAgcXVlcnlDaGVja3BvaW50KCdxdWVyeV9jb250ZXh0X2xvYWRpbmdfc3RhcnQnKTtcbiAgICBjb25zdCBbLCwgZGVmYXVsdFN5c3RlbVByb21wdCwgYmFzZVVzZXJDb250ZXh0LCBzeXN0ZW1Db250ZXh0XSA9IGF3YWl0IFByb21pc2UuYWxsKFtcbiAgICAvLyBJTVBPUlRBTlQ6IGRvIHRoaXMgYWZ0ZXIgc2V0TWVzc2FnZXMoKSBhYm92ZSwgdG8gYXZvaWQgVUkgamFua1xuICAgIGNoZWNrQW5kRGlzYWJsZUJ5cGFzc1Blcm1pc3Npb25zSWZOZWVkZWQodG9vbFBlcm1pc3Npb25Db250ZXh0LCBzZXRBcHBTdGF0ZSksXG4gICAgLy8gR2F0ZWQgb24gVFJBTlNDUklQVF9DTEFTU0lGSUVSIHNvIEdyb3d0aEJvb2sga2lsbCBzd2l0Y2ggcnVucyB3aGVyZXZlciBhdXRvIG1vZGUgaXMgYnVpbHQgaW5cbiAgICBmZWF0dXJlKCdUUkFOU0NSSVBUX0NMQVNTSUZJRVInKSA/IGNoZWNrQW5kRGlzYWJsZUF1dG9Nb2RlSWZOZWVkZWQodG9vbFBlcm1pc3Npb25Db250ZXh0LCBzZXRBcHBTdGF0ZSwgc3RvcmUuZ2V0U3RhdGUoKS5mYXN0TW9kZSkgOiB1bmRlZmluZWQsIGdldFN5c3RlbVByb21wdChmcmVzaFRvb2xzLCBtYWluTG9vcE1vZGVsUGFyYW0sIEFycmF5LmZyb20odG9vbFBlcm1pc3Npb25Db250ZXh0LmFkZGl0aW9uYWxXb3JraW5nRGlyZWN0b3JpZXMua2V5cygpKSwgZnJlc2hNY3BDbGllbnRzKSwgZ2V0VXNlckNvbnRleHQoKSwgZ2V0U3lzdGVtQ29udGV4dCgpXSk7XG4gICAgY29uc3QgdXNlckNvbnRleHQgPSB7XG4gICAgICAuLi5iYXNlVXNlckNvbnRleHQsXG4gICAgICAuLi5nZXRDb29yZGluYXRvclVzZXJDb250ZXh0KGZyZXNoTWNwQ2xpZW50cywgaXNTY3JhdGNocGFkRW5hYmxlZCgpID8gZ2V0U2NyYXRjaHBhZERpcigpIDogdW5kZWZpbmVkKSxcbiAgICAgIC4uLigoZmVhdHVyZSgnUFJPQUNUSVZFJykgfHwgZmVhdHVyZSgnS0FJUk9TJykpICYmIHByb2FjdGl2ZU1vZHVsZT8uaXNQcm9hY3RpdmVBY3RpdmUoKSAmJiAhdGVybWluYWxGb2N1c1JlZi5jdXJyZW50ID8ge1xuICAgICAgICB0ZXJtaW5hbEZvY3VzOiAnVGhlIHRlcm1pbmFsIGlzIHVuZm9jdXNlZCBcXHUyMDE0IHRoZSB1c2VyIGlzIG5vdCBhY3RpdmVseSB3YXRjaGluZy4nXG4gICAgICB9IDoge30pXG4gICAgfTtcbiAgICBxdWVyeUNoZWNrcG9pbnQoJ3F1ZXJ5X2NvbnRleHRfbG9hZGluZ19lbmQnKTtcbiAgICBjb25zdCBzeXN0ZW1Qcm9tcHQgPSBidWlsZEVmZmVjdGl2ZVN5c3RlbVByb21wdCh7XG4gICAgICBtYWluVGhyZWFkQWdlbnREZWZpbml0aW9uLFxuICAgICAgdG9vbFVzZUNvbnRleHQsXG4gICAgICBjdXN0b21TeXN0ZW1Qcm9tcHQsXG4gICAgICBkZWZhdWx0U3lzdGVtUHJvbXB0LFxuICAgICAgYXBwZW5kU3lzdGVtUHJvbXB0XG4gICAgfSk7XG4gICAgdG9vbFVzZUNvbnRleHQucmVuZGVyZWRTeXN0ZW1Qcm9tcHQgPSBzeXN0ZW1Qcm9tcHQ7XG4gICAgcXVlcnlDaGVja3BvaW50KCdxdWVyeV9xdWVyeV9zdGFydCcpO1xuICAgIHJlc2V0VHVybkhvb2tEdXJhdGlvbigpO1xuICAgIHJlc2V0VHVyblRvb2xEdXJhdGlvbigpO1xuICAgIHJlc2V0VHVybkNsYXNzaWZpZXJEdXJhdGlvbigpO1xuICAgIGZvciBhd2FpdCAoY29uc3QgZXZlbnQgb2YgcXVlcnkoe1xuICAgICAgbWVzc2FnZXM6IG1lc3NhZ2VzSW5jbHVkaW5nTmV3TWVzc2FnZXMsXG4gICAgICBzeXN0ZW1Qcm9tcHQsXG4gICAgICB1c2VyQ29udGV4dCxcbiAgICAgIHN5c3RlbUNvbnRleHQsXG4gICAgICBjYW5Vc2VUb29sLFxuICAgICAgdG9vbFVzZUNvbnRleHQsXG4gICAgICBxdWVyeVNvdXJjZTogZ2V0UXVlcnlTb3VyY2VGb3JSRVBMKClcbiAgICB9KSkge1xuICAgICAgb25RdWVyeUV2ZW50KGV2ZW50KTtcbiAgICB9XG4gICAgaWYgKGZlYXR1cmUoJ0JVRERZJykpIHtcbiAgICAgIHZvaWQgZmlyZUNvbXBhbmlvbk9ic2VydmVyKG1lc3NhZ2VzUmVmLmN1cnJlbnQsIHJlYWN0aW9uID0+IHNldEFwcFN0YXRlKHByZXYgPT4gcHJldi5jb21wYW5pb25SZWFjdGlvbiA9PT0gcmVhY3Rpb24gPyBwcmV2IDoge1xuICAgICAgICAuLi5wcmV2LFxuICAgICAgICBjb21wYW5pb25SZWFjdGlvbjogcmVhY3Rpb25cbiAgICAgIH0pKTtcbiAgICB9XG4gICAgcXVlcnlDaGVja3BvaW50KCdxdWVyeV9lbmQnKTtcblxuICAgIC8vIENhcHR1cmUgYW50LW9ubHkgQVBJIG1ldHJpY3MgYmVmb3JlIHJlc2V0TG9hZGluZ1N0YXRlIGNsZWFycyB0aGUgcmVmLlxuICAgIC8vIEZvciBtdWx0aS1yZXF1ZXN0IHR1cm5zICh0b29sIHVzZSBsb29wcyksIGNvbXB1dGUgUDUwIGFjcm9zcyBhbGwgcmVxdWVzdHMuXG4gICAgcmVzZXRMb2FkaW5nU3RhdGUoKTtcblxuICAgIC8vIExvZyBxdWVyeSBwcm9maWxpbmcgcmVwb3J0IGlmIGVuYWJsZWRcbiAgICBsb2dRdWVyeVByb2ZpbGVSZXBvcnQoKTtcblxuICAgIC8vIFNpZ25hbCB0aGF0IGEgcXVlcnkgdHVybiBoYXMgY29tcGxldGVkIHN1Y2Nlc3NmdWxseVxuICAgIGF3YWl0IG9uVHVybkNvbXBsZXRlPy4obWVzc2FnZXNSZWYuY3VycmVudCk7XG4gIH0sIFtpbml0aWFsTWNwQ2xpZW50cywgcmVzZXRMb2FkaW5nU3RhdGUsIGdldFRvb2xVc2VDb250ZXh0LCB0b29sUGVybWlzc2lvbkNvbnRleHQsIHNldEFwcFN0YXRlLCBjdXN0b21TeXN0ZW1Qcm9tcHQsIG9uVHVybkNvbXBsZXRlLCBhcHBlbmRTeXN0ZW1Qcm9tcHQsIGNhblVzZVRvb2wsIG1haW5UaHJlYWRBZ2VudERlZmluaXRpb24sIG9uUXVlcnlFdmVudCwgc2Vzc2lvblRpdGxlLCB0aXRsZURpc2FibGVkXSk7XG4gIGNvbnN0IG9uUXVlcnkgPSB1c2VDYWxsYmFjayhhc3luYyAobmV3TWVzc2FnZXM6IE1lc3NhZ2VUeXBlW10sIGFib3J0Q29udHJvbGxlcjogQWJvcnRDb250cm9sbGVyLCBzaG91bGRRdWVyeTogYm9vbGVhbiwgYWRkaXRpb25hbEFsbG93ZWRUb29sczogc3RyaW5nW10sIG1haW5Mb29wTW9kZWxQYXJhbTogc3RyaW5nLCBvbkJlZm9yZVF1ZXJ5Q2FsbGJhY2s/OiAoaW5wdXQ6IHN0cmluZywgbmV3TWVzc2FnZXM6IE1lc3NhZ2VUeXBlW10pID0+IFByb21pc2U8Ym9vbGVhbj4sIGlucHV0Pzogc3RyaW5nLCBlZmZvcnQ/OiBFZmZvcnRWYWx1ZSk6IFByb21pc2U8dm9pZD4gPT4ge1xuICAgIC8vIElmIHRoaXMgaXMgYSB0ZWFtbWF0ZSwgbWFyayB0aGVtIGFzIGFjdGl2ZSB3aGVuIHN0YXJ0aW5nIGEgdHVyblxuICAgIGlmIChpc0FnZW50U3dhcm1zRW5hYmxlZCgpKSB7XG4gICAgICBjb25zdCB0ZWFtTmFtZSA9IGdldFRlYW1OYW1lKCk7XG4gICAgICBjb25zdCBhZ2VudE5hbWUgPSBnZXRBZ2VudE5hbWUoKTtcbiAgICAgIGlmICh0ZWFtTmFtZSAmJiBhZ2VudE5hbWUpIHtcbiAgICAgICAgLy8gRmlyZSBhbmQgZm9yZ2V0IC0gdHVybiBzdGFydHMgaW1tZWRpYXRlbHksIHdyaXRlIGhhcHBlbnMgaW4gYmFja2dyb3VuZFxuICAgICAgICB2b2lkIHNldE1lbWJlckFjdGl2ZSh0ZWFtTmFtZSwgYWdlbnROYW1lLCB0cnVlKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBDb25jdXJyZW50IGd1YXJkIHZpYSBzdGF0ZSBtYWNoaW5lLiB0cnlTdGFydCgpIGF0b21pY2FsbHkgY2hlY2tzXG4gICAgLy8gYW5kIHRyYW5zaXRpb25zIGlkbGXihpJydW5uaW5nLCByZXR1cm5pbmcgdGhlIGdlbmVyYXRpb24gbnVtYmVyLlxuICAgIC8vIFJldHVybnMgbnVsbCBpZiBhbHJlYWR5IHJ1bm5pbmcg4oCUIG5vIHNlcGFyYXRlIGNoZWNrLXRoZW4tc2V0LlxuICAgIGNvbnN0IHRoaXNHZW5lcmF0aW9uID0gcXVlcnlHdWFyZC50cnlTdGFydCgpO1xuICAgIGlmICh0aGlzR2VuZXJhdGlvbiA9PT0gbnVsbCkge1xuICAgICAgbG9nRXZlbnQoJ3Rlbmd1X2NvbmN1cnJlbnRfb25xdWVyeV9kZXRlY3RlZCcsIHt9KTtcblxuICAgICAgLy8gRXh0cmFjdCBhbmQgZW5xdWV1ZSB1c2VyIG1lc3NhZ2UgdGV4dCwgc2tpcHBpbmcgbWV0YSBtZXNzYWdlc1xuICAgICAgLy8gKGUuZy4gZXhwYW5kZWQgc2tpbGwgY29udGVudCwgdGljayBwcm9tcHRzKSB0aGF0IHNob3VsZCBub3QgYmVcbiAgICAgIC8vIHJlcGxheWVkIGFzIHVzZXItdmlzaWJsZSB0ZXh0LlxuICAgICAgbmV3TWVzc2FnZXMuZmlsdGVyKChtKTogbSBpcyBVc2VyTWVzc2FnZSA9PiBtLnR5cGUgPT09ICd1c2VyJyAmJiAhbS5pc01ldGEpLm1hcChfID0+IGdldENvbnRlbnRUZXh0KF8ubWVzc2FnZS5jb250ZW50KSkuZmlsdGVyKF8gPT4gXyAhPT0gbnVsbCkuZm9yRWFjaCgobXNnLCBpKSA9PiB7XG4gICAgICAgIGVucXVldWUoe1xuICAgICAgICAgIHZhbHVlOiBtc2csXG4gICAgICAgICAgbW9kZTogJ3Byb21wdCdcbiAgICAgICAgfSk7XG4gICAgICAgIGlmIChpID09PSAwKSB7XG4gICAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X2NvbmN1cnJlbnRfb25xdWVyeV9lbnF1ZXVlZCcsIHt9KTtcbiAgICAgICAgfVxuICAgICAgfSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIHRyeSB7XG4gICAgICAvLyBpc0xvYWRpbmcgaXMgZGVyaXZlZCBmcm9tIHF1ZXJ5R3VhcmQg4oCUIHRyeVN0YXJ0KCkgYWJvdmUgYWxyZWFkeVxuICAgICAgLy8gdHJhbnNpdGlvbmVkIGRpc3BhdGNoaW5n4oaScnVubmluZywgc28gbm8gc2V0dGVyIGNhbGwgbmVlZGVkIGhlcmUuXG4gICAgICByZXNldFRpbWluZ1JlZnMoKTtcbiAgICAgIHNldE1lc3NhZ2VzKG9sZE1lc3NhZ2VzID0+IFsuLi5vbGRNZXNzYWdlcywgLi4ubmV3TWVzc2FnZXNdKTtcbiAgICAgIHJlc3BvbnNlTGVuZ3RoUmVmLmN1cnJlbnQgPSAwO1xuICAgICAgaWYgKGZlYXR1cmUoJ1RPS0VOX0JVREdFVCcpKSB7XG4gICAgICAgIGNvbnN0IHBhcnNlZEJ1ZGdldCA9IGlucHV0ID8gcGFyc2VUb2tlbkJ1ZGdldChpbnB1dCkgOiBudWxsO1xuICAgICAgICBzbmFwc2hvdE91dHB1dFRva2Vuc0ZvclR1cm4ocGFyc2VkQnVkZ2V0ID8/IGdldEN1cnJlbnRUdXJuVG9rZW5CdWRnZXQoKSk7XG4gICAgICB9XG4gICAgICBhcGlNZXRyaWNzUmVmLmN1cnJlbnQgPSBbXTtcbiAgICAgIHNldFN0cmVhbWluZ1Rvb2xVc2VzKFtdKTtcbiAgICAgIHNldFN0cmVhbWluZ1RleHQobnVsbCk7XG5cbiAgICAgIC8vIG1lc3NhZ2VzUmVmIGlzIHVwZGF0ZWQgc3luY2hyb25vdXNseSBieSB0aGUgc2V0TWVzc2FnZXMgd3JhcHBlclxuICAgICAgLy8gYWJvdmUsIHNvIGl0IGFscmVhZHkgaW5jbHVkZXMgbmV3TWVzc2FnZXMgZnJvbSB0aGUgYXBwZW5kIGF0IHRoZVxuICAgICAgLy8gdG9wIG9mIHRoaXMgdHJ5IGJsb2NrLiAgTm8gcmVjb25zdHJ1Y3Rpb24gbmVlZGVkLCBubyB3YWl0aW5nIGZvclxuICAgICAgLy8gUmVhY3QncyBzY2hlZHVsZXIgKHByZXZpb3VzbHkgY29zdCAyMC01Nm1zIHBlciBwcm9tcHQ7IHRoZSA1Nm1zXG4gICAgICAvLyBjYXNlIHdhcyBhIEdDIHBhdXNlIGNhdWdodCBkdXJpbmcgdGhlIGF3YWl0KS5cbiAgICAgIGNvbnN0IGxhdGVzdE1lc3NhZ2VzID0gbWVzc2FnZXNSZWYuY3VycmVudDtcbiAgICAgIGlmIChpbnB1dCkge1xuICAgICAgICBhd2FpdCBtck9uQmVmb3JlUXVlcnkoaW5wdXQsIGxhdGVzdE1lc3NhZ2VzLCBuZXdNZXNzYWdlcy5sZW5ndGgpO1xuICAgICAgfVxuXG4gICAgICAvLyBQYXNzIGZ1bGwgY29udmVyc2F0aW9uIGhpc3RvcnkgdG8gY2FsbGJhY2tcbiAgICAgIGlmIChvbkJlZm9yZVF1ZXJ5Q2FsbGJhY2sgJiYgaW5wdXQpIHtcbiAgICAgICAgY29uc3Qgc2hvdWxkUHJvY2VlZCA9IGF3YWl0IG9uQmVmb3JlUXVlcnlDYWxsYmFjayhpbnB1dCwgbGF0ZXN0TWVzc2FnZXMpO1xuICAgICAgICBpZiAoIXNob3VsZFByb2NlZWQpIHtcbiAgICAgICAgICByZXR1cm47XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICAgIGF3YWl0IG9uUXVlcnlJbXBsKGxhdGVzdE1lc3NhZ2VzLCBuZXdNZXNzYWdlcywgYWJvcnRDb250cm9sbGVyLCBzaG91bGRRdWVyeSwgYWRkaXRpb25hbEFsbG93ZWRUb29scywgbWFpbkxvb3BNb2RlbFBhcmFtLCBlZmZvcnQpO1xuICAgIH0gZmluYWxseSB7XG4gICAgICAvLyBxdWVyeUd1YXJkLmVuZCgpIGF0b21pY2FsbHkgY2hlY2tzIGdlbmVyYXRpb24gYW5kIHRyYW5zaXRpb25zXG4gICAgICAvLyBydW5uaW5n4oaSaWRsZS4gUmV0dXJucyBmYWxzZSBpZiBhIG5ld2VyIHF1ZXJ5IG93bnMgdGhlIGd1YXJkXG4gICAgICAvLyAoY2FuY2VsK3Jlc3VibWl0IHJhY2Ugd2hlcmUgdGhlIHN0YWxlIGZpbmFsbHkgZmlyZXMgYXMgYSBtaWNyb3Rhc2spLlxuICAgICAgaWYgKHF1ZXJ5R3VhcmQuZW5kKHRoaXNHZW5lcmF0aW9uKSkge1xuICAgICAgICBzZXRMYXN0UXVlcnlDb21wbGV0aW9uVGltZShEYXRlLm5vdygpKTtcbiAgICAgICAgc2tpcElkbGVDaGVja1JlZi5jdXJyZW50ID0gZmFsc2U7XG4gICAgICAgIC8vIEFsd2F5cyByZXNldCBsb2FkaW5nIHN0YXRlIGluIGZpbmFsbHkgLSB0aGlzIGVuc3VyZXMgY2xlYW51cCBldmVuXG4gICAgICAgIC8vIGlmIG9uUXVlcnlJbXBsIHRocm93cy4gb25UdXJuQ29tcGxldGUgaXMgY2FsbGVkIHNlcGFyYXRlbHkgaW5cbiAgICAgICAgLy8gb25RdWVyeUltcGwgb25seSBvbiBzdWNjZXNzZnVsIGNvbXBsZXRpb24uXG4gICAgICAgIHJlc2V0TG9hZGluZ1N0YXRlKCk7XG4gICAgICAgIGF3YWl0IG1yT25UdXJuQ29tcGxldGUobWVzc2FnZXNSZWYuY3VycmVudCwgYWJvcnRDb250cm9sbGVyLnNpZ25hbC5hYm9ydGVkKTtcblxuICAgICAgICAvLyBOb3RpZnkgYnJpZGdlIGNsaWVudHMgdGhhdCB0aGUgdHVybiBpcyBjb21wbGV0ZSBzbyBtb2JpbGUgYXBwc1xuICAgICAgICAvLyBjYW4gc3RvcCB0aGUgc3BhcmsgYW5pbWF0aW9uIGFuZCBzaG93IHBvc3QtdHVybiBVSS5cbiAgICAgICAgc2VuZEJyaWRnZVJlc3VsdFJlZi5jdXJyZW50KCk7XG5cbiAgICAgICAgLy8gQXV0by1oaWRlIHR1bmdzdGVuIHBhbmVsIGNvbnRlbnQgYXQgdHVybiBlbmQgKGFudC1vbmx5KSwgYnV0IGtlZXBcbiAgICAgICAgLy8gdHVuZ3N0ZW5BY3RpdmVTZXNzaW9uIHNldCBzbyB0aGUgcGlsbCBzdGF5cyBpbiB0aGUgZm9vdGVyIGFuZCB0aGUgdXNlclxuICAgICAgICAvLyBjYW4gcmVvcGVuIHRoZSBwYW5lbC4gQmFja2dyb3VuZCB0bXV4IHRhc2tzIChlLmcuIC9odW50ZXIpIHJ1biBmb3JcbiAgICAgICAgLy8gbWludXRlcyDigJQgd2lwaW5nIHRoZSBzZXNzaW9uIG1hZGUgdGhlIHBpbGwgZGlzYXBwZWFyIGVudGlyZWx5LCBmb3JjaW5nXG4gICAgICAgIC8vIHRoZSB1c2VyIHRvIHJlLWludm9rZSBUbXV4IGp1c3QgdG8gcGVlay4gU2tpcCBvbiBhYm9ydCBzbyB0aGUgcGFuZWxcbiAgICAgICAgLy8gc3RheXMgb3BlbiBmb3IgaW5zcGVjdGlvbiAobWF0Y2hlcyB0aGUgdHVybi1kdXJhdGlvbiBndWFyZCBiZWxvdykuXG5cbiAgICAgICAgLy8gQ2FwdHVyZSBidWRnZXQgaW5mbyBiZWZvcmUgY2xlYXJpbmcgKGFudC1vbmx5KVxuICAgICAgICBsZXQgYnVkZ2V0SW5mbzoge1xuICAgICAgICAgIHRva2VuczogbnVtYmVyO1xuICAgICAgICAgIGxpbWl0OiBudW1iZXI7XG4gICAgICAgICAgbnVkZ2VzOiBudW1iZXI7XG4gICAgICAgIH0gfCB1bmRlZmluZWQ7XG4gICAgICAgIGlmIChmZWF0dXJlKCdUT0tFTl9CVURHRVQnKSkge1xuICAgICAgICAgIGlmIChnZXRDdXJyZW50VHVyblRva2VuQnVkZ2V0KCkgIT09IG51bGwgJiYgZ2V0Q3VycmVudFR1cm5Ub2tlbkJ1ZGdldCgpISA+IDAgJiYgIWFib3J0Q29udHJvbGxlci5zaWduYWwuYWJvcnRlZCkge1xuICAgICAgICAgICAgYnVkZ2V0SW5mbyA9IHtcbiAgICAgICAgICAgICAgdG9rZW5zOiBnZXRUdXJuT3V0cHV0VG9rZW5zKCksXG4gICAgICAgICAgICAgIGxpbWl0OiBnZXRDdXJyZW50VHVyblRva2VuQnVkZ2V0KCkhLFxuICAgICAgICAgICAgICBudWRnZXM6IGdldEJ1ZGdldENvbnRpbnVhdGlvbkNvdW50KClcbiAgICAgICAgICAgIH07XG4gICAgICAgICAgfVxuICAgICAgICAgIHNuYXBzaG90T3V0cHV0VG9rZW5zRm9yVHVybihudWxsKTtcbiAgICAgICAgfVxuXG4gICAgICAgIC8vIEFkZCB0dXJuIGR1cmF0aW9uIG1lc3NhZ2UgZm9yIHR1cm5zIGxvbmdlciB0aGFuIDMwcyBvciB3aXRoIGEgYnVkZ2V0XG4gICAgICAgIC8vIFNraXAgaWYgdXNlciBhYm9ydGVkIG9yIGlmIGluIGxvb3AgbW9kZSAodG9vIG5vaXN5IGJldHdlZW4gdGlja3MpXG4gICAgICAgIC8vIERlZmVyIGlmIHN3YXJtIHRlYW1tYXRlcyBhcmUgc3RpbGwgcnVubmluZyAoc2hvdyB3aGVuIHRoZXkgZmluaXNoKVxuICAgICAgICBjb25zdCB0dXJuRHVyYXRpb25NcyA9IERhdGUubm93KCkgLSBsb2FkaW5nU3RhcnRUaW1lUmVmLmN1cnJlbnQgLSB0b3RhbFBhdXNlZE1zUmVmLmN1cnJlbnQ7XG4gICAgICAgIGlmICgodHVybkR1cmF0aW9uTXMgPiAzMDAwMCB8fCBidWRnZXRJbmZvICE9PSB1bmRlZmluZWQpICYmICFhYm9ydENvbnRyb2xsZXIuc2lnbmFsLmFib3J0ZWQgJiYgIXByb2FjdGl2ZUFjdGl2ZSkge1xuICAgICAgICAgIGNvbnN0IGhhc1J1bm5pbmdTd2FybUFnZW50cyA9IGdldEFsbEluUHJvY2Vzc1RlYW1tYXRlVGFza3Moc3RvcmUuZ2V0U3RhdGUoKS50YXNrcykuc29tZSh0ID0+IHQuc3RhdHVzID09PSAncnVubmluZycpO1xuICAgICAgICAgIGlmIChoYXNSdW5uaW5nU3dhcm1BZ2VudHMpIHtcbiAgICAgICAgICAgIC8vIE9ubHkgcmVjb3JkIHN0YXJ0IHRpbWUgb24gdGhlIGZpcnN0IGRlZmVycmVkIHR1cm5cbiAgICAgICAgICAgIGlmIChzd2FybVN0YXJ0VGltZVJlZi5jdXJyZW50ID09PSBudWxsKSB7XG4gICAgICAgICAgICAgIHN3YXJtU3RhcnRUaW1lUmVmLmN1cnJlbnQgPSBsb2FkaW5nU3RhcnRUaW1lUmVmLmN1cnJlbnQ7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICAvLyBBbHdheXMgdXBkYXRlIGJ1ZGdldCDigJQgbGF0ZXIgdHVybnMgbWF5IGNhcnJ5IHRoZSBhY3R1YWwgYnVkZ2V0XG4gICAgICAgICAgICBpZiAoYnVkZ2V0SW5mbykge1xuICAgICAgICAgICAgICBzd2FybUJ1ZGdldEluZm9SZWYuY3VycmVudCA9IGJ1ZGdldEluZm87XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICAgIHNldE1lc3NhZ2VzKHByZXYgPT4gWy4uLnByZXYsIGNyZWF0ZVR1cm5EdXJhdGlvbk1lc3NhZ2UodHVybkR1cmF0aW9uTXMsIGJ1ZGdldEluZm8sIGNvdW50KHByZXYsIGlzTG9nZ2FibGVNZXNzYWdlKSldKTtcbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgICAgLy8gQ2xlYXIgdGhlIGNvbnRyb2xsZXIgc28gQ2FuY2VsUmVxdWVzdEhhbmRsZXIncyBjYW5DYW5jZWxSdW5uaW5nVGFza1xuICAgICAgICAvLyByZWFkcyBmYWxzZSBhdCB0aGUgaWRsZSBwcm9tcHQuIFdpdGhvdXQgdGhpcywgdGhlIHN0YWxlIG5vbi1hYm9ydGVkXG4gICAgICAgIC8vIGNvbnRyb2xsZXIgbWFrZXMgY3RybCtjIGZpcmUgb25DYW5jZWwoKSAoYWJvcnRpbmcgbm90aGluZykgaW5zdGVhZCBvZlxuICAgICAgICAvLyBwcm9wYWdhdGluZyB0byB0aGUgZG91YmxlLXByZXNzIGV4aXQgZmxvdy5cbiAgICAgICAgc2V0QWJvcnRDb250cm9sbGVyKG51bGwpO1xuICAgICAgfVxuXG4gICAgICAvLyBBdXRvLXJlc3RvcmU6IGlmIHRoZSB1c2VyIGludGVycnVwdGVkIGJlZm9yZSBhbnkgbWVhbmluZ2Z1bCByZXNwb25zZVxuICAgICAgLy8gYXJyaXZlZCwgcmV3aW5kIHRoZSBjb252ZXJzYXRpb24gYW5kIHJlc3RvcmUgdGhlaXIgcHJvbXB0IOKAlCBzYW1lIGFzXG4gICAgICAvLyBvcGVuaW5nIHRoZSBtZXNzYWdlIHNlbGVjdG9yIGFuZCBwaWNraW5nIHRoZSBsYXN0IG1lc3NhZ2UuXG4gICAgICAvLyBUaGlzIHJ1bnMgT1VUU0lERSB0aGUgcXVlcnlHdWFyZC5lbmQoKSBjaGVjayBiZWNhdXNlIG9uQ2FuY2VsIGNhbGxzXG4gICAgICAvLyBmb3JjZUVuZCgpLCB3aGljaCBidW1wcyB0aGUgZ2VuZXJhdGlvbiBzbyBlbmQoKSByZXR1cm5zIGZhbHNlIGFib3ZlLlxuICAgICAgLy8gR3VhcmRzOiByZWFzb24gPT09ICd1c2VyLWNhbmNlbCcgKG9uQ2FuY2VsL0VzYzsgcHJvZ3JhbW1hdGljIGFib3J0c1xuICAgICAgLy8gdXNlICdiYWNrZ3JvdW5kJy8naW50ZXJydXB0JyBhbmQgbXVzdCBub3QgcmV3aW5kIOKAlCBub3RlIGFib3J0KCkgd2l0aFxuICAgICAgLy8gbm8gYXJncyBzZXRzIHJlYXNvbiB0byBhIERPTUV4Y2VwdGlvbiwgbm90IHVuZGVmaW5lZCksICFpc0FjdGl2ZSAobm9cbiAgICAgIC8vIG5ld2VyIHF1ZXJ5IHN0YXJ0ZWQg4oCUIGNhbmNlbCtyZXN1Ym1pdCByYWNlKSwgZW1wdHkgaW5wdXQgKGRvbid0XG4gICAgICAvLyBjbG9iYmVyIHRleHQgdHlwZWQgZHVyaW5nIGxvYWRpbmcpLCBubyBxdWV1ZWQgY29tbWFuZHMgKHVzZXIgcXVldWVkXG4gICAgICAvLyBCIHdoaWxlIEEgd2FzIGxvYWRpbmcg4oaSIHRoZXkndmUgbW92ZWQgb24sIGRvbid0IHJlc3RvcmUgQTsgYWxzb1xuICAgICAgLy8gYXZvaWRzIHJlbW92ZUxhc3RGcm9tSGlzdG9yeSByZW1vdmluZyBCJ3MgZW50cnkgaW5zdGVhZCBvZiBBJ3MpLFxuICAgICAgLy8gbm90IHZpZXdpbmcgYSB0ZWFtbWF0ZSAobWVzc2FnZXNSZWYgaXMgdGhlIG1haW4gY29udmVyc2F0aW9uIOKAlCB0aGVcbiAgICAgIC8vIG9sZCBVcC1hcnJvdyBxdWljay1yZXN0b3JlIGhhZCB0aGlzIGd1YXJkLCBwcmVzZXJ2ZSBpdCkuXG4gICAgICBpZiAoYWJvcnRDb250cm9sbGVyLnNpZ25hbC5yZWFzb24gPT09ICd1c2VyLWNhbmNlbCcgJiYgIXF1ZXJ5R3VhcmQuaXNBY3RpdmUgJiYgaW5wdXRWYWx1ZVJlZi5jdXJyZW50ID09PSAnJyAmJiBnZXRDb21tYW5kUXVldWVMZW5ndGgoKSA9PT0gMCAmJiAhc3RvcmUuZ2V0U3RhdGUoKS52aWV3aW5nQWdlbnRUYXNrSWQpIHtcbiAgICAgICAgY29uc3QgbXNncyA9IG1lc3NhZ2VzUmVmLmN1cnJlbnQ7XG4gICAgICAgIGNvbnN0IGxhc3RVc2VyTXNnID0gbXNncy5maW5kTGFzdChzZWxlY3RhYmxlVXNlck1lc3NhZ2VzRmlsdGVyKTtcbiAgICAgICAgaWYgKGxhc3RVc2VyTXNnKSB7XG4gICAgICAgICAgY29uc3QgaWR4ID0gbXNncy5sYXN0SW5kZXhPZihsYXN0VXNlck1zZyk7XG4gICAgICAgICAgaWYgKG1lc3NhZ2VzQWZ0ZXJBcmVPbmx5U3ludGhldGljKG1zZ3MsIGlkeCkpIHtcbiAgICAgICAgICAgIC8vIFRoZSBzdWJtaXQgaXMgYmVpbmcgdW5kb25lIOKAlCB1bmRvIGl0cyBoaXN0b3J5IGVudHJ5IHRvbyxcbiAgICAgICAgICAgIC8vIG90aGVyd2lzZSBVcC1hcnJvdyBzaG93cyB0aGUgcmVzdG9yZWQgdGV4dCB0d2ljZS5cbiAgICAgICAgICAgIHJlbW92ZUxhc3RGcm9tSGlzdG9yeSgpO1xuICAgICAgICAgICAgcmVzdG9yZU1lc3NhZ2VTeW5jUmVmLmN1cnJlbnQobGFzdFVzZXJNc2cpO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgfSwgW29uUXVlcnlJbXBsLCBzZXRBcHBTdGF0ZSwgcmVzZXRMb2FkaW5nU3RhdGUsIHF1ZXJ5R3VhcmQsIG1yT25CZWZvcmVRdWVyeSwgbXJPblR1cm5Db21wbGV0ZV0pO1xuXG4gIC8vIEhhbmRsZSBpbml0aWFsIG1lc3NhZ2UgKGZyb20gQ0xJIGFyZ3Mgb3IgcGxhbiBtb2RlIGV4aXQgd2l0aCBjb250ZXh0IGNsZWFyKVxuICAvLyBUaGlzIGVmZmVjdCBydW5zIHdoZW4gaXNMb2FkaW5nIGJlY29tZXMgZmFsc2UgYW5kIHRoZXJlJ3MgYSBwZW5kaW5nIG1lc3NhZ2VcbiAgY29uc3QgaW5pdGlhbE1lc3NhZ2VSZWYgPSB1c2VSZWYoZmFsc2UpO1xuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGNvbnN0IHBlbmRpbmcgPSBpbml0aWFsTWVzc2FnZTtcbiAgICBpZiAoIXBlbmRpbmcgfHwgaXNMb2FkaW5nIHx8IGluaXRpYWxNZXNzYWdlUmVmLmN1cnJlbnQpIHJldHVybjtcblxuICAgIC8vIE1hcmsgYXMgcHJvY2Vzc2luZyB0byBwcmV2ZW50IHJlLWVudHJ5XG4gICAgaW5pdGlhbE1lc3NhZ2VSZWYuY3VycmVudCA9IHRydWU7XG4gICAgYXN5bmMgZnVuY3Rpb24gcHJvY2Vzc0luaXRpYWxNZXNzYWdlKGluaXRpYWxNc2c6IE5vbk51bGxhYmxlPHR5cGVvZiBwZW5kaW5nPikge1xuICAgICAgLy8gQ2xlYXIgY29udGV4dCBpZiByZXF1ZXN0ZWQgKHBsYW4gbW9kZSBleGl0KVxuICAgICAgaWYgKGluaXRpYWxNc2cuY2xlYXJDb250ZXh0KSB7XG4gICAgICAgIC8vIFByZXNlcnZlIHRoZSBwbGFuIHNsdWcgYmVmb3JlIGNsZWFyaW5nIGNvbnRleHQsIHNvIHRoZSBuZXcgc2Vzc2lvblxuICAgICAgICAvLyBjYW4gYWNjZXNzIHRoZSBzYW1lIHBsYW4gZmlsZSBhZnRlciByZWdlbmVyYXRlU2Vzc2lvbklkKClcbiAgICAgICAgY29uc3Qgb2xkUGxhblNsdWcgPSBpbml0aWFsTXNnLm1lc3NhZ2UucGxhbkNvbnRlbnQgPyBnZXRQbGFuU2x1ZygpIDogdW5kZWZpbmVkO1xuICAgICAgICBjb25zdCB7XG4gICAgICAgICAgY2xlYXJDb252ZXJzYXRpb25cbiAgICAgICAgfSA9IGF3YWl0IGltcG9ydCgnLi4vY29tbWFuZHMvY2xlYXIvY29udmVyc2F0aW9uLmpzJyk7XG4gICAgICAgIGF3YWl0IGNsZWFyQ29udmVyc2F0aW9uKHtcbiAgICAgICAgICBzZXRNZXNzYWdlcyxcbiAgICAgICAgICByZWFkRmlsZVN0YXRlOiByZWFkRmlsZVN0YXRlLmN1cnJlbnQsXG4gICAgICAgICAgZGlzY292ZXJlZFNraWxsTmFtZXM6IGRpc2NvdmVyZWRTa2lsbE5hbWVzUmVmLmN1cnJlbnQsXG4gICAgICAgICAgbG9hZGVkTmVzdGVkTWVtb3J5UGF0aHM6IGxvYWRlZE5lc3RlZE1lbW9yeVBhdGhzUmVmLmN1cnJlbnQsXG4gICAgICAgICAgZ2V0QXBwU3RhdGU6ICgpID0+IHN0b3JlLmdldFN0YXRlKCksXG4gICAgICAgICAgc2V0QXBwU3RhdGUsXG4gICAgICAgICAgc2V0Q29udmVyc2F0aW9uSWRcbiAgICAgICAgfSk7XG4gICAgICAgIGhhaWt1VGl0bGVBdHRlbXB0ZWRSZWYuY3VycmVudCA9IGZhbHNlO1xuICAgICAgICBzZXRIYWlrdVRpdGxlKHVuZGVmaW5lZCk7XG4gICAgICAgIGJhc2hUb29scy5jdXJyZW50LmNsZWFyKCk7XG4gICAgICAgIGJhc2hUb29sc1Byb2Nlc3NlZElkeC5jdXJyZW50ID0gMDtcblxuICAgICAgICAvLyBSZXN0b3JlIHRoZSBwbGFuIHNsdWcgZm9yIHRoZSBuZXcgc2Vzc2lvbiBzbyBnZXRQbGFuKCkgZmluZHMgdGhlIGZpbGVcbiAgICAgICAgaWYgKG9sZFBsYW5TbHVnKSB7XG4gICAgICAgICAgc2V0UGxhblNsdWcoZ2V0U2Vzc2lvbklkKCksIG9sZFBsYW5TbHVnKTtcbiAgICAgICAgfVxuICAgICAgfVxuXG4gICAgICAvLyBBdG9taWNhbGx5OiBjbGVhciBpbml0aWFsIG1lc3NhZ2UsIHNldCBwZXJtaXNzaW9uIG1vZGUgYW5kIHJ1bGVzLCBhbmQgc3RvcmUgcGxhbiBmb3IgdmVyaWZpY2F0aW9uXG4gICAgICBjb25zdCBzaG91bGRTdG9yZVBsYW5Gb3JWZXJpZmljYXRpb24gPSBmYWxzZTtcbiAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4ge1xuICAgICAgICAvLyBCdWlsZCBhbmQgYXBwbHkgcGVybWlzc2lvbiB1cGRhdGVzIChtb2RlICsgYWxsb3dlZFByb21wdHMgcnVsZXMpXG4gICAgICAgIGxldCB1cGRhdGVkVG9vbFBlcm1pc3Npb25Db250ZXh0ID0gaW5pdGlhbE1zZy5tb2RlID8gYXBwbHlQZXJtaXNzaW9uVXBkYXRlcyhwcmV2LnRvb2xQZXJtaXNzaW9uQ29udGV4dCwgYnVpbGRQZXJtaXNzaW9uVXBkYXRlcyhpbml0aWFsTXNnLm1vZGUsIGluaXRpYWxNc2cuYWxsb3dlZFByb21wdHMpKSA6IHByZXYudG9vbFBlcm1pc3Npb25Db250ZXh0O1xuICAgICAgICAvLyBGb3IgYXV0bywgb3ZlcnJpZGUgdGhlIG1vZGUgKGJ1aWxkUGVybWlzc2lvblVwZGF0ZXMgbWFwc1xuICAgICAgICAvLyBpdCB0byAnZGVmYXVsdCcgdmlhIHRvRXh0ZXJuYWxQZXJtaXNzaW9uTW9kZSkgYW5kIHN0cmlwIGRhbmdlcm91cyBydWxlc1xuICAgICAgICBpZiAoZmVhdHVyZSgnVFJBTlNDUklQVF9DTEFTU0lGSUVSJykgJiYgaW5pdGlhbE1zZy5tb2RlID09PSAnYXV0bycpIHtcbiAgICAgICAgICB1cGRhdGVkVG9vbFBlcm1pc3Npb25Db250ZXh0ID0gc3RyaXBEYW5nZXJvdXNQZXJtaXNzaW9uc0ZvckF1dG9Nb2RlKHtcbiAgICAgICAgICAgIC4uLnVwZGF0ZWRUb29sUGVybWlzc2lvbkNvbnRleHQsXG4gICAgICAgICAgICBtb2RlOiAnYXV0bycsXG4gICAgICAgICAgICBwcmVQbGFuTW9kZTogdW5kZWZpbmVkXG4gICAgICAgICAgfSk7XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuIHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIGluaXRpYWxNZXNzYWdlOiBudWxsLFxuICAgICAgICAgIHRvb2xQZXJtaXNzaW9uQ29udGV4dDogdXBkYXRlZFRvb2xQZXJtaXNzaW9uQ29udGV4dCxcbiAgICAgICAgICAuLi4oc2hvdWxkU3RvcmVQbGFuRm9yVmVyaWZpY2F0aW9uICYmIHtcbiAgICAgICAgICAgIHBlbmRpbmdQbGFuVmVyaWZpY2F0aW9uOiB7XG4gICAgICAgICAgICAgIHBsYW46IGluaXRpYWxNc2cubWVzc2FnZS5wbGFuQ29udGVudCEsXG4gICAgICAgICAgICAgIHZlcmlmaWNhdGlvblN0YXJ0ZWQ6IGZhbHNlLFxuICAgICAgICAgICAgICB2ZXJpZmljYXRpb25Db21wbGV0ZWQ6IGZhbHNlXG4gICAgICAgICAgICB9XG4gICAgICAgICAgfSlcbiAgICAgICAgfTtcbiAgICAgIH0pO1xuXG4gICAgICAvLyBDcmVhdGUgZmlsZSBoaXN0b3J5IHNuYXBzaG90IGZvciBjb2RlIHJld2luZFxuICAgICAgaWYgKGZpbGVIaXN0b3J5RW5hYmxlZCgpKSB7XG4gICAgICAgIHZvaWQgZmlsZUhpc3RvcnlNYWtlU25hcHNob3QoKHVwZGF0ZXI6IChwcmV2OiBGaWxlSGlzdG9yeVN0YXRlKSA9PiBGaWxlSGlzdG9yeVN0YXRlKSA9PiB7XG4gICAgICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiAoe1xuICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgIGZpbGVIaXN0b3J5OiB1cGRhdGVyKHByZXYuZmlsZUhpc3RvcnkpXG4gICAgICAgICAgfSkpO1xuICAgICAgICB9LCBpbml0aWFsTXNnLm1lc3NhZ2UudXVpZCk7XG4gICAgICB9XG5cbiAgICAgIC8vIEVuc3VyZSBTZXNzaW9uU3RhcnQgaG9vayBjb250ZXh0IGlzIGF2YWlsYWJsZSBiZWZvcmUgdGhlIGZpcnN0IEFQSVxuICAgICAgLy8gY2FsbC4gb25TdWJtaXQgY2FsbHMgdGhpcyBpbnRlcm5hbGx5IGJ1dCB0aGUgb25RdWVyeSBwYXRoIGJlbG93XG4gICAgICAvLyBieXBhc3NlcyBvblN1Ym1pdCDigJQgaG9pc3QgaGVyZSBzbyBib3RoIHBhdGhzIHNlZSBob29rIG1lc3NhZ2VzLlxuICAgICAgYXdhaXQgYXdhaXRQZW5kaW5nSG9va3MoKTtcblxuICAgICAgLy8gUm91dGUgYWxsIGluaXRpYWwgcHJvbXB0cyB0aHJvdWdoIG9uU3VibWl0IHRvIGVuc3VyZSBVc2VyUHJvbXB0U3VibWl0IGhvb2tzIGZpcmVcbiAgICAgIC8vIFRPRE86IFNpbXBsaWZ5IGJ5IGFsd2F5cyByb3V0aW5nIHRocm91Z2ggb25TdWJtaXQgb25jZSBpdCBzdXBwb3J0c1xuICAgICAgLy8gQ29udGVudEJsb2NrUGFyYW0gYXJyYXlzIChpbWFnZXMpIGFzIGlucHV0XG4gICAgICBjb25zdCBjb250ZW50ID0gaW5pdGlhbE1zZy5tZXNzYWdlLm1lc3NhZ2UuY29udGVudDtcblxuICAgICAgLy8gUm91dGUgYWxsIHN0cmluZyBjb250ZW50IHRocm91Z2ggb25TdWJtaXQgdG8gZW5zdXJlIGhvb2tzIGZpcmVcbiAgICAgIC8vIEZvciBjb21wbGV4IGNvbnRlbnQgKGltYWdlcywgZXRjLiksIGZhbGwgYmFjayB0byBkaXJlY3Qgb25RdWVyeVxuICAgICAgLy8gUGxhbiBtZXNzYWdlcyBieXBhc3Mgb25TdWJtaXQgdG8gcHJlc2VydmUgcGxhbkNvbnRlbnQgbWV0YWRhdGEgZm9yIHJlbmRlcmluZ1xuICAgICAgaWYgKHR5cGVvZiBjb250ZW50ID09PSAnc3RyaW5nJyAmJiAhaW5pdGlhbE1zZy5tZXNzYWdlLnBsYW5Db250ZW50KSB7XG4gICAgICAgIC8vIFJvdXRlIHRocm91Z2ggb25TdWJtaXQgZm9yIHByb3BlciBwcm9jZXNzaW5nIGluY2x1ZGluZyBVc2VyUHJvbXB0U3VibWl0IGhvb2tzXG4gICAgICAgIHZvaWQgb25TdWJtaXQoY29udGVudCwge1xuICAgICAgICAgIHNldEN1cnNvck9mZnNldDogKCkgPT4ge30sXG4gICAgICAgICAgY2xlYXJCdWZmZXI6ICgpID0+IHt9LFxuICAgICAgICAgIHJlc2V0SGlzdG9yeTogKCkgPT4ge31cbiAgICAgICAgfSk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICAvLyBQbGFuIG1lc3NhZ2VzIG9yIGNvbXBsZXggY29udGVudCAoaW1hZ2VzLCBldGMuKSAtIHNlbmQgZGlyZWN0bHkgdG8gbW9kZWxcbiAgICAgICAgLy8gUGxhbiBtZXNzYWdlcyB1c2Ugb25RdWVyeSB0byBwcmVzZXJ2ZSBwbGFuQ29udGVudCBtZXRhZGF0YSBmb3IgcmVuZGVyaW5nXG4gICAgICAgIC8vIFRPRE86IE9uY2Ugb25TdWJtaXQgc3VwcG9ydHMgQ29udGVudEJsb2NrUGFyYW0gYXJyYXlzLCByZW1vdmUgdGhpcyBicmFuY2hcbiAgICAgICAgY29uc3QgbmV3QWJvcnRDb250cm9sbGVyID0gY3JlYXRlQWJvcnRDb250cm9sbGVyKCk7XG4gICAgICAgIHNldEFib3J0Q29udHJvbGxlcihuZXdBYm9ydENvbnRyb2xsZXIpO1xuICAgICAgICB2b2lkIG9uUXVlcnkoW2luaXRpYWxNc2cubWVzc2FnZV0sIG5ld0Fib3J0Q29udHJvbGxlciwgdHJ1ZSxcbiAgICAgICAgLy8gc2hvdWxkUXVlcnlcbiAgICAgICAgW10sXG4gICAgICAgIC8vIGFkZGl0aW9uYWxBbGxvd2VkVG9vbHNcbiAgICAgICAgbWFpbkxvb3BNb2RlbCk7XG4gICAgICB9XG5cbiAgICAgIC8vIFJlc2V0IHJlZiBhZnRlciBhIGRlbGF5IHRvIGFsbG93IG5ldyBpbml0aWFsIG1lc3NhZ2VzXG4gICAgICBzZXRUaW1lb3V0KHJlZiA9PiB7XG4gICAgICAgIHJlZi5jdXJyZW50ID0gZmFsc2U7XG4gICAgICB9LCAxMDAsIGluaXRpYWxNZXNzYWdlUmVmKTtcbiAgICB9XG4gICAgdm9pZCBwcm9jZXNzSW5pdGlhbE1lc3NhZ2UocGVuZGluZyk7XG4gIH0sIFtpbml0aWFsTWVzc2FnZSwgaXNMb2FkaW5nLCBzZXRNZXNzYWdlcywgc2V0QXBwU3RhdGUsIG9uUXVlcnksIG1haW5Mb29wTW9kZWwsIHRvb2xzXSk7XG4gIGNvbnN0IG9uU3VibWl0ID0gdXNlQ2FsbGJhY2soYXN5bmMgKGlucHV0OiBzdHJpbmcsIGhlbHBlcnM6IFByb21wdElucHV0SGVscGVycywgc3BlY3VsYXRpb25BY2NlcHQ/OiB7XG4gICAgc3RhdGU6IEFjdGl2ZVNwZWN1bGF0aW9uU3RhdGU7XG4gICAgc3BlY3VsYXRpb25TZXNzaW9uVGltZVNhdmVkTXM6IG51bWJlcjtcbiAgICBzZXRBcHBTdGF0ZTogU2V0QXBwU3RhdGU7XG4gIH0sIG9wdGlvbnM/OiB7XG4gICAgZnJvbUtleWJpbmRpbmc/OiBib29sZWFuO1xuICB9KSA9PiB7XG4gICAgLy8gUmUtcGluIHNjcm9sbCB0byBib3R0b20gb24gc3VibWl0IHNvIHRoZSB1c2VyIGFsd2F5cyBzZWVzIHRoZSBuZXdcbiAgICAvLyBleGNoYW5nZSAobWF0Y2hlcyBPcGVuQ29kZSdzIGF1dG8tc2Nyb2xsIGJlaGF2aW9yKS5cbiAgICByZXBpblNjcm9sbCgpO1xuXG4gICAgLy8gUmVzdW1lIGxvb3AgbW9kZSBpZiBwYXVzZWRcbiAgICBpZiAoZmVhdHVyZSgnUFJPQUNUSVZFJykgfHwgZmVhdHVyZSgnS0FJUk9TJykpIHtcbiAgICAgIHByb2FjdGl2ZU1vZHVsZT8ucmVzdW1lUHJvYWN0aXZlKCk7XG4gICAgfVxuXG4gICAgLy8gSGFuZGxlIGltbWVkaWF0ZSBjb21tYW5kcyAtIHRoZXNlIGJ5cGFzcyB0aGUgcXVldWUgYW5kIGV4ZWN1dGUgcmlnaHQgYXdheVxuICAgIC8vIGV2ZW4gd2hpbGUgQ2xhdWRlIGlzIHByb2Nlc3NpbmcuIENvbW1hbmRzIG9wdC1pbiB2aWEgYGltbWVkaWF0ZTogdHJ1ZWAuXG4gICAgLy8gQ29tbWFuZHMgdHJpZ2dlcmVkIHZpYSBrZXliaW5kaW5ncyBhcmUgYWx3YXlzIHRyZWF0ZWQgYXMgaW1tZWRpYXRlLlxuICAgIGlmICghc3BlY3VsYXRpb25BY2NlcHQgJiYgaW5wdXQudHJpbSgpLnN0YXJ0c1dpdGgoJy8nKSkge1xuICAgICAgLy8gRXhwYW5kIFtQYXN0ZWQgdGV4dCAjTl0gcmVmcyBzbyBpbW1lZGlhdGUgY29tbWFuZHMgKGUuZy4gL2J0dykgcmVjZWl2ZVxuICAgICAgLy8gdGhlIHBhc3RlZCBjb250ZW50LCBub3QgdGhlIHBsYWNlaG9sZGVyLiBUaGUgbm9uLWltbWVkaWF0ZSBwYXRoIGdldHNcbiAgICAgIC8vIHRoaXMgZXhwYW5zaW9uIGxhdGVyIGluIGhhbmRsZVByb21wdFN1Ym1pdC5cbiAgICAgIGNvbnN0IHRyaW1tZWRJbnB1dCA9IGV4cGFuZFBhc3RlZFRleHRSZWZzKGlucHV0LCBwYXN0ZWRDb250ZW50cykudHJpbSgpO1xuICAgICAgY29uc3Qgc3BhY2VJbmRleCA9IHRyaW1tZWRJbnB1dC5pbmRleE9mKCcgJyk7XG4gICAgICBjb25zdCBjb21tYW5kTmFtZSA9IHNwYWNlSW5kZXggPT09IC0xID8gdHJpbW1lZElucHV0LnNsaWNlKDEpIDogdHJpbW1lZElucHV0LnNsaWNlKDEsIHNwYWNlSW5kZXgpO1xuICAgICAgY29uc3QgY29tbWFuZEFyZ3MgPSBzcGFjZUluZGV4ID09PSAtMSA/ICcnIDogdHJpbW1lZElucHV0LnNsaWNlKHNwYWNlSW5kZXggKyAxKS50cmltKCk7XG5cbiAgICAgIC8vIEZpbmQgbWF0Y2hpbmcgY29tbWFuZCAtIHRyZWF0IGFzIGltbWVkaWF0ZSBpZjpcbiAgICAgIC8vIDEuIENvbW1hbmQgaGFzIGBpbW1lZGlhdGU6IHRydWVgLCBPUlxuICAgICAgLy8gMi4gQ29tbWFuZCB3YXMgdHJpZ2dlcmVkIHZpYSBrZXliaW5kaW5nIChmcm9tS2V5YmluZGluZyBvcHRpb24pXG4gICAgICBjb25zdCBtYXRjaGluZ0NvbW1hbmQgPSBjb21tYW5kcy5maW5kKGNtZCA9PiBpc0NvbW1hbmRFbmFibGVkKGNtZCkgJiYgKGNtZC5uYW1lID09PSBjb21tYW5kTmFtZSB8fCBjbWQuYWxpYXNlcz8uaW5jbHVkZXMoY29tbWFuZE5hbWUpIHx8IGdldENvbW1hbmROYW1lKGNtZCkgPT09IGNvbW1hbmROYW1lKSk7XG4gICAgICBpZiAobWF0Y2hpbmdDb21tYW5kPy5uYW1lID09PSAnY2xlYXInICYmIGlkbGVIaW50U2hvd25SZWYuY3VycmVudCkge1xuICAgICAgICBsb2dFdmVudCgndGVuZ3VfaWRsZV9yZXR1cm5fYWN0aW9uJywge1xuICAgICAgICAgIGFjdGlvbjogJ2hpbnRfY29udmVydGVkJyBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICAgIHZhcmlhbnQ6IGlkbGVIaW50U2hvd25SZWYuY3VycmVudCBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICAgIGlkbGVNaW51dGVzOiBNYXRoLnJvdW5kKChEYXRlLm5vdygpIC0gbGFzdFF1ZXJ5Q29tcGxldGlvblRpbWVSZWYuY3VycmVudCkgLyA2MF8wMDApLFxuICAgICAgICAgIG1lc3NhZ2VDb3VudDogbWVzc2FnZXNSZWYuY3VycmVudC5sZW5ndGgsXG4gICAgICAgICAgdG90YWxJbnB1dFRva2VuczogZ2V0VG90YWxJbnB1dFRva2VucygpXG4gICAgICAgIH0pO1xuICAgICAgICBpZGxlSGludFNob3duUmVmLmN1cnJlbnQgPSBmYWxzZTtcbiAgICAgIH1cbiAgICAgIGNvbnN0IHNob3VsZFRyZWF0QXNJbW1lZGlhdGUgPSBxdWVyeUd1YXJkLmlzQWN0aXZlICYmIChtYXRjaGluZ0NvbW1hbmQ/LmltbWVkaWF0ZSB8fCBvcHRpb25zPy5mcm9tS2V5YmluZGluZyk7XG4gICAgICBpZiAobWF0Y2hpbmdDb21tYW5kICYmIHNob3VsZFRyZWF0QXNJbW1lZGlhdGUgJiYgbWF0Y2hpbmdDb21tYW5kLnR5cGUgPT09ICdsb2NhbC1qc3gnKSB7XG4gICAgICAgIC8vIE9ubHkgY2xlYXIgaW5wdXQgaWYgdGhlIHN1Ym1pdHRlZCB0ZXh0IG1hdGNoZXMgd2hhdCdzIGluIHRoZSBwcm9tcHQuXG4gICAgICAgIC8vIFdoZW4gYSBjb21tYW5kIGtleWJpbmRpbmcgZmlyZXMsIGlucHV0IGlzIFwiLzxjb21tYW5kPlwiIGJ1dCB0aGUgYWN0dWFsXG4gICAgICAgIC8vIGlucHV0IHZhbHVlIGlzIHRoZSB1c2VyJ3MgZXhpc3RpbmcgdGV4dCAtIGRvbid0IGNsZWFyIGl0IGluIHRoYXQgY2FzZS5cbiAgICAgICAgaWYgKGlucHV0LnRyaW0oKSA9PT0gaW5wdXRWYWx1ZVJlZi5jdXJyZW50LnRyaW0oKSkge1xuICAgICAgICAgIHNldElucHV0VmFsdWUoJycpO1xuICAgICAgICAgIGhlbHBlcnMuc2V0Q3Vyc29yT2Zmc2V0KDApO1xuICAgICAgICAgIGhlbHBlcnMuY2xlYXJCdWZmZXIoKTtcbiAgICAgICAgICBzZXRQYXN0ZWRDb250ZW50cyh7fSk7XG4gICAgICAgIH1cbiAgICAgICAgY29uc3QgcGFzdGVkVGV4dFJlZnMgPSBwYXJzZVJlZmVyZW5jZXMoaW5wdXQpLmZpbHRlcihyID0+IHBhc3RlZENvbnRlbnRzW3IuaWRdPy50eXBlID09PSAndGV4dCcpO1xuICAgICAgICBjb25zdCBwYXN0ZWRUZXh0Q291bnQgPSBwYXN0ZWRUZXh0UmVmcy5sZW5ndGg7XG4gICAgICAgIGNvbnN0IHBhc3RlZFRleHRCeXRlcyA9IHBhc3RlZFRleHRSZWZzLnJlZHVjZSgoc3VtLCByKSA9PiBzdW0gKyAocGFzdGVkQ29udGVudHNbci5pZF0/LmNvbnRlbnQubGVuZ3RoID8/IDApLCAwKTtcbiAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X3Bhc3RlX3RleHQnLCB7XG4gICAgICAgICAgcGFzdGVkVGV4dENvdW50LFxuICAgICAgICAgIHBhc3RlZFRleHRCeXRlc1xuICAgICAgICB9KTtcbiAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X2ltbWVkaWF0ZV9jb21tYW5kX2V4ZWN1dGVkJywge1xuICAgICAgICAgIGNvbW1hbmROYW1lOiBtYXRjaGluZ0NvbW1hbmQubmFtZSBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICAgIGZyb21LZXliaW5kaW5nOiBvcHRpb25zPy5mcm9tS2V5YmluZGluZyA/PyBmYWxzZVxuICAgICAgICB9KTtcblxuICAgICAgICAvLyBFeGVjdXRlIHRoZSBjb21tYW5kIGRpcmVjdGx5XG4gICAgICAgIGNvbnN0IGV4ZWN1dGVJbW1lZGlhdGVDb21tYW5kID0gYXN5bmMgKCk6IFByb21pc2U8dm9pZD4gPT4ge1xuICAgICAgICAgIGxldCBkb25lV2FzQ2FsbGVkID0gZmFsc2U7XG4gICAgICAgICAgY29uc3Qgb25Eb25lID0gKHJlc3VsdD86IHN0cmluZywgZG9uZU9wdGlvbnM/OiB7XG4gICAgICAgICAgICBkaXNwbGF5PzogQ29tbWFuZFJlc3VsdERpc3BsYXk7XG4gICAgICAgICAgICBtZXRhTWVzc2FnZXM/OiBzdHJpbmdbXTtcbiAgICAgICAgICB9KTogdm9pZCA9PiB7XG4gICAgICAgICAgICBkb25lV2FzQ2FsbGVkID0gdHJ1ZTtcbiAgICAgICAgICAgIHNldFRvb2xKU1goe1xuICAgICAgICAgICAgICBqc3g6IG51bGwsXG4gICAgICAgICAgICAgIHNob3VsZEhpZGVQcm9tcHRJbnB1dDogZmFsc2UsXG4gICAgICAgICAgICAgIGNsZWFyTG9jYWxKU1g6IHRydWVcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgICAgY29uc3QgbmV3TWVzc2FnZXM6IE1lc3NhZ2VUeXBlW10gPSBbXTtcbiAgICAgICAgICAgIGlmIChyZXN1bHQgJiYgZG9uZU9wdGlvbnM/LmRpc3BsYXkgIT09ICdza2lwJykge1xuICAgICAgICAgICAgICBhZGROb3RpZmljYXRpb24oe1xuICAgICAgICAgICAgICAgIGtleTogYGltbWVkaWF0ZS0ke21hdGNoaW5nQ29tbWFuZC5uYW1lfWAsXG4gICAgICAgICAgICAgICAgdGV4dDogcmVzdWx0LFxuICAgICAgICAgICAgICAgIHByaW9yaXR5OiAnaW1tZWRpYXRlJ1xuICAgICAgICAgICAgICB9KTtcbiAgICAgICAgICAgICAgLy8gSW4gZnVsbHNjcmVlbiB0aGUgY29tbWFuZCBqdXN0IHNob3dlZCBhcyBhIGNlbnRlcmVkIG1vZGFsXG4gICAgICAgICAgICAgIC8vIHBhbmUg4oCUIHRoZSBub3RpZmljYXRpb24gYWJvdmUgaXMgZW5vdWdoIGZlZWRiYWNrLiBBZGRpbmdcbiAgICAgICAgICAgICAgLy8gXCLina8gL2NvbmZpZ1wiICsgXCLijr8gZGlzbWlzc2VkXCIgdG8gdGhlIHRyYW5zY3JpcHQgaXMgY2x1dHRlclxuICAgICAgICAgICAgICAvLyAodGhvc2UgbWVzc2FnZXMgYXJlIHR5cGU6c3lzdGVtIHN1YnR5cGU6bG9jYWxfY29tbWFuZCDigJRcbiAgICAgICAgICAgICAgLy8gdXNlci12aXNpYmxlIGJ1dCBOT1Qgc2VudCB0byB0aGUgbW9kZWwsIHNvIHNraXBwaW5nIHRoZW1cbiAgICAgICAgICAgICAgLy8gZG9lc24ndCBjaGFuZ2UgbW9kZWwgY29udGV4dCkuIE91dHNpZGUgZnVsbHNjcmVlbiB0aGVcbiAgICAgICAgICAgICAgLy8gdHJhbnNjcmlwdCBlbnRyeSBzdGF5cyBzbyBzY3JvbGxiYWNrIHNob3dzIHdoYXQgcmFuLlxuICAgICAgICAgICAgICBpZiAoIWlzRnVsbHNjcmVlbkVudkVuYWJsZWQoKSkge1xuICAgICAgICAgICAgICAgIG5ld01lc3NhZ2VzLnB1c2goY3JlYXRlQ29tbWFuZElucHV0TWVzc2FnZShmb3JtYXRDb21tYW5kSW5wdXRUYWdzKGdldENvbW1hbmROYW1lKG1hdGNoaW5nQ29tbWFuZCksIGNvbW1hbmRBcmdzKSksIGNyZWF0ZUNvbW1hbmRJbnB1dE1lc3NhZ2UoYDwke0xPQ0FMX0NPTU1BTkRfU1RET1VUX1RBR30+JHtlc2NhcGVYbWwocmVzdWx0KX08LyR7TE9DQUxfQ09NTUFORF9TVERPVVRfVEFHfT5gKSk7XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIC8vIEluamVjdCBtZXRhIG1lc3NhZ2VzIChtb2RlbC12aXNpYmxlLCB1c2VyLWhpZGRlbikgaW50byB0aGUgdHJhbnNjcmlwdFxuICAgICAgICAgICAgaWYgKGRvbmVPcHRpb25zPy5tZXRhTWVzc2FnZXM/Lmxlbmd0aCkge1xuICAgICAgICAgICAgICBuZXdNZXNzYWdlcy5wdXNoKC4uLmRvbmVPcHRpb25zLm1ldGFNZXNzYWdlcy5tYXAoY29udGVudCA9PiBjcmVhdGVVc2VyTWVzc2FnZSh7XG4gICAgICAgICAgICAgICAgY29udGVudCxcbiAgICAgICAgICAgICAgICBpc01ldGE6IHRydWVcbiAgICAgICAgICAgICAgfSkpKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGlmIChuZXdNZXNzYWdlcy5sZW5ndGgpIHtcbiAgICAgICAgICAgICAgc2V0TWVzc2FnZXMocHJldiA9PiBbLi4ucHJldiwgLi4ubmV3TWVzc2FnZXNdKTtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIC8vIFJlc3RvcmUgc3Rhc2hlZCBwcm9tcHQgYWZ0ZXIgbG9jYWwtanN4IGNvbW1hbmQgY29tcGxldGVzLlxuICAgICAgICAgICAgLy8gVGhlIG5vcm1hbCBzdGFzaCByZXN0b3JhdGlvbiBwYXRoIChiZWxvdykgaXMgc2tpcHBlZCBiZWNhdXNlXG4gICAgICAgICAgICAvLyBsb2NhbC1qc3ggY29tbWFuZHMgcmV0dXJuIGVhcmx5IGZyb20gb25TdWJtaXQuXG4gICAgICAgICAgICBpZiAoc3Rhc2hlZFByb21wdCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICAgICAgICAgIHNldElucHV0VmFsdWUoc3Rhc2hlZFByb21wdC50ZXh0KTtcbiAgICAgICAgICAgICAgaGVscGVycy5zZXRDdXJzb3JPZmZzZXQoc3Rhc2hlZFByb21wdC5jdXJzb3JPZmZzZXQpO1xuICAgICAgICAgICAgICBzZXRQYXN0ZWRDb250ZW50cyhzdGFzaGVkUHJvbXB0LnBhc3RlZENvbnRlbnRzKTtcbiAgICAgICAgICAgICAgc2V0U3Rhc2hlZFByb21wdCh1bmRlZmluZWQpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH07XG5cbiAgICAgICAgICAvLyBCdWlsZCBjb250ZXh0IGZvciB0aGUgY29tbWFuZCAocmV1c2VzIGV4aXN0aW5nIGdldFRvb2xVc2VDb250ZXh0KS5cbiAgICAgICAgICAvLyBSZWFkIG1lc3NhZ2VzIHZpYSByZWYgdG8ga2VlcCBvblN1Ym1pdCBzdGFibGUgYWNyb3NzIG1lc3NhZ2VcbiAgICAgICAgICAvLyB1cGRhdGVzIOKAlCBtYXRjaGVzIHRoZSBwYXR0ZXJuIGF0IEwyMzg0L0wyNDAwL0wyNjYyIGFuZCBhdm9pZHNcbiAgICAgICAgICAvLyBwaW5uaW5nIHN0YWxlIFJFUEwgcmVuZGVyIHNjb3BlcyBpbiBkb3duc3RyZWFtIGNsb3N1cmVzLlxuICAgICAgICAgIGNvbnN0IGNvbnRleHQgPSBnZXRUb29sVXNlQ29udGV4dChtZXNzYWdlc1JlZi5jdXJyZW50LCBbXSwgY3JlYXRlQWJvcnRDb250cm9sbGVyKCksIG1haW5Mb29wTW9kZWwpO1xuICAgICAgICAgIGNvbnN0IG1vZCA9IGF3YWl0IG1hdGNoaW5nQ29tbWFuZC5sb2FkKCk7XG4gICAgICAgICAgY29uc3QganN4ID0gYXdhaXQgbW9kLmNhbGwob25Eb25lLCBjb250ZXh0LCBjb21tYW5kQXJncyk7XG5cbiAgICAgICAgICAvLyBTa2lwIGlmIG9uRG9uZSBhbHJlYWR5IGZpcmVkIOKAlCBwcmV2ZW50cyBzdHVjayBpc0xvY2FsSlNYQ29tbWFuZFxuICAgICAgICAgIC8vIChzZWUgcHJvY2Vzc1NsYXNoQ29tbWFuZC50c3ggbG9jYWwtanN4IGNhc2UgZm9yIGZ1bGwgbWVjaGFuaXNtKS5cbiAgICAgICAgICBpZiAoanN4ICYmICFkb25lV2FzQ2FsbGVkKSB7XG4gICAgICAgICAgICAvLyBzaG91bGRIaWRlUHJvbXB0SW5wdXQ6IGZhbHNlIGtlZXBzIE5vdGlmaWNhdGlvbnMgbW91bnRlZFxuICAgICAgICAgICAgLy8gc28gdGhlIG9uRG9uZSByZXN1bHQgaXNuJ3QgbG9zdFxuICAgICAgICAgICAgc2V0VG9vbEpTWCh7XG4gICAgICAgICAgICAgIGpzeCxcbiAgICAgICAgICAgICAgc2hvdWxkSGlkZVByb21wdElucHV0OiBmYWxzZSxcbiAgICAgICAgICAgICAgaXNMb2NhbEpTWENvbW1hbmQ6IHRydWVcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgIH1cbiAgICAgICAgfTtcbiAgICAgICAgdm9pZCBleGVjdXRlSW1tZWRpYXRlQ29tbWFuZCgpO1xuICAgICAgICByZXR1cm47IC8vIEFsd2F5cyByZXR1cm4gZWFybHkgLSBkb24ndCBhZGQgdG8gaGlzdG9yeSBvciBxdWV1ZVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFJlbW90ZSBtb2RlOiBza2lwIGVtcHR5IGlucHV0IGVhcmx5IGJlZm9yZSBhbnkgc3RhdGUgbXV0YXRpb25zXG4gICAgaWYgKGFjdGl2ZVJlbW90ZS5pc1JlbW90ZU1vZGUgJiYgIWlucHV0LnRyaW0oKSkge1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIC8vIElkbGUtcmV0dXJuOiBwcm9tcHQgcmV0dXJuaW5nIHVzZXJzIHRvIHN0YXJ0IGZyZXNoIHdoZW4gdGhlXG4gICAgLy8gY29udmVyc2F0aW9uIGlzIGxhcmdlIGFuZCB0aGUgY2FjaGUgaXMgY29sZC4gdGVuZ3Vfd2lsbG93X21vZGVcbiAgICAvLyBjb250cm9scyB0cmVhdG1lbnQ6IFwiZGlhbG9nXCIgKGJsb2NraW5nKSwgXCJoaW50XCIgKG5vdGlmaWNhdGlvbiksIFwib2ZmXCIuXG4gICAge1xuICAgICAgY29uc3Qgd2lsbG93TW9kZSA9IGdldEZlYXR1cmVWYWx1ZV9DQUNIRURfTUFZX0JFX1NUQUxFKCd0ZW5ndV93aWxsb3dfbW9kZScsICdvZmYnKTtcbiAgICAgIGNvbnN0IGlkbGVUaHJlc2hvbGRNaW4gPSBOdW1iZXIocHJvY2Vzcy5lbnYuQ0xBVURFX0NPREVfSURMRV9USFJFU0hPTERfTUlOVVRFUyA/PyA3NSk7XG4gICAgICBjb25zdCB0b2tlblRocmVzaG9sZCA9IE51bWJlcihwcm9jZXNzLmVudi5DTEFVREVfQ09ERV9JRExFX1RPS0VOX1RIUkVTSE9MRCA/PyAxMDBfMDAwKTtcbiAgICAgIGlmICh3aWxsb3dNb2RlICE9PSAnb2ZmJyAmJiAhZ2V0R2xvYmFsQ29uZmlnKCkuaWRsZVJldHVybkRpc21pc3NlZCAmJiAhc2tpcElkbGVDaGVja1JlZi5jdXJyZW50ICYmICFzcGVjdWxhdGlvbkFjY2VwdCAmJiAhaW5wdXQudHJpbSgpLnN0YXJ0c1dpdGgoJy8nKSAmJiBsYXN0UXVlcnlDb21wbGV0aW9uVGltZVJlZi5jdXJyZW50ID4gMCAmJiBnZXRUb3RhbElucHV0VG9rZW5zKCkgPj0gdG9rZW5UaHJlc2hvbGQpIHtcbiAgICAgICAgY29uc3QgaWRsZU1zID0gRGF0ZS5ub3coKSAtIGxhc3RRdWVyeUNvbXBsZXRpb25UaW1lUmVmLmN1cnJlbnQ7XG4gICAgICAgIGNvbnN0IGlkbGVNaW51dGVzID0gaWRsZU1zIC8gNjBfMDAwO1xuICAgICAgICBpZiAoaWRsZU1pbnV0ZXMgPj0gaWRsZVRocmVzaG9sZE1pbiAmJiB3aWxsb3dNb2RlID09PSAnZGlhbG9nJykge1xuICAgICAgICAgIHNldElkbGVSZXR1cm5QZW5kaW5nKHtcbiAgICAgICAgICAgIGlucHV0LFxuICAgICAgICAgICAgaWRsZU1pbnV0ZXNcbiAgICAgICAgICB9KTtcbiAgICAgICAgICBzZXRJbnB1dFZhbHVlKCcnKTtcbiAgICAgICAgICBoZWxwZXJzLnNldEN1cnNvck9mZnNldCgwKTtcbiAgICAgICAgICBoZWxwZXJzLmNsZWFyQnVmZmVyKCk7XG4gICAgICAgICAgcmV0dXJuO1xuICAgICAgICB9XG4gICAgICB9XG4gICAgfVxuXG4gICAgLy8gQWRkIHRvIGhpc3RvcnkgZm9yIGRpcmVjdCB1c2VyIHN1Ym1pc3Npb25zLlxuICAgIC8vIFF1ZXVlZCBjb21tYW5kIHByb2Nlc3NpbmcgKGV4ZWN1dGVRdWV1ZWRJbnB1dCkgZG9lc24ndCBjYWxsIG9uU3VibWl0LFxuICAgIC8vIHNvIG5vdGlmaWNhdGlvbnMgYW5kIGFscmVhZHktcXVldWVkIHVzZXIgaW5wdXQgd29uJ3QgYmUgYWRkZWQgdG8gaGlzdG9yeSBoZXJlLlxuICAgIC8vIFNraXAgaGlzdG9yeSBmb3Iga2V5YmluZGluZy10cmlnZ2VyZWQgY29tbWFuZHMgKHVzZXIgZGlkbid0IHR5cGUgdGhlIGNvbW1hbmQpLlxuICAgIGlmICghb3B0aW9ucz8uZnJvbUtleWJpbmRpbmcpIHtcbiAgICAgIGFkZFRvSGlzdG9yeSh7XG4gICAgICAgIGRpc3BsYXk6IHNwZWN1bGF0aW9uQWNjZXB0ID8gaW5wdXQgOiBwcmVwZW5kTW9kZUNoYXJhY3RlclRvSW5wdXQoaW5wdXQsIGlucHV0TW9kZSksXG4gICAgICAgIHBhc3RlZENvbnRlbnRzOiBzcGVjdWxhdGlvbkFjY2VwdCA/IHt9IDogcGFzdGVkQ29udGVudHNcbiAgICAgIH0pO1xuICAgICAgLy8gQWRkIHRoZSBqdXN0LXN1Ym1pdHRlZCBjb21tYW5kIHRvIHRoZSBmcm9udCBvZiB0aGUgZ2hvc3QtdGV4dFxuICAgICAgLy8gY2FjaGUgc28gaXQncyBzdWdnZXN0ZWQgaW1tZWRpYXRlbHkgKG5vdCBhZnRlciB0aGUgNjBzIFRUTCkuXG4gICAgICBpZiAoaW5wdXRNb2RlID09PSAnYmFzaCcpIHtcbiAgICAgICAgcHJlcGVuZFRvU2hlbGxIaXN0b3J5Q2FjaGUoaW5wdXQudHJpbSgpKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBSZXN0b3JlIHN0YXNoIGlmIHByZXNlbnQsIGJ1dCBOT1QgZm9yIHNsYXNoIGNvbW1hbmRzIG9yIHdoZW4gbG9hZGluZy5cbiAgICAvLyAtIFNsYXNoIGNvbW1hbmRzIChlc3BlY2lhbGx5IGludGVyYWN0aXZlIG9uZXMgbGlrZSAvbW9kZWwsIC9jb250ZXh0KSBoaWRlXG4gICAgLy8gICB0aGUgcHJvbXB0IGFuZCBzaG93IGEgcGlja2VyIFVJLiBSZXN0b3JpbmcgdGhlIHN0YXNoIGR1cmluZyBhIGNvbW1hbmQgd291bGRcbiAgICAvLyAgIHBsYWNlIHRoZSB0ZXh0IGluIGEgaGlkZGVuIGlucHV0LCBhbmQgdGhlIHVzZXIgd291bGQgbG9zZSBpdCBieSB0eXBpbmcgdGhlXG4gICAgLy8gICBuZXh0IGNvbW1hbmQuIEluc3RlYWQsIHByZXNlcnZlIHRoZSBzdGFzaCBzbyBpdCBzdXJ2aXZlcyBhY3Jvc3MgY29tbWFuZCBydW5zLlxuICAgIC8vIC0gV2hlbiBsb2FkaW5nLCB0aGUgc3VibWl0dGVkIGlucHV0IHdpbGwgYmUgcXVldWVkIGFuZCBoYW5kbGVQcm9tcHRTdWJtaXRcbiAgICAvLyAgIHdpbGwgY2xlYXIgdGhlIGlucHV0IGZpZWxkIChvbklucHV0Q2hhbmdlKCcnKSksIHdoaWNoIHdvdWxkIGNsb2JiZXIgdGhlXG4gICAgLy8gICByZXN0b3JlZCBzdGFzaC4gRGVmZXIgcmVzdG9yYXRpb24gdG8gYWZ0ZXIgaGFuZGxlUHJvbXB0U3VibWl0IChiZWxvdykuXG4gICAgLy8gICBSZW1vdGUgbW9kZSBpcyBleGVtcHQ6IGl0IHNlbmRzIHZpYSBXZWJTb2NrZXQgYW5kIHJldHVybnMgZWFybHkgd2l0aG91dFxuICAgIC8vICAgY2FsbGluZyBoYW5kbGVQcm9tcHRTdWJtaXQsIHNvIHRoZXJlJ3Mgbm8gY2xvYmJlcmluZyByaXNrIOKAlCByZXN0b3JlIGVhZ2VybHkuXG4gICAgLy8gSW4gYm90aCBkZWZlcnJlZCBjYXNlcywgdGhlIHN0YXNoIGlzIHJlc3RvcmVkIGFmdGVyIGF3YWl0IGhhbmRsZVByb21wdFN1Ym1pdC5cbiAgICBjb25zdCBpc1NsYXNoQ29tbWFuZCA9ICFzcGVjdWxhdGlvbkFjY2VwdCAmJiBpbnB1dC50cmltKCkuc3RhcnRzV2l0aCgnLycpO1xuICAgIC8vIFN1Ym1pdCBydW5zIFwibm93XCIgKG5vdCBxdWV1ZWQpIHdoZW4gbm90IGFscmVhZHkgbG9hZGluZywgb3Igd2hlblxuICAgIC8vIGFjY2VwdGluZyBzcGVjdWxhdGlvbiwgb3IgaW4gcmVtb3RlIG1vZGUgKHdoaWNoIHNlbmRzIHZpYSBXUyBhbmRcbiAgICAvLyByZXR1cm5zIGVhcmx5IHdpdGhvdXQgY2FsbGluZyBoYW5kbGVQcm9tcHRTdWJtaXQpLlxuICAgIGNvbnN0IHN1Ym1pdHNOb3cgPSAhaXNMb2FkaW5nIHx8IHNwZWN1bGF0aW9uQWNjZXB0IHx8IGFjdGl2ZVJlbW90ZS5pc1JlbW90ZU1vZGU7XG4gICAgaWYgKHN0YXNoZWRQcm9tcHQgIT09IHVuZGVmaW5lZCAmJiAhaXNTbGFzaENvbW1hbmQgJiYgc3VibWl0c05vdykge1xuICAgICAgc2V0SW5wdXRWYWx1ZShzdGFzaGVkUHJvbXB0LnRleHQpO1xuICAgICAgaGVscGVycy5zZXRDdXJzb3JPZmZzZXQoc3Rhc2hlZFByb21wdC5jdXJzb3JPZmZzZXQpO1xuICAgICAgc2V0UGFzdGVkQ29udGVudHMoc3Rhc2hlZFByb21wdC5wYXN0ZWRDb250ZW50cyk7XG4gICAgICBzZXRTdGFzaGVkUHJvbXB0KHVuZGVmaW5lZCk7XG4gICAgfSBlbHNlIGlmIChzdWJtaXRzTm93KSB7XG4gICAgICBpZiAoIW9wdGlvbnM/LmZyb21LZXliaW5kaW5nKSB7XG4gICAgICAgIC8vIENsZWFyIGlucHV0IHdoZW4gbm90IGxvYWRpbmcgb3IgYWNjZXB0aW5nIHNwZWN1bGF0aW9uLlxuICAgICAgICAvLyBQcmVzZXJ2ZSBpbnB1dCBmb3Iga2V5YmluZGluZy10cmlnZ2VyZWQgY29tbWFuZHMuXG4gICAgICAgIHNldElucHV0VmFsdWUoJycpO1xuICAgICAgICBoZWxwZXJzLnNldEN1cnNvck9mZnNldCgwKTtcbiAgICAgIH1cbiAgICAgIHNldFBhc3RlZENvbnRlbnRzKHt9KTtcbiAgICB9XG4gICAgaWYgKHN1Ym1pdHNOb3cpIHtcbiAgICAgIHNldElucHV0TW9kZSgncHJvbXB0Jyk7XG4gICAgICBzZXRJREVTZWxlY3Rpb24odW5kZWZpbmVkKTtcbiAgICAgIHNldFN1Ym1pdENvdW50KF8gPT4gXyArIDEpO1xuICAgICAgaGVscGVycy5jbGVhckJ1ZmZlcigpO1xuICAgICAgdGlwUGlja2VkVGhpc1R1cm5SZWYuY3VycmVudCA9IGZhbHNlO1xuXG4gICAgICAvLyBTaG93IHRoZSBwbGFjZWhvbGRlciBpbiB0aGUgc2FtZSBSZWFjdCBiYXRjaCBhcyBzZXRJbnB1dFZhbHVlKCcnKS5cbiAgICAgIC8vIFNraXAgZm9yIHNsYXNoL2Jhc2ggKHRoZXkgaGF2ZSB0aGVpciBvd24gZWNobyksIHNwZWN1bGF0aW9uIGFuZCByZW1vdGVcbiAgICAgIC8vIG1vZGUgKGJvdGggc2V0TWVzc2FnZXMgZGlyZWN0bHkgd2l0aCBubyBnYXAgdG8gYnJpZGdlKS5cbiAgICAgIGlmICghaXNTbGFzaENvbW1hbmQgJiYgaW5wdXRNb2RlID09PSAncHJvbXB0JyAmJiAhc3BlY3VsYXRpb25BY2NlcHQgJiYgIWFjdGl2ZVJlbW90ZS5pc1JlbW90ZU1vZGUpIHtcbiAgICAgICAgc2V0VXNlcklucHV0T25Qcm9jZXNzaW5nKGlucHV0KTtcbiAgICAgICAgLy8gc2hvd1NwaW5uZXIgaW5jbHVkZXMgdXNlcklucHV0T25Qcm9jZXNzaW5nLCBzbyB0aGUgc3Bpbm5lciBhcHBlYXJzXG4gICAgICAgIC8vIG9uIHRoaXMgcmVuZGVyLiBSZXNldCB0aW1pbmcgcmVmcyBub3cgKGJlZm9yZSBxdWVyeUd1YXJkLnJlc2VydmUoKVxuICAgICAgICAvLyB3b3VsZCkgc28gZWxhcHNlZCB0aW1lIGRvZXNuJ3QgcmVhZCBhcyBEYXRlLm5vdygpIC0gMC4gVGhlXG4gICAgICAgIC8vIGlzUXVlcnlBY3RpdmUgdHJhbnNpdGlvbiBhYm92ZSBkb2VzIHRoZSBzYW1lIHJlc2V0IOKAlCBpZGVtcG90ZW50LlxuICAgICAgICByZXNldFRpbWluZ1JlZnMoKTtcbiAgICAgIH1cblxuICAgICAgLy8gSW5jcmVtZW50IHByb21wdCBjb3VudCBmb3IgYXR0cmlidXRpb24gdHJhY2tpbmcgYW5kIHNhdmUgc25hcHNob3RcbiAgICAgIC8vIFRoZSBzbmFwc2hvdCBwZXJzaXN0cyBwcm9tcHRDb3VudCBzbyBpdCBzdXJ2aXZlcyBjb21wYWN0aW9uXG4gICAgICBpZiAoZmVhdHVyZSgnQ09NTUlUX0FUVFJJQlVUSU9OJykpIHtcbiAgICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiAoe1xuICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgYXR0cmlidXRpb246IGluY3JlbWVudFByb21wdENvdW50KHByZXYuYXR0cmlidXRpb24sIHNuYXBzaG90ID0+IHtcbiAgICAgICAgICAgIHZvaWQgcmVjb3JkQXR0cmlidXRpb25TbmFwc2hvdChzbmFwc2hvdCkuY2F0Y2goZXJyb3IgPT4ge1xuICAgICAgICAgICAgICBsb2dGb3JEZWJ1Z2dpbmcoYEF0dHJpYnV0aW9uOiBGYWlsZWQgdG8gc2F2ZSBzbmFwc2hvdDogJHtlcnJvcn1gKTtcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgIH0pXG4gICAgICAgIH0pKTtcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBIYW5kbGUgc3BlY3VsYXRpb24gYWNjZXB0YW5jZVxuICAgIGlmIChzcGVjdWxhdGlvbkFjY2VwdCkge1xuICAgICAgY29uc3Qge1xuICAgICAgICBxdWVyeVJlcXVpcmVkXG4gICAgICB9ID0gYXdhaXQgaGFuZGxlU3BlY3VsYXRpb25BY2NlcHQoc3BlY3VsYXRpb25BY2NlcHQuc3RhdGUsIHNwZWN1bGF0aW9uQWNjZXB0LnNwZWN1bGF0aW9uU2Vzc2lvblRpbWVTYXZlZE1zLCBzcGVjdWxhdGlvbkFjY2VwdC5zZXRBcHBTdGF0ZSwgaW5wdXQsIHtcbiAgICAgICAgc2V0TWVzc2FnZXMsXG4gICAgICAgIHJlYWRGaWxlU3RhdGUsXG4gICAgICAgIGN3ZDogZ2V0T3JpZ2luYWxDd2QoKVxuICAgICAgfSk7XG4gICAgICBpZiAocXVlcnlSZXF1aXJlZCkge1xuICAgICAgICBjb25zdCBuZXdBYm9ydENvbnRyb2xsZXIgPSBjcmVhdGVBYm9ydENvbnRyb2xsZXIoKTtcbiAgICAgICAgc2V0QWJvcnRDb250cm9sbGVyKG5ld0Fib3J0Q29udHJvbGxlcik7XG4gICAgICAgIHZvaWQgb25RdWVyeShbXSwgbmV3QWJvcnRDb250cm9sbGVyLCB0cnVlLCBbXSwgbWFpbkxvb3BNb2RlbCk7XG4gICAgICB9XG4gICAgICByZXR1cm47XG4gICAgfVxuXG4gICAgLy8gUmVtb3RlIG1vZGU6IHNlbmQgaW5wdXQgdmlhIHN0cmVhbS1qc29uIGluc3RlYWQgb2YgbG9jYWwgcXVlcnkuXG4gICAgLy8gUGVybWlzc2lvbiByZXF1ZXN0cyBmcm9tIHRoZSByZW1vdGUgYXJlIGJyaWRnZWQgaW50byB0b29sVXNlQ29uZmlybVF1ZXVlXG4gICAgLy8gYW5kIHJlbmRlcmVkIHVzaW5nIHRoZSBzdGFuZGFyZCBQZXJtaXNzaW9uUmVxdWVzdCBjb21wb25lbnQuXG4gICAgLy9cbiAgICAvLyBsb2NhbC1qc3ggc2xhc2ggY29tbWFuZHMgKGUuZy4gL2FnZW50cywgL2NvbmZpZykgcmVuZGVyIFVJIGluIFRISVNcbiAgICAvLyBwcm9jZXNzIOKAlCB0aGV5IGhhdmUgbm8gcmVtb3RlIGVxdWl2YWxlbnQuIExldCB0aG9zZSBmYWxsIHRocm91Z2ggdG9cbiAgICAvLyBoYW5kbGVQcm9tcHRTdWJtaXQgc28gdGhleSBleGVjdXRlIGxvY2FsbHkuIFByb21wdCBjb21tYW5kcyBhbmRcbiAgICAvLyBwbGFpbiB0ZXh0IGdvIHRvIHRoZSByZW1vdGUuXG4gICAgaWYgKGFjdGl2ZVJlbW90ZS5pc1JlbW90ZU1vZGUgJiYgIShpc1NsYXNoQ29tbWFuZCAmJiBjb21tYW5kcy5maW5kKGMgPT4ge1xuICAgICAgY29uc3QgbmFtZSA9IGlucHV0LnRyaW0oKS5zbGljZSgxKS5zcGxpdCgvXFxzLylbMF07XG4gICAgICByZXR1cm4gaXNDb21tYW5kRW5hYmxlZChjKSAmJiAoYy5uYW1lID09PSBuYW1lIHx8IGMuYWxpYXNlcz8uaW5jbHVkZXMobmFtZSEpIHx8IGdldENvbW1hbmROYW1lKGMpID09PSBuYW1lKTtcbiAgICB9KT8udHlwZSA9PT0gJ2xvY2FsLWpzeCcpKSB7XG4gICAgICAvLyBCdWlsZCBjb250ZW50IGJsb2NrcyB3aGVuIHRoZXJlIGFyZSBwYXN0ZWQgYXR0YWNobWVudHMgKGltYWdlcylcbiAgICAgIGNvbnN0IHBhc3RlZFZhbHVlcyA9IE9iamVjdC52YWx1ZXMocGFzdGVkQ29udGVudHMpO1xuICAgICAgY29uc3QgaW1hZ2VDb250ZW50cyA9IHBhc3RlZFZhbHVlcy5maWx0ZXIoYyA9PiBjLnR5cGUgPT09ICdpbWFnZScpO1xuICAgICAgY29uc3QgaW1hZ2VQYXN0ZUlkcyA9IGltYWdlQ29udGVudHMubGVuZ3RoID4gMCA/IGltYWdlQ29udGVudHMubWFwKGMgPT4gYy5pZCkgOiB1bmRlZmluZWQ7XG4gICAgICBsZXQgbWVzc2FnZUNvbnRlbnQ6IHN0cmluZyB8IENvbnRlbnRCbG9ja1BhcmFtW10gPSBpbnB1dC50cmltKCk7XG4gICAgICBsZXQgcmVtb3RlQ29udGVudDogUmVtb3RlTWVzc2FnZUNvbnRlbnQgPSBpbnB1dC50cmltKCk7XG4gICAgICBpZiAocGFzdGVkVmFsdWVzLmxlbmd0aCA+IDApIHtcbiAgICAgICAgY29uc3QgY29udGVudEJsb2NrczogQ29udGVudEJsb2NrUGFyYW1bXSA9IFtdO1xuICAgICAgICBjb25zdCByZW1vdGVCbG9ja3M6IEFycmF5PHtcbiAgICAgICAgICB0eXBlOiBzdHJpbmc7XG4gICAgICAgICAgW2tleTogc3RyaW5nXTogdW5rbm93bjtcbiAgICAgICAgfT4gPSBbXTtcbiAgICAgICAgY29uc3QgdHJpbW1lZElucHV0ID0gaW5wdXQudHJpbSgpO1xuICAgICAgICBpZiAodHJpbW1lZElucHV0KSB7XG4gICAgICAgICAgY29udGVudEJsb2Nrcy5wdXNoKHtcbiAgICAgICAgICAgIHR5cGU6ICd0ZXh0JyxcbiAgICAgICAgICAgIHRleHQ6IHRyaW1tZWRJbnB1dFxuICAgICAgICAgIH0pO1xuICAgICAgICAgIHJlbW90ZUJsb2Nrcy5wdXNoKHtcbiAgICAgICAgICAgIHR5cGU6ICd0ZXh0JyxcbiAgICAgICAgICAgIHRleHQ6IHRyaW1tZWRJbnB1dFxuICAgICAgICAgIH0pO1xuICAgICAgICB9XG4gICAgICAgIGZvciAoY29uc3QgcGFzdGVkIG9mIHBhc3RlZFZhbHVlcykge1xuICAgICAgICAgIGlmIChwYXN0ZWQudHlwZSA9PT0gJ2ltYWdlJykge1xuICAgICAgICAgICAgY29uc3Qgc291cmNlID0ge1xuICAgICAgICAgICAgICB0eXBlOiAnYmFzZTY0JyBhcyBjb25zdCxcbiAgICAgICAgICAgICAgbWVkaWFfdHlwZTogKHBhc3RlZC5tZWRpYVR5cGUgPz8gJ2ltYWdlL3BuZycpIGFzICdpbWFnZS9qcGVnJyB8ICdpbWFnZS9wbmcnIHwgJ2ltYWdlL2dpZicgfCAnaW1hZ2Uvd2VicCcsXG4gICAgICAgICAgICAgIGRhdGE6IHBhc3RlZC5jb250ZW50XG4gICAgICAgICAgICB9O1xuICAgICAgICAgICAgY29udGVudEJsb2Nrcy5wdXNoKHtcbiAgICAgICAgICAgICAgdHlwZTogJ2ltYWdlJyxcbiAgICAgICAgICAgICAgc291cmNlXG4gICAgICAgICAgICB9KTtcbiAgICAgICAgICAgIHJlbW90ZUJsb2Nrcy5wdXNoKHtcbiAgICAgICAgICAgICAgdHlwZTogJ2ltYWdlJyxcbiAgICAgICAgICAgICAgc291cmNlXG4gICAgICAgICAgICB9KTtcbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgY29udGVudEJsb2Nrcy5wdXNoKHtcbiAgICAgICAgICAgICAgdHlwZTogJ3RleHQnLFxuICAgICAgICAgICAgICB0ZXh0OiBwYXN0ZWQuY29udGVudFxuICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICByZW1vdGVCbG9ja3MucHVzaCh7XG4gICAgICAgICAgICAgIHR5cGU6ICd0ZXh0JyxcbiAgICAgICAgICAgICAgdGV4dDogcGFzdGVkLmNvbnRlbnRcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgICBtZXNzYWdlQ29udGVudCA9IGNvbnRlbnRCbG9ja3M7XG4gICAgICAgIHJlbW90ZUNvbnRlbnQgPSByZW1vdGVCbG9ja3M7XG4gICAgICB9XG5cbiAgICAgIC8vIENyZWF0ZSBhbmQgYWRkIHVzZXIgbWVzc2FnZSB0byBVSVxuICAgICAgLy8gTm90ZTogZW1wdHkgaW5wdXQgYWxyZWFkeSBoYW5kbGVkIGJ5IGVhcmx5IHJldHVybiBhYm92ZVxuICAgICAgY29uc3QgdXNlck1lc3NhZ2UgPSBjcmVhdGVVc2VyTWVzc2FnZSh7XG4gICAgICAgIGNvbnRlbnQ6IG1lc3NhZ2VDb250ZW50LFxuICAgICAgICBpbWFnZVBhc3RlSWRzXG4gICAgICB9KTtcbiAgICAgIHNldE1lc3NhZ2VzKHByZXYgPT4gWy4uLnByZXYsIHVzZXJNZXNzYWdlXSk7XG5cbiAgICAgIC8vIFNlbmQgdG8gcmVtb3RlIHNlc3Npb25cbiAgICAgIGF3YWl0IGFjdGl2ZVJlbW90ZS5zZW5kTWVzc2FnZShyZW1vdGVDb250ZW50LCB7XG4gICAgICAgIHV1aWQ6IHVzZXJNZXNzYWdlLnV1aWRcbiAgICAgIH0pO1xuICAgICAgcmV0dXJuO1xuICAgIH1cblxuICAgIC8vIEVuc3VyZSBTZXNzaW9uU3RhcnQgaG9vayBjb250ZXh0IGlzIGF2YWlsYWJsZSBiZWZvcmUgdGhlIGZpcnN0IEFQSSBjYWxsLlxuICAgIGF3YWl0IGF3YWl0UGVuZGluZ0hvb2tzKCk7XG4gICAgYXdhaXQgaGFuZGxlUHJvbXB0U3VibWl0KHtcbiAgICAgIGlucHV0LFxuICAgICAgaGVscGVycyxcbiAgICAgIHF1ZXJ5R3VhcmQsXG4gICAgICBpc0V4dGVybmFsTG9hZGluZyxcbiAgICAgIG1vZGU6IGlucHV0TW9kZSxcbiAgICAgIGNvbW1hbmRzLFxuICAgICAgb25JbnB1dENoYW5nZTogc2V0SW5wdXRWYWx1ZSxcbiAgICAgIHNldFBhc3RlZENvbnRlbnRzLFxuICAgICAgc2V0VG9vbEpTWCxcbiAgICAgIGdldFRvb2xVc2VDb250ZXh0LFxuICAgICAgbWVzc2FnZXM6IG1lc3NhZ2VzUmVmLmN1cnJlbnQsXG4gICAgICBtYWluTG9vcE1vZGVsLFxuICAgICAgcGFzdGVkQ29udGVudHMsXG4gICAgICBpZGVTZWxlY3Rpb24sXG4gICAgICBzZXRVc2VySW5wdXRPblByb2Nlc3NpbmcsXG4gICAgICBzZXRBYm9ydENvbnRyb2xsZXIsXG4gICAgICBhYm9ydENvbnRyb2xsZXIsXG4gICAgICBvblF1ZXJ5LFxuICAgICAgc2V0QXBwU3RhdGUsXG4gICAgICBxdWVyeVNvdXJjZTogZ2V0UXVlcnlTb3VyY2VGb3JSRVBMKCksXG4gICAgICBvbkJlZm9yZVF1ZXJ5LFxuICAgICAgY2FuVXNlVG9vbCxcbiAgICAgIGFkZE5vdGlmaWNhdGlvbixcbiAgICAgIHNldE1lc3NhZ2VzLFxuICAgICAgLy8gUmVhZCB2aWEgcmVmIHNvIHN0cmVhbU1vZGUgY2FuIGJlIGRyb3BwZWQgZnJvbSBvblN1Ym1pdCBkZXBzIOKAlFxuICAgICAgLy8gaGFuZGxlUHJvbXB0U3VibWl0IG9ubHkgdXNlcyBpdCBmb3IgZGVidWcgbG9nICsgdGVsZW1ldHJ5IGV2ZW50LlxuICAgICAgc3RyZWFtTW9kZTogc3RyZWFtTW9kZVJlZi5jdXJyZW50LFxuICAgICAgaGFzSW50ZXJydXB0aWJsZVRvb2xJblByb2dyZXNzOiBoYXNJbnRlcnJ1cHRpYmxlVG9vbEluUHJvZ3Jlc3NSZWYuY3VycmVudFxuICAgIH0pO1xuXG4gICAgLy8gUmVzdG9yZSBzdGFzaCB0aGF0IHdhcyBkZWZlcnJlZCBhYm92ZS4gVHdvIGNhc2VzOlxuICAgIC8vIC0gU2xhc2ggY29tbWFuZDogaGFuZGxlUHJvbXB0U3VibWl0IGF3YWl0ZWQgdGhlIGZ1bGwgY29tbWFuZCBleGVjdXRpb25cbiAgICAvLyAgIChpbmNsdWRpbmcgaW50ZXJhY3RpdmUgcGlja2VycykuIFJlc3RvcmluZyBub3cgcGxhY2VzIHRoZSBzdGFzaCBiYWNrIGluXG4gICAgLy8gICB0aGUgdmlzaWJsZSBpbnB1dC5cbiAgICAvLyAtIExvYWRpbmcgKHF1ZXVlZCk6IGhhbmRsZVByb21wdFN1Ym1pdCBlbnF1ZXVlZCArIGNsZWFyZWQgaW5wdXQsIHRoZW5cbiAgICAvLyAgIHJldHVybmVkIHF1aWNrbHkuIFJlc3RvcmluZyBub3cgcGxhY2VzIHRoZSBzdGFzaCBiYWNrIGFmdGVyIHRoZSBjbGVhci5cbiAgICBpZiAoKGlzU2xhc2hDb21tYW5kIHx8IGlzTG9hZGluZykgJiYgc3Rhc2hlZFByb21wdCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICBzZXRJbnB1dFZhbHVlKHN0YXNoZWRQcm9tcHQudGV4dCk7XG4gICAgICBoZWxwZXJzLnNldEN1cnNvck9mZnNldChzdGFzaGVkUHJvbXB0LmN1cnNvck9mZnNldCk7XG4gICAgICBzZXRQYXN0ZWRDb250ZW50cyhzdGFzaGVkUHJvbXB0LnBhc3RlZENvbnRlbnRzKTtcbiAgICAgIHNldFN0YXNoZWRQcm9tcHQodW5kZWZpbmVkKTtcbiAgICB9XG4gIH0sIFtxdWVyeUd1YXJkLFxuICAvLyBpc0xvYWRpbmcgaXMgcmVhZCBhdCB0aGUgIWlzTG9hZGluZyBjaGVja3MgYWJvdmUgZm9yIGlucHV0LWNsZWFyaW5nXG4gIC8vIGFuZCBzdWJtaXRDb3VudCBnYXRpbmcuIEl0J3MgZGVyaXZlZCBmcm9tIGlzUXVlcnlBY3RpdmUgfHwgaXNFeHRlcm5hbExvYWRpbmcsXG4gIC8vIHNvIGluY2x1ZGluZyBpdCBoZXJlIGVuc3VyZXMgdGhlIGNsb3N1cmUgY2FwdHVyZXMgdGhlIGZyZXNoIHZhbHVlLlxuICBpc0xvYWRpbmcsIGlzRXh0ZXJuYWxMb2FkaW5nLCBpbnB1dE1vZGUsIGNvbW1hbmRzLCBzZXRJbnB1dFZhbHVlLCBzZXRJbnB1dE1vZGUsIHNldFBhc3RlZENvbnRlbnRzLCBzZXRTdWJtaXRDb3VudCwgc2V0SURFU2VsZWN0aW9uLCBzZXRUb29sSlNYLCBnZXRUb29sVXNlQ29udGV4dCxcbiAgLy8gbWVzc2FnZXMgaXMgcmVhZCB2aWEgbWVzc2FnZXNSZWYuY3VycmVudCBpbnNpZGUgdGhlIGNhbGxiYWNrIHRvXG4gIC8vIGtlZXAgb25TdWJtaXQgc3RhYmxlIGFjcm9zcyBtZXNzYWdlIHVwZGF0ZXMgKHNlZSBMMjM4NC9MMjQwMC9MMjY2MikuXG4gIC8vIFdpdGhvdXQgdGhpcywgZWFjaCBzZXRNZXNzYWdlcyBjYWxsICh+MzDDlyBwZXIgdHVybikgcmVjcmVhdGVzXG4gIC8vIG9uU3VibWl0LCBwaW5uaW5nIHRoZSBSRVBMIHJlbmRlciBzY29wZSAoMTc3NkIpICsgdGhhdCByZW5kZXInc1xuICAvLyBtZXNzYWdlcyBhcnJheSBpbiBkb3duc3RyZWFtIGNsb3N1cmVzIChQcm9tcHRJbnB1dCwgaGFuZGxlQXV0b1J1bklzc3VlKS5cbiAgLy8gSGVhcCBhbmFseXNpcyBzaG93ZWQgfjkgUkVQTCBzY29wZXMgYW5kIH4xNSBtZXNzYWdlcyBhcnJheSB2ZXJzaW9uc1xuICAvLyBhY2N1bXVsYXRpbmcgYWZ0ZXIgIzIwMTc0LyMyMDE3NSwgYWxsIHRyYWNlZCB0byB0aGlzIGRlcC5cbiAgbWFpbkxvb3BNb2RlbCwgcGFzdGVkQ29udGVudHMsIGlkZVNlbGVjdGlvbiwgc2V0VXNlcklucHV0T25Qcm9jZXNzaW5nLCBzZXRBYm9ydENvbnRyb2xsZXIsIGFkZE5vdGlmaWNhdGlvbiwgb25RdWVyeSwgc3Rhc2hlZFByb21wdCwgc2V0U3Rhc2hlZFByb21wdCwgc2V0QXBwU3RhdGUsIG9uQmVmb3JlUXVlcnksIGNhblVzZVRvb2wsIHJlbW90ZVNlc3Npb24sIHNldE1lc3NhZ2VzLCBhd2FpdFBlbmRpbmdIb29rcywgcmVwaW5TY3JvbGxdKTtcblxuICAvLyBDYWxsYmFjayBmb3Igd2hlbiB1c2VyIHN1Ym1pdHMgaW5wdXQgd2hpbGUgdmlld2luZyBhIHRlYW1tYXRlJ3MgdHJhbnNjcmlwdFxuICBjb25zdCBvbkFnZW50U3VibWl0ID0gdXNlQ2FsbGJhY2soYXN5bmMgKGlucHV0OiBzdHJpbmcsIHRhc2s6IEluUHJvY2Vzc1RlYW1tYXRlVGFza1N0YXRlIHwgTG9jYWxBZ2VudFRhc2tTdGF0ZSwgaGVscGVyczogUHJvbXB0SW5wdXRIZWxwZXJzKSA9PiB7XG4gICAgaWYgKGlzTG9jYWxBZ2VudFRhc2sodGFzaykpIHtcbiAgICAgIGFwcGVuZE1lc3NhZ2VUb0xvY2FsQWdlbnQodGFzay5pZCwgY3JlYXRlVXNlck1lc3NhZ2Uoe1xuICAgICAgICBjb250ZW50OiBpbnB1dFxuICAgICAgfSksIHNldEFwcFN0YXRlKTtcbiAgICAgIGlmICh0YXNrLnN0YXR1cyA9PT0gJ3J1bm5pbmcnKSB7XG4gICAgICAgIHF1ZXVlUGVuZGluZ01lc3NhZ2UodGFzay5pZCwgaW5wdXQsIHNldEFwcFN0YXRlKTtcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIHZvaWQgcmVzdW1lQWdlbnRCYWNrZ3JvdW5kKHtcbiAgICAgICAgICBhZ2VudElkOiB0YXNrLmlkLFxuICAgICAgICAgIHByb21wdDogaW5wdXQsXG4gICAgICAgICAgdG9vbFVzZUNvbnRleHQ6IGdldFRvb2xVc2VDb250ZXh0KG1lc3NhZ2VzUmVmLmN1cnJlbnQsIFtdLCBuZXcgQWJvcnRDb250cm9sbGVyKCksIG1haW5Mb29wTW9kZWwpLFxuICAgICAgICAgIGNhblVzZVRvb2xcbiAgICAgICAgfSkuY2F0Y2goZXJyID0+IHtcbiAgICAgICAgICBsb2dGb3JEZWJ1Z2dpbmcoYHJlc3VtZUFnZW50QmFja2dyb3VuZCBmYWlsZWQ6ICR7ZXJyb3JNZXNzYWdlKGVycil9YCk7XG4gICAgICAgICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgICAgICAgIGtleTogYHJlc3VtZS1hZ2VudC1mYWlsZWQtJHt0YXNrLmlkfWAsXG4gICAgICAgICAgICBqc3g6IDxUZXh0IGNvbG9yPVwiZXJyb3JcIj5cbiAgICAgICAgICAgICAgICAgIEZhaWxlZCB0byByZXN1bWUgYWdlbnQ6IHtlcnJvck1lc3NhZ2UoZXJyKX1cbiAgICAgICAgICAgICAgICA8L1RleHQ+LFxuICAgICAgICAgICAgcHJpb3JpdHk6ICdsb3cnXG4gICAgICAgICAgfSk7XG4gICAgICAgIH0pO1xuICAgICAgfVxuICAgIH0gZWxzZSB7XG4gICAgICBpbmplY3RVc2VyTWVzc2FnZVRvVGVhbW1hdGUodGFzay5pZCwgaW5wdXQsIHNldEFwcFN0YXRlKTtcbiAgICB9XG4gICAgc2V0SW5wdXRWYWx1ZSgnJyk7XG4gICAgaGVscGVycy5zZXRDdXJzb3JPZmZzZXQoMCk7XG4gICAgaGVscGVycy5jbGVhckJ1ZmZlcigpO1xuICB9LCBbc2V0QXBwU3RhdGUsIHNldElucHV0VmFsdWUsIGdldFRvb2xVc2VDb250ZXh0LCBjYW5Vc2VUb29sLCBtYWluTG9vcE1vZGVsLCBhZGROb3RpZmljYXRpb25dKTtcblxuICAvLyBIYW5kbGVycyBmb3IgYXV0by1ydW4gL2lzc3VlIG9yIC9nb29kLWNsYXVkZSAoZGVmaW5lZCBhZnRlciBvblN1Ym1pdClcbiAgY29uc3QgaGFuZGxlQXV0b1J1bklzc3VlID0gdXNlQ2FsbGJhY2soKCkgPT4ge1xuICAgIGNvbnN0IGNvbW1hbmQgPSBhdXRvUnVuSXNzdWVSZWFzb24gPyBnZXRBdXRvUnVuQ29tbWFuZChhdXRvUnVuSXNzdWVSZWFzb24pIDogJy9pc3N1ZSc7XG4gICAgc2V0QXV0b1J1bklzc3VlUmVhc29uKG51bGwpOyAvLyBDbGVhciB0aGUgc3RhdGVcbiAgICBvblN1Ym1pdChjb21tYW5kLCB7XG4gICAgICBzZXRDdXJzb3JPZmZzZXQ6ICgpID0+IHt9LFxuICAgICAgY2xlYXJCdWZmZXI6ICgpID0+IHt9LFxuICAgICAgcmVzZXRIaXN0b3J5OiAoKSA9PiB7fVxuICAgIH0pLmNhdGNoKGVyciA9PiB7XG4gICAgICBsb2dGb3JEZWJ1Z2dpbmcoYEF1dG8tcnVuICR7Y29tbWFuZH0gZmFpbGVkOiAke2Vycm9yTWVzc2FnZShlcnIpfWApO1xuICAgIH0pO1xuICB9LCBbb25TdWJtaXQsIGF1dG9SdW5Jc3N1ZVJlYXNvbl0pO1xuICBjb25zdCBoYW5kbGVDYW5jZWxBdXRvUnVuSXNzdWUgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgc2V0QXV0b1J1bklzc3VlUmVhc29uKG51bGwpO1xuICB9LCBbXSk7XG5cbiAgLy8gb25TdWJtaXQgaXMgdW5zdGFibGUgKGRlcHMgaW5jbHVkZSBgbWVzc2FnZXNgIHdoaWNoIGNoYW5nZXMgZXZlcnkgdHVybikuXG4gIC8vIGBoYW5kbGVPcGVuUmF0ZUxpbWl0T3B0aW9uc2AgaXMgcHJvcC1kcmlsbGVkIHRvIGV2ZXJ5IE1lc3NhZ2VSb3csIGFuZCBlYWNoXG4gIC8vIE1lc3NhZ2VSb3cgZmliZXIgcGlucyB0aGUgY2xvc3VyZSAoYW5kIHRyYW5zaXRpdmVseSB0aGUgZW50aXJlIFJFUEwgcmVuZGVyXG4gIC8vIHNjb3BlLCB+MS44S0IpIGF0IG1vdW50IHRpbWUuIFVzaW5nIGEgcmVmIGtlZXBzIHRoaXMgY2FsbGJhY2sgc3RhYmxlIHNvXG4gIC8vIG9sZCBSRVBMIHNjb3BlcyBjYW4gYmUgR0MnZCDigJQgc2F2ZXMgfjM1TUIgb3ZlciBhIDEwMDAtdHVybiBzZXNzaW9uLlxuICBjb25zdCBvblN1Ym1pdFJlZiA9IHVzZVJlZihvblN1Ym1pdCk7XG4gIG9uU3VibWl0UmVmLmN1cnJlbnQgPSBvblN1Ym1pdDtcbiAgY29uc3QgaGFuZGxlT3BlblJhdGVMaW1pdE9wdGlvbnMgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgdm9pZCBvblN1Ym1pdFJlZi5jdXJyZW50KCcvcmF0ZS1saW1pdC1vcHRpb25zJywge1xuICAgICAgc2V0Q3Vyc29yT2Zmc2V0OiAoKSA9PiB7fSxcbiAgICAgIGNsZWFyQnVmZmVyOiAoKSA9PiB7fSxcbiAgICAgIHJlc2V0SGlzdG9yeTogKCkgPT4ge31cbiAgICB9KTtcbiAgfSwgW10pO1xuICBjb25zdCBoYW5kbGVFeGl0ID0gdXNlQ2FsbGJhY2soYXN5bmMgKCkgPT4ge1xuICAgIHNldElzRXhpdGluZyh0cnVlKTtcbiAgICAvLyBJbiBiZyBzZXNzaW9ucywgYWx3YXlzIGRldGFjaCBpbnN0ZWFkIG9mIGtpbGwg4oCUIGV2ZW4gd2hlbiBhIHdvcmt0cmVlIGlzXG4gICAgLy8gYWN0aXZlLiBXaXRob3V0IHRoaXMgZ3VhcmQsIHRoZSB3b3JrdHJlZSBicmFuY2ggYmVsb3cgc2hvcnQtY2lyY3VpdHMgaW50b1xuICAgIC8vIEV4aXRGbG93ICh3aGljaCBjYWxscyBncmFjZWZ1bFNodXRkb3duKSBiZWZvcmUgZXhpdC50c3ggaXMgZXZlciBsb2FkZWQuXG4gICAgaWYgKGZlYXR1cmUoJ0JHX1NFU1NJT05TJykgJiYgaXNCZ1Nlc3Npb24oKSkge1xuICAgICAgc3Bhd25TeW5jKCd0bXV4JywgWydkZXRhY2gtY2xpZW50J10sIHtcbiAgICAgICAgc3RkaW86ICdpZ25vcmUnXG4gICAgICB9KTtcbiAgICAgIHNldElzRXhpdGluZyhmYWxzZSk7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGNvbnN0IHNob3dXb3JrdHJlZSA9IGdldEN1cnJlbnRXb3JrdHJlZVNlc3Npb24oKSAhPT0gbnVsbDtcbiAgICBpZiAoc2hvd1dvcmt0cmVlKSB7XG4gICAgICBzZXRFeGl0Rmxvdyg8RXhpdEZsb3cgc2hvd1dvcmt0cmVlIG9uRG9uZT17KCkgPT4ge319IG9uQ2FuY2VsPXsoKSA9PiB7XG4gICAgICAgIHNldEV4aXRGbG93KG51bGwpO1xuICAgICAgICBzZXRJc0V4aXRpbmcoZmFsc2UpO1xuICAgICAgfX0gLz4pO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICBjb25zdCBleGl0TW9kID0gYXdhaXQgZXhpdC5sb2FkKCk7XG4gICAgY29uc3QgZXhpdEZsb3dSZXN1bHQgPSBhd2FpdCBleGl0TW9kLmNhbGwoKCkgPT4ge30pO1xuICAgIHNldEV4aXRGbG93KGV4aXRGbG93UmVzdWx0KTtcbiAgICAvLyBJZiBjYWxsKCkgcmV0dXJuZWQgd2l0aG91dCBraWxsaW5nIHRoZSBwcm9jZXNzIChiZyBzZXNzaW9uIGRldGFjaCksXG4gICAgLy8gY2xlYXIgaXNFeGl0aW5nIHNvIHRoZSBVSSBpcyB1c2FibGUgb24gcmVhdHRhY2guIE5vLW9wIG9uIHRoZSBub3JtYWxcbiAgICAvLyBwYXRoIOKAlCBncmFjZWZ1bFNodXRkb3duJ3MgcHJvY2Vzcy5leGl0KCkgbWVhbnMgd2UgbmV2ZXIgZ2V0IGhlcmUuXG4gICAgaWYgKGV4aXRGbG93UmVzdWx0ID09PSBudWxsKSB7XG4gICAgICBzZXRJc0V4aXRpbmcoZmFsc2UpO1xuICAgIH1cbiAgfSwgW10pO1xuICBjb25zdCBoYW5kbGVTaG93TWVzc2FnZVNlbGVjdG9yID0gdXNlQ2FsbGJhY2soKCkgPT4ge1xuICAgIHNldElzTWVzc2FnZVNlbGVjdG9yVmlzaWJsZShwcmV2ID0+ICFwcmV2KTtcbiAgfSwgW10pO1xuXG4gIC8vIFJld2luZCBjb252ZXJzYXRpb24gc3RhdGUgdG8ganVzdCBiZWZvcmUgYG1lc3NhZ2VgOiBzbGljZSBtZXNzYWdlcyxcbiAgLy8gcmVzZXQgY29udmVyc2F0aW9uIElELCBtaWNyb2NvbXBhY3Qgc3RhdGUsIHBlcm1pc3Npb24gbW9kZSwgcHJvbXB0IHN1Z2dlc3Rpb24uXG4gIC8vIERvZXMgTk9UIHRvdWNoIHRoZSBwcm9tcHQgaW5wdXQuIEluZGV4IGlzIGNvbXB1dGVkIGZyb20gbWVzc2FnZXNSZWYgKGFsd2F5c1xuICAvLyBmcmVzaCB2aWEgdGhlIHNldE1lc3NhZ2VzIHdyYXBwZXIpIHNvIGNhbGxlcnMgZG9uJ3QgbmVlZCB0byB3b3JyeSBhYm91dFxuICAvLyBzdGFsZSBjbG9zdXJlcy5cbiAgY29uc3QgcmV3aW5kQ29udmVyc2F0aW9uVG8gPSB1c2VDYWxsYmFjaygobWVzc2FnZTogVXNlck1lc3NhZ2UpID0+IHtcbiAgICBjb25zdCBwcmV2ID0gbWVzc2FnZXNSZWYuY3VycmVudDtcbiAgICBjb25zdCBtZXNzYWdlSW5kZXggPSBwcmV2Lmxhc3RJbmRleE9mKG1lc3NhZ2UpO1xuICAgIGlmIChtZXNzYWdlSW5kZXggPT09IC0xKSByZXR1cm47XG4gICAgbG9nRXZlbnQoJ3Rlbmd1X2NvbnZlcnNhdGlvbl9yZXdpbmQnLCB7XG4gICAgICBwcmVSZXdpbmRNZXNzYWdlQ291bnQ6IHByZXYubGVuZ3RoLFxuICAgICAgcG9zdFJld2luZE1lc3NhZ2VDb3VudDogbWVzc2FnZUluZGV4LFxuICAgICAgbWVzc2FnZXNSZW1vdmVkOiBwcmV2Lmxlbmd0aCAtIG1lc3NhZ2VJbmRleCxcbiAgICAgIHJld2luZFRvTWVzc2FnZUluZGV4OiBtZXNzYWdlSW5kZXhcbiAgICB9KTtcbiAgICBzZXRNZXNzYWdlcyhwcmV2LnNsaWNlKDAsIG1lc3NhZ2VJbmRleCkpO1xuICAgIC8vIENhcmVmdWwsIHRoaXMgaGFzIHRvIGhhcHBlbiBhZnRlciBzZXRNZXNzYWdlc1xuICAgIHNldENvbnZlcnNhdGlvbklkKHJhbmRvbVVVSUQoKSk7XG4gICAgLy8gUmVzZXQgY2FjaGVkIG1pY3JvY29tcGFjdCBzdGF0ZSBzbyBzdGFsZSBwaW5uZWQgY2FjaGUgZWRpdHNcbiAgICAvLyBkb24ndCByZWZlcmVuY2UgdG9vbF91c2VfaWRzIGZyb20gdHJ1bmNhdGVkIG1lc3NhZ2VzXG4gICAgcmVzZXRNaWNyb2NvbXBhY3RTdGF0ZSgpO1xuICAgIGlmIChmZWF0dXJlKCdDT05URVhUX0NPTExBUFNFJykpIHtcbiAgICAgIC8vIFJld2luZCB0cnVuY2F0ZXMgdGhlIFJFUEwgYXJyYXkuIENvbW1pdHMgd2hvc2UgYXJjaGl2ZWQgc3BhblxuICAgICAgLy8gd2FzIHBhc3QgdGhlIHJld2luZCBwb2ludCBjYW4ndCBiZSBwcm9qZWN0ZWQgYW55bW9yZVxuICAgICAgLy8gKHByb2plY3RWaWV3IHNpbGVudGx5IHNraXBzIHRoZW0pIGJ1dCB0aGUgc3RhZ2VkIHF1ZXVlIGFuZCBJRFxuICAgICAgLy8gbWFwcyByZWZlcmVuY2Ugc3RhbGUgdXVpZHMuIFNpbXBsZXN0IHNhZmUgcmVzZXQ6IGRyb3BcbiAgICAgIC8vIGV2ZXJ5dGhpbmcuIFRoZSBjdHgtYWdlbnQgd2lsbCByZS1zdGFnZSBvbiB0aGUgbmV4dFxuICAgICAgLy8gdGhyZXNob2xkIGNyb3NzaW5nLlxuICAgICAgLyogZXNsaW50LWRpc2FibGUgQHR5cGVzY3JpcHQtZXNsaW50L25vLXJlcXVpcmUtaW1wb3J0cyAqL1xuICAgICAgO1xuICAgICAgKHJlcXVpcmUoJy4uL3NlcnZpY2VzL2NvbnRleHRDb2xsYXBzZS9pbmRleC5qcycpIGFzIHR5cGVvZiBpbXBvcnQoJy4uL3NlcnZpY2VzL2NvbnRleHRDb2xsYXBzZS9pbmRleC5qcycpKS5yZXNldENvbnRleHRDb2xsYXBzZSgpO1xuICAgICAgLyogZXNsaW50LWVuYWJsZSBAdHlwZXNjcmlwdC1lc2xpbnQvbm8tcmVxdWlyZS1pbXBvcnRzICovXG4gICAgfVxuXG4gICAgLy8gUmVzdG9yZSBzdGF0ZSBmcm9tIHRoZSBtZXNzYWdlIHdlJ3JlIHJld2luZGluZyB0b1xuICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgIC4uLnByZXYsXG4gICAgICAvLyBSZXN0b3JlIHBlcm1pc3Npb24gbW9kZSBmcm9tIHRoZSBtZXNzYWdlXG4gICAgICB0b29sUGVybWlzc2lvbkNvbnRleHQ6IG1lc3NhZ2UucGVybWlzc2lvbk1vZGUgJiYgcHJldi50b29sUGVybWlzc2lvbkNvbnRleHQubW9kZSAhPT0gbWVzc2FnZS5wZXJtaXNzaW9uTW9kZSA/IHtcbiAgICAgICAgLi4ucHJldi50b29sUGVybWlzc2lvbkNvbnRleHQsXG4gICAgICAgIG1vZGU6IG1lc3NhZ2UucGVybWlzc2lvbk1vZGVcbiAgICAgIH0gOiBwcmV2LnRvb2xQZXJtaXNzaW9uQ29udGV4dCxcbiAgICAgIC8vIENsZWFyIHN0YWxlIHByb21wdCBzdWdnZXN0aW9uIGZyb20gcHJldmlvdXMgY29udmVyc2F0aW9uIHN0YXRlXG4gICAgICBwcm9tcHRTdWdnZXN0aW9uOiB7XG4gICAgICAgIHRleHQ6IG51bGwsXG4gICAgICAgIHByb21wdElkOiBudWxsLFxuICAgICAgICBzaG93bkF0OiAwLFxuICAgICAgICBhY2NlcHRlZEF0OiAwLFxuICAgICAgICBnZW5lcmF0aW9uUmVxdWVzdElkOiBudWxsXG4gICAgICB9XG4gICAgfSkpO1xuICB9LCBbc2V0TWVzc2FnZXMsIHNldEFwcFN0YXRlXSk7XG5cbiAgLy8gU3luY2hyb25vdXMgcmV3aW5kICsgaW5wdXQgcG9wdWxhdGlvbi4gVXNlZCBkaXJlY3RseSBieSBhdXRvLXJlc3RvcmUgb25cbiAgLy8gaW50ZXJydXB0IChzbyBSZWFjdCBiYXRjaGVzIHdpdGggdGhlIGFib3J0J3Mgc2V0TWVzc2FnZXMg4oaSIHNpbmdsZSByZW5kZXIsXG4gIC8vIG5vIGZsaWNrZXIpLiBNZXNzYWdlU2VsZWN0b3Igd3JhcHMgdGhpcyBpbiBzZXRJbW1lZGlhdGUgdmlhIGhhbmRsZVJlc3RvcmVNZXNzYWdlLlxuICBjb25zdCByZXN0b3JlTWVzc2FnZVN5bmMgPSB1c2VDYWxsYmFjaygobWVzc2FnZTogVXNlck1lc3NhZ2UpID0+IHtcbiAgICByZXdpbmRDb252ZXJzYXRpb25UbyhtZXNzYWdlKTtcbiAgICBjb25zdCByID0gdGV4dEZvclJlc3VibWl0KG1lc3NhZ2UpO1xuICAgIGlmIChyKSB7XG4gICAgICBzZXRJbnB1dFZhbHVlKHIudGV4dCk7XG4gICAgICBzZXRJbnB1dE1vZGUoci5tb2RlKTtcbiAgICB9XG5cbiAgICAvLyBSZXN0b3JlIHBhc3RlZCBpbWFnZXNcbiAgICBpZiAoQXJyYXkuaXNBcnJheShtZXNzYWdlLm1lc3NhZ2UuY29udGVudCkgJiYgbWVzc2FnZS5tZXNzYWdlLmNvbnRlbnQuc29tZShibG9jayA9PiBibG9jay50eXBlID09PSAnaW1hZ2UnKSkge1xuICAgICAgY29uc3QgaW1hZ2VCbG9ja3M6IEFycmF5PEltYWdlQmxvY2tQYXJhbT4gPSBtZXNzYWdlLm1lc3NhZ2UuY29udGVudC5maWx0ZXIoYmxvY2sgPT4gYmxvY2sudHlwZSA9PT0gJ2ltYWdlJyk7XG4gICAgICBpZiAoaW1hZ2VCbG9ja3MubGVuZ3RoID4gMCkge1xuICAgICAgICBjb25zdCBuZXdQYXN0ZWRDb250ZW50czogUmVjb3JkPG51bWJlciwgUGFzdGVkQ29udGVudD4gPSB7fTtcbiAgICAgICAgaW1hZ2VCbG9ja3MuZm9yRWFjaCgoYmxvY2ssIGluZGV4KSA9PiB7XG4gICAgICAgICAgaWYgKGJsb2NrLnNvdXJjZS50eXBlID09PSAnYmFzZTY0Jykge1xuICAgICAgICAgICAgY29uc3QgaWQgPSBtZXNzYWdlLmltYWdlUGFzdGVJZHM/LltpbmRleF0gPz8gaW5kZXggKyAxO1xuICAgICAgICAgICAgbmV3UGFzdGVkQ29udGVudHNbaWRdID0ge1xuICAgICAgICAgICAgICBpZCxcbiAgICAgICAgICAgICAgdHlwZTogJ2ltYWdlJyxcbiAgICAgICAgICAgICAgY29udGVudDogYmxvY2suc291cmNlLmRhdGEsXG4gICAgICAgICAgICAgIG1lZGlhVHlwZTogYmxvY2suc291cmNlLm1lZGlhX3R5cGVcbiAgICAgICAgICAgIH07XG4gICAgICAgICAgfVxuICAgICAgICB9KTtcbiAgICAgICAgc2V0UGFzdGVkQ29udGVudHMobmV3UGFzdGVkQ29udGVudHMpO1xuICAgICAgfVxuICAgIH1cbiAgfSwgW3Jld2luZENvbnZlcnNhdGlvblRvLCBzZXRJbnB1dFZhbHVlXSk7XG4gIHJlc3RvcmVNZXNzYWdlU3luY1JlZi5jdXJyZW50ID0gcmVzdG9yZU1lc3NhZ2VTeW5jO1xuXG4gIC8vIE1lc3NhZ2VTZWxlY3RvciBwYXRoOiBkZWZlciB2aWEgc2V0SW1tZWRpYXRlIHNvIHRoZSBcIkludGVycnVwdGVkXCIgbWVzc2FnZVxuICAvLyByZW5kZXJzIHRvIHN0YXRpYyBvdXRwdXQgYmVmb3JlIHJld2luZCDigJQgb3RoZXJ3aXNlIGl0IHJlbWFpbnMgdmVzdGlnaWFsXG4gIC8vIGF0IHRoZSB0b3Agb2YgdGhlIHNjcmVlbi5cbiAgY29uc3QgaGFuZGxlUmVzdG9yZU1lc3NhZ2UgPSB1c2VDYWxsYmFjayhhc3luYyAobWVzc2FnZTogVXNlck1lc3NhZ2UpID0+IHtcbiAgICBzZXRJbW1lZGlhdGUoKHJlc3RvcmUsIG1lc3NhZ2UpID0+IHJlc3RvcmUobWVzc2FnZSksIHJlc3RvcmVNZXNzYWdlU3luYywgbWVzc2FnZSk7XG4gIH0sIFtyZXN0b3JlTWVzc2FnZVN5bmNdKTtcblxuICAvLyBOb3QgbWVtb2l6ZWQg4oCUIGhvb2sgc3RvcmVzIGNhcHMgdmlhIHJlZiwgcmVhZHMgbGF0ZXN0IGNsb3N1cmUgYXQgZGlzcGF0Y2guXG4gIC8vIDI0LWNoYXIgcHJlZml4OiBkZXJpdmVVVUlEIHByZXNlcnZlcyBmaXJzdCAyNCwgcmVuZGVyYWJsZSB1dWlkIHByZWZpeC1tYXRjaGVzIHJhdyBzb3VyY2UuXG4gIGNvbnN0IGZpbmRSYXdJbmRleCA9ICh1dWlkOiBzdHJpbmcpID0+IHtcbiAgICBjb25zdCBwcmVmaXggPSB1dWlkLnNsaWNlKDAsIDI0KTtcbiAgICByZXR1cm4gbWVzc2FnZXMuZmluZEluZGV4KG0gPT4gbS51dWlkLnNsaWNlKDAsIDI0KSA9PT0gcHJlZml4KTtcbiAgfTtcbiAgY29uc3QgbWVzc2FnZUFjdGlvbkNhcHM6IE1lc3NhZ2VBY3Rpb25DYXBzID0ge1xuICAgIGNvcHk6IHRleHQgPT5cbiAgICAvLyBzZXRDbGlwYm9hcmQgUkVUVVJOUyBPU0MgNTIg4oCUIGNhbGxlciBtdXN0IHN0ZG91dC53cml0ZSAodG11eCBzaWRlLWVmZmVjdHMgbG9hZC1idWZmZXIsIGJ1dCB0aGF0J3MgdG11eC1vbmx5KS5cbiAgICB2b2lkIHNldENsaXBib2FyZCh0ZXh0KS50aGVuKHJhdyA9PiB7XG4gICAgICBpZiAocmF3KSBwcm9jZXNzLnN0ZG91dC53cml0ZShyYXcpO1xuICAgICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgICAgLy8gU2FtZSBrZXkgYXMgdGV4dC1zZWxlY3Rpb24gY29weSDigJQgcmVwZWF0ZWQgY29waWVzIHJlcGxhY2UgdG9hc3QsIGRvbid0IHF1ZXVlLlxuICAgICAgICBrZXk6ICdzZWxlY3Rpb24tY29waWVkJyxcbiAgICAgICAgdGV4dDogJ2NvcGllZCcsXG4gICAgICAgIGNvbG9yOiAnc3VjY2VzcycsXG4gICAgICAgIHByaW9yaXR5OiAnaW1tZWRpYXRlJyxcbiAgICAgICAgdGltZW91dE1zOiAyMDAwXG4gICAgICB9KTtcbiAgICB9KSxcbiAgICBlZGl0OiBhc3luYyBtc2cgPT4ge1xuICAgICAgLy8gU2FtZSBza2lwLWNvbmZpcm0gY2hlY2sgYXMgL3Jld2luZDogbG9zc2xlc3Mg4oaSIGRpcmVjdCwgZWxzZSBjb25maXJtIGRpYWxvZy5cbiAgICAgIGNvbnN0IHJhd0lkeCA9IGZpbmRSYXdJbmRleChtc2cudXVpZCk7XG4gICAgICBjb25zdCByYXcgPSByYXdJZHggPj0gMCA/IG1lc3NhZ2VzW3Jhd0lkeF0gOiB1bmRlZmluZWQ7XG4gICAgICBpZiAoIXJhdyB8fCAhc2VsZWN0YWJsZVVzZXJNZXNzYWdlc0ZpbHRlcihyYXcpKSByZXR1cm47XG4gICAgICBjb25zdCBub0ZpbGVDaGFuZ2VzID0gIShhd2FpdCBmaWxlSGlzdG9yeUhhc0FueUNoYW5nZXMoZmlsZUhpc3RvcnksIHJhdy51dWlkKSk7XG4gICAgICBjb25zdCBvbmx5U3ludGhldGljID0gbWVzc2FnZXNBZnRlckFyZU9ubHlTeW50aGV0aWMobWVzc2FnZXMsIHJhd0lkeCk7XG4gICAgICBpZiAobm9GaWxlQ2hhbmdlcyAmJiBvbmx5U3ludGhldGljKSB7XG4gICAgICAgIC8vIHJld2luZENvbnZlcnNhdGlvblRvJ3Mgc2V0TWVzc2FnZXMgcmFjZXMgc3RyZWFtIGFwcGVuZHMg4oCUIGNhbmNlbCBmaXJzdCAoaWRlbXBvdGVudCkuXG4gICAgICAgIG9uQ2FuY2VsKCk7XG4gICAgICAgIC8vIGhhbmRsZVJlc3RvcmVNZXNzYWdlIGFsc28gcmVzdG9yZXMgcGFzdGVkIGltYWdlcy5cbiAgICAgICAgdm9pZCBoYW5kbGVSZXN0b3JlTWVzc2FnZShyYXcpO1xuICAgICAgfSBlbHNlIHtcbiAgICAgICAgLy8gRGlhbG9nIHBhdGg6IG9uUHJlUmVzdG9yZSAoPSBvbkNhbmNlbCkgZmlyZXMgd2hlbiB1c2VyIENPTkZJUk1TLCBub3Qgb24gbmV2ZXJtaW5kLlxuICAgICAgICBzZXRNZXNzYWdlU2VsZWN0b3JQcmVzZWxlY3QocmF3KTtcbiAgICAgICAgc2V0SXNNZXNzYWdlU2VsZWN0b3JWaXNpYmxlKHRydWUpO1xuICAgICAgfVxuICAgIH1cbiAgfTtcbiAgY29uc3Qge1xuICAgIGVudGVyOiBlbnRlck1lc3NhZ2VBY3Rpb25zLFxuICAgIGhhbmRsZXJzOiBtZXNzYWdlQWN0aW9uSGFuZGxlcnNcbiAgfSA9IHVzZU1lc3NhZ2VBY3Rpb25zKGN1cnNvciwgc2V0Q3Vyc29yLCBjdXJzb3JOYXZSZWYsIG1lc3NhZ2VBY3Rpb25DYXBzKTtcbiAgYXN5bmMgZnVuY3Rpb24gb25Jbml0KCkge1xuICAgIHRyeSB7XG4gICAgICAvLyBBbHdheXMgdmVyaWZ5IEFQSSBrZXkgb24gc3RhcnR1cCwgc28gd2UgY2FuIHNob3cgdGhlIHVzZXIgYW4gZXJyb3IgaW4gdGhlXG4gICAgICAvLyBib3R0b20gcmlnaHQgY29ybmVyIG9mIHRoZSBzY3JlZW4gaWYgdGhlIEFQSSBrZXkgaXMgaW52YWxpZC5cbiAgICAgIHZvaWQgcmV2ZXJpZnkoKTtcblxuICAgICAgLy8gUG9wdWxhdGUgcmVhZEZpbGVTdGF0ZSB3aXRoIENMQVVERS5tZCBmaWxlcyBhdCBzdGFydHVwXG4gICAgICBjb25zdCBtZW1vcnlGaWxlcyA9IGF3YWl0IGdldE1lbW9yeUZpbGVzKCk7XG4gICAgICBpZiAobWVtb3J5RmlsZXMubGVuZ3RoID4gMCkge1xuICAgICAgICBjb25zdCBmaWxlTGlzdCA9IG1lbW9yeUZpbGVzLm1hcChmID0+IGAgIFske2YudHlwZX1dICR7Zi5wYXRofSAoJHtmLmNvbnRlbnQubGVuZ3RofSBjaGFycykke2YucGFyZW50ID8gYCAoaW5jbHVkZWQgYnkgJHtmLnBhcmVudH0pYCA6ICcnfWApLmpvaW4oJ1xcbicpO1xuICAgICAgICBsb2dGb3JEZWJ1Z2dpbmcoYExvYWRlZCAke21lbW9yeUZpbGVzLmxlbmd0aH0gQ0xBVURFLm1kL3J1bGVzIGZpbGVzOlxcbiR7ZmlsZUxpc3R9YCk7XG4gICAgICB9IGVsc2Uge1xuICAgICAgICBsb2dGb3JEZWJ1Z2dpbmcoJ05vIENMQVVERS5tZC9ydWxlcyBmaWxlcyBmb3VuZCcpO1xuICAgICAgfVxuICAgICAgZm9yIChjb25zdCBmaWxlIG9mIG1lbW9yeUZpbGVzKSB7XG4gICAgICAgIC8vIFdoZW4gdGhlIGluamVjdGVkIGNvbnRlbnQgZG9lc24ndCBtYXRjaCBkaXNrIChzdHJpcHBlZCBIVE1MIGNvbW1lbnRzLFxuICAgICAgICAvLyBzdHJpcHBlZCBmcm9udG1hdHRlciwgTUVNT1JZLm1kIHRydW5jYXRpb24pLCBjYWNoZSB0aGUgUkFXIGRpc2sgYnl0ZXNcbiAgICAgICAgLy8gd2l0aCBpc1BhcnRpYWxWaWV3IHNvIEVkaXQvV3JpdGUgcmVxdWlyZSBhIHJlYWwgUmVhZCBmaXJzdCB3aGlsZVxuICAgICAgICAvLyBnZXRDaGFuZ2VkRmlsZXMgKyBuZXN0ZWRfbWVtb3J5IGRlZHVwIHN0aWxsIHdvcmsuXG4gICAgICAgIHJlYWRGaWxlU3RhdGUuY3VycmVudC5zZXQoZmlsZS5wYXRoLCB7XG4gICAgICAgICAgY29udGVudDogZmlsZS5jb250ZW50RGlmZmVyc0Zyb21EaXNrID8gZmlsZS5yYXdDb250ZW50ID8/IGZpbGUuY29udGVudCA6IGZpbGUuY29udGVudCxcbiAgICAgICAgICB0aW1lc3RhbXA6IERhdGUubm93KCksXG4gICAgICAgICAgb2Zmc2V0OiB1bmRlZmluZWQsXG4gICAgICAgICAgbGltaXQ6IHVuZGVmaW5lZCxcbiAgICAgICAgICBpc1BhcnRpYWxWaWV3OiBmaWxlLmNvbnRlbnREaWZmZXJzRnJvbURpc2tcbiAgICAgICAgfSk7XG4gICAgICB9XG5cbiAgICAgIC8vIEluaXRpYWwgbWVzc2FnZSBoYW5kbGluZyBpcyBkb25lIHZpYSB0aGUgaW5pdGlhbE1lc3NhZ2UgZWZmZWN0XG4gICAgfSBjYXRjaCAoZXJyb3IpIHtcbiAgICAgIGNvbnN0IGluaXRFcnJvciA9IGVycm9yIGluc3RhbmNlb2YgRXJyb3IgPyBlcnJvciA6IG5ldyBFcnJvcihTdHJpbmcoZXJyb3IpKTtcbiAgICAgIGxvZ0ZvckRlYnVnZ2luZyhgW1JFUEw6aW5pdF0gJHtpbml0RXJyb3Iuc3RhY2sgPz8gaW5pdEVycm9yLm1lc3NhZ2V9YCwge1xuICAgICAgICBsZXZlbDogJ2Vycm9yJ1xuICAgICAgfSk7XG4gICAgICBsb2dFcnJvcihpbml0RXJyb3IpO1xuICAgICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgICAga2V5OiAncmVzdG9yZWQtcmVwbC1pbml0LWZhaWxlZCcsXG4gICAgICAgIGpzeDogPD5cbiAgICAgICAgICAgIDxUZXh0IGNvbG9yPVwid2FybmluZ1wiPnN0YXJ0dXAgZGVncmFkZWQ8L1RleHQ+XG4gICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj4gwrcgUkVQTCBpbml0IGZhaWxlZCwgcnVubmluZyBpbiBmYWxsYmFjayBtb2RlPC9UZXh0PlxuICAgICAgICAgIDwvPixcbiAgICAgICAgcHJpb3JpdHk6ICdoaWdoJ1xuICAgICAgfSk7XG4gICAgfVxuICB9XG5cbiAgLy8gUmVnaXN0ZXIgY29zdCBzdW1tYXJ5IHRyYWNrZXJcbiAgdXNlQ29zdFN1bW1hcnkodXNlRnBzTWV0cmljcygpKTtcblxuICAvLyBSZWNvcmQgdHJhbnNjcmlwdHMgbG9jYWxseSwgZm9yIGRlYnVnZ2luZyBhbmQgY29udmVyc2F0aW9uIHJlY292ZXJ5XG4gIC8vIERvbid0IHJlY29yZCBjb252ZXJzYXRpb24gaWYgd2Ugb25seSBoYXZlIGluaXRpYWwgbWVzc2FnZXM7IG9wdGltaXplc1xuICAvLyB0aGUgY2FzZSB3aGVyZSB1c2VyIHJlc3VtZXMgYSBjb252ZXJzYXRpb24gdGhlbiBxdWl0ZXMgYmVmb3JlIGRvaW5nXG4gIC8vIGFueXRoaW5nIGVsc2VcbiAgdXNlTG9nTWVzc2FnZXMobWVzc2FnZXMsIG1lc3NhZ2VzLmxlbmd0aCA9PT0gaW5pdGlhbE1lc3NhZ2VzPy5sZW5ndGgpO1xuXG4gIC8vIFJFUEwgQnJpZGdlOiByZXBsaWNhdGUgdXNlci9hc3Npc3RhbnQgbWVzc2FnZXMgdG8gdGhlIGJyaWRnZSBzZXNzaW9uXG4gIC8vIGZvciByZW1vdGUgYWNjZXNzIHZpYSBjbGF1ZGUuYWkuIE5vLW9wIGluIGV4dGVybmFsIGJ1aWxkcyBvciB3aGVuIG5vdCBlbmFibGVkLlxuICBjb25zdCB7XG4gICAgc2VuZEJyaWRnZVJlc3VsdFxuICB9ID0gdXNlUmVwbEJyaWRnZShtZXNzYWdlcywgc2V0TWVzc2FnZXMsIGFib3J0Q29udHJvbGxlclJlZiwgY29tbWFuZHMsIG1haW5Mb29wTW9kZWwpO1xuICBzZW5kQnJpZGdlUmVzdWx0UmVmLmN1cnJlbnQgPSBzZW5kQnJpZGdlUmVzdWx0O1xuICB1c2VBZnRlckZpcnN0UmVuZGVyKCk7XG5cbiAgLy8gVHJhY2sgcHJvbXB0IHF1ZXVlIHVzYWdlIGZvciBhbmFseXRpY3MuIEZpcmUgb25jZSBwZXIgdHJhbnNpdGlvbiBmcm9tXG4gIC8vIGVtcHR5IHRvIG5vbi1lbXB0eSwgbm90IG9uIGV2ZXJ5IGxlbmd0aCBjaGFuZ2UgLS0gb3RoZXJ3aXNlIGEgcmVuZGVyIGxvb3BcbiAgLy8gKGNvbmN1cnJlbnQgb25RdWVyeSB0aHJhc2hpbmcsIGV0Yy4pIHNwYW1zIHNhdmVHbG9iYWxDb25maWcsIHdoaWNoIGhpdHNcbiAgLy8gRUxPQ0tFRCB1bmRlciBjb25jdXJyZW50IHNlc3Npb25zIGFuZCBmYWxscyBiYWNrIHRvIHVubG9ja2VkIHdyaXRlcy5cbiAgLy8gVGhhdCB3cml0ZSBzdG9ybSBpcyB0aGUgcHJpbWFyeSB0cmlnZ2VyIGZvciB+Ly5jbGF1ZGUuanNvbiBjb3JydXB0aW9uXG4gIC8vIChHSCAjMzExNykuXG4gIGNvbnN0IGhhc0NvdW50ZWRRdWV1ZVVzZVJlZiA9IHVzZVJlZihmYWxzZSk7XG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKHF1ZXVlZENvbW1hbmRzLmxlbmd0aCA8IDEpIHtcbiAgICAgIGhhc0NvdW50ZWRRdWV1ZVVzZVJlZi5jdXJyZW50ID0gZmFsc2U7XG4gICAgICByZXR1cm47XG4gICAgfVxuICAgIGlmIChoYXNDb3VudGVkUXVldWVVc2VSZWYuY3VycmVudCkgcmV0dXJuO1xuICAgIGhhc0NvdW50ZWRRdWV1ZVVzZVJlZi5jdXJyZW50ID0gdHJ1ZTtcbiAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4gKHtcbiAgICAgIC4uLmN1cnJlbnQsXG4gICAgICBwcm9tcHRRdWV1ZVVzZUNvdW50OiAoY3VycmVudC5wcm9tcHRRdWV1ZVVzZUNvdW50ID8/IDApICsgMVxuICAgIH0pKTtcbiAgfSwgW3F1ZXVlZENvbW1hbmRzLmxlbmd0aF0pO1xuXG4gIC8vIFByb2Nlc3MgcXVldWVkIGNvbW1hbmRzIHdoZW4gcXVlcnkgY29tcGxldGVzIGFuZCBxdWV1ZSBoYXMgaXRlbXNcblxuICBjb25zdCBleGVjdXRlUXVldWVkSW5wdXQgPSB1c2VDYWxsYmFjayhhc3luYyAocXVldWVkQ29tbWFuZHM6IFF1ZXVlZENvbW1hbmRbXSkgPT4ge1xuICAgIGF3YWl0IGhhbmRsZVByb21wdFN1Ym1pdCh7XG4gICAgICBoZWxwZXJzOiB7XG4gICAgICAgIHNldEN1cnNvck9mZnNldDogKCkgPT4ge30sXG4gICAgICAgIGNsZWFyQnVmZmVyOiAoKSA9PiB7fSxcbiAgICAgICAgcmVzZXRIaXN0b3J5OiAoKSA9PiB7fVxuICAgICAgfSxcbiAgICAgIHF1ZXJ5R3VhcmQsXG4gICAgICBjb21tYW5kcyxcbiAgICAgIG9uSW5wdXRDaGFuZ2U6ICgpID0+IHt9LFxuICAgICAgc2V0UGFzdGVkQ29udGVudHM6ICgpID0+IHt9LFxuICAgICAgc2V0VG9vbEpTWCxcbiAgICAgIGdldFRvb2xVc2VDb250ZXh0LFxuICAgICAgbWVzc2FnZXMsXG4gICAgICBtYWluTG9vcE1vZGVsLFxuICAgICAgaWRlU2VsZWN0aW9uLFxuICAgICAgc2V0VXNlcklucHV0T25Qcm9jZXNzaW5nLFxuICAgICAgc2V0QWJvcnRDb250cm9sbGVyLFxuICAgICAgb25RdWVyeSxcbiAgICAgIHNldEFwcFN0YXRlLFxuICAgICAgcXVlcnlTb3VyY2U6IGdldFF1ZXJ5U291cmNlRm9yUkVQTCgpLFxuICAgICAgb25CZWZvcmVRdWVyeSxcbiAgICAgIGNhblVzZVRvb2wsXG4gICAgICBhZGROb3RpZmljYXRpb24sXG4gICAgICBzZXRNZXNzYWdlcyxcbiAgICAgIHF1ZXVlZENvbW1hbmRzXG4gICAgfSk7XG4gIH0sIFtxdWVyeUd1YXJkLCBjb21tYW5kcywgc2V0VG9vbEpTWCwgZ2V0VG9vbFVzZUNvbnRleHQsIG1lc3NhZ2VzLCBtYWluTG9vcE1vZGVsLCBpZGVTZWxlY3Rpb24sIHNldFVzZXJJbnB1dE9uUHJvY2Vzc2luZywgY2FuVXNlVG9vbCwgc2V0QWJvcnRDb250cm9sbGVyLCBvblF1ZXJ5LCBhZGROb3RpZmljYXRpb24sIHNldEFwcFN0YXRlLCBvbkJlZm9yZVF1ZXJ5XSk7XG4gIHVzZVF1ZXVlUHJvY2Vzc29yKHtcbiAgICBleGVjdXRlUXVldWVkSW5wdXQsXG4gICAgaGFzQWN0aXZlTG9jYWxKc3hVSTogaXNTaG93aW5nTG9jYWxKU1hDb21tYW5kLFxuICAgIHF1ZXJ5R3VhcmRcbiAgfSk7XG5cbiAgLy8gV2UnbGwgdXNlIHRoZSBnbG9iYWwgbGFzdEludGVyYWN0aW9uVGltZSBmcm9tIHN0YXRlLnRzXG5cbiAgLy8gVXBkYXRlIGxhc3QgaW50ZXJhY3Rpb24gdGltZSB3aGVuIGlucHV0IGNoYW5nZXMuXG4gIC8vIE11c3QgYmUgaW1tZWRpYXRlIGJlY2F1c2UgdXNlRWZmZWN0IHJ1bnMgYWZ0ZXIgdGhlIEluayByZW5kZXIgY3ljbGUgZmx1c2guXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgYWN0aXZpdHlNYW5hZ2VyLnJlY29yZFVzZXJBY3Rpdml0eSgpO1xuICAgIHVwZGF0ZUxhc3RJbnRlcmFjdGlvblRpbWUodHJ1ZSk7XG4gIH0sIFtpbnB1dFZhbHVlLCBzdWJtaXRDb3VudF0pO1xuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGlmIChzdWJtaXRDb3VudCA9PT0gMSkge1xuICAgICAgc3RhcnRCYWNrZ3JvdW5kSG91c2VrZWVwaW5nKCk7XG4gICAgfVxuICB9LCBbc3VibWl0Q291bnRdKTtcblxuICAvLyBTaG93IG5vdGlmaWNhdGlvbiB3aGVuIENsYXVkZSBpcyBkb25lIHJlc3BvbmRpbmcgYW5kIHVzZXIgaXMgaWRsZVxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIC8vIERvbid0IHNldCB1cCBub3RpZmljYXRpb24gaWYgQ2xhdWRlIGlzIGJ1c3lcbiAgICBpZiAoaXNMb2FkaW5nKSByZXR1cm47XG5cbiAgICAvLyBPbmx5IGVuYWJsZSBub3RpZmljYXRpb25zIGFmdGVyIHRoZSBmaXJzdCBuZXcgaW50ZXJhY3Rpb24gaW4gdGhpcyBzZXNzaW9uXG4gICAgaWYgKHN1Ym1pdENvdW50ID09PSAwKSByZXR1cm47XG5cbiAgICAvLyBObyBxdWVyeSBoYXMgY29tcGxldGVkIHlldFxuICAgIGlmIChsYXN0UXVlcnlDb21wbGV0aW9uVGltZSA9PT0gMCkgcmV0dXJuO1xuXG4gICAgLy8gU2V0IHRpbWVvdXQgdG8gY2hlY2sgaWRsZSBzdGF0ZVxuICAgIGNvbnN0IHRpbWVyID0gc2V0VGltZW91dCgobGFzdFF1ZXJ5Q29tcGxldGlvblRpbWUsIGlzTG9hZGluZywgdG9vbEpTWCwgZm9jdXNlZElucHV0RGlhbG9nUmVmLCB0ZXJtaW5hbCkgPT4ge1xuICAgICAgLy8gQ2hlY2sgaWYgdXNlciBoYXMgaW50ZXJhY3RlZCBzaW5jZSB0aGUgcmVzcG9uc2UgZW5kZWRcbiAgICAgIGNvbnN0IGxhc3RVc2VySW50ZXJhY3Rpb24gPSBnZXRMYXN0SW50ZXJhY3Rpb25UaW1lKCk7XG4gICAgICBpZiAobGFzdFVzZXJJbnRlcmFjdGlvbiA+IGxhc3RRdWVyeUNvbXBsZXRpb25UaW1lKSB7XG4gICAgICAgIC8vIFVzZXIgaGFzIGludGVyYWN0ZWQgc2luY2UgQ2xhdWRlIGZpbmlzaGVkIC0gdGhleSdyZSBub3QgaWRsZSwgZG9uJ3Qgbm90aWZ5XG4gICAgICAgIHJldHVybjtcbiAgICAgIH1cblxuICAgICAgLy8gVXNlciBoYXNuJ3QgaW50ZXJhY3RlZCBzaW5jZSByZXNwb25zZSBlbmRlZCwgY2hlY2sgb3RoZXIgY29uZGl0aW9uc1xuICAgICAgY29uc3QgaWRsZVRpbWVTaW5jZVJlc3BvbnNlID0gRGF0ZS5ub3coKSAtIGxhc3RRdWVyeUNvbXBsZXRpb25UaW1lO1xuICAgICAgaWYgKCFpc0xvYWRpbmcgJiYgIXRvb2xKU1ggJiZcbiAgICAgIC8vIFVzZSByZWYgdG8gZ2V0IGN1cnJlbnQgZGlhbG9nIHN0YXRlLCBhdm9pZGluZyBzdGFsZSBjbG9zdXJlXG4gICAgICBmb2N1c2VkSW5wdXREaWFsb2dSZWYuY3VycmVudCA9PT0gdW5kZWZpbmVkICYmIGlkbGVUaW1lU2luY2VSZXNwb25zZSA+PSBnZXRHbG9iYWxDb25maWcoKS5tZXNzYWdlSWRsZU5vdGlmVGhyZXNob2xkTXMpIHtcbiAgICAgICAgdm9pZCBzZW5kTm90aWZpY2F0aW9uKHtcbiAgICAgICAgICBtZXNzYWdlOiBgJHtMT09NX1BST0RVQ1RfTkFNRX0gaXMgd2FpdGluZyBmb3IgeW91ciBpbnB1dGAsXG4gICAgICAgICAgbm90aWZpY2F0aW9uVHlwZTogJ2lkbGVfcHJvbXB0J1xuICAgICAgICB9LCB0ZXJtaW5hbCk7XG4gICAgICB9XG4gICAgfSwgZ2V0R2xvYmFsQ29uZmlnKCkubWVzc2FnZUlkbGVOb3RpZlRocmVzaG9sZE1zLCBsYXN0UXVlcnlDb21wbGV0aW9uVGltZSwgaXNMb2FkaW5nLCB0b29sSlNYLCBmb2N1c2VkSW5wdXREaWFsb2dSZWYsIHRlcm1pbmFsKTtcbiAgICByZXR1cm4gKCkgPT4gY2xlYXJUaW1lb3V0KHRpbWVyKTtcbiAgfSwgW2lzTG9hZGluZywgdG9vbEpTWCwgc3VibWl0Q291bnQsIGxhc3RRdWVyeUNvbXBsZXRpb25UaW1lLCB0ZXJtaW5hbF0pO1xuXG4gIC8vIElkbGUtcmV0dXJuIGhpbnQ6IHNob3cgbm90aWZpY2F0aW9uIHdoZW4gaWRsZSB0aHJlc2hvbGQgaXMgZXhjZWVkZWQuXG4gIC8vIFRpbWVyIGZpcmVzIGFmdGVyIHRoZSBjb25maWd1cmVkIGlkbGUgcGVyaW9kOyBub3RpZmljYXRpb24gcGVyc2lzdHMgdW50aWxcbiAgLy8gZGlzbWlzc2VkIG9yIHRoZSB1c2VyIHN1Ym1pdHMuXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKGxhc3RRdWVyeUNvbXBsZXRpb25UaW1lID09PSAwKSByZXR1cm47XG4gICAgaWYgKGlzTG9hZGluZykgcmV0dXJuO1xuICAgIGNvbnN0IHdpbGxvd01vZGU6IHN0cmluZyA9IGdldEZlYXR1cmVWYWx1ZV9DQUNIRURfTUFZX0JFX1NUQUxFKCd0ZW5ndV93aWxsb3dfbW9kZScsICdvZmYnKTtcbiAgICBpZiAod2lsbG93TW9kZSAhPT0gJ2hpbnQnICYmIHdpbGxvd01vZGUgIT09ICdoaW50X3YyJykgcmV0dXJuO1xuICAgIGlmIChnZXRHbG9iYWxDb25maWcoKS5pZGxlUmV0dXJuRGlzbWlzc2VkKSByZXR1cm47XG4gICAgY29uc3QgdG9rZW5UaHJlc2hvbGQgPSBOdW1iZXIocHJvY2Vzcy5lbnYuQ0xBVURFX0NPREVfSURMRV9UT0tFTl9USFJFU0hPTEQgPz8gMTAwXzAwMCk7XG4gICAgaWYgKGdldFRvdGFsSW5wdXRUb2tlbnMoKSA8IHRva2VuVGhyZXNob2xkKSByZXR1cm47XG4gICAgY29uc3QgaWRsZVRocmVzaG9sZE1zID0gTnVtYmVyKHByb2Nlc3MuZW52LkNMQVVERV9DT0RFX0lETEVfVEhSRVNIT0xEX01JTlVURVMgPz8gNzUpICogNjBfMDAwO1xuICAgIGNvbnN0IGVsYXBzZWQgPSBEYXRlLm5vdygpIC0gbGFzdFF1ZXJ5Q29tcGxldGlvblRpbWU7XG4gICAgY29uc3QgcmVtYWluaW5nID0gaWRsZVRocmVzaG9sZE1zIC0gZWxhcHNlZDtcbiAgICBjb25zdCB0aW1lciA9IHNldFRpbWVvdXQoKGxxY3QsIGFkZE5vdGlmLCBtc2dzUmVmLCBtb2RlLCBoaW50UmVmKSA9PiB7XG4gICAgICBpZiAobXNnc1JlZi5jdXJyZW50Lmxlbmd0aCA9PT0gMCkgcmV0dXJuO1xuICAgICAgY29uc3QgdG90YWxUb2tlbnMgPSBnZXRUb3RhbElucHV0VG9rZW5zKCk7XG4gICAgICBjb25zdCBmb3JtYXR0ZWRUb2tlbnMgPSBmb3JtYXRUb2tlbnModG90YWxUb2tlbnMpO1xuICAgICAgY29uc3QgaWRsZU1pbnV0ZXMgPSAoRGF0ZS5ub3coKSAtIGxxY3QpIC8gNjBfMDAwO1xuICAgICAgYWRkTm90aWYoe1xuICAgICAgICBrZXk6ICdpZGxlLXJldHVybi1oaW50JyxcbiAgICAgICAganN4OiBtb2RlID09PSAnaGludF92MicgPyA8PlxuICAgICAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPm5ldyB0YXNrPyA8L1RleHQ+XG4gICAgICAgICAgICAgICAgPFRleHQgY29sb3I9XCJzdWdnZXN0aW9uXCI+L2NsZWFyPC9UZXh0PlxuICAgICAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPiB0byBzYXZlIDwvVGV4dD5cbiAgICAgICAgICAgICAgICA8VGV4dCBjb2xvcj1cInN1Z2dlc3Rpb25cIj57Zm9ybWF0dGVkVG9rZW5zfSB0b2tlbnM8L1RleHQ+XG4gICAgICAgICAgICAgIDwvPiA6IDxUZXh0IGNvbG9yPVwid2FybmluZ1wiPlxuICAgICAgICAgICAgICAgIG5ldyB0YXNrPyAvY2xlYXIgdG8gc2F2ZSB7Zm9ybWF0dGVkVG9rZW5zfSB0b2tlbnNcbiAgICAgICAgICAgICAgPC9UZXh0PixcbiAgICAgICAgcHJpb3JpdHk6ICdtZWRpdW0nLFxuICAgICAgICAvLyBQZXJzaXN0IHVudGlsIHN1Ym1pdCDigJQgdGhlIGhpbnQgZmlyZXMgYXQgVCs3NW1pbiBpZGxlLCB1c2VyIG1heVxuICAgICAgICAvLyBub3QgcmV0dXJuIGZvciBob3Vycy4gcmVtb3ZlTm90aWZpY2F0aW9uIGluIHVzZUVmZmVjdCBjbGVhbnVwXG4gICAgICAgIC8vIGhhbmRsZXMgZGlzbWlzc2FsLiAweDdGRkZGRkZGID0gc2V0VGltZW91dCBtYXggKH4yNC44IGRheXMpLlxuICAgICAgICB0aW1lb3V0TXM6IDB4N2ZmZmZmZmZcbiAgICAgIH0pO1xuICAgICAgaGludFJlZi5jdXJyZW50ID0gbW9kZTtcbiAgICAgIGxvZ0V2ZW50KCd0ZW5ndV9pZGxlX3JldHVybl9hY3Rpb24nLCB7XG4gICAgICAgIGFjdGlvbjogJ2hpbnRfc2hvd24nIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICAgIHZhcmlhbnQ6IG1vZGUgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgaWRsZU1pbnV0ZXM6IE1hdGgucm91bmQoaWRsZU1pbnV0ZXMpLFxuICAgICAgICBtZXNzYWdlQ291bnQ6IG1zZ3NSZWYuY3VycmVudC5sZW5ndGgsXG4gICAgICAgIHRvdGFsSW5wdXRUb2tlbnM6IHRvdGFsVG9rZW5zXG4gICAgICB9KTtcbiAgICB9LCBNYXRoLm1heCgwLCByZW1haW5pbmcpLCBsYXN0UXVlcnlDb21wbGV0aW9uVGltZSwgYWRkTm90aWZpY2F0aW9uLCBtZXNzYWdlc1JlZiwgd2lsbG93TW9kZSwgaWRsZUhpbnRTaG93blJlZik7XG4gICAgcmV0dXJuICgpID0+IHtcbiAgICAgIGNsZWFyVGltZW91dCh0aW1lcik7XG4gICAgICByZW1vdmVOb3RpZmljYXRpb24oJ2lkbGUtcmV0dXJuLWhpbnQnKTtcbiAgICAgIGlkbGVIaW50U2hvd25SZWYuY3VycmVudCA9IGZhbHNlO1xuICAgIH07XG4gIH0sIFtsYXN0UXVlcnlDb21wbGV0aW9uVGltZSwgaXNMb2FkaW5nLCBhZGROb3RpZmljYXRpb24sIHJlbW92ZU5vdGlmaWNhdGlvbl0pO1xuXG4gIC8vIFN1Ym1pdHMgaW5jb21pbmcgcHJvbXB0cyBmcm9tIHRlYW1tYXRlIG1lc3NhZ2VzIG9yIHRhc2tzIG1vZGUgYXMgbmV3IHR1cm5zXG4gIC8vIFJldHVybnMgdHJ1ZSBpZiBzdWJtaXNzaW9uIHN1Y2NlZWRlZCwgZmFsc2UgaWYgYSBxdWVyeSBpcyBhbHJlYWR5IHJ1bm5pbmdcbiAgY29uc3QgaGFuZGxlSW5jb21pbmdQcm9tcHQgPSB1c2VDYWxsYmFjaygoY29udGVudDogc3RyaW5nLCBvcHRpb25zPzoge1xuICAgIGlzTWV0YT86IGJvb2xlYW47XG4gIH0pOiBib29sZWFuID0+IHtcbiAgICBpZiAocXVlcnlHdWFyZC5pc0FjdGl2ZSkgcmV0dXJuIGZhbHNlO1xuXG4gICAgLy8gRGVmZXIgdG8gdXNlci1xdWV1ZWQgY29tbWFuZHMg4oCUIHVzZXIgaW5wdXQgYWx3YXlzIHRha2VzIHByaW9yaXR5XG4gICAgLy8gb3ZlciBzeXN0ZW0gbWVzc2FnZXMgKHRlYW1tYXRlIG1lc3NhZ2VzLCB0YXNrIGxpc3QgaXRlbXMsIGV0Yy4pXG4gICAgLy8gUmVhZCBmcm9tIHRoZSBtb2R1bGUtbGV2ZWwgc3RvcmUgYXQgY2FsbCB0aW1lIChub3QgdGhlIHJlbmRlci10aW1lXG4gICAgLy8gc25hcHNob3QpIHRvIGF2b2lkIGEgc3RhbGUgY2xvc3VyZSDigJQgdGhpcyBjYWxsYmFjaydzIGRlcHMgZG9uJ3RcbiAgICAvLyBpbmNsdWRlIHRoZSBxdWV1ZS5cbiAgICBpZiAoZ2V0Q29tbWFuZFF1ZXVlKCkuc29tZShjbWQgPT4gY21kLm1vZGUgPT09ICdwcm9tcHQnIHx8IGNtZC5tb2RlID09PSAnYmFzaCcpKSB7XG4gICAgICByZXR1cm4gZmFsc2U7XG4gICAgfVxuICAgIGNvbnN0IG5ld0Fib3J0Q29udHJvbGxlciA9IGNyZWF0ZUFib3J0Q29udHJvbGxlcigpO1xuICAgIHNldEFib3J0Q29udHJvbGxlcihuZXdBYm9ydENvbnRyb2xsZXIpO1xuXG4gICAgLy8gQ3JlYXRlIGEgdXNlciBtZXNzYWdlIHdpdGggdGhlIGZvcm1hdHRlZCBjb250ZW50IChpbmNsdWRlcyBYTUwgd3JhcHBlcilcbiAgICBjb25zdCB1c2VyTWVzc2FnZSA9IGNyZWF0ZVVzZXJNZXNzYWdlKHtcbiAgICAgIGNvbnRlbnQsXG4gICAgICBpc01ldGE6IG9wdGlvbnM/LmlzTWV0YSA/IHRydWUgOiB1bmRlZmluZWRcbiAgICB9KTtcbiAgICB2b2lkIG9uUXVlcnkoW3VzZXJNZXNzYWdlXSwgbmV3QWJvcnRDb250cm9sbGVyLCB0cnVlLCBbXSwgbWFpbkxvb3BNb2RlbCk7XG4gICAgcmV0dXJuIHRydWU7XG4gIH0sIFtvblF1ZXJ5LCBtYWluTG9vcE1vZGVsLCBzdG9yZV0pO1xuXG4gIC8vIFZvaWNlIGlucHV0IGludGVncmF0aW9uIChWT0lDRV9NT0RFIGJ1aWxkcyBvbmx5KVxuICBjb25zdCB2b2ljZSA9IGZlYXR1cmUoJ1ZPSUNFX01PREUnKSA/XG4gIC8vIGJpb21lLWlnbm9yZSBsaW50L2NvcnJlY3RuZXNzL3VzZUhvb2tBdFRvcExldmVsOiBmZWF0dXJlKCkgaXMgYSBjb21waWxlLXRpbWUgY29uc3RhbnRcbiAgdXNlVm9pY2VJbnRlZ3JhdGlvbih7XG4gICAgc2V0SW5wdXRWYWx1ZVJhdyxcbiAgICBpbnB1dFZhbHVlUmVmLFxuICAgIGluc2VydFRleHRSZWZcbiAgfSkgOiB7XG4gICAgc3RyaXBUcmFpbGluZzogKCkgPT4gMCxcbiAgICBoYW5kbGVLZXlFdmVudDogKCkgPT4ge30sXG4gICAgcmVzZXRBbmNob3I6ICgpID0+IHt9LFxuICAgIGludGVyaW1SYW5nZTogbnVsbFxuICB9O1xuICB1c2VJbmJveFBvbGxlcih7XG4gICAgZW5hYmxlZDogaXNBZ2VudFN3YXJtc0VuYWJsZWQoKSxcbiAgICBpc0xvYWRpbmcsXG4gICAgZm9jdXNlZElucHV0RGlhbG9nLFxuICAgIG9uU3VibWl0TWVzc2FnZTogaGFuZGxlSW5jb21pbmdQcm9tcHRcbiAgfSk7XG4gIHVzZU1haWxib3hCcmlkZ2Uoe1xuICAgIGlzTG9hZGluZyxcbiAgICBvblN1Ym1pdE1lc3NhZ2U6IGhhbmRsZUluY29taW5nUHJvbXB0XG4gIH0pO1xuXG4gIC8vIFNjaGVkdWxlZCB0YXNrcyBmcm9tIC5jbGF1ZGUvc2NoZWR1bGVkX3Rhc2tzLmpzb24gKENyb25DcmVhdGUvRGVsZXRlL0xpc3QpXG4gIGlmIChmZWF0dXJlKCdBR0VOVF9UUklHR0VSUycpKSB7XG4gICAgLy8gQXNzaXN0YW50IG1vZGUgYnlwYXNzZXMgdGhlIGlzTG9hZGluZyBnYXRlICh0aGUgcHJvYWN0aXZlIHRpY2sg4oaSXG4gICAgLy8gU2xlZXAg4oaSIHRpY2sgbG9vcCB3b3VsZCBvdGhlcndpc2Ugc3RhcnZlIHRoZSBzY2hlZHVsZXIpLlxuICAgIC8vIGthaXJvc0VuYWJsZWQgaXMgc2V0IG9uY2UgaW4gaW5pdGlhbFN0YXRlIChtYWluLnRzeCkgYW5kIG5ldmVyIG11dGF0ZWQg4oCUIG5vXG4gICAgLy8gc3Vic2NyaXB0aW9uIG5lZWRlZC4gVGhlIHRlbmd1X2thaXJvc19jcm9uIHJ1bnRpbWUgZ2F0ZSBpcyBjaGVja2VkIGluc2lkZVxuICAgIC8vIHVzZVNjaGVkdWxlZFRhc2tzJ3MgZWZmZWN0IChub3QgaGVyZSkgc2luY2Ugd3JhcHBpbmcgYSBob29rIGNhbGwgaW4gYSBkeW5hbWljXG4gICAgLy8gY29uZGl0aW9uIHdvdWxkIGJyZWFrIHJ1bGVzLW9mLWhvb2tzLlxuICAgIGNvbnN0IGFzc2lzdGFudE1vZGUgPSBzdG9yZS5nZXRTdGF0ZSgpLmthaXJvc0VuYWJsZWQ7XG4gICAgLy8gYmlvbWUtaWdub3JlIGxpbnQvY29ycmVjdG5lc3MvdXNlSG9va0F0VG9wTGV2ZWw6IGZlYXR1cmUoKSBpcyBhIGNvbXBpbGUtdGltZSBjb25zdGFudFxuICAgIHVzZVNjaGVkdWxlZFRhc2tzISh7XG4gICAgICBpc0xvYWRpbmcsXG4gICAgICBhc3Npc3RhbnRNb2RlLFxuICAgICAgc2V0TWVzc2FnZXNcbiAgICB9KTtcbiAgfVxuXG4gIC8vIE5vdGU6IFBlcm1pc3Npb24gcG9sbGluZyBpcyBub3cgaGFuZGxlZCBieSB1c2VJbmJveFBvbGxlclxuICAvLyAtIFdvcmtlcnMgcmVjZWl2ZSBwZXJtaXNzaW9uIHJlc3BvbnNlcyB2aWEgbWFpbGJveCBtZXNzYWdlc1xuICAvLyAtIExlYWRlcnMgcmVjZWl2ZSBwZXJtaXNzaW9uIHJlcXVlc3RzIHZpYSBtYWlsYm94IG1lc3NhZ2VzXG5cblxuICAvLyBBYm9ydCB0aGUgY3VycmVudCBvcGVyYXRpb24gd2hlbiBhICdub3cnIHByaW9yaXR5IG1lc3NhZ2UgYXJyaXZlc1xuICAvLyAoZS5nLiBmcm9tIGEgY2hhdCBVSSBjbGllbnQgdmlhIFVEUykuXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKHF1ZXVlZENvbW1hbmRzLnNvbWUoY21kID0+IGNtZC5wcmlvcml0eSA9PT0gJ25vdycpKSB7XG4gICAgICBhYm9ydENvbnRyb2xsZXJSZWYuY3VycmVudD8uYWJvcnQoJ2ludGVycnVwdCcpO1xuICAgIH1cbiAgfSwgW3F1ZXVlZENvbW1hbmRzXSk7XG5cbiAgLy8gSW5pdGlhbCBsb2FkXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgdm9pZCBvbkluaXQoKS5jYXRjaChlcnJvciA9PiB7XG4gICAgICBjb25zdCBpbml0RXJyb3IgPSBlcnJvciBpbnN0YW5jZW9mIEVycm9yID8gZXJyb3IgOiBuZXcgRXJyb3IoU3RyaW5nKGVycm9yKSk7XG4gICAgICBsb2dGb3JEZWJ1Z2dpbmcoYFtSRVBMOmluaXQ6dW5oYW5kbGVkXSAke2luaXRFcnJvci5zdGFjayA/PyBpbml0RXJyb3IubWVzc2FnZX1gLCB7XG4gICAgICAgIGxldmVsOiAnZXJyb3InXG4gICAgICB9KTtcbiAgICAgIGxvZ0Vycm9yKGluaXRFcnJvcik7XG4gICAgfSk7XG5cbiAgICAvLyBDbGVhbnVwIG9uIHVubW91bnRcbiAgICByZXR1cm4gKCkgPT4ge1xuICAgICAgdm9pZCBkaWFnbm9zdGljVHJhY2tlci5zaHV0ZG93bigpO1xuICAgIH07XG4gICAgLy8gVE9ETzogZml4IHRoaXNcbiAgICAvLyBlc2xpbnQtZGlzYWJsZS1uZXh0LWxpbmUgcmVhY3QtaG9va3MvZXhoYXVzdGl2ZS1kZXBzXG4gIH0sIFtdKTtcblxuICAvLyBMaXN0ZW4gZm9yIHN1c3BlbmQvcmVzdW1lIGV2ZW50c1xuICBjb25zdCB7XG4gICAgaW50ZXJuYWxfZXZlbnRFbWl0dGVyXG4gIH0gPSB1c2VTdGRpbigpO1xuICBjb25zdCBbcmVtb3VudEtleSwgc2V0UmVtb3VudEtleV0gPSB1c2VTdGF0ZSgwKTtcbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBjb25zdCBoYW5kbGVTdXNwZW5kID0gKCkgPT4ge1xuICAgICAgLy8gUHJpbnQgc3VzcGVuc2lvbiBpbnN0cnVjdGlvbnNcbiAgICAgIHByb2Nlc3Muc3Rkb3V0LndyaXRlKGBcXG4ke0xPT01fUFJPRFVDVF9OQU1FfSBoYXMgYmVlbiBzdXNwZW5kZWQuIFJ1biBcXGBmZ1xcYCB0byBicmluZyAke0xPT01fUFJPRFVDVF9OQU1FfSBiYWNrLlxcbk5vdGU6IGN0cmwgKyB6IG5vdyBzdXNwZW5kcyAke0xPT01fUFJPRFVDVF9OQU1FfSwgY3RybCArIF8gdW5kb2VzIGlucHV0LlxcbmApO1xuICAgIH07XG4gICAgY29uc3QgaGFuZGxlUmVzdW1lID0gKCkgPT4ge1xuICAgICAgLy8gRm9yY2UgY29tcGxldGUgY29tcG9uZW50IHRyZWUgcmVwbGFjZW1lbnQgaW5zdGVhZCBvZiB0ZXJtaW5hbCBjbGVhclxuICAgICAgLy8gSW5rIG5vdyBoYW5kbGVzIGxpbmUgY291bnQgcmVzZXQgaW50ZXJuYWxseSBvbiBTSUdDT05UXG4gICAgICBzZXRSZW1vdW50S2V5KHByZXYgPT4gcHJldiArIDEpO1xuICAgIH07XG4gICAgaW50ZXJuYWxfZXZlbnRFbWl0dGVyPy5vbignc3VzcGVuZCcsIGhhbmRsZVN1c3BlbmQpO1xuICAgIGludGVybmFsX2V2ZW50RW1pdHRlcj8ub24oJ3Jlc3VtZScsIGhhbmRsZVJlc3VtZSk7XG4gICAgcmV0dXJuICgpID0+IHtcbiAgICAgIGludGVybmFsX2V2ZW50RW1pdHRlcj8ub2ZmKCdzdXNwZW5kJywgaGFuZGxlU3VzcGVuZCk7XG4gICAgICBpbnRlcm5hbF9ldmVudEVtaXR0ZXI/Lm9mZigncmVzdW1lJywgaGFuZGxlUmVzdW1lKTtcbiAgICB9O1xuICB9LCBbaW50ZXJuYWxfZXZlbnRFbWl0dGVyXSk7XG5cbiAgLy8gRGVyaXZlIHN0b3AgaG9vayBzcGlubmVyIHN1ZmZpeCBmcm9tIG1lc3NhZ2VzIHN0YXRlXG4gIGNvbnN0IHN0b3BIb29rU3Bpbm5lclN1ZmZpeCA9IHVzZU1lbW8oKCkgPT4ge1xuICAgIGlmICghaXNMb2FkaW5nKSByZXR1cm4gbnVsbDtcblxuICAgIC8vIEZpbmQgc3RvcCBob29rIHByb2dyZXNzIG1lc3NhZ2VzXG4gICAgY29uc3QgcHJvZ3Jlc3NNc2dzID0gbWVzc2FnZXMuZmlsdGVyKChtKTogbSBpcyBQcm9ncmVzc01lc3NhZ2U8SG9va1Byb2dyZXNzPiA9PiBtLnR5cGUgPT09ICdwcm9ncmVzcycgJiYgbS5kYXRhLnR5cGUgPT09ICdob29rX3Byb2dyZXNzJyAmJiAobS5kYXRhLmhvb2tFdmVudCA9PT0gJ1N0b3AnIHx8IG0uZGF0YS5ob29rRXZlbnQgPT09ICdTdWJhZ2VudFN0b3AnKSk7XG4gICAgaWYgKHByb2dyZXNzTXNncy5sZW5ndGggPT09IDApIHJldHVybiBudWxsO1xuXG4gICAgLy8gR2V0IHRoZSBtb3N0IHJlY2VudCBzdG9wIGhvb2sgZXhlY3V0aW9uXG4gICAgY29uc3QgY3VycmVudFRvb2xVc2VJRCA9IHByb2dyZXNzTXNncy5hdCgtMSk/LnRvb2xVc2VJRDtcbiAgICBpZiAoIWN1cnJlbnRUb29sVXNlSUQpIHJldHVybiBudWxsO1xuXG4gICAgLy8gQ2hlY2sgaWYgdGhlcmUncyBhbHJlYWR5IGEgc3VtbWFyeSBtZXNzYWdlIGZvciB0aGlzIGV4ZWN1dGlvbiAoaG9va3MgY29tcGxldGVkKVxuICAgIGNvbnN0IGhhc1N1bW1hcnlGb3JDdXJyZW50RXhlY3V0aW9uID0gbWVzc2FnZXMuc29tZShtID0+IG0udHlwZSA9PT0gJ3N5c3RlbScgJiYgbS5zdWJ0eXBlID09PSAnc3RvcF9ob29rX3N1bW1hcnknICYmIG0udG9vbFVzZUlEID09PSBjdXJyZW50VG9vbFVzZUlEKTtcbiAgICBpZiAoaGFzU3VtbWFyeUZvckN1cnJlbnRFeGVjdXRpb24pIHJldHVybiBudWxsO1xuICAgIGNvbnN0IGN1cnJlbnRIb29rcyA9IHByb2dyZXNzTXNncy5maWx0ZXIocCA9PiBwLnRvb2xVc2VJRCA9PT0gY3VycmVudFRvb2xVc2VJRCk7XG4gICAgY29uc3QgdG90YWwgPSBjdXJyZW50SG9va3MubGVuZ3RoO1xuXG4gICAgLy8gQ291bnQgY29tcGxldGVkIGhvb2tzXG4gICAgY29uc3QgY29tcGxldGVkQ291bnQgPSBjb3VudChtZXNzYWdlcywgbSA9PiB7XG4gICAgICBpZiAobS50eXBlICE9PSAnYXR0YWNobWVudCcpIHJldHVybiBmYWxzZTtcbiAgICAgIGNvbnN0IGF0dGFjaG1lbnQgPSBtLmF0dGFjaG1lbnQ7XG4gICAgICByZXR1cm4gJ2hvb2tFdmVudCcgaW4gYXR0YWNobWVudCAmJiAoYXR0YWNobWVudC5ob29rRXZlbnQgPT09ICdTdG9wJyB8fCBhdHRhY2htZW50Lmhvb2tFdmVudCA9PT0gJ1N1YmFnZW50U3RvcCcpICYmICd0b29sVXNlSUQnIGluIGF0dGFjaG1lbnQgJiYgYXR0YWNobWVudC50b29sVXNlSUQgPT09IGN1cnJlbnRUb29sVXNlSUQ7XG4gICAgfSk7XG5cbiAgICAvLyBDaGVjayBpZiBhbnkgaG9vayBoYXMgYSBjdXN0b20gc3RhdHVzIG1lc3NhZ2VcbiAgICBjb25zdCBjdXN0b21NZXNzYWdlID0gY3VycmVudEhvb2tzLmZpbmQocCA9PiBwLmRhdGEuc3RhdHVzTWVzc2FnZSk/LmRhdGEuc3RhdHVzTWVzc2FnZTtcbiAgICBpZiAoY3VzdG9tTWVzc2FnZSkge1xuICAgICAgLy8gVXNlIGN1c3RvbSBtZXNzYWdlIHdpdGggcHJvZ3Jlc3MgY291bnRlciBpZiBtdWx0aXBsZSBob29rc1xuICAgICAgcmV0dXJuIHRvdGFsID09PSAxID8gYCR7Y3VzdG9tTWVzc2FnZX3igKZgIDogYCR7Y3VzdG9tTWVzc2FnZX3igKYgJHtjb21wbGV0ZWRDb3VudH0vJHt0b3RhbH1gO1xuICAgIH1cblxuICAgIC8vIEZhbGwgYmFjayB0byBkZWZhdWx0IGJlaGF2aW9yXG4gICAgY29uc3QgaG9va1R5cGUgPSBjdXJyZW50SG9va3NbMF0/LmRhdGEuaG9va0V2ZW50ID09PSAnU3ViYWdlbnRTdG9wJyA/ICdzdWJhZ2VudCBzdG9wJyA6ICdzdG9wJztcbiAgICByZXR1cm4gdG90YWwgPT09IDEgPyBgcnVubmluZyAke2hvb2tUeXBlfSBob29rYCA6IGBydW5uaW5nIHN0b3AgaG9va3PigKYgJHtjb21wbGV0ZWRDb3VudH0vJHt0b3RhbH1gO1xuICB9LCBbbWVzc2FnZXMsIGlzTG9hZGluZ10pO1xuXG4gIC8vIENhbGxiYWNrIHRvIGNhcHR1cmUgZnJvemVuIHN0YXRlIHdoZW4gZW50ZXJpbmcgdHJhbnNjcmlwdCBtb2RlXG4gIGNvbnN0IGhhbmRsZUVudGVyVHJhbnNjcmlwdCA9IHVzZUNhbGxiYWNrKCgpID0+IHtcbiAgICBzZXRGcm96ZW5UcmFuc2NyaXB0U3RhdGUoe1xuICAgICAgbWVzc2FnZXNMZW5ndGg6IG1lc3NhZ2VzLmxlbmd0aCxcbiAgICAgIHN0cmVhbWluZ1Rvb2xVc2VzTGVuZ3RoOiBzdHJlYW1pbmdUb29sVXNlcy5sZW5ndGhcbiAgICB9KTtcbiAgfSwgW21lc3NhZ2VzLmxlbmd0aCwgc3RyZWFtaW5nVG9vbFVzZXMubGVuZ3RoXSk7XG5cbiAgLy8gQ2FsbGJhY2sgdG8gY2xlYXIgZnJvemVuIHN0YXRlIHdoZW4gZXhpdGluZyB0cmFuc2NyaXB0IG1vZGVcbiAgY29uc3QgaGFuZGxlRXhpdFRyYW5zY3JpcHQgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgc2V0RnJvemVuVHJhbnNjcmlwdFN0YXRlKG51bGwpO1xuICB9LCBbXSk7XG5cbiAgLy8gUHJvcHMgZm9yIEdsb2JhbEtleWJpbmRpbmdIYW5kbGVycyBjb21wb25lbnQgKHJlbmRlcmVkIGluc2lkZSBLZXliaW5kaW5nU2V0dXApXG4gIGNvbnN0IHZpcnR1YWxTY3JvbGxBY3RpdmUgPSBpc0Z1bGxzY3JlZW5FbnZFbmFibGVkKCkgJiYgIWRpc2FibGVWaXJ0dWFsU2Nyb2xsO1xuXG4gIC8vIFRyYW5zY3JpcHQgc2VhcmNoIHN0YXRlLiBIb29rcyBtdXN0IGJlIHVuY29uZGl0aW9uYWwgc28gdGhleSBsaXZlIGhlcmVcbiAgLy8gKG5vdCBpbnNpZGUgdGhlIGBpZiAoc2NyZWVuID09PSAndHJhbnNjcmlwdCcpYCBicmFuY2ggYmVsb3cpOyBpc0FjdGl2ZVxuICAvLyBnYXRlcyB0aGUgdXNlSW5wdXQuIFF1ZXJ5IHBlcnNpc3RzIGFjcm9zcyBiYXIgb3Blbi9jbG9zZSBzbyBuL04ga2VlcFxuICAvLyB3b3JraW5nIGFmdGVyIEVudGVyIGRpc21pc3NlcyB0aGUgYmFyIChsZXNzIHNlbWFudGljcykuXG4gIGNvbnN0IGp1bXBSZWYgPSB1c2VSZWY8SnVtcEhhbmRsZSB8IG51bGw+KG51bGwpO1xuICBjb25zdCBbc2VhcmNoT3Blbiwgc2V0U2VhcmNoT3Blbl0gPSB1c2VTdGF0ZShmYWxzZSk7XG4gIGNvbnN0IFtzZWFyY2hRdWVyeSwgc2V0U2VhcmNoUXVlcnldID0gdXNlU3RhdGUoJycpO1xuICBjb25zdCBbc2VhcmNoQ291bnQsIHNldFNlYXJjaENvdW50XSA9IHVzZVN0YXRlKDApO1xuICBjb25zdCBbc2VhcmNoQ3VycmVudCwgc2V0U2VhcmNoQ3VycmVudF0gPSB1c2VTdGF0ZSgwKTtcbiAgY29uc3Qgb25TZWFyY2hNYXRjaGVzQ2hhbmdlID0gdXNlQ2FsbGJhY2soKGNvdW50OiBudW1iZXIsIGN1cnJlbnQ6IG51bWJlcikgPT4ge1xuICAgIHNldFNlYXJjaENvdW50KGNvdW50KTtcbiAgICBzZXRTZWFyY2hDdXJyZW50KGN1cnJlbnQpO1xuICB9LCBbXSk7XG4gIHVzZUlucHV0KChpbnB1dCwga2V5LCBldmVudCkgPT4ge1xuICAgIGlmIChrZXkuY3RybCB8fCBrZXkubWV0YSkgcmV0dXJuO1xuICAgIC8vIE5vIEVzYyBoYW5kbGluZyBoZXJlIOKAlCBsZXNzIGhhcyBubyBuYXZpZ2F0aW5nIG1vZGUuIFNlYXJjaCBzdGF0ZVxuICAgIC8vIChoaWdobGlnaHRzLCBuL04pIGlzIGp1c3Qgc3RhdGUuIEVzYy9xL2N0cmwrYyDihpIgdHJhbnNjcmlwdDpleGl0XG4gICAgLy8gKHVuZ2F0ZWQpLiBIaWdobGlnaHRzIGNsZWFyIG9uIGV4aXQgdmlhIHRoZSBzY3JlZW4tY2hhbmdlIGVmZmVjdC5cbiAgICBpZiAoaW5wdXQgPT09ICcvJykge1xuICAgICAgLy8gQ2FwdHVyZSBzY3JvbGxUb3AgTk9XIOKAlCB0eXBpbmcgaXMgYSBwcmV2aWV3LCAwLW1hdGNoZXMgc25hcHNcbiAgICAgIC8vIGJhY2sgaGVyZS4gU3luY2hyb25vdXMgcmVmIHdyaXRlLCBmaXJlcyBiZWZvcmUgdGhlIGJhcidzXG4gICAgICAvLyBtb3VudC1lZmZlY3QgY2FsbHMgc2V0U2VhcmNoUXVlcnkuXG4gICAgICBqdW1wUmVmLmN1cnJlbnQ/LnNldEFuY2hvcigpO1xuICAgICAgc2V0U2VhcmNoT3Blbih0cnVlKTtcbiAgICAgIGV2ZW50LnN0b3BJbW1lZGlhdGVQcm9wYWdhdGlvbigpO1xuICAgICAgcmV0dXJuO1xuICAgIH1cbiAgICAvLyBIZWxkLWtleSBiYXRjaGluZzogdG9rZW5pemVyIGNvYWxlc2NlcyB0byAnbm5uJy4gU2FtZSB1bmlmb3JtLWJhdGNoXG4gICAgLy8gcGF0dGVybiBhcyBtb2RhbFBhZ2VyQWN0aW9uIGluIFNjcm9sbEtleWJpbmRpbmdIYW5kbGVyLnRzeC4gRWFjaFxuICAgIC8vIHJlcGVhdCBpcyBhIHN0ZXAgKG4gaXNuJ3QgaWRlbXBvdGVudCBsaWtlIGcpLlxuICAgIGNvbnN0IGMgPSBpbnB1dFswXTtcbiAgICBpZiAoKGMgPT09ICduJyB8fCBjID09PSAnTicpICYmIGlucHV0ID09PSBjLnJlcGVhdChpbnB1dC5sZW5ndGgpICYmIHNlYXJjaENvdW50ID4gMCkge1xuICAgICAgY29uc3QgZm4gPSBjID09PSAnbicgPyBqdW1wUmVmLmN1cnJlbnQ/Lm5leHRNYXRjaCA6IGp1bXBSZWYuY3VycmVudD8ucHJldk1hdGNoO1xuICAgICAgaWYgKGZuKSBmb3IgKGxldCBpID0gMDsgaSA8IGlucHV0Lmxlbmd0aDsgaSsrKSBmbigpO1xuICAgICAgZXZlbnQuc3RvcEltbWVkaWF0ZVByb3BhZ2F0aW9uKCk7XG4gICAgfVxuICB9LFxuICAvLyBTZWFyY2ggbmVlZHMgdmlydHVhbCBzY3JvbGwgKGp1bXBSZWYgZHJpdmVzIFZpcnR1YWxNZXNzYWdlTGlzdCkuIFtcbiAgLy8ga2lsbHMgaXQsIHNvICFkdW1wTW9kZSDigJQgYWZ0ZXIgWyB0aGVyZSdzIG5vdGhpbmcgdG8ganVtcCBpbi5cbiAge1xuICAgIGlzQWN0aXZlOiBzY3JlZW4gPT09ICd0cmFuc2NyaXB0JyAmJiB2aXJ0dWFsU2Nyb2xsQWN0aXZlICYmICFzZWFyY2hPcGVuICYmICFkdW1wTW9kZVxuICB9KTtcbiAgY29uc3Qge1xuICAgIHNldFF1ZXJ5OiBzZXRIaWdobGlnaHQsXG4gICAgc2NhbkVsZW1lbnQsXG4gICAgc2V0UG9zaXRpb25zXG4gIH0gPSB1c2VTZWFyY2hIaWdobGlnaHQoKTtcblxuICAvLyBSZXNpemUg4oaSIGFib3J0IHNlYXJjaC4gUG9zaXRpb25zIGFyZSAobXNnLCBxdWVyeSwgV0lEVEgpLWtleWVkIOKAlFxuICAvLyBjYWNoZWQgcG9zaXRpb25zIGFyZSBzdGFsZSBhZnRlciBhIHdpZHRoIGNoYW5nZSAobmV3IGxheW91dCwgbmV3XG4gIC8vIHdyYXBwaW5nKS4gQ2xlYXJpbmcgc2VhcmNoUXVlcnkgdHJpZ2dlcnMgVk1MJ3Mgc2V0U2VhcmNoUXVlcnkoJycpXG4gIC8vIHdoaWNoIGNsZWFycyBwb3NpdGlvbnNDYWNoZSArIHNldFBvc2l0aW9ucyhudWxsKS4gQmFyIGNsb3Nlcy5cbiAgLy8gVXNlciBoaXRzIC8gYWdhaW4g4oaSIGZyZXNoIGV2ZXJ5dGhpbmcuXG4gIGNvbnN0IHRyYW5zY3JpcHRDb2xzID0gdXNlVGVybWluYWxTaXplKCkuY29sdW1ucztcbiAgY29uc3QgcHJldkNvbHNSZWYgPSBSZWFjdC51c2VSZWYodHJhbnNjcmlwdENvbHMpO1xuICBSZWFjdC51c2VFZmZlY3QoKCkgPT4ge1xuICAgIGlmIChwcmV2Q29sc1JlZi5jdXJyZW50ICE9PSB0cmFuc2NyaXB0Q29scykge1xuICAgICAgcHJldkNvbHNSZWYuY3VycmVudCA9IHRyYW5zY3JpcHRDb2xzO1xuICAgICAgaWYgKHNlYXJjaFF1ZXJ5IHx8IHNlYXJjaE9wZW4pIHtcbiAgICAgICAgc2V0U2VhcmNoT3BlbihmYWxzZSk7XG4gICAgICAgIHNldFNlYXJjaFF1ZXJ5KCcnKTtcbiAgICAgICAgc2V0U2VhcmNoQ291bnQoMCk7XG4gICAgICAgIHNldFNlYXJjaEN1cnJlbnQoMCk7XG4gICAgICAgIGp1bXBSZWYuY3VycmVudD8uZGlzYXJtU2VhcmNoKCk7XG4gICAgICAgIHNldEhpZ2hsaWdodCgnJyk7XG4gICAgICB9XG4gICAgfVxuICB9LCBbdHJhbnNjcmlwdENvbHMsIHNlYXJjaFF1ZXJ5LCBzZWFyY2hPcGVuLCBzZXRIaWdobGlnaHRdKTtcblxuICAvLyBUcmFuc2NyaXB0IGVzY2FwZSBoYXRjaGVzLiBCYXJlIGxldHRlcnMgaW4gbW9kYWwgY29udGV4dCAobm8gcHJvbXB0XG4gIC8vIGNvbXBldGluZyBmb3IgaW5wdXQpIOKAlCBzYW1lIGNsYXNzIGFzIGcvRy9qL2sgaW4gU2Nyb2xsS2V5YmluZGluZ0hhbmRsZXIuXG4gIHVzZUlucHV0KChpbnB1dCwga2V5LCBldmVudCkgPT4ge1xuICAgIGlmIChrZXkuY3RybCB8fCBrZXkubWV0YSkgcmV0dXJuO1xuICAgIGlmIChpbnB1dCA9PT0gJ3EnKSB7XG4gICAgICAvLyBsZXNzOiBxIHF1aXRzIHRoZSBwYWdlci4gY3RybCtvIHRvZ2dsZXM7IHEgaXMgdGhlIGxpbmVhZ2UgZXhpdC5cbiAgICAgIGhhbmRsZUV4aXRUcmFuc2NyaXB0KCk7XG4gICAgICBldmVudC5zdG9wSW1tZWRpYXRlUHJvcGFnYXRpb24oKTtcbiAgICAgIHJldHVybjtcbiAgICB9XG4gICAgaWYgKGlucHV0ID09PSAnWycgJiYgIWR1bXBNb2RlKSB7XG4gICAgICAvLyBGb3JjZSBkdW1wLXRvLXNjcm9sbGJhY2suIEFsc28gZXhwYW5kICsgdW5jYXAg4oCUIG5vIHBvaW50IGR1bXBpbmdcbiAgICAgIC8vIGEgc3Vic2V0LiBUZXJtaW5hbC90bXV4IGNtZC1GIGNhbiBub3cgZmluZCBhbnl0aGluZy4gR3VhcmQgaGVyZVxuICAgICAgLy8gKG5vdCBpbiBpc0FjdGl2ZSkgc28gdiBzdGlsbCB3b3JrcyBwb3N0LVsg4oCUIGR1bXAtbW9kZSBmb290ZXIgYXRcbiAgICAgIC8vIH40ODk4IHdpcmVzIGVkaXRvclN0YXR1cywgY29uZmlybWluZyB2IGlzIG1lYW50IHRvIHN0YXkgbGl2ZS5cbiAgICAgIHNldER1bXBNb2RlKHRydWUpO1xuICAgICAgc2V0U2hvd0FsbEluVHJhbnNjcmlwdCh0cnVlKTtcbiAgICAgIGV2ZW50LnN0b3BJbW1lZGlhdGVQcm9wYWdhdGlvbigpO1xuICAgIH0gZWxzZSBpZiAoaW5wdXQgPT09ICd2Jykge1xuICAgICAgLy8gbGVzcy1zdHlsZTogdiBvcGVucyB0aGUgZmlsZSBpbiAkVklTVUFMLyRFRElUT1IuIFJlbmRlciB0aGUgZnVsbFxuICAgICAgLy8gdHJhbnNjcmlwdCAoc2FtZSBwYXRoIC9leHBvcnQgdXNlcyksIHdyaXRlIHRvIHRtcCwgaGFuZCBvZmYuXG4gICAgICAvLyBvcGVuRmlsZUluRXh0ZXJuYWxFZGl0b3IgaGFuZGxlcyBhbHQtc2NyZWVuIHN1c3BlbmQvcmVzdW1lIGZvclxuICAgICAgLy8gdGVybWluYWwgZWRpdG9yczsgR1VJIGVkaXRvcnMgc3Bhd24gZGV0YWNoZWQuXG4gICAgICBldmVudC5zdG9wSW1tZWRpYXRlUHJvcGFnYXRpb24oKTtcbiAgICAgIC8vIERyb3AgZG91YmxlLXRhcHM6IHRoZSByZW5kZXIgaXMgYXN5bmMgYW5kIGEgc2Vjb25kIHByZXNzIGJlZm9yZSBpdFxuICAgICAgLy8gY29tcGxldGVzIHdvdWxkIHJ1biBhIHNlY29uZCBwYXJhbGxlbCByZW5kZXIgKGRvdWJsZSBtZW1vcnksIHR3b1xuICAgICAgLy8gdGVtcGZpbGVzLCB0d28gZWRpdG9yIHNwYXducykuIGVkaXRvckdlblJlZiBvbmx5IGd1YXJkc1xuICAgICAgLy8gdHJhbnNjcmlwdC1leGl0IHN0YWxlbmVzcywgbm90IHNhbWUtc2Vzc2lvbiBjb25jdXJyZW5jeS5cbiAgICAgIGlmIChlZGl0b3JSZW5kZXJpbmdSZWYuY3VycmVudCkgcmV0dXJuO1xuICAgICAgZWRpdG9yUmVuZGVyaW5nUmVmLmN1cnJlbnQgPSB0cnVlO1xuICAgICAgLy8gQ2FwdHVyZSBnZW5lcmF0aW9uICsgbWFrZSBhIHN0YWxlbmVzcy1hd2FyZSBzZXR0ZXIuIEVhY2ggd3JpdGVcbiAgICAgIC8vIGNoZWNrcyBnZW4gKHRyYW5zY3JpcHQgZXhpdCBidW1wcyBpdCDihpIgbGF0ZSB3cml0ZXMgZnJvbSB0aGVcbiAgICAgIC8vIGFzeW5jIHJlbmRlciBnbyBzaWxlbnQpLlxuICAgICAgY29uc3QgZ2VuID0gZWRpdG9yR2VuUmVmLmN1cnJlbnQ7XG4gICAgICBjb25zdCBzZXRTdGF0dXMgPSAoczogc3RyaW5nKTogdm9pZCA9PiB7XG4gICAgICAgIGlmIChnZW4gIT09IGVkaXRvckdlblJlZi5jdXJyZW50KSByZXR1cm47XG4gICAgICAgIGNsZWFyVGltZW91dChlZGl0b3JUaW1lclJlZi5jdXJyZW50KTtcbiAgICAgICAgc2V0RWRpdG9yU3RhdHVzKHMpO1xuICAgICAgfTtcbiAgICAgIHNldFN0YXR1cyhgcmVuZGVyaW5nICR7ZGVmZXJyZWRNZXNzYWdlcy5sZW5ndGh9IG1lc3NhZ2Vz4oCmYCk7XG4gICAgICB2b2lkIChhc3luYyAoKSA9PiB7XG4gICAgICAgIHRyeSB7XG4gICAgICAgICAgLy8gV2lkdGggPSB0ZXJtaW5hbCBtaW51cyB2aW0ncyBsaW5lLW51bWJlciBndXR0ZXIgKDQgZGlnaXRzICtcbiAgICAgICAgICAvLyBzcGFjZSArIHNsYWNrKS4gRmxvb3IgYXQgODAuIFBhc3NUaHJvdWdoIGhhcyBubyAuY29sdW1ucyBzb1xuICAgICAgICAgIC8vIHdpdGhvdXQgdGhpcyBJbmsgZGVmYXVsdHMgdG8gODAuIFRyYWlsaW5nLXNwYWNlIHN0cmlwOiByaWdodC1cbiAgICAgICAgICAvLyBhbGlnbmVkIHRpbWVzdGFtcHMgc3RpbGwgbGVhdmUgYSBmbGV4Ym94IHNwYWNlciBydW4gYXQgRU9MLlxuICAgICAgICAgIC8vIGVzbGludC1kaXNhYmxlLW5leHQtbGluZSBjdXN0b20tcnVsZXMvcHJlZmVyLXVzZS10ZXJtaW5hbC1zaXplIC0tIG9uZS1zaG90IGF0IGtleXByZXNzIHRpbWUsIG5vdCBhIHJlYWN0aXZlIHJlbmRlciBkZXBcbiAgICAgICAgICBjb25zdCB3ID0gTWF0aC5tYXgoODAsIChwcm9jZXNzLnN0ZG91dC5jb2x1bW5zID8/IDgwKSAtIDYpO1xuICAgICAgICAgIGNvbnN0IHJhdyA9IGF3YWl0IHJlbmRlck1lc3NhZ2VzVG9QbGFpblRleHQoZGVmZXJyZWRNZXNzYWdlcywgdG9vbHMsIHcpO1xuICAgICAgICAgIGNvbnN0IHRleHQgPSByYXcucmVwbGFjZSgvWyBcXHRdKyQvZ20sICcnKTtcbiAgICAgICAgICBjb25zdCBwYXRoID0gam9pbih0bXBkaXIoKSwgYGNjLXRyYW5zY3JpcHQtJHtEYXRlLm5vdygpfS50eHRgKTtcbiAgICAgICAgICBhd2FpdCB3cml0ZUZpbGUocGF0aCwgdGV4dCk7XG4gICAgICAgICAgY29uc3Qgb3BlbmVkID0gb3BlbkZpbGVJbkV4dGVybmFsRWRpdG9yKHBhdGgpO1xuICAgICAgICAgIHNldFN0YXR1cyhvcGVuZWQgPyBgb3BlbmluZyAke3BhdGh9YCA6IGB3cm90ZSAke3BhdGh9IMK3IG5vICRWSVNVQUwvJEVESVRPUiBzZXRgKTtcbiAgICAgICAgfSBjYXRjaCAoZSkge1xuICAgICAgICAgIHNldFN0YXR1cyhgcmVuZGVyIGZhaWxlZDogJHtlIGluc3RhbmNlb2YgRXJyb3IgPyBlLm1lc3NhZ2UgOiBTdHJpbmcoZSl9YCk7XG4gICAgICAgIH1cbiAgICAgICAgZWRpdG9yUmVuZGVyaW5nUmVmLmN1cnJlbnQgPSBmYWxzZTtcbiAgICAgICAgaWYgKGdlbiAhPT0gZWRpdG9yR2VuUmVmLmN1cnJlbnQpIHJldHVybjtcbiAgICAgICAgZWRpdG9yVGltZXJSZWYuY3VycmVudCA9IHNldFRpbWVvdXQocyA9PiBzKCcnKSwgNDAwMCwgc2V0RWRpdG9yU3RhdHVzKTtcbiAgICAgIH0pKCk7XG4gICAgfVxuICB9LFxuICAvLyAhc2VhcmNoT3BlbjogdHlwaW5nICd2JyBvciAnWycgaW4gdGhlIHNlYXJjaCBiYXIgaXMgc2VhcmNoIGlucHV0LCBub3RcbiAgLy8gYSBjb21tYW5kLiBObyAhZHVtcE1vZGUgaGVyZSDigJQgdiBzaG91bGQgd29yayBhZnRlciBbICh0aGUgWyBoYW5kbGVyXG4gIC8vIGd1YXJkcyBpdHNlbGYgaW5saW5lKS5cbiAge1xuICAgIGlzQWN0aXZlOiBzY3JlZW4gPT09ICd0cmFuc2NyaXB0JyAmJiB2aXJ0dWFsU2Nyb2xsQWN0aXZlICYmICFzZWFyY2hPcGVuXG4gIH0pO1xuXG4gIC8vIEZyZXNoIGBsZXNzYCBwZXIgdHJhbnNjcmlwdCBlbnRyeS4gUHJldmVudHMgc3RhbGUgaGlnaGxpZ2h0cyBtYXRjaGluZ1xuICAvLyB1bnJlbGF0ZWQgbm9ybWFsLW1vZGUgdGV4dCAob3ZlcmxheSBpcyBhbHQtc2NyZWVuLWdsb2JhbCkgYW5kIGF2b2lkc1xuICAvLyBzdXJwcmlzZSBuL04gb24gcmUtZW50cnkuIFNhbWUgZXhpdCByZXNldHMgWyBkdW1wIG1vZGUg4oCUIGVhY2ggY3RybCtvXG4gIC8vIGVudHJ5IGlzIGEgZnJlc2ggaW5zdGFuY2UuXG4gIGNvbnN0IGluVHJhbnNjcmlwdCA9IHNjcmVlbiA9PT0gJ3RyYW5zY3JpcHQnICYmIHZpcnR1YWxTY3JvbGxBY3RpdmU7XG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKCFpblRyYW5zY3JpcHQpIHtcbiAgICAgIHNldFNlYXJjaFF1ZXJ5KCcnKTtcbiAgICAgIHNldFNlYXJjaENvdW50KDApO1xuICAgICAgc2V0U2VhcmNoQ3VycmVudCgwKTtcbiAgICAgIHNldFNlYXJjaE9wZW4oZmFsc2UpO1xuICAgICAgZWRpdG9yR2VuUmVmLmN1cnJlbnQrKztcbiAgICAgIGNsZWFyVGltZW91dChlZGl0b3JUaW1lclJlZi5jdXJyZW50KTtcbiAgICAgIHNldER1bXBNb2RlKGZhbHNlKTtcbiAgICAgIHNldEVkaXRvclN0YXR1cygnJyk7XG4gICAgfVxuICB9LCBbaW5UcmFuc2NyaXB0XSk7XG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgc2V0SGlnaGxpZ2h0KGluVHJhbnNjcmlwdCA/IHNlYXJjaFF1ZXJ5IDogJycpO1xuICAgIC8vIENsZWFyIHRoZSBwb3NpdGlvbi1iYXNlZCBDVVJSRU5UICh5ZWxsb3cpIG92ZXJsYXkgdG9vLiBzZXRIaWdobGlnaHRcbiAgICAvLyBvbmx5IGNsZWFycyB0aGUgc2Nhbi1iYXNlZCBpbnZlcnNlLiBXaXRob3V0IHRoaXMsIHRoZSB5ZWxsb3cgYm94XG4gICAgLy8gcGVyc2lzdHMgYXQgaXRzIGxhc3Qgc2NyZWVuIGNvb3JkcyBhZnRlciBjdHJsLWMgZXhpdHMgdHJhbnNjcmlwdC5cbiAgICBpZiAoIWluVHJhbnNjcmlwdCkgc2V0UG9zaXRpb25zKG51bGwpO1xuICB9LCBbaW5UcmFuc2NyaXB0LCBzZWFyY2hRdWVyeSwgc2V0SGlnaGxpZ2h0LCBzZXRQb3NpdGlvbnNdKTtcbiAgY29uc3QgZ2xvYmFsS2V5YmluZGluZ1Byb3BzID0ge1xuICAgIHNjcmVlbixcbiAgICBzZXRTY3JlZW4sXG4gICAgc2hvd0FsbEluVHJhbnNjcmlwdCxcbiAgICBzZXRTaG93QWxsSW5UcmFuc2NyaXB0LFxuICAgIG1lc3NhZ2VDb3VudDogbWVzc2FnZXMubGVuZ3RoLFxuICAgIG9uRW50ZXJUcmFuc2NyaXB0OiBoYW5kbGVFbnRlclRyYW5zY3JpcHQsXG4gICAgb25FeGl0VHJhbnNjcmlwdDogaGFuZGxlRXhpdFRyYW5zY3JpcHQsXG4gICAgdmlydHVhbFNjcm9sbEFjdGl2ZSxcbiAgICAvLyBCYXItb3BlbiBpcyBhIG1vZGUgKG93bnMga2V5c3Ryb2tlcyDigJQgai9rIHR5cGUsIEVzYyBjYW5jZWxzKS5cbiAgICAvLyBOYXZpZ2F0aW5nIChxdWVyeSBzZXQsIGJhciBjbG9zZWQpIGlzIE5PVCDigJQgRXNjIGV4aXRzIHRyYW5zY3JpcHQsXG4gICAgLy8gc2FtZSBhcyBsZXNzIHEgd2l0aCBoaWdobGlnaHRzIHN0aWxsIHZpc2libGUuIHVzZVNlYXJjaElucHV0XG4gICAgLy8gZG9lc24ndCBzdG9wUHJvcGFnYXRpb24sIHNvIHdpdGhvdXQgdGhpcyBnYXRlIHRyYW5zY3JpcHQ6ZXhpdFxuICAgIC8vIHdvdWxkIGZpcmUgb24gdGhlIHNhbWUgRXNjIHRoYXQgY2FuY2VscyB0aGUgYmFyIChjaGlsZCByZWdpc3RlcnNcbiAgICAvLyBmaXJzdCwgZmlyZXMgZmlyc3QsIGJ1YmJsZXMpLlxuICAgIHNlYXJjaEJhck9wZW46IHNlYXJjaE9wZW5cbiAgfTtcblxuICAvLyBVc2UgZnJvemVuIGxlbmd0aHMgdG8gc2xpY2UgYXJyYXlzLCBhdm9pZGluZyBtZW1vcnkgb3ZlcmhlYWQgb2YgY2xvbmluZ1xuICBjb25zdCB0cmFuc2NyaXB0TWVzc2FnZXMgPSBmcm96ZW5UcmFuc2NyaXB0U3RhdGUgPyBkZWZlcnJlZE1lc3NhZ2VzLnNsaWNlKDAsIGZyb3plblRyYW5zY3JpcHRTdGF0ZS5tZXNzYWdlc0xlbmd0aCkgOiBkZWZlcnJlZE1lc3NhZ2VzO1xuICBjb25zdCB0cmFuc2NyaXB0U3RyZWFtaW5nVG9vbFVzZXMgPSBmcm96ZW5UcmFuc2NyaXB0U3RhdGUgPyBzdHJlYW1pbmdUb29sVXNlcy5zbGljZSgwLCBmcm96ZW5UcmFuc2NyaXB0U3RhdGUuc3RyZWFtaW5nVG9vbFVzZXNMZW5ndGgpIDogc3RyZWFtaW5nVG9vbFVzZXM7XG5cbiAgLy8gSGFuZGxlIHNoaWZ0K2Rvd24gZm9yIHRlYW1tYXRlIG5hdmlnYXRpb24gYW5kIGJhY2tncm91bmQgdGFzayBtYW5hZ2VtZW50LlxuICAvLyBHdWFyZCBvbk9wZW5CYWNrZ3JvdW5kVGFza3Mgd2hlbiBhIGxvY2FsLWpzeCBkaWFsb2cgKGUuZy4gL21jcCkgaXMgb3BlbiDigJRcbiAgLy8gb3RoZXJ3aXNlIFNoaWZ0K0Rvd24gc3RhY2tzIEJhY2tncm91bmRUYXNrc0RpYWxvZyBvbiB0b3AgYW5kIGRlYWRsb2NrcyBpbnB1dC5cbiAgdXNlQmFja2dyb3VuZFRhc2tOYXZpZ2F0aW9uKHtcbiAgICBvbk9wZW5CYWNrZ3JvdW5kVGFza3M6IGlzU2hvd2luZ0xvY2FsSlNYQ29tbWFuZCA/IHVuZGVmaW5lZCA6ICgpID0+IHNldFNob3dCYXNoZXNEaWFsb2codHJ1ZSlcbiAgfSk7XG4gIC8vIEF1dG8tZXhpdCB2aWV3aW5nIG1vZGUgd2hlbiB0ZWFtbWF0ZSBjb21wbGV0ZXMgb3IgZXJyb3JzXG4gIHVzZVRlYW1tYXRlVmlld0F1dG9FeGl0KCk7XG4gIGlmIChzY3JlZW4gPT09ICd0cmFuc2NyaXB0Jykge1xuICAgIC8vIFZpcnR1YWwgc2Nyb2xsIHJlcGxhY2VzIHRoZSAzMC1tZXNzYWdlIGNhcDogZXZlcnl0aGluZyBpcyBzY3JvbGxhYmxlXG4gICAgLy8gYW5kIG1lbW9yeSBpcyBib3VuZGVkIGJ5IHRoZSB2aWV3cG9ydC4gV2l0aG91dCBpdCwgd3JhcHBpbmcgdHJhbnNjcmlwdFxuICAgIC8vIGluIGEgU2Nyb2xsQm94IHdvdWxkIG1vdW50IGFsbCBtZXNzYWdlcyAofjI1MCBNQiBvbiBsb25nIHNlc3Npb25zIOKAlFxuICAgIC8vIHRoZSBleGFjdCBwcm9ibGVtKSwgc28gdGhlIGtpbGwgc3dpdGNoIGFuZCBub24tZnVsbHNjcmVlbiBwYXRocyBtdXN0XG4gICAgLy8gZmFsbCB0aHJvdWdoIHRvIHRoZSBsZWdhY3kgcmVuZGVyOiBubyBhbHQgc2NyZWVuLCBkdW1wIHRvIHRlcm1pbmFsXG4gICAgLy8gc2Nyb2xsYmFjaywgMzAtY2FwICsgQ3RybCtFLiBSZXVzaW5nIHNjcm9sbFJlZiBpcyBzYWZlIOKAlCBub3JtYWwtbW9kZVxuICAgIC8vIGFuZCB0cmFuc2NyaXB0LW1vZGUgYXJlIG11dHVhbGx5IGV4Y2x1c2l2ZSAodGhpcyBlYXJseSByZXR1cm4pLCBzb1xuICAgIC8vIG9ubHkgb25lIFNjcm9sbEJveCBpcyBldmVyIG1vdW50ZWQgYXQgYSB0aW1lLlxuICAgIGNvbnN0IHRyYW5zY3JpcHRTY3JvbGxSZWYgPSBpc0Z1bGxzY3JlZW5FbnZFbmFibGVkKCkgJiYgIWRpc2FibGVWaXJ0dWFsU2Nyb2xsICYmICFkdW1wTW9kZSA/IHNjcm9sbFJlZiA6IHVuZGVmaW5lZDtcbiAgICBjb25zdCB0cmFuc2NyaXB0TWVzc2FnZXNFbGVtZW50ID0gPE1lc3NhZ2VzIG1lc3NhZ2VzPXt0cmFuc2NyaXB0TWVzc2FnZXN9IHRvb2xzPXt0b29sc30gY29tbWFuZHM9e2NvbW1hbmRzfSB2ZXJib3NlPXt0cnVlfSB0b29sSlNYPXtudWxsfSB0b29sVXNlQ29uZmlybVF1ZXVlPXtbXX0gaW5Qcm9ncmVzc1Rvb2xVc2VJRHM9e2luUHJvZ3Jlc3NUb29sVXNlSURzfSBpc01lc3NhZ2VTZWxlY3RvclZpc2libGU9e2ZhbHNlfSBjb252ZXJzYXRpb25JZD17Y29udmVyc2F0aW9uSWR9IHNjcmVlbj17c2NyZWVufSBhZ2VudERlZmluaXRpb25zPXthZ2VudERlZmluaXRpb25zfSBzdHJlYW1pbmdUb29sVXNlcz17dHJhbnNjcmlwdFN0cmVhbWluZ1Rvb2xVc2VzfSBzaG93QWxsSW5UcmFuc2NyaXB0PXtzaG93QWxsSW5UcmFuc2NyaXB0fSBvbk9wZW5SYXRlTGltaXRPcHRpb25zPXtoYW5kbGVPcGVuUmF0ZUxpbWl0T3B0aW9uc30gaXNMb2FkaW5nPXtpc0xvYWRpbmd9IGhpZGVQYXN0VGhpbmtpbmc9e3RydWV9IHN0cmVhbWluZ1RoaW5raW5nPXtzdHJlYW1pbmdUaGlua2luZ30gc2Nyb2xsUmVmPXt0cmFuc2NyaXB0U2Nyb2xsUmVmfSBqdW1wUmVmPXtqdW1wUmVmfSBvblNlYXJjaE1hdGNoZXNDaGFuZ2U9e29uU2VhcmNoTWF0Y2hlc0NoYW5nZX0gc2NhbkVsZW1lbnQ9e3NjYW5FbGVtZW50fSBzZXRQb3NpdGlvbnM9e3NldFBvc2l0aW9uc30gZGlzYWJsZVJlbmRlckNhcD17ZHVtcE1vZGV9IC8+O1xuICAgIGNvbnN0IHRyYW5zY3JpcHRUb29sSlNYID0gdG9vbEpTWCAmJiA8Qm94IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIiB3aWR0aD1cIjEwMCVcIj5cbiAgICAgICAge3Rvb2xKU1guanN4fVxuICAgICAgPC9Cb3g+O1xuICAgIGNvbnN0IHRyYW5zY3JpcHRSZXR1cm4gPSA8S2V5YmluZGluZ1NldHVwPlxuICAgICAgICA8QW5pbWF0ZWRUZXJtaW5hbFRpdGxlIGlzQW5pbWF0aW5nPXt0aXRsZUlzQW5pbWF0aW5nfSB0aXRsZT17dGVybWluYWxUaXRsZX0gZGlzYWJsZWQ9e3RpdGxlRGlzYWJsZWR9IG5vUHJlZml4PXtzaG93U3RhdHVzSW5UZXJtaW5hbFRhYn0gLz5cbiAgICAgICAgPEdsb2JhbEtleWJpbmRpbmdIYW5kbGVycyB7Li4uZ2xvYmFsS2V5YmluZGluZ1Byb3BzfSAvPlxuICAgICAgICB7ZmVhdHVyZSgnVk9JQ0VfTU9ERScpID8gPFZvaWNlS2V5YmluZGluZ0hhbmRsZXIgdm9pY2VIYW5kbGVLZXlFdmVudD17dm9pY2UuaGFuZGxlS2V5RXZlbnR9IHN0cmlwVHJhaWxpbmc9e3ZvaWNlLnN0cmlwVHJhaWxpbmd9IHJlc2V0QW5jaG9yPXt2b2ljZS5yZXNldEFuY2hvcn0gaXNBY3RpdmU9eyF0b29sSlNYPy5pc0xvY2FsSlNYQ29tbWFuZH0gLz4gOiBudWxsfVxuICAgICAgICA8Q29tbWFuZEtleWJpbmRpbmdIYW5kbGVycyBvblN1Ym1pdD17b25TdWJtaXR9IGlzQWN0aXZlPXshdG9vbEpTWD8uaXNMb2NhbEpTWENvbW1hbmR9IC8+XG4gICAgICAgIHt0cmFuc2NyaXB0U2Nyb2xsUmVmID9cbiAgICAgIC8vIFNjcm9sbEtleWJpbmRpbmdIYW5kbGVyIG11c3QgbW91bnQgYmVmb3JlIENhbmNlbFJlcXVlc3RIYW5kbGVyIHNvXG4gICAgICAvLyBjdHJsK2Mtd2l0aC1zZWxlY3Rpb24gY29waWVzIGluc3RlYWQgb2YgY2FuY2VsbGluZyB0aGUgYWN0aXZlIHRhc2suXG4gICAgICAvLyBJdHMgcmF3IHVzZUlucHV0IGhhbmRsZXIgb25seSBzdG9wcyBwcm9wYWdhdGlvbiB3aGVuIGEgc2VsZWN0aW9uXG4gICAgICAvLyBleGlzdHMg4oCUIHdpdGhvdXQgb25lLCBjdHJsK2MgZmFsbHMgdGhyb3VnaCB0byBDYW5jZWxSZXF1ZXN0SGFuZGxlci5cbiAgICAgIDxTY3JvbGxLZXliaW5kaW5nSGFuZGxlciBzY3JvbGxSZWY9e3Njcm9sbFJlZn1cbiAgICAgIC8vIFlpZWxkIHdoZWVsL2N0cmwrdS9kIHRvIFVsdHJhcGxhbkNob2ljZURpYWxvZydzIG93biBzY3JvbGxcbiAgICAgIC8vIGhhbmRsZXIgd2hpbGUgdGhlIG1vZGFsIGlzIHNob3dpbmcuXG4gICAgICBpc0FjdGl2ZT17Zm9jdXNlZElucHV0RGlhbG9nICE9PSAndWx0cmFwbGFuLWNob2ljZSd9XG4gICAgICAvLyBnL0cvai9rL2N0cmwrdS9jdHJsK2Qgd291bGQgZWF0IGtleXN0cm9rZXMgdGhlIHNlYXJjaCBiYXJcbiAgICAgIC8vIHdhbnRzLiBPZmYgd2hpbGUgc2VhcmNoaW5nLlxuICAgICAgaXNNb2RhbD17IXNlYXJjaE9wZW59XG4gICAgICAvLyBNYW51YWwgc2Nyb2xsIGV4aXRzIHRoZSBzZWFyY2ggY29udGV4dCDigJQgY2xlYXIgdGhlIHllbGxvd1xuICAgICAgLy8gY3VycmVudC1tYXRjaCBtYXJrZXIuIFBvc2l0aW9ucyBhcmUgKG1zZywgcm93T2Zmc2V0KS1rZXllZDtcbiAgICAgIC8vIGovayBjaGFuZ2VzIHNjcm9sbFRvcCBzbyByb3dPZmZzZXQgaXMgc3RhbGUg4oaSIHdyb25nIHJvd1xuICAgICAgLy8gZ2V0cyB5ZWxsb3cuIE5leHQgbi9OIHJlLWVzdGFibGlzaGVzIHZpYSBzdGVwKCnihpJqdW1wKCkuXG4gICAgICBvblNjcm9sbD17KCkgPT4ganVtcFJlZi5jdXJyZW50Py5kaXNhcm1TZWFyY2goKX0gLz4gOiBudWxsfVxuICAgICAgICA8Q2FuY2VsUmVxdWVzdEhhbmRsZXIgey4uLmNhbmNlbFJlcXVlc3RQcm9wc30gLz5cbiAgICAgICAge3RyYW5zY3JpcHRTY3JvbGxSZWYgPyA8RnVsbHNjcmVlbkxheW91dCBzY3JvbGxSZWY9e3Njcm9sbFJlZn0gc2Nyb2xsYWJsZT17PD5cbiAgICAgICAgICAgICAgICB7dHJhbnNjcmlwdE1lc3NhZ2VzRWxlbWVudH1cbiAgICAgICAgICAgICAgICB7dHJhbnNjcmlwdFRvb2xKU1h9XG4gICAgICAgICAgICAgICAgPFNhbmRib3hWaW9sYXRpb25FeHBhbmRlZFZpZXcgLz5cbiAgICAgICAgICAgICAgPC8+fSBib3R0b209e3NlYXJjaE9wZW4gPyA8VHJhbnNjcmlwdFNlYXJjaEJhciBqdW1wUmVmPXtqdW1wUmVmfVxuICAgICAgLy8gU2VlZCB3YXMgdHJpZWQgKGMwMTU3OGM4KSDigJQgYnJva2UgL2hlbGxvIG11c2NsZVxuICAgICAgLy8gbWVtb3J5IChjdXJzb3IgbGFuZHMgYWZ0ZXIgJ2ZvbycsIC9oZWxsbyDihpIgZm9vaGVsbG8pLlxuICAgICAgLy8gQ2FuY2VsLXJlc3RvcmUgaGFuZGxlcyB0aGUgJ2Rvbid0IGxvc2UgcHJpb3Igc2VhcmNoJ1xuICAgICAgLy8gY29uY2VybiBkaWZmZXJlbnRseSAob25DYW5jZWwgcmUtYXBwbGllcyBzZWFyY2hRdWVyeSkuXG4gICAgICBpbml0aWFsUXVlcnk9XCJcIiBjb3VudD17c2VhcmNoQ291bnR9IGN1cnJlbnQ9e3NlYXJjaEN1cnJlbnR9IG9uQ2xvc2U9e3EgPT4ge1xuICAgICAgICAvLyBFbnRlciDigJQgY29tbWl0LiAwLW1hdGNoIGd1YXJkOiBqdW5rIHF1ZXJ5IHNob3VsZG4ndFxuICAgICAgICAvLyBwZXJzaXN0IChiYWRnZSBoaWRkZW4sIG4vTiBkZWFkIGFueXdheSkuXG4gICAgICAgIHNldFNlYXJjaFF1ZXJ5KHNlYXJjaENvdW50ID4gMCA/IHEgOiAnJyk7XG4gICAgICAgIHNldFNlYXJjaE9wZW4oZmFsc2UpO1xuICAgICAgICAvLyBvbkNhbmNlbCBwYXRoOiBiYXIgdW5tb3VudHMgYmVmb3JlIGl0cyB1c2VFZmZlY3QoW3F1ZXJ5XSlcbiAgICAgICAgLy8gY2FuIGZpcmUgd2l0aCAnJy4gV2l0aG91dCB0aGlzLCBzZWFyY2hDb3VudCBzdGF5cyBzdGFsZVxuICAgICAgICAvLyAobiBndWFyZCBhdCA6NDk1NiBwYXNzZXMpIGFuZCBWTUwncyBtYXRjaGVzW10gdG9vXG4gICAgICAgIC8vIChuZXh0TWF0Y2ggd2Fsa3MgdGhlIG9sZCBhcnJheSkuIFBoYW50b20gbmF2LCBub1xuICAgICAgICAvLyBoaWdobGlnaHQuIG9uRXhpdCAoRW50ZXIsIHEgbm9uLWVtcHR5KSBzdGlsbCBjb21taXRzLlxuICAgICAgICBpZiAoIXEpIHtcbiAgICAgICAgICBzZXRTZWFyY2hDb3VudCgwKTtcbiAgICAgICAgICBzZXRTZWFyY2hDdXJyZW50KDApO1xuICAgICAgICAgIGp1bXBSZWYuY3VycmVudD8uc2V0U2VhcmNoUXVlcnkoJycpO1xuICAgICAgICB9XG4gICAgICB9fSBvbkNhbmNlbD17KCkgPT4ge1xuICAgICAgICAvLyBFc2MvY3RybCtjL2N0cmwrZyDigJQgdW5kby4gQmFyJ3MgZWZmZWN0IGxhc3QgZmlyZWRcbiAgICAgICAgLy8gd2l0aCB3aGF0ZXZlciB3YXMgdHlwZWQuIHNlYXJjaFF1ZXJ5IChSRVBMIHN0YXRlKVxuICAgICAgICAvLyBpcyB1bmNoYW5nZWQgc2luY2UgLyAob25DbG9zZSA9IGNvbW1pdCwgZGlkbid0IHJ1bikuXG4gICAgICAgIC8vIFR3byBWTUwgY2FsbHM6ICcnIHJlc3RvcmVzIGFuY2hvciAoMC1tYXRjaCBlbHNlLVxuICAgICAgICAvLyBicmFuY2gpLCB0aGVuIHNlYXJjaFF1ZXJ5IHJlLXNjYW5zIGZyb20gYW5jaG9yJ3NcbiAgICAgICAgLy8gbmVhcmVzdC4gQm90aCBzeW5jaHJvbm91cyDigJQgb25lIFJlYWN0IGJhdGNoLlxuICAgICAgICAvLyBzZXRIaWdobGlnaHQgZXhwbGljaXQ6IFJFUEwncyBzeW5jLWVmZmVjdCBkZXAgaXNcbiAgICAgICAgLy8gc2VhcmNoUXVlcnkgKHVuY2hhbmdlZCksIHdvdWxkbid0IHJlLWZpcmUuXG4gICAgICAgIHNldFNlYXJjaE9wZW4oZmFsc2UpO1xuICAgICAgICBqdW1wUmVmLmN1cnJlbnQ/LnNldFNlYXJjaFF1ZXJ5KCcnKTtcbiAgICAgICAganVtcFJlZi5jdXJyZW50Py5zZXRTZWFyY2hRdWVyeShzZWFyY2hRdWVyeSk7XG4gICAgICAgIHNldEhpZ2hsaWdodChzZWFyY2hRdWVyeSk7XG4gICAgICB9fSBzZXRIaWdobGlnaHQ9e3NldEhpZ2hsaWdodH0gLz4gOiA8VHJhbnNjcmlwdE1vZGVGb290ZXIgc2hvd0FsbEluVHJhbnNjcmlwdD17c2hvd0FsbEluVHJhbnNjcmlwdH0gdmlydHVhbFNjcm9sbD17dHJ1ZX0gc3RhdHVzPXtlZGl0b3JTdGF0dXMgfHwgdW5kZWZpbmVkfSBzZWFyY2hCYWRnZT17c2VhcmNoUXVlcnkgJiYgc2VhcmNoQ291bnQgPiAwID8ge1xuICAgICAgICBjdXJyZW50OiBzZWFyY2hDdXJyZW50LFxuICAgICAgICBjb3VudDogc2VhcmNoQ291bnRcbiAgICAgIH0gOiB1bmRlZmluZWR9IC8+fSAvPiA6IDw+XG4gICAgICAgICAgICB7dHJhbnNjcmlwdE1lc3NhZ2VzRWxlbWVudH1cbiAgICAgICAgICAgIHt0cmFuc2NyaXB0VG9vbEpTWH1cbiAgICAgICAgICAgIDxTYW5kYm94VmlvbGF0aW9uRXhwYW5kZWRWaWV3IC8+XG4gICAgICAgICAgICA8VHJhbnNjcmlwdE1vZGVGb290ZXIgc2hvd0FsbEluVHJhbnNjcmlwdD17c2hvd0FsbEluVHJhbnNjcmlwdH0gdmlydHVhbFNjcm9sbD17ZmFsc2V9IHN1cHByZXNzU2hvd0FsbD17ZHVtcE1vZGV9IHN0YXR1cz17ZWRpdG9yU3RhdHVzIHx8IHVuZGVmaW5lZH0gLz5cbiAgICAgICAgICA8Lz59XG4gICAgICA8L0tleWJpbmRpbmdTZXR1cD47XG4gICAgLy8gVGhlIHZpcnR1YWwtc2Nyb2xsIGJyYW5jaCAoRnVsbHNjcmVlbkxheW91dCBhYm92ZSkgbmVlZHNcbiAgICAvLyA8QWx0ZXJuYXRlU2NyZWVuPidzIDxCb3ggaGVpZ2h0PXtyb3dzfT4gY29uc3RyYWludCDigJQgd2l0aG91dCBpdCxcbiAgICAvLyBTY3JvbGxCb3gncyBmbGV4R3JvdyBoYXMgbm8gY2VpbGluZywgdmlld3BvcnQgPSBjb250ZW50IGhlaWdodCxcbiAgICAvLyBzY3JvbGxUb3AgcGlucyBhdCAwLCBhbmQgSW5rJ3Mgc2NyZWVuIGJ1ZmZlciBzaXplcyB0byB0aGUgZnVsbFxuICAgIC8vIHNwYWNlciAoMjAww5c1aysgcm93cyBvbiBsb25nIHNlc3Npb25zKS4gU2FtZSByb290IHR5cGUgKyBwcm9wcyBhc1xuICAgIC8vIG5vcm1hbCBtb2RlJ3Mgd3JhcCBiZWxvdyBzbyBSZWFjdCByZWNvbmNpbGVzIGFuZCB0aGUgYWx0IGJ1ZmZlclxuICAgIC8vIHN0YXlzIGVudGVyZWQgYWNyb3NzIHRvZ2dsZS4gVGhlIDMwLWNhcCBkdW1wIGJyYW5jaCBzdGF5c1xuICAgIC8vIHVud3JhcHBlZCDigJQgaXQgd2FudHMgbmF0aXZlIHRlcm1pbmFsIHNjcm9sbGJhY2suXG4gICAgaWYgKHRyYW5zY3JpcHRTY3JvbGxSZWYpIHtcbiAgICAgIHJldHVybiA8QWx0ZXJuYXRlU2NyZWVuIG1vdXNlVHJhY2tpbmc9e2lzTW91c2VUcmFja2luZ0VuYWJsZWQoKX0+XG4gICAgICAgICAge3RyYW5zY3JpcHRSZXR1cm59XG4gICAgICAgIDwvQWx0ZXJuYXRlU2NyZWVuPjtcbiAgICB9XG4gICAgcmV0dXJuIHRyYW5zY3JpcHRSZXR1cm47XG4gIH1cblxuICAvLyBHZXQgdmlld2VkIGFnZW50IHRhc2sgKGlubGluZWQgZnJvbSBzZWxlY3RvcnMgZm9yIGV4cGxpY2l0IGRhdGEgZmxvdykuXG4gIC8vIHZpZXdlZEFnZW50VGFzazogdGVhbW1hdGUgT1IgbG9jYWxfYWdlbnQg4oCUIGRyaXZlcyB0aGUgYm9vbGVhbiBjaGVja3NcbiAgLy8gYmVsb3cuIHZpZXdlZFRlYW1tYXRlVGFzazogdGVhbW1hdGUtb25seSBuYXJyb3dlZCwgZm9yIHRlYW1tYXRlLXNwZWNpZmljXG4gIC8vIGZpZWxkIGFjY2VzcyAoaW5Qcm9ncmVzc1Rvb2xVc2VJRHMpLlxuICBjb25zdCB2aWV3ZWRUYXNrID0gdmlld2luZ0FnZW50VGFza0lkID8gdGFza3Nbdmlld2luZ0FnZW50VGFza0lkXSA6IHVuZGVmaW5lZDtcbiAgY29uc3Qgdmlld2VkVGVhbW1hdGVUYXNrID0gdmlld2VkVGFzayAmJiBpc0luUHJvY2Vzc1RlYW1tYXRlVGFzayh2aWV3ZWRUYXNrKSA/IHZpZXdlZFRhc2sgOiB1bmRlZmluZWQ7XG4gIGNvbnN0IHZpZXdlZEFnZW50VGFzayA9IHZpZXdlZFRlYW1tYXRlVGFzayA/PyAodmlld2VkVGFzayAmJiBpc0xvY2FsQWdlbnRUYXNrKHZpZXdlZFRhc2spID8gdmlld2VkVGFzayA6IHVuZGVmaW5lZCk7XG5cbiAgLy8gQnlwYXNzIHVzZURlZmVycmVkVmFsdWUgd2hlbiBzdHJlYW1pbmcgdGV4dCBpcyBzaG93aW5nIHNvIE1lc3NhZ2VzIHJlbmRlcnNcbiAgLy8gdGhlIGZpbmFsIG1lc3NhZ2UgaW4gdGhlIHNhbWUgZnJhbWUgc3RyZWFtaW5nIHRleHQgY2xlYXJzLiBBbHNvIGJ5cGFzcyB3aGVuXG4gIC8vIG5vdCBsb2FkaW5nIOKAlCBkZWZlcnJlZE1lc3NhZ2VzIG9ubHkgbWF0dGVycyBkdXJpbmcgc3RyZWFtaW5nIChrZWVwcyBpbnB1dFxuICAvLyByZXNwb25zaXZlKTsgYWZ0ZXIgdGhlIHR1cm4gZW5kcywgc2hvd2luZyBtZXNzYWdlcyBpbW1lZGlhdGVseSBwcmV2ZW50cyBhXG4gIC8vIGppdHRlciBnYXAgd2hlcmUgdGhlIHNwaW5uZXIgaXMgZ29uZSBidXQgdGhlIGFuc3dlciBoYXNuJ3QgYXBwZWFyZWQgeWV0LlxuICAvLyBPbmx5IHJlZHVjZWRNb3Rpb24gdXNlcnMga2VlcCB0aGUgZGVmZXJyZWQgcGF0aCBkdXJpbmcgbG9hZGluZy5cbiAgY29uc3QgdXNlc1N5bmNNZXNzYWdlcyA9IHNob3dTdHJlYW1pbmdUZXh0IHx8ICFpc0xvYWRpbmc7XG4gIC8vIFdoZW4gdmlld2luZyBhbiBhZ2VudCwgbmV2ZXIgZmFsbCB0aHJvdWdoIHRvIGxlYWRlciDigJQgZW1wdHkgdW50aWxcbiAgLy8gYm9vdHN0cmFwL3N0cmVhbSBmaWxscy4gQ2xvc2VzIHRoZSBzZWUtbGVhZGVyLXR5cGUtYWdlbnQgZm9vdGd1bi5cbiAgY29uc3QgZGlzcGxheWVkTWVzc2FnZXMgPSB2aWV3ZWRBZ2VudFRhc2sgPyB2aWV3ZWRBZ2VudFRhc2subWVzc2FnZXMgPz8gW10gOiB1c2VzU3luY01lc3NhZ2VzID8gbWVzc2FnZXMgOiBkZWZlcnJlZE1lc3NhZ2VzO1xuICAvLyBTaG93IHRoZSBwbGFjZWhvbGRlciB1bnRpbCB0aGUgcmVhbCB1c2VyIG1lc3NhZ2UgYXBwZWFycyBpblxuICAvLyBkaXNwbGF5ZWRNZXNzYWdlcy4gdXNlcklucHV0T25Qcm9jZXNzaW5nIHN0YXlzIHNldCBmb3IgdGhlIHdob2xlIHR1cm5cbiAgLy8gKGNsZWFyZWQgaW4gcmVzZXRMb2FkaW5nU3RhdGUpOyB0aGlzIGxlbmd0aCBjaGVjayBoaWRlcyBpdCBvbmNlXG4gIC8vIGRpc3BsYXllZE1lc3NhZ2VzIGdyb3dzIHBhc3QgdGhlIGJhc2VsaW5lIGNhcHR1cmVkIGF0IHN1Ym1pdCB0aW1lLlxuICAvLyBDb3ZlcnMgYm90aCBnYXBzOiBiZWZvcmUgc2V0TWVzc2FnZXMgaXMgY2FsbGVkIChwcm9jZXNzVXNlcklucHV0KSwgYW5kXG4gIC8vIHdoaWxlIGRlZmVycmVkTWVzc2FnZXMgbGFncyBiZWhpbmQgbWVzc2FnZXMuIFN1cHByZXNzZWQgd2hlbiB2aWV3aW5nIGFuXG4gIC8vIGFnZW50IOKAlCBkaXNwbGF5ZWRNZXNzYWdlcyBpcyBhIGRpZmZlcmVudCBhcnJheSB0aGVyZSwgYW5kIG9uQWdlbnRTdWJtaXRcbiAgLy8gZG9lc24ndCB1c2UgdGhlIHBsYWNlaG9sZGVyIGFueXdheS5cbiAgY29uc3QgcGxhY2Vob2xkZXJUZXh0ID0gdXNlcklucHV0T25Qcm9jZXNzaW5nICYmICF2aWV3ZWRBZ2VudFRhc2sgJiYgZGlzcGxheWVkTWVzc2FnZXMubGVuZ3RoIDw9IHVzZXJJbnB1dEJhc2VsaW5lUmVmLmN1cnJlbnQgPyB1c2VySW5wdXRPblByb2Nlc3NpbmcgOiB1bmRlZmluZWQ7XG4gIGNvbnN0IHRvb2xQZXJtaXNzaW9uT3ZlcmxheSA9IGZvY3VzZWRJbnB1dERpYWxvZyA9PT0gJ3Rvb2wtcGVybWlzc2lvbicgPyA8UGVybWlzc2lvblJlcXVlc3Qga2V5PXt0b29sVXNlQ29uZmlybVF1ZXVlWzBdPy50b29sVXNlSUR9IG9uRG9uZT17KCkgPT4gc2V0VG9vbFVzZUNvbmZpcm1RdWV1ZSgoW18sIC4uLnRhaWxdKSA9PiB0YWlsKX0gb25SZWplY3Q9e2hhbmRsZVF1ZXVlZENvbW1hbmRPbkNhbmNlbH0gdG9vbFVzZUNvbmZpcm09e3Rvb2xVc2VDb25maXJtUXVldWVbMF0hfSB0b29sVXNlQ29udGV4dD17Z2V0VG9vbFVzZUNvbnRleHQobWVzc2FnZXMsIG1lc3NhZ2VzLCBhYm9ydENvbnRyb2xsZXIgPz8gY3JlYXRlQWJvcnRDb250cm9sbGVyKCksIG1haW5Mb29wTW9kZWwpfSB2ZXJib3NlPXt2ZXJib3NlfSB3b3JrZXJCYWRnZT17dG9vbFVzZUNvbmZpcm1RdWV1ZVswXT8ud29ya2VyQmFkZ2V9IHNldFN0aWNreUZvb3Rlcj17aXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpID8gc2V0UGVybWlzc2lvblN0aWNreUZvb3RlciA6IHVuZGVmaW5lZH0gLz4gOiBudWxsO1xuXG4gIC8vIE5hcnJvdyB0ZXJtaW5hbHM6IGNvbXBhbmlvbiBjb2xsYXBzZXMgdG8gYSBvbmUtbGluZXIgdGhhdCBSRVBMIHN0YWNrc1xuICAvLyBvbiBpdHMgb3duIHJvdyAoYWJvdmUgaW5wdXQgaW4gZnVsbHNjcmVlbiwgYmVsb3cgaW4gc2Nyb2xsYmFjaykgaW5zdGVhZFxuICAvLyBvZiByb3ctYmVzaWRlLiBXaWRlIHRlcm1pbmFscyBrZWVwIHRoZSByb3cgbGF5b3V0IHdpdGggc3ByaXRlIG9uIHRoZSByaWdodC5cbiAgY29uc3QgY29tcGFuaW9uTmFycm93ID0gdHJhbnNjcmlwdENvbHMgPCBNSU5fQ09MU19GT1JfRlVMTF9TUFJJVEU7XG4gIC8vIEhpZGUgdGhlIHNwcml0ZSB3aGVuIFByb21wdElucHV0IGVhcmx5LXJldHVybnMgQmFja2dyb3VuZFRhc2tzRGlhbG9nLlxuICAvLyBUaGUgc3ByaXRlIHNpdHMgYXMgYSByb3cgc2libGluZyBvZiBQcm9tcHRJbnB1dCwgc28gdGhlIGRpYWxvZydzIFBhbmVcbiAgLy8gZGl2aWRlciBkcmF3cyBhdCB1c2VUZXJtaW5hbFNpemUoKSB3aWR0aCBidXQgb25seSBnZXRzIHRlcm1pbmFsV2lkdGggLVxuICAvLyBzcHJpdGVXaWR0aCDigJQgZGl2aWRlciBzdG9wcyBzaG9ydCBhbmQgZGlhbG9nIHRleHQgd3JhcHMgZWFybHkuIERvbid0XG4gIC8vIGNoZWNrIGZvb3RlclNlbGVjdGlvbjogcGlsbCBGT0NVUyAoYXJyb3ctZG93biB0byB0YXNrcyBwaWxsKSBtdXN0IGtlZXBcbiAgLy8gdGhlIHNwcml0ZSB2aXNpYmxlIHNvIGFycm93LXJpZ2h0IGNhbiBuYXZpZ2F0ZSB0byBpdC5cbiAgY29uc3QgY29tcGFuaW9uVmlzaWJsZSA9ICF0b29sSlNYPy5zaG91bGRIaWRlUHJvbXB0SW5wdXQgJiYgIWZvY3VzZWRJbnB1dERpYWxvZyAmJiAhc2hvd0Jhc2hlc0RpYWxvZztcblxuICAvLyBJbiBmdWxsc2NyZWVuLCBBTEwgbG9jYWwtanN4IHNsYXNoIGNvbW1hbmRzIGZsb2F0IGluIHRoZSBtb2RhbCBzbG90IOKAlFxuICAvLyBGdWxsc2NyZWVuTGF5b3V0IHdyYXBzIHRoZW0gaW4gYW4gYWJzb2x1dGUtcG9zaXRpb25lZCBib3R0b20tYW5jaG9yZWRcbiAgLy8gcGFuZSAo4paUIGRpdmlkZXIsIE1vZGFsQ29udGV4dCkuIFBhbmUvRGlhbG9nIGluc2lkZSBkZXRlY3QgdGhlIGNvbnRleHRcbiAgLy8gYW5kIHNraXAgdGhlaXIgb3duIHRvcC1sZXZlbCBmcmFtZS4gTm9uLWZ1bGxzY3JlZW4ga2VlcHMgdGhlIGlubGluZVxuICAvLyByZW5kZXIgcGF0aHMgYmVsb3cuIENvbW1hbmRzIHRoYXQgdXNlZCB0byByb3V0ZSB0aHJvdWdoIGJvdHRvbVxuICAvLyAoaW1tZWRpYXRlOiAvbW9kZWwsIC9tY3AsIC9idHcsIC4uLikgYW5kIHNjcm9sbGFibGUgKG5vbi1pbW1lZGlhdGU6XG4gIC8vIC9jb25maWcsIC90aGVtZSwgL2RpZmYsIC4uLikgYm90aCBnbyBoZXJlIG5vdy5cbiAgY29uc3QgdG9vbEpzeENlbnRlcmVkID0gaXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpICYmIHRvb2xKU1g/LmlzTG9jYWxKU1hDb21tYW5kID09PSB0cnVlO1xuICBjb25zdCBjZW50ZXJlZE1vZGFsOiBSZWFjdC5SZWFjdE5vZGUgPSB0b29sSnN4Q2VudGVyZWQgPyB0b29sSlNYIS5qc3ggOiBudWxsO1xuXG4gIC8vIDxBbHRlcm5hdGVTY3JlZW4+IGF0IHRoZSByb290OiBldmVyeXRoaW5nIGJlbG93IGlzIGluc2lkZSBpdHNcbiAgLy8gPEJveCBoZWlnaHQ9e3Jvd3N9Pi4gSGFuZGxlcnMvY29udGV4dHMgYXJlIHplcm8taGVpZ2h0IHNvIFNjcm9sbEJveCdzXG4gIC8vIGZsZXhHcm93IGluIEZ1bGxzY3JlZW5MYXlvdXQgcmVzb2x2ZXMgYWdhaW5zdCB0aGlzIEJveC4gVGhlIHRyYW5zY3JpcHRcbiAgLy8gZWFybHkgcmV0dXJuIGFib3ZlIHdyYXBzIGl0cyB2aXJ0dWFsLXNjcm9sbCBicmFuY2ggdGhlIHNhbWUgd2F5OyBvbmx5XG4gIC8vIHRoZSAzMC1jYXAgZHVtcCBicmFuY2ggc3RheXMgdW53cmFwcGVkIGZvciBuYXRpdmUgdGVybWluYWwgc2Nyb2xsYmFjay5cbiAgY29uc3QgbWFpblJldHVybiA9IDxLZXliaW5kaW5nU2V0dXA+XG4gICAgICA8QW5pbWF0ZWRUZXJtaW5hbFRpdGxlIGlzQW5pbWF0aW5nPXt0aXRsZUlzQW5pbWF0aW5nfSB0aXRsZT17dGVybWluYWxUaXRsZX0gZGlzYWJsZWQ9e3RpdGxlRGlzYWJsZWR9IG5vUHJlZml4PXtzaG93U3RhdHVzSW5UZXJtaW5hbFRhYn0gLz5cbiAgICAgIDxHbG9iYWxLZXliaW5kaW5nSGFuZGxlcnMgey4uLmdsb2JhbEtleWJpbmRpbmdQcm9wc30gLz5cbiAgICAgIHtmZWF0dXJlKCdWT0lDRV9NT0RFJykgPyA8Vm9pY2VLZXliaW5kaW5nSGFuZGxlciB2b2ljZUhhbmRsZUtleUV2ZW50PXt2b2ljZS5oYW5kbGVLZXlFdmVudH0gc3RyaXBUcmFpbGluZz17dm9pY2Uuc3RyaXBUcmFpbGluZ30gcmVzZXRBbmNob3I9e3ZvaWNlLnJlc2V0QW5jaG9yfSBpc0FjdGl2ZT17IXRvb2xKU1g/LmlzTG9jYWxKU1hDb21tYW5kfSAvPiA6IG51bGx9XG4gICAgICA8Q29tbWFuZEtleWJpbmRpbmdIYW5kbGVycyBvblN1Ym1pdD17b25TdWJtaXR9IGlzQWN0aXZlPXshdG9vbEpTWD8uaXNMb2NhbEpTWENvbW1hbmR9IC8+XG4gICAgICB7LyogU2Nyb2xsS2V5YmluZGluZ0hhbmRsZXIgbXVzdCBtb3VudCBiZWZvcmUgQ2FuY2VsUmVxdWVzdEhhbmRsZXIgc29cbiAgICAgICAgICBjdHJsK2Mtd2l0aC1zZWxlY3Rpb24gY29waWVzIGluc3RlYWQgb2YgY2FuY2VsbGluZyB0aGUgYWN0aXZlIHRhc2suXG4gICAgICAgICAgSXRzIHJhdyB1c2VJbnB1dCBoYW5kbGVyIG9ubHkgc3RvcHMgcHJvcGFnYXRpb24gd2hlbiBhIHNlbGVjdGlvblxuICAgICAgICAgIGV4aXN0cyDigJQgd2l0aG91dCBvbmUsIGN0cmwrYyBmYWxscyB0aHJvdWdoIHRvIENhbmNlbFJlcXVlc3RIYW5kbGVyLlxuICAgICAgICAgIFBnVXAvUGdEbi93aGVlbCBhbHdheXMgc2Nyb2xsIHRoZSB0cmFuc2NyaXB0IGJlaGluZCB0aGUgbW9kYWwg4oCUXG4gICAgICAgICAgdGhlIG1vZGFsJ3MgaW5uZXIgU2Nyb2xsQm94IGlzIG5vdCBrZXlib2FyZC1kcml2ZW4uIG9uU2Nyb2xsXG4gICAgICAgICAgc3RheXMgc3VwcHJlc3NlZCB3aGlsZSBhIG1vZGFsIGlzIHNob3dpbmcgc28gc2Nyb2xsIGRvZXNuJ3RcbiAgICAgICAgICBzdGFtcCBkaXZpZGVyL3BpbGwgc3RhdGUuICovfVxuICAgICAgPFNjcm9sbEtleWJpbmRpbmdIYW5kbGVyIHNjcm9sbFJlZj17c2Nyb2xsUmVmfSBpc0FjdGl2ZT17aXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpICYmIChjZW50ZXJlZE1vZGFsICE9IG51bGwgfHwgIWZvY3VzZWRJbnB1dERpYWxvZyB8fCBmb2N1c2VkSW5wdXREaWFsb2cgPT09ICd0b29sLXBlcm1pc3Npb24nKX0gb25TY3JvbGw9e2NlbnRlcmVkTW9kYWwgfHwgdG9vbFBlcm1pc3Npb25PdmVybGF5IHx8IHZpZXdlZEFnZW50VGFzayA/IHVuZGVmaW5lZCA6IGNvbXBvc2VkT25TY3JvbGx9IC8+XG4gICAgICB7ZmVhdHVyZSgnTUVTU0FHRV9BQ1RJT05TJykgJiYgaXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpICYmICFkaXNhYmxlTWVzc2FnZUFjdGlvbnMgPyA8TWVzc2FnZUFjdGlvbnNLZXliaW5kaW5ncyBoYW5kbGVycz17bWVzc2FnZUFjdGlvbkhhbmRsZXJzfSBpc0FjdGl2ZT17Y3Vyc29yICE9PSBudWxsfSAvPiA6IG51bGx9XG4gICAgICA8Q2FuY2VsUmVxdWVzdEhhbmRsZXIgey4uLmNhbmNlbFJlcXVlc3RQcm9wc30gLz5cbiAgICAgIDxNQ1BDb25uZWN0aW9uTWFuYWdlciBrZXk9e3JlbW91bnRLZXl9IGR5bmFtaWNNY3BDb25maWc9e2R5bmFtaWNNY3BDb25maWd9IGlzU3RyaWN0TWNwQ29uZmlnPXtzdHJpY3RNY3BDb25maWd9PlxuICAgICAgICA8RnVsbHNjcmVlbkxheW91dCBzY3JvbGxSZWY9e3Njcm9sbFJlZn0gb3ZlcmxheT17dG9vbFBlcm1pc3Npb25PdmVybGF5fSBib3R0b21GbG9hdD17ZmVhdHVyZSgnQlVERFknKSAmJiBjb21wYW5pb25WaXNpYmxlICYmICFjb21wYW5pb25OYXJyb3cgPyA8Q29tcGFuaW9uRmxvYXRpbmdCdWJibGUgLz4gOiB1bmRlZmluZWR9IG1vZGFsPXtjZW50ZXJlZE1vZGFsfSBtb2RhbFNjcm9sbFJlZj17bW9kYWxTY3JvbGxSZWZ9IGRpdmlkZXJZUmVmPXtkaXZpZGVyWVJlZn0gaGlkZVBpbGw9eyEhdmlld2VkQWdlbnRUYXNrfSBoaWRlU3RpY2t5PXshIXZpZXdlZFRlYW1tYXRlVGFza30gbmV3TWVzc2FnZUNvdW50PXt1bnNlZW5EaXZpZGVyPy5jb3VudCA/PyAwfSBvblBpbGxDbGljaz17KCkgPT4ge1xuICAgICAgICBzZXRDdXJzb3IobnVsbCk7XG4gICAgICAgIGp1bXBUb05ldyhzY3JvbGxSZWYuY3VycmVudCk7XG4gICAgICB9fSBzY3JvbGxhYmxlPXs8PlxuICAgICAgICAgICAgICA8VGVhbW1hdGVWaWV3SGVhZGVyIC8+XG4gICAgICAgICAgICAgIDxNZXNzYWdlcyBtZXNzYWdlcz17ZGlzcGxheWVkTWVzc2FnZXN9IHRvb2xzPXt0b29sc30gY29tbWFuZHM9e2NvbW1hbmRzfSB2ZXJib3NlPXt2ZXJib3NlfSB0b29sSlNYPXt0b29sSlNYfSB0b29sVXNlQ29uZmlybVF1ZXVlPXt0b29sVXNlQ29uZmlybVF1ZXVlfSBpblByb2dyZXNzVG9vbFVzZUlEcz17dmlld2VkVGVhbW1hdGVUYXNrID8gdmlld2VkVGVhbW1hdGVUYXNrLmluUHJvZ3Jlc3NUb29sVXNlSURzID8/IG5ldyBTZXQoKSA6IGluUHJvZ3Jlc3NUb29sVXNlSURzfSBpc01lc3NhZ2VTZWxlY3RvclZpc2libGU9e2lzTWVzc2FnZVNlbGVjdG9yVmlzaWJsZX0gY29udmVyc2F0aW9uSWQ9e2NvbnZlcnNhdGlvbklkfSBzY3JlZW49e3NjcmVlbn0gc3RyZWFtaW5nVG9vbFVzZXM9e3N0cmVhbWluZ1Rvb2xVc2VzfSBzaG93QWxsSW5UcmFuc2NyaXB0PXtzaG93QWxsSW5UcmFuc2NyaXB0fSBhZ2VudERlZmluaXRpb25zPXthZ2VudERlZmluaXRpb25zfSBvbk9wZW5SYXRlTGltaXRPcHRpb25zPXtoYW5kbGVPcGVuUmF0ZUxpbWl0T3B0aW9uc30gaXNMb2FkaW5nPXtpc0xvYWRpbmd9IHN0cmVhbWluZ1RleHQ9e2lzTG9hZGluZyAmJiAhdmlld2VkQWdlbnRUYXNrID8gdmlzaWJsZVN0cmVhbWluZ1RleHQgOiBudWxsfSBpc0JyaWVmT25seT17dmlld2VkQWdlbnRUYXNrID8gZmFsc2UgOiBpc0JyaWVmT25seX0gdW5zZWVuRGl2aWRlcj17dmlld2VkQWdlbnRUYXNrID8gdW5kZWZpbmVkIDogdW5zZWVuRGl2aWRlcn0gc2Nyb2xsUmVmPXtpc0Z1bGxzY3JlZW5FbnZFbmFibGVkKCkgPyBzY3JvbGxSZWYgOiB1bmRlZmluZWR9IHRyYWNrU3RpY2t5UHJvbXB0PXtpc0Z1bGxzY3JlZW5FbnZFbmFibGVkKCkgPyB0cnVlIDogdW5kZWZpbmVkfSBjdXJzb3I9e2N1cnNvcn0gc2V0Q3Vyc29yPXtzZXRDdXJzb3J9IGN1cnNvck5hdlJlZj17Y3Vyc29yTmF2UmVmfSAvPlxuICAgICAgICAgICAgICA8QXdzQXV0aFN0YXR1c0JveCAvPlxuICAgICAgICAgICAgICB7LyogSGlkZSB0aGUgcHJvY2Vzc2luZyBwbGFjZWhvbGRlciB3aGlsZSBhIG1vZGFsIGlzIHNob3dpbmcg4oCUXG4gICAgICAgICAgICAgICAgICBpdCB3b3VsZCBzaXQgYXQgdGhlIGxhc3QgdmlzaWJsZSB0cmFuc2NyaXB0IHJvdyByaWdodCBhYm92ZVxuICAgICAgICAgICAgICAgICAgdGhlIOKWlCBkaXZpZGVyLCBzaG93aW5nIFwi4p2vIC9jb25maWdcIiBhcyByZWR1bmRhbnQgY2x1dHRlclxuICAgICAgICAgICAgICAgICAgKHRoZSBtb2RhbCBJUyB0aGUgL2NvbmZpZyBVSSkuIE91dHNpZGUgbW9kYWxzIGl0IHN0YXlzIHNvXG4gICAgICAgICAgICAgICAgICB0aGUgdXNlciBzZWVzIHRoZWlyIGlucHV0IGVjaG9lZCB3aGlsZSBDbGF1ZGUgcHJvY2Vzc2VzLiAqL31cbiAgICAgICAgICAgICAgeyFkaXNhYmxlZCAmJiBwbGFjZWhvbGRlclRleHQgJiYgIWNlbnRlcmVkTW9kYWwgJiYgPFVzZXJUZXh0TWVzc2FnZSBwYXJhbT17e1xuICAgICAgICAgIHRleHQ6IHBsYWNlaG9sZGVyVGV4dCxcbiAgICAgICAgICB0eXBlOiAndGV4dCdcbiAgICAgICAgfX0gYWRkTWFyZ2luPXt0cnVlfSB2ZXJib3NlPXt2ZXJib3NlfSAvPn1cbiAgICAgICAgICAgICAge3Rvb2xKU1ggJiYgISh0b29sSlNYLmlzTG9jYWxKU1hDb21tYW5kICYmIHRvb2xKU1guaXNJbW1lZGlhdGUpICYmICF0b29sSnN4Q2VudGVyZWQgJiYgPEJveCBmbGV4RGlyZWN0aW9uPVwiY29sdW1uXCIgd2lkdGg9XCIxMDAlXCI+XG4gICAgICAgICAgICAgICAgICAgIHt0b29sSlNYLmpzeH1cbiAgICAgICAgICAgICAgICAgIDwvQm94Pn1cbiAgICAgICAgICAgICAge2ZlYXR1cmUoJ1dFQl9CUk9XU0VSX1RPT0wnKSA/IFdlYkJyb3dzZXJQYW5lbE1vZHVsZSAmJiA8V2ViQnJvd3NlclBhbmVsTW9kdWxlLldlYkJyb3dzZXJQYW5lbCAvPiA6IG51bGx9XG4gICAgICAgICAgICAgIDxCb3ggZmxleEdyb3c9ezF9IC8+XG4gICAgICAgICAgICAgIHtzaG93U3Bpbm5lciAmJiA8U3Bpbm5lcldpdGhWZXJiIG1vZGU9e3N0cmVhbU1vZGV9IHNwaW5uZXJUaXA9e3NwaW5uZXJUaXB9IHJlc3BvbnNlTGVuZ3RoUmVmPXtyZXNwb25zZUxlbmd0aFJlZn0gYXBpTWV0cmljc1JlZj17YXBpTWV0cmljc1JlZn0gb3ZlcnJpZGVNZXNzYWdlPXtzcGlubmVyTWVzc2FnZX0gc3Bpbm5lclN1ZmZpeD17c3RvcEhvb2tTcGlubmVyU3VmZml4fSB2ZXJib3NlPXt2ZXJib3NlfSBsb2FkaW5nU3RhcnRUaW1lUmVmPXtsb2FkaW5nU3RhcnRUaW1lUmVmfSB0b3RhbFBhdXNlZE1zUmVmPXt0b3RhbFBhdXNlZE1zUmVmfSBwYXVzZVN0YXJ0VGltZVJlZj17cGF1c2VTdGFydFRpbWVSZWZ9IG92ZXJyaWRlQ29sb3I9e3NwaW5uZXJDb2xvcn0gb3ZlcnJpZGVTaGltbWVyQ29sb3I9e3NwaW5uZXJTaGltbWVyQ29sb3J9IGhhc0FjdGl2ZVRvb2xzPXtpblByb2dyZXNzVG9vbFVzZUlEcy5zaXplID4gMH0gbGVhZGVySXNJZGxlPXshaXNMb2FkaW5nfSAvPn1cbiAgICAgICAgICAgICAgeyFzaG93U3Bpbm5lciAmJiAhaXNMb2FkaW5nICYmICF1c2VySW5wdXRPblByb2Nlc3NpbmcgJiYgIWhhc1J1bm5pbmdUZWFtbWF0ZXMgJiYgaXNCcmllZk9ubHkgJiYgIXZpZXdlZEFnZW50VGFzayAmJiA8QnJpZWZJZGxlU3RhdHVzIC8+fVxuICAgICAgICAgICAgICB7aXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpICYmIDxQcm9tcHRJbnB1dFF1ZXVlZENvbW1hbmRzIC8+fVxuICAgICAgICAgICAgPC8+fSBib3R0b209ezxCb3ggZmxleERpcmVjdGlvbj17ZmVhdHVyZSgnQlVERFknKSAmJiBjb21wYW5pb25OYXJyb3cgPyAnY29sdW1uJyA6ICdyb3cnfSB3aWR0aD1cIjEwMCVcIiBhbGlnbkl0ZW1zPXtmZWF0dXJlKCdCVUREWScpICYmIGNvbXBhbmlvbk5hcnJvdyA/IHVuZGVmaW5lZCA6ICdmbGV4LWVuZCd9PlxuICAgICAgICAgICAgICB7ZmVhdHVyZSgnQlVERFknKSAmJiBjb21wYW5pb25OYXJyb3cgJiYgaXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpICYmIGNvbXBhbmlvblZpc2libGUgPyA8Q29tcGFuaW9uU3ByaXRlIC8+IDogbnVsbH1cbiAgICAgICAgICAgICAgPEJveCBmbGV4RGlyZWN0aW9uPVwiY29sdW1uXCIgZmxleEdyb3c9ezF9PlxuICAgICAgICAgICAgICAgIHtwZXJtaXNzaW9uU3RpY2t5Rm9vdGVyfVxuICAgICAgICAgICAgICAgIHsvKiBJbW1lZGlhdGUgbG9jYWwtanN4IGNvbW1hbmRzICgvYnR3LCAvc2FuZGJveCwgL2Fzc2lzdGFudCxcbiAgICAgICAgICAgICAgICAgIC9pc3N1ZSkgcmVuZGVyIGhlcmUsIE5PVCBpbnNpZGUgc2Nyb2xsYWJsZS4gVGhleSBzdGF5IG1vdW50ZWRcbiAgICAgICAgICAgICAgICAgIHdoaWxlIHRoZSBtYWluIGNvbnZlcnNhdGlvbiBzdHJlYW1zIGJlaGluZCB0aGVtLCBzbyBTY3JvbGxCb3hcbiAgICAgICAgICAgICAgICAgIHJlbGF5b3V0cyBvbiBlYWNoIG5ldyBtZXNzYWdlIHdvdWxkIGRyYWcgdGhlbSBhcm91bmQuIGJvdHRvbVxuICAgICAgICAgICAgICAgICAgaXMgZmxleFNocmluaz17MH0gb3V0c2lkZSB0aGUgU2Nyb2xsQm94IOKAlCBpdCBuZXZlciBtb3Zlcy5cbiAgICAgICAgICAgICAgICAgIE5vbi1pbW1lZGlhdGUgbG9jYWwtanN4ICgvZGlmZiwgL3N0YXR1cywgL3RoZW1lLCB+NDAgb3RoZXJzKVxuICAgICAgICAgICAgICAgICAgc3RheXMgaW4gc2Nyb2xsYWJsZTogdGhlIG1haW4gbG9vcCBpcyBwYXVzZWQgc28gbm8gamlnZ2xlLFxuICAgICAgICAgICAgICAgICAgYW5kIHRoZWlyIHRhbGwgY29udGVudCAoRGlmZkRldGFpbFZpZXcgcmVuZGVycyB1cCB0byA0MDBcbiAgICAgICAgICAgICAgICAgIGxpbmVzIHdpdGggbm8gaW50ZXJuYWwgc2Nyb2xsKSBuZWVkcyB0aGUgb3V0ZXIgU2Nyb2xsQm94LiAqL31cbiAgICAgICAgICAgICAgICB7dG9vbEpTWD8uaXNMb2NhbEpTWENvbW1hbmQgJiYgdG9vbEpTWC5pc0ltbWVkaWF0ZSAmJiAhdG9vbEpzeENlbnRlcmVkICYmIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiIHdpZHRoPVwiMTAwJVwiPlxuICAgICAgICAgICAgICAgICAgICAgIHt0b29sSlNYLmpzeH1cbiAgICAgICAgICAgICAgICAgICAgPC9Cb3g+fVxuICAgICAgICAgICAgICAgIHshc2hvd1NwaW5uZXIgJiYgIXRvb2xKU1g/LmlzTG9jYWxKU1hDb21tYW5kICYmIHNob3dFeHBhbmRlZFRvZG9zICYmIHRhc2tzVjIgJiYgdGFza3NWMi5sZW5ndGggPiAwICYmIDxCb3ggd2lkdGg9XCIxMDAlXCIgZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgICAgICAgICAgICAgIDxUYXNrTGlzdFYyIHRhc2tzPXt0YXNrc1YyfSBpc1N0YW5kYWxvbmU9e3RydWV9IC8+XG4gICAgICAgICAgICAgICAgICAgIDwvQm94Pn1cbiAgICAgICAgICAgICAgICB7Zm9jdXNlZElucHV0RGlhbG9nID09PSAnc2FuZGJveC1wZXJtaXNzaW9uJyAmJiA8U2FuZGJveFBlcm1pc3Npb25SZXF1ZXN0IGtleT17c2FuZGJveFBlcm1pc3Npb25SZXF1ZXN0UXVldWVbMF0hLmhvc3RQYXR0ZXJuLmhvc3R9IGhvc3RQYXR0ZXJuPXtzYW5kYm94UGVybWlzc2lvblJlcXVlc3RRdWV1ZVswXSEuaG9zdFBhdHRlcm59IG9uVXNlclJlc3BvbnNlPXsocmVzcG9uc2U6IHtcbiAgICAgICAgICAgIGFsbG93OiBib29sZWFuO1xuICAgICAgICAgICAgcGVyc2lzdFRvU2V0dGluZ3M6IGJvb2xlYW47XG4gICAgICAgICAgfSkgPT4ge1xuICAgICAgICAgICAgY29uc3Qge1xuICAgICAgICAgICAgICBhbGxvdyxcbiAgICAgICAgICAgICAgcGVyc2lzdFRvU2V0dGluZ3NcbiAgICAgICAgICAgIH0gPSByZXNwb25zZTtcbiAgICAgICAgICAgIGNvbnN0IGN1cnJlbnRSZXF1ZXN0ID0gc2FuZGJveFBlcm1pc3Npb25SZXF1ZXN0UXVldWVbMF07XG4gICAgICAgICAgICBpZiAoIWN1cnJlbnRSZXF1ZXN0KSByZXR1cm47XG4gICAgICAgICAgICBjb25zdCBhcHByb3ZlZEhvc3QgPSBjdXJyZW50UmVxdWVzdC5ob3N0UGF0dGVybi5ob3N0O1xuICAgICAgICAgICAgaWYgKHBlcnNpc3RUb1NldHRpbmdzKSB7XG4gICAgICAgICAgICAgIGNvbnN0IHVwZGF0ZSA9IHtcbiAgICAgICAgICAgICAgICB0eXBlOiAnYWRkUnVsZXMnIGFzIGNvbnN0LFxuICAgICAgICAgICAgICAgIHJ1bGVzOiBbe1xuICAgICAgICAgICAgICAgICAgdG9vbE5hbWU6IFdFQl9GRVRDSF9UT09MX05BTUUsXG4gICAgICAgICAgICAgICAgICBydWxlQ29udGVudDogYGRvbWFpbjoke2FwcHJvdmVkSG9zdH1gXG4gICAgICAgICAgICAgICAgfV0sXG4gICAgICAgICAgICAgICAgYmVoYXZpb3I6IChhbGxvdyA/ICdhbGxvdycgOiAnZGVueScpIGFzICdhbGxvdycgfCAnZGVueScsXG4gICAgICAgICAgICAgICAgZGVzdGluYXRpb246ICdsb2NhbFNldHRpbmdzJyBhcyBjb25zdFxuICAgICAgICAgICAgICB9O1xuICAgICAgICAgICAgICBzZXRBcHBTdGF0ZShwcmV2ID0+ICh7XG4gICAgICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgICAgICB0b29sUGVybWlzc2lvbkNvbnRleHQ6IGFwcGx5UGVybWlzc2lvblVwZGF0ZShwcmV2LnRvb2xQZXJtaXNzaW9uQ29udGV4dCwgdXBkYXRlKVxuICAgICAgICAgICAgICB9KSk7XG4gICAgICAgICAgICAgIHBlcnNpc3RQZXJtaXNzaW9uVXBkYXRlKHVwZGF0ZSk7XG5cbiAgICAgICAgICAgICAgLy8gSW1tZWRpYXRlbHkgdXBkYXRlIHNhbmRib3ggaW4tbWVtb3J5IGNvbmZpZyB0byBwcmV2ZW50IHJhY2UgY29uZGl0aW9uc1xuICAgICAgICAgICAgICAvLyB3aGVyZSBwZW5kaW5nIHJlcXVlc3RzIHNsaXAgdGhyb3VnaCBiZWZvcmUgc2V0dGluZ3MgY2hhbmdlIGlzIGRldGVjdGVkXG4gICAgICAgICAgICAgIFNhbmRib3hNYW5hZ2VyLnJlZnJlc2hDb25maWcoKTtcbiAgICAgICAgICAgIH1cblxuICAgICAgICAgICAgLy8gUmVzb2x2ZSBBTEwgcGVuZGluZyByZXF1ZXN0cyBmb3IgdGhlIHNhbWUgaG9zdCAobm90IGp1c3QgdGhlIGZpcnN0IG9uZSlcbiAgICAgICAgICAgIC8vIFRoaXMgaGFuZGxlcyB0aGUgY2FzZSB3aGVyZSBtdWx0aXBsZSBwYXJhbGxlbCByZXF1ZXN0cyBjYW1lIGluIGZvciB0aGUgc2FtZSBkb21haW5cbiAgICAgICAgICAgIHNldFNhbmRib3hQZXJtaXNzaW9uUmVxdWVzdFF1ZXVlKHF1ZXVlID0+IHtcbiAgICAgICAgICAgICAgcXVldWUuZmlsdGVyKGl0ZW0gPT4gaXRlbS5ob3N0UGF0dGVybi5ob3N0ID09PSBhcHByb3ZlZEhvc3QpLmZvckVhY2goaXRlbSA9PiBpdGVtLnJlc29sdmVQcm9taXNlKGFsbG93KSk7XG4gICAgICAgICAgICAgIHJldHVybiBxdWV1ZS5maWx0ZXIoaXRlbSA9PiBpdGVtLmhvc3RQYXR0ZXJuLmhvc3QgIT09IGFwcHJvdmVkSG9zdCk7XG4gICAgICAgICAgICB9KTtcblxuICAgICAgICAgICAgLy8gQ2xlYW4gdXAgYnJpZGdlIHN1YnNjcmlwdGlvbnMgYW5kIGNhbmNlbCByZW1vdGUgcHJvbXB0c1xuICAgICAgICAgICAgLy8gZm9yIHRoaXMgaG9zdCBzaW5jZSB0aGUgbG9jYWwgdXNlciBhbHJlYWR5IHJlc3BvbmRlZC5cbiAgICAgICAgICAgIGNvbnN0IGNsZWFudXBzID0gc2FuZGJveEJyaWRnZUNsZWFudXBSZWYuY3VycmVudC5nZXQoYXBwcm92ZWRIb3N0KTtcbiAgICAgICAgICAgIGlmIChjbGVhbnVwcykge1xuICAgICAgICAgICAgICBmb3IgKGNvbnN0IGZuIG9mIGNsZWFudXBzKSB7XG4gICAgICAgICAgICAgICAgZm4oKTtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICBzYW5kYm94QnJpZGdlQ2xlYW51cFJlZi5jdXJyZW50LmRlbGV0ZShhcHByb3ZlZEhvc3QpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH19IC8+fVxuICAgICAgICAgICAgICAgIHtmb2N1c2VkSW5wdXREaWFsb2cgPT09ICdwcm9tcHQnICYmIDxQcm9tcHREaWFsb2cga2V5PXtwcm9tcHRRdWV1ZVswXSEucmVxdWVzdC5wcm9tcHR9IHRpdGxlPXtwcm9tcHRRdWV1ZVswXSEudGl0bGV9IHRvb2xJbnB1dFN1bW1hcnk9e3Byb21wdFF1ZXVlWzBdIS50b29sSW5wdXRTdW1tYXJ5fSByZXF1ZXN0PXtwcm9tcHRRdWV1ZVswXSEucmVxdWVzdH0gb25SZXNwb25kPXtzZWxlY3RlZEtleSA9PiB7XG4gICAgICAgICAgICBjb25zdCBpdGVtID0gcHJvbXB0UXVldWVbMF07XG4gICAgICAgICAgICBpZiAoIWl0ZW0pIHJldHVybjtcbiAgICAgICAgICAgIGl0ZW0ucmVzb2x2ZSh7XG4gICAgICAgICAgICAgIHByb21wdF9yZXNwb25zZTogaXRlbS5yZXF1ZXN0LnByb21wdCxcbiAgICAgICAgICAgICAgc2VsZWN0ZWQ6IHNlbGVjdGVkS2V5XG4gICAgICAgICAgICB9KTtcbiAgICAgICAgICAgIHNldFByb21wdFF1ZXVlKChbLCAuLi50YWlsXSkgPT4gdGFpbCk7XG4gICAgICAgICAgfX0gb25BYm9ydD17KCkgPT4ge1xuICAgICAgICAgICAgY29uc3QgaXRlbSA9IHByb21wdFF1ZXVlWzBdO1xuICAgICAgICAgICAgaWYgKCFpdGVtKSByZXR1cm47XG4gICAgICAgICAgICBpdGVtLnJlamVjdChuZXcgRXJyb3IoJ1Byb21wdCBjYW5jZWxsZWQgYnkgdXNlcicpKTtcbiAgICAgICAgICAgIHNldFByb21wdFF1ZXVlKChbLCAuLi50YWlsXSkgPT4gdGFpbCk7XG4gICAgICAgICAgfX0gLz59XG4gICAgICAgICAgICAgICAgey8qIFNob3cgcGVuZGluZyBpbmRpY2F0b3Igb24gd29ya2VyIHdoaWxlIHdhaXRpbmcgZm9yIGxlYWRlciBhcHByb3ZhbCAqL31cbiAgICAgICAgICAgICAgICB7cGVuZGluZ1dvcmtlclJlcXVlc3QgJiYgPFdvcmtlclBlbmRpbmdQZXJtaXNzaW9uIHRvb2xOYW1lPXtwZW5kaW5nV29ya2VyUmVxdWVzdC50b29sTmFtZX0gZGVzY3JpcHRpb249e3BlbmRpbmdXb3JrZXJSZXF1ZXN0LmRlc2NyaXB0aW9ufSAvPn1cbiAgICAgICAgICAgICAgICB7LyogU2hvdyBwZW5kaW5nIGluZGljYXRvciBmb3Igc2FuZGJveCBwZXJtaXNzaW9uIG9uIHdvcmtlciBzaWRlICovfVxuICAgICAgICAgICAgICAgIHtwZW5kaW5nU2FuZGJveFJlcXVlc3QgJiYgPFdvcmtlclBlbmRpbmdQZXJtaXNzaW9uIHRvb2xOYW1lPVwiTmV0d29yayBBY2Nlc3NcIiBkZXNjcmlwdGlvbj17YFdhaXRpbmcgZm9yIGxlYWRlciB0byBhcHByb3ZlIG5ldHdvcmsgYWNjZXNzIHRvICR7cGVuZGluZ1NhbmRib3hSZXF1ZXN0Lmhvc3R9YH0gLz59XG4gICAgICAgICAgICAgICAgey8qIFdvcmtlciBzYW5kYm94IHBlcm1pc3Npb24gcmVxdWVzdHMgZnJvbSBzd2FybSB3b3JrZXJzICovfVxuICAgICAgICAgICAgICAgIHtmb2N1c2VkSW5wdXREaWFsb2cgPT09ICd3b3JrZXItc2FuZGJveC1wZXJtaXNzaW9uJyAmJiA8U2FuZGJveFBlcm1pc3Npb25SZXF1ZXN0IGtleT17d29ya2VyU2FuZGJveFBlcm1pc3Npb25zLnF1ZXVlWzBdIS5yZXF1ZXN0SWR9IGhvc3RQYXR0ZXJuPXt7XG4gICAgICAgICAgICBob3N0OiB3b3JrZXJTYW5kYm94UGVybWlzc2lvbnMucXVldWVbMF0hLmhvc3QsXG4gICAgICAgICAgICBwb3J0OiB1bmRlZmluZWRcbiAgICAgICAgICB9IGFzIE5ldHdvcmtIb3N0UGF0dGVybn0gb25Vc2VyUmVzcG9uc2U9eyhyZXNwb25zZToge1xuICAgICAgICAgICAgYWxsb3c6IGJvb2xlYW47XG4gICAgICAgICAgICBwZXJzaXN0VG9TZXR0aW5nczogYm9vbGVhbjtcbiAgICAgICAgICB9KSA9PiB7XG4gICAgICAgICAgICBjb25zdCB7XG4gICAgICAgICAgICAgIGFsbG93LFxuICAgICAgICAgICAgICBwZXJzaXN0VG9TZXR0aW5nc1xuICAgICAgICAgICAgfSA9IHJlc3BvbnNlO1xuICAgICAgICAgICAgY29uc3QgY3VycmVudFJlcXVlc3QgPSB3b3JrZXJTYW5kYm94UGVybWlzc2lvbnMucXVldWVbMF07XG4gICAgICAgICAgICBpZiAoIWN1cnJlbnRSZXF1ZXN0KSByZXR1cm47XG4gICAgICAgICAgICBjb25zdCBhcHByb3ZlZEhvc3QgPSBjdXJyZW50UmVxdWVzdC5ob3N0O1xuXG4gICAgICAgICAgICAvLyBTZW5kIHJlc3BvbnNlIHZpYSBtYWlsYm94IHRvIHRoZSB3b3JrZXJcbiAgICAgICAgICAgIHZvaWQgc2VuZFNhbmRib3hQZXJtaXNzaW9uUmVzcG9uc2VWaWFNYWlsYm94KGN1cnJlbnRSZXF1ZXN0Lndvcmtlck5hbWUsIGN1cnJlbnRSZXF1ZXN0LnJlcXVlc3RJZCwgYXBwcm92ZWRIb3N0LCBhbGxvdywgdGVhbUNvbnRleHQ/LnRlYW1OYW1lKTtcbiAgICAgICAgICAgIGlmIChwZXJzaXN0VG9TZXR0aW5ncyAmJiBhbGxvdykge1xuICAgICAgICAgICAgICBjb25zdCB1cGRhdGUgPSB7XG4gICAgICAgICAgICAgICAgdHlwZTogJ2FkZFJ1bGVzJyBhcyBjb25zdCxcbiAgICAgICAgICAgICAgICBydWxlczogW3tcbiAgICAgICAgICAgICAgICAgIHRvb2xOYW1lOiBXRUJfRkVUQ0hfVE9PTF9OQU1FLFxuICAgICAgICAgICAgICAgICAgcnVsZUNvbnRlbnQ6IGBkb21haW46JHthcHByb3ZlZEhvc3R9YFxuICAgICAgICAgICAgICAgIH1dLFxuICAgICAgICAgICAgICAgIGJlaGF2aW9yOiAnYWxsb3cnIGFzIGNvbnN0LFxuICAgICAgICAgICAgICAgIGRlc3RpbmF0aW9uOiAnbG9jYWxTZXR0aW5ncycgYXMgY29uc3RcbiAgICAgICAgICAgICAgfTtcbiAgICAgICAgICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiAoe1xuICAgICAgICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgICAgICAgdG9vbFBlcm1pc3Npb25Db250ZXh0OiBhcHBseVBlcm1pc3Npb25VcGRhdGUocHJldi50b29sUGVybWlzc2lvbkNvbnRleHQsIHVwZGF0ZSlcbiAgICAgICAgICAgICAgfSkpO1xuICAgICAgICAgICAgICBwZXJzaXN0UGVybWlzc2lvblVwZGF0ZSh1cGRhdGUpO1xuICAgICAgICAgICAgICBTYW5kYm94TWFuYWdlci5yZWZyZXNoQ29uZmlnKCk7XG4gICAgICAgICAgICB9XG5cbiAgICAgICAgICAgIC8vIFJlbW92ZSBmcm9tIHF1ZXVlXG4gICAgICAgICAgICBzZXRBcHBTdGF0ZShwcmV2ID0+ICh7XG4gICAgICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgICAgIHdvcmtlclNhbmRib3hQZXJtaXNzaW9uczoge1xuICAgICAgICAgICAgICAgIC4uLnByZXYud29ya2VyU2FuZGJveFBlcm1pc3Npb25zLFxuICAgICAgICAgICAgICAgIHF1ZXVlOiBwcmV2LndvcmtlclNhbmRib3hQZXJtaXNzaW9ucy5xdWV1ZS5zbGljZSgxKVxuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9KSk7XG4gICAgICAgICAgfX0gLz59XG4gICAgICAgICAgICAgICAge2ZvY3VzZWRJbnB1dERpYWxvZyA9PT0gJ2VsaWNpdGF0aW9uJyAmJiA8RWxpY2l0YXRpb25EaWFsb2cga2V5PXtlbGljaXRhdGlvbi5xdWV1ZVswXSEuc2VydmVyTmFtZSArICc6JyArIFN0cmluZyhlbGljaXRhdGlvbi5xdWV1ZVswXSEucmVxdWVzdElkKX0gZXZlbnQ9e2VsaWNpdGF0aW9uLnF1ZXVlWzBdIX0gb25SZXNwb25zZT17KGFjdGlvbiwgY29udGVudCkgPT4ge1xuICAgICAgICAgICAgY29uc3QgY3VycmVudFJlcXVlc3QgPSBlbGljaXRhdGlvbi5xdWV1ZVswXTtcbiAgICAgICAgICAgIGlmICghY3VycmVudFJlcXVlc3QpIHJldHVybjtcbiAgICAgICAgICAgIC8vIENhbGwgcmVzcG9uZCBjYWxsYmFjayB0byByZXNvbHZlIFByb21pc2VcbiAgICAgICAgICAgIGN1cnJlbnRSZXF1ZXN0LnJlc3BvbmQoe1xuICAgICAgICAgICAgICBhY3Rpb24sXG4gICAgICAgICAgICAgIGNvbnRlbnRcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgICAgLy8gRm9yIFVSTCBhY2NlcHQsIGtlZXAgaW4gcXVldWUgZm9yIHBoYXNlIDJcbiAgICAgICAgICAgIGNvbnN0IGlzVXJsQWNjZXB0ID0gY3VycmVudFJlcXVlc3QucGFyYW1zLm1vZGUgPT09ICd1cmwnICYmIGFjdGlvbiA9PT0gJ2FjY2VwdCc7XG4gICAgICAgICAgICBpZiAoIWlzVXJsQWNjZXB0KSB7XG4gICAgICAgICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgICAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgICAgICAgIGVsaWNpdGF0aW9uOiB7XG4gICAgICAgICAgICAgICAgICBxdWV1ZTogcHJldi5lbGljaXRhdGlvbi5xdWV1ZS5zbGljZSgxKVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgfSkpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgIH19IG9uV2FpdGluZ0Rpc21pc3M9e2FjdGlvbiA9PiB7XG4gICAgICAgICAgICBjb25zdCBjdXJyZW50UmVxdWVzdCA9IGVsaWNpdGF0aW9uLnF1ZXVlWzBdO1xuICAgICAgICAgICAgLy8gUmVtb3ZlIGZyb20gcXVldWVcbiAgICAgICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgICAgZWxpY2l0YXRpb246IHtcbiAgICAgICAgICAgICAgICBxdWV1ZTogcHJldi5lbGljaXRhdGlvbi5xdWV1ZS5zbGljZSgxKVxuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9KSk7XG4gICAgICAgICAgICBjdXJyZW50UmVxdWVzdD8ub25XYWl0aW5nRGlzbWlzcz8uKGFjdGlvbik7XG4gICAgICAgICAgfX0gLz59XG4gICAgICAgICAgICAgICAge2ZvY3VzZWRJbnB1dERpYWxvZyA9PT0gJ2Nvc3QnICYmIDxDb3N0VGhyZXNob2xkRGlhbG9nIG9uRG9uZT17KCkgPT4ge1xuICAgICAgICAgICAgc2V0U2hvd0Nvc3REaWFsb2coZmFsc2UpO1xuICAgICAgICAgICAgc2V0SGF2ZVNob3duQ29zdERpYWxvZyh0cnVlKTtcbiAgICAgICAgICAgIHNhdmVHbG9iYWxDb25maWcoY3VycmVudCA9PiAoe1xuICAgICAgICAgICAgICAuLi5jdXJyZW50LFxuICAgICAgICAgICAgICBoYXNBY2tub3dsZWRnZWRDb3N0VGhyZXNob2xkOiB0cnVlXG4gICAgICAgICAgICB9KSk7XG4gICAgICAgICAgICBsb2dFdmVudCgndGVuZ3VfY29zdF90aHJlc2hvbGRfYWNrbm93bGVkZ2VkJywge30pO1xuICAgICAgICAgIH19IC8+fVxuICAgICAgICAgICAgICAgIHtmb2N1c2VkSW5wdXREaWFsb2cgPT09ICdpZGxlLXJldHVybicgJiYgaWRsZVJldHVyblBlbmRpbmcgJiYgPElkbGVSZXR1cm5EaWFsb2cgaWRsZU1pbnV0ZXM9e2lkbGVSZXR1cm5QZW5kaW5nLmlkbGVNaW51dGVzfSB0b3RhbElucHV0VG9rZW5zPXtnZXRUb3RhbElucHV0VG9rZW5zKCl9IG9uRG9uZT17YXN5bmMgYWN0aW9uID0+IHtcbiAgICAgICAgICAgIGNvbnN0IHBlbmRpbmcgPSBpZGxlUmV0dXJuUGVuZGluZztcbiAgICAgICAgICAgIHNldElkbGVSZXR1cm5QZW5kaW5nKG51bGwpO1xuICAgICAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X2lkbGVfcmV0dXJuX2FjdGlvbicsIHtcbiAgICAgICAgICAgICAgYWN0aW9uOiBhY3Rpb24gYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgaWRsZU1pbnV0ZXM6IE1hdGgucm91bmQocGVuZGluZy5pZGxlTWludXRlcyksXG4gICAgICAgICAgICAgIG1lc3NhZ2VDb3VudDogbWVzc2FnZXNSZWYuY3VycmVudC5sZW5ndGgsXG4gICAgICAgICAgICAgIHRvdGFsSW5wdXRUb2tlbnM6IGdldFRvdGFsSW5wdXRUb2tlbnMoKVxuICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICBpZiAoYWN0aW9uID09PSAnZGlzbWlzcycpIHtcbiAgICAgICAgICAgICAgc2V0SW5wdXRWYWx1ZShwZW5kaW5nLmlucHV0KTtcbiAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgaWYgKGFjdGlvbiA9PT0gJ25ldmVyJykge1xuICAgICAgICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4ge1xuICAgICAgICAgICAgICAgIGlmIChjdXJyZW50LmlkbGVSZXR1cm5EaXNtaXNzZWQpIHJldHVybiBjdXJyZW50O1xuICAgICAgICAgICAgICAgIHJldHVybiB7XG4gICAgICAgICAgICAgICAgICAuLi5jdXJyZW50LFxuICAgICAgICAgICAgICAgICAgaWRsZVJldHVybkRpc21pc3NlZDogdHJ1ZVxuICAgICAgICAgICAgICAgIH07XG4gICAgICAgICAgICAgIH0pO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgaWYgKGFjdGlvbiA9PT0gJ2NsZWFyJykge1xuICAgICAgICAgICAgICBjb25zdCB7XG4gICAgICAgICAgICAgICAgY2xlYXJDb252ZXJzYXRpb25cbiAgICAgICAgICAgICAgfSA9IGF3YWl0IGltcG9ydCgnLi4vY29tbWFuZHMvY2xlYXIvY29udmVyc2F0aW9uLmpzJyk7XG4gICAgICAgICAgICAgIGF3YWl0IGNsZWFyQ29udmVyc2F0aW9uKHtcbiAgICAgICAgICAgICAgICBzZXRNZXNzYWdlcyxcbiAgICAgICAgICAgICAgICByZWFkRmlsZVN0YXRlOiByZWFkRmlsZVN0YXRlLmN1cnJlbnQsXG4gICAgICAgICAgICAgICAgZGlzY292ZXJlZFNraWxsTmFtZXM6IGRpc2NvdmVyZWRTa2lsbE5hbWVzUmVmLmN1cnJlbnQsXG4gICAgICAgICAgICAgICAgbG9hZGVkTmVzdGVkTWVtb3J5UGF0aHM6IGxvYWRlZE5lc3RlZE1lbW9yeVBhdGhzUmVmLmN1cnJlbnQsXG4gICAgICAgICAgICAgICAgZ2V0QXBwU3RhdGU6ICgpID0+IHN0b3JlLmdldFN0YXRlKCksXG4gICAgICAgICAgICAgICAgc2V0QXBwU3RhdGUsXG4gICAgICAgICAgICAgICAgc2V0Q29udmVyc2F0aW9uSWRcbiAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICAgIGhhaWt1VGl0bGVBdHRlbXB0ZWRSZWYuY3VycmVudCA9IGZhbHNlO1xuICAgICAgICAgICAgICBzZXRIYWlrdVRpdGxlKHVuZGVmaW5lZCk7XG4gICAgICAgICAgICAgIGJhc2hUb29scy5jdXJyZW50LmNsZWFyKCk7XG4gICAgICAgICAgICAgIGJhc2hUb29sc1Byb2Nlc3NlZElkeC5jdXJyZW50ID0gMDtcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIHNraXBJZGxlQ2hlY2tSZWYuY3VycmVudCA9IHRydWU7XG4gICAgICAgICAgICB2b2lkIG9uU3VibWl0UmVmLmN1cnJlbnQocGVuZGluZy5pbnB1dCwge1xuICAgICAgICAgICAgICBzZXRDdXJzb3JPZmZzZXQ6ICgpID0+IHt9LFxuICAgICAgICAgICAgICBjbGVhckJ1ZmZlcjogKCkgPT4ge30sXG4gICAgICAgICAgICAgIHJlc2V0SGlzdG9yeTogKCkgPT4ge31cbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgIH19IC8+fVxuICAgICAgICAgICAgICAgIHtmb2N1c2VkSW5wdXREaWFsb2cgPT09ICdpZGUtb25ib2FyZGluZycgJiYgPElkZU9uYm9hcmRpbmdEaWFsb2cgb25Eb25lPXsoKSA9PiBzZXRTaG93SWRlT25ib2FyZGluZyhmYWxzZSl9IGluc3RhbGxhdGlvblN0YXR1cz17aWRlSW5zdGFsbGF0aW9uU3RhdHVzfSAvPn1cbiAgICAgICAgICAgICAgICB7Zm9jdXNlZElucHV0RGlhbG9nID09PSAnZWZmb3J0LWNhbGxvdXQnICYmIDxFZmZvcnRDYWxsb3V0IG1vZGVsPXttYWluTG9vcE1vZGVsfSBvbkRvbmU9e3NlbGVjdGlvbiA9PiB7XG4gICAgICAgICAgICBzZXRTaG93RWZmb3J0Q2FsbG91dChmYWxzZSk7XG4gICAgICAgICAgICBpZiAoc2VsZWN0aW9uICE9PSAnZGlzbWlzcycpIHtcbiAgICAgICAgICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiAoe1xuICAgICAgICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgICAgICAgZWZmb3J0VmFsdWU6IHNlbGVjdGlvblxuICAgICAgICAgICAgICB9KSk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgfX0gLz59XG4gICAgICAgICAgICAgICAge2ZvY3VzZWRJbnB1dERpYWxvZyA9PT0gJ3JlbW90ZS1jYWxsb3V0JyAmJiA8UmVtb3RlQ2FsbG91dCBvbkRvbmU9e3NlbGVjdGlvbiA9PiB7XG4gICAgICAgICAgICBzZXRBcHBTdGF0ZShwcmV2ID0+IHtcbiAgICAgICAgICAgICAgaWYgKCFwcmV2LnNob3dSZW1vdGVDYWxsb3V0KSByZXR1cm4gcHJldjtcbiAgICAgICAgICAgICAgcmV0dXJuIHtcbiAgICAgICAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgICAgICAgIHNob3dSZW1vdGVDYWxsb3V0OiBmYWxzZSxcbiAgICAgICAgICAgICAgICAuLi4oc2VsZWN0aW9uID09PSAnZW5hYmxlJyAmJiB7XG4gICAgICAgICAgICAgICAgICByZXBsQnJpZGdlRW5hYmxlZDogdHJ1ZSxcbiAgICAgICAgICAgICAgICAgIHJlcGxCcmlkZ2VFeHBsaWNpdDogdHJ1ZSxcbiAgICAgICAgICAgICAgICAgIHJlcGxCcmlkZ2VPdXRib3VuZE9ubHk6IGZhbHNlXG4gICAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgICAgfTtcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgIH19IC8+fVxuXG4gICAgICAgICAgICAgICAge2V4aXRGbG93fVxuXG4gICAgICAgICAgICAgICAge2ZvY3VzZWRJbnB1dERpYWxvZyA9PT0gJ3BsdWdpbi1oaW50JyAmJiBoaW50UmVjb21tZW5kYXRpb24gJiYgPFBsdWdpbkhpbnRNZW51IHBsdWdpbk5hbWU9e2hpbnRSZWNvbW1lbmRhdGlvbi5wbHVnaW5OYW1lfSBwbHVnaW5EZXNjcmlwdGlvbj17aGludFJlY29tbWVuZGF0aW9uLnBsdWdpbkRlc2NyaXB0aW9ufSBtYXJrZXRwbGFjZU5hbWU9e2hpbnRSZWNvbW1lbmRhdGlvbi5tYXJrZXRwbGFjZU5hbWV9IHNvdXJjZUNvbW1hbmQ9e2hpbnRSZWNvbW1lbmRhdGlvbi5zb3VyY2VDb21tYW5kfSBvblJlc3BvbnNlPXtoYW5kbGVIaW50UmVzcG9uc2V9IC8+fVxuXG4gICAgICAgICAgICAgICAge2ZvY3VzZWRJbnB1dERpYWxvZyA9PT0gJ2xzcC1yZWNvbW1lbmRhdGlvbicgJiYgbHNwUmVjb21tZW5kYXRpb24gJiYgPExzcFJlY29tbWVuZGF0aW9uTWVudSBwbHVnaW5OYW1lPXtsc3BSZWNvbW1lbmRhdGlvbi5wbHVnaW5OYW1lfSBwbHVnaW5EZXNjcmlwdGlvbj17bHNwUmVjb21tZW5kYXRpb24ucGx1Z2luRGVzY3JpcHRpb259IGZpbGVFeHRlbnNpb249e2xzcFJlY29tbWVuZGF0aW9uLmZpbGVFeHRlbnNpb259IG9uUmVzcG9uc2U9e2hhbmRsZUxzcFJlc3BvbnNlfSAvPn1cblxuICAgICAgICAgICAgICAgIHtmb2N1c2VkSW5wdXREaWFsb2cgPT09ICdkZXNrdG9wLXVwc2VsbCcgJiYgPERlc2t0b3BVcHNlbGxTdGFydHVwIG9uRG9uZT17KCkgPT4gc2V0U2hvd0Rlc2t0b3BVcHNlbGxTdGFydHVwKGZhbHNlKX0gLz59XG5cbiAgICAgICAgICAgICAgICB7ZmVhdHVyZSgnVUxUUkFQTEFOJykgPyBmb2N1c2VkSW5wdXREaWFsb2cgPT09ICd1bHRyYXBsYW4tY2hvaWNlJyAmJiB1bHRyYXBsYW5QZW5kaW5nQ2hvaWNlICYmIDxVbHRyYXBsYW5DaG9pY2VEaWFsb2cgcGxhbj17dWx0cmFwbGFuUGVuZGluZ0Nob2ljZS5wbGFufSBzZXNzaW9uSWQ9e3VsdHJhcGxhblBlbmRpbmdDaG9pY2Uuc2Vzc2lvbklkfSB0YXNrSWQ9e3VsdHJhcGxhblBlbmRpbmdDaG9pY2UudGFza0lkfSBzZXRNZXNzYWdlcz17c2V0TWVzc2FnZXN9IHJlYWRGaWxlU3RhdGU9e3JlYWRGaWxlU3RhdGUuY3VycmVudH0gZ2V0QXBwU3RhdGU9eygpID0+IHN0b3JlLmdldFN0YXRlKCl9IHNldENvbnZlcnNhdGlvbklkPXtzZXRDb252ZXJzYXRpb25JZH0gLz4gOiBudWxsfVxuXG4gICAgICAgICAgICAgICAge2ZlYXR1cmUoJ1VMVFJBUExBTicpID8gZm9jdXNlZElucHV0RGlhbG9nID09PSAndWx0cmFwbGFuLWxhdW5jaCcgJiYgdWx0cmFwbGFuTGF1bmNoUGVuZGluZyAmJiA8VWx0cmFwbGFuTGF1bmNoRGlhbG9nIG9uQ2hvaWNlPXsoY2hvaWNlLCBvcHRzKSA9PiB7XG4gICAgICAgICAgICBjb25zdCBibHVyYiA9IHVsdHJhcGxhbkxhdW5jaFBlbmRpbmcuYmx1cmI7XG4gICAgICAgICAgICBzZXRBcHBTdGF0ZShwcmV2ID0+IHByZXYudWx0cmFwbGFuTGF1bmNoUGVuZGluZyA/IHtcbiAgICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgICAgdWx0cmFwbGFuTGF1bmNoUGVuZGluZzogdW5kZWZpbmVkXG4gICAgICAgICAgICB9IDogcHJldik7XG4gICAgICAgICAgICBpZiAoY2hvaWNlID09PSAnY2FuY2VsJykgcmV0dXJuO1xuICAgICAgICAgICAgLy8gQ29tbWFuZCdzIG9uRG9uZSB1c2VkIGRpc3BsYXk6J3NraXAnLCBzbyBhZGQgdGhlXG4gICAgICAgICAgICAvLyBlY2hvIGhlcmUg4oCUIGdpdmVzIGltbWVkaWF0ZSBmZWVkYmFjayBiZWZvcmUgdGhlXG4gICAgICAgICAgICAvLyB+NXMgdGVsZXBvcnRUb1JlbW90ZSByZXNvbHZlcy5cbiAgICAgICAgICAgIHNldE1lc3NhZ2VzKHByZXYgPT4gWy4uLnByZXYsIGNyZWF0ZUNvbW1hbmRJbnB1dE1lc3NhZ2UoZm9ybWF0Q29tbWFuZElucHV0VGFncygndWx0cmFwbGFuJywgYmx1cmIpKV0pO1xuICAgICAgICAgICAgY29uc3QgYXBwZW5kU3Rkb3V0ID0gKG1zZzogc3RyaW5nKSA9PiBzZXRNZXNzYWdlcyhwcmV2ID0+IFsuLi5wcmV2LCBjcmVhdGVDb21tYW5kSW5wdXRNZXNzYWdlKGA8JHtMT0NBTF9DT01NQU5EX1NURE9VVF9UQUd9PiR7ZXNjYXBlWG1sKG1zZyl9PC8ke0xPQ0FMX0NPTU1BTkRfU1RET1VUX1RBR30+YCldKTtcbiAgICAgICAgICAgIC8vIERlZmVyIHRoZSBzZWNvbmQgbWVzc2FnZSBpZiBhIHF1ZXJ5IGlzIG1pZC10dXJuXG4gICAgICAgICAgICAvLyBzbyBpdCBsYW5kcyBhZnRlciB0aGUgYXNzaXN0YW50IHJlcGx5LCBub3RcbiAgICAgICAgICAgIC8vIGJldHdlZW4gdGhlIHVzZXIncyBwcm9tcHQgYW5kIHRoZSByZXBseS5cbiAgICAgICAgICAgIGNvbnN0IGFwcGVuZFdoZW5JZGxlID0gKG1zZzogc3RyaW5nKSA9PiB7XG4gICAgICAgICAgICAgIGlmICghcXVlcnlHdWFyZC5pc0FjdGl2ZSkge1xuICAgICAgICAgICAgICAgIGFwcGVuZFN0ZG91dChtc2cpO1xuICAgICAgICAgICAgICAgIHJldHVybjtcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICBjb25zdCB1bnN1YiA9IHF1ZXJ5R3VhcmQuc3Vic2NyaWJlKCgpID0+IHtcbiAgICAgICAgICAgICAgICBpZiAocXVlcnlHdWFyZC5pc0FjdGl2ZSkgcmV0dXJuO1xuICAgICAgICAgICAgICAgIHVuc3ViKCk7XG4gICAgICAgICAgICAgICAgLy8gU2tpcCBpZiB0aGUgdXNlciBzdG9wcGVkIHVsdHJhcGxhbiB3aGlsZSB3ZVxuICAgICAgICAgICAgICAgIC8vIHdlcmUgd2FpdGluZyDigJQgYXZvaWRzIGEgc3RhbGUgXCJNb25pdG9yaW5nXG4gICAgICAgICAgICAgICAgLy8gPHVybD5cIiBtZXNzYWdlIGZvciBhIHNlc3Npb24gdGhhdCdzIGdvbmUuXG4gICAgICAgICAgICAgICAgaWYgKCFzdG9yZS5nZXRTdGF0ZSgpLnVsdHJhcGxhblNlc3Npb25VcmwpIHJldHVybjtcbiAgICAgICAgICAgICAgICBhcHBlbmRTdGRvdXQobXNnKTtcbiAgICAgICAgICAgICAgfSk7XG4gICAgICAgICAgICB9O1xuICAgICAgICAgICAgdm9pZCBsYXVuY2hVbHRyYXBsYW4oe1xuICAgICAgICAgICAgICBibHVyYixcbiAgICAgICAgICAgICAgZ2V0QXBwU3RhdGU6ICgpID0+IHN0b3JlLmdldFN0YXRlKCksXG4gICAgICAgICAgICAgIHNldEFwcFN0YXRlLFxuICAgICAgICAgICAgICBzaWduYWw6IGNyZWF0ZUFib3J0Q29udHJvbGxlcigpLnNpZ25hbCxcbiAgICAgICAgICAgICAgZGlzY29ubmVjdGVkQnJpZGdlOiBvcHRzPy5kaXNjb25uZWN0ZWRCcmlkZ2UsXG4gICAgICAgICAgICAgIG9uU2Vzc2lvblJlYWR5OiBhcHBlbmRXaGVuSWRsZVxuICAgICAgICAgICAgfSkudGhlbihhcHBlbmRTdGRvdXQpLmNhdGNoKGxvZ0Vycm9yKTtcbiAgICAgICAgICB9fSAvPiA6IG51bGx9XG5cbiAgICAgICAgICAgICAgICB7bXJSZW5kZXIoKX1cblxuICAgICAgICAgICAgICAgIHshdG9vbEpTWD8uc2hvdWxkSGlkZVByb21wdElucHV0ICYmICFmb2N1c2VkSW5wdXREaWFsb2cgJiYgIWlzRXhpdGluZyAmJiAhZGlzYWJsZWQgJiYgIWN1cnNvciAmJiA8PlxuICAgICAgICAgICAgICAgICAgICAgIHthdXRvUnVuSXNzdWVSZWFzb24gJiYgPEF1dG9SdW5Jc3N1ZU5vdGlmaWNhdGlvbiBvblJ1bj17aGFuZGxlQXV0b1J1bklzc3VlfSBvbkNhbmNlbD17aGFuZGxlQ2FuY2VsQXV0b1J1bklzc3VlfSByZWFzb249e2dldEF1dG9SdW5Jc3N1ZVJlYXNvblRleHQoYXV0b1J1bklzc3VlUmVhc29uKX0gLz59XG4gICAgICAgICAgICAgICAgICAgICAge3Bvc3RDb21wYWN0U3VydmV5LnN0YXRlICE9PSAnY2xvc2VkJyA/IDxGZWVkYmFja1N1cnZleSBzdGF0ZT17cG9zdENvbXBhY3RTdXJ2ZXkuc3RhdGV9IGxhc3RSZXNwb25zZT17cG9zdENvbXBhY3RTdXJ2ZXkubGFzdFJlc3BvbnNlfSBoYW5kbGVTZWxlY3Q9e3Bvc3RDb21wYWN0U3VydmV5LmhhbmRsZVNlbGVjdH0gaW5wdXRWYWx1ZT17aW5wdXRWYWx1ZX0gc2V0SW5wdXRWYWx1ZT17c2V0SW5wdXRWYWx1ZX0gLz4gOiBtZW1vcnlTdXJ2ZXkuc3RhdGUgIT09ICdjbG9zZWQnID8gPEZlZWRiYWNrU3VydmV5IHN0YXRlPXttZW1vcnlTdXJ2ZXkuc3RhdGV9IGxhc3RSZXNwb25zZT17bWVtb3J5U3VydmV5Lmxhc3RSZXNwb25zZX0gaGFuZGxlU2VsZWN0PXttZW1vcnlTdXJ2ZXkuaGFuZGxlU2VsZWN0fSBoYW5kbGVUcmFuc2NyaXB0U2VsZWN0PXttZW1vcnlTdXJ2ZXkuaGFuZGxlVHJhbnNjcmlwdFNlbGVjdH0gaW5wdXRWYWx1ZT17aW5wdXRWYWx1ZX0gc2V0SW5wdXRWYWx1ZT17c2V0SW5wdXRWYWx1ZX0gbWVzc2FnZT17YEhvdyB3ZWxsIGRpZCAke0xPT01fUFJPRFVDVF9OQU1FfSB1c2UgaXRzIG1lbW9yeT8gKG9wdGlvbmFsKWB9IC8+IDogPEZlZWRiYWNrU3VydmV5IHN0YXRlPXtmZWVkYmFja1N1cnZleS5zdGF0ZX0gbGFzdFJlc3BvbnNlPXtmZWVkYmFja1N1cnZleS5sYXN0UmVzcG9uc2V9IGhhbmRsZVNlbGVjdD17ZmVlZGJhY2tTdXJ2ZXkuaGFuZGxlU2VsZWN0fSBoYW5kbGVUcmFuc2NyaXB0U2VsZWN0PXtmZWVkYmFja1N1cnZleS5oYW5kbGVUcmFuc2NyaXB0U2VsZWN0fSBpbnB1dFZhbHVlPXtpbnB1dFZhbHVlfSBzZXRJbnB1dFZhbHVlPXtzZXRJbnB1dFZhbHVlfSAvPn1cbiAgICAgICAgICAgICAgICAgICAgICB7LyogRnJ1c3RyYXRpb24tdHJpZ2dlcmVkIHRyYW5zY3JpcHQgc2hhcmluZyBwcm9tcHQgKi99XG4gICAgICAgICAgICAgICAgICAgICAge2ZydXN0cmF0aW9uRGV0ZWN0aW9uLnN0YXRlICE9PSAnY2xvc2VkJyAmJiA8RmVlZGJhY2tTdXJ2ZXkgc3RhdGU9e2ZydXN0cmF0aW9uRGV0ZWN0aW9uLnN0YXRlfSBsYXN0UmVzcG9uc2U9e251bGx9IGhhbmRsZVNlbGVjdD17KCkgPT4ge319IGhhbmRsZVRyYW5zY3JpcHRTZWxlY3Q9e2ZydXN0cmF0aW9uRGV0ZWN0aW9uLmhhbmRsZVRyYW5zY3JpcHRTZWxlY3R9IGlucHV0VmFsdWU9e2lucHV0VmFsdWV9IHNldElucHV0VmFsdWU9e3NldElucHV0VmFsdWV9IC8+fVxuICAgICAgICAgICAgICAgICAgICAgIHsvKiBTa2lsbCBpbXByb3ZlbWVudCBzdXJ2ZXkgLSBhcHBlYXJzIHdoZW4gaW1wcm92ZW1lbnRzIGRldGVjdGVkIChhbnQtb25seSkgKi99XG4gICAgICAgICAgICAgICAgICAgICAge3Nob3dJc3N1ZUZsYWdCYW5uZXIgJiYgPElzc3VlRmxhZ0Jhbm5lciAvPn1cbiAgICAgICAgICAgICAgICAgICAgICB7fVxuICAgICAgICAgICAgICAgICAgICAgIDxQcm9tcHRJbnB1dCBkZWJ1Zz17ZGVidWd9IGlkZVNlbGVjdGlvbj17aWRlU2VsZWN0aW9ufSBoYXNTdXBwcmVzc2VkRGlhbG9ncz17ISFoYXNTdXBwcmVzc2VkRGlhbG9nc30gaXNMb2NhbEpTWENvbW1hbmRBY3RpdmU9e2lzU2hvd2luZ0xvY2FsSlNYQ29tbWFuZH0gZ2V0VG9vbFVzZUNvbnRleHQ9e2dldFRvb2xVc2VDb250ZXh0fSB0b29sUGVybWlzc2lvbkNvbnRleHQ9e3Rvb2xQZXJtaXNzaW9uQ29udGV4dH0gc2V0VG9vbFBlcm1pc3Npb25Db250ZXh0PXtzZXRUb29sUGVybWlzc2lvbkNvbnRleHR9IGFwaUtleVN0YXR1cz17YXBpS2V5U3RhdHVzfSBjb21tYW5kcz17Y29tbWFuZHN9IGFnZW50cz17YWdlbnREZWZpbml0aW9ucy5hY3RpdmVBZ2VudHN9IGlzTG9hZGluZz17aXNMb2FkaW5nfSBvbkV4aXQ9e2hhbmRsZUV4aXR9IHZlcmJvc2U9e3ZlcmJvc2V9IG1lc3NhZ2VzPXttZXNzYWdlc30gb25BdXRvVXBkYXRlclJlc3VsdD17c2V0QXV0b1VwZGF0ZXJSZXN1bHR9IGF1dG9VcGRhdGVyUmVzdWx0PXthdXRvVXBkYXRlclJlc3VsdH0gaW5wdXQ9e2lucHV0VmFsdWV9IG9uSW5wdXRDaGFuZ2U9e3NldElucHV0VmFsdWV9IG1vZGU9e2lucHV0TW9kZX0gb25Nb2RlQ2hhbmdlPXtzZXRJbnB1dE1vZGV9IHN0YXNoZWRQcm9tcHQ9e3N0YXNoZWRQcm9tcHR9IHNldFN0YXNoZWRQcm9tcHQ9e3NldFN0YXNoZWRQcm9tcHR9IHN1Ym1pdENvdW50PXtzdWJtaXRDb3VudH0gb25TaG93TWVzc2FnZVNlbGVjdG9yPXtoYW5kbGVTaG93TWVzc2FnZVNlbGVjdG9yfSBvbk1lc3NhZ2VBY3Rpb25zRW50ZXI9e1xuICAgICAgICAgICAgLy8gV29ya3MgZHVyaW5nIGlzTG9hZGluZyDigJQgZWRpdCBjYW5jZWxzIGZpcnN0OyB1dWlkIHNlbGVjdGlvbiBzdXJ2aXZlcyBhcHBlbmRzLlxuICAgICAgICAgICAgZmVhdHVyZSgnTUVTU0FHRV9BQ1RJT05TJykgJiYgaXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpICYmICFkaXNhYmxlTWVzc2FnZUFjdGlvbnMgPyBlbnRlck1lc3NhZ2VBY3Rpb25zIDogdW5kZWZpbmVkfSBtY3BDbGllbnRzPXttY3BDbGllbnRzfSBwYXN0ZWRDb250ZW50cz17cGFzdGVkQ29udGVudHN9IHNldFBhc3RlZENvbnRlbnRzPXtzZXRQYXN0ZWRDb250ZW50c30gdmltTW9kZT17dmltTW9kZX0gc2V0VmltTW9kZT17c2V0VmltTW9kZX0gc2hvd0Jhc2hlc0RpYWxvZz17c2hvd0Jhc2hlc0RpYWxvZ30gc2V0U2hvd0Jhc2hlc0RpYWxvZz17c2V0U2hvd0Jhc2hlc0RpYWxvZ30gb25TdWJtaXQ9e29uU3VibWl0fSBvbkFnZW50U3VibWl0PXtvbkFnZW50U3VibWl0fSBpc1NlYXJjaGluZ0hpc3Rvcnk9e2lzU2VhcmNoaW5nSGlzdG9yeX0gc2V0SXNTZWFyY2hpbmdIaXN0b3J5PXtzZXRJc1NlYXJjaGluZ0hpc3Rvcnl9IGhlbHBPcGVuPXtpc0hlbHBPcGVufSBzZXRIZWxwT3Blbj17c2V0SXNIZWxwT3Blbn0gaW5zZXJ0VGV4dFJlZj17ZmVhdHVyZSgnVk9JQ0VfTU9ERScpID8gaW5zZXJ0VGV4dFJlZiA6IHVuZGVmaW5lZH0gdm9pY2VJbnRlcmltUmFuZ2U9e3ZvaWNlLmludGVyaW1SYW5nZX0gLz5cbiAgICAgICAgICAgICAgICAgICAgICA8U2Vzc2lvbkJhY2tncm91bmRIaW50IG9uQmFja2dyb3VuZFNlc3Npb249e2hhbmRsZUJhY2tncm91bmRTZXNzaW9ufSBpc0xvYWRpbmc9e2lzTG9hZGluZ30gLz5cbiAgICAgICAgICAgICAgICAgICAgPC8+fVxuICAgICAgICAgICAgICAgIHtjdXJzb3IgJiZcbiAgICAgICAgICAvLyBpbnB1dFZhbHVlIGlzIFJFUEwgc3RhdGU7IHR5cGVkIHRleHQgc3Vydml2ZXMgdGhlIHJvdW5kLXRyaXAuXG4gICAgICAgICAgPE1lc3NhZ2VBY3Rpb25zQmFyIGN1cnNvcj17Y3Vyc29yfSAvPn1cbiAgICAgICAgICAgICAgICB7Zm9jdXNlZElucHV0RGlhbG9nID09PSAnbWVzc2FnZS1zZWxlY3RvcicgJiYgPE1lc3NhZ2VTZWxlY3RvciBtZXNzYWdlcz17bWVzc2FnZXN9IHByZXNlbGVjdGVkTWVzc2FnZT17bWVzc2FnZVNlbGVjdG9yUHJlc2VsZWN0fSBvblByZVJlc3RvcmU9e29uQ2FuY2VsfSBvblJlc3RvcmVDb2RlPXthc3luYyAobWVzc2FnZTogVXNlck1lc3NhZ2UpID0+IHtcbiAgICAgICAgICAgIGF3YWl0IGZpbGVIaXN0b3J5UmV3aW5kKCh1cGRhdGVyOiAocHJldjogRmlsZUhpc3RvcnlTdGF0ZSkgPT4gRmlsZUhpc3RvcnlTdGF0ZSkgPT4ge1xuICAgICAgICAgICAgICBzZXRBcHBTdGF0ZShwcmV2ID0+ICh7XG4gICAgICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgICAgICBmaWxlSGlzdG9yeTogdXBkYXRlcihwcmV2LmZpbGVIaXN0b3J5KVxuICAgICAgICAgICAgICB9KSk7XG4gICAgICAgICAgICB9LCBtZXNzYWdlLnV1aWQpO1xuICAgICAgICAgIH19IG9uU3VtbWFyaXplPXthc3luYyAobWVzc2FnZTogVXNlck1lc3NhZ2UsIGZlZWRiYWNrPzogc3RyaW5nLCBkaXJlY3Rpb246IFBhcnRpYWxDb21wYWN0RGlyZWN0aW9uID0gJ2Zyb20nKSA9PiB7XG4gICAgICAgICAgICAvLyBQcm9qZWN0IHNuaXBwZWQgbWVzc2FnZXMgc28gdGhlIGNvbXBhY3QgbW9kZWxcbiAgICAgICAgICAgIC8vIGRvZXNuJ3Qgc3VtbWFyaXplIGNvbnRlbnQgdGhhdCB3YXMgaW50ZW50aW9uYWxseSByZW1vdmVkLlxuICAgICAgICAgICAgY29uc3QgY29tcGFjdE1lc3NhZ2VzID0gZ2V0TWVzc2FnZXNBZnRlckNvbXBhY3RCb3VuZGFyeShtZXNzYWdlcyk7XG4gICAgICAgICAgICBjb25zdCBtZXNzYWdlSW5kZXggPSBjb21wYWN0TWVzc2FnZXMuaW5kZXhPZihtZXNzYWdlKTtcbiAgICAgICAgICAgIGlmIChtZXNzYWdlSW5kZXggPT09IC0xKSB7XG4gICAgICAgICAgICAgIC8vIFNlbGVjdGVkIGEgc25pcHBlZCBvciBwcmUtY29tcGFjdCBtZXNzYWdlIHRoYXQgdGhlXG4gICAgICAgICAgICAgIC8vIHNlbGVjdG9yIHN0aWxsIHNob3dzIChSRVBMIGtlZXBzIGZ1bGwgaGlzdG9yeSBmb3JcbiAgICAgICAgICAgICAgLy8gc2Nyb2xsYmFjaykuIFN1cmZhY2Ugd2h5IG5vdGhpbmcgaGFwcGVuZWQgaW5zdGVhZFxuICAgICAgICAgICAgICAvLyBvZiBzaWxlbnRseSBuby1vcGluZy5cbiAgICAgICAgICAgICAgc2V0TWVzc2FnZXMocHJldiA9PiBbLi4ucHJldiwgY3JlYXRlU3lzdGVtTWVzc2FnZSgnVGhhdCBtZXNzYWdlIGlzIG5vIGxvbmdlciBpbiB0aGUgYWN0aXZlIGNvbnRleHQgKHNuaXBwZWQgb3IgcHJlLWNvbXBhY3QpLiBDaG9vc2UgYSBtb3JlIHJlY2VudCBtZXNzYWdlLicsICd3YXJuaW5nJyldKTtcbiAgICAgICAgICAgICAgcmV0dXJuO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgY29uc3QgbmV3QWJvcnRDb250cm9sbGVyID0gY3JlYXRlQWJvcnRDb250cm9sbGVyKCk7XG4gICAgICAgICAgICBjb25zdCBjb250ZXh0ID0gZ2V0VG9vbFVzZUNvbnRleHQoY29tcGFjdE1lc3NhZ2VzLCBbXSwgbmV3QWJvcnRDb250cm9sbGVyLCBtYWluTG9vcE1vZGVsKTtcbiAgICAgICAgICAgIGNvbnN0IGFwcFN0YXRlID0gY29udGV4dC5nZXRBcHBTdGF0ZSgpO1xuICAgICAgICAgICAgY29uc3QgZGVmYXVsdFN5c1Byb21wdCA9IGF3YWl0IGdldFN5c3RlbVByb21wdChjb250ZXh0Lm9wdGlvbnMudG9vbHMsIGNvbnRleHQub3B0aW9ucy5tYWluTG9vcE1vZGVsLCBBcnJheS5mcm9tKGFwcFN0YXRlLnRvb2xQZXJtaXNzaW9uQ29udGV4dC5hZGRpdGlvbmFsV29ya2luZ0RpcmVjdG9yaWVzLmtleXMoKSksIGNvbnRleHQub3B0aW9ucy5tY3BDbGllbnRzKTtcbiAgICAgICAgICAgIGNvbnN0IHN5c3RlbVByb21wdCA9IGJ1aWxkRWZmZWN0aXZlU3lzdGVtUHJvbXB0KHtcbiAgICAgICAgICAgICAgbWFpblRocmVhZEFnZW50RGVmaW5pdGlvbjogdW5kZWZpbmVkLFxuICAgICAgICAgICAgICB0b29sVXNlQ29udGV4dDogY29udGV4dCxcbiAgICAgICAgICAgICAgY3VzdG9tU3lzdGVtUHJvbXB0OiBjb250ZXh0Lm9wdGlvbnMuY3VzdG9tU3lzdGVtUHJvbXB0LFxuICAgICAgICAgICAgICBkZWZhdWx0U3lzdGVtUHJvbXB0OiBkZWZhdWx0U3lzUHJvbXB0LFxuICAgICAgICAgICAgICBhcHBlbmRTeXN0ZW1Qcm9tcHQ6IGNvbnRleHQub3B0aW9ucy5hcHBlbmRTeXN0ZW1Qcm9tcHRcbiAgICAgICAgICAgIH0pO1xuICAgICAgICAgICAgY29uc3QgW3VzZXJDb250ZXh0LCBzeXN0ZW1Db250ZXh0XSA9IGF3YWl0IFByb21pc2UuYWxsKFtnZXRVc2VyQ29udGV4dCgpLCBnZXRTeXN0ZW1Db250ZXh0KCldKTtcbiAgICAgICAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IHBhcnRpYWxDb21wYWN0Q29udmVyc2F0aW9uKGNvbXBhY3RNZXNzYWdlcywgbWVzc2FnZUluZGV4LCBjb250ZXh0LCB7XG4gICAgICAgICAgICAgIHN5c3RlbVByb21wdCxcbiAgICAgICAgICAgICAgdXNlckNvbnRleHQsXG4gICAgICAgICAgICAgIHN5c3RlbUNvbnRleHQsXG4gICAgICAgICAgICAgIHRvb2xVc2VDb250ZXh0OiBjb250ZXh0LFxuICAgICAgICAgICAgICBmb3JrQ29udGV4dE1lc3NhZ2VzOiBjb21wYWN0TWVzc2FnZXNcbiAgICAgICAgICAgIH0sIGZlZWRiYWNrLCBkaXJlY3Rpb24pO1xuICAgICAgICAgICAgY29uc3Qga2VwdCA9IHJlc3VsdC5tZXNzYWdlc1RvS2VlcCA/PyBbXTtcbiAgICAgICAgICAgIGNvbnN0IG9yZGVyZWQgPSBkaXJlY3Rpb24gPT09ICd1cF90bycgPyBbLi4ucmVzdWx0LnN1bW1hcnlNZXNzYWdlcywgLi4ua2VwdF0gOiBbLi4ua2VwdCwgLi4ucmVzdWx0LnN1bW1hcnlNZXNzYWdlc107XG4gICAgICAgICAgICBjb25zdCBwb3N0Q29tcGFjdCA9IFtyZXN1bHQuYm91bmRhcnlNYXJrZXIsIC4uLm9yZGVyZWQsIC4uLnJlc3VsdC5hdHRhY2htZW50cywgLi4ucmVzdWx0Lmhvb2tSZXN1bHRzXTtcbiAgICAgICAgICAgIC8vIEZ1bGxzY3JlZW4gJ2Zyb20nIGtlZXBzIHNjcm9sbGJhY2s7ICd1cF90bycgbXVzdCBub3RcbiAgICAgICAgICAgIC8vIChvbGRbMF0gdW5jaGFuZ2VkICsgZ3Jvd24gYXJyYXkgbWVhbnMgaW5jcmVtZW50YWxcbiAgICAgICAgICAgIC8vIHVzZUxvZ01lc3NhZ2VzIHBhdGgsIHNvIGJvdW5kYXJ5IG5ldmVyIHBlcnNpc3RlZCkuXG4gICAgICAgICAgICAvLyBGaW5kIGJ5IHV1aWQgc2luY2Ugb2xkIGlzIHJhdyBSRVBMIGhpc3RvcnkgYW5kIHNuaXBwZWRcbiAgICAgICAgICAgIC8vIGVudHJpZXMgY2FuIHNoaWZ0IHRoZSBwcm9qZWN0ZWQgbWVzc2FnZUluZGV4LlxuICAgICAgICAgICAgaWYgKGlzRnVsbHNjcmVlbkVudkVuYWJsZWQoKSAmJiBkaXJlY3Rpb24gPT09ICdmcm9tJykge1xuICAgICAgICAgICAgICBzZXRNZXNzYWdlcyhvbGQgPT4ge1xuICAgICAgICAgICAgICAgIGNvbnN0IHJhd0lkeCA9IG9sZC5maW5kSW5kZXgobSA9PiBtLnV1aWQgPT09IG1lc3NhZ2UudXVpZCk7XG4gICAgICAgICAgICAgICAgcmV0dXJuIFsuLi5vbGQuc2xpY2UoMCwgcmF3SWR4ID09PSAtMSA/IDAgOiByYXdJZHgpLCAuLi5wb3N0Q29tcGFjdF07XG4gICAgICAgICAgICAgIH0pO1xuICAgICAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICAgICAgc2V0TWVzc2FnZXMocG9zdENvbXBhY3QpO1xuICAgICAgICAgICAgfVxuICAgICAgICAgICAgLy8gUGFydGlhbCBjb21wYWN0IGJ5cGFzc2VzIGhhbmRsZU1lc3NhZ2VGcm9tU3RyZWFtIOKAlCBjbGVhclxuICAgICAgICAgICAgLy8gdGhlIGNvbnRleHQtYmxvY2tlZCBmbGFnIHNvIHByb2FjdGl2ZSB0aWNrcyByZXN1bWUuXG4gICAgICAgICAgICBpZiAoZmVhdHVyZSgnUFJPQUNUSVZFJykgfHwgZmVhdHVyZSgnS0FJUk9TJykpIHtcbiAgICAgICAgICAgICAgcHJvYWN0aXZlTW9kdWxlPy5zZXRDb250ZXh0QmxvY2tlZChmYWxzZSk7XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBzZXRDb252ZXJzYXRpb25JZChyYW5kb21VVUlEKCkpO1xuICAgICAgICAgICAgcnVuUG9zdENvbXBhY3RDbGVhbnVwKGNvbnRleHQub3B0aW9ucy5xdWVyeVNvdXJjZSk7XG4gICAgICAgICAgICBpZiAoZGlyZWN0aW9uID09PSAnZnJvbScpIHtcbiAgICAgICAgICAgICAgY29uc3QgciA9IHRleHRGb3JSZXN1Ym1pdChtZXNzYWdlKTtcbiAgICAgICAgICAgICAgaWYgKHIpIHtcbiAgICAgICAgICAgICAgICBzZXRJbnB1dFZhbHVlKHIudGV4dCk7XG4gICAgICAgICAgICAgICAgc2V0SW5wdXRNb2RlKHIubW9kZSk7XG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH1cblxuICAgICAgICAgICAgLy8gU2hvdyBub3RpZmljYXRpb24gd2l0aCBjdHJsK28gaGludFxuICAgICAgICAgICAgY29uc3QgaGlzdG9yeVNob3J0Y3V0ID0gZ2V0U2hvcnRjdXREaXNwbGF5KCdhcHA6dG9nZ2xlVHJhbnNjcmlwdCcsICdHbG9iYWwnLCAnY3RybCtvJyk7XG4gICAgICAgICAgICBhZGROb3RpZmljYXRpb24oe1xuICAgICAgICAgICAgICBrZXk6ICdzdW1tYXJpemUtY3RybC1vLWhpbnQnLFxuICAgICAgICAgICAgICB0ZXh0OiBgQ29udmVyc2F0aW9uIHN1bW1hcml6ZWQgKCR7aGlzdG9yeVNob3J0Y3V0fSBmb3IgaGlzdG9yeSlgLFxuICAgICAgICAgICAgICBwcmlvcml0eTogJ21lZGl1bScsXG4gICAgICAgICAgICAgIHRpbWVvdXRNczogODAwMFxuICAgICAgICAgICAgfSk7XG4gICAgICAgICAgfX0gb25SZXN0b3JlTWVzc2FnZT17aGFuZGxlUmVzdG9yZU1lc3NhZ2V9IG9uQ2xvc2U9eygpID0+IHtcbiAgICAgICAgICAgIHNldElzTWVzc2FnZVNlbGVjdG9yVmlzaWJsZShmYWxzZSk7XG4gICAgICAgICAgICBzZXRNZXNzYWdlU2VsZWN0b3JQcmVzZWxlY3QodW5kZWZpbmVkKTtcbiAgICAgICAgICB9fSAvPn1cbiAgICAgICAgICAgICAgPC9Cb3g+XG4gICAgICAgICAgICAgIHtmZWF0dXJlKCdCVUREWScpICYmICEoY29tcGFuaW9uTmFycm93ICYmIGlzRnVsbHNjcmVlbkVudkVuYWJsZWQoKSkgJiYgY29tcGFuaW9uVmlzaWJsZSA/IDxDb21wYW5pb25TcHJpdGUgLz4gOiBudWxsfVxuICAgICAgICAgICAgPC9Cb3g+fSAvPlxuICAgICAgPC9NQ1BDb25uZWN0aW9uTWFuYWdlcj5cbiAgICA8L0tleWJpbmRpbmdTZXR1cD47XG4gIGNvbnN0IHN0YWJpbGl6ZWRSZXR1cm4gPSA8UmVwbFJ1bnRpbWVCb3VuZGFyeT57bWFpblJldHVybn08L1JlcGxSdW50aW1lQm91bmRhcnk+O1xuICBpZiAoaXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpKSB7XG4gICAgcmV0dXJuIDxBbHRlcm5hdGVTY3JlZW4gbW91c2VUcmFja2luZz17aXNNb3VzZVRyYWNraW5nRW5hYmxlZCgpfT5cbiAgICAgICAge3N0YWJpbGl6ZWRSZXR1cm59XG4gICAgICA8L0FsdGVybmF0ZVNjcmVlbj47XG4gIH1cbiAgcmV0dXJuIHN0YWJpbGl6ZWRSZXR1cm47XG59Il0sIm1hcHBpbmdzIjoiIiwiaWdub3JlTGlzdCI6W119
