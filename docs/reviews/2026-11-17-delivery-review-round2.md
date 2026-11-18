# Agent SDK 第二轮独立复核

日期：2026-11-17。本轮对第一轮 17 项修复、当前源码与实际 tgz 重新取证，重点为权限、生命周期和协议。独立审查与主代理复现共确认 7 项遗漏，均已修复：3 High、4 Medium。第一轮的 49 项基线仍全部通过，说明这些边界未被原测试覆盖。补修后 10 个测试文件、60/60 通过，无跳过。

本文件保留第二轮历史证据与当时制品摘要。最终桥接复核、对接文档和更新后的交付校验值见[交接前最终复核](2026-11-17-final-handoff-review.md)。

未确认本机范围内仍有阻断问题；这不代表客户 Linux、electron-builder 实包或真实 DeepSeek 已验收。没有修改参考仓库、实际凭证或 .env，没有安装依赖、发布或创建 Git 仓库。

## 本轮确认的问题

### R2-01 High：CLI 内部路径例外仍绕过真实路径检查

位置：runtime/icode/src/utils/permissions/filesystem.ts:1308、1566、1701。第一轮已提前行业目录守卫，但后续 checkEditableInternalPath 仍对工作区 .loom/launch.json 按字面路径放行；Read 通过“可编辑即允许读”继承同一例外。将该文件链接到临时工作区之外的测试文件后，无审批读取了外部内容，并写成 MUTATED_EXTERNAL。

修复：direct-provider 下关闭旧 CLI 的内部读写豁免，计划、记忆、预览配置和临时目录均走 SDK 配置根目录及单次审批规则。未改变独立 CLI 分支，也未扩大 SDK 自动允许目录。

证据：独立脚本 internal-path.log 记录 approvalCount=0、outsideSecretInFollowup=true；新增真实 Runtime 回归修前失败，修后外部内容保持原值且不进入后续模型请求。夹具使用 realpath 后的临时根目录，避免 macOS /var 与 /private/var 的差异掩盖字面路径例外。

### R2-02 High：包装后的密钥仍被继承到 Runtime 环境

位置：src/env.ts:60、123。第一轮仅过滤 value === apiKey，PRODUCT_AUTH_HEADER="Bearer <key>"、含 key 的 JSON 或前后空白值仍会进入子进程环境。

修复：移除包含正常长度模型密钥的宿主变量；对短测试密钥按完整 token 判断，保留 /opt/abc/bin 等无关 PATH 子串。模型配置仍经 stdin RPC 传递，不改变主进程 process.env。

证据：env-before.log 中 Bearer 包装值未被清理；修后覆盖 Bearer、JSON、空白、短密钥和 PATH 保留，全部通过。

### R2-03 High：控制通道关闭但进程存活时，Run 永久等待

位置：src/appServerClient.ts:112、118、119、141、353。第一轮处理了非法帧与进程退出，但没有处理 stdout EOF；Runtime 结束 stdout 后仍保持 stdin/fd3 存活，turn/send 永不结束，SDK 仍呈 running。stdin 错误也只拒绝当前 RPC，未统一将会话标为不可用。

修复：readline、stdout、stderr、stdin 和进程错误统一进入 failTransport，拒绝等待中的 RPC、一次性通知不可用并清理持有的进程树和 stdio。主动 dispose 先置 disposed，防止自身关闭管道再次发布故障。

证据：生命周期反例修前等不到终态；修后收到唯一 runtime_crashed 终态和 unavailable 状态。原有正常结束、崩溃和 dispose 测试继续通过，真实进程清理冒烟也通过。

### R2-04 Medium：响应身份与通知协议版本仍被宽松接受

位置：src/appServerClient.ts:295、306。原逻辑将字符串 ID 转为 Number，因此 "3e0" 可匹配数值请求 3；从未发出的响应 ID 被忽略，对无超时的 turn/send 会持续等待。通知帧声明 jsonrpc="9.9" 也不会被拒绝。

修复：响应 ID 必须是实际发出范围内的正整数数值，不做字符串强制转换；显式协议版本必须为 2.0。保留当前 Runtime 合法省略 jsonrpc 的控制帧格式。已完成或已超时请求的合法迟到响应仍可忽略，不影响新请求。

证据：wrong-id 修前超时，coerced-id 与 wrong-notification-version 修前被当作成功；三项修后均以 protocol_mismatch 失败并回收 Runtime。

### R2-05 Medium：取消确认成功却发布 completed

位置：src/sessionOwner.ts:309。第一轮为了等待 RPC 结束，先缓存 result.outcome，再等 ACK；如果宿主在两者之间 cancel，ACK 到达后仍使用已缓存的 completed，导致 cancel 返回 confirmed=true 而结果为 completed。

修复：发布终态时再次核对 Run 状态，已进入 cancelling 的成功候选转为 cancelled；真实失败结果保持失败，不被取消覆盖。

证据：延迟 ACK 的子进程夹具修前得到 completed，修后为 cancelled，且只有一个 run.completed。

### R2-06 Medium：交付包并非独立解包可加载

位置：scripts/build-sdk.mjs:29、package.json 的 dependencies/files、tests/unit/deliveryBuild.test.ts:33。原 ESM/CJS 将 zod 设为 external，直接解包至独立 node_modules 后分别报 MODULE_NOT_FOUND / ERR_MODULE_NOT_FOUND。第一轮消费者夹具手工链接了开发仓 zod，因此当时的成功证据不支持“单包自包含”。

修复：将现有 zod 内联到压缩 SDK，改为开发依赖并同步 lock；交付包包含 Zod 许可文本 dist/THIRD_PARTY_NOTICES.txt。未安装新依赖。新增解包测试清空 NODE_PATH/NODE_OPTIONS，不安装、不链接任何外部包，同时检查零生产依赖与许可文本。

证据：standalone-package-before.log 修前失败；最终实际 tgz 的 CJS/ESM 加载均通过。最终包不再需要从 registry 获取 zod。

### R2-07 Medium：Electron 拒绝或失败的配置仍覆盖持久化设置

位置：examples/electron/main.ts:157、190、191。原 agent:configure 先保存设置，再检查会话创建互斥；第二次配置被拒绝时，其模型和密钥已经覆盖首个已接纳配置。首次创建失败或退出期间创建，也会留下未接纳的设置。

修复：先占用会话创建过程；取得有效状态且未退出后，才保存实际接纳的配置。状态读取或保存失败会释放新会话，失败与并发拒绝不改旧设置。显式 agent:saveSettings 行为保留。

证据：用实际 main.ts IPC handler 配合 Electron/SDK stub，三个反例修前全部失败、修后全部通过，覆盖并发拒绝、启动失败、退出期间创建。只使用临时目录及测试密钥。

## 对第一轮 17 项的复核结果

| 第一轮编号 | 本轮结果 | 证据或补修 |
|---|---|---|
| 1 CLI 设置与 Bash 审批 | 原修复通过 | 项目设置、hooks、只读 Bash 审批真实 Runtime 回归 |
| 2 Glob 绝对 pattern | 原修复通过 | 有效目录与执行目录一致，越界查询须审批 |
| 3 行业目录权限 | 行业守卫通过，发现相邻旧例外 | 行业只读与嵌入工作区链接测试通过；R2-01 关闭 CLI 路径豁免 |
| 4 密钥环境隔离 | 原修复不完整，已补修 | R2-02 包装值与短密钥回归 |
| 5 非法协议处理 | 原修复不完整，已补修 | R2-03 通道结束、R2-04 身份与版本 |
| 6 交互回执 | 原修复通过 | false ACK、重复、撤销、未知请求、私有 RPC 校验 |
| 7 构建机路径泄漏 | 原修复通过 | 最终 tgz 全成员扫描无命中 |
| 8 生命周期竞态 | 原修复不完整，已补修 | R2-05；回调重入、正常退出与异常回收继续通过 |
| 9 状态快照 | 原修复通过 | 深复制载荷的修改隔离回归 |
| 10 行业资料读取 | 原修复通过 | 限长、换链、读取错误及预算回归 |
| 11 同级 rg | 原修复通过 | 无同级 rg 时失败，不搜索系统或自启动 |
| 12 公开声明与交付 | 声明通过，补独立制品依赖遗漏 | R2-06；公开类型 fixture 与无依赖解包加载 |
| 13 Runtime 路径 | 原修复通过，目标实包仍待验收 | 空值、asar 映射、开发回退及 bundle 检查 |
| 14 Electron 示例 | 原修复不完整，已补修 | R2-07；文件权限与真实无头闭环通过 |
| 15 Bash 引号 | 原修复通过 | 正整数子进程 PID 回归 |
| 16 品牌门禁 | 原限定范围通过 | SDK 与 Linux ELF 门禁；不声称历史闭包全部去品牌 |
| 17 文档状态 | 已校正第一轮证据表述 | 第一轮报告标为历史记录，说明外部 zod 夹具盲区，以本轮摘要为准 |

## 实跑命令与结果

| 检查 | 结果 | 日志 |
|---|---|---|
| 本轮开始 npm test | 49/49 通过，无跳过 | baseline-test.log |
| 生命周期与协议反例 | 修前 5 失败 / 11 通过；修后 20 项 SDK 生命周期检查通过 | lifecycle-protocol-before.log、lifecycle-protocol-after.log |
| Runtime 路径反例与环境反例 | 修前分别失败；修后 14 项聚焦检查通过 | permission-before.log、env-before.log、permissions-env-after.log |
| npm run build:runtime:host | 宿主 Runtime 构建成功 | host-build.log |
| npm run pack:delivery | 含类型检查、SDK、Linux baseline Runtime 和包检查，退出 0 | pack.log |
| npm test | 10 文件，60/60，通过且无跳过 | final-test.log |
| 示例 npm run build 与无头 electron | ready、completed、deltaCount=2，退出 0 | electron-build.log、electron-smoke.log |
| 真实 Runtime 退出冒烟 | dispose 与宿主 SIGKILL 后所有记录 PID 消失 | process-smoke.log |
| 最终 tgz 字节与 ELF 审计 | 11 文件，无源码目录、map、构建机路径；两个 ELF64 x86-64 均 0755，零生产依赖 | package-audit.json |

主代理原始证据位于 /tmp/loom-sdk-review-round2-20261117/；独立交付与示例反例位于 /tmp/loom-sdk-round2-delivery/；独立权限反例位于 /tmp/loom-sdk-review2-permissions/。SDK 两种 JS 的源码注释 token 均为零。独立复核者对本轮 SDK 协议与生命周期差异做了集中复查，未再确认新回归。

最终包：dist/delivery/loom-agent-sdk-0.1.0.tgz。同步接入说明：dist/delivery/INTEGRATION.md。SHA-256：252e3f3bcb3e14fb96e64467492088f19a1038cb61bd43e9027a7a56b2a194a9。

运行环境为 macOS arm64、Node 22.21.1、Bun 1.3.11，模型使用可控本地 HTTP/SSE。Linux 制品仅完成交叉构建和静态检查；客户 Linux 的 glibc、CPU、ELF 策略，electron-builder 的实际 asar 包，以及真实 DeepSeek 端点、限流、长会话与压缩仍未验证。Windows 分隔符测试也不代表 Windows Runtime 支持。

当前目录仍没有 .git，因此仅作本地修复与交付，不提交、不推送、不创建 MR。
