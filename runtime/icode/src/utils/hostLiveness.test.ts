import { describe, expect, mock, test } from 'bun:test'
import { PassThrough } from 'stream'
import { watchHostLivenessReader } from './hostLiveness.js'

describe('watchHostLivenessReader', () => {
  test('EOF/close/error 竞争时只报告一次宿主丢失', () => {
    const reader = new PassThrough()
    const onLost = mock(() => {})
    const stop = watchHostLivenessReader(reader, onLost)

    reader.emit('end')
    reader.emit('close')
    reader.emit('error', new Error('pipe closed'))

    expect(onLost).toHaveBeenCalledTimes(1)
    stop()
  })

  test('主动停止 watcher 只移除监听，不报告宿主丢失', () => {
    const reader = new PassThrough()
    const onLost = mock(() => {})
    const stop = watchHostLivenessReader(reader, onLost)

    stop()
    reader.emit('end')
    reader.emit('close')

    expect(onLost).not.toHaveBeenCalled()
  })
})
