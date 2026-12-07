# 源码构建与开发说明

本文档说明 `@loom/agent-sdk` 源码仓的目录结构、构建验证命令与当前验收边界，不随 npm 交付包分发。产品安装与接入请见 [README](README.md) 与 [对接总览](docs/integration.md)。

## 源码目录结构

- `src/`：公开 TypeScript API、`SessionOwner`、单会话托管器、Docker 容器执行代理与核验（`container/`）、只读会话历史存储（`sessionStore.ts`）、受控本地技能扫描与加载（`skillsStore.ts`）、进程组清理、环境隔离与协议 schema
- `runtime/`：提取的 Agent Runtime 内核源码闭包及 `@loom/host-protocol` 最小协议子包（含 JSONL 日志与 OS 文件锁）
- `scripts/`：`build-sdk.mjs`（单文件 ESM/CJS 构建、内嵌技能枚举 Worker 和声明聚合）、`build-runtime.mjs`（编译含资源扫描 Worker 的 Runtime，打包静态 `rg`）、`build-bridge.mjs`（编译 Linux 容器 Bridge `loom-bridge`）、`bump-version.mjs` / `version-lib.mjs`（版本升级与一致性校验）与 `pack-delivery.mjs`（交付物打包与路径/来源门禁）
- `examples/electron/`：Electron 浅色双栏对话示例（主进程持有会话、历史列表与 `userId` 隔离、`before-quit` 回收）
- `tests/`：单元测试、交付包/品牌洁净门禁与真实 Runtime + 可控 HTTP/SSE 端到端集成测试

## 构建与验证命令

交付包须在 macOS 或 Linux 上构建以保留 Unix 可执行权限。构建依赖 Node.js、npm、Bun 与 tar（macOS 使用系统 `codesign`，从 Linux 构建 macOS 制品使用 `rcodesign`）。首次拉仓须先在仓库根目录执行 `npm install`，并按 [runtime/icode/README.md](runtime/icode/README.md) 安装 Bun 依赖与内部软链接；在干净工作区或执行 `npm run clean` 后，应**先运行 `npm run pack:delivery`**（当前版本交付包已存在时，本地同版本调试传 `--allow-same-version`，新交付传 `--bump`）再跑全量 `npm test`（交付门禁与品牌门禁依赖已构建的 `dist/`、`bin/` 与 `dist/delivery/`）：

```bash
npm run clean                   # 清理 dist/esm、dist/cjs、dist/delivery 与 bin/
npm run typecheck               # TypeScript 类型检查
npm run build                   # 编译压缩后的 ESM (dist/esm) 与 CJS (dist/cjs) 单文件导出及类型声明
npm run build:runtime:host      # 编译当前宿主平台 Runtime 与静态 rg 到 dist/runtime/<platform>-<arch>/
npm run build:runtime:linux-x64 # 交叉编译目标 Linux x64 (baseline) Runtime 与静态 rg 到 dist/runtime/linux-x64/
npm run build:bridge:linux-x64  # 交叉编译容器模式目标 Linux x64 Bridge (loom-bridge) 到 dist/runtime/linux-x64/
npm run pack:delivery           # 校验版本一致性后构建并校验 dist/delivery/ 产物（若当前版本已存在交付包会阻断）
npm run pack:delivery -- --bump patch # 升级版本号（支持 patch / minor / major / <x.y.z>）、同步文档与锁文件并打包
npm run pack:delivery -- --allow-same-version # 仅用于本地开发同版本重打，不升级版本号
bash ./pack_example.sh          # 生成 Electron 示例源码归档，SDK .tgz 单独交付
npm run version:bump -- minor   # 仅升级 package.json 并同步锁文件、文档与 Electron 示例引用（不立即打包）
npm run version:sync            # 将锁文件、文档与 Electron 示例引用对齐到当前 package.json 版本
npm test                        # 运行全量 Vitest（需已存在 pack:delivery 产出）
npm run test:unit               # 运行 tests/unit/（含依赖 pack:delivery 的交付与品牌门禁；定向单测可用 npx vitest run tests/unit/<file>）
npm run test:integration        # 运行 tests/integration/（加载 dist/runtime/<platform>-<arch>/ 宿主 Runtime）
npm --prefix examples/electron run start:smoke # 运行 Electron 聊天、绘图和附件冒烟
npm --prefix examples/electron run start:smoke:diagram # 构建示例并用 Mock 验证 Skill、结构化结果与 React Flow 布局
npm --prefix examples/electron run test:hardware # 构建示例并验证导入、路径边界、技能阶段、候选预检和位姿采样
npm --prefix examples/electron run test:hardware:skills # 仅运行技能阶段、候选预检和位姿采样检查（需 Python 3 和示例已安装依赖）
npm --prefix examples/electron run start:docker # 导入硬件 ZIP 并准备本机 Docker 开发环境
npm --prefix examples/electron run start:docker -- /path/to/docker-profile.json # 连接已启动的本机 Docker 工作区
npm --prefix examples/electron run docker:init -- /path/to/docker-profile.json # 为新工作区生成带项目 ID 的配置
npm --prefix examples/electron run docker:check -- /path/to/docker-profile.json # 检查 Docker、挂载和 Bridge，无需模型凭证
```

集成测试要求先构建当前平台 Runtime。Windows 使用 `loom-runtime.exe`，测试显式跳过 Windows 禁用的 Bash 和 POSIX 专属场景。Linux 集成测试额外覆盖强制终止 Runtime 后 Bash 进程组的回收。

PDF 回归使用五份合成样本。[文字样本](examples/electron/tests/fixtures/文字%20样本.pdf)含校验串 `NATIVE-PDF-7319 page 1`。[中文 CID 字体样本](examples/electron/tests/fixtures/中文%20CID%20字体.pdf)使用预定义字符映射，正文应为“采购合同审批”。[扫描样本](examples/electron/tests/fixtures/扫描%20样本.pdf)没有文字层，第一页是横向蓝色矩形，第二页是纵向红色圆形。可手动上传并询问第二页的图形，检查模型是否读到了指定页。[文字预算样本](tests/fixtures/pdf-text-budget.pdf)的第二页含超过 256 KiB 的库存明细，第一页只有一句摘要，用于验证超限后同一会话可以继续读取其他页。[行号预算样本](tests/fixtures/pdf-numbered-budget.pdf)的第二页含 2,000 行库存明细，原文低于 25,000 token 的本地估算上限，加入行号后超限。测试检查模型只收到超限错误，仍能读取第一页摘要。

定向运行 `npx vitest run tests/integration/runtime.e2e.test.ts -t PDF` 可检查真实 Runtime 发给本地模拟端点的引用、正文、原生文档、指定页 JPEG 及超限后的工具结果。标准 Electron 冒烟从上传按钮发送工作区外的文字样本和扫描样本，模拟系统文件选择结果和模型回复。缺少 Poppler 的 `pdftoppm` 时仅跳过页图用例，文字提取和扫描件无文字层提示仍由集成测试验证。测试不调用 Files API，也不需要模型凭证。

Word 回归使用[到货验收样本](examples/electron/tests/fixtures/到货%20验收.docx)。运行 `npx vitest run tests/integration/runtime.e2e.test.ts -t DOCX` 可查看直接 Read 与带引号的 @ 引用两条路径的断言。首轮无正文，随后工具结果应包含“青松仓库”和对应表格行。[中文签章样本](examples/electron/tests/fixtures/到货验收（签章样本）.docx) 用同一文件分别问数量和印章，测试检查每轮请求，确认仅视觉追问返回图片块，并比对图片字节。标准 Electron 冒烟也会从上传按钮发送普通到货验收样本。单元测试覆盖按行读取、字节预算、解压上限、异常包与取消。

本机 SDK 附件回归使用 `npx vitest run tests/integration/sdkAttachments.e2e.test.ts`，覆盖图片和文档混合输入、原件删除后的按 ID 读取、历史和恢复。打包后可用 `LOOM_TEST_PDF_DOCKER_IMAGE=<本地镜像> npx vitest run tests/integration/dockerPdfUpload.test.ts` 运行真实 Docker 附件回归，覆盖宿主快照、Bridge 按需读取、跨会话恢复及账户隔离。选择带有 sh 和 coreutils 的本地 Linux x64 镜像，测试使用现有镜像并在未指定镜像时跳过。

Electron Docker 接入、TB3 镜像挂载和无界面仿真步骤见 [TB3 Docker 快速上手](examples/electron/docs/tb3-docker-quickstart.md)。

Electron Demo 用 esbuild 在本地打包聊天和绘图脚本。聊天冒烟覆盖回复流式原文、完成和重载后的 Markdown 展示，以及复制原文。绘图冒烟覆盖双图的账户隔离与会话恢复，见 [Electron 双图的账户隔离](docs/specs/2026-12-01-electron-drawing-account-isolation-design.md)。

每次成功打包都按生成的归档更新 Electron 示例锁文件的完整性摘要，包括显式允许的本地同版本重打包。示例的 `npm ci` 会校验这个摘要。

`pack_example.sh` 在仓库根目录生成 `loom-electron-demo-YYYYMMDD-HHMM.tgz`，同名归档已存在时退出。它按 Git 跟踪清单读取 `examples/electron/` 当前工作区的文件，打包新文件前先用 `git add` 将其纳入清单。归档保留根目录的 `host-actions.md`、`scene-instructions.md`、`domainKnowledge/`、`skills/` 和示例文档，发布前检查两份宿主资源及领域知识目录中的 `README.md`、`cethik_skills_cascade.json`。如果布局参考图 `cethik-skills-cascade.png` 在本机存在，脚本也会收入归档。客户使用单独交付的 SDK `.tgz` 按 [Electron 示例 README](examples/electron/README.md#安装与刷新交付包) 安装。

> 文档编写约束：`pack-delivery.mjs` 会对交付包内所有 `.md` 文件执行构建机绝对路径泄漏门禁。编写示例路径时**禁止**使用 `/Users/<name>/...` 或 `C:\Users\<name>\...`，请统一使用 `/opt/...`、`/workspace/...`、`D:\projects\...` 或 `~/.loom/...`。

## 当前实现与验收边界

- **Extract 基线**：基于 LAC（`main` 提交 `dc5c452e9`）核心 Agent 能力提取；目标部署平台为 Linux x64，Windows x64 与 Apple Silicon macOS 用于开发联调。
- **本机已验证能力**：ESM/CJS 单文件打包与声明收敛、三平台交叉构建及无内嵌 source map 门禁、出站协议净化、`permissionMode`（`default` / `bypassPermissions`）权限开关与不可绕过底线、行业资料与本地受控技能（`skillsDirs`、`listSkills`、`Skill` 工具与显式触发）目录权限与符号链接边界、`submit_result` 双层校验与自愈、独立会话 JSONL 日志与 OS 排他锁、可选 `userId` 账户隔离、会话全生命周期可观测性扩展（`sdk-observability-v1`：`closing` 过渡态、`RunPhase`、`context.compaction` 全生命周期与熔断、`message.discarded`、`model.retry`、`session.persistence`、错误与正文解耦、`subscribe`、`AbortSignal`、`isRetryableErrorCode` 与 `PersistedTurn.error`）、Runtime 直启禁令，以及 Electron 示例自动化历史与隔离冒烟测试均已通过本机验证。
- **宿主减负验证**：真实 Runtime 验证续聊首页包含崩溃恢复状态，Electron 与可控 SSE 验证重载恢复在途文本和全部挂起交互，以及拒绝旧实例事件。核对项见 [SDK 宿主减负设计](docs/specs/2026-11-18-sdk-host-offloading-design.md)。
- **本机 Docker 联调**：用 0.4.8 归档安装 Electron Demo，通过 Colima 和真实 DeepSeek 从甲方 Bundle 开发、编译和测试 TB3「到点后等待」技能。验证覆盖 ROS 日志、15 个单测、两项 QYWX 静态检查、Gazebo 导航与等待取消，以及切回默认树。详见 [高优先级修复实施计划](docs/plans/2026-11-26-docker-workspace-rollout.md#验收记录)。
- **原生 Linux Docker 联调**：在 Linux x64 使用 0.4.7 与 0.4.8 归档、断网 Jazzy 容器和受控 SSE，验证普通用户的 Bridge 启动、真实 Bash、宿主产物映射，以及原会话在升级和回退后继续写入。详见 [高优先级修复实施计划](docs/plans/2026-11-26-docker-workspace-rollout.md)。
- **仍待目标环境实机验收**：客户目标 Linux 实机（CPU 指令集、glibc、ELF 策略、`noexec` 分区）、Windows 原生 Electron、`electron-builder` 实包及真实 DeepSeek 生产端点全链路压测。验收详情见 [首版设计文档 §12](docs/specs/2026-11-17-agent-sdk-extraction-design.md#12-首版验收清单)、[会话恢复设计文档](docs/specs/2026-11-18-session-recovery-design.md)、[独立会话日志与历史读取设计文档](docs/specs/2026-11-18-sdk-session-journal-design.md)、[多账户会话隔离设计文档](docs/specs/2026-11-18-sdk-user-isolation-design.md)、[受控本地技能设计文档](docs/specs/2026-11-19-sdk-skills-design.md)、[会话全生命周期可观测性设计文档](docs/specs/2026-11-20-session-lifecycle-observability-design.md) 与 [容器工作区执行模式设计](docs/specs/2026-11-26-container-workspace-design.md)。
