import { c as _c } from "react/compiler-runtime";
// biome-ignore-all assist/source/organizeImports: ANT-ONLY import markers must not be reordered
import * as React from 'react';
import { Box, Text, color } from '../../ink.js';
import { useTerminalSize } from '../../hooks/useTerminalSize.js';
import { LOOM_PRODUCT_NAME } from '../../constants/product.js';
import { stringWidth } from '../../ink/stringWidth.js';
import { getLayoutMode, calculateLayoutDimensions, calculateOptimalLeftWidth, formatWelcomeMessage, truncatePath, getRecentActivitySync, getLogoDisplayData } from '../../utils/logoV2Utils.js';
import { truncate } from '../../utils/format.js';
import { getDisplayPath } from '../../utils/file.js';
import { Clawd } from './Clawd.js';
import { FeedColumn } from './FeedColumn.js';
import { createRecentActivityFeed, createProjectOnboardingFeed, createGuestPassesFeed } from './feedConfigs.js';
import { getGlobalConfig, saveGlobalConfig } from 'src/utils/config.js';
import { resolveThemeSetting } from 'src/utils/systemTheme.js';
import { getInitialSettings } from 'src/utils/settings/settings.js';
import { isDebugMode, isDebugToStdErr, getDebugLogPath } from 'src/utils/debug.js';
import { useEffect, useState } from 'react';
import { getSteps, shouldShowProjectOnboarding, incrementProjectOnboardingSeenCount } from '../../projectOnboardingState.js';
import { CondensedLogo } from './CondensedLogo.js';
import { OffscreenFreeze } from '../OffscreenFreeze.js';
import { getDumpPromptsPath } from 'src/services/api/dumpPrompts.js';
import { isEnvTruthy } from 'src/utils/envUtils.js';
import { getStartupPerfLogPath, isDetailedProfilingEnabled } from 'src/utils/startupProfiler.js';
import { EmergencyTip } from './EmergencyTip.js';
import { VoiceModeNotice } from './VoiceModeNotice.js';
import { Opus1mMergeNotice } from './Opus1mMergeNotice.js';
import { feature } from 'bun:bundle';

// Conditional require so ChannelsNotice.tsx tree-shakes when both flags are
// false. A module-scope helper component inside a feature() ternary does NOT
// tree-shake (docs/feature-gating.md); the require pattern eliminates the
// whole file. VoiceModeNotice uses the unsafe helper pattern but VOICE_MODE
// is external: true so it's moot there.
/* eslint-disable @typescript-eslint/no-require-imports */
const ChannelsNoticeModule = feature('KAIROS') || feature('KAIROS_CHANNELS') ? require('./ChannelsNotice.js') as typeof import('./ChannelsNotice.js') : null;
/* eslint-enable @typescript-eslint/no-require-imports */
import { SandboxManager } from 'src/utils/sandbox/sandbox-adapter.js';
import { useShowGuestPassesUpsell, incrementGuestPassesSeenCount } from './GuestPassesUpsell.js';
import { useShowOverageCreditUpsell, incrementOverageCreditUpsellSeenCount, createOverageCreditFeed } from './OverageCreditUpsell.js';
import { plural } from '../../utils/stringUtils.js';
import { useAppState } from '../../state/AppState.js';
import { getEffortSuffix } from '../../utils/effort.js';
import { useMainLoopModel } from '../../hooks/useMainLoopModel.js';
import { renderModelSetting } from '../../utils/model/model.js';
const LEFT_PANEL_MAX_WIDTH = 50;
export function LogoV2() {
  const $ = _c(94);
  const activities = getRecentActivitySync();
  const username = getGlobalConfig().oauthAccount?.displayName ?? "";
  const {
    columns
  } = useTerminalSize();
  let t0;
  if ($[0] === Symbol.for("react.memo_cache_sentinel")) {
    t0 = shouldShowProjectOnboarding();
    $[0] = t0;
  } else {
    t0 = $[0];
  }
  const showOnboarding = t0;
  let t1;
  if ($[1] === Symbol.for("react.memo_cache_sentinel")) {
    t1 = SandboxManager.isSandboxingEnabled();
    $[1] = t1;
  } else {
    t1 = $[1];
  }
  const showSandboxStatus = t1;
  const showGuestPassesUpsell = useShowGuestPassesUpsell();
  const showOverageCreditUpsell = useShowOverageCreditUpsell();
  const agent = useAppState(_temp);
  const effortValue = useAppState(_temp2);
  const config = getGlobalConfig();
  const [announcement] = useState(() => {
    const announcements = getInitialSettings().companyAnnouncements;
    if (!announcements || announcements.length === 0) {
      return;
    }
    return config.numStartups === 1 ? announcements[0] : announcements[Math.floor(Math.random() * announcements.length)];
  });
  let t2;
  if ($[2] === Symbol.for("react.memo_cache_sentinel")) {
    t2 = () => {
      const currentConfig = getGlobalConfig();
      if (currentConfig.lastReleaseNotesSeen === MACRO.VERSION) {
        return;
      }
      saveGlobalConfig(_temp3);
      if (showOnboarding) {
        incrementProjectOnboardingSeenCount();
      }
    };
    $[2] = t2;
  } else {
    t2 = $[2];
  }
  let t3;
  if ($[3] !== config) {
    t3 = [config, showOnboarding];
    $[3] = config;
    $[4] = t3;
  } else {
    t3 = $[4];
  }
  useEffect(t2, t3);
  let t4;
  if ($[5] === Symbol.for("react.memo_cache_sentinel")) {
    t4 = !showOnboarding && !isEnvTruthy(process.env.LOOM_FORCE_FULL_LOGO);
    $[5] = t4;
  } else {
    t4 = $[5];
  }
  const isCondensedMode = t4;
  let t5;
  let t6;
  if ($[6] !== showGuestPassesUpsell) {
    t5 = () => {
      if (showGuestPassesUpsell && !showOnboarding && !isCondensedMode) {
        incrementGuestPassesSeenCount();
      }
    };
    t6 = [showGuestPassesUpsell, showOnboarding, isCondensedMode];
    $[6] = showGuestPassesUpsell;
    $[7] = t5;
    $[8] = t6;
  } else {
    t5 = $[7];
    t6 = $[8];
  }
  useEffect(t5, t6);
  let t7;
  let t8;
  if ($[9] !== showGuestPassesUpsell || $[10] !== showOverageCreditUpsell) {
    t7 = () => {
      if (showOverageCreditUpsell && !showOnboarding && !showGuestPassesUpsell && !isCondensedMode) {
        incrementOverageCreditUpsellSeenCount();
      }
    };
    t8 = [showOverageCreditUpsell, showOnboarding, showGuestPassesUpsell, isCondensedMode];
    $[9] = showGuestPassesUpsell;
    $[10] = showOverageCreditUpsell;
    $[11] = t7;
    $[12] = t8;
  } else {
    t7 = $[11];
    t8 = $[12];
  }
  useEffect(t7, t8);
  const model = useMainLoopModel();
  const fullModelDisplayName = process.env.LOOM_ADE_NAME ?? renderModelSetting(model);
  const {
    version,
    cwd,
    billingType,
    agentName: agentNameFromSettings
  } = getLogoDisplayData();
  const agentName = agent ?? agentNameFromSettings;
  const effortSuffix = getEffortSuffix(model, effortValue);
  const t9 = fullModelDisplayName + effortSuffix;
  let t10;
  if ($[13] !== t9) {
    t10 = truncate(t9, LEFT_PANEL_MAX_WIDTH - 20);
    $[13] = t9;
    $[14] = t10;
  } else {
    t10 = $[14];
  }
  const modelDisplayName = t10;
  if (isCondensedMode) {
    let t11;
    let t12;
    let t13;
    let t14;
    let t15;
    let t16;
    let t17;
    if ($[15] === Symbol.for("react.memo_cache_sentinel")) {
      t11 = <CondensedLogo />;
      t12 = <VoiceModeNotice />;
      t13 = <Opus1mMergeNotice />;
      t14 = ChannelsNoticeModule && <ChannelsNoticeModule.ChannelsNotice />;
      t15 = isDebugMode() && <Box paddingLeft={2} flexDirection="column"><Text color="warning">Debug mode enabled</Text><Text dimColor={true}>Logging to: {isDebugToStdErr() ? "stderr" : getDebugLogPath()}</Text></Box>;
      t16 = <EmergencyTip />;
      t17 = process.env.LOOM_TMUX_SESSION && <Box paddingLeft={2} flexDirection="column"><Text dimColor={true}>tmux session: {process.env.LOOM_TMUX_SESSION}</Text><Text dimColor={true}>{process.env.LOOM_TMUX_PREFIX_CONFLICTS ? `Detach: ${process.env.LOOM_TMUX_PREFIX} ${process.env.LOOM_TMUX_PREFIX} d (press prefix twice - ${LOOM_PRODUCT_NAME} uses ${process.env.LOOM_TMUX_PREFIX})` : `Detach: ${process.env.LOOM_TMUX_PREFIX} d`}</Text></Box>;
      $[15] = t11;
      $[16] = t12;
      $[17] = t13;
      $[18] = t14;
      $[19] = t15;
      $[20] = t16;
      $[21] = t17;
    } else {
      t11 = $[15];
      t12 = $[16];
      t13 = $[17];
      t14 = $[18];
      t15 = $[19];
      t16 = $[20];
      t17 = $[21];
    }
    let t18;
    if ($[22] !== announcement || $[23] !== config) {
      t18 = announcement && <Box paddingLeft={2} flexDirection="column">{!process.env.IS_DEMO && config.oauthAccount?.organizationName && <Text dimColor={true}>Message from {config.oauthAccount.organizationName}:</Text>}<Text>{announcement}</Text></Box>;
      $[22] = announcement;
      $[23] = config;
      $[24] = t18;
    } else {
      t18 = $[24];
    }
    let t19;
    let t20;
    let t21;
    let t22;
    if ($[25] === Symbol.for("react.memo_cache_sentinel")) {
      t19 = false && !process.env.DEMO_VERSION && <Box paddingLeft={2} flexDirection="column"><Text dimColor={true}>Use /issue to report model behavior issues</Text></Box>;
      t20 = false && !process.env.DEMO_VERSION && <Box paddingLeft={2} flexDirection="column"><Text color="warning">[ANT-ONLY] Logs:</Text><Text dimColor={true}>API calls: {getDisplayPath(getDumpPromptsPath())}</Text><Text dimColor={true}>Debug logs: {getDisplayPath(getDebugLogPath())}</Text>{isDetailedProfilingEnabled() && <Text dimColor={true}>Startup Perf: {getDisplayPath(getStartupPerfLogPath())}</Text>}</Box>;
      t21 = false && <GateOverridesWarning />;
      t22 = false && <ExperimentEnrollmentNotice />;
      $[25] = t19;
      $[26] = t20;
      $[27] = t21;
      $[28] = t22;
    } else {
      t19 = $[25];
      t20 = $[26];
      t21 = $[27];
      t22 = $[28];
    }
    let t23;
    if ($[29] !== t18) {
      t23 = <>{t11}{t12}{t13}{t14}{t15}{t16}{t17}{t18}{t19}{t20}{t21}{t22}</>;
      $[29] = t18;
      $[30] = t23;
    } else {
      t23 = $[30];
    }
    return t23;
  }
  const layoutMode = getLayoutMode(columns);
  const userTheme = resolveThemeSetting(getGlobalConfig().theme);
  const borderTitle = ` ${color("claude", userTheme)(LOOM_PRODUCT_NAME)} ${color("inactive", userTheme)(`v${version}`)} `;
  const compactBorderTitle = color("claude", userTheme)(` ${LOOM_PRODUCT_NAME} `);
  if (layoutMode === "compact") {
    let welcomeMessage = formatWelcomeMessage(username);
    if (stringWidth(welcomeMessage) > columns - 4) {
      let t11;
      if ($[31] === Symbol.for("react.memo_cache_sentinel")) {
        t11 = formatWelcomeMessage(null);
        $[31] = t11;
      } else {
        t11 = $[31];
      }
      welcomeMessage = t11;
    }
    const cwdAvailableWidth = agentName ? columns - 4 - 1 - stringWidth(agentName) - 3 : columns - 4;
    const truncatedCwd = truncatePath(cwd, Math.max(cwdAvailableWidth, 10));
    let t11;
    if ($[32] !== compactBorderTitle) {
      t11 = {
        content: compactBorderTitle,
        position: "top",
        align: "start",
        offset: 1
      };
      $[32] = compactBorderTitle;
      $[33] = t11;
    } else {
      t11 = $[33];
    }
    let t12;
    if ($[34] === Symbol.for("react.memo_cache_sentinel")) {
      t12 = <Box marginY={1}><Clawd /></Box>;
      $[34] = t12;
    } else {
      t12 = $[34];
    }
    let t13;
    if ($[35] !== modelDisplayName) {
      t13 = <Text dimColor={true}>{modelDisplayName}</Text>;
      $[35] = modelDisplayName;
      $[36] = t13;
    } else {
      t13 = $[36];
    }
    let t14;
    let t15;
    let t16;
    if ($[37] === Symbol.for("react.memo_cache_sentinel")) {
      t14 = <VoiceModeNotice />;
      t15 = <Opus1mMergeNotice />;
      t16 = ChannelsNoticeModule && <ChannelsNoticeModule.ChannelsNotice />;
      $[37] = t14;
      $[38] = t15;
      $[39] = t16;
    } else {
      t14 = $[37];
      t15 = $[38];
      t16 = $[39];
    }
    let t17;
    if ($[40] !== showSandboxStatus) {
      t17 = showSandboxStatus && <Box marginTop={1} flexDirection="column"><Text color="warning">Your bash commands will be sandboxed. Disable with /sandbox.</Text></Box>;
      $[40] = showSandboxStatus;
      $[41] = t17;
    } else {
      t17 = $[41];
    }
    let t18;
    let t19;
    if ($[42] === Symbol.for("react.memo_cache_sentinel")) {
      t18 = false && <GateOverridesWarning />;
      t19 = false && <ExperimentEnrollmentNotice />;
      $[42] = t18;
      $[43] = t19;
    } else {
      t18 = $[42];
      t19 = $[43];
    }
    return <><OffscreenFreeze><Box flexDirection="column" borderStyle="round" borderColor="claude" borderText={t11} paddingX={1} paddingY={1} alignItems="center" width={columns}><Text bold={true}>{welcomeMessage}</Text>{t12}{t13}<Text dimColor={true}>{billingType}</Text><Text dimColor={true}>{agentName ? `@${agentName} · ${truncatedCwd}` : truncatedCwd}</Text></Box></OffscreenFreeze>{t14}{t15}{t16}{t17}{t18}{t19}</>;
  }
  const welcomeMessage_0 = formatWelcomeMessage(username);
  const modelLine = !process.env.IS_DEMO && config.oauthAccount?.organizationName ? `${modelDisplayName} · ${billingType} · ${config.oauthAccount.organizationName}` : `${modelDisplayName} · ${billingType}`;
  const cwdAvailableWidth_0 = agentName ? LEFT_PANEL_MAX_WIDTH - 1 - stringWidth(agentName) - 3 : LEFT_PANEL_MAX_WIDTH;
  const truncatedCwd_0 = truncatePath(cwd, Math.max(cwdAvailableWidth_0, 10));
  const cwdLine = agentName ? `@${agentName} · ${truncatedCwd_0}` : truncatedCwd_0;
  const optimalLeftWidth = calculateOptimalLeftWidth(welcomeMessage_0, cwdLine, modelLine);
  const {
    leftWidth,
    rightWidth
  } = calculateLayoutDimensions(columns, layoutMode, optimalLeftWidth);
  const T0 = OffscreenFreeze;
  const T1 = Box;
  const t11 = "column";
  const t12 = "round";
  const t13 = "claude";
  let t14;
  if ($[44] !== borderTitle) {
    t14 = {
      content: borderTitle,
      position: "top",
      align: "start",
      offset: 3
    };
    $[44] = borderTitle;
    $[45] = t14;
  } else {
    t14 = $[45];
  }
  const T2 = Box;
  const t15 = layoutMode === "horizontal" ? "row" : "column";
  const t16 = 1;
  const t17 = 1;
  let t18;
  if ($[46] !== welcomeMessage_0) {
    t18 = <Box marginTop={1}><Text bold={true}>{welcomeMessage_0}</Text></Box>;
    $[46] = welcomeMessage_0;
    $[47] = t18;
  } else {
    t18 = $[47];
  }
  let t19;
  if ($[48] === Symbol.for("react.memo_cache_sentinel")) {
    t19 = <Clawd />;
    $[48] = t19;
  } else {
    t19 = $[48];
  }
  let t20;
  if ($[49] !== modelLine) {
    t20 = <Text dimColor={true}>{modelLine}</Text>;
    $[49] = modelLine;
    $[50] = t20;
  } else {
    t20 = $[50];
  }
  let t21;
  if ($[51] !== cwdLine) {
    t21 = <Text dimColor={true}>{cwdLine}</Text>;
    $[51] = cwdLine;
    $[52] = t21;
  } else {
    t21 = $[52];
  }
  let t22;
  if ($[53] !== t20 || $[54] !== t21) {
    t22 = <Box flexDirection="column" alignItems="center">{t20}{t21}</Box>;
    $[53] = t20;
    $[54] = t21;
    $[55] = t22;
  } else {
    t22 = $[55];
  }
  let t23;
  if ($[56] !== leftWidth || $[57] !== t18 || $[58] !== t22) {
    t23 = <Box flexDirection="column" width={leftWidth} justifyContent="space-between" alignItems="center" minHeight={9}>{t18}{t19}{t22}</Box>;
    $[56] = leftWidth;
    $[57] = t18;
    $[58] = t22;
    $[59] = t23;
  } else {
    t23 = $[59];
  }
  let t24;
  if ($[60] !== layoutMode) {
    t24 = layoutMode === "horizontal" && <Box height="100%" borderStyle="single" borderColor="claude" borderDimColor={true} borderTop={false} borderBottom={false} borderLeft={false} />;
    $[60] = layoutMode;
    $[61] = t24;
  } else {
    t24 = $[61];
  }
  const t25 = layoutMode === "horizontal" && <FeedColumn feeds={showOnboarding ? [createProjectOnboardingFeed(getSteps()), createRecentActivityFeed(activities)] : showGuestPassesUpsell ? [createRecentActivityFeed(activities), createGuestPassesFeed()] : showOverageCreditUpsell ? [createRecentActivityFeed(activities), createOverageCreditFeed()] : [createRecentActivityFeed(activities)]} maxWidth={rightWidth} />;
  let t26;
  if ($[62] !== T2 || $[63] !== t15 || $[64] !== t23 || $[65] !== t24 || $[66] !== t25) {
    t26 = <T2 flexDirection={t15} paddingX={t16} gap={t17}>{t23}{t24}{t25}</T2>;
    $[62] = T2;
    $[63] = t15;
    $[64] = t23;
    $[65] = t24;
    $[66] = t25;
    $[67] = t26;
  } else {
    t26 = $[67];
  }
  let t27;
  if ($[68] !== T1 || $[69] !== t14 || $[70] !== t26) {
    t27 = <T1 flexDirection={t11} borderStyle={t12} borderColor={t13} borderText={t14}>{t26}</T1>;
    $[68] = T1;
    $[69] = t14;
    $[70] = t26;
    $[71] = t27;
  } else {
    t27 = $[71];
  }
  let t28;
  if ($[72] !== T0 || $[73] !== t27) {
    t28 = <T0>{t27}</T0>;
    $[72] = T0;
    $[73] = t27;
    $[74] = t28;
  } else {
    t28 = $[74];
  }
  let t29;
  let t30;
  let t31;
  let t32;
  let t33;
  let t34;
  if ($[75] === Symbol.for("react.memo_cache_sentinel")) {
    t29 = <VoiceModeNotice />;
    t30 = <Opus1mMergeNotice />;
    t31 = ChannelsNoticeModule && <ChannelsNoticeModule.ChannelsNotice />;
    t32 = isDebugMode() && <Box paddingLeft={2} flexDirection="column"><Text color="warning">Debug mode enabled</Text><Text dimColor={true}>Logging to: {isDebugToStdErr() ? "stderr" : getDebugLogPath()}</Text></Box>;
    t33 = <EmergencyTip />;
    t34 = process.env.LOOM_TMUX_SESSION && <Box paddingLeft={2} flexDirection="column"><Text dimColor={true}>tmux session: {process.env.LOOM_TMUX_SESSION}</Text><Text dimColor={true}>{process.env.LOOM_TMUX_PREFIX_CONFLICTS ? `Detach: ${process.env.LOOM_TMUX_PREFIX} ${process.env.LOOM_TMUX_PREFIX} d (press prefix twice - ${LOOM_PRODUCT_NAME} uses ${process.env.LOOM_TMUX_PREFIX})` : `Detach: ${process.env.LOOM_TMUX_PREFIX} d`}</Text></Box>;
    $[75] = t29;
    $[76] = t30;
    $[77] = t31;
    $[78] = t32;
    $[79] = t33;
    $[80] = t34;
  } else {
    t29 = $[75];
    t30 = $[76];
    t31 = $[77];
    t32 = $[78];
    t33 = $[79];
    t34 = $[80];
  }
  let t35;
  if ($[81] !== announcement || $[82] !== config) {
    t35 = announcement && <Box paddingLeft={2} flexDirection="column">{!process.env.IS_DEMO && config.oauthAccount?.organizationName && <Text dimColor={true}>Message from {config.oauthAccount.organizationName}:</Text>}<Text>{announcement}</Text></Box>;
    $[81] = announcement;
    $[82] = config;
    $[83] = t35;
  } else {
    t35 = $[83];
  }
  let t36;
  if ($[84] !== showSandboxStatus) {
    t36 = showSandboxStatus && <Box paddingLeft={2} flexDirection="column"><Text color="warning">Your bash commands will be sandboxed. Disable with /sandbox.</Text></Box>;
    $[84] = showSandboxStatus;
    $[85] = t36;
  } else {
    t36 = $[85];
  }
  let t37;
  let t38;
  let t39;
  let t40;
  if ($[86] === Symbol.for("react.memo_cache_sentinel")) {
    t37 = false && !process.env.DEMO_VERSION && <Box paddingLeft={2} flexDirection="column"><Text dimColor={true}>Use /issue to report model behavior issues</Text></Box>;
    t38 = false && !process.env.DEMO_VERSION && <Box paddingLeft={2} flexDirection="column"><Text color="warning">[ANT-ONLY] Logs:</Text><Text dimColor={true}>API calls: {getDisplayPath(getDumpPromptsPath())}</Text><Text dimColor={true}>Debug logs: {getDisplayPath(getDebugLogPath())}</Text>{isDetailedProfilingEnabled() && <Text dimColor={true}>Startup Perf: {getDisplayPath(getStartupPerfLogPath())}</Text>}</Box>;
    t39 = false && <GateOverridesWarning />;
    t40 = false && <ExperimentEnrollmentNotice />;
    $[86] = t37;
    $[87] = t38;
    $[88] = t39;
    $[89] = t40;
  } else {
    t37 = $[86];
    t38 = $[87];
    t39 = $[88];
    t40 = $[89];
  }
  let t41;
  if ($[90] !== t28 || $[91] !== t35 || $[92] !== t36) {
    t41 = <>{t28}{t29}{t30}{t31}{t32}{t33}{t34}{t35}{t36}{t37}{t38}{t39}{t40}</>;
    $[90] = t28;
    $[91] = t35;
    $[92] = t36;
    $[93] = t41;
  } else {
    t41 = $[93];
  }
  return t41;
}
function _temp3(current) {
  if (current.lastReleaseNotesSeen === MACRO.VERSION) {
    return current;
  }
  return {
    ...current,
    lastReleaseNotesSeen: MACRO.VERSION
  };
}
function _temp2(s_0) {
  return s_0.effortValue;
}
function _temp(s) {
  return s.agent;
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJSZWFjdCIsIkJveCIsIlRleHQiLCJjb2xvciIsInVzZVRlcm1pbmFsU2l6ZSIsInN0cmluZ1dpZHRoIiwiZ2V0TGF5b3V0TW9kZSIsImNhbGN1bGF0ZUxheW91dERpbWVuc2lvbnMiLCJjYWxjdWxhdGVPcHRpbWFsTGVmdFdpZHRoIiwiZm9ybWF0V2VsY29tZU1lc3NhZ2UiLCJ0cnVuY2F0ZVBhdGgiLCJnZXRSZWNlbnRBY3Rpdml0eVN5bmMiLCJnZXRSZWNlbnRSZWxlYXNlTm90ZXNTeW5jIiwiZ2V0TG9nb0Rpc3BsYXlEYXRhIiwidHJ1bmNhdGUiLCJnZXREaXNwbGF5UGF0aCIsIkNsYXdkIiwiRmVlZENvbHVtbiIsImNyZWF0ZVJlY2VudEFjdGl2aXR5RmVlZCIsImNyZWF0ZVdoYXRzTmV3RmVlZCIsImNyZWF0ZVByb2plY3RPbmJvYXJkaW5nRmVlZCIsImNyZWF0ZUd1ZXN0UGFzc2VzRmVlZCIsImdldEdsb2JhbENvbmZpZyIsInNhdmVHbG9iYWxDb25maWciLCJyZXNvbHZlVGhlbWVTZXR0aW5nIiwiZ2V0SW5pdGlhbFNldHRpbmdzIiwiaXNEZWJ1Z01vZGUiLCJpc0RlYnVnVG9TdGRFcnIiLCJnZXREZWJ1Z0xvZ1BhdGgiLCJ1c2VFZmZlY3QiLCJ1c2VTdGF0ZSIsImdldFN0ZXBzIiwic2hvdWxkU2hvd1Byb2plY3RPbmJvYXJkaW5nIiwiaW5jcmVtZW50UHJvamVjdE9uYm9hcmRpbmdTZWVuQ291bnQiLCJDb25kZW5zZWRMb2dvIiwiT2Zmc2NyZWVuRnJlZXplIiwiY2hlY2tGb3JSZWxlYXNlTm90ZXNTeW5jIiwiZ2V0RHVtcFByb21wdHNQYXRoIiwiaXNFbnZUcnV0aHkiLCJnZXRTdGFydHVwUGVyZkxvZ1BhdGgiLCJpc0RldGFpbGVkUHJvZmlsaW5nRW5hYmxlZCIsIkVtZXJnZW5jeVRpcCIsIlZvaWNlTW9kZU5vdGljZSIsIk9wdXMxbU1lcmdlTm90aWNlIiwiZmVhdHVyZSIsIkNoYW5uZWxzTm90aWNlTW9kdWxlIiwicmVxdWlyZSIsIlNhbmRib3hNYW5hZ2VyIiwidXNlU2hvd0d1ZXN0UGFzc2VzVXBzZWxsIiwiaW5jcmVtZW50R3Vlc3RQYXNzZXNTZWVuQ291bnQiLCJ1c2VTaG93T3ZlcmFnZUNyZWRpdFVwc2VsbCIsImluY3JlbWVudE92ZXJhZ2VDcmVkaXRVcHNlbGxTZWVuQ291bnQiLCJjcmVhdGVPdmVyYWdlQ3JlZGl0RmVlZCIsInBsdXJhbCIsInVzZUFwcFN0YXRlIiwiZ2V0RWZmb3J0U3VmZml4IiwidXNlTWFpbkxvb3BNb2RlbCIsInJlbmRlck1vZGVsU2V0dGluZyIsIkxFRlRfUEFORUxfTUFYX1dJRFRIIiwiTG9nb1YyIiwiJCIsIl9jIiwiYWN0aXZpdGllcyIsInVzZXJuYW1lIiwib2F1dGhBY2NvdW50IiwiZGlzcGxheU5hbWUiLCJjb2x1bW5zIiwidDAiLCJTeW1ib2wiLCJmb3IiLCJzaG93T25ib2FyZGluZyIsInQxIiwiaXNTYW5kYm94aW5nRW5hYmxlZCIsInNob3dTYW5kYm94U3RhdHVzIiwic2hvd0d1ZXN0UGFzc2VzVXBzZWxsIiwic2hvd092ZXJhZ2VDcmVkaXRVcHNlbGwiLCJhZ2VudCIsIl90ZW1wIiwiZWZmb3J0VmFsdWUiLCJfdGVtcDIiLCJjb25maWciLCJjaGFuZ2Vsb2ciLCJhbm5vdW5jZW1lbnQiLCJhbm5vdW5jZW1lbnRzIiwiY29tcGFueUFubm91bmNlbWVudHMiLCJsZW5ndGgiLCJudW1TdGFydHVwcyIsIk1hdGgiLCJmbG9vciIsInJhbmRvbSIsImhhc1JlbGVhc2VOb3RlcyIsImxhc3RSZWxlYXNlTm90ZXNTZWVuIiwidDIiLCJjdXJyZW50Q29uZmlnIiwiTUFDUk8iLCJWRVJTSU9OIiwiX3RlbXAzIiwidDMiLCJ0NCIsInByb2Nlc3MiLCJlbnYiLCJDTEFVREVfQ09ERV9GT1JDRV9GVUxMX0xPR08iLCJpc0NvbmRlbnNlZE1vZGUiLCJ0NSIsInQ2IiwidDciLCJ0OCIsIm1vZGVsIiwiZnVsbE1vZGVsRGlzcGxheU5hbWUiLCJ2ZXJzaW9uIiwiY3dkIiwiYmlsbGluZ1R5cGUiLCJhZ2VudE5hbWUiLCJhZ2VudE5hbWVGcm9tU2V0dGluZ3MiLCJlZmZvcnRTdWZmaXgiLCJ0OSIsInQxMCIsIm1vZGVsRGlzcGxheU5hbWUiLCJ0MTEiLCJ0MTIiLCJ0MTMiLCJ0MTQiLCJ0MTUiLCJ0MTYiLCJ0MTciLCJDTEFVREVfQ09ERV9UTVVYX1NFU1NJT04iLCJDTEFVREVfQ09ERV9UTVVYX1BSRUZJWF9DT05GTElDVFMiLCJDTEFVREVfQ09ERV9UTVVYX1BSRUZJWCIsInQxOCIsIklTX0RFTU8iLCJvcmdhbml6YXRpb25OYW1lIiwidDE5IiwidDIwIiwidDIxIiwidDIyIiwiREVNT19WRVJTSU9OIiwidDIzIiwibGF5b3V0TW9kZSIsInVzZXJUaGVtZSIsInRoZW1lIiwiYm9yZGVyVGl0bGUiLCJjb21wYWN0Qm9yZGVyVGl0bGUiLCJ3ZWxjb21lTWVzc2FnZSIsImN3ZEF2YWlsYWJsZVdpZHRoIiwidHJ1bmNhdGVkQ3dkIiwibWF4IiwiY29udGVudCIsInBvc2l0aW9uIiwiYWxpZ24iLCJvZmZzZXQiLCJ3ZWxjb21lTWVzc2FnZV8wIiwibW9kZWxMaW5lIiwiY3dkQXZhaWxhYmxlV2lkdGhfMCIsInRydW5jYXRlZEN3ZF8wIiwiY3dkTGluZSIsIm9wdGltYWxMZWZ0V2lkdGgiLCJsZWZ0V2lkdGgiLCJyaWdodFdpZHRoIiwiVDAiLCJUMSIsIlQyIiwidDI0IiwidDI1IiwidDI2IiwidDI3IiwidDI4IiwidDI5IiwidDMwIiwidDMxIiwidDMyIiwidDMzIiwidDM0IiwidDM1IiwidDM2IiwidDM3IiwidDM4IiwidDM5IiwidDQwIiwidDQxIiwiY3VycmVudCIsInNfMCIsInMiXSwic291cmNlcyI6WyJMb2dvVjIudHN4Il0sInNvdXJjZXNDb250ZW50IjpbImltcG9ydCB7IExPT01fUFJPRFVDVF9OQU1FIH0gZnJvbSAnLi4vLi4vY29uc3RhbnRzL3Byb2R1Y3QuanMnXG4vLyBiaW9tZS1pZ25vcmUtYWxsIGFzc2lzdC9zb3VyY2Uvb3JnYW5pemVJbXBvcnRzOiBBTlQtT05MWSBpbXBvcnQgbWFya2VycyBtdXN0IG5vdCBiZSByZW9yZGVyZWRcbmltcG9ydCAqIGFzIFJlYWN0IGZyb20gJ3JlYWN0J1xuaW1wb3J0IHsgQm94LCBUZXh0LCBjb2xvciB9IGZyb20gJy4uLy4uL2luay5qcydcbmltcG9ydCB7IHVzZVRlcm1pbmFsU2l6ZSB9IGZyb20gJy4uLy4uL2hvb2tzL3VzZVRlcm1pbmFsU2l6ZS5qcydcbmltcG9ydCB7IHN0cmluZ1dpZHRoIH0gZnJvbSAnLi4vLi4vaW5rL3N0cmluZ1dpZHRoLmpzJ1xuaW1wb3J0IHtcbiAgZ2V0TGF5b3V0TW9kZSxcbiAgY2FsY3VsYXRlTGF5b3V0RGltZW5zaW9ucyxcbiAgY2FsY3VsYXRlT3B0aW1hbExlZnRXaWR0aCxcbiAgZm9ybWF0V2VsY29tZU1lc3NhZ2UsXG4gIHRydW5jYXRlUGF0aCxcbiAgZ2V0UmVjZW50QWN0aXZpdHlTeW5jLFxuICBnZXRSZWNlbnRSZWxlYXNlTm90ZXNTeW5jLFxuICBnZXRMb2dvRGlzcGxheURhdGEsXG59IGZyb20gJy4uLy4uL3V0aWxzL2xvZ29WMlV0aWxzLmpzJ1xuaW1wb3J0IHsgdHJ1bmNhdGUgfSBmcm9tICcuLi8uLi91dGlscy9mb3JtYXQuanMnXG5pbXBvcnQgeyBnZXREaXNwbGF5UGF0aCB9IGZyb20gJy4uLy4uL3V0aWxzL2ZpbGUuanMnXG5pbXBvcnQgeyBDbGF3ZCB9IGZyb20gJy4vQ2xhd2QuanMnXG5pbXBvcnQgeyBGZWVkQ29sdW1uIH0gZnJvbSAnLi9GZWVkQ29sdW1uLmpzJ1xuaW1wb3J0IHtcbiAgY3JlYXRlUmVjZW50QWN0aXZpdHlGZWVkLFxuICBjcmVhdGVXaGF0c05ld0ZlZWQsXG4gIGNyZWF0ZVByb2plY3RPbmJvYXJkaW5nRmVlZCxcbiAgY3JlYXRlR3Vlc3RQYXNzZXNGZWVkLFxufSBmcm9tICcuL2ZlZWRDb25maWdzLmpzJ1xuaW1wb3J0IHsgZ2V0R2xvYmFsQ29uZmlnLCBzYXZlR2xvYmFsQ29uZmlnIH0gZnJvbSAnc3JjL3V0aWxzL2NvbmZpZy5qcydcbmltcG9ydCB7IHJlc29sdmVUaGVtZVNldHRpbmcgfSBmcm9tICdzcmMvdXRpbHMvc3lzdGVtVGhlbWUuanMnXG5pbXBvcnQgeyBnZXRJbml0aWFsU2V0dGluZ3MgfSBmcm9tICdzcmMvdXRpbHMvc2V0dGluZ3Mvc2V0dGluZ3MuanMnXG5pbXBvcnQge1xuICBpc0RlYnVnTW9kZSxcbiAgaXNEZWJ1Z1RvU3RkRXJyLFxuICBnZXREZWJ1Z0xvZ1BhdGgsXG59IGZyb20gJ3NyYy91dGlscy9kZWJ1Zy5qcydcbmltcG9ydCB7IHVzZUVmZmVjdCwgdXNlU3RhdGUgfSBmcm9tICdyZWFjdCdcbmltcG9ydCB7XG4gIGdldFN0ZXBzLFxuICBzaG91bGRTaG93UHJvamVjdE9uYm9hcmRpbmcsXG4gIGluY3JlbWVudFByb2plY3RPbmJvYXJkaW5nU2VlbkNvdW50LFxufSBmcm9tICcuLi8uLi9wcm9qZWN0T25ib2FyZGluZ1N0YXRlLmpzJ1xuaW1wb3J0IHsgQ29uZGVuc2VkTG9nbyB9IGZyb20gJy4vQ29uZGVuc2VkTG9nby5qcydcbmltcG9ydCB7IE9mZnNjcmVlbkZyZWV6ZSB9IGZyb20gJy4uL09mZnNjcmVlbkZyZWV6ZS5qcydcbmltcG9ydCB7IGNoZWNrRm9yUmVsZWFzZU5vdGVzU3luYyB9IGZyb20gJy4uLy4uL3V0aWxzL3JlbGVhc2VOb3Rlcy5qcydcbmltcG9ydCB7IGdldER1bXBQcm9tcHRzUGF0aCB9IGZyb20gJ3NyYy9zZXJ2aWNlcy9hcGkvZHVtcFByb21wdHMuanMnXG5pbXBvcnQgeyBpc0VudlRydXRoeSB9IGZyb20gJ3NyYy91dGlscy9lbnZVdGlscy5qcydcbmltcG9ydCB7XG4gIGdldFN0YXJ0dXBQZXJmTG9nUGF0aCxcbiAgaXNEZXRhaWxlZFByb2ZpbGluZ0VuYWJsZWQsXG59IGZyb20gJ3NyYy91dGlscy9zdGFydHVwUHJvZmlsZXIuanMnXG5pbXBvcnQgeyBFbWVyZ2VuY3lUaXAgfSBmcm9tICcuL0VtZXJnZW5jeVRpcC5qcydcbmltcG9ydCB7IFZvaWNlTW9kZU5vdGljZSB9IGZyb20gJy4vVm9pY2VNb2RlTm90aWNlLmpzJ1xuaW1wb3J0IHsgT3B1czFtTWVyZ2VOb3RpY2UgfSBmcm9tICcuL09wdXMxbU1lcmdlTm90aWNlLmpzJ1xuaW1wb3J0IHsgZmVhdHVyZSB9IGZyb20gJ2J1bjpidW5kbGUnXG5cbi8vIENvbmRpdGlvbmFsIHJlcXVpcmUgc28gQ2hhbm5lbHNOb3RpY2UudHN4IHRyZWUtc2hha2VzIHdoZW4gYm90aCBmbGFncyBhcmVcbi8vIGZhbHNlLiBBIG1vZHVsZS1zY29wZSBoZWxwZXIgY29tcG9uZW50IGluc2lkZSBhIGZlYXR1cmUoKSB0ZXJuYXJ5IGRvZXMgTk9UXG4vLyB0cmVlLXNoYWtlIChkb2NzL2ZlYXR1cmUtZ2F0aW5nLm1kKTsgdGhlIHJlcXVpcmUgcGF0dGVybiBlbGltaW5hdGVzIHRoZVxuLy8gd2hvbGUgZmlsZS4gVm9pY2VNb2RlTm90aWNlIHVzZXMgdGhlIHVuc2FmZSBoZWxwZXIgcGF0dGVybiBidXQgVk9JQ0VfTU9ERVxuLy8gaXMgZXh0ZXJuYWw6IHRydWUgc28gaXQncyBtb290IHRoZXJlLlxuLyogZXNsaW50LWRpc2FibGUgQHR5cGVzY3JpcHQtZXNsaW50L25vLXJlcXVpcmUtaW1wb3J0cyAqL1xuY29uc3QgQ2hhbm5lbHNOb3RpY2VNb2R1bGUgPVxuICBmZWF0dXJlKCdLQUlST1MnKSB8fCBmZWF0dXJlKCdLQUlST1NfQ0hBTk5FTFMnKVxuICAgID8gKHJlcXVpcmUoJy4vQ2hhbm5lbHNOb3RpY2UuanMnKSBhcyB0eXBlb2YgaW1wb3J0KCcuL0NoYW5uZWxzTm90aWNlLmpzJykpXG4gICAgOiBudWxsXG4vKiBlc2xpbnQtZW5hYmxlIEB0eXBlc2NyaXB0LWVzbGludC9uby1yZXF1aXJlLWltcG9ydHMgKi9cbmltcG9ydCB7IFNhbmRib3hNYW5hZ2VyIH0gZnJvbSAnc3JjL3V0aWxzL3NhbmRib3gvc2FuZGJveC1hZGFwdGVyLmpzJ1xuaW1wb3J0IHtcbiAgdXNlU2hvd0d1ZXN0UGFzc2VzVXBzZWxsLFxuICBpbmNyZW1lbnRHdWVzdFBhc3Nlc1NlZW5Db3VudCxcbn0gZnJvbSAnLi9HdWVzdFBhc3Nlc1Vwc2VsbC5qcydcbmltcG9ydCB7XG4gIHVzZVNob3dPdmVyYWdlQ3JlZGl0VXBzZWxsLFxuICBpbmNyZW1lbnRPdmVyYWdlQ3JlZGl0VXBzZWxsU2VlbkNvdW50LFxuICBjcmVhdGVPdmVyYWdlQ3JlZGl0RmVlZCxcbn0gZnJvbSAnLi9PdmVyYWdlQ3JlZGl0VXBzZWxsLmpzJ1xuaW1wb3J0IHsgcGx1cmFsIH0gZnJvbSAnLi4vLi4vdXRpbHMvc3RyaW5nVXRpbHMuanMnXG5pbXBvcnQgeyB1c2VBcHBTdGF0ZSB9IGZyb20gJy4uLy4uL3N0YXRlL0FwcFN0YXRlLmpzJ1xuaW1wb3J0IHsgZ2V0RWZmb3J0U3VmZml4IH0gZnJvbSAnLi4vLi4vdXRpbHMvZWZmb3J0LmpzJ1xuaW1wb3J0IHsgdXNlTWFpbkxvb3BNb2RlbCB9IGZyb20gJy4uLy4uL2hvb2tzL3VzZU1haW5Mb29wTW9kZWwuanMnXG5pbXBvcnQgeyByZW5kZXJNb2RlbFNldHRpbmcgfSBmcm9tICcuLi8uLi91dGlscy9tb2RlbC9tb2RlbC5qcydcblxuY29uc3QgTEVGVF9QQU5FTF9NQVhfV0lEVEggPSA1MFxuXG5leHBvcnQgZnVuY3Rpb24gTG9nb1YyKCk6IFJlYWN0LlJlYWN0Tm9kZSB7XG4gIGNvbnN0IGFjdGl2aXRpZXMgPSBnZXRSZWNlbnRBY3Rpdml0eVN5bmMoKVxuICBjb25zdCB1c2VybmFtZSA9IGdldEdsb2JhbENvbmZpZygpLm9hdXRoQWNjb3VudD8uZGlzcGxheU5hbWUgPz8gJydcblxuICBjb25zdCB7IGNvbHVtbnMgfSA9IHVzZVRlcm1pbmFsU2l6ZSgpXG4gIGNvbnN0IHNob3dPbmJvYXJkaW5nID0gc2hvdWxkU2hvd1Byb2plY3RPbmJvYXJkaW5nKClcbiAgY29uc3Qgc2hvd1NhbmRib3hTdGF0dXMgPSBTYW5kYm94TWFuYWdlci5pc1NhbmRib3hpbmdFbmFibGVkKClcbiAgY29uc3Qgc2hvd0d1ZXN0UGFzc2VzVXBzZWxsID0gdXNlU2hvd0d1ZXN0UGFzc2VzVXBzZWxsKClcbiAgY29uc3Qgc2hvd092ZXJhZ2VDcmVkaXRVcHNlbGwgPSB1c2VTaG93T3ZlcmFnZUNyZWRpdFVwc2VsbCgpXG4gIGNvbnN0IGFnZW50ID0gdXNlQXBwU3RhdGUocyA9PiBzLmFnZW50KVxuICBjb25zdCBlZmZvcnRWYWx1ZSA9IHVzZUFwcFN0YXRlKHMgPT4gcy5lZmZvcnRWYWx1ZSlcblxuICBjb25zdCBjb25maWcgPSBnZXRHbG9iYWxDb25maWcoKVxuXG4gIGxldCBjaGFuZ2Vsb2c6IHN0cmluZ1tdXG4gIHRyeSB7XG4gICAgY2hhbmdlbG9nID0gZ2V0UmVjZW50UmVsZWFzZU5vdGVzU3luYygzKVxuICB9IGNhdGNoIHtcbiAgICBjaGFuZ2Vsb2cgPSBbXVxuICB9XG5cbiAgLy8gR2V0IGNvbXBhbnkgYW5ub3VuY2VtZW50cyBhbmQgc2VsZWN0IG9uZTpcbiAgLy8gLSBGaXJzdCBzdGFydHVwIChudW1TdGFydHVwcyA9PT0gMSk6IHNob3cgZmlyc3QgYW5ub3VuY2VtZW50XG4gIC8vIC0gQWxsIG90aGVyIHN0YXJ0dXBzOiByYW5kb21seSBzZWxlY3QgZnJvbSBhbm5vdW5jZW1lbnRzXG4gIGNvbnN0IFthbm5vdW5jZW1lbnRdID0gdXNlU3RhdGUoKCkgPT4ge1xuICAgIGNvbnN0IGFubm91bmNlbWVudHMgPSBnZXRJbml0aWFsU2V0dGluZ3MoKS5jb21wYW55QW5ub3VuY2VtZW50c1xuICAgIGlmICghYW5ub3VuY2VtZW50cyB8fCBhbm5vdW5jZW1lbnRzLmxlbmd0aCA9PT0gMCkgcmV0dXJuIHVuZGVmaW5lZFxuICAgIHJldHVybiBjb25maWcubnVtU3RhcnR1cHMgPT09IDFcbiAgICAgID8gYW5ub3VuY2VtZW50c1swXVxuICAgICAgOiBhbm5vdW5jZW1lbnRzW01hdGguZmxvb3IoTWF0aC5yYW5kb20oKSAqIGFubm91bmNlbWVudHMubGVuZ3RoKV1cbiAgfSlcbiAgY29uc3QgeyBoYXNSZWxlYXNlTm90ZXMgfSA9IGNoZWNrRm9yUmVsZWFzZU5vdGVzU3luYyhcbiAgICBjb25maWcubGFzdFJlbGVhc2VOb3Rlc1NlZW4sXG4gIClcblxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGNvbnN0IGN1cnJlbnRDb25maWcgPSBnZXRHbG9iYWxDb25maWcoKVxuICAgIGlmIChjdXJyZW50Q29uZmlnLmxhc3RSZWxlYXNlTm90ZXNTZWVuID09PSBNQUNSTy5WRVJTSU9OKSB7XG4gICAgICByZXR1cm5cbiAgICB9XG4gICAgc2F2ZUdsb2JhbENvbmZpZyhjdXJyZW50ID0+IHtcbiAgICAgIGlmIChjdXJyZW50Lmxhc3RSZWxlYXNlTm90ZXNTZWVuID09PSBNQUNSTy5WRVJTSU9OKSByZXR1cm4gY3VycmVudFxuICAgICAgcmV0dXJuIHsgLi4uY3VycmVudCwgbGFzdFJlbGVhc2VOb3Rlc1NlZW46IE1BQ1JPLlZFUlNJT04gfVxuICAgIH0pXG4gICAgaWYgKHNob3dPbmJvYXJkaW5nKSB7XG4gICAgICBpbmNyZW1lbnRQcm9qZWN0T25ib2FyZGluZ1NlZW5Db3VudCgpXG4gICAgfVxuICB9LCBbY29uZmlnLCBzaG93T25ib2FyZGluZ10pXG5cbiAgLy8gSW4gY29uZGVuc2VkIG1vZGUgKGVhcmx5LXJldHVybiBiZWxvdyByZW5kZXJzIDxDb25kZW5zZWRMb2dvLz4pLFxuICAvLyBDb25kZW5zZWRMb2dvJ3Mgb3duIHVzZUVmZmVjdCBoYW5kbGVzIHRoZSBpbXByZXNzaW9uIGNvdW50LiBTa2lwcGluZ1xuICAvLyBoZXJlIGF2b2lkcyBkb3VibGUtY291bnRpbmcgc2luY2UgaG9va3MgZmlyZSBiZWZvcmUgdGhlIGVhcmx5IHJldHVybi5cbiAgY29uc3QgaXNDb25kZW5zZWRNb2RlID1cbiAgICAhaGFzUmVsZWFzZU5vdGVzICYmXG4gICAgIXNob3dPbmJvYXJkaW5nICYmXG4gICAgIWlzRW52VHJ1dGh5KHByb2Nlc3MuZW52LkNMQVVERV9DT0RFX0ZPUkNFX0ZVTExfTE9HTylcblxuICB1c2VFZmZlY3QoKCkgPT4ge1xuICAgIGlmIChzaG93R3Vlc3RQYXNzZXNVcHNlbGwgJiYgIXNob3dPbmJvYXJkaW5nICYmICFpc0NvbmRlbnNlZE1vZGUpIHtcbiAgICAgIGluY3JlbWVudEd1ZXN0UGFzc2VzU2VlbkNvdW50KClcbiAgICB9XG4gIH0sIFtzaG93R3Vlc3RQYXNzZXNVcHNlbGwsIHNob3dPbmJvYXJkaW5nLCBpc0NvbmRlbnNlZE1vZGVdKVxuXG4gIHVzZUVmZmVjdCgoKSA9PiB7XG4gICAgaWYgKFxuICAgICAgc2hvd092ZXJhZ2VDcmVkaXRVcHNlbGwgJiZcbiAgICAgICFzaG93T25ib2FyZGluZyAmJlxuICAgICAgIXNob3dHdWVzdFBhc3Nlc1Vwc2VsbCAmJlxuICAgICAgIWlzQ29uZGVuc2VkTW9kZVxuICAgICkge1xuICAgICAgaW5jcmVtZW50T3ZlcmFnZUNyZWRpdFVwc2VsbFNlZW5Db3VudCgpXG4gICAgfVxuICB9LCBbXG4gICAgc2hvd092ZXJhZ2VDcmVkaXRVcHNlbGwsXG4gICAgc2hvd09uYm9hcmRpbmcsXG4gICAgc2hvd0d1ZXN0UGFzc2VzVXBzZWxsLFxuICAgIGlzQ29uZGVuc2VkTW9kZSxcbiAgXSlcblxuICBjb25zdCBtb2RlbCA9IHVzZU1haW5Mb29wTW9kZWwoKVxuICBjb25zdCBmdWxsTW9kZWxEaXNwbGF5TmFtZSA9IHJlbmRlck1vZGVsU2V0dGluZyhtb2RlbClcbiAgY29uc3Qge1xuICAgIHZlcnNpb24sXG4gICAgY3dkLFxuICAgIGJpbGxpbmdUeXBlLFxuICAgIGFnZW50TmFtZTogYWdlbnROYW1lRnJvbVNldHRpbmdzLFxuICB9ID0gZ2V0TG9nb0Rpc3BsYXlEYXRhKClcbiAgLy8gUHJlZmVyIEFwcFN0YXRlLmFnZW50IChzZXQgZnJvbSAtLWFnZW50IENMSSBmbGFnKSBvdmVyIHNldHRpbmdzXG4gIGNvbnN0IGFnZW50TmFtZSA9IGFnZW50ID8/IGFnZW50TmFtZUZyb21TZXR0aW5nc1xuICAvLyAtMjAgdG8gYWNjb3VudCBmb3IgdGhlIG1heCBsZW5ndGggb2Ygc3Vic2NyaXB0aW9uIG5hbWUgXCIgwrcgQ2xhdWRlIEVudGVycHJpc2VcIi5cbiAgY29uc3QgZWZmb3J0U3VmZml4ID0gZ2V0RWZmb3J0U3VmZml4KG1vZGVsLCBlZmZvcnRWYWx1ZSlcbiAgY29uc3QgbW9kZWxEaXNwbGF5TmFtZSA9IHRydW5jYXRlKFxuICAgIGZ1bGxNb2RlbERpc3BsYXlOYW1lICsgZWZmb3J0U3VmZml4LFxuICAgIExFRlRfUEFORUxfTUFYX1dJRFRIIC0gMjAsXG4gIClcblxuICAvLyBTaG93IGNvbmRlbnNlZCBsb2dvIGlmIG5vIG5ldyBjaGFuZ2Vsb2cgYW5kIG5vdCBzaG93aW5nIG9uYm9hcmRpbmcgYW5kIG5vdCBmb3JjaW5nIGZ1bGwgbG9nb1xuICBpZiAoXG4gICAgIWhhc1JlbGVhc2VOb3RlcyAmJlxuICAgICFzaG93T25ib2FyZGluZyAmJlxuICAgICFpc0VudlRydXRoeShwcm9jZXNzLmVudi5DTEFVREVfQ09ERV9GT1JDRV9GVUxMX0xPR08pXG4gICkge1xuICAgIHJldHVybiAoXG4gICAgICA8PlxuICAgICAgICA8Q29uZGVuc2VkTG9nbyAvPlxuICAgICAgICA8Vm9pY2VNb2RlTm90aWNlIC8+XG4gICAgICAgIDxPcHVzMW1NZXJnZU5vdGljZSAvPlxuICAgICAgICB7Q2hhbm5lbHNOb3RpY2VNb2R1bGUgJiYgPENoYW5uZWxzTm90aWNlTW9kdWxlLkNoYW5uZWxzTm90aWNlIC8+fVxuICAgICAgICB7aXNEZWJ1Z01vZGUoKSAmJiAoXG4gICAgICAgICAgPEJveCBwYWRkaW5nTGVmdD17Mn0gZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgICAgPFRleHQgY29sb3I9XCJ3YXJuaW5nXCI+RGVidWcgbW9kZSBlbmFibGVkPC9UZXh0PlxuICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+XG4gICAgICAgICAgICAgIExvZ2dpbmcgdG86IHtpc0RlYnVnVG9TdGRFcnIoKSA/ICdzdGRlcnInIDogZ2V0RGVidWdMb2dQYXRoKCl9XG4gICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgPC9Cb3g+XG4gICAgICAgICl9XG4gICAgICAgIDxFbWVyZ2VuY3lUaXAgLz5cbiAgICAgICAge3Byb2Nlc3MuZW52LkNMQVVERV9DT0RFX1RNVVhfU0VTU0lPTiAmJiAoXG4gICAgICAgICAgPEJveCBwYWRkaW5nTGVmdD17Mn0gZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+XG4gICAgICAgICAgICAgIHRtdXggc2Vzc2lvbjoge3Byb2Nlc3MuZW52LkNMQVVERV9DT0RFX1RNVVhfU0VTU0lPTn1cbiAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgICB7cHJvY2Vzcy5lbnYuQ0xBVURFX0NPREVfVE1VWF9QUkVGSVhfQ09ORkxJQ1RTXG4gICAgICAgICAgICAgICAgPyBgRGV0YWNoOiAke3Byb2Nlc3MuZW52LkNMQVVERV9DT0RFX1RNVVhfUFJFRklYfSAke3Byb2Nlc3MuZW52LkNMQVVERV9DT0RFX1RNVVhfUFJFRklYfSBkIChwcmVzcyBwcmVmaXggdHdpY2UgLSAke0xPT01fUFJPRFVDVF9OQU1FfSB1c2VzICR7cHJvY2Vzcy5lbnYuQ0xBVURFX0NPREVfVE1VWF9QUkVGSVh9KWBcbiAgICAgICAgICAgICAgICA6IGBEZXRhY2g6ICR7cHJvY2Vzcy5lbnYuQ0xBVURFX0NPREVfVE1VWF9QUkVGSVh9IGRgfVxuICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgIDwvQm94PlxuICAgICAgICApfVxuICAgICAgICB7YW5ub3VuY2VtZW50ICYmIChcbiAgICAgICAgICA8Qm94IHBhZGRpbmdMZWZ0PXsyfSBmbGV4RGlyZWN0aW9uPVwiY29sdW1uXCI+XG4gICAgICAgICAgICB7IXByb2Nlc3MuZW52LklTX0RFTU8gJiYgY29uZmlnLm9hdXRoQWNjb3VudD8ub3JnYW5pemF0aW9uTmFtZSAmJiAoXG4gICAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgICAgIE1lc3NhZ2UgZnJvbSB7Y29uZmlnLm9hdXRoQWNjb3VudC5vcmdhbml6YXRpb25OYW1lfTpcbiAgICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICAgKX1cbiAgICAgICAgICAgIDxUZXh0Pnthbm5vdW5jZW1lbnR9PC9UZXh0PlxuICAgICAgICAgIDwvQm94PlxuICAgICAgICApfVxuICAgICAgICB7XCJleHRlcm5hbFwiID09PSAnYW50JyAmJiAhcHJvY2Vzcy5lbnYuREVNT19WRVJTSU9OICYmIChcbiAgICAgICAgICA8Qm94IHBhZGRpbmdMZWZ0PXsyfSBmbGV4RGlyZWN0aW9uPVwiY29sdW1uXCI+XG4gICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5Vc2UgL2lzc3VlIHRvIHJlcG9ydCBtb2RlbCBiZWhhdmlvciBpc3N1ZXM8L1RleHQ+XG4gICAgICAgICAgPC9Cb3g+XG4gICAgICAgICl9XG4gICAgICAgIHtcImV4dGVybmFsXCIgPT09ICdhbnQnICYmICFwcm9jZXNzLmVudi5ERU1PX1ZFUlNJT04gJiYgKFxuICAgICAgICAgIDxCb3ggcGFkZGluZ0xlZnQ9ezJ9IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj5cbiAgICAgICAgICAgIDxUZXh0IGNvbG9yPVwid2FybmluZ1wiPltBTlQtT05MWV0gTG9nczo8L1RleHQ+XG4gICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgQVBJIGNhbGxzOiB7Z2V0RGlzcGxheVBhdGgoZ2V0RHVtcFByb21wdHNQYXRoKCkpfVxuICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+XG4gICAgICAgICAgICAgIERlYnVnIGxvZ3M6IHtnZXREaXNwbGF5UGF0aChnZXREZWJ1Z0xvZ1BhdGgoKSl9XG4gICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgICB7aXNEZXRhaWxlZFByb2ZpbGluZ0VuYWJsZWQoKSAmJiAoXG4gICAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgICAgIFN0YXJ0dXAgUGVyZjoge2dldERpc3BsYXlQYXRoKGdldFN0YXJ0dXBQZXJmTG9nUGF0aCgpKX1cbiAgICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICAgKX1cbiAgICAgICAgICA8L0JveD5cbiAgICAgICAgKX1cbiAgICAgICAge1wiZXh0ZXJuYWxcIiA9PT0gJ2FudCcgJiYgPEdhdGVPdmVycmlkZXNXYXJuaW5nIC8+fVxuICAgICAgICB7XCJleHRlcm5hbFwiID09PSAnYW50JyAmJiA8RXhwZXJpbWVudEVucm9sbG1lbnROb3RpY2UgLz59XG4gICAgICA8Lz5cbiAgICApXG4gIH1cblxuICAvLyBDYWxjdWxhdGUgbGF5b3V0IGFuZCBkaXNwbGF5IHZhbHVlc1xuICBjb25zdCBsYXlvdXRNb2RlID0gZ2V0TGF5b3V0TW9kZShjb2x1bW5zKVxuXG4gIGNvbnN0IHVzZXJUaGVtZSA9IHJlc29sdmVUaGVtZVNldHRpbmcoZ2V0R2xvYmFsQ29uZmlnKCkudGhlbWUpXG4gIGNvbnN0IGJvcmRlclRpdGxlID0gYCAke2NvbG9yKCdjbGF1ZGUnLCB1c2VyVGhlbWUpKCdDbGF1ZGUgQ29kZScpfSAke2NvbG9yKCdpbmFjdGl2ZScsIHVzZXJUaGVtZSkoYHYke3ZlcnNpb259YCl9IGBcbiAgY29uc3QgY29tcGFjdEJvcmRlclRpdGxlID0gY29sb3IoJ2NsYXVkZScsIHVzZXJUaGVtZSkoJyBDbGF1ZGUgQ29kZSAnKVxuXG4gIC8vIEVhcmx5IHJldHVybiBmb3IgY29tcGFjdCBtb2RlXG4gIGlmIChsYXlvdXRNb2RlID09PSAnY29tcGFjdCcpIHtcbiAgICBjb25zdCBsYXlvdXRXaWR0aCA9IDQgLy8gYm9yZGVyICsgcGFkZGluZ1xuICAgIGxldCB3ZWxjb21lTWVzc2FnZSA9IGZvcm1hdFdlbGNvbWVNZXNzYWdlKHVzZXJuYW1lKVxuICAgIGlmIChzdHJpbmdXaWR0aCh3ZWxjb21lTWVzc2FnZSkgPiBjb2x1bW5zIC0gbGF5b3V0V2lkdGgpIHtcbiAgICAgIHdlbGNvbWVNZXNzYWdlID0gZm9ybWF0V2VsY29tZU1lc3NhZ2UobnVsbClcbiAgICB9XG5cbiAgICAvLyBDYWxjdWxhdGUgY3dkIHdpZHRoIGFjY291bnRpbmcgZm9yIGFnZW50IG5hbWUgaWYgcHJlc2VudFxuICAgIGNvbnN0IHNlcGFyYXRvciA9ICcgwrcgJ1xuICAgIGNvbnN0IGF0UHJlZml4ID0gJ0AnXG4gICAgY29uc3QgY3dkQXZhaWxhYmxlV2lkdGggPSBhZ2VudE5hbWVcbiAgICAgID8gY29sdW1ucyAtXG4gICAgICAgIGxheW91dFdpZHRoIC1cbiAgICAgICAgYXRQcmVmaXgubGVuZ3RoIC1cbiAgICAgICAgc3RyaW5nV2lkdGgoYWdlbnROYW1lKSAtXG4gICAgICAgIHNlcGFyYXRvci5sZW5ndGhcbiAgICAgIDogY29sdW1ucyAtIGxheW91dFdpZHRoXG4gICAgY29uc3QgdHJ1bmNhdGVkQ3dkID0gdHJ1bmNhdGVQYXRoKGN3ZCwgTWF0aC5tYXgoY3dkQXZhaWxhYmxlV2lkdGgsIDEwKSlcbiAgICAvLyBPZmZzY3JlZW5GcmVlemU6IGxvZ28gaXMgdGhlIGZpcnN0IHRoaW5nIHRvIGVudGVyIHNjcm9sbGJhY2s7IHVzZU1haW5Mb29wTW9kZWwoKVxuICAgIC8vIHN1YnNjcmliZXMgdG8gbW9kZWwgY2hhbmdlcyBhbmQgZ2V0TG9nb0Rpc3BsYXlEYXRhKCkgcmVhZHMgY3dkL3N1YnNjcmlwdGlvbiDigJRcbiAgICAvLyBhbnkgY2hhbmdlIHdoaWxlIGluIHNjcm9sbGJhY2sgZm9yY2VzIGEgZnVsbCByZXNldC5cbiAgICByZXR1cm4gKFxuICAgICAgPD5cbiAgICAgICAgPE9mZnNjcmVlbkZyZWV6ZT5cbiAgICAgICAgICA8Qm94XG4gICAgICAgICAgICBmbGV4RGlyZWN0aW9uPVwiY29sdW1uXCJcbiAgICAgICAgICAgIGJvcmRlclN0eWxlPVwicm91bmRcIlxuICAgICAgICAgICAgYm9yZGVyQ29sb3I9XCJjbGF1ZGVcIlxuICAgICAgICAgICAgYm9yZGVyVGV4dD17e1xuICAgICAgICAgICAgICBjb250ZW50OiBjb21wYWN0Qm9yZGVyVGl0bGUsXG4gICAgICAgICAgICAgIHBvc2l0aW9uOiAndG9wJyxcbiAgICAgICAgICAgICAgYWxpZ246ICdzdGFydCcsXG4gICAgICAgICAgICAgIG9mZnNldDogMSxcbiAgICAgICAgICAgIH19XG4gICAgICAgICAgICBwYWRkaW5nWD17MX1cbiAgICAgICAgICAgIHBhZGRpbmdZPXsxfVxuICAgICAgICAgICAgYWxpZ25JdGVtcz1cImNlbnRlclwiXG4gICAgICAgICAgICB3aWR0aD17Y29sdW1uc31cbiAgICAgICAgICA+XG4gICAgICAgICAgICA8VGV4dCBib2xkPnt3ZWxjb21lTWVzc2FnZX08L1RleHQ+XG4gICAgICAgICAgICA8Qm94IG1hcmdpblk9ezF9PlxuICAgICAgICAgICAgICA8Q2xhd2QgLz5cbiAgICAgICAgICAgIDwvQm94PlxuICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+e21vZGVsRGlzcGxheU5hbWV9PC9UZXh0PlxuICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+e2JpbGxpbmdUeXBlfTwvVGV4dD5cbiAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgICB7YWdlbnROYW1lID8gYEAke2FnZW50TmFtZX0gwrcgJHt0cnVuY2F0ZWRDd2R9YCA6IHRydW5jYXRlZEN3ZH1cbiAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICA8L0JveD5cbiAgICAgICAgPC9PZmZzY3JlZW5GcmVlemU+XG4gICAgICAgIDxWb2ljZU1vZGVOb3RpY2UgLz5cbiAgICAgICAgPE9wdXMxbU1lcmdlTm90aWNlIC8+XG4gICAgICAgIHtDaGFubmVsc05vdGljZU1vZHVsZSAmJiA8Q2hhbm5lbHNOb3RpY2VNb2R1bGUuQ2hhbm5lbHNOb3RpY2UgLz59XG4gICAgICAgIHtzaG93U2FuZGJveFN0YXR1cyAmJiAoXG4gICAgICAgICAgPEJveCBtYXJnaW5Ub3A9ezF9IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj5cbiAgICAgICAgICAgIDxUZXh0IGNvbG9yPVwid2FybmluZ1wiPlxuICAgICAgICAgICAgICBZb3VyIGJhc2ggY29tbWFuZHMgd2lsbCBiZSBzYW5kYm94ZWQuIERpc2FibGUgd2l0aCAvc2FuZGJveC5cbiAgICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICA8L0JveD5cbiAgICAgICAgKX1cbiAgICAgICAge1wiZXh0ZXJuYWxcIiA9PT0gJ2FudCcgJiYgPEdhdGVPdmVycmlkZXNXYXJuaW5nIC8+fVxuICAgICAgICB7XCJleHRlcm5hbFwiID09PSAnYW50JyAmJiA8RXhwZXJpbWVudEVucm9sbG1lbnROb3RpY2UgLz59XG4gICAgICA8Lz5cbiAgICApXG4gIH1cblxuICBjb25zdCB3ZWxjb21lTWVzc2FnZSA9IGZvcm1hdFdlbGNvbWVNZXNzYWdlKHVzZXJuYW1lKVxuICBjb25zdCBtb2RlbExpbmUgPVxuICAgICFwcm9jZXNzLmVudi5JU19ERU1PICYmIGNvbmZpZy5vYXV0aEFjY291bnQ/Lm9yZ2FuaXphdGlvbk5hbWVcbiAgICAgID8gYCR7bW9kZWxEaXNwbGF5TmFtZX0gwrcgJHtiaWxsaW5nVHlwZX0gwrcgJHtjb25maWcub2F1dGhBY2NvdW50Lm9yZ2FuaXphdGlvbk5hbWV9YFxuICAgICAgOiBgJHttb2RlbERpc3BsYXlOYW1lfSDCtyAke2JpbGxpbmdUeXBlfWBcbiAgLy8gQ2FsY3VsYXRlIGN3ZCB3aWR0aCBhY2NvdW50aW5nIGZvciBhZ2VudCBuYW1lIGlmIHByZXNlbnRcbiAgY29uc3QgY3dkU2VwYXJhdG9yID0gJyDCtyAnXG4gIGNvbnN0IGN3ZEF0UHJlZml4ID0gJ0AnXG4gIGNvbnN0IGN3ZEF2YWlsYWJsZVdpZHRoID0gYWdlbnROYW1lXG4gICAgPyBMRUZUX1BBTkVMX01BWF9XSURUSCAtXG4gICAgICBjd2RBdFByZWZpeC5sZW5ndGggLVxuICAgICAgc3RyaW5nV2lkdGgoYWdlbnROYW1lKSAtXG4gICAgICBjd2RTZXBhcmF0b3IubGVuZ3RoXG4gICAgOiBMRUZUX1BBTkVMX01BWF9XSURUSFxuICBjb25zdCB0cnVuY2F0ZWRDd2QgPSB0cnVuY2F0ZVBhdGgoY3dkLCBNYXRoLm1heChjd2RBdmFpbGFibGVXaWR0aCwgMTApKVxuICBjb25zdCBjd2RMaW5lID0gYWdlbnROYW1lID8gYEAke2FnZW50TmFtZX0gwrcgJHt0cnVuY2F0ZWRDd2R9YCA6IHRydW5jYXRlZEN3ZFxuICBjb25zdCBvcHRpbWFsTGVmdFdpZHRoID0gY2FsY3VsYXRlT3B0aW1hbExlZnRXaWR0aChcbiAgICB3ZWxjb21lTWVzc2FnZSxcbiAgICBjd2RMaW5lLFxuICAgIG1vZGVsTGluZSxcbiAgKVxuXG4gIC8vIENhbGN1bGF0ZSBsYXlvdXQgZGltZW5zaW9uc1xuICBjb25zdCB7IGxlZnRXaWR0aCwgcmlnaHRXaWR0aCB9ID0gY2FsY3VsYXRlTGF5b3V0RGltZW5zaW9ucyhcbiAgICBjb2x1bW5zLFxuICAgIGxheW91dE1vZGUsXG4gICAgb3B0aW1hbExlZnRXaWR0aCxcbiAgKVxuXG4gIHJldHVybiAoXG4gICAgPD5cbiAgICAgIDxPZmZzY3JlZW5GcmVlemU+XG4gICAgICAgIDxCb3hcbiAgICAgICAgICBmbGV4RGlyZWN0aW9uPVwiY29sdW1uXCJcbiAgICAgICAgICBib3JkZXJTdHlsZT1cInJvdW5kXCJcbiAgICAgICAgICBib3JkZXJDb2xvcj1cImNsYXVkZVwiXG4gICAgICAgICAgYm9yZGVyVGV4dD17e1xuICAgICAgICAgICAgY29udGVudDogYm9yZGVyVGl0bGUsXG4gICAgICAgICAgICBwb3NpdGlvbjogJ3RvcCcsXG4gICAgICAgICAgICBhbGlnbjogJ3N0YXJ0JyxcbiAgICAgICAgICAgIG9mZnNldDogMyxcbiAgICAgICAgICB9fVxuICAgICAgICA+XG4gICAgICAgICAgey8qIE1haW4gY29udGVudCAqL31cbiAgICAgICAgICA8Qm94XG4gICAgICAgICAgICBmbGV4RGlyZWN0aW9uPXtsYXlvdXRNb2RlID09PSAnaG9yaXpvbnRhbCcgPyAncm93JyA6ICdjb2x1bW4nfVxuICAgICAgICAgICAgcGFkZGluZ1g9ezF9XG4gICAgICAgICAgICBnYXA9ezF9XG4gICAgICAgICAgPlxuICAgICAgICAgICAgey8qIExlZnQgUGFuZWwgKi99XG4gICAgICAgICAgICA8Qm94XG4gICAgICAgICAgICAgIGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIlxuICAgICAgICAgICAgICB3aWR0aD17bGVmdFdpZHRofVxuICAgICAgICAgICAgICBqdXN0aWZ5Q29udGVudD1cInNwYWNlLWJldHdlZW5cIlxuICAgICAgICAgICAgICBhbGlnbkl0ZW1zPVwiY2VudGVyXCJcbiAgICAgICAgICAgICAgbWluSGVpZ2h0PXs5fVxuICAgICAgICAgICAgPlxuICAgICAgICAgICAgICA8Qm94IG1hcmdpblRvcD17MX0+XG4gICAgICAgICAgICAgICAgPFRleHQgYm9sZD57d2VsY29tZU1lc3NhZ2V9PC9UZXh0PlxuICAgICAgICAgICAgICA8L0JveD5cblxuICAgICAgICAgICAgICA8Q2xhd2QgLz5cblxuICAgICAgICAgICAgICA8Qm94IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIiBhbGlnbkl0ZW1zPVwiY2VudGVyXCI+XG4gICAgICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+e21vZGVsTGluZX08L1RleHQ+XG4gICAgICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+e2N3ZExpbmV9PC9UZXh0PlxuICAgICAgICAgICAgICA8L0JveD5cbiAgICAgICAgICAgIDwvQm94PlxuXG4gICAgICAgICAgICB7LyogVmVydGljYWwgZGl2aWRlciAqL31cbiAgICAgICAgICAgIHtsYXlvdXRNb2RlID09PSAnaG9yaXpvbnRhbCcgJiYgKFxuICAgICAgICAgICAgICA8Qm94XG4gICAgICAgICAgICAgICAgaGVpZ2h0PVwiMTAwJVwiXG4gICAgICAgICAgICAgICAgYm9yZGVyU3R5bGU9XCJzaW5nbGVcIlxuICAgICAgICAgICAgICAgIGJvcmRlckNvbG9yPVwiY2xhdWRlXCJcbiAgICAgICAgICAgICAgICBib3JkZXJEaW1Db2xvclxuICAgICAgICAgICAgICAgIGJvcmRlclRvcD17ZmFsc2V9XG4gICAgICAgICAgICAgICAgYm9yZGVyQm90dG9tPXtmYWxzZX1cbiAgICAgICAgICAgICAgICBib3JkZXJMZWZ0PXtmYWxzZX1cbiAgICAgICAgICAgICAgLz5cbiAgICAgICAgICAgICl9XG5cbiAgICAgICAgICAgIHsvKiBSaWdodCBQYW5lbCAtIFByb2plY3QgT25ib2FyZGluZyBvciBSZWNlbnQgQWN0aXZpdHkgYW5kIFdoYXQncyBOZXcgKi99XG4gICAgICAgICAgICB7bGF5b3V0TW9kZSA9PT0gJ2hvcml6b250YWwnICYmIChcbiAgICAgICAgICAgICAgPEZlZWRDb2x1bW5cbiAgICAgICAgICAgICAgICBmZWVkcz17XG4gICAgICAgICAgICAgICAgICBzaG93T25ib2FyZGluZ1xuICAgICAgICAgICAgICAgICAgICA/IFtcbiAgICAgICAgICAgICAgICAgICAgICAgIGNyZWF0ZVByb2plY3RPbmJvYXJkaW5nRmVlZChnZXRTdGVwcygpKSxcbiAgICAgICAgICAgICAgICAgICAgICAgIGNyZWF0ZVJlY2VudEFjdGl2aXR5RmVlZChhY3Rpdml0aWVzKSxcbiAgICAgICAgICAgICAgICAgICAgICBdXG4gICAgICAgICAgICAgICAgICAgIDogc2hvd0d1ZXN0UGFzc2VzVXBzZWxsXG4gICAgICAgICAgICAgICAgICAgICAgPyBbXG4gICAgICAgICAgICAgICAgICAgICAgICAgIGNyZWF0ZVJlY2VudEFjdGl2aXR5RmVlZChhY3Rpdml0aWVzKSxcbiAgICAgICAgICAgICAgICAgICAgICAgICAgY3JlYXRlR3Vlc3RQYXNzZXNGZWVkKCksXG4gICAgICAgICAgICAgICAgICAgICAgICBdXG4gICAgICAgICAgICAgICAgICAgICAgOiBzaG93T3ZlcmFnZUNyZWRpdFVwc2VsbFxuICAgICAgICAgICAgICAgICAgICAgICAgPyBbXG4gICAgICAgICAgICAgICAgICAgICAgICAgICAgY3JlYXRlUmVjZW50QWN0aXZpdHlGZWVkKGFjdGl2aXRpZXMpLFxuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNyZWF0ZU92ZXJhZ2VDcmVkaXRGZWVkKCksXG4gICAgICAgICAgICAgICAgICAgICAgICAgIF1cbiAgICAgICAgICAgICAgICAgICAgICAgIDogW1xuICAgICAgICAgICAgICAgICAgICAgICAgICAgIGNyZWF0ZVJlY2VudEFjdGl2aXR5RmVlZChhY3Rpdml0aWVzKSxcbiAgICAgICAgICAgICAgICAgICAgICAgICAgICBjcmVhdGVXaGF0c05ld0ZlZWQoY2hhbmdlbG9nKSxcbiAgICAgICAgICAgICAgICAgICAgICAgICAgXVxuICAgICAgICAgICAgICAgIH1cbiAgICAgICAgICAgICAgICBtYXhXaWR0aD17cmlnaHRXaWR0aH1cbiAgICAgICAgICAgICAgLz5cbiAgICAgICAgICAgICl9XG4gICAgICAgICAgPC9Cb3g+XG4gICAgICAgIDwvQm94PlxuICAgICAgPC9PZmZzY3JlZW5GcmVlemU+XG4gICAgICA8Vm9pY2VNb2RlTm90aWNlIC8+XG4gICAgICA8T3B1czFtTWVyZ2VOb3RpY2UgLz5cbiAgICAgIHtDaGFubmVsc05vdGljZU1vZHVsZSAmJiA8Q2hhbm5lbHNOb3RpY2VNb2R1bGUuQ2hhbm5lbHNOb3RpY2UgLz59XG4gICAgICB7aXNEZWJ1Z01vZGUoKSAmJiAoXG4gICAgICAgIDxCb3ggcGFkZGluZ0xlZnQ9ezJ9IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj5cbiAgICAgICAgICA8VGV4dCBjb2xvcj1cIndhcm5pbmdcIj5EZWJ1ZyBtb2RlIGVuYWJsZWQ8L1RleHQ+XG4gICAgICAgICAgPFRleHQgZGltQ29sb3I+XG4gICAgICAgICAgICBMb2dnaW5nIHRvOiB7aXNEZWJ1Z1RvU3RkRXJyKCkgPyAnc3RkZXJyJyA6IGdldERlYnVnTG9nUGF0aCgpfVxuICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgPC9Cb3g+XG4gICAgICApfVxuICAgICAgPEVtZXJnZW5jeVRpcCAvPlxuICAgICAge3Byb2Nlc3MuZW52LkNMQVVERV9DT0RFX1RNVVhfU0VTU0lPTiAmJiAoXG4gICAgICAgIDxCb3ggcGFkZGluZ0xlZnQ9ezJ9IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj5cbiAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgIHRtdXggc2Vzc2lvbjoge3Byb2Nlc3MuZW52LkNMQVVERV9DT0RFX1RNVVhfU0VTU0lPTn1cbiAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgPFRleHQgZGltQ29sb3I+XG4gICAgICAgICAgICB7cHJvY2Vzcy5lbnYuQ0xBVURFX0NPREVfVE1VWF9QUkVGSVhfQ09ORkxJQ1RTXG4gICAgICAgICAgICAgID8gYERldGFjaDogJHtwcm9jZXNzLmVudi5DTEFVREVfQ09ERV9UTVVYX1BSRUZJWH0gJHtwcm9jZXNzLmVudi5DTEFVREVfQ09ERV9UTVVYX1BSRUZJWH0gZCAocHJlc3MgcHJlZml4IHR3aWNlIC0gJHtMT09NX1BST0RVQ1RfTkFNRX0gdXNlcyAke3Byb2Nlc3MuZW52LkNMQVVERV9DT0RFX1RNVVhfUFJFRklYfSlgXG4gICAgICAgICAgICAgIDogYERldGFjaDogJHtwcm9jZXNzLmVudi5DTEFVREVfQ09ERV9UTVVYX1BSRUZJWH0gZGB9XG4gICAgICAgICAgPC9UZXh0PlxuICAgICAgICA8L0JveD5cbiAgICAgICl9XG4gICAgICB7YW5ub3VuY2VtZW50ICYmIChcbiAgICAgICAgPEJveCBwYWRkaW5nTGVmdD17Mn0gZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgIHshcHJvY2Vzcy5lbnYuSVNfREVNTyAmJiBjb25maWcub2F1dGhBY2NvdW50Py5vcmdhbml6YXRpb25OYW1lICYmIChcbiAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgICBNZXNzYWdlIGZyb20ge2NvbmZpZy5vYXV0aEFjY291bnQub3JnYW5pemF0aW9uTmFtZX06XG4gICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgKX1cbiAgICAgICAgICA8VGV4dD57YW5ub3VuY2VtZW50fTwvVGV4dD5cbiAgICAgICAgPC9Cb3g+XG4gICAgICApfVxuICAgICAge3Nob3dTYW5kYm94U3RhdHVzICYmIChcbiAgICAgICAgPEJveCBwYWRkaW5nTGVmdD17Mn0gZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgIDxUZXh0IGNvbG9yPVwid2FybmluZ1wiPlxuICAgICAgICAgICAgWW91ciBiYXNoIGNvbW1hbmRzIHdpbGwgYmUgc2FuZGJveGVkLiBEaXNhYmxlIHdpdGggL3NhbmRib3guXG4gICAgICAgICAgPC9UZXh0PlxuICAgICAgICA8L0JveD5cbiAgICAgICl9XG4gICAgICB7XCJleHRlcm5hbFwiID09PSAnYW50JyAmJiAhcHJvY2Vzcy5lbnYuREVNT19WRVJTSU9OICYmIChcbiAgICAgICAgPEJveCBwYWRkaW5nTGVmdD17Mn0gZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlVzZSAvaXNzdWUgdG8gcmVwb3J0IG1vZGVsIGJlaGF2aW9yIGlzc3VlczwvVGV4dD5cbiAgICAgICAgPC9Cb3g+XG4gICAgICApfVxuICAgICAge1wiZXh0ZXJuYWxcIiA9PT0gJ2FudCcgJiYgIXByb2Nlc3MuZW52LkRFTU9fVkVSU0lPTiAmJiAoXG4gICAgICAgIDxCb3ggcGFkZGluZ0xlZnQ9ezJ9IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj5cbiAgICAgICAgICA8VGV4dCBjb2xvcj1cIndhcm5pbmdcIj5bQU5ULU9OTFldIExvZ3M6PC9UZXh0PlxuICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPlxuICAgICAgICAgICAgQVBJIGNhbGxzOiB7Z2V0RGlzcGxheVBhdGgoZ2V0RHVtcFByb21wdHNQYXRoKCkpfVxuICAgICAgICAgIDwvVGV4dD5cbiAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5EZWJ1ZyBsb2dzOiB7Z2V0RGlzcGxheVBhdGgoZ2V0RGVidWdMb2dQYXRoKCkpfTwvVGV4dD5cbiAgICAgICAgICB7aXNEZXRhaWxlZFByb2ZpbGluZ0VuYWJsZWQoKSAmJiAoXG4gICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgU3RhcnR1cCBQZXJmOiB7Z2V0RGlzcGxheVBhdGgoZ2V0U3RhcnR1cFBlcmZMb2dQYXRoKCkpfVxuICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgICl9XG4gICAgICAgIDwvQm94PlxuICAgICAgKX1cbiAgICAgIHtcImV4dGVybmFsXCIgPT09ICdhbnQnICYmIDxHYXRlT3ZlcnJpZGVzV2FybmluZyAvPn1cbiAgICAgIHtcImV4dGVybmFsXCIgPT09ICdhbnQnICYmIDxFeHBlcmltZW50RW5yb2xsbWVudE5vdGljZSAvPn1cbiAgICA8Lz5cbiAgKVxufVxuXG4iXSwibWFwcGluZ3MiOiI7QUFBQTtBQUNBLE9BQU8sS0FBS0EsS0FBSyxNQUFNLE9BQU87QUFDOUIsU0FBU0MsR0FBRyxFQUFFQyxJQUFJLEVBQUVDLEtBQUssUUFBUSxjQUFjO0FBQy9DLFNBQVNDLGVBQWUsUUFBUSxnQ0FBZ0M7QUFDaEUsU0FBU0MsV0FBVyxRQUFRLDBCQUEwQjtBQUN0RCxTQUNFQyxhQUFhLEVBQ2JDLHlCQUF5QixFQUN6QkMseUJBQXlCLEVBQ3pCQyxvQkFBb0IsRUFDcEJDLFlBQVksRUFDWkMscUJBQXFCLEVBQ3JCQyx5QkFBeUIsRUFDekJDLGtCQUFrQixRQUNiLDRCQUE0QjtBQUNuQyxTQUFTQyxRQUFRLFFBQVEsdUJBQXVCO0FBQ2hELFNBQVNDLGNBQWMsUUFBUSxxQkFBcUI7QUFDcEQsU0FBU0MsS0FBSyxRQUFRLFlBQVk7QUFDbEMsU0FBU0MsVUFBVSxRQUFRLGlCQUFpQjtBQUM1QyxTQUNFQyx3QkFBd0IsRUFDeEJDLGtCQUFrQixFQUNsQkMsMkJBQTJCLEVBQzNCQyxxQkFBcUIsUUFDaEIsa0JBQWtCO0FBQ3pCLFNBQVNDLGVBQWUsRUFBRUMsZ0JBQWdCLFFBQVEscUJBQXFCO0FBQ3ZFLFNBQVNDLG1CQUFtQixRQUFRLDBCQUEwQjtBQUM5RCxTQUFTQyxrQkFBa0IsUUFBUSxnQ0FBZ0M7QUFDbkUsU0FDRUMsV0FBVyxFQUNYQyxlQUFlLEVBQ2ZDLGVBQWUsUUFDVixvQkFBb0I7QUFDM0Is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