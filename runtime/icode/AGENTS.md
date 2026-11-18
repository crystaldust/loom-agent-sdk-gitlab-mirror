# iCode 内核 fork 开发指南

## Project Structure & Module Organization
核心源码位于 `src/`，生产入口是 `src/bootstrap-entry.ts`。入口、共享包、扩展点与开发命令见 [README](README.md)。内核单元测试与被测模块同置于 `src/`，SDK 测试位于仓库根目录的 `tests/`。

## Build, Test, and Development Commands
按仓库根目录的 [验证规则](../../.agents/rules/verification.md) 选择检查。内核变更用 Bun 执行相关测试并按需构建宿主 Runtime。SDK 的 TypeScript 检查只覆盖 SDK，涉及 app-server 或模型协议的变更需运行对应 Runtime 集成测试。

## Coding Style & Naming Conventions
代码以 TypeScript、ESM 与 `react-jsx` 为主。严格跟随相邻文件风格；多数文件省略分号、使用单引号，变量与函数用 camelCase，React 组件与管理类用 PascalCase，命令目录用 kebab-case。注释明确要求 import 顺序稳定时不得重排。

## Testing Guidelines
测试以行为命名，开发期先跑聚焦用例。`src/skills/bundled/` 是产品提示词，由 TS 注册器导入，不是 Codex 开发技能；不要仅为满足开发技能 frontmatter 规范修改它们。修改提示词需验证注册、正文构造与目标行为，Markdown 导入保留 text loader。

提交与 MR 规则继承仓库根 `AGENTS.md`；不要在本目录另建一套提交约定。

## Restoration Notes
这是自维护 fork，不是 pristine upstream，也不再做自动上游同步。保留 `LOOM PATCH` 标记，修改 restoration fallback 或 shim 时保持变更最小且可审计。
