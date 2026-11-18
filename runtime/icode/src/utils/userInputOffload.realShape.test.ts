import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureBootstrapMacro } from '../bootstrapMacro.js'
import * as autoCompactModule from '../services/compact/autoCompact.js'
import { processUserInput } from './processUserInput/processUserInput.js'
import * as logModule from './log.js'
import * as tokensModule from './tokens.js'
import * as toolResultStorageModule from './toolResultStorage.js'

ensureBootstrapMacro()

// 「哪条消息该被落盘」这个判据被证伪过两次，两次都是因为**用例手工造了生产上不存在的
// result 形状**：
//
//   v1「type==='user' 恰好 1 条」  ← 用例只造 1 条 user 消息，而真实的常规 prompt 出口
//                                    带图时会追加一条 isMeta 的 user 消息 ⇒ 带图不落盘
//   v2「非 isMeta 那条 + result.command 跳过」
//                                  ← 用例手工塞了 `command: {...}`，而
//                                    processSlashCommand 的返回对象**根本不带这个字段**
//                                    ⇒ 守卫是死代码，slash 的 <command-args> 反被切坏；
//                                    同时 processTextPrompt 会把 isMeta 盖在唯一那条正文
//                                    消息上（MCP channel 通知 / 定时任务）⇒ 那些反而漏掉
//
// 所以这个文件一律走**真实 processUserInput**，形状由生产代码自己产出，一格都不手工造。
// 断言锚点是「盘上写没写 + 消息正文变没变」，不是中间函数的调用。

let sessionDir: string

const spies: Array<{ mockRestore: () => void }> = [
  spyOn(toolResultStorageModule, 'getSessionDir').mockImplementation(
    (() => sessionDir) as never,
  ),
  spyOn(autoCompactModule, 'getEffectiveContextWindowSize').mockImplementation(
    (() => 1_000_000) as never,
  ),
  spyOn(tokensModule, 'tokenCountWithEstimation').mockImplementation(
    (() => 0) as never,
  ),
]
const loggedErrors: string[] = []
spies.push(
  spyOn(logModule, 'logError').mockImplementation(((e: unknown) => {
    loggedErrors.push(String((e as Error)?.message ?? e))
  }) as never),
)

afterAll(() => spies.forEach(s => s.mockRestore()))

beforeEach(async () => {
  sessionDir = await mkdtemp(join(tmpdir(), 'offload-real-'))
  loggedErrors.length = 0
})

const HUGE = 'H'.repeat(200_000)

/** 1x1 png，只为了让 storeImages / createImageMetadataText 走通真实分支 */
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const bigPromptCommand = {
  type: 'prompt',
  name: 'bigskill',
  description: 'test',
  contentLength: 0,
  progressMessage: 'testing',
  source: 'user',
  isEnabled: () => true,
  userFacingName: () => 'bigskill',
  async getPromptForCommand(args: string) {
    return [{ type: 'text', text: `expanded: ${args}` }]
  },
}

// args 很短、但展开后的 prompt 很大——prompt 型 slash 的真实主形态（大 SKILL.md）。
// 这一坨落在 **isMeta 那条** user 消息里，而 isMeta 的语义是「对用户隐藏」不是「不发给
// 模型」，所以观测日志不能按 isMeta 过滤。
const hugeSkillCommand = {
  type: 'prompt',
  name: 'hugeskill',
  description: 'test',
  contentLength: 0,
  progressMessage: 'testing',
  source: 'user',
  isEnabled: () => true,
  userFacingName: () => 'hugeskill',
  async getPromptForCommand() {
    return [{ type: 'text', text: HUGE }]
  },
}

function makeContext(commands: unknown[] = []) {
  return {
    options: {
      mainLoopModel: 'claude-sonnet-4-5-20250929',
      commands,
      tools: [],
      isNonInteractiveSession: false,
    },
    getAppState: () => ({
      toolPermissionContext: { mode: 'default' },
      mainLoopModel: 'claude-sonnet-4-5-20250929',
      // hooks.ts 的 hasHookForEvent 直接读它；不给会在全量跑（有别的用例注册过 hook）
      // 时抛 TypeError，而单文件跑恰好不抛——典型的「单跑绿、全量红」。
      sessionHooks: new Map(),
    }),
    setAppState: () => {},
    abortController: new AbortController(),
    readFileState: {},
    messages: [],
    getToolPermissionContext: () => ({ mode: 'default' }),
    requestPrompt: async () => '',
  } as never
}

type Shape = {
  messages: Array<{
    type: string
    isMeta?: boolean
    message?: { content?: unknown }
  }>
}

function userTexts(result: Shape): string {
  return JSON.stringify(
    result.messages.filter(m => m.type === 'user').map(m => m.message?.content),
  )
}

async function run(
  input: string,
  extra: Record<string, unknown> = {},
): Promise<Shape> {
  return (await processUserInput({
    input,
    mode: 'prompt',
    setToolJSX: () => {},
    context: makeContext((extra.commands as unknown[]) ?? []),
    messages: [],
    ...extra,
  } as never)) as unknown as Shape
}

describe('超大输入落盘：真实 processUserInput 产出的形状', () => {
  it('常规超大 prompt 被换成预览 + 引用块', async () => {
    const result = await run(HUGE)
    expect(userTexts(result)).toContain('persisted-output')
    expect(userTexts(result).length).toBeLessThan(20_000)
  })

  it('普通长度 prompt 原样不动', async () => {
    const result = await run('just a question')
    expect(userTexts(result)).not.toContain('persisted-output')
    expect(userTexts(result)).toContain('just a question')
  })

  // 回归闸 v1：带图时 `processUserInputBase` 会在常规 prompt 出口追加一条 isMeta 的
  // user 消息（addImageMetadataMessage），于是「user 消息恰好 1 条」这个判据落空、整条
  // 跳过落盘 = 回到事故形态。**这是本文件唯一能与 v1 判据区分开的场景**：不带图时 v1 与
  // v3 选中的是同一条消息，六条用例全绿也证明不了什么。别删。
  it('带粘贴图片时，超大文本仍然落盘（v1 判据在这里落空）', async () => {
    const result = await run(HUGE, {
      pastedContents: {
        1: {
          id: 1,
          type: 'image',
          content: PNG_B64,
          mediaType: 'image/png',
        },
      },
    })
    // 真的产生了第二条 isMeta user 消息（否则这条用例退化成上一条）
    expect(result.messages.filter(m => m.type === 'user').length).toBe(2)
    expect(result.messages.some(m => m.type === 'user' && m.isMeta)).toBe(true)
    expect(userTexts(result)).toContain('persisted-output')
  })

  // 回归闸 v2-b：processTextPrompt 把 isMeta 盖在**唯一那条正文消息**上（`--print` 的
  // MCP / plugin channel 通知、定时任务 prompt 走的就是这条）。按 isMeta 判「不是用户
  // 输入」会让这些内容整条跳过落盘，而且 0 条时连日志都不记，线上完全不可观测。
  it('isMeta 的超大 prompt（channel 通知 / 定时任务）同样落盘', async () => {
    const result = await run(HUGE, { isMeta: true })
    expect(result.messages.some(m => m.type === 'user' && m.isMeta)).toBe(true)
    expect(userTexts(result)).toContain('persisted-output')
  })

  // 回归闸 v2-a：prompt 型 slash 的第一条 user 消息是
  // `<command-message>/<command-name>/<command-args>` 结构化文本，下游按标签解析。
  // 把它换成引用块会切掉 `</command-args>` 闭合标签，而 args 在第二条（isMeta 的展开
  // 正文）里还有完整副本 —— 破坏了解析还一点上下文都没省。
  it('prompt 型 slash 命令的 metadata 消息不被改写，标签完整', async () => {
    const result = await run(`/bigskill ${HUGE}`, {
      commands: [bigPromptCommand],
    })
    const first = result.messages.find(m => m.type === 'user')!.message!
      .content as string
    expect(typeof first).toBe('string')
    expect(first).toContain('<command-name>/bigskill</command-name>')
    expect(first).toContain('</command-args>')
    expect(first).not.toContain('persisted-output')
    // 不改写 ≠ 静默：20 万字符确实原样进了上下文（spec 未闭环 K），必须留下记录。
    // 但记的是「漏过去了」这件事实，不是 v2 那条按消息条数判出来的假故障。
    expect(
      loggedErrors.filter(e =>
        e.includes('reached the model without being offloaded'),
      ),
    ).toHaveLength(1)
    expect(
      loggedErrors.filter(e => e.includes('expected 1 non-meta user message')),
    ).toEqual([])
  })

  // 回归闸：args 短、展开后的 skill 正文超大 —— 这一坨在 isMeta 那条消息里。
  // 观测日志按 isMeta 过滤的话对这个形状完全失明，而它恰恰是 prompt 型 slash 的主形态。
  it('skill 正文超大（在 isMeta 那条消息里）同样记「漏过去了」日志', async () => {
    const result = await run('/hugeskill go', { commands: [hugeSkillCommand] })
    const metaMsg = result.messages.find(m => m.type === 'user' && m.isMeta)!
    // 前提自证：大内容确实在 isMeta 那条上，非 meta 那条很小
    expect(JSON.stringify(metaMsg.message!.content).length).toBeGreaterThan(
      100_000,
    )
    const plain = result.messages.find(m => m.type === 'user' && !m.isMeta)!
    expect(JSON.stringify(plain.message!.content).length).toBeLessThan(1_000)
    expect(
      loggedErrors.filter(e =>
        e.includes('reached the model without being offloaded'),
      ),
    ).toHaveLength(1)
  })

  // 反面：普通长度的 slash 命令不该产生这条日志（否则每次 /commit 都刷一条）
  it('普通长度的 slash 命令不记「漏过去了」日志', async () => {
    await run('/bigskill hello', { commands: [bigPromptCommand] })
    expect(
      loggedErrors.filter(e =>
        e.includes('reached the model without being offloaded'),
      ),
    ).toEqual([])
  })

  // 「开头是 / 但不是命令」的输入走 processSlashCommand 的纯文本兜底
  // （`!looksLikeCommand(commandName) || isFilePath` 那一支，shouldQuery: true），
  // 那才是「用户粘了一大坨、开头正好是 /」的真实形态，必须照常落盘。
  // `/tmp` 走 isFilePath 分支，跨 macOS / Linux 都成立。
  it('开头是 / 但不是命令的纯文本兜底仍然落盘', async () => {
    const result = await run(`/tmp ${HUGE}`)
    expect(userTexts(result)).toContain('persisted-output')
  })

  // 反面：真正解析不出来的命令走 `Unknown skill` 分支、shouldQuery=false，
  // processUserInput 在拦截点之前就返回了——这里钉住它不会被误改写。
  it('Unknown skill 分支在拦截点之前早退，不被改写', async () => {
    const result = await run(`/notacommand ${HUGE}`)
    expect(userTexts(result)).not.toContain('persisted-output')
  })
})
