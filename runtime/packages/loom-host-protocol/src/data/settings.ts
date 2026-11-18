import { z } from "zod"

/**
 * Settings 协议数据类型。
 *
 * patch 与 values 都是开放记录——具体字段由扩展侧 loomHostSettings registry 约束，
 * 协议层不镜像 29 个 setting key。协议层只保证消息结构正确，字段语义由消费端校验。
 */

/** 设置值：开放记录（key=settingName, value=任意类型） */
export const SettingsValuesSchema = z.record(z.unknown())
export type SettingsValues = z.infer<typeof SettingsValuesSchema>

/** 设置来源：每个 key 标注是谁写入了当前值 */
export const SettingsSourceSchema = z.enum(["loom-host", "vscode", "default"])
export const SettingsSourcesSchema = z.record(SettingsSourceSchema)
export type SettingsSource = z.infer<typeof SettingsSourceSchema>
export type SettingsSources = z.infer<typeof SettingsSourcesSchema>

/**
 * 字段约束元数据：由扩展侧 LOOM_SETTINGS_REGISTRY 派生（min/max/整数/枚举/改后需重启），随 settings:data 下发，
 * 供设置页据此渲染（数值上下限、整数校验、枚举 options）及判定"改后需重启"，而非在 webview 二次硬编码
 * bounds / RESTART_KEYS（#4 drift 根治）。
 */
export const SettingMetaSchema = z.object({
  min: z.number().optional(),
  max: z.number().optional(),
  int: z.boolean().optional(),
  values: z.array(z.string()).optional(),
  /** 改后需重启 CLI 才生效（spawn 期注入 env/argv 或 session 启动读取）：由 registry restartRequired 派生，
   *  设置页据此显示"重启对话"提示，取代 webview 硬编码 RESTART_KEYS（SSOT 收敛）。 */
  restartRequired: z.boolean().optional(),
})
export type SettingMeta = z.infer<typeof SettingMetaSchema>
export const SettingsMetaSchema = z.record(SettingMetaSchema)
export type SettingsMeta = z.infer<typeof SettingsMetaSchema>
