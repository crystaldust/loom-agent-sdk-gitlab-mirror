import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { unzipSync, zipSync, strToU8, strFromU8 } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { APP_DESIGN_SKILL, parseAppDesign } from '../../examples/electron/app-design.js'
import { readDiagramSkillRestrictions } from '../../examples/electron/diagram-availability.js'
import { mockAppDesign } from '../../examples/electron/diagram-mock.js'
import { readHostActionResult } from '../../examples/electron/host-actions.js'
import { exampleKnowledgeOptions, loadHostActionGuide, loadSceneInstructions } from '../../examples/electron/platform-knowledge.js'
import { type AgentEvent, type AgentSession } from '../../src/index.js'
import { SessionOwner } from '../../src/sessionOwner.js'
import { createDirectoryLink } from '../helpers/directoryLink.js'
import { HOST_RUNTIME } from '../helpers/hostRuntime.js'

const createdDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  createdDirs.push(dir)
  return dir
}

function writeSseEvent(res: ServerResponse, event: string, data: unknown): void {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
}

function sendAnthropicSseText(res: ServerResponse, text: string): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })
  writeSseEvent(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text },
  })
  writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 12 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseEmptyEndTurn(res: ServerResponse, messageId = 'msg_empty'): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 90, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 1 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseThinkingOnlyEndTurn(res: ServerResponse, thinking: string, messageId = 'msg_think'): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: messageId,
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 90, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'thinking', thinking: '' },
  })
  writeSseEvent(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'thinking_delta', thinking },
  })
  writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 8 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseTextAndToolUse(
  res: ServerResponse,
  text: string,
  tools: Array<{ id: string; name: string; input: Record<string, unknown> }>,
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: 'msg_text_tool',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1 },
    },
  })
  writeSseEvent(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })
  writeSseEvent(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'text_delta', text },
  })
  writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  tools.forEach((t, idx) => {
    const blockIdx = idx + 1
    writeSseEvent(res, 'content_block_start', {
      type: 'content_block_start',
      index: blockIdx,
      content_block: { type: 'tool_use', id: t.id, name: t.name, input: {} },
    })
    writeSseEvent(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: blockIdx,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(t.input) },
    })
    writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: blockIdx })
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 20 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function sendAnthropicSseToolUse(
  res: ServerResponse,
  tools: Array<{ id: string; name: string; input: Record<string, unknown> }>,
): void {
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
  writeSseEvent(res, 'message_start', {
    type: 'message_start',
    message: {
      id: 'msg_tool',
      type: 'message',
      role: 'assistant',
      content: [],
      model: 'deepseek-chat',
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 120, output_tokens: 1 },
    },
  })
  tools.forEach((t, idx) => {
    writeSseEvent(res, 'content_block_start', {
      type: 'content_block_start',
      index: idx,
      content_block: { type: 'tool_use', id: t.id, name: t.name, input: {} },
    })
    writeSseEvent(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: idx,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(t.input) },
    })
    writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: idx })
  })
  writeSseEvent(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 20 },
  })
  writeSseEvent(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(Buffer.from(c)))
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

async function waitForEvent(
  events: AgentEvent[],
  pred: (e: AgentEvent) => boolean,
  timeoutMs = 15000,
): Promise<AgentEvent> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = events.find(pred)
    if (found) return found
    await new Promise((r) => setTimeout(r, 30))
  }
  throw new Error(`Timed out waiting for event. Received: ${events.map((e) => e.type).join(', ')}`)
}

afterEach(() => {
  while (createdDirs.length > 0) {
    rmSync(createdDirs.pop()!, { recursive: true, force: true })
  }
})

describe('Real compiled Runtime E2E with controllable Anthropic SSE server', () => {
  const docxSample = readFileSync(new URL('../../examples/electron/tests/fixtures/到货 验收.docx', import.meta.url))
  const signedSample = readFileSync(new URL('../../examples/electron/tests/fixtures/到货验收（签章样本）.docx', import.meta.url))
  function docxWithParagraphs(paragraphs: string[]) {
    const parts = unzipSync(docxSample)
    const body = paragraphs.map(s => '<w:p><w:r><w:t>' + s + '</w:t></w:r></w:p>').join('')
    parts['word/document.xml'] = strToU8(strFromU8(parts['word/document.xml']!).replace(/<w:body>[\s\S]*?<\/w:body>/, '<w:body>' + body + '</w:body>'))
    return Buffer.from(zipSync(parts))
  }

  async function runDocxRead(bytes: Buffer, prompt: (filename: string, path: string) => string, input: { offset?: number; limit?: number; docx_image?: number } = {}, readImage = false, filename = '到货 验收.DOCX') {
    const workspace = makeTempDir('loom-docx-')
    const filePath = join(workspace, filename)
    writeFileSync(filePath, bytes)
    const requests: Record<string, unknown>[] = []
    const routes: string[] = []
    const server = createServer(async (req, res) => {
      routes.push(req.url?.split('?')[0] ?? '')
      requests.push(await readJsonBody(req))
      if (requests.length === 1) sendAnthropicSseToolUse(res, [{ id: 'read_docx', name: 'Read', input: { file_path: filePath, ...input } }])
      else if (readImage && requests.length === 2) {
        const block = JSON.stringify(requests[1]!.messages).match(/未读取：docx_image=(\d+)/)
        if (block) {
          sendAnthropicSseToolUse(res, [{ id: 'read_seal', name: 'Read', input: { file_path: filePath, docx_image: Number(block[1]) } }])
          return
        }
        sendAnthropicSseText(res, '未找到图片标记。')
      } else sendAnthropicSseText(res, '已核对。')
    })
    let session: AgentSession | undefined
    try {
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
      session = await SessionOwner.create({
        workspaceRoot: workspace, persistence: 'disabled', onEvent: () => {},
        model: { protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`,
          model: 'deepseek-flash', apiKey: 'sk-test-docx', maxContextTokens: 64000, maxOutputTokens: 2048,
          inputCapabilities: { images: true } },
      }, { homeDir: makeTempDir('loom-docx-home-'), runtimePath: HOST_RUNTIME })
      const result = await session.run({ text: prompt(filename, filePath) })
      expect(result.status).toBe('completed')
      expect(routes).toEqual(Array(readImage ? 3 : 2).fill('/anthropic/v1/messages'))
      for (const [index, request] of requests.entries()) {
        const messages = JSON.stringify(request.messages)
        expect(messages).not.toMatch(/"type":"document"|"file_id":/)
        if (index < 2) expect(messages).not.toContain('"type":"image"')
        expect(messages).not.toContain(bytes.toString('base64'))
      }
      const first = JSON.stringify(requests[0]!.messages)
      const turns = requests[1]!.messages as { content: { tool_use_id?: string; content?: unknown; is_error?: boolean }[] }[]
      const toolResult = turns.flatMap(turn => turn.content).find(block => block.tool_use_id === 'read_docx')
      expect(toolResult).toBeDefined()
      const text = typeof toolResult?.content === 'string' ? toolResult.content :
        (toolResult?.content as { text?: string }[]).map(block => block.text).join('\n')
      return { first, text, isError: toolResult?.is_error === true, requests }
    } finally {
      await session?.dispose()
      server.close()
    }
  }

  it.each(['direct', 'mention'])('returns local DOCX paragraphs and table rows through %s Read', async mode => {
    const { first, text, isError } = await runDocxRead(docxSample, (name, path) => mode === 'mention' ? `请阅读 @"${name}"` : '请读取 ' + path)
    expect(isError).toBe(false)
    expect(first.includes('Referenced DOCX:')).toBe(mode === 'mention')
    if (mode === 'mention') expect(first).toContain('Use Read')
    expect(first).not.toMatch(/青松仓库|十七件/)
    expect(text).toMatch(/本次验收地点为青松仓库。[\s\S]*物料\t到货数量[\s\S]*蓝色阀门\t十七件[\s\S]*铜制接头\t三十二件[\s\S]*验收人已完成数量复核。/)
  })

  it.each(['表格里的蓝色阀门到货多少件？', '验收印章上写了什么？'])('sends only the requested DOCX evidence for %s', async question => {
    const visual = question.includes('印章')
    const { first, text, isError, requests } = await runDocxRead(signedSample, name => question + ' @"' + name + '"', {}, visual)
    expect(first).toContain('Referenced DOCX:')
    expect(first).not.toMatch(/十七件|松岚验收专用章|docx_image=1/)
    expect(isError).toBe(false)
    expect(text).toContain('蓝色阀门\t十七件')
    expect(text).toContain('验收签章：[内嵌图片，未读取：docx_image=1]')
    expect(text).not.toContain('松岚验收专用章')
    if (visual) {
      const turns = requests[2]!.messages as { content: { tool_use_id?: string; content?: unknown }[] }[]
      const result = turns.flatMap(turn => turn.content).find(block => block.tool_use_id === 'read_seal')
      const png = unzipSync(signedSample)['word/media/image1.png']!
      expect(result?.content).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(png).toString('base64') } }])
      expect(JSON.stringify(turns).match(/"type":"image"/g)).toHaveLength(1)
    }
  })

  it('sends an embedded DOCX JPEG as image/jpeg', async () => {
    const jpeg = readFileSync(new URL('../fixtures/embedded-image.jpg', import.meta.url))
    const parts = unzipSync(signedSample)
    delete parts['word/media/image1.png']
    parts['word/media/image1.jpeg'] = jpeg
    const rels = 'word/_rels/document.xml.rels'
    parts[rels] = strToU8(strFromU8(parts[rels]!).replace('media/image1.png', 'media/image1.jpeg'))
    parts['[Content_Types].xml'] = strToU8(strFromU8(parts['[Content_Types].xml']!).replace('</Types>', '<Override PartName="/word/media/image1.jpeg" ContentType="image/jpeg"/></Types>'))
    const { requests } = await runDocxRead(Buffer.from(zipSync(parts)), name => '查看图片 @"' + name + '"', {}, true)
    expect(JSON.stringify(requests[2]!.messages)).toContain('"media_type":"image/jpeg"')
    expect(JSON.stringify(requests[2]!.messages)).toContain(jpeg.toString('base64'))
  })

  it('keeps explicitly hidden DOCX notes and drawings out of model requests', async () => {
    const parts = unzipSync(signedSample)
    const xml = strFromU8(parts['word/document.xml']!)
    const drawing = xml.match(/<w:drawing>[\s\S]*?<\/w:drawing>/)![0]
    const jpeg = readFileSync(new URL('../fixtures/embedded-image.jpg', import.meta.url))
    parts['word/media/hidden.jpeg'] = jpeg
    const rels = 'word/_rels/document.xml.rels'
    parts[rels] = strToU8(strFromU8(parts[rels]!).replace('</Relationships>',
      '<Relationship Id="hiddenImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/hidden.jpeg"/></Relationships>'))
    parts['[Content_Types].xml'] = strToU8(strFromU8(parts['[Content_Types].xml']!).replace('</Types>',
      '<Override PartName="/word/media/hidden.jpeg" ContentType="image/jpeg"/></Types>'))
    const hiddenDrawing = drawing.replace(/r:embed="[^"]+"/, 'r:embed="hiddenImage"')
    expect(hiddenDrawing).not.toBe(drawing)
    parts['word/document.xml'] = strToU8(xml.replace(drawing,
      '<w:rPr><w:vanish/></w:rPr><w:t>内部验收备注</w:t>' + hiddenDrawing + '</w:r><w:r>' + drawing))
    const { text, requests } = await runDocxRead(Buffer.from(zipSync(parts)), name => '请看印章 @"' + name + '"', {}, true)
    expect(text.match(/未读取：docx_image=\d+/g)).toEqual(['未读取：docx_image=1'])
    const messages = JSON.stringify(requests.map(request => request.messages))
    expect(messages).not.toContain('内部验收备注')
    expect(messages).not.toContain(jpeg.toString('base64'))
    expect(JSON.stringify(requests[2]!.messages)).toContain(Buffer.from(parts['word/media/image1.png']!).toString('base64'))
  })

  it('returns a local Read error instead of sending a truncated DOCX image', async () => {
    const parts = unzipSync(signedSample)
    const part = 'word/media/image1.png'
    parts[part] = parts[part]!.subarray(0, -12)
    const { isError, text } = await runDocxRead(Buffer.from(zipSync(parts)), name => '请核对验收印章：' + name, { docx_image: 1 })
    expect(isError).toBe(true)
    expect(text).toContain('incomplete embedded DOCX image')
  })

  it('rejects DOCX image selection combined with line selection', async () => {
    const { isError, text } = await runDocxRead(signedSample, name => '查看图片 ' + name, { offset: 1, docx_image: 1 })
    expect(isError).toBe(true)
    expect(text).toContain('without line or page options')
  })

  it('returns a numbered blank DOCX paragraph', async () => {
    const { text, isError } = await runDocxRead(docxWithParagraphs(['', '第二段']), name => '请读取 ' + name, { offset: 1, limit: 1 })
    expect(isError).toBe(false)
    expect(text).toBe('1\t')
  })

  it.each(['inside', 'outside'])('retains the DOCX line range %s the quotes in the reference sent to the model', async position => {
    const { first, text } = await runDocxRead(docxSample, name => position === 'inside' ? `请阅读 @"${name}#L4-5"` : `请阅读 @"${name}"#L4-5`, { offset: 4, limit: 2 })
    expect(first).toContain('Use Read with offset 4 and limit 2')
    expect(first).not.toMatch(/青松仓库|十七件/)
    expect(text).toContain('4\t蓝色阀门\t十七件')
    expect(text).not.toContain('青松仓库')
  })

  it('keeps the quoted DOCX filename literal and attaches only the selected document', async () => {
    const { first } = await runDocxRead(docxSample, (name, path) => {
      for (const other of ['清单', '备忘.txt', 'notes.txt']) writeFileSync(join(path, '..', other), 'unrelated attachment text')
      return '请阅读 @"' + name + '"#L4-5@notes.txt'
    }, { offset: 4, limit: 2 }, false, '清单#1 @备忘.txt 附件.docx')
    expect(first).not.toContain('unrelated attachment text')
    expect(first).toContain('Referenced DOCX:')
    expect(first).toContain('清单#1 @备忘.txt 附件.docx')
    expect(first).toContain('Use Read with offset 4 and limit 2')
  })

  it('resolves legacy quoted line ranges only when the literal filename is absent', async () => {
    const { first } = await runDocxRead(docxSample, (_name, path) => {
      const write = (name: string, body: string) => writeFileSync(join(path, '..', name), body)
      write('old range.txt', ['skip-before', 'legacy-second', 'legacy-third', 'skip-after'].join('\n'))
      write('both names.txt', 'wrong-fallback')
      write('both names.txt#L2', 'exact-literal-wins')
      write('outer range.txt#L2', 'skip-outer-first\nouter-second')
      write('no fallback.txt', 'wrong-heading-fallback')
      let dangling = ''
      if (process.platform !== 'win32') {
        write('dangling.txt', 'wrong-link-fallback')
        symlinkSync('missing.txt', join(path, '..', 'dangling.txt#L1'))
        dangling = ' @"dangling.txt#L1"'
      }
      return '请核对 @"old range.txt#L2-3" @"both names.txt#L2" @"outer range.txt#L2"#L2 @"no fallback.txt#heading"' + dangling
    })
    expect(first).toContain('legacy-second')
    expect(first).toContain('legacy-third')
    expect(first).toContain('exact-literal-wins')
    expect(first).toContain('outer-second')
    expect(first).not.toMatch(/skip-before|skip-after|wrong-fallback|skip-outer-first|wrong-heading-fallback|wrong-link-fallback/)
  })

  it('enforces the DOCX token budget on the numbered tool result', async () => {
    // The 2,000 raw lines fit within the local 25,000-token estimate. After
    // numbering them, the string returned to the model exceeds that same budget.
    const row = 'Inventory item checked in the receiving warehouse'
    const { text, isError } = await runDocxRead(docxWithParagraphs(Array(2000).fill(row)), name => '请读取 ' + name)
    expect(isError).toBe(true)
    expect(text).toContain('exceeds maximum allowed tokens')
    expect(text).not.toContain(row)
  })

  it('shows the continuation offset for a DOCX beyond the default line range', async () => {
    const { text, isError } = await runDocxRead(docxWithParagraphs([...Array(2000).fill('库存'), '最后一行']), name => '请读取 ' + name)
    expect(isError).toBe(false)
    expect(text).toContain('2000\t库存')
    expect(text).not.toContain('最后一行')
    expect(text).toContain('offset 2001')
  })

  it('only adds authorized PDF and DOCX reference metadata without probing PDF pages', async () => {
    const homeDir = realpathSync(makeTempDir('loom-doc-reference-'))
    const workspaceRoot = join(homeDir, 'workspace')
    const commandDir = join(homeDir, 'commands')
    mkdirSync(workspaceRoot)
    mkdirSync(commandDir)
    const pdf = readFileSync(new URL('../../examples/electron/tests/fixtures/文字 样本.pdf', import.meta.url))
    const docx = readFileSync(new URL('../../examples/electron/tests/fixtures/到货 验收.docx', import.meta.url))
    const deniedPdf = join(homeDir, 'outside.pdf')
    const deniedDocx = join(homeDir, 'outside.docx')
    for (const [path, bytes] of [
      [join(workspaceRoot, 'allowed.pdf'), pdf], [join(workspaceRoot, 'allowed.docx'), docx],
      [deniedPdf, pdf], [deniedDocx, docx],
    ] as const) writeFileSync(path, bytes)

    const probeMarker = join(homeDir, 'pdfinfo-ran')
    if (process.platform !== 'win32') {
      writeFileSync(join(commandDir, 'pdfinfo'), '#!/bin/sh\ntouch "$SDK_TEST_PDFINFO_MARKER"\nprintf "Pages: 123\n"\n', { mode: 0o700 })
    }
    const requests: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      requests.push(await readJsonBody(req))
      sendAnthropicSseText(res, 'References checked.')
    })
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot, persistence: 'disabled', onEvent: () => {},
        model: {
          protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
          model: 'fixture', apiKey: 'fixture-key', maxContextTokens: 64_000, maxOutputTokens: 1024,
        },
      }, {
        homeDir, runtimePath: HOST_RUNTIME,
        baseEnv: { ...process.env, PATH: [commandDir, process.env.PATH].join(delimiter), SDK_TEST_PDFINFO_MARKER: probeMarker },
      })
      const text = `Compare @allowed.pdf @allowed.docx @"${deniedPdf}" @"${deniedDocx}"`
      expect((await session.run({ text })).status).toBe('completed')
      expect(requests).toHaveLength(1)
      const messages = JSON.stringify(requests[0]!.messages)
      expect(messages.match(/Referenced PDF:/g)).toHaveLength(1)
      expect(messages.match(/Referenced DOCX:/g)).toHaveLength(1)
      expect(messages).toMatch(/Referenced PDF: [^"]*allowed\.pdf/)
      expect(messages).toMatch(/Referenced DOCX: [^"]*allowed\.docx/)
      expect(messages).not.toContain('NATIVE-PDF-7319')
      expect(messages).not.toContain('青松仓库')
      expect(existsSync(probeMarker)).toBe(false)
    } finally {
      await session?.dispose()
      server.close()
    }
  })

  it.skipIf(process.platform === 'win32')('cancels the attachment PDF renderer and removes its output directory', async () => {
    const root = realpathSync(makeTempDir('loom-pdf-render-cancel-'))
    const command = join(root, 'pdftoppm')
    const marker = join(root, 'renderer-active')
    writeFileSync(command, `#!/bin/sh
if [ "$1" = "-v" ]; then echo 'pdftoppm version fixture' >&2; exit 0; fi
for output do :; done
printf '%s\\n%s\\n' "$$" "$(dirname "$output")" > "$SDK_TEST_RENDER_MARKER"
while :; do sleep 0.1; done
`, { mode: 0o700 })
    const pdf = realpathSync(new URL('../../examples/electron/tests/fixtures/文字 样本.pdf', import.meta.url))
    const reader = spawn(HOST_RUNTIME, ['--sdk-read-attachment', pdf], {
      env: { ...process.env, PATH: [root, process.env.PATH].join(delimiter), TMPDIR: root,
        LOOM_SDK_ATTACHMENT_READER: '1', SDK_TEST_RENDER_MARKER: marker },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    const done = once(reader, 'close')
    const chunks: Buffer[] = []
    reader.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    reader.stdin.on('error', () => {})
    reader.stdin.end(JSON.stringify({ pages: '1', pdf_mode: 'image' }))
    try {
      await expect.poll(() => existsSync(marker) && readFileSync(marker, 'utf8').endsWith('\n'), { timeout: 4000 }).toBe(true)
      const [pid, outputDir] = readFileSync(marker, 'utf8').trimEnd().split('\n')
      expect(existsSync(outputDir!)).toBe(true)
      expect(reader.kill('SIGTERM')).toBe(true)
      await expect.poll(() => reader.exitCode !== null || reader.signalCode !== null, { timeout: 2500 }).toBe(true)
      expect(await done).toEqual([0, null])
      expect(JSON.parse(Buffer.concat(chunks).toString('utf8'))).toMatchObject({ ok: false })
      expect(existsSync(outputDir!)).toBe(false)
      expect(() => process.kill(Number(pid), 0)).toThrow('ESRCH')
    } finally {
      if (reader.exitCode === null && reader.signalCode === null) reader.kill('SIGKILL')
      await done
    }
  })

  const pdfCases = [
    { model: 'deepseek-flash', sample: '文字 样本.pdf', mode: 'text', expectedText: 'NATIVE-PDF-7319 page 1' },
    { model: 'deepseek-flash', sample: '中文 CID 字体.pdf', mode: 'CJK text', expectedText: '采购合同审批' },
    { model: 'opaque-gateway-alias', sample: '文字 样本.pdf', mode: 'text', expectedText: 'NATIVE-PDF-7319 page 1' },
    { model: 'native-pdf-model', sample: '文字 样本.pdf', mode: 'document' },
    { model: 'deepseek-flash', sample: '扫描 样本.pdf', mode: 'empty text layer' },
    { model: 'deepseek-flash', sample: '扫描 样本.pdf', mode: 'page image' },
  ]
  for (const { model, sample, mode, expectedText } of pdfCases) {
    const popplerError = mode === 'page image' ? spawnSync('pdftoppm', ['-v']).error as NodeJS.ErrnoException | undefined : undefined
    it.skipIf(popplerError?.code === 'ENOENT')(`reads referenced PDF as ${mode} for ${model}`, async () => {
      const workspace = makeTempDir('loom-pdf-mention-')
      const pdf = readFileSync(new URL(`../../examples/electron/tests/fixtures/${sample}`, import.meta.url))
      const filename = 'sample document.PDF'
      const filePath = join(workspace, filename)
      writeFileSync(filePath, pdf)

      const requests: Record<string, unknown>[] = []
      const routes: string[] = []
      const server = createServer(async (req, res) => {
        routes.push(req.url ?? '')
        requests.push(await readJsonBody(req))
        if (model === 'deepseek-flash' && JSON.stringify(requests.at(-1)?.messages).includes('"type":"document"')) {
          res.writeHead(400).end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'Only file and text document sources are supported.' } }))
        } else if (requests.length === 1) {
          sendAnthropicSseToolUse(res, [{ id: 'read_pdf', name: 'Read', input: {
            file_path: filePath, ...(mode === 'document' ? { pdf_mode: 'native' } : {}),
          } }])
        } else if (mode === 'page image' && requests.length === 2) {
          sendAnthropicSseToolUse(res, [{ id: 'read_page', name: 'Read', input: { file_path: filePath, pages: '2' } }])
        } else if (mode === 'page image' && requests.length === 3) {
          sendAnthropicSseToolUse(res, [{ id: 'read_out_of_range', name: 'Read', input: { file_path: filePath, pages: '2-3', pdf_mode: 'image' } }])
        } else {
          sendAnthropicSseText(res, '已读取。')
        }
      })
      let session: AgentSession | undefined
      try {
        await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
        session = await SessionOwner.create({
          workspaceRoot: workspace, persistence: 'disabled',
          model: { protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`,
            model, apiKey: 'sk-test-pdf', maxContextTokens: 64000, maxOutputTokens: 2048,
            inputCapabilities: { images: true, ...(mode === 'document' ? { nativePdf: true } : {}) } },
          onEvent: () => {},
        }, { homeDir: makeTempDir('loom-pdf-home-'), runtimePath: HOST_RUNTIME })
        const result = await session.run({ text: `请阅读 @"${filename}"` })
        expect(result.status).toBe('completed')
        expect(requests).toHaveLength(mode === 'page image' ? 4 : 2)
        expect(routes.every(route => route.split('?')[0] === '/anthropic/v1/messages')).toBe(true)
        const first = JSON.stringify(requests[0]!.messages)
        expect(first).toContain('Referenced PDF:')
        expect(first).toContain('Use Read')
        expect(first).not.toContain('PDF file read:')
        expect(first).not.toMatch(/\d+ pages, /)
        if (expectedText) expect(first).not.toContain(expectedText)
        expect(first).not.toMatch(/"type":"(?:document|image)"/)
        expect(first).not.toContain(pdf.toString('base64'))
        if (mode !== 'document') {
          const readMessages = JSON.stringify(requests[1]!.messages)
          expect(readMessages).not.toContain(pdf.toString('base64'))
          if (expectedText) {
            expect(readMessages).toContain(expectedText)
          } else {
            expect(readMessages).toContain('[Page 1/2]')
            expect(readMessages).toContain('[Page 2/2]')
            expect(readMessages.match(/No extractable text/g)).toHaveLength(2)
            expect(readMessages).toContain('visual inspection')
            expect(readMessages).not.toContain('"type":"image"')
            if (mode === 'page image') {
              // Render the requested page independently with the locally installed Poppler.
              const expected = execFileSync('pdftoppm', ['-f', '2', '-l', '2', '-singlefile', '-jpeg', '-r', '100', '-scale-to', '2000', filePath])
              const turns = requests[2]!.messages as { role: string; content: { type: string }[] }[]
              const images = turns.filter(turn => turn.role === 'user').flatMap(turn => turn.content).filter(b => b.type === 'image')
              expect(images).toMatchObject([{ type: 'image', source: {
                type: 'base64', media_type: 'image/jpeg', data: expected.toString('base64'),
              } }])
              const finalMessages = requests[3]!.messages as {
                role: string; content: { type: string; tool_use_id?: string; content?: string; is_error?: boolean }[]
              }[]
              const finalBlocks = finalMessages.filter(turn => turn.role === 'user').flatMap(turn => turn.content)
              expect(finalBlocks.filter(block => block.type === 'image')).toHaveLength(1)
              expect(finalBlocks.find(block => block.tool_use_id === 'read_out_of_range')).toMatchObject({
                type: 'tool_result', is_error: true, content: expect.stringContaining('exceeds the PDF page count'),
              })
            }
          }
          return
        }
        expect(requests[1]!.messages).toEqual(expect.arrayContaining([
          expect.objectContaining({ role: 'user', content: expect.arrayContaining([
            expect.objectContaining({ type: 'document', source: {
              type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64'),
            } }),
          ]) }),
        ]))
      } finally {
        await session?.dispose()
        server.close()
      }
    })
  }

  it.each([
    ['pdf-text-budget.pdf', 'PDF text exceeds the Read budget', 'Monthly inventory report'],
    // The second page's 2,000 rows fit the token budget until Read adds line numbers.
    ['pdf-numbered-budget.pdf', 'exceeds maximum allowed tokens', 'Inventory item checked'],
  ])('can read a smaller PDF page after the text budget is exceeded in %s', async (fixture, expectedError, row) => {
    const workspace = makeTempDir('loom-pdf-budget-')
    const pdf = readFileSync(new URL(`../fixtures/${fixture}`, import.meta.url))
    const filePath = join(workspace, 'report.pdf')
    writeFileSync(filePath, pdf)
    const requests: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      requests.push(await readJsonBody(req))
      const page = ['2', '1'][requests.length - 1]
      if (page) {
        sendAnthropicSseToolUse(res, [{ id: 'page_' + page, name: 'Read', input: { file_path: filePath, pages: page, pdf_mode: 'text' } }])
      } else {
        sendAnthropicSseText(res, '已读取摘要。')
      }
    })
    let session: AgentSession | undefined
    try {
      await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
      session = await SessionOwner.create({
        workspaceRoot: workspace, persistence: 'disabled',
        model: { protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`,
          model: 'deepseek-flash', apiKey: 'sk-test-pdf', maxContextTokens: 64000, maxOutputTokens: 2048 },
        onEvent: () => {},
      }, { homeDir: makeTempDir('loom-pdf-home-'), runtimePath: HOST_RUNTIME })
      expect((await session.run({ text: '请阅读 @report.pdf' })).status).toBe('completed')
      expect(requests).toHaveLength(3)
      function toolResult(turn: number, id: string) {
        const messages = requests[turn]!.messages as { content: { type: string; tool_use_id?: string; is_error?: boolean }[] }[]
        return messages.flatMap(message => message.content).find(block => block.type === 'tool_result' && block.tool_use_id === id)
      }
      const failure = toolResult(1, 'page_2')
      expect(failure?.is_error).toBe(true)
      expect(JSON.stringify(failure)).toContain(expectedError)
      expect(JSON.stringify(failure)).not.toContain(row)
      expect(JSON.stringify(toolResult(2, 'page_1'))).toContain('Read recovery summary.')
    } finally {
      await session?.dispose()
      server.close()
    }
  })

  it.each([
    ['assistant', '常驻助手'],
    ['drawing', '业务项目绘图'],
    ['hardware-skill-development', '开发模组技能'],
  ] as const)('uses the scoped action guide in the first model request for %s', async (scene, sceneLabel) => {
    const root = realpathSync(makeTempDir('e2e-electron-action-scope-'))
    const workspaceRoot = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const example = join(process.cwd(), 'examples/electron')
    const domainKnowledgeDir = join(example, 'domainKnowledge')
    mkdirSync(workspaceRoot)
    mkdirSync(homeDir)
    const sceneInstructions = loadSceneInstructions(join(example, 'scene-instructions.md'))
    const projectRestrictions = JSON.stringify(sceneInstructions.project).slice(1, -1)
    const { instructions, allowedHostActions } = exampleKnowledgeOptions(
      loadHostActionGuide(join(example, 'host-actions.md')), scene, sceneInstructions,
    )
    const listPrompt = '列出当前场景可用的宿主 actions，只列可点击入口，不列 SDK 工具，也不要提交动作。'
    const listProjectsPrompt = '列出项目'
    const createPrompt = '我想创建一个项目'
    const deletePrompt = '删除项目'
    const currentProjectId = 'scope-test-project'
    const unsupportedText = '当前场景不支持该项目管理动作。'
    const create = { kind: 'host-action.create-project', schemaVersion: 1, payload: { name: '' } }
    const remove = { kind: 'host-action.delete-project', schemaVersion: 1, payload: { projectId: currentProjectId } }
    const requests = new Map<string, Record<string, unknown>>()
    const events: AgentEvent[] = []
    let prompt = listPrompt
    const designPath = join(workspaceRoot, 'app-design.json')
    const drawingSkill = scene === 'drawing'
      ? { skill: { name: APP_DESIGN_SKILL, args: JSON.stringify({ designPath }) } } : {}
    const designContent = JSON.stringify(mockAppDesign)
    writeFileSync(designPath, designContent)
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || !req.url?.startsWith('/anthropic/v1/messages')) {
        res.writeHead(404).end()
        return
      }
      const body = await readJsonBody(req)
      if (!requests.has(prompt)) requests.set(prompt, body)
      const messages = body.messages as Array<{ content: unknown }>
      const latest = JSON.stringify(messages.at(-1)?.content ?? '')
      const systemText = JSON.stringify(body.system)
      const guide = /<host_action_guide>([\s\S]*?)<\/host_action_guide>/.exec(systemText)?.[1] ?? ''
      const visibleActions = [...guide.matchAll(/## (host-action\.[a-z-]+)/g)].map(match => match[1])
      if (prompt === listPrompt) {
        sendAnthropicSseText(res, JSON.stringify(visibleActions))
        return
      }
      if (prompt === listProjectsPrompt) {
        sendAnthropicSseText(res, systemText.includes(projectRestrictions) ? unsupportedText : '项目列表不可用。')
        return
      }
      const action = prompt === createPrompt ? create : remove
      if (!visibleActions.includes(action.kind)) {
        sendAnthropicSseText(res, unsupportedText)
        return
      }
      const toolId = prompt === createPrompt ? 'tu_scoped_create' : 'tu_scoped_delete'
      if (latest.includes('"tool_use_id":"' + toolId + '"')) {
        sendAnthropicSseText(res, '已提供操作入口，尚未执行。')
      } else {
        sendAnthropicSseToolUse(res, [{ id: toolId, name: 'submit_result', input: { data: action } }])
      }
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    let session: AgentSession | undefined
    try {
      session = await SessionOwner.create({
        domainKnowledgeDir,
        instructions: instructions + '\n当前项目 ID：' + currentProjectId,
        workspaceRoot, persistence: 'disabled',
        ...(scene === 'drawing' ? { skillsDirs: [join(process.cwd(), 'examples/electron/skills')] } : {}),
        model: {
          protocol: 'anthropic-messages', baseUrl: 'http://127.0.0.1:' + port + '/anthropic',
          model: 'deepseek-chat', apiKey: 'e2e-local', maxContextTokens: 64000, maxOutputTokens: 8192,
        },
        onEvent: event => events.push(event),
      }, { homeDir, runtimePath: HOST_RUNTIME })

      const listed = await session.run({ text: listPrompt })
      expect(listed.status).toBe('completed')
      expect(listed.data).toBeUndefined()
      expect(listed.referenceFiles).toEqual([])
      const resourceActions = [
        'host-action.import-module', 'host-action.delete-module', 'host-action.import-skill',
        'host-action.delete-skill', 'host-action.create-skill', 'host-action.edit-skill',
      ]
      const expected = scene === 'assistant'
        ? [create.kind, 'host-action.enter-project', remove.kind, ...resourceActions] : resourceActions
      expect(JSON.parse(listed.text)).toEqual(expected)
      if (scene !== 'assistant') {
        prompt = listProjectsPrompt
        const result = await session.run({ text: prompt, ...drawingSkill })
        expect(result).toMatchObject({ status: 'completed', text: unsupportedText, files: [] })
        expect(result.data).toBeUndefined()
      }
      for (const [userText, action] of [[createPrompt, create], [deletePrompt, remove]] as const) {
        prompt = userText
        const result = await session.run({ text: userText, ...drawingSkill })
        expect(result.status).toBe('completed')
        if (scene === 'assistant') {
          expect(result.data).toEqual(action)
          expect(readHostActionResult(result.data, allowedHostActions)).toEqual(action)
          expect(result.text).toBe('已提供操作入口，尚未执行。')
        } else {
          expect(result.data).toBeUndefined()
          expect(result.text).toBe(unsupportedText)
          expect(readHostActionResult(action, allowedHostActions)).toBeUndefined()
          expect(events.filter(event => event.type === 'tool.started')).toEqual([])
        }
      }
      expect(events.some(event => event.type === 'interaction.requested')).toBe(false)
      expect(readFileSync(designPath, 'utf8')).toBe(designContent)
      for (const userText of [listPrompt, ...(scene === 'assistant' ? [] : [listProjectsPrompt]), createPrompt, deletePrompt]) {
        const received = requests.get(userText)
        const system = JSON.stringify(received?.system)
        expect(system).toContain('当前场景为' + sceneLabel)
        expect(system).toContain(JSON.stringify(sceneInstructions.common).slice(1, -1))
        expect(system).toContain('host-action.edit-skill')
        const domainReference = /<domain_knowledge_reference>[\s\S]*?<\/domain_knowledge_reference>/.exec(system)?.[0]
        expect(domainReference).toContain('群衍万象知识入口')
        expect(domainReference).not.toContain('host-actions.md')
        expect(domainReference).not.toContain('scene-instructions.md')
        if (scene !== 'assistant') {
          expect(system).toContain(projectRestrictions)
          expect(system).toContain('列出或删除群衍万象平台项目')
          expect(system).toContain('不要调用工具、询问目标或提交任何宿主动作及成果')
          expect(system).not.toContain('host-action.delete-project')
        } else {
          expect(system).not.toContain(projectRestrictions)
        }
        expect(JSON.stringify(received?.messages)).toContain(userText)
      }
    } finally {
      await session?.dispose()
      server.close()
    }
  })

  it.each(['consultation', 'assistant-action', 'project-action', 'drawing'] as const)(
    'loads the Electron knowledge view and checks the host result for %s',
    async scenario => {
      const root = realpathSync(makeTempDir('e2e-electron-knowledge-'))
      const workspace = join(root, 'workspace')
      const homeDir = join(root, 'home')
      mkdirSync(workspace)
      mkdirSync(homeDir)
      const example = join(process.cwd(), 'examples', 'electron')
      const domainKnowledgeDir = join(example, 'domainKnowledge')
      const drawing = scenario === 'drawing'
      const project = drawing || scenario === 'project-action'
      const { instructions, allowedHostActions } = exampleKnowledgeOptions(
        loadHostActionGuide(join(example, 'host-actions.md')), project ? 'drawing' : 'assistant',
        loadSceneInstructions(join(example, 'scene-instructions.md')),
      )
      const events: AgentEvent[] = []
      const requests: Record<string, unknown>[] = []
      const lookupPath = join(domainKnowledgeDir, 'cethik_skills_cascade.json')
      const action = { kind: 'host-action.create-project', schemaVersion: 1, payload: { name: '' } }
      const designPath = join(workspace, 'app-design.json')
      const designArgs = JSON.stringify({ designPath })
      const existingDesign = { ...mockAppDesign, title: '用户在界面保存的标题' }
      const updatedDesign = {
        ...existingDesign,
        workflow: {
          ...existingDesign.workflow,
          nodes: existingDesign.workflow.nodes.map(node =>
            node.id === 'dispatch' ? { ...node, data: { ...node.data, label: '复核后分派维修工单' } } : node),
        },
      }
      if (drawing) writeFileSync(designPath, JSON.stringify(existingDesign))
      const readKnowledge = { id: 'tu_electron_read', name: 'Read', input: { file_path: lookupPath } }
      const tools = drawing ? [
        { id: 'tu_design_read', name: 'Read', input: { file_path: designPath } },
        readKnowledge,
        { id: 'tu_design_write', name: 'Write', input: { file_path: designPath, content: JSON.stringify(updatedDesign) } },
        { id: 'tu_design_verify', name: 'Read', input: { file_path: designPath } },
        { id: 'tu_electron_submit', name: 'submit_result', input: { files: [{ path: designPath, mimeType: 'application/json' }] } },
      ] : scenario === 'consultation' ? [] : [
        { id: 'tu_electron_submit', name: 'submit_result', input: { data: action } },
      ]
      const server = createServer(async (req, res) => {
        if (req.method !== 'POST' || !req.url?.startsWith('/anthropic/v1/messages')) {
          res.writeHead(404).end()
          return
        }
        requests.push(await readJsonBody(req))
        const tool = tools[requests.length - 1]
        if (tool) {
          sendAnthropicSseToolUse(res, [tool])
        } else {
          sendAnthropicSseText(res, 'Mock response')
        }
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as { port: number }
      let session: AgentSession | undefined
      try {
        session = await SessionOwner.create({
          domainKnowledgeDir, instructions,
          workspaceRoot: workspace,
          skillsDirs: [join(example, 'skills')],
          persistence: 'disabled',
          model: {
            protocol: 'anthropic-messages',
            baseUrl: `http://127.0.0.1:${port}/anthropic`,
            model: 'deepseek-chat',
            apiKey: 'e2e-local',
            maxContextTokens: 64000,
            maxOutputTokens: 8192,
          },
          onEvent: event => events.push(event),
        }, { homeDir, runtimePath: HOST_RUNTIME })
        const result = await session.run(drawing
          ? { text: '将分派维修工单这一步改为「复核后分派维修工单」', skill: { name: APP_DESIGN_SKILL, args: designArgs } }
          : { text: scenario === 'consultation' ? '模组是什么？' : '帮我创建一个项目。' })

        expect(result.status).toBe('completed')
        expect(session.getState().domainKnowledge?.entryFiles).toEqual([join(domainKnowledgeDir, 'README.md')])
        const initialPrompt = JSON.stringify(requests[0]?.system)
        expect(initialPrompt).toContain('群衍万象知识入口')
        expect(initialPrompt).not.toContain('操控小型、中型、大型')
        if (project) expect(initialPrompt).not.toContain('host-action.create-project')
        else expect(initialPrompt).toContain('host-action.create-project')
        if (scenario === 'consultation') {
          expect(result.data).toBeUndefined()
          expect(result.referenceFiles).toEqual([])
          expect(result.invokedSkills).toEqual([])
          expect(events.some(event => event.type === 'tool.started')).toBe(false)
        } else {
          if (drawing) {
            expect(result.referenceFiles).toEqual([])
            expect(result.invokedSkills).toContainEqual(expect.objectContaining({ name: APP_DESIGN_SKILL, trigger: 'explicit' }))
            expect(initialPrompt.replaceAll('\\\\', '/')).toContain(workspace.replaceAll('\\', '/'))
            expect(JSON.stringify(requests[0]?.messages)).not.toContain('Arguments:')
            expect(JSON.stringify(requests[0]?.messages)).toContain(JSON.stringify(designArgs).slice(1, -1))
            expect(JSON.stringify(requests[1]?.messages)).toContain(existingDesign.title)
            expect(JSON.stringify(requests[2]?.messages)).toContain('uav.patrol')
            expect(JSON.stringify(requests[4]?.messages)).toContain('复核后分派维修工单')
            expect(events.filter(event => event.type === 'tool.completed').map(event => [event.toolUseId, event.isError]))
              .toEqual(tools.map(tool => [tool.id, false]))
            expect(result.data).toBeUndefined()
            expect(result.files).toEqual([{ path: designPath, name: 'app-design.json', mimeType: 'application/json' }])
            expect(parseAppDesign(JSON.parse(readFileSync(designPath, 'utf8')))).toEqual(updatedDesign)
            expect(readDiagramSkillRestrictions(domainKnowledgeDir)).toEqual({})
          } else {
            expect(result.referenceFiles).toEqual([])
            expect(result.data).toEqual(action)
            expect(initialPrompt).toContain('host-action.edit-skill')
            expect(readHostActionResult(result.data, allowedHostActions)).toEqual(project ? undefined : action)
          }
        }
      } finally {
        await session?.dispose()
        server.close()
      }
    },
  )

  it.each(['create', 'replace', 'disjoint-edit', 'overlapping-edit'] as const)(
    'protects a shared project diagram after another session saves first (%s)',
    async scenario => {
      const root = realpathSync(makeTempDir('e2e-shared-diagram-'))
      const workspace = join(root, 'workspace')
      const homeDir = join(root, 'home')
      mkdirSync(workspace)
      mkdirSync(homeDir)
      const path = join(workspace, 'app-design.json')
      const baseline = mockAppDesign
      if (scenario !== 'create') writeFileSync(path, JSON.stringify(baseline))

      const bDesign = structuredClone(baseline)
      const bNode = scenario === 'overlapping-edit' ? 'complete' : 'end'
      bDesign.workflow.nodes.find(node => node.id === bNode)!.data.label =
        scenario === 'overlapping-edit' ? '是否需要人工复核？' : '上报派单结果并通知申请人'
      const withReviewBranch = (source: typeof baseline) => {
        const design = structuredClone(source)
        design.workflow.nodes.push({
          id: 'review', position: { x: 440, y: 330 }, data: { kind: 'task', label: '人工复检' },
        })
        design.workflow.edges.push(
          { id: 'review-needed', source: 'complete', target: 'review', label: '需要复检' },
          { id: 'review-dispatch', source: 'review', target: 'dispatch' },
        )
        return design
      }
      const aDesign = withReviewBranch(baseline)
      const merged = withReviewBranch(bDesign)
      const read = (id: string) => ({ id, name: 'Read', input: { file_path: path } })
      const skillsDir = join(process.cwd(), 'examples', 'electron', 'skills')
      const examples = join(skillsDir, APP_DESIGN_SKILL, 'references', 'authoring.md')
      const drawingSkill = { name: APP_DESIGN_SKILL, args: JSON.stringify({ designPath: path }) }
      const readExamples = { id: 'a-read-examples', name: 'Read', input: { file_path: examples } }
      const write = (id: string, design: typeof baseline) => ({
        id, name: 'Write', input: { file_path: path, content: JSON.stringify(design) },
      })
      const submit = (id: string) => ({ id, name: 'submit_result', input: { files: [{ path }] } })
      const confirm = {
        id: 'confirm-a-replacement', name: 'AskUserQuestion', input: { questions: [{
          header: '替换当前图', question: '是否用新增复检分支的候选图替换当前报修派单应用图？',
          multiSelect: false,
          options: [
            { label: '替换此版本', description: '按刚才看到的版本进行整图替换' },
            { label: '保留当前图', description: '放弃本次替换' },
          ],
        }] },
      }
      const staleWrite = write('a-stale-write', aDesign)
      const aTools = [
        read('a-read-baseline'), ...(scenario === 'replace' ? [readExamples, confirm] : []), staleWrite, read('a-read-latest'),
        ...(scenario === 'disjoint-edit' ? [write('a-rebased-write', merged), read('a-verify'), submit('a-submit')] : []),
      ]
      const bTools = [read('b-read-baseline'), write('b-write', bDesign), read('b-verify'), submit('b-submit')]
      let releaseWrite!: () => void
      // B lands a save after A reads (and, for replacement, confirms), but before A attempts its write.
      const bSaved = new Promise<void>(resolve => { releaseWrite = resolve })
      let aCalls = 0
      let bCalls = 0
      let aInitialPrompt = ''
      const server = createServer(async (req, res) => {
        const side = /^\/([ab])\/v1\/messages/.exec(req.url ?? '')?.[1]
        if (req.method !== 'POST' || !side) {
          res.writeHead(404).end()
          return
        }
        const body = await readJsonBody(req)
        if (side === 'a' && aCalls === 0) aInitialPrompt = JSON.stringify(body.messages)
        const tool = side === 'a' ? aTools[aCalls++] : bTools[bCalls++]
        if (tool === staleWrite) await bSaved
        if (tool) sendAnthropicSseToolUse(res, [tool])
        else sendAnthropicSseText(res, '处理完成。')
      })
      await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
      const { port } = server.address() as { port: number }
      const open = (side: 'a' | 'b', events: AgentEvent[]) => SessionOwner.create({
        workspaceRoot: workspace, persistence: 'disabled',
        skillsDirs: [skillsDir],
        model: {
          protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${port}/${side}`, model: 'deepseek-chat',
          apiKey: 'e2e-local', maxContextTokens: 64000, maxOutputTokens: 8192,
        },
        onEvent: event => events.push(event),
      }, { homeDir, runtimePath: HOST_RUNTIME })
      const aEvents: AgentEvent[] = []
      const bEvents: AgentEvent[] = []
      let a: AgentSession | undefined
      let b: AgentSession | undefined
      try {
        a = await open('a', aEvents)
        b = await open('b', bEvents)
        expect(a.sessionId).not.toEqual(b.sessionId)
        const aText = scenario === 'create' ? '新建报修派单图'
          : scenario === 'replace' ? '用带复检分支的版本替换整张图' : '给完整性检查增加复检分支'
        await a.send({ text: aText, skill: drawingSkill })
        const aRead = await waitForEvent(aEvents, event => event.type === 'tool.completed' && event.toolUseId === 'a-read-baseline')
        expect(aRead).toMatchObject({ isError: scenario === 'create' })
        if (scenario === 'replace') {
          const request = await waitForEvent(aEvents, event => event.type === 'interaction.requested')
          expect(aInitialPrompt).toContain('references/authoring.md')
          expect(aEvents).toContainEqual(expect.objectContaining({
            type: 'tool.completed', toolUseId: readExamples.id, isError: false,
          }))
          if (request.type !== 'interaction.requested' || request.interaction.kind !== 'question') {
            throw new Error('Expected confirmation of the replacement baseline')
          }
          const { interactionId, questions } = request.interaction
          await expect(a.respond({ interactionId, kind: 'question', answers: { [questions[0].id]: '替换此版本' } }))
            .resolves.toMatchObject({ status: 'applied' })
        }
        const bResult = await b.run({
          text: scenario === 'create' ? '新建维修工单图' : '保存我对现有图的修改', skill: drawingSkill,
        })
        expect(bResult).toMatchObject({ status: 'completed', files: [{ path }] })
        expect(bEvents).toContainEqual(expect.objectContaining({
          type: 'tool.completed', toolUseId: 'b-read-baseline', isError: scenario === 'create',
        }))
        expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(bDesign)
        releaseWrite()

        const aResult = await waitForEvent(aEvents, event => event.type === 'run.completed')
        expect(aEvents).toContainEqual(expect.objectContaining({
          type: 'tool.completed', toolUseId: 'a-stale-write', isError: true,
        }))
        expect(aEvents).toContainEqual(expect.objectContaining({
          type: 'tool.completed', toolUseId: 'a-read-latest', isError: false,
        }))
        const rebased = scenario === 'disjoint-edit'
        expect(aResult).toMatchObject({ result: { status: 'completed', files: rebased ? [{ path }] : [] } })
        expect(aEvents.filter(event => event.type === 'tool.completed' && event.toolName === 'Write')).toHaveLength(rebased ? 2 : 1)
        expect(parseAppDesign(JSON.parse(readFileSync(path, 'utf8')))).toEqual(rebased ? merged : bDesign)
      } finally {
        releaseWrite()
        await Promise.allSettled([a?.dispose(), b?.dispose()])
        server.close()
      }
    },
  )

  it('completes tool loop, domain knowledge read, submit_result, symlink rejection, and zero JSONL persistence', async () => {
    const root = makeTempDir('e2e-main-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    const outsideDir = join(root, 'outside')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    mkdirSync(outsideDir, { recursive: true })

    writeFileSync(join(dkDir, 'README.md'), '# Robotics Spec\nSee `protocol.md` for frame rules.')
    writeFileSync(join(dkDir, 'protocol.md'), '# Frame Protocol\nUse magic header 0xAA55.')
    const secretPath = join(outsideDir, 'secret.txt')
    writeFileSync(secretPath, 'TOP_SECRET_OUTSIDE_FILE')
    createDirectoryLink(outsideDir, join(dkDir, 'escape'))

    const capturedRequests: Array<{ url: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }> = []
    let turnCall = 0

    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        const body = await readJsonBody(req)
        capturedRequests.push({ url: req.url, headers: req.headers, body })
        turnCall++
        if (turnCall === 1) {
          // 1st model call: read domain doc + attempt symlink escape + write workspace artifact
          sendAnthropicSseToolUse(res, [
            { id: 'tu_read_ok', name: 'Read', input: { file_path: join(dkDir, 'protocol.md') } },
            { id: 'tu_read_esc', name: 'Read', input: { file_path: join(dkDir, 'escape', 'secret.txt') } },
            { id: 'tu_write_ok', name: 'Write', input: { file_path: join(workspace, 'out.json'), content: '{"header":"0xAA55"}' } },
          ])
        } else if (turnCall === 2) {
          // 2nd model call: submit_result
          sendAnthropicSseToolUse(res, [
            {
              id: 'tu_submit',
              name: 'submit_result',
              input: { data: { header: '0xAA55' }, files: [{ path: 'out.json' }] },
            },
          ])
        } else {
          sendAnthropicSseText(res, 'All verified and submitted.')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      instructions: 'Always follow robotics spec.',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-secret-memory-only',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
        requestTimeoutMs: 30000,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const { runId } = await session.send({ text: 'Generate out.json following the domain protocol.' })
      const completed = await waitForEvent(events, (e) => e.type === 'run.completed', 20000)
      expect(completed.type).toBe('run.completed')

      // Verify sanitized outbound request
      expect(capturedRequests.length).toBeGreaterThanOrEqual(3)
      const firstReq = capturedRequests[0]!
      expect(firstReq.url).toMatch(/^\/anthropic\/v1\/messages/)
      expect(firstReq.headers['x-api-key']).toBe('sk-e2e-secret-memory-only')
      expect(firstReq.headers['authorization']).toBe('Bearer sk-e2e-secret-memory-only')
      expect(firstReq.body.model).toBe('deepseek-chat')
      expect(firstReq.body.max_tokens).toBeLessThanOrEqual(8192)
      expect(firstReq.body).not.toHaveProperty('thinking')
      expect(firstReq.body).not.toHaveProperty('session_id')

      const toolNames = ((firstReq.body.tools as Array<{ name: string }>) ?? []).map((t) => t.name).sort()
      expect(toolNames).toEqual([
        'AskUserQuestion',
        ...(process.platform === 'win32' ? [] : ['Bash']),
        'Edit',
        'Glob',
        'Grep',
        'Read',
        'Write',
        'submit_result',
      ])
      const bashTool = (firstReq.body.tools as Array<{ name: string; input_schema?: { properties?: Record<string, unknown> } }>).find(
        (t) => t.name === 'Bash',
      )
      if (process.platform !== 'win32') {
        expect(bashTool?.input_schema?.properties).not.toHaveProperty('run_in_background')
      }

      // Verify symlink escape was blocked and never leaked outside content
      const escapeCompleted = events.find(
        (e) => e.type === 'tool.completed' && e.toolUseId === 'tu_read_esc',
      )
      expect(escapeCompleted?.type === 'tool.completed' && escapeCompleted.isError).toBe(true)
      const secondReqStr = JSON.stringify(capturedRequests[1]!.body)
      expect(secondReqStr).not.toContain('TOP_SECRET_OUTSIDE_FILE')

      // Verify no approval prompt was triggered for workspace Write or dkDir Read
      expect(events.some((e) => e.type === 'interaction.requested')).toBe(false)

      // Verify RunResult
      if (completed.type === 'run.completed') {
        expect(completed.result.runId).toBe(runId)
        expect(completed.result.status).toBe('completed')
        expect(completed.result.text).toBe('All verified and submitted.')
        expect(completed.result.data).toEqual({ header: '0xAA55' })
        expect(completed.result.files).toHaveLength(1)
        expect(completed.result.files[0]!.name).toBe('out.json')
        expect(completed.result.referenceFiles).toHaveLength(1)
        expect(completed.result.referenceFiles[0]).toMatch(/protocol\.md$/)
      }

      // Verify no conversation journal or session artifacts were created under homeDir/.loom
      const allHomeFiles = listFilesRecursive(homeDir).map((f) => f.replaceAll('\\', '/'))
      expect(allHomeFiles.filter((f) => f.includes('/projects/') && f.endsWith('.jsonl'))).toEqual([])
      expect(allHomeFiles.filter((f) => f.includes('/agent-sdk/locks/') || f.includes('/agent-sdk/artifacts/'))).toEqual([])
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('fails closed when SSE stream closes after partial block without message_stop', async () => {
    const root = makeTempDir('e2e-sse-eof-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        await readJsonBody(req)
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        writeSseEvent(res, 'message_start', {
          type: 'message_start',
          message: {
            id: 'msg_trunc',
            type: 'message',
            role: 'assistant',
            content: [],
            model: 'deepseek-chat',
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 1 },
          },
        })
        writeSseEvent(res, 'content_block_start', {
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'text', text: '' },
        })
        writeSseEvent(res, 'content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Truncated half answer' },
        })
        writeSseEvent(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
        // Intentionally end HTTP stream cleanly WITHOUT message_delta / message_stop!
        res.end()
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-secret-eof',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
        requestTimeoutMs: 10000,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      await session.send({ text: 'Trigger premature SSE close' })
      const completed = await waitForEvent(events, (e) => e.type === 'run.completed', 20000)
      expect(completed.type).toBe('run.completed')
      if (completed.type === 'run.completed') {
        expect(completed.result.status).toBe('failed')
        expect(completed.result.error?.code).toBe('stream_interrupted')
      }
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it.each([true, false])('returns a business submission error, then corrects it or cancels the change (%s)', async (correct) => {
    const workspace = makeTempDir('e2e-submit-validation-')
    const correction = { mustVisit: { nodeId: 'record' } }
    const attempts: { runId: string; data: unknown }[] = []
    const requests: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      requests.push(await readJsonBody(req))
      if (requests.length === 1 || (correct && requests.length === 2)) {
        const data = requests.length === 1 ? { mustVisit: { viaNodeIds: ['record'] } } : correction
        sendAnthropicSseToolUse(res, [{ id: 'submit-' + requests.length, name: 'submit_result', input: { data } }])
      } else if (!correct && requests.length === 2) {
        sendAnthropicSseToolUse(res, [{ id: 'confirm-cancel', name: 'AskUserQuestion', input: { questions: [{
          header: '修改记录', question: '保留记录步骤，还是取消这次变更？',
          options: [{ label: '保留记录', description: '修复记录步骤' }, { label: '取消本次变更', description: '停止本轮修改' }],
        }] } }])
      } else {
        sendAnthropicSseText(res, correct ? '双图已提交。' : '已取消本次变更。')
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    let session: AgentSession | undefined
    let answer: Promise<unknown> | undefined
    try {
      session = await SessionOwner.create({
        workspaceRoot: workspace, persistence: 'disabled',
        model: { protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`,
          model: 'deepseek-chat', apiKey: 'sk-e2e-validation', maxContextTokens: 64000, maxOutputTokens: 8192 },
        validateSubmittedResult: ({ runId, data }) => {
          attempts.push({ runId, data })
          return attempts.length === 1 ? { ok: false, error: 'mustVisit.viaNodeIds 未定义，请改用 nodeId' } : { ok: true }
        },
        onEvent: (event) => {
          if (event.type === 'interaction.requested' && event.interaction.kind === 'question') {
            const { interactionId, questions } = event.interaction
            answer = session!.respond({ kind: 'question', interactionId, answers: { [questions[0].id]: '取消本次变更' } })
          }
        },
      }, { homeDir: workspace, runtimePath: HOST_RUNTIME })
      const result = await session.run({ text: '生成结构化巡检图' })
      await answer
      expect(result.status).toBe('completed')
      expect(result.data).toEqual(correct ? correction : undefined)
      expect(result.files).toEqual([])
      expect(attempts).toEqual([
        { runId: result.runId, data: { mustVisit: { viaNodeIds: ['record'] } } },
        ...(correct ? [{ runId: result.runId, data: correction }] : []),
      ])
      expect(JSON.stringify(requests[1]?.messages)).toContain('mustVisit.viaNodeIds 未定义')
      if (!correct) expect(result.text).toContain('已取消本次变更')
    } finally {
      await session?.dispose()
      server.close()
    }
  })

  it('cancels a run promptly while its submitted result validator is waiting', async () => {
    const workspace = makeTempDir('e2e-submit-cancel-')
    const server = createServer(async (req, res) => {
      await readJsonBody(req)
      sendAnthropicSseToolUse(res, [{ id: 'submit-cancel', name: 'submit_result', input: { data: { design: true } } }])
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    let session: AgentSession | undefined
    try {
      let entered!: (signal: AbortSignal) => void
      const validating = new Promise<AbortSignal>(resolve => { entered = resolve })
      session = await SessionOwner.create({
        workspaceRoot: workspace,
        persistence: 'disabled',
        model: { protocol: 'anthropic-messages', baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/anthropic`,
          model: 'deepseek-chat', apiKey: 'sk-e2e-validation', maxContextTokens: 64000, maxOutputTokens: 8192 },
        validateSubmittedResult: ({ signal }) => {
          entered(signal)
          return new Promise(resolve => {
            signal.addEventListener('abort', () => resolve({ ok: false, error: 'cancelled' }), { once: true })
          })
        },
        onEvent: () => {},
      }, { homeDir: workspace, runtimePath: HOST_RUNTIME, cancelSettleTimeoutMs: 2000 })
      const running = session.run({ text: '生成结构化巡检图' })
      const signal = await validating
      expect(await session.cancel()).toEqual({ confirmed: true })
      expect(signal.aborted).toBe(true)
      expect(await running).toMatchObject({ status: 'cancelled' })
    } finally {
      await session?.dispose()
      server.close()
    }
  })

  it('handles tool approval, AskUserQuestion, submit_result retry recovery, and race-free ready event', async () => {
    const root = makeTempDir('e2e-interact-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    writeFileSync(join(workspace, 'report.txt'), 'ok')
    const approvalFile = join(homeDir, 'approval.txt')
    writeFileSync(approvalFile, 'Outside the workspace')

    const capturedInteractiveRequests: Record<string, unknown>[] = []
    let turnCall = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedInteractiveRequests.push(await readJsonBody(req))
        turnCall++
        if (turnCall === 1) {
          sendAnthropicSseToolUse(res, [
            process.platform === 'win32'
              ? { id: 'tu_approval', name: 'Read', input: { file_path: approvalFile } }
              : { id: 'tu_approval', name: 'Bash', input: { command: 'node -e "process.stdout.write(\'ok\')"' } },
          ])
        } else if (turnCall === 2) {
          sendAnthropicSseToolUse(res, [
            {
              id: 'tu_ask',
              name: 'AskUserQuestion',
              input: {
                questions: [
                  {
                    question: 'Which report formats?',
                    header: 'Formats',
                    options: [
                      { label: 'JSON', description: 'Structured report' },
                      { label: 'Text', description: 'Readable report' },
                    ],
                    multiSelect: true,
                  },
                ],
              },
            },
          ])
        } else if (turnCall === 3) {
          // 1st submit_result intentionally fails because missing.txt does not exist
          sendAnthropicSseToolUse(res, [
            { id: 'tu_sub_fail', name: 'submit_result', input: { files: [{ path: 'missing.txt' }] } },
          ])
        } else if (turnCall === 4) {
          // 2nd submit_result recovers with existing file
          sendAnthropicSseToolUse(res, [
            { id: 'tu_sub_ok', name: 'submit_result', input: { data: { confirmed: true }, files: [{ path: 'report.txt' }] } },
          ])
        } else {
          sendAnthropicSseText(res, 'Interaction and recovery completed.')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    let assignedSession: AgentSession | undefined
    let readyCallbackSawAssignedSession = false

    assignedSession = await SessionOwner.create({
      workspaceRoot: workspace,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-interact',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => {
        events.push(ev)
        if (ev.type === 'session.state' && ev.state === 'ready') {
          readyCallbackSawAssignedSession = assignedSession !== undefined && assignedSession.getState().lifecycle === 'ready'
        }
      },
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      await assignedSession.send({ text: 'Run interactive workflow' })

      const approvalRequest = await waitForEvent(
        events,
        (e) => e.type === 'interaction.requested' && e.interaction.kind === 'approval',
        15000,
      )
      if (approvalRequest.type === 'interaction.requested') {
        const receipt = await assignedSession.respond({
          interactionId: approvalRequest.interaction.interactionId,
          kind: 'approval',
          decision: 'allow',
        })
        expect(receipt.status).toBe('applied')
      }

      const askReq = await waitForEvent(
        events,
        (e) => e.type === 'interaction.requested' && e.interaction.kind === 'question',
        15000,
      )
      if (askReq.type === 'interaction.requested' && askReq.interaction.kind === 'question') {
        const questionId = askReq.interaction.questions[0]!.id
        const receipt = await assignedSession.respond({
          interactionId: askReq.interaction.interactionId,
          kind: 'question',
          answers: { [questionId]: ['JSON', 'Text'] },
        })
        expect(receipt.status).toBe('applied')
      }

      const completed = await waitForEvent(events, (e) => e.type === 'run.completed', 20000)
      expect(readyCallbackSawAssignedSession).toBe(true)
      expect(JSON.stringify(capturedInteractiveRequests[2])).toContain('JSON, Text')
      expect(events.find(event => event.type === 'tool.completed' && event.toolUseId === 'tu_ask'))
        .toMatchObject({ isError: false })
      expect(completed.type).toBe('run.completed')
      if (completed.type === 'run.completed') {
        expect(completed.result.status).toBe('completed')
        expect(completed.result.data).toEqual({ confirmed: true })
        expect(completed.result.files.map((f) => f.name)).toEqual(['report.txt'])
      }
    } finally {
      await assignedSession.dispose()
      server.close()
    }
  })

  it('recovers once when model ends with empty end_turn after a domain knowledge Grep miss', async () => {
    const root = makeTempDir('e2e-empty-recover-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    writeFileSync(join(dkDir, 'README.md'), '# 机器人知识库\n包含通信协议文档。')
    writeFileSync(join(dkDir, 'protocol.md'), '---\ntitle: 帧格式规范\nkeywords: [帧头, 校验]\n---\n仅定义帧头。')

    const capturedBodies: Record<string, unknown>[] = []
    let callCount = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedBodies.push(await readJsonBody(req))
        callCount++
        if (callCount === 1) {
          // Even when step 1 emitted preamble text before calling Grep, an empty final response must still recover.
          sendAnthropicSseTextAndToolUse(res, '正在检索知识库。', [
            { id: 'tu_grep_miss', name: 'Grep', input: { pattern: 'NON_EXISTENT_SPEC_TOKEN_XYZ', path: dkDir } },
          ])
        } else if (callCount === 2) {
          sendAnthropicSseEmptyEndTurn(res, 'msg_empty_after_miss')
        } else {
          sendAnthropicSseText(res, '知识库中未查到该配置，以下基于通用知识提供参考。')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-empty-recover',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const result = await session.run({ text: '查询不存在的规范参数' })
      expect(result.status).toBe('completed')
      expect(result.text).toBe('知识库中未查到该配置，以下基于通用知识提供参考。')
      expect(callCount).toBe(3)
      expect(
        events.some(
          (e) => e.type === 'run.phase' && e.phase === 'recovering_output' && e.detail?.attempt === 1 && e.detail?.maxAttempts === 1,
        ),
      ).toBe(true)
      // Recovery prompt must be merged cleanly into the trailing user turn without injecting an empty assistant message.
      const thirdMessages = (capturedBodies[2]?.messages as Array<{ role: string }>) ?? []
      expect(thirdMessages.at(-1)?.role).toBe('user')
      expect(JSON.stringify(thirdMessages.at(-1))).toContain('without any visible text')
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('fails closed with stream_interrupted when empty response persists after recovery and keeps session healthy', async () => {
    const root = makeTempDir('e2e-empty-fail-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    let callCount = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        await readJsonBody(req)
        callCount++
        if (callCount === 1) {
          // Whitespace-only text block triggers recovery + tombstone discard
          sendAnthropicSseText(res, '   \n')
        } else if (callCount === 2) {
          // Thinking-only response after recovery exhausts budget and fails closed
          sendAnthropicSseThinkingOnlyEndTurn(res, 'Silent internal thought only.')
        } else {
          sendAnthropicSseText(res, 'Recovered cleanly on follow-up turn.')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-empty-fail',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const failed = await session.run({ text: 'Trigger persistent empty response' })
      expect(failed.status).toBe('failed')
      expect(failed.error?.code).toBe('stream_interrupted')
      expect(callCount).toBe(2)
      expect(events.some((e) => e.type === 'message.discarded' && e.reason === 'stream_retry')).toBe(true)

      // Next turn on the same session remains clean and succeeds without poisoned empty assistant messages.
      const followUp = await session.run({ text: 'Follow up question' })
      expect(followUp.status).toBe('completed')
      expect(followUp.text).toBe('Recovered cleanly on follow-up turn.')
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('exempts legitimate empty end_turn immediately following a valid submit_result batch', async () => {
    const root = makeTempDir('e2e-submit-empty-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })

    let callCount = 0
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        await readJsonBody(req)
        callCount++
        if (callCount === 1) {
          sendAnthropicSseToolUse(res, [
            { id: 'tu_submit_only', name: 'submit_result', input: { data: { kind: 'host-action.create-project' } } },
          ])
        } else {
          sendAnthropicSseEmptyEndTurn(res, 'msg_after_submit')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const events: AgentEvent[] = []
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-submit-empty',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: (ev) => events.push(ev),
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const result = await session.run({ text: 'Submit action only' })
      expect(result.status).toBe('completed')
      expect(result.data).toEqual({ kind: 'host-action.create-project' })
      expect(callCount).toBe(2)
      expect(events.some((e) => e.type === 'run.phase' && e.phase === 'recovering_output')).toBe(false)
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('injects domain knowledge reference into system prompt without duplicating in user messages across turns and respects strict mode', async () => {
    const root = makeTempDir('e2e-dk-system-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    writeFileSync(join(dkDir, 'README.md'), '# 领域总览\n初始版本 V1。')
    writeFileSync(
      join(dkDir, 'network.md'),
      '---\ntitle: 链路中断恢复\nsummary: 断网重连与心跳超时策略\nkeywords: [断网, 重连]\n---\n# 链路\n',
    )

    const capturedBodies: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedBodies.push(await readJsonBody(req))
        sendAnthropicSseText(res, `Turn ${capturedBodies.length} answered.`)
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      domainKnowledgeMode: 'strict',
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-chat',
        apiKey: 'sk-e2e-dk-sys',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const turn1 = await session.run({ text: '第一轮问题' })
      expect(turn1.status).toBe('completed')

      // Update disk content between turns and verify live refresh with O(1) system injection
      writeFileSync(join(dkDir, 'README.md'), '# 领域总览\n更新版本 V2。')
      const turn2 = await session.run({ text: '第二轮问题' })
      expect(turn2.status).toBe('completed')

      expect(capturedBodies).toHaveLength(2)
      const sys1 = JSON.stringify(capturedBodies[0]?.system ?? '')
      const sys2 = JSON.stringify(capturedBodies[1]?.system ?? '')
      const msg1 = JSON.stringify(capturedBodies[0]?.messages ?? [])
      const msg2 = JSON.stringify(capturedBodies[1]?.messages ?? [])

      expect(sys1).toContain('<domain_knowledge_reference>')
      expect(sys1).toContain('network.md | 链路中断恢复 — 断网重连与心跳超时策略 [断网, 重连]')
      expect(sys1).toContain('Miss handling (strict mode)')
      expect(sys1).toContain('初始版本 V1')
      expect(msg1).not.toContain('<domain_knowledge_reference>')

      expect(sys2).toContain('更新版本 V2')
      expect(sys2).not.toContain('初始版本 V1')
      expect(sys2.match(/<domain_knowledge_reference>/g)).toHaveLength(1)
      expect(msg2).not.toContain('<domain_knowledge_reference>')
    } finally {
      await session.dispose()
      server.close()
    }
  })

  it('preserves default temperature, places tail language policy after host instructions, and keeps language-preserving empty-response recovery', async () => {
    const root = makeTempDir('e2e-dp-lang-temp-')
    const workspace = join(root, 'workspace')
    const homeDir = join(root, 'home')
    const dkDir = join(root, 'domain-docs')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(homeDir, { recursive: true })
    mkdirSync(dkDir, { recursive: true })
    writeFileSync(join(dkDir, 'README.md'), '# 行业资料\n用于验证系统提示词顺序。')

    const capturedBodies: Record<string, unknown>[] = []
    const server = createServer(async (req, res) => {
      if (req.method === 'POST' && req.url?.startsWith('/anthropic/v1/messages')) {
        capturedBodies.push(await readJsonBody(req))
        if (capturedBodies.length === 1) {
          sendAnthropicSseEmptyEndTurn(res, 'msg_empty_lang')
        } else {
          sendAnthropicSseText(res, '好的，研发同事，已经为您处理完成。')
        }
        return
      }
      res.writeHead(404).end()
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address() as { port: number }
    const baseUrl = `http://127.0.0.1:${addr.port}/anthropic`

    const hostInstructions = '请始终使用简体中文回复，并称呼用户为研发同事。'
    const session = await SessionOwner.create({
      workspaceRoot: workspace,
      persistence: 'disabled',
      domainKnowledgeDir: dkDir,
      instructions: hostInstructions,
      model: {
        protocol: 'anthropic-messages',
        baseUrl,
        model: 'deepseek-flash',
        apiKey: 'sk-e2e-dp-lang',
        maxContextTokens: 64000,
        maxOutputTokens: 8192,
      },
      onEvent: () => {},
    }, { homeDir, runtimePath: HOST_RUNTIME })

    try {
      const result = await session.run({ text: '请帮我总结一下当前资料' })
      expect(result.status).toBe('completed')
      expect(result.text).toContain('已经为您处理完成')
      expect(capturedBodies).toHaveLength(2)

      for (const body of capturedBodies) {
        expect(body.temperature).toBe(1)
      }

      const systemBlocks = Array.isArray(capturedBodies[0]?.system)
        ? (capturedBodies[0]!.system as Array<{ text?: string }>).map((b) => b.text ?? '').join('\n\n')
        : String(capturedBodies[0]?.system ?? '')

      const dkIdx = systemBlocks.indexOf('## Local Domain Knowledge Policy')
      const hostIdx = systemBlocks.indexOf(hostInstructions)
      const langPolicyIdx = systemBlocks.indexOf('## Response Language Policy (Strict)')
      expect(dkIdx).toBeGreaterThanOrEqual(0)
      expect(hostIdx).toBeGreaterThan(dkIdx)
      expect(langPolicyIdx).toBeGreaterThan(hostIdx)

      const recoveryMessages = capturedBodies[1]?.messages as Array<{ role?: string; content?: unknown }>
      const lastMsgText = JSON.stringify(recoveryMessages[recoveryMessages.length - 1] ?? '')
      expect(lastMsgText).toContain('reply exclusively in Simplified Chinese')
      expect(lastMsgText).toContain('Do not respond in English')
    } finally {
      await session.dispose()
      server.close()
    }
  })
})

function listFilesRecursive(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...listFilesRecursive(p))
    } else {
      out.push(p)
    }
  }
  return out
}
