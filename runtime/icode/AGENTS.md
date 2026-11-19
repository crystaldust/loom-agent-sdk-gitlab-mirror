# iCode 内核 fork 开发指南

## Project Structure & Module Organization
核心源码位于 `src/`，生产入口是 `src/bootstrap-entry.ts`。入口、共享包、扩展点与开发命令见 [README](README.md)。SDK 单元测试与真实 Runtime 集成测试统一维护在仓库根目录的 `tests/`。

## Build, Test, and Development Commands
按仓库根目录的 [验证规则](../../.agents/rules/verification.md) 选择检查。内核变更需重新编译宿主 Runtime（`npm run build:runtime:host`）并运行仓库根目录的 `npm test` 验证 app-server、模型直连、权限与恢复链路。

## Coding Style & Naming Conventions
代码以 TypeScript 与 ESM 为主。严格跟随相邻文件风格；多数文件省略分号、使用单引号，变量与函数用 camelCase，管理类用 PascalCase。注释明确要求 import 顺序稳定时不得重排。

提交与 MR 规则继承仓库根 `AGENTS.md`；不要在本目录另建一套提交约定。

## Restoration Notes
这是自维护 fork，不是 pristine upstream，也不再做自动上游同步。保留 `LOOM PATCH` 标记，修改 restoration fallback 或 shim 时保持变更最小且可审计。
