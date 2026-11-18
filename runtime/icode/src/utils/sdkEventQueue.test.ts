import { describe, expect, test, beforeEach, afterEach } from 'bun:test'
import { enqueueSdkEvent, drainSdkEvents, drainSdkEventsForThread } from './sdkEventQueue.js'
import { runInThread } from '../bootstrap/threadContext.js'
import { getIsInteractive, setIsInteractive } from '../bootstrap/state.js'

// drainSdkEventsForThread 的 per-thread 语义：threadId=undefined 的 daemon 级事件
// （turn 外 MCP 重连/状态预取、启动期 LBS 调用等）不能被任意 thread 冒领。
describe('sdkEventQueue — drainSdkEventsForThread', () => {
  let prevInteractive: boolean
  beforeEach(() => {
    prevInteractive = getIsInteractive()
    setIsInteractive(false) // 非交互（headless/streaming）下 enqueue 才生效
    drainSdkEvents() // 清空任何残留
  })
  afterEach(() => {
    drainSdkEvents()
    setIsInteractive(prevInteractive)
  })

  const trace = (path: string) => ({
    type: 'kernel_trace' as const,
    trace_id: path,
    method: 'GET',
    url_host: 'h',
    url_path: path,
    latency_ms: 1,
    attempt: 1,
    started_at_ms: 0,
  })

  test('图片解析结果不能跨回合代际投递', () => {
    const event = { type: 'system' as const, subtype: 'image_context' as const, sourceMessageId: 'm', status: 'parsed' as const, text: 'description' }
    runInThread({ threadId: 'A', turnGeneration: 1 }, () => enqueueSdkEvent(event))
    runInThread({ threadId: 'B', turnGeneration: 1 }, () => enqueueSdkEvent(event))
    expect(drainSdkEventsForThread('A', 2)).toEqual([])
    expect(drainSdkEventsForThread('B', 1)).toHaveLength(1)
  })
  const taskNotification = (taskId: string) => ({
    type: 'system' as const,
    subtype: 'task_notification' as const,
    task_id: taskId,
    status: 'completed' as const,
    output_file: '',
    summary: taskId,
  })

  test('drain 只返回本 thread 事件，丢弃 orphan(threadId=undefined)，保留其他 thread 的', () => {
    enqueueSdkEvent(trace('/orphan')) // turn 外 → currentThreadId()=undefined
    runInThread({ threadId: 'A' }, () => enqueueSdkEvent(trace('/a')))
    runInThread({ threadId: 'B' }, () => enqueueSdkEvent(trace('/b')))

    const drainedA = drainSdkEventsForThread('A').map((e) => (e as { url_path: string }).url_path)
    expect(drainedA).toEqual(['/a'])

    // B 的事件未被 A 误取
    const drainedB = drainSdkEventsForThread('B').map((e) => (e as { url_path: string }).url_path)
    expect(drainedB).toEqual(['/b'])
  })

  test('orphan 事件被丢弃后不重复留存', () => {
    enqueueSdkEvent(trace('/orphan'))
    runInThread({ threadId: 'A' }, () => enqueueSdkEvent(trace('/a')))
    drainSdkEventsForThread('A')
    expect(drainSdkEventsForThread('A')).toEqual([])
    expect(drainSdkEventsForThread('B')).toEqual([])
  })

  test('orphan 事件洪峰不会从有界队列里驱逐 thread-bound 事件', () => {
    runInThread({ threadId: 'A' }, () => enqueueSdkEvent(trace('/a')))
    for (let i = 0; i < 1200; i++) {
      enqueueSdkEvent(trace(`/orphan-${i}`))
    }

    const drainedA = drainSdkEventsForThread('A').map((e) => (e as { url_path: string }).url_path)
    expect(drainedA).toEqual(['/a'])
  })

  test('drain 按 turnGeneration 过滤：只丢弃同 thread 旧 turn 的 kernel_trace，保留非 trace 事件和其他 thread', () => {
    runInThread({ threadId: 'A', turnGeneration: 1 }, () => enqueueSdkEvent(trace('/a-old')))
    runInThread({ threadId: 'A', turnGeneration: 1 }, () => enqueueSdkEvent(taskNotification('task-old')))
    runInThread({ threadId: 'A', turnGeneration: 2 }, () => enqueueSdkEvent(trace('/a-current')))
    runInThread({ threadId: 'B', turnGeneration: 1 }, () => enqueueSdkEvent(trace('/b')))

    const drainedA = drainSdkEventsForThread('A', 2)
    expect(drainedA.map((e) => e.type === 'kernel_trace' ? e.url_path : `${e.type}:${e.subtype}`)).toEqual([
      'system:task_notification',
      '/a-current',
    ])
    expect(drainSdkEventsForThread('A', 1)).toEqual([])

    const drainedB = drainSdkEventsForThread('B', 1).map((e) => (e as { url_path: string }).url_path)
    expect(drainedB).toEqual(['/b'])
  })
})
