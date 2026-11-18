import { describe, expect, test } from 'bun:test';
import { buildStructuredRequestPreview } from './payloadPreview.js';

const BIG = 'x'.repeat(20_000);

function llmBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    model: 'test-model',
    max_tokens: 4096,
    system: BIG,
    tools: [
      { name: 'Bash', description: BIG },
      { name: 'Read', description: BIG },
    ],
    messages: [
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: 'first answer' },
      { role: 'user', content: 'latest question' },
    ],
    ...overrides,
  });
}

describe('buildStructuredRequestPreview', () => {
  test('不超预算返回 null（无需重塑）', () => {
    const body = JSON.stringify({ system: 'short', messages: [{ role: 'user', content: 'hi' }] });
    expect(buildStructuredRequestPreview(body, 8192)).toBeNull();
  });

  test('空入参 / 非法预算返回 null', () => {
    expect(buildStructuredRequestPreview(null, 8192)).toBeNull();
    expect(buildStructuredRequestPreview('', 8192)).toBeNull();
    expect(buildStructuredRequestPreview(llmBody(), 0)).toBeNull();
  });

  test('非 JSON / JSON 数组 / 解析失败返回 null（回退头部截断）', () => {
    expect(buildStructuredRequestPreview('plain text '.repeat(1000), 1024)).toBeNull();
    expect(buildStructuredRequestPreview(JSON.stringify([BIG]), 1024)).toBeNull();
    expect(buildStructuredRequestPreview(`{"truncated": "${BIG}`, 1024)).toBeNull();
  });

  test('无 system/tools/messages 字段的大 JSON 返回 null', () => {
    const body = JSON.stringify({ blob: BIG });
    expect(buildStructuredRequestPreview(body, 1024)).toBeNull();
  });

  test('system 与 tools 替换为占位摘要，最新消息保留', () => {
    const result = buildStructuredRequestPreview(llmBody(), 8192);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as Record<string, unknown>;
    expect(parsed.system).toMatch(/^（system 提示词 \d+ 字符已省略）$/);
    expect(parsed.tools).toMatch(/^（tools 2 个共 \d+ 字符已省略：Bash, Read）$/);
    expect(parsed.model).toBe('test-model');
    const messages = parsed.messages as unknown[];
    expect(messages[messages.length - 1]).toEqual({ role: 'user', content: 'latest question' });
    // 预算充足时全部消息保留，无省略占位
    expect(messages).toHaveLength(3);
  });

  test('messages 超预算时从尾部保留，头部用占位元素', () => {
    const body = llmBody({
      messages: [
        { role: 'user', content: 'old '.repeat(800) },
        { role: 'assistant', content: 'mid '.repeat(800) },
        { role: 'user', content: 'latest question' },
      ],
    });
    const result = buildStructuredRequestPreview(body, 2048);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as { messages: unknown[] };
    expect(parsed.messages[0]).toBe('（前 2 条 messages 已省略）');
    expect(parsed.messages[1]).toEqual({ role: 'user', content: 'latest question' });
  });

  test('最新单条消息超预算也保留（落盘端字节截断兜底）', () => {
    const body = llmBody({
      messages: [{ role: 'user', content: BIG }],
    });
    const result = buildStructuredRequestPreview(body, 2048);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as { messages: unknown[] };
    expect(parsed.messages).toHaveLength(1);
    expect(Buffer.byteLength(result!, 'utf8')).toBeGreaterThan(2048);
  });

  test('anthropic 图片块 source.data 被占位', () => {
    const body = llmBody({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'see image' },
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: BIG } },
          ],
        },
      ],
    });
    const result = buildStructuredRequestPreview(body, 4096);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as {
      messages: { content: { type: string; source?: { data?: string }; text?: string }[] }[];
    };
    const blocks = parsed.messages[0]!.content;
    expect(blocks[0]).toEqual({ type: 'text', text: 'see image' });
    expect(blocks[1]!.source!.data).toMatch(/^（媒体数据 \d+ 字符已省略）$/);
  });

  test('OpenAI 兼容 image_url 与 tool_result 嵌套图片块被占位', () => {
    const body = llmBody({
      messages: [
        { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/png;base64,${BIG}` } }] },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't1',
              content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: BIG } }],
            },
          ],
        },
      ],
    });
    const result = buildStructuredRequestPreview(body, 8192);
    expect(result).not.toBeNull();
    expect(result!).not.toContain(BIG.slice(0, 64));
    expect(result!).toContain('媒体数据');
  });

  test('字段小于阈值不替换：仅大 messages 触发重塑时 system 原样保留', () => {
    const body = JSON.stringify({
      system: 'keep me',
      messages: [
        { role: 'user', content: 'old '.repeat(2000) },
        { role: 'user', content: 'latest' },
      ],
    });
    const result = buildStructuredRequestPreview(body, 1024);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as { system: string; messages: unknown[] };
    expect(parsed.system).toBe('keep me');
    expect(parsed.messages[0]).toBe('（前 1 条 messages 已省略）');
  });

  test('BOM 前缀的 JSON body 同样能重塑（safeParseJSON 剥 BOM）', () => {
    const result = buildStructuredRequestPreview(`﻿${llmBody()}`, 8192);
    expect(result).not.toBeNull();
    expect(result!).toContain('已省略');
  });

  test('<system-reminder> 注入块换占位，同一 text block 内的真实提问保留', () => {
    const body = llmBody({
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: `<system-reminder>\n${BIG}\n</system-reminder>\n\n你当前是什么目录呢` }],
        },
      ],
    });
    const result = buildStructuredRequestPreview(body, 4096);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as { messages: { content: { text: string }[] }[] };
    const text = parsed.messages[0]!.content[0]!.text;
    expect(text).toMatch(/^（system-reminder \d+ 字符已省略）/);
    expect(text).toContain('你当前是什么目录呢');
    expect(result!).not.toContain(BIG.slice(0, 64));
  });

  test('短 system-reminder 不替换（占位比原文还长）', () => {
    const short = '<system-reminder>Todo list changed</system-reminder>';
    const body = llmBody({ messages: [{ role: 'user', content: [{ type: 'text', text: short }] }] });
    const result = buildStructuredRequestPreview(body, 4096);
    expect(result).not.toBeNull();
    expect(result!).toContain(short);
  });

  test('OpenAI 方言 role=system 消息按 system 提示词占位', () => {
    const body = JSON.stringify({
      model: 'glm-5.2',
      messages: [
        { role: 'system', content: BIG },
        { role: 'user', content: 'latest question' },
      ],
    });
    const result = buildStructuredRequestPreview(body, 2048);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as { messages: { role: string; content: string }[] };
    expect(parsed.messages[0]!.content).toMatch(/^（system 提示词 \d+ 字符已省略）$/);
    expect(parsed.messages[1]!.content).toBe('latest question');
  });

  test('最新单条消息超预算时按 content 块从尾部保留，头部折占位', () => {
    const body = llmBody({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 't1', content: 'old '.repeat(800) },
            { type: 'text', text: 'latest question' },
          ],
        },
      ],
    });
    const result = buildStructuredRequestPreview(body, 2048);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as { messages: { content: unknown[] }[] };
    const blocks = parsed.messages[0]!.content;
    expect(blocks[0]).toBe('（前 1 个 content 块已省略）');
    expect(blocks[1]).toEqual({ type: 'text', text: 'latest question' });
  });

  test('RPC 帧信封：下钻 body 重塑，外层 sessionId / _meta 原样保留', () => {
    const frame = JSON.stringify({
      sessionId: 'session_srv_abc',
      body: JSON.parse(llmBody()),
      _meta: { clientRequestId: 'rid-1', traceId: 'trace-1' },
    });
    const result = buildStructuredRequestPreview(frame, 8192);
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as {
      sessionId: string
      _meta: Record<string, string>
      body: { system: string; tools: string; messages: unknown[] }
    };
    expect(parsed.sessionId).toBe('session_srv_abc');
    expect(parsed._meta).toEqual({ clientRequestId: 'rid-1', traceId: 'trace-1' });
    expect(parsed.body.system).toMatch(/^（system 提示词 \d+ 字符已省略）$/);
    expect(parsed.body.tools).toMatch(/已省略/);
    expect(parsed.body.messages[parsed.body.messages.length - 1]).toEqual({ role: 'user', content: 'latest question' });
  });

  test('名为 body 但不含 LLM 字段的大 JSON 不误判为帧信封', () => {
    const body = JSON.stringify({
      body: { blob: BIG },
      messages: [{ role: 'user', content: 'old '.repeat(800) }, { role: 'user', content: 'latest' }],
    });
    const result = buildStructuredRequestPreview(body, 1024);
    // 顶层自身有 messages → 按顶层处理；body.blob 不是 LLM 载荷，不下钻（原样保留）
    expect(result).not.toBeNull();
    const parsed = JSON.parse(result!) as { body: { blob: string }; messages: unknown[] };
    expect(parsed.body.blob).toBe(BIG);
    expect(parsed.messages[0]).toBe('（前 1 条 messages 已省略）');
  });

  test('重塑后文本是合法 JSON 且明显小于原文', () => {
    const original = llmBody();
    const result = buildStructuredRequestPreview(original, 8192);
    expect(result).not.toBeNull();
    expect(() => JSON.parse(result!)).not.toThrow();
    expect(result!.length).toBeLessThan(original.length / 4);
  });
});
