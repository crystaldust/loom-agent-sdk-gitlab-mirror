import { describe, it, expect } from 'bun:test'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import { getCommands } from '../commands.js'
import { bootstrapDaemonRuntime } from './appServerTurnRunner.js'
import {
  DAEMON_DISABLED_COMMANDS,
  DAEMON_HIDDEN_COMMANDS,
  isDaemonHiddenSlashCommand,
} from './daemonCommandPolicy.js'
import { mapCommandSource } from '../utils/messages/systemInit.js'

ensureBootstrapMacro()
process.env.LOOM_API_API_KEY ??= 'sk-ant-test-localjsx-inventory'

/**
 * 分类漂移 gate（spec 2026-07-27 §6）。
 *
 * `local-jsx` 命令渲染 Ink UI，在 daemon 里没有渲染面 —— 每一条都必须被明确分类：要么进隐藏级清单
 * （宿主有原生入口 / 纯终端概念），要么明确「留在菜单里，靠兜底提示说明」。内核后续新增 local-jsx
 * 命令时若无人认领，本测试失败，强制人工判一次，而不是让它悄悄回到「菜单里多一条点了只会说不支持
 * 的命令」。
 *
 * 断言方向只做「不允许出现未分类的新命令」，不钉死完整集合：池里若干命令由 isEnabled 门控
 * （fast / ultrareview / keybindings / USER_TYPE=ant 专属等），不同环境下会少几条，
 * 钉死全集会变成环境相关的假红。
 */
const KNOWN_KEPT_LOCAL_JSX: ReadonlySet<string> = new Set([
  // GUI 里有真实意义、只是当前没有无头实现 —— 留在菜单里 + 兜底提示，后续逐条评估补实现（spec §7）
  'add-dir',
  'agents',
  'doctor',
  'fast',
  'help',
  'hooks',
  'memory',
  'permissions',
  'stats',
  // `isEnabled: () => USER_TYPE === 'ant'`，所以只在 ant 机器上进池 —— 分类漂移 gate 因此漏判它
  // 到 2026-08-05。会话标签在 GUI 里有意义（宿主都有会话列表），但三宿主与 host-protocol 里
  // 目前一个 tag 字段都没有，属于「暂无实现」而不是「宿主已有原生入口」。
  'tag',
  'tasks',
  'ultrareview',
  // 带参快路径走 onDone(文本) + return null，不触发兜底。
  // ⚠ 这些命令曾被记为「现状即可用、正常出消息」——那是错的：除 branch 显式传 display:'system' 外，
  // 其余都是裸 onDone(text)（display 默认 'user'），而 user 消息在 app-server 出口没有 typed 事件，
  // 在三个 GUI 宿主里一条都到不了。现由 processSlashCommand 的 onDone 统一提升成 system/local_command
  // 形状兜住（守护测试 utils/processUserInput/appServerLocalJsxFallback.test.ts），故这里只是「不走
  // 兜底提示」，可见性由那条提升保证。
  'branch',
  'copy',
  'plan',
  'sandbox',
])

describe('daemon 命令池的 local-jsx 命令必须全部已分类', () => {
  it('每条 local-jsx 命令要么在隐藏级清单里，要么在「有意保留」清单里', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'loom-localjsx-inventory-'))
    const runtime = await bootstrapDaemonRuntime(cwd)

    const unclassified = runtime.commands
      .filter((c) => c.type === 'local-jsx')
      .map((c) => ({ name: c.name, source: mapCommandSource(c) }))
      .filter((c) => !isDaemonHiddenSlashCommand(c.name, c.source) && !KNOWN_KEPT_LOCAL_JSX.has(c.name))
      .map((c) => c.name)

    // 失败时这里会直接列出待分类的命令名：判一次它是「宿主已有原生入口 / 纯终端概念」（进
    // DAEMON_HIDDEN_COMMANDS）还是「GUI 有意义、暂无实现」（进 KNOWN_KEPT_LOCAL_JSX）。
    expect(unclassified).toEqual([])
  })

  /**
   * 反向 gate：清单里的名字必须真实存在于命令池（按 name + aliases 匹配）。
   *
   * 上面那条只遍历 local-jsx，对隐藏清单里的 local 类条目（vim / keybindings / color /
   * terminal-setup）零覆盖 —— 命令一旦被重命名或清单写错一个字，隐藏就静默失效、命令悄悄回到菜单，
   * 没有任何测试会红。清单是按名字硬编码的旁挂式策略，这道 gate 是它的漂移保险。
   */
  it('两级清单里的每个名字都能在命令池里解析到（重命名 / typo 不许静默失效）', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'loom-policy-names-'))
    const runtime = await bootstrapDaemonRuntime(cwd)
    // 剔除级的命令已被 loadDaemonCommands 摘掉，得看未过滤的原始池
    const rawNames = new Set<string>()
    for (const c of await getCommands(cwd)) {
      rawNames.add(c.name)
      for (const alias of c.aliases ?? []) rawNames.add(alias)
    }
    for (const c of runtime.commands) {
      rawNames.add(c.name)
      for (const alias of c.aliases ?? []) rawNames.add(alias)
    }

    // isEnabled 门控的命令在本环境可能整条不在池里（USER_TYPE=ant / env 专属），
    // 那类只能豁免，否则变成环境相关的假红。
    const ENV_GATED = new Set(['keybindings'])
    const missing = [...DAEMON_DISABLED_COMMANDS, ...DAEMON_HIDDEN_COMMANDS].filter(
      (name) => !rawNames.has(name) && !ENV_GATED.has(name),
    )
    expect(missing).toEqual([])
  })
})
