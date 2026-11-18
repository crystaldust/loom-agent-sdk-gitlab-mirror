import { describe, expect, it } from 'bun:test'

import {
  DEFAULT_STREAM_IDLE_TIMEOUT_MS,
  DEFAULT_STREAM_TTFB_TIMEOUT_MS,
  DEFAULT_STREAM_WATCHDOG_MAX_RETRIES,
  DEFAULT_TRANSPORT_DEFERRAL_BUDGET_MS,
  REMOTE_STREAM_TIMEOUT_MS,
  SERVER_ALIGNED_TIMEOUT_MS,
  SERVER_CHAIN_TOLERANCE_MS,
  TUNNEL_IDLE_TIMEOUT_MS,
  DEFAULT_STREAM_GATEWAY_MAX_RETRIES,
  DEFAULT_STREAM_EMPTY_MAX_RETRIES,
  DEFAULT_STREAM_REPETITION_MAX_RETRIES,
  GATEWAY_FAST_FAILURE_MS,
  getExplicitApiTimeoutMs,
  getStreamEmptyMaxRetries,
  getStreamRepetitionMaxRetries,
  getStreamGatewayMaxRetries,
  getStreamIdleTimeoutMs,
  getStreamWatchdogMaxRetries,
  getStreamingTtfbTimeoutMs,
  getTransportDeferralBudgetMs,
  pickStreamRetryBudget,
  isGenerationSignalEvent,
  isStreamTransportCheckEnabled,
  isStreamWatchdogEnabled,
  resolveIdleDeadline,
  clampDeferralToBudget,
  shouldRetryStreamAfterWatchdog,
  transportDeferralMs,
} from './streamGuards.js'

describe('server-aligned timeout constants', () => {
  // 跨仓耦合钉死（spec 2026-07-28-stream-timeout-server-alignment §2）：
  // 服务端链条容忍度 300s（adeworker httpx / stream_chunk_timeout / http.client），
  // 客户端窗口必须严格更大（+30s）保证服务端可解释超时先触发。
  it('client windows are strictly greater than the server chain tolerance', () => {
    expect(SERVER_CHAIN_TOLERANCE_MS).toBe(300_000)
    expect(SERVER_ALIGNED_TIMEOUT_MS).toBe(330_000)
    expect(SERVER_ALIGNED_TIMEOUT_MS).toBeGreaterThan(SERVER_CHAIN_TOLERANCE_MS)
  })

  it('TTFB and idle defaults both derive from the aligned constant', () => {
    // 显式字面量断言（非同义反复）：改任何一处默认值必须回到 spec 重新推导
    expect(DEFAULT_STREAM_TTFB_TIMEOUT_MS).toBe(330_000)
    expect(DEFAULT_STREAM_IDLE_TIMEOUT_MS).toBe(330_000)
  })

  it('层间排序：服务端 < 内核看门狗 < 隧道 idle（review 2026-07-28 同值赛跑修复）', () => {
    // 隧道 armIdle 结构性早于内核 resetStreamIdleTimer，同值时隧道恒先到期、
    // 绕过看门狗重发流式链路——必须严格大于
    expect(TUNNEL_IDLE_TIMEOUT_MS).toBe(360_000)
    expect(TUNNEL_IDLE_TIMEOUT_MS).toBeGreaterThan(SERVER_ALIGNED_TIMEOUT_MS)
  })

  it('remote（CCR）流式窗口收窄到容器 idle-kill（~5min）之下', () => {
    expect(REMOTE_STREAM_TIMEOUT_MS).toBe(120_000)
    expect(REMOTE_STREAM_TIMEOUT_MS).toBeLessThan(SERVER_CHAIN_TOLERANCE_MS)
  })
})

describe('getStreamIdleTimeoutMs', () => {
  it('defaults to 330s; remote (CCR) defaults to 120s', () => {
    expect(getStreamIdleTimeoutMs({})).toBe(DEFAULT_STREAM_IDLE_TIMEOUT_MS)
    expect(getStreamIdleTimeoutMs({ LOOM_REMOTE: '1' })).toBe(
      REMOTE_STREAM_TIMEOUT_MS,
    )
  })

  it('honors an explicit positive override (rollback escape hatch)', () => {
    expect(
      getStreamIdleTimeoutMs({ LOOM_STREAM_IDLE_TIMEOUT_MS: '90000' }),
    ).toBe(90_000)
  })

  it('rejects negatives / NaN / "0" — all fall back to the default', () => {
    // 旧裸 parseInt(...)|| 会让 "-1" 穿透成即时触发窗口（review 2026-07-28 CONFIRMED：
    // 每个流建立即被掐）；"0" 回落默认而非关闭（关闭走 LOOM_ENABLE_STREAM_WATCHDOG）
    for (const raw of ['-1', '-90000', 'abc', '0', '']) {
      expect(
        getStreamIdleTimeoutMs({ LOOM_STREAM_IDLE_TIMEOUT_MS: raw }),
      ).toBe(DEFAULT_STREAM_IDLE_TIMEOUT_MS)
    }
  })
})

describe('remote TTFB carve-out', () => {
  it('remote default drops to 120s; explicit envs still win', () => {
    expect(getStreamingTtfbTimeoutMs({ LOOM_REMOTE: '1' })).toBe(
      REMOTE_STREAM_TIMEOUT_MS,
    )
    expect(
      getStreamingTtfbTimeoutMs({
        LOOM_REMOTE: '1',
        API_STREAM_TTFB_TIMEOUT_MS: '200000',
      }),
    ).toBe(200_000)
  })
})

describe('isGenerationSignalEvent', () => {
  it('counts content blocks and message_delta as generation signals', () => {
    expect(isGenerationSignalEvent('content_block_start')).toBe(true)
    expect(isGenerationSignalEvent('content_block_delta')).toBe(true)
    expect(isGenerationSignalEvent('content_block_stop')).toBe(true)
    expect(isGenerationSignalEvent('message_delta')).toBe(true)
  })

  it('does NOT count message_start — gateways synthesize it before reading upstream', () => {
    // adeworker _stream_openai_to_anthropic 在读上游首行前就 yield 合成 message_start，
    // 拿它当信号会把「模型还没出字」误分型为 mid_stream
    expect(isGenerationSignalEvent('message_start')).toBe(false)
    expect(isGenerationSignalEvent('message_stop')).toBe(false)
    expect(isGenerationSignalEvent('ping')).toBe(false)
  })
})

describe('getExplicitApiTimeoutMs', () => {
  it('returns the value when set to a valid positive integer', () => {
    expect(getExplicitApiTimeoutMs({ API_TIMEOUT_MS: '300000' })).toBe(300_000)
  })

  it('returns undefined when unset or invalid', () => {
    expect(getExplicitApiTimeoutMs({})).toBeUndefined()
    expect(getExplicitApiTimeoutMs({ API_TIMEOUT_MS: 'abc' })).toBeUndefined()
    expect(getExplicitApiTimeoutMs({ API_TIMEOUT_MS: '-5' })).toBeUndefined()
    expect(getExplicitApiTimeoutMs({ API_TIMEOUT_MS: '0' })).toBeUndefined()
  })
})

describe('getStreamingTtfbTimeoutMs', () => {
  it('defaults to 330s (server-aligned) when no env is set', () => {
    expect(getStreamingTtfbTimeoutMs({})).toBe(DEFAULT_STREAM_TTFB_TIMEOUT_MS)
  })

  it('honors API_STREAM_TTFB_TIMEOUT_MS override', () => {
    expect(
      getStreamingTtfbTimeoutMs({ API_STREAM_TTFB_TIMEOUT_MS: '120000' }),
    ).toBe(120_000)
  })

  it('specific env wins over the general API_TIMEOUT_MS', () => {
    expect(
      getStreamingTtfbTimeoutMs({
        API_STREAM_TTFB_TIMEOUT_MS: '300000',
        API_TIMEOUT_MS: '60000',
      }),
    ).toBe(300_000)
  })

  it('explicit API_TIMEOUT_MS keeps working as the escape hatch (loosens TTFB too)', () => {
    expect(getStreamingTtfbTimeoutMs({ API_TIMEOUT_MS: '1800000' })).toBe(
      1_800_000,
    )
    expect(getStreamingTtfbTimeoutMs({ API_TIMEOUT_MS: '60000' })).toBe(60_000)
  })

  it('ignores garbage / non-positive values', () => {
    expect(
      getStreamingTtfbTimeoutMs({
        API_STREAM_TTFB_TIMEOUT_MS: 'abc',
        API_TIMEOUT_MS: '-5',
      }),
    ).toBe(DEFAULT_STREAM_TTFB_TIMEOUT_MS)
    expect(getStreamingTtfbTimeoutMs({ API_STREAM_TTFB_TIMEOUT_MS: '0' })).toBe(
      DEFAULT_STREAM_TTFB_TIMEOUT_MS,
    )
  })
})

describe('getStreamWatchdogMaxRetries', () => {
  it('defaults to 1 when env is unset (330s 窗口下每次重发代价变大，2026-07-28 spec §5.2)', () => {
    expect(getStreamWatchdogMaxRetries({})).toBe(
      DEFAULT_STREAM_WATCHDOG_MAX_RETRIES,
    )
    expect(DEFAULT_STREAM_WATCHDOG_MAX_RETRIES).toBe(1)
  })

  it('honors an explicit positive budget', () => {
    expect(
      getStreamWatchdogMaxRetries({ LOOM_STREAM_WATCHDOG_MAX_RETRIES: '5' }),
    ).toBe(5)
  })

  it('treats explicit 0 as "disabled", not as invalid', () => {
    // 0 is the escape hatch back to pre-2026-07-27 behavior (watchdog falls
    // straight back to non-streaming). It must NOT fall through to the default.
    expect(
      getStreamWatchdogMaxRetries({ LOOM_STREAM_WATCHDOG_MAX_RETRIES: '0' }),
    ).toBe(0)
  })

  it('falls back to the default on garbage / negative values', () => {
    for (const raw of ['abc', '-1', '']) {
      expect(
        getStreamWatchdogMaxRetries({
          LOOM_STREAM_WATCHDOG_MAX_RETRIES: raw,
        }),
      ).toBe(DEFAULT_STREAM_WATCHDOG_MAX_RETRIES)
    }
  })
})

describe('getStreamGatewayMaxRetries', () => {
  it('defaults to 3（重发失败只赔 ~600ms，与看门狗的一整个 330s 窗口不是一个量级）', () => {
    expect(getStreamGatewayMaxRetries({})).toBe(
      DEFAULT_STREAM_GATEWAY_MAX_RETRIES,
    )
    expect(DEFAULT_STREAM_GATEWAY_MAX_RETRIES).toBe(3)
  })

  it('honors an explicit positive budget', () => {
    expect(
      getStreamGatewayMaxRetries({ LOOM_STREAM_GATEWAY_MAX_RETRIES: '5' }),
    ).toBe(5)
  })

  it('treats explicit 0 as "disabled", not as invalid', () => {
    // 0 = 退回「gateway error 直落非流式」，与 watchdog 预算同款逃生口语义
    expect(
      getStreamGatewayMaxRetries({ LOOM_STREAM_GATEWAY_MAX_RETRIES: '0' }),
    ).toBe(0)
  })

  it('falls back to the default on garbage / negative values', () => {
    for (const raw of ['abc', '-1', '', '0.5']) {
      expect(
        getStreamGatewayMaxRetries({ LOOM_STREAM_GATEWAY_MAX_RETRIES: raw }),
      ).toBe(DEFAULT_STREAM_GATEWAY_MAX_RETRIES)
    }
  })

  it('未显式配置时继承 LOOM_STREAM_WATCHDOG_MAX_RETRIES=0 这个老逃生口', () => {
    // 拆预算前两类共用一本，该 env 设 0 同时关掉了 gateway 的重发。拆完若无条件用
    // 默认 3，等于把用户显式关掉的重发悄悄放开——逃生口不得被重构静默失效。
    expect(
      getStreamGatewayMaxRetries({ LOOM_STREAM_WATCHDOG_MAX_RETRIES: '0' }),
    ).toBe(0)
    // 显式配置新变量时以它为准（含显式打开）
    expect(
      getStreamGatewayMaxRetries({
        LOOM_STREAM_WATCHDOG_MAX_RETRIES: '0',
        LOOM_STREAM_GATEWAY_MAX_RETRIES: '2',
      }),
    ).toBe(2)
    // 老变量非 0 / 畸形值不影响新默认
    for (const raw of ['1', 'abc', '-1']) {
      expect(
        getStreamGatewayMaxRetries({ LOOM_STREAM_WATCHDOG_MAX_RETRIES: raw }),
      ).toBe(DEFAULT_STREAM_GATEWAY_MAX_RETRIES)
    }
  })
})

describe('getStreamEmptyMaxRetries', () => {
  it('默认 1，显式值 / 显式 0 / 畸形值口径与另两本一致', () => {
    expect(getStreamEmptyMaxRetries({})).toBe(DEFAULT_STREAM_EMPTY_MAX_RETRIES)
    expect(getStreamEmptyMaxRetries({ LOOM_STREAM_EMPTY_MAX_RETRIES: '2' })).toBe(2)
    expect(getStreamEmptyMaxRetries({ LOOM_STREAM_EMPTY_MAX_RETRIES: '0' })).toBe(0)
    for (const raw of ['abc', '-1', '', '0.5']) {
      expect(getStreamEmptyMaxRetries({ LOOM_STREAM_EMPTY_MAX_RETRIES: raw })).toBe(
        DEFAULT_STREAM_EMPTY_MAX_RETRIES,
      )
    }
  })

  it('未显式配置时继承 LOOM_STREAM_WATCHDOG_MAX_RETRIES=0 这个老逃生口', () => {
    // 老 env 的文档语义是「关掉重发、直落非流式回落」。不继承的话，设 0 的用户会既拿不到
    // 重发、又被 claude.ts 的 empty 出口挡掉回落 —— 逃生口被改得比默认更激进。
    expect(getStreamEmptyMaxRetries({ LOOM_STREAM_WATCHDOG_MAX_RETRIES: '0' })).toBe(0)
    expect(
      getStreamEmptyMaxRetries({
        LOOM_STREAM_WATCHDOG_MAX_RETRIES: '0',
        LOOM_STREAM_EMPTY_MAX_RETRIES: '1',
      }),
    ).toBe(1)
  })
})

describe('getStreamRepetitionMaxRetries', () => {
  it('默认 1，显式值 / 显式 0 / 畸形值口径与其余预算一致', () => {
    expect(getStreamRepetitionMaxRetries({})).toBe(
      DEFAULT_STREAM_REPETITION_MAX_RETRIES,
    )
    expect(
      getStreamRepetitionMaxRetries({ LOOM_STREAM_REPETITION_MAX_RETRIES: '2' }),
    ).toBe(2)
    expect(
      getStreamRepetitionMaxRetries({ LOOM_STREAM_REPETITION_MAX_RETRIES: '0' }),
    ).toBe(0)
    for (const raw of ['abc', '-1', '', '0.5']) {
      expect(
        getStreamRepetitionMaxRetries({
          LOOM_STREAM_REPETITION_MAX_RETRIES: raw,
        }),
      ).toBe(DEFAULT_STREAM_REPETITION_MAX_RETRIES)
    }
  })

  it('未显式配置时继承 LOOM_STREAM_WATCHDOG_MAX_RETRIES=0 逃生口', () => {
    expect(
      getStreamRepetitionMaxRetries({ LOOM_STREAM_WATCHDOG_MAX_RETRIES: '0' }),
    ).toBe(0)
    expect(
      getStreamRepetitionMaxRetries({
        LOOM_STREAM_WATCHDOG_MAX_RETRIES: '0',
        LOOM_STREAM_REPETITION_MAX_RETRIES: '1',
      }),
    ).toBe(1)
  })
})

describe('pickStreamRetryBudget', () => {
  const budgets = {
    watchdogRetriesLeft: 1,
    gatewayRetriesLeft: 3,
    emptyRetriesLeft: 1,
    repetitionRetriesLeft: 1,
    elapsedMs: 600,
  }

  it('快速失败的 gateway 错误走 gateway 预算', () => {
    expect(
      pickStreamRetryBudget({
        ...budgets,
        streamIdleAborted: false,
        streamGatewayError: true,
      }),
    ).toEqual({ kind: 'gateway', retriesLeft: 3 })
  })

  it('慢失败的 gateway 错误（upstream_timeout 形态）改走 watchdog 预算', () => {
    // 服务端 -32051 的 reason 有 gateway_unreachable（现场实测 455~833ms 返回）与
    // upstream_timeout（上游熬满服务端 ~300s 容忍度才判负）两类。后者重发 3 次
    // = 再等三个完整超时窗口，与 gateway 预算「最坏多花 ~2.4s」的成本假设正相反。
    expect(
      pickStreamRetryBudget({
        ...budgets,
        elapsedMs: GATEWAY_FAST_FAILURE_MS + 1,
        streamIdleAborted: false,
        streamGatewayError: true,
      }),
    ).toEqual({ kind: 'watchdog', retriesLeft: 1 })
  })

  it('耗时不可知时按贵的那类算（fail-closed，不给未知开廉价预算）', () => {
    for (const elapsedMs of [undefined, NaN, Infinity]) {
      expect(
        pickStreamRetryBudget({
          ...budgets,
          elapsedMs: elapsedMs as number,
          streamIdleAborted: false,
          streamGatewayError: true,
        }),
      ).toEqual({ kind: 'watchdog', retriesLeft: 1 })
    }
  })

  it('看门狗 / 截断走 watchdog 预算', () => {
    expect(
      pickStreamRetryBudget({ ...budgets, streamIdleAborted: true }),
    ).toEqual({ kind: 'watchdog', retriesLeft: 1 })
    expect(
      pickStreamRetryBudget({
        ...budgets,
        streamIdleAborted: false,
        streamTruncated: true,
      }),
    ).toEqual({ kind: 'watchdog', retriesLeft: 1 })
  })

  it('两类同时命中时按贵的那类算（fail-safe：别用廉价预算买昂贵重发）', () => {
    expect(
      pickStreamRetryBudget({
        ...budgets,
        streamIdleAborted: true,
        streamGatewayError: true,
      }),
    ).toEqual({ kind: 'watchdog', retriesLeft: 1 })
  })

  it('零内容失败走自己那本预算（既不借 gateway 的 3 次，也不烧 watchdog 的名额）', () => {
    // elapsedMs 取现场 t-7 的 15761ms —— 远低于 GATEWAY_FAST_FAILURE_MS。接进 gatewayOnly
    // 会拿到 3 次廉价预算（现场证据是同一份上下文重发必然再失败，赔三遍无期望收益）；
    // 借 watchdog 那本则是 acdbaa21 形态：廉价快失败烧掉停推类失败的唯一保险丝。
    expect(
      pickStreamRetryBudget({
        ...budgets,
        elapsedMs: 15_761,
        streamIdleAborted: false,
        streamTruncated: false,
        streamGatewayError: false,
        streamEmptyStream: true,
      }),
    ).toEqual({ kind: 'empty', retriesLeft: 1 })
  })

  it('零内容与昂贵失败同时命中时按贵的算（fail-safe，与 gateway 同款）', () => {
    for (const expensive of [
      { streamIdleAborted: true, streamTruncated: false },
      { streamIdleAborted: false, streamTruncated: true },
    ]) {
      expect(
        pickStreamRetryBudget({
          ...budgets,
          ...expensive,
          streamGatewayError: false,
          streamEmptyStream: true,
        }),
      ).toEqual({ kind: 'watchdog', retriesLeft: 1 })
    }
  })

  it('emptyRetriesLeft 缺省（老调用点）时按 0 算，fail-closed 不重发', () => {
    const { emptyRetriesLeft: _drop, ...noEmptyBudget } = budgets
    expect(
      pickStreamRetryBudget({
        ...noEmptyBudget,
        streamIdleAborted: false,
        streamTruncated: false,
        streamGatewayError: false,
        streamEmptyStream: true,
      }),
    ).toEqual({ kind: 'empty', retriesLeft: 0 })
  })

  it('流式重复死循环走自己那本 repetition 预算', () => {
    expect(
      pickStreamRetryBudget({
        ...budgets,
        elapsedMs: 2_500,
        streamIdleAborted: false,
        streamTruncated: false,
        streamGatewayError: false,
        streamEmptyStream: false,
        streamRepetition: true,
      }),
    ).toEqual({ kind: 'repetition', retriesLeft: 1 })
  })

  it('repetitionRetriesLeft 缺省时按 0 算，fail-closed 不重发', () => {
    const { repetitionRetriesLeft: _drop, ...noRepBudget } = budgets
    expect(
      pickStreamRetryBudget({
        ...noRepBudget,
        streamIdleAborted: false,
        streamRepetition: true,
      }),
    ).toEqual({ kind: 'repetition', retriesLeft: 0 })
  })

  it('都没命中时落 watchdog 预算（调用点随后被 shouldRetry 判 false，不重发）', () => {
    expect(
      pickStreamRetryBudget({ ...budgets, streamIdleAborted: false }),
    ).toEqual({ kind: 'watchdog', retriesLeft: 1 })
  })
})

describe('两类预算互不相扣（2026-08-01 会话 acdbaa21 事故序列）', () => {
  // 现场：一次 gateway error 用掉唯一的 watchdog 名额 → 重发出去的那条流随后 330s 零帧，
  // 看门狗触发时预算已是 0 → 直落非流式 → 330s 超时 + 297s 重试 = 629s 白等。
  it('gateway 重发只扣 gateway 预算，随后的看门狗停推仍买得到一次流式重发', () => {
    let watchdogLeft = getStreamWatchdogMaxRetries({})
    let gatewayLeft = getStreamGatewayMaxRetries({})

    // ① gateway error：走 gateway 预算，重发
    const first = pickStreamRetryBudget({
      streamIdleAborted: false,
      streamGatewayError: true,
      elapsedMs: 605, // 现场实测：gateway_unreachable 605ms 就返回
      watchdogRetriesLeft: watchdogLeft,
      gatewayRetriesLeft: gatewayLeft,
    })
    expect(
      shouldRetryStreamAfterWatchdog({
        streamIdleAborted: false,
        streamGatewayError: true,
        retriesLeft: first.retriesLeft,
        signalAborted: false,
      }),
    ).toBe(true)
    if (first.kind === 'gateway') gatewayLeft -= 1
    else watchdogLeft -= 1

    // ② 重发出去的流停推 → 看门狗：预算必须还在（此前的缺陷正是这里已被扣成 0）
    expect(watchdogLeft).toBe(1)
    const second = pickStreamRetryBudget({
      streamIdleAborted: true,
      elapsedMs: 330_000,
      watchdogRetriesLeft: watchdogLeft,
      gatewayRetriesLeft: gatewayLeft,
    })
    expect(
      shouldRetryStreamAfterWatchdog({
        streamIdleAborted: true,
        retriesLeft: second.retriesLeft,
        signalAborted: false,
      }),
    ).toBe(true)
  })
})

describe('shouldRetryStreamAfterWatchdog', () => {
  const base = {
    streamIdleAborted: true,
    retriesLeft: 2,
    signalAborted: false,
  }

  it('retries when the watchdog fired, budget is left, and the user did not cancel', () => {
    expect(shouldRetryStreamAfterWatchdog(base)).toBe(true)
    expect(shouldRetryStreamAfterWatchdog({ ...base, retriesLeft: 1 })).toBe(
      true,
    )
  })

  it('does not retry for non-watchdog stream failures', () => {
    // Zero-events and 404-on-create keep the non-streaming fallback: they are
    // not "server stopped mid-push", so re-sending the stream buys nothing.
    expect(
      shouldRetryStreamAfterWatchdog({ ...base, streamIdleAborted: false }),
    ).toBe(false)
  })

  it('retries for tunnel truncation too (同一失败类：服务端半途停推且不发结束帧)', () => {
    // 截断走流式重发而非非流式回落——后者必须等完整生成才有首字节，正是 07-27 判定要避开的路径
    expect(
      shouldRetryStreamAfterWatchdog({
        ...base,
        streamIdleAborted: false,
        streamTruncated: true,
      }),
    ).toBe(true)
  })

  it('truncation 同样受预算与用户 abort 约束（不绕过另外两条判据）', () => {
    const truncated = { ...base, streamIdleAborted: false, streamTruncated: true }
    expect(
      shouldRetryStreamAfterWatchdog({ ...truncated, retriesLeft: 0 }),
    ).toBe(false)
    expect(
      shouldRetryStreamAfterWatchdog({ ...truncated, signalAborted: true }),
    ).toBe(false)
  })

  it('retries for tunnel gateway errors too (-32051：同一失败类，服务端瞬态故障)', () => {
    // 2026-08-01：gateway error 此前落进 fallbackCause='other' → 回落非流式 → 首字节要等
    // 完整生成（实测 529s）而窗口只有 330s ⇒ 必然超时。现场 4 次里 3 次重发流式即恢复。
    expect(
      shouldRetryStreamAfterWatchdog({
        ...base,
        streamIdleAborted: false,
        streamGatewayError: true,
      }),
    ).toBe(true)
  })

  it('gateway error 同样受预算与用户 abort 约束（不绕过另外两条判据）', () => {
    const gateway = { ...base, streamIdleAborted: false, streamGatewayError: true }
    expect(shouldRetryStreamAfterWatchdog({ ...gateway, retriesLeft: 0 })).toBe(
      false,
    )
    expect(
      shouldRetryStreamAfterWatchdog({ ...gateway, signalAborted: true }),
    ).toBe(false)
  })

  it('retries for empty streams too (2026-08-06：服务端干净收口但零内容帧)', () => {
    // 此前落进 fallbackCause='other' → 回落非流式 → 3 次各约 70s 无响应，每轮白等 3.5~4 分钟。
    // 重发只买一次「这次是不是瞬态」的判据（预算见下一条），但绝不该是非流式。
    expect(
      shouldRetryStreamAfterWatchdog({
        ...base,
        streamIdleAborted: false,
        streamEmptyStream: true,
      }),
    ).toBe(true)
  })

  it('empty stream 同样受预算与用户 abort 约束（不绕过另外两条判据）', () => {
    const empty = { ...base, streamIdleAborted: false, streamEmptyStream: true }
    expect(shouldRetryStreamAfterWatchdog({ ...empty, retriesLeft: 0 })).toBe(
      false,
    )
    expect(
      shouldRetryStreamAfterWatchdog({ ...empty, signalAborted: true }),
    ).toBe(false)
  })

  it('retries for stream repetition too (2026-10-19：流式输出重复死循环被实时掐断)', () => {
    const rep = { ...base, streamIdleAborted: false, streamRepetition: true }
    expect(shouldRetryStreamAfterWatchdog(rep)).toBe(true)
    expect(shouldRetryStreamAfterWatchdog({ ...rep, retriesLeft: 0 })).toBe(
      false,
    )
    expect(
      shouldRetryStreamAfterWatchdog({ ...rep, signalAborted: true }),
    ).toBe(false)
  })

  it('does not retry once the budget is exhausted', () => {
    expect(shouldRetryStreamAfterWatchdog({ ...base, retriesLeft: 0 })).toBe(
      false,
    )
  })

  it('does not resurrect a turn the user just cancelled', () => {
    expect(
      shouldRetryStreamAfterWatchdog({ ...base, signalAborted: true }),
    ).toBe(false)
  })

  it('budget 0 reproduces the pre-2026-07-27 behavior for every input', () => {
    for (const signalAborted of [false, true]) {
      expect(
        shouldRetryStreamAfterWatchdog({
          streamIdleAborted: true,
          retriesLeft: getStreamWatchdogMaxRetries({
            LOOM_STREAM_WATCHDOG_MAX_RETRIES: '0',
          }),
          signalAborted,
        }),
      ).toBe(false)
    }
  })
})

describe('transportDeferralMs', () => {
  const WINDOW = 330_000
  const NOW = 1_000_000_000

  it('returns null when no transport activity was ever recorded (non-tunnel path)', () => {
    // undefined = SSE 直连 / 回退 inner / 非流式——看门狗行为必须逐字节保持现状
    expect(transportDeferralMs(undefined, NOW, WINDOW)).toBeNull()
  })

  it('returns the remaining silence budget when activity is within the window', () => {
    expect(transportDeferralMs(NOW - 100_000, NOW, WINDOW)).toBe(230_000)
    expect(transportDeferralMs(NOW - 1, NOW, WINDOW)).toBe(WINDOW - 1)
  })

  it('returns null at exactly the window boundary and beyond (real timeout fires)', () => {
    // 恰好等窗必须判超时：deadline 恒为 lastAt+window，不允许「等窗再赏一个窗」
    expect(transportDeferralMs(NOW - WINDOW, NOW, WINDOW)).toBeNull()
    expect(transportDeferralMs(NOW - WINDOW - 1, NOW, WINDOW)).toBeNull()
  })

  it('clamps to the window on clock rewind (lastAt in the future)', () => {
    // 时钟回拨让 silentMs 为负 → 剩余量会超窗，clamp 保证单次顺延有界
    expect(transportDeferralMs(NOW + 999_999, NOW, WINDOW)).toBe(WINDOW)
  })

  it('works with the warning half-window too (both timers share the helper)', () => {
    const HALF = WINDOW / 2
    expect(transportDeferralMs(NOW - 100_000, NOW, HALF)).toBe(65_000)
    expect(transportDeferralMs(NOW - HALF, NOW, HALF)).toBeNull()
  })

  it('不变式 1：lastAt 不再更新时重臂回路有限步收敛到真超时（重臂不续命）', () => {
    // 模拟 claude.ts onIdleExpiry 的重臂回路：保活停发后 lastAt 冻结，
    // 每次到期按剩余量重臂，最终必须在 lastAt+WINDOW 恰好判超时
    const lastAt = NOW
    let clock = NOW + 50_000 // 首次到期检查时刻（任意窗口内时刻）
    let steps = 0
    for (;;) {
      const defer = transportDeferralMs(lastAt, clock, WINDOW)
      if (defer === null) break
      clock += defer
      steps++
      expect(steps).toBeLessThan(10) // 有限步收敛，不允许震荡
    }
    expect(clock).toBe(lastAt + WINDOW) // deadline 恒为 lastAt+window，总顺延有界
  })
})

// ---- 顺延总预算（spec 2026-07-31-stream-keepalive-deferral-budget-design §2.3）----

describe('getTransportDeferralBudgetMs', () => {
  it('默认 20min（显式字面量：改默认值必须回 spec 重新推导）', () => {
    expect(DEFAULT_TRANSPORT_DEFERRAL_BUDGET_MS).toBe(1_200_000)
    expect(getTransportDeferralBudgetMs({})).toBe(
      DEFAULT_TRANSPORT_DEFERRAL_BUDGET_MS,
    )
  })

  it('env 覆盖为正数生效', () => {
    expect(
      getTransportDeferralBudgetMs({
        LOOM_STREAM_TRANSPORT_DEFERRAL_BUDGET_MS: '60000',
      }),
    ).toBe(60_000)
  })

  it('"0" = 不设限（免发版逃生口，回到 2026-07-29 无预算行为）', () => {
    expect(
      getTransportDeferralBudgetMs({
        LOOM_STREAM_TRANSPORT_DEFERRAL_BUDGET_MS: '0',
      }),
    ).toBe(0)
  })

  it('负数 / NaN / 空串回落默认（不得穿透成即时耗尽）', () => {
    for (const raw of ['-1', 'abc', '', ' ']) {
      expect(
        getTransportDeferralBudgetMs({
          LOOM_STREAM_TRANSPORT_DEFERRAL_BUDGET_MS: raw,
        }),
      ).toBe(DEFAULT_TRANSPORT_DEFERRAL_BUDGET_MS)
    }
  })
})

describe('clampDeferralToBudget', () => {
  const NOW = 1_000_000_000
  const BUDGET = 1_200_000
  const WINDOW = 330_000

  it('剩余预算充足 → 原样返回重臂量', () => {
    expect(clampDeferralToBudget(WINDOW, NOW - 1, NOW, BUDGET)).toBe(WINDOW)
  })

  it('剩余预算小于重臂量 → 钳到剩余（codex R1 P1：否则超时落在预算+一个窗口处）', () => {
    // 内容静默已 1_000_000ms，剩 200_000ms < 330_000ms 的窗口
    expect(clampDeferralToBudget(WINDOW, NOW - 1_000_000, NOW, BUDGET)).toBe(
      200_000,
    )
  })

  it('恰好耗尽 / 已超 → null（边界闭区间，与 transportDeferralMs 的 >= 同口径）', () => {
    expect(clampDeferralToBudget(WINDOW, NOW - BUDGET, NOW, BUDGET)).toBeNull()
    expect(
      clampDeferralToBudget(WINDOW, NOW - BUDGET - 1, NOW, BUDGET),
    ).toBeNull()
  })

  it('budget <= 0 表示不设限，任意静默都原样返回', () => {
    expect(clampDeferralToBudget(WINDOW, NOW - 10_000_000, NOW, 0)).toBe(WINDOW)
    expect(clampDeferralToBudget(WINDOW, NOW - 10_000_000, NOW, -1)).toBe(
      WINDOW,
    )
  })

  it('不变式 1：纯保活流的真超时恒收敛在 lastContentAt + budget，不多顺延一个窗口', () => {
    // 服务端持续发保活帧（lastFrameAt 一直更新）但零内容（lastContentAt 冻结）：
    // 顺延判据恒可重臂，预算必须精确终止回路——钳制前这里会收敛到 BUDGET + WINDOW
    const lastContentAt = NOW
    let clock = NOW
    let deferrals = 0
    for (;;) {
      // 保活帧恰在每次到期前到达 ⇒ transportDeferralMs 恒返回满窗
      const defer = clampDeferralToBudget(WINDOW, lastContentAt, clock, BUDGET)
      if (defer === null) break
      clock += defer
      deferrals++
      expect(deferrals).toBeLessThan(20)
    }
    expect(clock - lastContentAt).toBe(BUDGET) // 精确等于，不是 >=
  })

  it('窗口远大于预算（LOOM_STREAM_IDLE_TIMEOUT_MS=1h）时预算仍然封顶', () => {
    const HOUR = 3_600_000
    const lastContentAt = NOW
    let clock = NOW
    for (;;) {
      const defer = clampDeferralToBudget(HOUR, lastContentAt, clock, BUDGET)
      if (defer === null) break
      clock += defer
    }
    // 钳制前：首次重臂就是 1h，纯保活流挂满 1h 才超时（预算形同虚设）
    expect(clock - lastContentAt).toBe(BUDGET)
  })
})

describe('isStreamTransportCheckEnabled', () => {
  it('is enabled by default (env unset)', () => {
    expect(isStreamTransportCheckEnabled({})).toBe(true)
  })

  it('stays enabled for opt-in style values and empty string', () => {
    expect(isStreamTransportCheckEnabled({ LOOM_ENABLE_STREAM_TRANSPORT_CHECK: '1' })).toBe(true)
    expect(isStreamTransportCheckEnabled({ LOOM_ENABLE_STREAM_TRANSPORT_CHECK: 'true' })).toBe(true)
    expect(isStreamTransportCheckEnabled({ LOOM_ENABLE_STREAM_TRANSPORT_CHECK: '' })).toBe(true)
  })

  it('disables on explicit falsy values only (rollback escape hatch)', () => {
    expect(isStreamTransportCheckEnabled({ LOOM_ENABLE_STREAM_TRANSPORT_CHECK: '0' })).toBe(false)
    expect(isStreamTransportCheckEnabled({ LOOM_ENABLE_STREAM_TRANSPORT_CHECK: 'false' })).toBe(false)
    expect(isStreamTransportCheckEnabled({ LOOM_ENABLE_STREAM_TRANSPORT_CHECK: 'no' })).toBe(false)
    expect(isStreamTransportCheckEnabled({ LOOM_ENABLE_STREAM_TRANSPORT_CHECK: 'off' })).toBe(false)
  })
})

describe('isStreamWatchdogEnabled', () => {
  it('is enabled by default (env unset)', () => {
    expect(isStreamWatchdogEnabled({})).toBe(true)
  })

  it('stays enabled for legacy opt-in values', () => {
    expect(isStreamWatchdogEnabled({ LOOM_ENABLE_STREAM_WATCHDOG: '1' })).toBe(true)
    expect(isStreamWatchdogEnabled({ LOOM_ENABLE_STREAM_WATCHDOG: 'true' })).toBe(true)
  })

  it('disables on explicit falsy values only', () => {
    expect(isStreamWatchdogEnabled({ LOOM_ENABLE_STREAM_WATCHDOG: '0' })).toBe(false)
    expect(isStreamWatchdogEnabled({ LOOM_ENABLE_STREAM_WATCHDOG: 'false' })).toBe(false)
    expect(isStreamWatchdogEnabled({ LOOM_ENABLE_STREAM_WATCHDOG: 'off' })).toBe(false)
    // empty string is "defined but not falsy keyword" → stays enabled
    expect(isStreamWatchdogEnabled({ LOOM_ENABLE_STREAM_WATCHDOG: '' })).toBe(true)
  })
})

// ---- 空闲 deadline SSOT：两个 arm 点共用（同一式子写两遍已翻车两次，codex R2 P1 / R4 P2）----

describe('resolveIdleDeadline', () => {
  const NOW = 1_000_000_000
  const WINDOW = 330_000
  const BUDGET = 1_200_000

  it('无 registry 条目 → untracked（非隧道路径按原窗口，行为不变）', () => {
    expect(resolveIdleDeadline(undefined, NOW, WINDOW, BUDGET)).toEqual({
      kind: 'untracked',
    })
  })

  it('刚收到帧 → 顺延一个完整窗口', () => {
    expect(
      resolveIdleDeadline(
        { lastFrameAt: NOW, lastContentAt: NOW },
        NOW,
        WINDOW,
        BUDGET,
      ),
    ).toEqual({ kind: 'defer', ms: WINDOW })
  })

  it('R4 P2：扣除自 lastFrameAt 起已过的静默，而不是给完整窗口', () => {
    // 长暂停（合盖休眠）后恢复：距最后一帧已 100s，只应再等 230s
    expect(
      resolveIdleDeadline(
        { lastFrameAt: NOW - 100_000, lastContentAt: NOW - 100_000 },
        NOW,
        WINDOW,
        BUDGET,
      ),
    ).toEqual({ kind: 'defer', ms: 230_000 })
  })

  it('帧窗口已到期 → expired（不再给任何顺延）', () => {
    expect(
      resolveIdleDeadline(
        { lastFrameAt: NOW - WINDOW, lastContentAt: NOW },
        NOW,
        WINDOW,
        BUDGET,
      ),
    ).toEqual({ kind: 'expired' })
  })

  it('R2 P1：帧窗口没到但内容预算耗尽 → expired', () => {
    // 保活帧一直在（lastFrameAt 新鲜），但内容静默已超预算
    expect(
      resolveIdleDeadline(
        { lastFrameAt: NOW, lastContentAt: NOW - BUDGET },
        NOW,
        WINDOW,
        BUDGET,
      ),
    ).toEqual({ kind: 'expired' })
  })

  it('R2 P1：窗口 > 预算时取预算剩余（deadline 是两者的近者）', () => {
    const HOUR = 3_600_000
    expect(
      resolveIdleDeadline(
        { lastFrameAt: NOW, lastContentAt: NOW - 1_000_000 },
        NOW,
        HOUR,
        BUDGET,
      ),
    ).toEqual({ kind: 'defer', ms: 200_000 })
  })

  it('budget=0（不设限）时退化为纯帧窗口语义', () => {
    expect(
      resolveIdleDeadline(
        { lastFrameAt: NOW - 100_000, lastContentAt: NOW - 10_000_000 },
        NOW,
        WINDOW,
        0,
      ),
    ).toEqual({ kind: 'defer', ms: 230_000 })
  })

  it('不变式 3：纯保活流（lastFrameAt 恒新鲜）的收敛点精确等于 lastContentAt + budget', () => {
    const lastContentAt = NOW
    let clock = NOW
    for (;;) {
      // 保活帧恰在每次到期前到达 ⇒ 帧窗口恒满
      const d = resolveIdleDeadline(
        { lastFrameAt: clock, lastContentAt },
        clock,
        WINDOW,
        BUDGET,
      )
      if (d.kind !== 'defer') break
      clock += d.ms
    }
    expect(clock - lastContentAt).toBe(BUDGET)
  })
})

// ---- 整串整数校验（codex R5 P2）：parseInt 前缀解析会让畸形值静默变成危险的合法值 ----

describe('env 解析：畸形值一律回落默认，不得被前缀解析放行', () => {
  // parseInt 会把这些解析成 0 / 1 等「合法」值
  const MALFORMED = ['0.5', '0ms', '0x10', '1e5', '330000abc', ' 12x', '--5']

  it('顺延预算：畸形值不得命中「0 = 不设限」逃生口（否则无限挂起路径复活）', () => {
    for (const raw of MALFORMED) {
      expect(
        getTransportDeferralBudgetMs({
          LOOM_STREAM_TRANSPORT_DEFERRAL_BUDGET_MS: raw,
        }),
      ).toBe(DEFAULT_TRANSPORT_DEFERRAL_BUDGET_MS)
    }
  })

  it('idle 窗口：畸形值不得穿透成极小窗口（1e5 → 1ms 会让每个流建立即被掐）', () => {
    for (const raw of MALFORMED) {
      expect(
        getStreamIdleTimeoutMs({ LOOM_STREAM_IDLE_TIMEOUT_MS: raw }),
      ).toBe(DEFAULT_STREAM_IDLE_TIMEOUT_MS)
    }
  })

  it('TTFB / API_TIMEOUT_MS 同口径', () => {
    for (const raw of MALFORMED) {
      expect(
        getStreamingTtfbTimeoutMs({ API_STREAM_TTFB_TIMEOUT_MS: raw }),
      ).toBe(DEFAULT_STREAM_TTFB_TIMEOUT_MS)
      expect(getExplicitApiTimeoutMs({ API_TIMEOUT_MS: raw })).toBeUndefined()
    }
  })

  it('看门狗重发预算：畸形值不得静默关掉重发', () => {
    for (const raw of MALFORMED) {
      expect(
        getStreamWatchdogMaxRetries({ LOOM_STREAM_WATCHDOG_MAX_RETRIES: raw }),
      ).toBe(DEFAULT_STREAM_WATCHDOG_MAX_RETRIES)
    }
  })

  it('合法值仍照常生效（含前后空白与显式正号）', () => {
    expect(getStreamIdleTimeoutMs({ LOOM_STREAM_IDLE_TIMEOUT_MS: ' 90000 ' })).toBe(90_000)
    expect(getStreamIdleTimeoutMs({ LOOM_STREAM_IDLE_TIMEOUT_MS: '+90000' })).toBe(90_000)
    expect(
      getTransportDeferralBudgetMs({ LOOM_STREAM_TRANSPORT_DEFERRAL_BUDGET_MS: '0' }),
    ).toBe(0) // 真正的 "0" 仍是不设限逃生口
    expect(
      getStreamWatchdogMaxRetries({ LOOM_STREAM_WATCHDOG_MAX_RETRIES: '0' }),
    ).toBe(0)
  })
})
