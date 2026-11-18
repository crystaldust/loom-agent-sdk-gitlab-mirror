# ACP v2 schema 快照

- 上游：https://github.com/zed-industries/agent-client-protocol
- commit：`7a6b8426845a1dd680ee058e7fd3aa1e56070fec`
- 拷贝日期：2026-07-02
- 文件：`schema.json`（v2 基线，无 unstable feature）、`meta.json`（方法面清单）
- 协议版本：protocolVersion = 2（草案，未定稿）

## 为什么钉快照而不是跟 npm 版本

v2 草案在高速变动（2026-06 单月四个 release 均改结构面），且上游 HEAD 常领先已发布版本。
客户端与服务端必须消费同一份契约基线 —— 见 spec
[docs/specs/2026-07-02-acp-dialect-codec-design.md](../../../../docs/specs/2026-07-02-acp-dialect-codec-design.md) §10。

## 升级流程

1. 与服务端约定新快照 commit（双端同刊，禁止单端悄悄追上游）
2. 覆盖本目录 schema.json / meta.json，更新本文件 commit 与日期
3. 过一遍 spec §15 契约 review 清单的差异复核
4. 跑 `npm run check:acp-drift`（对比上游 main）与本包全部测试

## 漂移检查

`npm run check:acp-drift`（根目录）—— 对比上游 main 分支当前 schema 与本快照，
有差异则输出摘要并 exit 1。仅手动/定时排查用，不在 verify 链。
