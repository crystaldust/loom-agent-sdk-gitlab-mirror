// LOOM PATCH: 报文采集结构感知预览（2026-06-12，docs/specs/2026-06-12-payload-structured-preview-design.md）
//
// LLM 请求体（/v1/messages 形状）超预算时，头部截断留下的恰是每轮重复的
// system prompt / tools 定义，真正要看的最新 user 消息被切掉。本模块把预算
// 优先留给 messages 尾部，长字段用占位摘要替代，预览自我描述省略了什么。
//
// 失败语义：非 JSON / 非 LLM 形状 / 任何异常一律返回 null，调用方走既有
// 头部截断 —— 采集是旁路，绝不允许影响主链路。

import { safeParseJSON } from './json.js';
import { jsonStringify } from './slowOperations.js';

/** 序列化长度低于此值的字段不替换（替换小字段无收益，徒增噪音） */
const SUMMARIZE_MIN_CHARS = 512;
/** 图片 / base64 类长字符串的占位阈值 */
const IMAGE_DATA_MIN_CHARS = 1024;
/**
 * `<system-reminder>` 注入块的占位阈值。比 SUMMARIZE_MIN_CHARS 低：这类块的排查价值
 * 本就是零（每轮逐字重复的静态提示词），只要大到会挤占预算就该换掉；低于此值的短提醒
 * （如「待办已变更」）换成占位反而更长。
 */
const SYSTEM_REMINDER_MIN_CHARS = 256;
/** 非贪婪、无回溯风险；`String.replace` 每次调用自行复位 lastIndex，模块级复用安全 */
const SYSTEM_REMINDER_RE = /<system-reminder>[\s\S]*?<\/system-reminder>/g;
/** tools 占位摘要里最多列出的工具名个数 */
const TOOL_NAMES_MAX = 40;
/** messages 预算的占位元素余量 */
const PLACEHOLDER_MARGIN_BYTES = 64;
/**
 * 入参体量守卫：超过此字符数不做 JSON.parse（超大 body 全量解析是事故面），
 * 回退头部截断。与 emitKernelTrace.ts 的 FULL_SCAN_MAX_BYTES（4MB，跳过全文
 * scrub+sha）守护同一类风险，两个阈值调整时对照着看：本守卫刻意更宽 ——
 * 4-8MB 区间的 body 跳过 sha 但仍值得花一次 parse 换结构化预览。
 */
const INPUT_MAX_CHARS = 8 * 1024 * 1024;

/**
 * 结构感知预览唯一入口。返回 null 表示"无需/无法重塑"，调用方按原文走头部
 * 截断；返回非 null 即表示内容有省略（省略处自带文字说明，**不**等于被截断）。
 * 注意：返回文本仍可能超 maxBytes（如最新单条消息就超预算），由落盘端
 * 字节截断兜底 —— 本函数只负责"把预算花在刀刃上"，不负责硬上限。
 */
export function buildStructuredRequestPreview(
  bodyText: string | null | undefined,
  maxBytes: number,
): string | null {
  if (!bodyText || maxBytes <= 0) return null;
  if (bodyText.length > INPUT_MAX_CHARS) return null;
  try {
    if (Buffer.byteLength(bodyText, 'utf8') <= maxBytes) return null;
    const parsed = safeParseJSON(bodyText, false);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const top = parsed as Record<string, unknown>;
    // LLM 载荷可能被 RPC 帧包着（隧道落的是 `{sessionId, body, _meta}`，body 里才是
    // messages/tools）。只认这一层固定形状，不做通用深搜——深搜会在任意大 JSON 上乱命中。
    const nested = pickLlmPayload(top);
    const obj = nested ?? top;
    if (obj.system === undefined && obj.tools === undefined && obj.messages === undefined) {
      return null;
    }
    /** 重塑结果回填到原位：嵌套形状要保住 sessionId / _meta 这些外层归因字段 */
    const wrap = (reshapedBody: Record<string, unknown>): Record<string, unknown> =>
      nested ? { ...top, body: reshapedBody } : reshapedBody;

    let reshaped = false;
    const out: Record<string, unknown> = { ...obj };

    if (obj.system !== undefined) {
      const len = stringifyLength(obj.system);
      if (len > SUMMARIZE_MIN_CHARS) {
        out.system = `（system 提示词 ${len} 字符已省略）`;
        reshaped = true;
      }
    }

    if (Array.isArray(obj.tools)) {
      const len = stringifyLength(obj.tools);
      if (len > SUMMARIZE_MIN_CHARS) {
        const names = obj.tools.slice(0, TOOL_NAMES_MAX).map((t) => {
          // anthropic `{name}` 与 OpenAI `{type:'function',function:{name}}` 两种形状都要认：
          // 隧道路落盘的是方言转换**后**的 body，只认前者会让占位摘要退化成一串 `?`
          const tool = t as { name?: unknown; function?: { name?: unknown } } | null;
          const name = typeof tool?.name === 'string' ? tool.name : tool?.function?.name;
          return typeof name === 'string' ? name : '?';
        });
        const suffix = obj.tools.length > TOOL_NAMES_MAX ? '，…' : '';
        out.tools = `（tools ${obj.tools.length} 个共 ${len} 字符已省略：${names.join(', ')}${suffix}）`;
        reshaped = true;
      }
    }

    if (Array.isArray(obj.messages)) {
      const msgs = obj.messages.map((m) => {
        const next = scrubMessage(m);
        if (next !== m) reshaped = true;
        return next;
      });
      // 预算 = maxBytes − 其余字段序列化开销 − 占位元素余量；从最新消息往前装。
      // overhead 走 wrap()：嵌套形状下外层 sessionId / _meta 也占字节，漏算会超预算
      const overhead = Buffer.byteLength(jsonStringify(wrap({ ...out, messages: [] })), 'utf8');
      let budget = maxBytes - overhead - PLACEHOLDER_MARGIN_BYTES;
      const kept: unknown[] = [];
      let dropped = 0;
      for (let i = msgs.length - 1; i >= 0; i--) {
        const len = Buffer.byteLength(jsonStringify(msgs[i]), 'utf8') + 1;
        if (kept.length === 0 || len <= budget) {
          // 最新一条自身就超预算时再往里裁一层 content：首轮对话只有一条 message，
          // 整个 system 注入与真实提问同在其中，不裁的话预览又退化成「头部截断」
          const item = kept.length === 0 && len > budget ? trimMessageContent(msgs[i], budget) : msgs[i];
          if (item !== msgs[i]) reshaped = true;
          kept.unshift(item);
          budget -= item === msgs[i] ? len : Buffer.byteLength(jsonStringify(item), 'utf8') + 1;
        } else {
          dropped = i + 1;
          break;
        }
      }
      if (dropped > 0) {
        kept.unshift(`（前 ${dropped} 条 messages 已省略）`);
        reshaped = true;
      }
      out.messages = kept;
    }

    if (!reshaped) return null;
    return jsonStringify(wrap(out));
  } catch {
    return null;
  }
}

/**
 * RPC 帧信封里的 LLM 载荷（`params.body` 已被上游剥成顶层 `body`）。返回 null = 不是这个形状，
 * 按顶层自身处理。判据要求 body 里确有 LLM 字段，避免把任意名为 body 的对象当载荷。
 */
function pickLlmPayload(top: Record<string, unknown>): Record<string, unknown> | null {
  const body = top.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;
  if (b.system === undefined && b.tools === undefined && b.messages === undefined) return null;
  return b;
}

/** 占位摘要里报告的"N 字符"= JSON 序列化后长度（含引号/转义），非原始内容字符数 */
function stringifyLength(value: unknown): number {
  return jsonStringify(value).length;
}

/**
 * 单条消息的减重：`<system-reminder>` 注入块换占位、图片 / base64 类长字符串换占位
 * （anthropic `source.data` / OpenAI 兼容 `image_url.url`），tool_result 的嵌套 content
 * 递归一层。无改动时返回原引用（调用方据此判断 reshaped）。
 */
function scrubMessage(message: unknown): unknown {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return message;
  const msg = message as Record<string, unknown>;
  // OpenAI 方言把系统提示词放进 messages（role=system）而非顶层 system 字段 ——
  // 与顶层同等对待，否则该方言下整个提示词照旧占满预算
  if (msg.role === 'system') {
    const len = stringifyLength(msg.content);
    if (len > SUMMARIZE_MIN_CHARS) return { ...msg, content: `（system 提示词 ${len} 字符已省略）` };
    return message;
  }
  // content 为纯字符串的简化形态（OpenAI / 手写调用）：注入块同样要剔
  if (typeof msg.content === 'string') {
    const next = stripSystemReminders(msg.content);
    return next === msg.content ? message : { ...msg, content: next };
  }
  if (!Array.isArray(msg.content)) return message;
  let changed = false;
  const content = msg.content.map((block) => {
    const next = scrubBlock(block);
    if (next !== block) changed = true;
    return next;
  });
  return changed ? { ...msg, content } : message;
}

/**
 * 把 `<system-reminder>…</system-reminder>` 换成占位。这类块由内核每轮重新注入
 * （skills 清单、LOOM.md 记忆、待办变更、malware 提示等），逐字重复且与本轮排查无关，
 * 却动辄数 KB —— 首轮请求的预览预算几乎全被它吃掉，真正要看的提问与参数反被截断。
 * 保留块外文本：注入块常与真实用户消息同处一个 text block。
 */
function stripSystemReminders(text: string): string {
  if (!text.includes('<system-reminder>')) return text;
  return text.replace(SYSTEM_REMINDER_RE, (m) =>
    m.length > SYSTEM_REMINDER_MIN_CHARS ? `（system-reminder ${m.length} 字符已省略）` : m,
  );
}

/**
 * 最新一条消息自身超预算时的兜底：content 数组从后往前装（尾部是本轮新增内容，
 * 头部多是历史 tool_result / 长注入），装不下的前缀折成一个占位元素。
 * content 非数组或仅一个块时无从裁剪，原样返回 —— 由落盘端字节截断兜底。
 */
function trimMessageContent(message: unknown, budget: number): unknown {
  if (budget <= 0) return message;
  if (!message || typeof message !== 'object' || Array.isArray(message)) return message;
  const msg = message as Record<string, unknown>;
  if (!Array.isArray(msg.content) || msg.content.length <= 1) return message;
  const overhead = Buffer.byteLength(jsonStringify({ ...msg, content: [] }), 'utf8');
  let room = budget - overhead - PLACEHOLDER_MARGIN_BYTES;
  const kept: unknown[] = [];
  let dropped = 0;
  for (let i = msg.content.length - 1; i >= 0; i--) {
    const len = Buffer.byteLength(jsonStringify(msg.content[i]), 'utf8') + 1;
    if (kept.length === 0 || len <= room) {
      kept.unshift(msg.content[i]);
      room -= len;
    } else {
      dropped = i + 1;
      break;
    }
  }
  if (dropped === 0) return message;
  kept.unshift(`（前 ${dropped} 个 content 块已省略）`);
  return { ...msg, content: kept };
}

function scrubBlock(block: unknown): unknown {
  if (!block || typeof block !== 'object' || Array.isArray(block)) return block;
  const b = block as Record<string, unknown>;

  // text block 里的注入块（最常见形态：内核把 system-reminder 拼进 user 消息的首个 text）
  if (typeof b.text === 'string') {
    const next = stripSystemReminders(b.text);
    if (next !== b.text) return { ...b, text: next };
  }

  // anthropic image / document block: { source: { data: "<base64>" } }
  const source = b.source as Record<string, unknown> | undefined;
  if (source && typeof source === 'object' && !Array.isArray(source)) {
    const data = source.data;
    if (typeof data === 'string' && data.length > IMAGE_DATA_MIN_CHARS) {
      return { ...b, source: { ...source, data: `（媒体数据 ${data.length} 字符已省略）` } };
    }
  }

  // OpenAI 兼容 image_url block: { image_url: { url: "data:image/...;base64,..." } }
  const imageUrl = b.image_url as Record<string, unknown> | undefined;
  if (imageUrl && typeof imageUrl === 'object' && !Array.isArray(imageUrl)) {
    const url = imageUrl.url;
    if (typeof url === 'string' && url.length > IMAGE_DATA_MIN_CHARS) {
      return { ...b, image_url: { ...imageUrl, url: `（媒体数据 ${url.length} 字符已省略）` } };
    }
  }

  // tool_result 嵌套 content：再递归一层（图片可作为工具结果回传，注入块也可能嵌在里面）
  if (Array.isArray(b.content)) {
    let changed = false;
    const content = b.content.map((inner) => {
      const next = scrubBlock(inner);
      if (next !== inner) changed = true;
      return next;
    });
    if (changed) return { ...b, content };
  }

  return block;
}
