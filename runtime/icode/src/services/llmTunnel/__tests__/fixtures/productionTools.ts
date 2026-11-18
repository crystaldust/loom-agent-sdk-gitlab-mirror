import { getIsInteractive, setIsInteractive } from '../../../../bootstrap/state.js'
import { getAllBaseTools } from '../../../../tools.js'

/**
 * `getAllBaseTools()` 的返回**依赖运行环境与进程状态**，任何「钉住产物」的断言都必须先把这些
 * 输入钉死，否则同一份代码在不同开发机上给出不同基线，谁重生成谁把 golden 改红一次，最后没人
 * 信这个闸。
 *
 * ## 踩过的坑（2026-08-05，MR !509）
 *
 * golden 是在一台开了 agent teams 的机器上生成的（28 个工具，含 TeamCreate / TeamDelete），
 * 于是在**没开**的机器上 `toolSchemaGolden` 的两条断言与 `toolSchemaRealTools` 的覆盖度闸
 * 一起恒红 —— 三条红灯，全部与被改的代码无关。这类失败最贵的地方不是修它，而是它把「红灯 =
 * 我改坏了」这个信号废掉：下一个人看到红灯的第一反应会是"哦又是那个"。
 *
 * ## 处置：显式钉死，而不是放宽断言
 *
 * 每一条 pin 都记着「不钉会怎样」。新增门控工具时这里会红，**照着注释加一条 pin**，别改成
 * 下界断言或把工具从 golden 里摘掉 —— golden 的第二条用例（覆盖全部工具）存在的理由正是
 * 防止有人钉一个残缺基线。
 *
 * | 输入 | 钉成 | 不钉的后果 |
 * |---|---|---|
 * | `USER_TYPE` | 删（外部构建） | =ant 时多出 Config / Tungsten / REPL 三个工具 |
 * | `LOOM_EXPERIMENTAL_AGENT_TEAMS` | `1` | 未开时少 TeamCreate / TeamDelete（就是上面那个坑） |
 * | `ENABLE_LSP_TOOL` | 删 | 开了会多 LSP |
 * | `LOOM_ENABLE_TASKS` | 删 | 开了会多 TaskCreate / TaskGet / TaskUpdate / TaskList |
 * | `isInteractive` 进程状态 | `false` | 为 true 时 `isTodoV2Enabled()` 恒真，同样多出上面四个 Task 工具。**这条是进程级共享状态**，别的测试文件（如 outboundGuard.test.ts）会改它，不钉就是跨文件顺序依赖 |
 *
 * 一条**未钉**的残余：agent teams 的 GrowthBook killswitch（`tengu_amber_flint`）。
 * `getFeatureValue_CACHED_MAY_BE_STALE` 在 `isGrowthBookEnabled()`（= 1P 事件日志开关）为假时
 * 直接返回默认值 `true`，而测试环境里它恒假，所以这条在测试里是惰性的。真要钉只能从模块加载期
 * 注入 `LOOM_INTERNAL_FC_OVERRIDES`（`envOverrides` 是模块级一次性解析，fixture 里设已经晚了），
 * 代价大于收益。
 */

/**
 * `tools.ts` 在 `NODE_ENV === 'test'` 时额外挂 `TestingPermissionTool`。
 *
 * 钉产物的断言（golden、固定数量）必须剔除它。合规类断言（零违规 / 幂等）反过来应当**包含**它：
 * NODE_ENV 有泄漏进生产进程的先例（见 memory「内核 CLI 在 CI 环境静默僵死」），真泄漏了它也得
 * 是合规的 —— 那条走 {@link pinnedBaseTools}。
 */
const TEST_ONLY_TOOL_NAMES = new Set(['TestingPermission'])

/** 钉成"删掉"的 env（设了会多出工具）。 */
const UNSET_ENV = ['USER_TYPE', 'ENABLE_LSP_TOOL', 'LOOM_ENABLE_TASKS'] as const

/** 钉成固定值的 env（不设会少工具）。 */
const SET_ENV: ReadonlyArray<readonly [string, string]> = [['LOOM_EXPERIMENTAL_AGENT_TEAMS', '1']]

/**
 * 在钉死的门控输入下求值 `fn`，之后**原样还原**。
 *
 * 还原走 finally：中途抛异常也不能把进程级的 `isInteractive` 留在被改过的状态上 —— 那会让
 * **别的测试文件**的行为随本文件是否抛错而变，是最难查的一类串扰。
 */
function withPinnedToolGates<T>(fn: () => T): T {
  const savedEnv = new Map<string, string | undefined>()
  for (const key of [...UNSET_ENV, ...SET_ENV.map(([k]) => k)]) savedEnv.set(key, process.env[key])
  const savedInteractive = getIsInteractive()
  try {
    for (const key of UNSET_ENV) delete process.env[key]
    for (const [key, value] of SET_ENV) process.env[key] = value
    setIsInteractive(false)
    return fn()
  } finally {
    for (const [key, value] of savedEnv) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    setIsInteractive(savedInteractive)
  }
}

/** 门控钉死后的完整工具集，**含** TestingPermission。合规类断言用它。 */
export function pinnedBaseTools(): ReturnType<typeof getAllBaseTools> {
  return withPinnedToolGates(() => getAllBaseTools())
}

/** 门控钉死后的生产工具集（剔除 test-only）。钉产物的断言用它。 */
export function productionBaseTools(): ReturnType<typeof getAllBaseTools> {
  return pinnedBaseTools().filter(
    (t) => !TEST_ONLY_TOOL_NAMES.has((t as { name: string }).name),
  ) as ReturnType<typeof getAllBaseTools>
}

export { TEST_ONLY_TOOL_NAMES }
