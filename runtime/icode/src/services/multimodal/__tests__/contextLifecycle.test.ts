import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { contentForResubmit, createUserMessage, textForResubmit } from '../../../utils/messages.js'
import { __setMultimodalSupportForTest, resetMultimodalCapabilityForTest } from '../capability.js'
import { messageHasRawImages } from '../imageOps.js'
import { resetMultimodalNoticesForTest } from '../notices.js'
import { prepareImagesForOutbound, restoreImagesForContext } from '../orchestrator.js'
import { getIsInteractive, setIsInteractive } from '../../../bootstrap/state.js'
import { drainSdkEvents } from '../../../utils/sdkEventQueue.js'
import { userMessageToMessageParam } from '../../api/claude.js'

let home: string
let previousConfig: string | undefined
let previousInteractive: boolean
const image = () => ({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'lifecycle-image' } })
const user = (...content: unknown[]) => createUserMessage({ content: content as never })

beforeEach(() => {
  previousInteractive = getIsInteractive()
  setIsInteractive(false)
  drainSdkEvents()
  previousConfig = process.env.LOOM_CONFIG_DIR
  home = mkdtempSync(join(tmpdir(), 'loom-image-lifecycle-'))
  process.env.LOOM_CONFIG_DIR = home
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
  __setMultimodalSupportForTest('supported')
})

afterEach(() => {
  drainSdkEvents()
  setIsInteractive(previousInteractive)
  if (previousConfig === undefined) delete process.env.LOOM_CONFIG_DIR
  else process.env.LOOM_CONFIG_DIR = previousConfig
  rmSync(home, { recursive: true, force: true })
  resetMultimodalCapabilityForTest()
  resetMultimodalNoticesForTest()
})

function failingParser(signal = new AbortController().signal) {
  let calls = 0
  return {
    get calls() { return calls },
    opts: {
      model: 'test-model', signal,
      deps: {
        query: (async () => {
          calls++
          return { type: 'assistant', message: { content: [{ type: 'text', text: '' }] } }
        }) as never,
      },
    },
  }
}

test('failed attachment is consumed once and later plain text makes no image request', async () => {
  const parser = failingParser()
  const failed = user({ type: 'text', text: '看图' }, image())
  expect(await prepareImagesForOutbound([failed], parser.opts)).toEqual({ abortTurn: true })
  const next = user({ type: 'text', text: '现在分析安装脚本' })
  expect(await prepareImagesForOutbound([failed, next], parser.opts)).toEqual({ abortTurn: false })
  expect(parser.calls).toBe(1)
  expect(messageHasRawImages(failed)).toBe(false)
  expect(failed.imageResubmitContent).toBeUndefined()
})

test('explicitly reattaching the same failed image gets a fresh attempt', async () => {
  const parser = failingParser()
  const first = user(image())
  expect(await prepareImagesForOutbound([first], parser.opts)).toEqual({ abortTurn: true })
  const retry = user(image())
  expect(await prepareImagesForOutbound([first, retry], parser.opts)).toEqual({ abortTurn: true })
  expect(parser.calls).toBe(2)
})

test('cancellation before parsing consumes pending attachments without an API request', async () => {
  const controller = new AbortController()
  controller.abort()
  const parser = failingParser(controller.signal)
  const message = user(image())
  expect(await prepareImagesForOutbound([message], parser.opts)).toEqual({ abortTurn: false })
  expect(parser.calls).toBe(0)
  expect(messageHasRawImages(message)).toBe(false)
  const next = failingParser()
  await prepareImagesForOutbound([message, user({ type: 'text', text: '继续文字' })], next.opts)
  expect(next.calls).toBe(0)
})

test.each(['before-parse', 'during-parse', 'failed'])('TUI %s keeps the original prompt available for explicit resubmit', async (outcome) => {
  setIsInteractive(true)
  const controller = new AbortController()
  const parser = failingParser(controller.signal)
  if (outcome === 'before-parse') controller.abort('user-cancel')
  if (outcome === 'during-parse') {
    parser.opts.deps.query = (async () => {
      controller.abort('user-cancel')
      throw new DOMException('cancelled', 'AbortError')
    }) as never
  }
  const message = user({ type: 'text', text: 'describe this image' }, image())
  await prepareImagesForOutbound([message], parser.opts)
  expect(messageHasRawImages(message)).toBe(false)
  expect(textForResubmit(message)).toEqual({ text: 'describe this image', mode: 'prompt' })
  expect(contentForResubmit(message)).toEqual([{ type: 'text', text: 'describe this image' }, image()])
  expect(JSON.stringify(userMessageToMessageParam(message, false, false))).not.toContain('lifecycle-image')
  const next = failingParser()
  await prepareImagesForOutbound([message, user({ type: 'text', text: 'plain text' })], next.opts)
  expect(next.calls).toBe(0)
  const retry = createUserMessage({ content: contentForResubmit(message) as never })
  expect(await prepareImagesForOutbound([retry], next.opts)).toEqual({ abortTurn: true })
  expect(next.calls).toBe(1)
})

test('TUI image-only cancellation restores the attachment without adding cancellation text', async () => {
  setIsInteractive(true)
  const controller = new AbortController()
  controller.abort('user-cancel')
  const message = user(image())
  await prepareImagesForOutbound([message], failingParser(controller.signal).opts)
  expect(textForResubmit(message)).toBeNull()
  expect(contentForResubmit(message)).toEqual([image()])
  expect(messageHasRawImages(message)).toBe(false)
})

test('failed tool image preserves the tool result pair and does not abort the user turn', async () => {
  const parser = failingParser()
  const result = user({ type: 'tool_result', tool_use_id: 'read-image-1', content: [{ type: 'text', text: 'Screenshot output' }, image()] })
  expect(await prepareImagesForOutbound([result], parser.opts)).toEqual({ abortTurn: false })
  const block = (result.message.content as any[])[0]
  expect(block.tool_use_id).toBe('read-image-1')
  expect(block.is_error).toBe(true)
  expect(block.content.some((item: any) => item.text === 'Screenshot output')).toBe(true)
  expect(messageHasRawImages(result)).toBe(false)
})

test('successful parsing emits a description bound to the source message', async () => {
  const message = user({ type: 'text', text: '看图' }, image())
  const parser = failingParser()
  parser.opts.deps.query = (async () => ({ type: 'assistant', message: { content: [{ type: 'text', text: 'Error EACCES' }] } })) as never
  expect(await prepareImagesForOutbound([message], parser.opts)).toEqual({ abortTurn: false })
  const event = drainSdkEvents().find((item: any) => item.subtype === 'image_context') as any
  expect(event?.sourceMessageId).toBe(message.uuid)
  expect(event?.status).toBe('parsed')
  expect(event?.text).toContain('Error EACCES')
})

test('restored images never invoke parsing when the success cache is missing', async () => {
  const restored = user({ type: 'text', text: '旧截图' }, image())
  restoreImagesForContext(restored)
  const parser = failingParser()
  expect(await prepareImagesForOutbound([restored, user({ type: 'text', text: '新问题' })], parser.opts)).toEqual({ abortTurn: false })
  expect(parser.calls).toBe(0)
  expect(messageHasRawImages(restored)).toBe(false)
})

test('failed history discards its image even when a successful cache exists for that image', async () => {
  const successful = user(image())
  const parser = failingParser()
  parser.opts.deps.query = (async () => ({ message: { content: [{ type: 'text', text: 'cached description' }] } })) as never
  await prepareImagesForOutbound([successful], parser.opts)
  const restored = user({ type: 'text', text: '保留文字' }, image())
  Object.assign(restored, { imageContext: { version: 1, status: 'failed', text: '' } })
  restoreImagesForContext(restored)
  expect(messageHasRawImages(restored)).toBe(false)
  expect(JSON.stringify(restored.message.content)).toContain('保留文字')
  expect(JSON.stringify(restored.message.content)).not.toContain('cached description')
  const failing = failingParser()
  await prepareImagesForOutbound([restored], failing.opts)
  expect(failing.calls).toBe(0)
})

test('parallel tool images keep their descriptions bound to their own tool results', async () => {
  const secondImage = image()
  secondImage.source.data = 'different-image'
  const message = user(
    { type: 'tool_result', tool_use_id: 'one', content: [image()] },
    { type: 'tool_result', tool_use_id: 'two', content: [secondImage] },
  )
  const parser = failingParser()
  let call = 0
  parser.opts.deps.query = (async () => ({ message: { content: [{ type: 'text', text: `description-${++call}` }] } })) as never
  await prepareImagesForOutbound([message], parser.opts)
  const blocks = message.message.content as any[]
  expect(JSON.stringify(blocks[0])).toContain('description-1')
  expect(JSON.stringify(blocks[0])).not.toContain('description-2')
  expect(JSON.stringify(blocks[1])).toContain('description-2')
  const events = drainSdkEvents().filter((item: any) => item.subtype === 'image_context') as any[]
  expect(events.map(e => e.toolUseId)).toEqual(['one', 'two'])
})
