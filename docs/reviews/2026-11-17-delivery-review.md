# Agent SDK 独立交付审查与修复记录

日期：2026-11-17。范围为当前 SDK 工程；参考仓库 loom-agent-client、loomx 未修改。当前目录没有 .git，未执行提交、推送或创建 MR。

本文件保留第一轮取证与当时制品摘要。第二轮发现部分修复仍有遗漏，最新结论、修复与交付校验值见[第二轮独立复核](2026-11-17-delivery-review-round2.md)。特别是下文消费者加载夹具当时补入了开发仓 zod，不能证明离线单包自包含；第二轮已移除该依赖缺口，并增加不注入任何外部依赖的解包回归。

审查先运行原有测试与打包，再补充反例，最后修复并重建。原有 21 项测试全部通过，仍复现下列问题。修复后全量 49 项通过、无跳过；随后仅调整三处未启用 CLI 文案，并重建制品、补跑品牌门禁。客户 Linux、electron-builder 实包与真实 DeepSeek 验收仍未完成，不能据本记录认定正式交付验收通过。

## 已确认问题及处理

以下位置为修复后源码的定位点；“原”行号来自修复前取证。各项均已实施所列修复。

1. High：工作区设置和 CLI 命令分类绕过 Bash 单次审批。

   位置：runtime/icode/src/entrypoints/init.ts:59、utils/settings/settings.ts:315、cli/appServerTurnRunner.ts:626。原 init.ts:67 启用 CLI 配置，TurnRunner 原:624 直接复用 CLI 权限结果。工作区 .loom/settings.json 写入 Bash(*) 允许规则后，touch 无交互执行；没有规则时 pwd 也自动执行。修复为 direct-provider 禁用全部 CLI 设置来源、global.env 与相关初始化，并对所有 Bash 强制单次审批。runtimeSecurity 回归验证设置与 hooks 不生效，拒绝审批时 marker 文件不产生。

2. High：Glob 的绝对 pattern 绕过 path 权限检查。

   位置：runtime/icode/src/tools/GlobTool/GlobTool.ts:89、utils/glob.ts:67；原 glob.ts:85 根据绝对 pattern 改变实际搜索目录。以行业目录为 path、外部目录的绝对通配符为 pattern，可无审批列出外部 secret.md。修复让权限检查与执行共用有效搜索目录解析；回归验证外部查询须审批，拒绝后模型请求中没有外部文件路径。

3. High：行业目录只读守卫优先级错误，并可被工作区放行逻辑绕过。

   位置：runtime/icode/src/utils/permissions/filesystem.ts:1045、1089、1284；原写路径:1381 先 ask、:1442 才执行行业只读 deny；原读路径:1153 先放行工作区。行业目录 .git/config 在批准后被实际写入 MUTATED；行业目录嵌入工作区时，其逃逸链接也可读取工作区其他文件。修复将行业只读与链接守卫提前所有 allow/ask 分支，且统一字面路径与真实路径判断。两类反例均已通过真实 Runtime 回归。

4. High：宿主模型密钥被复制进子进程环境。

   位置：src/env.ts:3、60。原环境构造仅清理部分前缀，Electron 按示例从 DEEPSEEK_API_KEY 读取密钥时，该变量仍被继承，值相同的其他别名变量也会继承。修复清理 DeepSeek/OpenAI 路由前缀，并过滤与显式 apiKey 值相同的宿主变量；同时清理 CLAUDECODE、宿主 API_TIMEOUT_MS。env 回归验证模型密钥、别名和个人鉴权变量不进入 Runtime 环境，模型配置继续经 stdin RPC 传递。

5. High：非法协议帧可终止宿主，或让 Run 永久等待。

   位置：src/appServerClient.ts:288、295、324，src/protocol/v1.ts 的 JsonRpcResponseSchema。原实现收到 JSON null 后访问 method 抛出未捕获 TypeError；畸形终态被忽略；Runtime 实际使用字符串 error.code，而 SDK 仅接受数字，导致错误响应被丢弃。修复对象边界、响应二选一校验和真实错误码兼容；畸形协议会 fail-closed、发布唯一失败终态、关闭 Runtime。null、畸形终态和字符串鉴权错误均有真实子进程回归。

6. High：交互回执在 RPC 失败时虚报 applied。

   位置：src/sessionOwner.ts:405，runtime/icode/src/cli/appServerTurnRunner.ts:877、appServerDaemon.ts:782。原 SDK 在 ACK 前删除 pending、忽略 false 与异常，Runtime 也无条件返回 ok。修复为原子消费 Runtime 请求、确认后才应用 SDK 状态，并发回填共享在途确认；被撤销或结束的请求返回 expired，失败保留待处理状态并拒绝 Promise。私有 RPC 同时拒绝永久允许、审批入参改写和非法模型配置。回归覆盖拒绝 ACK、并发重复、撤销与 ACK 竞态、未知请求及非法配置后重试。

7. High：Linux Runtime 泄漏构建机绝对路径。

   位置：scripts/build-runtime.mjs:39、pack-delivery.mjs:70。原二进制包含 /Users/.../runtime/icode/node_modules/@aws-sdk/util-user-agent-node/dist-cjs；原门禁只扫描 SDK JS 中的项目路径，因此 pack 成功。修复将未开放云路由的三个动态 AWS 依赖 external，并逐成员扫描实际 tgz（含 ELF）中的项目绝对路径和 /Users 路径。最终包全成员扫描无命中；没有对二进制做字节替换。

8. Medium：关闭、终态与回调重入存在生命周期竞态。

   位置：src/sessionOwner.ts:309、460、482、637；src/appServerClient.ts:119、224。原 dispose 清理期间仍接纳 send，result 事件早于 turn/send 完成时即释放会话，waiting 状态回调取消后仍发布 interaction.requested。修复关闭入口立即闭锁、single-flight 清理、RPC 结束后发布终态、交互发布前复查身份；异常退出也触发所持进程树清理。取消总窗口涵盖 ACK 等待，Run 结束时撤销未应答交互。sessionContracts 回归及 macOS 真实进程冒烟通过。

9. Medium：getState 与事件共享可变内部对象。

   位置：src/sessionOwner.ts:346、925。宿主修改 pendingInteraction 或事件 questions 会改写 SDK 权威状态；浅复制 lastResult 也暴露内部数组。修复为隔离快照与事件载荷的深复制，回填入参也独立复制；回归验证宿主修改不改变待处理问题。

10. Medium：行业资料读取无内存上限，错误和目录替换被静默接受。

    位置：runtime/icode/src/cli/domainKnowledge.ts:65、94、175、183。原实现整文件读取后才截断 8 KiB，入口读取失败仍 reported loaded，扫描未核对会话缓存 realRoot。修复限长 fd 读取、根目录与入口失败返回 error、子目录失败标记 truncated，并校验资料根身份。测试覆盖超大入口、换链、不可读入口与原有预算、空目录、链接边界。

11. Medium：缺少同级 rg 时回退系统路径或旧启动分支。

    位置：runtime/icode/src/utils/ripgrep.ts:41。修复 direct-provider 只接受显式路径或 Runtime 同级可执行 rg，缺失明确失败。将 Runtime 复制至无 rg 的临时目录运行，已确认失败终态含可定位错误。该错误可能在工具事件之前发生，测试以 Run 终态核实，未强行要求 tool.completed。

12. Medium：声明交付包含内部实现模块。

    位置：src/index.ts:1、scripts/bundle-declarations.mjs:7、build-sdk.mjs:26。原逐模块 .d.ts 暴露 SessionOwner、传输和完整协议结构，入口还导出内部环境函数。修复按公开入口追踪类型引用，仅输出两份 index.d.ts，公开值为 createAgentSession、AgentSdkError 和协议版本常量。解包编译消费者声明、聚合 fixture 均通过；内部模块声明不再进入 tgz。

13. Medium：runtimePath 空值、二次打包与 asar 约束不清晰。

    位置：src/runtimeResolver.ts:9、39、47；scripts/build-sdk.mjs:38、59。原显式空字符串静默选默认路径，asar 替换依赖当前宿主分隔符；ESM 保留的自由变量可受同名 global 属性影响。修复显式空值拒绝、双分隔符映射及 ESM 常量定义。文档明确 webpack/Vite/tsup/esbuild 必须 external SDK 或显式配置部署后 runtimePath；任意二次内联打包无法可靠保留包位置。已验证 CJS/ESM 解包、同名全局不被污染、软链、esbuild external 两种格式；asar 映射与漏配错误是文件布局测试，未冒充 electron-builder 实包验收。

14. Medium：Electron 示例凭证文件权限、会话创建与冒烟判定不可靠。

    位置：examples/electron/settings.ts:33、42，main.ts:159、188、358、405。原 writeFileSync(mode:0600) 不会收紧已有 0644 文件；并发 configure 可覆盖 owner；冒烟只打印结果即可退出零。修复原子 0600 替换、已知字段过滤、创建互斥与退出等待，并断言 completed、流式增量和目标文本。权限回归、示例类型构建和真实 Electron 无头冒烟通过；冒烟使用独立临时用户目录。

15. Medium：Bash 命令引号改变 $! 的执行语义。

    位置：runtime/icode/src/utils/bash/shellQuoting.ts:49。当命令同时含单引号与 $! 时，shell-quote 的感叹号转义在 eval 后产生字面文本，无法获取子进程 PID。真实 Runtime 回归修复前收到 $\\!，修复后为正整数 PID。修复复用已有的单引号包裹逻辑处理含感叹号命令，保留原始命令语义。

16. Low：品牌门禁与文案不能证明所有残留都属于第三方。

    位置：tests/unit/brandCleanliness.test.ts:15、59、90；runtime/icode/src/commands/init.ts:56、components/skills/SkillsMenu.tsx:104、services/tips/tipRegistry.ts:377，utils/shell/bashProvider.ts:119。原门禁不含 CLAUDECODE，对 env.ts 整文件豁免，且不扫描 SDK bundle；Runtime 还保留自有 CLI 的 .claude/skills 文案与 claude- 临时路径。修复收窄为单个中和清单字面值豁免，要求交付 Linux 制品存在，扫描 SDK bundle，清理上述文案与临时路径。

    不能笼统声称二进制所有 Claude 字符串都来自第三方：静态编译闭包仍含未启用 CLI 的历史 schema 描述和官方 URL。已验证的变量白名单来源为 Anthropic SDK、sandbox 依赖与 Bun 原生段；CLAUDECODE 在未打包 Bun 1.3.11 可执行文件与 macOS Runtime 的相同偏移出现。sourceMappingURL=data:application/json;base64, 也是 NUL 结尾的 Bun 原生模板，没有后续 map 数据；最终 SDK 两种 JS 的注释 token 均为零。产品工具面、CLI 配置与认证回退已由行为回归证明隔离，未把字符串扫描等同于不可达证明。

17. Low：设计状态和交付说明过时。

    位置：docs/specs/2026-11-17-agent-sdk-extraction-design.md:3、README.md、examples/electron/README.md、scripts/pack-delivery.mjs 的接入说明模板。原设计仍写尚未实施、runtimePath 必填及交付源码。已同步本机实现状态、可选路径解析、external/asarUnpack、仅交付压缩构建产物和实际验收边界；完整目标验收项保持未勾选。

## 实际执行与制品证据

环境：macOS arm64；Node v22.21.1、Bun 1.3.11；Electron 示例使用本地已安装 Electron 35。没有安装依赖或调用付费模型端点。

| 命令或检查 | 结果与证据 |
|---|---|
| 原始 npm test | 21/21 通过；baseline-test.log |
| 原始 npm run pack:delivery | 退出 0，但二进制有绝对路径，说明原门禁漏检；baseline-pack.log |
| 新增生命周期反例 | 原实现 7 失败 / 1 通过；regression-before.log；后增 null、RPC 错误与重入回归 |
| Runtime 安全反例 | 原实现多项失败；runtime-security-before.log、domain-nested-before.log |
| 环境与 Bash 反例 | env-before.log、shell-before.log 分别保留修复前失败 |
| npm run build:runtime:host | 真实宿主 Runtime 重建退出 0；final-host-build.log |
| npm run pack:delivery | 类型检查、SDK 构建、bun-linux-x64-baseline 编译与最终包检查均退出 0；final-pack.log |
| npm test | 9 个文件、49/49 通过、0 跳过；final-test.log。最终三处非启用 CLI 文案修改沿用该行为证据，另跑最终品牌门禁 |
| npx vitest run tests/unit/brandCleanliness.test.ts | 最终制品门禁 3/3 通过；final-brand.log |
| 示例 npm run build + LOOM_DEMO_MOCK_SSE=1 LOOM_ELECTRON_SMOKE=1 electron dist/main.js | 退出 0；ready、completed、deltaCount=2；electron-build.log、electron-smoke.log |
| 临时 node_modules 解包与消费者加载 | CJS、ESM、软链 CJS、esbuild external CJS/ESM、公开类型编译全通过；consumer-smoke.log。路径自动解析使用测试 Runtime，不代表 macOS 执行 Linux ELF |
| Node 真实 Runtime 进程树冒烟 | dispose 与宿主 SIGKILL 后持有的 Runtime / Python / sleep PID 全部消失；process-smoke-final.log。仅证明当前 macOS 宿主 |
| tgz 全成员与 ELF 检查 | 10 个文件，无源码目录、map 或构建机路径；两个 ELF64 x86-64 成员均 0755；package-audit.json |

以上原始日志位于 /tmp/loom-sdk-review-20261117/，包含自己创建的测试脚本和修复前快照；该目录不是交付包组成部分。夹具首次使用 HTTP 探测请求计数、PID 文件或扩展名时产生的失败已修正，不作为产品失败或通过证据。

最终交付包：dist/delivery/loom-agent-sdk-0.1.0.tgz。

SHA-256：1251211630d7d177328f295290f908cd15c980a8211a9c426da03c0a7c1a16a7。

包内仅有 package.json、README.md、ESM/CJS 入口及公开声明和模块类型清单、bin/linux-x64/loom-runtime、bin/linux-x64/rg。rg 为 static-pie；Runtime 是动态链接 ELF，其目标 glibc 条件仍需目标机核对。构建命令选择 baseline 目标不能单独证明旧 CPU 或国产发行版兼容。

## 已核实范围与未验证条件

已核实 Anthropic 兼容请求同时携带显式 x-api-key 与 Bearer、固定模型槽位、无 thinking/非标 session_id、工具配对及 token 归一化；可控服务在 message_stop 前断流会产生错误且不静默重发非流式。多轮提交修正、唯一终态、交互审批、资料 Read 引用、符号链接拒绝、免 JSONL、SDK 路径及声明交付均有本机证据。未修改既有鉴权头和 SSE 完整性实现。

以下为验收缺口，不标为通过或伪装成已修复缺陷：

- 客户 Linux x64 的发行版、glibc、旧 CPU 指令集、ELF 签名、noexec 与 Electron/Node 版本；当前无目标机或容器运行证据，也未证明使用固定 glibc 构建容器。
- electron-builder 实包中的 app.asar/app.asar.unpacked、安装后资源权限、窗口重载和异常退出。现有证据是路径 fixture 与 macOS Electron 主进程闭环；Windows 分隔符映射不等于支持 Windows Runtime。
- 真实 DeepSeek 部署地址、模型、凭证及额度；限流、服务端超时、cache_control/metadata 接受度、真实压缩和长会话行为。可控 SSE 不代替模型协议验收。
- 任意内联二次打包器的路径重写；已支持并验证的策略是 external SDK 或显式 runtimePath。
- 与源码逐文件对应的上游迁移历史：工程记录基线 dc5c452e9，但 SDK 目录无 Git 元数据，本次不据此伪造提交或来源可追溯结论。
