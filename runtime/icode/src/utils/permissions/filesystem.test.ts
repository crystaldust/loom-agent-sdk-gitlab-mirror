import { describe, expect, it, spyOn, beforeEach, afterAll } from 'bun:test'
import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { ensureBootstrapMacro } from '../../bootstrapMacro.js'
import * as toolResultStorageModule from '../toolResultStorage.js'
import { getUserInputPath, getUserInputsDir } from '../userInputStorage.js'
import { checkReadableInternalPath } from './filesystem.js'

// 生产入口在 import cli.tsx 前先 ensureBootstrapMacro()，bun test 不走该入口。
// checkReadableInternalPath 的 bundled-skills 分支（getBundledSkillsRoot）读 MACRO.VERSION，
// 不补上会在 passthrough 到该分支时 ReferenceError（先例见 appServerBundledSkills.test.ts）。
ensureBootstrapMacro()

// spyOn + afterAll mockRestore，不用 mock.module：与 userInputStorage.test.ts 同一约定
// （mock.module 是进程级生效且永不还原，toolResultStorage.js 在别的测试文件也会被真实导入，
// 会污染同进程后续测试文件）。只拦截 getSessionDir 这一个具名导出——getToolResultsDir()
// 和 getUserInputsDir() 都基于它派生，spy 掉它就让测试路径与 isProjectDirPath 依赖的
// getCwd()/项目目录彻底解耦：user-inputs 目录落在一个跟 ~/.loom/projects/... 完全
// 无关的临时目录下，isProjectDirPath 必然不匹配，逼着断言只能来自新加的 user-inputs
// allow 分支本身，而不是巧合被上游 isProjectDirPath 顺带覆盖。
let sessionDir: string

const sessionDirSpy = spyOn(toolResultStorageModule, 'getSessionDir').mockImplementation(
  (() => sessionDir) as never,
)

afterAll(() => {
  sessionDirSpy.mockRestore()
})

describe('checkReadableInternalPath - user-inputs allowlist', () => {
  beforeEach(async () => {
    sessionDir = await mkdtemp(join(tmpdir(), 'fs-perm-'))
  })

  it('allows reading a file under the user-inputs directory in default mode', () => {
    const filePath = getUserInputPath('some-uuid')
    const result = checkReadableInternalPath(filePath, {})
    expect(result.behavior).toBe('allow')
  })

  it('allows the user-inputs directory path itself', () => {
    const result = checkReadableInternalPath(getUserInputsDir(), {})
    expect(result.behavior).toBe('allow')
  })

  it('does not allow a sibling directory that merely shares the user-inputs prefix as a string', () => {
    // SECURITY: user-inputs-evil/secret.txt must not be swept in by a naive
    // startsWith(userInputsDir) check without a path-separator suffix.
    const evilPath = join(`${getUserInputsDir()}-evil`, 'secret.txt')
    const result = checkReadableInternalPath(evilPath, {})
    expect(result.behavior).toBe('passthrough')
  })
})
