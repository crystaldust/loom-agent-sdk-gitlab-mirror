// PluginInfo / MarketplaceInfo / PluginMgrOpArgs 由 webview/plugin.ts 的 zod schema 提供
// （单一来源）。本文件仅保留 *Msg 类型 + UiScope，并 re-export 上面的类型。
//
// 与 src/plugins/schemas.ts 字段保持一致；如要改字段，两边同步改。

export type { PluginInfo, MarketplaceInfo, PluginMgrOpArgs, AvailablePlugin } from "../webview/plugin.js"

import type { PluginInfo, MarketplaceInfo, PluginMgrOpArgs, AvailablePlugin } from "../webview/plugin.js"

export type PluginMgrOpKind =
  | "install"
  | "uninstall"
  | "enable"
  | "disable"
  | "addMarketplace"
  | "removeMarketplace"
  | "refreshMarketplace"

export type UiScope = "user" | "project" | "local"

// WV → Ext
export type PluginMgrListMsg = { type: "pluginMgr:list" }
export type PluginMgrOpMsg = { type: "pluginMgr:op"; opId: string; op: PluginMgrOpArgs }
export type PluginMgrOpenSettingsMsg = { type: "pluginMgr:openEnabledCommandSources" }
export type PluginMgrListAvailableMsg = { type: "pluginMgr:listAvailable" }

// Ext → WV
export type PluginMgrStateMsg = {
  type: "pluginMgr:state"
  plugins: PluginInfo[]
  marketplaces: MarketplaceInfo[]
  loading: boolean
  error?: string
}
export type PluginMgrOpProgressMsg = { type: "pluginMgr:opProgress"; opId: string; message: string }
export type PluginMgrOpDoneMsg =
  | { type: "pluginMgr:opDone"; opId: string; ok: true }
  | { type: "pluginMgr:opDone"; opId: string; ok: false; error: string }
export type PluginMgrEnvMsg = {
  type: "pluginMgr:env"
  hasWorkspaceFolder: boolean
  enabledCommandSourcesHasPlugin: boolean
}
export type PluginMgrAvailableMsg = {
  type: "pluginMgr:available"
  items: AvailablePlugin[]
  loading: boolean
  error?: string
}

export type PluginMgrFromWebview = PluginMgrListMsg | PluginMgrOpMsg | PluginMgrOpenSettingsMsg | PluginMgrListAvailableMsg
export type PluginMgrToWebview =
  | PluginMgrStateMsg
  | PluginMgrOpProgressMsg
  | PluginMgrOpDoneMsg
  | PluginMgrEnvMsg
  | PluginMgrAvailableMsg
