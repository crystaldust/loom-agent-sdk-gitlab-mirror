import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { getIsInteractive, setIsInteractive } from '../../bootstrap/state.js'
import { runInThread } from '../../bootstrap/threadContext.js'
import { drainSdkEvents, drainSdkEventsForThread } from '../../utils/sdkEventQueue.js'
import { resetUserNoticeForTest, setTuiNoticeListener } from '../../utils/userNotice.js'
import { yieldRefusalResponse } from './refusal.js'

const originalInteractive = getIsInteractive()
beforeEach(() => { setIsInteractive(false); drainSdkEvents(); resetUserNoticeForTest() })
afterEach(() => { setIsInteractive(originalInteractive); drainSdkEvents(); resetUserNoticeForTest() })

describe('refusal presentation', () => {
  test.each(['sdk', 'repl_main_thread', 'repl_main_thread:simple'])('main query %s gets one terminal notice and one error', querySource => {
    const frames = [...yieldRefusalResponse('refusal', { querySource })]
    const notices = drainSdkEvents()
    expect(frames).toHaveLength(1)
    expect(notices).toHaveLength(1)
    expect(notices[0]).toMatchObject({
      type: 'system', subtype: 'error_notice', error_code: 'content_filter',
      severity: 'warning', terminal: true, retryable: false,
    })
    expect(notices[0]).not.toHaveProperty('suggested_action')
    expect(frames[0]).toMatchObject({
      type: 'assistant', isApiErrorMessage: true, error: 'invalid_request',
      message: { stop_reason: 'refusal' },
    })
    const text = (frames[0] as any).message.content[0].text
    expect(text).toContain((notices[0] as any).message)
    expect(text).not.toMatch(/tunnel_empty_stream|anthropic|claude|\/model/i)
  })

  test.each([
    { querySource: 'sdk', agentId: 'worker' },
    { querySource: 'agent:task' },
    { querySource: 'session_title' },
  ])('background query does not notify main UI: %j', options => {
    const frames = [...yieldRefusalResponse('refusal', options)]
    expect(frames).toHaveLength(1)
    expect(frames[0]).toMatchObject({ type: 'assistant', message: { stop_reason: 'refusal' } })
    expect(drainSdkEvents()).toEqual([])
  })

  test.each([null, 'end_turn', 'max_tokens', 'tool_use'] as const)('non-refusal %s is not changed', reason => {
    expect([...yieldRefusalResponse(reason, { querySource: 'sdk' })]).toEqual([])
  })

  test('notice is scoped to the daemon thread and generation', () => {
    runInThread({ threadId: 'filtered-thread', turnGeneration: 2 }, () => [...yieldRefusalResponse('refusal', { querySource: 'sdk' })])
    expect(drainSdkEventsForThread('other-thread', 2)).toEqual([])
    expect(drainSdkEventsForThread('filtered-thread', 2)).toMatchObject([{ error_code: 'content_filter', terminal: true }])
    expect(drainSdkEventsForThread('filtered-thread', 3)).toEqual([])
  })

  test('TUI receives its notice through the existing listener, not an undrained SDK frame', () => {
    setIsInteractive(true)
    const notices: unknown[] = []
    setTuiNoticeListener(frame => notices.push(frame))
    expect([...yieldRefusalResponse('refusal', { querySource: 'repl_main_thread' })]).toHaveLength(1)
    expect(notices).toMatchObject([{ error_code: 'content_filter', terminal: true }])
    expect(drainSdkEvents()).toEqual([])
  })
})
