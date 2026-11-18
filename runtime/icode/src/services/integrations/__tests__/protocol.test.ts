import { describe, expect, it } from "bun:test";
import initializeFixture from "../../../../../../packages/loom-acp-codec/test/fixtures/wire-contract/initialize-integration-capabilities.json";
import promptFixture from "../../../../../../packages/loom-acp-codec/test/fixtures/wire-contract/prompt-integration-capability.json";
import {
  ADE_INTEGRATION_CAPABILITIES_KEY,
  buildIntegrationPrompt,
  buildIntegrationPromptPayload,
  parseAdeIntegrationCapabilities,
} from "../protocol.js";

const CAPABILITY = {
  name: "gitlab-subagent",
  summary: "操作 GitLab Issue/MR",
  description: "管理 GitLab Issue 和 MR",
};

describe("integration protocol mirror", () => {
  it("从共享 initialize fixture 的精确字段路径生成规范化 snapshot", () => {
    expect(
      parseAdeIntegrationCapabilities(initializeFixture.agentCapabilities),
    ).toEqual({
      capabilities: [CAPABILITY],
      droppedItems: 0,
    });
  });

  it("缺失能力键和空数组都得到空 snapshot", () => {
    expect(parseAdeIntegrationCapabilities({})).toEqual({
      capabilities: [],
      droppedItems: 0,
    });
    expect(
      parseAdeIntegrationCapabilities({
        [ADE_INTEGRATION_CAPABILITIES_KEY]: [],
      }),
    ).toEqual({
      capabilities: [],
      droppedItems: 0,
    });
  });

  it("有效重复路由名拒绝整份清单，单项畸形记录原因后丢弃", () => {
    expect(
      parseAdeIntegrationCapabilities({
        [ADE_INTEGRATION_CAPABILITIES_KEY]: [
          CAPABILITY,
          { ...CAPABILITY, summary: "重复项" },
        ],
      }),
    ).toEqual({
      capabilities: [],
      droppedItems: 0,
      rejectedReason: "duplicate_name",
    });

    expect(
      parseAdeIntegrationCapabilities({
        [ADE_INTEGRATION_CAPABILITIES_KEY]: [
          { ...CAPABILITY, serverOnly: "ignored" },
          { name: "Invalid_Name", summary: "bad", description: "bad" },
        ],
      }),
    ).toEqual({
      capabilities: [CAPABILITY],
      droppedItems: 1,
      droppedIssues: [
        { index: 1, name: "Invalid_Name", reason: "invalid_name" },
      ],
    });
  });

  it("同名空字段项仍按重复路由拒绝整份清单", () => {
    expect(
      parseAdeIntegrationCapabilities({
        [ADE_INTEGRATION_CAPABILITIES_KEY]: [
          CAPABILITY,
          { ...CAPABILITY, summary: "" },
        ],
      }),
    ).toEqual({
      capabilities: [],
      droppedItems: 1,
      droppedIssues: [
        { index: 1, name: "gitlab-subagent", reason: "empty_summary" },
      ],
      rejectedReason: "duplicate_name",
    });
  });

  it("integration prompt 逐字段等于共享 wire fixture", () => {
    expect(
      buildIntegrationPrompt("session-1", "gitlab-subagent", "integration-1", {
        task: "给 MR !123 添加评论",
        target: { project: "loom/loom-agent-client", mergeRequestIid: 123 },
      }),
    ).toEqual(promptFixture);
  });

  it("prompt payload 不绑定 sessionId，保留共享 wire fixture 的正文与路由元数据", () => {
    expect(
      buildIntegrationPromptPayload("gitlab-subagent", "integration-1", {
        task: "给 MR !123 添加评论",
        target: { project: "loom/loom-agent-client", mergeRequestIid: 123 },
      }),
    ).toEqual({
      prompt:
        '请使用已注册的 gitlab-subagent 子智能体处理以下任务；不要改用其他集成能力。\n\n任务：给 MR !123 添加评论\n\n目标：{"project":"loom/loom-agent-client","mergeRequestIid":123}',
      delegatedPrompt:
        '请直接使用当前可用的 gitlab-subagent 集成工具处理以下任务；不要再寻找或委派给同名子智能体，也不要改用其他集成能力。\n\n任务：给 MR !123 添加评论\n\n目标：{"project":"loom/loom-agent-client","mergeRequestIid":123}',
      promptMeta: promptFixture.params._meta,
    });
  });

  it("prompt 正文显式携带已复验的 capability 名供服务端子会话定向", () => {
    const payload = buildIntegrationPromptPayload(
      "gitlab-subagent",
      "integration-1",
      { task: "给 MR !123 添加评论" },
    );

    expect(payload.prompt).toStartWith(
      "请使用已注册的 gitlab-subagent 子智能体处理以下任务；不要改用其他集成能力。",
    );
  });
});
