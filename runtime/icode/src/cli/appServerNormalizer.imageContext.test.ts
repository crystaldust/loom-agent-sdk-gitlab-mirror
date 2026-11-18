import { expect, test } from 'bun:test'
import { AppServerNormalizer } from './appServerNormalizer.js'
import { validateServerEvent } from './appServerEventValidation.js'

test('图片解析终态可以通过 daemon typed 事件门禁', () => {
  const normalizer = new AppServerNormalizer({ tickMs: 0, emitSubactivity: () => {}, validateEvents: 'throw' })
  const data = { sourceMessageId: 'attempt', toolUseId: 'read-1', status: 'parsed', text: 'description' }
  const events = normalizer.process({ type: 'system', subtype: 'image_context', ...data })
  expect(events).toEqual([{ type: 'image_context', ...data }])
  expect(validateServerEvent(events[0])).toBeNull()
})
