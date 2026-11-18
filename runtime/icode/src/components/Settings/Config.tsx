import { c as _c } from "react/compiler-runtime";
// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import { feature } from 'bun:bundle';
import { LOOM_PRODUCT_NAME } from '../../constants/product.js';
import { Box, Text, useTheme, useThemeSetting, useTerminalFocus } from '../../ink.js';
import type { KeyboardEvent } from '../../ink/events/keyboard-event.js';
import * as React from 'react';
import { useState, useCallback } from 'react';
import { useKeybinding, useKeybindings } from '../../keybindings/useKeybinding.js';
import figures from 'figures';
import { type GlobalConfig, saveGlobalConfig, getCurrentProjectConfig, type OutputStyle } from '../../utils/config.js';
import { normalizeApiKeyForConfig } from '../../utils/authPortable.js';
import { getGlobalConfig, getAutoUpdaterDisabledReason, formatAutoUpdaterDisabledReason, getRemoteControlAtStartup } from '../../utils/config.js';
import chalk from 'chalk';
import { permissionModeTitle, permissionModeFromString, toExternalPermissionMode, isExternalPermissionMode, EXTERNAL_PERMISSION_MODES, PERMISSION_MODES, type ExternalPermissionMode, type PermissionMode } from '../../utils/permissions/PermissionMode.js';
import { getAutoModeEnabledState, hasAutoModeOptInAnySource, transitionPlanAutoMode } from '../../utils/permissions/permissionSetup.js';
import { logError } from '../../utils/log.js';
import { logEvent, type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from 'src/services/analytics/index.js';
import { isBridgeEnabled } from '../../bridge/bridgeEnabled.js';
import { ThemePicker } from '../ThemePicker.js';
import { useAppState, useSetAppState, useAppStateStore } from '../../state/AppState.js';
import { ModelPicker } from '../ModelPicker.js';
import { modelDisplayString, isOpus1mMergeEnabled } from '../../utils/model/model.js';
import { isBilledAsExtraUsage } from '../../utils/extraUsage.js';
import { ClaudeMdExternalIncludesDialog } from '../ClaudeMdExternalIncludesDialog.js';
import { ChannelDowngradeDialog, type ChannelDowngradeChoice } from '../ChannelDowngradeDialog.js';
import { Dialog } from '../design-system/Dialog.js';
import { Select } from '../CustomSelect/index.js';
import { OutputStylePicker } from '../OutputStylePicker.js';
import { LanguagePicker } from '../LanguagePicker.js';
import { getExternalClaudeMdIncludes, getMemoryFiles, hasExternalClaudeMdIncludes } from 'src/utils/claudemd.js';
import { KeyboardShortcutHint } from '../design-system/KeyboardShortcutHint.js';
import { ConfigurableShortcutHint } from '../ConfigurableShortcutHint.js';
import { Byline } from '../design-system/Byline.js';
import { useTabHeaderFocus } from '../design-system/Tabs.js';
import { useIsInsideModal } from '../../context/modalContext.js';
import { SearchBox } from '../SearchBox.js';
import { isSupportedTerminal, hasAccessToIDEExtensionDiffFeature } from '../../utils/ide.js';
import { getInitialSettings, getSettingsForSource, updateSettingsForSource } from '../../utils/settings/settings.js';
import { getUserMsgOptIn, setUserMsgOptIn } from '../../bootstrap/state.js';
import { DEFAULT_OUTPUT_STYLE_NAME } from 'src/constants/outputStyles.js';
import { isEnvTruthy, isRunningOnHomespace } from 'src/utils/envUtils.js';
import type { LocalJSXCommandContext, CommandResultDisplay } from '../../commands.js';
import { getFeatureValue_CACHED_MAY_BE_STALE } from '../../services/analytics/growthbook.js';
import { isAgentSwarmsEnabled } from '../../utils/agentSwarmsEnabled.js';
import { getCliTeammateModeOverride, clearCliTeammateModeOverride } from '../../utils/swarm/backends/teammateModeSnapshot.js';
import { getHardcodedTeammateModelFallback } from '../../utils/swarm/teammateModel.js';
import { useSearchInput } from '../../hooks/useSearchInput.js';
import { useTerminalSize } from '../../hooks/useTerminalSize.js';
import { clearFastModeCooldown, FAST_MODE_MODEL_DISPLAY, isFastModeAvailable, isFastModeEnabled, getFastModeModel, isFastModeSupportedByModel } from '../../utils/fastMode.js';
import { isFullscreenEnvEnabled } from '../../utils/fullscreen.js';
type Props = {
  onClose: (result?: string, options?: {
    display?: CommandResultDisplay;
  }) => void;
  context: LocalJSXCommandContext;
  setTabsHidden: (hidden: boolean) => void;
  onIsSearchModeChange?: (inSearchMode: boolean) => void;
  contentHeight?: number;
};
type SettingBase = {
  id: string;
  label: string;
} | {
  id: string;
  label: React.ReactNode;
  searchText: string;
};
type Setting = (SettingBase & {
  value: boolean;
  onChange(value: boolean): void;
  type: 'boolean';
}) | (SettingBase & {
  value: string;
  options: string[];
  onChange(value: string): void;
  type: 'enum';
}) | (SettingBase & {
  // For enums that are set by a custom component, we don't need to pass options,
  // but we still need a value to display in the top-level config menu
  value: string;
  onChange(value: string): void;
  type: 'managedEnum';
});
type SubMenu = 'Theme' | 'Model' | 'TeammateModel' | 'ExternalIncludes' | 'OutputStyle' | 'ChannelDowngrade' | 'Language' | 'EnableAutoUpdates';
export function Config({
  onClose,
  context,
  setTabsHidden,
  onIsSearchModeChange,
  contentHeight
}: Props): React.ReactNode {
  const {
    headerFocused,
    focusHeader
  } = useTabHeaderFocus();
  const insideModal = useIsInsideModal();
  const [, setTheme] = useTheme();
  const themeSetting = useThemeSetting();
  const [globalConfig, setGlobalConfig] = useState(getGlobalConfig());
  const initialConfig = React.useRef(getGlobalConfig());
  const [settingsData, setSettingsData] = useState(getInitialSettings());
  const initialSettingsData = React.useRef(getInitialSettings());
  const [currentOutputStyle, setCurrentOutputStyle] = useState<OutputStyle>(settingsData?.outputStyle || DEFAULT_OUTPUT_STYLE_NAME);
  const initialOutputStyle = React.useRef(currentOutputStyle);
  const [currentLanguage, setCurrentLanguage] = useState<string | undefined>(settingsData?.language);
  const initialLanguage = React.useRef(currentLanguage);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [scrollOffset, setScrollOffset] = useState(0);
  const [isSearchMode, setIsSearchMode] = useState(true);
  const isTerminalFocused = useTerminalFocus();
  const {
    rows
  } = useTerminalSize();
  // contentHeight is set by Settings.tsx (same value passed to Tabs to fix
  // pane height across all tabs — prevents layout jank when switching).
  // Reserve ~10 rows for chrome (search box, gaps, footer, scroll hints).
  // Fallback calc for standalone rendering (tests).
  const paneCap = contentHeight ?? Math.min(Math.floor(rows * 0.8), 30);
  const maxVisible = Math.max(5, paneCap - 10);
  const mainLoopModel = useAppState(s => s.mainLoopModel);
  const verbose = useAppState(s_0 => s_0.verbose);
  const thinkingEnabled = useAppState(s_1 => s_1.thinkingEnabled);
  const isFastMode = useAppState(s_2 => isFastModeEnabled() ? s_2.fastMode : false);
  const promptSuggestionEnabled = useAppState(s_3 => s_3.promptSuggestionEnabled);
  // Show auto in the default-mode dropdown when the user has opted in OR the
  // config is fully 'enabled' — even if currently circuit-broken ('disabled'),
  // an opted-in user should still see it in settings (it's a temporary state).
  const showAutoInDefaultModePicker = feature('TRANSCRIPT_CLASSIFIER') ? hasAutoModeOptInAnySource() || getAutoModeEnabledState() === 'enabled' : false;
  // Chat/Transcript view picker is visible to entitled users (pass the GB
  // gate) even if they haven't opted in this session — it IS the persistent
  // opt-in. 'chat' written here is read at next startup by main.tsx which
  // sets userMsgOptIn if still entitled.
  /* eslint-disable @typescript-eslint/no-require-imports */
  const showDefaultViewPicker = feature('KAIROS') || feature('KAIROS_BRIEF') ? (require('../../tools/BriefTool/BriefTool.js') as typeof import('../../tools/BriefTool/BriefTool.js')).isBriefEntitled() : false;
  /* eslint-enable @typescript-eslint/no-require-imports */
  const setAppState = useSetAppState();
  const [changes, setChanges] = useState<{
    [key: string]: unknown;
  }>({});
  const initialThinkingEnabled = React.useRef(thinkingEnabled);
  // Per-source settings snapshots for revert-on-escape. getInitialSettings()
  // returns merged-across-sources which can't tell us what to delete vs
  // restore; per-source snapshots + updateSettingsForSource's
  // undefined-deletes-key semantics can. Lazy-init via useState (no setter) to
  // avoid reading settings files on every render — useRef evaluates its arg
  // eagerly even though only the first result is kept.
  const [initialLocalSettings] = useState(() => getSettingsForSource('localSettings'));
  const [initialUserSettings] = useState(() => getSettingsForSource('userSettings'));
  const initialThemeSetting = React.useRef(themeSetting);
  // AppState fields Config may modify — snapshot once at mount.
  const store = useAppStateStore();
  const [initialAppState] = useState(() => {
    const s_4 = store.getState();
    return {
      mainLoopModel: s_4.mainLoopModel,
      mainLoopModelForSession: s_4.mainLoopModelForSession,
      verbose: s_4.verbose,
      thinkingEnabled: s_4.thinkingEnabled,
      fastMode: s_4.fastMode,
      promptSuggestionEnabled: s_4.promptSuggestionEnabled,
      isBriefOnly: s_4.isBriefOnly,
      replBridgeEnabled: s_4.replBridgeEnabled,
      replBridgeOutboundOnly: s_4.replBridgeOutboundOnly,
      settings: s_4.settings
    };
  });
  // Bootstrap state snapshot — userMsgOptIn is outside AppState, so
  // revertChanges needs to restore it separately. Without this, cycling
  // defaultView to 'chat' then Escape leaves the tool active while the
  // display filter reverts — the exact ambient-activation behavior this
  // PR's entitlement/opt-in split is meant to prevent.
  const [initialUserMsgOptIn] = useState(() => getUserMsgOptIn());
  // Set on first user-visible change; gates revertChanges() on Escape so
  // opening-then-closing doesn't trigger redundant disk writes.
  const isDirty = React.useRef(false);
  const [showThinkingWarning, setShowThinkingWarning] = useState(false);
  const [showSubmenu, setShowSubmenu] = useState<SubMenu | null>(null);
  const {
    query: searchQuery,
    setQuery: setSearchQuery,
    cursorOffset: searchCursorOffset
  } = useSearchInput({
    isActive: isSearchMode && showSubmenu === null && !headerFocused,
    onExit: () => setIsSearchMode(false),
    onExitUp: focusHeader,
    // Ctrl+C/D must reach Settings' useExitOnCtrlCD; 'd' also avoids
    // double-action (delete-char + exit-pending).
    passthroughCtrlKeys: ['c', 'd']
  });

  // Tell the parent when Config's own Esc handler is active so Settings cedes
  // confirm:no. Only true when search mode owns the keyboard — not when the
  // tab header is focused (then Settings must handle Esc-to-close).
  const ownsEsc = isSearchMode && !headerFocused;
  React.useEffect(() => {
    onIsSearchModeChange?.(ownsEsc);
  }, [ownsEsc, onIsSearchModeChange]);
  const isConnectedToIde = hasAccessToIDEExtensionDiffFeature(context.options.mcpClients);
  const isFileCheckpointingAvailable = !isEnvTruthy(process.env.LOOM_DISABLE_FILE_CHECKPOINTING);
  const memoryFiles = React.use(getMemoryFiles(true));
  const shouldShowExternalIncludesToggle = hasExternalClaudeMdIncludes(memoryFiles);
  const autoUpdaterDisabledReason = getAutoUpdaterDisabledReason();
  function onChangeMainModelConfig(value: string | null): void {
    const previousModel = mainLoopModel;
    logEvent('tengu_config_model_changed', {
      from_model: previousModel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
      to_model: value as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
    });
    setAppState(prev => ({
      ...prev,
      mainLoopModel: value,
      mainLoopModelForSession: null
    }));
    setChanges(prev_0 => {
      const valStr = modelDisplayString(value) + (isBilledAsExtraUsage(value, false, isOpus1mMergeEnabled()) ? ' · Billed as extra usage' : '');
      if ('model' in prev_0) {
        const {
          model,
          ...rest
        } = prev_0;
        return {
          ...rest,
          model: valStr
        };
      }
      return {
        ...prev_0,
        model: valStr
      };
    });
  }
  function onChangeVerbose(value_0: boolean): void {
    // Update the global config to persist the setting
    saveGlobalConfig(current => ({
      ...current,
      verbose: value_0
    }));
    setGlobalConfig({
      ...getGlobalConfig(),
      verbose: value_0
    });

    // Update the app state for immediate UI feedback
    setAppState(prev_1 => ({
      ...prev_1,
      verbose: value_0
    }));
    setChanges(prev_2 => {
      if ('verbose' in prev_2) {
        const {
          verbose: verbose_0,
          ...rest_0
        } = prev_2;
        return rest_0;
      }
      return {
        ...prev_2,
        verbose: value_0
      };
    });
  }

  // TODO: Add MCP servers
  const settingsItems: Setting[] = [
  // Global settings
  {
    id: 'autoCompactEnabled',
    label: 'Auto-compact',
    value: globalConfig.autoCompactEnabled,
    type: 'boolean' as const,
    onChange(autoCompactEnabled: boolean) {
      saveGlobalConfig(current_0 => ({
        ...current_0,
        autoCompactEnabled
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        autoCompactEnabled
      });
      logEvent('tengu_auto_compact_setting_changed', {
        enabled: autoCompactEnabled
      });
    }
  }, {
    id: 'spinnerTipsEnabled',
    label: 'Show tips',
    value: settingsData?.spinnerTipsEnabled ?? true,
    type: 'boolean' as const,
    onChange(spinnerTipsEnabled: boolean) {
      updateSettingsForSource('localSettings', {
        spinnerTipsEnabled
      });
      // Update local state to reflect the change immediately
      setSettingsData(prev_3 => ({
        ...prev_3,
        spinnerTipsEnabled
      }));
      logEvent('tengu_tips_setting_changed', {
        enabled: spinnerTipsEnabled
      });
    }
  }, {
    id: 'prefersReducedMotion',
    label: 'Reduce motion',
    value: settingsData?.prefersReducedMotion ?? false,
    type: 'boolean' as const,
    onChange(prefersReducedMotion: boolean) {
      updateSettingsForSource('localSettings', {
        prefersReducedMotion
      });
      setSettingsData(prev_4 => ({
        ...prev_4,
        prefersReducedMotion
      }));
      // Sync to AppState so components react immediately
      setAppState(prev_5 => ({
        ...prev_5,
        settings: {
          ...prev_5.settings,
          prefersReducedMotion
        }
      }));
      logEvent('tengu_reduce_motion_setting_changed', {
        enabled: prefersReducedMotion
      });
    }
  }, {
    id: 'thinkingEnabled',
    label: 'Thinking mode',
    value: thinkingEnabled ?? true,
    type: 'boolean' as const,
    onChange(enabled: boolean) {
      setAppState(prev_6 => ({
        ...prev_6,
        thinkingEnabled: enabled
      }));
      updateSettingsForSource('userSettings', {
        alwaysThinkingEnabled: enabled ? undefined : false
      });
      logEvent('tengu_thinking_toggled', {
        enabled
      });
    }
  },
  // Fast mode toggle (ant-only, eliminated from external builds)
  ...(isFastModeEnabled() && isFastModeAvailable() ? [{
    id: 'fastMode',
    label: `Fast mode (${FAST_MODE_MODEL_DISPLAY} only)`,
    value: !!isFastMode,
    type: 'boolean' as const,
    onChange(enabled_0: boolean) {
      clearFastModeCooldown();
      updateSettingsForSource('userSettings', {
        fastMode: enabled_0 ? true : undefined
      });
      if (enabled_0) {
        setAppState(prev_7 => ({
          ...prev_7,
          mainLoopModel: getFastModeModel(),
          mainLoopModelForSession: null,
          fastMode: true
        }));
        setChanges(prev_8 => ({
          ...prev_8,
          model: getFastModeModel(),
          'Fast mode': 'ON'
        }));
      } else {
        setAppState(prev_9 => ({
          ...prev_9,
          fastMode: false
        }));
        setChanges(prev_10 => ({
          ...prev_10,
          'Fast mode': 'OFF'
        }));
      }
    }
  }] : []), ...(getFeatureValue_CACHED_MAY_BE_STALE('tengu_chomp_inflection', false) ? [{
    id: 'promptSuggestionEnabled',
    label: 'Prompt suggestions',
    value: promptSuggestionEnabled,
    type: 'boolean' as const,
    onChange(enabled_1: boolean) {
      setAppState(prev_11 => ({
        ...prev_11,
        promptSuggestionEnabled: enabled_1
      }));
      updateSettingsForSource('userSettings', {
        promptSuggestionEnabled: enabled_1 ? undefined : false
      });
    }
  }] : []),
  ...(isFileCheckpointingAvailable ? [{
    id: 'fileCheckpointingEnabled',
    label: 'Rewind code (checkpoints)',
    value: globalConfig.fileCheckpointingEnabled,
    type: 'boolean' as const,
    onChange(enabled_3: boolean) {
      saveGlobalConfig(current_2 => ({
        ...current_2,
        fileCheckpointingEnabled: enabled_3
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        fileCheckpointingEnabled: enabled_3
      });
      logEvent('tengu_file_history_snapshots_setting_changed', {
        enabled: enabled_3
      });
    }
  }] : []), {
    id: 'verbose',
    label: 'Verbose output',
    value: verbose,
    type: 'boolean',
    onChange: onChangeVerbose
  }, {
    id: 'terminalProgressBarEnabled',
    label: 'Terminal progress bar',
    value: globalConfig.terminalProgressBarEnabled,
    type: 'boolean' as const,
    onChange(terminalProgressBarEnabled: boolean) {
      saveGlobalConfig(current_3 => ({
        ...current_3,
        terminalProgressBarEnabled
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        terminalProgressBarEnabled
      });
      logEvent('tengu_terminal_progress_bar_setting_changed', {
        enabled: terminalProgressBarEnabled
      });
    }
  }, ...(getFeatureValue_CACHED_MAY_BE_STALE('tengu_terminal_sidebar', false) ? [{
    id: 'showStatusInTerminalTab',
    label: 'Show status in terminal tab',
    value: globalConfig.showStatusInTerminalTab ?? false,
    type: 'boolean' as const,
    onChange(showStatusInTerminalTab: boolean) {
      saveGlobalConfig(current_4 => ({
        ...current_4,
        showStatusInTerminalTab
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        showStatusInTerminalTab
      });
      logEvent('tengu_terminal_tab_status_setting_changed', {
        enabled: showStatusInTerminalTab
      });
    }
  }] : []), {
    id: 'showTurnDuration',
    label: 'Show turn duration',
    value: globalConfig.showTurnDuration,
    type: 'boolean' as const,
    onChange(showTurnDuration: boolean) {
      saveGlobalConfig(current_5 => ({
        ...current_5,
        showTurnDuration
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        showTurnDuration
      });
      logEvent('tengu_show_turn_duration_setting_changed', {
        enabled: showTurnDuration
      });
    }
  }, {
    id: 'defaultPermissionMode',
    label: 'Default permission mode',
    value: settingsData?.permissions?.defaultMode || 'default',
    options: (() => {
      const priorityOrder: PermissionMode[] = ['default', 'plan'];
      const allModes: readonly PermissionMode[] = feature('TRANSCRIPT_CLASSIFIER') ? PERMISSION_MODES : EXTERNAL_PERMISSION_MODES;
      const excluded: PermissionMode[] = ['bypassPermissions'];
      if (feature('TRANSCRIPT_CLASSIFIER') && !showAutoInDefaultModePicker) {
        excluded.push('auto');
      }
      return [...priorityOrder, ...allModes.filter(m => !priorityOrder.includes(m) && !excluded.includes(m))];
    })(),
    type: 'enum' as const,
    onChange(mode: string) {
      const parsedMode = permissionModeFromString(mode);
      // Internal modes (e.g. auto) are stored directly
      const validatedMode = isExternalPermissionMode(parsedMode) ? toExternalPermissionMode(parsedMode) : parsedMode;
      const result = updateSettingsForSource('userSettings', {
        permissions: {
          ...settingsData?.permissions,
          defaultMode: validatedMode as ExternalPermissionMode
        }
      });
      if (result.error) {
        logError(result.error);
        return;
      }

      // Update local state to reflect the change immediately.
      // validatedMode is typed as the wide PermissionMode union but at
      // runtime is always a PERMISSION_MODES member (the options dropdown
      // is built from that array above), so this narrowing is sound.
      setSettingsData(prev_12 => ({
        ...prev_12,
        permissions: {
          ...prev_12?.permissions,
          defaultMode: validatedMode as (typeof PERMISSION_MODES)[number]
        }
      }));
      // Track changes
      setChanges(prev_13 => ({
        ...prev_13,
        defaultPermissionMode: mode
      }));
      logEvent('tengu_config_changed', {
        setting: 'defaultPermissionMode' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        value: mode as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
    }
  }, ...(feature('TRANSCRIPT_CLASSIFIER') && showAutoInDefaultModePicker ? [{
    id: 'useAutoModeDuringPlan',
    label: 'Use auto mode during plan',
    value: (settingsData as {
      useAutoModeDuringPlan?: boolean;
    } | undefined)?.useAutoModeDuringPlan ?? true,
    type: 'boolean' as const,
    onChange(useAutoModeDuringPlan: boolean) {
      updateSettingsForSource('userSettings', {
        useAutoModeDuringPlan
      });
      setSettingsData(prev_14 => ({
        ...prev_14,
        useAutoModeDuringPlan
      }));
      // Internal writes suppress the file watcher, so
      // applySettingsChange won't fire. Reconcile directly so
      // mid-plan toggles take effect immediately.
      setAppState(prev_15 => {
        const next = transitionPlanAutoMode(prev_15.toolPermissionContext);
        if (next === prev_15.toolPermissionContext) return prev_15;
        return {
          ...prev_15,
          toolPermissionContext: next
        };
      });
      setChanges(prev_16 => ({
        ...prev_16,
        'Use auto mode during plan': useAutoModeDuringPlan
      }));
    }
  }] : []), {
    id: 'respectGitignore',
    label: 'Respect .gitignore in file picker',
    value: globalConfig.respectGitignore,
    type: 'boolean' as const,
    onChange(respectGitignore: boolean) {
      saveGlobalConfig(current_6 => ({
        ...current_6,
        respectGitignore
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        respectGitignore
      });
      logEvent('tengu_respect_gitignore_setting_changed', {
        enabled: respectGitignore
      });
    }
  }, {
    id: 'copyFullResponse',
    label: 'Always copy full response (skip /copy picker)',
    value: globalConfig.copyFullResponse,
    type: 'boolean' as const,
    onChange(copyFullResponse: boolean) {
      saveGlobalConfig(current_7 => ({
        ...current_7,
        copyFullResponse
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        copyFullResponse
      });
      logEvent('tengu_config_changed', {
        setting: 'copyFullResponse' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        value: String(copyFullResponse) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
    }
  },
  // Copy-on-select is only meaningful with in-app selection (fullscreen
  // alt-screen mode). In inline mode the terminal emulator owns selection.
  ...(isFullscreenEnvEnabled() ? [{
    id: 'copyOnSelect',
    label: 'Copy on select',
    value: globalConfig.copyOnSelect ?? true,
    type: 'boolean' as const,
    onChange(copyOnSelect: boolean) {
      saveGlobalConfig(current_8 => ({
        ...current_8,
        copyOnSelect
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        copyOnSelect
      });
      logEvent('tengu_config_changed', {
        setting: 'copyOnSelect' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        value: String(copyOnSelect) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
    }
  }] : []),
  // autoUpdates setting is hidden - use DISABLE_AUTOUPDATER env var to control
  autoUpdaterDisabledReason ? {
    id: 'autoUpdatesChannel',
    label: 'Auto-update channel',
    value: 'disabled',
    type: 'managedEnum' as const,
    onChange() {}
  } : {
    id: 'autoUpdatesChannel',
    label: 'Auto-update channel',
    value: settingsData?.autoUpdatesChannel ?? 'latest',
    type: 'managedEnum' as const,
    onChange() {
      // Handled via toggleSetting -> 'ChannelDowngrade'
    }
  }, {
    id: 'theme',
    label: 'Theme',
    value: themeSetting,
    type: 'managedEnum',
    onChange: setTheme
  }, {
    id: 'notifChannel',
    label: feature('KAIROS') || feature('KAIROS_PUSH_NOTIFICATION') ? 'Local notifications' : 'Notifications',
    value: globalConfig.preferredNotifChannel,
    options: ['auto', 'iterm2', 'terminal_bell', 'iterm2_with_bell', 'kitty', 'ghostty', 'notifications_disabled'],
    type: 'enum',
    onChange(notifChannel: GlobalConfig['preferredNotifChannel']) {
      saveGlobalConfig(current_9 => ({
        ...current_9,
        preferredNotifChannel: notifChannel
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        preferredNotifChannel: notifChannel
      });
    }
  }, ...(feature('KAIROS') || feature('KAIROS_PUSH_NOTIFICATION') ? [{
    id: 'taskCompleteNotifEnabled',
    label: 'Push when idle',
    value: globalConfig.taskCompleteNotifEnabled ?? false,
    type: 'boolean' as const,
    onChange(taskCompleteNotifEnabled: boolean) {
      saveGlobalConfig(current_10 => ({
        ...current_10,
        taskCompleteNotifEnabled
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        taskCompleteNotifEnabled
      });
    }
  }, {
    id: 'inputNeededNotifEnabled',
    label: 'Push when input needed',
    value: globalConfig.inputNeededNotifEnabled ?? false,
    type: 'boolean' as const,
    onChange(inputNeededNotifEnabled: boolean) {
      saveGlobalConfig(current_11 => ({
        ...current_11,
        inputNeededNotifEnabled
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        inputNeededNotifEnabled
      });
    }
  }, {
    id: 'agentPushNotifEnabled',
    label: `Push when ${LOOM_PRODUCT_NAME} decides`,
    value: globalConfig.agentPushNotifEnabled ?? false,
    type: 'boolean' as const,
    onChange(agentPushNotifEnabled: boolean) {
      saveGlobalConfig(current_12 => ({
        ...current_12,
        agentPushNotifEnabled
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        agentPushNotifEnabled
      });
    }
  }] : []), {
    id: 'outputStyle',
    label: 'Output style',
    value: currentOutputStyle,
    type: 'managedEnum' as const,
    onChange: () => {} // handled by OutputStylePicker submenu
  }, ...(showDefaultViewPicker ? [{
    id: 'defaultView',
    label: 'What you see by default',
    // 'default' means the setting is unset — currently resolves to
    // transcript (main.tsx falls through when defaultView !== 'chat').
    // String() narrows the conditional-schema-spread union to string.
    value: settingsData?.defaultView === undefined ? 'default' : String(settingsData.defaultView),
    options: ['transcript', 'chat', 'default'],
    type: 'enum' as const,
    onChange(selected: string) {
      const defaultView = selected === 'default' ? undefined : selected as 'chat' | 'transcript';
      updateSettingsForSource('localSettings', {
        defaultView
      });
      setSettingsData(prev_17 => ({
        ...prev_17,
        defaultView
      }));
      const nextBrief = defaultView === 'chat';
      setAppState(prev_18 => {
        if (prev_18.isBriefOnly === nextBrief) return prev_18;
        return {
          ...prev_18,
          isBriefOnly: nextBrief
        };
      });
      // Keep userMsgOptIn in sync so the tool list follows the view.
      // Two-way now (same as /brief) — accepting a cache invalidation
      // is better than leaving the tool on after switching away.
      // Reverted on Escape via initialUserMsgOptIn snapshot.
      setUserMsgOptIn(nextBrief);
      setChanges(prev_19 => ({
        ...prev_19,
        'Default view': selected
      }));
      logEvent('tengu_default_view_setting_changed', {
        value: (defaultView ?? 'unset') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
    }
  }] : []), {
    id: 'language',
    label: 'Language',
    value: currentLanguage ?? 'Default (English)',
    type: 'managedEnum' as const,
    onChange: () => {} // handled by LanguagePicker submenu
  }, {
    id: 'editorMode',
    label: 'Editor mode',
    // Convert 'emacs' to 'normal' for backward compatibility
    value: globalConfig.editorMode === 'emacs' ? 'normal' : globalConfig.editorMode || 'normal',
    options: ['normal', 'vim'],
    type: 'enum',
    onChange(value_1: string) {
      saveGlobalConfig(current_13 => ({
        ...current_13,
        editorMode: value_1 as GlobalConfig['editorMode']
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        editorMode: value_1 as GlobalConfig['editorMode']
      });
      logEvent('tengu_editor_mode_changed', {
        mode: value_1 as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        source: 'config_panel' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
    }
  }, {
    id: 'prStatusFooterEnabled',
    label: 'Show PR status footer',
    value: globalConfig.prStatusFooterEnabled ?? true,
    type: 'boolean' as const,
    onChange(enabled_4: boolean) {
      saveGlobalConfig(current_14 => {
        if (current_14.prStatusFooterEnabled === enabled_4) return current_14;
        return {
          ...current_14,
          prStatusFooterEnabled: enabled_4
        };
      });
      setGlobalConfig({
        ...getGlobalConfig(),
        prStatusFooterEnabled: enabled_4
      });
      logEvent('tengu_pr_status_footer_setting_changed', {
        enabled: enabled_4
      });
    }
  }, {
    id: 'model',
    label: 'Model',
    value: mainLoopModel === null ? 'Default (recommended)' : mainLoopModel,
    type: 'managedEnum' as const,
    onChange: onChangeMainModelConfig
  }, ...(isConnectedToIde ? [{
    id: 'diffTool',
    label: 'Diff tool',
    value: globalConfig.diffTool ?? 'auto',
    options: ['terminal', 'auto'],
    type: 'enum' as const,
    onChange(diffTool: string) {
      saveGlobalConfig(current_15 => ({
        ...current_15,
        diffTool: diffTool as GlobalConfig['diffTool']
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        diffTool: diffTool as GlobalConfig['diffTool']
      });
      logEvent('tengu_diff_tool_changed', {
        tool: diffTool as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        source: 'config_panel' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
    }
  }] : []), ...(!isSupportedTerminal() ? [{
    id: 'autoConnectIde',
    label: 'Auto-connect to IDE (external terminal)',
    value: globalConfig.autoConnectIde ?? false,
    type: 'boolean' as const,
    onChange(autoConnectIde: boolean) {
      saveGlobalConfig(current_16 => ({
        ...current_16,
        autoConnectIde
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        autoConnectIde
      });
      logEvent('tengu_auto_connect_ide_changed', {
        enabled: autoConnectIde,
        source: 'config_panel' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
    }
  }] : []), {
    id: 'claudeInChromeDefaultEnabled',
    label: 'Claude in Chrome enabled by default',
    value: globalConfig.claudeInChromeDefaultEnabled ?? true,
    type: 'boolean' as const,
    onChange(enabled_5: boolean) {
      saveGlobalConfig(current_18 => ({
        ...current_18,
        claudeInChromeDefaultEnabled: enabled_5
      }));
      setGlobalConfig({
        ...getGlobalConfig(),
        claudeInChromeDefaultEnabled: enabled_5
      });
      logEvent('tengu_claude_in_chrome_setting_changed', {
        enabled: enabled_5
      });
    }
  },
  // Teammate mode (only shown when agent swarms are enabled)
  ...(isAgentSwarmsEnabled() ? (() => {
    const cliOverride = getCliTeammateModeOverride();
    const label = cliOverride ? `Teammate mode [overridden: ${cliOverride}]` : 'Teammate mode';
    return [{
      id: 'teammateMode',
      label,
      value: globalConfig.teammateMode ?? 'auto',
      options: ['auto', 'tmux', 'in-process'],
      type: 'enum' as const,
      onChange(mode_0: string) {
        if (mode_0 !== 'auto' && mode_0 !== 'tmux' && mode_0 !== 'in-process') {
          return;
        }
        // Clear CLI override and set new mode (pass mode to avoid race condition)
        clearCliTeammateModeOverride(mode_0);
        saveGlobalConfig(current_19 => ({
          ...current_19,
          teammateMode: mode_0
        }));
        setGlobalConfig({
          ...getGlobalConfig(),
          teammateMode: mode_0
        });
        logEvent('tengu_teammate_mode_changed', {
          mode: mode_0 as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
        });
      }
    }, {
      id: 'teammateDefaultModel',
      label: 'Default teammate model',
      value: teammateModelDisplayString(globalConfig.teammateDefaultModel),
      type: 'managedEnum' as const,
      onChange() {}
    }];
  })() : []),
  // Remote at startup toggle — gated on build flag + GrowthBook + policy
  ...(feature('BRIDGE_MODE') && isBridgeEnabled() ? [{
    id: 'remoteControlAtStartup',
    label: 'Enable Remote Control for all sessions',
    value: globalConfig.remoteControlAtStartup === undefined ? 'default' : String(globalConfig.remoteControlAtStartup),
    options: ['true', 'false', 'default'],
    type: 'enum' as const,
    onChange(selected_0: string) {
      if (selected_0 === 'default') {
        // Unset the config key so it falls back to the platform default
        saveGlobalConfig(current_20 => {
          if (current_20.remoteControlAtStartup === undefined) return current_20;
          const next_0 = {
            ...current_20
          };
          delete next_0.remoteControlAtStartup;
          return next_0;
        });
        setGlobalConfig({
          ...getGlobalConfig(),
          remoteControlAtStartup: undefined
        });
      } else {
        const enabled_6 = selected_0 === 'true';
        saveGlobalConfig(current_21 => {
          if (current_21.remoteControlAtStartup === enabled_6) return current_21;
          return {
            ...current_21,
            remoteControlAtStartup: enabled_6
          };
        });
        setGlobalConfig({
          ...getGlobalConfig(),
          remoteControlAtStartup: enabled_6
        });
      }
      // Sync to AppState so useReplBridge reacts immediately
      const resolved = getRemoteControlAtStartup();
      setAppState(prev_20 => {
        if (prev_20.replBridgeEnabled === resolved && !prev_20.replBridgeOutboundOnly) return prev_20;
        return {
          ...prev_20,
          replBridgeEnabled: resolved,
          replBridgeOutboundOnly: false
        };
      });
    }
  }] : []), ...(shouldShowExternalIncludesToggle ? [{
    id: 'showExternalIncludesDialog',
    label: 'External memory file includes',
    value: (() => {
      const projectConfig = getCurrentProjectConfig();
      if (projectConfig.hasClaudeMdExternalIncludesApproved) {
        return 'true';
      } else {
        return 'false';
      }
    })(),
    type: 'managedEnum' as const,
    onChange() {
      // Will be handled by toggleSetting function
    }
  }] : []), ...(process.env.LOOM_API_API_KEY && !isRunningOnHomespace() ? [{
    id: 'apiKey',
    label: <Text>
                Use custom API key:{' '}
                <Text bold>
                  {normalizeApiKeyForConfig(process.env.LOOM_API_API_KEY)}
                </Text>
              </Text>,
    searchText: 'Use custom API key',
    value: Boolean(process.env.LOOM_API_API_KEY && globalConfig.customApiKeyResponses?.approved?.includes(normalizeApiKeyForConfig(process.env.LOOM_API_API_KEY))),
    type: 'boolean' as const,
    onChange(useCustomKey: boolean) {
      saveGlobalConfig(current_22 => {
        const updated = {
          ...current_22
        };
        if (!updated.customApiKeyResponses) {
          updated.customApiKeyResponses = {
            approved: [],
            rejected: []
          };
        }
        if (!updated.customApiKeyResponses.approved) {
          updated.customApiKeyResponses = {
            ...updated.customApiKeyResponses,
            approved: []
          };
        }
        if (!updated.customApiKeyResponses.rejected) {
          updated.customApiKeyResponses = {
            ...updated.customApiKeyResponses,
            rejected: []
          };
        }
        if (process.env.LOOM_API_API_KEY) {
          const truncatedKey = normalizeApiKeyForConfig(process.env.LOOM_API_API_KEY);
          if (useCustomKey) {
            updated.customApiKeyResponses = {
              ...updated.customApiKeyResponses,
              approved: [...(updated.customApiKeyResponses.approved ?? []).filter(k => k !== truncatedKey), truncatedKey],
              rejected: (updated.customApiKeyResponses.rejected ?? []).filter(k_0 => k_0 !== truncatedKey)
            };
          } else {
            updated.customApiKeyResponses = {
              ...updated.customApiKeyResponses,
              approved: (updated.customApiKeyResponses.approved ?? []).filter(k_1 => k_1 !== truncatedKey),
              rejected: [...(updated.customApiKeyResponses.rejected ?? []).filter(k_2 => k_2 !== truncatedKey), truncatedKey]
            };
          }
        }
        return updated;
      });
      setGlobalConfig(getGlobalConfig());
    }
  }] : [])];

  // Filter settings based on search query
  const filteredSettingsItems = React.useMemo(() => {
    if (!searchQuery) return settingsItems;
    const lowerQuery = searchQuery.toLowerCase();
    return settingsItems.filter(setting => {
      if (setting.id.toLowerCase().includes(lowerQuery)) return true;
      const searchableText = 'searchText' in setting ? setting.searchText : setting.label;
      return searchableText.toLowerCase().includes(lowerQuery);
    });
  }, [settingsItems, searchQuery]);

  // Adjust selected index when filtered list shrinks, and keep the selected
  // item visible when maxVisible changes (e.g., terminal resize).
  React.useEffect(() => {
    if (selectedIndex >= filteredSettingsItems.length) {
      const newIndex = Math.max(0, filteredSettingsItems.length - 1);
      setSelectedIndex(newIndex);
      setScrollOffset(Math.max(0, newIndex - maxVisible + 1));
      return;
    }
    setScrollOffset(prev_21 => {
      if (selectedIndex < prev_21) return selectedIndex;
      if (selectedIndex >= prev_21 + maxVisible) return selectedIndex - maxVisible + 1;
      return prev_21;
    });
  }, [filteredSettingsItems.length, selectedIndex, maxVisible]);

  // Keep the selected item visible within the scroll window.
  // Called synchronously from navigation handlers to avoid a render frame
  // where the selected item falls outside the visible window.
  const adjustScrollOffset = useCallback((newIndex_0: number) => {
    setScrollOffset(prev_22 => {
      if (newIndex_0 < prev_22) return newIndex_0;
      if (newIndex_0 >= prev_22 + maxVisible) return newIndex_0 - maxVisible + 1;
      return prev_22;
    });
  }, [maxVisible]);

  // Enter: keep all changes (already persisted by onChange handlers), close
  // with a summary of what changed.
  const handleSaveAndClose = useCallback(() => {
    // Submenu handling: each submenu has its own Enter/Esc — don't close
    // the whole panel while one is open.
    if (showSubmenu !== null) {
      return;
    }
    // Log any changes that were made
    // TODO: Make these proper messages
    const formattedChanges: string[] = Object.entries(changes).map(([key, value_2]) => {
      logEvent('tengu_config_changed', {
        key: key as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        value: value_2 as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
      return `Set ${key} to ${chalk.bold(value_2)}`;
    });
    // Check for API key changes
    // On homespace, LOOM_API_API_KEY is preserved in process.env for child
    // processes but ignored by Loom itself (see auth.ts).
    const effectiveApiKey = isRunningOnHomespace() ? undefined : process.env.LOOM_API_API_KEY;
    const initialUsingCustomKey = Boolean(effectiveApiKey && initialConfig.current.customApiKeyResponses?.approved?.includes(normalizeApiKeyForConfig(effectiveApiKey)));
    const currentUsingCustomKey = Boolean(effectiveApiKey && globalConfig.customApiKeyResponses?.approved?.includes(normalizeApiKeyForConfig(effectiveApiKey)));
    if (initialUsingCustomKey !== currentUsingCustomKey) {
      formattedChanges.push(`${currentUsingCustomKey ? 'Enabled' : 'Disabled'} custom API key`);
      logEvent('tengu_config_changed', {
        key: 'env.LOOM_API_API_KEY' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        value: currentUsingCustomKey as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
    }
    if (globalConfig.theme !== initialConfig.current.theme) {
      formattedChanges.push(`Set theme to ${chalk.bold(globalConfig.theme)}`);
    }
    if (globalConfig.preferredNotifChannel !== initialConfig.current.preferredNotifChannel) {
      formattedChanges.push(`Set notifications to ${chalk.bold(globalConfig.preferredNotifChannel)}`);
    }
    if (currentOutputStyle !== initialOutputStyle.current) {
      formattedChanges.push(`Set output style to ${chalk.bold(currentOutputStyle)}`);
    }
    if (currentLanguage !== initialLanguage.current) {
      formattedChanges.push(`Set response language to ${chalk.bold(currentLanguage ?? 'Default (English)')}`);
    }
    if (globalConfig.editorMode !== initialConfig.current.editorMode) {
      formattedChanges.push(`Set editor mode to ${chalk.bold(globalConfig.editorMode || 'emacs')}`);
    }
    if (globalConfig.diffTool !== initialConfig.current.diffTool) {
      formattedChanges.push(`Set diff tool to ${chalk.bold(globalConfig.diffTool)}`);
    }
    if (globalConfig.autoConnectIde !== initialConfig.current.autoConnectIde) {
      formattedChanges.push(`${globalConfig.autoConnectIde ? 'Enabled' : 'Disabled'} auto-connect to IDE`);
    }
    if (globalConfig.autoCompactEnabled !== initialConfig.current.autoCompactEnabled) {
      formattedChanges.push(`${globalConfig.autoCompactEnabled ? 'Enabled' : 'Disabled'} auto-compact`);
    }
    if (globalConfig.respectGitignore !== initialConfig.current.respectGitignore) {
      formattedChanges.push(`${globalConfig.respectGitignore ? 'Enabled' : 'Disabled'} respect .gitignore in file picker`);
    }
    if (globalConfig.copyFullResponse !== initialConfig.current.copyFullResponse) {
      formattedChanges.push(`${globalConfig.copyFullResponse ? 'Enabled' : 'Disabled'} always copy full response`);
    }
    if (globalConfig.copyOnSelect !== initialConfig.current.copyOnSelect) {
      formattedChanges.push(`${globalConfig.copyOnSelect ? 'Enabled' : 'Disabled'} copy on select`);
    }
    if (globalConfig.terminalProgressBarEnabled !== initialConfig.current.terminalProgressBarEnabled) {
      formattedChanges.push(`${globalConfig.terminalProgressBarEnabled ? 'Enabled' : 'Disabled'} terminal progress bar`);
    }
    if (globalConfig.showStatusInTerminalTab !== initialConfig.current.showStatusInTerminalTab) {
      formattedChanges.push(`${globalConfig.showStatusInTerminalTab ? 'Enabled' : 'Disabled'} terminal tab status`);
    }
    if (globalConfig.showTurnDuration !== initialConfig.current.showTurnDuration) {
      formattedChanges.push(`${globalConfig.showTurnDuration ? 'Enabled' : 'Disabled'} turn duration`);
    }
    if (globalConfig.remoteControlAtStartup !== initialConfig.current.remoteControlAtStartup) {
      const remoteLabel = globalConfig.remoteControlAtStartup === undefined ? 'Reset Remote Control to default' : `${globalConfig.remoteControlAtStartup ? 'Enabled' : 'Disabled'} Remote Control for all sessions`;
      formattedChanges.push(remoteLabel);
    }
    if (settingsData?.autoUpdatesChannel !== initialSettingsData.current?.autoUpdatesChannel) {
      formattedChanges.push(`Set auto-update channel to ${chalk.bold(settingsData?.autoUpdatesChannel ?? 'latest')}`);
    }
    if (formattedChanges.length > 0) {
      onClose(formattedChanges.join('\n'));
    } else {
      onClose('Config dialog dismissed', {
        display: 'system'
      });
    }
  }, [showSubmenu, changes, globalConfig, mainLoopModel, currentOutputStyle, currentLanguage, settingsData?.autoUpdatesChannel, isFastModeEnabled() ? (settingsData as Record<string, unknown> | undefined)?.fastMode : undefined, onClose]);

  // Restore all state stores to their mount-time snapshots. Changes are
  // applied to disk/AppState immediately on toggle, so "cancel" means
  // actively writing the old values back.
  const revertChanges = useCallback(() => {
    // Theme: restores ThemeProvider React state. Must run before the global
    // config overwrite since setTheme internally calls saveGlobalConfig with
    // a partial update — we want the full snapshot to be the last write.
    if (themeSetting !== initialThemeSetting.current) {
      setTheme(initialThemeSetting.current);
    }
    // Global config: full overwrite from snapshot. saveGlobalConfig skips if
    // the returned ref equals current (test mode checks ref; prod writes to
    // disk but content is identical).
    saveGlobalConfig(() => initialConfig.current);
    // Settings files: restore each key Config may have touched. undefined
    // deletes the key (updateSettingsForSource customizer at settings.ts:368).
    const il = initialLocalSettings;
    updateSettingsForSource('localSettings', {
      spinnerTipsEnabled: il?.spinnerTipsEnabled,
      prefersReducedMotion: il?.prefersReducedMotion,
      defaultView: il?.defaultView,
      outputStyle: il?.outputStyle
    });
    const iu = initialUserSettings;
    updateSettingsForSource('userSettings', {
      alwaysThinkingEnabled: iu?.alwaysThinkingEnabled,
      fastMode: iu?.fastMode,
      promptSuggestionEnabled: iu?.promptSuggestionEnabled,
      autoUpdatesChannel: iu?.autoUpdatesChannel,
      minimumVersion: iu?.minimumVersion,
      language: iu?.language,
      ...(feature('TRANSCRIPT_CLASSIFIER') ? {
        useAutoModeDuringPlan: (iu as {
          useAutoModeDuringPlan?: boolean;
        } | undefined)?.useAutoModeDuringPlan
      } : {}),
      // ThemePicker's Ctrl+T writes this key directly — include it so the
      // disk state reverts along with the in-memory AppState.settings restore.
      syntaxHighlightingDisabled: iu?.syntaxHighlightingDisabled,
      // permissions: the defaultMode onChange (above) spreads the MERGED
      // settingsData.permissions into userSettings — project/policy allow/deny
      // arrays can leak to disk. Spread the full initial snapshot so the
      // mergeWith array-customizer (settings.ts:375) replaces leaked arrays.
      // Explicitly include defaultMode so undefined triggers the customizer's
      // delete path even when iu.permissions lacks that key.
      permissions: iu?.permissions === undefined ? undefined : {
        ...iu.permissions,
        defaultMode: iu.permissions.defaultMode
      }
    });
    // AppState: batch-restore all possibly-touched fields.
    const ia = initialAppState;
    setAppState(prev_23 => ({
      ...prev_23,
      mainLoopModel: ia.mainLoopModel,
      mainLoopModelForSession: ia.mainLoopModelForSession,
      verbose: ia.verbose,
      thinkingEnabled: ia.thinkingEnabled,
      fastMode: ia.fastMode,
      promptSuggestionEnabled: ia.promptSuggestionEnabled,
      isBriefOnly: ia.isBriefOnly,
      replBridgeEnabled: ia.replBridgeEnabled,
      replBridgeOutboundOnly: ia.replBridgeOutboundOnly,
      settings: ia.settings,
      // Reconcile auto-mode state after useAutoModeDuringPlan revert above —
      // the onChange handler may have activated/deactivated auto mid-plan.
      toolPermissionContext: transitionPlanAutoMode(prev_23.toolPermissionContext)
    }));
    // Bootstrap state: restore userMsgOptIn. Only touched by the defaultView
    // onChange above, so no feature() guard needed here (that path only
    // exists when showDefaultViewPicker is true).
    if (getUserMsgOptIn() !== initialUserMsgOptIn) {
      setUserMsgOptIn(initialUserMsgOptIn);
    }
  }, [themeSetting, setTheme, initialLocalSettings, initialUserSettings, initialAppState, initialUserMsgOptIn, setAppState]);

  // Escape: revert all changes (if any) and close.
  const handleEscape = useCallback(() => {
    if (showSubmenu !== null) {
      return;
    }
    if (isDirty.current) {
      revertChanges();
    }
    onClose('Config dialog dismissed', {
      display: 'system'
    });
  }, [showSubmenu, revertChanges, onClose]);

  // Disable when submenu is open so the submenu's Dialog handles ESC, and in
  // search mode so the onKeyDown handler (which clears-then-exits search)
  // wins — otherwise Escape in search would jump straight to revert+close.
  useKeybinding('confirm:no', handleEscape, {
    context: 'Settings',
    isActive: showSubmenu === null && !isSearchMode && !headerFocused
  });
  // Save-and-close fires on Enter only when not in search mode (Enter there
  // exits search to the list — see the isSearchMode branch in handleKeyDown).
  useKeybinding('settings:close', handleSaveAndClose, {
    context: 'Settings',
    isActive: showSubmenu === null && !isSearchMode && !headerFocused
  });

  // Settings navigation and toggle actions via configurable keybindings.
  // Only active when not in search mode and no submenu is open.
  const toggleSetting = useCallback(() => {
    const setting_0 = filteredSettingsItems[selectedIndex];
    if (!setting_0 || !setting_0.onChange) {
      return;
    }
    if (setting_0.type === 'boolean') {
      isDirty.current = true;
      setting_0.onChange(!setting_0.value);
      if (setting_0.id === 'thinkingEnabled') {
        const newValue = !setting_0.value;
        const backToInitial = newValue === initialThinkingEnabled.current;
        if (backToInitial) {
          setShowThinkingWarning(false);
        } else if (context.messages.some(m_0 => m_0.type === 'assistant')) {
          setShowThinkingWarning(true);
        }
      }
      return;
    }
    if (setting_0.id === 'theme' || setting_0.id === 'model' || setting_0.id === 'teammateDefaultModel' || setting_0.id === 'showExternalIncludesDialog' || setting_0.id === 'outputStyle' || setting_0.id === 'language') {
      // managedEnum items open a submenu — isDirty is set by the submenu's
      // completion callback, not here (submenu may be cancelled).
      switch (setting_0.id) {
        case 'theme':
          setShowSubmenu('Theme');
          setTabsHidden(true);
          return;
        case 'model':
          setShowSubmenu('Model');
          setTabsHidden(true);
          return;
        case 'teammateDefaultModel':
          setShowSubmenu('TeammateModel');
          setTabsHidden(true);
          return;
        case 'showExternalIncludesDialog':
          setShowSubmenu('ExternalIncludes');
          setTabsHidden(true);
          return;
        case 'outputStyle':
          setShowSubmenu('OutputStyle');
          setTabsHidden(true);
          return;
        case 'language':
          setShowSubmenu('Language');
          setTabsHidden(true);
          return;
      }
    }
    if (setting_0.id === 'autoUpdatesChannel') {
      if (autoUpdaterDisabledReason) {
        // Auto-updates are disabled - show enable dialog instead
        setShowSubmenu('EnableAutoUpdates');
        setTabsHidden(true);
        return;
      }
      const currentChannel = settingsData?.autoUpdatesChannel ?? 'latest';
      if (currentChannel === 'latest') {
        // Switching to stable - show downgrade dialog
        setShowSubmenu('ChannelDowngrade');
        setTabsHidden(true);
      } else {
        // Switching to latest - just do it and clear minimumVersion
        isDirty.current = true;
        updateSettingsForSource('userSettings', {
          autoUpdatesChannel: 'latest',
          minimumVersion: undefined
        });
        setSettingsData(prev_24 => ({
          ...prev_24,
          autoUpdatesChannel: 'latest',
          minimumVersion: undefined
        }));
        logEvent('tengu_autoupdate_channel_changed', {
          channel: 'latest' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
        });
      }
      return;
    }
    if (setting_0.type === 'enum') {
      isDirty.current = true;
      const currentIndex = setting_0.options.indexOf(setting_0.value);
      const nextIndex = (currentIndex + 1) % setting_0.options.length;
      setting_0.onChange(setting_0.options[nextIndex]!);
      return;
    }
  }, [autoUpdaterDisabledReason, filteredSettingsItems, selectedIndex, settingsData?.autoUpdatesChannel, setTabsHidden]);
  const moveSelection = (delta: -1 | 1): void => {
    setShowThinkingWarning(false);
    const newIndex_1 = Math.max(0, Math.min(filteredSettingsItems.length - 1, selectedIndex + delta));
    setSelectedIndex(newIndex_1);
    adjustScrollOffset(newIndex_1);
  };
  useKeybindings({
    'select:previous': () => {
      if (selectedIndex === 0) {
        // ↑ at top enters search mode so users can type-to-filter after
        // reaching the list boundary. Wheel-up (scroll:lineUp) clamps
        // instead — overshoot shouldn't move focus away from the list.
        setShowThinkingWarning(false);
        setIsSearchMode(true);
        setScrollOffset(0);
      } else {
        moveSelection(-1);
      }
    },
    'select:next': () => moveSelection(1),
    // Wheel. ScrollKeybindingHandler's scroll:line* returns false (not
    // consumed) when the ScrollBox content fits — which it always does
    // here because the list is paginated (slice). The event falls through
    // to this handler which navigates the list, clamping at boundaries.
    'scroll:lineUp': () => moveSelection(-1),
    'scroll:lineDown': () => moveSelection(1),
    'select:accept': toggleSetting,
    'settings:search': () => {
      setIsSearchMode(true);
      setSearchQuery('');
    }
  }, {
    context: 'Settings',
    isActive: showSubmenu === null && !isSearchMode && !headerFocused
  });

  // Combined key handling across search/list modes. Branch order mirrors
  // the original useInput gate priority: submenu and header short-circuit
  // first (their own handlers own input), then search vs. list.
  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    if (showSubmenu !== null) return;
    if (headerFocused) return;
    // Search mode: Esc clears then exits, Enter/↓ moves to the list.
    if (isSearchMode) {
      if (e.key === 'escape') {
        e.preventDefault();
        if (searchQuery.length > 0) {
          setSearchQuery('');
        } else {
          setIsSearchMode(false);
        }
        return;
      }
      if (e.key === 'return' || e.key === 'down' || e.key === 'wheeldown') {
        e.preventDefault();
        setIsSearchMode(false);
        setSelectedIndex(0);
        setScrollOffset(0);
      }
      return;
    }
    // List mode: left/right/tab cycle the selected option's value. These
    // keys used to switch tabs; now they only do so when the tab row is
    // explicitly focused (see headerFocused in Settings.tsx).
    if (e.key === 'left' || e.key === 'right' || e.key === 'tab') {
      e.preventDefault();
      toggleSetting();
      return;
    }
    // Fallback: printable characters (other than those bound to actions)
    // enter search mode. Carve out j/k// — useKeybindings (still on the
    // useInput path) consumes these via stopImmediatePropagation, but
    // onKeyDown dispatches independently so we must skip them explicitly.
    if (e.ctrl || e.meta) return;
    if (e.key === 'j' || e.key === 'k' || e.key === '/') return;
    if (e.key.length === 1 && e.key !== ' ') {
      e.preventDefault();
      setIsSearchMode(true);
      setSearchQuery(e.key);
    }
  }, [showSubmenu, headerFocused, isSearchMode, searchQuery, setSearchQuery, toggleSetting]);
  return <Box flexDirection="column" width="100%" tabIndex={0} autoFocus onKeyDown={handleKeyDown}>
      {showSubmenu === 'Theme' ? <>
          <ThemePicker onThemeSelect={setting_1 => {
        isDirty.current = true;
        setTheme(setting_1);
        setShowSubmenu(null);
        setTabsHidden(false);
      }} onCancel={() => {
        setShowSubmenu(null);
        setTabsHidden(false);
      }} hideEscToCancel skipExitHandling={true} // Skip exit handling as Config already handles it
      />
          <Box>
            <Text dimColor italic>
              <Byline>
                <KeyboardShortcutHint shortcut="Enter" action="select" />
                <ConfigurableShortcutHint action="confirm:no" context="Confirmation" fallback="Esc" description="cancel" />
              </Byline>
            </Text>
          </Box>
        </> : showSubmenu === 'Model' ? <>
          <ModelPicker initial={mainLoopModel} onSelect={(model_0, _effort) => {
        isDirty.current = true;
        onChangeMainModelConfig(model_0);
        setShowSubmenu(null);
        setTabsHidden(false);
      }} onCancel={() => {
        setShowSubmenu(null);
        setTabsHidden(false);
      }} showFastModeNotice={isFastModeEnabled() ? isFastMode && isFastModeSupportedByModel(mainLoopModel) && isFastModeAvailable() : false} />
          <Text dimColor>
            <Byline>
              <KeyboardShortcutHint shortcut="Enter" action="confirm" />
              <ConfigurableShortcutHint action="confirm:no" context="Confirmation" fallback="Esc" description="cancel" />
            </Byline>
          </Text>
        </> : showSubmenu === 'TeammateModel' ? <>
          <ModelPicker initial={globalConfig.teammateDefaultModel ?? null} skipSettingsWrite headerText="Default model for newly spawned teammates. The leader can override via the tool call's model parameter." onSelect={(model_1, _effort_0) => {
        setShowSubmenu(null);
        setTabsHidden(false);
        // First-open-then-Enter from unset: picker highlights "Default"
        // (initial=null) and confirming would write null, silently
        // switching Opus-fallback → follow-leader. Treat as no-op.
        if (globalConfig.teammateDefaultModel === undefined && model_1 === null) {
          return;
        }
        isDirty.current = true;
        saveGlobalConfig(current_23 => current_23.teammateDefaultModel === model_1 ? current_23 : {
          ...current_23,
          teammateDefaultModel: model_1
        });
        setGlobalConfig({
          ...getGlobalConfig(),
          teammateDefaultModel: model_1
        });
        setChanges(prev_25 => ({
          ...prev_25,
          teammateDefaultModel: teammateModelDisplayString(model_1)
        }));
        logEvent('tengu_teammate_default_model_changed', {
          model: model_1 as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
        });
      }} onCancel={() => {
        setShowSubmenu(null);
        setTabsHidden(false);
      }} />
          <Text dimColor>
            <Byline>
              <KeyboardShortcutHint shortcut="Enter" action="confirm" />
              <ConfigurableShortcutHint action="confirm:no" context="Confirmation" fallback="Esc" description="cancel" />
            </Byline>
          </Text>
        </> : showSubmenu === 'ExternalIncludes' ? <>
          <ClaudeMdExternalIncludesDialog onDone={() => {
        setShowSubmenu(null);
        setTabsHidden(false);
      }} externalIncludes={getExternalClaudeMdIncludes(memoryFiles)} />
          <Text dimColor>
            <Byline>
              <KeyboardShortcutHint shortcut="Enter" action="confirm" />
              <ConfigurableShortcutHint action="confirm:no" context="Confirmation" fallback="Esc" description="disable external includes" />
            </Byline>
          </Text>
        </> : showSubmenu === 'OutputStyle' ? <>
          <OutputStylePicker initialStyle={currentOutputStyle} onComplete={style => {
        isDirty.current = true;
        setCurrentOutputStyle(style ?? DEFAULT_OUTPUT_STYLE_NAME);
        setShowSubmenu(null);
        setTabsHidden(false);

        // Save to local settings
        updateSettingsForSource('localSettings', {
          outputStyle: style
        });
        void logEvent('tengu_output_style_changed', {
          style: (style ?? DEFAULT_OUTPUT_STYLE_NAME) as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          source: 'config_panel' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          settings_source: 'localSettings' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
        });
      }} onCancel={() => {
        setShowSubmenu(null);
        setTabsHidden(false);
      }} />
          <Text dimColor>
            <Byline>
              <KeyboardShortcutHint shortcut="Enter" action="confirm" />
              <ConfigurableShortcutHint action="confirm:no" context="Confirmation" fallback="Esc" description="cancel" />
            </Byline>
          </Text>
        </> : showSubmenu === 'Language' ? <>
          <LanguagePicker initialLanguage={currentLanguage} onComplete={language => {
        isDirty.current = true;
        setCurrentLanguage(language);
        setShowSubmenu(null);
        setTabsHidden(false);

        // Save to user settings
        updateSettingsForSource('userSettings', {
          language
        });
        void logEvent('tengu_language_changed', {
          language: (language ?? 'default') as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
          source: 'config_panel' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
        });
      }} onCancel={() => {
        setShowSubmenu(null);
        setTabsHidden(false);
      }} />
          <Text dimColor>
            <Byline>
              <KeyboardShortcutHint shortcut="Enter" action="confirm" />
              <ConfigurableShortcutHint action="confirm:no" context="Settings" fallback="Esc" description="cancel" />
            </Byline>
          </Text>
        </> : showSubmenu === 'EnableAutoUpdates' ? <Dialog title="Enable Auto-Updates" onCancel={() => {
      setShowSubmenu(null);
      setTabsHidden(false);
    }} hideBorder hideInputGuide>
          {autoUpdaterDisabledReason?.type !== 'config' ? <>
              <Text>
                {autoUpdaterDisabledReason?.type === 'env' ? 'Auto-updates are controlled by an environment variable and cannot be changed here.' : 'Auto-updates are disabled in development builds.'}
              </Text>
              {autoUpdaterDisabledReason?.type === 'env' && <Text dimColor>
                  Unset {autoUpdaterDisabledReason.envVar} to re-enable
                  auto-updates.
                </Text>}
            </> : <Select options={[{
        label: 'Enable with latest channel',
        value: 'latest'
      }, {
        label: 'Enable with stable channel',
        value: 'stable'
      }]} onChange={(channel: string) => {
        isDirty.current = true;
        setShowSubmenu(null);
        setTabsHidden(false);
        saveGlobalConfig(current_24 => ({
          ...current_24,
          autoUpdates: true
        }));
        setGlobalConfig({
          ...getGlobalConfig(),
          autoUpdates: true
        });
        updateSettingsForSource('userSettings', {
          autoUpdatesChannel: channel as 'latest' | 'stable',
          minimumVersion: undefined
        });
        setSettingsData(prev_26 => ({
          ...prev_26,
          autoUpdatesChannel: channel as 'latest' | 'stable',
          minimumVersion: undefined
        }));
        logEvent('tengu_autoupdate_enabled', {
          channel: channel as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
        });
      }} />}
        </Dialog> : showSubmenu === 'ChannelDowngrade' ? <ChannelDowngradeDialog currentVersion={MACRO.VERSION} onChoice={(choice: ChannelDowngradeChoice) => {
      setShowSubmenu(null);
      setTabsHidden(false);
      if (choice === 'cancel') {
        // User cancelled - don't change anything
        return;
      }
      isDirty.current = true;
      // Switch to stable channel
      const newSettings: {
        autoUpdatesChannel: 'stable';
        minimumVersion?: string;
      } = {
        autoUpdatesChannel: 'stable'
      };
      if (choice === 'stay') {
        // User wants to stay on current version until stable catches up
        newSettings.minimumVersion = MACRO.VERSION;
      }
      updateSettingsForSource('userSettings', newSettings);
      setSettingsData(prev_27 => ({
        ...prev_27,
        ...newSettings
      }));
      logEvent('tengu_autoupdate_channel_changed', {
        channel: 'stable' as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
        minimum_version_set: choice === 'stay'
      });
    }} /> : <Box flexDirection="column" gap={1} marginY={insideModal ? undefined : 1}>
          <SearchBox query={searchQuery} isFocused={isSearchMode && !headerFocused} isTerminalFocused={isTerminalFocused} cursorOffset={searchCursorOffset} placeholder="Search settings…" />
          <Box flexDirection="column">
            {filteredSettingsItems.length === 0 ? <Text dimColor italic>
                No settings match &quot;{searchQuery}&quot;
              </Text> : <>
                {scrollOffset > 0 && <Text dimColor>
                    {figures.arrowUp} {scrollOffset} more above
                  </Text>}
                {filteredSettingsItems.slice(scrollOffset, scrollOffset + maxVisible).map((setting_2, i) => {
            const actualIndex = scrollOffset + i;
            const isSelected = actualIndex === selectedIndex && !headerFocused && !isSearchMode;
            return <React.Fragment key={setting_2.id}>
                        <Box>
                          <Box width={44}>
                            <Text color={isSelected ? 'suggestion' : undefined}>
                              {isSelected ? figures.pointer : ' '}{' '}
                              {setting_2.label}
                            </Text>
                          </Box>
                          <Box key={isSelected ? 'selected' : 'unselected'}>
                            {setting_2.type === 'boolean' ? <>
                                <Text color={isSelected ? 'suggestion' : undefined}>
                                  {setting_2.value.toString()}
                                </Text>
                                {showThinkingWarning && setting_2.id === 'thinkingEnabled' && <Text color="warning">
                                      {' '}
                                      Changing thinking mode mid-conversation
                                      will increase latency and may reduce
                                      quality.
                                    </Text>}
                              </> : setting_2.id === 'theme' ? <Text color={isSelected ? 'suggestion' : undefined}>
                                {THEME_LABELS[setting_2.value.toString()] ?? setting_2.value.toString()}
                              </Text> : setting_2.id === 'notifChannel' ? <Text color={isSelected ? 'suggestion' : undefined}>
                                <NotifChannelLabel value={setting_2.value.toString()} />
                              </Text> : setting_2.id === 'defaultPermissionMode' ? <Text color={isSelected ? 'suggestion' : undefined}>
                                {permissionModeTitle(setting_2.value as PermissionMode)}
                              </Text> : setting_2.id === 'autoUpdatesChannel' && autoUpdaterDisabledReason ? <Box flexDirection="column">
                                <Text color={isSelected ? 'suggestion' : undefined}>
                                  disabled
                                </Text>
                                <Text dimColor>
                                  (
                                  {formatAutoUpdaterDisabledReason(autoUpdaterDisabledReason)}
                                  )
                                </Text>
                              </Box> : <Text color={isSelected ? 'suggestion' : undefined}>
                                {setting_2.value.toString()}
                              </Text>}
                          </Box>
                        </Box>
                      </React.Fragment>;
          })}
                {scrollOffset + maxVisible < filteredSettingsItems.length && <Text dimColor>
                    {figures.arrowDown}{' '}
                    {filteredSettingsItems.length - scrollOffset - maxVisible}{' '}
                    more below
                  </Text>}
              </>}
          </Box>
          {headerFocused ? <Text dimColor>
              <Byline>
                <KeyboardShortcutHint shortcut="←/→ tab" action="switch" />
                <KeyboardShortcutHint shortcut="↓" action="return" />
                <ConfigurableShortcutHint action="confirm:no" context="Settings" fallback="Esc" description="close" />
              </Byline>
            </Text> : isSearchMode ? <Text dimColor>
              <Byline>
                <Text>Type to filter</Text>
                <KeyboardShortcutHint shortcut="Enter/↓" action="select" />
                <KeyboardShortcutHint shortcut="↑" action="tabs" />
                <ConfigurableShortcutHint action="confirm:no" context="Settings" fallback="Esc" description="clear" />
              </Byline>
            </Text> : <Text dimColor>
              <Byline>
                <ConfigurableShortcutHint action="select:accept" context="Settings" fallback="Space" description="change" />
                <ConfigurableShortcutHint action="settings:close" context="Settings" fallback="Enter" description="save" />
                <ConfigurableShortcutHint action="settings:search" context="Settings" fallback="/" description="search" />
                <ConfigurableShortcutHint action="confirm:no" context="Settings" fallback="Esc" description="cancel" />
              </Byline>
            </Text>}
        </Box>}
    </Box>;
}
function teammateModelDisplayString(value: string | null | undefined): string {
  if (value === undefined) {
    return modelDisplayString(getHardcodedTeammateModelFallback());
  }
  if (value === null) return "Default (leader's model)";
  return modelDisplayString(value);
}
const THEME_LABELS: Record<string, string> = {
  auto: 'Auto (match terminal)',
  dark: 'Dark mode',
  light: 'Light mode',
  'dark-daltonized': 'Dark mode (colorblind-friendly)',
  'light-daltonized': 'Light mode (colorblind-friendly)',
  'dark-ansi': 'Dark mode (ANSI colors only)',
  'light-ansi': 'Light mode (ANSI colors only)'
};
function NotifChannelLabel(t0) {
  const $ = _c(4);
  const {
    value
  } = t0;
  switch (value) {
    case "auto":
      {
        return "Auto";
      }
    case "iterm2":
      {
        let t1;
        if ($[0] === Symbol.for("react.memo_cache_sentinel")) {
          t1 = <Text>iTerm2 <Text dimColor={true}>(OSC 9)</Text></Text>;
          $[0] = t1;
        } else {
          t1 = $[0];
        }
        return t1;
      }
    case "terminal_bell":
      {
        let t1;
        if ($[1] === Symbol.for("react.memo_cache_sentinel")) {
          t1 = <Text>Terminal Bell <Text dimColor={true}>(\a)</Text></Text>;
          $[1] = t1;
        } else {
          t1 = $[1];
        }
        return t1;
      }
    case "kitty":
      {
        let t1;
        if ($[2] === Symbol.for("react.memo_cache_sentinel")) {
          t1 = <Text>Kitty <Text dimColor={true}>(OSC 99)</Text></Text>;
          $[2] = t1;
        } else {
          t1 = $[2];
        }
        return t1;
      }
    case "ghostty":
      {
        let t1;
        if ($[3] === Symbol.for("react.memo_cache_sentinel")) {
          t1 = <Text>Ghostty <Text dimColor={true}>(OSC 777)</Text></Text>;
          $[3] = t1;
        } else {
          t1 = $[3];
        }
        return t1;
      }
    case "iterm2_with_bell":
      {
        return "iTerm2 w/ Bell";
      }
    case "notifications_disabled":
      {
        return "Disabled";
      }
    default:
      {
        return value;
      }
  }
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJmZWF0dXJlIiwiQm94IiwiVGV4dCIsInVzZVRoZW1lIiwidXNlVGhlbWVTZXR0aW5nIiwidXNlVGVybWluYWxGb2N1cyIsIktleWJvYXJkRXZlbnQiLCJSZWFjdCIsInVzZVN0YXRlIiwidXNlQ2FsbGJhY2siLCJ1c2VLZXliaW5kaW5nIiwidXNlS2V5YmluZGluZ3MiLCJmaWd1cmVzIiwiR2xvYmFsQ29uZmlnIiwic2F2ZUdsb2JhbENvbmZpZyIsImdldEN1cnJlbnRQcm9qZWN0Q29uZmlnIiwiT3V0cHV0U3R5bGUiLCJub3JtYWxpemVBcGlLZXlGb3JDb25maWciLCJnZXRHbG9iYWxDb25maWciLCJnZXRBdXRvVXBkYXRlckRpc2FibGVkUmVhc29uIiwiZm9ybWF0QXV0b1VwZGF0ZXJEaXNhYmxlZFJlYXNvbiIsImdldFJlbW90ZUNvbnRyb2xBdFN0YXJ0dXAiLCJjaGFsayIsInBlcm1pc3Npb25Nb2RlVGl0bGUiLCJwZXJtaXNzaW9uTW9kZUZyb21TdHJpbmciLCJ0b0V4dGVybmFsUGVybWlzc2lvbk1vZGUiLCJpc0V4dGVybmFsUGVybWlzc2lvbk1vZGUiLCJFWFRFUk5BTF9QRVJNSVNTSU9OX01PREVTIiwiUEVSTUlTU0lPTl9NT0RFUyIsIkV4dGVybmFsUGVybWlzc2lvbk1vZGUiLCJQZXJtaXNzaW9uTW9kZSIsImdldEF1dG9Nb2RlRW5hYmxlZFN0YXRlIiwiaGFzQXV0b01vZGVPcHRJbkFueVNvdXJjZSIsInRyYW5zaXRpb25QbGFuQXV0b01vZGUiLCJsb2dFcnJvciIsImxvZ0V2ZW50IiwiQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyIsImlzQnJpZGdlRW5hYmxlZCIsIlRoZW1lUGlja2VyIiwidXNlQXBwU3RhdGUiLCJ1c2VTZXRBcHBTdGF0ZSIsInVzZUFwcFN0YXRlU3RvcmUiLCJNb2RlbFBpY2tlciIsIm1vZGVsRGlzcGxheVN0cmluZyIsImlzT3B1czFtTWVyZ2VFbmFibGVkIiwiaXNCaWxsZWRBc0V4dHJhVXNhZ2UiLCJDbGF1ZGVNZEV4dGVybmFsSW5jbHVkZXNEaWFsb2ciLCJDaGFubmVsRG93bmdyYWRlRGlhbG9nIiwiQ2hhbm5lbERvd25ncmFkZUNob2ljZSIsIkRpYWxvZyIsIlNlbGVjdCIsIk91dHB1dFN0eWxlUGlja2VyIiwiTGFuZ3VhZ2VQaWNrZXIiLCJnZXRFeHRlcm5hbENsYXVkZU1kSW5jbHVkZXMiLCJnZXRNZW1vcnlGaWxlcyIsImhhc0V4dGVybmFsQ2xhdWRlTWRJbmNsdWRlcyIsIktleWJvYXJkU2hvcnRjdXRIaW50IiwiQ29uZmlndXJhYmxlU2hvcnRjdXRIaW50IiwiQnlsaW5lIiwidXNlVGFiSGVhZGVyRm9jdXMiLCJ1c2VJc0luc2lkZU1vZGFsIiwiU2VhcmNoQm94IiwiaXNTdXBwb3J0ZWRUZXJtaW5hbCIsImhhc0FjY2Vzc1RvSURFRXh0ZW5zaW9uRGlmZkZlYXR1cmUiLCJnZXRJbml0aWFsU2V0dGluZ3MiLCJnZXRTZXR0aW5nc0ZvclNvdXJjZSIsInVwZGF0ZVNldHRpbmdzRm9yU291cmNlIiwiZ2V0VXNlck1zZ09wdEluIiwic2V0VXNlck1zZ09wdEluIiwiREVGQVVMVF9PVVRQVVRfU1RZTEVfTkFNRSIsImlzRW52VHJ1dGh5IiwiaXNSdW5uaW5nT25Ib21lc3BhY2UiLCJMb2NhbEpTWENvbW1hbmRDb250ZXh0IiwiQ29tbWFuZFJlc3VsdERpc3BsYXkiLCJnZXRGZWF0dXJlVmFsdWVfQ0FDSEVEX01BWV9CRV9TVEFMRSIsImlzQWdlbnRTd2FybXNFbmFibGVkIiwiZ2V0Q2xpVGVhbW1hdGVNb2RlT3ZlcnJpZGUiLCJjbGVhckNsaVRlYW1tYXRlTW9kZU92ZXJyaWRlIiwiZ2V0SGFyZGNvZGVkVGVhbW1hdGVNb2RlbEZhbGxiYWNrIiwidXNlU2VhcmNoSW5wdXQiLCJ1c2VUZXJtaW5hbFNpemUiLCJjbGVhckZhc3RNb2RlQ29vbGRvd24iLCJGQVNUX01PREVfTU9ERUxfRElTUExBWSIsImlzRmFzdE1vZGVBdmFpbGFibGUiLCJpc0Zhc3RNb2RlRW5hYmxlZCIsImdldEZhc3RNb2RlTW9kZWwiLCJpc0Zhc3RNb2RlU3VwcG9ydGVkQnlNb2RlbCIsImlzRnVsbHNjcmVlbkVudkVuYWJsZWQiLCJQcm9wcyIsIm9uQ2xvc2UiLCJyZXN1bHQiLCJvcHRpb25zIiwiZGlzcGxheSIsImNvbnRleHQiLCJzZXRUYWJzSGlkZGVuIiwiaGlkZGVuIiwib25Jc1NlYXJjaE1vZGVDaGFuZ2UiLCJpblNlYXJjaE1vZGUiLCJjb250ZW50SGVpZ2h0IiwiU2V0dGluZ0Jhc2UiLCJpZCIsImxhYmVsIiwiUmVhY3ROb2RlIiwic2VhcmNoVGV4dCIsIlNldHRpbmciLCJ2YWx1ZSIsIm9uQ2hhbmdlIiwidHlwZSIsIlN1Yk1lbnUiLCJDb25maWciLCJoZWFkZXJGb2N1c2VkIiwiZm9jdXNIZWFkZXIiLCJpbnNpZGVNb2RhbCIsInNldFRoZW1lIiwidGhlbWVTZXR0aW5nIiwiZ2xvYmFsQ29uZmlnIiwic2V0R2xvYmFsQ29uZmlnIiwiaW5pdGlhbENvbmZpZyIsInVzZVJlZiIsInNldHRpbmdzRGF0YSIsInNldFNldHRpbmdzRGF0YSIsImluaXRpYWxTZXR0aW5nc0RhdGEiLCJjdXJyZW50T3V0cHV0U3R5bGUiLCJzZXRDdXJyZW50T3V0cHV0U3R5bGUiLCJvdXRwdXRTdHlsZSIsImluaXRpYWxPdXRwdXRTdHlsZSIsImN1cnJlbnRMYW5ndWFnZSIsInNldEN1cnJlbnRMYW5ndWFnZSIsImxhbmd1YWdlIiwiaW5pdGlhbExhbmd1YWdlIiwic2VsZWN0ZWRJbmRleCIsInNldFNlbGVjdGVkSW5kZXgiLCJzY3JvbGxPZmZzZXQiLCJzZXRTY3JvbGxPZmZzZXQiLCJpc1NlYXJjaE1vZGUiLCJzZXRJc1NlYXJjaE1vZGUiLCJpc1Rlcm1pbmFsRm9jdXNlZCIsInJvd3MiLCJwYW5lQ2FwIiwiTWF0aCIsIm1pbiIsImZsb29yIiwibWF4VmlzaWJsZSIsIm1heCIsIm1haW5Mb29wTW9kZWwiLCJzIiwidmVyYm9zZSIsInRoaW5raW5nRW5hYmxlZCIsImlzRmFzdE1vZGUiLCJmYXN0TW9kZSIsInByb21wdFN1Z2dlc3Rpb25FbmFibGVkIiwic2hvd0F1dG9JbkRlZmF1bHRNb2RlUGlja2VyIiwic2hvd0RlZmF1bHRWaWV3UGlja2VyIiwicmVxdWlyZSIsImlzQnJpZWZFbnRpdGxlZCIsInNldEFwcFN0YXRlIiwiY2hhbmdlcyIsInNldENoYW5nZXMiLCJrZXkiLCJpbml0aWFsVGhpbmtpbmdFbmFibGVkIiwiaW5pdGlhbExvY2FsU2V0dGluZ3MiLCJpbml0aWFsVXNlclNldHRpbmdzIiwiaW5pdGlhbFRoZW1lU2V0dGluZyIsInN0b3JlIiwiaW5pdGlhbEFwcFN0YXRlIiwiZ2V0U3RhdGUiLCJtYWluTG9vcE1vZGVsRm9yU2Vzc2lvbiIsImlzQnJpZWZPbmx5IiwicmVwbEJyaWRnZUVuYWJsZWQiLCJyZXBsQnJpZGdlT3V0Ym91bmRPbmx5Iiwic2V0dGluZ3MiLCJpbml0aWFsVXNlck1zZ09wdEluIiwiaXNEaXJ0eSIsInNob3dUaGlua2luZ1dhcm5pbmciLCJzZXRTaG93VGhpbmtpbmdXYXJuaW5nIiwic2hvd1N1Ym1lbnUiLCJzZXRTaG93U3VibWVudSIsInF1ZXJ5Iiwic2VhcmNoUXVlcnkiLCJzZXRRdWVyeSIsInNldFNlYXJjaFF1ZXJ5IiwiY3Vyc29yT2Zmc2V0Iiwic2VhcmNoQ3Vyc29yT2Zmc2V0IiwiaXNBY3RpdmUiLCJvbkV4aXQiLCJvbkV4aXRVcCIsInBhc3N0aHJvdWdoQ3RybEtleXMiLCJvd25zRXNjIiwidXNlRWZmZWN0IiwiaXNDb25uZWN0ZWRUb0lkZSIsIm1jcENsaWVudHMiLCJpc0ZpbGVDaGVja3BvaW50aW5nQXZhaWxhYmxlIiwicHJvY2VzcyIsImVudiIsIkNMQVVERV9DT0RFX0RJU0FCTEVfRklMRV9DSEVDS1BPSU5USU5HIiwibWVtb3J5RmlsZXMiLCJ1c2UiLCJzaG91bGRTaG93RXh0ZXJuYWxJbmNsdWRlc1RvZ2dsZSIsImF1dG9VcGRhdGVyRGlzYWJsZWRSZWFzb24iLCJvbkNoYW5nZU1haW5Nb2RlbENvbmZpZyIsInByZXZpb3VzTW9kZWwiLCJmcm9tX21vZGVsIiwidG9fbW9kZWwiLCJwcmV2IiwidmFsU3RyIiwibW9kZWwiLCJyZXN0Iiwib25DaGFuZ2VWZXJib3NlIiwiY3VycmVudCIsInNldHRpbmdzSXRlbXMiLCJhdXRvQ29tcGFjdEVuYWJsZWQiLCJjb25zdCIsImVuYWJsZWQiLCJzcGlubmVyVGlwc0VuYWJsZWQiLCJwcmVmZXJzUmVkdWNlZE1vdGlvbiIsImFsd2F5c1RoaW5raW5nRW5hYmxlZCIsInVuZGVmaW5lZCIsInNwZWN1bGF0aW9uRW5hYmxlZCIsImZpbGVDaGVja3BvaW50aW5nRW5hYmxlZCIsInRlcm1pbmFsUHJvZ3Jlc3NCYXJFbmFibGVkIiwic2hvd1N0YXR1c0luVGVybWluYWxUYWIiLCJzaG93VHVybkR1cmF0aW9uIiwicGVybWlzc2lvbnMiLCJkZWZhdWx0TW9kZSIsInByaW9yaXR5T3JkZXIiLCJhbGxNb2RlcyIsImV4Y2x1ZGVkIiwicHVzaCIsImZpbHRlciIsIm0iLCJpbmNsdWRlcyIsIm1vZGUiLCJwYXJzZWRNb2RlIiwidmFsaWRhdGVkTW9kZSIsImVycm9yIiwiZGVmYXVsdFBlcm1pc3Npb25Nb2RlIiwic2V0dGluZyIsInVzZUF1dG9Nb2RlRHVyaW5nUGxhbiIsIm5leHQiLCJ0b29sUGVybWlzc2lvbkNvbnRleHQiLCJyZXNwZWN0R2l0aWdub3JlIiwiY29weUZ1bGxSZXNwb25zZSIsIlN0cmluZyIsImNvcHlPblNlbGVjdCIsImF1dG9VcGRhdGVzQ2hhbm5lbCIsInByZWZlcnJlZE5vdGlmQ2hhbm5lbCIsIm5vdGlmQ2hhbm5lbCIsInRhc2tDb21wbGV0ZU5vdGlmRW5hYmxlZCIsImlucHV0TmVlZGVkTm90aWZFbmFibGVkIiwiYWdlbnRQdXNoTm90aWZFbmFibGVkIiwiZGVmYXVsdFZpZXciLCJzZWxlY3RlZCIsIm5leHRCcmllZiIsImVkaXRvck1vZGUiLCJzb3VyY2UiLCJwclN0YXR1c0Zvb3RlckVuYWJsZWQiLCJkaWZmVG9vbCIsInRvb2wiLCJhdXRvQ29ubmVjdElkZSIsImF1dG9JbnN0YWxsSWRlRXh0ZW5zaW9uIiwiY2xhdWRlSW5DaHJvbWVEZWZhdWx0RW5hYmxlZCIsImNsaU92ZXJyaWRlIiwidGVhbW1hdGVNb2RlIiwidGVhbW1hdGVNb2RlbERpc3BsYXlTdHJpbmciLCJ0ZWFtbWF0ZURlZmF1bHRNb2RlbCIsInJlbW90ZUNvbnRyb2xBdFN0YXJ0dXAiLCJyZXNvbHZlZCIsInByb2plY3RDb25maWciLCJoYXNDbGF1ZGVNZEV4dGVybmFsSW5jbHVkZXNBcHByb3ZlZCIsIkFOVEhST1BJQ19BUElfS0VZIiwiQm9vbGVhbiIsImN1c3RvbUFwaUtleVJlc3BvbnNlcyIsImFwcHJvdmVkIiwidXNlQ3VzdG9tS2V5IiwidXBkYXRlZCIsInJlamVjdGVkIiwidHJ1bmNhdGVkS2V5IiwiayIsImZpbHRlcmVkU2V0dGluZ3NJdGVtcyIsInVzZU1lbW8iLCJsb3dlclF1ZXJ5IiwidG9Mb3dlckNhc2UiLCJzZWFyY2hhYmxlVGV4dCIsImxlbmd0aCIsIm5ld0luZGV4IiwiYWRqdXN0U2Nyb2xsT2Zmc2V0IiwiaGFuZGxlU2F2ZUFuZENsb3NlIiwiZm9ybWF0dGVkQ2hhbmdlcyIsIk9iamVjdCIsImVudHJpZXMiLCJtYXAiLCJib2xkIiwiZWZmZWN0aXZlQXBpS2V5IiwiaW5pdGlhbFVzaW5nQ3VzdG9tS2V5IiwiY3VycmVudFVzaW5nQ3VzdG9tS2V5IiwidGhlbWUiLCJyZW1vdGVMYWJlbCIsImpvaW4iLCJSZWNvcmQiLCJyZXZlcnRDaGFuZ2VzIiwiaWwiLCJpdSIsIm1pbmltdW1WZXJzaW9uIiwic3ludGF4SGlnaGxpZ2h0aW5nRGlzYWJsZWQiLCJpYSIsImhhbmRsZUVzY2FwZSIsInRvZ2dsZVNldHRpbmciLCJuZXdWYWx1ZSIsImJhY2tUb0luaXRpYWwiLCJtZXNzYWdlcyIsInNvbWUiLCJjdXJyZW50Q2hhbm5lbCIsImNoYW5uZWwiLCJjdXJyZW50SW5kZXgiLCJpbmRleE9mIiwibmV4dEluZGV4IiwibW92ZVNlbGVjdGlvbiIsImRlbHRhIiwic2VsZWN0OnByZXZpb3VzIiwic2VsZWN0Om5leHQiLCJzY3JvbGw6bGluZVVwIiwic2Nyb2xsOmxpbmVEb3duIiwic2V0dGluZ3M6c2VhcmNoIiwiaGFuZGxlS2V5RG93biIsImUiLCJwcmV2ZW50RGVmYXVsdCIsImN0cmwiLCJtZXRhIiwiX2VmZm9ydCIsInN0eWxlIiwic2V0dGluZ3Nfc291cmNlIiwiZW52VmFyIiwiYXV0b1VwZGF0ZXMiLCJNQUNSTyIsIlZFUlNJT04iLCJjaG9pY2UiLCJuZXdTZXR0aW5ncyIsIm1pbmltdW1fdmVyc2lvbl9zZXQiLCJhcnJvd1VwIiwic2xpY2UiLCJpIiwiYWN0dWFsSW5kZXgiLCJpc1NlbGVjdGVkIiwicG9pbnRlciIsInRvU3RyaW5nIiwiVEhFTUVfTEFCRUxTIiwiYXJyb3dEb3duIiwiYXV0byIsImRhcmsiLCJsaWdodCIsIk5vdGlmQ2hhbm5lbExhYmVsIiwidDAiLCIkIiwiX2MiLCJ0MSIsIlN5bWJvbCIsImZvciJdLCJzb3VyY2VzIjpbIkNvbmZpZy50c3giXSwic291cmNlc0NvbnRlbnQiOlsiLy8gYmlvbWUtaWdub3JlLWFsbCBhc3Npc3Qvc291cmNlL29yZ2FuaXplSW1wb3J0czogQU5ULU9OTFkgaW1wb3J0IG1hcmtlcnMgbXVzdCBub3QgYmUgcmVvcmRlcmVkXG5pbXBvcnQgeyBmZWF0dXJlIH0gZnJvbSAnYnVuOmJ1bmRsZSdcbmltcG9ydCB7XG4gIEJveCxcbiAgVGV4dCxcbiAgdXNlVGhlbWUsXG4gIHVzZVRoZW1lU2V0dGluZyxcbiAgdXNlVGVybWluYWxGb2N1cyxcbn0gZnJvbSAnLi4vLi4vaW5rLmpzJ1xuaW1wb3J0IHR5cGUgeyBLZXlib2FyZEV2ZW50IH0gZnJvbSAnLi4vLi4vaW5rL2V2ZW50cy9rZXlib2FyZC1ldmVudC5qcydcbmltcG9ydCAqIGFzIFJlYWN0IGZyb20gJ3JlYWN0J1xuaW1wb3J0IHsgdXNlU3RhdGUsIHVzZUNhbGxiYWNrIH0gZnJvbSAncmVhY3QnXG5pbXBvcnQge1xuICB1c2VLZXliaW5kaW5nLFxuICB1c2VLZXliaW5kaW5ncyxcbn0gZnJvbSAnLi4vLi4va2V5YmluZGluZ3MvdXNlS2V5YmluZGluZy5qcydcbmltcG9ydCBmaWd1cmVzIGZyb20gJ2ZpZ3VyZXMnXG5pbXBvcnQge1xuICB0eXBlIEdsb2JhbENvbmZpZyxcbiAgc2F2ZUdsb2JhbENvbmZpZyxcbiAgZ2V0Q3VycmVudFByb2plY3RDb25maWcsXG4gIHR5cGUgT3V0cHV0U3R5bGUsXG59IGZyb20gJy4uLy4uL3V0aWxzL2NvbmZpZy5qcydcbmltcG9ydCB7IG5vcm1hbGl6ZUFwaUtleUZvckNvbmZpZyB9IGZyb20gJy4uLy4uL3V0aWxzL2F1dGhQb3J0YWJsZS5qcydcbmltcG9ydCB7XG4gIGdldEdsb2JhbENvbmZpZyxcbiAgZ2V0QXV0b1VwZGF0ZXJEaXNhYmxlZFJlYXNvbixcbiAgZm9ybWF0QXV0b1VwZGF0ZXJEaXNhYmxlZFJlYXNvbixcbiAgZ2V0UmVtb3RlQ29udHJvbEF0U3RhcnR1cCxcbn0gZnJvbSAnLi4vLi4vdXRpbHMvY29uZmlnLmpzJ1xuaW1wb3J0IGNoYWxrIGZyb20gJ2NoYWxrJ1xuaW1wb3J0IHtcbiAgcGVybWlzc2lvbk1vZGVUaXRsZSxcbiAgcGVybWlzc2lvbk1vZGVGcm9tU3RyaW5nLFxuICB0b0V4dGVybmFsUGVybWlzc2lvbk1vZGUsXG4gIGlzRXh0ZXJuYWxQZXJtaXNzaW9uTW9kZSxcbiAgRVhURVJOQUxfUEVSTUlTU0lPTl9NT0RFUyxcbiAgUEVSTUlTU0lPTl9NT0RFUyxcbiAgdHlwZSBFeHRlcm5hbFBlcm1pc3Npb25Nb2RlLFxuICB0eXBlIFBlcm1pc3Npb25Nb2RlLFxufSBmcm9tICcuLi8uLi91dGlscy9wZXJtaXNzaW9ucy9QZXJtaXNzaW9uTW9kZS5qcydcbmltcG9ydCB7XG4gIGdldEF1dG9Nb2RlRW5hYmxlZFN0YXRlLFxuICBoYXNBdXRvTW9kZU9wdEluQW55U291cmNlLFxuICB0cmFuc2l0aW9uUGxhbkF1dG9Nb2RlLFxufSBmcm9tICcuLi8uLi91dGlscy9wZXJtaXNzaW9ucy9wZXJtaXNzaW9uU2V0dXAuanMnXG5pbXBvcnQgeyBsb2dFcnJvciB9IGZyb20gJy4uLy4uL3V0aWxzL2xvZy5qcydcbmltcG9ydCB7XG4gIGxvZ0V2ZW50LFxuICB0eXBlIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG59IGZyb20gJ3NyYy9zZXJ2aWNlcy9hbmFseXRpY3MvaW5kZXguanMnXG5pbXBvcnQgeyBpc0JyaWRnZUVuYWJsZWQgfSBmcm9tICcuLi8uLi9icmlkZ2UvYnJpZGdlRW5hYmxlZC5qcydcbmltcG9ydCB7IFRoZW1lUGlja2VyIH0gZnJvbSAnLi4vVGhlbWVQaWNrZXIuanMnXG5pbXBvcnQge1xuICB1c2VBcHBTdGF0ZSxcbiAgdXNlU2V0QXBwU3RhdGUsXG4gIHVzZUFwcFN0YXRlU3RvcmUsXG59IGZyb20gJy4uLy4uL3N0YXRlL0FwcFN0YXRlLmpzJ1xuaW1wb3J0IHsgTW9kZWxQaWNrZXIgfSBmcm9tICcuLi9Nb2RlbFBpY2tlci5qcydcbmltcG9ydCB7XG4gIG1vZGVsRGlzcGxheVN0cmluZyxcbiAgaXNPcHVzMW1NZXJnZUVuYWJsZWQsXG59IGZyb20gJy4uLy4uL3V0aWxzL21vZGVsL21vZGVsLmpzJ1xuaW1wb3J0IHsgaXNCaWxsZWRBc0V4dHJhVXNhZ2UgfSBmcm9tICcuLi8uLi91dGlscy9leHRyYVVzYWdlLmpzJ1xuaW1wb3J0IHsgQ2xhdWRlTWRFeHRlcm5hbEluY2x1ZGVzRGlhbG9nIH0gZnJvbSAnLi4vQ2xhdWRlTWRFeHRlcm5hbEluY2x1ZGVzRGlhbG9nLmpzJ1xuaW1wb3J0IHtcbiAgQ2hhbm5lbERvd25ncmFkZURpYWxvZyxcbiAgdHlwZSBDaGFubmVsRG93bmdyYWRlQ2hvaWNlLFxufSBmcm9tICcuLi9DaGFubmVsRG93bmdyYWRlRGlhbG9nLmpzJ1xuaW1wb3J0IHsgRGlhbG9nIH0gZnJvbSAnLi4vZGVzaWduLXN5c3RlbS9EaWFsb2cuanMnXG5pbXBvcnQgeyBTZWxlY3QgfSBmcm9tICcuLi9DdXN0b21TZWxlY3QvaW5kZXguanMnXG5pbXBvcnQgeyBPdXRwdXRTdHlsZVBpY2tlciB9IGZyb20gJy4uL091dHB1dFN0eWxlUGlja2VyLmpzJ1xuaW1wb3J0IHsgTGFuZ3VhZ2VQaWNrZXIgfSBmcm9tICcuLi9MYW5ndWFnZVBpY2tlci5qcydcbmltcG9ydCB7XG4gIGdldEV4dGVybmFsQ2xhdWRlTWRJbmNsdWRlcyxcbiAgZ2V0TWVtb3J5RmlsZXMsXG4gIGhhc0V4dGVybmFsQ2xhdWRlTWRJbmNsdWRlcyxcbn0gZnJvbSAnc3JjL3V0aWxzL2NsYXVkZW1kLmpzJ1xuaW1wb3J0IHsgS2V5Ym9hcmRTaG9ydGN1dEhpbnQgfSBmcm9tICcuLi9kZXNpZ24tc3lzdGVtL0tleWJvYXJkU2hvcnRjdXRIaW50LmpzJ1xuaW1wb3J0IHsgQ29uZmlndXJhYmxlU2hvcnRjdXRIaW50IH0gZnJvbSAnLi4vQ29uZmlndXJhYmxlU2hvcnRjdXRIaW50LmpzJ1xuaW1wb3J0IHsgQnlsaW5lIH0gZnJvbSAnLi4vZGVzaWduLXN5c3RlbS9CeWxpbmUuanMnXG5pbXBvcnQgeyB1c2VUYWJIZWFkZXJGb2N1cyB9IGZyb20gJy4uL2Rlc2lnbi1zeXN0ZW0vVGFicy5qcydcbmltcG9ydCB7IHVzZUlzSW5zaWRlTW9kYWwgfSBmcm9tICcuLi8uLi9jb250ZXh0L21vZGFsQ29udGV4dC5qcydcbmltcG9ydCB7IFNlYXJjaEJveCB9IGZyb20gJy4uL1NlYXJjaEJveC5qcydcbmltcG9ydCB7XG4gIGlzU3VwcG9ydGVkVGVybWluYWwsXG4gIGhhc0FjY2Vzc1RvSURFRXh0ZW5zaW9uRGlmZkZlYXR1cmUsXG59IGZyb20gJy4uLy4uL3V0aWxzL2lkZS5qcydcbmltcG9ydCB7XG4gIGdldEluaXRpYWxTZXR0aW5ncyxcbiAgZ2V0U2V0dGluZ3NGb3JTb3VyY2UsXG4gIHVwZGF0ZVNldHRpbmdzRm9yU291cmNlLFxufSBmcm9tICcuLi8uLi91dGlscy9zZXR0aW5ncy9zZXR0aW5ncy5qcydcbmltcG9ydCB7IGdldFVzZXJNc2dPcHRJbiwgc2V0VXNlck1zZ09wdEluIH0gZnJvbSAnLi4vLi4vYm9vdHN0cmFwL3N0YXRlLmpzJ1xuaW1wb3J0IHsgREVGQVVMVF9PVVRQVVRfU1RZTEVfTkFNRSB9IGZyb20gJ3NyYy9jb25zdGFudHMvb3V0cHV0U3R5bGVzLmpzJ1xuaW1wb3J0IHsgaXNFbnZUcnV0aHksIGlzUnVubmluZ09uSG9tZXNwYWNlIH0gZnJvbSAnc3JjL3V0aWxzL2VudlV0aWxzLmpzJ1xuaW1wb3J0IHR5cGUge1xuICBMb2NhbEpTWENvbW1hbmRDb250ZXh0LFxuICBDb21tYW5kUmVzdWx0RGlzcGxheSxcbn0gZnJvbSAnLi4vLi4vY29tbWFuZHMuanMnXG5pbXBvcnQgeyBnZXRGZWF0dXJlVmFsdWVfQ0FDSEVEX01BWV9CRV9TVEFMRSB9IGZyb20gJy4uLy4uL3NlcnZpY2VzL2FuYWx5dGljcy9ncm93dGhib29rLmpzJ1xuaW1wb3J0IHsgaXNBZ2VudFN3YXJtc0VuYWJsZWQgfSBmcm9tICcuLi8uLi91dGlscy9hZ2VudFN3YXJtc0VuYWJsZWQuanMnXG5pbXBvcnQge1xuICBnZXRDbGlUZWFtbWF0ZU1vZGVPdmVycmlkZSxcbiAgY2xlYXJDbGlUZWFtbWF0ZU1vZGVPdmVycmlkZSxcbn0gZnJvbSAnLi4vLi4vdXRpbHMvc3dhcm0vYmFja2VuZHMvdGVhbW1hdGVNb2RlU25hcHNob3QuanMnXG5pbXBvcnQgeyBnZXRIYXJkY29kZWRUZWFtbWF0ZU1vZGVsRmFsbGJhY2sgfSBmcm9tICcuLi8uLi91dGlscy9zd2FybS90ZWFtbWF0ZU1vZGVsLmpzJ1xuaW1wb3J0IHsgdXNlU2VhcmNoSW5wdXQgfSBmcm9tICcuLi8uLi9ob29rcy91c2VTZWFyY2hJbnB1dC5qcydcbmltcG9ydCB7IHVzZVRlcm1pbmFsU2l6ZSB9IGZyb20gJy4uLy4uL2hvb2tzL3VzZVRlcm1pbmFsU2l6ZS5qcydcbmltcG9ydCB7XG4gIGNsZWFyRmFzdE1vZGVDb29sZG93bixcbiAgRkFTVF9NT0RFX01PREVMX0RJU1BMQVksXG4gIGlzRmFzdE1vZGVBdmFpbGFibGUsXG4gIGlzRmFzdE1vZGVFbmFibGVkLFxuICBnZXRGYXN0TW9kZU1vZGVsLFxuICBpc0Zhc3RNb2RlU3VwcG9ydGVkQnlNb2RlbCxcbn0gZnJvbSAnLi4vLi4vdXRpbHMvZmFzdE1vZGUuanMnXG5pbXBvcnQgeyBpc0Z1bGxzY3JlZW5FbnZFbmFibGVkIH0gZnJvbSAnLi4vLi4vdXRpbHMvZnVsbHNjcmVlbi5qcydcblxudHlwZSBQcm9wcyA9IHtcbiAgb25DbG9zZTogKFxuICAgIHJlc3VsdD86IHN0cmluZyxcbiAgICBvcHRpb25zPzogeyBkaXNwbGF5PzogQ29tbWFuZFJlc3VsdERpc3BsYXkgfSxcbiAgKSA9PiB2b2lkXG4gIGNvbnRleHQ6IExvY2FsSlNYQ29tbWFuZENvbnRleHRcbiAgc2V0VGFic0hpZGRlbjogKGhpZGRlbjogYm9vbGVhbikgPT4gdm9pZFxuICBvbklzU2VhcmNoTW9kZUNoYW5nZT86IChpblNlYXJjaE1vZGU6IGJvb2xlYW4pID0+IHZvaWRcbiAgY29udGVudEhlaWdodD86IG51bWJlclxufVxuXG50eXBlIFNldHRpbmdCYXNlID1cbiAgfCB7XG4gICAgICBpZDogc3RyaW5nXG4gICAgICBsYWJlbDogc3RyaW5nXG4gICAgfVxuICB8IHtcbiAgICAgIGlkOiBzdHJpbmdcbiAgICAgIGxhYmVsOiBSZWFjdC5SZWFjdE5vZGVcbiAgICAgIHNlYXJjaFRleHQ6IHN0cmluZ1xuICAgIH1cblxudHlwZSBTZXR0aW5nID1cbiAgfCAoU2V0dGluZ0Jhc2UgJiB7XG4gICAgICB2YWx1ZTogYm9vbGVhblxuICAgICAgb25DaGFuZ2UodmFsdWU6IGJvb2xlYW4pOiB2b2lkXG4gICAgICB0eXBlOiAnYm9vbGVhbidcbiAgICB9KVxuICB8IChTZXR0aW5nQmFzZSAmIHtcbiAgICAgIHZhbHVlOiBzdHJpbmdcbiAgICAgIG9wdGlvbnM6IHN0cmluZ1tdXG4gICAgICBvbkNoYW5nZSh2YWx1ZTogc3RyaW5nKTogdm9pZFxuICAgICAgdHlwZTogJ2VudW0nXG4gICAgfSlcbiAgfCAoU2V0dGluZ0Jhc2UgJiB7XG4gICAgICAvLyBGb3IgZW51bXMgdGhhdCBhcmUgc2V0IGJ5IGEgY3VzdG9tIGNvbXBvbmVudCwgd2UgZG9uJ3QgbmVlZCB0byBwYXNzIG9wdGlvbnMsXG4gICAgICAvLyBidXQgd2Ugc3RpbGwgbmVlZCBhIHZhbHVlIHRvIGRpc3BsYXkgaW4gdGhlIHRvcC1sZXZlbCBjb25maWcgbWVudVxuICAgICAgdmFsdWU6IHN0cmluZ1xuICAgICAgb25DaGFuZ2UodmFsdWU6IHN0cmluZyk6IHZvaWRcbiAgICAgIHR5cGU6ICdtYW5hZ2VkRW51bSdcbiAgICB9KVxuXG50eXBlIFN1Yk1lbnUgPVxuICB8ICdUaGVtZSdcbiAgfCAnTW9kZWwnXG4gIHwgJ1RlYW1tYXRlTW9kZWwnXG4gIHwgJ0V4dGVybmFsSW5jbHVkZXMnXG4gIHwgJ091dHB1dFN0eWxlJ1xuICB8ICdDaGFubmVsRG93bmdyYWRlJ1xuICB8ICdMYW5ndWFnZSdcbiAgfCAnRW5hYmxlQXV0b1VwZGF0ZXMnXG5leHBvcnQgZnVuY3Rpb24gQ29uZmlnKHtcbiAgb25DbG9zZSxcbiAgY29udGV4dCxcbiAgc2V0VGFic0hpZGRlbixcbiAgb25Jc1NlYXJjaE1vZGVDaGFuZ2UsXG4gIGNvbnRlbnRIZWlnaHQsXG59OiBQcm9wcyk6IFJlYWN0LlJlYWN0Tm9kZSB7XG4gIGNvbnN0IHsgaGVhZGVyRm9jdXNlZCwgZm9jdXNIZWFkZXIgfSA9IHVzZVRhYkhlYWRlckZvY3VzKClcbiAgY29uc3QgaW5zaWRlTW9kYWwgPSB1c2VJc0luc2lkZU1vZGFsKClcbiAgY29uc3QgWywgc2V0VGhlbWVdID0gdXNlVGhlbWUoKVxuICBjb25zdCB0aGVtZVNldHRpbmcgPSB1c2VUaGVtZVNldHRpbmcoKVxuICBjb25zdCBbZ2xvYmFsQ29uZmlnLCBzZXRHbG9iYWxDb25maWddID0gdXNlU3RhdGUoZ2V0R2xvYmFsQ29uZmlnKCkpXG4gIGNvbnN0IGluaXRpYWxDb25maWcgPSBSZWFjdC51c2VSZWYoZ2V0R2xvYmFsQ29uZmlnKCkpXG4gIGNvbnN0IFtzZXR0aW5nc0RhdGEsIHNldFNldHRpbmdzRGF0YV0gPSB1c2VTdGF0ZShnZXRJbml0aWFsU2V0dGluZ3MoKSlcbiAgY29uc3QgaW5pdGlhbFNldHRpbmdzRGF0YSA9IFJlYWN0LnVzZVJlZihnZXRJbml0aWFsU2V0dGluZ3MoKSlcbiAgY29uc3QgW2N1cnJlbnRPdXRwdXRTdHlsZSwgc2V0Q3VycmVudE91dHB1dFN0eWxlXSA9IHVzZVN0YXRlPE91dHB1dFN0eWxlPihcbiAgICBzZXR0aW5nc0RhdGE/Lm91dHB1dFN0eWxlIHx8IERFRkFVTFRfT1VUUFVUX1NUWUxFX05BTUUsXG4gIClcbiAgY29uc3QgaW5pdGlhbE91dHB1dFN0eWxlID0gUmVhY3QudXNlUmVmKGN1cnJlbnRPdXRwdXRTdHlsZSlcbiAgY29uc3QgW2N1cnJlbnRMYW5ndWFnZSwgc2V0Q3VycmVudExhbmd1YWdlXSA9IHVzZVN0YXRlPHN0cmluZyB8IHVuZGVmaW5lZD4oXG4gICAgc2V0dGluZ3NEYXRhPy5sYW5ndWFnZSxcbiAgKVxuICBjb25zdCBpbml0aWFsTGFuZ3VhZ2UgPSBSZWFjdC51c2VSZWYoY3VycmVudExhbmd1YWdlKVxuICBjb25zdCBbc2VsZWN0ZWRJbmRleCwgc2V0U2VsZWN0ZWRJbmRleF0gPSB1c2VTdGF0ZSgwKVxuICBjb25zdCBbc2Nyb2xsT2Zmc2V0LCBzZXRTY3JvbGxPZmZzZXRdID0gdXNlU3RhdGUoMClcbiAgY29uc3QgW2lzU2VhcmNoTW9kZSwgc2V0SXNTZWFyY2hNb2RlXSA9IHVzZVN0YXRlKHRydWUpXG4gIGNvbnN0IGlzVGVybWluYWxGb2N1c2VkID0gdXNlVGVybWluYWxGb2N1cygpXG4gIGNvbnN0IHsgcm93cyB9ID0gdXNlVGVybWluYWxTaXplKClcbiAgLy8gY29udGVudEhlaWdodCBpcyBzZXQgYnkgU2V0dGluZ3MudHN4IChzYW1lIHZhbHVlIHBhc3NlZCB0byBUYWJzIHRvIGZpeFxuICAvLyBwYW5lIGhlaWdodCBhY3Jvc3MgYWxsIHRhYnMg4oCUIHByZXZlbnRzIGxheW91dCBqYW5rIHdoZW4gc3dpdGNoaW5nKS5cbiAgLy8gUmVzZXJ2ZSB+MTAgcm93cyBmb3IgY2hyb21lIChzZWFyY2ggYm94LCBnYXBzLCBmb290ZXIsIHNjcm9sbCBoaW50cykuXG4gIC8vIEZhbGxiYWNrIGNhbGMgZm9yIHN0YW5kYWxvbmUgcmVuZGVyaW5nICh0ZXN0cykuXG4gIGNvbnN0IHBhbmVDYXAgPSBjb250ZW50SGVpZ2h0ID8/IE1hdGgubWluKE1hdGguZmxvb3Iocm93cyAqIDAuOCksIDMwKVxuICBjb25zdCBtYXhWaXNpYmxlID0gTWF0aC5tYXgoNSwgcGFuZUNhcCAtIDEwKVxuICBjb25zdCBtYWluTG9vcE1vZGVsID0gdXNlQXBwU3RhdGUocyA9PiBzLm1haW5Mb29wTW9kZWwpXG4gIGNvbnN0IHZlcmJvc2UgPSB1c2VBcHBTdGF0ZShzID0+IHMudmVyYm9zZSlcbiAgY29uc3QgdGhpbmtpbmdFbmFibGVkID0gdXNlQXBwU3RhdGUocyA9PiBzLnRoaW5raW5nRW5hYmxlZClcbiAgY29uc3QgaXNGYXN0TW9kZSA9IHVzZUFwcFN0YXRlKHMgPT5cbiAgICBpc0Zhc3RNb2RlRW5hYmxlZCgpID8gcy5mYXN0TW9kZSA6IGZhbHNlLFxuICApXG4gIGNvbnN0IHByb21wdFN1Z2dlc3Rpb25FbmFibGVkID0gdXNlQXBwU3RhdGUocyA9PiBzLnByb21wdFN1Z2dlc3Rpb25FbmFibGVkKVxuICAvLyBTaG93IGF1dG8gaW4gdGhlIGRlZmF1bHQtbW9kZSBkcm9wZG93biB3aGVuIHRoZSB1c2VyIGhhcyBvcHRlZCBpbiBPUiB0aGVcbiAgLy8gY29uZmlnIGlzIGZ1bGx5ICdlbmFibGVkJyDigJQgZXZlbiBpZiBjdXJyZW50bHkgY2lyY3VpdC1icm9rZW4gKCdkaXNhYmxlZCcpLFxuICAvLyBhbiBvcHRlZC1pbiB1c2VyIHNob3VsZCBzdGlsbCBzZWUgaXQgaW4gc2V0dGluZ3MgKGl0J3MgYSB0ZW1wb3Jhcnkgc3RhdGUpLlxuICBjb25zdCBzaG93QXV0b0luRGVmYXVsdE1vZGVQaWNrZXIgPSBmZWF0dXJlKCdUUkFOU0NSSVBUX0NMQVNTSUZJRVInKVxuICAgID8gaGFzQXV0b01vZGVPcHRJbkFueVNvdXJjZSgpIHx8IGdldEF1dG9Nb2RlRW5hYmxlZFN0YXRlKCkgPT09ICdlbmFibGVkJ1xuICAgIDogZmFsc2VcbiAgLy8gQ2hhdC9UcmFuc2NyaXB0IHZpZXcgcGlja2VyIGlzIHZpc2libGUgdG8gZW50aXRsZWQgdXNlcnMgKHBhc3MgdGhlIEdCXG4gIC8vIGdhdGUpIGV2ZW4gaWYgdGhleSBoYXZlbid0IG9wdGVkIGluIHRoaXMgc2Vzc2lvbiDigJQgaXQgSVMgdGhlIHBlcnNpc3RlbnRcbiAgLy8gb3B0LWluLiAnY2hhdCcgd3JpdHRlbiBoZXJlIGlzIHJlYWQgYXQgbmV4dCBzdGFydHVwIGJ5IG1haW4udHN4IHdoaWNoXG4gIC8vIHNldHMgdXNlck1zZ09wdEluIGlmIHN0aWxsIGVudGl0bGVkLlxuICAvKiBlc2xpbnQtZGlzYWJsZSBAdHlwZXNjcmlwdC1lc2xpbnQvbm8tcmVxdWlyZS1pbXBvcnRzICovXG4gIGNvbnN0IHNob3dEZWZhdWx0Vmlld1BpY2tlciA9XG4gICAgZmVhdHVyZSgnS0FJUk9TJykgfHwgZmVhdHVyZSgnS0FJUk9TX0JSSUVGJylcbiAgICAgID8gKFxuICAgICAgICAgIHJlcXVpcmUoJy4uLy4uL3Rvb2xzL0JyaWVmVG9vbC9CcmllZlRvb2wuanMnKSBhcyB0eXBlb2YgaW1wb3J0KCcuLi8uLi90b29scy9CcmllZlRvb2wvQnJpZWZUb29sLmpzJylcbiAgICAgICAgKS5pc0JyaWVmRW50aXRsZWQoKVxuICAgICAgOiBmYWxzZVxuICAvKiBlc2xpbnQtZW5hYmxlIEB0eXBlc2NyaXB0LWVzbGludC9uby1yZXF1aXJlLWltcG9ydHMgKi9cbiAgY29uc3Qgc2V0QXBwU3RhdGUgPSB1c2VTZXRBcHBTdGF0ZSgpXG4gIGNvbnN0IFtjaGFuZ2VzLCBzZXRDaGFuZ2VzXSA9IHVzZVN0YXRlPHsgW2tleTogc3RyaW5nXTogdW5rbm93biB9Pih7fSlcbiAgY29uc3QgaW5pdGlhbFRoaW5raW5nRW5hYmxlZCA9IFJlYWN0LnVzZVJlZih0aGlua2luZ0VuYWJsZWQpXG4gIC8vIFBlci1zb3VyY2Ugc2V0dGluZ3Mgc25hcHNob3RzIGZvciByZXZlcnQtb24tZXNjYXBlLiBnZXRJbml0aWFsU2V0dGluZ3MoKVxuICAvLyByZXR1cm5zIG1lcmdlZC1hY3Jvc3Mtc291cmNlcyB3aGljaCBjYW4ndCB0ZWxsIHVzIHdoYXQgdG8gZGVsZXRlIHZzXG4gIC8vIHJlc3RvcmU7IHBlci1zb3VyY2Ugc25hcHNob3RzICsgdXBkYXRlU2V0dGluZ3NGb3JTb3VyY2Unc1xuICAvLyB1bmRlZmluZWQtZGVsZXRlcy1rZXkgc2VtYW50aWNzIGNhbi4gTGF6eS1pbml0IHZpYSB1c2VTdGF0ZSAobm8gc2V0dGVyKSB0b1xuICAvLyBhdm9pZCByZWFkaW5nIHNldHRpbmdzIGZpbGVzIG9uIGV2ZXJ5IHJlbmRlciDigJQgdXNlUmVmIGV2YWx1YXRlcyBpdHMgYXJnXG4gIC8vIGVhZ2VybHkgZXZlbiB0aG91Z2ggb25seSB0aGUgZmlyc3QgcmVzdWx0IGlzIGtlcHQuXG4gIGNvbnN0IFtpbml0aWFsTG9jYWxTZXR0aW5nc10gPSB1c2VTdGF0ZSgoKSA9PlxuICAgIGdldFNldHRpbmdzRm9yU291cmNlKCdsb2NhbFNldHRpbmdzJyksXG4gIClcbiAgY29uc3QgW2luaXRpYWxVc2VyU2V0dGluZ3NdID0gdXNlU3RhdGUoKCkgPT5cbiAgICBnZXRTZXR0aW5nc0ZvclNvdXJjZSgndXNlclNldHRpbmdzJyksXG4gIClcbiAgY29uc3QgaW5pdGlhbFRoZW1lU2V0dGluZyA9IFJlYWN0LnVzZVJlZih0aGVtZVNldHRpbmcpXG4gIC8vIEFwcFN0YXRlIGZpZWxkcyBDb25maWcgbWF5IG1vZGlmeSDigJQgc25hcHNob3Qgb25jZSBhdCBtb3VudC5cbiAgY29uc3Qgc3RvcmUgPSB1c2VBcHBTdGF0ZVN0b3JlKClcbiAgY29uc3QgW2luaXRpYWxBcHBTdGF0ZV0gPSB1c2VTdGF0ZSgoKSA9PiB7XG4gICAgY29uc3QgcyA9IHN0b3JlLmdldFN0YXRlKClcbiAgICByZXR1cm4ge1xuICAgICAgbWFpbkxvb3BNb2RlbDogcy5tYWluTG9vcE1vZGVsLFxuICAgICAgbWFpbkxvb3BNb2RlbEZvclNlc3Npb246IHMubWFpbkxvb3BNb2RlbEZvclNlc3Npb24sXG4gICAgICB2ZXJib3NlOiBzLnZlcmJvc2UsXG4gICAgICB0aGlua2luZ0VuYWJsZWQ6IHMudGhpbmtpbmdFbmFibGVkLFxuICAgICAgZmFzdE1vZGU6IHMuZmFzdE1vZGUsXG4gICAgICBwcm9tcHRTdWdnZXN0aW9uRW5hYmxlZDogcy5wcm9tcHRTdWdnZXN0aW9uRW5hYmxlZCxcbiAgICAgIGlzQnJpZWZPbmx5OiBzLmlzQnJpZWZPbmx5LFxuICAgICAgcmVwbEJyaWRnZUVuYWJsZWQ6IHMucmVwbEJyaWRnZUVuYWJsZWQsXG4gICAgICByZXBsQnJpZGdlT3V0Ym91bmRPbmx5OiBzLnJlcGxCcmlkZ2VPdXRib3VuZE9ubHksXG4gICAgICBzZXR0aW5nczogcy5zZXR0aW5ncyxcbiAgICB9XG4gIH0pXG4gIC8vIEJvb3RzdHJhcCBzdGF0ZSBzbmFwc2hvdCDigJQgdXNlck1zZ09wdEluIGlzIG91dHNpZGUgQXBwU3RhdGUsIHNvXG4gIC8vIHJldmVydENoYW5nZXMgbmVlZHMgdG8gcmVzdG9yZSBpdCBzZXBhcmF0ZWx5LiBXaXRob3V0IHRoaXMsIGN5Y2xpbmdcbiAgLy8gZGVmYXVsdFZpZXcgdG8gJ2NoYXQnIHRoZW4gRXNjYXBlIGxlYXZlcyB0aGUgdG9vbCBhY3RpdmUgd2hpbGUgdGhlXG4gIC8vIGRpc3BsYXkgZmlsdGVyIHJldmVydHMg4oCUIHRoZSBleGFjdCBhbWJpZW50LWFjdGl2YXRpb24gYmVoYXZpb3IgdGhpc1xuICAvLyBQUidzIGVudGl0bGVtZW50L29wdC1pbiBzcGxpdCBpcyBtZWFudCB0byBwcmV2ZW50LlxuICBjb25zdCBbaW5pdGlhbFVzZXJNc2dPcHRJbl0gPSB1c2VTdGF0ZSgoKSA9PiBnZXRVc2VyTXNnT3B0SW4oKSlcbiAgLy8gU2V0IG9uIGZpcnN0IHVzZXItdmlzaWJsZSBjaGFuZ2U7IGdhdGVzIHJldmVydENoYW5nZXMoKSBvbiBFc2NhcGUgc29cbiAgLy8gb3BlbmluZy10aGVuLWNsb3NpbmcgZG9lc24ndCB0cmlnZ2VyIHJlZHVuZGFudCBkaXNrIHdyaXRlcy5cbiAgY29uc3QgaXNEaXJ0eSA9IFJlYWN0LnVzZVJlZihmYWxzZSlcbiAgY29uc3QgW3Nob3dUaGlua2luZ1dhcm5pbmcsIHNldFNob3dUaGlua2luZ1dhcm5pbmddID0gdXNlU3RhdGUoZmFsc2UpXG4gIGNvbnN0IFtzaG93U3VibWVudSwgc2V0U2hvd1N1Ym1lbnVdID0gdXNlU3RhdGU8U3ViTWVudSB8IG51bGw+KG51bGwpXG4gIGNvbnN0IHtcbiAgICBxdWVyeTogc2VhcmNoUXVlcnksXG4gICAgc2V0UXVlcnk6IHNldFNlYXJjaFF1ZXJ5LFxuICAgIGN1cnNvck9mZnNldDogc2VhcmNoQ3Vyc29yT2Zmc2V0LFxuICB9ID0gdXNlU2VhcmNoSW5wdXQoe1xuICAgIGlzQWN0aXZlOiBpc1NlYXJjaE1vZGUgJiYgc2hvd1N1Ym1lbnUgPT09IG51bGwgJiYgIWhlYWRlckZvY3VzZWQsXG4gICAgb25FeGl0OiAoKSA9PiBzZXRJc1NlYXJjaE1vZGUoZmFsc2UpLFxuICAgIG9uRXhpdFVwOiBmb2N1c0hlYWRlcixcbiAgICAvLyBDdHJsK0MvRCBtdXN0IHJlYWNoIFNldHRpbmdzJyB1c2VFeGl0T25DdHJsQ0Q7ICdkJyBhbHNvIGF2b2lkc1xuICAgIC8vIGRvdWJsZS1hY3Rpb24gKGRlbGV0ZS1jaGFyICsgZXhpdC1wZW5kaW5nKS5cbiAgICBwYXNzdGhyb3VnaEN0cmxLZXlzOiBbJ2MnLCAnZCddLFxuICB9KVxuXG4gIC8vIFRlbGwgdGhlIHBhcmVudCB3aGVuIENvbmZpZydzIG93biBFc2MgaGFuZGxlciBpcyBhY3RpdmUgc28gU2V0dGluZ3MgY2VkZXNcbiAgLy8gY29uZmlybTpuby4gT25seSB0cnVlIHdoZW4gc2VhcmNoIG1vZGUgb3ducyB0aGUga2V5Ym9hcmQg4oCUIG5vdCB3aGVuIHRoZVxuICAvLyB0YWIgaGVhZGVyIGlzIGZvY3VzZWQgKHRoZW4gU2V0dGluZ3MgbXVzdCBoYW5kbGUgRXNjLXRvLWNsb3NlKS5cbiAgY29uc3Qgb3duc0VzYyA9IGlzU2VhcmNoTW9kZSAmJiAhaGVhZGVyRm9jdXNlZFxuICBSZWFjdC51c2VFZmZlY3QoKCkgPT4ge1xuICAgIG9uSXNTZWFyY2hNb2RlQ2hhbmdlPy4ob3duc0VzYylcbiAgfSwgW293bnNFc2MsIG9uSXNTZWFyY2hNb2RlQ2hhbmdlXSlcblxuICBjb25zdCBpc0Nvbm5lY3RlZFRvSWRlID0gaGFzQWNjZXNzVG9JREVFeHRlbnNpb25EaWZmRmVhdHVyZShcbiAgICBjb250ZXh0Lm9wdGlvbnMubWNwQ2xpZW50cyxcbiAgKVxuXG4gIGNvbnN0IGlzRmlsZUNoZWNrcG9pbnRpbmdBdmFpbGFibGUgPSAhaXNFbnZUcnV0aHkoXG4gICAgcHJvY2Vzcy5lbnYuQ0xBVURFX0NPREVfRElTQUJMRV9GSUxFX0NIRUNLUE9JTlRJTkcsXG4gIClcblxuICBjb25zdCBtZW1vcnlGaWxlcyA9IFJlYWN0LnVzZShnZXRNZW1vcnlGaWxlcyh0cnVlKSlcbiAgY29uc3Qgc2hvdWxkU2hvd0V4dGVybmFsSW5jbHVkZXNUb2dnbGUgPVxuICAgIGhhc0V4dGVybmFsQ2xhdWRlTWRJbmNsdWRlcyhtZW1vcnlGaWxlcylcblxuICBjb25zdCBhdXRvVXBkYXRlckRpc2FibGVkUmVhc29uID0gZ2V0QXV0b1VwZGF0ZXJEaXNhYmxlZFJlYXNvbigpXG5cbiAgZnVuY3Rpb24gb25DaGFuZ2VNYWluTW9kZWxDb25maWcodmFsdWU6IHN0cmluZyB8IG51bGwpOiB2b2lkIHtcbiAgICBjb25zdCBwcmV2aW91c01vZGVsID0gbWFpbkxvb3BNb2RlbFxuICAgIGxvZ0V2ZW50KCd0ZW5ndV9jb25maWdfbW9kZWxfY2hhbmdlZCcsIHtcbiAgICAgIGZyb21fbW9kZWw6XG4gICAgICAgIHByZXZpb3VzTW9kZWwgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgIHRvX21vZGVsOlxuICAgICAgICB2YWx1ZSBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgIH0pXG4gICAgc2V0QXBwU3RhdGUocHJldiA9PiAoe1xuICAgICAgLi4ucHJldixcbiAgICAgIG1haW5Mb29wTW9kZWw6IHZhbHVlLFxuICAgICAgbWFpbkxvb3BNb2RlbEZvclNlc3Npb246IG51bGwsXG4gICAgfSkpXG4gICAgc2V0Q2hhbmdlcyhwcmV2ID0+IHtcbiAgICAgIGNvbnN0IHZhbFN0ciA9XG4gICAgICAgIG1vZGVsRGlzcGxheVN0cmluZyh2YWx1ZSkgK1xuICAgICAgICAoaXNCaWxsZWRBc0V4dHJhVXNhZ2UodmFsdWUsIGZhbHNlLCBpc09wdXMxbU1lcmdlRW5hYmxlZCgpKVxuICAgICAgICAgID8gJyDCtyBCaWxsZWQgYXMgZXh0cmEgdXNhZ2UnXG4gICAgICAgICAgOiAnJylcbiAgICAgIGlmICgnbW9kZWwnIGluIHByZXYpIHtcbiAgICAgICAgY29uc3QgeyBtb2RlbCwgLi4ucmVzdCB9ID0gcHJldlxuICAgICAgICByZXR1cm4geyAuLi5yZXN0LCBtb2RlbDogdmFsU3RyIH1cbiAgICAgIH1cbiAgICAgIHJldHVybiB7IC4uLnByZXYsIG1vZGVsOiB2YWxTdHIgfVxuICAgIH0pXG4gIH1cblxuICBmdW5jdGlvbiBvbkNoYW5nZVZlcmJvc2UodmFsdWU6IGJvb2xlYW4pOiB2b2lkIHtcbiAgICAvLyBVcGRhdGUgdGhlIGdsb2JhbCBjb25maWcgdG8gcGVyc2lzdCB0aGUgc2V0dGluZ1xuICAgIHNhdmVHbG9iYWxDb25maWcoY3VycmVudCA9PiAoeyAuLi5jdXJyZW50LCB2ZXJib3NlOiB2YWx1ZSB9KSlcbiAgICBzZXRHbG9iYWxDb25maWcoeyAuLi5nZXRHbG9iYWxDb25maWcoKSwgdmVyYm9zZTogdmFsdWUgfSlcblxuICAgIC8vIFVwZGF0ZSB0aGUgYXBwIHN0YXRlIGZvciBpbW1lZGlhdGUgVUkgZmVlZGJhY2tcbiAgICBzZXRBcHBTdGF0ZShwcmV2ID0+ICh7XG4gICAgICAuLi5wcmV2LFxuICAgICAgdmVyYm9zZTogdmFsdWUsXG4gICAgfSkpXG4gICAgc2V0Q2hhbmdlcyhwcmV2ID0+IHtcbiAgICAgIGlmICgndmVyYm9zZScgaW4gcHJldikge1xuICAgICAgICBjb25zdCB7IHZlcmJvc2UsIC4uLnJlc3QgfSA9IHByZXZcbiAgICAgICAgcmV0dXJuIHJlc3RcbiAgICAgIH1cbiAgICAgIHJldHVybiB7IC4uLnByZXYsIHZlcmJvc2U6IHZhbHVlIH1cbiAgICB9KVxuICB9XG5cbiAgLy8gVE9ETzogQWRkIE1DUCBzZXJ2ZXJzXG4gIGNvbnN0IHNldHRpbmdzSXRlbXM6IFNldHRpbmdbXSA9IFtcbiAgICAvLyBHbG9iYWwgc2V0dGluZ3NcbiAgICB7XG4gICAgICBpZDogJ2F1dG9Db21wYWN0RW5hYmxlZCcsXG4gICAgICBsYWJlbDogJ0F1dG8tY29tcGFjdCcsXG4gICAgICB2YWx1ZTogZ2xvYmFsQ29uZmlnLmF1dG9Db21wYWN0RW5hYmxlZCxcbiAgICAgIHR5cGU6ICdib29sZWFuJyBhcyBjb25zdCxcbiAgICAgIG9uQ2hhbmdlKGF1dG9Db21wYWN0RW5hYmxlZDogYm9vbGVhbikge1xuICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4gKHsgLi4uY3VycmVudCwgYXV0b0NvbXBhY3RFbmFibGVkIH0pKVxuICAgICAgICBzZXRHbG9iYWxDb25maWcoeyAuLi5nZXRHbG9iYWxDb25maWcoKSwgYXV0b0NvbXBhY3RFbmFibGVkIH0pXG4gICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV9hdXRvX2NvbXBhY3Rfc2V0dGluZ19jaGFuZ2VkJywge1xuICAgICAgICAgIGVuYWJsZWQ6IGF1dG9Db21wYWN0RW5hYmxlZCxcbiAgICAgICAgfSlcbiAgICAgIH0sXG4gICAgfSxcbiAgICB7XG4gICAgICBpZDogJ3NwaW5uZXJUaXBzRW5hYmxlZCcsXG4gICAgICBsYWJlbDogJ1Nob3cgdGlwcycsXG4gICAgICB2YWx1ZTogc2V0dGluZ3NEYXRhPy5zcGlubmVyVGlwc0VuYWJsZWQgPz8gdHJ1ZSxcbiAgICAgIHR5cGU6ICdib29sZWFuJyBhcyBjb25zdCxcbiAgICAgIG9uQ2hhbmdlKHNwaW5uZXJUaXBzRW5hYmxlZDogYm9vbGVhbikge1xuICAgICAgICB1cGRhdGVTZXR0aW5nc0ZvclNvdXJjZSgnbG9jYWxTZXR0aW5ncycsIHtcbiAgICAgICAgICBzcGlubmVyVGlwc0VuYWJsZWQsXG4gICAgICAgIH0pXG4gICAgICAgIC8vIFVwZGF0ZSBsb2NhbCBzdGF0ZSB0byByZWZsZWN0IHRoZSBjaGFuZ2UgaW1tZWRpYXRlbHlcbiAgICAgICAgc2V0U2V0dGluZ3NEYXRhKHByZXYgPT4gKHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIHNwaW5uZXJUaXBzRW5hYmxlZCxcbiAgICAgICAgfSkpXG4gICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV90aXBzX3NldHRpbmdfY2hhbmdlZCcsIHtcbiAgICAgICAgICBlbmFibGVkOiBzcGlubmVyVGlwc0VuYWJsZWQsXG4gICAgICAgIH0pXG4gICAgICB9LFxuICAgIH0sXG4gICAge1xuICAgICAgaWQ6ICdwcmVmZXJzUmVkdWNlZE1vdGlvbicsXG4gICAgICBsYWJlbDogJ1JlZHVjZSBtb3Rpb24nLFxuICAgICAgdmFsdWU6IHNldHRpbmdzRGF0YT8ucHJlZmVyc1JlZHVjZWRNb3Rpb24gPz8gZmFsc2UsXG4gICAgICB0eXBlOiAnYm9vbGVhbicgYXMgY29uc3QsXG4gICAgICBvbkNoYW5nZShwcmVmZXJzUmVkdWNlZE1vdGlvbjogYm9vbGVhbikge1xuICAgICAgICB1cGRhdGVTZXR0aW5nc0ZvclNvdXJjZSgnbG9jYWxTZXR0aW5ncycsIHtcbiAgICAgICAgICBwcmVmZXJzUmVkdWNlZE1vdGlvbixcbiAgICAgICAgfSlcbiAgICAgICAgc2V0U2V0dGluZ3NEYXRhKHByZXYgPT4gKHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIHByZWZlcnNSZWR1Y2VkTW90aW9uLFxuICAgICAgICB9KSlcbiAgICAgICAgLy8gU3luYyB0byBBcHBTdGF0ZSBzbyBjb21wb25lbnRzIHJlYWN0IGltbWVkaWF0ZWx5XG4gICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIHNldHRpbmdzOiB7IC4uLnByZXYuc2V0dGluZ3MsIHByZWZlcnNSZWR1Y2VkTW90aW9uIH0sXG4gICAgICAgIH0pKVxuICAgICAgICBsb2dFdmVudCgndGVuZ3VfcmVkdWNlX21vdGlvbl9zZXR0aW5nX2NoYW5nZWQnLCB7XG4gICAgICAgICAgZW5hYmxlZDogcHJlZmVyc1JlZHVjZWRNb3Rpb24sXG4gICAgICAgIH0pXG4gICAgICB9LFxuICAgIH0sXG4gICAge1xuICAgICAgaWQ6ICd0aGlua2luZ0VuYWJsZWQnLFxuICAgICAgbGFiZWw6ICdUaGlua2luZyBtb2RlJyxcbiAgICAgIHZhbHVlOiB0aGlua2luZ0VuYWJsZWQgPz8gdHJ1ZSxcbiAgICAgIHR5cGU6ICdib29sZWFuJyBhcyBjb25zdCxcbiAgICAgIG9uQ2hhbmdlKGVuYWJsZWQ6IGJvb2xlYW4pIHtcbiAgICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiAoeyAuLi5wcmV2LCB0aGlua2luZ0VuYWJsZWQ6IGVuYWJsZWQgfSkpXG4gICAgICAgIHVwZGF0ZVNldHRpbmdzRm9yU291cmNlKCd1c2VyU2V0dGluZ3MnLCB7XG4gICAgICAgICAgYWx3YXlzVGhpbmtpbmdFbmFibGVkOiBlbmFibGVkID8gdW5kZWZpbmVkIDogZmFsc2UsXG4gICAgICAgIH0pXG4gICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV90aGlua2luZ190b2dnbGVkJywgeyBlbmFibGVkIH0pXG4gICAgICB9LFxuICAgIH0sXG4gICAgLy8gRmFzdCBtb2RlIHRvZ2dsZSAoYW50LW9ubHksIGVsaW1pbmF0ZWQgZnJvbSBleHRlcm5hbCBidWlsZHMpXG4gICAgLi4uKGlzRmFzdE1vZGVFbmFibGVkKCkgJiYgaXNGYXN0TW9kZUF2YWlsYWJsZSgpXG4gICAgICA/IFtcbiAgICAgICAgICB7XG4gICAgICAgICAgICBpZDogJ2Zhc3RNb2RlJyxcbiAgICAgICAgICAgIGxhYmVsOiBgRmFzdCBtb2RlICgke0ZBU1RfTU9ERV9NT0RFTF9ESVNQTEFZfSBvbmx5KWAsXG4gICAgICAgICAgICB2YWx1ZTogISFpc0Zhc3RNb2RlLFxuICAgICAgICAgICAgdHlwZTogJ2Jvb2xlYW4nIGFzIGNvbnN0LFxuICAgICAgICAgICAgb25DaGFuZ2UoZW5hYmxlZDogYm9vbGVhbikge1xuICAgICAgICAgICAgICBjbGVhckZhc3RNb2RlQ29vbGRvd24oKVxuICAgICAgICAgICAgICB1cGRhdGVTZXR0aW5nc0ZvclNvdXJjZSgndXNlclNldHRpbmdzJywge1xuICAgICAgICAgICAgICAgIGZhc3RNb2RlOiBlbmFibGVkID8gdHJ1ZSA6IHVuZGVmaW5lZCxcbiAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgICAgaWYgKGVuYWJsZWQpIHtcbiAgICAgICAgICAgICAgICBzZXRBcHBTdGF0ZShwcmV2ID0+ICh7XG4gICAgICAgICAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgICAgICAgICAgbWFpbkxvb3BNb2RlbDogZ2V0RmFzdE1vZGVNb2RlbCgpLFxuICAgICAgICAgICAgICAgICAgbWFpbkxvb3BNb2RlbEZvclNlc3Npb246IG51bGwsXG4gICAgICAgICAgICAgICAgICBmYXN0TW9kZTogdHJ1ZSxcbiAgICAgICAgICAgICAgICB9KSlcbiAgICAgICAgICAgICAgICBzZXRDaGFuZ2VzKHByZXYgPT4gKHtcbiAgICAgICAgICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgICAgICAgICBtb2RlbDogZ2V0RmFzdE1vZGVNb2RlbCgpLFxuICAgICAgICAgICAgICAgICAgJ0Zhc3QgbW9kZSc6ICdPTicsXG4gICAgICAgICAgICAgICAgfSkpXG4gICAgICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiAoe1xuICAgICAgICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgICAgICAgIGZhc3RNb2RlOiBmYWxzZSxcbiAgICAgICAgICAgICAgICB9KSlcbiAgICAgICAgICAgICAgICBzZXRDaGFuZ2VzKHByZXYgPT4gKHsgLi4ucHJldiwgJ0Zhc3QgbW9kZSc6ICdPRkYnIH0pKVxuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9LFxuICAgICAgICAgIH0sXG4gICAgICAgIF1cbiAgICAgIDogW10pLFxuICAgIC4uLihnZXRGZWF0dXJlVmFsdWVfQ0FDSEVEX01BWV9CRV9TVEFMRSgndGVuZ3VfY2hvbXBfaW5mbGVjdGlvbicsIGZhbHNlKVxuICAgICAgPyBbXG4gICAgICAgICAge1xuICAgICAgICAgICAgaWQ6ICdwcm9tcHRTdWdnZXN0aW9uRW5hYmxlZCcsXG4gICAgICAgICAgICBsYWJlbDogJ1Byb21wdCBzdWdnZXN0aW9ucycsXG4gICAgICAgICAgICB2YWx1ZTogcHJvbXB0U3VnZ2VzdGlvbkVuYWJsZWQsXG4gICAgICAgICAgICB0eXBlOiAnYm9vbGVhbicgYXMgY29uc3QsXG4gICAgICAgICAgICBvbkNoYW5nZShlbmFibGVkOiBib29sZWFuKSB7XG4gICAgICAgICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHtcbiAgICAgICAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgICAgICAgIHByb21wdFN1Z2dlc3Rpb25FbmFibGVkOiBlbmFibGVkLFxuICAgICAgICAgICAgICB9KSlcbiAgICAgICAgICAgICAgdXBkYXRlU2V0dGluZ3NGb3JTb3VyY2UoJ3VzZXJTZXR0aW5ncycsIHtcbiAgICAgICAgICAgICAgICBwcm9tcHRTdWdnZXN0aW9uRW5hYmxlZDogZW5hYmxlZCA/IHVuZGVmaW5lZCA6IGZhbHNlLFxuICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgfSxcbiAgICAgICAgICB9LFxuICAgICAgICBdXG4gICAgICA6IFtdKSxcbiAgICAvLyBTcGVjdWxhdGlvbiB0b2dnbGUgKGFudC1vbmx5KVxuICAgIC4uLihcImV4dGVybmFsXCIgPT09ICdhbnQnXG4gICAgICA/IFtcbiAgICAgICAgICB7XG4gICAgICAgICAgICBpZDogJ3NwZWN1bGF0aW9uRW5hYmxlZCcsXG4gICAgICAgICAgICBsYWJlbDogJ1NwZWN1bGF0aXZlIGV4ZWN1dGlvbicsXG4gICAgICAgICAgICB2YWx1ZTogZ2xvYmFsQ29uZmlnLnNwZWN1bGF0aW9uRW5hYmxlZCA/PyB0cnVlLFxuICAgICAgICAgICAgdHlwZTogJ2Jvb2xlYW4nIGFzIGNvbnN0LFxuICAgICAgICAgICAgb25DaGFuZ2UoZW5hYmxlZDogYm9vbGVhbikge1xuICAgICAgICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4ge1xuICAgICAgICAgICAgICAgIGlmIChjdXJyZW50LnNwZWN1bGF0aW9uRW5hYmxlZCA9PT0gZW5hYmxlZCkgcmV0dXJuIGN1cnJlbnRcbiAgICAgICAgICAgICAgICByZXR1cm4ge1xuICAgICAgICAgICAgICAgICAgLi4uY3VycmVudCxcbiAgICAgICAgICAgICAgICAgIHNwZWN1bGF0aW9uRW5hYmxlZDogZW5hYmxlZCxcbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgIHNldEdsb2JhbENvbmZpZyh7XG4gICAgICAgICAgICAgICAgLi4uZ2V0R2xvYmFsQ29uZmlnKCksXG4gICAgICAgICAgICAgICAgc3BlY3VsYXRpb25FbmFibGVkOiBlbmFibGVkLFxuICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgICBsb2dFdmVudCgndGVuZ3Vfc3BlY3VsYXRpb25fc2V0dGluZ19jaGFuZ2VkJywge1xuICAgICAgICAgICAgICAgIGVuYWJsZWQsXG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICB9LFxuICAgICAgICAgIH0sXG4gICAgICAgIF1cbiAgICAgIDogW10pLFxuICAgIC4uLihpc0ZpbGVDaGVja3BvaW50aW5nQXZhaWxhYmxlXG4gICAgICA/IFtcbiAgICAgICAgICB7XG4gICAgICAgICAgICBpZDogJ2ZpbGVDaGVja3BvaW50aW5nRW5hYmxlZCcsXG4gICAgICAgICAgICBsYWJlbDogJ1Jld2luZCBjb2RlIChjaGVja3BvaW50cyknLFxuICAgICAgICAgICAgdmFsdWU6IGdsb2JhbENvbmZpZy5maWxlQ2hlY2twb2ludGluZ0VuYWJsZWQsXG4gICAgICAgICAgICB0eXBlOiAnYm9vbGVhbicgYXMgY29uc3QsXG4gICAgICAgICAgICBvbkNoYW5nZShlbmFibGVkOiBib29sZWFuKSB7XG4gICAgICAgICAgICAgIHNhdmVHbG9iYWxDb25maWcoY3VycmVudCA9PiAoe1xuICAgICAgICAgICAgICAgIC4uLmN1cnJlbnQsXG4gICAgICAgICAgICAgICAgZmlsZUNoZWNrcG9pbnRpbmdFbmFibGVkOiBlbmFibGVkLFxuICAgICAgICAgICAgICB9KSlcbiAgICAgICAgICAgICAgc2V0R2xvYmFsQ29uZmlnKHtcbiAgICAgICAgICAgICAgICAuLi5nZXRHbG9iYWxDb25maWcoKSxcbiAgICAgICAgICAgICAgICBmaWxlQ2hlY2twb2ludGluZ0VuYWJsZWQ6IGVuYWJsZWQsXG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV9maWxlX2hpc3Rvcnlfc25hcHNob3RzX3NldHRpbmdfY2hhbmdlZCcsIHtcbiAgICAgICAgICAgICAgICBlbmFibGVkOiBlbmFibGVkLFxuICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgfSxcbiAgICAgICAgICB9LFxuICAgICAgICBdXG4gICAgICA6IFtdKSxcbiAgICB7XG4gICAgICBpZDogJ3ZlcmJvc2UnLFxuICAgICAgbGFiZWw6ICdWZXJib3NlIG91dHB1dCcsXG4gICAgICB2YWx1ZTogdmVyYm9zZSxcbiAgICAgIHR5cGU6ICdib29sZWFuJyxcbiAgICAgIG9uQ2hhbmdlOiBvbkNoYW5nZVZlcmJvc2UsXG4gICAgfSxcbiAgICB7XG4gICAgICBpZDogJ3Rlcm1pbmFsUHJvZ3Jlc3NCYXJFbmFibGVkJyxcbiAgICAgIGxhYmVsOiAnVGVybWluYWwgcHJvZ3Jlc3MgYmFyJyxcbiAgICAgIHZhbHVlOiBnbG9iYWxDb25maWcudGVybWluYWxQcm9ncmVzc0JhckVuYWJsZWQsXG4gICAgICB0eXBlOiAnYm9vbGVhbicgYXMgY29uc3QsXG4gICAgICBvbkNoYW5nZSh0ZXJtaW5hbFByb2dyZXNzQmFyRW5hYmxlZDogYm9vbGVhbikge1xuICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4gKHtcbiAgICAgICAgICAuLi5jdXJyZW50LFxuICAgICAgICAgIHRlcm1pbmFsUHJvZ3Jlc3NCYXJFbmFibGVkLFxuICAgICAgICB9KSlcbiAgICAgICAgc2V0R2xvYmFsQ29uZmlnKHsgLi4uZ2V0R2xvYmFsQ29uZmlnKCksIHRlcm1pbmFsUHJvZ3Jlc3NCYXJFbmFibGVkIH0pXG4gICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV90ZXJtaW5hbF9wcm9ncmVzc19iYXJfc2V0dGluZ19jaGFuZ2VkJywge1xuICAgICAgICAgIGVuYWJsZWQ6IHRlcm1pbmFsUHJvZ3Jlc3NCYXJFbmFibGVkLFxuICAgICAgICB9KVxuICAgICAgfSxcbiAgICB9LFxuICAgIC4uLihnZXRGZWF0dXJlVmFsdWVfQ0FDSEVEX01BWV9CRV9TVEFMRSgndGVuZ3VfdGVybWluYWxfc2lkZWJhcicsIGZhbHNlKVxuICAgICAgPyBbXG4gICAgICAgICAge1xuICAgICAgICAgICAgaWQ6ICdzaG93U3RhdHVzSW5UZXJtaW5hbFRhYicsXG4gICAgICAgICAgICBsYWJlbDogJ1Nob3cgc3RhdHVzIGluIHRlcm1pbmFsIHRhYicsXG4gICAgICAgICAgICB2YWx1ZTogZ2xvYmFsQ29uZmlnLnNob3dTdGF0dXNJblRlcm1pbmFsVGFiID8/IGZhbHNlLFxuICAgICAgICAgICAgdHlwZTogJ2Jvb2xlYW4nIGFzIGNvbnN0LFxuICAgICAgICAgICAgb25DaGFuZ2Uoc2hvd1N0YXR1c0luVGVybWluYWxUYWI6IGJvb2xlYW4pIHtcbiAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+ICh7XG4gICAgICAgICAgICAgICAgLi4uY3VycmVudCxcbiAgICAgICAgICAgICAgICBzaG93U3RhdHVzSW5UZXJtaW5hbFRhYixcbiAgICAgICAgICAgICAgfSkpXG4gICAgICAgICAgICAgIHNldEdsb2JhbENvbmZpZyh7XG4gICAgICAgICAgICAgICAgLi4uZ2V0R2xvYmFsQ29uZmlnKCksXG4gICAgICAgICAgICAgICAgc2hvd1N0YXR1c0luVGVybWluYWxUYWIsXG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV90ZXJtaW5hbF90YWJfc3RhdHVzX3NldHRpbmdfY2hhbmdlZCcsIHtcbiAgICAgICAgICAgICAgICBlbmFibGVkOiBzaG93U3RhdHVzSW5UZXJtaW5hbFRhYixcbiAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgXVxuICAgICAgOiBbXSksXG4gICAge1xuICAgICAgaWQ6ICdzaG93VHVybkR1cmF0aW9uJyxcbiAgICAgIGxhYmVsOiAnU2hvdyB0dXJuIGR1cmF0aW9uJyxcbiAgICAgIHZhbHVlOiBnbG9iYWxDb25maWcuc2hvd1R1cm5EdXJhdGlvbixcbiAgICAgIHR5cGU6ICdib29sZWFuJyBhcyBjb25zdCxcbiAgICAgIG9uQ2hhbmdlKHNob3dUdXJuRHVyYXRpb246IGJvb2xlYW4pIHtcbiAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+ICh7IC4uLmN1cnJlbnQsIHNob3dUdXJuRHVyYXRpb24gfSkpXG4gICAgICAgIHNldEdsb2JhbENvbmZpZyh7IC4uLmdldEdsb2JhbENvbmZpZygpLCBzaG93VHVybkR1cmF0aW9uIH0pXG4gICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV9zaG93X3R1cm5fZHVyYXRpb25fc2V0dGluZ19jaGFuZ2VkJywge1xuICAgICAgICAgIGVuYWJsZWQ6IHNob3dUdXJuRHVyYXRpb24sXG4gICAgICAgIH0pXG4gICAgICB9LFxuICAgIH0sXG4gICAge1xuICAgICAgaWQ6ICdkZWZhdWx0UGVybWlzc2lvbk1vZGUnLFxuICAgICAgbGFiZWw6ICdEZWZhdWx0IHBlcm1pc3Npb24gbW9kZScsXG4gICAgICB2YWx1ZTogc2V0dGluZ3NEYXRhPy5wZXJtaXNzaW9ucz8uZGVmYXVsdE1vZGUgfHwgJ2RlZmF1bHQnLFxuICAgICAgb3B0aW9uczogKCgpID0+IHtcbiAgICAgICAgY29uc3QgcHJpb3JpdHlPcmRlcjogUGVybWlzc2lvbk1vZGVbXSA9IFsnZGVmYXVsdCcsICdwbGFuJ11cbiAgICAgICAgY29uc3QgYWxsTW9kZXM6IHJlYWRvbmx5IFBlcm1pc3Npb25Nb2RlW10gPSBmZWF0dXJlKFxuICAgICAgICAgICdUUkFOU0NSSVBUX0NMQVNTSUZJRVInLFxuICAgICAgICApXG4gICAgICAgICAgPyBQRVJNSVNTSU9OX01PREVTXG4gICAgICAgICAgOiBFWFRFUk5BTF9QRVJNSVNTSU9OX01PREVTXG4gICAgICAgIGNvbnN0IGV4Y2x1ZGVkOiBQZXJtaXNzaW9uTW9kZVtdID0gWydieXBhc3NQZXJtaXNzaW9ucyddXG4gICAgICAgIGlmIChmZWF0dXJlKCdUUkFOU0NSSVBUX0NMQVNTSUZJRVInKSAmJiAhc2hvd0F1dG9JbkRlZmF1bHRNb2RlUGlja2VyKSB7XG4gICAgICAgICAgZXhjbHVkZWQucHVzaCgnYXV0bycpXG4gICAgICAgIH1cbiAgICAgICAgcmV0dXJuIFtcbiAgICAgICAgICAuLi5wcmlvcml0eU9yZGVyLFxuICAgICAgICAgIC4uLmFsbE1vZGVzLmZpbHRlcihcbiAgICAgICAgICAgIG0gPT4gIXByaW9yaXR5T3JkZXIuaW5jbHVkZXMobSkgJiYgIWV4Y2x1ZGVkLmluY2x1ZGVzKG0pLFxuICAgICAgICAgICksXG4gICAgICAgIF1cbiAgICAgIH0pKCksXG4gICAgICB0eXBlOiAnZW51bScgYXMgY29uc3QsXG4gICAgICBvbkNoYW5nZShtb2RlOiBzdHJpbmcpIHtcbiAgICAgICAgY29uc3QgcGFyc2VkTW9kZSA9IHBlcm1pc3Npb25Nb2RlRnJvbVN0cmluZyhtb2RlKVxuICAgICAgICAvLyBJbnRlcm5hbCBtb2RlcyAoZS5nLiBhdXRvKSBhcmUgc3RvcmVkIGRpcmVjdGx5XG4gICAgICAgIGNvbnN0IHZhbGlkYXRlZE1vZGUgPSBpc0V4dGVybmFsUGVybWlzc2lvbk1vZGUocGFyc2VkTW9kZSlcbiAgICAgICAgICA/IHRvRXh0ZXJuYWxQZXJtaXNzaW9uTW9kZShwYXJzZWRNb2RlKVxuICAgICAgICAgIDogcGFyc2VkTW9kZVxuICAgICAgICBjb25zdCByZXN1bHQgPSB1cGRhdGVTZXR0aW5nc0ZvclNvdXJjZSgndXNlclNldHRpbmdzJywge1xuICAgICAgICAgIHBlcm1pc3Npb25zOiB7XG4gICAgICAgICAgICAuLi5zZXR0aW5nc0RhdGE/LnBlcm1pc3Npb25zLFxuICAgICAgICAgICAgZGVmYXVsdE1vZGU6IHZhbGlkYXRlZE1vZGUgYXMgRXh0ZXJuYWxQZXJtaXNzaW9uTW9kZSxcbiAgICAgICAgICB9LFxuICAgICAgICB9KVxuXG4gICAgICAgIGlmIChyZXN1bHQuZXJyb3IpIHtcbiAgICAgICAgICBsb2dFcnJvcihyZXN1bHQuZXJyb3IpXG4gICAgICAgICAgcmV0dXJuXG4gICAgICAgIH1cblxuICAgICAgICAvLyBVcGRhdGUgbG9jYWwgc3RhdGUgdG8gcmVmbGVjdCB0aGUgY2hhbmdlIGltbWVkaWF0ZWx5LlxuICAgICAgICAvLyB2YWxpZGF0ZWRNb2RlIGlzIHR5cGVkIGFzIHRoZSB3aWRlIFBlcm1pc3Npb25Nb2RlIHVuaW9uIGJ1dCBhdFxuICAgICAgICAvLyBydW50aW1lIGlzIGFsd2F5cyBhIFBFUk1JU1NJT05fTU9ERVMgbWVtYmVyICh0aGUgb3B0aW9ucyBkcm9wZG93blxuICAgICAgICAvLyBpcyBidWlsdCBmcm9tIHRoYXQgYXJyYXkgYWJvdmUpLCBzbyB0aGlzIG5hcnJvd2luZyBpcyBzb3VuZC5cbiAgICAgICAgc2V0U2V0dGluZ3NEYXRhKHByZXYgPT4gKHtcbiAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgIHBlcm1pc3Npb25zOiB7XG4gICAgICAgICAgICAuLi5wcmV2Py5wZXJtaXNzaW9ucyxcbiAgICAgICAgICAgIGRlZmF1bHRNb2RlOiB2YWxpZGF0ZWRNb2RlIGFzICh0eXBlb2YgUEVSTUlTU0lPTl9NT0RFUylbbnVtYmVyXSxcbiAgICAgICAgICB9LFxuICAgICAgICB9KSlcbiAgICAgICAgLy8gVHJhY2sgY2hhbmdlc1xuICAgICAgICBzZXRDaGFuZ2VzKHByZXYgPT4gKHsgLi4ucHJldiwgZGVmYXVsdFBlcm1pc3Npb25Nb2RlOiBtb2RlIH0pKVxuICAgICAgICBsb2dFdmVudCgndGVuZ3VfY29uZmlnX2NoYW5nZWQnLCB7XG4gICAgICAgICAgc2V0dGluZzpcbiAgICAgICAgICAgICdkZWZhdWx0UGVybWlzc2lvbk1vZGUnIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICAgICAgdmFsdWU6XG4gICAgICAgICAgICBtb2RlIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICAgIH0pXG4gICAgICB9LFxuICAgIH0sXG4gICAgLi4uKGZlYXR1cmUoJ1RSQU5TQ1JJUFRfQ0xBU1NJRklFUicpICYmIHNob3dBdXRvSW5EZWZhdWx0TW9kZVBpY2tlclxuICAgICAgPyBbXG4gICAgICAgICAge1xuICAgICAgICAgICAgaWQ6ICd1c2VBdXRvTW9kZUR1cmluZ1BsYW4nLFxuICAgICAgICAgICAgbGFiZWw6ICdVc2UgYXV0byBtb2RlIGR1cmluZyBwbGFuJyxcbiAgICAgICAgICAgIHZhbHVlOlxuICAgICAgICAgICAgICAoc2V0dGluZ3NEYXRhIGFzIHsgdXNlQXV0b01vZGVEdXJpbmdQbGFuPzogYm9vbGVhbiB9IHwgdW5kZWZpbmVkKVxuICAgICAgICAgICAgICAgID8udXNlQXV0b01vZGVEdXJpbmdQbGFuID8/IHRydWUsXG4gICAgICAgICAgICB0eXBlOiAnYm9vbGVhbicgYXMgY29uc3QsXG4gICAgICAgICAgICBvbkNoYW5nZSh1c2VBdXRvTW9kZUR1cmluZ1BsYW46IGJvb2xlYW4pIHtcbiAgICAgICAgICAgICAgdXBkYXRlU2V0dGluZ3NGb3JTb3VyY2UoJ3VzZXJTZXR0aW5ncycsIHtcbiAgICAgICAgICAgICAgICB1c2VBdXRvTW9kZUR1cmluZ1BsYW4sXG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgIHNldFNldHRpbmdzRGF0YShwcmV2ID0+ICh7XG4gICAgICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgICAgICB1c2VBdXRvTW9kZUR1cmluZ1BsYW4sXG4gICAgICAgICAgICAgIH0pKVxuICAgICAgICAgICAgICAvLyBJbnRlcm5hbCB3cml0ZXMgc3VwcHJlc3MgdGhlIGZpbGUgd2F0Y2hlciwgc29cbiAgICAgICAgICAgICAgLy8gYXBwbHlTZXR0aW5nc0NoYW5nZSB3b24ndCBmaXJlLiBSZWNvbmNpbGUgZGlyZWN0bHkgc29cbiAgICAgICAgICAgICAgLy8gbWlkLXBsYW4gdG9nZ2xlcyB0YWtlIGVmZmVjdCBpbW1lZGlhdGVseS5cbiAgICAgICAgICAgICAgc2V0QXBwU3RhdGUocHJldiA9PiB7XG4gICAgICAgICAgICAgICAgY29uc3QgbmV4dCA9IHRyYW5zaXRpb25QbGFuQXV0b01vZGUocHJldi50b29sUGVybWlzc2lvbkNvbnRleHQpXG4gICAgICAgICAgICAgICAgaWYgKG5leHQgPT09IHByZXYudG9vbFBlcm1pc3Npb25Db250ZXh0KSByZXR1cm4gcHJldlxuICAgICAgICAgICAgICAgIHJldHVybiB7IC4uLnByZXYsIHRvb2xQZXJtaXNzaW9uQ29udGV4dDogbmV4dCB9XG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgIHNldENoYW5nZXMocHJldiA9PiAoe1xuICAgICAgICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgICAgICAgJ1VzZSBhdXRvIG1vZGUgZHVyaW5nIHBsYW4nOiB1c2VBdXRvTW9kZUR1cmluZ1BsYW4sXG4gICAgICAgICAgICAgIH0pKVxuICAgICAgICAgICAgfSxcbiAgICAgICAgICB9LFxuICAgICAgICBdXG4gICAgICA6IFtdKSxcbiAgICB7XG4gICAgICBpZDogJ3Jlc3BlY3RHaXRpZ25vcmUnLFxuICAgICAgbGFiZWw6ICdSZXNwZWN0IC5naXRpZ25vcmUgaW4gZmlsZSBwaWNrZXInLFxuICAgICAgdmFsdWU6IGdsb2JhbENvbmZpZy5yZXNwZWN0R2l0aWdub3JlLFxuICAgICAgdHlwZTogJ2Jvb2xlYW4nIGFzIGNvbnN0LFxuICAgICAgb25DaGFuZ2UocmVzcGVjdEdpdGlnbm9yZTogYm9vbGVhbikge1xuICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4gKHsgLi4uY3VycmVudCwgcmVzcGVjdEdpdGlnbm9yZSB9KSlcbiAgICAgICAgc2V0R2xvYmFsQ29uZmlnKHsgLi4uZ2V0R2xvYmFsQ29uZmlnKCksIHJlc3BlY3RHaXRpZ25vcmUgfSlcbiAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X3Jlc3BlY3RfZ2l0aWdub3JlX3NldHRpbmdfY2hhbmdlZCcsIHtcbiAgICAgICAgICBlbmFibGVkOiByZXNwZWN0R2l0aWdub3JlLFxuICAgICAgICB9KVxuICAgICAgfSxcbiAgICB9LFxuICAgIHtcbiAgICAgIGlkOiAnY29weUZ1bGxSZXNwb25zZScsXG4gICAgICBsYWJlbDogJ0Fsd2F5cyBjb3B5IGZ1bGwgcmVzcG9uc2UgKHNraXAgL2NvcHkgcGlja2VyKScsXG4gICAgICB2YWx1ZTogZ2xvYmFsQ29uZmlnLmNvcHlGdWxsUmVzcG9uc2UsXG4gICAgICB0eXBlOiAnYm9vbGVhbicgYXMgY29uc3QsXG4gICAgICBvbkNoYW5nZShjb3B5RnVsbFJlc3BvbnNlOiBib29sZWFuKSB7XG4gICAgICAgIHNhdmVHbG9iYWxDb25maWcoY3VycmVudCA9PiAoeyAuLi5jdXJyZW50LCBjb3B5RnVsbFJlc3BvbnNlIH0pKVxuICAgICAgICBzZXRHbG9iYWxDb25maWcoeyAuLi5nZXRHbG9iYWxDb25maWcoKSwgY29weUZ1bGxSZXNwb25zZSB9KVxuICAgICAgICBsb2dFdmVudCgndGVuZ3VfY29uZmlnX2NoYW5nZWQnLCB7XG4gICAgICAgICAgc2V0dGluZzpcbiAgICAgICAgICAgICdjb3B5RnVsbFJlc3BvbnNlJyBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICAgIHZhbHVlOiBTdHJpbmcoXG4gICAgICAgICAgICBjb3B5RnVsbFJlc3BvbnNlLFxuICAgICAgICAgICkgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgfSlcbiAgICAgIH0sXG4gICAgfSxcbiAgICAvLyBDb3B5LW9uLXNlbGVjdCBpcyBvbmx5IG1lYW5pbmdmdWwgd2l0aCBpbi1hcHAgc2VsZWN0aW9uIChmdWxsc2NyZWVuXG4gICAgLy8gYWx0LXNjcmVlbiBtb2RlKS4gSW4gaW5saW5lIG1vZGUgdGhlIHRlcm1pbmFsIGVtdWxhdG9yIG93bnMgc2VsZWN0aW9uLlxuICAgIC4uLihpc0Z1bGxzY3JlZW5FbnZFbmFibGVkKClcbiAgICAgID8gW1xuICAgICAgICAgIHtcbiAgICAgICAgICAgIGlkOiAnY29weU9uU2VsZWN0JyxcbiAgICAgICAgICAgIGxhYmVsOiAnQ29weSBvbiBzZWxlY3QnLFxuICAgICAgICAgICAgdmFsdWU6IGdsb2JhbENvbmZpZy5jb3B5T25TZWxlY3QgPz8gdHJ1ZSxcbiAgICAgICAgICAgIHR5cGU6ICdib29sZWFuJyBhcyBjb25zdCxcbiAgICAgICAgICAgIG9uQ2hhbmdlKGNvcHlPblNlbGVjdDogYm9vbGVhbikge1xuICAgICAgICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4gKHsgLi4uY3VycmVudCwgY29weU9uU2VsZWN0IH0pKVxuICAgICAgICAgICAgICBzZXRHbG9iYWxDb25maWcoeyAuLi5nZXRHbG9iYWxDb25maWcoKSwgY29weU9uU2VsZWN0IH0pXG4gICAgICAgICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV9jb25maWdfY2hhbmdlZCcsIHtcbiAgICAgICAgICAgICAgICBzZXR0aW5nOlxuICAgICAgICAgICAgICAgICAgJ2NvcHlPblNlbGVjdCcgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgICB2YWx1ZTogU3RyaW5nKFxuICAgICAgICAgICAgICAgICAgY29weU9uU2VsZWN0LFxuICAgICAgICAgICAgICAgICkgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgXVxuICAgICAgOiBbXSksXG4gICAgLy8gYXV0b1VwZGF0ZXMgc2V0dGluZyBpcyBoaWRkZW4gLSB1c2UgRElTQUJMRV9BVVRPVVBEQVRFUiBlbnYgdmFyIHRvIGNvbnRyb2xcbiAgICBhdXRvVXBkYXRlckRpc2FibGVkUmVhc29uXG4gICAgICA/IHtcbiAgICAgICAgICBpZDogJ2F1dG9VcGRhdGVzQ2hhbm5lbCcsXG4gICAgICAgICAgbGFiZWw6ICdBdXRvLXVwZGF0ZSBjaGFubmVsJyxcbiAgICAgICAgICB2YWx1ZTogJ2Rpc2FibGVkJyxcbiAgICAgICAgICB0eXBlOiAnbWFuYWdlZEVudW0nIGFzIGNvbnN0LFxuICAgICAgICAgIG9uQ2hhbmdlKCkge30sXG4gICAgICAgIH1cbiAgICAgIDoge1xuICAgICAgICAgIGlkOiAnYXV0b1VwZGF0ZXNDaGFubmVsJyxcbiAgICAgICAgICBsYWJlbDogJ0F1dG8tdXBkYXRlIGNoYW5uZWwnLFxuICAgICAgICAgIHZhbHVlOiBzZXR0aW5nc0RhdGE/LmF1dG9VcGRhdGVzQ2hhbm5lbCA/PyAnbGF0ZXN0JyxcbiAgICAgICAgICB0eXBlOiAnbWFuYWdlZEVudW0nIGFzIGNvbnN0LFxuICAgICAgICAgIG9uQ2hhbmdlKCkge1xuICAgICAgICAgICAgLy8gSGFuZGxlZCB2aWEgdG9nZ2xlU2V0dGluZyAtPiAnQ2hhbm5lbERvd25ncmFkZSdcbiAgICAgICAgICB9LFxuICAgICAgICB9LFxuICAgIHtcbiAgICAgIGlkOiAndGhlbWUnLFxuICAgICAgbGFiZWw6ICdUaGVtZScsXG4gICAgICB2YWx1ZTogdGhlbWVTZXR0aW5nLFxuICAgICAgdHlwZTogJ21hbmFnZWRFbnVtJyxcbiAgICAgIG9uQ2hhbmdlOiBzZXRUaGVtZSxcbiAgICB9LFxuICAgIHtcbiAgICAgIGlkOiAnbm90aWZDaGFubmVsJyxcbiAgICAgIGxhYmVsOlxuICAgICAgICBmZWF0dXJlKCdLQUlST1MnKSB8fCBmZWF0dXJlKCdLQUlST1NfUFVTSF9OT1RJRklDQVRJT04nKVxuICAgICAgICAgID8gJ0xvY2FsIG5vdGlmaWNhdGlvbnMnXG4gICAgICAgICAgOiAnTm90aWZpY2F0aW9ucycsXG4gICAgICB2YWx1ZTogZ2xvYmFsQ29uZmlnLnByZWZlcnJlZE5vdGlmQ2hhbm5lbCxcbiAgICAgIG9wdGlvbnM6IFtcbiAgICAgICAgJ2F1dG8nLFxuICAgICAgICAnaXRlcm0yJyxcbiAgICAgICAgJ3Rlcm1pbmFsX2JlbGwnLFxuICAgICAgICAnaXRlcm0yX3dpdGhfYmVsbCcsXG4gICAgICAgICdraXR0eScsXG4gICAgICAgICdnaG9zdHR5JyxcbiAgICAgICAgJ25vdGlmaWNhdGlvbnNfZGlzYWJsZWQnLFxuICAgICAgXSxcbiAgICAgIHR5cGU6ICdlbnVtJyxcbiAgICAgIG9uQ2hhbmdlKG5vdGlmQ2hhbm5lbDogR2xvYmFsQ29uZmlnWydwcmVmZXJyZWROb3RpZkNoYW5uZWwnXSkge1xuICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4gKHtcbiAgICAgICAgICAuLi5jdXJyZW50LFxuICAgICAgICAgIHByZWZlcnJlZE5vdGlmQ2hhbm5lbDogbm90aWZDaGFubmVsLFxuICAgICAgICB9KSlcbiAgICAgICAgc2V0R2xvYmFsQ29uZmlnKHtcbiAgICAgICAgICAuLi5nZXRHbG9iYWxDb25maWcoKSxcbiAgICAgICAgICBwcmVmZXJyZWROb3RpZkNoYW5uZWw6IG5vdGlmQ2hhbm5lbCxcbiAgICAgICAgfSlcbiAgICAgIH0sXG4gICAgfSxcbiAgICAuLi4oZmVhdHVyZSgnS0FJUk9TJykgfHwgZmVhdHVyZSgnS0FJUk9TX1BVU0hfTk9USUZJQ0FUSU9OJylcbiAgICAgID8gW1xuICAgICAgICAgIHtcbiAgICAgICAgICAgIGlkOiAndGFza0NvbXBsZXRlTm90aWZFbmFibGVkJyxcbiAgICAgICAgICAgIGxhYmVsOiAnUHVzaCB3aGVuIGlkbGUnLFxuICAgICAgICAgICAgdmFsdWU6IGdsb2JhbENvbmZpZy50YXNrQ29tcGxldGVOb3RpZkVuYWJsZWQgPz8gZmFsc2UsXG4gICAgICAgICAgICB0eXBlOiAnYm9vbGVhbicgYXMgY29uc3QsXG4gICAgICAgICAgICBvbkNoYW5nZSh0YXNrQ29tcGxldGVOb3RpZkVuYWJsZWQ6IGJvb2xlYW4pIHtcbiAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+ICh7XG4gICAgICAgICAgICAgICAgLi4uY3VycmVudCxcbiAgICAgICAgICAgICAgICB0YXNrQ29tcGxldGVOb3RpZkVuYWJsZWQsXG4gICAgICAgICAgICAgIH0pKVxuICAgICAgICAgICAgICBzZXRHbG9iYWxDb25maWcoe1xuICAgICAgICAgICAgICAgIC4uLmdldEdsb2JhbENvbmZpZygpLFxuICAgICAgICAgICAgICAgIHRhc2tDb21wbGV0ZU5vdGlmRW5hYmxlZCxcbiAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgICB7XG4gICAgICAgICAgICBpZDogJ2lucHV0TmVlZGVkTm90aWZFbmFibGVkJyxcbiAgICAgICAgICAgIGxhYmVsOiAnUHVzaCB3aGVuIGlucHV0IG5lZWRlZCcsXG4gICAgICAgICAgICB2YWx1ZTogZ2xvYmFsQ29uZmlnLmlucHV0TmVlZGVkTm90aWZFbmFibGVkID8/IGZhbHNlLFxuICAgICAgICAgICAgdHlwZTogJ2Jvb2xlYW4nIGFzIGNvbnN0LFxuICAgICAgICAgICAgb25DaGFuZ2UoaW5wdXROZWVkZWROb3RpZkVuYWJsZWQ6IGJvb2xlYW4pIHtcbiAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+ICh7XG4gICAgICAgICAgICAgICAgLi4uY3VycmVudCxcbiAgICAgICAgICAgICAgICBpbnB1dE5lZWRlZE5vdGlmRW5hYmxlZCxcbiAgICAgICAgICAgICAgfSkpXG4gICAgICAgICAgICAgIHNldEdsb2JhbENvbmZpZyh7XG4gICAgICAgICAgICAgICAgLi4uZ2V0R2xvYmFsQ29uZmlnKCksXG4gICAgICAgICAgICAgICAgaW5wdXROZWVkZWROb3RpZkVuYWJsZWQsXG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICB9LFxuICAgICAgICAgIH0sXG4gICAgICAgICAge1xuICAgICAgICAgICAgaWQ6ICdhZ2VudFB1c2hOb3RpZkVuYWJsZWQnLFxuICAgICAgICAgICAgbGFiZWw6ICdQdXNoIHdoZW4gQ2xhdWRlIGRlY2lkZXMnLFxuICAgICAgICAgICAgdmFsdWU6IGdsb2JhbENvbmZpZy5hZ2VudFB1c2hOb3RpZkVuYWJsZWQgPz8gZmFsc2UsXG4gICAgICAgICAgICB0eXBlOiAnYm9vbGVhbicgYXMgY29uc3QsXG4gICAgICAgICAgICBvbkNoYW5nZShhZ2VudFB1c2hOb3RpZkVuYWJsZWQ6IGJvb2xlYW4pIHtcbiAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+ICh7XG4gICAgICAgICAgICAgICAgLi4uY3VycmVudCxcbiAgICAgICAgICAgICAgICBhZ2VudFB1c2hOb3RpZkVuYWJsZWQsXG4gICAgICAgICAgICAgIH0pKVxuICAgICAgICAgICAgICBzZXRHbG9iYWxDb25maWcoe1xuICAgICAgICAgICAgICAgIC4uLmdldEdsb2JhbENvbmZpZygpLFxuICAgICAgICAgICAgICAgIGFnZW50UHVzaE5vdGlmRW5hYmxlZCxcbiAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgXVxuICAgICAgOiBbXSksXG4gICAge1xuICAgICAgaWQ6ICdvdXRwdXRTdHlsZScsXG4gICAgICBsYWJlbDogJ091dHB1dCBzdHlsZScsXG4gICAgICB2YWx1ZTogY3VycmVudE91dHB1dFN0eWxlLFxuICAgICAgdHlwZTogJ21hbmFnZWRFbnVtJyBhcyBjb25zdCxcbiAgICAgIG9uQ2hhbmdlOiAoKSA9PiB7fSwgLy8gaGFuZGxlZCBieSBPdXRwdXRTdHlsZVBpY2tlciBzdWJtZW51XG4gICAgfSxcbiAgICAuLi4oc2hvd0RlZmF1bHRWaWV3UGlja2VyXG4gICAgICA/IFtcbiAgICAgICAgICB7XG4gICAgICAgICAgICBpZDogJ2RlZmF1bHRWaWV3JyxcbiAgICAgICAgICAgIGxhYmVsOiAnV2hhdCB5b3Ugc2VlIGJ5IGRlZmF1bHQnLFxuICAgICAgICAgICAgLy8gJ2RlZmF1bHQnIG1lYW5zIHRoZSBzZXR0aW5nIGlzIHVuc2V0IOKAlCBjdXJyZW50bHkgcmVzb2x2ZXMgdG9cbiAgICAgICAgICAgIC8vIHRyYW5zY3JpcHQgKG1haW4udHN4IGZhbGxzIHRocm91Z2ggd2hlbiBkZWZhdWx0VmlldyAhPT0gJ2NoYXQnKS5cbiAgICAgICAgICAgIC8vIFN0cmluZygpIG5hcnJvd3MgdGhlIGNvbmRpdGlvbmFsLXNjaGVtYS1zcHJlYWQgdW5pb24gdG8gc3RyaW5nLlxuICAgICAgICAgICAgdmFsdWU6XG4gICAgICAgICAgICAgIHNldHRpbmdzRGF0YT8uZGVmYXVsdFZpZXcgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgID8gJ2RlZmF1bHQnXG4gICAgICAgICAgICAgICAgOiBTdHJpbmcoc2V0dGluZ3NEYXRhLmRlZmF1bHRWaWV3KSxcbiAgICAgICAgICAgIG9wdGlvbnM6IFsndHJhbnNjcmlwdCcsICdjaGF0JywgJ2RlZmF1bHQnXSxcbiAgICAgICAgICAgIHR5cGU6ICdlbnVtJyBhcyBjb25zdCxcbiAgICAgICAgICAgIG9uQ2hhbmdlKHNlbGVjdGVkOiBzdHJpbmcpIHtcbiAgICAgICAgICAgICAgY29uc3QgZGVmYXVsdFZpZXcgPVxuICAgICAgICAgICAgICAgIHNlbGVjdGVkID09PSAnZGVmYXVsdCdcbiAgICAgICAgICAgICAgICAgID8gdW5kZWZpbmVkXG4gICAgICAgICAgICAgICAgICA6IChzZWxlY3RlZCBhcyAnY2hhdCcgfCAndHJhbnNjcmlwdCcpXG4gICAgICAgICAgICAgIHVwZGF0ZVNldHRpbmdzRm9yU291cmNlKCdsb2NhbFNldHRpbmdzJywgeyBkZWZhdWx0VmlldyB9KVxuICAgICAgICAgICAgICBzZXRTZXR0aW5nc0RhdGEocHJldiA9PiAoeyAuLi5wcmV2LCBkZWZhdWx0VmlldyB9KSlcbiAgICAgICAgICAgICAgY29uc3QgbmV4dEJyaWVmID0gZGVmYXVsdFZpZXcgPT09ICdjaGF0J1xuICAgICAgICAgICAgICBzZXRBcHBTdGF0ZShwcmV2ID0+IHtcbiAgICAgICAgICAgICAgICBpZiAocHJldi5pc0JyaWVmT25seSA9PT0gbmV4dEJyaWVmKSByZXR1cm4gcHJldlxuICAgICAgICAgICAgICAgIHJldHVybiB7IC4uLnByZXYsIGlzQnJpZWZPbmx5OiBuZXh0QnJpZWYgfVxuICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgICAvLyBLZWVwIHVzZXJNc2dPcHRJbiBpbiBzeW5jIHNvIHRoZSB0b29sIGxpc3QgZm9sbG93cyB0aGUgdmlldy5cbiAgICAgICAgICAgICAgLy8gVHdvLXdheSBub3cgKHNhbWUgYXMgL2JyaWVmKSDigJQgYWNjZXB0aW5nIGEgY2FjaGUgaW52YWxpZGF0aW9uXG4gICAgICAgICAgICAgIC8vIGlzIGJldHRlciB0aGFuIGxlYXZpbmcgdGhlIHRvb2wgb24gYWZ0ZXIgc3dpdGNoaW5nIGF3YXkuXG4gICAgICAgICAgICAgIC8vIFJldmVydGVkIG9uIEVzY2FwZSB2aWEgaW5pdGlhbFVzZXJNc2dPcHRJbiBzbmFwc2hvdC5cbiAgICAgICAgICAgICAgc2V0VXNlck1zZ09wdEluKG5leHRCcmllZilcbiAgICAgICAgICAgICAgc2V0Q2hhbmdlcyhwcmV2ID0+ICh7IC4uLnByZXYsICdEZWZhdWx0IHZpZXcnOiBzZWxlY3RlZCB9KSlcbiAgICAgICAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X2RlZmF1bHRfdmlld19zZXR0aW5nX2NoYW5nZWQnLCB7XG4gICAgICAgICAgICAgICAgdmFsdWU6IChkZWZhdWx0VmlldyA/P1xuICAgICAgICAgICAgICAgICAgJ3Vuc2V0JykgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgXVxuICAgICAgOiBbXSksXG4gICAge1xuICAgICAgaWQ6ICdsYW5ndWFnZScsXG4gICAgICBsYWJlbDogJ0xhbmd1YWdlJyxcbiAgICAgIHZhbHVlOiBjdXJyZW50TGFuZ3VhZ2UgPz8gJ0RlZmF1bHQgKEVuZ2xpc2gpJyxcbiAgICAgIHR5cGU6ICdtYW5hZ2VkRW51bScgYXMgY29uc3QsXG4gICAgICBvbkNoYW5nZTogKCkgPT4ge30sIC8vIGhhbmRsZWQgYnkgTGFuZ3VhZ2VQaWNrZXIgc3VibWVudVxuICAgIH0sXG4gICAge1xuICAgICAgaWQ6ICdlZGl0b3JNb2RlJyxcbiAgICAgIGxhYmVsOiAnRWRpdG9yIG1vZGUnLFxuICAgICAgLy8gQ29udmVydCAnZW1hY3MnIHRvICdub3JtYWwnIGZvciBiYWNrd2FyZCBjb21wYXRpYmlsaXR5XG4gICAgICB2YWx1ZTpcbiAgICAgICAgZ2xvYmFsQ29uZmlnLmVkaXRvck1vZGUgPT09ICdlbWFjcydcbiAgICAgICAgICA/ICdub3JtYWwnXG4gICAgICAgICAgOiBnbG9iYWxDb25maWcuZWRpdG9yTW9kZSB8fCAnbm9ybWFsJyxcbiAgICAgIG9wdGlvbnM6IFsnbm9ybWFsJywgJ3ZpbSddLFxuICAgICAgdHlwZTogJ2VudW0nLFxuICAgICAgb25DaGFuZ2UodmFsdWU6IHN0cmluZykge1xuICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4gKHtcbiAgICAgICAgICAuLi5jdXJyZW50LFxuICAgICAgICAgIGVkaXRvck1vZGU6IHZhbHVlIGFzIEdsb2JhbENvbmZpZ1snZWRpdG9yTW9kZSddLFxuICAgICAgICB9KSlcbiAgICAgICAgc2V0R2xvYmFsQ29uZmlnKHtcbiAgICAgICAgICAuLi5nZXRHbG9iYWxDb25maWcoKSxcbiAgICAgICAgICBlZGl0b3JNb2RlOiB2YWx1ZSBhcyBHbG9iYWxDb25maWdbJ2VkaXRvck1vZGUnXSxcbiAgICAgICAgfSlcblxuICAgICAgICBsb2dFdmVudCgndGVuZ3VfZWRpdG9yX21vZGVfY2hhbmdlZCcsIHtcbiAgICAgICAgICBtb2RlOiB2YWx1ZSBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICAgIHNvdXJjZTpcbiAgICAgICAgICAgICdjb25maWdfcGFuZWwnIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICAgIH0pXG4gICAgICB9LFxuICAgIH0sXG4gICAge1xuICAgICAgaWQ6ICdwclN0YXR1c0Zvb3RlckVuYWJsZWQnLFxuICAgICAgbGFiZWw6ICdTaG93IFBSIHN0YXR1cyBmb290ZXInLFxuICAgICAgdmFsdWU6IGdsb2JhbENvbmZpZy5wclN0YXR1c0Zvb3RlckVuYWJsZWQgPz8gdHJ1ZSxcbiAgICAgIHR5cGU6ICdib29sZWFuJyBhcyBjb25zdCxcbiAgICAgIG9uQ2hhbmdlKGVuYWJsZWQ6IGJvb2xlYW4pIHtcbiAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+IHtcbiAgICAgICAgICBpZiAoY3VycmVudC5wclN0YXR1c0Zvb3RlckVuYWJsZWQgPT09IGVuYWJsZWQpIHJldHVybiBjdXJyZW50XG4gICAgICAgICAgcmV0dXJuIHtcbiAgICAgICAgICAgIC4uLmN1cnJlbnQsXG4gICAgICAgICAgICBwclN0YXR1c0Zvb3RlckVuYWJsZWQ6IGVuYWJsZWQsXG4gICAgICAgICAgfVxuICAgICAgICB9KVxuICAgICAgICBzZXRHbG9iYWxDb25maWcoe1xuICAgICAgICAgIC4uLmdldEdsb2JhbENvbmZpZygpLFxuICAgICAgICAgIHByU3RhdHVzRm9vdGVyRW5hYmxlZDogZW5hYmxlZCxcbiAgICAgICAgfSlcbiAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X3ByX3N0YXR1c19mb290ZXJfc2V0dGluZ19jaGFuZ2VkJywge1xuICAgICAgICAgIGVuYWJsZWQsXG4gICAgICAgIH0pXG4gICAgICB9LFxuICAgIH0sXG4gICAge1xuICAgICAgaWQ6ICdtb2RlbCcsXG4gICAgICBsYWJlbDogJ01vZGVsJyxcbiAgICAgIHZhbHVlOiBtYWluTG9vcE1vZGVsID09PSBudWxsID8gJ0RlZmF1bHQgKHJlY29tbWVuZGVkKScgOiBtYWluTG9vcE1vZGVsLFxuICAgICAgdHlwZTogJ21hbmFnZWRFbnVtJyBhcyBjb25zdCxcbiAgICAgIG9uQ2hhbmdlOiBvbkNoYW5nZU1haW5Nb2RlbENvbmZpZyxcbiAgICB9LFxuICAgIC4uLihpc0Nvbm5lY3RlZFRvSWRlXG4gICAgICA/IFtcbiAgICAgICAgICB7XG4gICAgICAgICAgICBpZDogJ2RpZmZUb29sJyxcbiAgICAgICAgICAgIGxhYmVsOiAnRGlmZiB0b29sJyxcbiAgICAgICAgICAgIHZhbHVlOiBnbG9iYWxDb25maWcuZGlmZlRvb2wgPz8gJ2F1dG8nLFxuICAgICAgICAgICAgb3B0aW9uczogWyd0ZXJtaW5hbCcsICdhdXRvJ10sXG4gICAgICAgICAgICB0eXBlOiAnZW51bScgYXMgY29uc3QsXG4gICAgICAgICAgICBvbkNoYW5nZShkaWZmVG9vbDogc3RyaW5nKSB7XG4gICAgICAgICAgICAgIHNhdmVHbG9iYWxDb25maWcoY3VycmVudCA9PiAoe1xuICAgICAgICAgICAgICAgIC4uLmN1cnJlbnQsXG4gICAgICAgICAgICAgICAgZGlmZlRvb2w6IGRpZmZUb29sIGFzIEdsb2JhbENvbmZpZ1snZGlmZlRvb2wnXSxcbiAgICAgICAgICAgICAgfSkpXG4gICAgICAgICAgICAgIHNldEdsb2JhbENvbmZpZyh7XG4gICAgICAgICAgICAgICAgLi4uZ2V0R2xvYmFsQ29uZmlnKCksXG4gICAgICAgICAgICAgICAgZGlmZlRvb2w6IGRpZmZUb29sIGFzIEdsb2JhbENvbmZpZ1snZGlmZlRvb2wnXSxcbiAgICAgICAgICAgICAgfSlcblxuICAgICAgICAgICAgICBsb2dFdmVudCgndGVuZ3VfZGlmZl90b29sX2NoYW5nZWQnLCB7XG4gICAgICAgICAgICAgICAgdG9vbDogZGlmZlRvb2wgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgICBzb3VyY2U6XG4gICAgICAgICAgICAgICAgICAnY29uZmlnX3BhbmVsJyBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgfSxcbiAgICAgICAgICB9LFxuICAgICAgICBdXG4gICAgICA6IFtdKSxcbiAgICAuLi4oIWlzU3VwcG9ydGVkVGVybWluYWwoKVxuICAgICAgPyBbXG4gICAgICAgICAge1xuICAgICAgICAgICAgaWQ6ICdhdXRvQ29ubmVjdElkZScsXG4gICAgICAgICAgICBsYWJlbDogJ0F1dG8tY29ubmVjdCB0byBJREUgKGV4dGVybmFsIHRlcm1pbmFsKScsXG4gICAgICAgICAgICB2YWx1ZTogZ2xvYmFsQ29uZmlnLmF1dG9Db25uZWN0SWRlID8/IGZhbHNlLFxuICAgICAgICAgICAgdHlwZTogJ2Jvb2xlYW4nIGFzIGNvbnN0LFxuICAgICAgICAgICAgb25DaGFuZ2UoYXV0b0Nvbm5lY3RJZGU6IGJvb2xlYW4pIHtcbiAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+ICh7IC4uLmN1cnJlbnQsIGF1dG9Db25uZWN0SWRlIH0pKVxuICAgICAgICAgICAgICBzZXRHbG9iYWxDb25maWcoeyAuLi5nZXRHbG9iYWxDb25maWcoKSwgYXV0b0Nvbm5lY3RJZGUgfSlcblxuICAgICAgICAgICAgICBsb2dFdmVudCgndGVuZ3VfYXV0b19jb25uZWN0X2lkZV9jaGFuZ2VkJywge1xuICAgICAgICAgICAgICAgIGVuYWJsZWQ6IGF1dG9Db25uZWN0SWRlLFxuICAgICAgICAgICAgICAgIHNvdXJjZTpcbiAgICAgICAgICAgICAgICAgICdjb25maWdfcGFuZWwnIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICB9LFxuICAgICAgICAgIH0sXG4gICAgICAgIF1cbiAgICAgIDogW10pLFxuICAgIHtcbiAgICAgIGlkOiAnY2xhdWRlSW5DaHJvbWVEZWZhdWx0RW5hYmxlZCcsXG4gICAgICBsYWJlbDogJ0NsYXVkZSBpbiBDaHJvbWUgZW5hYmxlZCBieSBkZWZhdWx0JyxcbiAgICAgIHZhbHVlOiBnbG9iYWxDb25maWcuY2xhdWRlSW5DaHJvbWVEZWZhdWx0RW5hYmxlZCA/PyB0cnVlLFxuICAgICAgdHlwZTogJ2Jvb2xlYW4nIGFzIGNvbnN0LFxuICAgICAgb25DaGFuZ2UoZW5hYmxlZDogYm9vbGVhbikge1xuICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4gKHtcbiAgICAgICAgICAuLi5jdXJyZW50LFxuICAgICAgICAgIGNsYXVkZUluQ2hyb21lRGVmYXVsdEVuYWJsZWQ6IGVuYWJsZWQsXG4gICAgICAgIH0pKVxuICAgICAgICBzZXRHbG9iYWxDb25maWcoe1xuICAgICAgICAgIC4uLmdldEdsb2JhbENvbmZpZygpLFxuICAgICAgICAgIGNsYXVkZUluQ2hyb21lRGVmYXVsdEVuYWJsZWQ6IGVuYWJsZWQsXG4gICAgICAgIH0pXG4gICAgICAgIGxvZ0V2ZW50KCd0ZW5ndV9jbGF1ZGVfaW5fY2hyb21lX3NldHRpbmdfY2hhbmdlZCcsIHtcbiAgICAgICAgICBlbmFibGVkLFxuICAgICAgICB9KVxuICAgICAgfSxcbiAgICB9LFxuICAgIC8vIFRlYW1tYXRlIG1vZGUgKG9ubHkgc2hvd24gd2hlbiBhZ2VudCBzd2FybXMgYXJlIGVuYWJsZWQpXG4gICAgLi4uKGlzQWdlbnRTd2FybXNFbmFibGVkKClcbiAgICAgID8gKCgpID0+IHtcbiAgICAgICAgICBjb25zdCBjbGlPdmVycmlkZSA9IGdldENsaVRlYW1tYXRlTW9kZU92ZXJyaWRlKClcbiAgICAgICAgICBjb25zdCBsYWJlbCA9IGNsaU92ZXJyaWRlXG4gICAgICAgICAgICA/IGBUZWFtbWF0ZSBtb2RlIFtvdmVycmlkZGVuOiAke2NsaU92ZXJyaWRlfV1gXG4gICAgICAgICAgICA6ICdUZWFtbWF0ZSBtb2RlJ1xuICAgICAgICAgIHJldHVybiBbXG4gICAgICAgICAgICB7XG4gICAgICAgICAgICAgIGlkOiAndGVhbW1hdGVNb2RlJyxcbiAgICAgICAgICAgICAgbGFiZWwsXG4gICAgICAgICAgICAgIHZhbHVlOiBnbG9iYWxDb25maWcudGVhbW1hdGVNb2RlID8/ICdhdXRvJyxcbiAgICAgICAgICAgICAgb3B0aW9uczogWydhdXRvJywgJ3RtdXgnLCAnaW4tcHJvY2VzcyddLFxuICAgICAgICAgICAgICB0eXBlOiAnZW51bScgYXMgY29uc3QsXG4gICAgICAgICAgICAgIG9uQ2hhbmdlKG1vZGU6IHN0cmluZykge1xuICAgICAgICAgICAgICAgIGlmIChcbiAgICAgICAgICAgICAgICAgIG1vZGUgIT09ICdhdXRvJyAmJlxuICAgICAgICAgICAgICAgICAgbW9kZSAhPT0gJ3RtdXgnICYmXG4gICAgICAgICAgICAgICAgICBtb2RlICE9PSAnaW4tcHJvY2VzcydcbiAgICAgICAgICAgICAgICApIHtcbiAgICAgICAgICAgICAgICAgIHJldHVyblxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICAvLyBDbGVhciBDTEkgb3ZlcnJpZGUgYW5kIHNldCBuZXcgbW9kZSAocGFzcyBtb2RlIHRvIGF2b2lkIHJhY2UgY29uZGl0aW9uKVxuICAgICAgICAgICAgICAgIGNsZWFyQ2xpVGVhbW1hdGVNb2RlT3ZlcnJpZGUobW9kZSlcbiAgICAgICAgICAgICAgICBzYXZlR2xvYmFsQ29uZmlnKGN1cnJlbnQgPT4gKHtcbiAgICAgICAgICAgICAgICAgIC4uLmN1cnJlbnQsXG4gICAgICAgICAgICAgICAgICB0ZWFtbWF0ZU1vZGU6IG1vZGUsXG4gICAgICAgICAgICAgICAgfSkpXG4gICAgICAgICAgICAgICAgc2V0R2xvYmFsQ29uZmlnKHtcbiAgICAgICAgICAgICAgICAgIC4uLmdldEdsb2JhbENvbmZpZygpLFxuICAgICAgICAgICAgICAgICAgdGVhbW1hdGVNb2RlOiBtb2RlLFxuICAgICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X3RlYW1tYXRlX21vZGVfY2hhbmdlZCcsIHtcbiAgICAgICAgICAgICAgICAgIG1vZGU6IG1vZGUgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgICB9LFxuICAgICAgICAgICAgfSxcbiAgICAgICAgICAgIHtcbiAgICAgICAgICAgICAgaWQ6ICd0ZWFtbWF0ZURlZmF1bHRNb2RlbCcsXG4gICAgICAgICAgICAgIGxhYmVsOiAnRGVmYXVsdCB0ZWFtbWF0ZSBtb2RlbCcsXG4gICAgICAgICAgICAgIHZhbHVlOiB0ZWFtbWF0ZU1vZGVsRGlzcGxheVN0cmluZyhcbiAgICAgICAgICAgICAgICBnbG9iYWxDb25maWcudGVhbW1hdGVEZWZhdWx0TW9kZWwsXG4gICAgICAgICAgICAgICksXG4gICAgICAgICAgICAgIHR5cGU6ICdtYW5hZ2VkRW51bScgYXMgY29uc3QsXG4gICAgICAgICAgICAgIG9uQ2hhbmdlKCkge30sXG4gICAgICAgICAgICB9LFxuICAgICAgICAgIF1cbiAgICAgICAgfSkoKVxuICAgICAgOiBbXSksXG4gICAgLy8gUmVtb3RlIGF0IHN0YXJ0dXAgdG9nZ2xlIOKAlCBnYXRlZCBvbiBidWlsZCBmbGFnICsgR3Jvd3RoQm9vayArIHBvbGljeVxuICAgIC4uLihmZWF0dXJlKCdCUklER0VfTU9ERScpICYmIGlzQnJpZGdlRW5hYmxlZCgpXG4gICAgICA/IFtcbiAgICAgICAgICB7XG4gICAgICAgICAgICBpZDogJ3JlbW90ZUNvbnRyb2xBdFN0YXJ0dXAnLFxuICAgICAgICAgICAgbGFiZWw6ICdFbmFibGUgUmVtb3RlIENvbnRyb2wgZm9yIGFsbCBzZXNzaW9ucycsXG4gICAgICAgICAgICB2YWx1ZTpcbiAgICAgICAgICAgICAgZ2xvYmFsQ29uZmlnLnJlbW90ZUNvbnRyb2xBdFN0YXJ0dXAgPT09IHVuZGVmaW5lZFxuICAgICAgICAgICAgICAgID8gJ2RlZmF1bHQnXG4gICAgICAgICAgICAgICAgOiBTdHJpbmcoZ2xvYmFsQ29uZmlnLnJlbW90ZUNvbnRyb2xBdFN0YXJ0dXApLFxuICAgICAgICAgICAgb3B0aW9uczogWyd0cnVlJywgJ2ZhbHNlJywgJ2RlZmF1bHQnXSxcbiAgICAgICAgICAgIHR5cGU6ICdlbnVtJyBhcyBjb25zdCxcbiAgICAgICAgICAgIG9uQ2hhbmdlKHNlbGVjdGVkOiBzdHJpbmcpIHtcbiAgICAgICAgICAgICAgaWYgKHNlbGVjdGVkID09PSAnZGVmYXVsdCcpIHtcbiAgICAgICAgICAgICAgICAvLyBVbnNldCB0aGUgY29uZmlnIGtleSBzbyBpdCBmYWxscyBiYWNrIHRvIHRoZSBwbGF0Zm9ybSBkZWZhdWx0XG4gICAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+IHtcbiAgICAgICAgICAgICAgICAgIGlmIChjdXJyZW50LnJlbW90ZUNvbnRyb2xBdFN0YXJ0dXAgPT09IHVuZGVmaW5lZClcbiAgICAgICAgICAgICAgICAgICAgcmV0dXJuIGN1cnJlbnRcbiAgICAgICAgICAgICAgICAgIGNvbnN0IG5leHQgPSB7IC4uLmN1cnJlbnQgfVxuICAgICAgICAgICAgICAgICAgZGVsZXRlIG5leHQucmVtb3RlQ29udHJvbEF0U3RhcnR1cFxuICAgICAgICAgICAgICAgICAgcmV0dXJuIG5leHRcbiAgICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgICAgIHNldEdsb2JhbENvbmZpZyh7XG4gICAgICAgICAgICAgICAgICAuLi5nZXRHbG9iYWxDb25maWcoKSxcbiAgICAgICAgICAgICAgICAgIHJlbW90ZUNvbnRyb2xBdFN0YXJ0dXA6IHVuZGVmaW5lZCxcbiAgICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgICAgIGNvbnN0IGVuYWJsZWQgPSBzZWxlY3RlZCA9PT0gJ3RydWUnXG4gICAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+IHtcbiAgICAgICAgICAgICAgICAgIGlmIChjdXJyZW50LnJlbW90ZUNvbnRyb2xBdFN0YXJ0dXAgPT09IGVuYWJsZWQpIHJldHVybiBjdXJyZW50XG4gICAgICAgICAgICAgICAgICByZXR1cm4geyAuLi5jdXJyZW50LCByZW1vdGVDb250cm9sQXRTdGFydHVwOiBlbmFibGVkIH1cbiAgICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgICAgIHNldEdsb2JhbENvbmZpZyh7XG4gICAgICAgICAgICAgICAgICAuLi5nZXRHbG9iYWxDb25maWcoKSxcbiAgICAgICAgICAgICAgICAgIHJlbW90ZUNvbnRyb2xBdFN0YXJ0dXA6IGVuYWJsZWQsXG4gICAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAvLyBTeW5jIHRvIEFwcFN0YXRlIHNvIHVzZVJlcGxCcmlkZ2UgcmVhY3RzIGltbWVkaWF0ZWx5XG4gICAgICAgICAgICAgIGNvbnN0IHJlc29sdmVkID0gZ2V0UmVtb3RlQ29udHJvbEF0U3RhcnR1cCgpXG4gICAgICAgICAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4ge1xuICAgICAgICAgICAgICAgIGlmIChcbiAgICAgICAgICAgICAgICAgIHByZXYucmVwbEJyaWRnZUVuYWJsZWQgPT09IHJlc29sdmVkICYmXG4gICAgICAgICAgICAgICAgICAhcHJldi5yZXBsQnJpZGdlT3V0Ym91bmRPbmx5XG4gICAgICAgICAgICAgICAgKVxuICAgICAgICAgICAgICAgICAgcmV0dXJuIHByZXZcbiAgICAgICAgICAgICAgICByZXR1cm4ge1xuICAgICAgICAgICAgICAgICAgLi4ucHJldixcbiAgICAgICAgICAgICAgICAgIHJlcGxCcmlkZ2VFbmFibGVkOiByZXNvbHZlZCxcbiAgICAgICAgICAgICAgICAgIHJlcGxCcmlkZ2VPdXRib3VuZE9ubHk6IGZhbHNlLFxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgXVxuICAgICAgOiBbXSksXG4gICAgLi4uKHNob3VsZFNob3dFeHRlcm5hbEluY2x1ZGVzVG9nZ2xlXG4gICAgICA/IFtcbiAgICAgICAgICB7XG4gICAgICAgICAgICBpZDogJ3Nob3dFeHRlcm5hbEluY2x1ZGVzRGlhbG9nJyxcbiAgICAgICAgICAgIGxhYmVsOiAnRXh0ZXJuYWwgQ0xBVURFLm1kIGluY2x1ZGVzJyxcbiAgICAgICAgICAgIHZhbHVlOiAoKCkgPT4ge1xuICAgICAgICAgICAgICBjb25zdCBwcm9qZWN0Q29uZmlnID0gZ2V0Q3VycmVudFByb2plY3RDb25maWcoKVxuICAgICAgICAgICAgICBpZiAocHJvamVjdENvbmZpZy5oYXNDbGF1ZGVNZEV4dGVybmFsSW5jbHVkZXNBcHByb3ZlZCkge1xuICAgICAgICAgICAgICAgIHJldHVybiAndHJ1ZSdcbiAgICAgICAgICAgICAgfSBlbHNlIHtcbiAgICAgICAgICAgICAgICByZXR1cm4gJ2ZhbHNlJ1xuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICB9KSgpLFxuICAgICAgICAgICAgdHlwZTogJ21hbmFnZWRFbnVtJyBhcyBjb25zdCxcbiAgICAgICAgICAgIG9uQ2hhbmdlKCkge1xuICAgICAgICAgICAgICAvLyBXaWxsIGJlIGhhbmRsZWQgYnkgdG9nZ2xlU2V0dGluZyBmdW5jdGlvblxuICAgICAgICAgICAgfSxcbiAgICAgICAgICB9LFxuICAgICAgICBdXG4gICAgICA6IFtdKSxcbiAgICAuLi4ocHJvY2Vzcy5lbnYuQU5USFJPUElDX0FQSV9LRVkgJiYgIWlzUnVubmluZ09uSG9tZXNwYWNlKClcbiAgICAgID8gW1xuICAgICAgICAgIHtcbiAgICAgICAgICAgIGlkOiAnYXBpS2V5JyxcbiAgICAgICAgICAgIGxhYmVsOiAoXG4gICAgICAgICAgICAgIDxUZXh0PlxuICAgICAgICAgICAgICAgIFVzZSBjdXN0b20gQVBJIGtleTp7JyAnfVxuICAgICAgICAgICAgICAgIDxUZXh0IGJvbGQ+XG4gICAgICAgICAgICAgICAgICB7bm9ybWFsaXplQXBpS2V5Rm9yQ29uZmlnKHByb2Nlc3MuZW52LkFOVEhST1BJQ19BUElfS0VZKX1cbiAgICAgICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICAgICksXG4gICAgICAgICAgICBzZWFyY2hUZXh0OiAnVXNlIGN1c3RvbSBBUEkga2V5JyxcbiAgICAgICAgICAgIHZhbHVlOiBCb29sZWFuKFxuICAgICAgICAgICAgICBwcm9jZXNzLmVudi5BTlRIUk9QSUNfQVBJX0tFWSAmJlxuICAgICAgICAgICAgICAgIGdsb2JhbENvbmZpZy5jdXN0b21BcGlLZXlSZXNwb25zZXM/LmFwcHJvdmVkPy5pbmNsdWRlcyhcbiAgICAgICAgICAgICAgICAgIG5vcm1hbGl6ZUFwaUtleUZvckNvbmZpZyhwcm9jZXNzLmVudi5BTlRIUk9QSUNfQVBJX0tFWSksXG4gICAgICAgICAgICAgICAgKSxcbiAgICAgICAgICAgICksXG4gICAgICAgICAgICB0eXBlOiAnYm9vbGVhbicgYXMgY29uc3QsXG4gICAgICAgICAgICBvbkNoYW5nZSh1c2VDdXN0b21LZXk6IGJvb2xlYW4pIHtcbiAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+IHtcbiAgICAgICAgICAgICAgICBjb25zdCB1cGRhdGVkID0geyAuLi5jdXJyZW50IH1cbiAgICAgICAgICAgICAgICBpZiAoIXVwZGF0ZWQuY3VzdG9tQXBpS2V5UmVzcG9uc2VzKSB7XG4gICAgICAgICAgICAgICAgICB1cGRhdGVkLmN1c3RvbUFwaUtleVJlc3BvbnNlcyA9IHtcbiAgICAgICAgICAgICAgICAgICAgYXBwcm92ZWQ6IFtdLFxuICAgICAgICAgICAgICAgICAgICByZWplY3RlZDogW10sXG4gICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIGlmICghdXBkYXRlZC5jdXN0b21BcGlLZXlSZXNwb25zZXMuYXBwcm92ZWQpIHtcbiAgICAgICAgICAgICAgICAgIHVwZGF0ZWQuY3VzdG9tQXBpS2V5UmVzcG9uc2VzID0ge1xuICAgICAgICAgICAgICAgICAgICAuLi51cGRhdGVkLmN1c3RvbUFwaUtleVJlc3BvbnNlcyxcbiAgICAgICAgICAgICAgICAgICAgYXBwcm92ZWQ6IFtdLFxuICAgICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBpZiAoIXVwZGF0ZWQuY3VzdG9tQXBpS2V5UmVzcG9uc2VzLnJlamVjdGVkKSB7XG4gICAgICAgICAgICAgICAgICB1cGRhdGVkLmN1c3RvbUFwaUtleVJlc3BvbnNlcyA9IHtcbiAgICAgICAgICAgICAgICAgICAgLi4udXBkYXRlZC5jdXN0b21BcGlLZXlSZXNwb25zZXMsXG4gICAgICAgICAgICAgICAgICAgIHJlamVjdGVkOiBbXSxcbiAgICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgaWYgKHByb2Nlc3MuZW52LkFOVEhST1BJQ19BUElfS0VZKSB7XG4gICAgICAgICAgICAgICAgICBjb25zdCB0cnVuY2F0ZWRLZXkgPSBub3JtYWxpemVBcGlLZXlGb3JDb25maWcoXG4gICAgICAgICAgICAgICAgICAgIHByb2Nlc3MuZW52LkFOVEhST1BJQ19BUElfS0VZLFxuICAgICAgICAgICAgICAgICAgKVxuICAgICAgICAgICAgICAgICAgaWYgKHVzZUN1c3RvbUtleSkge1xuICAgICAgICAgICAgICAgICAgICB1cGRhdGVkLmN1c3RvbUFwaUtleVJlc3BvbnNlcyA9IHtcbiAgICAgICAgICAgICAgICAgICAgICAuLi51cGRhdGVkLmN1c3RvbUFwaUtleVJlc3BvbnNlcyxcbiAgICAgICAgICAgICAgICAgICAgICBhcHByb3ZlZDogW1xuICAgICAgICAgICAgICAgICAgICAgICAgLi4uKFxuICAgICAgICAgICAgICAgICAgICAgICAgICB1cGRhdGVkLmN1c3RvbUFwaUtleVJlc3BvbnNlcy5hcHByb3ZlZCA/PyBbXVxuICAgICAgICAgICAgICAgICAgICAgICAgKS5maWx0ZXIoayA9PiBrICE9PSB0cnVuY2F0ZWRLZXkpLFxuICAgICAgICAgICAgICAgICAgICAgICAgdHJ1bmNhdGVkS2V5LFxuICAgICAgICAgICAgICAgICAgICAgIF0sXG4gICAgICAgICAgICAgICAgICAgICAgcmVqZWN0ZWQ6IChcbiAgICAgICAgICAgICAgICAgICAgICAgIHVwZGF0ZWQuY3VzdG9tQXBpS2V5UmVzcG9uc2VzLnJlamVjdGVkID8/IFtdXG4gICAgICAgICAgICAgICAgICAgICAgKS5maWx0ZXIoayA9PiBrICE9PSB0cnVuY2F0ZWRLZXkpLFxuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICB9IGVsc2Uge1xuICAgICAgICAgICAgICAgICAgICB1cGRhdGVkLmN1c3RvbUFwaUtleVJlc3BvbnNlcyA9IHtcbiAgICAgICAgICAgICAgICAgICAgICAuLi51cGRhdGVkLmN1c3RvbUFwaUtleVJlc3BvbnNlcyxcbiAgICAgICAgICAgICAgICAgICAgICBhcHByb3ZlZDogKFxuICAgICAgICAgICAgICAgICAgICAgICAgdXBkYXRlZC5jdXN0b21BcGlLZXlSZXNwb25zZXMuYXBwcm92ZWQgPz8gW11cbiAgICAgICAgICAgICAgICAgICAgICApLmZpbHRlcihrID0+IGsgIT09IHRydW5jYXRlZEtleSksXG4gICAgICAgICAgICAgICAgICAgICAgcmVqZWN0ZWQ6IFtcbiAgICAgICAgICAgICAgICAgICAgICAgIC4uLihcbiAgICAgICAgICAgICAgICAgICAgICAgICAgdXBkYXRlZC5jdXN0b21BcGlLZXlSZXNwb25zZXMucmVqZWN0ZWQgPz8gW11cbiAgICAgICAgICAgICAgICAgICAgICAgICkuZmlsdGVyKGsgPT4gayAhPT0gdHJ1bmNhdGVkS2V5KSxcbiAgICAgICAgICAgICAgICAgICAgICAgIHRydW5jYXRlZEtleSxcbiAgICAgICAgICAgICAgICAgICAgICBdLFxuICAgICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgICAgfVxuICAgICAgICAgICAgICAgIHJldHVybiB1cGRhdGVkXG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgIHNldEdsb2JhbENvbmZpZyhnZXRHbG9iYWxDb25maWcoKSlcbiAgICAgICAgICAgIH0sXG4gICAgICAgICAgfSxcbiAgICAgICAgXVxuICAgICAgOiBbXSksXG4gIF1cblxuICAvLyBGaWx0ZXIgc2V0dGluZ3MgYmFzZWQgb24gc2VhcmNoIHF1ZXJ5XG4gIGNvbnN0IGZpbHRlcmVkU2V0dGluZ3NJdGVtcyA9IFJlYWN0LnVzZU1lbW8oKCkgPT4ge1xuICAgIGlmICghc2VhcmNoUXVlcnkpIHJldHVybiBzZXR0aW5nc0l0ZW1zXG4gICAgY29uc3QgbG93ZXJRdWVyeSA9IHNlYXJjaFF1ZXJ5LnRvTG93ZXJDYXNlKClcbiAgICByZXR1cm4gc2V0dGluZ3NJdGVtcy5maWx0ZXIoc2V0dGluZyA9PiB7XG4gICAgICBpZiAoc2V0dGluZy5pZC50b0xvd2VyQ2FzZSgpLmluY2x1ZGVzKGxvd2VyUXVlcnkpKSByZXR1cm4gdHJ1ZVxuICAgICAgY29uc3Qgc2VhcmNoYWJsZVRleHQgPVxuICAgICAgICAnc2VhcmNoVGV4dCcgaW4gc2V0dGluZyA/IHNldHRpbmcuc2VhcmNoVGV4dCA6IHNldHRpbmcubGFiZWxcbiAgICAgIHJldHVybiBzZWFyY2hhYmxlVGV4dC50b0xvd2VyQ2FzZSgpLmluY2x1ZGVzKGxvd2VyUXVlcnkpXG4gICAgfSlcbiAgfSwgW3NldHRpbmdzSXRlbXMsIHNlYXJjaFF1ZXJ5XSlcblxuICAvLyBBZGp1c3Qgc2VsZWN0ZWQgaW5kZXggd2hlbiBmaWx0ZXJlZCBsaXN0IHNocmlua3MsIGFuZCBrZWVwIHRoZSBzZWxlY3RlZFxuICAvLyBpdGVtIHZpc2libGUgd2hlbiBtYXhWaXNpYmxlIGNoYW5nZXMgKGUuZy4sIHRlcm1pbmFsIHJlc2l6ZSkuXG4gIFJlYWN0LnVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKHNlbGVjdGVkSW5kZXggPj0gZmlsdGVyZWRTZXR0aW5nc0l0ZW1zLmxlbmd0aCkge1xuICAgICAgY29uc3QgbmV3SW5kZXggPSBNYXRoLm1heCgwLCBmaWx0ZXJlZFNldHRpbmdzSXRlbXMubGVuZ3RoIC0gMSlcbiAgICAgIHNldFNlbGVjdGVkSW5kZXgobmV3SW5kZXgpXG4gICAgICBzZXRTY3JvbGxPZmZzZXQoTWF0aC5tYXgoMCwgbmV3SW5kZXggLSBtYXhWaXNpYmxlICsgMSkpXG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgc2V0U2Nyb2xsT2Zmc2V0KHByZXYgPT4ge1xuICAgICAgaWYgKHNlbGVjdGVkSW5kZXggPCBwcmV2KSByZXR1cm4gc2VsZWN0ZWRJbmRleFxuICAgICAgaWYgKHNlbGVjdGVkSW5kZXggPj0gcHJldiArIG1heFZpc2libGUpXG4gICAgICAgIHJldHVybiBzZWxlY3RlZEluZGV4IC0gbWF4VmlzaWJsZSArIDFcbiAgICAgIHJldHVybiBwcmV2XG4gICAgfSlcbiAgfSwgW2ZpbHRlcmVkU2V0dGluZ3NJdGVtcy5sZW5ndGgsIHNlbGVjdGVkSW5kZXgsIG1heFZpc2libGVdKVxuXG4gIC8vIEtlZXAgdGhlIHNlbGVjdGVkIGl0ZW0gdmlzaWJsZSB3aXRoaW4gdGhlIHNjcm9sbCB3aW5kb3cuXG4gIC8vIENhbGxlZCBzeW5jaHJvbm91c2x5IGZyb20gbmF2aWdhdGlvbiBoYW5kbGVycyB0byBhdm9pZCBhIHJlbmRlciBmcmFtZVxuICAvLyB3aGVyZSB0aGUgc2VsZWN0ZWQgaXRlbSBmYWxscyBvdXRzaWRlIHRoZSB2aXNpYmxlIHdpbmRvdy5cbiAgY29uc3QgYWRqdXN0U2Nyb2xsT2Zmc2V0ID0gdXNlQ2FsbGJhY2soXG4gICAgKG5ld0luZGV4OiBudW1iZXIpID0+IHtcbiAgICAgIHNldFNjcm9sbE9mZnNldChwcmV2ID0+IHtcbiAgICAgICAgaWYgKG5ld0luZGV4IDwgcHJldikgcmV0dXJuIG5ld0luZGV4XG4gICAgICAgIGlmIChuZXdJbmRleCA+PSBwcmV2ICsgbWF4VmlzaWJsZSkgcmV0dXJuIG5ld0luZGV4IC0gbWF4VmlzaWJsZSArIDFcbiAgICAgICAgcmV0dXJuIHByZXZcbiAgICAgIH0pXG4gICAgfSxcbiAgICBbbWF4VmlzaWJsZV0sXG4gIClcblxuICAvLyBFbnRlcjoga2VlcCBhbGwgY2hhbmdlcyAoYWxyZWFkeSBwZXJzaXN0ZWQgYnkgb25DaGFuZ2UgaGFuZGxlcnMpLCBjbG9zZVxuICAvLyB3aXRoIGEgc3VtbWFyeSBvZiB3aGF0IGNoYW5nZWQuXG4gIGNvbnN0IGhhbmRsZVNhdmVBbmRDbG9zZSA9IHVzZUNhbGxiYWNrKCgpID0+IHtcbiAgICAvLyBTdWJtZW51IGhhbmRsaW5nOiBlYWNoIHN1Ym1lbnUgaGFzIGl0cyBvd24gRW50ZXIvRXNjIOKAlCBkb24ndCBjbG9zZVxuICAgIC8vIHRoZSB3aG9sZSBwYW5lbCB3aGlsZSBvbmUgaXMgb3Blbi5cbiAgICBpZiAoc2hvd1N1Ym1lbnUgIT09IG51bGwpIHtcbiAgICAgIHJldHVyblxuICAgIH1cbiAgICAvLyBMb2cgYW55IGNoYW5nZXMgdGhhdCB3ZXJlIG1hZGVcbiAgICAvLyBUT0RPOiBNYWtlIHRoZXNlIHByb3BlciBtZXNzYWdlc1xuICAgIGNvbnN0IGZvcm1hdHRlZENoYW5nZXM6IHN0cmluZ1tdID0gT2JqZWN0LmVudHJpZXMoY2hhbmdlcykubWFwKFxuICAgICAgKFtrZXksIHZhbHVlXSkgPT4ge1xuICAgICAgICBsb2dFdmVudCgndGVuZ3VfY29uZmlnX2NoYW5nZWQnLCB7XG4gICAgICAgICAga2V5OiBrZXkgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICB2YWx1ZTpcbiAgICAgICAgICAgIHZhbHVlIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICAgIH0pXG4gICAgICAgIHJldHVybiBgU2V0ICR7a2V5fSB0byAke2NoYWxrLmJvbGQodmFsdWUpfWBcbiAgICAgIH0sXG4gICAgKVxuICAgIC8vIENoZWNrIGZvciBBUEkga2V5IGNoYW5nZXNcbiAgICAvLyBPbiBob21lc3BhY2UsIEFOVEhST1BJQ19BUElfS0VZIGlzIHByZXNlcnZlZCBpbiBwcm9jZXNzLmVudiBmb3IgY2hpbGRcbiAgICAvLyBwcm9jZXNzZXMgYnV0IGlnbm9yZWQgYnkgQ2xhdWRlIENvZGUgaXRzZWxmIChzZWUgYXV0aC50cykuXG4gICAgY29uc3QgZWZmZWN0aXZlQXBpS2V5ID0gaXNSdW5uaW5nT25Ib21lc3BhY2UoKVxuICAgICAgPyB1bmRlZmluZWRcbiAgICAgIDogcHJvY2Vzcy5lbnYuQU5USFJPUElDX0FQSV9LRVlcbiAgICBjb25zdCBpbml0aWFsVXNpbmdDdXN0b21LZXkgPSBCb29sZWFuKFxuICAgICAgZWZmZWN0aXZlQXBpS2V5ICYmXG4gICAgICAgIGluaXRpYWxDb25maWcuY3VycmVudC5jdXN0b21BcGlLZXlSZXNwb25zZXM/LmFwcHJvdmVkPy5pbmNsdWRlcyhcbiAgICAgICAgICBub3JtYWxpemVBcGlLZXlGb3JDb25maWcoZWZmZWN0aXZlQXBpS2V5KSxcbiAgICAgICAgKSxcbiAgICApXG4gICAgY29uc3QgY3VycmVudFVzaW5nQ3VzdG9tS2V5ID0gQm9vbGVhbihcbiAgICAgIGVmZmVjdGl2ZUFwaUtleSAmJlxuICAgICAgICBnbG9iYWxDb25maWcuY3VzdG9tQXBpS2V5UmVzcG9uc2VzPy5hcHByb3ZlZD8uaW5jbHVkZXMoXG4gICAgICAgICAgbm9ybWFsaXplQXBpS2V5Rm9yQ29uZmlnKGVmZmVjdGl2ZUFwaUtleSksXG4gICAgICAgICksXG4gICAgKVxuICAgIGlmIChpbml0aWFsVXNpbmdDdXN0b21LZXkgIT09IGN1cnJlbnRVc2luZ0N1c3RvbUtleSkge1xuICAgICAgZm9ybWF0dGVkQ2hhbmdlcy5wdXNoKFxuICAgICAgICBgJHtjdXJyZW50VXNpbmdDdXN0b21LZXkgPyAnRW5hYmxlZCcgOiAnRGlzYWJsZWQnfSBjdXN0b20gQVBJIGtleWAsXG4gICAgICApXG4gICAgICBsb2dFdmVudCgndGVuZ3VfY29uZmlnX2NoYW5nZWQnLCB7XG4gICAgICAgIGtleTogJ2Vudi5BTlRIUk9QSUNfQVBJX0tFWScgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgdmFsdWU6XG4gICAgICAgICAgY3VycmVudFVzaW5nQ3VzdG9tS2V5IGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICB9KVxuICAgIH1cbiAgICBpZiAoZ2xvYmFsQ29uZmlnLnRoZW1lICE9PSBpbml0aWFsQ29uZmlnLmN1cnJlbnQudGhlbWUpIHtcbiAgICAgIGZvcm1hdHRlZENoYW5nZXMucHVzaChgU2V0IHRoZW1lIHRvICR7Y2hhbGsuYm9sZChnbG9iYWxDb25maWcudGhlbWUpfWApXG4gICAgfVxuICAgIGlmIChcbiAgICAgIGdsb2JhbENvbmZpZy5wcmVmZXJyZWROb3RpZkNoYW5uZWwgIT09XG4gICAgICBpbml0aWFsQ29uZmlnLmN1cnJlbnQucHJlZmVycmVkTm90aWZDaGFubmVsXG4gICAgKSB7XG4gICAgICBmb3JtYXR0ZWRDaGFuZ2VzLnB1c2goXG4gICAgICAgIGBTZXQgbm90aWZpY2F0aW9ucyB0byAke2NoYWxrLmJvbGQoZ2xvYmFsQ29uZmlnLnByZWZlcnJlZE5vdGlmQ2hhbm5lbCl9YCxcbiAgICAgIClcbiAgICB9XG4gICAgaWYgKGN1cnJlbnRPdXRwdXRTdHlsZSAhPT0gaW5pdGlhbE91dHB1dFN0eWxlLmN1cnJlbnQpIHtcbiAgICAgIGZvcm1hdHRlZENoYW5nZXMucHVzaChcbiAgICAgICAgYFNldCBvdXRwdXQgc3R5bGUgdG8gJHtjaGFsay5ib2xkKGN1cnJlbnRPdXRwdXRTdHlsZSl9YCxcbiAgICAgIClcbiAgICB9XG4gICAgaWYgKGN1cnJlbnRMYW5ndWFnZSAhPT0gaW5pdGlhbExhbmd1YWdlLmN1cnJlbnQpIHtcbiAgICAgIGZvcm1hdHRlZENoYW5nZXMucHVzaChcbiAgICAgICAgYFNldCByZXNwb25zZSBsYW5ndWFnZSB0byAke2NoYWxrLmJvbGQoY3VycmVudExhbmd1YWdlID8/ICdEZWZhdWx0IChFbmdsaXNoKScpfWAsXG4gICAgICApXG4gICAgfVxuICAgIGlmIChnbG9iYWxDb25maWcuZWRpdG9yTW9kZSAhPT0gaW5pdGlhbENvbmZpZy5jdXJyZW50LmVkaXRvck1vZGUpIHtcbiAgICAgIGZvcm1hdHRlZENoYW5nZXMucHVzaChcbiAgICAgICAgYFNldCBlZGl0b3IgbW9kZSB0byAke2NoYWxrLmJvbGQoZ2xvYmFsQ29uZmlnLmVkaXRvck1vZGUgfHwgJ2VtYWNzJyl9YCxcbiAgICAgIClcbiAgICB9XG4gICAgaWYgKGdsb2JhbENvbmZpZy5kaWZmVG9vbCAhPT0gaW5pdGlhbENvbmZpZy5jdXJyZW50LmRpZmZUb29sKSB7XG4gICAgICBmb3JtYXR0ZWRDaGFuZ2VzLnB1c2goXG4gICAgICAgIGBTZXQgZGlmZiB0b29sIHRvICR7Y2hhbGsuYm9sZChnbG9iYWxDb25maWcuZGlmZlRvb2wpfWAsXG4gICAgICApXG4gICAgfVxuICAgIGlmIChnbG9iYWxDb25maWcuYXV0b0Nvbm5lY3RJZGUgIT09IGluaXRpYWxDb25maWcuY3VycmVudC5hdXRvQ29ubmVjdElkZSkge1xuICAgICAgZm9ybWF0dGVkQ2hhbmdlcy5wdXNoKFxuICAgICAgICBgJHtnbG9iYWxDb25maWcuYXV0b0Nvbm5lY3RJZGUgPyAnRW5hYmxlZCcgOiAnRGlzYWJsZWQnfSBhdXRvLWNvbm5lY3QgdG8gSURFYCxcbiAgICAgIClcbiAgICB9XG4gICAgaWYgKFxuICAgICAgZ2xvYmFsQ29uZmlnLmF1dG9Db21wYWN0RW5hYmxlZCAhPT1cbiAgICAgIGluaXRpYWxDb25maWcuY3VycmVudC5hdXRvQ29tcGFjdEVuYWJsZWRcbiAgICApIHtcbiAgICAgIGZvcm1hdHRlZENoYW5nZXMucHVzaChcbiAgICAgICAgYCR7Z2xvYmFsQ29uZmlnLmF1dG9Db21wYWN0RW5hYmxlZCA/ICdFbmFibGVkJyA6ICdEaXNhYmxlZCd9IGF1dG8tY29tcGFjdGAsXG4gICAgICApXG4gICAgfVxuICAgIGlmIChcbiAgICAgIGdsb2JhbENvbmZpZy5yZXNwZWN0R2l0aWdub3JlICE9PSBpbml0aWFsQ29uZmlnLmN1cnJlbnQucmVzcGVjdEdpdGlnbm9yZVxuICAgICkge1xuICAgICAgZm9ybWF0dGVkQ2hhbmdlcy5wdXNoKFxuICAgICAgICBgJHtnbG9iYWxDb25maWcucmVzcGVjdEdpdGlnbm9yZSA/ICdFbmFibGVkJyA6ICdEaXNhYmxlZCd9IHJlc3BlY3QgLmdpdGlnbm9yZSBpbiBmaWxlIHBpY2tlcmAsXG4gICAgICApXG4gICAgfVxuICAgIGlmIChcbiAgICAgIGdsb2JhbENvbmZpZy5jb3B5RnVsbFJlc3BvbnNlICE9PSBpbml0aWFsQ29uZmlnLmN1cnJlbnQuY29weUZ1bGxSZXNwb25zZVxuICAgICkge1xuICAgICAgZm9ybWF0dGVkQ2hhbmdlcy5wdXNoKFxuICAgICAgICBgJHtnbG9iYWxDb25maWcuY29weUZ1bGxSZXNwb25zZSA/ICdFbmFibGVkJyA6ICdEaXNhYmxlZCd9IGFsd2F5cyBjb3B5IGZ1bGwgcmVzcG9uc2VgLFxuICAgICAgKVxuICAgIH1cbiAgICBpZiAoZ2xvYmFsQ29uZmlnLmNvcHlPblNlbGVjdCAhPT0gaW5pdGlhbENvbmZpZy5jdXJyZW50LmNvcHlPblNlbGVjdCkge1xuICAgICAgZm9ybWF0dGVkQ2hhbmdlcy5wdXNoKFxuICAgICAgICBgJHtnbG9iYWxDb25maWcuY29weU9uU2VsZWN0ID8gJ0VuYWJsZWQnIDogJ0Rpc2FibGVkJ30gY29weSBvbiBzZWxlY3RgLFxuICAgICAgKVxuICAgIH1cbiAgICBpZiAoXG4gICAgICBnbG9iYWxDb25maWcudGVybWluYWxQcm9ncmVzc0JhckVuYWJsZWQgIT09XG4gICAgICBpbml0aWFsQ29uZmlnLmN1cnJlbnQudGVybWluYWxQcm9ncmVzc0JhckVuYWJsZWRcbiAgICApIHtcbiAgICAgIGZvcm1hdHRlZENoYW5nZXMucHVzaChcbiAgICAgICAgYCR7Z2xvYmFsQ29uZmlnLnRlcm1pbmFsUHJvZ3Jlc3NCYXJFbmFibGVkID8gJ0VuYWJsZWQnIDogJ0Rpc2FibGVkJ30gdGVybWluYWwgcHJvZ3Jlc3MgYmFyYCxcbiAgICAgIClcbiAgICB9XG4gICAgaWYgKFxuICAgICAgZ2xvYmFsQ29uZmlnLnNob3dTdGF0dXNJblRlcm1pbmFsVGFiICE9PVxuICAgICAgaW5pdGlhbENvbmZpZy5jdXJyZW50LnNob3dTdGF0dXNJblRlcm1pbmFsVGFiXG4gICAgKSB7XG4gICAgICBmb3JtYXR0ZWRDaGFuZ2VzLnB1c2goXG4gICAgICAgIGAke2dsb2JhbENvbmZpZy5zaG93U3RhdHVzSW5UZXJtaW5hbFRhYiA/ICdFbmFibGVkJyA6ICdEaXNhYmxlZCd9IHRlcm1pbmFsIHRhYiBzdGF0dXNgLFxuICAgICAgKVxuICAgIH1cbiAgICBpZiAoXG4gICAgICBnbG9iYWxDb25maWcuc2hvd1R1cm5EdXJhdGlvbiAhPT0gaW5pdGlhbENvbmZpZy5jdXJyZW50LnNob3dUdXJuRHVyYXRpb25cbiAgICApIHtcbiAgICAgIGZvcm1hdHRlZENoYW5nZXMucHVzaChcbiAgICAgICAgYCR7Z2xvYmFsQ29uZmlnLnNob3dUdXJuRHVyYXRpb24gPyAnRW5hYmxlZCcgOiAnRGlzYWJsZWQnfSB0dXJuIGR1cmF0aW9uYCxcbiAgICAgIClcbiAgICB9XG4gICAgaWYgKFxuICAgICAgZ2xvYmFsQ29uZmlnLnJlbW90ZUNvbnRyb2xBdFN0YXJ0dXAgIT09XG4gICAgICBpbml0aWFsQ29uZmlnLmN1cnJlbnQucmVtb3RlQ29udHJvbEF0U3RhcnR1cFxuICAgICkge1xuICAgICAgY29uc3QgcmVtb3RlTGFiZWwgPVxuICAgICAgICBnbG9iYWxDb25maWcucmVtb3RlQ29udHJvbEF0U3RhcnR1cCA9PT0gdW5kZWZpbmVkXG4gICAgICAgICAgPyAnUmVzZXQgUmVtb3RlIENvbnRyb2wgdG8gZGVmYXVsdCdcbiAgICAgICAgICA6IGAke2dsb2JhbENvbmZpZy5yZW1vdGVDb250cm9sQXRTdGFydHVwID8gJ0VuYWJsZWQnIDogJ0Rpc2FibGVkJ30gUmVtb3RlIENvbnRyb2wgZm9yIGFsbCBzZXNzaW9uc2BcbiAgICAgIGZvcm1hdHRlZENoYW5nZXMucHVzaChyZW1vdGVMYWJlbClcbiAgICB9XG4gICAgaWYgKFxuICAgICAgc2V0dGluZ3NEYXRhPy5hdXRvVXBkYXRlc0NoYW5uZWwgIT09XG4gICAgICBpbml0aWFsU2V0dGluZ3NEYXRhLmN1cnJlbnQ/LmF1dG9VcGRhdGVzQ2hhbm5lbFxuICAgICkge1xuICAgICAgZm9ybWF0dGVkQ2hhbmdlcy5wdXNoKFxuICAgICAgICBgU2V0IGF1dG8tdXBkYXRlIGNoYW5uZWwgdG8gJHtjaGFsay5ib2xkKHNldHRpbmdzRGF0YT8uYXV0b1VwZGF0ZXNDaGFubmVsID8/ICdsYXRlc3QnKX1gLFxuICAgICAgKVxuICAgIH1cbiAgICBpZiAoZm9ybWF0dGVkQ2hhbmdlcy5sZW5ndGggPiAwKSB7XG4gICAgICBvbkNsb3NlKGZvcm1hdHRlZENoYW5nZXMuam9pbignXFxuJykpXG4gICAgfSBlbHNlIHtcbiAgICAgIG9uQ2xvc2UoJ0NvbmZpZyBkaWFsb2cgZGlzbWlzc2VkJywgeyBkaXNwbGF5OiAnc3lzdGVtJyB9KVxuICAgIH1cbiAgfSwgW1xuICAgIHNob3dTdWJtZW51LFxuICAgIGNoYW5nZXMsXG4gICAgZ2xvYmFsQ29uZmlnLFxuICAgIG1haW5Mb29wTW9kZWwsXG4gICAgY3VycmVudE91dHB1dFN0eWxlLFxuICAgIGN1cnJlbnRMYW5ndWFnZSxcbiAgICBzZXR0aW5nc0RhdGE/LmF1dG9VcGRhdGVzQ2hhbm5lbCxcbiAgICBpc0Zhc3RNb2RlRW5hYmxlZCgpXG4gICAgICA/IChzZXR0aW5nc0RhdGEgYXMgUmVjb3JkPHN0cmluZywgdW5rbm93bj4gfCB1bmRlZmluZWQpPy5mYXN0TW9kZVxuICAgICAgOiB1bmRlZmluZWQsXG4gICAgb25DbG9zZSxcbiAgXSlcblxuICAvLyBSZXN0b3JlIGFsbCBzdGF0ZSBzdG9yZXMgdG8gdGhlaXIgbW91bnQtdGltZSBzbmFwc2hvdHMuIENoYW5nZXMgYXJlXG4gIC8vIGFwcGxpZWQgdG8gZGlzay9BcHBTdGF0ZSBpbW1lZGlhdGVseSBvbiB0b2dnbGUsIHNvIFwiY2FuY2VsXCIgbWVhbnNcbiAgLy8gYWN0aXZlbHkgd3JpdGluZyB0aGUgb2xkIHZhbHVlcyBiYWNrLlxuICBjb25zdCByZXZlcnRDaGFuZ2VzID0gdXNlQ2FsbGJhY2soKCkgPT4ge1xuICAgIC8vIFRoZW1lOiByZXN0b3JlcyBUaGVtZVByb3ZpZGVyIFJlYWN0IHN0YXRlLiBNdXN0IHJ1biBiZWZvcmUgdGhlIGdsb2JhbFxuICAgIC8vIGNvbmZpZyBvdmVyd3JpdGUgc2luY2Ugc2V0VGhlbWUgaW50ZXJuYWxseSBjYWxscyBzYXZlR2xvYmFsQ29uZmlnIHdpdGhcbiAgICAvLyBhIHBhcnRpYWwgdXBkYXRlIOKAlCB3ZSB3YW50IHRoZSBmdWxsIHNuYXBzaG90IHRvIGJlIHRoZSBsYXN0IHdyaXRlLlxuICAgIGlmICh0aGVtZVNldHRpbmcgIT09IGluaXRpYWxUaGVtZVNldHRpbmcuY3VycmVudCkge1xuICAgICAgc2V0VGhlbWUoaW5pdGlhbFRoZW1lU2V0dGluZy5jdXJyZW50KVxuICAgIH1cbiAgICAvLyBHbG9iYWwgY29uZmlnOiBmdWxsIG92ZXJ3cml0ZSBmcm9tIHNuYXBzaG90LiBzYXZlR2xvYmFsQ29uZmlnIHNraXBzIGlmXG4gICAgLy8gdGhlIHJldHVybmVkIHJlZiBlcXVhbHMgY3VycmVudCAodGVzdCBtb2RlIGNoZWNrcyByZWY7IHByb2Qgd3JpdGVzIHRvXG4gICAgLy8gZGlzayBidXQgY29udGVudCBpcyBpZGVudGljYWwpLlxuICAgIHNhdmVHbG9iYWxDb25maWcoKCkgPT4gaW5pdGlhbENvbmZpZy5jdXJyZW50KVxuICAgIC8vIFNldHRpbmdzIGZpbGVzOiByZXN0b3JlIGVhY2gga2V5IENvbmZpZyBtYXkgaGF2ZSB0b3VjaGVkLiB1bmRlZmluZWRcbiAgICAvLyBkZWxldGVzIHRoZSBrZXkgKHVwZGF0ZVNldHRpbmdzRm9yU291cmNlIGN1c3RvbWl6ZXIgYXQgc2V0dGluZ3MudHM6MzY4KS5cbiAgICBjb25zdCBpbCA9IGluaXRpYWxMb2NhbFNldHRpbmdzXG4gICAgdXBkYXRlU2V0dGluZ3NGb3JTb3VyY2UoJ2xvY2FsU2V0dGluZ3MnLCB7XG4gICAgICBzcGlubmVyVGlwc0VuYWJsZWQ6IGlsPy5zcGlubmVyVGlwc0VuYWJsZWQsXG4gICAgICBwcmVmZXJzUmVkdWNlZE1vdGlvbjogaWw/LnByZWZlcnNSZWR1Y2VkTW90aW9uLFxuICAgICAgZGVmYXVsdFZpZXc6IGlsPy5kZWZhdWx0VmlldyxcbiAgICAgIG91dHB1dFN0eWxlOiBpbD8ub3V0cHV0U3R5bGUsXG4gICAgfSlcbiAgICBjb25zdCBpdSA9IGluaXRpYWxVc2VyU2V0dGluZ3NcbiAgICB1cGRhdGVTZXR0aW5nc0ZvclNvdXJjZSgndXNlclNldHRpbmdzJywge1xuICAgICAgYWx3YXlzVGhpbmtpbmdFbmFibGVkOiBpdT8uYWx3YXlzVGhpbmtpbmdFbmFibGVkLFxuICAgICAgZmFzdE1vZGU6IGl1Py5mYXN0TW9kZSxcbiAgICAgIHByb21wdFN1Z2dlc3Rpb25FbmFibGVkOiBpdT8ucHJvbXB0U3VnZ2VzdGlvbkVuYWJsZWQsXG4gICAgICBhdXRvVXBkYXRlc0NoYW5uZWw6IGl1Py5hdXRvVXBkYXRlc0NoYW5uZWwsXG4gICAgICBtaW5pbXVtVmVyc2lvbjogaXU/Lm1pbmltdW1WZXJzaW9uLFxuICAgICAgbGFuZ3VhZ2U6IGl1Py5sYW5ndWFnZSxcbiAgICAgIC4uLihmZWF0dXJlKCdUUkFOU0NSSVBUX0NMQVNTSUZJRVInKVxuICAgICAgICA/IHtcbiAgICAgICAgICAgIHVzZUF1dG9Nb2RlRHVyaW5nUGxhbjogKFxuICAgICAgICAgICAgICBpdSBhcyB7IHVzZUF1dG9Nb2RlRHVyaW5nUGxhbj86IGJvb2xlYW4gfSB8IHVuZGVmaW5lZFxuICAgICAgICAgICAgKT8udXNlQXV0b01vZGVEdXJpbmdQbGFuLFxuICAgICAgICAgIH1cbiAgICAgICAgOiB7fSksXG4gICAgICAvLyBUaGVtZVBpY2tlcidzIEN0cmwrVCB3cml0ZXMgdGhpcyBrZXkgZGlyZWN0bHkg4oCUIGluY2x1ZGUgaXQgc28gdGhlXG4gICAgICAvLyBkaXNrIHN0YXRlIHJldmVydHMgYWxvbmcgd2l0aCB0aGUgaW4tbWVtb3J5IEFwcFN0YXRlLnNldHRpbmdzIHJlc3RvcmUuXG4gICAgICBzeW50YXhIaWdobGlnaHRpbmdEaXNhYmxlZDogaXU/LnN5bnRheEhpZ2hsaWdodGluZ0Rpc2FibGVkLFxuICAgICAgLy8gcGVybWlzc2lvbnM6IHRoZSBkZWZhdWx0TW9kZSBvbkNoYW5nZSAoYWJvdmUpIHNwcmVhZHMgdGhlIE1FUkdFRFxuICAgICAgLy8gc2V0dGluZ3NEYXRhLnBlcm1pc3Npb25zIGludG8gdXNlclNldHRpbmdzIOKAlCBwcm9qZWN0L3BvbGljeSBhbGxvdy9kZW55XG4gICAgICAvLyBhcnJheXMgY2FuIGxlYWsgdG8gZGlzay4gU3ByZWFkIHRoZSBmdWxsIGluaXRpYWwgc25hcHNob3Qgc28gdGhlXG4gICAgICAvLyBtZXJnZVdpdGggYXJyYXktY3VzdG9taXplciAoc2V0dGluZ3MudHM6Mzc1KSByZXBsYWNlcyBsZWFrZWQgYXJyYXlzLlxuICAgICAgLy8gRXhwbGljaXRseSBpbmNsdWRlIGRlZmF1bHRNb2RlIHNvIHVuZGVmaW5lZCB0cmlnZ2VycyB0aGUgY3VzdG9taXplcidzXG4gICAgICAvLyBkZWxldGUgcGF0aCBldmVuIHdoZW4gaXUucGVybWlzc2lvbnMgbGFja3MgdGhhdCBrZXkuXG4gICAgICBwZXJtaXNzaW9uczpcbiAgICAgICAgaXU/LnBlcm1pc3Npb25zID09PSB1bmRlZmluZWRcbiAgICAgICAgICA/IHVuZGVmaW5lZFxuICAgICAgICAgIDogeyAuLi5pdS5wZXJtaXNzaW9ucywgZGVmYXVsdE1vZGU6IGl1LnBlcm1pc3Npb25zLmRlZmF1bHRNb2RlIH0sXG4gICAgfSlcbiAgICAvLyBBcHBTdGF0ZTogYmF0Y2gtcmVzdG9yZSBhbGwgcG9zc2libHktdG91Y2hlZCBmaWVsZHMuXG4gICAgY29uc3QgaWEgPSBpbml0aWFsQXBwU3RhdGVcbiAgICBzZXRBcHBTdGF0ZShwcmV2ID0+ICh7XG4gICAgICAuLi5wcmV2LFxuICAgICAgbWFpbkxvb3BNb2RlbDogaWEubWFpbkxvb3BNb2RlbCxcbiAgICAgIG1haW5Mb29wTW9kZWxGb3JTZXNzaW9uOiBpYS5tYWluTG9vcE1vZGVsRm9yU2Vzc2lvbixcbiAgICAgIHZlcmJvc2U6IGlhLnZlcmJvc2UsXG4gICAgICB0aGlua2luZ0VuYWJsZWQ6IGlhLnRoaW5raW5nRW5hYmxlZCxcbiAgICAgIGZhc3RNb2RlOiBpYS5mYXN0TW9kZSxcbiAgICAgIHByb21wdFN1Z2dlc3Rpb25FbmFibGVkOiBpYS5wcm9tcHRTdWdnZXN0aW9uRW5hYmxlZCxcbiAgICAgIGlzQnJpZWZPbmx5OiBpYS5pc0JyaWVmT25seSxcbiAgICAgIHJlcGxCcmlkZ2VFbmFibGVkOiBpYS5yZXBsQnJpZGdlRW5hYmxlZCxcbiAgICAgIHJlcGxCcmlkZ2VPdXRib3VuZE9ubHk6IGlhLnJlcGxCcmlkZ2VPdXRib3VuZE9ubHksXG4gICAgICBzZXR0aW5nczogaWEuc2V0dGluZ3MsXG4gICAgICAvLyBSZWNvbmNpbGUgYXV0by1tb2RlIHN0YXRlIGFmdGVyIHVzZUF1dG9Nb2RlRHVyaW5nUGxhbiByZXZlcnQgYWJvdmUg4oCUXG4gICAgICAvLyB0aGUgb25DaGFuZ2UgaGFuZGxlciBtYXkgaGF2ZSBhY3RpdmF0ZWQvZGVhY3RpdmF0ZWQgYXV0byBtaWQtcGxhbi5cbiAgICAgIHRvb2xQZXJtaXNzaW9uQ29udGV4dDogdHJhbnNpdGlvblBsYW5BdXRvTW9kZShwcmV2LnRvb2xQZXJtaXNzaW9uQ29udGV4dCksXG4gICAgfSkpXG4gICAgLy8gQm9vdHN0cmFwIHN0YXRlOiByZXN0b3JlIHVzZXJNc2dPcHRJbi4gT25seSB0b3VjaGVkIGJ5IHRoZSBkZWZhdWx0Vmlld1xuICAgIC8vIG9uQ2hhbmdlIGFib3ZlLCBzbyBubyBmZWF0dXJlKCkgZ3VhcmQgbmVlZGVkIGhlcmUgKHRoYXQgcGF0aCBvbmx5XG4gICAgLy8gZXhpc3RzIHdoZW4gc2hvd0RlZmF1bHRWaWV3UGlja2VyIGlzIHRydWUpLlxuICAgIGlmIChnZXRVc2VyTXNnT3B0SW4oKSAhPT0gaW5pdGlhbFVzZXJNc2dPcHRJbikge1xuICAgICAgc2V0VXNlck1zZ09wdEluKGluaXRpYWxVc2VyTXNnT3B0SW4pXG4gICAgfVxuICB9LCBbXG4gICAgdGhlbWVTZXR0aW5nLFxuICAgIHNldFRoZW1lLFxuICAgIGluaXRpYWxMb2NhbFNldHRpbmdzLFxuICAgIGluaXRpYWxVc2VyU2V0dGluZ3MsXG4gICAgaW5pdGlhbEFwcFN0YXRlLFxuICAgIGluaXRpYWxVc2VyTXNnT3B0SW4sXG4gICAgc2V0QXBwU3RhdGUsXG4gIF0pXG5cbiAgLy8gRXNjYXBlOiByZXZlcnQgYWxsIGNoYW5nZXMgKGlmIGFueSkgYW5kIGNsb3NlLlxuICBjb25zdCBoYW5kbGVFc2NhcGUgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgaWYgKHNob3dTdWJtZW51ICE9PSBudWxsKSB7XG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgaWYgKGlzRGlydHkuY3VycmVudCkge1xuICAgICAgcmV2ZXJ0Q2hhbmdlcygpXG4gICAgfVxuICAgIG9uQ2xvc2UoJ0NvbmZpZyBkaWFsb2cgZGlzbWlzc2VkJywgeyBkaXNwbGF5OiAnc3lzdGVtJyB9KVxuICB9LCBbc2hvd1N1Ym1lbnUsIHJldmVydENoYW5nZXMsIG9uQ2xvc2VdKVxuXG4gIC8vIERpc2FibGUgd2hlbiBzdWJtZW51IGlzIG9wZW4gc28gdGhlIHN1Ym1lbnUncyBEaWFsb2cgaGFuZGxlcyBFU0MsIGFuZCBpblxuICAvLyBzZWFyY2ggbW9kZSBzbyB0aGUgb25LZXlEb3duIGhhbmRsZXIgKHdoaWNoIGNsZWFycy10aGVuLWV4aXRzIHNlYXJjaClcbiAgLy8gd2lucyDigJQgb3RoZXJ3aXNlIEVzY2FwZSBpbiBzZWFyY2ggd291bGQganVtcCBzdHJhaWdodCB0byByZXZlcnQrY2xvc2UuXG4gIHVzZUtleWJpbmRpbmcoJ2NvbmZpcm06bm8nLCBoYW5kbGVFc2NhcGUsIHtcbiAgICBjb250ZXh0OiAnU2V0dGluZ3MnLFxuICAgIGlzQWN0aXZlOiBzaG93U3VibWVudSA9PT0gbnVsbCAmJiAhaXNTZWFyY2hNb2RlICYmICFoZWFkZXJGb2N1c2VkLFxuICB9KVxuICAvLyBTYXZlLWFuZC1jbG9zZSBmaXJlcyBvbiBFbnRlciBvbmx5IHdoZW4gbm90IGluIHNlYXJjaCBtb2RlIChFbnRlciB0aGVyZVxuICAvLyBleGl0cyBzZWFyY2ggdG8gdGhlIGxpc3Qg4oCUIHNlZSB0aGUgaXNTZWFyY2hNb2RlIGJyYW5jaCBpbiBoYW5kbGVLZXlEb3duKS5cbiAgdXNlS2V5YmluZGluZygnc2V0dGluZ3M6Y2xvc2UnLCBoYW5kbGVTYXZlQW5kQ2xvc2UsIHtcbiAgICBjb250ZXh0OiAnU2V0dGluZ3MnLFxuICAgIGlzQWN0aXZlOiBzaG93U3VibWVudSA9PT0gbnVsbCAmJiAhaXNTZWFyY2hNb2RlICYmICFoZWFkZXJGb2N1c2VkLFxuICB9KVxuXG4gIC8vIFNldHRpbmdzIG5hdmlnYXRpb24gYW5kIHRvZ2dsZSBhY3Rpb25zIHZpYSBjb25maWd1cmFibGUga2V5YmluZGluZ3MuXG4gIC8vIE9ubHkgYWN0aXZlIHdoZW4gbm90IGluIHNlYXJjaCBtb2RlIGFuZCBubyBzdWJtZW51IGlzIG9wZW4uXG4gIGNvbnN0IHRvZ2dsZVNldHRpbmcgPSB1c2VDYWxsYmFjaygoKSA9PiB7XG4gICAgY29uc3Qgc2V0dGluZyA9IGZpbHRlcmVkU2V0dGluZ3NJdGVtc1tzZWxlY3RlZEluZGV4XVxuICAgIGlmICghc2V0dGluZyB8fCAhc2V0dGluZy5vbkNoYW5nZSkge1xuICAgICAgcmV0dXJuXG4gICAgfVxuXG4gICAgaWYgKHNldHRpbmcudHlwZSA9PT0gJ2Jvb2xlYW4nKSB7XG4gICAgICBpc0RpcnR5LmN1cnJlbnQgPSB0cnVlXG4gICAgICBzZXR0aW5nLm9uQ2hhbmdlKCFzZXR0aW5nLnZhbHVlKVxuICAgICAgaWYgKHNldHRpbmcuaWQgPT09ICd0aGlua2luZ0VuYWJsZWQnKSB7XG4gICAgICAgIGNvbnN0IG5ld1ZhbHVlID0gIXNldHRpbmcudmFsdWVcbiAgICAgICAgY29uc3QgYmFja1RvSW5pdGlhbCA9IG5ld1ZhbHVlID09PSBpbml0aWFsVGhpbmtpbmdFbmFibGVkLmN1cnJlbnRcbiAgICAgICAgaWYgKGJhY2tUb0luaXRpYWwpIHtcbiAgICAgICAgICBzZXRTaG93VGhpbmtpbmdXYXJuaW5nKGZhbHNlKVxuICAgICAgICB9IGVsc2UgaWYgKGNvbnRleHQubWVzc2FnZXMuc29tZShtID0+IG0udHlwZSA9PT0gJ2Fzc2lzdGFudCcpKSB7XG4gICAgICAgICAgc2V0U2hvd1RoaW5raW5nV2FybmluZyh0cnVlKVxuICAgICAgICB9XG4gICAgICB9XG4gICAgICByZXR1cm5cbiAgICB9XG5cbiAgICBpZiAoXG4gICAgICBzZXR0aW5nLmlkID09PSAndGhlbWUnIHx8XG4gICAgICBzZXR0aW5nLmlkID09PSAnbW9kZWwnIHx8XG4gICAgICBzZXR0aW5nLmlkID09PSAndGVhbW1hdGVEZWZhdWx0TW9kZWwnIHx8XG4gICAgICBzZXR0aW5nLmlkID09PSAnc2hvd0V4dGVybmFsSW5jbHVkZXNEaWFsb2cnIHx8XG4gICAgICBzZXR0aW5nLmlkID09PSAnb3V0cHV0U3R5bGUnIHx8XG4gICAgICBzZXR0aW5nLmlkID09PSAnbGFuZ3VhZ2UnXG4gICAgKSB7XG4gICAgICAvLyBtYW5hZ2VkRW51bSBpdGVtcyBvcGVuIGEgc3VibWVudSDigJQgaXNEaXJ0eSBpcyBzZXQgYnkgdGhlIHN1Ym1lbnUnc1xuICAgICAgLy8gY29tcGxldGlvbiBjYWxsYmFjaywgbm90IGhlcmUgKHN1Ym1lbnUgbWF5IGJlIGNhbmNlbGxlZCkuXG4gICAgICBzd2l0Y2ggKHNldHRpbmcuaWQpIHtcbiAgICAgICAgY2FzZSAndGhlbWUnOlxuICAgICAgICAgIHNldFNob3dTdWJtZW51KCdUaGVtZScpXG4gICAgICAgICAgc2V0VGFic0hpZGRlbih0cnVlKVxuICAgICAgICAgIHJldHVyblxuICAgICAgICBjYXNlICdtb2RlbCc6XG4gICAgICAgICAgc2V0U2hvd1N1Ym1lbnUoJ01vZGVsJylcbiAgICAgICAgICBzZXRUYWJzSGlkZGVuKHRydWUpXG4gICAgICAgICAgcmV0dXJuXG4gICAgICAgIGNhc2UgJ3RlYW1tYXRlRGVmYXVsdE1vZGVsJzpcbiAgICAgICAgICBzZXRTaG93U3VibWVudSgnVGVhbW1hdGVNb2RlbCcpXG4gICAgICAgICAgc2V0VGFic0hpZGRlbih0cnVlKVxuICAgICAgICAgIHJldHVyblxuICAgICAgICBjYXNlICdzaG93RXh0ZXJuYWxJbmNsdWRlc0RpYWxvZyc6XG4gICAgICAgICAgc2V0U2hvd1N1Ym1lbnUoJ0V4dGVybmFsSW5jbHVkZXMnKVxuICAgICAgICAgIHNldFRhYnNIaWRkZW4odHJ1ZSlcbiAgICAgICAgICByZXR1cm5cbiAgICAgICAgY2FzZSAnb3V0cHV0U3R5bGUnOlxuICAgICAgICAgIHNldFNob3dTdWJtZW51KCdPdXRwdXRTdHlsZScpXG4gICAgICAgICAgc2V0VGFic0hpZGRlbih0cnVlKVxuICAgICAgICAgIHJldHVyblxuICAgICAgICBjYXNlICdsYW5ndWFnZSc6XG4gICAgICAgICAgc2V0U2hvd1N1Ym1lbnUoJ0xhbmd1YWdlJylcbiAgICAgICAgICBzZXRUYWJzSGlkZGVuKHRydWUpXG4gICAgICAgICAgcmV0dXJuXG4gICAgICB9XG4gICAgfVxuXG4gICAgaWYgKHNldHRpbmcuaWQgPT09ICdhdXRvVXBkYXRlc0NoYW5uZWwnKSB7XG4gICAgICBpZiAoYXV0b1VwZGF0ZXJEaXNhYmxlZFJlYXNvbikge1xuICAgICAgICAvLyBBdXRvLXVwZGF0ZXMgYXJlIGRpc2FibGVkIC0gc2hvdyBlbmFibGUgZGlhbG9nIGluc3RlYWRcbiAgICAgICAgc2V0U2hvd1N1Ym1lbnUoJ0VuYWJsZUF1dG9VcGRhdGVzJylcbiAgICAgICAgc2V0VGFic0hpZGRlbih0cnVlKVxuICAgICAgICByZXR1cm5cbiAgICAgIH1cbiAgICAgIGNvbnN0IGN1cnJlbnRDaGFubmVsID0gc2V0dGluZ3NEYXRhPy5hdXRvVXBkYXRlc0NoYW5uZWwgPz8gJ2xhdGVzdCdcbiAgICAgIGlmIChjdXJyZW50Q2hhbm5lbCA9PT0gJ2xhdGVzdCcpIHtcbiAgICAgICAgLy8gU3dpdGNoaW5nIHRvIHN0YWJsZSAtIHNob3cgZG93bmdyYWRlIGRpYWxvZ1xuICAgICAgICBzZXRTaG93U3VibWVudSgnQ2hhbm5lbERvd25ncmFkZScpXG4gICAgICAgIHNldFRhYnNIaWRkZW4odHJ1ZSlcbiAgICAgIH0gZWxzZSB7XG4gICAgICAgIC8vIFN3aXRjaGluZyB0byBsYXRlc3QgLSBqdXN0IGRvIGl0IGFuZCBjbGVhciBtaW5pbXVtVmVyc2lvblxuICAgICAgICBpc0RpcnR5LmN1cnJlbnQgPSB0cnVlXG4gICAgICAgIHVwZGF0ZVNldHRpbmdzRm9yU291cmNlKCd1c2VyU2V0dGluZ3MnLCB7XG4gICAgICAgICAgYXV0b1VwZGF0ZXNDaGFubmVsOiAnbGF0ZXN0JyxcbiAgICAgICAgICBtaW5pbXVtVmVyc2lvbjogdW5kZWZpbmVkLFxuICAgICAgICB9KVxuICAgICAgICBzZXRTZXR0aW5nc0RhdGEocHJldiA9PiAoe1xuICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgYXV0b1VwZGF0ZXNDaGFubmVsOiAnbGF0ZXN0JyxcbiAgICAgICAgICBtaW5pbXVtVmVyc2lvbjogdW5kZWZpbmVkLFxuICAgICAgICB9KSlcbiAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X2F1dG91cGRhdGVfY2hhbm5lbF9jaGFuZ2VkJywge1xuICAgICAgICAgIGNoYW5uZWw6XG4gICAgICAgICAgICAnbGF0ZXN0JyBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICB9KVxuICAgICAgfVxuICAgICAgcmV0dXJuXG4gICAgfVxuXG4gICAgaWYgKHNldHRpbmcudHlwZSA9PT0gJ2VudW0nKSB7XG4gICAgICBpc0RpcnR5LmN1cnJlbnQgPSB0cnVlXG4gICAgICBjb25zdCBjdXJyZW50SW5kZXggPSBzZXR0aW5nLm9wdGlvbnMuaW5kZXhPZihzZXR0aW5nLnZhbHVlKVxuICAgICAgY29uc3QgbmV4dEluZGV4ID0gKGN1cnJlbnRJbmRleCArIDEpICUgc2V0dGluZy5vcHRpb25zLmxlbmd0aFxuICAgICAgc2V0dGluZy5vbkNoYW5nZShzZXR0aW5nLm9wdGlvbnNbbmV4dEluZGV4XSEpXG4gICAgICByZXR1cm5cbiAgICB9XG4gIH0sIFtcbiAgICBhdXRvVXBkYXRlckRpc2FibGVkUmVhc29uLFxuICAgIGZpbHRlcmVkU2V0dGluZ3NJdGVtcyxcbiAgICBzZWxlY3RlZEluZGV4LFxuICAgIHNldHRpbmdzRGF0YT8uYXV0b1VwZGF0ZXNDaGFubmVsLFxuICAgIHNldFRhYnNIaWRkZW4sXG4gIF0pXG5cbiAgY29uc3QgbW92ZVNlbGVjdGlvbiA9IChkZWx0YTogLTEgfCAxKTogdm9pZCA9PiB7XG4gICAgc2V0U2hvd1RoaW5raW5nV2FybmluZyhmYWxzZSlcbiAgICBjb25zdCBuZXdJbmRleCA9IE1hdGgubWF4KFxuICAgICAgMCxcbiAgICAgIE1hdGgubWluKGZpbHRlcmVkU2V0dGluZ3NJdGVtcy5sZW5ndGggLSAxLCBzZWxlY3RlZEluZGV4ICsgZGVsdGEpLFxuICAgIClcbiAgICBzZXRTZWxlY3RlZEluZGV4KG5ld0luZGV4KVxuICAgIGFkanVzdFNjcm9sbE9mZnNldChuZXdJbmRleClcbiAgfVxuXG4gIHVzZUtleWJpbmRpbmdzKFxuICAgIHtcbiAgICAgICdzZWxlY3Q6cHJldmlvdXMnOiAoKSA9PiB7XG4gICAgICAgIGlmIChzZWxlY3RlZEluZGV4ID09PSAwKSB7XG4gICAgICAgICAgLy8g4oaRIGF0IHRvcCBlbnRlcnMgc2VhcmNoIG1vZGUgc28gdXNlcnMgY2FuIHR5cGUtdG8tZmlsdGVyIGFmdGVyXG4gICAgICAgICAgLy8gcmVhY2hpbmcgdGhlIGxpc3QgYm91bmRhcnkuIFdoZWVsLXVwIChzY3JvbGw6bGluZVVwKSBjbGFtcHNcbiAgICAgICAgICAvLyBpbnN0ZWFkIOKAlCBvdmVyc2hvb3Qgc2hvdWxkbid0IG1vdmUgZm9jdXMgYXdheSBmcm9tIHRoZSBsaXN0LlxuICAgICAgICAgIHNldFNob3dUaGlua2luZ1dhcm5pbmcoZmFsc2UpXG4gICAgICAgICAgc2V0SXNTZWFyY2hNb2RlKHRydWUpXG4gICAgICAgICAgc2V0U2Nyb2xsT2Zmc2V0KDApXG4gICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgbW92ZVNlbGVjdGlvbigtMSlcbiAgICAgICAgfVxuICAgICAgfSxcbiAgICAgICdzZWxlY3Q6bmV4dCc6ICgpID0+IG1vdmVTZWxlY3Rpb24oMSksXG4gICAgICAvLyBXaGVlbC4gU2Nyb2xsS2V5YmluZGluZ0hhbmRsZXIncyBzY3JvbGw6bGluZSogcmV0dXJucyBmYWxzZSAobm90XG4gICAgICAvLyBjb25zdW1lZCkgd2hlbiB0aGUgU2Nyb2xsQm94IGNvbnRlbnQgZml0cyDigJQgd2hpY2ggaXQgYWx3YXlzIGRvZXNcbiAgICAgIC8vIGhlcmUgYmVjYXVzZSB0aGUgbGlzdCBpcyBwYWdpbmF0ZWQgKHNsaWNlKS4gVGhlIGV2ZW50IGZhbGxzIHRocm91Z2hcbiAgICAgIC8vIHRvIHRoaXMgaGFuZGxlciB3aGljaCBuYXZpZ2F0ZXMgdGhlIGxpc3QsIGNsYW1waW5nIGF0IGJvdW5kYXJpZXMuXG4gICAgICAnc2Nyb2xsOmxpbmVVcCc6ICgpID0+IG1vdmVTZWxlY3Rpb24oLTEpLFxuICAgICAgJ3Njcm9sbDpsaW5lRG93bic6ICgpID0+IG1vdmVTZWxlY3Rpb24oMSksXG4gICAgICAnc2VsZWN0OmFjY2VwdCc6IHRvZ2dsZVNldHRpbmcsXG4gICAgICAnc2V0dGluZ3M6c2VhcmNoJzogKCkgPT4ge1xuICAgICAgICBzZXRJc1NlYXJjaE1vZGUodHJ1ZSlcbiAgICAgICAgc2V0U2VhcmNoUXVlcnkoJycpXG4gICAgICB9LFxuICAgIH0sXG4gICAge1xuICAgICAgY29udGV4dDogJ1NldHRpbmdzJyxcbiAgICAgIGlzQWN0aXZlOiBzaG93U3VibWVudSA9PT0gbnVsbCAmJiAhaXNTZWFyY2hNb2RlICYmICFoZWFkZXJGb2N1c2VkLFxuICAgIH0sXG4gIClcblxuICAvLyBDb21iaW5lZCBrZXkgaGFuZGxpbmcgYWNyb3NzIHNlYXJjaC9saXN0IG1vZGVzLiBCcmFuY2ggb3JkZXIgbWlycm9yc1xuICAvLyB0aGUgb3JpZ2luYWwgdXNlSW5wdXQgZ2F0ZSBwcmlvcml0eTogc3VibWVudSBhbmQgaGVhZGVyIHNob3J0LWNpcmN1aXRcbiAgLy8gZmlyc3QgKHRoZWlyIG93biBoYW5kbGVycyBvd24gaW5wdXQpLCB0aGVuIHNlYXJjaCB2cy4gbGlzdC5cbiAgY29uc3QgaGFuZGxlS2V5RG93biA9IHVzZUNhbGxiYWNrKFxuICAgIChlOiBLZXlib2FyZEV2ZW50KSA9PiB7XG4gICAgICBpZiAoc2hvd1N1Ym1lbnUgIT09IG51bGwpIHJldHVyblxuICAgICAgaWYgKGhlYWRlckZvY3VzZWQpIHJldHVyblxuICAgICAgLy8gU2VhcmNoIG1vZGU6IEVzYyBjbGVhcnMgdGhlbiBleGl0cywgRW50ZXIv4oaTIG1vdmVzIHRvIHRoZSBsaXN0LlxuICAgICAgaWYgKGlzU2VhcmNoTW9kZSkge1xuICAgICAgICBpZiAoZS5rZXkgPT09ICdlc2NhcGUnKSB7XG4gICAgICAgICAgZS5wcmV2ZW50RGVmYXVsdCgpXG4gICAgICAgICAgaWYgKHNlYXJjaFF1ZXJ5Lmxlbmd0aCA+IDApIHtcbiAgICAgICAgICAgIHNldFNlYXJjaFF1ZXJ5KCcnKVxuICAgICAgICAgIH0gZWxzZSB7XG4gICAgICAgICAgICBzZXRJc1NlYXJjaE1vZGUoZmFsc2UpXG4gICAgICAgICAgfVxuICAgICAgICAgIHJldHVyblxuICAgICAgICB9XG4gICAgICAgIGlmIChlLmtleSA9PT0gJ3JldHVybicgfHwgZS5rZXkgPT09ICdkb3duJyB8fCBlLmtleSA9PT0gJ3doZWVsZG93bicpIHtcbiAgICAgICAgICBlLnByZXZlbnREZWZhdWx0KClcbiAgICAgICAgICBzZXRJc1NlYXJjaE1vZGUoZmFsc2UpXG4gICAgICAgICAgc2V0U2VsZWN0ZWRJbmRleCgwKVxuICAgICAgICAgIHNldFNjcm9sbE9mZnNldCgwKVxuICAgICAgICB9XG4gICAgICAgIHJldHVyblxuICAgICAgfVxuICAgICAgLy8gTGlzdCBtb2RlOiBsZWZ0L3JpZ2h0L3RhYiBjeWNsZSB0aGUgc2VsZWN0ZWQgb3B0aW9uJ3MgdmFsdWUuIFRoZXNlXG4gICAgICAvLyBrZXlzIHVzZWQgdG8gc3dpdGNoIHRhYnM7IG5vdyB0aGV5IG9ubHkgZG8gc28gd2hlbiB0aGUgdGFiIHJvdyBpc1xuICAgICAgLy8gZXhwbGljaXRseSBmb2N1c2VkIChzZWUgaGVhZGVyRm9jdXNlZCBpbiBTZXR0aW5ncy50c3gpLlxuICAgICAgaWYgKGUua2V5ID09PSAnbGVmdCcgfHwgZS5rZXkgPT09ICdyaWdodCcgfHwgZS5rZXkgPT09ICd0YWInKSB7XG4gICAgICAgIGUucHJldmVudERlZmF1bHQoKVxuICAgICAgICB0b2dnbGVTZXR0aW5nKClcbiAgICAgICAgcmV0dXJuXG4gICAgICB9XG4gICAgICAvLyBGYWxsYmFjazogcHJpbnRhYmxlIGNoYXJhY3RlcnMgKG90aGVyIHRoYW4gdGhvc2UgYm91bmQgdG8gYWN0aW9ucylcbiAgICAgIC8vIGVudGVyIHNlYXJjaCBtb2RlLiBDYXJ2ZSBvdXQgai9rLy8g4oCUIHVzZUtleWJpbmRpbmdzIChzdGlsbCBvbiB0aGVcbiAgICAgIC8vIHVzZUlucHV0IHBhdGgpIGNvbnN1bWVzIHRoZXNlIHZpYSBzdG9wSW1tZWRpYXRlUHJvcGFnYXRpb24sIGJ1dFxuICAgICAgLy8gb25LZXlEb3duIGRpc3BhdGNoZXMgaW5kZXBlbmRlbnRseSBzbyB3ZSBtdXN0IHNraXAgdGhlbSBleHBsaWNpdGx5LlxuICAgICAgaWYgKGUuY3RybCB8fCBlLm1ldGEpIHJldHVyblxuICAgICAgaWYgKGUua2V5ID09PSAnaicgfHwgZS5rZXkgPT09ICdrJyB8fCBlLmtleSA9PT0gJy8nKSByZXR1cm5cbiAgICAgIGlmIChlLmtleS5sZW5ndGggPT09IDEgJiYgZS5rZXkgIT09ICcgJykge1xuICAgICAgICBlLnByZXZlbnREZWZhdWx0KClcbiAgICAgICAgc2V0SXNTZWFyY2hNb2RlKHRydWUpXG4gICAgICAgIHNldFNlYXJjaFF1ZXJ5KGUua2V5KVxuICAgICAgfVxuICAgIH0sXG4gICAgW1xuICAgICAgc2hvd1N1Ym1lbnUsXG4gICAgICBoZWFkZXJGb2N1c2VkLFxuICAgICAgaXNTZWFyY2hNb2RlLFxuICAgICAgc2VhcmNoUXVlcnksXG4gICAgICBzZXRTZWFyY2hRdWVyeSxcbiAgICAgIHRvZ2dsZVNldHRpbmcsXG4gICAgXSxcbiAgKVxuXG4gIHJldHVybiAoXG4gICAgPEJveFxuICAgICAgZmxleERpcmVjdGlvbj1cImNvbHVtblwiXG4gICAgICB3aWR0aD1cIjEwMCVcIlxuICAgICAgdGFiSW5kZXg9ezB9XG4gICAgICBhdXRvRm9jdXNcbiAgICAgIG9uS2V5RG93bj17aGFuZGxlS2V5RG93bn1cbiAgICA+XG4gICAgICB7c2hvd1N1Ym1lbnUgPT09ICdUaGVtZScgPyAoXG4gICAgICAgIDw+XG4gICAgICAgICAgPFRoZW1lUGlja2VyXG4gICAgICAgICAgICBvblRoZW1lU2VsZWN0PXtzZXR0aW5nID0+IHtcbiAgICAgICAgICAgICAgaXNEaXJ0eS5jdXJyZW50ID0gdHJ1ZVxuICAgICAgICAgICAgICBzZXRUaGVtZShzZXR0aW5nKVxuICAgICAgICAgICAgICBzZXRTaG93U3VibWVudShudWxsKVxuICAgICAgICAgICAgICBzZXRUYWJzSGlkZGVuKGZhbHNlKVxuICAgICAgICAgICAgfX1cbiAgICAgICAgICAgIG9uQ2FuY2VsPXsoKSA9PiB7XG4gICAgICAgICAgICAgIHNldFNob3dTdWJtZW51KG51bGwpXG4gICAgICAgICAgICAgIHNldFRhYnNIaWRkZW4oZmFsc2UpXG4gICAgICAgICAgICB9fVxuICAgICAgICAgICAgaGlkZUVzY1RvQ2FuY2VsXG4gICAgICAgICAgICBza2lwRXhpdEhhbmRsaW5nPXt0cnVlfSAvLyBTa2lwIGV4aXQgaGFuZGxpbmcgYXMgQ29uZmlnIGFscmVhZHkgaGFuZGxlcyBpdFxuICAgICAgICAgIC8+XG4gICAgICAgICAgPEJveD5cbiAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yIGl0YWxpYz5cbiAgICAgICAgICAgICAgPEJ5bGluZT5cbiAgICAgICAgICAgICAgICA8S2V5Ym9hcmRTaG9ydGN1dEhpbnQgc2hvcnRjdXQ9XCJFbnRlclwiIGFjdGlvbj1cInNlbGVjdFwiIC8+XG4gICAgICAgICAgICAgICAgPENvbmZpZ3VyYWJsZVNob3J0Y3V0SGludFxuICAgICAgICAgICAgICAgICAgYWN0aW9uPVwiY29uZmlybTpub1wiXG4gICAgICAgICAgICAgICAgICBjb250ZXh0PVwiQ29uZmlybWF0aW9uXCJcbiAgICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiRXNjXCJcbiAgICAgICAgICAgICAgICAgIGRlc2NyaXB0aW9uPVwiY2FuY2VsXCJcbiAgICAgICAgICAgICAgICAvPlxuICAgICAgICAgICAgICA8L0J5bGluZT5cbiAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICA8L0JveD5cbiAgICAgICAgPC8+XG4gICAgICApIDogc2hvd1N1Ym1lbnUgPT09ICdNb2RlbCcgPyAoXG4gICAgICAgIDw+XG4gICAgICAgICAgPE1vZGVsUGlja2VyXG4gICAgICAgICAgICBpbml0aWFsPXttYWluTG9vcE1vZGVsfVxuICAgICAgICAgICAgb25TZWxlY3Q9eyhtb2RlbCwgX2VmZm9ydCkgPT4ge1xuICAgICAgICAgICAgICBpc0RpcnR5LmN1cnJlbnQgPSB0cnVlXG4gICAgICAgICAgICAgIG9uQ2hhbmdlTWFpbk1vZGVsQ29uZmlnKG1vZGVsKVxuICAgICAgICAgICAgICBzZXRTaG93U3VibWVudShudWxsKVxuICAgICAgICAgICAgICBzZXRUYWJzSGlkZGVuKGZhbHNlKVxuICAgICAgICAgICAgfX1cbiAgICAgICAgICAgIG9uQ2FuY2VsPXsoKSA9PiB7XG4gICAgICAgICAgICAgIHNldFNob3dTdWJtZW51KG51bGwpXG4gICAgICAgICAgICAgIHNldFRhYnNIaWRkZW4oZmFsc2UpXG4gICAgICAgICAgICB9fVxuICAgICAgICAgICAgc2hvd0Zhc3RNb2RlTm90aWNlPXtcbiAgICAgICAgICAgICAgaXNGYXN0TW9kZUVuYWJsZWQoKVxuICAgICAgICAgICAgICAgID8gaXNGYXN0TW9kZSAmJlxuICAgICAgICAgICAgICAgICAgaXNGYXN0TW9kZVN1cHBvcnRlZEJ5TW9kZWwobWFpbkxvb3BNb2RlbCkgJiZcbiAgICAgICAgICAgICAgICAgIGlzRmFzdE1vZGVBdmFpbGFibGUoKVxuICAgICAgICAgICAgICAgIDogZmFsc2VcbiAgICAgICAgICAgIH1cbiAgICAgICAgICAvPlxuICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgPEJ5bGluZT5cbiAgICAgICAgICAgICAgPEtleWJvYXJkU2hvcnRjdXRIaW50IHNob3J0Y3V0PVwiRW50ZXJcIiBhY3Rpb249XCJjb25maXJtXCIgLz5cbiAgICAgICAgICAgICAgPENvbmZpZ3VyYWJsZVNob3J0Y3V0SGludFxuICAgICAgICAgICAgICAgIGFjdGlvbj1cImNvbmZpcm06bm9cIlxuICAgICAgICAgICAgICAgIGNvbnRleHQ9XCJDb25maXJtYXRpb25cIlxuICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiRXNjXCJcbiAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbj1cImNhbmNlbFwiXG4gICAgICAgICAgICAgIC8+XG4gICAgICAgICAgICA8L0J5bGluZT5cbiAgICAgICAgICA8L1RleHQ+XG4gICAgICAgIDwvPlxuICAgICAgKSA6IHNob3dTdWJtZW51ID09PSAnVGVhbW1hdGVNb2RlbCcgPyAoXG4gICAgICAgIDw+XG4gICAgICAgICAgPE1vZGVsUGlja2VyXG4gICAgICAgICAgICBpbml0aWFsPXtnbG9iYWxDb25maWcudGVhbW1hdGVEZWZhdWx0TW9kZWwgPz8gbnVsbH1cbiAgICAgICAgICAgIHNraXBTZXR0aW5nc1dyaXRlXG4gICAgICAgICAgICBoZWFkZXJUZXh0PVwiRGVmYXVsdCBtb2RlbCBmb3IgbmV3bHkgc3Bhd25lZCB0ZWFtbWF0ZXMuIFRoZSBsZWFkZXIgY2FuIG92ZXJyaWRlIHZpYSB0aGUgdG9vbCBjYWxsJ3MgbW9kZWwgcGFyYW1ldGVyLlwiXG4gICAgICAgICAgICBvblNlbGVjdD17KG1vZGVsLCBfZWZmb3J0KSA9PiB7XG4gICAgICAgICAgICAgIHNldFNob3dTdWJtZW51KG51bGwpXG4gICAgICAgICAgICAgIHNldFRhYnNIaWRkZW4oZmFsc2UpXG4gICAgICAgICAgICAgIC8vIEZpcnN0LW9wZW4tdGhlbi1FbnRlciBmcm9tIHVuc2V0OiBwaWNrZXIgaGlnaGxpZ2h0cyBcIkRlZmF1bHRcIlxuICAgICAgICAgICAgICAvLyAoaW5pdGlhbD1udWxsKSBhbmQgY29uZmlybWluZyB3b3VsZCB3cml0ZSBudWxsLCBzaWxlbnRseVxuICAgICAgICAgICAgICAvLyBzd2l0Y2hpbmcgT3B1cy1mYWxsYmFjayDihpIgZm9sbG93LWxlYWRlci4gVHJlYXQgYXMgbm8tb3AuXG4gICAgICAgICAgICAgIGlmIChcbiAgICAgICAgICAgICAgICBnbG9iYWxDb25maWcudGVhbW1hdGVEZWZhdWx0TW9kZWwgPT09IHVuZGVmaW5lZCAmJlxuICAgICAgICAgICAgICAgIG1vZGVsID09PSBudWxsXG4gICAgICAgICAgICAgICkge1xuICAgICAgICAgICAgICAgIHJldHVyblxuICAgICAgICAgICAgICB9XG4gICAgICAgICAgICAgIGlzRGlydHkuY3VycmVudCA9IHRydWVcbiAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+XG4gICAgICAgICAgICAgICAgY3VycmVudC50ZWFtbWF0ZURlZmF1bHRNb2RlbCA9PT0gbW9kZWxcbiAgICAgICAgICAgICAgICAgID8gY3VycmVudFxuICAgICAgICAgICAgICAgICAgOiB7IC4uLmN1cnJlbnQsIHRlYW1tYXRlRGVmYXVsdE1vZGVsOiBtb2RlbCB9LFxuICAgICAgICAgICAgICApXG4gICAgICAgICAgICAgIHNldEdsb2JhbENvbmZpZyh7XG4gICAgICAgICAgICAgICAgLi4uZ2V0R2xvYmFsQ29uZmlnKCksXG4gICAgICAgICAgICAgICAgdGVhbW1hdGVEZWZhdWx0TW9kZWw6IG1vZGVsLFxuICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgICBzZXRDaGFuZ2VzKHByZXYgPT4gKHtcbiAgICAgICAgICAgICAgICAuLi5wcmV2LFxuICAgICAgICAgICAgICAgIHRlYW1tYXRlRGVmYXVsdE1vZGVsOiB0ZWFtbWF0ZU1vZGVsRGlzcGxheVN0cmluZyhtb2RlbCksXG4gICAgICAgICAgICAgIH0pKVxuICAgICAgICAgICAgICBsb2dFdmVudCgndGVuZ3VfdGVhbW1hdGVfZGVmYXVsdF9tb2RlbF9jaGFuZ2VkJywge1xuICAgICAgICAgICAgICAgIG1vZGVsOlxuICAgICAgICAgICAgICAgICAgbW9kZWwgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIH19XG4gICAgICAgICAgICBvbkNhbmNlbD17KCkgPT4ge1xuICAgICAgICAgICAgICBzZXRTaG93U3VibWVudShudWxsKVxuICAgICAgICAgICAgICBzZXRUYWJzSGlkZGVuKGZhbHNlKVxuICAgICAgICAgICAgfX1cbiAgICAgICAgICAvPlxuICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgPEJ5bGluZT5cbiAgICAgICAgICAgICAgPEtleWJvYXJkU2hvcnRjdXRIaW50IHNob3J0Y3V0PVwiRW50ZXJcIiBhY3Rpb249XCJjb25maXJtXCIgLz5cbiAgICAgICAgICAgICAgPENvbmZpZ3VyYWJsZVNob3J0Y3V0SGludFxuICAgICAgICAgICAgICAgIGFjdGlvbj1cImNvbmZpcm06bm9cIlxuICAgICAgICAgICAgICAgIGNvbnRleHQ9XCJDb25maXJtYXRpb25cIlxuICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiRXNjXCJcbiAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbj1cImNhbmNlbFwiXG4gICAgICAgICAgICAgIC8+XG4gICAgICAgICAgICA8L0J5bGluZT5cbiAgICAgICAgICA8L1RleHQ+XG4gICAgICAgIDwvPlxuICAgICAgKSA6IHNob3dTdWJtZW51ID09PSAnRXh0ZXJuYWxJbmNsdWRlcycgPyAoXG4gICAgICAgIDw+XG4gICAgICAgICAgPENsYXVkZU1kRXh0ZXJuYWxJbmNsdWRlc0RpYWxvZ1xuICAgICAgICAgICAgb25Eb25lPXsoKSA9PiB7XG4gICAgICAgICAgICAgIHNldFNob3dTdWJtZW51KG51bGwpXG4gICAgICAgICAgICAgIHNldFRhYnNIaWRkZW4oZmFsc2UpXG4gICAgICAgICAgICB9fVxuICAgICAgICAgICAgZXh0ZXJuYWxJbmNsdWRlcz17Z2V0RXh0ZXJuYWxDbGF1ZGVNZEluY2x1ZGVzKG1lbW9yeUZpbGVzKX1cbiAgICAgICAgICAvPlxuICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgPEJ5bGluZT5cbiAgICAgICAgICAgICAgPEtleWJvYXJkU2hvcnRjdXRIaW50IHNob3J0Y3V0PVwiRW50ZXJcIiBhY3Rpb249XCJjb25maXJtXCIgLz5cbiAgICAgICAgICAgICAgPENvbmZpZ3VyYWJsZVNob3J0Y3V0SGludFxuICAgICAgICAgICAgICAgIGFjdGlvbj1cImNvbmZpcm06bm9cIlxuICAgICAgICAgICAgICAgIGNvbnRleHQ9XCJDb25maXJtYXRpb25cIlxuICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiRXNjXCJcbiAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbj1cImRpc2FibGUgZXh0ZXJuYWwgaW5jbHVkZXNcIlxuICAgICAgICAgICAgICAvPlxuICAgICAgICAgICAgPC9CeWxpbmU+XG4gICAgICAgICAgPC9UZXh0PlxuICAgICAgICA8Lz5cbiAgICAgICkgOiBzaG93U3VibWVudSA9PT0gJ091dHB1dFN0eWxlJyA/IChcbiAgICAgICAgPD5cbiAgICAgICAgICA8T3V0cHV0U3R5bGVQaWNrZXJcbiAgICAgICAgICAgIGluaXRpYWxTdHlsZT17Y3VycmVudE91dHB1dFN0eWxlfVxuICAgICAgICAgICAgb25Db21wbGV0ZT17c3R5bGUgPT4ge1xuICAgICAgICAgICAgICBpc0RpcnR5LmN1cnJlbnQgPSB0cnVlXG4gICAgICAgICAgICAgIHNldEN1cnJlbnRPdXRwdXRTdHlsZShzdHlsZSA/PyBERUZBVUxUX09VVFBVVF9TVFlMRV9OQU1FKVxuICAgICAgICAgICAgICBzZXRTaG93U3VibWVudShudWxsKVxuICAgICAgICAgICAgICBzZXRUYWJzSGlkZGVuKGZhbHNlKVxuXG4gICAgICAgICAgICAgIC8vIFNhdmUgdG8gbG9jYWwgc2V0dGluZ3NcbiAgICAgICAgICAgICAgdXBkYXRlU2V0dGluZ3NGb3JTb3VyY2UoJ2xvY2FsU2V0dGluZ3MnLCB7XG4gICAgICAgICAgICAgICAgb3V0cHV0U3R5bGU6IHN0eWxlLFxuICAgICAgICAgICAgICB9KVxuXG4gICAgICAgICAgICAgIHZvaWQgbG9nRXZlbnQoJ3Rlbmd1X291dHB1dF9zdHlsZV9jaGFuZ2VkJywge1xuICAgICAgICAgICAgICAgIHN0eWxlOiAoc3R5bGUgPz9cbiAgICAgICAgICAgICAgICAgIERFRkFVTFRfT1VUUFVUX1NUWUxFX05BTUUpIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICAgICAgICAgICAgc291cmNlOlxuICAgICAgICAgICAgICAgICAgJ2NvbmZpZ19wYW5lbCcgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgICBzZXR0aW5nc19zb3VyY2U6XG4gICAgICAgICAgICAgICAgICAnbG9jYWxTZXR0aW5ncycgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgfSlcbiAgICAgICAgICAgIH19XG4gICAgICAgICAgICBvbkNhbmNlbD17KCkgPT4ge1xuICAgICAgICAgICAgICBzZXRTaG93U3VibWVudShudWxsKVxuICAgICAgICAgICAgICBzZXRUYWJzSGlkZGVuKGZhbHNlKVxuICAgICAgICAgICAgfX1cbiAgICAgICAgICAvPlxuICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgPEJ5bGluZT5cbiAgICAgICAgICAgICAgPEtleWJvYXJkU2hvcnRjdXRIaW50IHNob3J0Y3V0PVwiRW50ZXJcIiBhY3Rpb249XCJjb25maXJtXCIgLz5cbiAgICAgICAgICAgICAgPENvbmZpZ3VyYWJsZVNob3J0Y3V0SGludFxuICAgICAgICAgICAgICAgIGFjdGlvbj1cImNvbmZpcm06bm9cIlxuICAgICAgICAgICAgICAgIGNvbnRleHQ9XCJDb25maXJtYXRpb25cIlxuICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiRXNjXCJcbiAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbj1cImNhbmNlbFwiXG4gICAgICAgICAgICAgIC8+XG4gICAgICAgICAgICA8L0J5bGluZT5cbiAgICAgICAgICA8L1RleHQ+XG4gICAgICAgIDwvPlxuICAgICAgKSA6IHNob3dTdWJtZW51ID09PSAnTGFuZ3VhZ2UnID8gKFxuICAgICAgICA8PlxuICAgICAgICAgIDxMYW5ndWFnZVBpY2tlclxuICAgICAgICAgICAgaW5pdGlhbExhbmd1YWdlPXtjdXJyZW50TGFuZ3VhZ2V9XG4gICAgICAgICAgICBvbkNvbXBsZXRlPXtsYW5ndWFnZSA9PiB7XG4gICAgICAgICAgICAgIGlzRGlydHkuY3VycmVudCA9IHRydWVcbiAgICAgICAgICAgICAgc2V0Q3VycmVudExhbmd1YWdlKGxhbmd1YWdlKVxuICAgICAgICAgICAgICBzZXRTaG93U3VibWVudShudWxsKVxuICAgICAgICAgICAgICBzZXRUYWJzSGlkZGVuKGZhbHNlKVxuXG4gICAgICAgICAgICAgIC8vIFNhdmUgdG8gdXNlciBzZXR0aW5nc1xuICAgICAgICAgICAgICB1cGRhdGVTZXR0aW5nc0ZvclNvdXJjZSgndXNlclNldHRpbmdzJywge1xuICAgICAgICAgICAgICAgIGxhbmd1YWdlLFxuICAgICAgICAgICAgICB9KVxuXG4gICAgICAgICAgICAgIHZvaWQgbG9nRXZlbnQoJ3Rlbmd1X2xhbmd1YWdlX2NoYW5nZWQnLCB7XG4gICAgICAgICAgICAgICAgbGFuZ3VhZ2U6IChsYW5ndWFnZSA/P1xuICAgICAgICAgICAgICAgICAgJ2RlZmF1bHQnKSBhcyBBbmFseXRpY3NNZXRhZGF0YV9JX1ZFUklGSUVEX1RISVNfSVNfTk9UX0NPREVfT1JfRklMRVBBVEhTLFxuICAgICAgICAgICAgICAgIHNvdXJjZTpcbiAgICAgICAgICAgICAgICAgICdjb25maWdfcGFuZWwnIGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICB9fVxuICAgICAgICAgICAgb25DYW5jZWw9eygpID0+IHtcbiAgICAgICAgICAgICAgc2V0U2hvd1N1Ym1lbnUobnVsbClcbiAgICAgICAgICAgICAgc2V0VGFic0hpZGRlbihmYWxzZSlcbiAgICAgICAgICAgIH19XG4gICAgICAgICAgLz5cbiAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgIDxCeWxpbmU+XG4gICAgICAgICAgICAgIDxLZXlib2FyZFNob3J0Y3V0SGludCBzaG9ydGN1dD1cIkVudGVyXCIgYWN0aW9uPVwiY29uZmlybVwiIC8+XG4gICAgICAgICAgICAgIDxDb25maWd1cmFibGVTaG9ydGN1dEhpbnRcbiAgICAgICAgICAgICAgICBhY3Rpb249XCJjb25maXJtOm5vXCJcbiAgICAgICAgICAgICAgICBjb250ZXh0PVwiU2V0dGluZ3NcIlxuICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiRXNjXCJcbiAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbj1cImNhbmNlbFwiXG4gICAgICAgICAgICAgIC8+XG4gICAgICAgICAgICA8L0J5bGluZT5cbiAgICAgICAgICA8L1RleHQ+XG4gICAgICAgIDwvPlxuICAgICAgKSA6IHNob3dTdWJtZW51ID09PSAnRW5hYmxlQXV0b1VwZGF0ZXMnID8gKFxuICAgICAgICA8RGlhbG9nXG4gICAgICAgICAgdGl0bGU9XCJFbmFibGUgQXV0by1VcGRhdGVzXCJcbiAgICAgICAgICBvbkNhbmNlbD17KCkgPT4ge1xuICAgICAgICAgICAgc2V0U2hvd1N1Ym1lbnUobnVsbClcbiAgICAgICAgICAgIHNldFRhYnNIaWRkZW4oZmFsc2UpXG4gICAgICAgICAgfX1cbiAgICAgICAgICBoaWRlQm9yZGVyXG4gICAgICAgICAgaGlkZUlucHV0R3VpZGVcbiAgICAgICAgPlxuICAgICAgICAgIHthdXRvVXBkYXRlckRpc2FibGVkUmVhc29uPy50eXBlICE9PSAnY29uZmlnJyA/IChcbiAgICAgICAgICAgIDw+XG4gICAgICAgICAgICAgIDxUZXh0PlxuICAgICAgICAgICAgICAgIHthdXRvVXBkYXRlckRpc2FibGVkUmVhc29uPy50eXBlID09PSAnZW52J1xuICAgICAgICAgICAgICAgICAgPyAnQXV0by11cGRhdGVzIGFyZSBjb250cm9sbGVkIGJ5IGFuIGVudmlyb25tZW50IHZhcmlhYmxlIGFuZCBjYW5ub3QgYmUgY2hhbmdlZCBoZXJlLidcbiAgICAgICAgICAgICAgICAgIDogJ0F1dG8tdXBkYXRlcyBhcmUgZGlzYWJsZWQgaW4gZGV2ZWxvcG1lbnQgYnVpbGRzLid9XG4gICAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICAgICAge2F1dG9VcGRhdGVyRGlzYWJsZWRSZWFzb24/LnR5cGUgPT09ICdlbnYnICYmIChcbiAgICAgICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgICAgIFVuc2V0IHthdXRvVXBkYXRlckRpc2FibGVkUmVhc29uLmVudlZhcn0gdG8gcmUtZW5hYmxlXG4gICAgICAgICAgICAgICAgICBhdXRvLXVwZGF0ZXMuXG4gICAgICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICAgICApfVxuICAgICAgICAgICAgPC8+XG4gICAgICAgICAgKSA6IChcbiAgICAgICAgICAgIDxTZWxlY3RcbiAgICAgICAgICAgICAgb3B0aW9ucz17W1xuICAgICAgICAgICAgICAgIHtcbiAgICAgICAgICAgICAgICAgIGxhYmVsOiAnRW5hYmxlIHdpdGggbGF0ZXN0IGNoYW5uZWwnLFxuICAgICAgICAgICAgICAgICAgdmFsdWU6ICdsYXRlc3QnLFxuICAgICAgICAgICAgICAgIH0sXG4gICAgICAgICAgICAgICAge1xuICAgICAgICAgICAgICAgICAgbGFiZWw6ICdFbmFibGUgd2l0aCBzdGFibGUgY2hhbm5lbCcsXG4gICAgICAgICAgICAgICAgICB2YWx1ZTogJ3N0YWJsZScsXG4gICAgICAgICAgICAgICAgfSxcbiAgICAgICAgICAgICAgXX1cbiAgICAgICAgICAgICAgb25DaGFuZ2U9eyhjaGFubmVsOiBzdHJpbmcpID0+IHtcbiAgICAgICAgICAgICAgICBpc0RpcnR5LmN1cnJlbnQgPSB0cnVlXG4gICAgICAgICAgICAgICAgc2V0U2hvd1N1Ym1lbnUobnVsbClcbiAgICAgICAgICAgICAgICBzZXRUYWJzSGlkZGVuKGZhbHNlKVxuXG4gICAgICAgICAgICAgICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+ICh7XG4gICAgICAgICAgICAgICAgICAuLi5jdXJyZW50LFxuICAgICAgICAgICAgICAgICAgYXV0b1VwZGF0ZXM6IHRydWUsXG4gICAgICAgICAgICAgICAgfSkpXG4gICAgICAgICAgICAgICAgc2V0R2xvYmFsQ29uZmlnKHsgLi4uZ2V0R2xvYmFsQ29uZmlnKCksIGF1dG9VcGRhdGVzOiB0cnVlIH0pXG5cbiAgICAgICAgICAgICAgICB1cGRhdGVTZXR0aW5nc0ZvclNvdXJjZSgndXNlclNldHRpbmdzJywge1xuICAgICAgICAgICAgICAgICAgYXV0b1VwZGF0ZXNDaGFubmVsOiBjaGFubmVsIGFzICdsYXRlc3QnIHwgJ3N0YWJsZScsXG4gICAgICAgICAgICAgICAgICBtaW5pbXVtVmVyc2lvbjogdW5kZWZpbmVkLFxuICAgICAgICAgICAgICAgIH0pXG4gICAgICAgICAgICAgICAgc2V0U2V0dGluZ3NEYXRhKHByZXYgPT4gKHtcbiAgICAgICAgICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgICAgICAgICBhdXRvVXBkYXRlc0NoYW5uZWw6IGNoYW5uZWwgYXMgJ2xhdGVzdCcgfCAnc3RhYmxlJyxcbiAgICAgICAgICAgICAgICAgIG1pbmltdW1WZXJzaW9uOiB1bmRlZmluZWQsXG4gICAgICAgICAgICAgICAgfSkpXG4gICAgICAgICAgICAgICAgbG9nRXZlbnQoJ3Rlbmd1X2F1dG91cGRhdGVfZW5hYmxlZCcsIHtcbiAgICAgICAgICAgICAgICAgIGNoYW5uZWw6XG4gICAgICAgICAgICAgICAgICAgIGNoYW5uZWwgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgICB9KVxuICAgICAgICAgICAgICB9fVxuICAgICAgICAgICAgLz5cbiAgICAgICAgICApfVxuICAgICAgICA8L0RpYWxvZz5cbiAgICAgICkgOiBzaG93U3VibWVudSA9PT0gJ0NoYW5uZWxEb3duZ3JhZGUnID8gKFxuICAgICAgICA8Q2hhbm5lbERvd25ncmFkZURpYWxvZ1xuICAgICAgICAgIGN1cnJlbnRWZXJzaW9uPXtNQUNSTy5WRVJTSU9OfVxuICAgICAgICAgIG9uQ2hvaWNlPXsoY2hvaWNlOiBDaGFubmVsRG93bmdyYWRlQ2hvaWNlKSA9PiB7XG4gICAgICAgICAgICBzZXRTaG93U3VibWVudShudWxsKVxuICAgICAgICAgICAgc2V0VGFic0hpZGRlbihmYWxzZSlcblxuICAgICAgICAgICAgaWYgKGNob2ljZSA9PT0gJ2NhbmNlbCcpIHtcbiAgICAgICAgICAgICAgLy8gVXNlciBjYW5jZWxsZWQgLSBkb24ndCBjaGFuZ2UgYW55dGhpbmdcbiAgICAgICAgICAgICAgcmV0dXJuXG4gICAgICAgICAgICB9XG5cbiAgICAgICAgICAgIGlzRGlydHkuY3VycmVudCA9IHRydWVcbiAgICAgICAgICAgIC8vIFN3aXRjaCB0byBzdGFibGUgY2hhbm5lbFxuICAgICAgICAgICAgY29uc3QgbmV3U2V0dGluZ3M6IHtcbiAgICAgICAgICAgICAgYXV0b1VwZGF0ZXNDaGFubmVsOiAnc3RhYmxlJ1xuICAgICAgICAgICAgICBtaW5pbXVtVmVyc2lvbj86IHN0cmluZ1xuICAgICAgICAgICAgfSA9IHtcbiAgICAgICAgICAgICAgYXV0b1VwZGF0ZXNDaGFubmVsOiAnc3RhYmxlJyxcbiAgICAgICAgICAgIH1cblxuICAgICAgICAgICAgaWYgKGNob2ljZSA9PT0gJ3N0YXknKSB7XG4gICAgICAgICAgICAgIC8vIFVzZXIgd2FudHMgdG8gc3RheSBvbiBjdXJyZW50IHZlcnNpb24gdW50aWwgc3RhYmxlIGNhdGNoZXMgdXBcbiAgICAgICAgICAgICAgbmV3U2V0dGluZ3MubWluaW11bVZlcnNpb24gPSBNQUNSTy5WRVJTSU9OXG4gICAgICAgICAgICB9XG5cbiAgICAgICAgICAgIHVwZGF0ZVNldHRpbmdzRm9yU291cmNlKCd1c2VyU2V0dGluZ3MnLCBuZXdTZXR0aW5ncylcbiAgICAgICAgICAgIHNldFNldHRpbmdzRGF0YShwcmV2ID0+ICh7XG4gICAgICAgICAgICAgIC4uLnByZXYsXG4gICAgICAgICAgICAgIC4uLm5ld1NldHRpbmdzLFxuICAgICAgICAgICAgfSkpXG4gICAgICAgICAgICBsb2dFdmVudCgndGVuZ3VfYXV0b3VwZGF0ZV9jaGFubmVsX2NoYW5nZWQnLCB7XG4gICAgICAgICAgICAgIGNoYW5uZWw6XG4gICAgICAgICAgICAgICAgJ3N0YWJsZScgYXMgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgICAgICAgICAgICAgbWluaW11bV92ZXJzaW9uX3NldDogY2hvaWNlID09PSAnc3RheScsXG4gICAgICAgICAgICB9KVxuICAgICAgICAgIH19XG4gICAgICAgIC8+XG4gICAgICApIDogKFxuICAgICAgICA8Qm94XG4gICAgICAgICAgZmxleERpcmVjdGlvbj1cImNvbHVtblwiXG4gICAgICAgICAgZ2FwPXsxfVxuICAgICAgICAgIG1hcmdpblk9e2luc2lkZU1vZGFsID8gdW5kZWZpbmVkIDogMX1cbiAgICAgICAgPlxuICAgICAgICAgIDxTZWFyY2hCb3hcbiAgICAgICAgICAgIHF1ZXJ5PXtzZWFyY2hRdWVyeX1cbiAgICAgICAgICAgIGlzRm9jdXNlZD17aXNTZWFyY2hNb2RlICYmICFoZWFkZXJGb2N1c2VkfVxuICAgICAgICAgICAgaXNUZXJtaW5hbEZvY3VzZWQ9e2lzVGVybWluYWxGb2N1c2VkfVxuICAgICAgICAgICAgY3Vyc29yT2Zmc2V0PXtzZWFyY2hDdXJzb3JPZmZzZXR9XG4gICAgICAgICAgICBwbGFjZWhvbGRlcj1cIlNlYXJjaCBzZXR0aW5nc+KAplwiXG4gICAgICAgICAgLz5cbiAgICAgICAgICA8Qm94IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj5cbiAgICAgICAgICAgIHtmaWx0ZXJlZFNldHRpbmdzSXRlbXMubGVuZ3RoID09PSAwID8gKFxuICAgICAgICAgICAgICA8VGV4dCBkaW1Db2xvciBpdGFsaWM+XG4gICAgICAgICAgICAgICAgTm8gc2V0dGluZ3MgbWF0Y2ggJnF1b3Q7e3NlYXJjaFF1ZXJ5fSZxdW90O1xuICAgICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgICApIDogKFxuICAgICAgICAgICAgICA8PlxuICAgICAgICAgICAgICAgIHtzY3JvbGxPZmZzZXQgPiAwICYmIChcbiAgICAgICAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgICAgICAgICB7ZmlndXJlcy5hcnJvd1VwfSB7c2Nyb2xsT2Zmc2V0fSBtb3JlIGFib3ZlXG4gICAgICAgICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgICAgICAgKX1cbiAgICAgICAgICAgICAgICB7ZmlsdGVyZWRTZXR0aW5nc0l0ZW1zXG4gICAgICAgICAgICAgICAgICAuc2xpY2Uoc2Nyb2xsT2Zmc2V0LCBzY3JvbGxPZmZzZXQgKyBtYXhWaXNpYmxlKVxuICAgICAgICAgICAgICAgICAgLm1hcCgoc2V0dGluZywgaSkgPT4ge1xuICAgICAgICAgICAgICAgICAgICBjb25zdCBhY3R1YWxJbmRleCA9IHNjcm9sbE9mZnNldCArIGlcbiAgICAgICAgICAgICAgICAgICAgY29uc3QgaXNTZWxlY3RlZCA9XG4gICAgICAgICAgICAgICAgICAgICAgYWN0dWFsSW5kZXggPT09IHNlbGVjdGVkSW5kZXggJiZcbiAgICAgICAgICAgICAgICAgICAgICAhaGVhZGVyRm9jdXNlZCAmJlxuICAgICAgICAgICAgICAgICAgICAgICFpc1NlYXJjaE1vZGVcblxuICAgICAgICAgICAgICAgICAgICByZXR1cm4gKFxuICAgICAgICAgICAgICAgICAgICAgIDxSZWFjdC5GcmFnbWVudCBrZXk9e3NldHRpbmcuaWR9PlxuICAgICAgICAgICAgICAgICAgICAgICAgPEJveD5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgPEJveCB3aWR0aD17NDR9PlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIDxUZXh0IGNvbG9yPXtpc1NlbGVjdGVkID8gJ3N1Z2dlc3Rpb24nIDogdW5kZWZpbmVkfT5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHtpc1NlbGVjdGVkID8gZmlndXJlcy5wb2ludGVyIDogJyAnfXsnICd9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICB7c2V0dGluZy5sYWJlbH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgICAgICAgICAgICAgICAgIDwvQm94PlxuICAgICAgICAgICAgICAgICAgICAgICAgICA8Qm94IGtleT17aXNTZWxlY3RlZCA/ICdzZWxlY3RlZCcgOiAndW5zZWxlY3RlZCd9PlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIHtzZXR0aW5nLnR5cGUgPT09ICdib29sZWFuJyA/IChcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIDw+XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIDxUZXh0XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29sb3I9e2lzU2VsZWN0ZWQgPyAnc3VnZ2VzdGlvbicgOiB1bmRlZmluZWR9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgID5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB7c2V0dGluZy52YWx1ZS50b1N0cmluZygpfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHtzaG93VGhpbmtpbmdXYXJuaW5nICYmXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc2V0dGluZy5pZCA9PT0gJ3RoaW5raW5nRW5hYmxlZCcgJiYgKFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgPFRleHQgY29sb3I9XCJ3YXJuaW5nXCI+XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHsnICd9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIENoYW5naW5nIHRoaW5raW5nIG1vZGUgbWlkLWNvbnZlcnNhdGlvblxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB3aWxsIGluY3JlYXNlIGxhdGVuY3kgYW5kIG1heSByZWR1Y2VcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgcXVhbGl0eS5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICApfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgPC8+XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgKSA6IHNldHRpbmcuaWQgPT09ICd0aGVtZScgPyAoXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICA8VGV4dFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBjb2xvcj17aXNTZWxlY3RlZCA/ICdzdWdnZXN0aW9uJyA6IHVuZGVmaW5lZH1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgID5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAge1RIRU1FX0xBQkVMU1tzZXR0aW5nLnZhbHVlLnRvU3RyaW5nKCldID8/XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgc2V0dGluZy52YWx1ZS50b1N0cmluZygpfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICkgOiBzZXR0aW5nLmlkID09PSAnbm90aWZDaGFubmVsJyA/IChcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIDxUZXh0XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbG9yPXtpc1NlbGVjdGVkID8gJ3N1Z2dlc3Rpb24nIDogdW5kZWZpbmVkfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgPlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA8Tm90aWZDaGFubmVsTGFiZWxcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB2YWx1ZT17c2V0dGluZy52YWx1ZS50b1N0cmluZygpfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAvPlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICkgOiBzZXR0aW5nLmlkID09PSAnZGVmYXVsdFBlcm1pc3Npb25Nb2RlJyA/IChcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIDxUZXh0XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbG9yPXtpc1NlbGVjdGVkID8gJ3N1Z2dlc3Rpb24nIDogdW5kZWZpbmVkfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgPlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICB7cGVybWlzc2lvbk1vZGVUaXRsZShcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBzZXR0aW5nLnZhbHVlIGFzIFBlcm1pc3Npb25Nb2RlLFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICApfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICkgOiBzZXR0aW5nLmlkID09PSAnYXV0b1VwZGF0ZXNDaGFubmVsJyAmJlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgYXV0b1VwZGF0ZXJEaXNhYmxlZFJlYXNvbiA/IChcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA8VGV4dFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNvbG9yPXtpc1NlbGVjdGVkID8gJ3N1Z2dlc3Rpb24nIDogdW5kZWZpbmVkfVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA+XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgZGlzYWJsZWRcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAoXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAge2Zvcm1hdEF1dG9VcGRhdGVyRGlzYWJsZWRSZWFzb24oXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICBhdXRvVXBkYXRlckRpc2FibGVkUmVhc29uLFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICl9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgKVxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICA8L0JveD5cbiAgICAgICAgICAgICAgICAgICAgICAgICAgICApIDogKFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgPFRleHRcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgY29sb3I9e2lzU2VsZWN0ZWQgPyAnc3VnZ2VzdGlvbicgOiB1bmRlZmluZWR9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICA+XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgIHtzZXR0aW5nLnZhbHVlLnRvU3RyaW5nKCl9XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgKX1cbiAgICAgICAgICAgICAgICAgICAgICAgICAgPC9Cb3g+XG4gICAgICAgICAgICAgICAgICAgICAgICA8L0JveD5cbiAgICAgICAgICAgICAgICAgICAgICA8L1JlYWN0LkZyYWdtZW50PlxuICAgICAgICAgICAgICAgICAgICApXG4gICAgICAgICAgICAgICAgICB9KX1cbiAgICAgICAgICAgICAgICB7c2Nyb2xsT2Zmc2V0ICsgbWF4VmlzaWJsZSA8IGZpbHRlcmVkU2V0dGluZ3NJdGVtcy5sZW5ndGggJiYgKFxuICAgICAgICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+XG4gICAgICAgICAgICAgICAgICAgIHtmaWd1cmVzLmFycm93RG93bn17JyAnfVxuICAgICAgICAgICAgICAgICAgICB7ZmlsdGVyZWRTZXR0aW5nc0l0ZW1zLmxlbmd0aCAtIHNjcm9sbE9mZnNldCAtIG1heFZpc2libGV9eycgJ31cbiAgICAgICAgICAgICAgICAgICAgbW9yZSBiZWxvd1xuICAgICAgICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICAgICAgICl9XG4gICAgICAgICAgICAgIDwvPlxuICAgICAgICAgICAgKX1cbiAgICAgICAgICA8L0JveD5cbiAgICAgICAgICB7aGVhZGVyRm9jdXNlZCA/IChcbiAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgICA8QnlsaW5lPlxuICAgICAgICAgICAgICAgIDxLZXlib2FyZFNob3J0Y3V0SGludCBzaG9ydGN1dD1cIuKGkC/ihpIgdGFiXCIgYWN0aW9uPVwic3dpdGNoXCIgLz5cbiAgICAgICAgICAgICAgICA8S2V5Ym9hcmRTaG9ydGN1dEhpbnQgc2hvcnRjdXQ9XCLihpNcIiBhY3Rpb249XCJyZXR1cm5cIiAvPlxuICAgICAgICAgICAgICAgIDxDb25maWd1cmFibGVTaG9ydGN1dEhpbnRcbiAgICAgICAgICAgICAgICAgIGFjdGlvbj1cImNvbmZpcm06bm9cIlxuICAgICAgICAgICAgICAgICAgY29udGV4dD1cIlNldHRpbmdzXCJcbiAgICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiRXNjXCJcbiAgICAgICAgICAgICAgICAgIGRlc2NyaXB0aW9uPVwiY2xvc2VcIlxuICAgICAgICAgICAgICAgIC8+XG4gICAgICAgICAgICAgIDwvQnlsaW5lPlxuICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICkgOiBpc1NlYXJjaE1vZGUgPyAoXG4gICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgPEJ5bGluZT5cbiAgICAgICAgICAgICAgICA8VGV4dD5UeXBlIHRvIGZpbHRlcjwvVGV4dD5cbiAgICAgICAgICAgICAgICA8S2V5Ym9hcmRTaG9ydGN1dEhpbnQgc2hvcnRjdXQ9XCJFbnRlci/ihpNcIiBhY3Rpb249XCJzZWxlY3RcIiAvPlxuICAgICAgICAgICAgICAgIDxLZXlib2FyZFNob3J0Y3V0SGludCBzaG9ydGN1dD1cIuKGkVwiIGFjdGlvbj1cInRhYnNcIiAvPlxuICAgICAgICAgICAgICAgIDxDb25maWd1cmFibGVTaG9ydGN1dEhpbnRcbiAgICAgICAgICAgICAgICAgIGFjdGlvbj1cImNvbmZpcm06bm9cIlxuICAgICAgICAgICAgICAgICAgY29udGV4dD1cIlNldHRpbmdzXCJcbiAgICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiRXNjXCJcbiAgICAgICAgICAgICAgICAgIGRlc2NyaXB0aW9uPVwiY2xlYXJcIlxuICAgICAgICAgICAgICAgIC8+XG4gICAgICAgICAgICAgIDwvQnlsaW5lPlxuICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICkgOiAoXG4gICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgPEJ5bGluZT5cbiAgICAgICAgICAgICAgICA8Q29uZmlndXJhYmxlU2hvcnRjdXRIaW50XG4gICAgICAgICAgICAgICAgICBhY3Rpb249XCJzZWxlY3Q6YWNjZXB0XCJcbiAgICAgICAgICAgICAgICAgIGNvbnRleHQ9XCJTZXR0aW5nc1wiXG4gICAgICAgICAgICAgICAgICBmYWxsYmFjaz1cIlNwYWNlXCJcbiAgICAgICAgICAgICAgICAgIGRlc2NyaXB0aW9uPVwiY2hhbmdlXCJcbiAgICAgICAgICAgICAgICAvPlxuICAgICAgICAgICAgICAgIDxDb25maWd1cmFibGVTaG9ydGN1dEhpbnRcbiAgICAgICAgICAgICAgICAgIGFjdGlvbj1cInNldHRpbmdzOmNsb3NlXCJcbiAgICAgICAgICAgICAgICAgIGNvbnRleHQ9XCJTZXR0aW5nc1wiXG4gICAgICAgICAgICAgICAgICBmYWxsYmFjaz1cIkVudGVyXCJcbiAgICAgICAgICAgICAgICAgIGRlc2NyaXB0aW9uPVwic2F2ZVwiXG4gICAgICAgICAgICAgICAgLz5cbiAgICAgICAgICAgICAgICA8Q29uZmlndXJhYmxlU2hvcnRjdXRIaW50XG4gICAgICAgICAgICAgICAgICBhY3Rpb249XCJzZXR0aW5nczpzZWFyY2hcIlxuICAgICAgICAgICAgICAgICAgY29udGV4dD1cIlNldHRpbmdzXCJcbiAgICAgICAgICAgICAgICAgIGZhbGxiYWNrPVwiL1wiXG4gICAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbj1cInNlYXJjaFwiXG4gICAgICAgICAgICAgICAgLz5cbiAgICAgICAgICAgICAgICA8Q29uZmlndXJhYmxlU2hvcnRjdXRIaW50XG4gICAgICAgICAgICAgICAgICBhY3Rpb249XCJjb25maXJtOm5vXCJcbiAgICAgICAgICAgICAgICAgIGNvbnRleHQ9XCJTZXR0aW5nc1wiXG4gICAgICAgICAgICAgICAgICBmYWxsYmFjaz1cIkVzY1wiXG4gICAgICAgICAgICAgICAgICBkZXNjcmlwdGlvbj1cImNhbmNlbFwiXG4gICAgICAgICAgICAgICAgLz5cbiAgICAgICAgICAgICAgPC9CeWxpbmU+XG4gICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgKX1cbiAgICAgICAgPC9Cb3g+XG4gICAgICApfVxuICAgIDwvQm94PlxuICApXG59XG5cbmZ1bmN0aW9uIHRlYW1tYXRlTW9kZWxEaXNwbGF5U3RyaW5nKHZhbHVlOiBzdHJpbmcgfCBudWxsIHwgdW5kZWZpbmVkKTogc3RyaW5nIHtcbiAgaWYgKHZhbHVlID09PSB1bmRlZmluZWQpIHtcbiAgICByZXR1cm4gbW9kZWxEaXNwbGF5U3RyaW5nKGdldEhhcmRjb2RlZFRlYW1tYXRlTW9kZWxGYWxsYmFjaygpKVxuICB9XG4gIGlmICh2YWx1ZSA9PT0gbnVsbCkgcmV0dXJuIFwiRGVmYXVsdCAobGVhZGVyJ3MgbW9kZWwpXCJcbiAgcmV0dXJuIG1vZGVsRGlzcGxheVN0cmluZyh2YWx1ZSlcbn1cblxuY29uc3QgVEhFTUVfTEFCRUxTOiBSZWNvcmQ8c3RyaW5nLCBzdHJpbmc+ID0ge1xuICBhdXRvOiAnQXV0byAobWF0Y2ggdGVybWluYWwpJyxcbiAgZGFyazogJ0RhcmsgbW9kZScsXG4gIGxpZ2h0OiAnTGlnaHQgbW9kZScsXG4gICdkYXJrLWRhbHRvbml6ZWQnOiAnRGFyayBtb2RlIChjb2xvcmJsaW5kLWZyaWVuZGx5KScsXG4gICdsaWdodC1kYWx0b25pemVkJzogJ0xpZ2h0IG1vZGUgKGNvbG9yYmxpbmQtZnJpZW5kbHkpJyxcbiAgJ2RhcmstYW5zaSc6ICdEYXJrIG1vZGUgKEFOU0kgY29sb3JzIG9ubHkpJyxcbiAgJ2xpZ2h0LWFuc2knOiAnTGlnaHQgbW9kZSAoQU5TSSBjb2xvcnMgb25seSknLFxufVxuXG5mdW5jdGlvbiBOb3RpZkNoYW5uZWxMYWJlbCh7IHZhbHVlIH06IHsgdmFsdWU6IHN0cmluZyB9KTogUmVhY3QuUmVhY3ROb2RlIHtcbiAgc3dpdGNoICh2YWx1ZSkge1xuICAgIGNhc2UgJ2F1dG8nOlxuICAgICAgcmV0dXJuICdBdXRvJ1xuICAgIGNhc2UgJ2l0ZXJtMic6XG4gICAgICByZXR1cm4gKFxuICAgICAgICA8VGV4dD5cbiAgICAgICAgICBpVGVybTIgPFRleHQgZGltQ29sb3I+KE9TQyA5KTwvVGV4dD5cbiAgICAgICAgPC9UZXh0PlxuICAgICAgKVxuICAgIGNhc2UgJ3Rlcm1pbmFsX2JlbGwnOlxuICAgICAgcmV0dXJuIChcbiAgICAgICAgPFRleHQ+XG4gICAgICAgICAgVGVybWluYWwgQmVsbCA8VGV4dCBkaW1Db2xvcj4oXFxhKTwvVGV4dD5cbiAgICAgICAgPC9UZXh0PlxuICAgICAgKVxuICAgIGNhc2UgJ2tpdHR5JzpcbiAgICAgIHJldHVybiAoXG4gICAgICAgIDxUZXh0PlxuICAgICAgICAgIEtpdHR5IDxUZXh0IGRpbUNvbG9yPihPU0MgOTkpPC9UZXh0PlxuICAgICAgICA8L1RleHQ+XG4gICAgICApXG4gICAgY2FzZSAnZ2hvc3R0eSc6XG4gICAgICByZXR1cm4gKFxuICAgICAgICA8VGV4dD5cbiAgICAgICAgICBHaG9zdHR5IDxUZXh0IGRpbUNvbG9yPihPU0MgNzc3KTwvVGV4dD5cbiAgICAgICAgPC9UZXh0PlxuICAgICAgKVxuICAgIGNhc2UgJ2l0ZXJtMl93aXRoX2JlbGwnOlxuICAgICAgcmV0dXJuICdpVGVybTIgdy8gQmVsbCdcbiAgICBjYXNlICdub3RpZmljYXRpb25zX2Rpc2FibGVkJzpcbiAgICAgIHJldHVybiAnRGlzYWJsZWQnXG4gICAgZGVmYXVsdDpcbiAgICAgIHJldHVybiB2YWx1ZVxuICB9XG59XG4iXSwibWFwcGluZ3MiOiI7QUFBQTtBQUNBLFNBQVNBLE9BQU8sUUFBUSxZQUFZO0FBQ3BDLFNBQ0VDLEdBQUcsRUFDSEMsSUFBSSxFQUNKQyxRQUFRLEVBQ1JDLGVBQWUsRUFDZkMsZ0JBQWdCLFFBQ1gsY0FBYztBQUNyQixjQUFjQyxhQUFhLFFBQVEsb0NBQW9DO0FBQ3ZFLE9BQU8sS0FBS0MsS0FBSyxNQUFNLE9BQU87QUFDOUIsU0FBU0MsUUFBUSxFQUFFQyxXQUFXLFFBQVEsT0FBTztBQUM3QyxTQUNFQyxhQUFhLEVBQ2JDLGNBQWMsUUFDVCxvQ0FBb0M7QUFDM0MsT0FBT0MsT0FBTyxNQUFNLFNBQVM7QUFDN0IsU0FDRSxLQUFLQyxZQUFZLEVBQ2pCQyxnQkFBZ0IsRUFDaEJDLHVCQUF1QixFQUN2QixLQUFLQyxXQUFXLFFBQ1gsdUJBQXVCO0FBQzlCLFNBQVNDLHdCQUF3QixRQUFRLDZCQUE2QjtBQUN0RSxTQUNFQyxlQUFlLEVBQ2ZDLDRCQUE0QixFQUM1QkMsK0JBQStCLEVBQy9CQyx5QkFBeUIsUUFDcEIsdUJBQXVCO0FBQzlCLE9BQU9DLEtBQUssTUFBTSxPQUFPO0FBQ3pCLFNBQ0VDLG1CQUFtQixFQUNuQkMsd0JBQXdCLEVBQ3hCQyx3QkFBd0IsRUFDeEJDLHdCQUF3QixFQUN4QkMseUJBQXlCLEVBQ3pCQyxnQkFBZ0IsRUFDaEIsS0FBS0Msc0JBQXNCLEVBQzNCLEtBQUtDLGNBQWMsUUFDZCwyQ0FBMkM7QUFDbEQsU0FDRUMsdUJBQXVCLEVBQ3ZCQyx5QkFBeUIsRUFDekJDLHNCQUFzQixRQUNqQiw0Q0FBNEM7QUFDbkQsU0FBU0MsUUFBUSxRQUFRLG9CQUFvQjtBQUM3QyxTQUNFQyxRQUFRLEVBQ1IsS0FBS0MsMERBQTBELFFBQzFELGlDQUFpQztBQUN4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