import { describe, it, expect, afterEach } from 'bun:test'
import { processSlashCommand } from './processSlashCommand.js'
import type { ProcessUserInputContext } from './processUserInput.js'

/**
 * 兜底级守护（spec 2026-07-27 §4.4）：local-jsx 命令在没有终端渲染面的会话里走到「返回 JSX」分支时，
 * app-server daemon（GUI 宿主）必须回一条可见说明，而不是静默 resolve 空。
 *
 * 静默的代价：宿主斜杠菜单整份来自内核命令池，用户点一条命令后没有消息、没有报错、什么都没发生，
 * 且不入 sessionMessages —— 切走再回来连记录都不见，只能理解为插件坏了。
 * 反向不变式同样重要：legacy --print / SDK 路径受众是脚本作者、输出形状被消费方依赖，必须保持静默。
 */

// 最小 local-jsx 命令桩：call() 返回一个非空对象即走 JSX 分支（该分支只判 `jsx == null`）。
const jsxCommand = {
  type: 'local-jsx' as const,
  name: 'fake-picker',
  description: '需要 Ink UI 的命令',
  isEnabled: () => true,
  isHidden: false,
  userFacingName: () => 'fake-picker',
  load: async () => ({ call: async () => ({}) }),
}

/** 与隐藏级清单同名的内置命令桩：兜底文案要走「客户端已有原生入口」那一档。 */
const hiddenBuiltinCommand = {
  ...jsxCommand,
  name: 'config',
  description: '设置界面',
  userFacingName: () => 'config',
}

/** 无渲染面也能出结果的命令桩：onDone(文本) + return null，代表 /effort /copy /fast on 这一类。 */
const onDoneCommand = {
  ...jsxCommand,
  name: 'fake-effort',
  description: '无头也能做完的命令',
  userFacingName: () => 'fake-effort',
  load: async () => ({
    call: async (onDone: (r?: string) => void) => {
      onDone('Set effort level to high')
      return null
    },
  }),
}

function makeContext(command: unknown = jsxCommand): ProcessUserInputContext {
  return {
    messages: [],
    setMessages: () => {},
    onChangeAPIKey: () => {},
    options: {
      commands: [command],
      tools: [],
      isNonInteractiveSession: true,
    },
    getAppState: () => ({}),
    setAppState: () => {},
    abortController: new AbortController(),
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
  } as unknown as ProcessUserInputContext
}

/** 只有 system/local_command + <local-command-stdout> 会被 QueryEngine 转成 assistant 消息下发。 */
function deliverableText(messages: readonly unknown[]): string {
  return messages
    .filter((m) => (m as { type?: string }).type === 'system' && (m as { subtype?: string }).subtype === 'local_command')
    .map((m) => (m as { content?: unknown }).content)
    .filter((c): c is string => typeof c === 'string')
    .filter((c) => c.includes('<local-command-stdout>'))
    .join('\n')
}

const ORIGINAL_APP_SERVER = process.env.LOOM_APP_SERVER

afterEach(() => {
  if (ORIGINAL_APP_SERVER === undefined) delete process.env.LOOM_APP_SERVER
  else process.env.LOOM_APP_SERVER = ORIGINAL_APP_SERVER
})

describe('local-jsx 命令在 app-server daemon 下的兜底提示', () => {
  it('LOOM_APP_SERVER=1：返回可见说明，且不触发模型调用', async () => {
    process.env.LOOM_APP_SERVER = '1'
    const result = await processSlashCommand('/fake-picker', [], [], [], makeContext(), () => {})

    expect(result.shouldQuery).toBe(false)
    expect(result.messages.length).toBeGreaterThan(0)
    const text = result.messages
      .map((m) => (m as { content?: unknown }).content)
      .filter((c): c is string => typeof c === 'string')
      .join('\n')
    expect(text).toContain('/fake-picker')
    expect(text).toContain('需要交互式终端界面')
    // 全部是 system/local_command 消息 → 不会被前置 synthetic caveat，也不进模型上下文
    expect(result.messages.every((m) => m.type === 'system')).toBe(true)
  })

  it('未设 LOOM_APP_SERVER（legacy --print / SDK）：保持静默 resolve 空，输出形状不变', async () => {
    delete process.env.LOOM_APP_SERVER
    const result = await processSlashCommand('/fake-picker', [], [], [], makeContext(), () => {})

    expect(result.shouldQuery).toBe(false)
    expect(result.messages).toEqual([])
  })

  // 对偶面：异常路径（load()/call() 抛错且 onDone 未触发）在 GUI 里的表现同样是「点了什么都没发生」，
  // 与正常路径必须同口径，只改一处就是半修。
  it('隐藏级命令走「客户端已有原生入口」文案，不把用户指向终端版', async () => {
    process.env.LOOM_APP_SERVER = '1'
    const result = await processSlashCommand('/config', [], [], [], makeContext(hiddenBuiltinCommand), () => {})

    const text = deliverableText(result.messages)
    expect(text).toContain('原生功能入口')
    // 反向：不能再让用户去装终端版 —— 设置面板就在客户端界面里
    expect(text).not.toContain('终端版')
  })

  it('命令加载 / 执行抛错时同样给可见反馈，而不是静默', async () => {
    process.env.LOOM_APP_SERVER = '1'
    const ctx = makeContext()
    ;(ctx.options.commands as unknown as Array<Record<string, unknown>>)[0]!.load = async () => ({
      call: async () => {
        throw new Error('模块加载失败')
      },
    })

    const result = await processSlashCommand('/fake-picker', [], [], [], ctx, () => {})

    expect(result.shouldQuery).toBe(false)
    const text = result.messages
      .map((m) => (m as { content?: unknown }).content)
      .filter((c): c is string => typeof c === 'string')
      .join('\n')
    expect(text).toContain('/fake-picker')
    expect(text).toContain('模块加载失败')
  })
})

/**
 * onDone(文本) 那条路径的**可见性**守护。
 *
 * 这是与兜底提示对偶的一面，也是原实现漏掉的一面：`display:'user'`（含不传 options 的默认档）产出
 * user 消息，而 user 消息在 app-server 出口没有对应 typed 事件（appServerNormalizer 的 t==='user'
 * 只认 tool_result，字符串 content 直接返回空），于是 /effort high、/copy、/export 文件名、/fast on、
 * /sandbox 的回显在三个 GUI 宿主里一条都到不了 —— 与「点了什么都没发生」无法区分。
 */
describe('local-jsx 命令 onDone 回显在 app-server 下必须可下发', () => {
  it('LOOM_APP_SERVER=1：回显提升成 system/local_command 形状（宿主能收到）', async () => {
    process.env.LOOM_APP_SERVER = '1'
    const result = await processSlashCommand('/fake-effort high', [], [], [], makeContext(onDoneCommand), () => {})

    expect(result.shouldQuery).toBe(false)
    expect(deliverableText(result.messages)).toContain('Set effort level to high')
    // 全部 system/local_command → 不会被前置 synthetic caveat，也不进模型上下文
    expect(result.messages.every((m) => m.type === 'system')).toBe(true)
  })

  it('未设 LOOM_APP_SERVER（legacy --print / SDK）：保持 user replay 形状不变', async () => {
    delete process.env.LOOM_APP_SERVER
    const result = await processSlashCommand('/fake-effort high', [], [], [], makeContext(onDoneCommand), () => {})

    expect(result.messages.every((m) => m.type === 'user')).toBe(true)
    expect(deliverableText(result.messages)).toBe('')
  })

  it('shouldQuery=true 时不提升（要喂模型的 /plan <描述> 依赖 user 消息进上下文）', async () => {
    process.env.LOOM_APP_SERVER = '1'
    const queryingCommand = {
      ...onDoneCommand,
      name: 'fake-plan',
      userFacingName: () => 'fake-plan',
      load: async () => ({
        call: async (onDone: (r?: string, o?: { shouldQuery?: boolean }) => void) => {
          onDone('Enabled plan mode', { shouldQuery: true })
          return null
        },
      }),
    }
    const result = await processSlashCommand('/fake-plan 做个方案', [], [], [], makeContext(queryingCommand), () => {})

    expect(result.shouldQuery).toBe(true)
    expect(result.messages.every((m) => m.type === 'user')).toBe(true)
  })
})

/**
 * Unknown skill 分支的可见性守护（剔除级 /exit /quit /logout 的落点）。
 *
 * 剔除级把命令整体移出池 → 宿主用升级前的缓存清单点到时落这里。原实现回的是不带
 * <local-command-stdout> 标签的 user 消息，QueryEngine 的 !shouldQuery 出口一条都不 yield，
 * 在 GUI 里依旧是「点了什么都没发生」—— 与本次治理的目标直接冲突。
 */
describe('解析不到的命令在 app-server 下也要有可见反馈', () => {
  it('剔除级 /exit：给「客户端不可用 + 用原生入口」的明确说明', async () => {
    process.env.LOOM_APP_SERVER = '1'
    const result = await processSlashCommand('/exit', [], [], [], makeContext(), () => {})

    expect(result.shouldQuery).toBe(false)
    const text = deliverableText(result.messages)
    expect(text).toContain('/exit')
    expect(text).toContain('不可用')
    // 不能只说 Unknown skill：用户会以为插件坏了并反复重试
    expect(text).not.toContain('Unknown skill')
  })

  it('普通未知命令：仍是 Unknown skill 语义，但改成可下发形状且带上参数', async () => {
    process.env.LOOM_APP_SERVER = '1'
    const result = await processSlashCommand('/nope 参数在此', [], [], [], makeContext(), () => {})

    const text = deliverableText(result.messages)
    expect(text).toContain('Unknown skill: nope')
    expect(text).toContain('参数在此')
  })

  it('未设 LOOM_APP_SERVER：TUI / --print 的原有形状不变', async () => {
    delete process.env.LOOM_APP_SERVER
    const result = await processSlashCommand('/exit', [], [], [], makeContext(), () => {})

    expect(result.resultText).toBe('Unknown skill: exit')
    expect(result.messages.some((m) => m.type === 'user')).toBe(true)
    expect(deliverableText(result.messages)).toBe('')
  })
})
