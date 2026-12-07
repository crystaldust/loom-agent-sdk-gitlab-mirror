# PRP 宿主执行的网页搜索和抓取

## 目标

Electron 或 Node 宿主可在单次会话显式启用 `WebSearch` 和 `WebFetch`。Runtime 通过本地协议请求执行，容器模式沿用现有 Bridge，模型在同一轮收到工具结果并继续。初始工具清单、模型代理和容器网络配置沿用现有默认值。

## 接口和实现顺序

1. 在 `src/webTools.ts` 定义有限的搜索、抓取及返回 schema，公开 `SessionOptions.webTools` 类型化宿主回调。以 `src/protocol/v1.ts` 的 `thread/start` 工具校验、`src/sessionOwner.ts` 的提交校验作为模式。只有显式具备操作回调，才在 Runtime 注册相应工具。
2. 在 Runtime 线程工具组合处增加网页工具，使用独立请求 ID、超时和取消信号。App-server 路径参照 `artifact/verifyRespond` 的回执方式，初始化时声明能力。将工具结果记录为标准工具事件，远端内容作为资料返回。用 `npm run typecheck` 和宿主 Runtime 构建核验。
3. 在 Bridge 的创建、恢复和双向帧增加只传操作名与受限参数的网页请求。参照 `artifact.verify.req/res`，将 SDK 回调留在宿主。核验会话归属、超时、取消和迟到响应，测试 `network=none` 的容器路径。
4. Electron 示例通过宿主环境变量 `TAVILY_API_KEY` 接入 Tavily Search 和 Extract。检索凭证由主进程持有，抓取使用外部服务，宿主只请求服务固定域名。限制抓取为当前轮搜索结果中的公开 HTTPS 链接。参照 `examples/electron/main.ts` 现有会话组装入口。供应商响应裁剪为标题、链接、摘要或正文。
5. 更新工具、配置和 Docker 接入文档，运行定向单元测试、真实宿主 Runtime 和真实 Docker Bridge 测试，覆盖默认关闭、同轮返回、超时或取消和拒绝访问。使用本地模拟服务验证 API 契约，有可用服务凭证时验证真实服务。按本地 `code-review` 检查 diff 并修复，最后按 `prp-commit` 提交指定文件。

## 验收

- 未配置时 Runtime 工具列表无网页工具，开启时只注入允许的操作。
- 真实 Runtime 发起搜索，取回结构化结果，抓取返回链接后完成同轮。记录工具调用、参数和返回。
- 拒绝模型构造的抓取 URL。故障使用可供模型继续的结构化错误，迟到结果不得写入另一轮。
- 容器没有公网出站时仍可透过宿主完成两项工具调用。已有 Electron 项目、会话和源码改动与验收环境隔离。

## 参考

- [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search)
- [Tavily Extract](https://docs.tavily.com/documentation/api-reference/endpoint/extract)
