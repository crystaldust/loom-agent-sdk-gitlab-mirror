import { describe, expect, test } from 'bun:test'
import { legacyBaseModelUnsupportedDetail } from '../errorContract.js'

describe('legacyBaseModelUnsupportedDetail', () => {
  test.each([
    'VLLMException: model is not a multimodal model',
    'The model is not multimodal model',
    'This model does not support images.',
    "This model doesn't support image input",
    'Images are not supported by this model.',
    '当前模型不支持图片/多模态识别，请联系管理员',
  ])('识别明确的能力拒绝：%s', message => {
    expect(legacyBaseModelUnsupportedDetail(400, { error: { message } })).toBe(message)
    expect(legacyBaseModelUnsupportedDetail(422, { message })).toBe(message)
    expect(legacyBaseModelUnsupportedDetail(400, message)).toBe(message)
  })

  test.each([
    'Unsupported image format: image/tiff',
    'This model does not support image/png format',
    'This model does not support images larger than 20 MB',
    'This model does not support image inputs with these dimensions',
    'Image URL is invalid',
    'Image dimensions exceed the maximum supported size',
    'Invalid model parameter',
  ])('不扩大到媒体或参数错误：%s', message => {
    expect(legacyBaseModelUnsupportedDetail(400, { error: { message } })).toBeUndefined()
  })

  test('忽略未来附加字段，仅返回已验证的错误文案', () => {
    const message = 'not a multimodal model'
    expect(legacyBaseModelUnsupportedDetail(400, {
      error: { message, future: { arbitrary: true } }, futureField: 'ignored',
    })).toBe(message)
  })

  test.each([
    { body: null }, { body: [] }, { body: 42 }, { body: { error: null } },
    { body: { error: [] } }, { body: { error: { message: 42 } } },
    { body: { error: { detail: 'not a multimodal model' } } },
  ])('不猜测无效或未知响应形状：$body', ({ body }) => {
    expect(legacyBaseModelUnsupportedDetail(400, body)).toBeUndefined()
  })
})
