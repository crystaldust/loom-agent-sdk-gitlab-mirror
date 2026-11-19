# Loom Agent SDK 工作约定

本项目是供 Electron / Node.js 客户端本机接入的精简 Agent SDK。产品范围与验收以[首版设计基线](docs/specs/2026-11-17-agent-sdk-extraction-design.md)及 `docs/specs/` 下的后续增量设计为准，当前公开接入契约以[对接总览](docs/integration.md)为准；源码结构、开发命令与验收状态查 [DEVELOPMENT](DEVELOPMENT.md)、[README](README.md) 和实际文件，不能把规划接口或未实机验证项当成已验收能力。

## 工作入口

- 中文回复，代码、标识和命令保持英文。先说明结果、证据和实际阻碍；按本次用户授权推进设计、实现、维护或验证，不为常规选择重复提问，也不擅自超出授权范围。
- 先检查当前项目和相关文件；LAC / LoomX 只是复用来源，未经单独授权不修改它们，不借用其 Git 分支、远端或发布配置。
- 根入口保持简短，专项规则只维护一份。Codex 等不自动按 Markdown frontmatter `paths` 加载规则的宿主须按下表主动读取；Claude Code 通过同目录 [CLAUDE.md](CLAUDE.md) 导入本入口。

| 工作范围 | 修改前读取 |
|---|---|
| SDK、Runtime、协议、构建脚本与依赖、示例或行为测试 | [.agents/rules/engineering.md](.agents/rules/engineering.md)，再读 docs/specs/ 中对应设计章节 |
| runtime/icode 内核源码 | [.agents/rules/engineering.md](.agents/rules/engineering.md) 与 [runtime/icode/AGENTS.md](runtime/icode/AGENTS.md) |
| 验证选择、测试、联调或完成声明 | [.agents/rules/verification.md](.agents/rules/verification.md) |
| 设计、计划与接入交付文档 | 对应设计章节；修改交付文档须核对 [.agents/rules/verification.md](.agents/rules/verification.md) 的版本、路径与格式门禁；规则或验证变化时同步本入口及验证规则 |

## 范围与配置边界

- 目标部署为 Linux x64，开发联调另覆盖 Windows x64 和 Apple 芯片 macOS。按实际调用链维护最小编译闭包与依赖；新增范围先核对设计和用户授权。
- 本文件约束开发 Agent；`domainKnowledgeDir` 与 `skillsDirs` 是产品运行时的行业资料与受控技能配置，不能把客户资料或运行期 `SKILL.md` 当作开发 Agent 的项目指令或宿主权限设置。
- 开发 Agent 的模型、reasoning effort、审批、沙箱、MCP 和 hooks 继承当前宿主配置；不在项目硬编码或复制个人账号、主机路径和信任记录。开发模型与产品接入的模型端点是两套配置。
- 不复制 LoomX 的 UI 规范、共享登录、Runner、多宿主、市场插件或发版 hook。本项目确需相应能力时再建立最小规则。

## 实施与交付

- 保留已有改动；默认在项目主目录工作，不擅自创建 worktree、回滚、stash 或迁移备份。优先做最小化编辑，按实际风险验证。
- 不修改或提交密钥、凭证和 `.env`；不可逆对外操作遵守用户授权与宿主边界。Agent 文档不代表新增工具权限。
- Git 操作前核对本项目分支、基点、完整状态和目标远端（本项目同时配置 `origin` 与 `gitlab`，按用户要求选择），不借其他项目交付。提交、推送和合并服从本次授权，保护分支（如 `main`）不直接提交，不覆盖远端历史。
- 独立调查确有收益时有限委派，明确文件所有权和证据；常规自查留在主循环。技能按任务选用，不引入固定模型或强制技能链。
- 新设计放 `docs/specs/`，独立实施计划确有需要时放 `docs/plans/`；现有设计已含任务和验收，不重复生成平行计划。`CLAUDE.md` 仅导入本文件，不复制规则正文。

## 命令与状态

命令以本项目实际 `package.json` 和 [DEVELOPMENT.md](DEVELOPMENT.md) 为准，不能照抄 LoomX / LAC 的 install、verify 或发布命令。基于新代码再次生成交付包时必须升级版本号：优先执行 `npm run pack:delivery -- --bump patch|minor|major|<x.y.z>`（或先运行 `npm run version:bump -- <spec>` 再 `npm run pack:delivery`），同步更新锁文件、接入文档与 Electron 示例并清理 `dist/delivery/` 中的旧版本 `.tgz`；不复用已交付版本号覆盖旧包（本地同版本验证仅允许显式传 `--allow-same-version`）。全量 `npm test` 中的交付与品牌门禁依赖已构建的 `dist/`、`bin/` 与 `dist/delivery/`；构建或测试入口变化时同步更新 [DEVELOPMENT.md](DEVELOPMENT.md)，完成声明始终区分静态检查、本机联调与真实 Linux / Electron / 目标模型验收。
