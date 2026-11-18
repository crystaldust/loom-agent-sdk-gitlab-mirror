import { describe, expect, it } from 'bun:test'
import { getSessionSpecificGuidanceSection } from '../prompts.js'
import { ASK_KNOWLEDGE_BASE_TOOL_NAME } from '../../tools/AskKnowledgeBaseTool/constants.js'

/**
 * 不变式：专家模式的「默认先查知识库」bullet 与 ask_knowledge_base 工具可见性严格同生共死
 * （spec 2026-08-04 kb-default-first §3.3，bugs#1318）。
 *
 * 判据是 enabledTools 而非 LOOM_EXPERT_MODE —— 工具 isEnabled 已是「专家模式 且 endpoint 可用」
 * 的合取，复用即等价；若哪天改成读 env，专家模式 + 无 endpoint 会生成一条指向不存在工具的指令。
 *
 * 反向断言（默认模式一个知识库字眼都不出现）对应产品硬需求：默认模式下模型不该知道知识库存在。
 */
describe('Session-specific guidance 的知识库 bullet', () => {
  const section = (tools: string[]) =>
    getSessionSpecificGuidanceSection(new Set(tools), []) ?? ''

  it('KB 工具可见时生成，含默认先查 + 反例 + 续行豁免 + 失败明示', () => {
    const s = section([ASK_KNOWLEDGE_BASE_TOOL_NAME])
    expect(s).toContain(ASK_KNOWLEDGE_BASE_TOOL_NAME)
    expect(s).toContain('asks a new question')
    // 本次 issue 的直接症状（问题像本地文件检索 → 模型绕开知识库去 Grep），显式反例防回归
    expect(s).toContain('local code or file search')
    expect(s).toContain('continuation messages')
    expect(s).toContain('no knowledge base evidence was obtained')
  })

  // codex R2：本 bullet 会被所有后台 fork 继承——compact / autoCompact / extractMemories /
  // sessionMemory / agentSummary / promptSuggestion / speculation / autoDream / sideQuestion
  // 都经 runForkedAgent 复用父的 rendered bytes（byte-exact 是 prompt cache 命中的前提，
  // 不能在 fork 侧重渲染），而它们的 canUseTool 多数拒绝工具。没有这句豁免，每次压缩 /
  // 提取记忆都白付一次被拒的 KB 调用（compact 与 sessionMemory 是高频路径）。
  it('自带后台任务豁免（防被高频后台 fork 继承后白调）', () => {
    const s = section([ASK_KNOWLEDGE_BASE_TOOL_NAME])
    expect(s).toContain('background job')
    for (const job of ['compacting', 'extracting memories', 'side question']) {
      expect(s).toContain(job)
    }
  })

  it('KB 工具不可见时整条消失，且不留任何知识库措辞（默认模式硬需求）', () => {
    const s = section(['Read', 'Grep'])
    expect(s).not.toContain(ASK_KNOWLEDGE_BASE_TOOL_NAME)
    expect(s.toLowerCase()).not.toContain('knowledge base')
    expect(s).not.toContain('Expert mode')
  })
})
