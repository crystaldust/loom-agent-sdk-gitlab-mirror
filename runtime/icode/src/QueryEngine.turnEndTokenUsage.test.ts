import { afterEach, beforeEach, describe, expect, it } from 'bun:test'

import { ensureBootstrapMacro } from './bootstrapMacro.js'
import { emitPrintTurnEndTokenUsage } from './QueryEngine.js'
import { buildTokenUsageFrame } from './services/compact/autoCompact.js'
import { createUserMessage } from './utils/messages.js'

ensureBootstrapMacro()

// turn 末 ContextMeter 补发帧的两条契约（plan Phase C-3）：
// 1) --print argv gate：print 模式发一帧、非 print（daemon spawn 无 -p / REPL / bun test
//    自身 argv）零帧——daemon 由 appServerTurnRunner 自行补发，此 gate 即「不双发」保证；
// 2) 帧是「扁平」形状（顶层 current/threshold；嵌套 {type,data} 会被 SDK messageNormalizer
//    与 AppServerNormalizer 归一成 current=0，见 buildTokenUsageFrame 头注释）。

const MODEL = 'claude-sonnet-4-6'

let savedArgv: string[]

beforeEach(() => {
  savedArgv = [...process.argv]
})

afterEach(() => {
  process.argv = savedArgv
})

describe('emitPrintTurnEndTokenUsage', () => {
  const messages = [createUserMessage({ content: 'x'.repeat(4000) })]

  it('argv 含 -p：发出恰好一帧扁平 token_usage', () => {
    process.argv = [...savedArgv, '-p']
    const frames = [...emitPrintTurnEndTokenUsage(messages, MODEL)]

    expect(frames.length).toBe(1)
    const frame = frames[0]!
    expect(frame.type).toBe('token_usage')
    // turn 末帧必须标注 turn_end：timing 类消费方据此只更 context snapshot，
    // 不开启 ModelCall（否则每轮多一条 0ms 幽灵记录）
    expect(frame.phase).toBe('turn_end')
    // 扁平：顶层 current/threshold，绝不能有嵌套 data
    expect(frame.data).toBeUndefined()
    expect(typeof frame.current).toBe('number')
    expect((frame.current as number) > 0).toBe(true)
    expect((frame.threshold as number) > 0).toBe(true)
    expect(typeof frame.sessionId).toBe('string')
  })

  it('argv 含 --print 长旗标：同样发帧', () => {
    process.argv = [...savedArgv, '--print']
    expect([...emitPrintTurnEndTokenUsage(messages, MODEL)].length).toBe(1)
  })

  it('argv 无 print 旗标（daemon / REPL / 测试进程）：零帧，不与 turnRunner 补发双发', () => {
    process.argv = savedArgv.filter(a => a !== '-p' && a !== '--print')
    expect([...emitPrintTurnEndTokenUsage(messages, MODEL)]).toEqual([])
  })

  it('帧与 buildTokenUsageFrame（daemon turnRunner 同源构造器）同形', () => {
    process.argv = [...savedArgv, '-p']
    const [frame] = [...emitPrintTurnEndTokenUsage(messages, MODEL)]
    const reference = buildTokenUsageFrame(messages, MODEL, 'ref-session', 'turn_end')
    expect(Object.keys(frame!).sort()).toEqual(Object.keys(reference).sort())
  })
})
