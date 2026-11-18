import { describe, it, expect, afterEach } from 'bun:test'
import {
  ASYNC_AGENT_ALLOWED_TOOLS,
  ALL_AGENT_DISALLOWED_TOOLS,
  CUSTOM_AGENT_DISALLOWED_TOOLS,
} from '../../../constants/tools.js'
import { ASK_KNOWLEDGE_BASE_TOOL_NAME } from '../constants.js'
import { getAllBaseTools } from '../../../tools.js'
import { AskKnowledgeBaseTool } from '../AskKnowledgeBaseTool.js'

const SAVED_EXPERT = process.env.LOOM_EXPERT_MODE
const SAVED_ENDPOINT = process.env.LOOM_ACP_SUBSESSION_ENDPOINT
const ENDPOINT = 'wss://loom.example/loom/ade/1/worker/api/acp/connect'

afterEach(() => {
  if (SAVED_EXPERT === undefined) delete process.env.LOOM_EXPERT_MODE
  else process.env.LOOM_EXPERT_MODE = SAVED_EXPERT
  if (SAVED_ENDPOINT === undefined) delete process.env.LOOM_ACP_SUBSESSION_ENDPOINT
  else process.env.LOOM_ACP_SUBSESSION_ENDPOINT = SAVED_ENDPOINT
})

function setEnv(expert: boolean, endpoint: string | undefined) {
  if (expert) process.env.LOOM_EXPERT_MODE = '1'
  else delete process.env.LOOM_EXPERT_MODE
  if (endpoint === undefined) delete process.env.LOOM_ACP_SUBSESSION_ENDPOINT
  else process.env.LOOM_ACP_SUBSESSION_ENDPOINT = endpoint
}

describe('ask_knowledge_base 注册与门控', () => {
  it('在 getAllBaseTools 里', () => {
    expect(getAllBaseTools().some((t) => t.name === ASK_KNOWLEDGE_BASE_TOOL_NAME)).toBe(true)
  })

  it('不在 ASYNC_AGENT_ALLOWED_TOOLS（v1 仅主循环，防子 agent 重复查询/预算失控，基线 spec §5.1）', () => {
    expect(ASYNC_AGENT_ALLOWED_TOOLS.has(ASK_KNOWLEDGE_BASE_TOOL_NAME)).toBe(false)
  })

  // 「不在 async 白名单」不足以维持不变式：该白名单只在 filterToolsForAgent 的 isAsync 分支生效
  // （同步子 agent 绕过），而 hook agent（execAgentHook）只过滤 ALL_AGENT_DISALLOWED_TOOLS、
  // 压根不看白名单。不变式必须钉在 disallow set 上。
  it('在 ALL_AGENT_DISALLOWED_TOOLS（覆盖同步子 agent 与 hook agent 两条绕过路径）', () => {
    expect(ALL_AGENT_DISALLOWED_TOOLS.has(ASK_KNOWLEDGE_BASE_TOOL_NAME)).toBe(true)
    expect(CUSTOM_AGENT_DISALLOWED_TOOLS.has(ASK_KNOWLEDGE_BASE_TOOL_NAME)).toBe(true)
  })

  // hook agent（Stop / SubagentStop，execAgentHook）构造工具池时同样应用 ALL_AGENT_DISALLOWED_TOOLS
  it('hook agent 的过滤口径同样排除 KB（execAgentHook 应用 ALL_AGENT_DISALLOWED_TOOLS）', () => {
    const hookTools = [{ name: ASK_KNOWLEDGE_BASE_TOOL_NAME }, { name: 'Read' }].filter(
      (t) => !ALL_AGENT_DISALLOWED_TOOLS.has(t.name),
    )
    expect(hookTools.map((t) => t.name)).toEqual(['Read'])
  })

  // 可见性四象限（spec 2026-07-09 expert-mode-kb-exclusive-gating §3.1）：
  // 专家模式「且」endpoint 非空才可见 —— 默认模式永不调用 KB；专家模式无 endpoint 不暴露死工具
  it('默认模式：无论 endpoint 有无，工具都不可见（默认模式永不调用知识库）', () => {
    setEnv(false, undefined)
    expect(AskKnowledgeBaseTool.isEnabled()).toBe(false)
    setEnv(false, ENDPOINT)
    expect(AskKnowledgeBaseTool.isEnabled()).toBe(false)
  })

  it('专家模式 + 无 endpoint：不可见（不暴露一调用就 unavailable 的死工具）', () => {
    setEnv(true, undefined)
    expect(AskKnowledgeBaseTool.isEnabled()).toBe(false)
    setEnv(true, '   ')
    expect(AskKnowledgeBaseTool.isEnabled()).toBe(false)
  })

  it('专家模式 + endpoint：可见', () => {
    setEnv(true, ENDPOINT)
    expect(AskKnowledgeBaseTool.isEnabled()).toBe(true)
  })

  // 提示词语义（spec 2026-08-04 kb-default-first §3.2，bugs#1318）：工具只在专家模式可见，
  // 故仍是单一套文案，但强度从「按需调用」升为「默认先查」——「仅在问题明显依赖」这类保守
  // 措辞会让「帮我查一下 X 测试用例」被判为本地文件检索而绕开知识库（issue 复现的直接原因）。
  it('description：默认先查，且不含被推翻的保守措辞', async () => {
    setEnv(true, ENDPOINT)
    const desc = await AskKnowledgeBaseTool.description()
    expect(desc).toContain('专家模式')
    expect(desc).toContain('先调用本工具检索知识库')
    expect(desc).not.toContain('仅在问题明显依赖')
  })

  // codex R3：工具 schema（description + prompt）与 system prompt bullet 一样被后台 fork
  // 继承（runForkedAgent 复用父的 rendered bytes），故豁免句必须三处同步——只改 bullet 是
  // 半修。compact fork 是 maxTurns:1，那一轮若花在必被拒的 KB 调用上，摘要直接失败降级。
  it('description / prompt 均带后台任务豁免（与 sessionGuidance bullet 三处同步）', async () => {
    setEnv(true, ENDPOINT)
    expect(await AskKnowledgeBaseTool.description()).toContain('后台任务')
    const p = await AskKnowledgeBaseTool.prompt()
    expect(p).toContain('执行后台任务而非回答用户时一律不要调用')
    for (const job of ['压缩 / 总结对话', '提取记忆', 'side question']) {
      expect(p).toContain(job)
    }
  })

  it('prompt：默认先查 + 不因像本地检索而跳过 + 续行不重复 + 两条基线红线', async () => {
    setEnv(true, ENDPOINT)
    const p = await AskKnowledgeBaseTool.prompt()
    expect(p).toContain('默认先调用一次')
    // 本次 issue 的显式反例，防后续改文案时被当冗余删掉
    expect(p).toContain('不要因为问题看起来像本地代码 / 文件检索就跳过')
    expect(p).toContain('不重复查')
    // 2026-06-25 基线红线，历次改版不动
    expect(p).toContain('未获得知识库依据')
    expect(p).toContain('只返回检索证据')
    expect(p).not.toContain('仅在问题明显依赖')
  })

  // codex R1 P1：defer 与「每个新问题先调一次」的指令互斥——被 defer 时首个请求不含本工具
  // schema，模型必须先花一轮 ToolSearch 加载，「首个工具调用为 KB」不可达。tool search 在
  // Bedrock / Vertex / Foundry 部署下默认就开（proxy 启发式禁用只覆盖 firstParty + 非一方
  // base_url），不是只有显式 ENABLE_TOOL_SEARCH 才触发。仍是恒常量：默认模式工具不可见，
  // 无需读 env，故不存在 exclusive-gating §3.3 说的求值时机不对称。
  it('shouldDefer 恒 false（不被 tool search defer，保证首调指令可达）', () => {
    expect(AskKnowledgeBaseTool.shouldDefer).toBe(false)
  })
})
