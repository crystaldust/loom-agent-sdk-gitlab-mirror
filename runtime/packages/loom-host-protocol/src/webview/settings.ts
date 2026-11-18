import { z } from "zod"
import { SettingsValuesSchema, SettingsSourcesSchema, SettingsMetaSchema } from "../data/settings.js"
export type { SettingsValues, SettingsSource, SettingsSources, SettingMeta, SettingsMeta } from "../data/settings.js"
export { SettingsValuesSchema, SettingsSourceSchema, SettingsSourcesSchema, SettingMetaSchema, SettingsMetaSchema } from "../data/settings.js"

// ===== Webview → Host =====

export const SettingsGetSchema = z.object({ type: z.literal("settings:get") })

export const SettingsUpdateSchema = z.object({
  type: z.literal("settings:update"),
  patch: SettingsValuesSchema,
})

/** 用户在设置页点"重启对话"：让宿主重启所有 tab 的 CLI，使 spawn 期生效的设置（env/argv）应用。 */
export const SettingsRestartCliSchema = z.object({ type: z.literal("settings:restart-cli") })

// ===== Host → Webview =====

export const SettingsDataSchema = z.object({
  type: z.literal("settings:data"),
  values: SettingsValuesSchema,
  sources: SettingsSourcesSchema,
  /** 字段约束元数据（registry 派生）：webview 据此应用 min/max/整数/枚举，消除二次硬编码 drift。
   *  optional：老 webview 不读、老 host 不发都不破坏；新设置页依赖它渲染 bounds/options。 */
  meta: SettingsMetaSchema.optional(),
  /** 写入失败时携带的错误文案，在设置页本地展示（设置页打开时 ChatView 隐藏，普通 error 卡片不可见）。 */
  error: z.string().optional(),
  /** 注册表 loader 不可用时置 true：webview 渲染 error-only、不渲染可编辑表单，杜绝"假默认值可编辑"误写。
   *  写失败（update error）不置此字段——那时表单仍可编辑重试。VSCode 永不置 fatal。 */
  fatal: z.boolean().optional(),
  /** 本宿主实际接入消费链路（spawn 注入 / 运行时拦截）的设置 key 白名单。设置页据此只渲染会真正
   *  生效的字段，避免暴露"可编辑+提示重启但宿主不消费"的哑设置（如 IntelliJ/VS 暂未接入代理/CA/日志策略）。
   *  optional：不带 = 全显（VSCode 全字段都接入，省略即可；老宿主不带也向后兼容）。 */
  supportedKeys: z.array(z.string()).optional(),
})

// ===== 域级 union =====

export const SettingsFromWebviewSchema = z.discriminatedUnion("type", [
  SettingsGetSchema,
  SettingsUpdateSchema,
  SettingsRestartCliSchema,
])
export type SettingsFromWebview = z.infer<typeof SettingsFromWebviewSchema>

export const SettingsFromExtensionSchema = z.discriminatedUnion("type", [
  SettingsDataSchema,
])
export type SettingsFromExtension = z.infer<typeof SettingsFromExtensionSchema>
