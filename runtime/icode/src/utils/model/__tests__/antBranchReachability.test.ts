import { afterAll, afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { getContextWindowForModel, getModelMaxOutputTokens } from '../../context.js'
import { getDefaultEffortForModel, modelSupportsMaxEffort } from '../../effort.js'
import { modelSupportsThinking } from '../../thinking.js'
import { getDefaultMainLoopModelSetting, parseUserSpecifiedModel, renderModelName } from '../model.js'
import { getModelOptions } from '../modelOptions.js'
import { getModelCapability } from '../modelCapabilities.js'
import { get3PModelCapabilityOverride } from '../modelSupportOverrides.js'
import { resetSettingsCache } from '../../settings/settingsCache.js'

/**
 * `USER_TYPE=ant` 分支的悬空引用 gate（2026-08-05）。
 *
 * ## 守的是什么
 *
 * 内核里有一批只在 `process.env.USER_TYPE === 'ant'` 时才走的分支，调用
 * `utils/model/antModels.ts` 的 `resolveAntModel` / `getAntModelOverrideConfig` / `getAntModels`。
 * 这三个符号一度在 **6 个文件 11 个调用点**上被使用却没有被 import —— 非 ant 机器上分支不进、
 * 什么都不会发生；ant 机器上每一次 turn 都 `ReferenceError: resolveAntModel is not defined`。
 *
 * 现场：`USER_TYPE=ant node scripts/test-icode.mjs` 21 条红，堆栈全指向产品代码里的这几行；
 * 不带该 env 时全绿。
 *
 * ⚠️ 类型检查守不住：`resources/icode` 不在 root tsconfig 的 include 里，verify 链上没有内核的
 * `tsc --noEmit`（存量报错数千条，短期开不了全量 gate）。这正是它当初能活下来的原因。
 *
 * ## 两层，各补对方的盲区
 *
 * 1. **静态层**覆盖全部调用点，包括运行时打不到的那些（`constants/prompts.ts` 的 ant 系统提示词
 *    后缀被 `isUndercover()` 挡着 —— ant 且非白名单内部仓时它恒 true，测试环境里**永远**到不了）。
 * 2. **功能层**证明分支真能跑通，静态层看不出「import 了但导错符号」。只列**反证过会真红**的入口：
 *    撤掉 import 后不变红的入口是假绿守卫，比没有守卫更糟，一条都不留。
 */

// ── 静态层 ──────────────────────────────────────────────────────────────────
const ANT_SYMBOLS = ['resolveAntModel', 'getAntModelOverrideConfig', 'getAntModels'] as const
const SRC_ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..')
/** 符号的定义处，自己不需要 import 自己。 */
const DEFINITION_FILE = join('utils', 'model', 'antModels.ts')

/**
 * `.js` / `.jsx` 也要扫：各 `src/commands` 子目录下的 `index.js` 是真产品文件（`commands.ts` 直接 import），
 * 而 tsconfig 的 `checkJs: false` 让 `check:icode-undefined-refs` 那道 tsc gate 对它们全盲。
 * 两层都不看的话这批文件就是彻底的盲区。
 */
function sourceFiles(): string[] {
  return readdirSync(SRC_ROOT, { recursive: true, encoding: 'utf-8' })
    .filter((f) => /\.(ts|tsx|js|jsx)$/.test(f) && !f.includes('__tests__') && !/\.test\.(ts|tsx|js|jsx)$/.test(f))
}

describe('ant 专属分支不得引用未导入的符号（静态层）', () => {
  for (const symbol of ANT_SYMBOLS) {
    test(`每个使用 ${symbol} 的文件都导入了它`, () => {
      // 判据取「文件里出现该符号的调用形态 `symbol(`」而不是裸词：注释、字符串、更长的同前缀
      // 标识符都不该算数，否则 gate 会因为一句注释而误报。
      const offenders = sourceFiles().filter((rel) => {
        if (rel === DEFINITION_FILE) return false
        const src = readFileSync(join(SRC_ROOT, rel), 'utf-8')
        if (!new RegExp(`\\b${symbol}\\s*\\(`).test(src)) return false
        return !new RegExp(`import\\s*\\{[^}]*\\b${symbol}\\b[^}]*\\}\\s*from\\s*['"][^'"]*antModels\\.js['"]`, 's').test(src)
      })
      // 失败时直接列出文件名：处置就是给它补一行 antModels.js 的 import。
      expect(offenders).toEqual([])
    })
  }
})

// ── 功能层 ──────────────────────────────────────────────────────────────────
/**
 * 每条都经过反证：撤掉对应文件的 import 后必须变红。
 *
 * ⚠️ 这条「撤掉就红」的性质**依赖 beforeEach 把前置 env 中和干净**，不是无条件成立的。
 * 每个入口在 ant 分支之前都还有若干早退分支，命中任何一条就直接 return，ant 那行根本不执行；
 * 而断言只判「没抛 ReferenceError」，不判「有没有走到」—— 于是撤掉 import 也照样绿，
 * 正是本文件明令要杜绝的假绿守卫。实测会踩到的三条（见 `neutralizeEarlyReturns`）：
 *
 * 1. `LOOM_MAX_CONTEXT_TOKENS` —— `context.ts` 的**第一条**分支就 return，且这个变量
 *    是宿主真会注入的（`packages/loom-binary-env` 按 ADE config 注），在那种 shell 里跑
 *    `npm run test:icode` 就会命中：`test-icode.mjs` 只覆写 LOOM_CONFIG_DIR，其余原样透传。
 * 2. `$LOOM_CONFIG_DIR/cache/model-capabilities.json` —— `getModelCapability` 命中即 return。
 *    最阴的一点：写这个缓存的前置条件本身就是 `USER_TYPE === 'ant'`，**这守卫最该生效的
 *    ant 机器，恰恰是它最容易空转的机器**；而 `test-icode.mjs` 给的 LOOM_CONFIG_DIR 是固定
 *    路径不是 mkdtemp，缓存会跨次运行留存。
 * 3. `get3PModelCapabilityOverride` —— 非 firstParty provider 下有返回值就 return，挡住
 *    `effort.ts` / `thinking.ts` 两个入口。它是 module 级 `memoize`，同进程里**别的**测试文件
 *    先用同一个 `model:capability` 键调过就会污染，所以光删 env 不够，得连 memo 一起清。
 *
 * 其中 `thinking.ts` 只有 `modelSupportsThinking` 一个功能层入口（单点覆盖），第 3 条一命中
 * 它就完全失守 —— 其余文件还有别的入口兜底，它没有。
 *
 * 未列入的调用点与原因（三者均由静态层兜住）：
 * - `renderModelName` —— 公开模型名会在 `getPublicModelDisplayName` 处提前 return，只有内部
 *   代号才进 ant 分支，而代号清单来自 GrowthBook 远端配置、本地取不到；ant 分支里它先调
 *   `parseUserSpecifiedModel`，那条已单独覆盖。
 * - `constants/prompts.ts` 的 ant 后缀段 —— 被 `isUndercover()` 挡着，测试环境不可达（见上）。
 * - `utils/permissions/yoloClassifier.ts` 的 `resolveAntModel` —— 该文件本就 import 正确，
 *   不属本次缺陷面；它没有独立的功能层入口。
 */
const ANT_ENTRY_POINTS: ReadonlyArray<readonly [string, () => unknown]> = [
  ['getContextWindowForModel', () => getContextWindowForModel('claude-sonnet-4-6')],
  ['getModelMaxOutputTokens', () => getModelMaxOutputTokens('claude-sonnet-4-6')],
  ['modelSupportsMaxEffort', () => modelSupportsMaxEffort('claude-sonnet-4-6')],
  ['getDefaultEffortForModel', () => getDefaultEffortForModel('claude-sonnet-4-6')],
  ['modelSupportsThinking', () => modelSupportsThinking('claude-sonnet-4-6')],
  ['getDefaultMainLoopModelSetting', () => getDefaultMainLoopModelSetting()],
  ['parseUserSpecifiedModel', () => parseUserSpecifiedModel('claude-sonnet-4-6')],
  ['getModelOptions', () => getModelOptions()],
]

/**
 * ant 分支之前的早退分支所依赖的 env，逐个中和。新增早退分支时把它的 env 加进来。
 *
 * 这份清单**不是**早退分支的全集，只是「靠 env 就能中和」的那部分。已知还有两条走别的输入：
 * `context.ts` 的 `getSonnet1mExpTreatmentEnabled` 读的是全局 config 的 `clientDataCache`
 * （test 模式下是同进程可变对象，别的文件能改），`getModelCapability` 读的是磁盘缓存文件
 * （靠下面换 LOOM_CONFIG_DIR 中和）。前者今天靠 context.ts 还有第二个功能层入口兜住。
 */
const EARLY_RETURN_ENV = [
  // context.ts：ADE 上下文上限，宿主 buildIcodeEnv 真会注入
  'LOOM_MAX_CONTEXT_TOKENS',
  // providers.ts：非 firstParty 时 get3PModelCapabilityOverride 才可能有返回值
  'LOOM_USE_BEDROCK',
  'LOOM_USE_VERTEX',
  'LOOM_USE_FOUNDRY',
] as const

describe('USER_TYPE=ant 分支跑得通（功能层）', () => {
  const saved = new Map<string, string | undefined>()
  // 整个 describe 复用一个空目录：建一次就够，逐条 mkdtemp 会在 tmpdir 里留一堆垃圾。
  const emptyConfigDir = mkdtempSync(join(tmpdir(), 'loom-ant-branch-'))

  beforeEach(() => {
    for (const key of ['USER_TYPE', 'LOOM_CONFIG_DIR', ...EARLY_RETURN_ENV]) {
      saved.set(key, process.env[key])
    }
    for (const key of EARLY_RETURN_ENV) delete process.env[key]
    // 换一个空配置目录：getModelCapability 读的 cache/model-capabilities.json 必然不存在。
    // 该 cache 的 loader 按路径 memoize，所以换路径就等于强制重读。
    process.env.LOOM_CONFIG_DIR = emptyConfigDir
    // 删 env 挡不住已经被同进程别的测试写进去的 memo，键是 `${model}:${capability}`。
    get3PModelCapabilityOverride.cache.clear?.()
    process.env.USER_TYPE = 'ant'
  })

  afterEach(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    saved.clear()
    get3PModelCapabilityOverride.cache.clear?.()
    // getModelOptions() 会 prime 进程级的 settings 缓存，而那个缓存**不按 config dir 分键**：
    // 不清的话，上面那个空目录的快照会留给后面所有测试文件当成用户 settings。今天靠「别的文件
    // 更早 prime 过」侥幸没事，是顺序敏感的定时炸弹，不能留。
    resetSettingsCache()
  })

  afterAll(() => {
    rmSync(emptyConfigDir, { recursive: true, force: true })
  })

  // 守卫的守卫：beforeEach 的中和一旦被删掉，先在这里变红，而不是让 8 条断言静默空转成假绿。
  //
  // ⚠️ 第一条最要紧：USER_TYPE 是 8 条断言唯一的「能走到 ant 分支」前提，它一旦丢了，整个功能层
  // 全部静默空转（实测：删掉 beforeEach 里那行，连同 thinking.ts 的 import 一起撤掉，功能层 9 条
  // 仍全绿，只有静态层报）。而下面 getModelCapability 那条在 USER_TYPE 非 ant 时**更**容易
  // 返回 undefined（isModelCapabilitiesEligible 第一句就判它），会反向掩盖这个丢失，所以必须显式钉。
  //
  // 后三条在「本来就没设这些 env、也没有 cache 文件」的干净机器上恒真——这是预期的：它们是给
  // 宿主注入过 env 的机器和 ant 机器（那里才有 model-capabilities.json）准备的保险，不是给
  // 干净 CI 看的。别因为本机跑起来永远绿就以为它们是装饰。
  test('ant 分支的前置条件成立、早退分支已中和', () => {
    expect(process.env.USER_TYPE).toBe('ant')
    expect(EARLY_RETURN_ENV.filter(k => process.env[k] !== undefined)).toEqual([])
    expect(get3PModelCapabilityOverride('claude-sonnet-4-6', 'thinking')).toBeUndefined()
    expect(getModelCapability('claude-sonnet-4-6')).toBeUndefined()
  })

  for (const [name, call] of ANT_ENTRY_POINTS) {
    // ReferenceError 的 message 就是 "X is not defined"，失败信息直接告诉下一个人该补哪个 import。
    test(`${name}：ant 分支不抛 ReferenceError`, () => {
      expect(call).not.toThrow(ReferenceError)
    })
  }
})
