import { c as _c } from "react/compiler-runtime";
import capitalize from 'lodash-es/capitalize.js';
import * as React from 'react';
import { useCallback, useMemo, useState } from 'react';
import { LOOM_PRODUCT_NAME } from 'src/constants/product.js';
import { useExitOnCtrlCDWithKeybindings } from 'src/hooks/useExitOnCtrlCDWithKeybindings.js';
import { type AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS, logEvent } from 'src/services/analytics/index.js';
import { FAST_MODE_MODEL_DISPLAY, isFastModeAvailable, isFastModeCooldown, isFastModeEnabled } from 'src/utils/fastMode.js';
import { Box, Text } from '../ink.js';
import { useKeybindings } from '../keybindings/useKeybinding.js';
import { useAppState, useSetAppState } from '../state/AppState.js';
import { convertEffortValueToLevel, type EffortLevel, getDefaultEffortForModel, modelSupportsEffort, modelSupportsMaxEffort, resolvePickerEffortPersistence, toPersistableEffort } from '../utils/effort.js';
import { getDefaultMainLoopModel, type ModelSetting, modelDisplayString, parseUserSpecifiedModel } from '../utils/model/model.js';
import { getModelOptions } from '../utils/model/modelOptions.js';
import { getSettingsForSource, updateSettingsForSource } from '../utils/settings/settings.js';
import { ConfigurableShortcutHint } from './ConfigurableShortcutHint.js';
import { Select } from './CustomSelect/index.js';
import { Byline } from './design-system/Byline.js';
import { KeyboardShortcutHint } from './design-system/KeyboardShortcutHint.js';
import { Pane } from './design-system/Pane.js';
import { effortLevelToSymbol } from './EffortIndicator.js';
export type Props = {
  initial: string | null;
  sessionModel?: ModelSetting;
  onSelect: (model: string | null, effort: EffortLevel | undefined) => void;
  onCancel?: () => void;
  isStandaloneCommand?: boolean;
  showFastModeNotice?: boolean;
  /** Overrides the dim header line below "Select model". */
  headerText?: string;
  /**
   * When true, skip writing effortLevel to userSettings on selection.
   * Used by the assistant installer wizard where the model choice is
   * project-scoped (written to the assistant's .claude/settings.json via
   * install.ts) and should not leak to the user's global ~/.loom/settings.
   */
  skipSettingsWrite?: boolean;
};
const NO_PREFERENCE = '__NO_PREFERENCE__';
export function ModelPicker(t0) {
  const $ = _c(82);
  const {
    initial,
    sessionModel,
    onSelect,
    onCancel,
    isStandaloneCommand,
    showFastModeNotice,
    headerText,
    skipSettingsWrite
  } = t0;
  const setAppState = useSetAppState();
  const exitState = useExitOnCtrlCDWithKeybindings();
  const initialValue = initial === null ? NO_PREFERENCE : initial;
  const [focusedValue, setFocusedValue] = useState(initialValue);
  const isFastMode = useAppState(_temp);
  const [hasToggledEffort, setHasToggledEffort] = useState(false);
  const effortValue = useAppState(_temp2);
  let t1;
  if ($[0] !== effortValue) {
    t1 = effortValue !== undefined ? convertEffortValueToLevel(effortValue) : undefined;
    $[0] = effortValue;
    $[1] = t1;
  } else {
    t1 = $[1];
  }
  const [effort, setEffort] = useState(t1);
  const t2 = isFastMode ?? false;
  let t3;
  if ($[2] !== t2) {
    t3 = getModelOptions(t2);
    $[2] = t2;
    $[3] = t3;
  } else {
    t3 = $[3];
  }
  const modelOptions = t3;
  let t4;
  bb0: {
    if (initial !== null && !modelOptions.some(opt => opt.value === initial)) {
      let t5;
      if ($[4] !== initial) {
        t5 = modelDisplayString(initial);
        $[4] = initial;
        $[5] = t5;
      } else {
        t5 = $[5];
      }
      let t6;
      if ($[6] !== initial || $[7] !== t5) {
        t6 = {
          value: initial,
          label: t5,
          description: "Current model"
        };
        $[6] = initial;
        $[7] = t5;
        $[8] = t6;
      } else {
        t6 = $[8];
      }
      let t7;
      if ($[9] !== modelOptions || $[10] !== t6) {
        t7 = [...modelOptions, t6];
        $[9] = modelOptions;
        $[10] = t6;
        $[11] = t7;
      } else {
        t7 = $[11];
      }
      t4 = t7;
      break bb0;
    }
    t4 = modelOptions;
  }
  const optionsWithInitial = t4;
  let t5;
  if ($[12] !== optionsWithInitial) {
    t5 = optionsWithInitial.map(_temp3);
    $[12] = optionsWithInitial;
    $[13] = t5;
  } else {
    t5 = $[13];
  }
  const selectOptions = t5;
  let t6;
  if ($[14] !== initialValue || $[15] !== selectOptions) {
    t6 = selectOptions.some(_ => _.value === initialValue) ? initialValue : selectOptions[0]?.value ?? undefined;
    $[14] = initialValue;
    $[15] = selectOptions;
    $[16] = t6;
  } else {
    t6 = $[16];
  }
  const initialFocusValue = t6;
  const visibleCount = Math.min(10, selectOptions.length);
  const hiddenCount = Math.max(0, selectOptions.length - visibleCount);
  let t7;
  if ($[17] !== focusedValue || $[18] !== selectOptions) {
    t7 = selectOptions.find(opt_1 => opt_1.value === focusedValue)?.label;
    $[17] = focusedValue;
    $[18] = selectOptions;
    $[19] = t7;
  } else {
    t7 = $[19];
  }
  const focusedModelName = t7;
  let focusedSupportsEffort;
  let t8;
  if ($[20] !== focusedValue) {
    const focusedModel = resolveOptionModel(focusedValue);
    focusedSupportsEffort = focusedModel ? modelSupportsEffort(focusedModel) : false;
    t8 = focusedModel ? modelSupportsMaxEffort(focusedModel) : false;
    $[20] = focusedValue;
    $[21] = focusedSupportsEffort;
    $[22] = t8;
  } else {
    focusedSupportsEffort = $[21];
    t8 = $[22];
  }
  const focusedSupportsMax = t8;
  let t9;
  if ($[23] !== focusedValue) {
    t9 = getDefaultEffortLevelForOption(focusedValue);
    $[23] = focusedValue;
    $[24] = t9;
  } else {
    t9 = $[24];
  }
  const focusedDefaultEffort = t9;
  const displayEffort = effort === "max" && !focusedSupportsMax ? "high" : effort;
  let t10;
  if ($[25] !== effortValue || $[26] !== hasToggledEffort) {
    t10 = value => {
      setFocusedValue(value);
      if (!hasToggledEffort && effortValue === undefined) {
        setEffort(getDefaultEffortLevelForOption(value));
      }
    };
    $[25] = effortValue;
    $[26] = hasToggledEffort;
    $[27] = t10;
  } else {
    t10 = $[27];
  }
  const handleFocus = t10;
  let t11;
  if ($[28] !== focusedDefaultEffort || $[29] !== focusedSupportsEffort || $[30] !== focusedSupportsMax) {
    t11 = direction => {
      if (!focusedSupportsEffort) {
        return;
      }
      setEffort(prev => cycleEffortLevel(prev ?? focusedDefaultEffort, direction, focusedSupportsMax));
      setHasToggledEffort(true);
    };
    $[28] = focusedDefaultEffort;
    $[29] = focusedSupportsEffort;
    $[30] = focusedSupportsMax;
    $[31] = t11;
  } else {
    t11 = $[31];
  }
  const handleCycleEffort = t11;
  let t12;
  if ($[32] !== handleCycleEffort) {
    t12 = {
      "modelPicker:decreaseEffort": () => handleCycleEffort("left"),
      "modelPicker:increaseEffort": () => handleCycleEffort("right")
    };
    $[32] = handleCycleEffort;
    $[33] = t12;
  } else {
    t12 = $[33];
  }
  let t13;
  if ($[34] === Symbol.for("react.memo_cache_sentinel")) {
    t13 = {
      context: "ModelPicker"
    };
    $[34] = t13;
  } else {
    t13 = $[34];
  }
  useKeybindings(t12, t13);
  let t14;
  if ($[35] !== effort || $[36] !== hasToggledEffort || $[37] !== onSelect || $[38] !== setAppState || $[39] !== skipSettingsWrite) {
    t14 = function handleSelect(value_0) {
      logEvent("tengu_model_command_menu_effort", {
        effort: effort as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
      });
      if (!skipSettingsWrite) {
        const effortLevel = resolvePickerEffortPersistence(effort, getDefaultEffortLevelForOption(value_0), getSettingsForSource("userSettings")?.effortLevel, hasToggledEffort);
        const persistable = toPersistableEffort(effortLevel);
        if (persistable !== undefined) {
          updateSettingsForSource("userSettings", {
            effortLevel: persistable
          });
        }
        setAppState(prev_0 => ({
          ...prev_0,
          effortValue: effortLevel
        }));
      }
      const selectedModel = resolveOptionModel(value_0);
      const selectedEffort = hasToggledEffort && selectedModel && modelSupportsEffort(selectedModel) ? effort : undefined;
      if (value_0 === NO_PREFERENCE) {
        onSelect(null, selectedEffort);
        return;
      }
      onSelect(value_0, selectedEffort);
    };
    $[35] = effort;
    $[36] = hasToggledEffort;
    $[37] = onSelect;
    $[38] = setAppState;
    $[39] = skipSettingsWrite;
    $[40] = t14;
  } else {
    t14 = $[40];
  }
  const handleSelect = t14;
  let t15;
  if ($[41] === Symbol.for("react.memo_cache_sentinel")) {
    t15 = <Text color="remember" bold={true}>Select model</Text>;
    $[41] = t15;
  } else {
    t15 = $[41];
  }
  const t16 = headerText ?? `Switch between models. Applies to this session and future ${LOOM_PRODUCT_NAME} sessions. For other/previous model names, specify with --model.`;
  let t17;
  if ($[42] !== t16) {
    t17 = <Text dimColor={true}>{t16}</Text>;
    $[42] = t16;
    $[43] = t17;
  } else {
    t17 = $[43];
  }
  let t18;
  if ($[44] !== sessionModel) {
    t18 = sessionModel && <Text dimColor={true}>Currently using {modelDisplayString(sessionModel)} for this session (set by plan mode). Selecting a model will undo this.</Text>;
    $[44] = sessionModel;
    $[45] = t18;
  } else {
    t18 = $[45];
  }
  let t19;
  if ($[46] !== t17 || $[47] !== t18) {
    t19 = <Box marginBottom={1} flexDirection="column">{t15}{t17}{t18}</Box>;
    $[46] = t17;
    $[47] = t18;
    $[48] = t19;
  } else {
    t19 = $[48];
  }
  const t20 = onCancel ?? _temp4;
  let t21;
  if ($[49] !== handleFocus || $[50] !== handleSelect || $[51] !== initialFocusValue || $[52] !== initialValue || $[53] !== selectOptions || $[54] !== t20 || $[55] !== visibleCount) {
    t21 = <Box flexDirection="column"><Select defaultValue={initialValue} defaultFocusValue={initialFocusValue} options={selectOptions} onChange={handleSelect} onFocus={handleFocus} onCancel={t20} visibleOptionCount={visibleCount} /></Box>;
    $[49] = handleFocus;
    $[50] = handleSelect;
    $[51] = initialFocusValue;
    $[52] = initialValue;
    $[53] = selectOptions;
    $[54] = t20;
    $[55] = visibleCount;
    $[56] = t21;
  } else {
    t21 = $[56];
  }
  let t22;
  if ($[57] !== hiddenCount) {
    t22 = hiddenCount > 0 && <Box paddingLeft={3}><Text dimColor={true}>and {hiddenCount} more…</Text></Box>;
    $[57] = hiddenCount;
    $[58] = t22;
  } else {
    t22 = $[58];
  }
  let t23;
  if ($[59] !== t21 || $[60] !== t22) {
    t23 = <Box flexDirection="column" marginBottom={1}>{t21}{t22}</Box>;
    $[59] = t21;
    $[60] = t22;
    $[61] = t23;
  } else {
    t23 = $[61];
  }
  let t24;
  if ($[62] !== displayEffort || $[63] !== focusedDefaultEffort || $[64] !== focusedModelName || $[65] !== focusedSupportsEffort) {
    t24 = <Box marginBottom={1} flexDirection="column">{focusedSupportsEffort ? <Text dimColor={true}><EffortLevelIndicator effort={displayEffort} />{" "}{capitalize(displayEffort)} effort{displayEffort === focusedDefaultEffort ? " (default)" : ""}{" "}<Text color="subtle">← → to adjust</Text></Text> : <Text color="subtle"><EffortLevelIndicator effort={undefined} /> Effort not supported{focusedModelName ? ` for ${focusedModelName}` : ""}</Text>}</Box>;
    $[62] = displayEffort;
    $[63] = focusedDefaultEffort;
    $[64] = focusedModelName;
    $[65] = focusedSupportsEffort;
    $[66] = t24;
  } else {
    t24 = $[66];
  }
  let t25;
  if ($[67] !== showFastModeNotice) {
    t25 = isFastModeEnabled() ? showFastModeNotice ? <Box marginBottom={1}><Text dimColor={true}>Fast mode is <Text bold={true}>ON</Text> and available with{" "}{FAST_MODE_MODEL_DISPLAY} only (/fast). Switching to other models turn off fast mode.</Text></Box> : isFastModeAvailable() && !isFastModeCooldown() ? <Box marginBottom={1}><Text dimColor={true}>Use <Text bold={true}>/fast</Text> to turn on Fast mode ({FAST_MODE_MODEL_DISPLAY} only).</Text></Box> : null : null;
    $[67] = showFastModeNotice;
    $[68] = t25;
  } else {
    t25 = $[68];
  }
  let t26;
  if ($[69] !== t19 || $[70] !== t23 || $[71] !== t24 || $[72] !== t25) {
    t26 = <Box flexDirection="column">{t19}{t23}{t24}{t25}</Box>;
    $[69] = t19;
    $[70] = t23;
    $[71] = t24;
    $[72] = t25;
    $[73] = t26;
  } else {
    t26 = $[73];
  }
  let t27;
  if ($[74] !== exitState || $[75] !== isStandaloneCommand) {
    t27 = isStandaloneCommand && <Text dimColor={true} italic={true}>{exitState.pending ? <>Press {exitState.keyName} again to exit</> : <Byline><KeyboardShortcutHint shortcut="Enter" action="confirm" /><ConfigurableShortcutHint action="select:cancel" context="Select" fallback="Esc" description="exit" /></Byline>}</Text>;
    $[74] = exitState;
    $[75] = isStandaloneCommand;
    $[76] = t27;
  } else {
    t27 = $[76];
  }
  let t28;
  if ($[77] !== t26 || $[78] !== t27) {
    t28 = <Box flexDirection="column">{t26}{t27}</Box>;
    $[77] = t26;
    $[78] = t27;
    $[79] = t28;
  } else {
    t28 = $[79];
  }
  const content = t28;
  if (!isStandaloneCommand) {
    return content;
  }
  let t29;
  if ($[80] !== content) {
    t29 = <Pane color="permission">{content}</Pane>;
    $[80] = content;
    $[81] = t29;
  } else {
    t29 = $[81];
  }
  return t29;
}
function _temp4() {}
function _temp3(opt_0) {
  return {
    ...opt_0,
    value: opt_0.value === null ? NO_PREFERENCE : opt_0.value
  };
}
function _temp2(s_0) {
  return s_0.effortValue;
}
function _temp(s) {
  return isFastModeEnabled() ? s.fastMode : false;
}
function resolveOptionModel(value?: string): string | undefined {
  if (!value) return undefined;
  return value === NO_PREFERENCE ? getDefaultMainLoopModel() : parseUserSpecifiedModel(value);
}
function EffortLevelIndicator(t0) {
  const $ = _c(5);
  const {
    effort
  } = t0;
  const t1 = effort ? "claude" : "subtle";
  const t2 = effort ?? "low";
  let t3;
  if ($[0] !== t2) {
    t3 = effortLevelToSymbol(t2);
    $[0] = t2;
    $[1] = t3;
  } else {
    t3 = $[1];
  }
  let t4;
  if ($[2] !== t1 || $[3] !== t3) {
    t4 = <Text color={t1}>{t3}</Text>;
    $[2] = t1;
    $[3] = t3;
    $[4] = t4;
  } else {
    t4 = $[4];
  }
  return t4;
}
function cycleEffortLevel(current: EffortLevel, direction: 'left' | 'right', includeMax: boolean): EffortLevel {
  const levels: EffortLevel[] = includeMax ? ['low', 'medium', 'high', 'max'] : ['low', 'medium', 'high'];
  // If the current level isn't in the cycle (e.g. 'max' after switching to a
  // non-Opus model), clamp to 'high'.
  const idx = levels.indexOf(current);
  const currentIndex = idx !== -1 ? idx : levels.indexOf('high');
  if (direction === 'right') {
    return levels[(currentIndex + 1) % levels.length]!;
  } else {
    return levels[(currentIndex - 1 + levels.length) % levels.length]!;
  }
}
function getDefaultEffortLevelForOption(value?: string): EffortLevel {
  const resolved = resolveOptionModel(value) ?? getDefaultMainLoopModel();
  const defaultValue = getDefaultEffortForModel(resolved);
  return defaultValue !== undefined ? convertEffortValueToLevel(defaultValue) : 'high';
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJjYXBpdGFsaXplIiwiUmVhY3QiLCJ1c2VDYWxsYmFjayIsInVzZU1lbW8iLCJ1c2VTdGF0ZSIsInVzZUV4aXRPbkN0cmxDRFdpdGhLZXliaW5kaW5ncyIsIkFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMiLCJsb2dFdmVudCIsIkZBU1RfTU9ERV9NT0RFTF9ESVNQTEFZIiwiaXNGYXN0TW9kZUF2YWlsYWJsZSIsImlzRmFzdE1vZGVDb29sZG93biIsImlzRmFzdE1vZGVFbmFibGVkIiwiQm94IiwiVGV4dCIsInVzZUtleWJpbmRpbmdzIiwidXNlQXBwU3RhdGUiLCJ1c2VTZXRBcHBTdGF0ZSIsImNvbnZlcnRFZmZvcnRWYWx1ZVRvTGV2ZWwiLCJFZmZvcnRMZXZlbCIsImdldERlZmF1bHRFZmZvcnRGb3JNb2RlbCIsIm1vZGVsU3VwcG9ydHNFZmZvcnQiLCJtb2RlbFN1cHBvcnRzTWF4RWZmb3J0IiwicmVzb2x2ZVBpY2tlckVmZm9ydFBlcnNpc3RlbmNlIiwidG9QZXJzaXN0YWJsZUVmZm9ydCIsImdldERlZmF1bHRNYWluTG9vcE1vZGVsIiwiTW9kZWxTZXR0aW5nIiwibW9kZWxEaXNwbGF5U3RyaW5nIiwicGFyc2VVc2VyU3BlY2lmaWVkTW9kZWwiLCJnZXRNb2RlbE9wdGlvbnMiLCJnZXRTZXR0aW5nc0ZvclNvdXJjZSIsInVwZGF0ZVNldHRpbmdzRm9yU291cmNlIiwiQ29uZmlndXJhYmxlU2hvcnRjdXRIaW50IiwiU2VsZWN0IiwiQnlsaW5lIiwiS2V5Ym9hcmRTaG9ydGN1dEhpbnQiLCJQYW5lIiwiZWZmb3J0TGV2ZWxUb1N5bWJvbCIsIlByb3BzIiwiaW5pdGlhbCIsInNlc3Npb25Nb2RlbCIsIm9uU2VsZWN0IiwibW9kZWwiLCJlZmZvcnQiLCJvbkNhbmNlbCIsImlzU3RhbmRhbG9uZUNvbW1hbmQiLCJzaG93RmFzdE1vZGVOb3RpY2UiLCJoZWFkZXJUZXh0Iiwic2tpcFNldHRpbmdzV3JpdGUiLCJOT19QUkVGRVJFTkNFIiwiTW9kZWxQaWNrZXIiLCJ0MCIsIiQiLCJfYyIsInNldEFwcFN0YXRlIiwiZXhpdFN0YXRlIiwiaW5pdGlhbFZhbHVlIiwiZm9jdXNlZFZhbHVlIiwic2V0Rm9jdXNlZFZhbHVlIiwiaXNGYXN0TW9kZSIsIl90ZW1wIiwiaGFzVG9nZ2xlZEVmZm9ydCIsInNldEhhc1RvZ2dsZWRFZmZvcnQiLCJlZmZvcnRWYWx1ZSIsIl90ZW1wMiIsInQxIiwidW5kZWZpbmVkIiwic2V0RWZmb3J0IiwidDIiLCJ0MyIsIm1vZGVsT3B0aW9ucyIsInQ0IiwiYmIwIiwic29tZSIsIm9wdCIsInZhbHVlIiwidDUiLCJ0NiIsImxhYmVsIiwiZGVzY3JpcHRpb24iLCJ0NyIsIm9wdGlvbnNXaXRoSW5pdGlhbCIsIm1hcCIsIl90ZW1wMyIsInNlbGVjdE9wdGlvbnMiLCJfIiwiaW5pdGlhbEZvY3VzVmFsdWUiLCJ2aXNpYmxlQ291bnQiLCJNYXRoIiwibWluIiwibGVuZ3RoIiwiaGlkZGVuQ291bnQiLCJtYXgiLCJmaW5kIiwib3B0XzEiLCJmb2N1c2VkTW9kZWxOYW1lIiwiZm9jdXNlZFN1cHBvcnRzRWZmb3J0IiwidDgiLCJmb2N1c2VkTW9kZWwiLCJyZXNvbHZlT3B0aW9uTW9kZWwiLCJmb2N1c2VkU3VwcG9ydHNNYXgiLCJ0OSIsImdldERlZmF1bHRFZmZvcnRMZXZlbEZvck9wdGlvbiIsImZvY3VzZWREZWZhdWx0RWZmb3J0IiwiZGlzcGxheUVmZm9ydCIsInQxMCIsImhhbmRsZUZvY3VzIiwidDExIiwiZGlyZWN0aW9uIiwicHJldiIsImN5Y2xlRWZmb3J0TGV2ZWwiLCJoYW5kbGVDeWNsZUVmZm9ydCIsInQxMiIsIm1vZGVsUGlja2VyOmRlY3JlYXNlRWZmb3J0IiwibW9kZWxQaWNrZXI6aW5jcmVhc2VFZmZvcnQiLCJ0MTMiLCJTeW1ib2wiLCJmb3IiLCJjb250ZXh0IiwidDE0IiwiaGFuZGxlU2VsZWN0IiwidmFsdWVfMCIsImVmZm9ydExldmVsIiwicGVyc2lzdGFibGUiLCJwcmV2XzAiLCJzZWxlY3RlZE1vZGVsIiwic2VsZWN0ZWRFZmZvcnQiLCJ0MTUiLCJ0MTYiLCJ0MTciLCJ0MTgiLCJ0MTkiLCJ0MjAiLCJfdGVtcDQiLCJ0MjEiLCJ0MjIiLCJ0MjMiLCJ0MjQiLCJ0MjUiLCJ0MjYiLCJ0MjciLCJwZW5kaW5nIiwia2V5TmFtZSIsInQyOCIsImNvbnRlbnQiLCJ0MjkiLCJvcHRfMCIsInNfMCIsInMiLCJmYXN0TW9kZSIsIkVmZm9ydExldmVsSW5kaWNhdG9yIiwiY3VycmVudCIsImluY2x1ZGVNYXgiLCJsZXZlbHMiLCJpZHgiLCJpbmRleE9mIiwiY3VycmVudEluZGV4IiwicmVzb2x2ZWQiLCJkZWZhdWx0VmFsdWUiXSwic291cmNlcyI6WyJNb2RlbFBpY2tlci50c3giXSwic291cmNlc0NvbnRlbnQiOlsiaW1wb3J0IGNhcGl0YWxpemUgZnJvbSAnbG9kYXNoLWVzL2NhcGl0YWxpemUuanMnXG5pbXBvcnQgKiBhcyBSZWFjdCBmcm9tICdyZWFjdCdcbmltcG9ydCB7IHVzZUNhbGxiYWNrLCB1c2VNZW1vLCB1c2VTdGF0ZSB9IGZyb20gJ3JlYWN0J1xuaW1wb3J0IHsgdXNlRXhpdE9uQ3RybENEV2l0aEtleWJpbmRpbmdzIH0gZnJvbSAnc3JjL2hvb2tzL3VzZUV4aXRPbkN0cmxDRFdpdGhLZXliaW5kaW5ncy5qcydcbmltcG9ydCB7XG4gIHR5cGUgQW5hbHl0aWNzTWV0YWRhdGFfSV9WRVJJRklFRF9USElTX0lTX05PVF9DT0RFX09SX0ZJTEVQQVRIUyxcbiAgbG9nRXZlbnQsXG59IGZyb20gJ3NyYy9zZXJ2aWNlcy9hbmFseXRpY3MvaW5kZXguanMnXG5pbXBvcnQge1xuICBGQVNUX01PREVfTU9ERUxfRElTUExBWSxcbiAgaXNGYXN0TW9kZUF2YWlsYWJsZSxcbiAgaXNGYXN0TW9kZUNvb2xkb3duLFxuICBpc0Zhc3RNb2RlRW5hYmxlZCxcbn0gZnJvbSAnc3JjL3V0aWxzL2Zhc3RNb2RlLmpzJ1xuaW1wb3J0IHsgQm94LCBUZXh0IH0gZnJvbSAnLi4vaW5rLmpzJ1xuaW1wb3J0IHsgdXNlS2V5YmluZGluZ3MgfSBmcm9tICcuLi9rZXliaW5kaW5ncy91c2VLZXliaW5kaW5nLmpzJ1xuaW1wb3J0IHsgdXNlQXBwU3RhdGUsIHVzZVNldEFwcFN0YXRlIH0gZnJvbSAnLi4vc3RhdGUvQXBwU3RhdGUuanMnXG5pbXBvcnQge1xuICBjb252ZXJ0RWZmb3J0VmFsdWVUb0xldmVsLFxuICB0eXBlIEVmZm9ydExldmVsLFxuICBnZXREZWZhdWx0RWZmb3J0Rm9yTW9kZWwsXG4gIG1vZGVsU3VwcG9ydHNFZmZvcnQsXG4gIG1vZGVsU3VwcG9ydHNNYXhFZmZvcnQsXG4gIHJlc29sdmVQaWNrZXJFZmZvcnRQZXJzaXN0ZW5jZSxcbiAgdG9QZXJzaXN0YWJsZUVmZm9ydCxcbn0gZnJvbSAnLi4vdXRpbHMvZWZmb3J0LmpzJ1xuaW1wb3J0IHtcbiAgZ2V0RGVmYXVsdE1haW5Mb29wTW9kZWwsXG4gIHR5cGUgTW9kZWxTZXR0aW5nLFxuICBtb2RlbERpc3BsYXlTdHJpbmcsXG4gIHBhcnNlVXNlclNwZWNpZmllZE1vZGVsLFxufSBmcm9tICcuLi91dGlscy9tb2RlbC9tb2RlbC5qcydcbmltcG9ydCB7IGdldE1vZGVsT3B0aW9ucyB9IGZyb20gJy4uL3V0aWxzL21vZGVsL21vZGVsT3B0aW9ucy5qcydcbmltcG9ydCB7XG4gIGdldFNldHRpbmdzRm9yU291cmNlLFxuICB1cGRhdGVTZXR0aW5nc0ZvclNvdXJjZSxcbn0gZnJvbSAnLi4vdXRpbHMvc2V0dGluZ3Mvc2V0dGluZ3MuanMnXG5pbXBvcnQgeyBDb25maWd1cmFibGVTaG9ydGN1dEhpbnQgfSBmcm9tICcuL0NvbmZpZ3VyYWJsZVNob3J0Y3V0SGludC5qcydcbmltcG9ydCB7IFNlbGVjdCB9IGZyb20gJy4vQ3VzdG9tU2VsZWN0L2luZGV4LmpzJ1xuaW1wb3J0IHsgQnlsaW5lIH0gZnJvbSAnLi9kZXNpZ24tc3lzdGVtL0J5bGluZS5qcydcbmltcG9ydCB7IEtleWJvYXJkU2hvcnRjdXRIaW50IH0gZnJvbSAnLi9kZXNpZ24tc3lzdGVtL0tleWJvYXJkU2hvcnRjdXRIaW50LmpzJ1xuaW1wb3J0IHsgUGFuZSB9IGZyb20gJy4vZGVzaWduLXN5c3RlbS9QYW5lLmpzJ1xuaW1wb3J0IHsgZWZmb3J0TGV2ZWxUb1N5bWJvbCB9IGZyb20gJy4vRWZmb3J0SW5kaWNhdG9yLmpzJ1xuXG5leHBvcnQgdHlwZSBQcm9wcyA9IHtcbiAgaW5pdGlhbDogc3RyaW5nIHwgbnVsbFxuICBzZXNzaW9uTW9kZWw/OiBNb2RlbFNldHRpbmdcbiAgb25TZWxlY3Q6IChtb2RlbDogc3RyaW5nIHwgbnVsbCwgZWZmb3J0OiBFZmZvcnRMZXZlbCB8IHVuZGVmaW5lZCkgPT4gdm9pZFxuICBvbkNhbmNlbD86ICgpID0+IHZvaWRcbiAgaXNTdGFuZGFsb25lQ29tbWFuZD86IGJvb2xlYW5cbiAgc2hvd0Zhc3RNb2RlTm90aWNlPzogYm9vbGVhblxuICAvKiogT3ZlcnJpZGVzIHRoZSBkaW0gaGVhZGVyIGxpbmUgYmVsb3cgXCJTZWxlY3QgbW9kZWxcIi4gKi9cbiAgaGVhZGVyVGV4dD86IHN0cmluZ1xuICAvKipcbiAgICogV2hlbiB0cnVlLCBza2lwIHdyaXRpbmcgZWZmb3J0TGV2ZWwgdG8gdXNlclNldHRpbmdzIG9uIHNlbGVjdGlvbi5cbiAgICogVXNlZCBieSB0aGUgYXNzaXN0YW50IGluc3RhbGxlciB3aXphcmQgd2hlcmUgdGhlIG1vZGVsIGNob2ljZSBpc1xuICAgKiBwcm9qZWN0LXNjb3BlZCAod3JpdHRlbiB0byB0aGUgYXNzaXN0YW50J3MgLmNsYXVkZS9zZXR0aW5ncy5qc29uIHZpYVxuICAgKiBpbnN0YWxsLnRzKSBhbmQgc2hvdWxkIG5vdCBsZWFrIHRvIHRoZSB1c2VyJ3MgZ2xvYmFsIH4vLmNsYXVkZS9zZXR0aW5ncy5cbiAgICovXG4gIHNraXBTZXR0aW5nc1dyaXRlPzogYm9vbGVhblxufVxuXG5jb25zdCBOT19QUkVGRVJFTkNFID0gJ19fTk9fUFJFRkVSRU5DRV9fJ1xuXG5leHBvcnQgZnVuY3Rpb24gTW9kZWxQaWNrZXIoe1xuICBpbml0aWFsLFxuICBzZXNzaW9uTW9kZWwsXG4gIG9uU2VsZWN0LFxuICBvbkNhbmNlbCxcbiAgaXNTdGFuZGFsb25lQ29tbWFuZCxcbiAgc2hvd0Zhc3RNb2RlTm90aWNlLFxuICBoZWFkZXJUZXh0LFxuICBza2lwU2V0dGluZ3NXcml0ZSxcbn06IFByb3BzKTogUmVhY3QuUmVhY3ROb2RlIHtcbiAgY29uc3Qgc2V0QXBwU3RhdGUgPSB1c2VTZXRBcHBTdGF0ZSgpXG4gIGNvbnN0IGV4aXRTdGF0ZSA9IHVzZUV4aXRPbkN0cmxDRFdpdGhLZXliaW5kaW5ncygpXG4gIGNvbnN0IG1heFZpc2libGUgPSAxMFxuXG4gIGNvbnN0IGluaXRpYWxWYWx1ZSA9IGluaXRpYWwgPT09IG51bGwgPyBOT19QUkVGRVJFTkNFIDogaW5pdGlhbFxuICBjb25zdCBbZm9jdXNlZFZhbHVlLCBzZXRGb2N1c2VkVmFsdWVdID0gdXNlU3RhdGU8c3RyaW5nIHwgdW5kZWZpbmVkPihcbiAgICBpbml0aWFsVmFsdWUsXG4gIClcblxuICBjb25zdCBpc0Zhc3RNb2RlID0gdXNlQXBwU3RhdGUocyA9PlxuICAgIGlzRmFzdE1vZGVFbmFibGVkKCkgPyBzLmZhc3RNb2RlIDogZmFsc2UsXG4gIClcblxuICBjb25zdCBbaGFzVG9nZ2xlZEVmZm9ydCwgc2V0SGFzVG9nZ2xlZEVmZm9ydF0gPSB1c2VTdGF0ZShmYWxzZSlcbiAgY29uc3QgZWZmb3J0VmFsdWUgPSB1c2VBcHBTdGF0ZShzID0+IHMuZWZmb3J0VmFsdWUpXG4gIGNvbnN0IFtlZmZvcnQsIHNldEVmZm9ydF0gPSB1c2VTdGF0ZTxFZmZvcnRMZXZlbCB8IHVuZGVmaW5lZD4oXG4gICAgZWZmb3J0VmFsdWUgIT09IHVuZGVmaW5lZFxuICAgICAgPyBjb252ZXJ0RWZmb3J0VmFsdWVUb0xldmVsKGVmZm9ydFZhbHVlKVxuICAgICAgOiB1bmRlZmluZWQsXG4gIClcblxuICAvLyBNZW1vaXplIGFsbCBkZXJpdmVkIHZhbHVlcyB0byBwcmV2ZW50IHJlLXJlbmRlcnNcbiAgY29uc3QgbW9kZWxPcHRpb25zID0gdXNlTWVtbyhcbiAgICAoKSA9PiBnZXRNb2RlbE9wdGlvbnMoaXNGYXN0TW9kZSA/PyBmYWxzZSksXG4gICAgW2lzRmFzdE1vZGVdLFxuICApXG5cbiAgLy8gRW5zdXJlIHRoZSBpbml0aWFsIHZhbHVlIGlzIGluIHRoZSBvcHRpb25zIGxpc3RcbiAgLy8gVGhpcyBoYW5kbGVzIGVkZ2UgY2FzZXMgd2hlcmUgdGhlIHVzZXIncyBjdXJyZW50IG1vZGVsIChlLmcuLCAnaGFpa3UnIGZvciAzUCB1c2VycylcbiAgLy8gaXMgbm90IGluIHRoZSBiYXNlIG9wdGlvbnMgYnV0IHNob3VsZCBzdGlsbCBiZSBzZWxlY3RhYmxlIGFuZCBzaG93biBhcyBzZWxlY3RlZFxuICBjb25zdCBvcHRpb25zV2l0aEluaXRpYWwgPSB1c2VNZW1vKCgpID0+IHtcbiAgICBpZiAoaW5pdGlhbCAhPT0gbnVsbCAmJiAhbW9kZWxPcHRpb25zLnNvbWUob3B0ID0+IG9wdC52YWx1ZSA9PT0gaW5pdGlhbCkpIHtcbiAgICAgIHJldHVybiBbXG4gICAgICAgIC4uLm1vZGVsT3B0aW9ucyxcbiAgICAgICAge1xuICAgICAgICAgIHZhbHVlOiBpbml0aWFsLFxuICAgICAgICAgIGxhYmVsOiBtb2RlbERpc3BsYXlTdHJpbmcoaW5pdGlhbCksXG4gICAgICAgICAgZGVzY3JpcHRpb246ICdDdXJyZW50IG1vZGVsJyxcbiAgICAgICAgfSxcbiAgICAgIF1cbiAgICB9XG4gICAgcmV0dXJuIG1vZGVsT3B0aW9uc1xuICB9LCBbbW9kZWxPcHRpb25zLCBpbml0aWFsXSlcblxuICBjb25zdCBzZWxlY3RPcHRpb25zID0gdXNlTWVtbyhcbiAgICAoKSA9PlxuICAgICAgb3B0aW9uc1dpdGhJbml0aWFsLm1hcChvcHQgPT4gKHtcbiAgICAgICAgLi4ub3B0LFxuICAgICAgICB2YWx1ZTogb3B0LnZhbHVlID09PSBudWxsID8gTk9fUFJFRkVSRU5DRSA6IG9wdC52YWx1ZSxcbiAgICAgIH0pKSxcbiAgICBbb3B0aW9uc1dpdGhJbml0aWFsXSxcbiAgKVxuICBjb25zdCBpbml0aWFsRm9jdXNWYWx1ZSA9IHVzZU1lbW8oXG4gICAgKCkgPT5cbiAgICAgIHNlbGVjdE9wdGlvbnMuc29tZShfID0+IF8udmFsdWUgPT09IGluaXRpYWxWYWx1ZSlcbiAgICAgICAgPyBpbml0aWFsVmFsdWVcbiAgICAgICAgOiAoc2VsZWN0T3B0aW9uc1swXT8udmFsdWUgPz8gdW5kZWZpbmVkKSxcbiAgICBbc2VsZWN0T3B0aW9ucywgaW5pdGlhbFZhbHVlXSxcbiAgKVxuICBjb25zdCB2aXNpYmxlQ291bnQgPSBNYXRoLm1pbihtYXhWaXNpYmxlLCBzZWxlY3RPcHRpb25zLmxlbmd0aClcbiAgY29uc3QgaGlkZGVuQ291bnQgPSBNYXRoLm1heCgwLCBzZWxlY3RPcHRpb25zLmxlbmd0aCAtIHZpc2libGVDb3VudClcblxuICBjb25zdCBmb2N1c2VkTW9kZWxOYW1lID0gc2VsZWN0T3B0aW9ucy5maW5kKFxuICAgIG9wdCA9PiBvcHQudmFsdWUgPT09IGZvY3VzZWRWYWx1ZSxcbiAgKT8ubGFiZWxcbiAgY29uc3QgZm9jdXNlZE1vZGVsID0gcmVzb2x2ZU9wdGlvbk1vZGVsKGZvY3VzZWRWYWx1ZSlcbiAgY29uc3QgZm9jdXNlZFN1cHBvcnRzRWZmb3J0ID0gZm9jdXNlZE1vZGVsXG4gICAgPyBtb2RlbFN1cHBvcnRzRWZmb3J0KGZvY3VzZWRNb2RlbClcbiAgICA6IGZhbHNlXG4gIGNvbnN0IGZvY3VzZWRTdXBwb3J0c01heCA9IGZvY3VzZWRNb2RlbFxuICAgID8gbW9kZWxTdXBwb3J0c01heEVmZm9ydChmb2N1c2VkTW9kZWwpXG4gICAgOiBmYWxzZVxuICBjb25zdCBmb2N1c2VkRGVmYXVsdEVmZm9ydCA9IGdldERlZmF1bHRFZmZvcnRMZXZlbEZvck9wdGlvbihmb2N1c2VkVmFsdWUpXG4gIC8vIENsYW1wIGRpc3BsYXkgd2hlbiAnbWF4JyBpcyBzZWxlY3RlZCBidXQgdGhlIGZvY3VzZWQgbW9kZWwgZG9lc24ndCBzdXBwb3J0IGl0LlxuICAvLyByZXNvbHZlQXBwbGllZEVmZm9ydCgpIGRvZXMgdGhlIHNhbWUgZG93bmdyYWRlIGF0IEFQSS1zZW5kIHRpbWUuXG4gIGNvbnN0IGRpc3BsYXlFZmZvcnQgPVxuICAgIGVmZm9ydCA9PT0gJ21heCcgJiYgIWZvY3VzZWRTdXBwb3J0c01heCA/ICdoaWdoJyA6IGVmZm9ydFxuXG4gIGNvbnN0IGhhbmRsZUZvY3VzID0gdXNlQ2FsbGJhY2soXG4gICAgKHZhbHVlOiBzdHJpbmcpID0+IHtcbiAgICAgIHNldEZvY3VzZWRWYWx1ZSh2YWx1ZSlcbiAgICAgIGlmICghaGFzVG9nZ2xlZEVmZm9ydCAmJiBlZmZvcnRWYWx1ZSA9PT0gdW5kZWZpbmVkKSB7XG4gICAgICAgIHNldEVmZm9ydChnZXREZWZhdWx0RWZmb3J0TGV2ZWxGb3JPcHRpb24odmFsdWUpKVxuICAgICAgfVxuICAgIH0sXG4gICAgW2hhc1RvZ2dsZWRFZmZvcnQsIGVmZm9ydFZhbHVlXSxcbiAgKVxuXG4gIC8vIEVmZm9ydCBsZXZlbCBjeWNsaW5nIGtleWJpbmRpbmdzXG4gIGNvbnN0IGhhbmRsZUN5Y2xlRWZmb3J0ID0gdXNlQ2FsbGJhY2soXG4gICAgKGRpcmVjdGlvbjogJ2xlZnQnIHwgJ3JpZ2h0JykgPT4ge1xuICAgICAgaWYgKCFmb2N1c2VkU3VwcG9ydHNFZmZvcnQpIHJldHVyblxuICAgICAgc2V0RWZmb3J0KHByZXYgPT5cbiAgICAgICAgY3ljbGVFZmZvcnRMZXZlbChcbiAgICAgICAgICBwcmV2ID8/IGZvY3VzZWREZWZhdWx0RWZmb3J0LFxuICAgICAgICAgIGRpcmVjdGlvbixcbiAgICAgICAgICBmb2N1c2VkU3VwcG9ydHNNYXgsXG4gICAgICAgICksXG4gICAgICApXG4gICAgICBzZXRIYXNUb2dnbGVkRWZmb3J0KHRydWUpXG4gICAgfSxcbiAgICBbZm9jdXNlZFN1cHBvcnRzRWZmb3J0LCBmb2N1c2VkU3VwcG9ydHNNYXgsIGZvY3VzZWREZWZhdWx0RWZmb3J0XSxcbiAgKVxuXG4gIHVzZUtleWJpbmRpbmdzKFxuICAgIHtcbiAgICAgICdtb2RlbFBpY2tlcjpkZWNyZWFzZUVmZm9ydCc6ICgpID0+IGhhbmRsZUN5Y2xlRWZmb3J0KCdsZWZ0JyksXG4gICAgICAnbW9kZWxQaWNrZXI6aW5jcmVhc2VFZmZvcnQnOiAoKSA9PiBoYW5kbGVDeWNsZUVmZm9ydCgncmlnaHQnKSxcbiAgICB9LFxuICAgIHsgY29udGV4dDogJ01vZGVsUGlja2VyJyB9LFxuICApXG5cbiAgZnVuY3Rpb24gaGFuZGxlU2VsZWN0KHZhbHVlOiBzdHJpbmcpOiB2b2lkIHtcbiAgICBsb2dFdmVudCgndGVuZ3VfbW9kZWxfY29tbWFuZF9tZW51X2VmZm9ydCcsIHtcbiAgICAgIGVmZm9ydDpcbiAgICAgICAgZWZmb3J0IGFzIEFuYWx5dGljc01ldGFkYXRhX0lfVkVSSUZJRURfVEhJU19JU19OT1RfQ09ERV9PUl9GSUxFUEFUSFMsXG4gICAgfSlcbiAgICBpZiAoIXNraXBTZXR0aW5nc1dyaXRlKSB7XG4gICAgICAvLyBQcmlvciBjb21lcyBmcm9tIHVzZXJTZXR0aW5ncyBvbiBkaXNrIOKAlCBOT1QgbWVyZ2VkIHNldHRpbmdzICh3aGljaFxuICAgICAgLy8gaW5jbHVkZXMgcHJvamVjdC9wb2xpY3kgbGF5ZXJzIHRoYXQgbXVzdCBub3QgbGVhayBpbnRvIHRoZSB1c2VyJ3NcbiAgICAgIC8vIGdsb2JhbCB+Ly5jbGF1ZGUvc2V0dGluZ3MuanNvbiksIGFuZCBOT1QgQXBwU3RhdGUuZWZmb3J0VmFsdWUgKHdoaWNoXG4gICAgICAvLyBpbmNsdWRlcyBzZXNzaW9uLWVwaGVtZXJhbCBzb3VyY2VzIGxpa2UgLS1lZmZvcnQgQ0xJIGZsYWcpLlxuICAgICAgLy8gU2VlIHJlc29sdmVQaWNrZXJFZmZvcnRQZXJzaXN0ZW5jZSBKU0RvYy5cbiAgICAgIGNvbnN0IGVmZm9ydExldmVsID0gcmVzb2x2ZVBpY2tlckVmZm9ydFBlcnNpc3RlbmNlKFxuICAgICAgICBlZmZvcnQsXG4gICAgICAgIGdldERlZmF1bHRFZmZvcnRMZXZlbEZvck9wdGlvbih2YWx1ZSksXG4gICAgICAgIGdldFNldHRpbmdzRm9yU291cmNlKCd1c2VyU2V0dGluZ3MnKT8uZWZmb3J0TGV2ZWwsXG4gICAgICAgIGhhc1RvZ2dsZWRFZmZvcnQsXG4gICAgICApXG4gICAgICBjb25zdCBwZXJzaXN0YWJsZSA9IHRvUGVyc2lzdGFibGVFZmZvcnQoZWZmb3J0TGV2ZWwpXG4gICAgICBpZiAocGVyc2lzdGFibGUgIT09IHVuZGVmaW5lZCkge1xuICAgICAgICB1cGRhdGVTZXR0aW5nc0ZvclNvdXJjZSgndXNlclNldHRpbmdzJywgeyBlZmZvcnRMZXZlbDogcGVyc2lzdGFibGUgfSlcbiAgICAgIH1cbiAgICAgIHNldEFwcFN0YXRlKHByZXYgPT4gKHsgLi4ucHJldiwgZWZmb3J0VmFsdWU6IGVmZm9ydExldmVsIH0pKVxuICAgIH1cblxuICAgIGNvbnN0IHNlbGVjdGVkTW9kZWwgPSByZXNvbHZlT3B0aW9uTW9kZWwodmFsdWUpXG4gICAgY29uc3Qgc2VsZWN0ZWRFZmZvcnQgPVxuICAgICAgaGFzVG9nZ2xlZEVmZm9ydCAmJiBzZWxlY3RlZE1vZGVsICYmIG1vZGVsU3VwcG9ydHNFZmZvcnQoc2VsZWN0ZWRNb2RlbClcbiAgICAgICAgPyBlZmZvcnRcbiAgICAgICAgOiB1bmRlZmluZWRcbiAgICBpZiAodmFsdWUgPT09IE5PX1BSRUZFUkVOQ0UpIHtcbiAgICAgIG9uU2VsZWN0KG51bGwsIHNlbGVjdGVkRWZmb3J0KVxuICAgICAgcmV0dXJuXG4gICAgfVxuICAgIG9uU2VsZWN0KHZhbHVlLCBzZWxlY3RlZEVmZm9ydClcbiAgfVxuXG4gIGNvbnN0IGNvbnRlbnQgPSAoXG4gICAgPEJveCBmbGV4RGlyZWN0aW9uPVwiY29sdW1uXCI+XG4gICAgICA8Qm94IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj5cbiAgICAgICAgPEJveCBtYXJnaW5Cb3R0b209ezF9IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj5cbiAgICAgICAgICA8VGV4dCBjb2xvcj1cInJlbWVtYmVyXCIgYm9sZD5cbiAgICAgICAgICAgIFNlbGVjdCBtb2RlbFxuICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgIHtoZWFkZXJUZXh0ID8/XG4gICAgICAgICAgICAgICdTd2l0Y2ggYmV0d2VlbiBtb2RlbHMuIEFwcGxpZXMgdG8gdGhpcyBzZXNzaW9uIGFuZCBmdXR1cmUgQ2xhdWRlIENvZGUgc2Vzc2lvbnMuIEZvciBvdGhlci9wcmV2aW91cyBtb2RlbCBuYW1lcywgc3BlY2lmeSB3aXRoIC0tbW9kZWwuJ31cbiAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAge3Nlc3Npb25Nb2RlbCAmJiAoXG4gICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgQ3VycmVudGx5IHVzaW5nIHttb2RlbERpc3BsYXlTdHJpbmcoc2Vzc2lvbk1vZGVsKX0gZm9yIHRoaXNcbiAgICAgICAgICAgICAgc2Vzc2lvbiAoc2V0IGJ5IHBsYW4gbW9kZSkuIFNlbGVjdGluZyBhIG1vZGVsIHdpbGwgdW5kbyB0aGlzLlxuICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICl9XG4gICAgICAgIDwvQm94PlxuXG4gICAgICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiIG1hcmdpbkJvdHRvbT17MX0+XG4gICAgICAgICAgPEJveCBmbGV4RGlyZWN0aW9uPVwiY29sdW1uXCI+XG4gICAgICAgICAgICA8U2VsZWN0XG4gICAgICAgICAgICAgIGRlZmF1bHRWYWx1ZT17aW5pdGlhbFZhbHVlfVxuICAgICAgICAgICAgICBkZWZhdWx0Rm9jdXNWYWx1ZT17aW5pdGlhbEZvY3VzVmFsdWV9XG4gICAgICAgICAgICAgIG9wdGlvbnM9e3NlbGVjdE9wdGlvbnN9XG4gICAgICAgICAgICAgIG9uQ2hhbmdlPXtoYW5kbGVTZWxlY3R9XG4gICAgICAgICAgICAgIG9uRm9jdXM9e2hhbmRsZUZvY3VzfVxuICAgICAgICAgICAgICBvbkNhbmNlbD17b25DYW5jZWwgPz8gKCgpID0+IHt9KX1cbiAgICAgICAgICAgICAgdmlzaWJsZU9wdGlvbkNvdW50PXt2aXNpYmxlQ291bnR9XG4gICAgICAgICAgICAvPlxuICAgICAgICAgIDwvQm94PlxuICAgICAgICAgIHtoaWRkZW5Db3VudCA+IDAgJiYgKFxuICAgICAgICAgICAgPEJveCBwYWRkaW5nTGVmdD17M30+XG4gICAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPmFuZCB7aGlkZGVuQ291bnR9IG1vcmXigKY8L1RleHQ+XG4gICAgICAgICAgICA8L0JveD5cbiAgICAgICAgICApfVxuICAgICAgICA8L0JveD5cblxuICAgICAgICA8Qm94IG1hcmdpbkJvdHRvbT17MX0gZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgIHtmb2N1c2VkU3VwcG9ydHNFZmZvcnQgPyAoXG4gICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgPEVmZm9ydExldmVsSW5kaWNhdG9yIGVmZm9ydD17ZGlzcGxheUVmZm9ydH0gLz57JyAnfVxuICAgICAgICAgICAgICB7Y2FwaXRhbGl6ZShkaXNwbGF5RWZmb3J0KX0gZWZmb3J0XG4gICAgICAgICAgICAgIHtkaXNwbGF5RWZmb3J0ID09PSBmb2N1c2VkRGVmYXVsdEVmZm9ydCA/IGAgKGRlZmF1bHQpYCA6IGBgfXsnICd9XG4gICAgICAgICAgICAgIDxUZXh0IGNvbG9yPVwic3VidGxlXCI+4oaQIOKGkiB0byBhZGp1c3Q8L1RleHQ+XG4gICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgKSA6IChcbiAgICAgICAgICAgIDxUZXh0IGNvbG9yPVwic3VidGxlXCI+XG4gICAgICAgICAgICAgIDxFZmZvcnRMZXZlbEluZGljYXRvciBlZmZvcnQ9e3VuZGVmaW5lZH0gLz4gRWZmb3J0IG5vdCBzdXBwb3J0ZWRcbiAgICAgICAgICAgICAge2ZvY3VzZWRNb2RlbE5hbWUgPyBgIGZvciAke2ZvY3VzZWRNb2RlbE5hbWV9YCA6ICcnfVxuICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICl9XG4gICAgICAgIDwvQm94PlxuXG4gICAgICAgIHtpc0Zhc3RNb2RlRW5hYmxlZCgpID8gKFxuICAgICAgICAgIHNob3dGYXN0TW9kZU5vdGljZSA/IChcbiAgICAgICAgICAgIDxCb3ggbWFyZ2luQm90dG9tPXsxfT5cbiAgICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+XG4gICAgICAgICAgICAgICAgRmFzdCBtb2RlIGlzIDxUZXh0IGJvbGQ+T048L1RleHQ+IGFuZCBhdmFpbGFibGUgd2l0aHsnICd9XG4gICAgICAgICAgICAgICAge0ZBU1RfTU9ERV9NT0RFTF9ESVNQTEFZfSBvbmx5ICgvZmFzdCkuIFN3aXRjaGluZyB0byBvdGhlclxuICAgICAgICAgICAgICAgIG1vZGVscyB0dXJuIG9mZiBmYXN0IG1vZGUuXG4gICAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICAgIDwvQm94PlxuICAgICAgICAgICkgOiBpc0Zhc3RNb2RlQXZhaWxhYmxlKCkgJiYgIWlzRmFzdE1vZGVDb29sZG93bigpID8gKFxuICAgICAgICAgICAgPEJveCBtYXJnaW5Cb3R0b209ezF9PlxuICAgICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgICBVc2UgPFRleHQgYm9sZD4vZmFzdDwvVGV4dD4gdG8gdHVybiBvbiBGYXN0IG1vZGUgKFxuICAgICAgICAgICAgICAgIHtGQVNUX01PREVfTU9ERUxfRElTUExBWX0gb25seSkuXG4gICAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICAgIDwvQm94PlxuICAgICAgICAgICkgOiBudWxsXG4gICAgICAgICkgOiBudWxsfVxuICAgICAgPC9Cb3g+XG5cbiAgICAgIHtpc1N0YW5kYWxvbmVDb21tYW5kICYmIChcbiAgICAgICAgPFRleHQgZGltQ29sb3IgaXRhbGljPlxuICAgICAgICAgIHtleGl0U3RhdGUucGVuZGluZyA/IChcbiAgICAgICAgICAgIDw+UHJlc3Mge2V4aXRTdGF0ZS5rZXlOYW1lfSBhZ2FpbiB0byBleGl0PC8+XG4gICAgICAgICAgKSA6IChcbiAgICAgICAgICAgIDxCeWxpbmU+XG4gICAgICAgICAgICAgIDxLZXlib2FyZFNob3J0Y3V0SGludCBzaG9ydGN1dD1cIkVudGVyXCIgYWN0aW9uPVwiY29uZmlybVwiIC8+XG4gICAgICAgICAgICAgIDxDb25maWd1cmFibGVTaG9ydGN1dEhpbnRcbiAgICAgICAgICAgICAgICBhY3Rpb249XCJzZWxlY3Q6Y2FuY2VsXCJcbiAgICAgICAgICAgICAgICBjb250ZXh0PVwiU2VsZWN0XCJcbiAgICAgICAgICAgICAgICBmYWxsYmFjaz1cIkVzY1wiXG4gICAgICAgICAgICAgICAgZGVzY3JpcHRpb249XCJleGl0XCJcbiAgICAgICAgICAgICAgLz5cbiAgICAgICAgICAgIDwvQnlsaW5lPlxuICAgICAgICAgICl9XG4gICAgICAgIDwvVGV4dD5cbiAgICAgICl9XG4gICAgPC9Cb3g+XG4gIClcblxuICBpZiAoIWlzU3RhbmRhbG9uZUNvbW1hbmQpIHtcbiAgICByZXR1cm4gY29udGVudFxuICB9XG5cbiAgcmV0dXJuIDxQYW5lIGNvbG9yPVwicGVybWlzc2lvblwiPntjb250ZW50fTwvUGFuZT5cbn1cblxuZnVuY3Rpb24gcmVzb2x2ZU9wdGlvbk1vZGVsKHZhbHVlPzogc3RyaW5nKTogc3RyaW5nIHwgdW5kZWZpbmVkIHtcbiAgaWYgKCF2YWx1ZSkgcmV0dXJuIHVuZGVmaW5lZFxuICByZXR1cm4gdmFsdWUgPT09IE5PX1BSRUZFUkVOQ0VcbiAgICA/IGdldERlZmF1bHRNYWluTG9vcE1vZGVsKClcbiAgICA6IHBhcnNlVXNlclNwZWNpZmllZE1vZGVsKHZhbHVlKVxufVxuXG5mdW5jdGlvbiBFZmZvcnRMZXZlbEluZGljYXRvcih7XG4gIGVmZm9ydCxcbn06IHtcbiAgZWZmb3J0PzogRWZmb3J0TGV2ZWxcbn0pOiBSZWFjdC5SZWFjdE5vZGUge1xuICByZXR1cm4gKFxuICAgIDxUZXh0IGNvbG9yPXtlZmZvcnQgPyAnY2xhdWRlJyA6ICdzdWJ0bGUnfT5cbiAgICAgIHtlZmZvcnRMZXZlbFRvU3ltYm9sKGVmZm9ydCA/PyAnbG93Jyl9XG4gICAgPC9UZXh0PlxuICApXG59XG5cbmZ1bmN0aW9uIGN5Y2xlRWZmb3J0TGV2ZWwoXG4gIGN1cnJlbnQ6IEVmZm9ydExldmVsLFxuICBkaXJlY3Rpb246ICdsZWZ0JyB8ICdyaWdodCcsXG4gIGluY2x1ZGVNYXg6IGJvb2xlYW4sXG4pOiBFZmZvcnRMZXZlbCB7XG4gIGNvbnN0IGxldmVsczogRWZmb3J0TGV2ZWxbXSA9IGluY2x1ZGVNYXhcbiAgICA/IFsnbG93JywgJ21lZGl1bScsICdoaWdoJywgJ21heCddXG4gICAgOiBbJ2xvdycsICdtZWRpdW0nLCAnaGlnaCddXG4gIC8vIElmIHRoZSBjdXJyZW50IGxldmVsIGlzbid0IGluIHRoZSBjeWNsZSAoZS5nLiAnbWF4JyBhZnRlciBzd2l0Y2hpbmcgdG8gYVxuICAvLyBub24tT3B1cyBtb2RlbCksIGNsYW1wIHRvICdoaWdoJy5cbiAgY29uc3QgaWR4ID0gbGV2ZWxzLmluZGV4T2YoY3VycmVudClcbiAgY29uc3QgY3VycmVudEluZGV4ID0gaWR4ICE9PSAtMSA/IGlkeCA6IGxldmVscy5pbmRleE9mKCdoaWdoJylcbiAgaWYgKGRpcmVjdGlvbiA9PT0gJ3JpZ2h0Jykge1xuICAgIHJldHVybiBsZXZlbHNbKGN1cnJlbnRJbmRleCArIDEpICUgbGV2ZWxzLmxlbmd0aF0hXG4gIH0gZWxzZSB7XG4gICAgcmV0dXJuIGxldmVsc1soY3VycmVudEluZGV4IC0gMSArIGxldmVscy5sZW5ndGgpICUgbGV2ZWxzLmxlbmd0aF0hXG4gIH1cbn1cblxuZnVuY3Rpb24gZ2V0RGVmYXVsdEVmZm9ydExldmVsRm9yT3B0aW9uKHZhbHVlPzogc3RyaW5nKTogRWZmb3J0TGV2ZWwge1xuICBjb25zdCByZXNvbHZlZCA9IHJlc29sdmVPcHRpb25Nb2RlbCh2YWx1ZSkgPz8gZ2V0RGVmYXVsdE1haW5Mb29wTW9kZWwoKVxuICBjb25zdCBkZWZhdWx0VmFsdWUgPSBnZXREZWZhdWx0RWZmb3J0Rm9yTW9kZWwocmVzb2x2ZWQpXG4gIHJldHVybiBkZWZhdWx0VmFsdWUgIT09IHVuZGVmaW5lZFxuICAgID8gY29udmVydEVmZm9ydFZhbHVlVG9MZXZlbChkZWZhdWx0VmFsdWUpXG4gICAgOiAnaGlnaCdcbn1cbiJdLCJtYXBwaW5ncyI6IjtBQUFBLE9BQU9BLFVBQVUsTUFBTSx5QkFBeUI7QUFDaEQsT0FBTyxLQUFLQyxLQUFLLE1BQU0sT0FBTztBQUM5QixTQUFTQyxXQUFXLEVBQUVDLE9BQU8sRUFBRUMsUUFBUSxRQUFRLE9BQU87QUFDdEQsU0FBU0MsOEJBQThCLFFBQVEsNkNBQTZDO0FBQzVGLFNBQ0UsS0FBS0MsMERBQTBELEVBQy9EQyxRQUFRLFFBQ0gsaUNBQWlDO0FBQ3hDLFNBQ0VDLHVCQUF1QixFQUN2QkMsbUJBQW1CLEVBQ25CQyxrQkFBa0IsRUFDbEJDLGlCQUFpQixRQUNaLHVCQUF1QjtBQUM5QixTQUFTQyxHQUFHLEVBQUVDLElBQUksUUFBUSxXQUFXO0FBQ3JDLFNBQVNDLGNBQWMsUUFBUSxpQ0FBaUM7QUFDaEUsU0FBU0MsV0FBVyxFQUFFQyxjQUFjLFFBQVEsc0JBQXNCO0FBQ2xFLFNBQ0VDLHlCQUF5QixFQUN6QixLQUFLQyxXQUFXLEVBQ2hCQyx3QkFBd0IsRUFDeEJDLG1CQUFtQixFQUNuQkMsc0JBQXNCLEVBQ3RCQyw4QkFBOEIsRUFDOUJDLG1CQUFtQixRQUNkLG9CQUFvQjtBQUMzQixTQUNFQyx1QkFBdUIsRUFDdkIsS0FBS0MsWUFBWSxFQUNqQkMsa0JBQWtCLEVBQ2xCQyx1QkFBdUIsUUFDbEIseUJBQXlCO0FBQ2hDLFNBQVNDLGVBQWUsUUFBUSxnQ0FBZ0M7QUFDaEUsU0FDRUMsb0JBQW9CLEVBQ3BCQyx1QkFBdUIsUUFDbEIsK0JBQStCO0FBQ3RDLFNBQVNDLHdCQUF3QixRQUFRLCtCQUErQjtBQUN4RSxTQUFTQyxNQUFNLFFBQVEseUJBQXlCO0FBQ2hELFNBQVNDLE1BQU0sUUFBUSwyQkFBMkI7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