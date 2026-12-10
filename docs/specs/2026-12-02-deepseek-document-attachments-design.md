# DeepSeek PDF 和 Word 聊天附件

Electron 聊天支持选择 PDF、DOC、DOCX，随文本问题提交。用户选择提取正文或同时解析插图。Electron 主进程在发送时将文件上传到官方 DeepSeek Files API，模型请求继续使用 Anthropic Messages。上传由当前会话持有的 API Key 鉴权。默认保存 30 天。已知到期的附件保留历史占位，可在原会话重新上传。

## 契约

宿主上传成功后，通过 `RunInput.documentFileIds` 传入同一模型服务的文件 ID。宿主可提供每份文件的到期时间。SDK 校验格式、数量与重复项，转交私有控制协议。Runtime 为用户消息增加 `document` 块和文件来源，并在 Messages 请求携带 Files API beta 头。历史上下文沿用现有会话恢复和压缩机制。请求至多保留 20 条最新有效文件引用，已知过期、超额或与当前模型配置不匹配的引用用文本标注。会话检查点中保存用于核对附件所属配置的摘要。Docker 宿主代理从真实端点、模型和凭证得出相同会话的摘要，避免重启后本地代理端口变化影响续聊。二进制内容停留在宿主上传链路中，Docker 继续通过既有 Messages 代理生成回复。

Electron 渲染层接收选择句柄与文件名。主进程只接受当前会话选择的句柄，读取前后核对文件身份和修改时间，并在会话关闭、窗口重载或停止时取消本地上传等待。上传成功的文件 ID 在当前草稿内复用。上传失败时保留草稿，并提示错误。Electron 示例限定官方 DeepSeek Flash 端点。

## 验证范围

通过可控上传端点和真实 Runtime 验证 multipart 文档解析参数、首轮和续轮文件 ID、恢复、beta 头和输入拒绝。另行验证 Electron 操作和 Docker Messages 转发。真实生产端点、文件解析质量和客户环境单独验收。
