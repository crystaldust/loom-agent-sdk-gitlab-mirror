import { describe, expect, it } from "bun:test"
import { FORWARDED_SUBAGENT_PROGRESS_TYPES } from "../AgentTool.js"

describe("subagent progress 转发白名单", () => {
  it("agent_progress 在白名单内（子会话活动帧经 subagent 上传，spec §5.6 嵌套场景）", () => {
    expect(FORWARDED_SUBAGENT_PROGRESS_TYPES.has("agent_progress")).toBe(true)
  })
  it("bash/powershell 原有转发不回归", () => {
    expect(FORWARDED_SUBAGENT_PROGRESS_TYPES.has("bash_progress")).toBe(true)
    expect(FORWARDED_SUBAGENT_PROGRESS_TYPES.has("powershell_progress")).toBe(true)
  })
})
