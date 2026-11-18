import { describe, expect, test } from 'bun:test'
import type { Message } from '../../types/message.js'
import {
  getShellPollingBlockMessage,
  getShellPollingReminder,
  hasShellSleepWait,
  normalizeShellPollingCommand,
  SHELL_POLLING_BLOCK_MARKER,
} from './shellPollingGuard.js'

const OUTPUT_FILE =
  'C:\\Users\\u\\AppData\\Local\\Temp\\loom\\task\\tasks\\b6l7wtu53.output'
const POLL_OUTPUT = `0 ${OUTPUT_FILE}\n---end---`

let seq = 0

/** 一次已完成的工具调用：assistant tool_use + user tool_result */
function call(
  name: string,
  input: Record<string, unknown>,
  result: string | Array<{ type: 'text'; text: string }>,
): Message[] {
  const id = `tu_${++seq}`
  return [
    {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id, name, input }] },
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: id, content: result }] },
    },
  ] as unknown as Message[]
}

function poll(secs: number, output = POLL_OUTPUT): Message[] {
  return call(
    'Bash',
    { command: `sleep ${secs}; wc -c "${OUTPUT_FILE}"; cat "${OUTPUT_FILE}"; echo ---end---` },
    output,
  )
}

/** 截图场景：先逐步调大 sleep，再固定 30 秒，共 8 次相同输出（达到拦截阈值） */
function atLimit(): Message[] {
  return [
    ...poll(15),
    ...poll(20),
    ...poll(25),
    ...Array.from({ length: 5 }, () => poll(30)).flat(),
  ]
}

const POLL_CMD = (secs: number) =>
  `sleep ${secs}; wc -c "${OUTPUT_FILE}"; cat "${OUTPUT_FILE}"; echo ---end---`

describe('normalizeShellPollingCommand', () => {
  test('只抹掉 sleep 时长，其余命令保留', () => {
    expect(normalizeShellPollingCommand('sleep 15; cat a.txt')).toBe(
      normalizeShellPollingCommand('sleep 30; cat a.txt'),
    )
    expect(normalizeShellPollingCommand('sleep 15; cat a.txt')).not.toBe(
      normalizeShellPollingCommand('sleep 15; cat b.txt'),
    )
    expect(normalizeShellPollingCommand('sleep 2s && tail -n 5 log')).toBe(
      'sleep && tail -n 5 log',
    )
  })

  test('覆盖 PowerShell Start-Sleep 与 Windows timeout', () => {
    expect(normalizeShellPollingCommand('Start-Sleep -Seconds 10; Get-Content x')).toBe(
      normalizeShellPollingCommand('Start-Sleep 30; Get-Content x'),
    )
    expect(normalizeShellPollingCommand('Start-Sleep -Milliseconds 500; gc x')).toBe(
      'Start-Sleep; gc x',
    )
    expect(normalizeShellPollingCommand('timeout /t 10 & type x')).toBe('timeout /t & type x')
  })
})

describe('getShellPollingReminder', () => {
  test('bugs#1777：只调大 sleep 反复读取空输出，第 3 次起追加提醒', () => {
    const history = [...poll(15), ...poll(20)]
    expect(getShellPollingReminder(history.slice(0, 2), 'Bash', POLL_CMD(20), POLL_OUTPUT)).toBeNull()
    const reminder = getShellPollingReminder(history, 'Bash', POLL_CMD(25), POLL_OUTPUT)
    expect(reminder).toContain('Bash has now run essentially the same command (ignoring sleep durations) 3 times in a row')
    expect(reminder).toContain('report the situation to the user')
    expect(reminder).toContain('After 8 identical results in a row')
  })

  test('本次输出出现变化不提醒', () => {
    const history = [...poll(15), ...poll(20)]
    expect(
      getShellPollingReminder(history, 'Bash', POLL_CMD(25), `12 ${OUTPUT_FILE}\nflash ok\n---end---`),
    ).toBeNull()
  })

  test('中间穿插其他工具调用（如修改代码后重跑测试）会打断连续计数', () => {
    const test1 = call('Bash', { command: 'npm test' }, 'FAIL x')
    const edit = call('Edit', { file_path: '/a.ts' }, 'ok')
    const test2 = call('Bash', { command: 'npm test' }, 'FAIL x')
    const history = [...test1, ...edit, ...test2]
    expect(getShellPollingReminder(history, 'Bash', 'npm test', 'FAIL x')).toBeNull()
  })

  test('不同 Shell 工具或非 Shell 工具不参与', () => {
    const history = [...poll(15), ...poll(20)]
    expect(getShellPollingReminder(history, 'PowerShell', POLL_CMD(25), POLL_OUTPUT)).toBeNull()
    expect(getShellPollingReminder(history, 'Read', POLL_CMD(25), POLL_OUTPUT)).toBeNull()
  })

  test('数组形式的 tool_result 文本同样比较', () => {
    const arr = [{ type: 'text' as const, text: POLL_OUTPUT }]
    const history = [
      ...call('Bash', { command: POLL_CMD(10) }, arr),
      ...call('Bash', { command: POLL_CMD(10) }, arr),
    ]
    expect(getShellPollingReminder(history, 'Bash', POLL_CMD(10), POLL_OUTPUT)).not.toBeNull()
  })
})

describe('getShellPollingBlockMessage', () => {
  test('连续拒绝超过回溯窗口后仍保持拦截', async () => {
    const history = atLimit()
    for (let retry = 0; retry < 50; retry++) {
      const blocked = await getShellPollingBlockMessage(history, 'Bash', POLL_CMD(30))
      expect(blocked).not.toBeNull()
      history.push(...call('Bash', { command: POLL_CMD(30) }, `<tool_use_error>${blocked}</tool_use_error>`))
    }
  })

  test('相同输出的成功写操作不作为硬拦截依据', async () => {
    const command = "sleep 0.01; printf '%s\\n' job >> processed.txt"
    const history = Array.from({ length: 8 }, () => call('Bash', { command }, '')).flat()
    expect(await getShellPollingBlockMessage(history, 'Bash', command)).toBeNull()
    expect(getShellPollingReminder(history, 'Bash', command, '')).not.toBeNull()
  })

  test('引号中的 sleep 数据不属于等待，也不能抹掉数据差异', async () => {
    const command = (n: number) => `printf '%s\\n' 'sleep ${n} seconds' >> plans.txt`
    const history = Array.from({ length: 8 }, (_, n) => call('Bash', { command: command(n) }, '')).flat()
    expect(await getShellPollingBlockMessage(history, 'Bash', command(9))).toBeNull()
    expect(hasShellSleepWait(command(9))).toBe(false)
    expect(normalizeShellPollingCommand(command(1))).not.toBe(normalizeShellPollingCommand(command(2)))
    expect(normalizeShellPollingCommand("echo 'a  b'")).not.toBe(normalizeShellPollingCommand("echo 'a b'"))
  })

  test('带 sleep 的轮询之前已连续 8 次相同输出时拒绝执行，7 次时放行', async () => {
    const seven = atLimit().slice(0, -2)
    expect(await getShellPollingBlockMessage(seven, 'Bash', POLL_CMD(30))).toBeNull()
    const blocked = await getShellPollingBlockMessage(atLimit(), 'Bash', POLL_CMD(30))
    expect(blocked).toStartWith(SHELL_POLLING_BLOCK_MARKER)
    expect(blocked).toContain('already ran 8 times')
  })

  test('不带 sleep 的重复命令只提醒、不拦截', async () => {
    const history = Array.from({ length: 10 }, () =>
      call('Bash', { command: 'gh run view 123' }, 'in_progress'),
    ).flat()
    expect(await getShellPollingBlockMessage(history, 'Bash', 'gh run view 123')).toBeNull()
    const reminder = getShellPollingReminder(history, 'Bash', 'gh run view 123', 'in_progress')
    expect(reminder).not.toBeNull()
    expect(reminder).not.toContain('will be blocked')
  })

  test('被拦截的结果不打断计数：反复重试同一命令持续被拦', async () => {
    const five = atLimit()
    const blockedResult = `<tool_use_error>${await getShellPollingBlockMessage(five, 'Bash', POLL_CMD(30))}</tool_use_error>`
    const history = [...five, ...call('Bash', { command: POLL_CMD(60) }, blockedResult)]
    expect(await getShellPollingBlockMessage(history, 'Bash', POLL_CMD(60))).not.toBeNull()
  })

  test('换用其他命令或中间有其他工具调用后解除', async () => {
    const five = atLimit()
    expect(await getShellPollingBlockMessage(five, 'Bash', 'ls /dev')).toBeNull()
    const withOther = [...five, ...call('TaskOutput', { task_id: 'b6l7wtu53' }, 'running')]
    expect(await getShellPollingBlockMessage(withOther, 'Bash', POLL_CMD(30))).toBeNull()
  })

  test('其他命令的拒绝记录也会打断原轮询', async () => {
    const history = [
      ...atLimit(),
      ...call('Bash', { command: 'sleep 30; cat different.txt' },
        `<tool_use_error>${SHELL_POLLING_BLOCK_MARKER} unrelated check</tool_use_error>`),
    ]
    expect(await getShellPollingBlockMessage(history, 'Bash', POLL_CMD(30))).toBeNull()
  })

  test('输出中途有变化只统计变化之后的连续次数', async () => {
    const history = [
      ...poll(10, 'other'),
      ...poll(15),
      ...poll(20),
      ...poll(25),
      ...poll(30),
    ]
    expect(await getShellPollingBlockMessage(history, 'Bash', POLL_CMD(30))).toBeNull()
  })

  test('历史结果已被压缩清除时不拦截', async () => {
    const cleared = '[Old tool result content cleared]'
    const history = Array.from({ length: 6 }, () => poll(30, cleared)).flat()
    expect(await getShellPollingBlockMessage(history, 'Bash', POLL_CMD(30))).toBeNull()
  })

  test('用户新输入打断计数，提醒用的 isMeta 消息不打断', async () => {
    const five = atLimit()
    const userAsk = { type: 'user', message: { content: '再检查一次' } } as unknown as Message
    expect(await getShellPollingBlockMessage([...five, userAsk], 'Bash', POLL_CMD(30))).toBeNull()
    const metaReminder = {
      type: 'user',
      isMeta: true,
      message: { content: '<system-reminder>\nstop polling\n</system-reminder>' },
    } as unknown as Message
    expect(await getShellPollingBlockMessage([...five, metaReminder], 'Bash', POLL_CMD(30))).not.toBeNull()
  })

  test('尚无结果的同批调用被跳过', async () => {
    const five = atLimit()
    const inFlight = {
      type: 'assistant',
      message: { content: [{ type: 'tool_use', id: 'tu_pending', name: 'Bash', input: { command: POLL_CMD(30) } }] },
    } as unknown as Message
    expect(await getShellPollingBlockMessage([...five, inFlight], 'Bash', POLL_CMD(30))).not.toBeNull()
  })
})
