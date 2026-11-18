import { describe, it, expect } from 'bun:test'
import {
  McpStdioServerConfigSchema,
  McpHTTPServerConfigSchema,
  McpSSEServerConfigSchema,
  McpWebSocketServerConfigSchema,
  McpSSEIDEServerConfigSchema,
  McpWebSocketIDEServerConfigSchema,
  McpSdkServerConfigSchema,
} from '../types.js'

describe('MCP server config: disabled field', () => {
  it('stdio 接受 disabled: true', () => {
    const r = McpStdioServerConfigSchema().safeParse({
      type: 'stdio', command: 'echo', disabled: true,
    })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.disabled).toBe(true)
  })
  it('stdio 没有 disabled 字段时仍然合法（向后兼容）', () => {
    const r = McpStdioServerConfigSchema().safeParse({ type: 'stdio', command: 'echo' })
    expect(r.success).toBe(true)
    // 不断言 disabled 值：缺失即测试点本身（zod v4 z.object 默认 strip 未知键，
    // 只校验字段存在但不存在时不会出错；这里"成功 + 字段缺失"即为完整断言）
  })
  it('http 接受 disabled: false', () => {
    const r = McpHTTPServerConfigSchema().safeParse({
      type: 'http', url: 'https://x.com', disabled: false,
    })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.disabled).toBe(false)
  })
  it('sse 接受 disabled: true', () => {
    const r = McpSSEServerConfigSchema().safeParse({
      type: 'sse', url: 'https://x.com', disabled: true,
    })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.disabled).toBe(true)
  })
  it('websocket 接受 disabled: true', () => {
    const r = McpWebSocketServerConfigSchema().safeParse({
      type: 'ws', url: 'wss://x.com', disabled: true,
    })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.disabled).toBe(true)
  })
  it('sse-ide 接受 disabled: true', () => {
    const r = McpSSEIDEServerConfigSchema().safeParse({
      type: 'sse-ide', url: 'https://x.com', ideName: 'vscode', disabled: true,
    })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.disabled).toBe(true)
  })
  it('ws-ide 接受 disabled: true', () => {
    const r = McpWebSocketIDEServerConfigSchema().safeParse({
      type: 'ws-ide', url: 'wss://x.com', ideName: 'vscode', disabled: true,
    })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.disabled).toBe(true)
  })
  it('sdk 接受 disabled: true', () => {
    const r = McpSdkServerConfigSchema().safeParse({
      type: 'sdk', name: 'my-sdk', disabled: true,
    })
    expect(r.success).toBe(true)
    if (r.success) expect(r.data.disabled).toBe(true)
  })
})
