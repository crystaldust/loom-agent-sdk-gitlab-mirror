---
paths:
  - "docs/**"
  - "README.md"
  - "DEVELOPMENT.md"
  - "tests/**"
  - "src/**"
  - "runtime/**"
  - "scripts/**"
  - "package.json"
  - "examples/electron/**"
  - "**/*.test.*"
---

# 验证与证据

首版验收项目维护在[首版设计 §12](../../docs/specs/2026-11-17-agent-sdk-extraction-design.md#12-首版验收清单)，增量能力验收见 `docs/specs/` 对应设计文档（会话恢复、独立会话日志、多账户隔离、宿主减负、受控技能）。本文件只规定检查选择和证据边界。

## 按改动选择检查

- 纯文档或 Agent 规则：检查 Markdown、内部链接、引用、frontmatter 和范围一致性，不为纯内部文档运行完整业务测试。修改交付文档（`README.md`、`docs/integration.md`、`docs/integration/*.md`、`examples/electron/README.md`）时，额外检查无构建机绝对路径、表格不使用加粗或反引号、相对链接有效且版本号与 `package.json` 一致（可用 `npm run version:sync` 或定向运行 `tests/unit/deliveryBuild.test.ts` 验证）。
- 实现或行为变化：从实际 `package.json` 选择最小充分检查（`npm run typecheck`、定向 `npx vitest run <file>`、`npm run test:unit`、`npm run test:integration`），不能声称已运行不存在的 `npm run verify` 或沿用其他项目的成功日志。
- 构建与测试前置依赖：修改 `runtime/` 后必须先运行 `npm run build:runtime:host` 更新 `dist/runtime/<platform>-<arch>/`，再跑 `npm run test:integration`（集成测试直接加载该宿主 Runtime）。全量 `npm test` 及 `npm run test:unit` 包含交付门禁（`deliveryBuild.test.ts`）与品牌洁净门禁（`brandCleanliness.test.ts`），校验已生成的 `dist/`、`bin/` 与 `dist/delivery/`；代码或交付文档变动后须先执行 `npm run pack:delivery`（本地同版本调试传 `--allow-same-version`，新交付按根 `AGENTS.md` 升级版本号）再跑全量 `npm test`。
- 复用同一输入、环境和范围的有效证据；只有变化、失败或覆盖缺口才补检查，不因提交、报告或切换阶段重复全部测试。
- 关键长命令保存 stdout、stderr、真实退出码和日志路径。输出为空先查日志，失败先查最早的原始错误，不盲目重复启动。

## 完整链路要取得的证据

| 链路 | 检查重点 |
|---|---|
| Linux Electron 与跨平台宿主 | 实际架构、CPU 指令集、glibc、ELF 执行策略和 Electron 版本；app.asar 外的静态可执行资源；主进程持有、渲染层重载、正常关闭和宿主崩溃后的进程树回收（POSIX fd 3 进程组与 Windows stdin EOF 任务树）；Linux Runtime 自身强制退出后，仍需回收在途 Bash 和已返回命令的同组子进程；Windows 禁用 Bash |
| DeepSeek 直连 | 实际配置端点和模型；默认关闭 thinking 且无非标字段污染；显式开启时验证思考流、窗口恢复、撤回及客户端工具续轮保留思考签名；客户端工具配对、message_stop 流式终止、半途断流、超时、错误及压缩；不经过 ACP / LBS |
| 行业资料 | typed 配置到达 Runtime，每任务首次模型请求前载入。目录内文件读写、realpath 防越界、更新生效、压缩后重读与预算。区分预载入口与实际读取依据 |
| 受控本地技能 | skillsDirs 声明与 listSkills 免 Runtime 枚举。目录内文件读写、realpath 防越界、加载器拒绝非普通文件和 FIFO，按需及显式触发，过滤内联 shell、提权和模型覆写 |
| 会话日志与多账户隔离 | 独立 JSONL 日志与 OS 排他锁；create_or_resume 与 resume_only 跨进程恢复；listSessions 与 getSessionMessages 游标分页；userId 映射 64 位 SHA-256 accountKey 隔离且无明文落盘；宿主重载在途恢复与旧实例事件拒收 |
| 事件、权限与成果 | session / sessionInstanceId / run / tool / interaction 关联；default 与 bypassPermissions 权限开关及不可绕过底线；交互回执状态；两阶段取消确认；唯一终态和 RunResult；同轮修正与失败锁定；合法 JSON 与允许目录内文件 |
| 交付物与品牌洁净 | 三平台二进制 0755 权限与 macOS codesign 校验；无内嵌 source map 与源码目录；公开类型声明不泄露内部字段；无构建机绝对路径与非白名单遗留品牌标识；跨文件版本号对齐 |

- 针对不同目的保留正反例；资料配置回显、用户消息回显或普通对话能通，都不能证明目标资料或技能被实际使用。
- 可控 HTTP / SSE 服务用于验证协议和错误路径，真实 Runtime 用于验证进程与工具，目标部署用于验证模型兼容；三者不可相互替代。
- Linux 验收在客户目标环境执行。macOS 开发测试、mock、缺凭证 skip、静态检查或构建成功均不能代替目标客户端验收。
- 测试只清理自己创建并持有的进程和目录；不按进程名批量终止、不操作用户已有工作区或凭证。进程未退出不能以 killed 或命令已返回冒充回收成功。

## 报告与完成声明

分别报告文档检查、实现测试、真实进程、Electron、目标模型和交付制品的结果。未具备地址、凭证、额度或目标机器时明确标为未验证，不把它们改称通过，也不为测试擅自使用付费服务。

更新文档或配置不能宣称 Agent 已具备相应行为。只有拿到实际证据后才勾选设计中的验收项；没有自动化门禁的约束留在对应规则，不虚构 CI 或检查脚本。
