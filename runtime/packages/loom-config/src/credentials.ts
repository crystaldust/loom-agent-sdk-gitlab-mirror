import { promises as fs } from "fs"
import { dirname } from "path"
import { credentialsPath as defaultPath } from "./paths"
import { atomicWriteFile } from "./atomicWriteFile"
import type { AuthBinding } from '@loom/host-protocol/auth-store/v1'

export interface AdeModel {
  /** ADE-model relation id; never use as the LBS modelRouting aiModelId. */
  id?: number
  /** LBS base model id used by modelRouting writes. */
  modelId?: number
  modelType?: string
  name?: string
  aliasName?: string
  provider?: string
  labels?: string[]
  status?: string
  capability?: {
    isClaudeNative?: boolean
    contextWindow?: number
    maxOutputTokens?: number
    supportsThinking?: boolean
    supportsPromptCache?: boolean
  }
  // 后端透传的真实模型配置（与 loom-host-protocol AdeInstanceData.models[].config 镜像同步）。
  // 三档 token 上限语义见 host-protocol 注释。
  config?: {
    maxTokens?: number
    maxInputTokens?: number
    maxOutputTokens?: number
  }
}

/**
 * 取模型的有效上下文窗口阈值: min(config.maxTokens, config.maxInputTokens)。
 * 缺失 / 非正数全部过滤；候选为空返回 undefined。
 * 调用方通常先 getSelectedAdeModel 拿到 enable 模型再传入。
 */
export function pickAdeEffectiveContextLimit(model: AdeModel | undefined): number | undefined {
  const m = model?.config?.maxTokens
  const mi = model?.config?.maxInputTokens
  const candidates = [m, mi].filter((v): v is number => typeof v === "number" && v > 0)
  return candidates.length ? Math.min(...candidates) : undefined
}

/**
 * 取模型的单次输出 token 上限。
 * 优先 config.maxOutputTokens（新部署），fallback capability.maxOutputTokens（兼容老服务端）。
 * 都缺 / 非正数返回 undefined。
 */
export function pickAdeMaxOutputTokens(model: AdeModel | undefined): number | undefined {
  const c = model?.config?.maxOutputTokens
  if (typeof c === "number" && c > 0) return c
  const cap = model?.capability?.maxOutputTokens
  if (typeof cap === "number" && cap > 0) return cap
  return undefined
}

export interface AdeData {
  id: number
  name?: string
  resourceId?: number
  /** 英文角色枚举 key（服务端注册表键）；role 注入优先用它，缺失回落 adeRoleName */
  adeRoleKey?: string
  adeRoleName?: string
  /** ADE 绑定项目 id → LOOM_PROJECT_ID（子会话 create payload project_id，spec 2026-07-10） */
  projectId?: number
  autoModelRouter?: boolean
  modelPoolId?: number
  routingRevision?: string
  models?: AdeModel[]
}

export interface Credentials {
  version: 1
  serverUrl: string
  token: string
  userInfo: {
    userId?: number
    username?: string
    nickname?: string
    email?: string | null
    avatarUrl?: string | null
  }
  selectedAdeId?: number
  adeList: AdeData[]
  updatedAt: string
  updatedBy: "cli" | "vscode"
  /** Private in-memory consumer binding. Never persisted in legacy credentials. */
  authBinding?: AuthBinding
}

export async function readCredentials(
  path: string = defaultPath(),
): Promise<Credentials | null> {
  let raw: string
  try {
    raw = await fs.readFile(path, "utf8")
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null
    throw err
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    process.stderr.write(`[loom] credentials 文件损坏，视为未登录: ${path}\n`)
    return null
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    (parsed as { version?: unknown }).version !== 1
  ) {
    process.stderr.write(
      `[loom] credentials 版本不识别（期望 v1），视为未登录: ${path}\n`,
    )
    return null
  }
  return parsed as Credentials
}

export async function writeCredentials(
  creds: Credentials,
  path: string = defaultPath(),
): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await atomicWriteFile(path, JSON.stringify(creds, null, 2), { mode: 0o600 })
}

export async function clearCredentials(
  path: string = defaultPath(),
): Promise<void> {
  try {
    await fs.unlink(path)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err
  }
}
