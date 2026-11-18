import { afterAll, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { mkdtemp, readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import * as autoCompactModule from '../services/compact/autoCompact.js'
import * as tokensModule from './tokens.js'
import * as toolResultStorageModule from './toolResultStorage.js'
import { generateLargeYaml } from './__fixtures__/generateLargeYaml.js'
import { offloadOversizedUserInput } from './userInputOffload.js'
import { userInputContentKey } from './userInputStorage.js'

// spyOn + afterAll(mockRestore)，不用 mock.module——先例见
// userInputOffload.threshold.test.ts 头注释（mock.module 是进程级生效且永不
// 还原，会污染同进程后续测试文件）。getSessionDir 被 userInputStorage.ts 引用
// （persistUserInput 的落盘目标目录），窗口大小 / 已用 token 两个判定输入被
// userInputOffload.ts 本身引用——三处都是 ESM 具名导出的 live binding，spyOn
// 能拦到跨模块调用点（自证见 threshold.test.ts 里对 userInputOffload.ts 内部
// 调用的同款拦截）。
let sessionDir = ''

const spies = [
  spyOn(toolResultStorageModule, 'getSessionDir').mockImplementation(
    (() => sessionDir) as never,
  ),
  spyOn(autoCompactModule, 'getEffectiveContextWindowSize').mockImplementation(
    (() => 120_000) as never,
  ),
  spyOn(tokensModule, 'tokenCountWithEstimation').mockImplementation(
    (() => 0) as never,
  ),
]

afterAll(() => {
  spies.forEach(s => s.mockRestore())
})

describe('oversized user input end to end', () => {
  beforeEach(async () => {
    sessionDir = await mkdtemp(join(tmpdir(), 'e2e-'))
  })

  it('offloads an incident-sized paste and keeps the content complete on disk', async () => {
    const yaml = generateLargeYaml('TAIL-SENTINEL-9f3a')
    expect(yaml.length).toBeGreaterThan(150_000)

    const body = await offloadOversizedUserInput(yaml, 'uuid-e2e', 'm', [])

    // 正文大幅缩小、不含尾部内容
    expect(body.length).toBeLessThan(5_000)
    expect(body).not.toContain('TAIL-SENTINEL-9f3a')

    // 磁盘上是完整的
    const saved = await readFile(
      join(sessionDir, 'user-inputs', `${userInputContentKey(yaml)}.txt`),
      'utf-8',
    )
    expect(saved).toBe(yaml)
    expect(saved).toContain('TAIL-SENTINEL-9f3a')
  })

  it('is idempotent across replays of the same message', async () => {
    const yaml = generateLargeYaml('TAIL-SENTINEL-9f3a')
    const first = await offloadOversizedUserInput(yaml, 'uuid-replay', 'm', [])
    const second = await offloadOversizedUserInput(yaml, 'uuid-replay', 'm', [])
    expect(second).toBe(first)
  })
})
