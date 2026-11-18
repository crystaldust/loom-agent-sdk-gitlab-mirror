import { feature } from 'bun:bundle';
import chalk from 'chalk';
import * as path from 'path';
import { LOOM_PRODUCT_NAME } from '../../constants/product.js';
import * as React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNotifications } from 'src/context/notifications.js';
import { useCommandQueue } from 'src/hooks/useCommandQueue.js';
import { type IDEAtMentioned, useIdeAtMentioned } from 'src/hooks/useIdeAtMentioned.js';
import { type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS, logEvent } from 'src/services/analytics/index.js';
import { type AppState, useAppState, useAppStateStore, useSetAppState } from 'src/state/AppState.js';
import type { FooterItem } from 'src/state/AppStateStore.js';
import { getCwd } from 'src/utils/cwd.js';
import { isQueuedCommandEditable, popAllEditable } from 'src/utils/messageQueueManager.js';
import stripAnsi from 'strip-ansi';
// M1.4 stub: 原 buddy/*.js，src/buddy/ 已删（feature('BUDDY') 在 Loom=false）
const companionReservedColumns = (_columns: number, _speaking: boolean): number => 0;
const findBuddyTriggerPositions = (_text: string): Array<{ index: number; length: number }> => [];
const useBuddyNotification = (): void => {};
import { FastModePicker } from '../../commands/fast/fast.js';
import modelCommand from '../../commands/model/index.js';
import { isUltrareviewEnabled } from '../../commands/review/ultrareviewEnabled.js';
import { getNativeCSIuTerminalDisplayName } from '../../commands/terminalSetup/terminalSetup.js';
import { type Command, hasCommand } from '../../commands.js';
import { useIsModalOverlayActive } from '../../context/overlayContext.js';
import { useSetPromptOverlayDialog } from '../../context/promptOverlayContext.js';
import { formatImageRef, formatPastedTextRef, getPastedTextRefNumLines, parseReferences } from '../../history.js';
import type { VerificationStatus } from '../../hooks/useApiKeyVerification.js';
import { type HistoryMode, useArrowKeyHistory } from '../../hooks/useArrowKeyHistory.js';
import { useDoublePress } from '../../hooks/useDoublePress.js';
import { useHistorySearch } from '../../hooks/useHistorySearch.js';
import type { IDESelection } from '../../hooks/useIdeSelection.js';
import { useInputBuffer } from '../../hooks/useInputBuffer.js';
import { useMainLoopModel } from '../../hooks/useMainLoopModel.js';
import { usePromptSuggestion } from '../../hooks/usePromptSuggestion.js';
import { useTerminalSize } from '../../hooks/useTerminalSize.js';
import { useTypeahead } from '../../hooks/useTypeahead.js';
import type { BorderTextOptions } from '../../ink/render-border.js';
import { stringWidth } from '../../ink/stringWidth.js';
import { Box, type ClickEvent, type Key, Text, useInput } from '../../ink.js';
import { useOptionalKeybindingContext } from '../../keybindings/KeybindingContext.js';
import { getShortcutDisplay } from '../../keybindings/shortcutFormat.js';
import { useKeybinding, useKeybindings } from '../../keybindings/useKeybinding.js';
import type { MCPServerConnection } from '../../services/mcp/types.js';
import { abortPromptSuggestion, logSuggestionSuppressed } from '../../services/PromptSuggestion/promptSuggestion.js';
import { type ActiveSpeculationState, abortSpeculation } from '../../services/PromptSuggestion/speculation.js';
import { getActiveAgentForInput, getViewedTeammateTask } from '../../state/selectors.js';
import { enterTeammateView, exitTeammateView, stopOrDismissAgent } from '../../state/teammateViewHelpers.js';
import type { ToolPermissionContext } from '../../Tool.js';
import { getRunningTeammatesSorted } from '../../tasks/InProcessTeammateTask/InProcessTeammateTask.js';
import type { InProcessTeammateTaskState } from '../../tasks/InProcessTeammateTask/types.js';
import { isPanelAgentTask, type LocalAgentTaskState } from '../../tasks/LocalAgentTask/LocalAgentTask.js';
import { isBackgroundTask } from '../../tasks/types.js';
import { AGENT_COLOR_TO_THEME_COLOR, AGENT_COLORS, type AgentColorName } from '../../tools/AgentTool/agentColorManager.js';
import type { AgentDefinition } from '../../tools/AgentTool/loadAgentsDir.js';
import type { Message } from '../../types/message.js';
import type { PermissionMode } from '../../types/permissions.js';
import type { BaseTextInputProps, PromptInputMode, VimMode } from '../../types/textInputTypes.js';
import { isAgentSwarmsEnabled } from '../../utils/agentSwarmsEnabled.js';
import { count } from '../../utils/array.js';
import type { AutoUpdaterResult } from '../../utils/autoUpdater.js';
import { Cursor } from '../../utils/Cursor.js';
import { getGlobalConfig, type PastedContent, saveGlobalConfig } from '../../utils/config.js';
import { logForDebugging } from '../../utils/debug.js';
import { parseDirectMemberMessage, sendDirectMemberMessage } from '../../utils/directMemberMessage.js';
import type { EffortLevel } from '../../utils/effort.js';
import { env } from '../../utils/env.js';
import { errorMessage } from '../../utils/errors.js';
import { isBilledAsExtraUsage } from '../../utils/extraUsage.js';
import { getFastModeUnavailableReason, isFastModeAvailable, isFastModeCooldown, isFastModeEnabled, isFastModeSupportedByModel } from '../../utils/fastMode.js';
import { isFullscreenEnvEnabled } from '../../utils/fullscreen.js';
import type { PromptInputHelpers } from '../../utils/handlePromptSubmit.js';
import { getImageFromClipboard, PASTE_THRESHOLD } from '../../utils/imagePaste.js';
import type { ImageDimensions } from '../../utils/imageResizer.js';
import { cacheImagePath, storeImage } from '../../utils/imageStore.js';
import { isMacosOptionChar, MACOS_OPTION_SPECIAL_CHARS } from '../../utils/keyboardShortcuts.js';
import { logError } from '../../utils/log.js';
import { isOpus1mMergeEnabled, modelDisplayString } from '../../utils/model/model.js';
import { setAutoModeActive } from '../../utils/permissions/autoModeState.js';
import { cyclePermissionMode, getNextPermissionMode } from '../../utils/permissions/getNextPermissionMode.js';
import { transitionPermissionMode } from '../../utils/permissions/permissionSetup.js';
import { getPlatform } from '../../utils/platform.js';
import type { ProcessUserInputContext } from '../../utils/processUserInput/processUserInput.js';
import { editPromptInEditor } from '../../utils/promptEditor.js';
import { hasAutoModeOptIn } from '../../utils/settings/settings.js';
import { findBtwTriggerPositions } from '../../utils/sideQuestion.js';
import { findSlashCommandPositions } from '../../utils/suggestions/commandSuggestions.js';
import { findSlackChannelPositions, getKnownChannelsVersion, hasSlackMcpServer, subscribeKnownChannels } from '../../utils/suggestions/slackChannelSuggestions.js';
import { isInProcessEnabled } from '../../utils/swarm/backends/registry.js';
import { syncTeammateMode } from '../../utils/swarm/teamHelpers.js';
import type { TeamSummary } from '../../utils/teamDiscovery.js';
import { getTeammateColor } from '../../utils/teammate.js';
import { isInProcessTeammate } from '../../utils/teammateContext.js';
import { writeToMailbox } from '../../utils/teammateMailbox.js';
import type { TextHighlight } from '../../utils/textHighlighting.js';
import type { Theme } from '../../utils/theme.js';
import { findThinkingTriggerPositions, getRainbowColor, isUltrathinkEnabled } from '../../utils/thinking.js';
import { findTokenBudgetPositions } from '../../utils/tokenBudget.js';
import { findUltraplanTriggerPositions, findUltrareviewTriggerPositions } from '../../utils/ultraplan/keyword.js';
import { AutoModeOptInDialog } from '../AutoModeOptInDialog.js';
import { BridgeDialog } from '../BridgeDialog.js';
import { ConfigurableShortcutHint } from '../ConfigurableShortcutHint.js';
import { getVisibleAgentTasks, useCoordinatorTaskCount } from '../CoordinatorAgentStatus.js';
import { getEffortNotificationText } from '../EffortIndicator.js';
import { getFastIconString } from '../FastIcon.js';
import { GlobalSearchDialog } from '../GlobalSearchDialog.js';
import { HistorySearchDialog } from '../HistorySearchDialog.js';
import { ModelPicker } from '../ModelPicker.js';
import { QuickOpenDialog } from '../QuickOpenDialog.js';
import TextInput from '../TextInput.js';
import { ThinkingToggle } from '../ThinkingToggle.js';
import { BackgroundTasksDialog } from '../tasks/BackgroundTasksDialog.js';
import { shouldHideTasksFooter } from '../tasks/taskStatusUtils.js';
import { TeamsDialog } from '../teams/TeamsDialog.js';
import VimTextInput from '../VimTextInput.js';
import { getModeFromInput, getValueFromInput } from './inputModes.js';
import { FOOTER_TEMPORARY_STATUS_TIMEOUT, Notifications } from './Notifications.js';
import PromptInputFooter from './PromptInputFooter.js';
import type { SuggestionItem } from './PromptInputFooterSuggestions.js';
import { PromptInputModeIndicator } from './PromptInputModeIndicator.js';
import { PromptInputQueuedCommands } from './PromptInputQueuedCommands.js';
import { PromptInputStashNotice } from './PromptInputStashNotice.js';
import { useMaybeTruncateInput } from './useMaybeTruncateInput.js';
import { usePromptInputPlaceholder } from './usePromptInputPlaceholder.js';
import { useShowFastIconHint } from './useShowFastIconHint.js';
import { useSwarmBanner } from './useSwarmBanner.js';
import { isNonSpacePrintable, isVimModeEnabled } from './utils.js';
type Props = {
  debug: boolean;
  ideSelection: IDESelection | undefined;
  toolPermissionContext: ToolPermissionContext;
  setToolPermissionContext: (ctx: ToolPermissionContext) => void;
  apiKeyStatus: VerificationStatus;
  commands: Command[];
  agents: AgentDefinition[];
  isLoading: boolean;
  verbose: boolean;
  messages: Message[];
  onAutoUpdaterResult: (result: AutoUpdaterResult) => void;
  autoUpdaterResult: AutoUpdaterResult | null;
  input: string;
  onInputChange: (value: string) => void;
  mode: PromptInputMode;
  onModeChange: (mode: PromptInputMode) => void;
  stashedPrompt: {
    text: string;
    cursorOffset: number;
    pastedContents: Record<number, PastedContent>;
  } | undefined;
  setStashedPrompt: (value: {
    text: string;
    cursorOffset: number;
    pastedContents: Record<number, PastedContent>;
  } | undefined) => void;
  submitCount: number;
  onShowMessageSelector: () => void;
  /** Fullscreen message actions: shift+↑ enters cursor. */
  onMessageActionsEnter?: () => void;
  mcpClients: MCPServerConnection[];
  pastedContents: Record<number, PastedContent>;
  setPastedContents: React.Dispatch<React.SetStateAction<Record<number, PastedContent>>>;
  vimMode: VimMode;
  setVimMode: (mode: VimMode) => void;
  showBashesDialog: string | boolean;
  setShowBashesDialog: (show: string | boolean) => void;
  onExit: () => void;
  getToolUseContext: (messages: Message[], newMessages: Message[], abortController: AbortController, mainLoopModel: string) => ProcessUserInputContext;
  onSubmit: (input: string, helpers: PromptInputHelpers, speculationAccept?: {
    state: ActiveSpeculationState;
    speculationSessionTimeSavedMs: number;
    setAppState: (f: (prev: AppState) => AppState) => void;
  }, options?: {
    fromKeybinding?: boolean;
  }) => Promise<void>;
  onAgentSubmit?: (input: string, task: InProcessTeammateTaskState | LocalAgentTaskState, helpers: PromptInputHelpers) => Promise<void>;
  isSearchingHistory: boolean;
  setIsSearchingHistory: (isSearching: boolean) => void;
  onDismissSideQuestion?: () => void;
  isSideQuestionVisible?: boolean;
  helpOpen: boolean;
  setHelpOpen: React.Dispatch<React.SetStateAction<boolean>>;
  hasSuppressedDialogs?: boolean;
  isLocalJSXCommandActive?: boolean;
  insertTextRef?: React.MutableRefObject<{
    insert: (text: string) => void;
    setInputWithCursor: (value: string, cursor: number) => void;
    cursorOffset: number;
  } | null>;
  voiceInterimRange?: {
    start: number;
    end: number;
  } | null;
};

// Bottom slot has maxHeight="50%"; reserve lines for footer, border, status.
const PROMPT_FOOTER_LINES = 5;
const MIN_INPUT_VIEWPORT_LINES = 3;
function PromptInput({
  debug,
  ideSelection,
  toolPermissionContext,
  setToolPermissionContext,
  apiKeyStatus,
  commands,
  agents,
  isLoading,
  verbose,
  messages,
  onAutoUpdaterResult,
  autoUpdaterResult,
  input,
  onInputChange,
  mode,
  onModeChange,
  stashedPrompt,
  setStashedPrompt,
  submitCount,
  onShowMessageSelector,
  onMessageActionsEnter,
  mcpClients,
  pastedContents,
  setPastedContents,
  vimMode,
  setVimMode,
  showBashesDialog,
  setShowBashesDialog,
  onExit,
  getToolUseContext,
  onSubmit: onSubmitProp,
  onAgentSubmit,
  isSearchingHistory,
  setIsSearchingHistory,
  onDismissSideQuestion,
  isSideQuestionVisible,
  helpOpen,
  setHelpOpen,
  hasSuppressedDialogs,
  isLocalJSXCommandActive = false,
  insertTextRef,
  voiceInterimRange
}: Props): React.ReactNode {
  const mainLoopModel = useMainLoopModel();
  // A local-jsx command (e.g., /mcp while agent is running) renders a full-
  // screen dialog on top of PromptInput via the immediate-command path with
  // shouldHidePromptInput: false. Those dialogs don't register in the overlay
  // system, so treat them as a modal overlay here to stop navigation keys from
  // leaking into TextInput/footer handlers and stacking a second dialog.
  const isModalOverlayActive = useIsModalOverlayActive() || isLocalJSXCommandActive;
  const [isAutoUpdating, setIsAutoUpdating] = useState(false);
  const [exitMessage, setExitMessage] = useState<{
    show: boolean;
    key?: string;
  }>({
    show: false
  });
  const [cursorOffset, setCursorOffset] = useState<number>(input.length);
  // Track the last input value set via internal handlers so we can detect
  // external input changes (e.g. speech-to-text injection) and move cursor to end.
  const lastInternalInputRef = React.useRef(input);
  if (input !== lastInternalInputRef.current) {
    // Input changed externally (not through any internal handler) — move cursor to end
    setCursorOffset(input.length);
    lastInternalInputRef.current = input;
  }
  // Wrap onInputChange to track internal changes before they trigger re-render
  const trackAndSetInput = React.useCallback((value: string) => {
    lastInternalInputRef.current = value;
    onInputChange(value);
  }, [onInputChange]);
  // Expose an insertText function so callers (e.g. STT) can splice text at the
  // current cursor position instead of replacing the entire input.
  if (insertTextRef) {
    insertTextRef.current = {
      cursorOffset,
      insert: (text: string) => {
        const needsSpace = cursorOffset === input.length && input.length > 0 && !/\s$/.test(input);
        const insertText = needsSpace ? ' ' + text : text;
        const newValue = input.slice(0, cursorOffset) + insertText + input.slice(cursorOffset);
        lastInternalInputRef.current = newValue;
        onInputChange(newValue);
        setCursorOffset(cursorOffset + insertText.length);
      },
      setInputWithCursor: (value: string, cursor: number) => {
        lastInternalInputRef.current = value;
        onInputChange(value);
        setCursorOffset(cursor);
      }
    };
  }
  const store = useAppStateStore();
  const setAppState = useSetAppState();
  const tasks = useAppState(s => s.tasks);
  const replBridgeConnected = useAppState(s => s.replBridgeConnected);
  const replBridgeExplicit = useAppState(s => s.replBridgeExplicit);
  const replBridgeReconnecting = useAppState(s => s.replBridgeReconnecting);
  // Must match BridgeStatusIndicator's render condition (PromptInputFooter.tsx) —
  // the pill returns null for implicit-and-not-reconnecting, so nav must too,
  // otherwise bridge becomes an invisible selection stop.
  const bridgeFooterVisible = replBridgeConnected && (replBridgeExplicit || replBridgeReconnecting);
  // Tmux pill (ant-only) — not visible in Loom builds
  const hasTungstenSession = false;
  const tmuxFooterVisible = false;
  // WebBrowser pill — visible when a browser is open
  const bagelFooterVisible = useAppState(s => false);
  const teamContext = useAppState(s => s.teamContext);
  const queuedCommands = useCommandQueue();
  const promptSuggestionState = useAppState(s => s.promptSuggestion);
  const speculation = useAppState(s => s.speculation);
  const speculationSessionTimeSavedMs = useAppState(s => s.speculationSessionTimeSavedMs);
  const viewingAgentTaskId = useAppState(s => s.viewingAgentTaskId);
  const viewSelectionMode = useAppState(s => s.viewSelectionMode);
  const showSpinnerTree = useAppState(s => s.expandedView) === 'teammates';
  const {
    companion: _companion,
    companionMuted
  } = feature('BUDDY') ? getGlobalConfig() : {
    companion: undefined,
    companionMuted: undefined
  };
  const companionFooterVisible = !!_companion && !companionMuted;
  // Brief mode: BriefSpinner/BriefIdleStatus own the 2-row footprint above
  // the input. Dropping marginTop here lets the spinner sit flush against
  // the input bar. viewingAgentTaskId mirrors the gate on both (Spinner.tsx,
  // REPL.tsx) — teammate view falls back to SpinnerWithVerbInner which has
  // its own marginTop, so the gap stays even without ours.
  const briefOwnsGap = feature('KAIROS') || feature('KAIROS_BRIEF') ?
  // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
  useAppState(s => s.isBriefOnly) && !viewingAgentTaskId : false;
  const mainLoopModel_ = useAppState(s => s.mainLoopModel);
  const mainLoopModelForSession = useAppState(s => s.mainLoopModelForSession);
  const thinkingEnabled = useAppState(s => s.thinkingEnabled);
  const isFastMode = useAppState(s => isFastModeEnabled() ? s.fastMode : false);
  const effortValue = useAppState(s => s.effortValue);
  const viewedTeammate = getViewedTeammateTask(store.getState());
  const viewingAgentName = viewedTeammate?.identity.agentName;
  // identity.color is typed as `string | undefined` (not AgentColorName) because
  // teammate identity comes from file-based config. Validate before casting to
  // ensure we only use valid color names (falls back to cyan if invalid).
  const viewingAgentColor = viewedTeammate?.identity.color && AGENT_COLORS.includes(viewedTeammate.identity.color as AgentColorName) ? viewedTeammate.identity.color as AgentColorName : undefined;
  // In-process teammates sorted alphabetically for footer team selector
  const inProcessTeammates = useMemo(() => getRunningTeammatesSorted(tasks), [tasks]);

  // Team mode: all background tasks are in-process teammates
  const isTeammateMode = inProcessTeammates.length > 0 || viewedTeammate !== undefined;

  // When viewing a teammate, show their permission mode in the footer instead of the leader's
  const effectiveToolPermissionContext = useMemo((): ToolPermissionContext => {
    if (viewedTeammate) {
      return {
        ...toolPermissionContext,
        mode: viewedTeammate.permissionMode
      };
    }
    return toolPermissionContext;
  }, [viewedTeammate, toolPermissionContext]);
  const {
    historyQuery,
    setHistoryQuery,
    historyMatch,
    historyFailedMatch
  } = useHistorySearch(entry => {
    setPastedContents(entry.pastedContents);
    void onSubmit(entry.display);
  }, input, trackAndSetInput, setCursorOffset, cursorOffset, onModeChange, mode, isSearchingHistory, setIsSearchingHistory, setPastedContents, pastedContents);
  // Counter for paste IDs (shared between images and text).
  // Compute initial value once from existing messages (for --continue/--resume).
  // useRef(fn()) evaluates fn() on every render and discards the result after
  // mount — getInitialPasteId walks all messages + regex-scans text blocks,
  // so guard with a lazy-init pattern to run it exactly once.
  const nextPasteIdRef = useRef(-1);
  if (nextPasteIdRef.current === -1) {
    nextPasteIdRef.current = getInitialPasteId(messages);
  }
  // Armed by onImagePaste; if the very next keystroke is a non-space
  // printable, inputFilter prepends a space before it. Any other input
  // (arrow, escape, backspace, paste, space) disarms without inserting.
  const pendingSpaceAfterPillRef = useRef(false);
  const [showTeamsDialog, setShowTeamsDialog] = useState(false);
  const [showBridgeDialog, setShowBridgeDialog] = useState(false);
  const [teammateFooterIndex, setTeammateFooterIndex] = useState(0);
  // -1 sentinel: tasks pill is selected but no specific agent row is selected yet.
  // First ↓ selects the pill, second ↓ moves to row 0. Prevents double-select
  // of pill + row when both bg tasks (pill) and forked agents (rows) are visible.
  const coordinatorTaskIndex = useAppState(s => s.coordinatorTaskIndex);
  const setCoordinatorTaskIndex = useCallback((v: number | ((prev: number) => number)) => setAppState(prev => {
    const next = typeof v === 'function' ? v(prev.coordinatorTaskIndex) : v;
    if (next === prev.coordinatorTaskIndex) return prev;
    return {
      ...prev,
      coordinatorTaskIndex: next
    };
  }), [setAppState]);
  const coordinatorTaskCount = useCoordinatorTaskCount();
  // The pill (BackgroundTaskStatus) only renders when non-local_agent bg tasks
  // exist. When only local_agent tasks are running (coordinator/fork mode), the
  // pill is absent, so the -1 sentinel would leave nothing visually selected.
  // In that case, skip -1 and treat 0 as the minimum selectable index.
  const hasBgTaskPill = useMemo(() => Object.values(tasks).some(t => isBackgroundTask(t)), [tasks]);
  const minCoordinatorIndex = hasBgTaskPill ? -1 : 0;
  // Clamp index when tasks complete and the list shrinks beneath the cursor
  useEffect(() => {
    if (coordinatorTaskIndex >= coordinatorTaskCount) {
      setCoordinatorTaskIndex(Math.max(minCoordinatorIndex, coordinatorTaskCount - 1));
    } else if (coordinatorTaskIndex < minCoordinatorIndex) {
      setCoordinatorTaskIndex(minCoordinatorIndex);
    }
  }, [coordinatorTaskCount, coordinatorTaskIndex, minCoordinatorIndex]);
  const [isPasting, setIsPasting] = useState(false);
  const [isExternalEditorActive, setIsExternalEditorActive] = useState(false);
  const [showModelPicker, setShowModelPicker] = useState(false);
  const [showQuickOpen, setShowQuickOpen] = useState(false);
  const [showGlobalSearch, setShowGlobalSearch] = useState(false);
  const [showHistoryPicker, setShowHistoryPicker] = useState(false);
  const [showFastModePicker, setShowFastModePicker] = useState(false);
  const [showThinkingToggle, setShowThinkingToggle] = useState(false);
  const [showAutoModeOptIn, setShowAutoModeOptIn] = useState(false);
  const [previousModeBeforeAuto, setPreviousModeBeforeAuto] = useState<PermissionMode | null>(null);
  const autoModeOptInTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  // Check if cursor is on the first line of input
  const isCursorOnFirstLine = useMemo(() => {
    const firstNewlineIndex = input.indexOf('\n');
    if (firstNewlineIndex === -1) {
      return true; // No newlines, cursor is always on first line
    }
    return cursorOffset <= firstNewlineIndex;
  }, [input, cursorOffset]);
  const isCursorOnLastLine = useMemo(() => {
    const lastNewlineIndex = input.lastIndexOf('\n');
    if (lastNewlineIndex === -1) {
      return true; // No newlines, cursor is always on last line
    }
    return cursorOffset > lastNewlineIndex;
  }, [input, cursorOffset]);

  // Derive team info from teamContext (no filesystem I/O needed)
  // A session can only lead one team at a time
  const cachedTeams: TeamSummary[] = useMemo(() => {
    if (!isAgentSwarmsEnabled()) return [];
    // In-process mode uses Shift+Down/Up navigation instead of footer menu
    if (isInProcessEnabled()) return [];
    if (!teamContext) {
      return [];
    }
    const teammateCount = count(Object.values(teamContext.teammates), t => t.name !== 'team-lead');
    return [{
      name: teamContext.teamName,
      memberCount: teammateCount,
      runningCount: 0,
      idleCount: 0
    }];
  }, [teamContext]);

  // ─── Footer pill navigation ─────────────────────────────────────────────
  // Which pills render below the input box. Order here IS the nav order
  // (down/right = forward, up/left = back). Selection lives in AppState so
  // pills rendered outside PromptInput (CompanionSprite) can read focus.
  const runningTaskCount = useMemo(() => count(Object.values(tasks), t => t.status === 'running'), [tasks]);
  // Panel shows retained-completed agents too (getVisibleAgentTasks), so the
  // pill must stay navigable whenever the panel has rows — not just when
  // something is running.
  const tasksFooterVisible = runningTaskCount > 0 && !shouldHideTasksFooter(tasks, showSpinnerTree);
  const teamsFooterVisible = cachedTeams.length > 0;
  const footerItems = useMemo(() => [tasksFooterVisible && 'tasks', tmuxFooterVisible && 'tmux', bagelFooterVisible && 'bagel', teamsFooterVisible && 'teams', bridgeFooterVisible && 'bridge', companionFooterVisible && 'companion'].filter(Boolean) as FooterItem[], [tasksFooterVisible, tmuxFooterVisible, bagelFooterVisible, teamsFooterVisible, bridgeFooterVisible, companionFooterVisible]);

  // Effective selection: null if the selected pill stopped rendering (bridge
  // disconnected, task finished). The derivation makes the UI correct
  // immediately; the useEffect below clears the raw state so it doesn't
  // resurrect when the same pill reappears (new task starts → focus stolen).
  const rawFooterSelection = useAppState(s => s.footerSelection);
  const footerItemSelected = rawFooterSelection && footerItems.includes(rawFooterSelection) ? rawFooterSelection : null;
  useEffect(() => {
    if (rawFooterSelection && !footerItemSelected) {
      setAppState(prev => prev.footerSelection === null ? prev : {
        ...prev,
        footerSelection: null
      });
    }
  }, [rawFooterSelection, footerItemSelected, setAppState]);
  const tasksSelected = footerItemSelected === 'tasks';
  const tmuxSelected = footerItemSelected === 'tmux';
  const bagelSelected = footerItemSelected === 'bagel';
  const teamsSelected = footerItemSelected === 'teams';
  const bridgeSelected = footerItemSelected === 'bridge';
  function selectFooterItem(item: FooterItem | null): void {
    setAppState(prev => prev.footerSelection === item ? prev : {
      ...prev,
      footerSelection: item
    });
    if (item === 'tasks') {
      setTeammateFooterIndex(0);
      setCoordinatorTaskIndex(minCoordinatorIndex);
    }
  }

  // delta: +1 = down/right, -1 = up/left. Returns true if nav happened
  // (including deselecting at the start), false if at a boundary.
  function navigateFooter(delta: 1 | -1, exitAtStart = false): boolean {
    const idx = footerItemSelected ? footerItems.indexOf(footerItemSelected) : -1;
    const next = footerItems[idx + delta];
    if (next) {
      selectFooterItem(next);
      return true;
    }
    if (delta < 0 && exitAtStart) {
      selectFooterItem(null);
      return true;
    }
    return false;
  }

  // Prompt suggestion hook - reads suggestions generated by forked agent in query loop
  const {
    suggestion: promptSuggestion,
    markAccepted,
    logOutcomeAtSubmission,
    markShown
  } = usePromptSuggestion({
    inputValue: input,
    isAssistantResponding: isLoading
  });
  const displayedValue = useMemo(() => isSearchingHistory && historyMatch ? getValueFromInput(typeof historyMatch === 'string' ? historyMatch : historyMatch.display) : input, [isSearchingHistory, historyMatch, input]);
  const thinkTriggers = useMemo(() => findThinkingTriggerPositions(displayedValue), [displayedValue]);
  const ultraplanSessionUrl = useAppState(s => s.ultraplanSessionUrl);
  const ultraplanLaunching = useAppState(s => s.ultraplanLaunching);
  const ultraplanTriggers = useMemo(() => feature('ULTRAPLAN') && !ultraplanSessionUrl && !ultraplanLaunching ? findUltraplanTriggerPositions(displayedValue) : [], [displayedValue, ultraplanSessionUrl, ultraplanLaunching]);
  const ultrareviewTriggers = useMemo(() => isUltrareviewEnabled() ? findUltrareviewTriggerPositions(displayedValue) : [], [displayedValue]);
  const btwTriggers = useMemo(() => findBtwTriggerPositions(displayedValue), [displayedValue]);
  const buddyTriggers = useMemo(() => findBuddyTriggerPositions(displayedValue), [displayedValue]);
  const slashCommandTriggers = useMemo(() => {
    const positions = findSlashCommandPositions(displayedValue);
    // Only highlight valid commands
    return positions.filter(pos => {
      const commandName = displayedValue.slice(pos.start + 1, pos.end); // +1 to skip "/"
      return hasCommand(commandName, commands);
    });
  }, [displayedValue, commands]);
  const tokenBudgetTriggers = useMemo(() => feature('TOKEN_BUDGET') ? findTokenBudgetPositions(displayedValue) : [], [displayedValue]);
  const knownChannelsVersion = useSyncExternalStore(subscribeKnownChannels, getKnownChannelsVersion);
  const slackChannelTriggers = useMemo(() => hasSlackMcpServer(store.getState().mcp.clients) ? findSlackChannelPositions(displayedValue) : [],
  // eslint-disable-next-line react-hooks/exhaustive-deps -- store is a stable ref
  [displayedValue, knownChannelsVersion]);

  // Find @name mentions and highlight with team member's color
  const memberMentionHighlights = useMemo((): Array<{
    start: number;
    end: number;
    themeColor: keyof Theme;
  }> => {
    if (!isAgentSwarmsEnabled()) return [];
    if (!teamContext?.teammates) return [];
    const highlights: Array<{
      start: number;
      end: number;
      themeColor: keyof Theme;
    }> = [];
    const members = teamContext.teammates;
    if (!members) return highlights;

    // Find all @name patterns in the input
    const regex = /(^|\s)@([\w-]+)/g;
    const memberValues = Object.values(members);
    let match;
    while ((match = regex.exec(displayedValue)) !== null) {
      const leadingSpace = match[1] ?? '';
      const nameStart = match.index + leadingSpace.length;
      const fullMatch = match[0].trimStart();
      const name = match[2];

      // Check if this name matches a team member
      const member = memberValues.find(t => t.name === name);
      if (member?.color) {
        const themeColor = AGENT_COLOR_TO_THEME_COLOR[member.color as AgentColorName];
        if (themeColor) {
          highlights.push({
            start: nameStart,
            end: nameStart + fullMatch.length,
            themeColor
          });
        }
      }
    }
    return highlights;
  }, [displayedValue, teamContext]);
  const imageRefPositions = useMemo(() => parseReferences(displayedValue).filter(r => r.match.startsWith('[Image')).map(r => ({
    start: r.index,
    end: r.index + r.match.length
  })), [displayedValue]);

  // chip.start is the "selected" state: the inverted chip IS the cursor.
  // chip.end stays a normal position so you can park the cursor right after
  // `]` like any other character.
  const cursorAtImageChip = imageRefPositions.some(r => r.start === cursorOffset);

  // up/down movement or a fullscreen click can land the cursor strictly
  // inside a chip; snap to the nearer boundary so it's never editable
  // char-by-char.
  useEffect(() => {
    const inside = imageRefPositions.find(r => cursorOffset > r.start && cursorOffset < r.end);
    if (inside) {
      const mid = (inside.start + inside.end) / 2;
      setCursorOffset(cursorOffset < mid ? inside.start : inside.end);
    }
  }, [cursorOffset, imageRefPositions, setCursorOffset]);
  const combinedHighlights = useMemo((): TextHighlight[] => {
    const highlights: TextHighlight[] = [];

    // Invert the [Image #N] chip when the cursor is at chip.start (the
    // "selected" state) so backspace-to-delete is visually obvious.
    for (const ref of imageRefPositions) {
      if (cursorOffset === ref.start) {
        highlights.push({
          start: ref.start,
          end: ref.end,
          color: undefined,
          inverse: true,
          priority: 8
        });
      }
    }
    if (isSearchingHistory && historyMatch && !historyFailedMatch) {
      highlights.push({
        start: cursorOffset,
        end: cursorOffset + historyQuery.length,
        color: 'warning',
        priority: 20
      });
    }

    // Add "btw" highlighting (solid yellow)
    for (const trigger of btwTriggers) {
      highlights.push({
        start: trigger.start,
        end: trigger.end,
        color: 'warning',
        priority: 15
      });
    }

    // Add /command highlighting (blue)
    for (const trigger of slashCommandTriggers) {
      highlights.push({
        start: trigger.start,
        end: trigger.end,
        color: 'suggestion',
        priority: 5
      });
    }

    // Add token budget highlighting (blue)
    for (const trigger of tokenBudgetTriggers) {
      highlights.push({
        start: trigger.start,
        end: trigger.end,
        color: 'suggestion',
        priority: 5
      });
    }
    for (const trigger of slackChannelTriggers) {
      highlights.push({
        start: trigger.start,
        end: trigger.end,
        color: 'suggestion',
        priority: 5
      });
    }

    // Add @name highlighting with team member's color
    for (const mention of memberMentionHighlights) {
      highlights.push({
        start: mention.start,
        end: mention.end,
        color: mention.themeColor,
        priority: 5
      });
    }

    // Dim interim voice dictation text
    if (voiceInterimRange) {
      highlights.push({
        start: voiceInterimRange.start,
        end: voiceInterimRange.end,
        color: undefined,
        dimColor: true,
        priority: 1
      });
    }

    // Rainbow highlighting for ultrathink keyword (per-character cycling colors)
    if (isUltrathinkEnabled()) {
      for (const trigger of thinkTriggers) {
        for (let i = trigger.start; i < trigger.end; i++) {
          highlights.push({
            start: i,
            end: i + 1,
            color: getRainbowColor(i - trigger.start),
            shimmerColor: getRainbowColor(i - trigger.start, true),
            priority: 10
          });
        }
      }
    }

    // Same rainbow treatment for the ultraplan keyword
    if (feature('ULTRAPLAN')) {
      for (const trigger of ultraplanTriggers) {
        for (let i = trigger.start; i < trigger.end; i++) {
          highlights.push({
            start: i,
            end: i + 1,
            color: getRainbowColor(i - trigger.start),
            shimmerColor: getRainbowColor(i - trigger.start, true),
            priority: 10
          });
        }
      }
    }

    // Same rainbow treatment for the ultrareview keyword
    for (const trigger of ultrareviewTriggers) {
      for (let i = trigger.start; i < trigger.end; i++) {
        highlights.push({
          start: i,
          end: i + 1,
          color: getRainbowColor(i - trigger.start),
          shimmerColor: getRainbowColor(i - trigger.start, true),
          priority: 10
        });
      }
    }

    // Rainbow for /buddy
    for (const trigger of buddyTriggers) {
      for (let i = trigger.start; i < trigger.end; i++) {
        highlights.push({
          start: i,
          end: i + 1,
          color: getRainbowColor(i - trigger.start),
          shimmerColor: getRainbowColor(i - trigger.start, true),
          priority: 10
        });
      }
    }
    return highlights;
  }, [isSearchingHistory, historyQuery, historyMatch, historyFailedMatch, cursorOffset, btwTriggers, imageRefPositions, memberMentionHighlights, slashCommandTriggers, tokenBudgetTriggers, slackChannelTriggers, displayedValue, voiceInterimRange, thinkTriggers, ultraplanTriggers, ultrareviewTriggers, buddyTriggers]);
  const {
    addNotification,
    removeNotification
  } = useNotifications();

  // Show ultrathink notification
  useEffect(() => {
    if (thinkTriggers.length && isUltrathinkEnabled()) {
      addNotification({
        key: 'ultrathink-active',
        text: 'Effort set to high for this turn',
        priority: 'immediate',
        timeoutMs: 5000
      });
    } else {
      removeNotification('ultrathink-active');
    }
  }, [addNotification, removeNotification, thinkTriggers.length]);
  useEffect(() => {
    if (feature('ULTRAPLAN') && ultraplanTriggers.length) {
      addNotification({
        key: 'ultraplan-active',
        text: 'This prompt will launch an ultraplan session in Loom on the web',
        priority: 'immediate',
        timeoutMs: 5000
      });
    } else {
      removeNotification('ultraplan-active');
    }
  }, [addNotification, removeNotification, ultraplanTriggers.length]);
  useEffect(() => {
    if (isUltrareviewEnabled() && ultrareviewTriggers.length) {
      addNotification({
        key: 'ultrareview-active',
        text: `Run /ultrareview after ${LOOM_PRODUCT_NAME} finishes to review these changes in the cloud`,
        priority: 'immediate',
        timeoutMs: 5000
      });
    }
  }, [addNotification, ultrareviewTriggers.length]);

  // Track input length for stash hint
  const prevInputLengthRef = useRef(input.length);
  const peakInputLengthRef = useRef(input.length);

  // Dismiss stash hint when user makes any input change
  const dismissStashHint = useCallback(() => {
    removeNotification('stash-hint');
  }, [removeNotification]);

  // Show stash hint when user gradually clears substantial input
  useEffect(() => {
    const prevLength = prevInputLengthRef.current;
    const peakLength = peakInputLengthRef.current;
    const currentLength = input.length;
    prevInputLengthRef.current = currentLength;

    // Update peak when input grows
    if (currentLength > peakLength) {
      peakInputLengthRef.current = currentLength;
      return;
    }

    // Reset state when input is empty
    if (currentLength === 0) {
      peakInputLengthRef.current = 0;
      return;
    }

    // Detect gradual clear: peak was high, current is low, but this wasn't a single big jump
    // (rapid clears like esc-esc go from 20+ to 0 in one step)
    const clearedSubstantialInput = peakLength >= 20 && currentLength <= 5;
    const wasRapidClear = prevLength >= 20 && currentLength <= 5;
    if (clearedSubstantialInput && !wasRapidClear) {
      const config = getGlobalConfig();
      if (!config.hasUsedStash) {
        addNotification({
          key: 'stash-hint',
          jsx: <Text dimColor>
              Tip:{' '}
              <ConfigurableShortcutHint action="chat:stash" context="Chat" fallback="ctrl+s" description="stash" />
            </Text>,
          priority: 'immediate',
          timeoutMs: FOOTER_TEMPORARY_STATUS_TIMEOUT
        });
      }
      peakInputLengthRef.current = currentLength;
    }
  }, [input.length, addNotification]);

  // Initialize input buffer for undo functionality
  const {
    pushToBuffer,
    undo,
    canUndo,
    clearBuffer
  } = useInputBuffer({
    maxBufferSize: 50,
    debounceMs: 1000
  });
  useMaybeTruncateInput({
    input,
    pastedContents,
    onInputChange: trackAndSetInput,
    setCursorOffset,
    setPastedContents
  });
  const defaultPlaceholder = usePromptInputPlaceholder({
    input,
    submitCount,
    viewingAgentName
  });
  const onChange = useCallback((value: string) => {
    if (value === '?') {
      logEvent('tengu_help_toggled', {});
      setHelpOpen(v => !v);
      return;
    }
    setHelpOpen(false);

    // Dismiss stash hint when user makes any input change
    dismissStashHint();

    // Cancel any pending prompt suggestion and speculation when user types
    abortPromptSuggestion();
    abortSpeculation(setAppState);

    // Check if this is a single character insertion at the start
    const isSingleCharInsertion = value.length === input.length + 1;
    const insertedAtStart = cursorOffset === 0;
    const mode = getModeFromInput(value);
    if (insertedAtStart && mode !== 'prompt') {
      if (isSingleCharInsertion) {
        onModeChange(mode);
        return;
      }
      // Multi-char insertion into empty input (e.g. tab-accepting "! gcloud auth login")
      if (input.length === 0) {
        onModeChange(mode);
        const valueWithoutMode = getValueFromInput(value).replaceAll('\t', '    ');
        pushToBuffer(input, cursorOffset, pastedContents);
        trackAndSetInput(valueWithoutMode);
        setCursorOffset(valueWithoutMode.length);
        return;
      }
    }
    const processedValue = value.replaceAll('\t', '    ');

    // Push current state to buffer before making changes
    if (input !== processedValue) {
      pushToBuffer(input, cursorOffset, pastedContents);
    }

    // Deselect footer items when user types
    setAppState(prev => prev.footerSelection === null ? prev : {
      ...prev,
      footerSelection: null
    });
    trackAndSetInput(processedValue);
  }, [trackAndSetInput, onModeChange, input, cursorOffset, pushToBuffer, pastedContents, dismissStashHint, setAppState]);
  const {
    resetHistory,
    onHistoryUp,
    onHistoryDown,
    dismissSearchHint,
    historyIndex
  } = useArrowKeyHistory((value: string, historyMode: HistoryMode, pastedContents: Record<number, PastedContent>) => {
    onChange(value);
    onModeChange(historyMode);
    setPastedContents(pastedContents);
  }, input, pastedContents, setCursorOffset, mode);

  // Dismiss search hint when user starts searching
  useEffect(() => {
    if (isSearchingHistory) {
      dismissSearchHint();
    }
  }, [isSearchingHistory, dismissSearchHint]);

  // Only use history navigation when there are 0 or 1 slash command suggestions.
  // Footer nav is NOT here — when a pill is selected, TextInput focus=false so
  // these never fire. The Footer keybinding context handles ↑/↓ instead.
  function handleHistoryUp() {
    if (suggestions.length > 1) {
      return;
    }

    // Only navigate history when cursor is on the first line.
    // In multiline inputs, up arrow should move the cursor (handled by TextInput)
    // and only trigger history when at the top of the input.
    if (!isCursorOnFirstLine) {
      return;
    }

    // If there's an editable queued command, move it to the input for editing when UP is pressed
    const hasEditableCommand = queuedCommands.some(isQueuedCommandEditable);
    if (hasEditableCommand) {
      void popAllCommandsFromQueue();
      return;
    }
    onHistoryUp();
  }
  function handleHistoryDown() {
    if (suggestions.length > 1) {
      return;
    }

    // Only navigate history/footer when cursor is on the last line.
    // In multiline inputs, down arrow should move the cursor (handled by TextInput)
    // and only trigger navigation when at the bottom of the input.
    if (!isCursorOnLastLine) {
      return;
    }

    // At bottom of history → enter footer at first visible pill
    if (onHistoryDown() && footerItems.length > 0) {
      const first = footerItems[0]!;
      selectFooterItem(first);
      if (first === 'tasks' && !getGlobalConfig().hasSeenTasksHint) {
        saveGlobalConfig(c => c.hasSeenTasksHint ? c : {
          ...c,
          hasSeenTasksHint: true
        });
      }
    }
  }

  // Create a suggestions state directly - we'll sync it with useTypeahead later
  const [suggestionsState, setSuggestionsStateRaw] = useState<{
    suggestions: SuggestionItem[];
    selectedSuggestion: number;
    commandArgumentHint?: string;
  }>({
    suggestions: [],
    selectedSuggestion: -1,
    commandArgumentHint: undefined
  });

  // Setter for suggestions state
  const setSuggestionsState = useCallback((updater: typeof suggestionsState | ((prev: typeof suggestionsState) => typeof suggestionsState)) => {
    setSuggestionsStateRaw(prev => typeof updater === 'function' ? updater(prev) : updater);
  }, []);
  const onSubmit = useCallback(async (inputParam: string, isSubmittingSlashCommand = false) => {
    inputParam = inputParam.trimEnd();

    // Don't submit if a footer indicator is being opened. Read fresh from
    // store — footer:openSelected calls selectFooterItem(null) then onSubmit
    // in the same tick, and the closure value hasn't updated yet. Apply the
    // same "still visible?" derivation as footerItemSelected so a stale
    // selection (pill disappeared) doesn't swallow Enter.
    const state = store.getState();
    if (state.footerSelection && footerItems.includes(state.footerSelection)) {
      return;
    }

    // Enter in selection modes confirms selection (useBackgroundTaskNavigation).
    // BaseTextInput's useInput registers before that hook (child effects fire first),
    // so without this guard Enter would double-fire and auto-submit the suggestion.
    if (state.viewSelectionMode === 'selecting-agent') {
      return;
    }

    // Check for images early - we need this for suggestion logic below
    const hasImages = Object.values(pastedContents).some(c => c.type === 'image');

    // If input is empty OR matches the suggestion, submit it
    // But if there are images attached, don't auto-accept the suggestion -
    // the user wants to submit just the image(s).
    // Only in leader view — promptSuggestion is leader-context, not teammate.
    const suggestionText = promptSuggestionState.text;
    const inputMatchesSuggestion = inputParam.trim() === '' || inputParam === suggestionText;
    if (inputMatchesSuggestion && suggestionText && !hasImages && !state.viewingAgentTaskId) {
      // If speculation is active, inject messages immediately as they stream
      if (speculation.status === 'active') {
        markAccepted();
        // skipReset: resetSuggestion would abort the speculation before we accept it
        logOutcomeAtSubmission(suggestionText, {
          skipReset: true
        });
        void onSubmitProp(suggestionText, {
          setCursorOffset,
          clearBuffer,
          resetHistory
        }, {
          state: speculation,
          speculationSessionTimeSavedMs: speculationSessionTimeSavedMs,
          setAppState
        });
        return; // Skip normal query - speculation handled it
      }

      // Regular suggestion acceptance (requires shownAt > 0)
      if (promptSuggestionState.shownAt > 0) {
        markAccepted();
        inputParam = suggestionText;
      }
    }

    // Handle @name direct message
    if (isAgentSwarmsEnabled()) {
      const directMessage = parseDirectMemberMessage(inputParam);
      if (directMessage) {
        const result = await sendDirectMemberMessage(directMessage.recipientName, directMessage.message, teamContext, writeToMailbox);
        if (result.success) {
          addNotification({
            key: 'direct-message-sent',
            text: `Sent to @${result.recipientName}`,
            priority: 'immediate',
            timeoutMs: 3000
          });
          trackAndSetInput('');
          setCursorOffset(0);
          clearBuffer();
          resetHistory();
          return;
        } else if (result.error === 'no_team_context') {
          // No team context - fall through to normal prompt submission
        } else {
          // Unknown recipient - fall through to normal prompt submission
          // This allows e.g. "@utils explain this code" to be sent as a prompt
        }
      }
    }

    // Allow submission if there are images attached, even without text
    if (inputParam.trim() === '' && !hasImages) {
      return;
    }

    // PromptInput UX: Check if suggestions dropdown is showing
    // For directory suggestions, allow submission (Tab is used for completion)
    const hasDirectorySuggestions = suggestionsState.suggestions.length > 0 && suggestionsState.suggestions.every(s => s.description === 'directory');
    if (suggestionsState.suggestions.length > 0 && !isSubmittingSlashCommand && !hasDirectorySuggestions) {
      logForDebugging(`[onSubmit] early return: suggestions showing (count=${suggestionsState.suggestions.length})`);
      return; // Don't submit, user needs to clear suggestions first
    }

    // Log suggestion outcome if one exists
    if (promptSuggestionState.text && promptSuggestionState.shownAt > 0) {
      logOutcomeAtSubmission(inputParam);
    }

    // Clear stash hint notification on submit
    removeNotification('stash-hint');

    // Route input to viewed agent (in-process teammate or named local_agent).
    const activeAgent = getActiveAgentForInput(store.getState());
    if (activeAgent.type !== 'leader' && onAgentSubmit) {
      logEvent('tengu_transcript_input_to_teammate', {});
      await onAgentSubmit(inputParam, activeAgent.task, {
        setCursorOffset,
        clearBuffer,
        resetHistory
      });
      return;
    }

    // Normal leader submission
    await onSubmitProp(inputParam, {
      setCursorOffset,
      clearBuffer,
      resetHistory
    });
  }, [promptSuggestionState, speculation, speculationSessionTimeSavedMs, teamContext, store, footerItems, suggestionsState.suggestions, onSubmitProp, onAgentSubmit, clearBuffer, resetHistory, logOutcomeAtSubmission, setAppState, markAccepted, pastedContents, removeNotification]);
  const {
    suggestions,
    selectedSuggestion,
    commandArgumentHint,
    inlineGhostText,
    maxColumnWidth
  } = useTypeahead({
    commands,
    onInputChange: trackAndSetInput,
    onSubmit,
    setCursorOffset,
    input,
    cursorOffset,
    mode,
    agents,
    setSuggestionsState,
    suggestionsState,
    suppressSuggestions: isSearchingHistory || historyIndex > 0,
    markAccepted,
    onModeChange
  });

  // Track if prompt suggestion should be shown (computed later with terminal width).
  // Hidden in teammate view — suggestion is leader-context only.
  const showPromptSuggestion = mode === 'prompt' && suggestions.length === 0 && promptSuggestion && !viewingAgentTaskId;
  if (showPromptSuggestion) {
    markShown();
  }

  // If suggestion was generated but can't be shown due to timing, log suppression.
  // Exclude teammate view: markShown() is gated above, so shownAt stays 0 there —
  // but that's not a timing failure, the suggestion is valid when returning to leader.
  if (promptSuggestionState.text && !promptSuggestion && promptSuggestionState.shownAt === 0 && !viewingAgentTaskId) {
    logSuggestionSuppressed('timing', promptSuggestionState.text);
    setAppState(prev => ({
      ...prev,
      promptSuggestion: {
        text: null,
        promptId: null,
        shownAt: 0,
        acceptedAt: 0,
        generationRequestId: null
      }
    }));
  }
  function onImagePaste(image: string, mediaType?: string, filename?: string, dimensions?: ImageDimensions, sourcePath?: string) {
    logEvent('tengu_paste_image', {});
    onModeChange('prompt');
    const pasteId = nextPasteIdRef.current++;
    const newContent: PastedContent = {
      id: pasteId,
      type: 'image',
      content: image,
      mediaType: mediaType || 'image/png',
      // default to PNG if not provided
      filename: filename || 'Pasted image',
      dimensions,
      sourcePath
    };

    // Cache path immediately (fast) so links work on render
    cacheImagePath(newContent);

    // Store image to disk in background
    void storeImage(newContent);

    // Update UI
    setPastedContents(prev => ({
      ...prev,
      [pasteId]: newContent
    }));
    // Multi-image paste calls onImagePaste in a loop. If the ref is already
    // armed, the previous pill's lazy space fires now (before this pill)
    // rather than being lost.
    const prefix = pendingSpaceAfterPillRef.current ? ' ' : '';
    insertTextAtCursor(prefix + formatImageRef(pasteId));
    pendingSpaceAfterPillRef.current = true;
  }

  // Prune images whose [Image #N] placeholder is no longer in the input text.
  // Covers pill backspace, Ctrl+U, char-by-char deletion — any edit that drops
  // the ref. onImagePaste batches setPastedContents + insertTextAtCursor in the
  // same event, so this effect sees the placeholder already present.
  useEffect(() => {
    const referencedIds = new Set(parseReferences(input).map(r => r.id));
    setPastedContents(prev => {
      const orphaned = Object.values(prev).filter(c => c.type === 'image' && !referencedIds.has(c.id));
      if (orphaned.length === 0) return prev;
      const next = {
        ...prev
      };
      for (const img of orphaned) delete next[img.id];
      return next;
    });
  }, [input, setPastedContents]);
  function onTextPaste(rawText: string) {
    pendingSpaceAfterPillRef.current = false;
    // Clean up pasted text - strip ANSI escape codes and normalize line endings and tabs
    let text = stripAnsi(rawText).replace(/\r/g, '\n').replaceAll('\t', '    ');

    // Match typed/auto-suggest: `!cmd` pasted into empty input enters bash mode.
    if (input.length === 0) {
      const pastedMode = getModeFromInput(text);
      if (pastedMode !== 'prompt') {
        onModeChange(pastedMode);
        text = getValueFromInput(text);
      }
    }
    const numLines = getPastedTextRefNumLines(text);
    // Limit the number of lines to show in the input
    // If the overall layout is too high then Ink will repaint
    // the entire terminal.
    // The actual required height is dependent on the content, this
    // is just an estimate.
    const maxLines = Math.min(rows - 10, 2);

    // Use special handling for long pasted text (>PASTE_THRESHOLD chars)
    // or if it exceeds the number of lines we want to show
    if (text.length > PASTE_THRESHOLD || numLines > maxLines) {
      const pasteId = nextPasteIdRef.current++;
      const newContent: PastedContent = {
        id: pasteId,
        type: 'text',
        content: text
      };
      setPastedContents(prev => ({
        ...prev,
        [pasteId]: newContent
      }));
      insertTextAtCursor(formatPastedTextRef(pasteId, numLines));
    } else {
      // For shorter pastes, just insert the text normally
      insertTextAtCursor(text);
    }
  }
  const lazySpaceInputFilter = useCallback((input: string, key: Key): string => {
    if (!pendingSpaceAfterPillRef.current) return input;
    pendingSpaceAfterPillRef.current = false;
    if (isNonSpacePrintable(input, key)) return ' ' + input;
    return input;
  }, []);
  function insertTextAtCursor(text: string) {
    // Push current state to buffer before inserting
    pushToBuffer(input, cursorOffset, pastedContents);
    const newInput = input.slice(0, cursorOffset) + text + input.slice(cursorOffset);
    trackAndSetInput(newInput);
    setCursorOffset(cursorOffset + text.length);
  }
  const doublePressEscFromEmpty = useDoublePress(() => {}, () => onShowMessageSelector());

  // Function to get the queued command for editing. Returns true if commands were popped.
  const popAllCommandsFromQueue = useCallback((): boolean => {
    const result = popAllEditable(input, cursorOffset);
    if (!result) {
      return false;
    }
    trackAndSetInput(result.text);
    onModeChange('prompt'); // Always prompt mode for queued commands
    setCursorOffset(result.cursorOffset);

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
    return true;
  }, [trackAndSetInput, onModeChange, input, cursorOffset, setPastedContents]);

  // Insert the at-mentioned reference (the file and, optionally, a line range) when
  // we receive an at-mentioned notification the IDE.
  const onIdeAtMentioned = function (atMentioned: IDEAtMentioned) {
    logEvent('tengu_ext_at_mentioned', {});
    let atMentionedText: string;
    const relativePath = path.relative(getCwd(), atMentioned.filePath);
    if (atMentioned.lineStart && atMentioned.lineEnd) {
      atMentionedText = atMentioned.lineStart === atMentioned.lineEnd ? `@${relativePath}#L${atMentioned.lineStart} ` : `@${relativePath}#L${atMentioned.lineStart}-${atMentioned.lineEnd} `;
    } else {
      atMentionedText = `@${relativePath} `;
    }
    const cursorChar = input[cursorOffset - 1] ?? ' ';
    if (!/\s/.test(cursorChar)) {
      atMentionedText = ` ${atMentionedText}`;
    }
    insertTextAtCursor(atMentionedText);
  };
  useIdeAtMentioned(mcpClients, onIdeAtMentioned);

  // Handler for chat:undo - undo last edit
  const handleUndo = useCallback(() => {
    if (canUndo) {
      const previousState = undo();
      if (previousState) {
        trackAndSetInput(previousState.text);
        setCursorOffset(previousState.cursorOffset);
        setPastedContents(previousState.pastedContents);
      }
    }
  }, [canUndo, undo, trackAndSetInput, setPastedContents]);

  // Handler for chat:newline - insert a newline at the cursor position
  const handleNewline = useCallback(() => {
    pushToBuffer(input, cursorOffset, pastedContents);
    const newInput = input.slice(0, cursorOffset) + '\n' + input.slice(cursorOffset);
    trackAndSetInput(newInput);
    setCursorOffset(cursorOffset + 1);
  }, [input, cursorOffset, trackAndSetInput, setCursorOffset, pushToBuffer, pastedContents]);

  // Handler for chat:externalEditor - edit in $EDITOR
  const handleExternalEditor = useCallback(async () => {
    logEvent('tengu_external_editor_used', {});
    setIsExternalEditorActive(true);
    try {
      // Pass pastedContents to expand collapsed text references
      const result = await editPromptInEditor(input, pastedContents);
      if (result.error) {
        addNotification({
          key: 'external-editor-error',
          text: result.error,
          color: 'warning',
          priority: 'high'
        });
      }
      if (result.content !== null && result.content !== input) {
        // Push current state to buffer before making changes
        pushToBuffer(input, cursorOffset, pastedContents);
        trackAndSetInput(result.content);
        setCursorOffset(result.content.length);
      }
    } catch (err) {
      if (err instanceof Error) {
        logError(err);
      }
      addNotification({
        key: 'external-editor-error',
        text: `External editor failed: ${errorMessage(err)}`,
        color: 'warning',
        priority: 'high'
      });
    } finally {
      setIsExternalEditorActive(false);
    }
  }, [input, cursorOffset, pastedContents, pushToBuffer, trackAndSetInput, addNotification]);

  // Handler for chat:stash - stash/unstash prompt
  const handleStash = useCallback(() => {
    if (input.trim() === '' && stashedPrompt !== undefined) {
      // Pop stash when input is empty
      trackAndSetInput(stashedPrompt.text);
      setCursorOffset(stashedPrompt.cursorOffset);
      setPastedContents(stashedPrompt.pastedContents);
      setStashedPrompt(undefined);
    } else if (input.trim() !== '') {
      // Push to stash (save text, cursor position, and pasted contents)
      setStashedPrompt({
        text: input,
        cursorOffset,
        pastedContents
      });
      trackAndSetInput('');
      setCursorOffset(0);
      setPastedContents({});
      // Track usage for /discover and stop showing hint
      saveGlobalConfig(c => {
        if (c.hasUsedStash) return c;
        return {
          ...c,
          hasUsedStash: true
        };
      });
    }
  }, [input, cursorOffset, stashedPrompt, trackAndSetInput, setStashedPrompt, pastedContents, setPastedContents]);

  // Handler for chat:modelPicker - toggle model picker
  const handleModelPicker = useCallback(() => {
    if (!modelCommand.isEnabled()) return;
    setShowModelPicker(prev => !prev);
    if (helpOpen) {
      setHelpOpen(false);
    }
  }, [helpOpen]);

  // Handler for chat:fastMode - toggle fast mode picker
  const handleFastModePicker = useCallback(() => {
    setShowFastModePicker(prev => !prev);
    if (helpOpen) {
      setHelpOpen(false);
    }
  }, [helpOpen]);

  // Handler for chat:thinkingToggle - toggle thinking mode
  const handleThinkingToggle = useCallback(() => {
    setShowThinkingToggle(prev => !prev);
    if (helpOpen) {
      setHelpOpen(false);
    }
  }, [helpOpen]);

  // Handler for chat:cycleMode - cycle through permission modes
  const handleCycleMode = useCallback(() => {
    // When viewing a teammate, cycle their mode instead of the leader's
    if (isAgentSwarmsEnabled() && viewedTeammate && viewingAgentTaskId) {
      const teammateContext: ToolPermissionContext = {
        ...toolPermissionContext,
        mode: viewedTeammate.permissionMode
      };
      // Pass undefined for teamContext (unused but kept for API compatibility)
      const nextMode = getNextPermissionMode(teammateContext, undefined);
      logEvent('tengu_mode_cycle', {
        to: nextMode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
      const teammateTaskId = viewingAgentTaskId;
      setAppState(prev => {
        const task = prev.tasks[teammateTaskId];
        if (!task || task.type !== 'in_process_teammate') {
          return prev;
        }
        if (task.permissionMode === nextMode) {
          return prev;
        }
        return {
          ...prev,
          tasks: {
            ...prev.tasks,
            [teammateTaskId]: {
              ...task,
              permissionMode: nextMode
            }
          }
        };
      });
      if (helpOpen) {
        setHelpOpen(false);
      }
      return;
    }

    // Compute the next mode without triggering side effects first
    logForDebugging(`[auto-mode] handleCycleMode: currentMode=${toolPermissionContext.mode} isAutoModeAvailable=${toolPermissionContext.isAutoModeAvailable} showAutoModeOptIn=${showAutoModeOptIn} timeoutPending=${!!autoModeOptInTimeoutRef.current}`);
    const nextMode = getNextPermissionMode(toolPermissionContext, teamContext);

    // Check if user is entering auto mode for the first time. Gated on the
    // persistent settings flag (hasAutoModeOptIn) rather than the broader
    // hasAutoModeOptInAnySource so that --enable-auto-mode users still see
    // the warning dialog once — the CLI flag should grant carousel access,
    // not bypass the safety text.
    let isEnteringAutoModeFirstTime = false;
    if (feature('TRANSCRIPT_CLASSIFIER')) {
      isEnteringAutoModeFirstTime = nextMode === 'auto' && toolPermissionContext.mode !== 'auto' && !hasAutoModeOptIn() && !viewingAgentTaskId; // Only show for primary agent, not subagents
    }
    if (feature('TRANSCRIPT_CLASSIFIER')) {
      if (isEnteringAutoModeFirstTime) {
        // Store previous mode so we can revert if user declines
        setPreviousModeBeforeAuto(toolPermissionContext.mode);

        // Only update the UI mode label — do NOT call transitionPermissionMode
        // or cyclePermissionMode yet; we haven't confirmed with the user.
        setAppState(prev => ({
          ...prev,
          toolPermissionContext: {
            ...prev.toolPermissionContext,
            mode: 'auto'
          }
        }));
        setToolPermissionContext({
          ...toolPermissionContext,
          mode: 'auto'
        });

        // Show opt-in dialog after 400ms debounce
        if (autoModeOptInTimeoutRef.current) {
          clearTimeout(autoModeOptInTimeoutRef.current);
        }
        autoModeOptInTimeoutRef.current = setTimeout((setShowAutoModeOptIn, autoModeOptInTimeoutRef) => {
          setShowAutoModeOptIn(true);
          autoModeOptInTimeoutRef.current = null;
        }, 400, setShowAutoModeOptIn, autoModeOptInTimeoutRef);
        if (helpOpen) {
          setHelpOpen(false);
        }
        return;
      }
    }

    // Dismiss auto mode opt-in dialog if showing or pending (user is cycling away).
    // Do NOT revert to previousModeBeforeAuto here — shift+tab means "advance the
    // carousel", not "decline". Reverting causes a ping-pong loop: auto reverts to
    // the prior mode, whose next mode is auto again, forever.
    // The dialog's own decline button (handleAutoModeOptInDecline) handles revert.
    if (feature('TRANSCRIPT_CLASSIFIER')) {
      if (showAutoModeOptIn || autoModeOptInTimeoutRef.current) {
        if (showAutoModeOptIn) {
          logEvent('tengu_auto_mode_opt_in_dialog_decline', {});
        }
        setShowAutoModeOptIn(false);
        if (autoModeOptInTimeoutRef.current) {
          clearTimeout(autoModeOptInTimeoutRef.current);
          autoModeOptInTimeoutRef.current = null;
        }
        setPreviousModeBeforeAuto(null);
        // Fall through — mode is 'auto', cyclePermissionMode below goes to 'default'.
      }
    }

    // Now that we know this is NOT the first-time auto mode path,
    // call cyclePermissionMode to apply side effects (e.g. strip
    // dangerous permissions, activate classifier)
    const {
      context: preparedContext
    } = cyclePermissionMode(toolPermissionContext, teamContext);
    logEvent('tengu_mode_cycle', {
      to: nextMode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
    });

    // Track when user enters plan mode
    if (nextMode === 'plan') {
      saveGlobalConfig(current => ({
        ...current,
        lastPlanModeUse: Date.now()
      }));
    }

    // Set the mode via setAppState directly because setToolPermissionContext
    // intentionally preserves the existing mode (to prevent coordinator mode
    // corruption from workers). Then call setToolPermissionContext to trigger
    // recheck of queued permission prompts.
    setAppState(prev => ({
      ...prev,
      toolPermissionContext: {
        ...preparedContext,
        mode: nextMode
      }
    }));
    setToolPermissionContext({
      ...preparedContext,
      mode: nextMode
    });

    // If this is a teammate, update config.json so team lead sees the change
    syncTeammateMode(nextMode, teamContext?.teamName);

    // Close help tips if they're open when mode is cycled
    if (helpOpen) {
      setHelpOpen(false);
    }
  }, [toolPermissionContext, teamContext, viewingAgentTaskId, viewedTeammate, setAppState, setToolPermissionContext, helpOpen, showAutoModeOptIn]);

  // Handler for auto mode opt-in dialog acceptance
  const handleAutoModeOptInAccept = useCallback(() => {
    if (feature('TRANSCRIPT_CLASSIFIER')) {
      setShowAutoModeOptIn(false);
      setPreviousModeBeforeAuto(null);

      // Now that the user accepted, apply the full transition: activate the
      // auto mode backend (classifier, beta headers) and strip dangerous
      // permissions (e.g. Bash(*) always-allow rules).
      const strippedContext = transitionPermissionMode(previousModeBeforeAuto ?? toolPermissionContext.mode, 'auto', toolPermissionContext);
      setAppState(prev => ({
        ...prev,
        toolPermissionContext: {
          ...strippedContext,
          mode: 'auto'
        }
      }));
      setToolPermissionContext({
        ...strippedContext,
        mode: 'auto'
      });

      // Close help tips if they're open when auto mode is enabled
      if (helpOpen) {
        setHelpOpen(false);
      }
    }
  }, [helpOpen, setHelpOpen, previousModeBeforeAuto, toolPermissionContext, setAppState, setToolPermissionContext]);

  // Handler for auto mode opt-in dialog decline
  const handleAutoModeOptInDecline = useCallback(() => {
    if (feature('TRANSCRIPT_CLASSIFIER')) {
      logForDebugging(`[auto-mode] handleAutoModeOptInDecline: reverting to ${previousModeBeforeAuto}, setting isAutoModeAvailable=false`);
      setShowAutoModeOptIn(false);
      if (autoModeOptInTimeoutRef.current) {
        clearTimeout(autoModeOptInTimeoutRef.current);
        autoModeOptInTimeoutRef.current = null;
      }

      // Revert to previous mode and remove auto from the carousel
      // for the rest of this session
      if (previousModeBeforeAuto) {
        setAutoModeActive(false);
        setAppState(prev => ({
          ...prev,
          toolPermissionContext: {
            ...prev.toolPermissionContext,
            mode: previousModeBeforeAuto,
            isAutoModeAvailable: false
          }
        }));
        setToolPermissionContext({
          ...toolPermissionContext,
          mode: previousModeBeforeAuto,
          isAutoModeAvailable: false
        });
        setPreviousModeBeforeAuto(null);
      }
    }
  }, [previousModeBeforeAuto, toolPermissionContext, setAppState, setToolPermissionContext]);

  // Handler for chat:imagePaste - paste image from clipboard
  const handleImagePaste = useCallback(() => {
    void getImageFromClipboard()
      .then(imageData => {
        if (imageData) {
          onImagePaste(
            imageData.base64,
            imageData.mediaType,
            undefined,
            imageData.dimensions,
          );
        } else {
          const shortcutDisplay = getShortcutDisplay('chat:imagePaste', 'Chat', 'ctrl+v');
          const message = env.isSSH() ? "No image found in clipboard. You're SSH'd; try scp?" : `No image found in clipboard. Use ${shortcutDisplay} to paste images.`;
          addNotification({
            key: 'no-image-in-clipboard',
            text: message,
            priority: 'immediate',
            timeoutMs: 1000
          });
        }
      })
      .catch(err => {
        if (err instanceof Error) {
          logError(err);
        }
        addNotification({
          key: 'image-paste-error',
          text: errorMessage(err),
          color: 'error',
          priority: 'immediate',
          timeoutMs: 5000
        });
      });
  }, [addNotification, onImagePaste]);

  // Register chat:submit handler directly in the handler registry (not via
  // useKeybindings) so that only the ChordInterceptor can invoke it for chord
  // completions (e.g., "ctrl+e s"). The default Enter binding for submit is
  // handled by TextInput directly (via onSubmit prop) and useTypeahead (for
  // autocomplete acceptance). Using useKeybindings would cause
  // stopImmediatePropagation on Enter, blocking autocomplete from seeing the key.
  const keybindingContext = useOptionalKeybindingContext();
  useEffect(() => {
    if (!keybindingContext || isModalOverlayActive) return;
    return keybindingContext.registerHandler({
      action: 'chat:submit',
      context: 'Chat',
      handler: () => {
        void onSubmit(input);
      }
    });
  }, [keybindingContext, isModalOverlayActive, onSubmit, input]);

  // Chat context keybindings for editing shortcuts
  // Note: history:previous/history:next are NOT handled here. They are passed as
  // onHistoryUp/onHistoryDown props to TextInput, so that useTextInput's
  // upOrHistoryUp/downOrHistoryDown can try cursor movement first and only
  // fall through to history when the cursor can't move further.
  const chatHandlers = useMemo(() => ({
    'chat:undo': handleUndo,
    'chat:newline': handleNewline,
    'chat:externalEditor': handleExternalEditor,
    'chat:stash': handleStash,
    'chat:modelPicker': handleModelPicker,
    'chat:thinkingToggle': handleThinkingToggle,
    'chat:cycleMode': handleCycleMode,
    'chat:imagePaste': handleImagePaste
  }), [handleUndo, handleNewline, handleExternalEditor, handleStash, handleModelPicker, handleThinkingToggle, handleCycleMode, handleImagePaste]);
  useKeybindings(chatHandlers, {
    context: 'Chat',
    isActive: !isModalOverlayActive
  });

  // Shift+↑ enters message-actions cursor. Separate isActive so ctrl+r search
  // doesn't leave stale isSearchingHistory on cursor-exit remount.
  useKeybinding('chat:messageActions', () => onMessageActionsEnter?.(), {
    context: 'Chat',
    isActive: !isModalOverlayActive && !isSearchingHistory
  });

  // Fast mode keybinding is only active when fast mode is enabled and available
  useKeybinding('chat:fastMode', handleFastModePicker, {
    context: 'Chat',
    isActive: !isModalOverlayActive && isFastModeEnabled() && isFastModeAvailable()
  });

  // Handle help:dismiss keybinding (ESC closes help menu)
  // This is registered separately from Chat context so it has priority over
  // CancelRequestHandler when help menu is open
  useKeybinding('help:dismiss', () => {
    setHelpOpen(false);
  }, {
    context: 'Help',
    isActive: helpOpen
  });

  // Quick Open / Global Search. Hook calls are unconditional (Rules of Hooks);
  // the handler body is feature()-gated so the setState calls and component
  // references get tree-shaken in external builds.
  const quickSearchActive = feature('QUICK_SEARCH') ? !isModalOverlayActive : false;
  useKeybinding('app:quickOpen', () => {
    if (feature('QUICK_SEARCH')) {
      setShowQuickOpen(true);
      setHelpOpen(false);
    }
  }, {
    context: 'Global',
    isActive: quickSearchActive
  });
  useKeybinding('app:globalSearch', () => {
    if (feature('QUICK_SEARCH')) {
      setShowGlobalSearch(true);
      setHelpOpen(false);
    }
  }, {
    context: 'Global',
    isActive: quickSearchActive
  });
  useKeybinding('history:search', () => {
    if (feature('HISTORY_PICKER')) {
      setShowHistoryPicker(true);
      setHelpOpen(false);
    }
  }, {
    context: 'Global',
    isActive: feature('HISTORY_PICKER') ? !isModalOverlayActive : false
  });

  // Handle Ctrl+C to abort speculation when idle (not loading)
  // CancelRequestHandler only handles Ctrl+C during active tasks
  useKeybinding('app:interrupt', () => {
    abortSpeculation(setAppState);
  }, {
    context: 'Global',
    isActive: !isLoading && speculation.status === 'active'
  });

  // Footer indicator navigation keybindings. ↑/↓ live here (not in
  // handleHistoryUp/Down) because TextInput focus=false when a pill is
  // selected — its useInput is inactive, so this is the only path.
  useKeybindings({
    'footer:up': () => {
      navigateFooter(-1, true);
    },
    'footer:down': () => {
      if (tasksSelected && !isTeammateMode) {
        setShowBashesDialog(true);
        selectFooterItem(null);
        return;
      }
      navigateFooter(1);
    },
    'footer:next': () => {
      // Teammate mode: ←/→ cycles within the team member list
      if (tasksSelected && isTeammateMode) {
        const totalAgents = 1 + inProcessTeammates.length;
        setTeammateFooterIndex(prev => (prev + 1) % totalAgents);
        return;
      }
      navigateFooter(1);
    },
    'footer:previous': () => {
      if (tasksSelected && isTeammateMode) {
        const totalAgents = 1 + inProcessTeammates.length;
        setTeammateFooterIndex(prev => (prev - 1 + totalAgents) % totalAgents);
        return;
      }
      navigateFooter(-1);
    },
    'footer:openSelected': () => {
      if (viewSelectionMode === 'selecting-agent') {
        return;
      }
      switch (footerItemSelected) {
        case 'companion':
          if (feature('BUDDY')) {
            selectFooterItem(null);
            void onSubmit('/buddy');
          }
          break;
        case 'tasks':
          if (isTeammateMode) {
            // Enter switches to the selected agent's view
            if (teammateFooterIndex === 0) {
              exitTeammateView(setAppState);
            } else {
              const teammate = inProcessTeammates[teammateFooterIndex - 1];
              if (teammate) enterTeammateView(teammate.id, setAppState);
            }
          } else if (coordinatorTaskIndex === 0 && coordinatorTaskCount > 0) {
            exitTeammateView(setAppState);
          } else {
            const selectedTaskId = getVisibleAgentTasks(tasks)[coordinatorTaskIndex - 1]?.id;
            if (selectedTaskId) {
              enterTeammateView(selectedTaskId, setAppState);
            } else {
              setShowBashesDialog(true);
              selectFooterItem(null);
            }
          }
          break;
        case 'tmux':
          break;
        case 'bagel':
          break;
        case 'teams':
          setShowTeamsDialog(true);
          selectFooterItem(null);
          break;
        case 'bridge':
          setShowBridgeDialog(true);
          selectFooterItem(null);
          break;
      }
    },
    'footer:clearSelection': () => {
      selectFooterItem(null);
    },
    'footer:close': () => {
      if (tasksSelected && coordinatorTaskIndex >= 1) {
        const task = getVisibleAgentTasks(tasks)[coordinatorTaskIndex - 1];
        if (!task) return false;
        // When the selected row IS the viewed agent, 'x' types into the
        // steering input. Any other row — dismiss it.
        if (viewSelectionMode === 'viewing-agent' && task.id === viewingAgentTaskId) {
          onChange(input.slice(0, cursorOffset) + 'x' + input.slice(cursorOffset));
          setCursorOffset(cursorOffset + 1);
          return;
        }
        stopOrDismissAgent(task.id, setAppState);
        if (task.status !== 'running') {
          setCoordinatorTaskIndex(i => Math.max(minCoordinatorIndex, i - 1));
        }
        return;
      }
      // Not handled — let 'x' fall through to type-to-exit
      return false;
    }
  }, {
    context: 'Footer',
    isActive: !!footerItemSelected && !isModalOverlayActive
  });
  useInput((char, key) => {
    // Skip all input handling when a full-screen dialog is open. These dialogs
    // render via early return, but hooks run unconditionally — so without this
    // guard, Escape inside a dialog leaks to the double-press message-selector.
    if (showTeamsDialog || showQuickOpen || showGlobalSearch || showHistoryPicker) {
      return;
    }

    // Detect failed Alt shortcuts on macOS (Option key produces special characters)
    if (getPlatform() === 'macos' && isMacosOptionChar(char)) {
      const shortcut = MACOS_OPTION_SPECIAL_CHARS[char];
      const terminalName = getNativeCSIuTerminalDisplayName();
      const jsx = terminalName ? <Text dimColor>
          To enable {shortcut}, set <Text bold>Option as Meta</Text> in{' '}
          {terminalName} preferences (⌘,)
        </Text> : <Text dimColor>To enable {shortcut}, run /terminal-setup</Text>;
      addNotification({
        key: 'option-meta-hint',
        jsx,
        priority: 'immediate',
        timeoutMs: 5000
      });
      // Don't return - let the character be typed so user sees the issue
    }

    // Footer navigation is handled via useKeybindings above (Footer context)

    // NOTE: ctrl+_, ctrl+g, ctrl+s are handled via Chat context keybindings above

    // Type-to-exit footer: printable chars while a pill is selected refocus
    // the input and type the char. Nav keys are captured by useKeybindings
    // above, so anything reaching here is genuinely not a footer action.
    // onChange clears footerSelection, so no explicit deselect.
    if (footerItemSelected && char && !key.ctrl && !key.meta && !key.escape && !key.return) {
      onChange(input.slice(0, cursorOffset) + char + input.slice(cursorOffset));
      setCursorOffset(cursorOffset + char.length);
      return;
    }

    // Exit special modes when backspace/escape/delete/ctrl+u is pressed at cursor position 0
    if (cursorOffset === 0 && (key.escape || key.backspace || key.delete || key.ctrl && char === 'u')) {
      onModeChange('prompt');
      setHelpOpen(false);
    }

    // Exit help mode when backspace is pressed and input is empty
    if (helpOpen && input === '' && (key.backspace || key.delete)) {
      setHelpOpen(false);
    }

    // esc is a little overloaded:
    // - when we're loading a response, it's used to cancel the request
    // - otherwise, it's used to show the message selector
    // - when double pressed, it's used to clear the input
    // - when input is empty, pop from command queue

    // Handle ESC key press
    if (key.escape) {
      // Abort active speculation
      if (speculation.status === 'active') {
        abortSpeculation(setAppState);
        return;
      }

      // Dismiss side question response if visible
      if (isSideQuestionVisible && onDismissSideQuestion) {
        onDismissSideQuestion();
        return;
      }

      // Close help menu if open
      if (helpOpen) {
        setHelpOpen(false);
        return;
      }

      // Footer selection clearing is now handled via Footer context keybindings
      // (footer:clearSelection action bound to escape)
      // If a footer item is selected, let the Footer keybinding handle it
      if (footerItemSelected) {
        return;
      }

      // If there's an editable queued command, move it to the input for editing when ESC is pressed
      const hasEditableCommand = queuedCommands.some(isQueuedCommandEditable);
      if (hasEditableCommand) {
        void popAllCommandsFromQueue();
        return;
      }
      if (messages.length > 0 && !input && !isLoading) {
        doublePressEscFromEmpty();
      }
    }
    if (key.return && helpOpen) {
      setHelpOpen(false);
    }
  });
  const swarmBanner = useSwarmBanner();
  const fastModeCooldown = isFastModeEnabled() ? isFastModeCooldown() : false;
  const showFastIcon = isFastModeEnabled() ? isFastMode && (isFastModeAvailable() || fastModeCooldown) : false;
  const showFastIconHint = useShowFastIconHint(showFastIcon ?? false);

  // Show effort notification on startup and when effort changes.
  // Suppressed in brief/assistant mode — the value reflects the local
  // client's effort, not the connected agent's.
  const effortNotificationText = briefOwnsGap ? undefined : getEffortNotificationText(effortValue, mainLoopModel);
  useEffect(() => {
    if (!effortNotificationText) {
      removeNotification('effort-level');
      return;
    }
    addNotification({
      key: 'effort-level',
      text: effortNotificationText,
      priority: 'high',
      timeoutMs: 12_000
    });
  }, [effortNotificationText, addNotification, removeNotification]);
  useBuddyNotification();
  const companionSpeaking = feature('BUDDY') ?
  // biome-ignore lint/correctness/useHookAtTopLevel: feature() is a compile-time constant
  useAppState(s => s.companionReaction !== undefined) : false;
  const {
    columns,
    rows
  } = useTerminalSize();
  const textInputColumns = columns - 3 - companionReservedColumns(columns, companionSpeaking);

  // POC: click-to-position-cursor. Mouse tracking is only enabled inside
  // <AlternateScreen>, so this is dormant in the normal main-screen REPL.
  // localCol/localRow are relative to the onClick Box's top-left; the Box
  // tightly wraps the text input so they map directly to (column, line)
  // in the Cursor wrap model. MeasuredText.getOffsetFromPosition handles
  // wide chars, wrapped lines, and clamps past-end clicks to line end.
  const maxVisibleLines = isFullscreenEnvEnabled() ? Math.max(MIN_INPUT_VIEWPORT_LINES, Math.floor(rows / 2) - PROMPT_FOOTER_LINES) : undefined;
  const handleInputClick = useCallback((e: ClickEvent) => {
    // During history search the displayed text is historyMatch, not
    // input, and showCursor is false anyway — skip rather than
    // compute an offset against the wrong string.
    if (!input || isSearchingHistory) return;
    const c = Cursor.fromText(input, textInputColumns, cursorOffset);
    const viewportStart = c.getViewportStartLine(maxVisibleLines);
    const offset = c.measuredText.getOffsetFromPosition({
      line: e.localRow + viewportStart,
      column: e.localCol
    });
    setCursorOffset(offset);
  }, [input, textInputColumns, isSearchingHistory, cursorOffset, maxVisibleLines]);
  const handleOpenTasksDialog = useCallback((taskId?: string) => setShowBashesDialog(taskId ?? true), [setShowBashesDialog]);
  const placeholder = showPromptSuggestion && promptSuggestion ? promptSuggestion : defaultPlaceholder;

  // Calculate if input has multiple lines
  const isInputWrapped = useMemo(() => input.includes('\n'), [input]);

  // Memoized callbacks for model picker to prevent re-renders when unrelated
  // state (like notifications) changes. This prevents the inline model picker
  // from visually "jumping" when notifications arrive.
  const handleModelSelect = useCallback((model: string | null, _effort: EffortLevel | undefined) => {
    let wasFastModeDisabled = false;
    setAppState(prev => {
      wasFastModeDisabled = isFastModeEnabled() && !isFastModeSupportedByModel(model) && !!prev.fastMode;
      return {
        ...prev,
        mainLoopModel: model,
        mainLoopModelForSession: null,
        // Turn off fast mode if switching to a model that doesn't support it
        ...(wasFastModeDisabled && {
          fastMode: false
        })
      };
    });
    setShowModelPicker(false);
    const effectiveFastMode = (isFastMode ?? false) && !wasFastModeDisabled;
    let message = `Model set to ${modelDisplayString(model)}`;
    if (isBilledAsExtraUsage(model, effectiveFastMode, isOpus1mMergeEnabled())) {
      message += ' · Billed as extra usage';
    }
    if (wasFastModeDisabled) {
      message += ' · Fast mode OFF';
    }
    addNotification({
      key: 'model-switched',
      jsx: <Text>{message}</Text>,
      priority: 'immediate',
      timeoutMs: 3000
    });
    logEvent('tengu_model_picker_hotkey', {
      model: model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
    });
  }, [setAppState, addNotification, isFastMode]);
  const handleModelCancel = useCallback(() => {
    setShowModelPicker(false);
  }, []);

  // Memoize the model picker element to prevent unnecessary re-renders
  // when AppState changes for unrelated reasons (e.g., notifications arriving)
  const modelPickerElement = useMemo(() => {
    if (!showModelPicker) return null;
    return <Box flexDirection="column" marginTop={1}>
        <ModelPicker initial={mainLoopModel_} sessionModel={mainLoopModelForSession} onSelect={handleModelSelect} onCancel={handleModelCancel} isStandaloneCommand showFastModeNotice={isFastModeEnabled() && isFastMode && isFastModeSupportedByModel(mainLoopModel_) && isFastModeAvailable()} />
      </Box>;
  }, [showModelPicker, mainLoopModel_, mainLoopModelForSession, handleModelSelect, handleModelCancel]);
  const handleFastModeSelect = useCallback((result?: string) => {
    setShowFastModePicker(false);
    if (result) {
      addNotification({
        key: 'fast-mode-toggled',
        jsx: <Text>{result}</Text>,
        priority: 'immediate',
        timeoutMs: 3000
      });
    }
  }, [addNotification]);

  // Memoize the fast mode picker element
  const fastModePickerElement = useMemo(() => {
    if (!showFastModePicker) return null;
    return <Box flexDirection="column" marginTop={1}>
        <FastModePicker onDone={handleFastModeSelect} unavailableReason={getFastModeUnavailableReason()} />
      </Box>;
  }, [showFastModePicker, handleFastModeSelect]);

  // Memoized callbacks for thinking toggle
  const handleThinkingSelect = useCallback((enabled: boolean) => {
    setAppState(prev => ({
      ...prev,
      thinkingEnabled: enabled
    }));
    setShowThinkingToggle(false);
    logEvent('tengu_thinking_toggled_hotkey', {
      enabled
    });
    addNotification({
      key: 'thinking-toggled-hotkey',
      jsx: <Text color={enabled ? 'suggestion' : undefined} dimColor={!enabled}>
            Thinking {enabled ? 'on' : 'off'}
          </Text>,
      priority: 'immediate',
      timeoutMs: 3000
    });
  }, [setAppState, addNotification]);
  const handleThinkingCancel = useCallback(() => {
    setShowThinkingToggle(false);
  }, []);

  // Memoize the thinking toggle element
  const thinkingToggleElement = useMemo(() => {
    if (!showThinkingToggle) return null;
    return <Box flexDirection="column" marginTop={1}>
        <ThinkingToggle currentValue={thinkingEnabled ?? true} onSelect={handleThinkingSelect} onCancel={handleThinkingCancel} isMidConversation={messages.some(m => m.type === 'assistant')} />
      </Box>;
  }, [showThinkingToggle, thinkingEnabled, handleThinkingSelect, handleThinkingCancel, messages.length]);

  // Portal dialog to DialogOverlay in fullscreen so it escapes the bottom
  // slot's overflowY:hidden clip (same pattern as SuggestionsOverlay).
  // Must be called before early returns below to satisfy rules-of-hooks.
  // Memoized so the portal useEffect doesn't churn on every PromptInput render.
  const autoModeOptInDialog = useMemo(() => feature('TRANSCRIPT_CLASSIFIER') && showAutoModeOptIn ? <AutoModeOptInDialog onAccept={handleAutoModeOptInAccept} onDecline={handleAutoModeOptInDecline} /> : null, [showAutoModeOptIn, handleAutoModeOptInAccept, handleAutoModeOptInDecline]);
  useSetPromptOverlayDialog(isFullscreenEnvEnabled() ? autoModeOptInDialog : null);
  if (showBashesDialog) {
    return <BackgroundTasksDialog onDone={() => setShowBashesDialog(false)} toolUseContext={getToolUseContext(messages, [], new AbortController(), mainLoopModel)} initialDetailTaskId={typeof showBashesDialog === 'string' ? showBashesDialog : undefined} />;
  }
  if (isAgentSwarmsEnabled() && showTeamsDialog) {
    return <TeamsDialog initialTeams={cachedTeams} onDone={() => {
      setShowTeamsDialog(false);
    }} />;
  }
  if (feature('QUICK_SEARCH')) {
    const insertWithSpacing = (text: string) => {
      const cursorChar = input[cursorOffset - 1] ?? ' ';
      insertTextAtCursor(/\s/.test(cursorChar) ? text : ` ${text}`);
    };
    if (showQuickOpen) {
      return <QuickOpenDialog onDone={() => setShowQuickOpen(false)} onInsert={insertWithSpacing} />;
    }
    if (showGlobalSearch) {
      return <GlobalSearchDialog onDone={() => setShowGlobalSearch(false)} onInsert={insertWithSpacing} />;
    }
  }
  if (feature('HISTORY_PICKER') && showHistoryPicker) {
    return <HistorySearchDialog initialQuery={input} onSelect={entry => {
      const entryMode = getModeFromInput(entry.display);
      const value = getValueFromInput(entry.display);
      onModeChange(entryMode);
      trackAndSetInput(value);
      setPastedContents(entry.pastedContents);
      setCursorOffset(value.length);
      setShowHistoryPicker(false);
    }} onCancel={() => setShowHistoryPicker(false)} />;
  }

  // Show loop mode menu when requested (ant-only, eliminated from external builds)
  if (modelPickerElement) {
    return modelPickerElement;
  }
  if (fastModePickerElement) {
    return fastModePickerElement;
  }
  if (thinkingToggleElement) {
    return thinkingToggleElement;
  }
  if (showBridgeDialog) {
    return <BridgeDialog onDone={() => {
      setShowBridgeDialog(false);
      selectFooterItem(null);
    }} />;
  }
  const baseProps: BaseTextInputProps = {
    multiline: true,
    onSubmit,
    onChange,
    value: historyMatch ? getValueFromInput(typeof historyMatch === 'string' ? historyMatch : historyMatch.display) : input,
    // History navigation is handled via TextInput props (onHistoryUp/onHistoryDown),
    // NOT via useKeybindings. This allows useTextInput's upOrHistoryUp/downOrHistoryDown
    // to try cursor movement first and only fall through to history navigation when the
    // cursor can't move further (important for wrapped text and multi-line input).
    onHistoryUp: handleHistoryUp,
    onHistoryDown: handleHistoryDown,
    onHistoryReset: resetHistory,
    placeholder,
    onExit,
    onExitMessage: (show, key) => setExitMessage({
      show,
      key
    }),
    onImagePaste,
    columns: textInputColumns,
    maxVisibleLines,
    disableCursorMovementForUpDownKeys: suggestions.length > 0 || !!footerItemSelected,
    disableEscapeDoublePress: suggestions.length > 0,
    cursorOffset,
    onChangeCursorOffset: setCursorOffset,
    onPaste: onTextPaste,
    onIsPastingChange: setIsPasting,
    focus: !isSearchingHistory && !isModalOverlayActive && !footerItemSelected,
    showCursor: !footerItemSelected && !isSearchingHistory && !cursorAtImageChip,
    argumentHint: commandArgumentHint,
    onUndo: canUndo ? () => {
      const previousState = undo();
      if (previousState) {
        trackAndSetInput(previousState.text);
        setCursorOffset(previousState.cursorOffset);
        setPastedContents(previousState.pastedContents);
      }
    } : undefined,
    highlights: combinedHighlights,
    inlineGhostText,
    inputFilter: lazySpaceInputFilter
  };
  const getBorderColor = (): keyof Theme => {
    const modeColors: Record<string, keyof Theme> = {
      bash: 'bashBorder'
    };

    // Mode colors take priority, then teammate color, then default
    if (modeColors[mode]) {
      return modeColors[mode];
    }

    // In-process teammates run headless - don't apply teammate colors to leader UI
    if (isInProcessTeammate()) {
      return 'promptBorder';
    }

    // Check for teammate color from environment
    const teammateColorName = getTeammateColor();
    if (teammateColorName && AGENT_COLORS.includes(teammateColorName as AgentColorName)) {
      return AGENT_COLOR_TO_THEME_COLOR[teammateColorName as AgentColorName];
    }
    return 'promptBorder';
  };
  if (isExternalEditorActive) {
    return <Box flexDirection="row" alignItems="center" justifyContent="center" borderColor={getBorderColor()} borderStyle="round" borderLeft={false} borderRight={false} borderBottom width="100%">
        <Text dimColor italic>
          Save and close editor to continue...
        </Text>
      </Box>;
  }
  const textInputElement = isVimModeEnabled() ? <VimTextInput {...baseProps} initialMode={vimMode} onModeChange={setVimMode} /> : <TextInput {...baseProps} />;
  return <Box flexDirection="column" marginTop={briefOwnsGap ? 0 : 1}>
      {!isFullscreenEnvEnabled() && <PromptInputQueuedCommands />}
      {hasSuppressedDialogs && <Box marginTop={1} marginLeft={2}>
          <Text dimColor>Waiting for permission…</Text>
        </Box>}
      <PromptInputStashNotice hasStash={stashedPrompt !== undefined} />
      {swarmBanner ? <>
          <Text color={swarmBanner.bgColor}>
            {swarmBanner.text ? <>
                {'─'.repeat(Math.max(0, columns - stringWidth(swarmBanner.text) - 4))}
                <Text backgroundColor={swarmBanner.bgColor} color="inverseText">
                  {' '}
                  {swarmBanner.text}{' '}
                </Text>
                {'──'}
              </> : '─'.repeat(columns)}
          </Text>
          <Box flexDirection="row" width="100%">
            <PromptInputModeIndicator mode={mode} isLoading={isLoading} viewingAgentName={viewingAgentName} viewingAgentColor={viewingAgentColor} />
            <Box flexGrow={1} flexShrink={1} onClick={handleInputClick}>
              {textInputElement}
            </Box>
          </Box>
          <Text color={swarmBanner.bgColor}>{'─'.repeat(columns)}</Text>
        </> : <Box flexDirection="row" alignItems="flex-start" justifyContent="flex-start" borderColor={getBorderColor()} borderStyle="round" borderLeft={false} borderRight={false} borderBottom width="100%" borderText={buildBorderText(showFastIcon ?? false, showFastIconHint, fastModeCooldown)}>
          <PromptInputModeIndicator mode={mode} isLoading={isLoading} viewingAgentName={viewingAgentName} viewingAgentColor={viewingAgentColor} />
          <Box flexGrow={1} flexShrink={1} onClick={handleInputClick}>
            {textInputElement}
          </Box>
        </Box>}
      <PromptInputFooter apiKeyStatus={apiKeyStatus} debug={debug} exitMessage={exitMessage} vimMode={isVimModeEnabled() ? vimMode : undefined} mode={mode} autoUpdaterResult={autoUpdaterResult} isAutoUpdating={isAutoUpdating} verbose={verbose} onAutoUpdaterResult={onAutoUpdaterResult} onChangeIsUpdating={setIsAutoUpdating} suggestions={suggestions} selectedSuggestion={selectedSuggestion} maxColumnWidth={maxColumnWidth} toolPermissionContext={effectiveToolPermissionContext} helpOpen={helpOpen} suppressHint={input.length > 0} isLoading={isLoading} tasksSelected={tasksSelected} teamsSelected={teamsSelected} bridgeSelected={bridgeSelected} tmuxSelected={tmuxSelected} teammateFooterIndex={teammateFooterIndex} ideSelection={ideSelection} mcpClients={mcpClients} isPasting={isPasting} isInputWrapped={isInputWrapped} messages={messages} isSearching={isSearchingHistory} historyQuery={historyQuery} setHistoryQuery={setHistoryQuery} historyFailedMatch={historyFailedMatch} onOpenTasksDialog={isFullscreenEnvEnabled() ? handleOpenTasksDialog : undefined} />
      {isFullscreenEnvEnabled() ? null : autoModeOptInDialog}
      {isFullscreenEnvEnabled() ?
    // position=absolute takes zero layout height so the spinner
    // doesn't shift when a notification appears/disappears. Yoga
    // anchors absolute children at the parent's content-box origin;
    // marginTop=-1 pulls it into the marginTop=1 gap row above the
    // prompt border. In brief mode there is no such gap (briefOwnsGap
    // strips our marginTop) and BriefSpinner sits flush against the
    // border — marginTop=-2 skips over the spinner content into
    // BriefSpinner's own marginTop=1 blank row. height=1 +
    // overflow=hidden clips multi-line notifications to a single row.
    // flex-end anchors the bottom line so the visible row is always
    // the most recent. Suppressed while the slash overlay or
    // auto-mode opt-in dialog is up by height=0 (NOT unmount) — this
    // Box renders later in tree order so it would paint over their
    // bottom row. Keeping Notifications mounted prevents AutoUpdater's
    // initial-check effect from re-firing on every slash-completion
    // toggle (PR#22413).
    <Box position="absolute" marginTop={briefOwnsGap ? -2 : -1} height={suggestions.length === 0 && !showAutoModeOptIn ? 1 : 0} width="100%" paddingLeft={2} paddingRight={1} flexDirection="column" justifyContent="flex-end" overflow="hidden">
          <Notifications apiKeyStatus={apiKeyStatus} autoUpdaterResult={autoUpdaterResult} debug={debug} isAutoUpdating={isAutoUpdating} verbose={verbose} messages={messages} onAutoUpdaterResult={onAutoUpdaterResult} onChangeIsUpdating={setIsAutoUpdating} ideSelection={ideSelection} mcpClients={mcpClients} isInputWrapped={isInputWrapped} />
        </Box> : null}
    </Box>;
}

/**
 * Compute the initial paste ID by finding the max ID used in existing messages.
 * This handles --continue/--resume scenarios where we need to avoid ID collisions.
 */
function getInitialPasteId(messages: Message[]): number {
  let maxId = 0;
  for (const message of messages) {
    if (message.type === 'user') {
      // Check image paste IDs
      if (message.imagePasteIds) {
        for (const id of message.imagePasteIds) {
          if (id > maxId) maxId = id;
        }
      }
      // Check text paste references in message content
      if (Array.isArray(message.message.content)) {
        for (const block of message.message.content) {
          if (block.type === 'text') {
            const refs = parseReferences(block.text);
            for (const ref of refs) {
              if (ref.id > maxId) maxId = ref.id;
            }
          }
        }
      }
    }
  }
  return maxId + 1;
}
function buildBorderText(showFastIcon: boolean, showFastIconHint: boolean, fastModeCooldown: boolean): BorderTextOptions | undefined {
  if (!showFastIcon) return undefined;
  const fastSeg = showFastIconHint ? `${getFastIconString(true, fastModeCooldown)} ${chalk.dim('/fast')}` : getFastIconString(true, fastModeCooldown);
  return {
    content: ` ${fastSeg} `,
    position: 'top',
    align: 'end',
    offset: 0
  };
}
export default React.memo(PromptInput);
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJmZWF0dXJlIiwiY2hhbGsiLCJwYXRoIiwiUmVhY3QiLCJ1c2VDYWxsYmFjayIsInVzZUVmZmVjdCIsInVzZU1lbW8iLCJ1c2VSZWYiLCJ1c2VTdGF0ZSIsInVzZVN5bmNFeHRlcm5hbFN0b3JlIiwidXNlTm90aWZpY2F0aW9ucyIsInVzZUNvbW1hbmRRdWV1ZSIsIklERUF0TWVudGlvbmVkIiwidXNlSWRlQXRNZW50aW9uZWQiLCJBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTIiwibG9nRXZlbnQiLCJBcHBTdGF0ZSIsInVzZUFwcFN0YXRlIiwidXNlQXBwU3RhdGVTdG9yZSIsInVzZVNldEFwcFN0YXRlIiwiRm9vdGVySXRlbSIsImdldEN3ZCIsImlzUXVldWVkQ29tbWFuZEVkaXRhYmxlIiwicG9wQWxsRWRpdGFibGUiLCJzdHJpcEFuc2kiLCJjb21wYW5pb25SZXNlcnZlZENvbHVtbnMiLCJmaW5kQnVkZHlUcmlnZ2VyUG9zaXRpb25zIiwidXNlQnVkZHlOb3RpZmljYXRpb24iLCJGYXN0TW9kZVBpY2tlciIsImlzVWx0cmFyZXZpZXdFbmFibGVkIiwiZ2V0TmF0aXZlQ1NJdVRlcm1pbmFsRGlzcGxheU5hbWUiLCJDb21tYW5kIiwiaGFzQ29tbWFuZCIsInVzZUlzTW9kYWxPdmVybGF5QWN0aXZlIiwidXNlU2V0UHJvbXB0T3ZlcmxheURpYWxvZyIsImZvcm1hdEltYWdlUmVmIiwiZm9ybWF0UGFzdGVkVGV4dFJlZiIsImdldFBhc3RlZFRleHRSZWZOdW1MaW5lcyIsInBhcnNlUmVmZXJlbmNlcyIsIlZlcmlmaWNhdGlvblN0YXR1cyIsIkhpc3RvcnlNb2RlIiwidXNlQXJyb3dLZXlIaXN0b3J5IiwidXNlRG91YmxlUHJlc3MiLCJ1c2VIaXN0b3J5U2VhcmNoIiwiSURFU2VsZWN0aW9uIiwidXNlSW5wdXRCdWZmZXIiLCJ1c2VNYWluTG9vcE1vZGVsIiwidXNlUHJvbXB0U3VnZ2VzdGlvbiIsInVzZVRlcm1pbmFsU2l6ZSIsInVzZVR5cGVhaGVhZCIsIkJvcmRlclRleHRPcHRpb25zIiwic3RyaW5nV2lkdGgiLCJCb3giLCJDbGlja0V2ZW50IiwiS2V5IiwiVGV4dCIsInVzZUlucHV0IiwidXNlT3B0aW9uYWxLZXliaW5kaW5nQ29udGV4dCIsImdldFNob3J0Y3V0RGlzcGxheSIsInVzZUtleWJpbmRpbmciLCJ1c2VLZXliaW5kaW5ncyIsIk1DUFNlcnZlckNvbm5lY3Rpb24iLCJhYm9ydFByb21wdFN1Z2dlc3Rpb24iLCJsb2dTdWdnZXN0aW9uU3VwcHJlc3NlZCIsIkFjdGl2ZVNwZWN1bGF0aW9uU3RhdGUiLCJhYm9ydFNwZWN1bGF0aW9uIiwiZ2V0QWN0aXZlQWdlbnRGb3JJbnB1dCIsImdldFZpZXdlZFRlYW1tYXRlVGFzayIsImVudGVyVGVhbW1hdGVWaWV3IiwiZXhpdFRlYW1tYXRlVmlldyIsInN0b3BPckRpc21pc3NBZ2VudCIsIlRvb2xQZXJtaXNzaW9uQ29udGV4dCIsImdldFJ1bm5pbmdUZWFtbWF0ZXNTb3J0ZWQiLCJJblByb2Nlc3NUZWFtbWF0ZVRhc2tTdGF0ZSIsImlzUGFuZWxBZ2VudFRhc2siLCJMb2NhbEFnZW50VGFza1N0YXRlIiwiaXNCYWNrZ3JvdW5kVGFzayIsIkFHRU5UX0NPTE9SX1RPX1RIRU1FX0NPTE9SIiwiQUdFTlRfQ09MT1JTIiwiQWdlbnRDb2xvck5hbWUiLCJBZ2VudERlZmluaXRpb24iLCJNZXNzYWdlIiwiUGVybWlzc2lvbk1vZGUiLCJCYXNlVGV4dElucHV0UHJvcHMiLCJQcm9tcHRJbnB1dE1vZGUiLCJWaW1Nb2RlIiwiaXNBZ2VudFN3YXJtc0VuYWJsZWQiLCJjb3VudCIsIkF1dG9VcGRhdGVyUmVzdWx0IiwiQ3Vyc29yIiwiZ2V0R2xvYmFsQ29uZmlnIiwiUGFzdGVkQ29udGVudCIsInNhdmVHbG9iYWxDb25maWciLCJsb2dGb3JEZWJ1Z2dpbmciLCJwYXJzZURpcmVjdE1lbWJlck1lc3NhZ2UiLCJzZW5kRGlyZWN0TWVtYmVyTWVzc2FnZSIsIkVmZm9ydExldmVsIiwiZW52IiwiZXJyb3JNZXNzYWdlIiwiaXNCaWxsZWRBc0V4dHJhVXNhZ2UiLCJnZXRGYXN0TW9kZVVuYXZhaWxhYmxlUmVhc29uIiwiaXNGYXN0TW9kZUF2YWlsYWJsZSIsImlzRmFzdE1vZGVDb29sZG93biIsImlzRmFzdE1vZGVFbmFibGVkIiwiaXNGYXN0TW9kZVN1cHBvcnRlZEJ5TW9kZWwiLCJpc0Z1bGxzY3JlZW5FbnZFbmFibGVkIiwiUHJvbXB0SW5wdXRIZWxwZXJzIiwiZ2V0SW1hZ2VGcm9tQ2xpcGJvYXJkIiwiUEFTVEVfVEhSRVNIT0xEIiwiSW1hZ2VEaW1lbnNpb25zIiwiY2FjaGVJbWFnZVBhdGgiLCJzdG9yZUltYWdlIiwiaXNNYWNvc09wdGlvbkNoYXIiLCJNQUNPU19PUFRJT05fU1BFQ0lBTF9DSEFSUyIsImxvZ0Vycm9yIiwiaXNPcHVzMW1NZXJnZUVuYWJsZWQiLCJtb2RlbERpc3BsYXlTdHJpbmciLCJzZXRBdXRvTW9kZUFjdGl2ZSIsImN5Y2xlUGVybWlzc2lvbk1vZGUiLCJnZXROZXh0UGVybWlzc2lvbk1vZGUiLCJ0cmFuc2l0aW9uUGVybWlzc2lvbk1vZGUiLCJnZXRQbGF0Zm9ybSIsIlByb2Nlc3NVc2VySW5wdXRDb250ZXh0IiwiZWRpdFByb21wdEluRWRpdG9yIiwiaGFzQXV0b01vZGVPcHRJbiIsImZpbmRCdHdUcmlnZ2VyUG9zaXRpb25zIiwiZmluZFNsYXNoQ29tbWFuZFBvc2l0aW9ucyIsImZpbmRTbGFja0NoYW5uZWxQb3NpdGlvbnMiLCJnZXRLbm93bkNoYW5uZWxzVmVyc2lvbiIsImhhc1NsYWNrTWNwU2VydmVyIiwic3Vic2NyaWJlS25vd25DaGFubmVscyIsImlzSW5Qcm9jZXNzRW5hYmxlZCIsInN5bmNUZWFtbWF0ZU1vZGUiLCJUZWFtU3VtbWFyeSIsImdldFRlYW1tYXRlQ29sb3IiLCJpc0luUHJvY2Vzc1RlYW1tYXRlIiwid3JpdGVUb01haWxib3giLCJUZXh0SGlnaGxpZ2h0IiwiVGhlbWUiLCJmaW5kVGhpbmtpbmdUcmlnZ2VyUG9zaXRpb25zIiwiZ2V0UmFpbmJvd0NvbG9yIiwiaXNVbHRyYXRoaW5rRW5hYmxlZCIsImZpbmRUb2tlbkJ1ZGdldFBvc2l0aW9ucyIsImZpbmRVbHRyYXBsYW5UcmlnZ2VyUG9zaXRpb25zIiwiZmluZFVsdHJhcmV2aWV3VHJpZ2dlclBvc2l0aW9ucyIsIkF1dG9Nb2RlT3B0SW5EaWFsb2ciLCJCcmlkZ2VEaWFsb2ciLCJDb25maWd1cmFibGVTaG9ydGN1dEhpbnQiLCJnZXRWaXNpYmxlQWdlbnRUYXNrcyIsInVzZUNvb3JkaW5hdG9yVGFza0NvdW50IiwiZ2V0RWZmb3J0Tm90aWZpY2F0aW9uVGV4dCIsImdldEZhc3RJY29uU3RyaW5nIiwiR2xvYmFsU2VhcmNoRGlhbG9nIiwiSGlzdG9yeVNlYXJjaERpYWxvZyIsIk1vZGVsUGlja2VyIiwiUXVpY2tPcGVuRGlhbG9nIiwiVGV4dElucHV0IiwiVGhpbmtpbmdUb2dnbGUiLCJCYWNrZ3JvdW5kVGFza3NEaWFsb2ciLCJzaG91bGRIaWRlVGFza3NGb290ZXIiLCJUZWFtc0RpYWxvZyIsIlZpbVRleHRJbnB1dCIsImdldE1vZGVGcm9tSW5wdXQiLCJnZXRWYWx1ZUZyb21JbnB1dCIsIkZPT1RFUl9URU1QT1JBUllfU1RBVFVTX1RJTUVPVVQiLCJOb3RpZmljYXRpb25zIiwiUHJvbXB0SW5wdXRGb290ZXIiLCJTdWdnZXN0aW9uSXRlbSIsIlByb21wdElucHV0TW9kZUluZGljYXRvciIsIlByb21wdElucHV0UXVldWVkQ29tbWFuZHMiLCJQcm9tcHRJbnB1dFN0YXNoTm90aWNlIiwidXNlTWF5YmVUcnVuY2F0ZUlucHV0IiwidXNlUHJvbXB0SW5wdXRQbGFjZWhvbGRlciIsInVzZVNob3dGYXN0SWNvbkhpbnQiLCJ1c2VTd2FybUJhbm5lciIsImlzTm9uU3BhY2VQcmludGFibGUiLCJpc1ZpbU1vZGVFbmFibGVkIiwiUHJvcHMiLCJkZWJ1ZyIsImlkZVNlbGVjdGlvbiIsInRvb2xQZXJtaXNzaW9uQ29udGV4dCIsInNldFRvb2xQZXJtaXNzaW9uQ29udGV4dCIsImN0eCIsImFwaUtleVN0YXR1cyIsImNvbW1hbmRzIiwiYWdlbnRzIiwiaXNMb2FkaW5nIiwidmVyYm9zZSIsIm1lc3NhZ2VzIiwib25BdXRvVXBkYXRlclJlc3VsdCIsInJlc3VsdCIsImF1dG9VcGRhdGVyUmVzdWx0IiwiaW5wdXQiLCJvbklucHV0Q2hhbmdlIiwidmFsdWUiLCJtb2RlIiwib25Nb2RlQ2hhbmdlIiwic3Rhc2hlZFByb21wdCIsInRleHQiLCJjdXJzb3JPZmZzZXQiLCJwYXN0ZWRDb250ZW50cyIsIlJlY29yZCIsInNldFN0YXNoZWRQcm9tcHQiLCJzdWJtaXRDb3VudCIsIm9uU2hvd01lc3NhZ2VTZWxlY3RvciIsIm9uTWVzc2FnZUFjdGlvbnNFbnRlciIsIm1jcENsaWVudHMiLCJzZXRQYXN0ZWRDb250ZW50cyIsIkRpc3BhdGNoIiwiU2V0U3RhdGVBY3Rpb24iLCJ2aW1Nb2RlIiwic2V0VmltTW9kZSIsInNob3dCYXNoZXNEaWFsb2ciLCJzZXRTaG93QmFzaGVzRGlhbG9nIiwic2hvdyIsIm9uRXhpdCIsImdldFRvb2xVc2VDb250ZXh0IiwibmV3TWVzc2FnZXMiLCJhYm9ydENvbnRyb2xsZXIiLCJBYm9ydENvbnRyb2xsZXIiLCJtYWluTG9vcE1vZGVsIiwib25TdWJtaXQiLCJoZWxwZXJzIiwic3BlY3VsYXRpb25BY2NlcHQiLCJzdGF0ZSIsInNwZWN1bGF0aW9uU2Vzc2lvblRpbWVTYXZlZE1zIiwic2V0QXBwU3RhdGUiLCJmIiwicHJldiIsIm9wdGlvbnMiLCJmcm9tS2V5YmluZGluZyIsIlByb21pc2UiLCJvbkFnZW50U3VibWl0IiwidGFzayIsImlzU2VhcmNoaW5nSGlzdG9yeSIsInNldElzU2VhcmNoaW5nSGlzdG9yeSIsImlzU2VhcmNoaW5nIiwib25EaXNtaXNzU2lkZVF1ZXN0aW9uIiwiaXNTaWRlUXVlc3Rpb25WaXNpYmxlIiwiaGVscE9wZW4iLCJzZXRIZWxwT3BlbiIsImhhc1N1cHByZXNzZWREaWFsb2dzIiwiaXNMb2NhbEpTWENvbW1hbmRBY3RpdmUiLCJpbnNlcnRUZXh0UmVmIiwiTXV0YWJsZVJlZk9iamVjdCIsImluc2VydCIsInNldElucHV0V2l0aEN1cnNvciIsImN1cnNvciIsInZvaWNlSW50ZXJpbVJhbmdlIiwic3RhcnQiLCJlbmQiLCJQUk9NUFRfRk9PVEVSX0xJTkVTIiwiTUlOX0lOUFVUX1ZJRVdQT1JUX0xJTkVTIiwiUHJvbXB0SW5wdXQiLCJvblN1Ym1pdFByb3AiLCJSZWFjdE5vZGUiLCJpc01vZGFsT3ZlcmxheUFjdGl2ZSIsImlzQXV0b1VwZGF0aW5nIiwic2V0SXNBdXRvVXBkYXRpbmciLCJleGl0TWVzc2FnZSIsInNldEV4aXRNZXNzYWdlIiwia2V5Iiwic2V0Q3Vyc29yT2Zmc2V0IiwibGVuZ3RoIiwibGFzdEludGVybmFsSW5wdXRSZWYiLCJjdXJyZW50IiwidHJhY2tBbmRTZXRJbnB1dCIsIm5lZWRzU3BhY2UiLCJ0ZXN0IiwiaW5zZXJ0VGV4dCIsIm5ld1ZhbHVlIiwic2xpY2UiLCJzdG9yZSIsInRhc2tzIiwicyIsInJlcGxCcmlkZ2VDb25uZWN0ZWQiLCJyZXBsQnJpZGdlRXhwbGljaXQiLCJyZXBsQnJpZGdlUmVjb25uZWN0aW5nIiwiYnJpZGdlRm9vdGVyVmlzaWJsZSIsImhhc1R1bmdzdGVuU2Vzc2lvbiIsInR1bmdzdGVuQWN0aXZlU2Vzc2lvbiIsInVuZGVmaW5lZCIsInRtdXhGb290ZXJWaXNpYmxlIiwiYmFnZWxGb290ZXJWaXNpYmxlIiwidGVhbUNvbnRleHQiLCJxdWV1ZWRDb21tYW5kcyIsInByb21wdFN1Z2dlc3Rpb25TdGF0ZSIsInByb21wdFN1Z2dlc3Rpb24iLCJzcGVjdWxhdGlvbiIsInZpZXdpbmdBZ2VudFRhc2tJZCIsInZpZXdTZWxlY3Rpb25Nb2RlIiwic2hvd1NwaW5uZXJUcmVlIiwiZXhwYW5kZWRWaWV3IiwiY29tcGFuaW9uIiwiX2NvbXBhbmlvbiIsImNvbXBhbmlvbk11dGVkIiwiY29tcGFuaW9uRm9vdGVyVmlzaWJsZSIsImJyaWVmT3duc0dhcCIsImlzQnJpZWZPbmx5IiwibWFpbkxvb3BNb2RlbF8iLCJtYWluTG9vcE1vZGVsRm9yU2Vzc2lvbiIsInRoaW5raW5nRW5hYmxlZCIsImlzRmFzdE1vZGUiLCJmYXN0TW9kZSIsImVmZm9ydFZhbHVlIiwidmlld2VkVGVhbW1hdGUiLCJnZXRTdGF0ZSIsInZpZXdpbmdBZ2VudE5hbWUiLCJpZGVudGl0eSIsImFnZW50TmFtZSIsInZpZXdpbmdBZ2VudENvbG9yIiwiY29sb3IiLCJpbmNsdWRlcyIsImluUHJvY2Vzc1RlYW1tYXRlcyIsImlzVGVhbW1hdGVNb2RlIiwiZWZmZWN0aXZlVG9vbFBlcm1pc3Npb25Db250ZXh0IiwicGVybWlzc2lvbk1vZGUiLCJoaXN0b3J5UXVlcnkiLCJzZXRIaXN0b3J5UXVlcnkiLCJoaXN0b3J5TWF0Y2giLCJoaXN0b3J5RmFpbGVkTWF0Y2giLCJlbnRyeSIsImRpc3BsYXkiLCJuZXh0UGFzdGVJZFJlZiIsImdldEluaXRpYWxQYXN0ZUlkIiwicGVuZGluZ1NwYWNlQWZ0ZXJQaWxsUmVmIiwic2hvd1RlYW1zRGlhbG9nIiwic2V0U2hvd1RlYW1zRGlhbG9nIiwic2hvd0JyaWRnZURpYWxvZyIsInNldFNob3dCcmlkZ2VEaWFsb2ciLCJ0ZWFtbWF0ZUZvb3RlckluZGV4Iiwic2V0VGVhbW1hdGVGb290ZXJJbmRleCIsImNvb3JkaW5hdG9yVGFza0luZGV4Iiwic2V0Q29vcmRpbmF0b3JUYXNrSW5kZXgiLCJ2IiwibmV4dCIsImNvb3JkaW5hdG9yVGFza0NvdW50IiwiaGFzQmdUYXNrUGlsbCIsIk9iamVjdCIsInZhbHVlcyIsInNvbWUiLCJ0IiwibWluQ29vcmRpbmF0b3JJbmRleCIsIk1hdGgiLCJtYXgiLCJpc1Bhc3RpbmciLCJzZXRJc1Bhc3RpbmciLCJpc0V4dGVybmFsRWRpdG9yQWN0aXZlIiwic2V0SXNFeHRlcm5hbEVkaXRvckFjdGl2ZSIsInNob3dNb2RlbFBpY2tlciIsInNldFNob3dNb2RlbFBpY2tlciIsInNob3dRdWlja09wZW4iLCJzZXRTaG93UXVpY2tPcGVuIiwic2hvd0dsb2JhbFNlYXJjaCIsInNldFNob3dHbG9iYWxTZWFyY2giLCJzaG93SGlzdG9yeVBpY2tlciIsInNldFNob3dIaXN0b3J5UGlja2VyIiwic2hvd0Zhc3RNb2RlUGlja2VyIiwic2V0U2hvd0Zhc3RNb2RlUGlja2VyIiwic2hvd1RoaW5raW5nVG9nZ2xlIiwic2V0U2hvd1RoaW5raW5nVG9nZ2xlIiwic2hvd0F1dG9Nb2RlT3B0SW4iLCJzZXRTaG93QXV0b01vZGVPcHRJbiIsInByZXZpb3VzTW9kZUJlZm9yZUF1dG8iLCJzZXRQcmV2aW91c01vZGVCZWZvcmVBdXRvIiwiYXV0b01vZGVPcHRJblRpbWVvdXRSZWYiLCJOb2RlSlMiLCJUaW1lb3V0IiwiaXNDdXJzb3JPbkZpcnN0TGluZSIsImZpcnN0TmV3bGluZUluZGV4IiwiaW5kZXhPZiIsImlzQ3Vyc29yT25MYXN0TGluZSIsImxhc3ROZXdsaW5lSW5kZXgiLCJsYXN0SW5kZXhPZiIsImNhY2hlZFRlYW1zIiwidGVhbW1hdGVDb3VudCIsInRlYW1tYXRlcyIsIm5hbWUiLCJ0ZWFtTmFtZSIsIm1lbWJlckNvdW50IiwicnVubmluZ0NvdW50IiwiaWRsZUNvdW50IiwicnVubmluZ1Rhc2tDb3VudCIsInN0YXR1cyIsInRhc2tzRm9vdGVyVmlzaWJsZSIsInRlYW1zRm9vdGVyVmlzaWJsZSIsImZvb3Rlckl0ZW1zIiwiZmlsdGVyIiwiQm9vbGVhbiIsInJhd0Zvb3RlclNlbGVjdGlvbiIsImZvb3RlclNlbGVjdGlvbiIsImZvb3Rlckl0ZW1TZWxlY3RlZCIsInRhc2tzU2VsZWN0ZWQiLCJ0bXV4U2VsZWN0ZWQiLCJiYWdlbFNlbGVjdGVkIiwidGVhbXNTZWxlY3RlZCIsImJyaWRnZVNlbGVjdGVkIiwic2VsZWN0Rm9vdGVySXRlbSIsIml0ZW0iLCJuYXZpZ2F0ZUZvb3RlciIsImRlbHRhIiwiZXhpdEF0U3RhcnQiLCJpZHgiLCJzdWdnZXN0aW9uIiwibWFya0FjY2VwdGVkIiwibG9nT3V0Y29tZUF0U3VibWlzc2lvbiIsIm1hcmtTaG93biIsImlucHV0VmFsdWUiLCJpc0Fzc2lzdGFudFJlc3BvbmRpbmciLCJkaXNwbGF5ZWRWYWx1ZSIsInRoaW5rVHJpZ2dlcnMiLCJ1bHRyYXBsYW5TZXNzaW9uVXJsIiwidWx0cmFwbGFuTGF1bmNoaW5nIiwidWx0cmFwbGFuVHJpZ2dlcnMiLCJ1bHRyYXJldmlld1RyaWdnZXJzIiwiYnR3VHJpZ2dlcnMiLCJidWRkeVRyaWdnZXJzIiwic2xhc2hDb21tYW5kVHJpZ2dlcnMiLCJwb3NpdGlvbnMiLCJwb3MiLCJjb21tYW5kTmFtZSIsInRva2VuQnVkZ2V0VHJpZ2dlcnMiLCJrbm93bkNoYW5uZWxzVmVyc2lvbiIsInNsYWNrQ2hhbm5lbFRyaWdnZXJzIiwibWNwIiwiY2xpZW50cyIsIm1lbWJlck1lbnRpb25IaWdobGlnaHRzIiwiQXJyYXkiLCJ0aGVtZUNvbG9yIiwiaGlnaGxpZ2h0cyIsIm1lbWJlcnMiLCJyZWdleCIsIm1lbWJlclZhbHVlcyIsIm1hdGNoIiwiZXhlYyIsImxlYWRpbmdTcGFjZSIsIm5hbWVTdGFydCIsImluZGV4IiwiZnVsbE1hdGNoIiwidHJpbVN0YXJ0IiwibWVtYmVyIiwiZmluZCIsInB1c2giLCJpbWFnZVJlZlBvc2l0aW9ucyIsInIiLCJzdGFydHNXaXRoIiwibWFwIiwiY3Vyc29yQXRJbWFnZUNoaXAiLCJpbnNpZGUiLCJtaWQiLCJjb21iaW5lZEhpZ2hsaWdodHMiLCJyZWYiLCJpbnZlcnNlIiwicHJpb3JpdHkiLCJ0cmlnZ2VyIiwibWVudGlvbiIsImRpbUNvbG9yIiwiaSIsInNoaW1tZXJDb2xvciIsImFkZE5vdGlmaWNhdGlvbiIsInJlbW92ZU5vdGlmaWNhdGlvbiIsInRpbWVvdXRNcyIsInByZXZJbnB1dExlbmd0aFJlZiIsInBlYWtJbnB1dExlbmd0aFJlZiIsImRpc21pc3NTdGFzaEhpbnQiLCJwcmV2TGVuZ3RoIiwicGVha0xlbmd0aCIsImN1cnJlbnRMZW5ndGgiLCJjbGVhcmVkU3Vic3RhbnRpYWxJbnB1dCIsIndhc1JhcGlkQ2xlYXIiLCJjb25maWciLCJoYXNVc2VkU3Rhc2giLCJqc3giLCJwdXNoVG9CdWZmZXIiLCJ1bmRvIiwiY2FuVW5kbyIsImNsZWFyQnVmZmVyIiwibWF4QnVmZmVyU2l6ZSIsImRlYm91bmNlTXMiLCJkZWZhdWx0UGxhY2Vob2xkZXIiLCJvbkNoYW5nZSIsImlzU2luZ2xlQ2hhckluc2VydGlvbiIsImluc2VydGVkQXRTdGFydCIsInZhbHVlV2l0aG91dE1vZGUiLCJyZXBsYWNlQWxsIiwicHJvY2Vzc2VkVmFsdWUiLCJyZXNldEhpc3RvcnkiLCJvbkhpc3RvcnlVcCIsIm9uSGlzdG9yeURvd24iLCJkaXNtaXNzU2VhcmNoSGludCIsImhpc3RvcnlJbmRleCIsImhpc3RvcnlNb2RlIiwiaGFuZGxlSGlzdG9yeVVwIiwic3VnZ2VzdGlvbnMiLCJoYXNFZGl0YWJsZUNvbW1hbmQiLCJwb3BBbGxDb21tYW5kc0Zyb21RdWV1ZSIsImhhbmRsZUhpc3RvcnlEb3duIiwiZmlyc3QiLCJoYXNTZWVuVGFza3NIaW50IiwiYyIsInN1Z2dlc3Rpb25zU3RhdGUiLCJzZXRTdWdnZXN0aW9uc1N0YXRlUmF3Iiwic2VsZWN0ZWRTdWdnZXN0aW9uIiwiY29tbWFuZEFyZ3VtZW50SGludCIsInNldFN1Z2dlc3Rpb25zU3RhdGUiLCJ1cGRhdGVyIiwiaW5wdXRQYXJhbSIsImlzU3VibWl0dGluZ1NsYXNoQ29tbWFuZCIsInRyaW1FbmQiLCJoYXNJbWFnZXMiLCJ0eXBlIiwic3VnZ2VzdGlvblRleHQiLCJpbnB1dE1hdGNoZXNTdWdnZXN0aW9uIiwidHJpbSIsInNraXBSZXNldCIsInNob3duQXQiLCJkaXJlY3RNZXNzYWdlIiwicmVjaXBpZW50TmFtZSIsIm1lc3NhZ2UiLCJzdWNjZXNzIiwiZXJyb3IiLCJoYXNEaXJlY3RvcnlTdWdnZXN0aW9ucyIsImV2ZXJ5IiwiZGVzY3JpcHRpb24iLCJhY3RpdmVBZ2VudCIsImlubGluZUdob3N0VGV4dCIsIm1heENvbHVtbldpZHRoIiwic3VwcHJlc3NTdWdnZXN0aW9ucyIsInNob3dQcm9tcHRTdWdnZXN0aW9uIiwicHJvbXB0SWQiLCJhY2NlcHRlZEF0IiwiZ2VuZXJhdGlvblJlcXVlc3RJZCIsIm9uSW1hZ2VQYXN0ZSIsImltYWdlIiwibWVkaWFUeXBlIiwiZmlsZW5hbWUiLCJkaW1lbnNpb25zIiwic291cmNlUGF0aCIsInBhc3RlSWQiLCJuZXdDb250ZW50IiwiaWQiLCJjb250ZW50IiwicHJlZml4IiwiaW5zZXJ0VGV4dEF0Q3Vyc29yIiwicmVmZXJlbmNlZElkcyIsIlNldCIsIm9ycGhhbmVkIiwiaGFzIiwiaW1nIiwib25UZXh0UGFzdGUiLCJyYXdUZXh0IiwicmVwbGFjZSIsInBhc3RlZE1vZGUiLCJudW1MaW5lcyIsIm1heExpbmVzIiwibWluIiwicm93cyIsImxhenlTcGFjZUlucHV0RmlsdGVyIiwibmV3SW5wdXQiLCJkb3VibGVQcmVzc0VzY0Zyb21FbXB0eSIsImltYWdlcyIsIm5ld0NvbnRlbnRzIiwib25JZGVBdE1lbnRpb25lZCIsImF0TWVudGlvbmVkIiwiYXRNZW50aW9uZWRUZXh0IiwicmVsYXRpdmVQYXRoIiwicmVsYXRpdmUiLCJmaWxlUGF0aCIsImxpbmVTdGFydCIsImxpbmVFbmQiLCJjdXJzb3JDaGFyIiwiaGFuZGxlVW5kbyIsInByZXZpb3VzU3RhdGUiLCJoYW5kbGVOZXdsaW5lIiwiaGFuZGxlRXh0ZXJuYWxFZGl0b3IiLCJlcnIiLCJFcnJvciIsImhhbmRsZVN0YXNoIiwiaGFuZGxlTW9kZWxQaWNrZXIiLCJoYW5kbGVGYXN0TW9kZVBpY2tlciIsImhhbmRsZVRoaW5raW5nVG9nZ2xlIiwiaGFuZGxlQ3ljbGVNb2RlIiwidGVhbW1hdGVDb250ZXh0IiwibmV4dE1vZGUiLCJ0byIsInRlYW1tYXRlVGFza0lkIiwiaXNBdXRvTW9kZUF2YWlsYWJsZSIsImlzRW50ZXJpbmdBdXRvTW9kZUZpcnN0VGltZSIsImNsZWFyVGltZW91dCIsInNldFRpbWVvdXQiLCJjb250ZXh0IiwicHJlcGFyZWRDb250ZXh0IiwibGFzdFBsYW5Nb2RlVXNlIiwiRGF0ZSIsIm5vdyIsImhhbmRsZUF1dG9Nb2RlT3B0SW5BY2NlcHQiLCJzdHJpcHBlZENvbnRleHQiLCJoYW5kbGVBdXRvTW9kZU9wdEluRGVjbGluZSIsImhhbmRsZUltYWdlUGFzdGUiLCJ0aGVuIiwiaW1hZ2VEYXRhIiwiYmFzZTY0Iiwic2hvcnRjdXREaXNwbGF5IiwiaXNTU0giLCJrZXliaW5kaW5nQ29udGV4dCIsInJlZ2lzdGVySGFuZGxlciIsImFjdGlvbiIsImhhbmRsZXIiLCJjaGF0SGFuZGxlcnMiLCJpc0FjdGl2ZSIsInF1aWNrU2VhcmNoQWN0aXZlIiwiZm9vdGVyOnVwIiwiZm9vdGVyOmRvd24iLCJmb290ZXI6bmV4dCIsInRvdGFsQWdlbnRzIiwiZm9vdGVyOnByZXZpb3VzIiwiZm9vdGVyOm9wZW5TZWxlY3RlZCIsInRlYW1tYXRlIiwic2VsZWN0ZWRUYXNrSWQiLCJ0dW5nc3RlblBhbmVsQXV0b0hpZGRlbiIsInR1bmdzdGVuUGFuZWxWaXNpYmxlIiwiZm9vdGVyOmNsZWFyU2VsZWN0aW9uIiwiZm9vdGVyOmNsb3NlIiwiY2hhciIsInNob3J0Y3V0IiwidGVybWluYWxOYW1lIiwiY3RybCIsIm1ldGEiLCJlc2NhcGUiLCJyZXR1cm4iLCJiYWNrc3BhY2UiLCJkZWxldGUiLCJzd2FybUJhbm5lciIsImZhc3RNb2RlQ29vbGRvd24iLCJzaG93RmFzdEljb24iLCJzaG93RmFzdEljb25IaW50IiwiZWZmb3J0Tm90aWZpY2F0aW9uVGV4dCIsImNvbXBhbmlvblNwZWFraW5nIiwiY29tcGFuaW9uUmVhY3Rpb24iLCJjb2x1bW5zIiwidGV4dElucHV0Q29sdW1ucyIsIm1heFZpc2libGVMaW5lcyIsImZsb29yIiwiaGFuZGxlSW5wdXRDbGljayIsImUiLCJmcm9tVGV4dCIsInZpZXdwb3J0U3RhcnQiLCJnZXRWaWV3cG9ydFN0YXJ0TGluZSIsIm9mZnNldCIsIm1lYXN1cmVkVGV4dCIsImdldE9mZnNldEZyb21Qb3NpdGlvbiIsImxpbmUiLCJsb2NhbFJvdyIsImNvbHVtbiIsImxvY2FsQ29sIiwiaGFuZGxlT3BlblRhc2tzRGlhbG9nIiwidGFza0lkIiwicGxhY2Vob2xkZXIiLCJpc0lucHV0V3JhcHBlZCIsImhhbmRsZU1vZGVsU2VsZWN0IiwibW9kZWwiLCJfZWZmb3J0Iiwid2FzRmFzdE1vZGVEaXNhYmxlZCIsImVmZmVjdGl2ZUZhc3RNb2RlIiwiaGFuZGxlTW9kZWxDYW5jZWwiLCJtb2RlbFBpY2tlckVsZW1lbnQiLCJoYW5kbGVGYXN0TW9kZVNlbGVjdCIsImZhc3RNb2RlUGlja2VyRWxlbWVudCIsImhhbmRsZVRoaW5raW5nU2VsZWN0IiwiZW5hYmxlZCIsImhhbmRsZVRoaW5raW5nQ2FuY2VsIiwidGhpbmtpbmdUb2dnbGVFbGVtZW50IiwibSIsImF1dG9Nb2RlT3B0SW5EaWFsb2ciLCJpbnNlcnRXaXRoU3BhY2luZyIsImVudHJ5TW9kZSIsImJhc2VQcm9wcyIsIm11bHRpbGluZSIsIm9uSGlzdG9yeVJlc2V0Iiwib25FeGl0TWVzc2FnZSIsImRpc2FibGVDdXJzb3JNb3ZlbWVudEZvclVwRG93bktleXMiLCJkaXNhYmxlRXNjYXBlRG91YmxlUHJlc3MiLCJvbkNoYW5nZUN1cnNvck9mZnNldCIsIm9uUGFzdGUiLCJvbklzUGFzdGluZ0NoYW5nZSIsImZvY3VzIiwic2hvd0N1cnNvciIsImFyZ3VtZW50SGludCIsIm9uVW5kbyIsImlucHV0RmlsdGVyIiwiZ2V0Qm9yZGVyQ29sb3IiLCJtb2RlQ29sb3JzIiwiYmFzaCIsInRlYW1tYXRlQ29sb3JOYW1lIiwidGV4dElucHV0RWxlbWVudCIsImJnQ29sb3IiLCJyZXBlYXQiLCJidWlsZEJvcmRlclRleHQiLCJtYXhJZCIsImltYWdlUGFzdGVJZHMiLCJpc0FycmF5IiwiYmxvY2siLCJyZWZzIiwiZmFzdFNlZyIsImRpbSIsInBvc2l0aW9uIiwiYWxpZ24iLCJtZW1vIl0sInNvdXJjZXMiOlsiUHJvbXB0SW5wdXQudHN4Il0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IGZlYXR1cmUgfSBmcm9tICdidW46YnVuZGxlJ1xuaW1wb3J0IGNoYWxrIGZyb20gJ2NoYWxrJ1xuaW1wb3J0ICogYXMgcGF0aCBmcm9tICdwYXRoJ1xuaW1wb3J0ICogYXMgUmVhY3QgZnJvbSAncmVhY3QnXG5pbXBvcnQge1xuICB1c2VDYWxsYmFjayxcbiAgdXNlRWZmZWN0LFxuICB1c2VNZW1vLFxuICB1c2VSZWYsXG4gIHVzZVN0YXRlLFxuICB1c2VTeW5jRXh0ZXJuYWxTdG9yZSxcbn0gZnJvbSAncmVhY3QnXG5pbXBvcnQgeyB1c2VOb3RpZmljYXRpb25zIH0gZnJvbSAnc3JjL2NvbnRleHQvbm90aWZpY2F0aW9ucy5qcydcbmltcG9ydCB7IHVzZUNvbW1hbmRRdWV1ZSB9IGZyb20gJ3NyYy9ob29rcy91c2VDb21tYW5kUXVldWUuanMnXG5pbXBvcnQge1xuICB0eXBlIElERUF0TWVudGlvbmVkLFxuICB1c2VJZGVBdE1lbnRpb25lZCxcbn0gZnJvbSAnc3JjL2hvb2tzL3VzZUlkZUF0TWVudGlvbmVkLmpzJ1xuaW1wb3J0IHtcbiAgdHlwZSBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICBsb2dFdmVudCxcbn0gZnJvbSAnc3JjL3NlcnZpY2VzL2FuYWx5dGljcy9pbmRleC5qcydcbmltcG9ydCB7XG4gIHR5cGUgQXBwU3RhdGUsXG4gIHVzZUFwcFN0YXRlLFxuICB1c2VBcHBTdGF0ZVN0b3JlLFxuICB1c2VTZXRBcHBTdGF0ZSxcbn0gZnJvbSAnc3JjL3N0YXRlL0FwcFN0YXRlLmpzJ1xuaW1wb3J0IHR5cGUgeyBGb290ZXJJdGVtIH0gZnJvbSAnc3JjL3N0YXRlL0FwcFN0YXRlU3RvcmUuanMnXG5pbXBvcnQgeyBnZXRDd2QgfSBmcm9tICdzcmMvdXRpbHMvY3dkLmpzJ1xuaW1wb3J0IHtcbiAgaXNRdWV1ZWRDb21tYW5kRWRpdGFibGUsXG4gIHBvcEFsbEVkaXRhYmxlLFxufSBmcm9tICdzcmMvdXRpbHMvbWVzc2FnZVF1ZXVlTWFuYWdlci5qcydcbmltcG9ydCBzdHJpcEFuc2kgZnJvbSAnc3RyaXAtYW5zaSdcbmltcG9ydCB7IGNvbXBhbmlvblJlc2VydmVkQ29sdW1ucyB9IGZyb20gJy4uLy4uL2J1ZGR5L0NvbXBhbmlvblNwcml0ZS5qcydcbmltcG9ydCB7XG4gIGZpbmRCdWRkeVRyaWdnZXJQb3NpdGlvbnMsXG4gIHVzZUJ1ZGR5Tm90aWZpY2F0aW9uLFxufSBmcm9tICcuLi8uLi9idWRkeS91c2VCdWRkeU5vdGlmaWNhdGlvbi5qcydcbmltcG9ydCB7IEZhc3RNb2RlUGlja2VyIH0gZnJvbSAnLi4vLi4vY29tbWFuZHMvZmFzdC9mYXN0LmpzJ1xuaW1wb3J0IG1vZGVsQ29tbWFuZCBmcm9tICcuLi8uLi9jb21tYW5kcy9tb2RlbC9pbmRleC5qcydcbmltcG9ydCB7IGlzVWx0cmFyZXZpZXdFbmFibGVkIH0gZnJvbSAnLi4vLi4vY29tbWFuZHMvcmV2aWV3L3VsdHJhcmV2aWV3RW5hYmxlZC5qcydcbmltcG9ydCB7IGdldE5hdGl2ZUNTSXVUZXJtaW5hbERpc3BsYXlOYW1lIH0gZnJvbSAnLi4vLi4vY29tbWFuZHMvdGVybWluYWxTZXR1cC90ZXJtaW5hbFNldHVwLmpzJ1xuaW1wb3J0IHsgdHlwZSBDb21tYW5kLCBoYXNDb21tYW5kIH0gZnJvbSAnLi4vLi4vY29tbWFuZHMuanMnXG5pbXBvcnQgeyB1c2VJc01vZGFsT3ZlcmxheUFjdGl2ZSB9IGZyb20gJy4uLy4uL2NvbnRleHQvb3ZlcmxheUNvbnRleHQuanMnXG5pbXBvcnQgeyB1c2VTZXRQcm9tcHRPdmVybGF5RGlhbG9nIH0gZnJvbSAnLi4vLi4vY29udGV4dC9wcm9tcHRPdmVybGF5Q29udGV4dC5qcydcbmltcG9ydCB7XG4gIGZvcm1hdEltYWdlUmVmLFxuICBmb3JtYXRQYXN0ZWRUZXh0UmVmLFxuICBnZXRQYXN0ZWRUZXh0UmVmTnVtTGluZXMsXG4gIHBhcnNlUmVmZXJlbmNlcyxcbn0gZnJvbSAnLi4vLi4vaGlzdG9yeS5qcydcbmltcG9ydCB0eXBlIHsgVmVyaWZpY2F0aW9uU3RhdHVzIH0gZnJvbSAnLi4vLi4vaG9va3MvdXNlQXBpS2V5VmVyaWZpY2F0aW9uLmpzJ1xuaW1wb3J0IHtcbiAgdHlwZSBIaXN0b3J5TW9kZSxcbiAgdXNlQXJyb3dLZXlIaXN0b3J5LFxufSBmcm9tICcuLi8uLi9ob29rcy91c2VBcnJvd0tleUhpc3RvcnkuanMnXG5pbXBvcnQgeyB1c2VEb3VibGVQcmVzcyB9IGZyb20gJy4uLy4uL2hvb2tzL3VzZURvdWJsZVByZXNzLmpzJ1xuaW1wb3J0IHsgdXNlSGlzdG9yeVNlYXJjaCB9IGZyb20gJy4uLy4uL2hvb2tzL3VzZUhpc3RvcnlTZWFyY2guanMnXG5pbXBvcnQgdHlwZSB7IElERVNlbGVjdGlvbiB9IGZyb20gJy4uLy4uL2hvb2tzL3VzZUlkZVNlbGVjdGlvbi5qcydcbmltcG9ydCB7IHVzZUlucHV0QnVmZmVyIH0gZnJvbSAnLi4vLi4vaG9va3MvdXNlSW5wdXRCdWZmZXIuanMnXG5pbXBvcnQgeyB1c2VNYWluTG9vcE1vZGVsIH0gZnJvbSAnLi4vLi4vaG9va3MvdXNlTWFpbkxvb3BNb2RlbC5qcydcbmltcG9ydCB7IHVzZVByb21wdFN1Z2dlc3Rpb24gfSBmcm9tICcuLi8uLi9ob29rcy91c2VQcm9tcHRTdWdnZXN0aW9uLmpzJ1xuaW1wb3J0IHsgdXNlVGVybWluYWxTaXplIH0gZnJvbSAnLi4vLi4vaG9va3MvdXNlVGVybWluYWxTaXplLmpzJ1xuaW1wb3J0IHsgdXNlVHlwZWFoZWFkIH0gZnJvbSAnLi4vLi4vaG9va3MvdXNlVHlwZWFoZWFkLmpzJ1xuaW1wb3J0IHR5cGUgeyBCb3JkZXJUZXh0T3B0aW9ucyB9IGZyb20gJy4uLy4uL2luay9yZW5kZXItYm9yZGVyLmpzJ1xuaW1wb3J0IHsgc3RyaW5nV2lkdGggfSBmcm9tICcuLi8uLi9pbmsvc3RyaW5nV2lkdGguanMnXG5pbXBvcnQgeyBCb3gsIHR5cGUgQ2xpY2tFdmVudCwgdHlwZSBLZXksIFRleHQsIHVzZUlucHV0IH0gZnJvbSAnLi4vLi4vaW5rLmpzJ1xuaW1wb3J0IHsgdXNlT3B0aW9uYWxLZXliaW5kaW5nQ29udGV4dCB9IGZyb20gJy4uLy4uL2tleWJpbmRpbmdzL0tleWJpbmRpbmdDb250ZXh0LmpzJ1xuaW1wb3J0IHsgZ2V0U2hvcnRjdXREaXNwbGF5IH0gZnJvbSAnLi4vLi4va2V5YmluZGluZ3Mvc2hvcnRjdXRGb3JtYXQuanMnXG5pbXBvcnQge1xuICB1c2VLZXliaW5kaW5nLFxuICB1c2VLZXliaW5kaW5ncyxcbn0gZnJvbSAnLi4vLi4va2V5YmluZGluZ3MvdXNlS2V5YmluZGluZy5qcydcbmltcG9ydCB0eXBlIHsgTUNQU2VydmVyQ29ubmVjdGlvbiB9IGZyb20gJy4uLy4uL3NlcnZpY2VzL21jcC90eXBlcy5qcydcbmltcG9ydCB7XG4gIGFib3J0UHJvbXB0U3VnZ2VzdGlvbixcbiAgbG9nU3VnZ2VzdGlvblN1cHByZXNzZWQsXG59IGZyb20gJy4uLy4uL3NlcnZpY2VzL1Byb21wdFN1Z2dlc3Rpb24vcHJvbXB0U3VnZ2VzdGlvbi5qcydcbmltcG9ydCB7XG4gIHR5cGUgQWN0aXZlU3BlY3VsYXRpb25TdGF0ZSxcbiAgYWJvcnRTcGVjdWxhdGlvbixcbn0gZnJvbSAnLi4vLi4vc2VydmljZXMvUHJvbXB0U3VnZ2VzdGlvbi9zcGVjdWxhdGlvbi5qcydcbmltcG9ydCB7XG4gIGdldEFjdGl2ZUFnZW50Rm9ySW5wdXQsXG4gIGdldFZpZXdlZFRlYW1tYXRlVGFzayxcbn0gZnJvbSAnLi4vLi4vc3RhdGUvc2VsZWN0b3JzLmpzJ1xuaW1wb3J0IHtcbiAgZW50ZXJUZWFtbWF0ZVZpZXcsXG4gIGV4aXRUZWFtbWF0ZVZpZXcsXG4gIHN0b3BPckRpc21pc3NBZ2VudCxcbn0gZnJvbSAnLi4vLi4vc3RhdGUvdGVhbW1hdGVWaWV3SGVscGVycy5qcydcbmltcG9ydCB0eXBlIHsgVG9vbFBlcm1pc3Npb25Db250ZXh0IH0gZnJvbSAnLi4vLi4vVG9vbC5qcydcbmltcG9ydCB7IGdldFJ1bm5pbmdUZWFtbWF0ZXNTb3J0ZWQgfSBmcm9tICcuLi8uLi90YXNrcy9JblByb2Nlc3NUZWFtbWF0ZVRhc2svSW5Qcm9jZXNzVGVhbW1hdGVUYXNrLmpzJ1xuaW1wb3J0IHR5cGUgeyBJblByb2Nlc3NUZWFtbWF0ZVRhc2tTdGF0ZSB9IGZyb20gJy4uLy4uL3Rhc2tzL0luUHJvY2Vzc1RlYW1tYXRlVGFzay90eXBlcy5qcydcbmltcG9ydCB7XG4gIGlzUGFuZWxBZ2VudFRhc2ssXG4gIHR5cGUgTG9jYWxBZ2VudFRhc2tTdGF0ZSxcbn0gZnJvbSAnLi4vLi4vdGFza3MvTG9jYWxBZ2VudFRhc2svTG9jYWxBZ2VudFRhc2suanMnXG5pbXBvcnQgeyBpc0JhY2tncm91bmRUYXNrIH0gZnJvbSAnLi4vLi4vdGFza3MvdHlwZXMuanMnXG5pbXBvcnQge1xuICBBR0VOVF9DT0xPUl9UT19USEVNRV9DT0xPUixcbiAgQUdFTlRfQ09MT1JTLFxuICB0eXBlIEFnZW50Q29sb3JOYW1lLFxufSBmcm9tICcuLi8uLi90b29scy9BZ2VudFRvb2wvYWdlbnRDb2xvck1hbmFnZXIuanMnXG5pbXBvcnQgdHlwZSB7IEFnZW50RGVmaW5pdGlvbiB9IGZyb20gJy4uLy4uL3Rvb2xzL0FnZW50VG9vbC9sb2FkQWdlbnRzRGlyLmpzJ1xuaW1wb3J0IHR5cGUgeyBNZXNzYWdlIH0gZnJvbSAnLi4vLi4vdHlwZXMvbWVzc2FnZS5qcydcbmltcG9ydCB0eXBlIHsgUGVybWlzc2lvbk1vZGUgfSBmcm9tICcuLi8uLi90eXBlcy9wZXJtaXNzaW9ucy5qcydcbmltcG9ydCB0eXBlIHtcbiAgQmFzZVRleHRJbnB1dFByb3BzLFxuICBQcm9tcHRJbnB1dE1vZGUsXG4gIFZpbU1vZGUsXG59IGZyb20gJy4uLy4uL3R5cGVzL3RleHRJbnB1dFR5cGVzLmpzJ1xuaW1wb3J0IHsgaXNBZ2VudFN3YXJtc0VuYWJsZWQgfSBmcm9tICcuLi8uLi91dGlscy9hZ2VudFN3YXJtc0VuYWJsZWQuanMnXG5pbXBvcnQgeyBjb3VudCB9IGZyb20gJy4uLy4uL3V0aWxzL2FycmF5LmpzJ1xuaW1wb3J0IHR5cGUgeyBBdXRvVXBkYXRlclJlc3VsdCB9IGZyb20gJy4uLy4uL3V0aWxzL2F1dG9VcGRhdGVyLmpzJ1xuaW1wb3J0IHsgQ3Vyc29yIH0gZnJvbSAnLi4vLi4vdXRpbHMvQ3Vyc29yLmpzJ1xuaW1wb3J0IHtcbiAgZ2V0R2xvYmFsQ29uZmlnLFxuICB0eXBlIFBhc3RlZENvbnRlbnQsXG4gIHNhdmVHbG9iYWxDb25maWcsXG59IGZyb20gJy4uLy4uL3V0aWxzL2NvbmZpZy5qcydcbmltcG9ydCB7IGxvZ0ZvckRlYnVnZ2luZyB9IGZyb20gJy4uLy4uL3V0aWxzL2RlYnVnLmpzJ1xuaW1wb3J0IHtcbiAgcGFyc2VEaXJlY3RNZW1iZXJNZXNzYWdlLFxuICBzZW5kRGlyZWN0TWVtYmVyTWVzc2FnZSxcbn0gZnJvbSAnLi4vLi4vdXRpbHMvZGlyZWN0TWVtYmVyTWVzc2FnZS5qcydcbmltcG9ydCB0eXBlIHsgRWZmb3J0TGV2ZWwgfSBmcm9tICcuLi8uLi91dGlscy9lZmZvcnQuanMnXG5pbXBvcnQgeyBlbnYgfSBmcm9tICcuLi8uLi91dGlscy9lbnYuanMnXG5pbXBvcnQgeyBlcnJvck1lc3NhZ2UgfSBmcm9tICcuLi8uLi91dGlscy9lcnJvcnMuanMnXG5pbXBvcnQgeyBpc0JpbGxlZEFzRXh0cmFVc2FnZSB9IGZyb20gJy4uLy4uL3V0aWxzL2V4dHJhVXNhZ2UuanMnXG5pbXBvcnQge1xuICBnZXRGYXN0TW9kZVVuYXZhaWxhYmxlUmVhc29uLFxuICBpc0Zhc3RNb2RlQXZhaWxhYmxlLFxuICBpc0Zhc3RNb2RlQ29vbGRvd24sXG4gIGlzRmFzdE1vZGVFbmFibGVkLFxuICBpc0Zhc3RNb2RlU3VwcG9ydGVkQnlNb2RlbCxcbn0gZnJvbSAnLi4vLi4vdXRpbHMvZmFzdE1vZGUuanMnXG5pbXBvcnQgeyBpc0Z1bGxzY3JlZW5FbnZFbmFibGVkIH0gZnJvbSAnLi4vLi4vdXRpbHMvZnVsbHNjcmVlbi5qcydcbmltcG9ydCB0eXBlIHsgUHJvbXB0SW5wdXRIZWxwZXJzIH0gZnJvbSAnLi4vLi4vdXRpbHMvaGFuZGxlUHJvbXB0U3VibWl0LmpzJ1xuaW1wb3J0IHtcbiAgZ2V0SW1hZ2VGcm9tQ2xpcGJvYXJkLFxuICBQQVNURV9USFJFU0hPTEQsXG59IGZyb20gJy4uLy4uL3V0aWxzL2ltYWdlUGFzdGUuanMnXG5pbXBvcnQgdHlwZSB7IEltYWdlRGltZW5zaW9ucyB9IGZyb20gJy4uLy4uL3V0aWxzL2ltYWdlUmVzaXplci5qcydcbmltcG9ydCB7IGNhY2hlSW1hZ2VQYXRoLCBzdG9yZUltYWdlIH0gZnJvbSAnLi4vLi4vdXRpbHMvaW1hZ2VTdG9yZS5qcydcbmltcG9ydCB7XG4gIGlzTWFjb3NPcHRpb25DaGFyLFxuICBNQUNPU19PUFRJT05fU1BFQ0lBTF9DSEFSUyxcbn0gZnJvbSAnLi4vLi4vdXRpbHMva2V5Ym9hcmRTaG9ydGN1dHMuanMnXG5pbXBvcnQgeyBsb2dFcnJvciB9IGZyb20gJy4uLy4uL3V0aWxzL2xvZy5qcydcbmltcG9ydCB7XG4gIGlzT3B1czFtTWVyZ2VFbmFibGVkLFxuICBtb2RlbERpc3BsYXlTdHJpbmcsXG59IGZyb20gJy4uLy4uL3V0aWxzL21vZGVsL21vZGVsLmpzJ1xuaW1wb3J0IHsgc2V0QXV0b01vZGVBY3RpdmUgfSBmcm9tICcuLi8uLi91dGlscy9wZXJtaXNzaW9ucy9hdXRvTW9kZVN0YXRlLmpzJ1xuaW1wb3J0IHtcbiAgY3ljbGVQZXJtaXNzaW9uTW9kZSxcbiAgZ2V0TmV4dFBlcm1pc3Npb25Nb2RlLFxufSBmcm9tICcuLi8uLi91dGlscy9wZXJtaXNzaW9ucy9nZXROZXh0UGVybWlzc2lvbk1vZGUuanMnXG5pbXBvcnQgeyB0cmFuc2l0aW9uUGVybWlzc2lvbk1vZGUgfSBmcm9tICcuLi8uLi91dGlscy9wZXJtaXNzaW9ucy9wZXJtaXNzaW9uU2V0dXAuanMnXG5pbXBvcnQgeyBnZXRQbGF0Zm9ybSB9IGZyb20gJy4uLy4uL3V0aWxzL3BsYXRmb3JtLmpzJ1xuaW1wb3J0IHR5cGUgeyBQcm9jZXNzVXNlcklucHV0Q29udGV4dCB9IGZyb20gJy4uLy4uL3V0aWxzL3Byb2Nlc3NVc2VySW5wdXQvcHJvY2Vzc1VzZXJJbnB1dC5qcydcbmltcG9ydCB7IGVkaXRQcm9tcHRJbkVkaXRvciB9IGZyb20gJy4uLy4uL3V0aWxzL3Byb21wdEVkaXRvci5qcydcbmltcG9ydCB7IGhhc0F1dG9Nb2RlT3B0SW4gfSBmcm9tICcuLi8uLi91dGlscy9zZXR0aW5ncy9zZXR0aW5ncy5qcydcbmltcG9ydCB7IGZpbmRCdHdUcmlnZ2VyUG9zaXRpb25zIH0gZnJvbSAnLi4vLi4vdXRpbHMvc2lkZVF1ZXN0aW9uLmpzJ1xuaW1wb3J0IHsgZmluZFNsYXNoQ29tbWFuZFBvc2l0aW9ucyB9IGZyb20gJy4uLy4uL3V0aWxzL3N1Z2dlc3Rpb25zL2NvbW1hbmRTdWdnZXN0aW9ucy5qcydcbmltcG9ydCB7XG4gIGZpbmRTbGFja0NoYW5uZWxQb3NpdGlvbnMsXG4gIGdldEtub3duQ2hhbm5lbHNWZXJzaW9uLFxuICBoYXNTbGFja01jcFNlcnZlcixcbiAgc3Vic2NyaWJlS25vd25DaGFubmVscyxcbn0gZnJvbSAnLi4vLi4vdXRpbHMvc3VnZ2VzdGlvbnMvc2xhY2tDaGFubmVsU3VnZ2VzdGlvbnMuanMnXG5pbXBvcnQgeyBpc0luUHJvY2Vzc0VuYWJsZWQgfSBmcm9tICcuLi8uLi91dGlscy9zd2FybS9iYWNrZW5kcy9yZWdpc3RyeS5qcydcbmltcG9ydCB7IHN5bmNUZWFtbWF0ZU1vZGUgfSBmcm9tICcuLi8uLi91dGlscy9zd2FybS90ZWFtSGVscGVycy5qcydcbmltcG9ydCB0eXBlIHsgVGVhbVN1bW1hcnkgfSBmcm9tICcuLi8uLi91dGlscy90ZWFtRGlzY292ZXJ5LmpzJ1xuaW1wb3J0IHsgZ2V0VGVhbW1hdGVDb2xvciB9IGZyb20gJy4uLy4uL3V0aWxzL3RlYW1tYXRlLmpzJ1xuaW1wb3J0IHsgaXNJblByb2Nlc3NUZWFtbWF0ZSB9IGZyb20gJy4uLy4uL3V0aWxzL3RlYW1tYXRlQ29udGV4dC5qcydcbmltcG9ydCB7IHdyaXRlVG9NYWlsYm94IH0gZnJvbSAnLi4vLi4vdXRpbHMvdGVhbW1hdGVNYWlsYm94LmpzJ1xuaW1wb3J0IHR5cGUgeyBUZXh0SGlnaGxpZ2h0IH0gZnJvbSAnLi4vLi4vdXRpbHMvdGV4dEhpZ2hsaWdodGluZy5qcydcbmltcG9ydCB0eXBlIHsgVGhlbWUgfSBmcm9tICcuLi8uLi91dGlscy90aGVtZS5qcydcbmltcG9ydCB7XG4gIGZpbmRUaGlua2luZ1RyaWdnZXJQb3NpdGlvbnMsXG4gIGdldFJhaW5ib3dDb2xvcixcbiAgaXNVbHRyYXRoaW5rRW5hYmxlZCxcbn0gZnJvbSAnLi4vLi4vdXRpbHMvdGhpbmtpbmcuanMnXG5pbXBvcnQgeyBmaW5kVG9rZW5CdWRnZXRQb3NpdGlvbnMgfSBmcm9tICcuLi8uLi91dGlscy90b2tlbkJ1ZGdldC5qcydcbmltcG9ydCB7XG4gIGZpbmRVbHRyYXBsYW5UcmlnZ2VyUG9zaXRpb25zLFxuICBmaW5kVWx0cmFyZXZpZXdUcmlnZ2VyUG9zaXRpb25zLFxufSBmcm9tICcuLi8uLi91dGlscy91bHRyYXBsYW4va2V5d29yZC5qcydcbmltcG9ydCB7IEF1dG9Nb2RlT3B0SW5EaWFsb2cgfSBmcm9tICcuLi9BdXRvTW9kZU9wdEluRGlhbG9nLmpzJ1xuaW1wb3J0IHsgQnJpZGdlRGlhbG9nIH0gZnJvbSAnLi4vQnJpZGdlRGlhbG9nLmpzJ1xuaW1wb3J0IHsgQ29uZmlndXJhYmxlU2hvcnRjdXRIaW50IH0gZnJvbSAnLi4vQ29uZmlndXJhYmxlU2hvcnRjdXRIaW50LmpzJ1xuaW1wb3J0IHtcbiAgZ2V0VmlzaWJsZUFnZW50VGFza3MsXG4gIHVzZUNvb3JkaW5hdG9yVGFza0NvdW50LFxufSBmcm9tICcuLi9Db29yZGluYXRvckFnZW50U3RhdHVzLmpzJ1xuaW1wb3J0IHsgZ2V0RWZmb3J0Tm90aWZpY2F0aW9uVGV4dCB9IGZyb20gJy4uL0VmZm9ydEluZGljYXRvci5qcydcbmltcG9ydCB7IGdldEZhc3RJY29uU3RyaW5nIH0gZnJvbSAnLi4vRmFzdEljb24uanMnXG5pbXBvcnQgeyBHbG9iYWxTZWFyY2hEaWFsb2cgfSBmcm9tICcuLi9HbG9iYWxTZWFyY2hEaWFsb2cuanMnXG5pbXBvcnQgeyBIaXN0b3J5U2VhcmNoRGlhbG9nIH0gZnJvbSAnLi4vSGlzdG9yeVNlYXJjaERpYWxvZy5qcydcbmltcG9ydCB7IE1vZGVsUGlja2VyIH0gZnJvbSAnLi4vTW9kZWxQaWNrZXIuanMnXG5pbXBvcnQgeyBRdWlja09wZW5EaWFsb2cgfSBmcm9tICcuLi9RdWlja09wZW5EaWFsb2cuanMnXG5pbXBvcnQgVGV4dElucHV0IGZyb20gJy4uL1RleHRJbnB1dC5qcydcbmltcG9ydCB7IFRoaW5raW5nVG9nZ2xlIH0gZnJvbSAnLi4vVGhpbmtpbmdUb2dnbGUuanMnXG5pbXBvcnQgeyBCYWNrZ3JvdW5kVGFza3NEaWFsb2cgfSBmcm9tICcuLi90YXNrcy9CYWNrZ3JvdW5kVGFza3NEaWFsb2cuanMnXG5pbXBvcnQgeyBzaG91bGRIaWRlVGFza3NGb290ZXIgfSBmcm9tICcuLi90YXNrcy90YXNrU3RhdHVzVXRpbHMuanMnXG5pbXBvcnQgeyBUZWFtc0RpYWxvZyB9IGZyb20gJy4uL3RlYW1zL1RlYW1zRGlhbG9nLmpzJ1xuaW1wb3J0IFZpbVRleHRJbnB1dCBmcm9tICcuLi9WaW1UZXh0SW5wdXQuanMnXG5pbXBvcnQgeyBnZXRNb2RlRnJvbUlucHV0LCBnZXRWYWx1ZUZyb21JbnB1dCB9IGZyb20gJy4vaW5wdXRNb2Rlcy5qcydcbmltcG9ydCB7XG4gIEZPT1RFUl9URU1QT1JBUllfU1RBVFVTX1RJTUVPVVQsXG4gIE5vdGlmaWNhdGlvbnMsXG59IGZyb20gJy4vTm90aWZpY2F0aW9ucy5qcydcbmltcG9ydCBQcm9tcHRJbnB1dEZvb3RlciBmcm9tICcuL1Byb21wdElucHV0Rm9vdGVyLmpzJ1xuaW1wb3J0IHR5cGUgeyBTdWdnZXN0aW9uSXRlbSB9IGZyb20gJy4vUHJvbXB0SW5wdXRGb290ZXJTdWdnZXN0aW9ucy5qcydcbmltcG9ydCB7IFByb21wdElucHV0TW9kZUluZGljYXRvciB9IGZyb20gJy4vUHJvbXB0SW5wdXRNb2RlSW5kaWNhdG9yLmpzJ1xuaW1wb3J0IHsgUHJvbXB0SW5wdXRRdWV1ZWRDb21tYW5kcyB9IGZyb20gJy4vUHJvbXB0SW5wdXRRdWV1ZWRDb21tYW5kcy5qcydcbmltcG9ydCB7IFByb21wdElucHV0U3Rhc2hOb3RpY2UgfSBmcm9tICcuL1Byb21wdElucHV0U3Rhc2hOb3RpY2UuanMnXG5pbXBvcnQgeyB1c2VNYXliZVRydW5jYXRlSW5wdXQgfSBmcm9tICcuL3VzZU1heWJlVHJ1bmNhdGVJbnB1dC5qcydcbmltcG9ydCB7IHVzZVByb21wdElucHV0UGxhY2Vob2xkZXIgfSBmcm9tICcuL3VzZVByb21wdElucHV0UGxhY2Vob2xkZXIuanMnXG5pbXBvcnQgeyB1c2VTaG93RmFzdEljb25IaW50IH0gZnJvbSAnLi91c2VTaG93RmFzdEljb25IaW50LmpzJ1xuaW1wb3J0IHsgdXNlU3dhcm1CYW5uZXIgfSBmcm9tICcuL3VzZVN3YXJtQmFubmVyLmpzJ1xuaW1wb3J0IHsgaXNOb25TcGFjZVByaW50YWJsZSwgaXNWaW1Nb2RlRW5hYmxlZCB9IGZyb20gJy4vdXRpbHMuanMnXG5cbnR5cGUgUHJvcHMgPSB7XG4gIGRlYnVnOiBib29sZWFuXG4gIGlkZVNlbGVjdGlvbjogSURFU2VsZWN0aW9uIHwgdW5kZWZpbmVkXG4gIHRvb2xQZXJtaXNzaW9uQ29udGV4dDogVG9vbFBlcm1pc3Npb25Db250ZXh0XG4gIHNldFRvb2xQZXJtaXNzaW9uQ29udGV4dDogKGN0eDogVG9vbFBlcm1pc3Npb25Db250ZXh0KSA9PiB2b2lkXG4gIGFwaUtleVN0YXR1czogVmVyaWZpY2F0aW9uU3RhdHVzXG4gIGNvbW1hbmRzOiBDb21tYW5kW11cbiAgYWdlbnRzOiBBZ2VudERlZmluaXRpb25bXVxuICBpc0xvYWRpbmc6IGJvb2xlYW5cbiAgdmVyYm9zZTogYm9vbGVhblxuICBtZXNzYWdlczogTWVzc2FnZVtdXG4gIG9uQXV0b1VwZGF0ZXJSZXN1bHQ6IChyZXN1bHQ6IEF1dG9VcGRhdGVyUmVzdWx0KSA9PiB2b2lkXG4gIGF1dG9VcGRhdGVyUmVzdWx0OiBBdXRvVXBkYXRlclJlc3VsdCB8IG51bGxcbiAgaW5wdXQ6IHN0cmluZ1xuICBvbklucHV0Q2hhbmdlOiAodmFsdWU6IHN0cmluZykgPT4gdm9pZFxuICBtb2RlOiBQcm9tcHRJbnB1dE1vZGVcbiAgb25Nb2RlQ2hhbmdlOiAobW9kZTogUHJvbXB0SW5wdXRNb2RlKSA9PiB2b2lkXG4gIHN0YXNoZWRQcm9tcHQ6XG4gICAgfCB7XG4gICAgICAgIHRleHQ6IHN0cmluZ1xuICAgICAgICBjdXJzb3JPZmZzZXQ6IG51bWJlclxuICAgICAgICBwYXN0ZWRDb250ZW50czogUmVjb3JkPG51bWJlciwgUGFzdGVkQ29udGVudD5cbiAgICAgIH1cbiAgICB8IHVuZGVmaW5lZFxuICBzZXRTdGFzaGVkUHJvbXB0OiAoXG4gICAgdmFsdWU6XG4gICAgICB8IHtcbiAgICAgICAgICB0ZXh0OiBzdHJpbmdcbiAgICAgICAgICBjdXJzb3JPZmZzZXQ6IG51bWJlclxuICAgICAgICAgIHBhc3RlZENvbnRlbnRzOiBSZWNvcmQ8bnVtYmVyLCBQYXN0ZWRDb250ZW50PlxuICAgICAgICB9XG4gICAgICB8IHVuZGVmaW5lZCxcbiAgKSA9PiB2b2lkXG4gIHN1Ym1pdENvdW50OiBudW1iZXJcbiAgb25TaG93TWVzc2FnZVNlbGVjdG9yOiAoKSA9PiB2b2lkXG4gIC8qKiBGdWxsc2NyZWVuIG1lc3NhZ2UgYWN0aW9uczogc2hpZnQr4oaRIGVudGVycyBjdXJzb3IuICovXG4gIG9uTWVzc2FnZUFjdGlvbnNFbnRlcj86ICgpID0+IHZvaWRcbiAgbWNwQ2xpZW50czogTUNQU2VydmVyQ29ubmVjdGlvbltdXG4gIHBhc3RlZENvbnRlbnRzOiBSZWNvcmQ8bnVtYmVyLCBQYXN0ZWRDb250ZW50PlxuICBzZXRQYXN0ZWRDb250ZW50czogUmVhY3QuRGlzcGF0Y2g8XG4gICAgUmVhY3QuU2V0U3RhdGVBY3Rpb248UmVjb3JkPG51bWJlciwgUGFzdGVkQ29udGVudD4+XG4gID5cbiAgdmltTW9kZTogVmltTW9kZVxuICBzZXRWaW1Nb2RlOiAobW9kZTogVmltTW9kZSkgPT4gdm9pZFxuICBzaG93QmFzaGVzRGlhbG9nOiBzdHJpbmcgfCBib29sZWFuXG4gIHNldFNob3dCYXNoZXNEaWFsb2c6IChzaG93OiBzdHJpbmcgfCBib29sZWFuKSA9PiB2b2lkXG4gIG9uRXhpdDogKCkgPT4gdm9pZFxuICBnZXRUb29sVXNlQ29udGV4dDogKFxuICAgIG1lc3NhZ2VzOiBNZXNzYWdlW10sXG4gICAgbmV3TWVzc2FnZXM6IE1lc3NhZ2VbXSxcbiAgICBhYm9ydENvbnRyb2xsZXI6IEFib3J0Q29udHJvbGxlcixcbiAgICBtYWluTG9vcE1vZGVsOiBzdHJpbmcsXG4gICkgPT4gUHJvY2Vzc1VzZXJJbnB1dENvbnRleHRcbiAgb25TdWJtaXQ6IChcbiAgICBpbnB1dDogc3RyaW5nLFxuICAgIGhlbHBlcnM6IFByb21wdElucHV0SGVscGVycyxcbiAgICBzcGVjdWxhdGlvbkFjY2VwdD86IHtcbiAgICAgIHN0YXRlOiBBY3RpdmVTcGVjdWxhdGlvblN0YXRlXG4gICAgICBzcGVjdWxhdGlvblNlc3Npb25UaW1lU2F2ZWRNczogbnVtYmVyXG4gICAgICBzZXRBcHBTdGF0ZTogKGY6IChwcmV2OiBBcHBTdGF0ZSkgPT4gQXBwU3RhdGUpID0+IHZvaWRcbiAgICB9LFxuICAgIG9wdGlvbnM/OiB7IGZyb21LZXliaW5kaW5nPzogYm9vbGVhbiB9LFxuICApID0+IFByb21pc2U8dm9pZD5cbiAgb25BZ2VudFN1Ym1pdD86IChcbiAgICBpbnB1dDogc3RyaW5nLFxuICAgIHRhc2s6IEluUHJvY2Vzc1RlYW1tYXRlVGFza1N0YXRlIHwgTG9jYWxBZ2VudFRhc2tTdGF0ZSxcbiAgICBoZWxwZXJzOiBQcm9tcHRJbnB1dEhlbHBlcnMsXG4gICkgPT4gUHJvbWlzZTx2b2lkPlxuICBpc1NlYXJjaGluZ0hpc3Rvcnk6IGJvb2xlYW5cbiAgc2V0SXNTZWFyY2hpbmdIaXN0b3J5OiAoaXNTZWFyY2hpbmc6IGJvb2xlYW4pID0+IHZvaWRcbiAgb25EaXNtaXNzU2lkZVF1ZXN0aW9uPzogKCkgPT4gdm9pZFxuICBpc1NpZGVRdWVzdGlvblZpc2libGU/OiBib29sZWFuXG4gIGhlbHBPcGVuOiBib29sZWFuXG4gIHNldEhlbHBPcGVuOiBSZWFjdC5EaXNwYXRjaDxSZWFjdC5TZXRTdGF0ZUFjdGlvbjxib29sZWFuPj5cbiAgaGFzU3VwcHJlc3NlZERpYWxvZ3M/OiBib29sZWFuXG4gIGlzTG9jYWxKU1hDb21tYW5kQWN0aXZlPzogYm9vbGVhblxuICBpbnNlcnRUZXh0UmVmPzogUmVhY3QuTXV0YWJsZVJlZk9iamVjdDx7XG4gICAgaW5zZXJ0OiAodGV4dDogc3RyaW5nKSA9PiB2b2lkXG4gICAgc2V0SW5wdXRXaXRoQ3Vyc29yOiAodmFsdWU6IHN0cmluZywgY3Vyc29yOiBudW1iZXIpID0+IHZvaWRcbiAgICBjdXJzb3JPZmZzZXQ6IG51bWJlclxuICB9IHwgbnVsbD5cbiAgdm9pY2VJbnRlcmltUmFuZ2U/OiB7IHN0YXJ0OiBudW1iZXI7IGVuZDogbnVtYmVyIH0gfCBudWxsXG59XG5cbi8vIEJvdHRvbSBzbG90IGhhcyBtYXhIZWlnaHQ9XCI1MCVcIjsgcmVzZXJ2ZSBsaW5lcyBmb3IgZm9vdGVyLCBib3JkZXIsIHN0YXR1cy5cbmNvbnN0IFBST01QVF9GT09URVJfTElORVMgPSA1XG5jb25zdCBNSU5fSU5QVVRfVklFV1BPUlRfTElORVMgPSAzXG5cbmZ1bmN0aW9uIFByb21wdElucHV0KHtcbiAgZGVidWcsXG4gIGlkZVNlbGVjdGlvbixcbiAgdG9vbFBlcm1pc3Npb25Db250ZXh0LFxuICBzZXRUb29sUGVybWlzc2lvbkNvbnRleHQsXG4gIGFwaUtleVN0YXR1cyxcbiAgY29tbWFuZHMsXG4gIGFnZW50cyxcbiAgaXNMb2FkaW5nLFxuICB2ZXJib3NlLFxuICBtZXNzYWdlcyxcbiAgb25BdXRvVXBkYXRlclJlc3VsdCxcbiAgYXV0b1VwZGF0ZXJSZXN1bHQsXG4gIGlucHV0LFxuICBvbklucHV0Q2hhbmdlLFxuICBtb2RlLFxuICBvbk1vZGVDaGFuZ2UsXG4gIHN0YXNoZWRQcm9tcHQsXG4gIHNldFN0YXNoZWRQcm9tcHQsXG4gIHN1Ym1pdENvdW50LFxuICBvblNob3dNZXNzYWdlU2VsZWN0b3IsXG4gIG9uTWVzc2FnZUFjdGlvbnNFbnRlcixcbiAgbWNwQ2xpZW50cyxcbiAgcGFzdGVkQ29udGVudHMsXG4gIHNldFBhc3RlZENvbnRlbnRzLFxuICB2aW1Nb2RlLFxuICBzZXRWaW1Nb2RlLFxuICBzaG93QmFzaGVzRGlhbG9nLFxuICBzZXRTaG93QmFzaGVzRGlhbG9nLFxuICBvbkV4aXQsXG4gIGdldFRvb2xVc2VDb250ZXh0LFxuICBvblN1Ym1pdDogb25TdWJtaXRQcm9wLFxuICBvbkFnZW50U3VibWl0LFxuICBpc1NlYXJjaGluZ0hpc3RvcnksXG4gIHNldElzU2VhcmNoaW5nSGlzdG9yeSxcbiAgb25EaXNtaXNzU2lkZVF1ZXN0aW9uLFxuICBpc1NpZGVRdWVzdGlvblZpc2libGUsXG4gIGhlbHBPcGVuLFxuICBzZXRIZWxwT3BlbixcbiAgaGFzU3VwcHJlc3NlZERpYWxvZ3MsXG4gIGlzTG9jYWxKU1hDb21tYW5kQWN0aXZlID0gZmFsc2UsXG4gIGluc2VydFRleHRSZWYsXG4gIHZvaWNlSW50ZXJpbVJhbmdlLFxufTogUHJvcHMpOiBSZWFjdC5SZWFjdE5vZGUge1xuICBjb25zdCBtYWluTG9vcE1vZGVsID0gdXNlTWFpbkxvb3BNb2RlbCgpXG4gIC8vIEEgbG9jYWwtanN4IGNvbW1hbmQgKGUuZy4sIC9tY3Agd2hpbGUgYWdlbnQgaXMgcnVubmluZykgcmVuZGVycyBhIGZ1bGwtXG4gIC8vIHNjcmVlbiBkaWFsb2cgb24gdG9wIG9mIFByb21wdElucHV0IHZpYSB0aGUgaW1tZWRpYXRlLWNvbW1hbmQgcGF0aCB3aXRoXG4gIC8vIHNob3VsZEhpZGVQcm9tcHRJbnB1dDogZmFsc2UuIFRob3NlIGRpYWxvZ3MgZG9uJ3QgcmVnaXN0ZXIgaW4gdGhlIG92ZXJsYXlcbiAgLy8gc3lzdGVtLCBzbyB0cmVhdCB0aGVtIGFzIGEgbW9kYWwgb3ZlcmxheSBoZXJlIHRvIHN0b3AgbmF2aWdhdGlvbiBrZXlzIGZyb21cbiAgLy8gbGVha2luZyBpbnRvIFRleHRJbnB1dC9mb290ZXIgaGFuZGxlcnMgYW5kIHN0YWNraW5nIGEgc2Vjb25kIGRpYWxvZy5cbiAgY29uc3QgaXNNb2RhbE92ZXJsYXlBY3RpdmUgPVxuICAgIHVzZUlzTW9kYWxPdmVybGF5QWN0aXZlKCkgfHwgaXNMb2NhbEpTWENvbW1hbmRBY3RpdmVcbiAgY29uc3QgW2lzQXV0b1VwZGF0aW5nLCBzZXRJc0F1dG9VcGRhdGluZ10gPSB1c2VTdGF0ZShmYWxzZSlcbiAgY29uc3QgW2V4aXRNZXNzYWdlLCBzZXRFeGl0TWVzc2FnZV0gPSB1c2VTdGF0ZTx7XG4gICAgc2hvdzogYm9vbGVhblxuICAgIGtleT86IHN0cmluZ1xuICB9Pih7IHNob3c6IGZhbHNlIH0pXG4gIGNvbnN0IFtjdXJzb3JPZmZzZXQsIHNldEN1cnNvck9mZnNldF0gPSB1c2VTdGF0ZTxudW1iZXI+KGlucHV0Lmxlbmd0aClcbiAgLy8gVHJhY2sgdGhlIGxhc3QgaW5wdXQgdmFsdWUgc2V0IHZpYSBpbnRlcm5hbCBoYW5kbGVycyBzbyB3ZSBjYW4gZGV0ZWN0XG4gIC8vIGV4dGVybmFsIGlucHV0IGNoYW5nZXMgKGUuZy4gc3BlZWNoLXRvLXRleHQgaW5qZWN0aW9uKSBhbmQgbW92ZSBjdXJzb3IgdG8gZW5kLlxuICBjb25zdCBsYXN0SW50ZXJuYWxJbnB1dFJlZiA9IFJlYWN0LnVzZVJlZihpbnB1dClcbiAgaWYgKGlucHV0ICE9PSBsYXN0SW50ZXJuYWxJbnB1dFJlZi5jdXJyZW50KSB7XG4gICAgLy8gSW5wdXQgY2hhbmdlZCBleHRlcm5hbGx5IChub3QgdGhyb3VnaCBhbnkgaW50ZXJuYWwgaGFuZGxlcikg4oCUIG1vdmUgY3Vyc29yIHRvIGVuZFxuICAgIHNldEN1cnNvck9mZnNldChpbnB1dC5sZW5ndGgpXG4gICAgbGFzdEludGVybmFsSW5wdXRSZWYuY3VycmVudCA9IGlucHV0XG4gIH1cbiAgLy8gV3JhcCBvbklucHV0Q2hhbmdlIHRvIHRyYWNrIGludGVybmFsIGNoYW5nZXMgYmVmb3JlIHRoZXkgdHJpZ2dlciByZS1yZW5kZXJcbiAgY29uc3QgdHJhY2tBbmRTZXRJbnB1dCA9IFJlYWN0LnVzZUNhbGxiYWNrKFxuICAgICh2YWx1ZTogc3RyaW5nKSA9PiB7XG4gICAgICBsYXN0SW50ZXJuYWxJbnB1dFJlZi5jdXJyZW50ID0gdmFsdWVcbiAgICAgIG9uSW5wdXRDaGFuZ2UodmFsdWUpXG4gICAgfSxcbiAgICBbb25JbnB1dENoYW5nZV0sXG4gIClcbiAgLy8gRXhwb3NlIGFuIGluc2VydFRleHQgZnVuY3Rpb24gc28gY2FsbGVycyAoZS5nLiBTVFQpIGNhbiBzcGxpY2UgdGV4dCBhdCB0aGVcbiAgLy8gY3VycmVudCBjdXJzb3IgcG9zaXRpb24gaW5zdGVhZCBvZiByZXBsYWNpbmcgdGhlIGVudGlyZSBpbnB1dC5cbiAgaWYgKGluc2VydFRleHRSZWYpIHtcbiAgICBpbnNlcnRUZXh0UmVmLmN1cnJlbnQgPSB7XG4gICAgICBjdXJzb3JPZmZzZXQsXG4gICAgICBpbnNlcnQ6ICh0ZXh0OiBzdHJpbmcpID0+IHtcbiAgICAgICAgY29uc3QgbmVlZHNTcGFjZSA9XG4gICAgICAgICAgY3Vyc29yT2Zmc2V0ID09PSBpbnB1dC5sZW5ndGggJiZcbiAgICAgICAgICBpbnB1dC5sZW5ndGggPiAwICYmXG4gICAgICAgICAgIS9cXHMkLy50ZXN0KGlucHV0KVxuICAgICAgICBjb25zdCBpbnNlcnRUZXh0ID0gbmVlZHNTcGFjZSA/ICcgJyArIHRleHQgOiB0ZXh0XG4gICAgICAgIGNvbnN0IG5ld1ZhbHVlID1cbiAgICAgICAgICBpbnB1dC5zbGljZSgwLCBjdXJzb3JPZmZzZXQpICsgaW5zZXJ0VGV4dCArIGlucHV0LnNsaWNlKGN1cnNvck9mZnNldClcbiAgICAgICAgbGFzdEludGVybmFsSW5wdXRSZWYuY3VycmVudCA9IG5ld1ZhbHVlXG4gICAgICAgIG9uSW5wdXRDaGFuZ2UobmV3VmFsdWUpXG4gICAgICAgIHNldEN1cnNvck9mZnNldChjdXJzb3JPZmZzZXQgKyBpbnNlcnRUZXh0Lmxlbmd0aClcbiAgICAgIH0sXG4gICAgICBzZXRJbnB1dFdpdGhDdXJzb3I6ICh2YWx1ZTogc3RyaW5nLCBjdXJzb3I6IG51bWJlcikgPT4ge1xuICAgICAgICBsYXN0SW50ZXJuYWxJbnB1dFJlZi5jdXJyZW50ID0gdmFsdWVcbiAgICAgICAgb25JbnB1dENoYW5nZSh2YWx1ZSlcbiAgICAgICAgc2V0Q3Vyc29yT2Zmc2V0KGN1cnNvcilcbiAgICAgIH0sXG4gICAgfVxuICB9XG4gIGNvbnN0IHN0b3JlID0gdXNlQXBwU3RhdGVTdG9yZSgpXG4gIGNvbnN0IHNldEFwcFN0YXRlID0gdXNlU2V0QXBwU3RhdGUoKVxuICBjb25zdCB0YXNrcyA9IHVzZUFwcFN0YXRlKHMgPT4gcy50YXNrcylcbiAgY29uc3QgcmVwbEJyaWRnZUNvbm5lY3RlZCA9IHVzZUFwcFN0YXRlKHMgPT4gcy5yZXBsQnJpZGdlQ29ubmVjdGVkKVxuICBjb25zdCByZXBsQnJpZGdlRXhwbGljaXQgPSB1c2VBcHBTdGF0ZShzID0+IHMucmVwbEJyaWRnZUV4cGxpY2l0KVxuICBjb25zdCByZXBsQnJpZGdlUmVjb25uZWN0aW5nID0gdXNlQXBwU3RhdGUocyA9PiBzLnJlcGxCcmlkZ2VSZWNvbm5lY3RpbmcpXG4gIC8vIE11c3QgbWF0Y2ggQnJpZGdlU3RhdHVzSW5kaWNhdG9yJ3MgcmVuZGVyIGNvbmRpdGlvbiAoUHJvbXB0SW5wdXRGb290ZXIudHN4KSDigJRcbiAgLy8gdGhlIHBpbGwgcmV0dXJucyBudWxsIGZvciBpbXBsaWNpdC1hbmQtbm90LXJlY29ubmVjdGluZywgc28gbmF2IG11c3QgdG9vLFxuICAvLyBvdGhlcndpc2UgYnJpZGdlIGJlY29tZXMgYW4gaW52aXNpYmxlIHNlbGVjdGlvbiBzdG9wLlxuICBjb25zdCBicmlkZ2VGb290ZXJWaXNpYmxlID1cbiAgICByZXBsQnJpZGdlQ29ubmVjdGVkICYmIChyZXBsQnJpZGdlRXhwbGljaXQgfHwgcmVwbEJyaWRnZVJlY29ubmVjdGluZylcbiAgLy8gVG11eCBwaWxsIChhbnQtb25seSkg4oCUIHZpc2libGUgd2hlbiB0aGVyZSdzIGFuIGFjdGl2ZSB0dW5nc3RlbiBzZXNzaW9uXG4gIGNvbnN0IGhhc1R1bmdzdGVuU2Vzc2lvbiA9IHVzZUFwcFN0YXRlKFxuICAgIHMgPT5cbiAgICAgIFwiZXh0ZXJuYWxcIiA9PT0gJ2FudCcgJiYgcy50dW5nc3RlbkFjdGl2ZVNlc3Npb24gIT09IHVuZGVmaW5lZCxcbiAgKVxuICBjb25zdCB0bXV4Rm9vdGVyVmlzaWJsZSA9XG4gICAgXCJleHRlcm5hbFwiID09PSAnYW50JyAmJiBoYXNUdW5nc3RlblNlc3Npb25cbiAgLy8gV2ViQnJvd3NlciBwaWxsIOKAlCB2aXNpYmxlIHdoZW4gYSBicm93c2VyIGlzIG9wZW5cbiAgY29uc3QgYmFnZWxGb290ZXJWaXNpYmxlID0gdXNlQXBwU3RhdGUocyA9PlxuICAgICAgICBmYWxzZSxcbiAgKVxuICBjb25zdCB0ZWFtQ29udGV4dCA9IHVzZUFwcFN0YXRlKHMgPT4gcy50ZWFtQ29udGV4dClcbiAgY29uc3QgcXVldWVkQ29tbWFuZHMgPSB1c2VDb21tYW5kUXVldWUoKVxuICBjb25zdCBwcm9tcHRTdWdnZXN0aW9uU3RhdGUgPSB1c2VBcHBTdGF0ZShzID0+IHMucHJvbXB0U3VnZ2VzdGlvbilcbiAgY29uc3Qgc3BlY3VsYXRpb24gPSB1c2VBcHBTdGF0ZShzID0+IHMuc3BlY3VsYXRpb24pXG4gIGNvbnN0IHNwZWN1bGF0aW9uU2Vzc2lvblRpbWVTYXZlZE1zID0gdXNlQXBwU3RhdGUoXG4gICAgcyA9PiBzLnNwZWN1bGF0aW9uU2Vzc2lvblRpbWVTYXZlZE1zLFxuICApXG4gIGNvbnN0IHZpZXdpbmdBZ2VudFRhc2tJZCA9IHVzZUFwcFN0YXRlKHMgPT4gcy52aWV3aW5nQWdlbnRUYXNrSWQpXG4gIGNvbnN0IHZpZXdTZWxlY3Rpb25Nb2RlID0gdXNlQXBwU3RhdGUocyA9PiBzLnZpZXdTZWxlY3Rpb25Nb2RlKVxuICBjb25zdCBzaG93U3Bpbm5lclRyZWUgPSB1c2VBcHBTdGF0ZShzID0+IHMuZXhwYW5kZWRWaWV3KSA9PT0gJ3RlYW1tYXRlcydcbiAgY29uc3QgeyBjb21wYW5pb246IF9jb21wYW5pb24sIGNvbXBhbmlvbk11dGVkIH0gPSBmZWF0dXJlKCdCVUREWScpXG4gICAgPyBnZXRHbG9iYWxDb25maWcoKVxuICAgIDogeyBjb21wYW5pb246IHVuZGVmaW5lZCwgY29tcGFuaW9uTXV0ZWQ6IHVuZGVmaW5lZCB9XG4gIGNvbnN0IGNvbXBhbmlvbkZvb3RlclZpc2libGUgPSAhIV9jb21wYW5pb24gJiYgIWNvbXBhbmlvbk11dGVkXG4gIC8vIEJyaWVmIG1vZGU6IEJyaWVmU3Bpbm5lci9CcmllZklkbGVTdGF0dXMgb3duIHRoZSAyLXJvdyBmb290cHJpbnQgYWJvdmVcbiAgLy8gdGhlIGlucHV0LiBEcm9wcGluZyBtYXJnaW5Ub3AgaGVyZSBsZXRzIHRoZSBzcGlubmVyIHNpdCBmbHVzaCBhZ2FpbnN0XG4gIC8vIHRoZSBpbnB1dCBiYXIuIHZpZXdpbmdBZ2VudFRhc2tJZCBtaXJyb3JzIHRoZSBnYXRlIG9uIGJvdGggKFNwaW5uZXIudHN4LFxuICAvLyBSRVBMLnRzeCkg4oCUIHRlYW1tYXRlIHZpZXcgZmFsbHMgYmFjayB0byBTcGlubmVyV2l0aFZlcmJJbm5lciB3aGljaCBoYXNcbiAgLy8gaXRzIG93biBtYXJnaW5Ub3AsIHNvIHRoZSBnYXAgc3RheXMgZXZlbiB3aXRob3V0IG91cnMuXG4gIGNvbnN0IGJyaWVmT3duc0dhcCA9XG4gICAgZmVhdHVyZSgnS0FJUk9TJykgfHwgZmVhdHVyZSgnS0FJUk9TX0JSSUVGJylcbiAgICAgID8gLy8gYmlvbWUtaWdub3JlIGxpbnQvY29ycmVjdG5lc3MvdXNlSG9va0F0VG9wTGV2ZWw6IGZlYXR1cmUoKSBpcyBhIGNvbXBpbGUtdGltZSBjb25zdGFudFxuICAgICAgICB1c2VBcHBTdGF0ZShzID0+IHMuaXNCcmllZk9ubHkpICYmICF2aWV3aW5nQWdlbnRUYXNrSWRcbiAgICAgIDogZmFsc2VcbiAgY29uc3QgbWFpbkxvb3BNb2RlbF8gPSB1c2VBcHBTdGF0ZShzID0+IHMubWFpbkxvb3BNb2RlbClcbiAgY29uc3QgbWFpbkxvb3BNb2RlbEZvclNlc3Npb24gPSB1c2VBcHBTdGF0ZShzID0+IHMubWFpbkxvb3BNb2RlbEZvclNlc3Npb24pXG4gIGNvbnN0IHRoaW5raW5nRW5hYmxlZCA9IHVzZUFwcFN0YXRlKHMgPT4gcy50aGlua2luZ0VuYWJsZWQpXG4gIGNvbnN0IGlzRmFzdE1vZGUgPSB1c2VBcHBTdGF0ZShzID0+XG4gICAgaXNGYXN0TW9kZUVuYWJsZWQoKSA/IHMuZmFzdE1vZGUgOiBmYWxzZSxcbiAgKVxuICBjb25zdCBlZmZvcnRWYWx1ZSA9IHVzZUFwcFN0YXRlKHMgPT4gcy5lZmZvcnRWYWx1ZSlcbiAgY29uc3Qgdmlld2VkVGVhbW1hdGUgPSBnZXRWaWV3ZWRUZWFtbWF0ZVRhc2soc3RvcmUuZ2V0U3RhdGUoKSlcbiAgY29uc3Qgdmlld2luZ0FnZW50TmFtZSA9IHZpZXdlZFRlYW1tYXRlPy5pZGVudGl0eS5hZ2VudE5hbWVcbiAgLy8gaWRlbnRpdHkuY29sb3IgaXMgdHlwZWQgYXMgYHN0cmluZyB8IHVuZGVmaW5lZGAgKG5vdCBBZ2VudENvbG9yTmFtZSkgYmVjYXVzZVxuICAvLyB0ZWFtbWF0ZSBpZGVudGl0eSBjb21lcyBmcm9tIGZpbGUtYmFzZWQgY29uZmlnLiBWYWxpZGF0ZSBiZWZvcmUgY2FzdGluZyB0b1xuICAvLyBlbnN1cmUgd2Ugb25seSB1c2UgdmFsaWQgY29sb3IgbmFtZXMgKGZhbGxzIGJhY2sgdG8gY3lhbiBpZiBpbnZhbGlkKS5cbiAgY29uc3Qgdmlld2luZ0FnZW50Q29sb3IgPVxuICAgIHZpZXdlZFRlYW1tYXRlPy5pZGVudGl0eS5jb2xvciAmJlxuICAgIEFHRU5UX0NPTE9SUy5pbmNsdWRlcyh2aWV3ZWRUZWFtbWF0ZS5pZGVudGl0eS5jb2xvciBhcyBBZ2VudENvbG9yTmFtZSlcbiAgICAgID8gKHZpZXdlZFRlYW1tYXRlLmlkZW50aXR5LmNvbG9yIGFzIEFnZW50Q29sb3JOYW1lKVxuICAgICAgOiB1bmRlZmluZWRcbiAgLy8gSW4tcHJvY2VzcyB0ZWFtbWF0ZXMgc29ydGVkIGFscGhhYmV0aWNhbGx5IGZvciBmb290ZXIgdGVhbSBzZWxlY3RvclxuICBjb25zdCBpblByb2Nlc3NUZWFtbWF0ZXMgPSB1c2VNZW1vKFxuICAgICgpID0+IGdldFJ1bm5pbmdUZWFtbWF0ZXNTb3J0ZWQodGFza3MpLFxuICAgIFt0YXNrc10sXG4gIClcblxuICAvLyBUZWFtIG1vZGU6IGFsbCBiYWNrZ3JvdW5kIHRhc2tzIGFyZSBpbi1wcm9jZXNzIHRlYW1tYXRlc1xuICBjb25zdCBpc1RlYW1tYXRlTW9kZSA9XG4gICAgaW5Qcm9jZXNzVGVhbW1hdGVzLmxlbmd0aCA+IDAgfHwgdmlld2VkVGVhbW1hdGUgIT09IHVuZGVmaW5lZFxuXG4gIC8vIFdoZW4gdmlld2luZyBhIHRlYW1tYXRlLCBzaG93IHRoZWlyIHBlcm1pc3Npb24gbW9kZSBpbiB0aGUgZm9vdGVyIGluc3RlYWQgb2YgdGhlIGxlYWRlcidzXG4gIGNvbnN0IGVmZmVjdGl2ZVRvb2xQZXJtaXNzaW9uQ29udGV4dCA9IHVzZU1lbW8oKCk6IFRvb2xQZXJtaXNzaW9uQ29udGV4dCA9PiB7XG4gICAgaWYgKHZpZXdlZFRlYW1tYXRlKSB7XG4gICAgICByZXR1cm4ge1xuICAgICAgICAuLi50b29sUGVybWlzc2lvbkNvbnRleHQsXG4gICAgICAgIG1vZGU6IHZpZXdlZFRlYW1tYXRlLnBlcm1pc3Npb25Nb2RlLFxuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gdG9vbFBlcm1pc3Npb25Db250ZXh0XG4gIH0sIFt2aWV3ZWRUZWFtbWF0ZSwgdG9vbFBlcm1pc3Npb25Db250ZXh0XSlcbiAgY29uc3QgeyBoaXN0b3J5UXVlcnksIHNldEhpc3RvcnlRdWVyeSwgaGlzdG9yeU1hdGNoLCBoaXN0b3J5RmFpbGVkTWF0Y2ggfSA9XG4gICAgdXNlSGlzdG9yeVNlYXJjaChcbiAgICAgIGVudHJ5ID0+IHtcbiAgICAgICAgc2V0UGFzdGVkQ29udGVudHMoZW50cnkucGFzdGVkQ29udGVudHMpXG4gICAgICAgIHZvaWQgb25TdWJtaXQoZW50cnkuZGlzcGxheSlcbiAgICAgIH0sXG4gICAgICBpbnB1dCxcbiAgICAgIHRyYWNrQW5kU2V0SW5wdXQsXG4gICAgICBzZXRDdXJzb3JPZmZzZXQsXG4gICAgICBjdXJzb3JPZmZzZXQsXG4gICAgICBvbk1vZGVDaGFuZ2UsXG4gICAgICBtb2RlLFxuICAgICAgaXNTZWFyY2hpbmdIaXN0b3J5LFxuICAgICAgc2V0SXNTZWFyY2hpbmdIaXN0b3J5LFxuICAgICAgc2V0UGFzdGVkQ29udGVudHMsXG4gICAgICBwYXN0ZWRDb250ZW50cyxcbiAgICApXG4gIC8vIENvdW50ZXIgZm9yIHBhc3RlIElEcyAoc2hhcmVkIGJldHdlZW4gaW1hZ2VzIGFuZCB0ZXh0KS5cbiAgLy8gQ29tcHV0ZSBpbml0aWFsIHZhbHVlIG9uY2UgZnJvbSBleGlzdGluZyBtZXNzYWdlcyAoZm9yIC0tY29udGludWUvLS1yZXN1bWUpLlxuICAvLyB1c2VSZWYoZm4oKSkgZXZhbHVhdGVzIGZuKCkgb24gZXZlcnkgcmVuZGVyIGFuZCBkaXNjYXJkcyB0aGUgcmVzdWx0IGFmdGVyXG4gIC8vIG1vdW50IOKAlCBnZXRJbml0aWFsUGFzdGVJZCB3YWxrcyBhbGwgbWVzc2FnZXMgKyByZWdleC1zY2FucyB0ZXh0IGJsb2NrcyxcbiAgLy8gc28gZ3VhcmQgd2l0aCBhIGxhenktaW5pdCBwYXR0ZXJuIHRvIHJ1biBpdCBleGFjdGx5IG9uY2UuXG4gIGNvbnN0IG5leHRQYXN0ZUlkUmVmID0gdXNlUmVmKC0xKVxuICBpZiAobmV4dFBhc3RlSWRSZWYuY3VycmVudCA9PT0gLTEpIHtcbiAgICBuZXh0UGFzdGVJZFJlZi5jdXJyZW50ID0gZ2V0SW5pdGlhbFBhc3RlSWQobWVzc2FnZXMpXG4gIH1cbiAgLy8gQXJtZWQgYnkgb25JbWFnZVBhc3RlOyBpZiB0aGUgdmVyeSBuZXh0IGtleXN0cm9rZSBpcyBhIG5vbi1zcGFjZVxuICAvLyBwcmludGFibGUsIGlucHV0RmlsdGVyIHByZXBlbmRzIGEgc3BhY2UgYmVmb3JlIGl0LiBBbnkgb3RoZXIgaW5wdXRcbiAgLy8gKGFycm93LCBlc2NhcGUsIGJhY2tzcGFjZSwgcGFzdGUsIHNwYWNlKSBkaXNhcm1zIHdpdGhvdXQgaW5zZXJ0aW5nLlxuICBjb25zdCBwZW5kaW5nU3BhY2VBZnRlclBpbGxSZWYgPSB1c2VSZWYoZmFsc2UpXG5cbiAgY29uc3QgW3Nob3dUZWFtc0RpYWxvZywgc2V0U2hvd1RlYW1zRGlhbG9nXSA9IHVzZVN0YXRlKGZhbHNlKVxuICBjb25zdCBbc2hvd0JyaWRnZURpYWxvZywgc2V0U2hvd0JyaWRnZURpYWxvZ10gPSB1c2VTdGF0ZShmYWxzZSlcbiAgY29uc3QgW3RlYW1tYXRlRm9vdGVySW5kZXgsIHNldFRlYW1tYXRlRm9vdGVySW5kZXhdID0gdXNlU3RhdGUoMClcbiAgLy8gLTEgc2VudGluZWw6IHRhc2tzIHBpbGwgaXMgc2VsZWN0ZWQgYnV0IG5vIHNwZWNpZmljIGFnZW50IHJvdyBpcyBzZWxlY3RlZCB5ZXQuXG4gIC8vIEZpcnN0IOKGkyBzZWxlY3RzIHRoZSBwaWxsLCBzZWNvbmQg4oaTIG1vdmVzIHRvIHJvdyAwLiBQcmV2ZW50cyBkb3VibGUtc2VsZWN0XG4gIC8vIG9mIHBpbGwgKyByb3cgd2hlbiBib3RoIGJnIHRhc2tzIChwaWxsKSBhbmQgZm9ya2VkIGFnZW50cyAocm93cykgYXJlIHZpc2libGUuXG4gIGNvbnN0IGNvb3JkaW5hdG9yVGFza0luZGV4ID0gdXNlQXBwU3RhdGUocyA9PiBzLmNvb3JkaW5hdG9yVGFza0luZGV4KVxuICBjb25zdCBzZXRDb29yZGluYXRvclRhc2tJbmRleCA9IHVzZUNhbGxiYWNrKFxuICAgICh2OiBudW1iZXIgfCAoKHByZXY6IG51bWJlcikgPT4gbnVtYmVyKSkgPT5cbiAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4ge1xuICAgICAgICBjb25zdCBuZXh0ID0gdHlwZW9mIHYgPT09ICdmdW5jdGlvbicgPyB2KHByZXYuY29vcmRpbmF0b3JUYXNrSW5kZXgpIDogdlxuICAgICAgICBpZiAobmV4dCA9PT0gcHJldi5jb29yZGluYXRvclRhc2tJbmRleCkgcmV0dXJuIHByZXZcbiAgICAgICAgcmV0dXJuIHsgLi4ucHJldiwgY29vcmRpbmF0b3JUYXNrSW5kZXg6IG5leHQgfVxuICAgICAgfSksXG4gICAgW3NldEFwcFN0YXRlXSxcbiAgKVxuICBjb25zdCBjb29yZGluYXRvclRhc2tDb3VudCA9IHVzZUNvb3JkaW5hdG9yVGFza0NvdW50KClcbiAgLy8gVGhlIHBpbGwgKEJhY2tncm91bmRUYXNrU3RhdHVzKSBvbmx5IHJlbmRlcnMgd2hlbiBub24tbG9jYWxfYWdlbnQgYmcgdGFza3NcbiAgLy8gZXhpc3QuIFdoZW4gb25seSBsb2NhbF9hZ2VudCB0YXNrcyBhcmUgcnVubmluZyAoY29vcmRpbmF0b3IvZm9yayBtb2RlKSwgdGhlXG4gIC8vIHBpbGwgaXMgYWJzZW50LCBzbyB0aGUgLTEgc2VudGluZWwgd291bGQgbGVhdmUgbm90aGluZyB2aXN1YWxseSBzZWxlY3RlZC5cbiAgLy8gSW4gdGhhdCBjYXNlLCBza2lwIC0xIGFuZCB0cmVhdCAwIGFzIHRoZSBtaW5pbXVtIHNlbGVjdGFibGUgaW5kZXguXG4gIGNvbnN0IGhhc0JnVGFza1BpbGwgPSB1c2VNZW1vKFxuICAgICgpID0+XG4gICAgICBPYmplY3QudmFsdWVzKHRhc2tzKS5zb21lKFxuICAgICAgICB0ID0+XG4gICAgICAgICAgaXNCYWNrZ3JvdW5kVGFzayh0KSAmJlxuICAgICAgICAgICEoXCJleHRlcm5hbFwiID09PSAnYW50JyAmJiBpc1BhbmVsQWdlbnRUYXNrKHQpKSxcbiAgICAgICksXG4gICAgW3Rhc2tzXSxcbiAgKVxuICBjb25zdCBtaW5Db29yZGluYXRvckluZGV4ID0gaGFzQmdUYXNrUGlsbCA/IC0xIDogMFxuICAvLyBDbGFtcCBpbmRleCB3aGVuIHRhc2tzIGNvbXBsZXRlIGFuZCB0aGUgbGlzdCBzaHJpbmtzIGJlbmVhdGggdGhlIGN1cnNvclxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGlmIChjb29yZGluYXRvclRhc2tJbmRleCA+PSBjb29yZGluYXRvclRhc2tDb3VudCkge1xuICAgICAgc2V0Q29vcmRpbmF0b3JUYXNrSW5kZXgoXG4gICAgICAgIE1hdGgubWF4KG1pbkNvb3JkaW5hdG9ySW5kZXgsIGNvb3JkaW5hdG9yVGFza0NvdW50IC0gMSksXG4gICAgICApXG4gICAgfSBlbHNlIGlmIChjb29yZGluYXRvclRhc2tJbmRleCA8IG1pbkNvb3JkaW5hdG9ySW5kZXgpIHtcbiAgICAgIHNldENvb3JkaW5hdG9yVGFza0luZGV4KG1pbkNvb3JkaW5hdG9ySW5kZXgpXG4gICAgfVxuICB9LCBbY29vcmRpbmF0b3JUYXNrQ291bnQsIGNvb3JkaW5hdG9yVGFza0luZGV4LCBtaW5Db29yZGluYXRvckluZGV4XSlcbiAgY29uc3QgW2lzUGFzdGluZywgc2V0SXNQYXN0aW5nXSA9IHVzZVN0YXRlKGZhbHNlKVxuICBjb25zdCBbaXNFeHRlcm5hbEVkaXRvckFjdGl2ZSwgc2V0SXNFeHRlcm5hbEVkaXRvckFjdGl2ZV0gPSB1c2VTdGF0ZShmYWxzZSlcbiAgY29uc3QgW3Nob3dNb2RlbFBpY2tlciwgc2V0U2hvd01vZGVsUGlja2VyXSA9IHVzZVN0YXRlKGZhbHNlKVxuICBjb25zdCBbc2hvd1F1aWNrT3Blbiwgc2V0U2hvd1F1aWNrT3Blbl0gPSB1c2VTdGF0ZShmYWxzZSlcbiAgY29uc3QgW3Nob3dHbG9iYWxTZWFyY2gsIHNldFNob3dHbG9iYWxTZWFyY2hdID0gdXNlU3RhdGUoZmFsc2UpXG4gIGNvbnN0IFtzaG93SGlzdG9yeVBpY2tlciwgc2V0U2hvd0hpc3RvcnlQaWNrZXJdID0gdXNlU3RhdGUoZmFsc2UpXG4gIGNvbnN0IFtzaG93RmFzdE1vZGVQaWNrZXIsIHNldFNob3dGYXN0TW9kZVBpY2tlcl0gPSB1c2VTdGF0ZShmYWxzZSlcbiAgY29uc3QgW3Nob3dUaGlua2luZ1RvZ2dsZSwgc2V0U2hvd1RoaW5raW5nVG9nZ2xlXSA9IHVzZVN0YXRlKGZhbHNlKVxuICBjb25zdCBbc2hvd0F1dG9Nb2RlT3B0SW4sIHNldFNob3dBdXRvTW9kZU9wdEluXSA9IHVzZVN0YXRlKGZhbHNlKVxuICBjb25zdCBbcHJldmlvdXNNb2RlQmVmb3JlQXV0bywgc2V0UHJldmlvdXNNb2RlQmVmb3JlQXV0b10gPVxuICAgIHVzZVN0YXRlPFBlcm1pc3Npb25Nb2RlIHwgbnVsbD4obnVsbClcbiAgY29uc3QgYXV0b01vZGVPcHRJblRpbWVvdXRSZWYgPSB1c2VSZWY8Tm9kZUpTLlRpbWVvdXQgfCBudWxsPihudWxsKVxuXG4gIC8vIENoZWNrIGlmIGN1cnNvciBpcyBvbiB0aGUgZmlyc3QgbGluZSBvZiBpbnB1dFxuICBjb25zdCBpc0N1cnNvck9uRmlyc3RMaW5lID0gdXNlTWVtbygoKSA9PiB7XG4gICAgY29uc3QgZmlyc3ROZXdsaW5lSW5kZXggPSBpbnB1dC5pbmRleE9mKCdcXG4nKVxuICAgIGlmIChmaXJzdE5ld2xpbmVJbmRleCA9PT0gLTEpIHtcbiAgICAgIHJldHVybiB0cnVlIC8vIE5vIG5ld2xpbmVzLCBjdXJzb3IgaXMgYWx3YXlzIG9uIGZpcnN0IGxpbmVcbiAgICB9XG4gICAgcmV0dXJuIGN1cnNvck9mZnNldCA8PSBmaXJzdE5ld2xpbmVJbmRleFxuICB9LCBbaW5wdXQsIGN1cnNvck9mZnNldF0pXG5cbiAgY29uc3QgaXNDdXJzb3JPbkxhc3RMaW5lID0gdXNlTWVtbygoKSA9PiB7XG4gICAgY29uc3QgbGFzdE5ld2xpbmVJbmRleCA9IGlucHV0Lmxhc3RJbmRleE9mKCdcXG4nKVxuICAgIGlmIChsYXN0TmV3bGluZUluZGV4ID09PSAtMSkge1xuICAgICAgcmV0dXJuIHRydWUgLy8gTm8gbmV3bGluZXMsIGN1cnNvciBpcyBhbHdheXMgb24gbGFzdCBsaW5lXG4gICAgfVxuICAgIHJldHVybiBjdXJzb3JPZmZzZXQgPiBsYXN0TmV3bGluZUluZGV4XG4gIH0sIFtpbnB1dCwgY3Vyc29yT2Zmc2V0XSlcblxuICAvLyBEZXJpdmUgdGVhbSBpbmZvIGZyb20gdGVhbUNvbnRleHQgKG5vIGZpbGVzeXN0ZW0gSS9PIG5lZWRlZClcbiAgLy8gQSBzZXNzaW9uIGNhbiBvbmx5IGxlYWQgb25lIHRlYW0gYXQgYSB0aW1lXG4gIGNvbnN0IGNhY2hlZFRlYW1zOiBUZWFtU3VtbWFyeVtdID0gdXNlTWVtbygoKSA9PiB7XG4gICAgaWYgKCFpc0FnZW50U3dhcm1zRW5hYmxlZCgpKSByZXR1cm4gW11cbiAgICAvLyBJbi1wcm9jZXNzIG1vZGUgdXNlcyBTaGlmdCtEb3duL1VwIG5hdmlnYXRpb24gaW5zdGVhZCBvZiBmb290ZXIgbWVudVxuICAgIGlmIChpc0luUHJvY2Vzc0VuYWJsZWQoKSkgcmV0dXJuIFtdXG4gICAgaWYgKCF0ZWFtQ29udGV4dCkge1xuICAgICAgcmV0dXJuIFtdXG4gICAgfVxuICAgIGNvbnN0IHRlYW1tYXRlQ291bnQgPSBjb3VudChcbiAgICAgIE9iamVjdC52YWx1ZXModGVhbUNvbnRleHQudGVhbW1hdGVzKSxcbiAgICAgIHQgPT4gdC5uYW1lICE9PSAndGVhbS1sZWFkJyxcbiAgICApXG4gICAgcmV0dXJuIFtcbiAgICAgIHtcbiAgICAgICAgbmFtZTogdGVhbUNvbnRleHQudGVhbU5hbWUsXG4gICAgICAgIG1lbWJlckNvdW50OiB0ZWFtbWF0ZUNvdW50LFxuICAgICAgICBydW5uaW5nQ291bnQ6IDAsXG4gICAgICAgIGlkbGVDb3VudDogMCxcbiAgICAgIH0sXG4gICAgXVxuICB9LCBbdGVhbUNvbnRleHRdKVxuXG4gIC8vIOKUgOKUgOKUgCBGb290ZXIgcGlsbCBuYXZpZ2F0aW9uIOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgOKUgFxuICAvLyBXaGljaCBwaWxscyByZW5kZXIgYmVsb3cgdGhlIGlucHV0IGJveC4gT3JkZXIgaGVyZSBJUyB0aGUgbmF2IG9yZGVyXG4gIC8vIChkb3duL3JpZ2h0ID0gZm9yd2FyZCwgdXAvbGVmdCA9IGJhY2spLiBTZWxlY3Rpb24gbGl2ZXMgaW4gQXBwU3RhdGUgc29cbiAgLy8gcGlsbHMgcmVuZGVyZWQgb3V0c2lkZSBQcm9tcHRJbnB1dCAoQ29tcGFuaW9uU3ByaXRlKSBjYW4gcmVhZCBmb2N1cy5cbiAgY29uc3QgcnVubmluZ1Rhc2tDb3VudCA9IHVzZU1lbW8oXG4gICAgKCkgPT4gY291bnQoT2JqZWN0LnZhbHVlcyh0YXNrcyksIHQgPT4gdC5zdGF0dXMgPT09ICdydW5uaW5nJyksXG4gICAgW3Rhc2tzXSxcbiAgKVxuICAvLyBQYW5lbCBzaG93cyByZXRhaW5lZC1jb21wbGV0ZWQgYWdlbnRzIHRvbyAoZ2V0VmlzaWJsZUFnZW50VGFza3MpLCBzbyB0aGVcbiAgLy8gcGlsbCBtdXN0IHN0YXkgbmF2aWdhYmxlIHdoZW5ldmVyIHRoZSBwYW5lbCBoYXMgcm93cyDigJQgbm90IGp1c3Qgd2hlblxuICAvLyBzb21ldGhpbmcgaXMgcnVubmluZy5cbiAgY29uc3QgdGFza3NGb290ZXJWaXNpYmxlID1cbiAgICAocnVubmluZ1Rhc2tDb3VudCA+IDAgfHxcbiAgICAgIChcImV4dGVybmFsXCIgPT09ICdhbnQnICYmIGNvb3JkaW5hdG9yVGFza0NvdW50ID4gMCkpICYmXG4gICAgIXNob3VsZEhpZGVUYXNrc0Zvb3Rlcih0YXNrcywgc2hvd1NwaW5uZXJUcmVlKVxuICBjb25zdCB0ZWFtc0Zvb3RlclZpc2libGUgPSBjYWNoZWRUZWFtcy5sZW5ndGggPiAwXG5cbiAgY29uc3QgZm9vdGVySXRlbXMgPSB1c2VNZW1vKFxuICAgICgpID0+XG4gICAgICBbXG4gICAgICAgIHRhc2tzRm9vdGVyVmlzaWJsZSAmJiAndGFza3MnLFxuICAgICAgICB0bXV4Rm9vdGVyVmlzaWJsZSAmJiAndG11eCcsXG4gICAgICAgIGJhZ2VsRm9vdGVyVmlzaWJsZSAmJiAnYmFnZWwnLFxuICAgICAgICB0ZWFtc0Zvb3RlclZpc2libGUgJiYgJ3RlYW1zJyxcbiAgICAgICAgYnJpZGdlRm9vdGVyVmlzaWJsZSAmJiAnYnJpZGdlJyxcbiAgICAgICAgY29tcGFuaW9uRm9vdGVyVmlzaWJsZSAmJiAnY29tcGFuaW9uJyxcbiAgICAgIF0uZmlsdGVyKEJvb2xlYW4pIGFzIEZvb3Rlckl0ZW1bXSxcbiAgICBbXG4gICAgICB0YXNrc0Zvb3RlclZpc2libGUsXG4gICAgICB0bXV4Rm9vdGVyVmlzaWJsZSxcbiAgICAgIGJhZ2VsRm9vdGVyVmlzaWJsZSxcbiAgICAgIHRlYW1zRm9vdGVyVmlzaWJsZSxcbiAgICAgIGJyaWRnZUZvb3RlclZpc2libGUsXG4gICAgICBjb21wYW5pb25Gb290ZXJWaXNpYmxlLFxuICAgIF0sXG4gIClcblxuICAvLyBFZmZlY3RpdmUgc2VsZWN0aW9uOiBudWxsIGlmIHRoZSBzZWxlY3RlZCBwaWxsIHN0b3BwZWQgcmVuZGVyaW5nIChicmlkZ2VcbiAgLy8gZGlzY29ubmVjdGVkLCB0YXNrIGZpbmlzaGVkKS4gVGhlIGRlcml2YXRpb24gbWFrZXMgdGhlIFVJIGNvcnJlY3RcbiAgLy8gaW1tZWRpYXRlbHk7IHRoZSB1c2VFZmZlY3QgYmVsb3cgY2xlYXJzIHRoZSByYXcgc3RhdGUgc28gaXQgZG9lc24ndFxuICAvLyByZXN1cnJlY3Qgd2hlbiB0aGUgc2FtZSBwaWxsIHJlYXBwZWFycyAobmV3IHRhc2sgc3RhcnRzIOKGkiBmb2N1cyBzdG9sZW4pLlxuICBjb25zdCByYXdGb290ZXJTZWxlY3Rpb24gPSB1c2VBcHBTdGF0ZShzID0+IHMuZm9vdGVyU2VsZWN0aW9uKVxuICBjb25zdCBmb290ZXJJdGVtU2VsZWN0ZWQgPVxuICAgIHJhd0Zvb3RlclNlbGVjdGlvbiAmJiBmb290ZXJJdGVtcy5pbmNsdWRlcyhyYXdGb290ZXJTZWxlY3Rpb24pXG4gICAgICA/IHJhd0Zvb3RlclNlbGVjdGlvblxuICAgICAgOiBudWxsXG5cbiAgdXNlRWZmZWN0KCgpID0+IHtcbiAgICBpZiAocmF3Rm9vdGVyU2VsZWN0aW9uICYmICFmb290ZXJJdGVtU2VsZWN0ZWQpIHtcbiAgICAgIHNldEFwcFN0YXRlKHByZXYgPT5cbiAgICAgICAgcHJldi5mb290ZXJTZWxlY3Rpb24gPT09IG51bGxcbiAgICAgICAgICA/IHByZXZcbiAgICAgICAgICA6IHsgLi4ucHJldiwgZm9vdGVyU2VsZWN0aW9uOiBudWxsIH0sXG4gICAgICApXG4gICAgfVxuICB9LCBbcmF3Rm9vdGVyU2VsZWN0aW9uLCBmb290ZXJJdGVtU2VsZWN0ZWQsIHNldEFwcFN0YXRlXSlcblxuICBjb25zdCB0YXNrc1NlbGVjdGVkID0gZm9vdGVySXRlbVNlbGVjdGVkID09PSAndGFza3MnXG4gIGNvbnN0IHRtdXhTZWxlY3RlZCA9IGZvb3Rlckl0ZW1TZWxlY3RlZCA9PT0gJ3RtdXgnXG4gIGNvbnN0IGJhZ2VsU2VsZWN0ZWQgPSBmb290ZXJJdGVtU2VsZWN0ZWQgPT09ICdiYWdlbCdcbiAgY29uc3QgdGVhbXNTZWxlY3RlZCA9IGZvb3Rlckl0ZW1TZWxlY3RlZCA9PT0gJ3RlYW1zJ1xuICBjb25zdCBicmlkZ2VTZWxlY3RlZCA9IGZvb3Rlckl0ZW1TZWxlY3RlZCA9PT0gJ2JyaWRnZSdcblxuICBmdW5jdGlvbiBzZWxlY3RGb290ZXJJdGVtKGl0ZW06IEZvb3Rlckl0ZW0gfCBudWxsKTogdm9pZCB7XG4gICAgc2V0QXBwU3RhdGUocHJldiA9PlxuICAgICAgcHJldi5mb290ZXJTZWxlY3Rpb24gPT09IGl0ZW0gPyBwcmV2IDogeyAuLi5wcmV2LCBmb290ZXJTZWxlY3Rpb246IGl0ZW0gfSxcbiAgICApXG4gICAgaWYgKGl0ZW0gPT09ICd0YXNrcycpIHtcbiAgICAgIHNldFRlYW1tYXRlRm9vdGVySW5kZXgoMClcbiAgICAgIHNldENvb3JkaW5hdG9yVGFza0luZGV4KG1pbkNvb3JkaW5hdG9ySW5kZXgpXG4gICAgfVxuICB9XG5cbiAgLy8gZGVsdGE6ICsxID0gZG93bi9yaWdodCwgLTEgPSB1cC9sZWZ0LiBSZXR1cm5zIHRydWUgaWYgbmF2IGhhcHBlbmVkXG4gIC8vIChpbmNsdWRpbmcgZGVzZWxlY3RpbmcgYXQgdGhlIHN0YXJ0KSwgZmFsc2UgaWYgYXQgYSBib3VuZGFyeS5cbiAgZnVuY3Rpb24gbmF2aWdhdGVGb290ZXIoZGVsdGE6IDEgfCAtMSwgZXhpdEF0U3RhcnQgPSBmYWxzZSk6IGJvb2xlYW4ge1xuICAgIGNvbnN0IGlkeCA9IGZvb3Rlckl0ZW1TZWxlY3RlZFxuICAgICAgPyBmb290ZXJJdGVtcy5pbmRleE9mKGZvb3Rlckl0ZW1TZWxlY3RlZClcbiAgICAgIDogLTFcbiAgICBjb25zdCBuZXh0ID0gZm9vdGVySXRlbXNbaWR4ICsgZGVsdGFdXG4gICAgaWYgKG5leHQpIHtcbiAgICAgIHNlbGVjdEZvb3Rlckl0ZW0obmV4dClcbiAgICAgIHJldHVybiB0cnVlXG4gICAgfVxuICAgIGlmIChkZWx0YSA8IDAgJiYgZXhpdEF0U3RhcnQpIHtcbiAgICAgIHNlbGVjdEZvb3Rlckl0ZW0obnVsbClcbiAgICAgIHJldHVybiB0cnVlXG4gICAgfVxuICAgIHJldHVybiBmYWxzZVxuICB9XG5cbiAgLy8gUHJvbXB0IHN1Z2dlc3Rpb24gaG9vayAtIHJlYWRzIHN1Z2dlc3Rpb25zIGdlbmVyYXRlZCBieSBmb3JrZWQgYWdlbnQgaW4gcXVlcnkgbG9vcFxuICBjb25zdCB7XG4gICAgc3VnZ2VzdGlvbjogcHJvbXB0U3VnZ2VzdGlvbixcbiAgICBtYXJrQWNjZXB0ZWQsXG4gICAgbG9nT3V0Y29tZUF0U3VibWlzc2lvbixcbiAgICBtYXJrU2hvd24sXG4gIH0gPSB1c2VQcm9tcHRTdWdnZXN0aW9uKHtcbiAgICBpbnB1dFZhbHVlOiBpbnB1dCxcbiAgICBpc0Fzc2lzdGFudFJlc3BvbmRpbmc6IGlzTG9hZGluZyxcbiAgfSlcblxuICBjb25zdCBkaXNwbGF5ZWRWYWx1ZSA9IHVzZU1lbW8oXG4gICAgKCkgPT5cbiAgICAgIGlzU2VhcmNoaW5nSGlzdG9yeSAmJiBoaXN0b3J5TWF0Y2hcbiAgICAgICAgPyBnZXRWYWx1ZUZyb21JbnB1dChcbiAgICAgICAgICAgIHR5cGVvZiBoaXN0b3J5TWF0Y2ggPT09ICdzdHJpbmcnXG4gICAgICAgICAgICAgID8gaGlzdG9yeU1hdGNoXG4gICAgICAgICAgICAgIDogaGlzdG9yeU1hdGNoLmRpc3BsYXksXG4gICAgICAgICAgKVxuICAgICAgICA6IGlucHV0LFxuICAgIFtpc1NlYXJjaGluZ0hpc3RvcnksIGhpc3RvcnlNYXRjaCwgaW5wdXRdLFxuICApXG5cbiAgY29uc3QgdGhpbmtUcmlnZ2VycyA9IHVzZU1lbW8oXG4gICAgKCkgPT4gZmluZFRoaW5raW5nVHJpZ2dlclBvc2l0aW9ucyhkaXNwbGF5ZWRWYWx1ZSksXG4gICAgW2Rpc3BsYXllZFZhbHVlXSxcbiAgKVxuXG4gIGNvbnN0IHVsdHJhcGxhblNlc3Npb25VcmwgPSB1c2VBcHBTdGF0ZShzID0+IHMudWx0cmFwbGFuU2Vzc2lvblVybClcbiAgY29uc3QgdWx0cmFwbGFuTGF1bmNoaW5nID0gdXNlQXBwU3RhdGUocyA9PiBzLnVsdHJhcGxhbkxhdW5jaGluZylcbiAgY29uc3QgdWx0cmFwbGFuVHJpZ2dlcnMgPSB1c2VNZW1vKFxuICAgICgpID0+XG4gICAgICBmZWF0dXJlKCdVTFRSQVBMQU4nKSAmJiAhdWx0cmFwbGFuU2Vzc2lvblVybCAmJiAhdWx0cmFwbGFuTGF1bmNoaW5nXG4gICAgICAgID8gZmluZFVsdHJhcGxhblRyaWdnZXJQb3NpdGlvbnMoZGlzcGxheWVkVmFsdWUpXG4gICAgICAgIDogW10sXG4gICAgW2Rpc3BsYXllZFZhbHVlLCB1bHRyYXBsYW5TZXNzaW9uVXJsLCB1bHRyYXBsYW5MYXVuY2hpbmddLFxuICApXG5cbiAgY29uc3QgdWx0cmFyZXZpZXdUcmlnZ2VycyA9IHVzZU1lbW8oXG4gICAgKCkgPT5cbiAgICAgIGlzVWx0cmFyZXZpZXdFbmFibGVkKClcbiAgICAgICAgPyBmaW5kVWx0cmFyZXZpZXdUcmlnZ2VyUG9zaXRpb25zKGRpc3BsYXllZFZhbHVlKVxuICAgICAgICA6IFtdLFxuICAgIFtkaXNwbGF5ZWRWYWx1ZV0sXG4gIClcblxuICBjb25zdCBidHdUcmlnZ2VycyA9IHVzZU1lbW8oXG4gICAgKCkgPT4gZmluZEJ0d1RyaWdnZXJQb3NpdGlvbnMoZGlzcGxheWVkVmFsdWUpLFxuICAgIFtkaXNwbGF5ZWRWYWx1ZV0sXG4gIClcblxuICBjb25zdCBidWRkeVRyaWdnZXJzID0gdXNlTWVtbyhcbiAgICAoKSA9PiBmaW5kQnVkZHlUcmlnZ2VyUG9zaXRpb25zKGRpc3BsYXllZFZhbHVlKSxcbiAgICBbZGlzcGxheWVkVmFsdWVdLFxuICApXG5cbiAgY29uc3Qgc2xhc2hDb21tYW5kVHJpZ2dlcnMgPSB1c2VNZW1vKCgpID0+IHtcbiAgICBjb25zdCBwb3NpdGlvbnMgPSBmaW5kU2xhc2hDb21tYW5kUG9zaXRpb25zKGRpc3BsYXllZFZhbHVlKVxuICAgIC8vIE9ubHkgaGlnaGxpZ2h0IHZhbGlkIGNvbW1hbmRzXG4gICAgcmV0dXJuIHBvc2l0aW9ucy5maWx0ZXIocG9zID0+IHtcbiAgICAgIGNvbnN0IGNvbW1hbmROYW1lID0gZGlzcGxheWVkVmFsdWUuc2xpY2UocG9zLnN0YXJ0ICsgMSwgcG9zLmVuZCkgLy8gKzEgdG8gc2tpcCBcIi9cIlxuICAgICAgcmV0dXJuIGhhc0NvbW1hbmQoY29tbWFuZE5hbWUsIGNvbW1hbmRzKVxuICAgIH0pXG4gIH0sIFtkaXNwbGF5ZWRWYWx1ZSwgY29tbWFuZHNdKVxuXG4gIGNvbnN0IHRva2VuQnVkZ2V0VHJpZ2dlcnMgPSB1c2VNZW1vKFxuICAgICgpID0+XG4gICAgICBmZWF0dXJlKCdUT0tFTl9CVURHRVQnKSA/IGZpbmRUb2tlbkJ1ZGdldFBvc2l0aW9ucyhkaXNwbGF5ZWRWYWx1ZSkgOiBbXSxcbiAgICBbZGlzcGxheWVkVmFsdWVdLFxuICApXG5cbiAgY29uc3Qga25vd25DaGFubmVsc1ZlcnNpb24gPSB1c2VTeW5jRXh0ZXJuYWxTdG9yZShcbiAgICBzdWJzY3JpYmVLbm93bkNoYW5uZWxzLFxuICAgIGdldEtub3duQ2hhbm5lbHNWZXJzaW9uLFxuICApXG4gIGNvbnN0IHNsYWNrQ2hhbm5lbFRyaWdnZXJzID0gdXNlTWVtbyhcbiAgICAoKSA9PlxuICAgICAgaGFzU2xhY2tNY3BTZXJ2ZXIoc3RvcmUuZ2V0U3RhdGUoKS5tY3AuY2xpZW50cylcbiAgICAgICAgPyBmaW5kU2xhY2tDaGFubmVsUG9zaXRpb25zKGRpc3BsYXllZFZhbHVlKVxuICAgICAgICA6IFtdLFxuICAgIC8vIGVzbGludC1kaXNhYmxlLW5leHQtbGluZSByZWFjdC1ob29rcy9leGhhdXN0aXZlLWRlcHMgLS0gc3RvcmUgaXMgYSBzdGFibGUgcmVmXG4gICAgW2Rpc3BsYXllZFZhbHVlLCBrbm93bkNoYW5uZWxzVmVyc2lvbl0sXG4gIClcblxuICAvLyBGaW5kIEBuYW1lIG1lbnRpb25zIGFuZCBoaWdobGlnaHQgd2l0aCB0ZWFtIG1lbWJlcidzIGNvbG9yXG4gIGNvbnN0IG1lbWJlck1lbnRpb25IaWdobGlnaHRzID0gdXNlTWVtbygoKTogQXJyYXk8e1xuICAgIHN0YXJ0OiBudW1iZXJcbiAgICBlbmQ6IG51bWJlclxuICAgIHRoZW1lQ29sb3I6IGtleW9mIFRoZW1lXG4gIH0+ID0+IHtcbiAgICBpZiAoIWlzQWdlbnRTd2FybXNFbmFibGVkKCkpIHJldHVybiBbXVxuICAgIGlmICghdGVhbUNvbnRleHQ/LnRlYW1tYXRlcykgcmV0dXJuIFtdXG5cbiAgICBjb25zdCBoaWdobGlnaHRzOiBBcnJheTx7XG4gICAgICBzdGFydDogbnVtYmVyXG4gICAgICBlbmQ6IG51bWJlclxuICAgICAgdGhlbWVDb2xvcjoga2V5b2YgVGhlbWVcbiAgICB9PiA9IFtdXG4gICAgY29uc3QgbWVtYmVycyA9IHRlYW1Db250ZXh0LnRlYW1tYXRlc1xuICAgIGlmICghbWVtYmVycykgcmV0dXJuIGhpZ2hsaWdodHNcblxuICAgIC8vIEZpbmQgYWxsIEBuYW1lIHBhdHRlcm5zIGluIHRoZSBpbnB1dFxuICAgIGNvbnN0IHJlZ2V4ID0gLyhefFxccylAKFtcXHctXSspL2dcbiAgICBjb25zdCBtZW1iZXJWYWx1ZXMgPSBPYmplY3QudmFsdWVzKG1lbWJlcnMpXG4gICAgbGV0IG1hdGNoXG4gICAgd2hpbGUgKChtYXRjaCA9IHJlZ2V4LmV4ZWMoZGlzcGxheWVkVmFsdWUpKSAhPT0gbnVsbCkge1xuICAgICAgY29uc3QgbGVhZGluZ1NwYWNlID0gbWF0Y2hbMV0gPz8gJydcbiAgICAgIGNvbnN0IG5hbWVTdGFydCA9IG1hdGNoLmluZGV4ICsgbGVhZGluZ1NwYWNlLmxlbmd0aFxuICAgICAgY29uc3QgZnVsbE1hdGNoID0gbWF0Y2hbMF0udHJpbVN0YXJ0KClcbiAgICAgIGNvbnN0IG5hbWUgPSBtYXRjaFsyXVxuXG4gICAgICAvLyBDaGVjayBpZiB0aGlzIG5hbWUgbWF0Y2hlcyBhIHRlYW0gbWVtYmVyXG4gICAgICBjb25zdCBtZW1iZXIgPSBtZW1iZXJWYWx1ZXMuZmluZCh0ID0+IHQubmFtZSA9PT0gbmFtZSlcbiAgICAgIGlmIChtZW1iZXI/LmNvbG9yKSB7XG4gICAgICAgIGNvbnN0IHRoZW1lQ29sb3IgPVxuICAgICAgICAgIEFHRU5UX0NPTE9SX1RPX1RIRU1FX0NPTE9SW21lbWJlci5jb2xvciBhcyBBZ2VudENvbG9yTmFtZV1cbiAgICAgICAgaWYgKHRoZW1lQ29sb3IpIHtcbiAgICAgICAgICBoaWdobGlnaHRzLnB1c2goe1xuICAgICAgICAgICAgc3RhcnQ6IG5hbWVTdGFydCxcbiAgICAgICAgICAgIGVuZDogbmFtZVN0YXJ0ICsgZnVsbE1hdGNoLmxlbmd0aCxcbiAgICAgICAgICAgIHRoZW1lQ29sb3IsXG4gICAgICAgICAgfSlcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cbiAgICByZXR1cm4gaGlnaGxpZ2h0c1xuICB9LCBbZGlzcGxheWVkVmFsdWUsIHRlYW1Db250ZXh0XSlcblxuICBjb25zdCBpbWFnZVJlZlBvc2l0aW9ucyA9IHVzZU1lbW8oXG4gICAgKCkgPT5cbiAgICAgIHBhcnNlUmVmZXJlbmNlcyhkaXNwbGF5ZWRWYWx1ZSlcbiAgICAgICAgLmZpbHRlcihyID0+IHIubWF0Y2guc3RhcnRzV2l0aCgnW0ltYWdlJykpXG4gICAgICAgIC5tYXAociA9PiAoeyBzdGFydDogci5pbmRleCwgZW5kOiByLmluZGV4ICsgci5tYXRjaC5sZW5ndGggfSkpLFxuICAgIFtkaXNwbGF5ZWRWYWx1ZV0sXG4gIClcblxuICAvLyBjaGlwLnN0YXJ0IGlzIHRoZSBcInNlbGVjdGVkXCIgc3RhdGU6IHRoZSBpbnZlcnRlZCBjaGlwIElTIHRoZSBjdXJzb3IuXG4gIC8vIGNoaXAuZW5kIHN0YXlzIGEgbm9ybWFsIHBvc2l0aW9uIHNvIHlvdSBjYW4gcGFyayB0aGUgY3Vyc29yIHJpZ2h0IGFmdGVyXG4gIC8vIGBdYCBsaWtlIGFueSBvdGhlciBjaGFyYWN0ZXIuXG4gIGNvbnN0IGN1cnNvckF0SW1hZ2VDaGlwID0gaW1hZ2VSZWZQb3NpdGlvbnMuc29tZShcbiAgICByID0+IHIuc3RhcnQgPT09IGN1cnNvck9mZnNldCxcbiAgKVxuXG4gIC8vIHVwL2Rvd24gbW92ZW1lbnQgb3IgYSBmdWxsc2NyZWVuIGNsaWNrIGNhbiBsYW5kIHRoZSBjdXJzb3Igc3RyaWN0bHlcbiAgLy8gaW5zaWRlIGEgY2hpcDsgc25hcCB0byB0aGUgbmVhcmVyIGJvdW5kYXJ5IHNvIGl0J3MgbmV2ZXIgZWRpdGFibGVcbiAgLy8gY2hhci1ieS1jaGFyLlxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGNvbnN0IGluc2lkZSA9IGltYWdlUmVmUG9zaXRpb25zLmZpbmQoXG4gICAgICByID0+IGN1cnNvck9mZnNldCA+IHIuc3RhcnQgJiYgY3Vyc29yT2Zmc2V0IDwgci5lbmQsXG4gICAgKVxuICAgIGlmIChpbnNpZGUpIHtcbiAgICAgIGNvbnN0IG1pZCA9IChpbnNpZGUuc3RhcnQgKyBpbnNpZGUuZW5kKSAvIDJcbiAgICAgIHNldEN1cnNvck9mZnNldChjdXJzb3JPZmZzZXQgPCBtaWQgPyBpbnNpZGUuc3RhcnQgOiBpbnNpZGUuZW5kKVxuICAgIH1cbiAgfSwgW2N1cnNvck9mZnNldCwgaW1hZ2VSZWZQb3NpdGlvbnMsIHNldEN1cnNvck9mZnNldF0pXG5cbiAgY29uc3QgY29tYmluZWRIaWdobGlnaHRzID0gdXNlTWVtbygoKTogVGV4dEhpZ2hsaWdodFtdID0+IHtcbiAgICBjb25zdCBoaWdobGlnaHRzOiBUZXh0SGlnaGxpZ2h0W10gPSBbXVxuXG4gICAgLy8gSW52ZXJ0IHRoZSBbSW1hZ2UgI05dIGNoaXAgd2hlbiB0aGUgY3Vyc29yIGlzIGF0IGNoaXAuc3RhcnQgKHRoZVxuICAgIC8vIFwic2VsZWN0ZWRcIiBzdGF0ZSkgc28gYmFja3NwYWNlLXRvLWRlbGV0ZSBpcyB2aXN1YWxseSBvYnZpb3VzLlxuICAgIGZvciAoY29uc3QgcmVmIG9mIGltYWdlUmVmUG9zaXRpb25zKSB7XG4gICAgICBpZiAoY3Vyc29yT2Zmc2V0ID09PSByZWYuc3RhcnQpIHtcbiAgICAgICAgaGlnaGxpZ2h0cy5wdXNoKHtcbiAgICAgICAgICBzdGFydDogcmVmLnN0YXJ0LFxuICAgICAgICAgIGVuZDogcmVmLmVuZCxcbiAgICAgICAgICBjb2xvcjogdW5kZWZpbmVkLFxuICAgICAgICAgIGludmVyc2U6IHRydWUsXG4gICAgICAgICAgcHJpb3JpdHk6IDgsXG4gICAgICAgIH0pXG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKGlzU2VhcmNoaW5nSGlzdG9yeSAmJiBoaXN0b3J5TWF0Y2ggJiYgIWhpc3RvcnlGYWlsZWRNYXRjaCkge1xuICAgICAgaGlnaGxpZ2h0cy5wdXNoKHtcbiAgICAgICAgc3RhcnQ6IGN1cnNvck9mZnNldCxcbiAgICAgICAgZW5kOiBjdXJzb3JPZmZzZXQgKyBoaXN0b3J5UXVlcnkubGVuZ3RoLFxuICAgICAgICBjb2xvcjogJ3dhcm5pbmcnLFxuICAgICAgICBwcmlvcml0eTogMjAsXG4gICAgICB9KVxuICAgIH1cblxuICAgIC8vIEFkZCBcImJ0d1wiIGhpZ2hsaWdodGluZyAoc29saWQgeWVsbG93KVxuICAgIGZvciAoY29uc3QgdHJpZ2dlciBvZiBidHdUcmlnZ2Vycykge1xuICAgICAgaGlnaGxpZ2h0cy5wdXNoKHtcbiAgICAgICAgc3RhcnQ6IHRyaWdnZXIuc3RhcnQsXG4gICAgICAgIGVuZDogdHJpZ2dlci5lbmQsXG4gICAgICAgIGNvbG9yOiAnd2FybmluZycsXG4gICAgICAgIHByaW9yaXR5OiAxNSxcbiAgICAgIH0pXG4gICAgfVxuXG4gICAgLy8gQWRkIC9jb21tYW5kIGhpZ2hsaWdodGluZyAoYmx1ZSlcbiAgICBmb3IgKGNvbnN0IHRyaWdnZXIgb2Ygc2xhc2hDb21tYW5kVHJpZ2dlcnMpIHtcbiAgICAgIGhpZ2hsaWdodHMucHVzaCh7XG4gICAgICAgIHN0YXJ0OiB0cmlnZ2VyLnN0YXJ0LFxuICAgICAgICBlbmQ6IHRyaWdnZXIuZW5kLFxuICAgICAgICBjb2xvcjogJ3N1Z2dlc3Rpb24nLFxuICAgICAgICBwcmlvcml0eTogNSxcbiAgICAgIH0pXG4gICAgfVxuXG4gICAgLy8gQWRkIHRva2VuIGJ1ZGdldCBoaWdobGlnaHRpbmcgKGJsdWUpXG4gICAgZm9yIChjb25zdCB0cmlnZ2VyIG9mIHRva2VuQnVkZ2V0VHJpZ2dlcnMpIHtcbiAgICAgIGhpZ2hsaWdodHMucHVzaCh7XG4gICAgICAgIHN0YXJ0OiB0cmlnZ2VyLnN0YXJ0LFxuICAgICAgICBlbmQ6IHRyaWdnZXIuZW5kLFxuICAgICAgICBjb2xvcjogJ3N1Z2dlc3Rpb24nLFxuICAgICAgICBwcmlvcml0eTogNSxcbiAgICAgIH0pXG4gICAgfVxuXG4gICAgZm9yIChjb25zdCB0cmlnZ2VyIG9mIHNsYWNrQ2hhbm5lbFRyaWdnZXJzKSB7XG4gICAgICBoaWdobGlnaHRzLnB1c2goe1xuICAgICAgICBzdGFydDogdHJpZ2dlci5zdGFydCxcbiAgICAgICAgZW5kOiB0cmlnZ2VyLmVuZCxcbiAgICAgICAgY29sb3I6ICdzdWdnZXN0aW9uJyxcbiAgICAgICAgcHJpb3JpdHk6IDUsXG4gICAgICB9KVxuICAgIH1cblxuICAgIC8vIEFkZCBAbmFtZSBoaWdobGlnaHRpbmcgd2l0aCB0ZWFtIG1lbWJlcidzIGNvbG9yXG4gICAgZm9yIChjb25zdCBtZW50aW9uIG9mIG1lbWJlck1lbnRpb25IaWdobGlnaHRzKSB7XG4gICAgICBoaWdobGlnaHRzLnB1c2goe1xuICAgICAgICBzdGFydDogbWVudGlvbi5zdGFydCxcbiAgICAgICAgZW5kOiBtZW50aW9uLmVuZCxcbiAgICAgICAgY29sb3I6IG1lbnRpb24udGhlbWVDb2xvcixcbiAgICAgICAgcHJpb3JpdHk6IDUsXG4gICAgICB9KVxuICAgIH1cblxuICAgIC8vIERpbSBpbnRlcmltIHZvaWNlIGRpY3RhdGlvbiB0ZXh0XG4gICAgaWYgKHZvaWNlSW50ZXJpbVJhbmdlKSB7XG4gICAgICBoaWdobGlnaHRzLnB1c2goe1xuICAgICAgICBzdGFydDogdm9pY2VJbnRlcmltUmFuZ2Uuc3RhcnQsXG4gICAgICAgIGVuZDogdm9pY2VJbnRlcmltUmFuZ2UuZW5kLFxuICAgICAgICBjb2xvcjogdW5kZWZpbmVkLFxuICAgICAgICBkaW1Db2xvcjogdHJ1ZSxcbiAgICAgICAgcHJpb3JpdHk6IDEsXG4gICAgICB9KVxuICAgIH1cblxuICAgIC8vIFJhaW5ib3cgaGlnaGxpZ2h0aW5nIGZvciB1bHRyYXRoaW5rIGtleXdvcmQgKHBlci1jaGFyYWN0ZXIgY3ljbGluZyBjb2xvcnMpXG4gICAgaWYgKGlzVWx0cmF0aGlua0VuYWJsZWQoKSkge1xuICAgICAgZm9yIChjb25zdCB0cmlnZ2VyIG9mIHRoaW5rVHJpZ2dlcnMpIHtcbiAgICAgICAgZm9yIChsZXQgaSA9IHRyaWdnZXIuc3RhcnQ7IGkgPCB0cmlnZ2VyLmVuZDsgaSsrKSB7XG4gICAgICAgICAgaGlnaGxpZ2h0cy5wdXNoKHtcbiAgICAgICAgICAgIHN0YXJ0OiBpLFxuICAgICAgICAgICAgZW5kOiBpICsgMSxcbiAgICAgICAgICAgIGNvbG9yOiBnZXRSYWluYm93Q29sb3IoaSAtIHRyaWdnZXIuc3RhcnQpLFxuICAgICAgICAgICAgc2hpbW1lckNvbG9yOiBnZXRSYWluYm93Q29sb3IoaSAtIHRyaWdnZXIuc3RhcnQsIHRydWUpLFxuICAgICAgICAgICAgcHJpb3JpdHk6IDEwLFxuICAgICAgICAgIH0pXG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBTYW1lIHJhaW5ib3cgdHJlYXRtZW50IGZvciB0aGUgdWx0cmFwbGFuIGtleXdvcmRcbiAgICBpZiAoZmVhdHVyZSgnVUxUUkFQTEFOJykpIHtcbiAgICAgIGZvciAoY29uc3QgdHJpZ2dlciBvZiB1bHRyYXBsYW5UcmlnZ2Vycykge1xuICAgICAgICBmb3IgKGxldCBpID0gdHJpZ2dlci5zdGFydDsgaSA8IHRyaWdnZXIuZW5kOyBpKyspIHtcbiAgICAgICAgICBoaWdobGlnaHRzLnB1c2goe1xuICAgICAgICAgICAgc3RhcnQ6IGksXG4gICAgICAgICAgICBlbmQ6IGkgKyAxLFxuICAgICAgICAgICAgY29sb3I6IGdldFJhaW5ib3dDb2xvcihpIC0gdHJpZ2dlci5zdGFydCksXG4gICAgICAgICAgICBzaGltbWVyQ29sb3I6IGdldFJhaW5ib3dDb2xvcihpIC0gdHJpZ2dlci5zdGFydCwgdHJ1ZSksXG4gICAgICAgICAgICBwcmlvcml0eTogMTAsXG4gICAgICAgICAgfSlcbiAgICAgICAgfVxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIFNhbWUgcmFpbmJvdyB0cmVhdG1lbnQgZm9yIHRoZSB1bHRyYXJldmlldyBrZXl3b3JkXG4gICAgZm9yIChjb25zdCB0cmlnZ2VyIG9mIHVsdHJhcmV2aWV3VHJpZ2dlcnMpIHtcbiAgICAgIGZvciAobGV0IGkgPSB0cmlnZ2VyLnN0YXJ0OyBpIDwgdHJpZ2dlci5lbmQ7IGkrKykge1xuICAgICAgICBoaWdobGlnaHRzLnB1c2goe1xuICAgICAgICAgIHN0YXJ0OiBpLFxuICAgICAgICAgIGVuZDogaSArIDEsXG4gICAgICAgICAgY29sb3I6IGdldFJhaW5ib3dDb2xvcihpIC0gdHJpZ2dlci5zdGFydCksXG4gICAgICAgICAgc2hpbW1lckNvbG9yOiBnZXRSYWluYm93Q29sb3IoaSAtIHRyaWdnZXIuc3RhcnQsIHRydWUpLFxuICAgICAgICAgIHByaW9yaXR5OiAxMCxcbiAgICAgICAgfSlcbiAgICAgIH1cbiAgICB9XG5cbiAgICAvLyBSYWluYm93IGZvciAvYnVkZHlcbiAgICBmb3IgKGNvbnN0IHRyaWdnZXIgb2YgYnVkZHlUcmlnZ2Vycykge1xuICAgICAgZm9yIChsZXQgaSA9IHRyaWdnZXIuc3RhcnQ7IGkgPCB0cmlnZ2VyLmVuZDsgaSsrKSB7XG4gICAgICAgIGhpZ2hsaWdodHMucHVzaCh7XG4gICAgICAgICAgc3RhcnQ6IGksXG4gICAgICAgICAgZW5kOiBpICsgMSxcbiAgICAgICAgICBjb2xvcjogZ2V0UmFpbmJvd0NvbG9yKGkgLSB0cmlnZ2VyLnN0YXJ0KSxcbiAgICAgICAgICBzaGltbWVyQ29sb3I6IGdldFJhaW5ib3dDb2xvcihpIC0gdHJpZ2dlci5zdGFydCwgdHJ1ZSksXG4gICAgICAgICAgcHJpb3JpdHk6IDEwLFxuICAgICAgICB9KVxuICAgICAgfVxuICAgIH1cblxuICAgIHJldHVybiBoaWdobGlnaHRzXG4gIH0sIFtcbiAgICBpc1NlYXJjaGluZ0hpc3RvcnksXG4gICAgaGlzdG9yeVF1ZXJ5LFxuICAgIGhpc3RvcnlNYXRjaCxcbiAgICBoaXN0b3J5RmFpbGVkTWF0Y2gsXG4gICAgY3Vyc29yT2Zmc2V0LFxuICAgIGJ0d1RyaWdnZXJzLFxuICAgIGltYWdlUmVmUG9zaXRpb25zLFxuICAgIG1lbWJlck1lbnRpb25IaWdobGlnaHRzLFxuICAgIHNsYXNoQ29tbWFuZFRyaWdnZXJzLFxuICAgIHRva2VuQnVkZ2V0VHJpZ2dlcnMsXG4gICAgc2xhY2tDaGFubmVsVHJpZ2dlcnMsXG4gICAgZGlzcGxheWVkVmFsdWUsXG4gICAgdm9pY2VJbnRlcmltUmFuZ2UsXG4gICAgdGhpbmtUcmlnZ2VycyxcbiAgICB1bHRyYXBsYW5UcmlnZ2VycyxcbiAgICB1bHRyYXJldmlld1RyaWdnZXJzLFxuICAgIGJ1ZGR5VHJpZ2dlcnMsXG4gIF0pXG5cbiAgY29uc3QgeyBhZGROb3RpZmljYXRpb24sIHJlbW92ZU5vdGlmaWNhdGlvbiB9ID0gdXNlTm90aWZpY2F0aW9ucygpXG5cbiAgLy8gU2hvdyB1bHRyYXRoaW5rIG5vdGlmaWNhdGlvblxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGlmICh0aGlua1RyaWdnZXJzLmxlbmd0aCAmJiBpc1VsdHJhdGhpbmtFbmFibGVkKCkpIHtcbiAgICAgIGFkZE5vdGlmaWNhdGlvbih7XG4gICAgICAgIGtleTogJ3VsdHJhdGhpbmstYWN0aXZlJyxcbiAgICAgICAgdGV4dDogJ0VmZm9ydCBzZXQgdG8gaGlnaCBmb3IgdGhpcyB0dXJuJyxcbiAgICAgICAgcHJpb3JpdHk6ICdpbW1lZGlhdGUnLFxuICAgICAgICB0aW1lb3V0TXM6IDUwMDAsXG4gICAgICB9KVxuICAgIH0gZWxzZSB7XG4gICAgICByZW1vdmVOb3RpZmljYXRpb24oJ3VsdHJhdGhpbmstYWN0aXZlJylcbiAgICB9XG4gIH0sIFthZGROb3RpZmljYXRpb24sIHJlbW92ZU5vdGlmaWNhdGlvbiwgdGhpbmtUcmlnZ2Vycy5sZW5ndGhdKVxuXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKGZlYXR1cmUoJ1VMVFJBUExBTicpICYmIHVsdHJhcGxhblRyaWdnZXJzLmxlbmd0aCkge1xuICAgICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgICAga2V5OiAndWx0cmFwbGFuLWFjdGl2ZScsXG4gICAgICAgIHRleHQ6ICdUaGlzIHByb21wdCB3aWxsIGxhdW5jaCBhbiB1bHRyYXBsYW4gc2Vzc2lvbiBpbiBDbGF1ZGUgQ29kZSBvbiB0aGUgd2ViJyxcbiAgICAgICAgcHJpb3JpdHk6ICdpbW1lZGlhdGUnLFxuICAgICAgICB0aW1lb3V0TXM6IDUwMDAsXG4gICAgICB9KVxuICAgIH0gZWxzZSB7XG4gICAgICByZW1vdmVOb3RpZmljYXRpb24oJ3VsdHJhcGxhbi1hY3RpdmUnKVxuICAgIH1cbiAgfSwgW2FkZE5vdGlmaWNhdGlvbiwgcmVtb3ZlTm90aWZpY2F0aW9uLCB1bHRyYXBsYW5UcmlnZ2Vycy5sZW5ndGhdKVxuXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKGlzVWx0cmFyZXZpZXdFbmFibGVkKCkgJiYgdWx0cmFyZXZpZXdUcmlnZ2Vycy5sZW5ndGgpIHtcbiAgICAgIGFkZE5vdGlmaWNhdGlvbih7XG4gICAgICAgIGtleTogJ3VsdHJhcmV2aWV3LWFjdGl2ZScsXG4gICAgICAgIHRleHQ6ICdSdW4gL3VsdHJhcmV2aWV3IGFmdGVyIENsYXVkZSBmaW5pc2hlcyB0byByZXZpZXcgdGhlc2UgY2hhbmdlcyBpbiB0aGUgY2xvdWQnLFxuICAgICAgICBwcmlvcml0eTogJ2ltbWVkaWF0ZScsXG4gICAgICAgIHRpbWVvdXRNczogNTAwMCxcbiAgICAgIH0pXG4gICAgfVxuICB9LCBbYWRkTm90aWZpY2F0aW9uLCB1bHRyYXJldmlld1RyaWdnZXJzLmxlbmd0aF0pXG5cbiAgLy8gVHJhY2sgaW5wdXQgbGVuZ3RoIGZvciBzdGFzaCBoaW50XG4gIGNvbnN0IHByZXZJbnB1dExlbmd0aFJlZiA9IHVzZVJlZihpbnB1dC5sZW5ndGgpXG4gIGNvbnN0IHBlYWtJbnB1dExlbmd0aFJlZiA9IHVzZVJlZihpbnB1dC5sZW5ndGgpXG5cbiAgLy8gRGlzbWlzcyBzdGFzaCBoaW50IHdoZW4gdXNlciBtYWtlcyBhbnkgaW5wdXQgY2hhbmdlXG4gIGNvbnN0IGRpc21pc3NTdGFzaEhpbnQgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgcmVtb3ZlTm90aWZpY2F0aW9uKCdzdGFzaC1oaW50JylcbiAgfSwgW3JlbW92ZU5vdGlmaWNhdGlvbl0pXG5cbiAgLy8gU2hvdyBzdGFzaCBoaW50IHdoZW4gdXNlciBncmFkdWFsbHkgY2xlYXJzIHN1YnN0YW50aWFsIGlucHV0XG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgY29uc3QgcHJldkxlbmd0aCA9IHByZXZJbnB1dExlbmd0aFJlZi5jdXJyZW50XG4gICAgY29uc3QgcGVha0xlbmd0aCA9IHBlYWtJbnB1dExlbmd0aFJlZi5jdXJyZW50XG4gICAgY29uc3QgY3VycmVudExlbmd0aCA9IGlucHV0Lmxlbmd0aFxuICAgIHByZXZJbnB1dExlbmd0aFJlZi5jdXJyZW50ID0gY3VycmVudExlbmd0aFxuXG4gICAgLy8gVXBkYXRlIHBlYWsgd2hlbiBpbnB1dCBncm93c1xuICAgIGlmIChjdXJyZW50TGVuZ3RoID4gcGVha0xlbmd0aCkge1xuICAgICAgcGVha0lucHV0TGVuZ3RoUmVmLmN1cnJlbnQgPSBjdXJyZW50TGVuZ3RoXG4gICAgICByZXR1cm5cbiAgICB9XG5cbiAgICAvLyBSZXNldCBzdGF0ZSB3aGVuIGlucHV0IGlzIGVtcHR5XG4gICAgaWYgKGN1cnJlbnRMZW5ndGggPT09IDApIHtcbiAgICAgIHBlYWtJbnB1dExlbmd0aFJlZi5jdXJyZW50ID0gMFxuICAgICAgcmV0dXJuXG4gICAgfVxuXG4gICAgLy8gRGV0ZWN0IGdyYWR1YWwgY2xlYXI6IHBlYWsgd2FzIGhpZ2gsIGN1cnJlbnQgaXMgbG93LCBidXQgdGhpcyB3YXNuJ3QgYSBzaW5nbGUgYmlnIGp1bXBcbiAgICAvLyAocmFwaWQgY2xlYXJzIGxpa2UgZXNjLWVzYyBnbyBmcm9tIDIwKyB0byAwIGluIG9uZSBzdGVwKVxuICAgIGNvbnN0IGNsZWFyZWRTdWJzdGFudGlhbElucHV0ID0gcGVha0xlbmd0aCA+PSAyMCAmJiBjdXJyZW50TGVuZ3RoIDw9IDVcbiAgICBjb25zdCB3YXNSYXBpZENsZWFyID0gcHJldkxlbmd0aCA+PSAyMCAmJiBjdXJyZW50TGVuZ3RoIDw9IDVcblxuICAgIGlmIChjbGVhcmVkU3Vic3RhbnRpYWxJbnB1dCAmJiAhd2FzUmFwaWRDbGVhcikge1xuICAgICAgY29uc3QgY29uZmlnID0gZ2V0R2xvYmFsQ29uZmlnKClcbiAgICAgIGlmICghY29uZmlnLmhhc1VzZWRTdGFzaCkge1xuICAgICAgICBhZGROb3RpZmljYXRpb24oe1xuICAgICAgICAgIGtleTogJ3N0YXNoLWhpbnQnLFxuICAgICAgICAgIGpzeDogKFxuICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+XG4gICAgICAgICAgICAgIFRpcDp7JyAnfVxuICAgICAgICAgICAgICA8Q29uZmlndXJhYmxlU2hvcnRjdXRIaW50XG4gICAgICAgICAgICAgICAgYWN0aW9uPVwiY2hhdDpzdGFzaFwiXG4gICAgICAgICAgICAgICAgY29udGV4dD1cIkNoYXRcIlxuICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiY3RybCtzXCJcbiAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbj1cInN0YXNoXCJcbiAgICAgICAgICAgICAgLz5cbiAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICApLFxuICAgICAgICAgIHByaW9yaXR5OiAnaW1tZWRpYXRlJyxcbiAgICAgICAgICB0aW1lb3V0TXM6IEZPT1RFUl9URU1QT1JBUllfU1RBVFVTX1RJTUVPVVQsXG4gICAgICAgIH0pXG4gICAgICB9XG4gICAgICBwZWFrSW5wdXRMZW5ndGhSZWYuY3VycmVudCA9IGN1cnJlbnRMZW5ndGhcbiAgICB9XG4gIH0sIFtpbnB1dC5sZW5ndGgsIGFkZE5vdGlmaWNhdGlvbl0pXG5cbiAgLy8gSW5pdGlhbGl6ZSBpbnB1dCBidWZmZXIgZm9yIHVuZG8gZnVuY3Rpb25hbGl0eVxuICBjb25zdCB7IHB1c2hUb0J1ZmZlciwgdW5kbywgY2FuVW5kbywgY2xlYXJCdWZmZXIgfSA9IHVzZUlucHV0QnVmZmVyKHtcbiAgICBtYXhCdWZmZXJTaXplOiA1MCxcbiAgICBkZWJvdW5jZU1zOiAxMDAwLFxuICB9KVxuXG4gIHVzZU1heWJlVHJ1bmNhdGVJbnB1dCh7XG4gICAgaW5wdXQsXG4gICAgcGFzdGVkQ29udGVudHMsXG4gICAgb25JbnB1dENoYW5nZTogdHJhY2tBbmRTZXRJbnB1dCxcbiAgICBzZXRDdXJzb3JPZmZzZXQsXG4gICAgc2V0UGFzdGVkQ29udGVudHMsXG4gIH0pXG5cbiAgY29uc3QgZGVmYXVsdFBsYWNlaG9sZGVyID0gdXNlUHJvbXB0SW5wdXRQbGFjZWhvbGRlcih7XG4gICAgaW5wdXQsXG4gICAgc3VibWl0Q291bnQsXG4gICAgdmlld2luZ0FnZW50TmFtZSxcbiAgfSlcblxuICBjb25zdCBvbkNoYW5nZSA9IHVzZUNhbGxiYWNrKFxuICAgICh2YWx1ZTogc3RyaW5nKSA9PiB7XG4gICAgICBpZiAodmFsdWUgPT09ICc/Jykge1xuICAgICAgICBsb2dFdmVudCgndGVuZ3VfaGVscF90b2dnbGVkJywge30pXG4gICAgICAgIHNldEhlbHBPcGVuKHYgPT4gIXYpXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuICAgICAgc2V0SGVscE9wZW4oZmFsc2UpXG5cbiAgICAgIC8vIERpc21pc3Mgc3Rhc2ggaGludCB3aGVuIHVzZXIgbWFrZXMgYW55IGlucHV0IGNoYW5nZVxuICAgICAgZGlzbWlzc1N0YXNoSGludCgpXG5cbiAgICAgIC8vIENhbmNlbCBhbnkgcGVuZGluZyBwcm9tcHQgc3VnZ2VzdGlvbiBhbmQgc3BlY3VsYXRpb24gd2hlbiB1c2VyIHR5cGVzXG4gICAgICBhYm9ydFByb21wdFN1Z2dlc3Rpb24oKVxuICAgICAgYWJvcnRTcGVjdWxhdGlvbihzZXRBcHBTdGF0ZSlcblxuICAgICAgLy8gQ2hlY2sgaWYgdGhpcyBpcyBhIHNpbmdsZSBjaGFyYWN0ZXIgaW5zZXJ0aW9uIGF0IHRoZSBzdGFydFxuICAgICAgY29uc3QgaXNTaW5nbGVDaGFySW5zZXJ0aW9uID0gdmFsdWUubGVuZ3RoID09PSBpbnB1dC5sZW5ndGggKyAxXG4gICAgICBjb25zdCBpbnNlcnRlZEF0U3RhcnQgPSBjdXJzb3JPZmZzZXQgPT09IDBcbiAgICAgIGNvbnN0IG1vZGUgPSBnZXRNb2RlRnJvbUlucHV0KHZhbHVlKVxuXG4gICAgICBpZiAoaW5zZXJ0ZWRBdFN0YXJ0ICYmIG1vZGUgIT09ICdwcm9tcHQnKSB7XG4gICAgICAgIGlmIChpc1NpbmdsZUNoYXJJbnNlcnRpb24pIHtcbiAgICAgICAgICBvbk1vZGVDaGFuZ2UobW9kZSlcbiAgICAgICAgICByZXR1cm5cbiAgICAgICAgfVxuICAgICAgICAvLyBNdWx0aS1jaGFyIGluc2VydGlvbiBpbnRvIGVtcHR5IGlucHV0IChlLmcuIHRhYi1hY2NlcHRpbmcgXCIhIGdjbG91ZCBhdXRoIGxvZ2luXCIpXG4gICAgICAgIGlmIChpbnB1dC5sZW5ndGggPT09IDApIHtcbiAgICAgICAgICBvbk1vZGVDaGFuZ2UobW9kZSlcbiAgICAgICAgICBjb25zdCB2YWx1ZVdpdGhvdXRNb2RlID0gZ2V0VmFsdWVGcm9tSW5wdXQodmFsdWUpLnJlcGxhY2VBbGwoXG4gICAgICAgICAgICAnXFx0JyxcbiAgICAgICAgICAgICcgICAgJyxcbiAgICAgICAgICApXG4gICAgICAgICAgcHVzaFRvQnVmZmVyKGlucHV0LCBjdXJzb3JPZmZzZXQsIHBhc3RlZENvbnRlbnRzKVxuICAgICAgICAgIHRyYWNrQW5kU2V0SW5wdXQodmFsdWVXaXRob3V0TW9kZSlcbiAgICAgICAgICBzZXRDdXJzb3JPZmZzZXQodmFsdWVXaXRob3V0TW9kZS5sZW5ndGgpXG4gICAgICAgICAgcmV0dXJuXG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgY29uc3QgcHJvY2Vzc2VkVmFsdWUgPSB2YWx1ZS5yZXBsYWNlQWxsKCdcXHQnLCAnICAgICcpXG5cbiAgICAgIC8vIFB1c2ggY3VycmVudCBzdGF0ZSB0byBidWZmZXIgYmVmb3JlIG1ha2luZyBjaGFuZ2VzXG4gICAgICBpZiAoaW5wdXQgIT09IHByb2Nlc3NlZFZhbHVlKSB7XG4gICAgICAgIHB1c2hUb0J1ZmZlcihpbnB1dCwgY3Vyc29yT2Zmc2V0LCBwYXN0ZWRDb250ZW50cylcbiAgICAgIH1cblxuICAgICAgLy8gRGVzZWxlY3QgZm9vdGVyIGl0ZW1zIHdoZW4gdXNlciB0eXBlc1xuICAgICAgc2V0QXBwU3RhdGUocHJldiA9PlxuICAgICAgICBwcmV2LmZvb3RlclNlbGVjdGlvbiA9PT0gbnVsbFxuICAgICAgICAgID8gcHJldlxuICAgICAgICAgIDogeyAuLi5wcmV2LCBmb290ZXJTZWxlY3Rpb246IG51bGwgfSxcbiAgICAgIClcblxuICAgICAgdHJhY2tBbmRTZXRJbnB1dChwcm9jZXNzZWRWYWx1ZSlcbiAgICB9LFxuICAgIFtcbiAgICAgIHRyYWNrQW5kU2V0SW5wdXQsXG4gICAgICBvbk1vZGVDaGFuZ2UsXG4gICAgICBpbnB1dCxcbiAgICAgIGN1cnNvck9mZnNldCxcbiAgICAgIHB1c2hUb0J1ZmZlcixcbiAgICAgIHBhc3RlZENvbnRlbnRzLFxuICAgICAgZGlzbWlzc1N0YXNoSGludCxcbiAgICAgIHNldEFwcFN0YXRlLFxuICAgIF0sXG4gIClcblxuICBjb25zdCB7XG4gICAgcmVzZXRIaXN0b3J5LFxuICAgIG9uSGlzdG9yeVVwLFxuICAgIG9uSGlzdG9yeURvd24sXG4gICAgZGlzbWlzc1NlYXJjaEhpbnQsXG4gICAgaGlzdG9yeUluZGV4LFxuICB9ID0gdXNlQXJyb3dLZXlIaXN0b3J5KFxuICAgIChcbiAgICAgIHZhbHVlOiBzdHJpbmcsXG4gICAgICBoaXN0b3J5TW9kZTogSGlzdG9yeU1vZGUsXG4gICAgICBwYXN0ZWRDb250ZW50czogUmVjb3JkPG51bWJlciwgUGFzdGVkQ29udGVudD4sXG4gICAgKSA9PiB7XG4gICAgICBvbkNoYW5nZSh2YWx1ZSlcbiAgICAgIG9uTW9kZUNoYW5nZShoaXN0b3J5TW9kZSlcbiAgICAgIHNldFBhc3RlZENvbnRlbnRzKHBhc3RlZENvbnRlbnRzKVxuICAgIH0sXG4gICAgaW5wdXQsXG4gICAgcGFzdGVkQ29udGVudHMsXG4gICAgc2V0Q3Vyc29yT2Zmc2V0LFxuICAgIG1vZGUsXG4gIClcblxuICAvLyBEaXNtaXNzIHNlYXJjaCBoaW50IHdoZW4gdXNlciBzdGFydHMgc2VhcmNoaW5nXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKGlzU2VhcmNoaW5nSGlzdG9yeSkge1xuICAgICAgZGlzbWlzc1NlYXJjaEhpbnQoKVxuICAgIH1cbiAgfSwgW2lzU2VhcmNoaW5nSGlzdG9yeSwgZGlzbWlzc1NlYXJjaEhpbnRdKVxuXG4gIC8vIE9ubHkgdXNlIGhpc3RvcnkgbmF2aWdhdGlvbiB3aGVuIHRoZXJlIGFyZSAwIG9yIDEgc2xhc2ggY29tbWFuZCBzdWdnZXN0aW9ucy5cbiAgLy8gRm9vdGVyIG5hdiBpcyBOT1QgaGVyZSDigJQgd2hlbiBhIHBpbGwgaXMgc2VsZWN0ZWQsIFRleHRJbnB1dCBmb2N1cz1mYWxzZSBzb1xuICAvLyB0aGVzZSBuZXZlciBmaXJlLiBUaGUgRm9vdGVyIGtleWJpbmRpbmcgY29udGV4dCBoYW5kbGVzIOKGkS/ihpMgaW5zdGVhZC5cbiAgZnVuY3Rpb24gaGFuZGxlSGlzdG9yeVVwKCkge1xuICAgIGlmIChzdWdnZXN0aW9ucy5sZW5ndGggPiAxKSB7XG4gICAgICByZXR1cm5cbiAgICB9XG5cbiAgICAvLyBPbmx5IG5hdmlnYXRlIGhpc3Rvcnkgd2hlbiBjdXJzb3IgaXMgb24gdGhlIGZpcnN0IGxpbmUuXG4gICAgLy8gSW4gbXVsdGlsaW5lIGlucHV0cywgdXAgYXJyb3cgc2hvdWxkIG1vdmUgdGhlIGN1cnNvciAoaGFuZGxlZCBieSBUZXh0SW5wdXQpXG4gICAgLy8gYW5kIG9ubHkgdHJpZ2dlciBoaXN0b3J5IHdoZW4gYXQgdGhlIHRvcCBvZiB0aGUgaW5wdXQuXG4gICAgaWYgKCFpc0N1cnNvck9uRmlyc3RMaW5lKSB7XG4gICAgICByZXR1cm5cbiAgICB9XG5cbiAgICAvLyBJZiB0aGVyZSdzIGFuIGVkaXRhYmxlIHF1ZXVlZCBjb21tYW5kLCBtb3ZlIGl0IHRvIHRoZSBpbnB1dCBmb3IgZWRpdGluZyB3aGVuIFVQIGlzIHByZXNzZWRcbiAgICBjb25zdCBoYXNFZGl0YWJsZUNvbW1hbmQgPSBxdWV1ZWRDb21tYW5kcy5zb21lKGlzUXVldWVkQ29tbWFuZEVkaXRhYmxlKVxuICAgIGlmIChoYXNFZGl0YWJsZUNvbW1hbmQpIHtcbiAgICAgIHZvaWQgcG9wQWxsQ29tbWFuZHNGcm9tUXVldWUoKVxuICAgICAgcmV0dXJuXG4gICAgfVxuXG4gICAgb25IaXN0b3J5VXAoKVxuICB9XG5cbiAgZnVuY3Rpb24gaGFuZGxlSGlzdG9yeURvd24oKSB7XG4gICAgaWYgKHN1Z2dlc3Rpb25zLmxlbmd0aCA+IDEpIHtcbiAgICAgIHJldHVyblxuICAgIH1cblxuICAgIC8vIE9ubHkgbmF2aWdhdGUgaGlzdG9yeS9mb290ZXIgd2hlbiBjdXJzb3IgaXMgb24gdGhlIGxhc3QgbGluZS5cbiAgICAvLyBJbiBtdWx0aWxpbmUgaW5wdXRzLCBkb3duIGFycm93IHNob3VsZCBtb3ZlIHRoZSBjdXJzb3IgKGhhbmRsZWQgYnkgVGV4dElucHV0KVxuICAgIC8vIGFuZCBvbmx5IHRyaWdnZXIgbmF2aWdhdGlvbiB3aGVuIGF0IHRoZSBib3R0b20gb2YgdGhlIGlucHV0LlxuICAgIGlmICghaXNDdXJzb3JPbkxhc3RMaW5lKSB7XG4gICAgICByZXR1cm5cbiAgICB9XG5cbiAgICAvLyBBdCBib3R0b20gb2YgaGlzdG9yeSDihpIgZW50ZXIgZm9vdGVyIGF0IGZpcnN0IHZpc2libGUgcGlsbFxuICAgIGlmIChvbkhpc3RvcnlEb3duKCkgJiYgZm9vdGVySXRlbXMubGVuZ3RoID4gMCkge1xuICAgICAgY29uc3QgZmlyc3QgPSBmb290ZXJJdGVtc1swXSFcbiAgICAgIHNlbGVjdEZvb3Rlckl0ZW0oZmlyc3QpXG4gICAgICBpZiAoZmlyc3QgPT09ICd0YXNrcycgJiYgIWdldEdsb2JhbENvbmZpZygpLmhhc1NlZW5UYXNrc0hpbnQpIHtcbiAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjID0+XG4gICAgICAgICAgYy5oYXNTZWVuVGFza3NIaW50ID8gYyA6IHsgLi4uYywgaGFzU2VlblRhc2tzSGludDogdHJ1ZSB9LFxuICAgICAgICApXG4gICAgICB9XG4gICAgfVxuICB9XG5cbiAgLy8gQ3JlYXRlIGEgc3VnZ2VzdGlvbnMgc3RhdGUgZGlyZWN0bHkgLSB3ZSdsbCBzeW5jIGl0IHdpdGggdXNlVHlwZWFoZWFkIGxhdGVyXG4gIGNvbnN0IFtzdWdnZXN0aW9uc1N0YXRlLCBzZXRTdWdnZXN0aW9uc1N0YXRlUmF3XSA9IHVzZVN0YXRlPHtcbiAgICBzdWdnZXN0aW9uczogU3VnZ2VzdGlvbkl0ZW1bXVxuICAgIHNlbGVjdGVkU3VnZ2VzdGlvbjogbnVtYmVyXG4gICAgY29tbWFuZEFyZ3VtZW50SGludD86IHN0cmluZ1xuICB9Pih7XG4gICAgc3VnZ2VzdGlvbnM6IFtdLFxuICAgIHNlbGVjdGVkU3VnZ2VzdGlvbjogLTEsXG4gICAgY29tbWFuZEFyZ3VtZW50SGludDogdW5kZWZpbmVkLFxuICB9KVxuXG4gIC8vIFNldHRlciBmb3Igc3VnZ2VzdGlvbnMgc3RhdGVcbiAgY29uc3Qgc2V0U3VnZ2VzdGlvbnNTdGF0ZSA9IHVzZUNhbGxiYWNrKFxuICAgIChcbiAgICAgIHVwZGF0ZXI6XG4gICAgICAgIHwgdHlwZW9mIHN1Z2dlc3Rpb25zU3RhdGVcbiAgICAgICAgfCAoKHByZXY6IHR5cGVvZiBzdWdnZXN0aW9uc1N0YXRlKSA9PiB0eXBlb2Ygc3VnZ2VzdGlvbnNTdGF0ZSksXG4gICAgKSA9PiB7XG4gICAgICBzZXRTdWdnZXN0aW9uc1N0YXRlUmF3KHByZXYgPT5cbiAgICAgICAgdHlwZW9mIHVwZGF0ZXIgPT09ICdmdW5jdGlvbicgPyB1cGRhdGVyKHByZXYpIDogdXBkYXRlcixcbiAgICAgIClcbiAgICB9LFxuICAgIFtdLFxuICApXG5cbiAgY29uc3Qgb25TdWJtaXQgPSB1c2VDYWxsYmFjayhcbiAgICBhc3luYyAoaW5wdXRQYXJhbTogc3RyaW5nLCBpc1N1Ym1pdHRpbmdTbGFzaENvbW1hbmQgPSBmYWxzZSkgPT4ge1xuICAgICAgaW5wdXRQYXJhbSA9IGlucHV0UGFyYW0udHJpbUVuZCgpXG5cbiAgICAgIC8vIERvbid0IHN1Ym1pdCBpZiBhIGZvb3RlciBpbmRpY2F0b3IgaXMgYmVpbmcgb3BlbmVkLiBSZWFkIGZyZXNoIGZyb21cbiAgICAgIC8vIHN0b3JlIOKAlCBmb290ZXI6b3BlblNlbGVjdGVkIGNhbGxzIHNlbGVjdEZvb3Rlckl0ZW0obnVsbCkgdGhlbiBvblN1Ym1pdFxuICAgICAgLy8gaW4gdGhlIHNhbWUgdGljaywgYW5kIHRoZSBjbG9zdXJlIHZhbHVlIGhhc24ndCB1cGRhdGVkIHlldC4gQXBwbHkgdGhlXG4gICAgICAvLyBzYW1lIFwic3RpbGwgdmlzaWJsZT9cIiBkZXJpdmF0aW9uIGFzIGZvb3Rlckl0ZW1TZWxlY3RlZCBzbyBhIHN0YWxlXG4gICAgICAvLyBzZWxlY3Rpb24gKHBpbGwgZGlzYXBwZWFyZWQpIGRvZXNuJ3Qgc3dhbGxvdyBFbnRlci5cbiAgICAgIGNvbnN0IHN0YXRlID0gc3RvcmUuZ2V0U3RhdGUoKVxuICAgICAgaWYgKFxuICAgICAgICBzdGF0ZS5mb290ZXJTZWxlY3Rpb24gJiZcbiAgICAgICAgZm9vdGVySXRlbXMuaW5jbHVkZXMoc3RhdGUuZm9vdGVyU2VsZWN0aW9uKVxuICAgICAgKSB7XG4gICAgICAgIHJldHVyblxuICAgICAgfVxuXG4gICAgICAvLyBFbnRlciBpbiBzZWxlY3Rpb24gbW9kZXMgY29uZmlybXMgc2VsZWN0aW9uICh1c2VCYWNrZ3JvdW5kVGFza05hdmlnYXRpb24pLlxuICAgICAgLy8gQmFzZVRleHRJbnB1dCdzIHVzZUlucHV0IHJlZ2lzdGVycyBiZWZvcmUgdGhhdCBob29rIChjaGlsZCBlZmZlY3RzIGZpcmUgZmlyc3QpLFxuICAgICAgLy8gc28gd2l0aG91dCB0aGlzIGd1YXJkIEVudGVyIHdvdWxkIGRvdWJsZS1maXJlIGFuZCBhdXRvLXN1Ym1pdCB0aGUgc3VnZ2VzdGlvbi5cbiAgICAgIGlmIChzdGF0ZS52aWV3U2VsZWN0aW9uTW9kZSA9PT0gJ3NlbGVjdGluZy1hZ2VudCcpIHtcbiAgICAgICAgcmV0dXJuXG4gICAgICB9XG5cbiAgICAgIC8vIENoZWNrIGZvciBpbWFnZXMgZWFybHkgLSB3ZSBuZWVkIHRoaXMgZm9yIHN1Z2dlc3Rpb24gbG9naWMgYmVsb3dcbiAgICAgIGNvbnN0IGhhc0ltYWdlcyA9IE9iamVjdC52YWx1ZXMocGFzdGVkQ29udGVudHMpLnNvbWUoXG4gICAgICAgIGMgPT4gYy50eXBlID09PSAnaW1hZ2UnLFxuICAgICAgKVxuXG4gICAgICAvLyBJZiBpbnB1dCBpcyBlbXB0eSBPUiBtYXRjaGVzIHRoZSBzdWdnZXN0aW9uLCBzdWJtaXQgaXRcbiAgICAgIC8vIEJ1dCBpZiB0aGVyZSBhcmUgaW1hZ2VzIGF0dGFjaGVkLCBkb24ndCBhdXRvLWFjY2VwdCB0aGUgc3VnZ2VzdGlvbiAtXG4gICAgICAvLyB0aGUgdXNlciB3YW50cyB0byBzdWJtaXQganVzdCB0aGUgaW1hZ2UocykuXG4gICAgICAvLyBPbmx5IGluIGxlYWRlciB2aWV3IOKAlCBwcm9tcHRTdWdnZXN0aW9uIGlzIGxlYWRlci1jb250ZXh0LCBub3QgdGVhbW1hdGUuXG4gICAgICBjb25zdCBzdWdnZXN0aW9uVGV4dCA9IHByb21wdFN1Z2dlc3Rpb25TdGF0ZS50ZXh0XG4gICAgICBjb25zdCBpbnB1dE1hdGNoZXNTdWdnZXN0aW9uID1cbiAgICAgICAgaW5wdXRQYXJhbS50cmltKCkgPT09ICcnIHx8IGlucHV0UGFyYW0gPT09IHN1Z2dlc3Rpb25UZXh0XG4gICAgICBpZiAoXG4gICAgICAgIGlucHV0TWF0Y2hlc1N1Z2dlc3Rpb24gJiZcbiAgICAgICAgc3VnZ2VzdGlvblRleHQgJiZcbiAgICAgICAgIWhhc0ltYWdlcyAmJlxuICAgICAgICAhc3RhdGUudmlld2luZ0FnZW50VGFza0lkXG4gICAgICApIHtcbiAgICAgICAgLy8gSWYgc3BlY3VsYXRpb24gaXMgYWN0aXZlLCBpbmplY3QgbWVzc2FnZXMgaW1tZWRpYXRlbHkgYXMgdGhleSBzdHJlYW1cbiAgICAgICAgaWYgKHNwZWN1bGF0aW9uLnN0YXR1cyA9PT0gJ2FjdGl2ZScpIHtcbiAgICAgICAgICBtYXJrQWNjZXB0ZWQoKVxuICAgICAgICAgIC8vIHNraXBSZXNldDogcmVzZXRTdWdnZXN0aW9uIHdvdWxkIGFib3J0IHRoZSBzcGVjdWxhdGlvbiBiZWZvcmUgd2UgYWNjZXB0IGl0XG4gICAgICAgICAgbG9nT3V0Y29tZUF0U3VibWlzc2lvbihzdWdnZXN0aW9uVGV4dCwgeyBza2lwUmVzZXQ6IHRydWUgfSlcblxuICAgICAgICAgIHZvaWQgb25TdWJtaXRQcm9wKFxuICAgICAgICAgICAgc3VnZ2VzdGlvblRleHQsXG4gICAgICAgICAgICB7XG4gICAgICAgICAgICAgIHNldEN1cnNvck9mZnNldCxcbiAgICAgICAgICAgICAgY2xlYXJCdWZmZXIsXG4gICAgICAgICAgICAgIHJlc2V0SGlzdG9yeSxcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgICB7XG4gICAgICAgICAgICAgIHN0YXRlOiBzcGVjdWxhdGlvbixcbiAgICAgICAgICAgICAgc3BlY3VsYXRpb25TZXNzaW9uVGltZVNhdmVkTXM6IHNwZWN1bGF0aW9uU2Vzc2lvblRpbWVTYXZlZE1zLFxuICAgICAgICAgICAgICBzZXRBcHBTdGF0ZSxcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgKVxuICAgICAgICAgIHJldHVybiAvLyBTa2lwIG5vcm1hbCBxdWVyeSAtIHNwZWN1bGF0aW9uIGhhbmRsZWQgaXRcbiAgICAgICAgfVxuXG4gICAgICAgIC8vIFJlZ3VsYXIgc3VnZ2VzdGlvbiBhY2NlcHRhbmNlIChyZXF1aXJlcyBzaG93bkF0ID4gMClcbiAgICAgICAgaWYgKHByb21wdFN1Z2dlc3Rpb25TdGF0ZS5zaG93bkF0ID4gMCkge1xuICAgICAgICAgIG1hcmtBY2NlcHRlZCgpXG4gICAgICAgICAgaW5wdXRQYXJhbSA9IHN1Z2dlc3Rpb25UZXh0XG4gICAgICAgIH1cbiAgICAgIH1cblxuICAgICAgLy8gSGFuZGxlIEBuYW1lIGRpcmVjdCBtZXNzYWdlXG4gICAgICBpZiAoaXNBZ2VudFN3YXJtc0VuYWJsZWQoKSkge1xuICAgICAgICBjb25zdCBkaXJlY3RNZXNzYWdlID0gcGFyc2VEaXJlY3RNZW1iZXJNZXNzYWdlKGlucHV0UGFyYW0pXG4gICAgICAgIGlmIChkaXJlY3RNZXNzYWdlKSB7XG4gICAgICAgICAgY29uc3QgcmVzdWx0ID0gYXdhaXQgc2VuZERpcmVjdE1lbWJlck1lc3NhZ2UoXG4gICAgICAgICAgICBkaXJlY3RNZXNzYWdlLnJlY2lwaWVudE5hbWUsXG4gICAgICAgICAgICBkaXJlY3RNZXNzYWdlLm1lc3NhZ2UsXG4gICAgICAgICAgICB0ZWFtQ29udGV4dCxcbiAgICAgICAgICAgIHdyaXRlVG9NYWlsYm94LFxuICAgICAgICAgIClcblxuICAgICAgICAgIGlmIChyZXN1bHQuc3VjY2Vzcykge1xuICAgICAgICAgICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgICAgICAgICAga2V5OiAnZGlyZWN0LW1lc3NhZ2Utc2VudCcsXG4gICAgICAgICAgICAgIHRleHQ6IGBTZW50IHRvIEAke3Jlc3VsdC5yZWNpcGllbnROYW1lfWAsXG4gICAgICAgICAgICAgIHByaW9yaXR5OiAnaW1tZWRpYXRlJyxcbiAgICAgICAgICAgICAgdGltZW91dE1zOiAzMDAwLFxuICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIHRyYWNrQW5kU2V0SW5wdXQoJycpXG4gICAgICAgICAgICBzZXRDdXJzb3JPZmZzZXQoMClcbiAgICAgICAgICAgIGNsZWFyQnVmZmVyKClcbiAgICAgICAgICAgIHJlc2V0SGlzdG9yeSgpXG4gICAgICAgICAgICByZXR1cm5cbiAgICAgICAgICB9IGVsc2UgaWYgKHJlc3VsdC5lcnJvciA9PT0gJ25vX3RlYW1fY29udGV4dCcpIHtcbiAgICAgICAgICAgIC8vIE5vIHRlYW0gY29udGV4dCAtIGZhbGwgdGhyb3VnaCB0byBub3JtYWwgcHJvbXB0IHN1Ym1pc3Npb25cbiAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgLy8gVW5rbm93biByZWNpcGllbnQgLSBmYWxsIHRocm91Z2ggdG8gbm9ybWFsIHByb21wdCBzdWJtaXNzaW9uXG4gICAgICAgICAgICAvLyBUaGlzIGFsbG93cyBlLmcuIFwiQHV0aWxzIGV4cGxhaW4gdGhpcyBjb2RlXCIgdG8gYmUgc2VudCBhcyBhIHByb21wdFxuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgfVxuXG4gICAgICAvLyBBbGxvdyBzdWJtaXNzaW9uIGlmIHRoZXJlIGFyZSBpbWFnZXMgYXR0YWNoZWQsIGV2ZW4gd2l0aG91dCB0ZXh0XG4gICAgICBpZiAoaW5wdXRQYXJhbS50cmltKCkgPT09ICcnICYmICFoYXNJbWFnZXMpIHtcbiAgICAgICAgcmV0dXJuXG4gICAgICB9XG5cbiAgICAgIC8vIFByb21wdElucHV0IFVYOiBDaGVjayBpZiBzdWdnZXN0aW9ucyBkcm9wZG93biBpcyBzaG93aW5nXG4gICAgICAvLyBGb3IgZGlyZWN0b3J5IHN1Z2dlc3Rpb25zLCBhbGxvdyBzdWJtaXNzaW9uIChUYWIgaXMgdXNlZCBmb3IgY29tcGxldGlvbilcbiAgICAgIGNvbnN0IGhhc0RpcmVjdG9yeVN1Z2dlc3Rpb25zID1cbiAgICAgICAgc3VnZ2VzdGlvbnNTdGF0ZS5zdWdnZXN0aW9ucy5sZW5ndGggPiAwICYmXG4gICAgICAgIHN1Z2dlc3Rpb25zU3RhdGUuc3VnZ2VzdGlvbnMuZXZlcnkocyA9PiBzLmRlc2NyaXB0aW9uID09PSAnZGlyZWN0b3J5JylcblxuICAgICAgaWYgKFxuICAgICAgICBzdWdnZXN0aW9uc1N0YXRlLnN1Z2dlc3Rpb25zLmxlbmd0aCA+IDAgJiZcbiAgICAgICAgIWlzU3VibWl0dGluZ1NsYXNoQ29tbWFuZCAmJlxuICAgICAgICAhaGFzRGlyZWN0b3J5U3VnZ2VzdGlvbnNcbiAgICAgICkge1xuICAgICAgICBsb2dGb3JEZWJ1Z2dpbmcoXG4gICAgICAgICAgYFtvblN1Ym1pdF0gZWFybHkgcmV0dXJuOiBzdWdnZXN0aW9ucyBzaG93aW5nIChjb3VudD0ke3N1Z2dlc3Rpb25zU3RhdGUuc3VnZ2VzdGlvbnMubGVuZ3RofSlgLFxuICAgICAgICApXG4gICAgICAgIHJldHVybiAvLyBEb24ndCBzdWJtaXQsIHVzZXIgbmVlZHMgdG8gY2xlYXIgc3VnZ2VzdGlvbnMgZmlyc3RcbiAgICAgIH1cblxuICAgICAgLy8gTG9nIHN1Z2dlc3Rpb24gb3V0Y29tZSBpZiBvbmUgZXhpc3RzXG4gICAgICBpZiAocHJvbXB0U3VnZ2VzdGlvblN0YXRlLnRleHQgJiYgcHJvbXB0U3VnZ2VzdGlvblN0YXRlLnNob3duQXQgPiAwKSB7XG4gICAgICAgIGxvZ091dGNvbWVBdFN1Ym1pc3Npb24oaW5wdXRQYXJhbSlcbiAgICAgIH1cblxuICAgICAgLy8gQ2xlYXIgc3Rhc2ggaGludCBub3RpZmljYXRpb24gb24gc3VibWl0XG4gICAgICByZW1vdmVOb3RpZmljYXRpb24oJ3N0YXNoLWhpbnQnKVxuXG4gICAgICAvLyBSb3V0ZSBpbnB1dCB0byB2aWV3ZWQgYWdlbnQgKGluLXByb2Nlc3MgdGVhbW1hdGUgb3IgbmFtZWQgbG9jYWxfYWdlbnQpLlxuICAgICAgY29uc3QgYWN0aXZlQWdlbnQgPSBnZXRBY3RpdmVBZ2VudEZvcklucHV0KHN0b3JlLmdldFN0YXRlKCkpXG4gICAgICBpZiAoYWN0aXZlQWdlbnQudHlwZSAhPT0gJ2xlYWRlcicgJiYgb25BZ2VudFN1Ym1pdCkge1xuICAgICAgICBsb2dFdmVudCgndGVuZ3VfdHJhbnNjcmlwdF9pbnB1dF90b190ZWFtbWF0ZScsIHt9KVxuICAgICAgICBhd2FpdCBvbkFnZW50U3VibWl0KGlucHV0UGFyYW0sIGFjdGl2ZUFnZW50LnRhc2ssIHtcbiAgICAgICAgICBzZXRDdXJzb3JPZmZzZXQsXG4gICAgICAgICAgY2xlYXJCdWZmZXIsXG4gICAgICAgICAgcmVzZXRIaXN0b3J5LFxuICAgICAgICB9KVxuICAgICAgICByZXR1cm5cbiAgICAgIH1cblxuICAgICAgLy8gTm9ybWFsIGxlYWRlciBzdWJtaXNzaW9uXG4gICAgICBhd2FpdCBvblN1Ym1pdFByb3AoaW5wdXRQYXJhbSwge1xuICAgICAgICBzZXRDdXJzb3JPZmZzZXQsXG4gICAgICAgIGNsZWFyQnVmZmVyLFxuICAgICAgICByZXNldEhpc3RvcnksXG4gICAgICB9KVxuICAgIH0sXG4gICAgW1xuICAgICAgcHJvbXB0U3VnZ2VzdGlvblN0YXRlLFxuICAgICAgc3BlY3VsYXRpb24sXG4gICAgICBzcGVjdWxhdGlvblNlc3Npb25UaW1lU2F2ZWRNcyxcbiAgICAgIHRlYW1Db250ZXh0LFxuICAgICAgc3RvcmUsXG4gICAgICBmb290ZXJJdGVtcyxcbiAgICAgIHN1Z2dlc3Rpb25zU3RhdGUuc3VnZ2VzdGlvbnMsXG4gICAgICBvblN1Ym1pdFByb3AsXG4gICAgICBvbkFnZW50U3VibWl0LFxuICAgICAgY2xlYXJCdWZmZXIsXG4gICAgICByZXNldEhpc3RvcnksXG4gICAgICBsb2dPdXRjb21lQXRTdWJtaXNzaW9uLFxuICAgICAgc2V0QXBwU3RhdGUsXG4gICAgICBtYXJrQWNjZXB0ZWQsXG4gICAgICBwYXN0ZWRDb250ZW50cyxcbiAgICAgIHJlbW92ZU5vdGlmaWNhdGlvbixcbiAgICBdLFxuICApXG5cbiAgY29uc3Qge1xuICAgIHN1Z2dlc3Rpb25zLFxuICAgIHNlbGVjdGVkU3VnZ2VzdGlvbixcbiAgICBjb21tYW5kQXJndW1lbnRIaW50LFxuICAgIGlubGluZUdob3N0VGV4dCxcbiAgICBtYXhDb2x1bW5XaWR0aCxcbiAgfSA9IHVzZVR5cGVhaGVhZCh7XG4gICAgY29tbWFuZHMsXG4gICAgb25JbnB1dENoYW5nZTogdHJhY2tBbmRTZXRJbnB1dCxcbiAgICBvblN1Ym1pdCxcbiAgICBzZXRDdXJzb3JPZmZzZXQsXG4gICAgaW5wdXQsXG4gICAgY3Vyc29yT2Zmc2V0LFxuICAgIG1vZGUsXG4gICAgYWdlbnRzLFxuICAgIHNldFN1Z2dlc3Rpb25zU3RhdGUsXG4gICAgc3VnZ2VzdGlvbnNTdGF0ZSxcbiAgICBzdXBwcmVzc1N1Z2dlc3Rpb25zOiBpc1NlYXJjaGluZ0hpc3RvcnkgfHwgaGlzdG9yeUluZGV4ID4gMCxcbiAgICBtYXJrQWNjZXB0ZWQsXG4gICAgb25Nb2RlQ2hhbmdlLFxuICB9KVxuXG4gIC8vIFRyYWNrIGlmIHByb21wdCBzdWdnZXN0aW9uIHNob3VsZCBiZSBzaG93biAoY29tcHV0ZWQgbGF0ZXIgd2l0aCB0ZXJtaW5hbCB3aWR0aCkuXG4gIC8vIEhpZGRlbiBpbiB0ZWFtbWF0ZSB2aWV3IOKAlCBzdWdnZXN0aW9uIGlzIGxlYWRlci1jb250ZXh0IG9ubHkuXG4gIGNvbnN0IHNob3dQcm9tcHRTdWdnZXN0aW9uID1cbiAgICBtb2RlID09PSAncHJvbXB0JyAmJlxuICAgIHN1Z2dlc3Rpb25zLmxlbmd0aCA9PT0gMCAmJlxuICAgIHByb21wdFN1Z2dlc3Rpb24gJiZcbiAgICAhdmlld2luZ0FnZW50VGFza0lkXG4gIGlmIChzaG93UHJvbXB0U3VnZ2VzdGlvbikge1xuICAgIG1hcmtTaG93bigpXG4gIH1cblxuICAvLyBJZiBzdWdnZXN0aW9uIHdhcyBnZW5lcmF0ZWQgYnV0IGNhbid0IGJlIHNob3duIGR1ZSB0byB0aW1pbmcsIGxvZyBzdXBwcmVzc2lvbi5cbiAgLy8gRXhjbHVkZSB0ZWFtbWF0ZSB2aWV3OiBtYXJrU2hvd24oKSBpcyBnYXRlZCBhYm92ZSwgc28gc2hvd25BdCBzdGF5cyAwIHRoZXJlIOKAlFxuICAvLyBidXQgdGhhdCdzIG5vdCBhIHRpbWluZyBmYWlsdXJlLCB0aGUgc3VnZ2VzdGlvbiBpcyB2YWxpZCB3aGVuIHJldHVybmluZyB0byBsZWFkZXIuXG4gIGlmIChcbiAgICBwcm9tcHRTdWdnZXN0aW9uU3RhdGUudGV4dCAmJlxuICAgICFwcm9tcHRTdWdnZXN0aW9uICYmXG4gICAgcHJvbXB0U3VnZ2VzdGlvblN0YXRlLnNob3duQXQgPT09IDAgJiZcbiAgICAhdmlld2luZ0FnZW50VGFza0lkXG4gICkge1xuICAgIGxvZ1N1Z2dlc3Rpb25TdXBwcmVzc2VkKCd0aW1pbmcnLCBwcm9tcHRTdWdnZXN0aW9uU3RhdGUudGV4dClcbiAgICBzZXRBcHBTdGF0ZShwcmV2ID0+ICh7XG4gICAgICAuLi5wcmV2LFxuICAgICAgcHJvbXB0U3VnZ2VzdGlvbjoge1xuICAgICAgICB0ZXh0OiBudWxsLFxuICAgICAgICBwcm9tcHRJZDogbnVsbCxcbiAgICAgICAgc2hvd25BdDogMCxcbiAgICAgICAgYWNjZXB0ZWRBdDogMCxcbiAgICAgICAgZ2VuZXJhdGlvblJlcXVlc3RJZDogbnVsbCxcbiAgICAgIH0sXG4gICAgfSkpXG4gIH1cblxuICBmdW5jdGlvbiBvbkltYWdlUGFzdGUoXG4gICAgaW1hZ2U6IHN0cmluZyxcbiAgICBtZWRpYVR5cGU/OiBzdHJpbmcsXG4gICAgZmlsZW5hbWU/OiBzdHJpbmcsXG4gICAgZGltZW5zaW9ucz86IEltYWdlRGltZW5zaW9ucyxcbiAgICBzb3VyY2VQYXRoPzogc3RyaW5nLFxuICApIHtcbiAgICBsb2dFdmVudCgndGVuZ3VfcGFzdGVfaW1hZ2UnLCB7fSlcbiAgICBvbk1vZGVDaGFuZ2UoJ3Byb21wdCcpXG5cbiAgICBjb25zdCBwYXN0ZUlkID0gbmV4dFBhc3RlSWRSZWYuY3VycmVudCsrXG5cbiAgICBjb25zdCBuZXdDb250ZW50OiBQYXN0ZWRDb250ZW50ID0ge1xuICAgICAgaWQ6IHBhc3RlSWQsXG4gICAgICB0eXBlOiAnaW1hZ2UnLFxuICAgICAgY29udGVudDogaW1hZ2UsXG4gICAgICBtZWRpYVR5cGU6IG1lZGlhVHlwZSB8fCAnaW1hZ2UvcG5nJywgLy8gZGVmYXVsdCB0byBQTkcgaWYgbm90IHByb3ZpZGVkXG4gICAgICBmaWxlbmFtZTogZmlsZW5hbWUgfHwgJ1Bhc3RlZCBpbWFnZScsXG4gICAgICBkaW1lbnNpb25zLFxuICAgICAgc291cmNlUGF0aCxcbiAgICB9XG5cbiAgICAvLyBDYWNoZSBwYXRoIGltbWVkaWF0ZWx5IChmYXN0KSBzbyBsaW5rcyB3b3JrIG9uIHJlbmRlclxuICAgIGNhY2hlSW1hZ2VQYXRoKG5ld0NvbnRlbnQpXG5cbiAgICAvLyBTdG9yZSBpbWFnZSB0byBkaXNrIGluIGJhY2tncm91bmRcbiAgICB2b2lkIHN0b3JlSW1hZ2UobmV3Q29udGVudClcblxuICAgIC8vIFVwZGF0ZSBVSVxuICAgIHNldFBhc3RlZENvbnRlbnRzKHByZXYgPT4gKHsgLi4ucHJldiwgW3Bhc3RlSWRdOiBuZXdDb250ZW50IH0pKVxuICAgIC8vIE11bHRpLWltYWdlIHBhc3RlIGNhbGxzIG9uSW1hZ2VQYXN0ZSBpbiBhIGxvb3AuIElmIHRoZSByZWYgaXMgYWxyZWFkeVxuICAgIC8vIGFybWVkLCB0aGUgcHJldmlvdXMgcGlsbCdzIGxhenkgc3BhY2UgZmlyZXMgbm93IChiZWZvcmUgdGhpcyBwaWxsKVxuICAgIC8vIHJhdGhlciB0aGFuIGJlaW5nIGxvc3QuXG4gICAgY29uc3QgcHJlZml4ID0gcGVuZGluZ1NwYWNlQWZ0ZXJQaWxsUmVmLmN1cnJlbnQgPyAnICcgOiAnJ1xuICAgIGluc2VydFRleHRBdEN1cnNvcihwcmVmaXggKyBmb3JtYXRJbWFnZVJlZihwYXN0ZUlkKSlcbiAgICBwZW5kaW5nU3BhY2VBZnRlclBpbGxSZWYuY3VycmVudCA9IHRydWVcbiAgfVxuXG4gIC8vIFBydW5lIGltYWdlcyB3aG9zZSBbSW1hZ2UgI05dIHBsYWNlaG9sZGVyIGlzIG5vIGxvbmdlciBpbiB0aGUgaW5wdXQgdGV4dC5cbiAgLy8gQ292ZXJzIHBpbGwgYmFja3NwYWNlLCBDdHJsK1UsIGNoYXItYnktY2hhciBkZWxldGlvbiDigJQgYW55IGVkaXQgdGhhdCBkcm9wc1xuICAvLyB0aGUgcmVmLiBvbkltYWdlUGFzdGUgYmF0Y2hlcyBzZXRQYXN0ZWRDb250ZW50cyArIGluc2VydFRleHRBdEN1cnNvciBpbiB0aGVcbiAgLy8gc2FtZSBldmVudCwgc28gdGhpcyBlZmZlY3Qgc2VlcyB0aGUgcGxhY2Vob2xkZXIgYWxyZWFkeSBwcmVzZW50LlxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGNvbnN0IHJlZmVyZW5jZWRJZHMgPSBuZXcgU2V0KHBhcnNlUmVmZXJlbmNlcyhpbnB1dCkubWFwKHIgPT4gci5pZCkpXG4gICAgc2V0UGFzdGVkQ29udGVudHMocHJldiA9PiB7XG4gICAgICBjb25zdCBvcnBoYW5lZCA9IE9iamVjdC52YWx1ZXMocHJldikuZmlsdGVyKFxuICAgICAgICBjID0+IGMudHlwZSA9PT0gJ2ltYWdlJyAmJiAhcmVmZXJlbmNlZElkcy5oYXMoYy5pZCksXG4gICAgICApXG4gICAgICBpZiAob3JwaGFuZWQubGVuZ3RoID09PSAwKSByZXR1cm4gcHJldlxuICAgICAgY29uc3QgbmV4dCA9IHsgLi4ucHJldiB9XG4gICAgICBmb3IgKGNvbnN0IGltZyBvZiBvcnBoYW5lZCkgZGVsZXRlIG5leHRbaW1nLmlkXVxuICAgICAgcmV0dXJuIG5leHRcbiAgICB9KVxuICB9LCBbaW5wdXQsIHNldFBhc3RlZENvbnRlbnRzXSlcblxuICBmdW5jdGlvbiBvblRleHRQYXN0ZShyYXdUZXh0OiBzdHJpbmcpIHtcbiAgICBwZW5kaW5nU3BhY2VBZnRlclBpbGxSZWYuY3VycmVudCA9IGZhbHNlXG4gICAgLy8gQ2xlYW4gdXAgcGFzdGVkIHRleHQgLSBzdHJpcCBBTlNJIGVzY2FwZSBjb2RlcyBhbmQgbm9ybWFsaXplIGxpbmUgZW5kaW5ncyBhbmQgdGFic1xuICAgIGxldCB0ZXh0ID0gc3RyaXBBbnNpKHJhd1RleHQpLnJlcGxhY2UoL1xcci9nLCAnXFxuJykucmVwbGFjZUFsbCgnXFx0JywgJyAgICAnKVxuXG4gICAgLy8gTWF0Y2ggdHlwZWQvYXV0by1zdWdnZXN0OiBgIWNtZGAgcGFzdGVkIGludG8gZW1wdHkgaW5wdXQgZW50ZXJzIGJhc2ggbW9kZS5cbiAgICBpZiAoaW5wdXQubGVuZ3RoID09PSAwKSB7XG4gICAgICBjb25zdCBwYXN0ZWRNb2RlID0gZ2V0TW9kZUZyb21JbnB1dCh0ZXh0KVxuICAgICAgaWYgKHBhc3RlZE1vZGUgIT09ICdwcm9tcHQnKSB7XG4gICAgICAgIG9uTW9kZUNoYW5nZShwYXN0ZWRNb2RlKVxuICAgICAgICB0ZXh0ID0gZ2V0VmFsdWVGcm9tSW5wdXQodGV4dClcbiAgICAgIH1cbiAgICB9XG5cbiAgICBjb25zdCBudW1MaW5lcyA9IGdldFBhc3RlZFRleHRSZWZOdW1MaW5lcyh0ZXh0KVxuICAgIC8vIExpbWl0IHRoZSBudW1iZXIgb2YgbGluZXMgdG8gc2hvdyBpbiB0aGUgaW5wdXRcbiAgICAvLyBJZiB0aGUgb3ZlcmFsbCBsYXlvdXQgaXMgdG9vIGhpZ2ggdGhlbiBJbmsgd2lsbCByZXBhaW50XG4gICAgLy8gdGhlIGVudGlyZSB0ZXJtaW5hbC5cbiAgICAvLyBUaGUgYWN0dWFsIHJlcXVpcmVkIGhlaWdodCBpcyBkZXBlbmRlbnQgb24gdGhlIGNvbnRlbnQsIHRoaXNcbiAgICAvLyBpcyBqdXN0IGFuIGVzdGltYXRlLlxuICAgIGNvbnN0IG1heExpbmVzID0gTWF0aC5taW4ocm93cyAtIDEwLCAyKVxuXG4gICAgLy8gVXNlIHNwZWNpYWwgaGFuZGxpbmcgZm9yIGxvbmcgcGFzdGVkIHRleHQgKD5QQVNURV9USFJFU0hPTEQgY2hhcnMpXG4gICAgLy8gb3IgaWYgaXQgZXhjZWVkcyB0aGUgbnVtYmVyIG9mIGxpbmVzIHdlIHdhbnQgdG8gc2hvd1xuICAgIGlmICh0ZXh0Lmxlbmd0aCA+IFBBU1RFX1RIUkVTSE9MRCB8fCBudW1MaW5lcyA+IG1heExpbmVzKSB7XG4gICAgICBjb25zdCBwYXN0ZUlkID0gbmV4dFBhc3RlSWRSZWYuY3VycmVudCsrXG5cbiAgICAgIGNvbnN0IG5ld0NvbnRlbnQ6IFBhc3RlZENvbnRlbnQgPSB7XG4gICAgICAgIGlkOiBwYXN0ZUlkLFxuICAgICAgICB0eXBlOiAndGV4dCcsXG4gICAgICAgIGNvbnRlbnQ6IHRleHQsXG4gICAgICB9XG5cbiAgICAgIHNldFBhc3RlZENvbnRlbnRzKHByZXYgPT4gKHsgLi4ucHJldiwgW3Bhc3RlSWRdOiBuZXdDb250ZW50IH0pKVxuXG4gICAgICBpbnNlcnRUZXh0QXRDdXJzb3IoZm9ybWF0UGFzdGVkVGV4dFJlZihwYXN0ZUlkLCBudW1MaW5lcykpXG4gICAgfSBlbHNlIHtcbiAgICAgIC8vIEZvciBzaG9ydGVyIHBhc3RlcywganVzdCBpbnNlcnQgdGhlIHRleHQgbm9ybWFsbHlcbiAgICAgIGluc2VydFRleHRBdEN1cnNvcih0ZXh0KVxuICAgIH1cbiAgfVxuXG4gIGNvbnN0IGxhenlTcGFjZUlucHV0RmlsdGVyID0gdXNlQ2FsbGJhY2soXG4gICAgKGlucHV0OiBzdHJpbmcsIGtleTogS2V5KTogc3RyaW5nID0+IHtcbiAgICAgIGlmICghcGVuZGluZ1NwYWNlQWZ0ZXJQaWxsUmVmLmN1cnJlbnQpIHJldHVybiBpbnB1dFxuICAgICAgcGVuZGluZ1NwYWNlQWZ0ZXJQaWxsUmVmLmN1cnJlbnQgPSBmYWxzZVxuICAgICAgaWYgKGlzTm9uU3BhY2VQcmludGFibGUoaW5wdXQsIGtleSkpIHJldHVybiAnICcgKyBpbnB1dFxuICAgICAgcmV0dXJuIGlucHV0XG4gICAgfSxcbiAgICBbXSxcbiAgKVxuXG4gIGZ1bmN0aW9uIGluc2VydFRleHRBdEN1cnNvcih0ZXh0OiBzdHJpbmcpIHtcbiAgICAvLyBQdXNoIGN1cnJlbnQgc3RhdGUgdG8gYnVmZmVyIGJlZm9yZSBpbnNlcnRpbmdcbiAgICBwdXNoVG9CdWZmZXIoaW5wdXQsIGN1cnNvck9mZnNldCwgcGFzdGVkQ29udGVudHMpXG5cbiAgICBjb25zdCBuZXdJbnB1dCA9XG4gICAgICBpbnB1dC5zbGljZSgwLCBjdXJzb3JPZmZzZXQpICsgdGV4dCArIGlucHV0LnNsaWNlKGN1cnNvck9mZnNldClcbiAgICB0cmFja0FuZFNldElucHV0KG5ld0lucHV0KVxuICAgIHNldEN1cnNvck9mZnNldChjdXJzb3JPZmZzZXQgKyB0ZXh0Lmxlbmd0aClcbiAgfVxuXG4gIGNvbnN0IGRvdWJsZVByZXNzRXNjRnJvbUVtcHR5ID0gdXNlRG91YmxlUHJlc3MoXG4gICAgKCkgPT4ge30sXG4gICAgKCkgPT4gb25TaG93TWVzc2FnZVNlbGVjdG9yKCksXG4gIClcblxuICAvLyBGdW5jdGlvbiB0byBnZXQgdGhlIHF1ZXVlZCBjb21tYW5kIGZvciBlZGl0aW5nLiBSZXR1cm5zIHRydWUgaWYgY29tbWFuZHMgd2VyZSBwb3BwZWQuXG4gIGNvbnN0IHBvcEFsbENvbW1hbmRzRnJvbVF1ZXVlID0gdXNlQ2FsbGJhY2soKCk6IGJvb2xlYW4gPT4ge1xuICAgIGNvbnN0IHJlc3VsdCA9IHBvcEFsbEVkaXRhYmxlKGlucHV0LCBjdXJzb3JPZmZzZXQpXG4gICAgaWYgKCFyZXN1bHQpIHtcbiAgICAgIHJldHVybiBmYWxzZVxuICAgIH1cblxuICAgIHRyYWNrQW5kU2V0SW5wdXQocmVzdWx0LnRleHQpXG4gICAgb25Nb2RlQ2hhbmdlKCdwcm9tcHQnKSAvLyBBbHdheXMgcHJvbXB0IG1vZGUgZm9yIHF1ZXVlZCBjb21tYW5kc1xuICAgIHNldEN1cnNvck9mZnNldChyZXN1bHQuY3Vyc29yT2Zmc2V0KVxuXG4gICAgLy8gUmVzdG9yZSBpbWFnZXMgZnJvbSBxdWV1ZWQgY29tbWFuZHMgdG8gcGFzdGVkQ29udGVudHNcbiAgICBpZiAocmVzdWx0LmltYWdlcy5sZW5ndGggPiAwKSB7XG4gICAgICBzZXRQYXN0ZWRDb250ZW50cyhwcmV2ID0+IHtcbiAgICAgICAgY29uc3QgbmV3Q29udGVudHMgPSB7IC4uLnByZXYgfVxuICAgICAgICBmb3IgKGNvbnN0IGltYWdlIG9mIHJlc3VsdC5pbWFnZXMpIHtcbiAgICAgICAgICBuZXdDb250ZW50c1tpbWFnZS5pZF0gPSBpbWFnZVxuICAgICAgICB9XG4gICAgICAgIHJldHVybiBuZXdDb250ZW50c1xuICAgICAgfSlcbiAgICB9XG5cbiAgICByZXR1cm4gdHJ1ZVxuICB9LCBbdHJhY2tBbmRTZXRJbnB1dCwgb25Nb2RlQ2hhbmdlLCBpbnB1dCwgY3Vyc29yT2Zmc2V0LCBzZXRQYXN0ZWRDb250ZW50c10pXG5cbiAgLy8gSW5zZXJ0IHRoZSBhdC1tZW50aW9uZWQgcmVmZXJlbmNlICh0aGUgZmlsZSBhbmQsIG9wdGlvbmFsbHksIGEgbGluZSByYW5nZSkgd2hlblxuICAvLyB3ZSByZWNlaXZlIGFuIGF0LW1lbnRpb25lZCBub3RpZmljYXRpb24gdGhlIElERS5cbiAgY29uc3Qgb25JZGVBdE1lbnRpb25lZCA9IGZ1bmN0aW9uIChhdE1lbnRpb25lZDogSURFQXRNZW50aW9uZWQpIHtcbiAgICBsb2dFdmVudCgndGVuZ3VfZXh0X2F0X21lbnRpb25lZCcsIHt9KVxuICAgIGxldCBhdE1lbnRpb25lZFRleHQ6IHN0cmluZ1xuICAgIGNvbnN0IHJlbGF0aXZlUGF0aCA9IHBhdGgucmVsYXRpdmUoZ2V0Q3dkKCksIGF0TWVudGlvbmVkLmZpbGVQYXRoKVxuICAgIGlmIChhdE1lbnRpb25lZC5saW5lU3RhcnQgJiYgYXRNZW50aW9uZWQubGluZUVuZCkge1xuICAgICAgYXRNZW50aW9uZWRUZXh0ID1cbiAgICAgICAgYXRNZW50aW9uZWQubGluZVN0YXJ0ID09PSBhdE1lbnRpb25lZC5saW5lRW5kXG4gICAgICAgICAgPyBgQCR7cmVsYXRpdmVQYXRofSNMJHthdE1lbnRpb25lZC5saW5lU3RhcnR9IGBcbiAgICAgICAgICA6IGBAJHtyZWxhdGl2ZVBhdGh9I0wke2F0TWVudGlvbmVkLmxpbmVTdGFydH0tJHthdE1lbnRpb25lZC5saW5lRW5kfSBgXG4gICAgfSBlbHNlIHtcbiAgICAgIGF0TWVudGlvbmVkVGV4dCA9IGBAJHtyZWxhdGl2ZVBhdGh9IGBcbiAgICB9XG4gICAgY29uc3QgY3Vyc29yQ2hhciA9IGlucHV0W2N1cnNvck9mZnNldCAtIDFdID8/ICcgJ1xuICAgIGlmICghL1xccy8udGVzdChjdXJzb3JDaGFyKSkge1xuICAgICAgYXRNZW50aW9uZWRUZXh0ID0gYCAke2F0TWVudGlvbmVkVGV4dH1gXG4gICAgfVxuICAgIGluc2VydFRleHRBdEN1cnNvcihhdE1lbnRpb25lZFRleHQpXG4gIH1cbiAgdXNlSWRlQXRNZW50aW9uZWQobWNwQ2xpZW50cywgb25JZGVBdE1lbnRpb25lZClcblxuICAvLyBIYW5kbGVyIGZvciBjaGF0OnVuZG8gLSB1bmRvIGxhc3QgZWRpdFxuICBjb25zdCBoYW5kbGVVbmRvID0gdXNlQ2FsbGJhY2soKCkgPT4ge1xuICAgIGlmIChjYW5VbmRvKSB7XG4gICAgICBjb25zdCBwcmV2aW91c1N0YXRlID0gdW5kbygpXG4gICAgICBpZiAocHJldmlvdXNTdGF0ZSkge1xuICAgICAgICB0cmFja0FuZFNldElucHV0KHByZXZpb3VzU3RhdGUudGV4dClcbiAgICAgICAgc2V0Q3Vyc29yT2Zmc2V0KHByZXZpb3VzU3RhdGUuY3Vyc29yT2Zmc2V0KVxuICAgICAgICBzZXRQYXN0ZWRDb250ZW50cyhwcmV2aW91c1N0YXRlLnBhc3RlZENvbnRlbnRzKVxuICAgICAgfVxuICAgIH1cbiAgfSwgW2NhblVuZG8sIHVuZG8sIHRyYWNrQW5kU2V0SW5wdXQsIHNldFBhc3RlZENvbnRlbnRzXSlcblxuICAvLyBIYW5kbGVyIGZvciBjaGF0Om5ld2xpbmUgLSBpbnNlcnQgYSBuZXdsaW5lIGF0IHRoZSBjdXJzb3IgcG9zaXRpb25cbiAgY29uc3QgaGFuZGxlTmV3bGluZSA9IHVzZUNhbGxiYWNrKCgpID0+IHtcbiAgICBwdXNoVG9CdWZmZXIoaW5wdXQsIGN1cnNvck9mZnNldCwgcGFzdGVkQ29udGVudHMpXG4gICAgY29uc3QgbmV3SW5wdXQgPVxuICAgICAgaW5wdXQuc2xpY2UoMCwgY3Vyc29yT2Zmc2V0KSArICdcXG4nICsgaW5wdXQuc2xpY2UoY3Vyc29yT2Zmc2V0KVxuICAgIHRyYWNrQW5kU2V0SW5wdXQobmV3SW5wdXQpXG4gICAgc2V0Q3Vyc29yT2Zmc2V0KGN1cnNvck9mZnNldCArIDEpXG4gIH0sIFtcbiAgICBpbnB1dCxcbiAgICBjdXJzb3JPZmZzZXQsXG4gICAgdHJhY2tBbmRTZXRJbnB1dCxcbiAgICBzZXRDdXJzb3JPZmZzZXQsXG4gICAgcHVzaFRvQnVmZmVyLFxuICAgIHBhc3RlZENvbnRlbnRzLFxuICBdKVxuXG4gIC8vIEhhbmRsZXIgZm9yIGNoYXQ6ZXh0ZXJuYWxFZGl0b3IgLSBlZGl0IGluICRFRElUT1JcbiAgY29uc3QgaGFuZGxlRXh0ZXJuYWxFZGl0b3IgPSB1c2VDYWxsYmFjayhhc3luYyAoKSA9PiB7XG4gICAgbG9nRXZlbnQoJ3Rlbmd1X2V4dGVybmFsX2VkaXRvcl91c2VkJywge30pXG4gICAgc2V0SXNFeHRlcm5hbEVkaXRvckFjdGl2ZSh0cnVlKVxuXG4gICAgdHJ5IHtcbiAgICAgIC8vIFBhc3MgcGFzdGVkQ29udGVudHMgdG8gZXhwYW5kIGNvbGxhcHNlZCB0ZXh0IHJlZmVyZW5jZXNcbiAgICAgIGNvbnN0IHJlc3VsdCA9IGF3YWl0IGVkaXRQcm9tcHRJbkVkaXRvcihpbnB1dCwgcGFzdGVkQ29udGVudHMpXG5cbiAgICAgIGlmIChyZXN1bHQuZXJyb3IpIHtcbiAgICAgICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgICAgICBrZXk6ICdleHRlcm5hbC1lZGl0b3ItZXJyb3InLFxuICAgICAgICAgIHRleHQ6IHJlc3VsdC5lcnJvcixcbiAgICAgICAgICBjb2xvcjogJ3dhcm5pbmcnLFxuICAgICAgICAgIHByaW9yaXR5OiAnaGlnaCcsXG4gICAgICAgIH0pXG4gICAgICB9XG5cbiAgICAgIGlmIChyZXN1bHQuY29udGVudCAhPT0gbnVsbCAmJiByZXN1bHQuY29udGVudCAhPT0gaW5wdXQpIHtcbiAgICAgICAgLy8gUHVzaCBjdXJyZW50IHN0YXRlIHRvIGJ1ZmZlciBiZWZvcmUgbWFraW5nIGNoYW5nZXNcbiAgICAgICAgcHVzaFRvQnVmZmVyKGlucHV0LCBjdXJzb3JPZmZzZXQsIHBhc3RlZENvbnRlbnRzKVxuXG4gICAgICAgIHRyYWNrQW5kU2V0SW5wdXQocmVzdWx0LmNvbnRlbnQpXG4gICAgICAgIHNldEN1cnNvck9mZnNldChyZXN1bHQuY29udGVudC5sZW5ndGgpXG4gICAgICB9XG4gICAgfSBjYXRjaCAoZXJyKSB7XG4gICAgICBpZiAoZXJyIGluc3RhbmNlb2YgRXJyb3IpIHtcbiAgICAgICAgbG9nRXJyb3IoZXJyKVxuICAgICAgfVxuICAgICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgICAga2V5OiAnZXh0ZXJuYWwtZWRpdG9yLWVycm9yJyxcbiAgICAgICAgdGV4dDogYEV4dGVybmFsIGVkaXRvciBmYWlsZWQ6ICR7ZXJyb3JNZXNzYWdlKGVycil9YCxcbiAgICAgICAgY29sb3I6ICd3YXJuaW5nJyxcbiAgICAgICAgcHJpb3JpdHk6ICdoaWdoJyxcbiAgICAgIH0pXG4gICAgfSBmaW5hbGx5IHtcbiAgICAgIHNldElzRXh0ZXJuYWxFZGl0b3JBY3RpdmUoZmFsc2UpXG4gICAgfVxuICB9LCBbXG4gICAgaW5wdXQsXG4gICAgY3Vyc29yT2Zmc2V0LFxuICAgIHBhc3RlZENvbnRlbnRzLFxuICAgIHB1c2hUb0J1ZmZlcixcbiAgICB0cmFja0FuZFNldElucHV0LFxuICAgIGFkZE5vdGlmaWNhdGlvbixcbiAgXSlcblxuICAvLyBIYW5kbGVyIGZvciBjaGF0OnN0YXNoIC0gc3Rhc2gvdW5zdGFzaCBwcm9tcHRcbiAgY29uc3QgaGFuZGxlU3Rhc2ggPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgaWYgKGlucHV0LnRyaW0oKSA9PT0gJycgJiYgc3Rhc2hlZFByb21wdCAhPT0gdW5kZWZpbmVkKSB7XG4gICAgICAvLyBQb3Agc3Rhc2ggd2hlbiBpbnB1dCBpcyBlbXB0eVxuICAgICAgdHJhY2tBbmRTZXRJbnB1dChzdGFzaGVkUHJvbXB0LnRleHQpXG4gICAgICBzZXRDdXJzb3JPZmZzZXQoc3Rhc2hlZFByb21wdC5jdXJzb3JPZmZzZXQpXG4gICAgICBzZXRQYXN0ZWRDb250ZW50cyhzdGFzaGVkUHJvbXB0LnBhc3RlZENvbnRlbnRzKVxuICAgICAgc2V0U3Rhc2hlZFByb21wdCh1bmRlZmluZWQpXG4gICAgfSBlbHNlIGlmIChpbnB1dC50cmltKCkgIT09ICcnKSB7XG4gICAgICAvLyBQdXNoIHRvIHN0YXNoIChzYXZlIHRleHQsIGN1cnNvciBwb3NpdGlvbiwgYW5kIHBhc3RlZCBjb250ZW50cylcbiAgICAgIHNldFN0YXNoZWRQcm9tcHQoeyB0ZXh0OiBpbnB1dCwgY3Vyc29yT2Zmc2V0LCBwYXN0ZWRDb250ZW50cyB9KVxuICAgICAgdHJhY2tBbmRTZXRJbnB1dCgnJylcbiAgICAgIHNldEN1cnNvck9mZnNldCgwKVxuICAgICAgc2V0UGFzdGVkQ29udGVudHMoe30pXG4gICAgICAvLyBUcmFjayB1c2FnZSBmb3IgL2Rpc2NvdmVyIGFuZCBzdG9wIHNob3dpbmcgaGludFxuICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjID0+IHtcbiAgICAgICAgaWYgKGMuaGFzVXNlZFN0YXNoKSByZXR1cm4gY1xuICAgICAgICByZXR1cm4geyAuLi5jLCBoYXNVc2VkU3Rhc2g6IHRydWUgfVxuICAgICAgfSlcbiAgICB9XG4gIH0sIFtcbiAgICBpbnB1dCxcbiAgICBjdXJzb3JPZmZzZXQsXG4gICAgc3Rhc2hlZFByb21wdCxcbiAgICB0cmFja0FuZFNldElucHV0LFxuICAgIHNldFN0YXNoZWRQcm9tcHQsXG4gICAgcGFzdGVkQ29udGVudHMsXG4gICAgc2V0UGFzdGVkQ29udGVudHMsXG4gIF0pXG5cbiAgLy8gSGFuZGxlciBmb3IgY2hhdDptb2RlbFBpY2tlciAtIHRvZ2dsZSBtb2RlbCBwaWNrZXJcbiAgY29uc3QgaGFuZGxlTW9kZWxQaWNrZXIgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgaWYgKCFtb2RlbENvbW1hbmQuaXNFbmFibGVkKCkpIHJldHVyblxuICAgIHNldFNob3dNb2RlbFBpY2tlcihwcmV2ID0+ICFwcmV2KVxuICAgIGlmIChoZWxwT3Blbikge1xuICAgICAgc2V0SGVscE9wZW4oZmFsc2UpXG4gICAgfVxuICB9LCBbaGVscE9wZW5dKVxuXG4gIC8vIEhhbmRsZXIgZm9yIGNoYXQ6ZmFzdE1vZGUgLSB0b2dnbGUgZmFzdCBtb2RlIHBpY2tlclxuICBjb25zdCBoYW5kbGVGYXN0TW9kZVBpY2tlciA9IHVzZUNhbGxiYWNrKCgpID0+IHtcbiAgICBzZXRTaG93RmFzdE1vZGVQaWNrZXIocHJldiA9PiAhcHJldilcbiAgICBpZiAoaGVscE9wZW4pIHtcbiAgICAgIHNldEhlbHBPcGVuKGZhbHNlKVxuICAgIH1cbiAgfSwgW2hlbHBPcGVuXSlcblxuICAvLyBIYW5kbGVyIGZvciBjaGF0OnRoaW5raW5nVG9nZ2xlIC0gdG9nZ2xlIHRoaW5raW5nIG1vZGVcbiAgY29uc3QgaGFuZGxlVGhpbmtpbmdUb2dnbGUgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgc2V0U2hvd1RoaW5raW5nVG9nZ2xlKHByZXYgPT4gIXByZXYpXG4gICAgaWYgKGhlbHBPcGVuKSB7XG4gICAgICBzZXRIZWxwT3BlbihmYWxzZSlcbiAgICB9XG4gIH0sIFtoZWxwT3Blbl0pXG5cbiAgLy8gSGFuZGxlciBmb3IgY2hhdDpjeWNsZU1vZGUgLSBjeWNsZSB0aHJvdWdoIHBlcm1pc3Npb24gbW9kZXNcbiAgY29uc3QgaGFuZGxlQ3ljbGVNb2RlID0gdXNlQ2FsbGJhY2soKCkgPT4ge1xuICAgIC8vIFdoZW4gdmlld2luZyBhIHRlYW1tYXRlLCBjeWNsZSB0aGVpciBtb2RlIGluc3RlYWQgb2YgdGhlIGxlYWRlcidzXG4gICAgaWYgKGlzQWdlbnRTd2FybXNFbmFibGVkKCkgJiYgdmlld2VkVGVhbW1hdGUgJiYgdmlld2luZ0FnZW50VGFza0lkKSB7XG4gICAgICBjb25zdCB0ZWFtbWF0ZUNvbnRleHQ6IFRvb2xQZXJtaXNzaW9uQ29udGV4dCA9IHtcbiAgICAgICAgLi4udG9vbFBlcm1pc3Npb25Db250ZXh0LFxuICAgICAgICBtb2RlOiB2aWV3ZWRUZWFtbWF0ZS5wZXJtaXNzaW9uTW9kZSxcbiAgICAgIH1cbiAgICAgIC8vIFBhc3MgdW5kZWZpbmVkIGZvciB0ZWFtQ29udGV4dCAodW51c2VkIGJ1dCBrZXB0IGZvciBBUEkgY29tcGF0aWJpbGl0eSlcbiAgICAgIGNvbnN0IG5leHRNb2RlID0gZ2V0TmV4dFBlcm1pc3Npb25Nb2RlKHRlYW1tYXRlQ29udGV4dCwgdW5kZWZpbmVkKVxuXG4gICAgICBsb2dFdmVudCgndGVuZ3VfbW9kZV9jeWNsZScsIHtcbiAgICAgICAgdG86IG5leHRNb2RlIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICB9KVxuXG4gICAgICBjb25zdCB0ZWFtbWF0ZVRhc2tJZCA9IHZpZXdpbmdBZ2VudFRhc2tJZFxuICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiB7XG4gICAgICAgIGNvbnN0IHRhc2sgPSBwcmV2LnRhc2tzW3RlYW1tYXRlVGFza0lkXVxuICAgICAgICBpZiAoIXRhc2sgfHwgdGFzay50eXBlICE9PSAnaW5fcHJvY2Vzc190ZWFtbWF0ZScpIHtcbiAgICAgICAgICByZXR1cm4gcHJldlxuICAgICAgICB9XG4gICAgICAgIGlmICh0YXNrLnBlcm1pc3Npb25Nb2RlID09PSBuZXh0TW9kZSkge1xuICAgICAgICAgIHJldHVybiBwcmV2XG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuIHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIHRhc2tzOiB7XG4gICAgICAgICAgICAuLi5wcmV2LnRhc2tzLFxuICAgICAgICAgICAgW3RlYW1tYXRlVGFza0lkXToge1xuICAgICAgICAgICAgICAuLi50YXNrLFxuICAgICAgICAgICAgICBwZXJtaXNzaW9uTW9kZTogbmV4dE1vZGUsXG4gICAgICAgICAgICB9LFxuICAgICAgICAgIH0sXG4gICAgICAgIH1cbiAgICAgIH0pXG5cbiAgICAgIGlmIChoZWxwT3Blbikge1xuICAgICAgICBzZXRIZWxwT3BlbihmYWxzZSlcbiAgICAgIH1cbiAgICAgIHJldHVyblxuICAgIH1cblxuICAgIC8vIENvbXB1dGUgdGhlIG5leHQgbW9kZSB3aXRob3V0IHRyaWdnZXJpbmcgc2lkZSBlZmZlY3RzIGZpcnN0XG4gICAgbG9nRm9yRGVidWdnaW5nKFxuICAgICAgYFthdXRvLW1vZGVdIGhhbmRsZUN5Y2xlTW9kZTogY3VycmVudE1vZGU9JHt0b29sUGVybWlzc2lvbkNvbnRleHQubW9kZX0gaXNBdXRvTW9kZUF2YWlsYWJsZT0ke3Rvb2xQZXJtaXNzaW9uQ29udGV4dC5pc0F1dG9Nb2RlQXZhaWxhYmxlfSBzaG93QXV0b01vZGVPcHRJbj0ke3Nob3dBdXRvTW9kZU9wdElufSB0aW1lb3V0UGVuZGluZz0keyEhYXV0b01vZGVPcHRJblRpbWVvdXRSZWYuY3VycmVudH1gLFxuICAgIClcbiAgICBjb25zdCBuZXh0TW9kZSA9IGdldE5leHRQZXJtaXNzaW9uTW9kZSh0b29sUGVybWlzc2lvbkNvbnRleHQsIHRlYW1Db250ZXh0KVxuXG4gICAgLy8gQ2hlY2sgaWYgdXNlciBpcyBlbnRlcmluZyBhdXRvIG1vZGUgZm9yIHRoZSBmaXJzdCB0aW1lLiBHYXRlZCBvbiB0aGVcbiAgICAvLyBwZXJzaXN0ZW50IHNldHRpbmdzIGZsYWcgKGhhc0F1dG9Nb2RlT3B0SW4pIHJhdGhlciB0aGFuIHRoZSBicm9hZGVyXG4gICAgLy8gaGFzQXV0b01vZGVPcHRJbkFueVNvdXJjZSBzbyB0aGF0IC0tZW5hYmxlLWF1dG8tbW9kZSB1c2VycyBzdGlsbCBzZWVcbiAgICAvLyB0aGUgd2FybmluZyBkaWFsb2cgb25jZSDigJQgdGhlIENMSSBmbGFnIHNob3VsZCBncmFudCBjYXJvdXNlbCBhY2Nlc3MsXG4gICAgLy8gbm90IGJ5cGFzcyB0aGUgc2FmZXR5IHRleHQuXG4gICAgbGV0IGlzRW50ZXJpbmdBdXRvTW9kZUZpcnN0VGltZSA9IGZhbHNlXG4gICAgaWYgKGZlYXR1cmUoJ1RSQU5TQ1JJUFRfQ0xBU1NJRklFUicpKSB7XG4gICAgICBpc0VudGVyaW5nQXV0b01vZGVGaXJzdFRpbWUgPVxuICAgICAgICBuZXh0TW9kZSA9PT0gJ2F1dG8nICYmXG4gICAgICAgIHRvb2xQZXJtaXNzaW9uQ29udGV4dC5tb2RlICE9PSAnYXV0bycgJiZcbiAgICAgICAgIWhhc0F1dG9Nb2RlT3B0SW4oKSAmJlxuICAgICAgICAhdmlld2luZ0FnZW50VGFza0lkIC8vIE9ubHkgc2hvdyBmb3IgcHJpbWFyeSBhZ2VudCwgbm90IHN1YmFnZW50c1xuICAgIH1cblxuICAgIGlmIChmZWF0dXJlKCdUUkFOU0NSSVBUX0NMQVNTSUZJRVInKSkge1xuICAgICAgaWYgKGlzRW50ZXJpbmdBdXRvTW9kZUZpcnN0VGltZSkge1xuICAgICAgICAvLyBTdG9yZSBwcmV2aW91cyBtb2RlIHNvIHdlIGNhbiByZXZlcnQgaWYgdXNlciBkZWNsaW5lc1xuICAgICAgICBzZXRQcmV2aW91c01vZGVCZWZvcmVBdXRvKHRvb2xQZXJtaXNzaW9uQ29udGV4dC5tb2RlKVxuXG4gICAgICAgIC8vIE9ubHkgdXBkYXRlIHRoZSBVSSBtb2RlIGxhYmVsIOKAlCBkbyBOT1QgY2FsbCB0cmFuc2l0aW9uUGVybWlzc2lvbk1vZGVcbiAgICAgICAgLy8gb3IgY3ljbGVQZXJtaXNzaW9uTW9kZSB5ZXQ7IHdlIGhhdmVuJ3QgY29uZmlybWVkIHdpdGggdGhlIHVzZXIuXG4gICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIHRvb2xQZXJtaXNzaW9uQ29udGV4dDoge1xuICAgICAgICAgICAgLi4ucHJldi50b29sUGVybWlzc2lvbkNvbnRleHQsXG4gICAgICAgICAgICBtb2RlOiAnYXV0bycsXG4gICAgICAgICAgfSxcbiAgICAgICAgfSkpXG4gICAgICAgIHNldFRvb2xQZXJtaXNzaW9uQ29udGV4dCh7XG4gICAgICAgICAgLi4udG9vbFBlcm1pc3Npb25Db250ZXh0LFxuICAgICAgICAgIG1vZGU6ICdhdXRvJyxcbiAgICAgICAgfSlcblxuICAgICAgICAvLyBTaG93IG9wdC1pbiBkaWFsb2cgYWZ0ZXIgNDAwbXMgZGVib3VuY2VcbiAgICAgICAgaWYgKGF1dG9Nb2RlT3B0SW5UaW1lb3V0UmVmLmN1cnJlbnQpIHtcbiAgICAgICAgICBjbGVhclRpbWVvdXQoYXV0b01vZGVPcHRJblRpbWVvdXRSZWYuY3VycmVudClcbiAgICAgICAgfVxuICAgICAgICBhdXRvTW9kZU9wdEluVGltZW91dFJlZi5jdXJyZW50ID0gc2V0VGltZW91dChcbiAgICAgICAgICAoc2V0U2hvd0F1dG9Nb2RlT3B0SW4sIGF1dG9Nb2RlT3B0SW5UaW1lb3V0UmVmKSA9PiB7XG4gICAgICAgICAgICBzZXRTaG93QXV0b01vZGVPcHRJbih0cnVlKVxuICAgICAgICAgICAgYXV0b01vZGVPcHRJblRpbWVvdXRSZWYuY3VycmVudCA9IG51bGxcbiAgICAgICAgICB9LFxuICAgICAgICAgIDQwMCxcbiAgICAgICAgICBzZXRTaG93QXV0b01vZGVPcHRJbixcbiAgICAgICAgICBhdXRvTW9kZU9wdEluVGltZW91dFJlZixcbiAgICAgICAgKVxuXG4gICAgICAgIGlmIChoZWxwT3Blbikge1xuICAgICAgICAgIHNldEhlbHBPcGVuKGZhbHNlKVxuICAgICAgICB9XG4gICAgICAgIHJldHVyblxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIERpc21pc3MgYXV0byBtb2RlIG9wdC1pbiBkaWFsb2cgaWYgc2hvd2luZyBvciBwZW5kaW5nICh1c2VyIGlzIGN5Y2xpbmcgYXdheSkuXG4gICAgLy8gRG8gTk9UIHJldmVydCB0byBwcmV2aW91c01vZGVCZWZvcmVBdXRvIGhlcmUg4oCUIHNoaWZ0K3RhYiBtZWFucyBcImFkdmFuY2UgdGhlXG4gICAgLy8gY2Fyb3VzZWxcIiwgbm90IFwiZGVjbGluZVwiLiBSZXZlcnRpbmcgY2F1c2VzIGEgcGluZy1wb25nIGxvb3A6IGF1dG8gcmV2ZXJ0cyB0b1xuICAgIC8vIHRoZSBwcmlvciBtb2RlLCB3aG9zZSBuZXh0IG1vZGUgaXMgYXV0byBhZ2FpbiwgZm9yZXZlci5cbiAgICAvLyBUaGUgZGlhbG9nJ3Mgb3duIGRlY2xpbmUgYnV0dG9uIChoYW5kbGVBdXRvTW9kZU9wdEluRGVjbGluZSkgaGFuZGxlcyByZXZlcnQuXG4gICAgaWYgKGZlYXR1cmUoJ1RSQU5TQ1JJUFRfQ0xBU1NJRklFUicpKSB7XG4gICAgICBpZiAoc2hvd0F1dG9Nb2RlT3B0SW4gfHwgYXV0b01vZGVPcHRJblRpbWVvdXRSZWYuY3VycmVudCkge1xuICAgICAgICBpZiAoc2hvd0F1dG9Nb2RlT3B0SW4pIHtcbiAgICAgICAgICBsb2dFdmVudCgndGVuZ3VfYXV0b19tb2RlX29wdF9pbl9kaWFsb2dfZGVjbGluZScsIHt9KVxuICAgICAgICB9XG4gICAgICAgIHNldFNob3dBdXRvTW9kZU9wdEluKGZhbHNlKVxuICAgICAgICBpZiAoYXV0b01vZGVPcHRJblRpbWVvdXRSZWYuY3VycmVudCkge1xuICAgICAgICAgIGNsZWFyVGltZW91dChhdXRvTW9kZU9wdEluVGltZW91dFJlZi5jdXJyZW50KVxuICAgICAgICAgIGF1dG9Nb2RlT3B0SW5UaW1lb3V0UmVmLmN1cnJlbnQgPSBudWxsXG4gICAgICAgIH1cbiAgICAgICAgc2V0UHJldmlvdXNNb2RlQmVmb3JlQXV0byhudWxsKVxuICAgICAgICAvLyBGYWxsIHRocm91Z2gg4oCUIG1vZGUgaXMgJ2F1dG8nLCBjeWNsZVBlcm1pc3Npb25Nb2RlIGJlbG93IGdvZXMgdG8gJ2RlZmF1bHQnLlxuICAgICAgfVxuICAgIH1cblxuICAgIC8vIE5vdyB0aGF0IHdlIGtub3cgdGhpcyBpcyBOT1QgdGhlIGZpcnN0LXRpbWUgYXV0byBtb2RlIHBhdGgsXG4gICAgLy8gY2FsbCBjeWNsZVBlcm1pc3Npb25Nb2RlIHRvIGFwcGx5IHNpZGUgZWZmZWN0cyAoZS5nLiBzdHJpcFxuICAgIC8vIGRhbmdlcm91cyBwZXJtaXNzaW9ucywgYWN0aXZhdGUgY2xhc3NpZmllcilcbiAgICBjb25zdCB7IGNvbnRleHQ6IHByZXBhcmVkQ29udGV4dCB9ID0gY3ljbGVQZXJtaXNzaW9uTW9kZShcbiAgICAgIHRvb2xQZXJtaXNzaW9uQ29udGV4dCxcbiAgICAgIHRlYW1Db250ZXh0LFxuICAgIClcblxuICAgIGxvZ0V2ZW50KCd0ZW5ndV9tb2RlX2N5Y2xlJywge1xuICAgICAgdG86IG5leHRNb2RlIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgfSlcblxuICAgIC8vIFRyYWNrIHdoZW4gdXNlciBlbnRlcnMgcGxhbiBtb2RlXG4gICAgaWYgKG5leHRNb2RlID09PSAncGxhbicpIHtcbiAgICAgIHNhdmVHbG9iYWxDb25maWcoY3VycmVudCA9PiAoe1xuICAgICAgICAuLi5jdXJyZW50LFxuICAgICAgICBsYXN0UGxhbk1vZGVVc2U6IERhdGUubm93KCksXG4gICAgICB9KSlcbiAgICB9XG5cbiAgICAvLyBTZXQgdGhlIG1vZGUgdmlhIHNldEFwcFN0YXRlIGRpcmVjdGx5IGJlY2F1c2Ugc2V0VG9vbFBlcm1pc3Npb25Db250ZXh0XG4gICAgLy8gaW50ZW50aW9uYWxseSBwcmVzZXJ2ZXMgdGhlIGV4aXN0aW5nIG1vZGUgKHRvIHByZXZlbnQgY29vcmRpbmF0b3IgbW9kZVxuICAgIC8vIGNvcnJ1cHRpb24gZnJvbSB3b3JrZXJzKS4gVGhlbiBjYWxsIHNldFRvb2xQZXJtaXNzaW9uQ29udGV4dCB0byB0cmlnZ2VyXG4gICAgLy8gcmVjaGVjayBvZiBxdWV1ZWQgcGVybWlzc2lvbiBwcm9tcHRzLlxuICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgIC4uLnByZXYsXG4gICAgICB0b29sUGVybWlzc2lvbkNvbnRleHQ6IHtcbiAgICAgICAgLi4ucHJlcGFyZWRDb250ZXh0LFxuICAgICAgICBtb2RlOiBuZXh0TW9kZSxcbiAgICAgIH0sXG4gICAgfSkpXG4gICAgc2V0VG9vbFBlcm1pc3Npb25Db250ZXh0KHtcbiAgICAgIC4uLnByZXBhcmVkQ29udGV4dCxcbiAgICAgIG1vZGU6IG5leHRNb2RlLFxuICAgIH0pXG5cbiAgICAvLyBJZiB0aGlzIGlzIGEgdGVhbW1hdGUsIHVwZGF0ZSBjb25maWcuanNvbiBzbyB0ZWFtIGxlYWQgc2VlcyB0aGUgY2hhbmdlXG4gICAgc3luY1RlYW1tYXRlTW9kZShuZXh0TW9kZSwgdGVhbUNvbnRleHQ/LnRlYW1OYW1lKVxuXG4gICAgLy8gQ2xvc2UgaGVscCB0aXBzIGlmIHRoZXkncmUgb3BlbiB3aGVuIG1vZGUgaXMgY3ljbGVkXG4gICAgaWYgKGhlbHBPcGVuKSB7XG4gICAgICBzZXRIZWxwT3BlbihmYWxzZSlcbiAgICB9XG4gIH0sIFtcbiAgICB0b29sUGVybWlzc2lvbkNvbnRleHQsXG4gICAgdGVhbUNvbnRleHQsXG4gICAgdmlld2luZ0FnZW50VGFza0lkLFxuICAgIHZpZXdlZFRlYW1tYXRlLFxuICAgIHNldEFwcFN0YXRlLFxuICAgIHNldFRvb2xQZXJtaXNzaW9uQ29udGV4dCxcbiAgICBoZWxwT3BlbixcbiAgICBzaG93QXV0b01vZGVPcHRJbixcbiAgXSlcblxuICAvLyBIYW5kbGVyIGZvciBhdXRvIG1vZGUgb3B0LWluIGRpYWxvZyBhY2NlcHRhbmNlXG4gIGNvbnN0IGhhbmRsZUF1dG9Nb2RlT3B0SW5BY2NlcHQgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgaWYgKGZlYXR1cmUoJ1RSQU5TQ1JJUFRfQ0xBU1NJRklFUicpKSB7XG4gICAgICBzZXRTaG93QXV0b01vZGVPcHRJbihmYWxzZSlcbiAgICAgIHNldFByZXZpb3VzTW9kZUJlZm9yZUF1dG8obnVsbClcblxuICAgICAgLy8gTm93IHRoYXQgdGhlIHVzZXIgYWNjZXB0ZWQsIGFwcGx5IHRoZSBmdWxsIHRyYW5zaXRpb246IGFjdGl2YXRlIHRoZVxuICAgICAgLy8gYXV0byBtb2RlIGJhY2tlbmQgKGNsYXNzaWZpZXIsIGJldGEgaGVhZGVycykgYW5kIHN0cmlwIGRhbmdlcm91c1xuICAgICAgLy8gcGVybWlzc2lvbnMgKGUuZy4gQmFzaCgqKSBhbHdheXMtYWxsb3cgcnVsZXMpLlxuICAgICAgY29uc3Qgc3RyaXBwZWRDb250ZXh0ID0gdHJhbnNpdGlvblBlcm1pc3Npb25Nb2RlKFxuICAgICAgICBwcmV2aW91c01vZGVCZWZvcmVBdXRvID8/IHRvb2xQZXJtaXNzaW9uQ29udGV4dC5tb2RlLFxuICAgICAgICAnYXV0bycsXG4gICAgICAgIHRvb2xQZXJtaXNzaW9uQ29udGV4dCxcbiAgICAgIClcbiAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgICAgLi4ucHJldixcbiAgICAgICAgdG9vbFBlcm1pc3Npb25Db250ZXh0OiB7XG4gICAgICAgICAgLi4uc3RyaXBwZWRDb250ZXh0LFxuICAgICAgICAgIG1vZGU6ICdhdXRvJyxcbiAgICAgICAgfSxcbiAgICAgIH0pKVxuICAgICAgc2V0VG9vbFBlcm1pc3Npb25Db250ZXh0KHtcbiAgICAgICAgLi4uc3RyaXBwZWRDb250ZXh0LFxuICAgICAgICBtb2RlOiAnYXV0bycsXG4gICAgICB9KVxuXG4gICAgICAvLyBDbG9zZSBoZWxwIHRpcHMgaWYgdGhleSdyZSBvcGVuIHdoZW4gYXV0byBtb2RlIGlzIGVuYWJsZWRcbiAgICAgIGlmIChoZWxwT3Blbikge1xuICAgICAgICBzZXRIZWxwT3BlbihmYWxzZSlcbiAgICAgIH1cbiAgICB9XG4gIH0sIFtcbiAgICBoZWxwT3BlbixcbiAgICBzZXRIZWxwT3BlbixcbiAgICBwcmV2aW91c01vZGVCZWZvcmVBdXRvLFxuICAgIHRvb2xQZXJtaXNzaW9uQ29udGV4dCxcbiAgICBzZXRBcHBTdGF0ZSxcbiAgICBzZXRUb29sUGVybWlzc2lvbkNvbnRleHQsXG4gIF0pXG5cbiAgLy8gSGFuZGxlciBmb3IgYXV0byBtb2RlIG9wdC1pbiBkaWFsb2cgZGVjbGluZVxuICBjb25zdCBoYW5kbGVBdXRvTW9kZU9wdEluRGVjbGluZSA9IHVzZUNhbGxiYWNrKCgpID0+IHtcbiAgICBpZiAoZmVhdHVyZSgnVFJBTlNDUklQVF9DTEFTU0lGSUVSJykpIHtcbiAgICAgIGxvZ0ZvckRlYnVnZ2luZyhcbiAgICAgICAgYFthdXRvLW1vZGVdIGhhbmRsZUF1dG9Nb2RlT3B0SW5EZWNsaW5lOiByZXZlcnRpbmcgdG8gJHtwcmV2aW91c01vZGVCZWZvcmVBdXRvfSwgc2V0dGluZyBpc0F1dG9Nb2RlQXZhaWxhYmxlPWZhbHNlYCxcbiAgICAgIClcbiAgICAgIHNldFNob3dBdXRvTW9kZU9wdEluKGZhbHNlKVxuICAgICAgaWYgKGF1dG9Nb2RlT3B0SW5UaW1lb3V0UmVmLmN1cnJlbnQpIHtcbiAgICAgICAgY2xlYXJUaW1lb3V0KGF1dG9Nb2RlT3B0SW5UaW1lb3V0UmVmLmN1cnJlbnQpXG4gICAgICAgIGF1dG9Nb2RlT3B0SW5UaW1lb3V0UmVmLmN1cnJlbnQgPSBudWxsXG4gICAgICB9XG5cbiAgICAgIC8vIFJldmVydCB0byBwcmV2aW91cyBtb2RlIGFuZCByZW1vdmUgYXV0byBmcm9tIHRoZSBjYXJvdXNlbFxuICAgICAgLy8gZm9yIHRoZSByZXN0IG9mIHRoaXMgc2Vzc2lvblxuICAgICAgaWYgKHByZXZpb3VzTW9kZUJlZm9yZUF1dG8pIHtcbiAgICAgICAgc2V0QXV0b01vZGVBY3RpdmUoZmFsc2UpXG4gICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIHRvb2xQZXJtaXNzaW9uQ29udGV4dDoge1xuICAgICAgICAgICAgLi4ucHJldi50b29sUGVybWlzc2lvbkNvbnRleHQsXG4gICAgICAgICAgICBtb2RlOiBwcmV2aW91c01vZGVCZWZvcmVBdXRvLFxuICAgICAgICAgICAgaXNBdXRvTW9kZUF2YWlsYWJsZTogZmFsc2UsXG4gICAgICAgICAgfSxcbiAgICAgICAgfSkpXG4gICAgICAgIHNldFRvb2xQZXJtaXNzaW9uQ29udGV4dCh7XG4gICAgICAgICAgLi4udG9vbFBlcm1pc3Npb25Db250ZXh0LFxuICAgICAgICAgIG1vZGU6IHByZXZpb3VzTW9kZUJlZm9yZUF1dG8sXG4gICAgICAgICAgaXNBdXRvTW9kZUF2YWlsYWJsZTogZmFsc2UsXG4gICAgICAgIH0pXG4gICAgICAgIHNldFByZXZpb3VzTW9kZUJlZm9yZUF1dG8obnVsbClcbiAgICAgIH1cbiAgICB9XG4gIH0sIFtcbiAgICBwcmV2aW91c01vZGVCZWZvcmVBdXRvLFxuICAgIHRvb2xQZXJtaXNzaW9uQ29udGV4dCxcbiAgICBzZXRBcHBTdGF0ZSxcbiAgICBzZXRUb29sUGVybWlzc2lvbkNvbnRleHQsXG4gIF0pXG5cbiAgLy8gSGFuZGxlciBmb3IgY2hhdDppbWFnZVBhc3RlIC0gcGFzdGUgaW1hZ2UgZnJvbSBjbGlwYm9hcmRcbiAgY29uc3QgaGFuZGxlSW1hZ2VQYXN0ZSA9IHVzZUNhbGxiYWNrKCgpID0+IHtcbiAgICB2b2lkIGdldEltYWdlRnJvbUNsaXBib2FyZCgpLnRoZW4oaW1hZ2VEYXRhID0+IHtcbiAgICAgIGlmIChpbWFnZURhdGEpIHtcbiAgICAgICAgb25JbWFnZVBhc3RlKGltYWdlRGF0YS5iYXNlNjQsIGltYWdlRGF0YS5tZWRpYVR5cGUpXG4gICAgICB9IGVsc2Uge1xuICAgICAgICBjb25zdCBzaG9ydGN1dERpc3BsYXkgPSBnZXRTaG9ydGN1dERpc3BsYXkoXG4gICAgICAgICAgJ2NoYXQ6aW1hZ2VQYXN0ZScsXG4gICAgICAgICAgJ0NoYXQnLFxuICAgICAgICAgICdjdHJsK3YnLFxuICAgICAgICApXG4gICAgICAgIGNvbnN0IG1lc3NhZ2UgPSBlbnYuaXNTU0goKVxuICAgICAgICAgID8gXCJObyBpbWFnZSBmb3VuZCBpbiBjbGlwYm9hcmQuIFlvdSdyZSBTU0gnZDsgdHJ5IHNjcD9cIlxuICAgICAgICAgIDogYE5vIGltYWdlIGZvdW5kIGluIGNsaXBib2FyZC4gVXNlICR7c2hvcnRjdXREaXNwbGF5fSB0byBwYXN0ZSBpbWFnZXMuYFxuICAgICAgICBhZGROb3RpZmljYXRpb24oe1xuICAgICAgICAgIGtleTogJ25vLWltYWdlLWluLWNsaXBib2FyZCcsXG4gICAgICAgICAgdGV4dDogbWVzc2FnZSxcbiAgICAgICAgICBwcmlvcml0eTogJ2ltbWVkaWF0ZScsXG4gICAgICAgICAgdGltZW91dE1zOiAxMDAwLFxuICAgICAgICB9KVxuICAgICAgfVxuICAgIH0pXG4gIH0sIFthZGROb3RpZmljYXRpb24sIG9uSW1hZ2VQYXN0ZV0pXG5cbiAgLy8gUmVnaXN0ZXIgY2hhdDpzdWJtaXQgaGFuZGxlciBkaXJlY3RseSBpbiB0aGUgaGFuZGxlciByZWdpc3RyeSAobm90IHZpYVxuICAvLyB1c2VLZXliaW5kaW5ncykgc28gdGhhdCBvbmx5IHRoZSBDaG9yZEludGVyY2VwdG9yIGNhbiBpbnZva2UgaXQgZm9yIGNob3JkXG4gIC8vIGNvbXBsZXRpb25zIChlLmcuLCBcImN0cmwrZSBzXCIpLiBUaGUgZGVmYXVsdCBFbnRlciBiaW5kaW5nIGZvciBzdWJtaXQgaXNcbiAgLy8gaGFuZGxlZCBieSBUZXh0SW5wdXQgZGlyZWN0bHkgKHZpYSBvblN1Ym1pdCBwcm9wKSBhbmQgdXNlVHlwZWFoZWFkIChmb3JcbiAgLy8gYXV0b2NvbXBsZXRlIGFjY2VwdGFuY2UpLiBVc2luZyB1c2VLZXliaW5kaW5ncyB3b3VsZCBjYXVzZVxuICAvLyBzdG9wSW1tZWRpYXRlUHJvcGFnYXRpb24gb24gRW50ZXIsIGJsb2NraW5nIGF1dG9jb21wbGV0ZSBmcm9tIHNlZWluZyB0aGUga2V5LlxuICBjb25zdCBrZXliaW5kaW5nQ29udGV4dCA9IHVzZU9wdGlvbmFsS2V5YmluZGluZ0NvbnRleHQoKVxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGlmICgha2V5YmluZGluZ0NvbnRleHQgfHwgaXNNb2RhbE92ZXJsYXlBY3RpdmUpIHJldHVyblxuICAgIHJldHVybiBrZXliaW5kaW5nQ29udGV4dC5yZWdpc3RlckhhbmRsZXIoe1xuICAgICAgYWN0aW9uOiAnY2hhdDpzdWJtaXQnLFxuICAgICAgY29udGV4dDogJ0NoYXQnLFxuICAgICAgaGFuZGxlcjogKCkgPT4ge1xuICAgICAgICB2b2lkIG9uU3VibWl0KGlucHV0KVxuICAgICAgfSxcbiAgICB9KVxuICB9LCBba2V5YmluZGluZ0NvbnRleHQsIGlzTW9kYWxPdmVybGF5QWN0aXZlLCBvblN1Ym1pdCwgaW5wdXRdKVxuXG4gIC8vIENoYXQgY29udGV4dCBrZXliaW5kaW5ncyBmb3IgZWRpdGluZyBzaG9ydGN1dHNcbiAgLy8gTm90ZTogaGlzdG9yeTpwcmV2aW91cy9oaXN0b3J5Om5leHQgYXJlIE5PVCBoYW5kbGVkIGhlcmUuIFRoZXkgYXJlIHBhc3NlZCBhc1xuICAvLyBvbkhpc3RvcnlVcC9vbkhpc3RvcnlEb3duIHByb3BzIHRvIFRleHRJbnB1dCwgc28gdGhhdCB1c2VUZXh0SW5wdXQnc1xuICAvLyB1cE9ySGlzdG9yeVVwL2Rvd25Pckhpc3RvcnlEb3duIGNhbiB0cnkgY3Vyc29yIG1vdmVtZW50IGZpcnN0IGFuZCBvbmx5XG4gIC8vIGZhbGwgdGhyb3VnaCB0byBoaXN0b3J5IHdoZW4gdGhlIGN1cnNvciBjYW4ndCBtb3ZlIGZ1cnRoZXIuXG4gIGNvbnN0IGNoYXRIYW5kbGVycyA9IHVzZU1lbW8oXG4gICAgKCkgPT4gKHtcbiAgICAgICdjaGF0OnVuZG8nOiBoYW5kbGVVbmRvLFxuICAgICAgJ2NoYXQ6bmV3bGluZSc6IGhhbmRsZU5ld2xpbmUsXG4gICAgICAnY2hhdDpleHRlcm5hbEVkaXRvcic6IGhhbmRsZUV4dGVybmFsRWRpdG9yLFxuICAgICAgJ2NoYXQ6c3Rhc2gnOiBoYW5kbGVTdGFzaCxcbiAgICAgICdjaGF0Om1vZGVsUGlja2VyJzogaGFuZGxlTW9kZWxQaWNrZXIsXG4gICAgICAnY2hhdDp0aGlua2luZ1RvZ2dsZSc6IGhhbmRsZVRoaW5raW5nVG9nZ2xlLFxuICAgICAgJ2NoYXQ6Y3ljbGVNb2RlJzogaGFuZGxlQ3ljbGVNb2RlLFxuICAgICAgJ2NoYXQ6aW1hZ2VQYXN0ZSc6IGhhbmRsZUltYWdlUGFzdGUsXG4gICAgfSksXG4gICAgW1xuICAgICAgaGFuZGxlVW5kbyxcbiAgICAgIGhhbmRsZU5ld2xpbmUsXG4gICAgICBoYW5kbGVFeHRlcm5hbEVkaXRvcixcbiAgICAgIGhhbmRsZVN0YXNoLFxuICAgICAgaGFuZGxlTW9kZWxQaWNrZXIsXG4gICAgICBoYW5kbGVUaGlua2luZ1RvZ2dsZSxcbiAgICAgIGhhbmRsZUN5Y2xlTW9kZSxcbiAgICAgIGhhbmRsZUltYWdlUGFzdGUsXG4gICAgXSxcbiAgKVxuXG4gIHVzZUtleWJpbmRpbmdzKGNoYXRIYW5kbGVycywge1xuICAgIGNvbnRleHQ6ICdDaGF0JyxcbiAgICBpc0FjdGl2ZTogIWlzTW9kYWxPdmVybGF5QWN0aXZlLFxuICB9KVxuXG4gIC8vIFNoaWZ0K+KGkSBlbnRlcnMgbWVzc2FnZS1hY3Rpb25zIGN1cnNvci4gU2VwYXJhdGUgaXNBY3RpdmUgc28gY3RybCtyIHNlYXJjaFxuICAvLyBkb2Vzbid0IGxlYXZlIHN0YWxlIGlzU2VhcmNoaW5nSGlzdG9yeSBvbiBjdXJzb3ItZXhpdCByZW1vdW50LlxuICB1c2VLZXliaW5kaW5nKCdjaGF0Om1lc3NhZ2VBY3Rpb25zJywgKCkgPT4gb25NZXNzYWdlQWN0aW9uc0VudGVyPy4oKSwge1xuICAgIGNvbnRleHQ6ICdDaGF0JyxcbiAgICBpc0FjdGl2ZTogIWlzTW9kYWxPdmVybGF5QWN0aXZlICYmICFpc1NlYXJjaGluZ0hpc3RvcnksXG4gIH0pXG5cbiAgLy8gRmFzdCBtb2RlIGtleWJpbmRpbmcgaXMgb25seSBhY3RpdmUgd2hlbiBmYXN0IG1vZGUgaXMgZW5hYmxlZCBhbmQgYXZhaWxhYmxlXG4gIHVzZUtleWJpbmRpbmcoJ2NoYXQ6ZmFzdE1vZGUnLCBoYW5kbGVGYXN0TW9kZVBpY2tlciwge1xuICAgIGNvbnRleHQ6ICdDaGF0JyxcbiAgICBpc0FjdGl2ZTpcbiAgICAgICFpc01vZGFsT3ZlcmxheUFjdGl2ZSAmJiBpc0Zhc3RNb2RlRW5hYmxlZCgpICYmIGlzRmFzdE1vZGVBdmFpbGFibGUoKSxcbiAgfSlcblxuICAvLyBIYW5kbGUgaGVscDpkaXNtaXNzIGtleWJpbmRpbmcgKEVTQyBjbG9zZXMgaGVscCBtZW51KVxuICAvLyBUaGlzIGlzIHJlZ2lzdGVyZWQgc2VwYXJhdGVseSBmcm9tIENoYXQgY29udGV4dCBzbyBpdCBoYXMgcHJpb3JpdHkgb3ZlclxuICAvLyBDYW5jZWxSZXF1ZXN0SGFuZGxlciB3aGVuIGhlbHAgbWVudSBpcyBvcGVuXG4gIHVzZUtleWJpbmRpbmcoXG4gICAgJ2hlbHA6ZGlzbWlzcycsXG4gICAgKCkgPT4ge1xuICAgICAgc2V0SGVscE9wZW4oZmFsc2UpXG4gICAgfSxcbiAgICB7IGNvbnRleHQ6ICdIZWxwJywgaXNBY3RpdmU6IGhlbHBPcGVuIH0sXG4gIClcblxuICAvLyBRdWljayBPcGVuIC8gR2xvYmFsIFNlYXJjaC4gSG9vayBjYWxscyBhcmUgdW5jb25kaXRpb25hbCAoUnVsZXMgb2YgSG9va3MpO1xuICAvLyB0aGUgaGFuZGxlciBib2R5IGlzIGZlYXR1cmUoKS1nYXRlZCBzbyB0aGUgc2V0U3RhdGUgY2FsbHMgYW5kIGNvbXBvbmVudFxuICAvLyByZWZlcmVuY2VzIGdldCB0cmVlLXNoYWtlbiBpbiBleHRlcm5hbCBidWlsZHMuXG4gIGNvbnN0IHF1aWNrU2VhcmNoQWN0aXZlID0gZmVhdHVyZSgnUVVJQ0tfU0VBUkNIJylcbiAgICA/ICFpc01vZGFsT3ZlcmxheUFjdGl2ZVxuICAgIDogZmFsc2VcbiAgdXNlS2V5YmluZGluZyhcbiAgICAnYXBwOnF1aWNrT3BlbicsXG4gICAgKCkgPT4ge1xuICAgICAgaWYgKGZlYXR1cmUoJ1FVSUNLX1NFQVJDSCcpKSB7XG4gICAgICAgIHNldFNob3dRdWlja09wZW4odHJ1ZSlcbiAgICAgICAgc2V0SGVscE9wZW4oZmFsc2UpXG4gICAgICB9XG4gICAgfSxcbiAgICB7IGNvbnRleHQ6ICdHbG9iYWwnLCBpc0FjdGl2ZTogcXVpY2tTZWFyY2hBY3RpdmUgfSxcbiAgKVxuICB1c2VLZXliaW5kaW5nKFxuICAgICdhcHA6Z2xvYmFsU2VhcmNoJyxcbiAgICAoKSA9PiB7XG4gICAgICBpZiAoZmVhdHVyZSgnUVVJQ0tfU0VBUkNIJykpIHtcbiAgICAgICAgc2V0U2hvd0dsb2JhbFNlYXJjaCh0cnVlKVxuICAgICAgICBzZXRIZWxwT3BlbihmYWxzZSlcbiAgICAgIH1cbiAgICB9LFxuICAgIHsgY29udGV4dDogJ0dsb2JhbCcsIGlzQWN0aXZlOiBxdWlja1NlYXJjaEFjdGl2ZSB9LFxuICApXG5cbiAgdXNlS2V5YmluZGluZyhcbiAgICAnaGlzdG9yeTpzZWFyY2gnLFxuICAgICgpID0+IHtcbiAgICAgIGlmIChmZWF0dXJlKCdISVNUT1JZX1BJQ0tFUicpKSB7XG4gICAgICAgIHNldFNob3dIaXN0b3J5UGlja2VyKHRydWUpXG4gICAgICAgIHNldEhlbHBPcGVuKGZhbHNlKVxuICAgICAgfVxuICAgIH0sXG4gICAge1xuICAgICAgY29udGV4dDogJ0dsb2JhbCcsXG4gICAgICBpc0FjdGl2ZTogZmVhdHVyZSgnSElTVE9SWV9QSUNLRVInKSA/ICFpc01vZGFsT3ZlcmxheUFjdGl2ZSA6IGZhbHNlLFxuICAgIH0sXG4gIClcblxuICAvLyBIYW5kbGUgQ3RybCtDIHRvIGFib3J0IHNwZWN1bGF0aW9uIHdoZW4gaWRsZSAobm90IGxvYWRpbmcpXG4gIC8vIENhbmNlbFJlcXVlc3RIYW5kbGVyIG9ubHkgaGFuZGxlcyBDdHJsK0MgZHVyaW5nIGFjdGl2ZSB0YXNrc1xuICB1c2VLZXliaW5kaW5nKFxuICAgICdhcHA6aW50ZXJydXB0JyxcbiAgICAoKSA9PiB7XG4gICAgICBhYm9ydFNwZWN1bGF0aW9uKHNldEFwcFN0YXRlKVxuICAgIH0sXG4gICAge1xuICAgICAgY29udGV4dDogJ0dsb2JhbCcsXG4gICAgICBpc0FjdGl2ZTogIWlzTG9hZGluZyAmJiBzcGVjdWxhdGlvbi5zdGF0dXMgPT09ICdhY3RpdmUnLFxuICAgIH0sXG4gIClcblxuICAvLyBGb290ZXIgaW5kaWNhdG9yIG5hdmlnYXRpb24ga2V5YmluZGluZ3MuIOKGkS/ihpMgbGl2ZSBoZXJlIChub3QgaW5cbiAgLy8gaGFuZGxlSGlzdG9yeVVwL0Rvd24pIGJlY2F1c2UgVGV4dElucHV0IGZvY3VzPWZhbHNlIHdoZW4gYSBwaWxsIGlzXG4gIC8vIHNlbGVjdGVkIOKAlCBpdHMgdXNlSW5wdXQgaXMgaW5hY3RpdmUsIHNvIHRoaXMgaXMgdGhlIG9ubHkgcGF0aC5cbiAgdXNlS2V5YmluZGluZ3MoXG4gICAge1xuICAgICAgJ2Zvb3Rlcjp1cCc6ICgpID0+IHtcbiAgICAgICAgLy8g4oaRIHNjcm9sbHMgd2l0aGluIHRoZSBjb29yZGluYXRvciB0YXNrIGxpc3QgYmVmb3JlIGxlYXZpbmcgdGhlIHBpbGxcbiAgICAgICAgaWYgKFxuICAgICAgICAgIHRhc2tzU2VsZWN0ZWQgJiZcbiAgICAgICAgICBcImV4dGVybmFsXCIgPT09ICdhbnQnICYmXG4gICAgICAgICAgY29vcmRpbmF0b3JUYXNrQ291bnQgPiAwICYmXG4gICAgICAgICAgY29vcmRpbmF0b3JUYXNrSW5kZXggPiBtaW5Db29yZGluYXRvckluZGV4XG4gICAgICAgICkge1xuICAgICAgICAgIHNldENvb3JkaW5hdG9yVGFza0luZGV4KHByZXYgPT4gcHJldiAtIDEpXG4gICAgICAgICAgcmV0dXJuXG4gICAgICAgIH1cbiAgICAgICAgbmF2aWdhdGVGb290ZXIoLTEsIHRydWUpXG4gICAgICB9LFxuICAgICAgJ2Zvb3Rlcjpkb3duJzogKCkgPT4ge1xuICAgICAgICAvLyDihpMgc2Nyb2xscyB3aXRoaW4gdGhlIGNvb3JkaW5hdG9yIHRhc2sgbGlzdCwgbmV2ZXIgbGVhdmVzIHRoZSBwaWxsXG4gICAgICAgIGlmIChcbiAgICAgICAgICB0YXNrc1NlbGVjdGVkICYmXG4gICAgICAgICAgXCJleHRlcm5hbFwiID09PSAnYW50JyAmJlxuICAgICAgICAgIGNvb3JkaW5hdG9yVGFza0NvdW50ID4gMFxuICAgICAgICApIHtcbiAgICAgICAgICBpZiAoY29vcmRpbmF0b3JUYXNrSW5kZXggPCBjb29yZGluYXRvclRhc2tDb3VudCAtIDEpIHtcbiAgICAgICAgICAgIHNldENvb3JkaW5hdG9yVGFza0luZGV4KHByZXYgPT4gcHJldiArIDEpXG4gICAgICAgICAgfVxuICAgICAgICAgIHJldHVyblxuICAgICAgICB9XG4gICAgICAgIGlmICh0YXNrc1NlbGVjdGVkICYmICFpc1RlYW1tYXRlTW9kZSkge1xuICAgICAgICAgIHNldFNob3dCYXNoZXNEaWFsb2codHJ1ZSlcbiAgICAgICAgICBzZWxlY3RGb290ZXJJdGVtKG51bGwpXG4gICAgICAgICAgcmV0dXJuXG4gICAgICAgIH1cbiAgICAgICAgbmF2aWdhdGVGb290ZXIoMSlcbiAgICAgIH0sXG4gICAgICAnZm9vdGVyOm5leHQnOiAoKSA9PiB7XG4gICAgICAgIC8vIFRlYW1tYXRlIG1vZGU6IOKGkC/ihpIgY3ljbGVzIHdpdGhpbiB0aGUgdGVhbSBtZW1iZXIgbGlzdFxuICAgICAgICBpZiAodGFza3NTZWxlY3RlZCAmJiBpc1RlYW1tYXRlTW9kZSkge1xuICAgICAgICAgIGNvbnN0IHRvdGFsQWdlbnRzID0gMSArIGluUHJvY2Vzc1RlYW1tYXRlcy5sZW5ndGhcbiAgICAgICAgICBzZXRUZWFtbWF0ZUZvb3RlckluZGV4KHByZXYgPT4gKHByZXYgKyAxKSAlIHRvdGFsQWdlbnRzKVxuICAgICAgICAgIHJldHVyblxuICAgICAgICB9XG4gICAgICAgIG5hdmlnYXRlRm9vdGVyKDEpXG4gICAgICB9LFxuICAgICAgJ2Zvb3RlcjpwcmV2aW91cyc6ICgpID0+IHtcbiAgICAgICAgaWYgKHRhc2tzU2VsZWN0ZWQgJiYgaXNUZWFtbWF0ZU1vZGUpIHtcbiAgICAgICAgICBjb25zdCB0b3RhbEFnZW50cyA9IDEgKyBpblByb2Nlc3NUZWFtbWF0ZXMubGVuZ3RoXG4gICAgICAgICAgc2V0VGVhbW1hdGVGb290ZXJJbmRleChwcmV2ID0+IChwcmV2IC0gMSArIHRvdGFsQWdlbnRzKSAlIHRvdGFsQWdlbnRzKVxuICAgICAgICAgIHJldHVyblxuICAgICAgICB9XG4gICAgICAgIG5hdmlnYXRlRm9vdGVyKC0xKVxuICAgICAgfSxcbiAgICAgICdmb290ZXI6b3BlblNlbGVjdGVkJzogKCkgPT4ge1xuICAgICAgICBpZiAodmlld1NlbGVjdGlvbk1vZGUgPT09ICdzZWxlY3RpbmctYWdlbnQnKSB7XG4gICAgICAgICAgcmV0dXJuXG4gICAgICAgIH1cbiAgICAgICAgc3dpdGNoIChmb290ZXJJdGVtU2VsZWN0ZWQpIHtcbiAgICAgICAgICBjYXNlICdjb21wYW5pb24nOlxuICAgICAgICAgICAgaWYgKGZlYXR1cmUoJ0JVRERZJykpIHtcbiAgICAgICAgICAgICAgc2VsZWN0Rm9vdGVySXRlbShudWxsKVxuICAgICAgICAgICAgICB2b2lkIG9uU3VibWl0KCcvYnVkZHknKVxuICAgICAgICAgICAgfVxuICAgICAgICAgICAgYnJlYWtcbiAgICAgICAgICBjYXNlICd0YXNrcyc6XG4gICAgICAgICAgICBpZiAoaXNUZWFtbWF0ZU1vZGUpIHtcbiAgICAgICAgICAgICAgLy8gRW50ZXIgc3dpdGNoZXMgdG8gdGhlIHNlbGVjdGVkIGFnZW50J3Mgdmlld1xuICAgICAgICAgICAgICBpZiAodGVhbW1hdGVGb290ZXJJbmRleCA9PT0gMCkge1xuICAgICAgICAgICAgICAgIGV4aXRUZWFtbWF0ZVZpZXcoc2V0QXBwU3RhdGUpXG4gICAgICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICAgICAgY29uc3QgdGVhbW1hdGUgPSBpblByb2Nlc3NUZWFtbWF0ZXNbdGVhbW1hdGVGb290ZXJJbmRleCAtIDFdXG4gICAgICAgICAgICAgICAgaWYgKHRlYW1tYXRlKSBlbnRlclRlYW1tYXRlVmlldyh0ZWFtbWF0ZS5pZCwgc2V0QXBwU3RhdGUpXG4gICAgICAgICAgICAgIH1cbiAgICAgICAgICAgIH0gZWxzZSBpZiAoY29vcmRpbmF0b3JUYXNrSW5kZXggPT09IDAgJiYgY29vcmRpbmF0b3JUYXNrQ291bnQgPiAwKSB7XG4gICAgICAgICAgICAgIGV4aXRUZWFtbWF0ZVZpZXcoc2V0QXBwU3RhdGUpXG4gICAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgICBjb25zdCBzZWxlY3RlZFRhc2tJZCA9XG4gICAgICAgICAgICAgICAgZ2V0VmlzaWJsZUFnZW50VGFza3ModGFza3MpW2Nvb3JkaW5hdG9yVGFza0luZGV4IC0gMV0/LmlkXG4gICAgICAgICAgICAgIGlmIChzZWxlY3RlZFRhc2tJZCkge1xuICAgICAgICAgICAgICAgIGVudGVyVGVhbW1hdGVWaWV3KHNlbGVjdGVkVGFza0lkLCBzZXRBcHBTdGF0ZSlcbiAgICAgICAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICAgICAgICBzZXRTaG93QmFzaGVzRGlhbG9nKHRydWUpXG4gICAgICAgICAgICAgICAgc2VsZWN0Rm9vdGVySXRlbShudWxsKVxuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9XG4gICAgICAgICAgICBicmVha1xuICAgICAgICAgIGNhc2UgJ3RtdXgnOlxuICAgICAgICAgICAgaWYgKFwiZXh0ZXJuYWxcIiA9PT0gJ2FudCcpIHtcbiAgICAgICAgICAgICAgc2V0QXBwU3RhdGUocHJldiA9PlxuICAgICAgICAgICAgICAgIHByZXYudHVuZ3N0ZW5QYW5lbEF1dG9IaWRkZW5cbiAgICAgICAgICAgICAgICAgID8geyAuLi5wcmV2LCB0dW5nc3RlblBhbmVsQXV0b0hpZGRlbjogZmFsc2UgfVxuICAgICAgICAgICAgICAgICAgOiB7XG4gICAgICAgICAgICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgICAgICAgICAgICB0dW5nc3RlblBhbmVsVmlzaWJsZTogIShcbiAgICAgICAgICAgICAgICAgICAgICAgIHByZXYudHVuZ3N0ZW5QYW5lbFZpc2libGUgPz8gdHJ1ZVxuICAgICAgICAgICAgICAgICAgICAgICksXG4gICAgICAgICAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAgIClcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAgIGJyZWFrXG4gICAgICAgICAgY2FzZSAnYmFnZWwnOlxuICAgICAgICAgICAgYnJlYWtcbiAgICAgICAgICBjYXNlICd0ZWFtcyc6XG4gICAgICAgICAgICBzZXRTaG93VGVhbXNEaWFsb2codHJ1ZSlcbiAgICAgICAgICAgIHNlbGVjdEZvb3Rlckl0ZW0obnVsbClcbiAgICAgICAgICAgIGJyZWFrXG4gICAgICAgICAgY2FzZSAnYnJpZGdlJzpcbiAgICAgICAgICAgIHNldFNob3dCcmlkZ2VEaWFsb2codHJ1ZSlcbiAgICAgICAgICAgIHNlbGVjdEZvb3Rlckl0ZW0obnVsbClcbiAgICAgICAgICAgIGJyZWFrXG4gICAgICAgIH1cbiAgICAgIH0sXG4gICAgICAnZm9vdGVyOmNsZWFyU2VsZWN0aW9uJzogKCkgPT4ge1xuICAgICAgICBzZWxlY3RGb290ZXJJdGVtKG51bGwpXG4gICAgICB9LFxuICAgICAgJ2Zvb3RlcjpjbG9zZSc6ICgpID0+IHtcbiAgICAgICAgaWYgKHRhc2tzU2VsZWN0ZWQgJiYgY29vcmRpbmF0b3JUYXNrSW5kZXggPj0gMSkge1xuICAgICAgICAgIGNvbnN0IHRhc2sgPSBnZXRWaXNpYmxlQWdlbnRUYXNrcyh0YXNrcylbY29vcmRpbmF0b3JUYXNrSW5kZXggLSAxXVxuICAgICAgICAgIGlmICghdGFzaykgcmV0dXJuIGZhbHNlXG4gICAgICAgICAgLy8gV2hlbiB0aGUgc2VsZWN0ZWQgcm93IElTIHRoZSB2aWV3ZWQgYWdlbnQsICd4JyB0eXBlcyBpbnRvIHRoZVxuICAgICAgICAgIC8vIHN0ZWVyaW5nIGlucHV0LiBBbnkgb3RoZXIgcm93IOKAlCBkaXNtaXNzIGl0LlxuICAgICAgICAgIGlmIChcbiAgICAgICAgICAgIHZpZXdTZWxlY3Rpb25Nb2RlID09PSAndmlld2luZy1hZ2VudCcgJiZcbiAgICAgICAgICAgIHRhc2suaWQgPT09IHZpZXdpbmdBZ2VudFRhc2tJZFxuICAgICAgICAgICkge1xuICAgICAgICAgICAgb25DaGFuZ2UoXG4gICAgICAgICAgICAgIGlucHV0LnNsaWNlKDAsIGN1cnNvck9mZnNldCkgKyAneCcgKyBpbnB1dC5zbGljZShjdXJzb3JPZmZzZXQpLFxuICAgICAgICAgICAgKVxuICAgICAgICAgICAgc2V0Q3Vyc29yT2Zmc2V0KGN1cnNvck9mZnNldCArIDEpXG4gICAgICAgICAgICByZXR1cm5cbiAgICAgICAgICB9XG4gICAgICAgICAgc3RvcE9yRGlzbWlzc0FnZW50KHRhc2suaWQsIHNldEFwcFN0YXRlKVxuICAgICAgICAgIGlmICh0YXNrLnN0YXR1cyAhPT0gJ3J1bm5pbmcnKSB7XG4gICAgICAgICAgICBzZXRDb29yZGluYXRvclRhc2tJbmRleChpID0+IE1hdGgubWF4KG1pbkNvb3JkaW5hdG9ySW5kZXgsIGkgLSAxKSlcbiAgICAgICAgICB9XG4gICAgICAgICAgcmV0dXJuXG4gICAgICAgIH1cbiAgICAgICAgLy8gTm90IGhhbmRsZWQg4oCUIGxldCAneCcgZmFsbCB0aHJvdWdoIHRvIHR5cGUtdG8tZXhpdFxuICAgICAgICByZXR1cm4gZmFsc2VcbiAgICAgIH0sXG4gICAgfSxcbiAgICB7XG4gICAgICBjb250ZXh0OiAnRm9vdGVyJyxcbiAgICAgIGlzQWN0aXZlOiAhIWZvb3Rlckl0ZW1TZWxlY3RlZCAmJiAhaXNNb2RhbE92ZXJsYXlBY3RpdmUsXG4gICAgfSxcbiAgKVxuXG4gIHVzZUlucHV0KChjaGFyLCBrZXkpID0+IHtcbiAgICAvLyBTa2lwIGFsbCBpbnB1dCBoYW5kbGluZyB3aGVuIGEgZnVsbC1zY3JlZW4gZGlhbG9nIGlzIG9wZW4uIFRoZXNlIGRpYWxvZ3NcbiAgICAvLyByZW5kZXIgdmlhIGVhcmx5IHJldHVybiwgYnV0IGhvb2tzIHJ1biB1bmNvbmRpdGlvbmFsbHkg4oCUIHNvIHdpdGhvdXQgdGhpc1xuICAgIC8vIGd1YXJkLCBFc2NhcGUgaW5zaWRlIGEgZGlhbG9nIGxlYWtzIHRvIHRoZSBkb3VibGUtcHJlc3MgbWVzc2FnZS1zZWxlY3Rvci5cbiAgICBpZiAoXG4gICAgICBzaG93VGVhbXNEaWFsb2cgfHxcbiAgICAgIHNob3dRdWlja09wZW4gfHxcbiAgICAgIHNob3dHbG9iYWxTZWFyY2ggfHxcbiAgICAgIHNob3dIaXN0b3J5UGlja2VyXG4gICAgKSB7XG4gICAgICByZXR1cm5cbiAgICB9XG5cbiAgICAvLyBEZXRlY3QgZmFpbGVkIEFsdCBzaG9ydGN1dHMgb24gbWFjT1MgKE9wdGlvbiBrZXkgcHJvZHVjZXMgc3BlY2lhbCBjaGFyYWN0ZXJzKVxuICAgIGlmIChnZXRQbGF0Zm9ybSgpID09PSAnbWFjb3MnICYmIGlzTWFjb3NPcHRpb25DaGFyKGNoYXIpKSB7XG4gICAgICBjb25zdCBzaG9ydGN1dCA9IE1BQ09TX09QVElPTl9TUEVDSUFMX0NIQVJTW2NoYXJdXG4gICAgICBjb25zdCB0ZXJtaW5hbE5hbWUgPSBnZXROYXRpdmVDU0l1VGVybWluYWxEaXNwbGF5TmFtZSgpXG4gICAgICBjb25zdCBqc3ggPSB0ZXJtaW5hbE5hbWUgPyAoXG4gICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgIFRvIGVuYWJsZSB7c2hvcnRjdXR9LCBzZXQgPFRleHQgYm9sZD5PcHRpb24gYXMgTWV0YTwvVGV4dD4gaW57JyAnfVxuICAgICAgICAgIHt0ZXJtaW5hbE5hbWV9IHByZWZlcmVuY2VzICjijJgsKVxuICAgICAgICA8L1RleHQ+XG4gICAgICApIDogKFxuICAgICAgICA8VGV4dCBkaW1Db2xvcj5UbyBlbmFibGUge3Nob3J0Y3V0fSwgcnVuIC90ZXJtaW5hbC1zZXR1cDwvVGV4dD5cbiAgICAgIClcbiAgICAgIGFkZE5vdGlmaWNhdGlvbih7XG4gICAgICAgIGtleTogJ29wdGlvbi1tZXRhLWhpbnQnLFxuICAgICAgICBqc3gsXG4gICAgICAgIHByaW9yaXR5OiAnaW1tZWRpYXRlJyxcbiAgICAgICAgdGltZW91dE1zOiA1MDAwLFxuICAgICAgfSlcbiAgICAgIC8vIERvbid0IHJldHVybiAtIGxldCB0aGUgY2hhcmFjdGVyIGJlIHR5cGVkIHNvIHVzZXIgc2VlcyB0aGUgaXNzdWVcbiAgICB9XG5cbiAgICAvLyBGb290ZXIgbmF2aWdhdGlvbiBpcyBoYW5kbGVkIHZpYSB1c2VLZXliaW5kaW5ncyBhYm92ZSAoRm9vdGVyIGNvbnRleHQpXG5cbiAgICAvLyBOT1RFOiBjdHJsK18sIGN0cmwrZywgY3RybCtzIGFyZSBoYW5kbGVkIHZpYSBDaGF0IGNvbnRleHQga2V5YmluZGluZ3MgYWJvdmVcblxuICAgIC8vIFR5cGUtdG8tZXhpdCBmb290ZXI6IHByaW50YWJsZSBjaGFycyB3aGlsZSBhIHBpbGwgaXMgc2VsZWN0ZWQgcmVmb2N1c1xuICAgIC8vIHRoZSBpbnB1dCBhbmQgdHlwZSB0aGUgY2hhci4gTmF2IGtleXMgYXJlIGNhcHR1cmVkIGJ5IHVzZUtleWJpbmRpbmdzXG4gICAgLy8gYWJvdmUsIHNvIGFueXRoaW5nIHJlYWNoaW5nIGhlcmUgaXMgZ2VudWluZWx5IG5vdCBhIGZvb3RlciBhY3Rpb24uXG4gICAgLy8gb25DaGFuZ2UgY2xlYXJzIGZvb3RlclNlbGVjdGlvbiwgc28gbm8gZXhwbGljaXQgZGVzZWxlY3QuXG4gICAgaWYgKFxuICAgICAgZm9vdGVySXRlbVNlbGVjdGVkICYmXG4gICAgICBjaGFyICYmXG4gICAgICAha2V5LmN0cmwgJiZcbiAgICAgICFrZXkubWV0YSAmJlxuICAgICAgIWtleS5lc2NhcGUgJiZcbiAgICAgICFrZXkucmV0dXJuXG4gICAgKSB7XG4gICAgICBvbkNoYW5nZShpbnB1dC5zbGljZSgwLCBjdXJzb3JPZmZzZXQpICsgY2hhciArIGlucHV0LnNsaWNlKGN1cnNvck9mZnNldCkpXG4gICAgICBzZXRDdXJzb3JPZmZzZXQoY3Vyc29yT2Zmc2V0ICsgY2hhci5sZW5ndGgpXG4gICAgICByZXR1cm5cbiAgICB9XG5cbiAgICAvLyBFeGl0IHNwZWNpYWwgbW9kZXMgd2hlbiBiYWNrc3BhY2UvZXNjYXBlL2RlbGV0ZS9jdHJsK3UgaXMgcHJlc3NlZCBhdCBjdXJzb3IgcG9zaXRpb24gMFxuICAgIGlmIChcbiAgICAgIGN1cnNvck9mZnNldCA9PT0gMCAmJlxuICAgICAgKGtleS5lc2NhcGUgfHwga2V5LmJhY2tzcGFjZSB8fCBrZXkuZGVsZXRlIHx8IChrZXkuY3RybCAmJiBjaGFyID09PSAndScpKVxuICAgICkge1xuICAgICAgb25Nb2RlQ2hhbmdlKCdwcm9tcHQnKVxuICAgICAgc2V0SGVscE9wZW4oZmFsc2UpXG4gICAgfVxuXG4gICAgLy8gRXhpdCBoZWxwIG1vZGUgd2hlbiBiYWNrc3BhY2UgaXMgcHJlc3NlZCBhbmQgaW5wdXQgaXMgZW1wdHlcbiAgICBpZiAoaGVscE9wZW4gJiYgaW5wdXQgPT09ICcnICYmIChrZXkuYmFja3NwYWNlIHx8IGtleS5kZWxldGUpKSB7XG4gICAgICBzZXRIZWxwT3BlbihmYWxzZSlcbiAgICB9XG5cbiAgICAvLyBlc2MgaXMgYSBsaXR0bGUgb3ZlcmxvYWRlZDpcbiAgICAvLyAtIHdoZW4gd2UncmUgbG9hZGluZyBhIHJlc3BvbnNlLCBpdCdzIHVzZWQgdG8gY2FuY2VsIHRoZSByZXF1ZXN0XG4gICAgLy8gLSBvdGhlcndpc2UsIGl0J3MgdXNlZCB0byBzaG93IHRoZSBtZXNzYWdlIHNlbGVjdG9yXG4gICAgLy8gLSB3aGVuIGRvdWJsZSBwcmVzc2VkLCBpdCdzIHVzZWQgdG8gY2xlYXIgdGhlIGlucHV0XG4gICAgLy8gLSB3aGVuIGlucHV0IGlzIGVtcHR5LCBwb3AgZnJvbSBjb21tYW5kIHF1ZXVlXG5cbiAgICAvLyBIYW5kbGUgRVNDIGtleSBwcmVzc1xuICAgIGlmIChrZXkuZXNjYXBlKSB7XG4gICAgICAvLyBBYm9ydCBhY3RpdmUgc3BlY3VsYXRpb25cbiAgICAgIGlmIChzcGVjdWxhdGlvbi5zdGF0dXMgPT09ICdhY3RpdmUnKSB7XG4gICAgICAgIGFib3J0U3BlY3VsYXRpb24oc2V0QXBwU3RhdGUpXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuXG4gICAgICAvLyBEaXNtaXNzIHNpZGUgcXVlc3Rpb24gcmVzcG9uc2UgaWYgdmlzaWJsZVxuICAgICAgaWYgKGlzU2lkZVF1ZXN0aW9uVmlzaWJsZSAmJiBvbkRpc21pc3NTaWRlUXVlc3Rpb24pIHtcbiAgICAgICAgb25EaXNtaXNzU2lkZVF1ZXN0aW9uKClcbiAgICAgICAgcmV0dXJuXG4gICAgICB9XG5cbiAgICAgIC8vIENsb3NlIGhlbHAgbWVudSBpZiBvcGVuXG4gICAgICBpZiAoaGVscE9wZW4pIHtcbiAgICAgICAgc2V0SGVscE9wZW4oZmFsc2UpXG4gICAgICAgIHJldHVyblxuICAgICAgfVxuXG4gICAgICAvLyBGb290ZXIgc2VsZWN0aW9uIGNsZWFyaW5nIGlzIG5vdyBoYW5kbGVkIHZpYSBGb290ZXIgY29udGV4dCBrZXliaW5kaW5nc1xuICAgICAgLy8gKGZvb3RlcjpjbGVhclNlbGVjdGlvbiBhY3Rpb24gYm91bmQgdG8gZXNjYXBlKVxuICAgICAgLy8gSWYgYSBmb290ZXIgaXRlbSBpcyBzZWxlY3RlZCwgbGV0IHRoZSBGb290ZXIga2V5YmluZGluZyBoYW5kbGUgaXRcbiAgICAgIGlmIChmb290ZXJJdGVtU2VsZWN0ZWQpIHtcbiAgICAgICAgcmV0dXJuXG4gICAgICB9XG5cbiAgICAgIC8vIElmIHRoZXJlJ3MgYW4gZWRpdGFibGUgcXVldWVkIGNvbW1hbmQsIG1vdmUgaXQgdG8gdGhlIGlucHV0IGZvciBlZGl0aW5nIHdoZW4gRVNDIGlzIHByZXNzZWRcbiAgICAgIGNvbnN0IGhhc0VkaXRhYmxlQ29tbWFuZCA9IHF1ZXVlZENvbW1hbmRzLnNvbWUoaXNRdWV1ZWRDb21tYW5kRWRpdGFibGUpXG4gICAgICBpZiAoaGFzRWRpdGFibGVDb21tYW5kKSB7XG4gICAgICAgIHZvaWQgcG9wQWxsQ29tbWFuZHNGcm9tUXVldWUoKVxuICAgICAgICByZXR1cm5cbiAgICAgIH1cblxuICAgICAgaWYgKG1lc3NhZ2VzLmxlbmd0aCA+IDAgJiYgIWlucHV0ICYmICFpc0xvYWRpbmcpIHtcbiAgICAgICAgZG91YmxlUHJlc3NFc2NGcm9tRW1wdHkoKVxuICAgICAgfVxuICAgIH1cblxuICAgIGlmIChrZXkucmV0dXJuICYmIGhlbHBPcGVuKSB7XG4gICAgICBzZXRIZWxwT3BlbihmYWxzZSlcbiAgICB9XG4gIH0pXG5cbiAgY29uc3Qgc3dhcm1CYW5uZXIgPSB1c2VTd2FybUJhbm5lcigpXG5cbiAgY29uc3QgZmFzdE1vZGVDb29sZG93biA9IGlzRmFzdE1vZGVFbmFibGVkKCkgPyBpc0Zhc3RNb2RlQ29vbGRvd24oKSA6IGZhbHNlXG4gIGNvbnN0IHNob3dGYXN0SWNvbiA9IGlzRmFzdE1vZGVFbmFibGVkKClcbiAgICA/IGlzRmFzdE1vZGUgJiYgKGlzRmFzdE1vZGVBdmFpbGFibGUoKSB8fCBmYXN0TW9kZUNvb2xkb3duKVxuICAgIDogZmFsc2VcblxuICBjb25zdCBzaG93RmFzdEljb25IaW50ID0gdXNlU2hvd0Zhc3RJY29uSGludChzaG93RmFzdEljb24gPz8gZmFsc2UpXG5cbiAgLy8gU2hvdyBlZmZvcnQgbm90aWZpY2F0aW9uIG9uIHN0YXJ0dXAgYW5kIHdoZW4gZWZmb3J0IGNoYW5nZXMuXG4gIC8vIFN1cHByZXNzZWQgaW4gYnJpZWYvYXNzaXN0YW50IG1vZGUg4oCUIHRoZSB2YWx1ZSByZWZsZWN0cyB0aGUgbG9jYWxcbiAgLy8gY2xpZW50J3MgZWZmb3J0LCBub3QgdGhlIGNvbm5lY3RlZCBhZ2VudCdzLlxuICBjb25zdCBlZmZvcnROb3RpZmljYXRpb25UZXh0ID0gYnJpZWZPd25zR2FwXG4gICAgPyB1bmRlZmluZWRcbiAgICA6IGdldEVmZm9ydE5vdGlmaWNhdGlvblRleHQoZWZmb3J0VmFsdWUsIG1haW5Mb29wTW9kZWwpXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKCFlZmZvcnROb3RpZmljYXRpb25UZXh0KSB7XG4gICAgICByZW1vdmVOb3RpZmljYXRpb24oJ2VmZm9ydC1sZXZlbCcpXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgYWRkTm90aWZpY2F0aW9uKHtcbiAgICAgIGtleTogJ2VmZm9ydC1sZXZlbCcsXG4gICAgICB0ZXh0OiBlZmZvcnROb3RpZmljYXRpb25UZXh0LFxuICAgICAgcHJpb3JpdHk6ICdoaWdoJyxcbiAgICAgIHRpbWVvdXRNczogMTJfMDAwLFxuICAgIH0pXG4gIH0sIFtlZmZvcnROb3RpZmljYXRpb25UZXh0LCBhZGROb3RpZmljYXRpb24sIHJlbW92ZU5vdGlmaWNhdGlvbl0pXG5cbiAgdXNlQnVkZHlOb3RpZmljYXRpb24oKVxuXG4gIGNvbnN0IGNvbXBhbmlvblNwZWFraW5nID0gZmVhdHVyZSgnQlVERFknKVxuICAgID8gLy8gYmlvbWUtaWdub3JlIGxpbnQvY29ycmVjdG5lc3MvdXNlSG9va0F0VG9wTGV2ZWw6IGZlYXR1cmUoKSBpcyBhIGNvbXBpbGUtdGltZSBjb25zdGFudFxuICAgICAgdXNlQXBwU3RhdGUocyA9PiBzLmNvbXBhbmlvblJlYWN0aW9uICE9PSB1bmRlZmluZWQpXG4gICAgOiBmYWxzZVxuICBjb25zdCB7IGNvbHVtbnMsIHJvd3MgfSA9IHVzZVRlcm1pbmFsU2l6ZSgpXG4gIGNvbnN0IHRleHRJbnB1dENvbHVtbnMgPVxuICAgIGNvbHVtbnMgLSAzIC0gY29tcGFuaW9uUmVzZXJ2ZWRDb2x1bW5zKGNvbHVtbnMsIGNvbXBhbmlvblNwZWFraW5nKVxuXG4gIC8vIFBPQzogY2xpY2stdG8tcG9zaXRpb24tY3Vyc29yLiBNb3VzZSB0cmFja2luZyBpcyBvbmx5IGVuYWJsZWQgaW5zaWRlXG4gIC8vIDxBbHRlcm5hdGVTY3JlZW4+LCBzbyB0aGlzIGlzIGRvcm1hbnQgaW4gdGhlIG5vcm1hbCBtYWluLXNjcmVlbiBSRVBMLlxuICAvLyBsb2NhbENvbC9sb2NhbFJvdyBhcmUgcmVsYXRpdmUgdG8gdGhlIG9uQ2xpY2sgQm94J3MgdG9wLWxlZnQ7IHRoZSBCb3hcbiAgLy8gdGlnaHRseSB3cmFwcyB0aGUgdGV4dCBpbnB1dCBzbyB0aGV5IG1hcCBkaXJlY3RseSB0byAoY29sdW1uLCBsaW5lKVxuICAvLyBpbiB0aGUgQ3Vyc29yIHdyYXAgbW9kZWwuIE1lYXN1cmVkVGV4dC5nZXRPZmZzZXRGcm9tUG9zaXRpb24gaGFuZGxlc1xuICAvLyB3aWRlIGNoYXJzLCB3cmFwcGVkIGxpbmVzLCBhbmQgY2xhbXBzIHBhc3QtZW5kIGNsaWNrcyB0byBsaW5lIGVuZC5cbiAgY29uc3QgbWF4VmlzaWJsZUxpbmVzID0gaXNGdWxsc2NyZWVuRW52RW5hYmxlZCgpXG4gICAgPyBNYXRoLm1heChcbiAgICAgICAgTUlOX0lOUFVUX1ZJRVdQT1JUX0xJTkVTLFxuICAgICAgICBNYXRoLmZsb29yKHJvd3MgLyAyKSAtIFBST01QVF9GT09URVJfTElORVMsXG4gICAgICApXG4gICAgOiB1bmRlZmluZWRcblxuICBjb25zdCBoYW5kbGVJbnB1dENsaWNrID0gdXNlQ2FsbGJhY2soXG4gICAgKGU6IENsaWNrRXZlbnQpID0+IHtcbiAgICAgIC8vIER1cmluZyBoaXN0b3J5IHNlYXJjaCB0aGUgZGlzcGxheWVkIHRleHQgaXMgaGlzdG9yeU1hdGNoLCBub3RcbiAgICAgIC8vIGlucHV0LCBhbmQgc2hvd0N1cnNvciBpcyBmYWxzZSBhbnl3YXkg4oCUIHNraXAgcmF0aGVyIHRoYW5cbiAgICAgIC8vIGNvbXB1dGUgYW4gb2Zmc2V0IGFnYWluc3QgdGhlIHdyb25nIHN0cmluZy5cbiAgICAgIGlmICghaW5wdXQgfHwgaXNTZWFyY2hpbmdIaXN0b3J5KSByZXR1cm5cbiAgICAgIGNvbnN0IGMgPSBDdXJzb3IuZnJvbVRleHQoaW5wdXQsIHRleHRJbnB1dENvbHVtbnMsIGN1cnNvck9mZnNldClcbiAgICAgIGNvbnN0IHZpZXdwb3J0U3RhcnQgPSBjLmdldFZpZXdwb3J0U3RhcnRMaW5lKG1heFZpc2libGVMaW5lcylcbiAgICAgIGNvbnN0IG9mZnNldCA9IGMubWVhc3VyZWRUZXh0LmdldE9mZnNldEZyb21Qb3NpdGlvbih7XG4gICAgICAgIGxpbmU6IGUubG9jYWxSb3cgKyB2aWV3cG9ydFN0YXJ0LFxuICAgICAgICBjb2x1bW46IGUubG9jYWxDb2wsXG4gICAgICB9KVxuICAgICAgc2V0Q3Vyc29yT2Zmc2V0KG9mZnNldClcbiAgICB9LFxuICAgIFtcbiAgICAgIGlucHV0LFxuICAgICAgdGV4dElucHV0Q29sdW1ucyxcbiAgICAgIGlzU2VhcmNoaW5nSGlzdG9yeSxcbiAgICAgIGN1cnNvck9mZnNldCxcbiAgICAgIG1heFZpc2libGVMaW5lcyxcbiAgICBdLFxuICApXG5cbiAgY29uc3QgaGFuZGxlT3BlblRhc2tzRGlhbG9nID0gdXNlQ2FsbGJhY2soXG4gICAgKHRhc2tJZD86IHN0cmluZykgPT4gc2V0U2hvd0Jhc2hlc0RpYWxvZyh0YXNrSWQgPz8gdHJ1ZSksXG4gICAgW3NldFNob3dCYXNoZXNEaWFsb2ddLFxuICApXG5cbiAgY29uc3QgcGxhY2Vob2xkZXIgPVxuICAgIHNob3dQcm9tcHRTdWdnZXN0aW9uICYmIHByb21wdFN1Z2dlc3Rpb25cbiAgICAgID8gcHJvbXB0U3VnZ2VzdGlvblxuICAgICAgOiBkZWZhdWx0UGxhY2Vob2xkZXJcblxuICAvLyBDYWxjdWxhdGUgaWYgaW5wdXQgaGFzIG11bHRpcGxlIGxpbmVzXG4gIGNvbnN0IGlzSW5wdXRXcmFwcGVkID0gdXNlTWVtbygoKSA9PiBpbnB1dC5pbmNsdWRlcygnXFxuJyksIFtpbnB1dF0pXG5cbiAgLy8gTWVtb2l6ZWQgY2FsbGJhY2tzIGZvciBtb2RlbCBwaWNrZXIgdG8gcHJldmVudCByZS1yZW5kZXJzIHdoZW4gdW5yZWxhdGVkXG4gIC8vIHN0YXRlIChsaWtlIG5vdGlmaWNhdGlvbnMpIGNoYW5nZXMuIFRoaXMgcHJldmVudHMgdGhlIGlubGluZSBtb2RlbCBwaWNrZXJcbiAgLy8gZnJvbSB2aXN1YWxseSBcImp1bXBpbmdcIiB3aGVuIG5vdGlmaWNhdGlvbnMgYXJyaXZlLlxuICBjb25zdCBoYW5kbGVNb2RlbFNlbGVjdCA9IHVzZUNhbGxiYWNrKFxuICAgIChtb2RlbDogc3RyaW5nIHwgbnVsbCwgX2VmZm9ydDogRWZmb3J0TGV2ZWwgfCB1bmRlZmluZWQpID0+IHtcbiAgICAgIGxldCB3YXNGYXN0TW9kZURpc2FibGVkID0gZmFsc2VcbiAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4ge1xuICAgICAgICB3YXNGYXN0TW9kZURpc2FibGVkID1cbiAgICAgICAgICBpc0Zhc3RNb2RlRW5hYmxlZCgpICYmXG4gICAgICAgICAgIWlzRmFzdE1vZGVTdXBwb3J0ZWRCeU1vZGVsKG1vZGVsKSAmJlxuICAgICAgICAgICEhcHJldi5mYXN0TW9kZVxuICAgICAgICByZXR1cm4ge1xuICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgbWFpbkxvb3BNb2RlbDogbW9kZWwsXG4gICAgICAgICAgbWFpbkxvb3BNb2RlbEZvclNlc3Npb246IG51bGwsXG4gICAgICAgICAgLy8gVHVybiBvZmYgZmFzdCBtb2RlIGlmIHN3aXRjaGluZyB0byBhIG1vZGVsIHRoYXQgZG9lc24ndCBzdXBwb3J0IGl0XG4gICAgICAgICAgLi4uKHdhc0Zhc3RNb2RlRGlzYWJsZWQgJiYgeyBmYXN0TW9kZTogZmFsc2UgfSksXG4gICAgICAgIH1cbiAgICAgIH0pXG4gICAgICBzZXRTaG93TW9kZWxQaWNrZXIoZmFsc2UpXG4gICAgICBjb25zdCBlZmZlY3RpdmVGYXN0TW9kZSA9IChpc0Zhc3RNb2RlID8/IGZhbHNlKSAmJiAhd2FzRmFzdE1vZGVEaXNhYmxlZFxuICAgICAgbGV0IG1lc3NhZ2UgPSBgTW9kZWwgc2V0IHRvICR7bW9kZWxEaXNwbGF5U3RyaW5nKG1vZGVsKX1gXG4gICAgICBpZiAoXG4gICAgICAgIGlzQmlsbGVkQXNFeHRyYVVzYWdlKG1vZGVsLCBlZmZlY3RpdmVGYXN0TW9kZSwgaXNPcHVzMW1NZXJnZUVuYWJsZWQoKSlcbiAgICAgICkge1xuICAgICAgICBtZXNzYWdlICs9ICcgwrcgQmlsbGVkIGFzIGV4dHJhIHVzYWdlJ1xuICAgICAgfVxuICAgICAgaWYgKHdhc0Zhc3RNb2RlRGlzYWJsZWQpIHtcbiAgICAgICAgbWVzc2FnZSArPSAnIMK3IEZhc3QgbW9kZSBPRkYnXG4gICAgICB9XG4gICAgICBhZGROb3RpZmljYXRpb24oe1xuICAgICAgICBrZXk6ICdtb2RlbC1zd2l0Y2hlZCcsXG4gICAgICAgIGpzeDogPFRleHQ+e21lc3NhZ2V9PC9UZXh0PixcbiAgICAgICAgcHJpb3JpdHk6ICdpbW1lZGlhdGUnLFxuICAgICAgICB0aW1lb3V0TXM6IDMwMDAsXG4gICAgICB9KVxuICAgICAgbG9nRXZlbnQoJ3Rlbmd1X21vZGVsX3BpY2tlcl9ob3RrZXknLCB7XG4gICAgICAgIG1vZGVsOlxuICAgICAgICAgIG1vZGVsIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICB9KVxuICAgIH0sXG4gICAgW3NldEFwcFN0YXRlLCBhZGROb3RpZmljYXRpb24sIGlzRmFzdE1vZGVdLFxuICApXG5cbiAgY29uc3QgaGFuZGxlTW9kZWxDYW5jZWwgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgc2V0U2hvd01vZGVsUGlja2VyKGZhbHNlKVxuICB9LCBbXSlcblxuICAvLyBNZW1vaXplIHRoZSBtb2RlbCBwaWNrZXIgZWxlbWVudCB0byBwcmV2ZW50IHVubmVjZXNzYXJ5IHJlLXJlbmRlcnNcbiAgLy8gd2hlbiBBcHBTdGF0ZSBjaGFuZ2VzIGZvciB1bnJlbGF0ZWQgcmVhc29ucyAoZS5nLiwgbm90aWZpY2F0aW9ucyBhcnJpdmluZylcbiAgY29uc3QgbW9kZWxQaWNrZXJFbGVtZW50ID0gdXNlTWVtbygoKSA9PiB7XG4gICAgaWYgKCFzaG93TW9kZWxQaWNrZXIpIHJldHVybiBudWxsXG4gICAgcmV0dXJuIChcbiAgICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiIG1hcmdpblRvcD17MX0+XG4gICAgICAgIDxNb2RlbFBpY2tlclxuICAgICAgICAgIGluaXRpYWw9e21haW5Mb29wTW9kZWxffVxuICAgICAgICAgIHNlc3Npb25Nb2RlbD17bWFpbkxvb3BNb2RlbEZvclNlc3Npb259XG4gICAgICAgICAgb25TZWxlY3Q9e2hhbmRsZU1vZGVsU2VsZWN0fVxuICAgICAgICAgIG9uQ2FuY2VsPXtoYW5kbGVNb2RlbENhbmNlbH1cbiAgICAgICAgICBpc1N0YW5kYWxvbmVDb21tYW5kXG4gICAgICAgICAgc2hvd0Zhc3RNb2RlTm90aWNlPXtcbiAgICAgICAgICAgIGlzRmFzdE1vZGVFbmFibGVkKCkgJiZcbiAgICAgICAgICAgIGlzRmFzdE1vZGUgJiZcbiAgICAgICAgICAgIGlzRmFzdE1vZGVTdXBwb3J0ZWRCeU1vZGVsKG1haW5Mb29wTW9kZWxfKSAmJlxuICAgICAgICAgICAgaXNGYXN0TW9kZUF2YWlsYWJsZSgpXG4gICAgICAgICAgfVxuICAgICAgICAvPlxuICAgICAgPC9Cb3g+XG4gICAgKVxuICB9LCBbXG4gICAgc2hvd01vZGVsUGlja2VyLFxuICAgIG1haW5Mb29wTW9kZWxfLFxuICAgIG1haW5Mb29wTW9kZWxGb3JTZXNzaW9uLFxuICAgIGhhbmRsZU1vZGVsU2VsZWN0LFxuICAgIGhhbmRsZU1vZGVsQ2FuY2VsLFxuICBdKVxuXG4gIGNvbnN0IGhhbmRsZUZhc3RNb2RlU2VsZWN0ID0gdXNlQ2FsbGJhY2soXG4gICAgKHJlc3VsdD86IHN0cmluZykgPT4ge1xuICAgICAgc2V0U2hvd0Zhc3RNb2RlUGlja2VyKGZhbHNlKVxuICAgICAgaWYgKHJlc3VsdCkge1xuICAgICAgICBhZGROb3RpZmljYXRpb24oe1xuICAgICAgICAgIGtleTogJ2Zhc3QtbW9kZS10b2dnbGVkJyxcbiAgICAgICAgICBqc3g6IDxUZXh0PntyZXN1bHR9PC9UZXh0PixcbiAgICAgICAgICBwcmlvcml0eTogJ2ltbWVkaWF0ZScsXG4gICAgICAgICAgdGltZW91dE1zOiAzMDAwLFxuICAgICAgICB9KVxuICAgICAgfVxuICAgIH0sXG4gICAgW2FkZE5vdGlmaWNhdGlvbl0sXG4gIClcblxuICAvLyBNZW1vaXplIHRoZSBmYXN0IG1vZGUgcGlja2VyIGVsZW1lbnRcbiAgY29uc3QgZmFzdE1vZGVQaWNrZXJFbGVtZW50ID0gdXNlTWVtbygoKSA9PiB7XG4gICAgaWYgKCFzaG93RmFzdE1vZGVQaWNrZXIpIHJldHVybiBudWxsXG4gICAgcmV0dXJuIChcbiAgICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiIG1hcmdpblRvcD17MX0+XG4gICAgICAgIDxGYXN0TW9kZVBpY2tlclxuICAgICAgICAgIG9uRG9uZT17aGFuZGxlRmFzdE1vZGVTZWxlY3R9XG4gICAgICAgICAgdW5hdmFpbGFibGVSZWFzb249e2dldEZhc3RNb2RlVW5hdmFpbGFibGVSZWFzb24oKX1cbiAgICAgICAgLz5cbiAgICAgIDwvQm94PlxuICAgIClcbiAgfSwgW3Nob3dGYXN0TW9kZVBpY2tlciwgaGFuZGxlRmFzdE1vZGVTZWxlY3RdKVxuXG4gIC8vIE1lbW9pemVkIGNhbGxiYWNrcyBmb3IgdGhpbmtpbmcgdG9nZ2xlXG4gIGNvbnN0IGhhbmRsZVRoaW5raW5nU2VsZWN0ID0gdXNlQ2FsbGJhY2soXG4gICAgKGVuYWJsZWQ6IGJvb2xlYW4pID0+IHtcbiAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgICAgLi4ucHJldixcbiAgICAgICAgdGhpbmtpbmdFbmFibGVkOiBlbmFibGVkLFxuICAgICAgfSkpXG4gICAgICBzZXRTaG93VGhpbmtpbmdUb2dnbGUoZmFsc2UpXG4gICAgICBsb2dFdmVudCgndGVuZ3VfdGhpbmtpbmdfdG9nZ2xlZF9ob3RrZXknLCB7IGVuYWJsZWQgfSlcbiAgICAgIGFkZE5vdGlmaWNhdGlvbih7XG4gICAgICAgIGtleTogJ3RoaW5raW5nLXRvZ2dsZWQtaG90a2V5JyxcbiAgICAgICAganN4OiAoXG4gICAgICAgICAgPFRleHQgY29sb3I9e2VuYWJsZWQgPyAnc3VnZ2VzdGlvbicgOiB1bmRlZmluZWR9IGRpbUNvbG9yPXshZW5hYmxlZH0+XG4gICAgICAgICAgICBUaGlua2luZyB7ZW5hYmxlZCA/ICdvbicgOiAnb2ZmJ31cbiAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICksXG4gICAgICAgIHByaW9yaXR5OiAnaW1tZWRpYXRlJyxcbiAgICAgICAgdGltZW91dE1zOiAzMDAwLFxuICAgICAgfSlcbiAgICB9LFxuICAgIFtzZXRBcHBTdGF0ZSwgYWRkTm90aWZpY2F0aW9uXSxcbiAgKVxuXG4gIGNvbnN0IGhhbmRsZVRoaW5raW5nQ2FuY2VsID0gdXNlQ2FsbGJhY2soKCkgPT4ge1xuICAgIHNldFNob3dUaGlua2luZ1RvZ2dsZShmYWxzZSlcbiAgfSwgW10pXG5cbiAgLy8gTWVtb2l6ZSB0aGUgdGhpbmtpbmcgdG9nZ2xlIGVsZW1lbnRcbiAgY29uc3QgdGhpbmtpbmdUb2dnbGVFbGVtZW50ID0gdXNlTWVtbygoKSA9PiB7XG4gICAgaWYgKCFzaG93VGhpbmtpbmdUb2dnbGUpIHJldHVybiBudWxsXG4gICAgcmV0dXJuIChcbiAgICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiIG1hcmdpblRvcD17MX0+XG4gICAgICAgIDxUaGlua2luZ1RvZ2dsZVxuICAgICAgICAgIGN1cnJlbnRWYWx1ZT17dGhpbmtpbmdFbmFibGVkID8/IHRydWV9XG4gICAgICAgICAgb25TZWxlY3Q9e2hhbmRsZVRoaW5raW5nU2VsZWN0fVxuICAgICAgICAgIG9uQ2FuY2VsPXtoYW5kbGVUaGlua2luZ0NhbmNlbH1cbiAgICAgICAgICBpc01pZENvbnZlcnNhdGlvbj17bWVzc2FnZXMuc29tZShtID0+IG0udHlwZSA9PT0gJ2Fzc2lzdGFudCcpfVxuICAgICAgICAvPlxuICAgICAgPC9Cb3g+XG4gICAgKVxuICB9LCBbXG4gICAgc2hvd1RoaW5raW5nVG9nZ2xlLFxuICAgIHRoaW5raW5nRW5hYmxlZCxcbiAgICBoYW5kbGVUaGlua2luZ1NlbGVjdCxcbiAgICBoYW5kbGVUaGlua2luZ0NhbmNlbCxcbiAgICBtZXNzYWdlcy5sZW5ndGgsXG4gIF0pXG5cbiAgLy8gUG9ydGFsIGRpYWxvZyB0byBEaWFsb2dPdmVybGF5IGluIGZ1bGxzY3JlZW4gc28gaXQgZXNjYXBlcyB0aGUgYm90dG9tXG4gIC8vIHNsb3QncyBvdmVyZmxvd1k6aGlkZGVuIGNsaXAgKHNhbWUgcGF0dGVybiBhcyBTdWdnZXN0aW9uc092ZXJsYXkpLlxuICAvLyBNdXN0IGJlIGNhbGxlZCBiZWZvcmUgZWFybHkgcmV0dXJucyBiZWxvdyB0byBzYXRpc2Z5IHJ1bGVzLW9mLWhvb2tzLlxuICAvLyBNZW1vaXplZCBzbyB0aGUgcG9ydGFsIHVzZUVmZmVjdCBkb2Vzbid0IGNodXJuIG9uIGV2ZXJ5IFByb21wdElucHV0IHJlbmRlci5cbiAgY29uc3QgYXV0b01vZGVPcHRJbkRpYWxvZyA9IHVzZU1lbW8oXG4gICAgKCkgPT5cbiAgICAgIGZlYXR1cmUoJ1RSQU5TQ1JJUFRfQ0xBU1NJRklFUicpICYmIHNob3dBdXRvTW9kZU9wdEluID8gKFxuICAgICAgICA8QXV0b01vZGVPcHRJbkRpYWxvZ1xuICAgICAgICAgIG9uQWNjZXB0PXtoYW5kbGVBdXRvTW9kZU9wdEluQWNjZXB0fVxuICAgICAgICAgIG9uRGVjbGluZT17aGFuZGxlQXV0b01vZGVPcHRJbkRlY2xpbmV9XG4gICAgICAgIC8+XG4gICAgICApIDogbnVsbCxcbiAgICBbc2hvd0F1dG9Nb2RlT3B0SW4sIGhhbmRsZUF1dG9Nb2RlT3B0SW5BY2NlcHQsIGhhbmRsZUF1dG9Nb2RlT3B0SW5EZWNsaW5lXSxcbiAgKVxuICB1c2VTZXRQcm9tcHRPdmVybGF5RGlhbG9nKFxuICAgIGlzRnVsbHNjcmVlbkVudkVuYWJsZWQoKSA/IGF1dG9Nb2RlT3B0SW5EaWFsb2cgOiBudWxsLFxuICApXG5cbiAgaWYgKHNob3dCYXNoZXNEaWFsb2cpIHtcbiAgICByZXR1cm4gKFxuICAgICAgPEJhY2tncm91bmRUYXNrc0RpYWxvZ1xuICAgICAgICBvbkRvbmU9eygpID0+IHNldFNob3dCYXNoZXNEaWFsb2coZmFsc2UpfVxuICAgICAgICB0b29sVXNlQ29udGV4dD17Z2V0VG9vbFVzZUNvbnRleHQoXG4gICAgICAgICAgbWVzc2FnZXMsXG4gICAgICAgICAgW10sXG4gICAgICAgICAgbmV3IEFib3J0Q29udHJvbGxlcigpLFxuICAgICAgICAgIG1haW5Mb29wTW9kZWwsXG4gICAgICAgICl9XG4gICAgICAgIGluaXRpYWxEZXRhaWxUYXNrSWQ9e1xuICAgICAgICAgIHR5cGVvZiBzaG93QmFzaGVzRGlhbG9nID09PSAnc3RyaW5nJyA/IHNob3dCYXNoZXNEaWFsb2cgOiB1bmRlZmluZWRcbiAgICAgICAgfVxuICAgICAgLz5cbiAgICApXG4gIH1cblxuICBpZiAoaXNBZ2VudFN3YXJtc0VuYWJsZWQoKSAmJiBzaG93VGVhbXNEaWFsb2cpIHtcbiAgICByZXR1cm4gKFxuICAgICAgPFRlYW1zRGlhbG9nXG4gICAgICAgIGluaXRpYWxUZWFtcz17Y2FjaGVkVGVhbXN9XG4gICAgICAgIG9uRG9uZT17KCkgPT4ge1xuICAgICAgICAgIHNldFNob3dUZWFtc0RpYWxvZyhmYWxzZSlcbiAgICAgICAgfX1cbiAgICAgIC8+XG4gICAgKVxuICB9XG5cbiAgaWYgKGZlYXR1cmUoJ1FVSUNLX1NFQVJDSCcpKSB7XG4gICAgY29uc3QgaW5zZXJ0V2l0aFNwYWNpbmcgPSAodGV4dDogc3RyaW5nKSA9PiB7XG4gICAgICBjb25zdCBjdXJzb3JDaGFyID0gaW5wdXRbY3Vyc29yT2Zmc2V0IC0gMV0gPz8gJyAnXG4gICAgICBpbnNlcnRUZXh0QXRDdXJzb3IoL1xccy8udGVzdChjdXJzb3JDaGFyKSA/IHRleHQgOiBgICR7dGV4dH1gKVxuICAgIH1cbiAgICBpZiAoc2hvd1F1aWNrT3Blbikge1xuICAgICAgcmV0dXJuIChcbiAgICAgICAgPFF1aWNrT3BlbkRpYWxvZ1xuICAgICAgICAgIG9uRG9uZT17KCkgPT4gc2V0U2hvd1F1aWNrT3BlbihmYWxzZSl9XG4gICAgICAgICAgb25JbnNlcnQ9e2luc2VydFdpdGhTcGFjaW5nfVxuICAgICAgICAvPlxuICAgICAgKVxuICAgIH1cbiAgICBpZiAoc2hvd0dsb2JhbFNlYXJjaCkge1xuICAgICAgcmV0dXJuIChcbiAgICAgICAgPEdsb2JhbFNlYXJjaERpYWxvZ1xuICAgICAgICAgIG9uRG9uZT17KCkgPT4gc2V0U2hvd0dsb2JhbFNlYXJjaChmYWxzZSl9XG4gICAgICAgICAgb25JbnNlcnQ9e2luc2VydFdpdGhTcGFjaW5nfVxuICAgICAgICAvPlxuICAgICAgKVxuICAgIH1cbiAgfVxuXG4gIGlmIChmZWF0dXJlKCdISVNUT1JZX1BJQ0tFUicpICYmIHNob3dIaXN0b3J5UGlja2VyKSB7XG4gICAgcmV0dXJuIChcbiAgICAgIDxIaXN0b3J5U2VhcmNoRGlhbG9nXG4gICAgICAgIGluaXRpYWxRdWVyeT17aW5wdXR9XG4gICAgICAgIG9uU2VsZWN0PXtlbnRyeSA9PiB7XG4gICAgICAgICAgY29uc3QgZW50cnlNb2RlID0gZ2V0TW9kZUZyb21JbnB1dChlbnRyeS5kaXNwbGF5KVxuICAgICAgICAgIGNvbnN0IHZhbHVlID0gZ2V0VmFsdWVGcm9tSW5wdXQoZW50cnkuZGlzcGxheSlcbiAgICAgICAgICBvbk1vZGVDaGFuZ2UoZW50cnlNb2RlKVxuICAgICAgICAgIHRyYWNrQW5kU2V0SW5wdXQodmFsdWUpXG4gICAgICAgICAgc2V0UGFzdGVkQ29udGVudHMoZW50cnkucGFzdGVkQ29udGVudHMpXG4gICAgICAgICAgc2V0Q3Vyc29yT2Zmc2V0KHZhbHVlLmxlbmd0aClcbiAgICAgICAgICBzZXRTaG93SGlzdG9yeVBpY2tlcihmYWxzZSlcbiAgICAgICAgfX1cbiAgICAgICAgb25DYW5jZWw9eygpID0+IHNldFNob3dIaXN0b3J5UGlja2VyKGZhbHNlKX1cbiAgICAgIC8+XG4gICAgKVxuICB9XG5cbiAgLy8gU2hvdyBsb29wIG1vZGUgbWVudSB3aGVuIHJlcXVlc3RlZCAoYW50LW9ubHksIGVsaW1pbmF0ZWQgZnJvbSBleHRlcm5hbCBidWlsZHMpXG4gIGlmIChtb2RlbFBpY2tlckVsZW1lbnQpIHtcbiAgICByZXR1cm4gbW9kZWxQaWNrZXJFbGVtZW50XG4gIH1cblxuICBpZiAoZmFzdE1vZGVQaWNrZXJFbGVtZW50KSB7XG4gICAgcmV0dXJuIGZhc3RNb2RlUGlja2VyRWxlbWVudFxuICB9XG5cbiAgaWYgKHRoaW5raW5nVG9nZ2xlRWxlbWVudCkge1xuICAgIHJldHVybiB0aGlua2luZ1RvZ2dsZUVsZW1lbnRcbiAgfVxuXG4gIGlmIChzaG93QnJpZGdlRGlhbG9nKSB7XG4gICAgcmV0dXJuIChcbiAgICAgIDxCcmlkZ2VEaWFsb2dcbiAgICAgICAgb25Eb25lPXsoKSA9PiB7XG4gICAgICAgICAgc2V0U2hvd0JyaWRnZURpYWxvZyhmYWxzZSlcbiAgICAgICAgICBzZWxlY3RGb290ZXJJdGVtKG51bGwpXG4gICAgICAgIH19XG4gICAgICAvPlxuICAgIClcbiAgfVxuXG4gIGNvbnN0IGJhc2VQcm9wczogQmFzZVRleHRJbnB1dFByb3BzID0ge1xuICAgIG11bHRpbGluZTogdHJ1ZSxcbiAgICBvblN1Ym1pdCxcbiAgICBvbkNoYW5nZSxcbiAgICB2YWx1ZTogaGlzdG9yeU1hdGNoXG4gICAgICA/IGdldFZhbHVlRnJvbUlucHV0KFxuICAgICAgICAgIHR5cGVvZiBoaXN0b3J5TWF0Y2ggPT09ICdzdHJpbmcnXG4gICAgICAgICAgICA/IGhpc3RvcnlNYXRjaFxuICAgICAgICAgICAgOiBoaXN0b3J5TWF0Y2guZGlzcGxheSxcbiAgICAgICAgKVxuICAgICAgOiBpbnB1dCxcbiAgICAvLyBIaXN0b3J5IG5hdmlnYXRpb24gaXMgaGFuZGxlZCB2aWEgVGV4dElucHV0IHByb3BzIChvbkhpc3RvcnlVcC9vbkhpc3RvcnlEb3duKSxcbiAgICAvLyBOT1QgdmlhIHVzZUtleWJpbmRpbmdzLiBUaGlzIGFsbG93cyB1c2VUZXh0SW5wdXQncyB1cE9ySGlzdG9yeVVwL2Rvd25Pckhpc3RvcnlEb3duXG4gICAgLy8gdG8gdHJ5IGN1cnNvciBtb3ZlbWVudCBmaXJzdCBhbmQgb25seSBmYWxsIHRocm91Z2ggdG8gaGlzdG9yeSBuYXZpZ2F0aW9uIHdoZW4gdGhlXG4gICAgLy8gY3Vyc29yIGNhbid0IG1vdmUgZnVydGhlciAoaW1wb3J0YW50IGZvciB3cmFwcGVkIHRleHQgYW5kIG11bHRpLWxpbmUgaW5wdXQpLlxuICAgIG9uSGlzdG9yeVVwOiBoYW5kbGVIaXN0b3J5VXAsXG4gICAgb25IaXN0b3J5RG93bjogaGFuZGxlSGlzdG9yeURvd24sXG4gICAgb25IaXN0b3J5UmVzZXQ6IHJlc2V0SGlzdG9yeSxcbiAgICBwbGFjZWhvbGRlcixcbiAgICBvbkV4aXQsXG4gICAgb25FeGl0TWVzc2FnZTogKHNob3csIGtleSkgPT4gc2V0RXhpdE1lc3NhZ2UoeyBzaG93LCBrZXkgfSksXG4gICAgb25JbWFnZVBhc3RlLFxuICAgIGNvbHVtbnM6IHRleHRJbnB1dENvbHVtbnMsXG4gICAgbWF4VmlzaWJsZUxpbmVzLFxuICAgIGRpc2FibGVDdXJzb3JNb3ZlbWVudEZvclVwRG93bktleXM6XG4gICAgICBzdWdnZXN0aW9ucy5sZW5ndGggPiAwIHx8ICEhZm9vdGVySXRlbVNlbGVjdGVkLFxuICAgIGRpc2FibGVFc2NhcGVEb3VibGVQcmVzczogc3VnZ2VzdGlvbnMubGVuZ3RoID4gMCxcbiAgICBjdXJzb3JPZmZzZXQsXG4gICAgb25DaGFuZ2VDdXJzb3JPZmZzZXQ6IHNldEN1cnNvck9mZnNldCxcbiAgICBvblBhc3RlOiBvblRleHRQYXN0ZSxcbiAgICBvbklzUGFzdGluZ0NoYW5nZTogc2V0SXNQYXN0aW5nLFxuICAgIGZvY3VzOiAhaXNTZWFyY2hpbmdIaXN0b3J5ICYmICFpc01vZGFsT3ZlcmxheUFjdGl2ZSAmJiAhZm9vdGVySXRlbVNlbGVjdGVkLFxuICAgIHNob3dDdXJzb3I6XG4gICAgICAhZm9vdGVySXRlbVNlbGVjdGVkICYmICFpc1NlYXJjaGluZ0hpc3RvcnkgJiYgIWN1cnNvckF0SW1hZ2VDaGlwLFxuICAgIGFyZ3VtZW50SGludDogY29tbWFuZEFyZ3VtZW50SGludCxcbiAgICBvblVuZG86IGNhblVuZG9cbiAgICAgID8gKCkgPT4ge1xuICAgICAgICAgIGNvbnN0IHByZXZpb3VzU3RhdGUgPSB1bmRvKClcbiAgICAgICAgICBpZiAocHJldmlvdXNTdGF0ZSkge1xuICAgICAgICAgICAgdHJhY2tBbmRTZXRJbnB1dChwcmV2aW91c1N0YXRlLnRleHQpXG4gICAgICAgICAgICBzZXRDdXJzb3JPZmZzZXQocHJldmlvdXNTdGF0ZS5jdXJzb3JPZmZzZXQpXG4gICAgICAgICAgICBzZXRQYXN0ZWRDb250ZW50cyhwcmV2aW91c1N0YXRlLnBhc3RlZENvbnRlbnRzKVxuICAgICAgICAgIH1cbiAgICAgICAgfVxuICAgICAgOiB1bmRlZmluZWQsXG4gICAgaGlnaGxpZ2h0czogY29tYmluZWRIaWdobGlnaHRzLFxuICAgIGlubGluZUdob3N0VGV4dCxcbiAgICBpbnB1dEZpbHRlcjogbGF6eVNwYWNlSW5wdXRGaWx0ZXIsXG4gIH1cblxuICBjb25zdCBnZXRCb3JkZXJDb2xvciA9ICgpOiBrZXlvZiBUaGVtZSA9PiB7XG4gICAgY29uc3QgbW9kZUNvbG9yczogUmVjb3JkPHN0cmluZywga2V5b2YgVGhlbWU+ID0ge1xuICAgICAgYmFzaDogJ2Jhc2hCb3JkZXInLFxuICAgIH1cblxuICAgIC8vIE1vZGUgY29sb3JzIHRha2UgcHJpb3JpdHksIHRoZW4gdGVhbW1hdGUgY29sb3IsIHRoZW4gZGVmYXVsdFxuICAgIGlmIChtb2RlQ29sb3JzW21vZGVdKSB7XG4gICAgICByZXR1cm4gbW9kZUNvbG9yc1ttb2RlXVxuICAgIH1cblxuICAgIC8vIEluLXByb2Nlc3MgdGVhbW1hdGVzIHJ1biBoZWFkbGVzcyAtIGRvbid0IGFwcGx5IHRlYW1tYXRlIGNvbG9ycyB0byBsZWFkZXIgVUlcbiAgICBpZiAoaXNJblByb2Nlc3NUZWFtbWF0ZSgpKSB7XG4gICAgICByZXR1cm4gJ3Byb21wdEJvcmRlcidcbiAgICB9XG5cbiAgICAvLyBDaGVjayBmb3IgdGVhbW1hdGUgY29sb3IgZnJvbSBlbnZpcm9ubWVudFxuICAgIGNvbnN0IHRlYW1tYXRlQ29sb3JOYW1lID0gZ2V0VGVhbW1hdGVDb2xvcigpXG4gICAgaWYgKFxuICAgICAgdGVhbW1hdGVDb2xvck5hbWUgJiZcbiAgICAgIEFHRU5UX0NPTE9SUy5pbmNsdWRlcyh0ZWFtbWF0ZUNvbG9yTmFtZSBhcyBBZ2VudENvbG9yTmFtZSlcbiAgICApIHtcbiAgICAgIHJldHVybiBBR0VOVF9DT0xPUl9UT19USEVNRV9DT0xPUlt0ZWFtbWF0ZUNvbG9yTmFtZSBhcyBBZ2VudENvbG9yTmFtZV1cbiAgICB9XG5cbiAgICByZXR1cm4gJ3Byb21wdEJvcmRlcidcbiAgfVxuXG4gIGlmIChpc0V4dGVybmFsRWRpdG9yQWN0aXZlKSB7XG4gICAgcmV0dXJuIChcbiAgICAgIDxCb3hcbiAgICAgICAgZmxleERpcmVjdGlvbj1cInJvd1wiXG4gICAgICAgIGFsaWduSXRlbXM9XCJjZW50ZXJcIlxuICAgICAgICBqdXN0aWZ5Q29udGVudD1cImNlbnRlclwiXG4gICAgICAgIGJvcmRlckNvbG9yPXtnZXRCb3JkZXJDb2xvcigpfVxuICAgICAgICBib3JkZXJTdHlsZT1cInJvdW5kXCJcbiAgICAgICAgYm9yZGVyTGVmdD17ZmFsc2V9XG4gICAgICAgIGJvcmRlclJpZ2h0PXtmYWxzZX1cbiAgICAgICAgYm9yZGVyQm90dG9tXG4gICAgICAgIHdpZHRoPVwiMTAwJVwiXG4gICAgICA+XG4gICAgICAgIDxUZXh0IGRpbUNvbG9yIGl0YWxpYz5cbiAgICAgICAgICBTYXZlIGFuZCBjbG9zZSBlZGl0b3IgdG8gY29udGludWUuLi5cbiAgICAgICAgPC9UZXh0PlxuICAgICAgPC9Cb3g+XG4gICAgKVxuICB9XG5cbiAgY29uc3QgdGV4dElucHV0RWxlbWVudCA9IGlzVmltTW9kZUVuYWJsZWQoKSA/IChcbiAgICA8VmltVGV4dElucHV0XG4gICAgICB7Li4uYmFzZVByb3BzfVxuICAgICAgaW5pdGlhbE1vZGU9e3ZpbU1vZGV9XG4gICAgICBvbk1vZGVDaGFuZ2U9e3NldFZpbU1vZGV9XG4gICAgLz5cbiAgKSA6IChcbiAgICA8VGV4dElucHV0IHsuLi5iYXNlUHJvcHN9IC8+XG4gIClcblxuICByZXR1cm4gKFxuICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiIG1hcmdpblRvcD17YnJpZWZPd25zR2FwID8gMCA6IDF9PlxuICAgICAgeyFpc0Z1bGxzY3JlZW5FbnZFbmFibGVkKCkgJiYgPFByb21wdElucHV0UXVldWVkQ29tbWFuZHMgLz59XG4gICAgICB7aGFzU3VwcHJlc3NlZERpYWxvZ3MgJiYgKFxuICAgICAgICA8Qm94IG1hcmdpblRvcD17MX0gbWFyZ2luTGVmdD17Mn0+XG4gICAgICAgICAgPFRleHQgZGltQ29sb3I+V2FpdGluZyBmb3IgcGVybWlzc2lvbuKApjwvVGV4dD5cbiAgICAgICAgPC9Cb3g+XG4gICAgICApfVxuICAgICAgPFByb21wdElucHV0U3Rhc2hOb3RpY2UgaGFzU3Rhc2g9e3N0YXNoZWRQcm9tcHQgIT09IHVuZGVmaW5lZH0gLz5cbiAgICAgIHtzd2FybUJhbm5lciA/IChcbiAgICAgICAgPD5cbiAgICAgICAgICA8VGV4dCBjb2xvcj17c3dhcm1CYW5uZXIuYmdDb2xvcn0+XG4gICAgICAgICAgICB7c3dhcm1CYW5uZXIudGV4dCA/IChcbiAgICAgICAgICAgICAgPD5cbiAgICAgICAgICAgICAgICB7J+KUgCcucmVwZWF0KFxuICAgICAgICAgICAgICAgICAgTWF0aC5tYXgoMCwgY29sdW1ucyAtIHN0cmluZ1dpZHRoKHN3YXJtQmFubmVyLnRleHQpIC0gNCksXG4gICAgICAgICAgICAgICAgKX1cbiAgICAgICAgICAgICAgICA8VGV4dCBiYWNrZ3JvdW5kQ29sb3I9e3N3YXJtQmFubmVyLmJnQ29sb3J9IGNvbG9yPVwiaW52ZXJzZVRleHRcIj5cbiAgICAgICAgICAgICAgICAgIHsnICd9XG4gICAgICAgICAgICAgICAgICB7c3dhcm1CYW5uZXIudGV4dH17JyAnfVxuICAgICAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICAgICAgICB7J+KUgOKUgCd9XG4gICAgICAgICAgICAgIDwvPlxuICAgICAgICAgICAgKSA6IChcbiAgICAgICAgICAgICAgJ+KUgCcucmVwZWF0KGNvbHVtbnMpXG4gICAgICAgICAgICApfVxuICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICA8Qm94IGZsZXhEaXJlY3Rpb249XCJyb3dcIiB3aWR0aD1cIjEwMCVcIj5cbiAgICAgICAgICAgIDxQcm9tcHRJbnB1dE1vZGVJbmRpY2F0b3JcbiAgICAgICAgICAgICAgbW9kZT17bW9kZX1cbiAgICAgICAgICAgICAgaXNMb2FkaW5nPXtpc0xvYWRpbmd9XG4gICAgICAgICAgICAgIHZpZXdpbmdBZ2VudE5hbWU9e3ZpZXdpbmdBZ2VudE5hbWV9XG4gICAgICAgICAgICAgIHZpZXdpbmdBZ2VudENvbG9yPXt2aWV3aW5nQWdlbnRDb2xvcn1cbiAgICAgICAgICAgIC8+XG4gICAgICAgICAgICA8Qm94IGZsZXhHcm93PXsxfSBmbGV4U2hyaW5rPXsxfSBvbkNsaWNrPXtoYW5kbGVJbnB1dENsaWNrfT5cbiAgICAgICAgICAgICAge3RleHRJbnB1dEVsZW1lbnR9XG4gICAgICAgICAgICA8L0JveD5cbiAgICAgICAgICA8L0JveD5cbiAgICAgICAgICA8VGV4dCBjb2xvcj17c3dhcm1CYW5uZXIuYmdDb2xvcn0+eyfilIAnLnJlcGVhdChjb2x1bW5zKX08L1RleHQ+XG4gICAgICAgIDwvPlxuICAgICAgKSA6IChcbiAgICAgICAgPEJveFxuICAgICAgICAgIGZsZXhEaXJlY3Rpb249XCJyb3dcIlxuICAgICAgICAgIGFsaWduSXRlbXM9XCJmbGV4LXN0YXJ0XCJcbiAgICAgICAgICBqdXN0aWZ5Q29udGVudD1cImZsZXgtc3RhcnRcIlxuICAgICAgICAgIGJvcmRlckNvbG9yPXtnZXRCb3JkZXJDb2xvcigpfVxuICAgICAgICAgIGJvcmRlclN0eWxlPVwicm91bmRcIlxuICAgICAgICAgIGJvcmRlckxlZnQ9e2ZhbHNlfVxuICAgICAgICAgIGJvcmRlclJpZ2h0PXtmYWxzZX1cbiAgICAgICAgICBib3JkZXJCb3R0b21cbiAgICAgICAgICB3aWR0aD1cIjEwMCVcIlxuICAgICAgICAgIGJvcmRlclRleHQ9e2J1aWxkQm9yZGVyVGV4dChcbiAgICAgICAgICAgIHNob3dGYXN0SWNvbiA/PyBmYWxzZSxcbiAgICAgICAgICAgIHNob3dGYXN0SWNvbkhpbnQsXG4gICAgICAgICAgICBmYXN0TW9kZUNvb2xkb3duLFxuICAgICAgICAgICl9XG4gICAgICAgID5cbiAgICAgICAgICA8UHJvbXB0SW5wdXRNb2RlSW5kaWNhdG9yXG4gICAgICAgICAgICBtb2RlPXttb2RlfVxuICAgICAgICAgICAgaXNMb2FkaW5nPXtpc0xvYWRpbmd9XG4gICAgICAgICAgICB2aWV3aW5nQWdlbnROYW1lPXt2aWV3aW5nQWdlbnROYW1lfVxuICAgICAgICAgICAgdmlld2luZ0FnZW50Q29sb3I9e3ZpZXdpbmdBZ2VudENvbG9yfVxuICAgICAgICAgIC8+XG4gICAgICAgICAgPEJveCBmbGV4R3Jvdz17MX0gZmxleFNocmluaz17MX0gb25DbGljaz17aGFuZGxlSW5wdXRDbGlja30+XG4gICAgICAgICAgICB7dGV4dElucHV0RWxlbWVudH1cbiAgICAgICAgICA8L0JveD5cbiAgICAgICAgPC9Cb3g+XG4gICAgICApfVxuICAgICAgPFByb21wdElucHV0Rm9vdGVyXG4gICAgICAgIGFwaUtleVN0YXR1cz17YXBpS2V5U3RhdHVzfVxuICAgICAgICBkZWJ1Zz17ZGVidWd9XG4gICAgICAgIGV4aXRNZXNzYWdlPXtleGl0TWVzc2FnZX1cbiAgICAgICAgdmltTW9kZT17aXNWaW1Nb2RlRW5hYmxlZCgpID8gdmltTW9kZSA6IHVuZGVmaW5lZH1cbiAgICAgICAgbW9kZT17bW9kZX1cbiAgICAgICAgYXV0b1VwZGF0ZXJSZXN1bHQ9e2F1dG9VcGRhdGVyUmVzdWx0fVxuICAgICAgICBpc0F1dG9VcGRhdGluZz17aXNBdXRvVXBkYXRpbmd9XG4gICAgICAgIHZlcmJvc2U9e3ZlcmJvc2V9XG4gICAgICAgIG9uQXV0b1VwZGF0ZXJSZXN1bHQ9e29uQXV0b1VwZGF0ZXJSZXN1bHR9XG4gICAgICAgIG9uQ2hhbmdlSXNVcGRhdGluZz17c2V0SXNBdXRvVXBkYXRpbmd9XG4gICAgICAgIHN1Z2dlc3Rpb25zPXtzdWdnZXN0aW9uc31cbiAgICAgICAgc2VsZWN0ZWRTdWdnZXN0aW9uPXtzZWxlY3RlZFN1Z2dlc3Rpb259XG4gICAgICAgIG1heENvbHVtbldpZHRoPXttYXhDb2x1bW5XaWR0aH1cbiAgICAgICAgdG9vbFBlcm1pc3Npb25Db250ZXh0PXtlZmZlY3RpdmVUb29sUGVybWlzc2lvbkNvbnRleHR9XG4gICAgICAgIGhlbHBPcGVuPXtoZWxwT3Blbn1cbiAgICAgICAgc3VwcHJlc3NIaW50PXtpbnB1dC5sZW5ndGggPiAwfVxuICAgICAgICBpc0xvYWRpbmc9e2lzTG9hZGluZ31cbiAgICAgICAgdGFza3NTZWxlY3RlZD17dGFza3NTZWxlY3RlZH1cbiAgICAgICAgdGVhbXNTZWxlY3RlZD17dGVhbXNTZWxlY3RlZH1cbiAgICAgICAgYnJpZGdlU2VsZWN0ZWQ9e2JyaWRnZVNlbGVjdGVkfVxuICAgICAgICB0bXV4U2VsZWN0ZWQ9e3RtdXhTZWxlY3RlZH1cbiAgICAgICAgdGVhbW1hdGVGb290ZXJJbmRleD17dGVhbW1hdGVGb290ZXJJbmRleH1cbiAgICAgICAgaWRlU2VsZWN0aW9uPXtpZGVTZWxlY3Rpb259XG4gICAgICAgIG1jcENsaWVudHM9e21jcENsaWVudHN9XG4gICAgICAgIGlzUGFzdGluZz17aXNQYXN0aW5nfVxuICAgICAgICBpc0lucHV0V3JhcHBlZD17aXNJbnB1dFdyYXBwZWR9XG4gICAgICAgIG1lc3NhZ2VzPXttZXNzYWdlc31cbiAgICAgICAgaXNTZWFyY2hpbmc9e2lzU2VhcmNoaW5nSGlzdG9yeX1cbiAgICAgICAgaGlzdG9yeVF1ZXJ5PXtoaXN0b3J5UXVlcnl9XG4gICAgICAgIHNldEhpc3RvcnlRdWVyeT17c2V0SGlzdG9yeVF1ZXJ5fVxuICAgICAgICBoaXN0b3J5RmFpbGVkTWF0Y2g9e2hpc3RvcnlGYWlsZWRNYXRjaH1cbiAgICAgICAgb25PcGVuVGFza3NEaWFsb2c9e1xuICAgICAgICAgIGlzRnVsbHNjcmVlbkVudkVuYWJsZWQoKSA/IGhhbmRsZU9wZW5UYXNrc0RpYWxvZyA6IHVuZGVmaW5lZFxuICAgICAgICB9XG4gICAgICAvPlxuICAgICAge2lzRnVsbHNjcmVlbkVudkVuYWJsZWQoKSA/IG51bGwgOiBhdXRvTW9kZU9wdEluRGlhbG9nfVxuICAgICAge2lzRnVsbHNjcmVlbkVudkVuYWJsZWQoKSA/IChcbiAgICAgICAgLy8gcG9zaXRpb249YWJzb2x1dGUgdGFrZXMgemVybyBsYXlvdXQgaGVpZ2h0IHNvIHRoZSBzcGlubmVyXG4gICAgICAgIC8vIGRvZXNuJ3Qgc2hpZnQgd2hlbiBhIG5vdGlmaWNhdGlvbiBhcHBlYXJzL2Rpc2FwcGVhcnMuIFlvZ2FcbiAgICAgICAgLy8gYW5jaG9ycyBhYnNvbHV0ZSBjaGlsZHJlbiBhdCB0aGUgcGFyZW50J3MgY29udGVudC1ib3ggb3JpZ2luO1xuICAgICAgICAvLyBtYXJnaW5Ub3A9LTEgcHVsbHMgaXQgaW50byB0aGUgbWFyZ2luVG9wPTEgZ2FwIHJvdyBhYm92ZSB0aGVcbiAgICAgICAgLy8gcHJvbXB0IGJvcmRlci4gSW4gYnJpZWYgbW9kZSB0aGVyZSBpcyBubyBzdWNoIGdhcCAoYnJpZWZPd25zR2FwXG4gICAgICAgIC8vIHN0cmlwcyBvdXIgbWFyZ2luVG9wKSBhbmQgQnJpZWZTcGlubmVyIHNpdHMgZmx1c2ggYWdhaW5zdCB0aGVcbiAgICAgICAgLy8gYm9yZGVyIOKAlCBtYXJnaW5Ub3A9LTIgc2tpcHMgb3ZlciB0aGUgc3Bpbm5lciBjb250ZW50IGludG9cbiAgICAgICAgLy8gQnJpZWZTcGlubmVyJ3Mgb3duIG1hcmdpblRvcD0xIGJsYW5rIHJvdy4gaGVpZ2h0PTEgK1xuICAgICAgICAvLyBvdmVyZmxvdz1oaWRkZW4gY2xpcHMgbXVsdGktbGluZSBub3RpZmljYXRpb25zIHRvIGEgc2luZ2xlIHJvdy5cbiAgICAgICAgLy8gZmxleC1lbmQgYW5jaG9ycyB0aGUgYm90dG9tIGxpbmUgc28gdGhlIHZpc2libGUgcm93IGlzIGFsd2F5c1xuICAgICAgICAvLyB0aGUgbW9zdCByZWNlbnQuIFN1cHByZXNzZWQgd2hpbGUgdGhlIHNsYXNoIG92ZXJsYXkgb3JcbiAgICAgICAgLy8gYXV0by1tb2RlIG9wdC1pbiBkaWFsb2cgaXMgdXAgYnkgaGVpZ2h0PTAgKE5PVCB1bm1vdW50KSDigJQgdGhpc1xuICAgICAgICAvLyBCb3ggcmVuZGVycyBsYXRlciBpbiB0cmVlIG9yZGVyIHNvIGl0IHdvdWxkIHBhaW50IG92ZXIgdGhlaXJcbiAgICAgICAgLy8gYm90dG9tIHJvdy4gS2VlcGluZyBOb3RpZmljYXRpb25zIG1vdW50ZWQgcHJldmVudHMgQXV0b1VwZGF0ZXInc1xuICAgICAgICAvLyBpbml0aWFsLWNoZWNrIGVmZmVjdCBmcm9tIHJlLWZpcmluZyBvbiBldmVyeSBzbGFzaC1jb21wbGV0aW9uXG4gICAgICAgIC8vIHRvZ2dsZSAoUFIjMjI0MTMpLlxuICAgICAgICA8Qm94XG4gICAgICAgICAgcG9zaXRpb249XCJhYnNvbHV0ZVwiXG4gICAgICAgICAgbWFyZ2luVG9wPXticmllZk93bnNHYXAgPyAtMiA6IC0xfVxuICAgICAgICAgIGhlaWdodD17c3VnZ2VzdGlvbnMubGVuZ3RoID09PSAwICYmICFzaG93QXV0b01vZGVPcHRJbiA/IDEgOiAwfVxuICAgICAgICAgIHdpZHRoPVwiMTAwJVwiXG4gICAgICAgICAgcGFkZGluZ0xlZnQ9ezJ9XG4gICAgICAgICAgcGFkZGluZ1JpZ2h0PXsxfVxuICAgICAgICAgIGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIlxuICAgICAgICAgIGp1c3RpZnlDb250ZW50PVwiZmxleC1lbmRcIlxuICAgICAgICAgIG92ZXJmbG93PVwiaGlkZGVuXCJcbiAgICAgICAgPlxuICAgICAgICAgIDxOb3RpZmljYXRpb25zXG4gICAgICAgICAgICBhcGlLZXlTdGF0dXM9e2FwaUtleVN0YXR1c31cbiAgICAgICAgICAgIGF1dG9VcGRhdGVyUmVzdWx0PXthdXRvVXBkYXRlclJlc3VsdH1cbiAgICAgICAgICAgIGRlYnVnPXtkZWJ1Z31cbiAgICAgICAgICAgIGlzQXV0b1VwZGF0aW5nPXtpc0F1dG9VcGRhdGluZ31cbiAgICAgICAgICAgIHZlcmJvc2U9e3ZlcmJvc2V9XG4gICAgICAgICAgICBtZXNzYWdlcz17bWVzc2FnZXN9XG4gICAgICAgICAgICBvbkF1dG9VcGRhdGVyUmVzdWx0PXtvbkF1dG9VcGRhdGVyUmVzdWx0fVxuICAgICAgICAgICAgb25DaGFuZ2VJc1VwZGF0aW5nPXtzZXRJc0F1dG9VcGRhdGluZ31cbiAgICAgICAgICAgIGlkZVNlbGVjdGlvbj17aWRlU2VsZWN0aW9ufVxuICAgICAgICAgICAgbWNwQ2xpZW50cz17bWNwQ2xpZW50c31cbiAgICAgICAgICAgIGlzSW5wdXRXcmFwcGVkPXtpc0lucHV0V3JhcHBlZH1cbiAgICAgICAgICAvPlxuICAgICAgICA8L0JveD5cbiAgICAgICkgOiBudWxsfVxuICAgIDwvQm94PlxuICApXG59XG5cbi8qKlxuICogQ29tcHV0ZSB0aGUgaW5pdGlhbCBwYXN0ZSBJRCBieSBmaW5kaW5nIHRoZSBtYXggSUQgdXNlZCBpbiBleGlzdGluZyBtZXNzYWdlcy5cbiAqIFRoaXMgaGFuZGxlcyAtLWNvbnRpbnVlLy0tcmVzdW1lIHNjZW5hcmlvcyB3aGVyZSB3ZSBuZWVkIHRvIGF2b2lkIElEIGNvbGxpc2lvbnMuXG4gKi9cbmZ1bmN0aW9uIGdldEluaXRpYWxQYXN0ZUlkKG1lc3NhZ2VzOiBNZXNzYWdlW10pOiBudW1iZXIge1xuICBsZXQgbWF4SWQgPSAwXG4gIGZvciAoY29uc3QgbWVzc2FnZSBvZiBtZXNzYWdlcykge1xuICAgIGlmIChtZXNzYWdlLnR5cGUgPT09ICd1c2VyJykge1xuICAgICAgLy8gQ2hlY2sgaW1hZ2UgcGFzdGUgSURzXG4gICAgICBpZiAobWVzc2FnZS5pbWFnZVBhc3RlSWRzKSB7XG4gICAgICAgIGZvciAoY29uc3QgaWQgb2YgbWVzc2FnZS5pbWFnZVBhc3RlSWRzKSB7XG4gICAgICAgICAgaWYgKGlkID4gbWF4SWQpIG1heElkID0gaWRcbiAgICAgICAgfVxuICAgICAgfVxuICAgICAgLy8gQ2hlY2sgdGV4dCBwYXN0ZSByZWZlcmVuY2VzIGluIG1lc3NhZ2UgY29udGVudFxuICAgICAgaWYgKEFycmF5LmlzQXJyYXkobWVzc2FnZS5tZXNzYWdlLmNvbnRlbnQpKSB7XG4gICAgICAgIGZvciAoY29uc3QgYmxvY2sgb2YgbWVzc2FnZS5tZXNzYWdlLmNvbnRlbnQpIHtcbiAgICAgICAgICBpZiAoYmxvY2sudHlwZSA9PT0gJ3RleHQnKSB7XG4gICAgICAgICAgICBjb25zdCByZWZzID0gcGFyc2VSZWZlcmVuY2VzKGJsb2NrLnRleHQpXG4gICAgICAgICAgICBmb3IgKGNvbnN0IHJlZiBvZiByZWZzKSB7XG4gICAgICAgICAgICAgIGlmIChyZWYuaWQgPiBtYXhJZCkgbWF4SWQgPSByZWYuaWRcbiAgICAgICAgICAgIH1cbiAgICAgICAgICB9XG4gICAgICAgIH1cbiAgICAgIH1cbiAgICB9XG4gIH1cbiAgcmV0dXJuIG1heElkICsgMVxufVxuXG5mdW5jdGlvbiBidWlsZEJvcmRlclRleHQoXG4gIHNob3dGYXN0SWNvbjogYm9vbGVhbixcbiAgc2hvd0Zhc3RJY29uSGludDogYm9vbGVhbixcbiAgZmFzdE1vZGVDb29sZG93bjogYm9vbGVhbixcbik6IEJvcmRlclRleHRPcHRpb25zIHwgdW5kZWZpbmVkIHtcbiAgaWYgKCFzaG93RmFzdEljb24pIHJldHVybiB1bmRlZmluZWRcbiAgY29uc3QgZmFzdFNlZyA9IHNob3dGYXN0SWNvbkhpbnRcbiAgICA/IGAke2dldEZhc3RJY29uU3RyaW5nKHRydWUsIGZhc3RNb2RlQ29vbGRvd24pfSAke2NoYWxrLmRpbSgnL2Zhc3QnKX1gXG4gICAgOiBnZXRGYXN0SWNvblN0cmluZyh0cnVlLCBmYXN0TW9kZUNvb2xkb3duKVxuICByZXR1cm4ge1xuICAgIGNvbnRlbnQ6IGAgJHtmYXN0U2VnfSBgLFxuICAgIHBvc2l0aW9uOiAndG9wJyxcbiAgICBhbGlnbjogJ2VuZCcsXG4gICAgb2Zmc2V0OiAwLFxuICB9XG59XG5cbmV4cG9ydCBkZWZhdWx0IFJlYWN0Lm1lbW8oUHJvbXB0SW5wdXQpXG4iXSwibWFwcGluZ3MiOiJBQUFBLFNBQVNBLE9BQU8sUUFBUSxZQUFZO0FBQ3BDLE9BQU9DLEtBQUssTUFBTSxPQUFPO0FBQ3pCLE9BQU8sS0FBS0MsSUFBSSxNQUFNLE1BQU07QUFDNUIsT0FBTyxLQUFLQyxLQUFLLE1BQU0sT0FBTztBQUM5QixTQUNFQyxXQUFXLEVBQ1hDLFNBQVMsRUFDVEMsT0FBTyxFQUNQQyxNQUFNLEVBQ05DLFFBQVEsRUFDUkMsb0JBQW9CLFFBQ2YsT0FBTztBQUNkLFNBQVNDLGdCQUFnQixRQUFRLDhCQUE4QjtBQUMvRCxTQUFTQyxlQUFlLFFBQVEsOEJBQThCO0FBQzlELFNBQ0UsS0FBS0MsY0FBYyxFQUNuQkMsaUJBQWlCLFFBQ1osZ0NBQWdDO0FBQ3ZDLFNBQ0UsS0FBS0MsMERBQTBELEVBQy9EQyxRQUFRLFFBQ0gsaUNBQWlDO0FBQ3hDLFNBQ0UsS0FBS0MsUUFBUSxFQUNiQyxXQUFXLEVBQ1hDLGdCQUFnQixFQUNoQkMsY0FBYyxRQUNULHVCQUF1QjtBQUM5QixjQUFjQyxVQUFVLFFBQVEsNEJBQTRCO0FBQzVELFNBQVNDLE1BQU0sUUFBUSxrQkFBa0I7QUFDekMsU0FDRUMsdUJBQXVCLEVBQ3ZCQyxjQUFjLFFBQ1Qsa0NBQWtDO0FBQ3pDLE9BQU9DLFNBQVMsTUFBTSxZQUFZO0FBQ2xDLFNBQVNDLHdCQUF3QixRQUFRLGdDQUFnQztBQUN6RSxTQUNFQyx5QkFBeUIsRUFDekJDLG9CQUFvQixRQUNmLHFDQUFxQztBQUM1QyxTQUFTQyxjQUFjLFFBQVEsNkJBQTZCO0FBQzVELFNBQVNDLG9CQUFvQixRQUFRLDZDQUE2QztBQUNsRixTQUFTQyxnQ0FBZ0MsUUFBUSwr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
