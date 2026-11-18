import { c as _c } from "react/compiler-runtime";
import figures from 'figures';
import React, { useCallback, useState } from 'react';
import type { CommandResultDisplay } from '../../commands.js';
import { DOCUMENTATION_URLS, LOOM_CLI_COMMAND } from '../../constants/product.js';
import { Box, color, Link, Text, useTheme } from '../../ink.js';
import { useKeybindings } from '../../keybindings/useKeybinding.js';
import type { ConfigScope } from '../../services/mcp/types.js';
import { describeMcpConfigFilePath } from '../../services/mcp/utils.js';
import { isDebugMode } from '../../utils/debug.js';
import { plural } from '../../utils/stringUtils.js';
import { ConfigurableShortcutHint } from '../ConfigurableShortcutHint.js';
import { Byline } from '../design-system/Byline.js';
import { Dialog } from '../design-system/Dialog.js';
import { KeyboardShortcutHint } from '../design-system/KeyboardShortcutHint.js';
import { McpParsingWarnings } from './McpParsingWarnings.js';
import type { AgentMcpServerInfo, ServerInfo } from './types.js';
type Props = {
  servers: ServerInfo[];
  agentServers?: AgentMcpServerInfo[];
  onSelectServer: (server: ServerInfo) => void;
  onSelectAgentServer?: (agentServer: AgentMcpServerInfo) => void;
  onComplete: (result?: string, options?: {
    display?: CommandResultDisplay;
  }) => void;
  defaultTab?: string;
};
type SelectableItem = {
  type: 'server';
  server: ServerInfo;
} | {
  type: 'agent-server';
  agentServer: AgentMcpServerInfo;
};

// Define scope order for display (constant, outside component)
// 'dynamic' (built-in) is rendered separately at the end
const SCOPE_ORDER: ConfigScope[] = ['project', 'local', 'user', 'enterprise'];

// Get scope heading parts (label is bold, path is grey)
function getScopeHeading(scope: ConfigScope): {
  label: string;
  path?: string;
} {
  switch (scope) {
    case 'project':
      return {
        label: 'Project MCPs',
        path: describeMcpConfigFilePath(scope)
      };
    case 'user':
      return {
        label: 'User MCPs',
        path: describeMcpConfigFilePath(scope)
      };
    case 'local':
      return {
        label: 'Local MCPs',
        path: describeMcpConfigFilePath(scope)
      };
    case 'enterprise':
      return {
        label: 'Enterprise MCPs'
      };
    case 'dynamic':
      return {
        label: 'Built-in MCPs',
        path: 'always available'
      };
    default:
      return {
        label: scope
      };
  }
}

// Group servers by scope
function groupServersByScope(serverList: ServerInfo[]): Map<ConfigScope, ServerInfo[]> {
  const groups = new Map<ConfigScope, ServerInfo[]>();
  for (const server of serverList) {
    const scope = server.scope;
    if (!groups.has(scope)) {
      groups.set(scope, []);
    }
    groups.get(scope)!.push(server);
  }
  // Sort servers within each group alphabetically
  for (const [, groupServers] of groups) {
    groupServers.sort((a, b) => a.name.localeCompare(b.name));
  }
  return groups;
}
export function MCPListPanel(t0) {
  const $ = _c(78);
  const {
    servers,
    agentServers: t1,
    onSelectServer,
    onSelectAgentServer,
    onComplete
  } = t0;
  let t2;
  if ($[0] !== t1) {
    t2 = t1 === undefined ? [] : t1;
    $[0] = t1;
    $[1] = t2;
  } else {
    t2 = $[1];
  }
  const agentServers = t2;
  const [theme] = useTheme();
  const [selectedIndex, setSelectedIndex] = useState(0);
  let t3;
  if ($[2] !== servers) {
    const regularServers = servers.filter(_temp);
    t3 = groupServersByScope(regularServers);
    $[2] = servers;
    $[3] = t3;
  } else {
    t3 = $[3];
  }
  const serversByScope = t3;
  let t4;
  if ($[4] !== servers) {
    t4 = servers.filter(_temp2).sort(_temp3);
    $[4] = servers;
    $[5] = t4;
  } else {
    t4 = $[5];
  }
  const claudeAiServers = t4;
  let t5;
  if ($[6] !== serversByScope) {
    t5 = (serversByScope.get("dynamic") ?? []).sort(_temp4);
    $[6] = serversByScope;
    $[7] = t5;
  } else {
    t5 = $[7];
  }
  const dynamicServers = t5;
  let t6;
  if ($[8] === Symbol.for("react.memo_cache_sentinel")) {
    t6 = getScopeHeading("dynamic");
    $[8] = t6;
  } else {
    t6 = $[8];
  }
  const dynamicHeading = t6;
  let items;
  if ($[9] !== agentServers || $[10] !== claudeAiServers || $[11] !== dynamicServers || $[12] !== serversByScope) {
    items = [];
    for (const scope of SCOPE_ORDER) {
      const scopeServers = serversByScope.get(scope) ?? [];
      for (const server of scopeServers) {
        items.push({
          type: "server",
          server
        });
      }
    }
    for (const server_0 of claudeAiServers) {
      items.push({
        type: "server",
        server: server_0
      });
    }
    for (const agentServer of agentServers) {
      items.push({
        type: "agent-server",
        agentServer
      });
    }
    for (const server_1 of dynamicServers) {
      items.push({
        type: "server",
        server: server_1
      });
    }
    $[9] = agentServers;
    $[10] = claudeAiServers;
    $[11] = dynamicServers;
    $[12] = serversByScope;
    $[13] = items;
  } else {
    items = $[13];
  }
  const selectableItems = items;
  let t7;
  if ($[14] !== onComplete) {
    t7 = () => {
      onComplete("MCP dialog dismissed", {
        display: "system"
      });
    };
    $[14] = onComplete;
    $[15] = t7;
  } else {
    t7 = $[15];
  }
  const handleCancel = t7;
  let t8;
  if ($[16] !== onSelectAgentServer || $[17] !== onSelectServer || $[18] !== selectableItems || $[19] !== selectedIndex) {
    t8 = () => {
      const item = selectableItems[selectedIndex];
      if (!item) {
        return;
      }
      if (item.type === "server") {
        onSelectServer(item.server);
      } else {
        if (item.type === "agent-server" && onSelectAgentServer) {
          onSelectAgentServer(item.agentServer);
        }
      }
    };
    $[16] = onSelectAgentServer;
    $[17] = onSelectServer;
    $[18] = selectableItems;
    $[19] = selectedIndex;
    $[20] = t8;
  } else {
    t8 = $[20];
  }
  const handleSelect = t8;
  let t10;
  let t9;
  if ($[21] !== selectableItems) {
    t9 = () => setSelectedIndex(prev => prev === 0 ? selectableItems.length - 1 : prev - 1);
    t10 = () => setSelectedIndex(prev_0 => prev_0 === selectableItems.length - 1 ? 0 : prev_0 + 1);
    $[21] = selectableItems;
    $[22] = t10;
    $[23] = t9;
  } else {
    t10 = $[22];
    t9 = $[23];
  }
  let t11;
  if ($[24] !== handleCancel || $[25] !== handleSelect || $[26] !== t10 || $[27] !== t9) {
    t11 = {
      "confirm:previous": t9,
      "confirm:next": t10,
      "confirm:yes": handleSelect,
      "confirm:no": handleCancel
    };
    $[24] = handleCancel;
    $[25] = handleSelect;
    $[26] = t10;
    $[27] = t9;
    $[28] = t11;
  } else {
    t11 = $[28];
  }
  let t12;
  if ($[29] === Symbol.for("react.memo_cache_sentinel")) {
    t12 = {
      context: "Confirmation"
    };
    $[29] = t12;
  } else {
    t12 = $[29];
  }
  useKeybindings(t11, t12);
  let t13;
  if ($[30] !== selectableItems) {
    t13 = server_2 => selectableItems.findIndex(item_0 => item_0.type === "server" && item_0.server === server_2);
    $[30] = selectableItems;
    $[31] = t13;
  } else {
    t13 = $[31];
  }
  const getServerIndex = t13;
  let t14;
  if ($[32] !== selectableItems) {
    t14 = agentServer_0 => selectableItems.findIndex(item_1 => item_1.type === "agent-server" && item_1.agentServer === agentServer_0);
    $[32] = selectableItems;
    $[33] = t14;
  } else {
    t14 = $[33];
  }
  const getAgentServerIndex = t14;
  let t15;
  if ($[34] === Symbol.for("react.memo_cache_sentinel")) {
    t15 = isDebugMode();
    $[34] = t15;
  } else {
    t15 = $[34];
  }
  const debugMode = t15;
  let t16;
  if ($[35] !== servers) {
    t16 = servers.some(_temp5);
    $[35] = servers;
    $[36] = t16;
  } else {
    t16 = $[36];
  }
  const hasFailedClients = t16;
  if (servers.length === 0 && agentServers.length === 0) {
    return null;
  }
  let t17;
  if ($[37] !== getServerIndex || $[38] !== selectedIndex || $[39] !== theme) {
    t17 = server_3 => {
      const index = getServerIndex(server_3);
      const isSelected = selectedIndex === index;
      let statusIcon;
      let statusText;
      if (server_3.client.type === "disabled") {
        statusIcon = color("inactive", theme)(figures.radioOff);
        statusText = "disabled";
      } else {
        if (server_3.client.type === "connected") {
          statusIcon = color("success", theme)(figures.tick);
          statusText = "connected";
        } else {
          if (server_3.client.type === "pending") {
            statusIcon = color("inactive", theme)(figures.radioOff);
            const {
              reconnectAttempt,
              maxReconnectAttempts
            } = server_3.client;
            if (reconnectAttempt && maxReconnectAttempts) {
              statusText = `reconnecting (${reconnectAttempt}/${maxReconnectAttempts})…`;
            } else {
              statusText = "connecting\u2026";
            }
          } else {
            if (server_3.client.type === "needs-auth") {
              statusIcon = color("warning", theme)(figures.triangleUpOutline);
              statusText = "needs authentication";
            } else {
              statusIcon = color("error", theme)(figures.cross);
              statusText = "failed";
            }
          }
        }
      }
      return <Box key={`${server_3.name}-${index}`}><Text color={isSelected ? "suggestion" : undefined}>{isSelected ? `${figures.pointer} ` : "  "}</Text><Text color={isSelected ? "suggestion" : undefined}>{server_3.name}</Text><Text dimColor={!isSelected}> · {statusIcon} </Text><Text dimColor={!isSelected}>{statusText}</Text></Box>;
    };
    $[37] = getServerIndex;
    $[38] = selectedIndex;
    $[39] = theme;
    $[40] = t17;
  } else {
    t17 = $[40];
  }
  const renderServerItem = t17;
  let t18;
  if ($[41] !== getAgentServerIndex || $[42] !== selectedIndex || $[43] !== theme) {
    t18 = agentServer_1 => {
      const index_0 = getAgentServerIndex(agentServer_1);
      const isSelected_0 = selectedIndex === index_0;
      const statusIcon_0 = agentServer_1.needsAuth ? color("warning", theme)(figures.triangleUpOutline) : color("inactive", theme)(figures.radioOff);
      const statusText_0 = agentServer_1.needsAuth ? "may need auth" : "agent-only";
      return <Box key={`agent-${agentServer_1.name}-${index_0}`}><Text color={isSelected_0 ? "suggestion" : undefined}>{isSelected_0 ? `${figures.pointer} ` : "  "}</Text><Text color={isSelected_0 ? "suggestion" : undefined}>{agentServer_1.name}</Text><Text dimColor={!isSelected_0}> · {statusIcon_0} </Text><Text dimColor={!isSelected_0}>{statusText_0}</Text></Box>;
    };
    $[41] = getAgentServerIndex;
    $[42] = selectedIndex;
    $[43] = theme;
    $[44] = t18;
  } else {
    t18 = $[44];
  }
  const renderAgentServerItem = t18;
  const totalServers = servers.length + agentServers.length;
  let t19;
  if ($[45] === Symbol.for("react.memo_cache_sentinel")) {
    t19 = <McpParsingWarnings />;
    $[45] = t19;
  } else {
    t19 = $[45];
  }
  let t20;
  if ($[46] !== totalServers) {
    t20 = plural(totalServers, "server");
    $[46] = totalServers;
    $[47] = t20;
  } else {
    t20 = $[47];
  }
  const t21 = `${totalServers} ${t20}`;
  let t22;
  if ($[48] !== renderServerItem || $[49] !== serversByScope) {
    t22 = SCOPE_ORDER.map(scope_0 => {
      const scopeServers_0 = serversByScope.get(scope_0);
      if (!scopeServers_0 || scopeServers_0.length === 0) {
        return null;
      }
      const heading = getScopeHeading(scope_0);
      return <Box key={scope_0} flexDirection="column" marginBottom={1}><Box paddingLeft={2}><Text bold={true}>{heading.label}</Text>{heading.path && <Text dimColor={true}> ({heading.path})</Text>}</Box>{scopeServers_0.map(server_4 => renderServerItem(server_4))}</Box>;
    });
    $[48] = renderServerItem;
    $[49] = serversByScope;
    $[50] = t22;
  } else {
    t22 = $[50];
  }
  let t23;
  if ($[51] !== claudeAiServers || $[52] !== renderServerItem) {
    t23 = claudeAiServers.length > 0 && <Box flexDirection="column" marginBottom={1}><Box paddingLeft={2}><Text bold={true}>loom.aicoda.tech</Text></Box>{claudeAiServers.map(server_5 => renderServerItem(server_5))}</Box>;
    $[51] = claudeAiServers;
    $[52] = renderServerItem;
    $[53] = t23;
  } else {
    t23 = $[53];
  }
  let t24;
  if ($[54] !== agentServers || $[55] !== renderAgentServerItem) {
    t24 = agentServers.length > 0 && <Box flexDirection="column" marginBottom={1}><Box paddingLeft={2}><Text bold={true}>Agent MCPs</Text></Box>{[...new Set(agentServers.flatMap(_temp6))].map(agentName => <Box key={agentName} flexDirection="column" marginTop={1}><Box paddingLeft={2}><Text dimColor={true}>@{agentName}</Text></Box>{agentServers.filter(s_3 => s_3.sourceAgents.includes(agentName)).map(agentServer_2 => renderAgentServerItem(agentServer_2))}</Box>)}</Box>;
    $[54] = agentServers;
    $[55] = renderAgentServerItem;
    $[56] = t24;
  } else {
    t24 = $[56];
  }
  let t25;
  if ($[57] !== dynamicServers || $[58] !== renderServerItem) {
    t25 = dynamicServers.length > 0 && <Box flexDirection="column" marginBottom={1}><Box paddingLeft={2}><Text bold={true}>{dynamicHeading.label}</Text>{dynamicHeading.path && <Text dimColor={true}> ({dynamicHeading.path})</Text>}</Box>{dynamicServers.map(server_6 => renderServerItem(server_6))}</Box>;
    $[57] = dynamicServers;
    $[58] = renderServerItem;
    $[59] = t25;
  } else {
    t25 = $[59];
  }
  let t26;
  if ($[60] !== hasFailedClients) {
    t26 = hasFailedClients && <Text dimColor={true}>{debugMode ? "\u203B Error logs shown inline with --debug" : `\u203B Run ${LOOM_CLI_COMMAND} --debug to see error logs`}</Text>;
    $[60] = hasFailedClients;
    $[61] = t26;
  } else {
    t26 = $[61];
  }
  let t27;
  if ($[62] === Symbol.for("react.memo_cache_sentinel")) {
    t27 = <Text dimColor={true}><Link url={DOCUMENTATION_URLS.mcp}>{DOCUMENTATION_URLS.mcp}</Link>{" "}for help</Text>;
    $[62] = t27;
  } else {
    t27 = $[62];
  }
  let t28;
  if ($[63] !== t26) {
    t28 = <Box flexDirection="column">{t26}{t27}</Box>;
    $[63] = t26;
    $[64] = t28;
  } else {
    t28 = $[64];
  }
  let t29;
  if ($[65] !== t22 || $[66] !== t23 || $[67] !== t24 || $[68] !== t25 || $[69] !== t28) {
    t29 = <Box flexDirection="column">{t22}{t23}{t24}{t25}{t28}</Box>;
    $[65] = t22;
    $[66] = t23;
    $[67] = t24;
    $[68] = t25;
    $[69] = t28;
    $[70] = t29;
  } else {
    t29 = $[70];
  }
  let t30;
  if ($[71] !== handleCancel || $[72] !== t21 || $[73] !== t29) {
    t30 = <Dialog title="Manage MCP servers" subtitle={t21} onCancel={handleCancel} hideInputGuide={true}>{t29}</Dialog>;
    $[71] = handleCancel;
    $[72] = t21;
    $[73] = t29;
    $[74] = t30;
  } else {
    t30 = $[74];
  }
  let t31;
  if ($[75] === Symbol.for("react.memo_cache_sentinel")) {
    t31 = <Box paddingX={1}><Text dimColor={true} italic={true}><Byline><KeyboardShortcutHint shortcut={"\u2191\u2193"} action="navigate" /><KeyboardShortcutHint shortcut="Enter" action="confirm" /><ConfigurableShortcutHint action="confirm:no" context="Confirmation" fallback="Esc" description="cancel" /></Byline></Text></Box>;
    $[75] = t31;
  } else {
    t31 = $[75];
  }
  let t32;
  if ($[76] !== t30) {
    t32 = <Box flexDirection="column">{t19}{t30}{t31}</Box>;
    $[76] = t30;
    $[77] = t32;
  } else {
    t32 = $[77];
  }
  return t32;
}
function _temp6(s_2) {
  return s_2.sourceAgents;
}
function _temp5(s_1) {
  return s_1.client.type === "failed";
}
function _temp4(a_0, b_0) {
  return a_0.name.localeCompare(b_0.name);
}
function _temp3(a, b) {
  return a.name.localeCompare(b.name);
}
function _temp2(s_0) {
  return s_0.client.config.type === "loom-proxy";
}
function _temp(s) {
  return s.client.config.type !== "loom-proxy";
}
//# sourceMappingURL=data:application/json;charset=utf-8;base64,eyJ2ZXJzaW9uIjozLCJuYW1lcyI6WyJmaWd1cmVzIiwiUmVhY3QiLCJ1c2VDYWxsYmFjayIsInVzZVN0YXRlIiwiQ29tbWFuZFJlc3VsdERpc3BsYXkiLCJCb3giLCJjb2xvciIsIkxpbmsiLCJUZXh0IiwidXNlVGhlbWUiLCJ1c2VLZXliaW5kaW5ncyIsIkNvbmZpZ1Njb3BlIiwiZGVzY3JpYmVNY3BDb25maWdGaWxlUGF0aCIsImlzRGVidWdNb2RlIiwicGx1cmFsIiwiQ29uZmlndXJhYmxlU2hvcnRjdXRIaW50IiwiQnlsaW5lIiwiRGlhbG9nIiwiS2V5Ym9hcmRTaG9ydGN1dEhpbnQiLCJNY3BQYXJzaW5nV2FybmluZ3MiLCJBZ2VudE1jcFNlcnZlckluZm8iLCJTZXJ2ZXJJbmZvIiwiUHJvcHMiLCJzZXJ2ZXJzIiwiYWdlbnRTZXJ2ZXJzIiwib25TZWxlY3RTZXJ2ZXIiLCJzZXJ2ZXIiLCJvblNlbGVjdEFnZW50U2VydmVyIiwiYWdlbnRTZXJ2ZXIiLCJvbkNvbXBsZXRlIiwicmVzdWx0Iiwib3B0aW9ucyIsImRpc3BsYXkiLCJkZWZhdWx0VGFiIiwiU2VsZWN0YWJsZUl0ZW0iLCJ0eXBlIiwiU0NPUEVfT1JERVIiLCJnZXRTY29wZUhlYWRpbmciLCJzY29wZSIsImxhYmVsIiwicGF0aCIsImdyb3VwU2VydmVyc0J5U2NvcGUiLCJzZXJ2ZXJMaXN0IiwiTWFwIiwiZ3JvdXBzIiwiaGFzIiwic2V0IiwiZ2V0IiwicHVzaCIsImdyb3VwU2VydmVycyIsInNvcnQiLCJhIiwiYiIsIm5hbWUiLCJsb2NhbGVDb21wYXJlIiwiTUNQTGlzdFBhbmVsIiwidDAiLCIkIiwiX2MiLCJ0MSIsInQyIiwidW5kZWZpbmVkIiwidGhlbWUiLCJzZWxlY3RlZEluZGV4Iiwic2V0U2VsZWN0ZWRJbmRleCIsInQzIiwicmVndWxhclNlcnZlcnMiLCJmaWx0ZXIiLCJfdGVtcCIsInNlcnZlcnNCeVNjb3BlIiwidDQiLCJfdGVtcDIiLCJfdGVtcDMiLCJjbGF1ZGVBaVNlcnZlcnMiLCJ0NSIsIl90ZW1wNCIsImR5bmFtaWNTZXJ2ZXJzIiwidDYiLCJTeW1ib2wiLCJmb3IiLCJkeW5hbWljSGVhZGluZyIsIml0ZW1zIiwic2NvcGVTZXJ2ZXJzIiwic2VydmVyXzAiLCJzZXJ2ZXJfMSIsInNlbGVjdGFibGVJdGVtcyIsInQ3IiwiaGFuZGxlQ2FuY2VsIiwidDgiLCJpdGVtIiwiaGFuZGxlU2VsZWN0IiwidDEwIiwidDkiLCJwcmV2IiwibGVuZ3RoIiwicHJldl8wIiwidDExIiwidDEyIiwiY29udGV4dCIsInQxMyIsInNlcnZlcl8yIiwiZmluZEluZGV4IiwiaXRlbV8wIiwiZ2V0U2VydmVySW5kZXgiLCJ0MTQiLCJhZ2VudFNlcnZlcl8wIiwiaXRlbV8xIiwiZ2V0QWdlbnRTZXJ2ZXJJbmRleCIsInQxNSIsImRlYnVnTW9kZSIsInQxNiIsInNvbWUiLCJfdGVtcDUiLCJoYXNGYWlsZWRDbGllbnRzIiwidDE3Iiwic2VydmVyXzMiLCJpbmRleCIsImlzU2VsZWN0ZWQiLCJzdGF0dXNJY29uIiwic3RhdHVzVGV4dCIsImNsaWVudCIsInJhZGlvT2ZmIiwidGljayIsInJlY29ubmVjdEF0dGVtcHQiLCJtYXhSZWNvbm5lY3RBdHRlbXB0cyIsInRyaWFuZ2xlVXBPdXRsaW5lIiwiY3Jvc3MiLCJwb2ludGVyIiwicmVuZGVyU2VydmVySXRlbSIsInQxOCIsImFnZW50U2VydmVyXzEiLCJpbmRleF8wIiwiaXNTZWxlY3RlZF8wIiwic3RhdHVzSWNvbl8wIiwibmVlZHNBdXRoIiwic3RhdHVzVGV4dF8wIiwicmVuZGVyQWdlbnRTZXJ2ZXJJdGVtIiwidG90YWxTZXJ2ZXJzIiwidDE5IiwidDIwIiwidDIxIiwidDIyIiwibWFwIiwic2NvcGVfMCIsInNjb3BlU2VydmVyc18wIiwiaGVhZGluZyIsInNlcnZlcl80IiwidDIzIiwic2VydmVyXzUiLCJ0MjQiLCJTZXQiLCJmbGF0TWFwIiwiX3RlbXA2IiwiYWdlbnROYW1lIiwic18zIiwicyIsInNvdXJjZUFnZW50cyIsImluY2x1ZGVzIiwiYWdlbnRTZXJ2ZXJfMiIsInQyNSIsInNlcnZlcl82IiwidDI2IiwidDI3IiwidDI4IiwidDI5IiwidDMwIiwidDMxIiwidDMyIiwic18yIiwic18xIiwiYV8wIiwiYl8wIiwic18wIiwiY29uZmlnIl0sInNvdXJjZXMiOlsiTUNQTGlzdFBhbmVsLnRzeCJdLCJzb3VyY2VzQ29udGVudCI6WyJpbXBvcnQgZmlndXJlcyBmcm9tICdmaWd1cmVzJ1xuaW1wb3J0IFJlYWN0LCB7IHVzZUNhbGxiYWNrLCB1c2VTdGF0ZSB9IGZyb20gJ3JlYWN0J1xuaW1wb3J0IHR5cGUgeyBDb21tYW5kUmVzdWx0RGlzcGxheSB9IGZyb20gJy4uLy4uL2NvbW1hbmRzLmpzJ1xuaW1wb3J0IHsgRE9DVU1FTlRBVElPTl9VUkxTLCBMT09NX0NMSV9DT01NQU5EIH0gZnJvbSAnLi4vLi4vY29uc3RhbnRzL3Byb2R1Y3QuanMnXG5pbXBvcnQgeyBCb3gsIGNvbG9yLCBMaW5rLCBUZXh0LCB1c2VUaGVtZSB9IGZyb20gJy4uLy4uL2luay5qcydcbmltcG9ydCB7IHVzZUtleWJpbmRpbmdzIH0gZnJvbSAnLi4vLi4va2V5YmluZGluZ3MvdXNlS2V5YmluZGluZy5qcydcbmltcG9ydCB0eXBlIHsgQ29uZmlnU2NvcGUgfSBmcm9tICcuLi8uLi9zZXJ2aWNlcy9tY3AvdHlwZXMuanMnXG5pbXBvcnQgeyBkZXNjcmliZU1jcENvbmZpZ0ZpbGVQYXRoIH0gZnJvbSAnLi4vLi4vc2VydmljZXMvbWNwL3V0aWxzLmpzJ1xuaW1wb3J0IHsgaXNEZWJ1Z01vZGUgfSBmcm9tICcuLi8uLi91dGlscy9kZWJ1Zy5qcydcbmltcG9ydCB7IHBsdXJhbCB9IGZyb20gJy4uLy4uL3V0aWxzL3N0cmluZ1V0aWxzLmpzJ1xuaW1wb3J0IHsgQ29uZmlndXJhYmxlU2hvcnRjdXRIaW50IH0gZnJvbSAnLi4vQ29uZmlndXJhYmxlU2hvcnRjdXRIaW50LmpzJ1xuaW1wb3J0IHsgQnlsaW5lIH0gZnJvbSAnLi4vZGVzaWduLXN5c3RlbS9CeWxpbmUuanMnXG5pbXBvcnQgeyBEaWFsb2cgfSBmcm9tICcuLi9kZXNpZ24tc3lzdGVtL0RpYWxvZy5qcydcbmltcG9ydCB7IEtleWJvYXJkU2hvcnRjdXRIaW50IH0gZnJvbSAnLi4vZGVzaWduLXN5c3RlbS9LZXlib2FyZFNob3J0Y3V0SGludC5qcydcbmltcG9ydCB7IE1jcFBhcnNpbmdXYXJuaW5ncyB9IGZyb20gJy4vTWNwUGFyc2luZ1dhcm5pbmdzLmpzJ1xuaW1wb3J0IHR5cGUgeyBBZ2VudE1jcFNlcnZlckluZm8sIFNlcnZlckluZm8gfSBmcm9tICcuL3R5cGVzLmpzJ1xuXG50eXBlIFByb3BzID0ge1xuICBzZXJ2ZXJzOiBTZXJ2ZXJJbmZvW11cbiAgYWdlbnRTZXJ2ZXJzPzogQWdlbnRNY3BTZXJ2ZXJJbmZvW11cbiAgb25TZWxlY3RTZXJ2ZXI6IChzZXJ2ZXI6IFNlcnZlckluZm8pID0+IHZvaWRcbiAgb25TZWxlY3RBZ2VudFNlcnZlcj86IChhZ2VudFNlcnZlcjogQWdlbnRNY3BTZXJ2ZXJJbmZvKSA9PiB2b2lkXG4gIG9uQ29tcGxldGU6IChcbiAgICByZXN1bHQ/OiBzdHJpbmcsXG4gICAgb3B0aW9ucz86IHsgZGlzcGxheT86IENvbW1hbmRSZXN1bHREaXNwbGF5IH0sXG4gICkgPT4gdm9pZFxuICBkZWZhdWx0VGFiPzogc3RyaW5nXG59XG5cbnR5cGUgU2VsZWN0YWJsZUl0ZW0gPVxuICB8IHsgdHlwZTogJ3NlcnZlcic7IHNlcnZlcjogU2VydmVySW5mbyB9XG4gIHwgeyB0eXBlOiAnYWdlbnQtc2VydmVyJzsgYWdlbnRTZXJ2ZXI6IEFnZW50TWNwU2VydmVySW5mbyB9XG5cbi8vIERlZmluZSBzY29wZSBvcmRlciBmb3IgZGlzcGxheSAoY29uc3RhbnQsIG91dHNpZGUgY29tcG9uZW50KVxuLy8gJ2R5bmFtaWMnIChidWlsdC1pbikgaXMgcmVuZGVyZWQgc2VwYXJhdGVseSBhdCB0aGUgZW5kXG5jb25zdCBTQ09QRV9PUkRFUjogQ29uZmlnU2NvcGVbXSA9IFsncHJvamVjdCcsICdsb2NhbCcsICd1c2VyJywgJ2VudGVycHJpc2UnXVxuXG4vLyBHZXQgc2NvcGUgaGVhZGluZyBwYXJ0cyAobGFiZWwgaXMgYm9sZCwgcGF0aCBpcyBncmV5KVxuZnVuY3Rpb24gZ2V0U2NvcGVIZWFkaW5nKHNjb3BlOiBDb25maWdTY29wZSk6IHsgbGFiZWw6IHN0cmluZzsgcGF0aD86IHN0cmluZyB9IHtcbiAgc3dpdGNoIChzY29wZSkge1xuICAgIGNhc2UgJ3Byb2plY3QnOlxuICAgICAgcmV0dXJuIHsgbGFiZWw6ICdQcm9qZWN0IE1DUHMnLCBwYXRoOiBkZXNjcmliZU1jcENvbmZpZ0ZpbGVQYXRoKHNjb3BlKSB9XG4gICAgY2FzZSAndXNlcic6XG4gICAgICByZXR1cm4geyBsYWJlbDogJ1VzZXIgTUNQcycsIHBhdGg6IGRlc2NyaWJlTWNwQ29uZmlnRmlsZVBhdGgoc2NvcGUpIH1cbiAgICBjYXNlICdsb2NhbCc6XG4gICAgICByZXR1cm4geyBsYWJlbDogJ0xvY2FsIE1DUHMnLCBwYXRoOiBkZXNjcmliZU1jcENvbmZpZ0ZpbGVQYXRoKHNjb3BlKSB9XG4gICAgY2FzZSAnZW50ZXJwcmlzZSc6XG4gICAgICByZXR1cm4geyBsYWJlbDogJ0VudGVycHJpc2UgTUNQcycgfVxuICAgIGNhc2UgJ2R5bmFtaWMnOlxuICAgICAgcmV0dXJuIHsgbGFiZWw6ICdCdWlsdC1pbiBNQ1BzJywgcGF0aDogJ2Fsd2F5cyBhdmFpbGFibGUnIH1cbiAgICBkZWZhdWx0OlxuICAgICAgcmV0dXJuIHsgbGFiZWw6IHNjb3BlIH1cbiAgfVxufVxuXG4vLyBHcm91cCBzZXJ2ZXJzIGJ5IHNjb3BlXG5mdW5jdGlvbiBncm91cFNlcnZlcnNCeVNjb3BlKFxuICBzZXJ2ZXJMaXN0OiBTZXJ2ZXJJbmZvW10sXG4pOiBNYXA8Q29uZmlnU2NvcGUsIFNlcnZlckluZm9bXT4ge1xuICBjb25zdCBncm91cHMgPSBuZXcgTWFwPENvbmZpZ1Njb3BlLCBTZXJ2ZXJJbmZvW10+KClcbiAgZm9yIChjb25zdCBzZXJ2ZXIgb2Ygc2VydmVyTGlzdCkge1xuICAgIGNvbnN0IHNjb3BlID0gc2VydmVyLnNjb3BlXG4gICAgaWYgKCFncm91cHMuaGFzKHNjb3BlKSkge1xuICAgICAgZ3JvdXBzLnNldChzY29wZSwgW10pXG4gICAgfVxuICAgIGdyb3Vwcy5nZXQoc2NvcGUpIS5wdXNoKHNlcnZlcilcbiAgfVxuICAvLyBTb3J0IHNlcnZlcnMgd2l0aGluIGVhY2ggZ3JvdXAgYWxwaGFiZXRpY2FsbHlcbiAgZm9yIChjb25zdCBbLCBncm91cFNlcnZlcnNdIG9mIGdyb3Vwcykge1xuICAgIGdyb3VwU2VydmVycy5zb3J0KChhLCBiKSA9PiBhLm5hbWUubG9jYWxlQ29tcGFyZShiLm5hbWUpKVxuICB9XG4gIHJldHVybiBncm91cHNcbn1cblxuZXhwb3J0IGZ1bmN0aW9uIE1DUExpc3RQYW5lbCh7XG4gIHNlcnZlcnMsXG4gIGFnZW50U2VydmVycyA9IFtdLFxuICBvblNlbGVjdFNlcnZlcixcbiAgb25TZWxlY3RBZ2VudFNlcnZlcixcbiAgb25Db21wbGV0ZSxcbn06IFByb3BzKTogUmVhY3QuUmVhY3ROb2RlIHtcbiAgY29uc3QgW3RoZW1lXSA9IHVzZVRoZW1lKClcbiAgY29uc3QgW3NlbGVjdGVkSW5kZXgsIHNldFNlbGVjdGVkSW5kZXhdID0gdXNlU3RhdGUoMClcblxuICAvLyBOb24tY2xhdWRlYWkgc2VydmVycyBncm91cGVkIGJ5IHNjb3BlXG4gIGNvbnN0IHNlcnZlcnNCeVNjb3BlID0gUmVhY3QudXNlTWVtbygoKSA9PiB7XG4gICAgY29uc3QgcmVndWxhclNlcnZlcnMgPSBzZXJ2ZXJzLmZpbHRlcihcbiAgICAgIHMgPT4gcy5jbGllbnQuY29uZmlnLnR5cGUgIT09ICdjbGF1ZGVhaS1wcm94eScsXG4gICAgKVxuICAgIHJldHVybiBncm91cFNlcnZlcnNCeVNjb3BlKHJlZ3VsYXJTZXJ2ZXJzKVxuICB9LCBbc2VydmVyc10pXG5cbiAgY29uc3QgY2xhdWRlQWlTZXJ2ZXJzID0gUmVhY3QudXNlTWVtbyhcbiAgICAoKSA9PlxuICAgICAgc2VydmVyc1xuICAgICAgICAuZmlsdGVyKHMgPT4gcy5jbGllbnQuY29uZmlnLnR5cGUgPT09ICdjbGF1ZGVhaS1wcm94eScpXG4gICAgICAgIC5zb3J0KChhLCBiKSA9PiBhLm5hbWUubG9jYWxlQ29tcGFyZShiLm5hbWUpKSxcbiAgICBbc2VydmVyc10sXG4gIClcblxuICAvLyBCdWlsdC1pbiAoZHluYW1pYykgc2VydmVycyAtIHJlbmRlcmVkIGxhc3RcbiAgY29uc3QgZHluYW1pY1NlcnZlcnMgPSBSZWFjdC51c2VNZW1vKFxuICAgICgpID0+XG4gICAgICAoc2VydmVyc0J5U2NvcGUuZ2V0KCdkeW5hbWljJykgPz8gW10pLnNvcnQoKGEsIGIpID0+XG4gICAgICAgIGEubmFtZS5sb2NhbGVDb21wYXJlKGIubmFtZSksXG4gICAgICApLFxuICAgIFtzZXJ2ZXJzQnlTY29wZV0sXG4gIClcblxuICAvLyBQcmUtY29tcHV0ZSBkeW5hbWljIGhlYWRpbmcgZm9yIHJlbmRlclxuICBjb25zdCBkeW5hbWljSGVhZGluZyA9IGdldFNjb3BlSGVhZGluZygnZHluYW1pYycpXG5cbiAgLy8gQnVpbGQgZmxhdCBsaXN0IG9mIHNlbGVjdGFibGUgaXRlbXMgaW4gZGlzcGxheSBvcmRlclxuICBjb25zdCBzZWxlY3RhYmxlSXRlbXMgPSBSZWFjdC51c2VNZW1vKCgpID0+IHtcbiAgICBjb25zdCBpdGVtczogU2VsZWN0YWJsZUl0ZW1bXSA9IFtdXG4gICAgZm9yIChjb25zdCBzY29wZSBvZiBTQ09QRV9PUkRFUikge1xuICAgICAgY29uc3Qgc2NvcGVTZXJ2ZXJzID0gc2VydmVyc0J5U2NvcGUuZ2V0KHNjb3BlKSA/PyBbXVxuICAgICAgZm9yIChjb25zdCBzZXJ2ZXIgb2Ygc2NvcGVTZXJ2ZXJzKSB7XG4gICAgICAgIGl0ZW1zLnB1c2goeyB0eXBlOiAnc2VydmVyJywgc2VydmVyIH0pXG4gICAgICB9XG4gICAgfVxuICAgIGZvciAoY29uc3Qgc2VydmVyIG9mIGNsYXVkZUFpU2VydmVycykge1xuICAgICAgaXRlbXMucHVzaCh7IHR5cGU6ICdzZXJ2ZXInLCBzZXJ2ZXIgfSlcbiAgICB9XG4gICAgZm9yIChjb25zdCBhZ2VudFNlcnZlciBvZiBhZ2VudFNlcnZlcnMpIHtcbiAgICAgIGl0ZW1zLnB1c2goeyB0eXBlOiAnYWdlbnQtc2VydmVyJywgYWdlbnRTZXJ2ZXIgfSlcbiAgICB9XG4gICAgLy8gRHluYW1pYyAoYnVpbHQtaW4pIHNlcnZlcnMgY29tZSBsYXN0XG4gICAgZm9yIChjb25zdCBzZXJ2ZXIgb2YgZHluYW1pY1NlcnZlcnMpIHtcbiAgICAgIGl0ZW1zLnB1c2goeyB0eXBlOiAnc2VydmVyJywgc2VydmVyIH0pXG4gICAgfVxuICAgIHJldHVybiBpdGVtc1xuICB9LCBbc2VydmVyc0J5U2NvcGUsIGNsYXVkZUFpU2VydmVycywgYWdlbnRTZXJ2ZXJzLCBkeW5hbWljU2VydmVyc10pXG5cbiAgY29uc3QgaGFuZGxlQ2FuY2VsID0gdXNlQ2FsbGJhY2soKCk6IHZvaWQgPT4ge1xuICAgIG9uQ29tcGxldGUoJ01DUCBkaWFsb2cgZGlzbWlzc2VkJywge1xuICAgICAgZGlzcGxheTogJ3N5c3RlbScsXG4gICAgfSlcbiAgfSwgW29uQ29tcGxldGVdKVxuXG4gIGNvbnN0IGhhbmRsZVNlbGVjdCA9IHVzZUNhbGxiYWNrKCgpOiB2b2lkID0+IHtcbiAgICBjb25zdCBpdGVtID0gc2VsZWN0YWJsZUl0ZW1zW3NlbGVjdGVkSW5kZXhdXG4gICAgaWYgKCFpdGVtKSByZXR1cm5cbiAgICBpZiAoaXRlbS50eXBlID09PSAnc2VydmVyJykge1xuICAgICAgb25TZWxlY3RTZXJ2ZXIoaXRlbS5zZXJ2ZXIpXG4gICAgfSBlbHNlIGlmIChpdGVtLnR5cGUgPT09ICdhZ2VudC1zZXJ2ZXInICYmIG9uU2VsZWN0QWdlbnRTZXJ2ZXIpIHtcbiAgICAgIG9uU2VsZWN0QWdlbnRTZXJ2ZXIoaXRlbS5hZ2VudFNlcnZlcilcbiAgICB9XG4gIH0sIFtzZWxlY3RhYmxlSXRlbXMsIHNlbGVjdGVkSW5kZXgsIG9uU2VsZWN0U2VydmVyLCBvblNlbGVjdEFnZW50U2VydmVyXSlcblxuICAvLyBVc2UgY29uZmlndXJhYmxlIGtleWJpbmRpbmdzIGZvciBuYXZpZ2F0aW9uIGFuZCBzZWxlY3Rpb25cbiAgdXNlS2V5YmluZGluZ3MoXG4gICAge1xuICAgICAgJ2NvbmZpcm06cHJldmlvdXMnOiAoKSA9PlxuICAgICAgICBzZXRTZWxlY3RlZEluZGV4KHByZXYgPT5cbiAgICAgICAgICBwcmV2ID09PSAwID8gc2VsZWN0YWJsZUl0ZW1zLmxlbmd0aCAtIDEgOiBwcmV2IC0gMSxcbiAgICAgICAgKSxcbiAgICAgICdjb25maXJtOm5leHQnOiAoKSA9PlxuICAgICAgICBzZXRTZWxlY3RlZEluZGV4KHByZXYgPT5cbiAgICAgICAgICBwcmV2ID09PSBzZWxlY3RhYmxlSXRlbXMubGVuZ3RoIC0gMSA/IDAgOiBwcmV2ICsgMSxcbiAgICAgICAgKSxcbiAgICAgICdjb25maXJtOnllcyc6IGhhbmRsZVNlbGVjdCxcbiAgICAgICdjb25maXJtOm5vJzogaGFuZGxlQ2FuY2VsLFxuICAgIH0sXG4gICAgeyBjb250ZXh0OiAnQ29uZmlybWF0aW9uJyB9LFxuICApXG5cbiAgLy8gQnVpbGQgaW5kZXggbG9va3VwIGZvciBlYWNoIHNlcnZlclxuICBjb25zdCBnZXRTZXJ2ZXJJbmRleCA9IChzZXJ2ZXI6IFNlcnZlckluZm8pOiBudW1iZXIgPT4ge1xuICAgIHJldHVybiBzZWxlY3RhYmxlSXRlbXMuZmluZEluZGV4KFxuICAgICAgaXRlbSA9PiBpdGVtLnR5cGUgPT09ICdzZXJ2ZXInICYmIGl0ZW0uc2VydmVyID09PSBzZXJ2ZXIsXG4gICAgKVxuICB9XG5cbiAgY29uc3QgZ2V0QWdlbnRTZXJ2ZXJJbmRleCA9IChhZ2VudFNlcnZlcjogQWdlbnRNY3BTZXJ2ZXJJbmZvKTogbnVtYmVyID0+IHtcbiAgICByZXR1cm4gc2VsZWN0YWJsZUl0ZW1zLmZpbmRJbmRleChcbiAgICAgIGl0ZW0gPT4gaXRlbS50eXBlID09PSAnYWdlbnQtc2VydmVyJyAmJiBpdGVtLmFnZW50U2VydmVyID09PSBhZ2VudFNlcnZlcixcbiAgICApXG4gIH1cblxuICBjb25zdCBkZWJ1Z01vZGUgPSBpc0RlYnVnTW9kZSgpXG4gIGNvbnN0IGhhc0ZhaWxlZENsaWVudHMgPSBzZXJ2ZXJzLnNvbWUocyA9PiBzLmNsaWVudC50eXBlID09PSAnZmFpbGVkJylcblxuICBpZiAoc2VydmVycy5sZW5ndGggPT09IDAgJiYgYWdlbnRTZXJ2ZXJzLmxlbmd0aCA9PT0gMCkge1xuICAgIHJldHVybiBudWxsXG4gIH1cblxuICBjb25zdCByZW5kZXJTZXJ2ZXJJdGVtID0gKHNlcnZlcjogU2VydmVySW5mbyk6IFJlYWN0LlJlYWN0Tm9kZSA9PiB7XG4gICAgY29uc3QgaW5kZXggPSBnZXRTZXJ2ZXJJbmRleChzZXJ2ZXIpXG4gICAgY29uc3QgaXNTZWxlY3RlZCA9IHNlbGVjdGVkSW5kZXggPT09IGluZGV4XG4gICAgbGV0IHN0YXR1c0ljb24gPSAnJ1xuICAgIGxldCBzdGF0dXNUZXh0ID0gJydcblxuICAgIGlmIChzZXJ2ZXIuY2xpZW50LnR5cGUgPT09ICdkaXNhYmxlZCcpIHtcbiAgICAgIHN0YXR1c0ljb24gPSBjb2xvcignaW5hY3RpdmUnLCB0aGVtZSkoZmlndXJlcy5yYWRpb09mZilcbiAgICAgIHN0YXR1c1RleHQgPSAnZGlzYWJsZWQnXG4gICAgfSBlbHNlIGlmIChzZXJ2ZXIuY2xpZW50LnR5cGUgPT09ICdjb25uZWN0ZWQnKSB7XG4gICAgICBzdGF0dXNJY29uID0gY29sb3IoJ3N1Y2Nlc3MnLCB0aGVtZSkoZmlndXJlcy50aWNrKVxuICAgICAgc3RhdHVzVGV4dCA9ICdjb25uZWN0ZWQnXG4gICAgfSBlbHNlIGlmIChzZXJ2ZXIuY2xpZW50LnR5cGUgPT09ICdwZW5kaW5nJykge1xuICAgICAgc3RhdHVzSWNvbiA9IGNvbG9yKCdpbmFjdGl2ZScsIHRoZW1lKShmaWd1cmVzLnJhZGlvT2ZmKVxuICAgICAgY29uc3QgeyByZWNvbm5lY3RBdHRlbXB0LCBtYXhSZWNvbm5lY3RBdHRlbXB0cyB9ID0gc2VydmVyLmNsaWVudFxuICAgICAgaWYgKHJlY29ubmVjdEF0dGVtcHQgJiYgbWF4UmVjb25uZWN0QXR0ZW1wdHMpIHtcbiAgICAgICAgc3RhdHVzVGV4dCA9IGByZWNvbm5lY3RpbmcgKCR7cmVjb25uZWN0QXR0ZW1wdH0vJHttYXhSZWNvbm5lY3RBdHRlbXB0c30p4oCmYFxuICAgICAgfSBlbHNlIHtcbiAgICAgICAgc3RhdHVzVGV4dCA9ICdjb25uZWN0aW5n4oCmJ1xuICAgICAgfVxuICAgIH0gZWxzZSBpZiAoc2VydmVyLmNsaWVudC50eXBlID09PSAnbmVlZHMtYXV0aCcpIHtcbiAgICAgIHN0YXR1c0ljb24gPSBjb2xvcignd2FybmluZycsIHRoZW1lKShmaWd1cmVzLnRyaWFuZ2xlVXBPdXRsaW5lKVxuICAgICAgc3RhdHVzVGV4dCA9ICduZWVkcyBhdXRoZW50aWNhdGlvbidcbiAgICB9IGVsc2Uge1xuICAgICAgc3RhdHVzSWNvbiA9IGNvbG9yKCdlcnJvcicsIHRoZW1lKShmaWd1cmVzLmNyb3NzKVxuICAgICAgc3RhdHVzVGV4dCA9ICdmYWlsZWQnXG4gICAgfVxuXG4gICAgcmV0dXJuIChcbiAgICAgIDxCb3gga2V5PXtgJHtzZXJ2ZXIubmFtZX0tJHtpbmRleH1gfT5cbiAgICAgICAgPFRleHQgY29sb3I9e2lzU2VsZWN0ZWQgPyAnc3VnZ2VzdGlvbicgOiB1bmRlZmluZWR9PlxuICAgICAgICAgIHtpc1NlbGVjdGVkID8gYCR7ZmlndXJlcy5wb2ludGVyfSBgIDogJyAgJ31cbiAgICAgICAgPC9UZXh0PlxuICAgICAgICA8VGV4dCBjb2xvcj17aXNTZWxlY3RlZCA/ICdzdWdnZXN0aW9uJyA6IHVuZGVmaW5lZH0+e3NlcnZlci5uYW1lfTwvVGV4dD5cbiAgICAgICAgPFRleHQgZGltQ29sb3I9eyFpc1NlbGVjdGVkfT4gwrcge3N0YXR1c0ljb259IDwvVGV4dD5cbiAgICAgICAgPFRleHQgZGltQ29sb3I9eyFpc1NlbGVjdGVkfT57c3RhdHVzVGV4dH08L1RleHQ+XG4gICAgICA8L0JveD5cbiAgICApXG4gIH1cblxuICBjb25zdCByZW5kZXJBZ2VudFNlcnZlckl0ZW0gPSAoXG4gICAgYWdlbnRTZXJ2ZXI6IEFnZW50TWNwU2VydmVySW5mbyxcbiAgKTogUmVhY3QuUmVhY3ROb2RlID0+IHtcbiAgICBjb25zdCBpbmRleCA9IGdldEFnZW50U2VydmVySW5kZXgoYWdlbnRTZXJ2ZXIpXG4gICAgY29uc3QgaXNTZWxlY3RlZCA9IHNlbGVjdGVkSW5kZXggPT09IGluZGV4XG4gICAgY29uc3Qgc3RhdHVzSWNvbiA9IGFnZW50U2VydmVyLm5lZWRzQXV0aFxuICAgICAgPyBjb2xvcignd2FybmluZycsIHRoZW1lKShmaWd1cmVzLnRyaWFuZ2xlVXBPdXRsaW5lKVxuICAgICAgOiBjb2xvcignaW5hY3RpdmUnLCB0aGVtZSkoZmlndXJlcy5yYWRpb09mZilcbiAgICBjb25zdCBzdGF0dXNUZXh0ID0gYWdlbnRTZXJ2ZXIubmVlZHNBdXRoID8gJ21heSBuZWVkIGF1dGgnIDogJ2FnZW50LW9ubHknXG5cbiAgICByZXR1cm4gKFxuICAgICAgPEJveCBrZXk9e2BhZ2VudC0ke2FnZW50U2VydmVyLm5hbWV9LSR7aW5kZXh9YH0+XG4gICAgICAgIDxUZXh0IGNvbG9yPXtpc1NlbGVjdGVkID8gJ3N1Z2dlc3Rpb24nIDogdW5kZWZpbmVkfT5cbiAgICAgICAgICB7aXNTZWxlY3RlZCA/IGAke2ZpZ3VyZXMucG9pbnRlcn0gYCA6ICcgICd9XG4gICAgICAgIDwvVGV4dD5cbiAgICAgICAgPFRleHQgY29sb3I9e2lzU2VsZWN0ZWQgPyAnc3VnZ2VzdGlvbicgOiB1bmRlZmluZWR9PlxuICAgICAgICAgIHthZ2VudFNlcnZlci5uYW1lfVxuICAgICAgICA8L1RleHQ+XG4gICAgICAgIDxUZXh0IGRpbUNvbG9yPXshaXNTZWxlY3RlZH0+IMK3IHtzdGF0dXNJY29ufSA8L1RleHQ+XG4gICAgICAgIDxUZXh0IGRpbUNvbG9yPXshaXNTZWxlY3RlZH0+e3N0YXR1c1RleHR9PC9UZXh0PlxuICAgICAgPC9Cb3g+XG4gICAgKVxuICB9XG5cbiAgY29uc3QgdG90YWxTZXJ2ZXJzID0gc2VydmVycy5sZW5ndGggKyBhZ2VudFNlcnZlcnMubGVuZ3RoXG5cbiAgcmV0dXJuIChcbiAgICA8Qm94IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIj5cbiAgICAgIDxNY3BQYXJzaW5nV2FybmluZ3MgLz5cblxuICAgICAgPERpYWxvZ1xuICAgICAgICB0aXRsZT1cIk1hbmFnZSBNQ1Agc2VydmVyc1wiXG4gICAgICAgIHN1YnRpdGxlPXtgJHt0b3RhbFNlcnZlcnN9ICR7cGx1cmFsKHRvdGFsU2VydmVycywgJ3NlcnZlcicpfWB9XG4gICAgICAgIG9uQ2FuY2VsPXtoYW5kbGVDYW5jZWx9XG4gICAgICAgIGhpZGVJbnB1dEd1aWRlXG4gICAgICA+XG4gICAgICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgIHsvKiBSZWd1bGFyIHNlcnZlcnMgZ3JvdXBlZCBieSBzY29wZSAqL31cbiAgICAgICAgICB7U0NPUEVfT1JERVIubWFwKHNjb3BlID0+IHtcbiAgICAgICAgICAgIGNvbnN0IHNjb3BlU2VydmVycyA9IHNlcnZlcnNCeVNjb3BlLmdldChzY29wZSlcbiAgICAgICAgICAgIGlmICghc2NvcGVTZXJ2ZXJzIHx8IHNjb3BlU2VydmVycy5sZW5ndGggPT09IDApIHJldHVybiBudWxsXG4gICAgICAgICAgICBjb25zdCBoZWFkaW5nID0gZ2V0U2NvcGVIZWFkaW5nKHNjb3BlKVxuICAgICAgICAgICAgcmV0dXJuIChcbiAgICAgICAgICAgICAgPEJveCBrZXk9e3Njb3BlfSBmbGV4RGlyZWN0aW9uPVwiY29sdW1uXCIgbWFyZ2luQm90dG9tPXsxfT5cbiAgICAgICAgICAgICAgICA8Qm94IHBhZGRpbmdMZWZ0PXsyfT5cbiAgICAgICAgICAgICAgICAgIDxUZXh0IGJvbGQ+e2hlYWRpbmcubGFiZWx9PC9UZXh0PlxuICAgICAgICAgICAgICAgICAge2hlYWRpbmcucGF0aCAmJiA8VGV4dCBkaW1Db2xvcj4gKHtoZWFkaW5nLnBhdGh9KTwvVGV4dD59XG4gICAgICAgICAgICAgICAgPC9Cb3g+XG4gICAgICAgICAgICAgICAge3Njb3BlU2VydmVycy5tYXAoc2VydmVyID0+IHJlbmRlclNlcnZlckl0ZW0oc2VydmVyKSl9XG4gICAgICAgICAgICAgIDwvQm94PlxuICAgICAgICAgICAgKVxuICAgICAgICAgIH0pfVxuXG4gICAgICAgICAgey8qIENsYXVkZS5haSBzZXJ2ZXJzIHNlY3Rpb24gKi99XG4gICAgICAgICAge2NsYXVkZUFpU2VydmVycy5sZW5ndGggPiAwICYmIChcbiAgICAgICAgICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiIG1hcmdpbkJvdHRvbT17MX0+XG4gICAgICAgICAgICAgIDxCb3ggcGFkZGluZ0xlZnQ9ezJ9PlxuICAgICAgICAgICAgICAgIDxUZXh0IGJvbGQ+Y2xhdWRlLmFpPC9UZXh0PlxuICAgICAgICAgICAgICA8L0JveD5cbiAgICAgICAgICAgICAge2NsYXVkZUFpU2VydmVycy5tYXAoc2VydmVyID0+IHJlbmRlclNlcnZlckl0ZW0oc2VydmVyKSl9XG4gICAgICAgICAgICA8L0JveD5cbiAgICAgICAgICApfVxuXG4gICAgICAgICAgey8qIEFnZW50IHNlcnZlcnMgc2VjdGlvbiAtIGdyb3VwZWQgYnkgc291cmNlIGFnZW50ICovfVxuICAgICAgICAgIHthZ2VudFNlcnZlcnMubGVuZ3RoID4gMCAmJiAoXG4gICAgICAgICAgICA8Qm94IGZsZXhEaXJlY3Rpb249XCJjb2x1bW5cIiBtYXJnaW5Cb3R0b209ezF9PlxuICAgICAgICAgICAgICA8Qm94IHBhZGRpbmdMZWZ0PXsyfT5cbiAgICAgICAgICAgICAgICA8VGV4dCBib2xkPkFnZW50IE1DUHM8L1RleHQ+XG4gICAgICAgICAgICAgIDwvQm94PlxuICAgICAgICAgICAgICB7LyogR3JvdXAgc2VydmVycyBieSBzb3VyY2UgYWdlbnQgKi99XG4gICAgICAgICAgICAgIHtbLi4ubmV3IFNldChhZ2VudFNlcnZlcnMuZmxhdE1hcChzID0+IHMuc291cmNlQWdlbnRzKSldLm1hcChcbiAgICAgICAgICAgICAgICBhZ2VudE5hbWUgPT4gKFxuICAgICAgICAgICAgICAgICAgPEJveCBrZXk9e2FnZW50TmFtZX0gZmxleERpcmVjdGlvbj1cImNvbHVtblwiIG1hcmdpblRvcD17MX0+XG4gICAgICAgICAgICAgICAgICAgIDxCb3ggcGFkZGluZ0xlZnQ9ezJ9PlxuICAgICAgICAgICAgICAgICAgICAgIDxUZXh0IGRpbUNvbG9yPkB7YWdlbnROYW1lfTwvVGV4dD5cbiAgICAgICAgICAgICAgICAgICAgPC9Cb3g+XG4gICAgICAgICAgICAgICAgICAgIHthZ2VudFNlcnZlcnNcbiAgICAgICAgICAgICAgICAgICAgICAuZmlsdGVyKHMgPT4gcy5zb3VyY2VBZ2VudHMuaW5jbHVkZXMoYWdlbnROYW1lKSlcbiAgICAgICAgICAgICAgICAgICAgICAubWFwKGFnZW50U2VydmVyID0+IHJlbmRlckFnZW50U2VydmVySXRlbShhZ2VudFNlcnZlcikpfVxuICAgICAgICAgICAgICAgICAgPC9Cb3g+XG4gICAgICAgICAgICAgICAgKSxcbiAgICAgICAgICAgICAgKX1cbiAgICAgICAgICAgIDwvQm94PlxuICAgICAgICAgICl9XG5cbiAgICAgICAgICB7LyogQnVpbHQtaW4gKGR5bmFtaWMpIHNlcnZlcnMgc2VjdGlvbiAtIGFsd2F5cyBsYXN0ICovfVxuICAgICAgICAgIHtkeW5hbWljU2VydmVycy5sZW5ndGggPiAwICYmIChcbiAgICAgICAgICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiIG1hcmdpbkJvdHRvbT17MX0+XG4gICAgICAgICAgICAgIDxCb3ggcGFkZGluZ0xlZnQ9ezJ9PlxuICAgICAgICAgICAgICAgIDxUZXh0IGJvbGQ+e2R5bmFtaWNIZWFkaW5nLmxhYmVsfTwvVGV4dD5cbiAgICAgICAgICAgICAgICB7ZHluYW1pY0hlYWRpbmcucGF0aCAmJiAoXG4gICAgICAgICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj4gKHtkeW5hbWljSGVhZGluZy5wYXRofSk8L1RleHQ+XG4gICAgICAgICAgICAgICAgKX1cbiAgICAgICAgICAgICAgPC9Cb3g+XG4gICAgICAgICAgICAgIHtkeW5hbWljU2VydmVycy5tYXAoc2VydmVyID0+IHJlbmRlclNlcnZlckl0ZW0oc2VydmVyKSl9XG4gICAgICAgICAgICA8L0JveD5cbiAgICAgICAgICApfVxuXG4gICAgICAgICAgey8qIEZvb3RlciBpbmZvICovfVxuICAgICAgICAgIDxCb3ggZmxleERpcmVjdGlvbj1cImNvbHVtblwiPlxuICAgICAgICAgICAge2hhc0ZhaWxlZENsaWVudHMgJiYgKFxuICAgICAgICAgICAgICA8VGV4dCBkaW1Db2xvcj5cbiAgICAgICAgICAgICAgICB7ZGVidWdNb2RlXG4gICAgICAgICAgICAgICAgICA/ICfigLsgRXJyb3IgbG9ncyBzaG93biBpbmxpbmUgd2l0aCAtLWRlYnVnJ1xuICAgICAgICAgICAgICAgICAgOiBg4oC7IFJ1biAke0xPT01fQ0xJX0NPTU1BTkR9IC0tZGVidWcgdG8gc2VlIGVycm9yIGxvZ3NgfVxuICAgICAgICAgICAgICA8L1RleHQ+XG4gICAgICAgICAgICApfVxuICAgICAgICAgICAgPFRleHQgZGltQ29sb3I+XG4gICAgICAgICAgICAgIDxMaW5rIHVybD17RE9DVU1FTlRBVElPTl9VUkxTLm1jcH0+XG4gICAgICAgICAgICAgICAge0RPQ1VNRU5UQVRJT05fVVJMUy5tY3B9XG4gICAgICAgICAgICAgIDwvTGluaz57JyAnfVxuICAgICAgICAgICAgICBmb3IgaGVscFxuICAgICAgICAgICAgPC9UZXh0PlxuICAgICAgICAgIDwvQm94PlxuICAgICAgICA8L0JveD5cbiAgICAgIDwvRGlhbG9nPlxuXG4gICAgICB7LyogQ3VzdG9tIGZvb3RlciB3aXRoIG5hdmlnYXRpb24gaGludCAqL31cbiAgICAgIDxCb3ggcGFkZGluZ1g9ezF9PlxuICAgICAgICA8VGV4dCBkaW1Db2xvciBpdGFsaWM+XG4gICAgICAgICAgPEJ5bGluZT5cbiAgICAgICAgICAgIDxLZXlib2FyZFNob3J0Y3V0SGludCBzaG9ydGN1dD1cIuKGkeKGk1wiIGFjdGlvbj1cIm5hdmlnYXRlXCIgLz5cbiAgICAgICAgICAgIDxLZXlib2FyZFNob3J0Y3V0SGludCBzaG9ydGN1dD1cIkVudGVyXCIgYWN0aW9uPVwiY29uZmlybVwiIC8+XG4gICAgICAgICAgICA8Q29uZmlndXJhYmxlU2hvcnRjdXRIaW50XG4gICAgICAgICAgICAgIGFjdGlvbj1cImNvbmZpcm06bm9cIlxuICAgICAgICAgICAgICBjb250ZXh0PVwiQ29uZmlybWF0aW9uXCJcbiAgICAgICAgICAgICAgZmFsbGJhY2s9XCJFc2NcIlxuICAgICAgICAgICAgICBkZXNjcmlwdGlvbj1cImNhbmNlbFwiXG4gICAgICAgICAgICAvPlxuICAgICAgICAgIDwvQnlsaW5lPlxuICAgICAgICA8L1RleHQ+XG4gICAgICA8L0JveD5cbiAgICA8L0JveD5cbiAgKVxufVxuIl0sIm1hcHBpbmdzIjoiO0FBQUEsT0FBT0EsT0FBTyxNQUFNLFNBQVM7QUFDN0IsT0FBT0MsS0FBSyxJQUFJQyxXQUFXLEVBQUVDLFFBQVEsUUFBUSxPQUFPO0FBQ3BELGNBQWNDLG9CQUFvQixRQUFRLG1CQUFtQjtBQUM3RCxTQUFTQyxHQUFHLEVBQUVDLEtBQUssRUFBRUMsSUFBSSxFQUFFQyxJQUFJLEVBQUVDLFFBQVEsUUFBUSxjQUFjO0FBQy9ELFNBQVNDLGNBQWMsUUFBUSxvQ0FBb0M7QUFDbkUsY0FBY0MsV0FBVyxRQUFRLDZCQUE2QjtBQUM5RCxTQUFTQyx5QkFBeUIsUUFBUSw2QkFBNkI7QUFDdkUsU0FBU0MsV0FBVyxRQUFRLHNCQUFzQjtBQUNsRCxTQUFTQyxNQUFNLFFBQVEsNEJBQTRCO0FBQ25ELFNBQVNDLHdCQUF3QixRQUFRLGdDQUFnQztBQUN6RSxTQUFTQyxNQUFNLFFBQVEsNEJBQTRCO0FBQ25ELFNBQVNDLE1BQU0sUUFBUSw0QkFBNEI7QUFDbkQsU0FBU0Msb0JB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