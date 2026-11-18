/**
 * app-server daemon 的 slash 命令策略 SSOT。
 *
 * 本文件**零依赖**（纯集合 + 纯判定），故意不 import mapCommandSource：来源归一化由调用方做，
 * 判定只吃「已归一化的 source」。否则 appServerNormalizer（自述「不 import 协议包」的轻依赖出口层）
 * 会经本文件传递依赖到 utils/messages/systemInit.js → bun:bundle / auth / settings / outputStyles /
 * loadLoomSkills 一整条链，把一个字符串比较的判定变成重依赖。
 *
 * 背景：三个 GUI 宿主（VSCode / IntelliJ / Visual Studio）的斜杠菜单**完全**由 daemon 命令池派生
 * （system_init.slash_commands + thread/reloadCommands 两条下发线），而命令池来自内核 getCommands()
 * —— 内核那份是给终端 REPL 设计的，里面既有会打死 daemon 的进程级命令，也有一堆只能渲染 Ink UI、
 * 在没有终端渲染面的 daemon 里点了毫无反应的命令。分三级处理，语义互不重叠：
 *
 *   1. 剔除级 DAEMON_DISABLED（本文件）—— 既不展示也不可执行，从命令池整体移除。
 *   2. 隐藏级 DAEMON_HIDDEN（本文件）—— 只从下发给宿主的清单里摘掉，仍留在可执行池中。
 *   3. 兜底级（processSlashCommand.tsx）—— local-jsx 在 daemon 下走到 JSX 分支时回一条明确说明，
 *      而不是静默 resolve 空。未被上面两级清单认领的命令自动落这里。
 *
 * 设计 spec：docs/specs/2026-07-27-gui-local-jsx-slash-command-fallback-design.md
 *
 * 两级都只认**内置来源**命令：用户 / 插件自建的同名 skill 是普通 prompt，既无进程副作用也不依赖
 * Ink，不该被连坐。删命令对象即连带别名一起失效（findCommand 按 name/aliases 在同一对象上匹配），
 * 清单里仍显式列出别名，只为将来别名被拆成独立命令对象时仍拦得住。
 *
 * 作用域仅 daemon：loom-cli 终端产品直接 spawn binary、不带 LOOM_APP_SERVER，legacy --print 也不经
 * 本文件，两者的命令集合与渲染行为一律不受影响。
 */

/**
 * 剔除级（bugs#1291）：`/exit`（别名 `/quit`）与 `/logout` 的 call() 都会调 `gracefulShutdown`
 * 终结**整个进程**。在 REPL 里那正是用户要的「退出 REPL」，但 daemon 是所有 GUI 宿主 tab 共享的
 * 常驻进程 —— 执行它等于把用户当前**所有**会话一起打死（宿主表现：红色横幅
 * "app-server daemon exited (code=0)" + "CLI 错误：执行过程中出错"，本轮消息丢失）。
 * 且这两条在 GUI 里本就无对应语义：关面板 / 退出登录都有宿主原生入口；`/logout` 真正清凭证还依赖
 * loom-cli wrapper 接管退出码 75（REPL_LOGOUT_REQUEST），daemon 由宿主直接 spawn、无人接管
 * → 只死进程不清凭证，比不做还糟。
 *
 * 后果致命 ⇒ fail-closed 到**不可执行**这一档：宿主拿旧缓存清单发来的 `/exit` 会落到
 * processSlashCommand 的「Unknown skill」分支，而不是打死 daemon。
 */
export const DAEMON_DISABLED_COMMANDS: ReadonlySet<string> = new Set(['exit', 'quit', 'logout'])

/**
 * 隐藏级：在 GUI 宿主里点了也不会有正确结果的内置命令，从下发清单里摘掉，让菜单只剩真能用的。
 * 与剔除级的关键区别 —— **仍留在可执行池里**：宿主可能拿着升级前的缓存清单（VSCode globalState
 * 缓存命令列表，CLI init 推送新清单前一直生效），用户也可能凭终端版的肌肉记忆手打，此时命令仍能
 * 解析到，落到兜底级的明确说明，而不是读起来像 bug 的「Unknown skill」。
 *
 * 两类入选理由：
 *   a) 宿主有等价原生入口 —— 列在菜单里等于把用户引向死路（设置面板 / 模型选择器 / MCP 面板 /
 *      插件管理器 / 技能面板 / 历史面板 / 输出风格选择器 / 变更列表都在界面上）。
 *   b) 纯终端概念 —— 终端配色、主题、Shift+Enter 配置、vim 输入模式、键位、连接 IDE，
 *      在 IDE 客户端里永远不可能有意义。
 *
 * 判错代价可控：最坏是菜单多一条或少一条，命令既不会变成不可用，也不会有破坏性后果。
 * 「在 GUI 有意义、只是当前没实现」的命令（/agents /doctor /hooks /permissions /tasks /effort…）
 * **不**进本清单 —— 它们留在菜单里 + 兜底说明，等后续逐条补实现，见 spec §7。
 */
export const DAEMON_HIDDEN_COMMANDS: ReadonlySet<string> = new Set([
  // a) 宿主有等价原生入口
  'config',
  'settings', // config 的别名
  'status', // 与 config 同一个 Settings UI，只是默认标签页不同
  'ade',
  'mcp',
  'plugin',
  'plugins', // plugin 的别名
  'marketplace', // plugin 的别名
  'skills',
  'rename', // 三 GUI 宿主的历史面板已有会话重命名入口
  'resume',
  'continue', // resume 的别名
  'output-style',
  'diff',
  // 宿主侧 /export 拦截（spec docs/specs/2026-08-07-plugin-export-command-design.md）接管了三档导出：
  // 会话正文 / 日志报告包 / 原始 jsonl。后两档是宿主态资产（OutputChannel ring、宿主装配的
  // diagnostics），内核这条 local-jsx 只能导对话正文且没有保存对话框，留在菜单里等于把用户引向
  // 一条更弱的死路。TUI 不受影响（有 Ink 渲染面，本清单只作用于 daemon）。
  'export',
  // b) 纯终端概念
  'theme',
  'color',
  'terminal-setup',
  'ide',
  'vim',
  'keybindings',
])

/**
 * 两级判定的**唯一入参形状**：命令名 + 已经过 mapCommandSource 归一化的 source
 * （'builtin' | 'user-skill' | 'plugin' | 'bundled' | 'mcp' | …）。
 *
 * ⚠ 判定内绝不能再套一次 mapCommandSource：下发线上的 wire 记录没有 loadedFrom 字段，二次映射会把
 * source='user-skill' 这类值一路 fall-through 成 'builtin'，于是用户自建的同名 skill（例如自己写的
 * /diff）被误判成内置命令而从菜单里消失。归一化统一由调用方在拿着**内核 Command 对象**时做一次
 * （appServerTurnRunner.loadDaemonCommands / reloadCommands），判定这边只认归一化后的值 —— 两个判定
 * 因此签名同构，不存在「传错形状静默误判」的空间。
 */
export function isDaemonDisabledCommand(name: string, mappedSource: string): boolean {
  return mappedSource === 'builtin' && DAEMON_DISABLED_COMMANDS.has(name)
}

/**
 * 剔除级的**纯名字**判定，只给「命令已经不在池里、手上只有用户输入的名字」的场景用
 * （processSlashCommand 的 Unknown skill 分支：给一条「客户端不可用」的明确说明而不是静默）。
 * 那个场景下不存在误判空间：用户若自建了同名 skill，命令就在池里、根本走不到 Unknown skill 分支。
 */
export function isDaemonDisabledCommandName(name: string): boolean {
  return DAEMON_DISABLED_COMMANDS.has(name)
}

/**
 * 隐藏级判定。两条下发线（system_init 归一化 / thread.reloadCommands 响应）必须共用本函数 ——
 * 各写一份过滤条件是这类清单最典型的漂移源：改了一条、另一条还在下发，宿主菜单表现取决于走的是
 * 启动还是 reload 路径。
 *
 * 注：MCP slash 命令永远命中不了本判定 —— 双保险，两条都由 appServerHiddenCommands 的两线等价测试钉住：
 * ① source 判定（mapCommandSource 已有 mcp 分支，两条下发线一致地给出 'mcp' ≠ 'builtin'）；
 * ② 名字带 mcp__<server>__ 前缀，与清单里的裸名字不可能相等。
 * ①曾经不成立（mapCommandSource 无 mcp 分支 → system_init 线把 MCP 映成 'builtin'），当时只有②挡着；
 * 该缺陷已在 !456 修掉，但②仍是有效的第二道，别因为①修好了就删掉对②的测试。
 */
export function isDaemonHiddenSlashCommand(name: string, mappedSource: string): boolean {
  return mappedSource === 'builtin' && DAEMON_HIDDEN_COMMANDS.has(name)
}
