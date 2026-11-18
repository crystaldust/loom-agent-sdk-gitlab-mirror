import { join } from 'path';
import React from 'react';
import { getSessionId } from '../../bootstrap/state.js';
import { ExportDialog } from '../../components/ExportDialog.js';
import { readRawSessionLog, sanitizeRawLogLines } from '../../sessionLogger.js';
import type { ToolUseContext } from '../../Tool.js';
import type { LocalJSXCommandOnDone } from '../../types/command.js';
import type { Message } from '../../types/message.js';
import { getCwd } from '../../utils/cwd.js';
import { renderMessagesToPlainText } from '../../utils/exportRenderer.js';
import { getCurrentSessionTitle } from '../../utils/sessionStorage.js';
import { writeFileSync_DEPRECATED } from '../../utils/slowOperations.js';
function formatTimestamp(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hours = String(date.getHours()).padStart(2, '0');
  const minutes = String(date.getMinutes()).padStart(2, '0');
  const seconds = String(date.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day}-${hours}${minutes}${seconds}`;
}
function formatRawStamp(date: Date): string {
  const p = (n: number): string => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}` +
    `-${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}
export function slugifyTitle(title: string): string {
  const cleaned = title
    .replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return Array.from(cleaned).slice(0, 40).join('');
}
export function extractFirstPrompt(messages: Message[]): string {
  const firstUserMessage = messages.find(msg => msg.type === 'user');
  if (!firstUserMessage || firstUserMessage.type !== 'user') {
    return '';
  }
  const content = firstUserMessage.message?.content;
  let result = '';
  if (typeof content === 'string') {
    result = content.trim();
  } else if (Array.isArray(content)) {
    const textContent = content.find(item => item.type === 'text');
    if (textContent && 'text' in textContent) {
      result = textContent.text.trim();
    }
  }

  // Take first line only and limit length
  result = result.split('\n')[0] || '';
  if (result.length > 50) {
    result = result.substring(0, 49) + '…';
  }
  return result;
}
export function sanitizeFilename(text: string): string {
  // Replace special characters with hyphens
  return text.toLowerCase().replace(/[^a-z0-9\s-]/g, '') // Remove special chars
  .replace(/\s+/g, '-') // Replace spaces with hyphens
  .replace(/-+/g, '-') // Replace multiple hyphens with single
  .replace(/^-|-$/g, ''); // Remove leading/trailing hyphens
}
async function exportWithReactRenderer(context: ToolUseContext): Promise<string> {
  const tools = context.options.tools || [];
  return renderMessagesToPlainText(context.messages, tools);
}
async function exportRawSessionLog(
  onDone: LocalJSXCommandOnDone,
  context: ToolUseContext,
): Promise<null> {
  try {
    const { lines, missingPartitions } = await readRawSessionLog();
    const { lines: sanitized } = sanitizeRawLogLines(lines);
    if (sanitized.length === 0) {
      onDone('本会话没有落盘日志（可能未开启采集，或日志已被清理）');
      return null;
    }
    const sessionId = getSessionId();
    const title = getCurrentSessionTitle(sessionId) || extractFirstPrompt(context.messages);
    const slug = title ? slugifyTitle(title) : '';
    const filename = `loom-raw-${slug || sessionId}-${formatRawStamp(new Date())}.jsonl`;
    const filepath = join(getCwd(), filename);
    writeFileSync_DEPRECATED(filepath, sanitized.join('\n') + '\n', {
      encoding: 'utf-8',
      flush: true,
    });
    const incomplete =
      missingPartitions > 0
        ? `（有 ${missingPartitions} 个日志分区在读取期间被清理，产物不完整）`
        : '';
    onDone(`已导出原始日志（${sanitized.length} 行）到 ${filepath}${incomplete}`);
    return null;
  } catch (error) {
    onDone(`导出失败：${error instanceof Error ? error.message : 'Unknown error'}`);
    return null;
  }
}
export async function call(onDone: LocalJSXCommandOnDone, context: ToolUseContext, args: string): Promise<React.ReactNode> {
  const filename = args.trim();
  if (filename.toLowerCase() === 'raw') {
    return exportRawSessionLog(onDone, context);
  }

  // Render the conversation content
  const content = await exportWithReactRenderer(context);

  // If args are provided, write directly to file and skip dialog
  if (filename) {
    const finalFilename = filename.endsWith('.txt') ? filename : filename.replace(/\.[^.]+$/, '') + '.txt';
    const filepath = join(getCwd(), finalFilename);
    try {
      writeFileSync_DEPRECATED(filepath, content, {
        encoding: 'utf-8',
        flush: true
      });
      onDone(`Conversation exported to: ${filepath}`);
      return null;
    } catch (error) {
      onDone(`Failed to export conversation: ${error instanceof Error ? error.message : 'Unknown error'}`);
      return null;
    }
  }

  // Generate default filename from first prompt or timestamp
  const firstPrompt = extractFirstPrompt(context.messages);
  const timestamp = formatTimestamp(new Date());
  let defaultFilename: string;
  if (firstPrompt) {
    const sanitized = sanitizeFilename(firstPrompt);
    defaultFilename = sanitized ? `${timestamp}-${sanitized}.txt` : `conversation-${timestamp}.txt`;
  } else {
    defaultFilename = `conversation-${timestamp}.txt`;
  }

  // Return the dialog component when no args provided
  return <ExportDialog content={content} defaultFilename={defaultFilename} onDone={result => {
    onDone(result.message);
  }} />;
}