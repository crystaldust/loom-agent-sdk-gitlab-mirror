import { beforeEach, describe, expect, it } from 'bun:test'
import { addInvokedSkill, clearInvokedSkills } from '../../bootstrap/state.js'
import { truncateToRoughTokenBudget } from '../tokenEstimation.js'
import {
  createSkillAttachmentIfNeeded,
  POST_COMPACT_MAX_TOKENS_PER_SKILL,
} from './compact.js'

// roughTokenCountEstimation 改成 UTF-8 字节口径后，凡是「先用它判超没超、再按
// maxTokens * 4 当**字符**预算 slice」的地方都单位错配了。`truncateToTokens` 是其中一处，
// 而它的失败形态特别糟：守卫说超标、slice 却一个字都没砍，函数返回**完整内容**并在末尾
// 拼上「已为压缩截断」——对模型撒谎，模型多半照提示再 Read 一次把内容原样读回来，正好
// 抵消 compact 的收益。
//
// 这个文件从公开入口（createSkillAttachmentIfNeeded）钉住它，而不是只测 helper：
// helper 对了但调用点没换过去，照样是原来的 bug。
const SKILL_TRUNCATION_MARKER_HEAD = '[... skill content truncated'

function skillContentOf(attachment: unknown): string {
  const skills = (
    attachment as { attachment: { skills: Array<{ content: string }> } }
  ).attachment.skills
  return skills[0]!.content
}

describe('skill 内容按 token 预算截断（字节口径）', () => {
  beforeEach(() => {
    clearInvokedSkills()
  })

  it('中文 skill 判超标时必须真的砍掉内容，不能返回全文却拼截断标记', () => {
    // 8,000 中文字符 = 24,000 字节 ≈ 6,000 est token > 5,000，判定超标。
    // 旧实现的 charBudget = 5000 * 4 = 20,000 **字符** > 8,000，slice 原样返回全文。
    const content = '配'.repeat(8_000)
    addInvokedSkill('cjk', 'test:cjk', content, null)

    const out = skillContentOf(createSkillAttachmentIfNeeded())

    expect(out).toContain(SKILL_TRUNCATION_MARKER_HEAD)
    // 标记声称截断了，那就必须真的比原文短
    expect(out.replace(SKILL_TRUNCATION_MARKER_HEAD, '').length).toBeLessThan(
      content.length,
    )
  })

  it('截断后的内容真的落在 POST_COMPACT_MAX_TOKENS_PER_SKILL 预算内', () => {
    // 25,000 中文字符 = 75,000 字节 ≈ 18,750 est token。
    // 旧实现走真截断分支时保留 20,000 字符 = 60,000 字节 ≈ 15,000 token，超预算 3 倍。
    const content = '配'.repeat(25_000)
    addInvokedSkill('cjk-big', 'test:cjk-big', content, null)

    const out = skillContentOf(createSkillAttachmentIfNeeded())

    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(
      POST_COMPACT_MAX_TOKENS_PER_SKILL * 4,
    )
  })

  it('ASCII skill 行为不变：预算内的原样返回，超预算的按字符≈字节截断', () => {
    const small = 'a'.repeat(1_000)
    addInvokedSkill('ascii-small', 'test:ascii-small', small, null)
    expect(skillContentOf(createSkillAttachmentIfNeeded())).toBe(small)

    clearInvokedSkills()
    const big = 'a'.repeat(30_000) // 7,500 token > 5,000
    addInvokedSkill('ascii-big', 'test:ascii-big', big, null)
    const out = skillContentOf(createSkillAttachmentIfNeeded())
    expect(out).toContain(SKILL_TRUNCATION_MARKER_HEAD)
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(
      POST_COMPACT_MAX_TOKENS_PER_SKILL * 4,
    )
  })
})

describe('truncateToRoughTokenBudget', () => {
  it('是 roughTokenCountEstimation 的逆运算：截完再估不超预算', () => {
    for (const content of [
      '配'.repeat(10_000),
      'a'.repeat(10_000),
      '配a'.repeat(5_000),
      '🙂'.repeat(3_000),
    ]) {
      const out = truncateToRoughTokenBudget(content, 1_000)
      expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(4_000)
    }
  })

  it('预算够时原样返回', () => {
    expect(truncateToRoughTokenBudget('配'.repeat(10), 1_000)).toBe(
      '配'.repeat(10),
    )
  })

  it('切点落在 code point 边界，不会把代理对劈成两半', () => {
    // 每个 emoji 4 字节；预算 10 字节只能装 2 个整的（8 字节），第 3 个放不下
    const out = truncateToRoughTokenBudget('🙂'.repeat(5), 10 / 4)
    expect(out).toBe('🙂🙂')
    // 往返不产生 U+FFFD
    expect(Buffer.from(out, 'utf8').toString('utf8')).toBe(out)
  })

  it('预算为 0 或负数时返回空串，不抛', () => {
    expect(truncateToRoughTokenBudget('配'.repeat(10), 0)).toBe('')
    expect(truncateToRoughTokenBudget('配'.repeat(10), -5)).toBe('')
  })
})
