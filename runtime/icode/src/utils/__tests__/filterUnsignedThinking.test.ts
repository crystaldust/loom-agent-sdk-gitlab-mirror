import { describe, expect, test } from 'bun:test'
import { filterUnsignedThinkingBlocks, unsignedThinkingStripLeavesBareToolUse } from '../messages.js'

/** B8 合成 thinking 块（signature 空/缺）不得进模型出站历史：隧道回退 SSE 时，无签名块会在
 *  校验签名的上游（firstParty Anthropic 系）触发 API 400，让一次透明回退变成硬失败（codex R1 P1）。 */

const asst = (content: unknown, id = 'm1') => ({
  type: 'assistant',
  message: { id, role: 'assistant', content },
})
const user = (content: unknown) => ({ type: 'user', message: { role: 'user', content } })

describe('filterUnsignedThinkingBlocks', () => {
  test('中位无签名 thinking（B8 合成形状）被剥掉，text 保留', () => {
    const msgs = [
      asst([
        { type: 'thinking', thinking: 'synth', signature: '' },
        { type: 'text', text: 'answer' },
      ]),
    ] as any
    const out = filterUnsignedThinkingBlocks(msgs) as any
    expect(out[0].message.content).toEqual([{ type: 'text', text: 'answer' }])
  })

  test('signature 字段缺失同样被剥（同类不可回传形状）', () => {
    const msgs = [asst([{ type: 'thinking', thinking: 'x' }, { type: 'text', text: 't' }])] as any
    const out = filterUnsignedThinkingBlocks(msgs) as any
    expect(out[0].message.content).toEqual([{ type: 'text', text: 't' }])
  })

  test('真签名 thinking 与 redacted_thinking 原样保留（Claude interleaved 保真不受影响）', () => {
    const content = [
      { type: 'thinking', thinking: 'real', signature: 'sig_abc' },
      { type: 'redacted_thinking', data: 'blob' },
      { type: 'text', text: 't' },
    ]
    const msgs = [asst(content)] as any
    const out = filterUnsignedThinkingBlocks(msgs) as any
    expect(out[0].message.content).toEqual(content)
  })

  test('user 消息 / string content / 无需剥离的消息：原引用透传不重建', () => {
    const u = user('hi') as any
    const plain = asst('plain string') as any
    const clean = asst([{ type: 'text', text: 'x' }]) as any
    const out = filterUnsignedThinkingBlocks([u, plain, clean] as any) as any
    expect(out[0]).toBe(u)
    expect(out[1]).toBe(plain)
    expect(out[2]).toBe(clean)
  })

  test('剥空成 [] 的消息保留（空内容由下游 ensureNonEmptyAssistantContent 兜底）', () => {
    const msgs = [asst([{ type: 'thinking', thinking: 'only', signature: '' }])] as any
    const out = filterUnsignedThinkingBlocks(msgs) as any
    expect(out).toHaveLength(1)
    expect(out[0].message.content).toEqual([])
  })
})

/** review F7：隧道 [thinking(sig:''), tool_use] 轮次在回退 SSE 时被剥成裸 tool_use——thinking
 *  开启下上游会 400（Expected thinking or redacted_thinking, but found tool_use）。检测「剥完
 *  末段 assistant 只剩裸 tool_use」的形状，调用方据此对本请求禁用 extended thinking。 */
describe('unsignedThinkingStripLeavesBareToolUse', () => {
  const toolUse = { type: 'tool_use', id: 'tu1', name: 'Bash', input: {} }
  const unsigned = { type: 'thinking', thinking: 'synth', signature: '' }
  const signed = { type: 'thinking', thinking: 'real', signature: 'sig_abc' }
  const toolResult = user([{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }])

  test('末段 assistant [无签名 thinking, tool_use] + 尾随 tool_result → true（隧道回退形状）', () => {
    const msgs = [user('hi'), asst([unsigned, toolUse]), toolResult] as any
    expect(unsignedThinkingStripLeavesBareToolUse(msgs)).toBe(true)
  })

  test('内核按块分次 yield：同 id 连续单块 assistant（thinking / tool_use 各一条）同样命中', () => {
    const msgs = [user('hi'), asst([unsigned], 'm1'), asst([toolUse], 'm1'), toolResult] as any
    expect(unsignedThinkingStripLeavesBareToolUse(msgs)).toBe(true)
  })

  test('签名 thinking + tool_use（正常 Claude interleaved）→ false，不干预', () => {
    const msgs = [user('hi'), asst([signed, toolUse]), toolResult] as any
    expect(unsignedThinkingStripLeavesBareToolUse(msgs)).toBe(false)
  })

  test('本就无 thinking 的 tool_use 轮（adaptive 无思考轮的既有形状）→ false，不干预', () => {
    const msgs = [user('hi'), asst([{ type: 'text', text: 'run it' }, toolUse]), toolResult] as any
    expect(unsignedThinkingStripLeavesBareToolUse(msgs)).toBe(false)
  })

  test('末段 assistant 无 tool_use（纯回答被剥 thinking）→ false（空/纯文本不会触发 tool_use 校验）', () => {
    const msgs = [user('hi'), asst([unsigned, { type: 'text', text: 'ans' }])] as any
    expect(unsignedThinkingStripLeavesBareToolUse(msgs)).toBe(false)
  })

  test('无签名与签名混存（同段既有合成又有真块）→ false（剥后仍有 thinking 打头的可能，不抢跑禁用）', () => {
    const msgs = [user('hi'), asst([signed, unsigned, toolUse]), toolResult] as any
    expect(unsignedThinkingStripLeavesBareToolUse(msgs)).toBe(false)
  })

  test('更早轮次的隧道形状不影响判定：只看末段 assistant 连段', () => {
    const msgs = [
      user('hi'),
      asst([unsigned, toolUse], 'm1'),
      toolResult,
      asst([{ type: 'text', text: 'done' }], 'm2'),
      user('next'),
    ] as any
    expect(unsignedThinkingStripLeavesBareToolUse(msgs)).toBe(false)
  })
})
