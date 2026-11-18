import { describe, it, expect, afterEach } from 'bun:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import ts from 'typescript'
import { isPropertyPath, lineOf, parseSource, walk } from '../../../../test/shared/sourceScan.js'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { subprocessEnv } from './subprocessEnv.js'

const here = dirname(fileURLToPath(import.meta.url))

/**
 * 防线 0（spec docs/specs/2026-08-13-process-lifecycle-orphan-leak-design.md §5.2）：
 * daemon 身份绝不继承给子进程。
 *
 * LOOM_APP_SERVER=1 若原样传给 Bash 工具 / MCP server / hooks / LSP，子进程链上任何一次
 * loom 调用都会命中 entrypoints/cli.tsx 的 daemon 分支并永久阻塞在 stdin 上，成为无人回收、
 * 持有 workspace 目录句柄的僵尸进程。这是「一次关闭沉淀十余个 loom.exe」的自我复制通道。
 */
describe('subprocessEnv：daemon 身份不继承', () => {
  const original = process.env.LOOM_APP_SERVER
  const originalLivenessFd = process.env.LOOM_INTERNAL_HOST_LIVENESS_FD

  afterEach(() => {
    if (original === undefined) {
      delete process.env.LOOM_APP_SERVER
    } else {
      process.env.LOOM_APP_SERVER = original
    }
    if (originalLivenessFd === undefined) {
      delete process.env.LOOM_INTERNAL_HOST_LIVENESS_FD
    } else {
      process.env.LOOM_INTERNAL_HOST_LIVENESS_FD = originalLivenessFd
    }
  })

  it('剥离 LOOM_APP_SERVER，子进程不会被误认成 daemon', () => {
    process.env.LOOM_APP_SERVER = '1'
    expect(subprocessEnv().LOOM_APP_SERVER).toBeUndefined()
  })

  it('剥离 host liveness fd，内层进程不会读取一个不存在的 fd 3', () => {
    process.env.LOOM_INTERNAL_HOST_LIVENESS_FD = '3'
    expect(subprocessEnv().LOOM_INTERNAL_HOST_LIVENESS_FD).toBeUndefined()
    expect(process.env.LOOM_INTERNAL_HOST_LIVENESS_FD).toBe('3')
  })

  // 防止实现者图省事直接 delete process.env.LOOM_APP_SERVER —— 那会让 daemon 自己
  // 在下一次读取时失去身份（cli.tsx 的分支判据、内核内按该 env 门控的输出形状都会失效）。
  it('不污染当前进程自身的 env', () => {
    process.env.LOOM_APP_SERVER = '1'
    subprocessEnv()
    expect(process.env.LOOM_APP_SERVER).toBe('1')
  })

  // 钉死「不能再返回 process.env 本体」这个前提：返回本体时上面的剥离无处落脚。
  it('恒返回副本，不返回 process.env 本体', () => {
    expect(subprocessEnv()).not.toBe(process.env)
  })

  it('其余 env 键原样透传', () => {
    process.env.LOOM_APP_SERVER = '1'
    const env = subprocessEnv()
    expect(env.PATH).toBe(process.env.PATH)
  })
})

describe('subprocessEnv：ADE Git helper 临时配置', () => {
  const keys = [
    'LOOM_INTEGRATION_CREDENTIALS_PATH',
    'LOOM_SERVER_URL',
    'ICODE_USER_ID',
    'ICODE_ADE_ID',
    'GIT_CONFIG_COUNT',
    'GIT_CONFIG_KEY_0',
    'GIT_CONFIG_VALUE_0',
    'GIT_CONFIG_KEY_1',
    'GIT_CONFIG_VALUE_1',
    'GIT_CONFIG_KEY_2',
    'GIT_CONFIG_VALUE_2',
  ] as const
  const original = Object.fromEntries(keys.map(key => [key, process.env[key]]))
  const temporaryDirectories: string[] = []

  afterEach(() => {
    for (const key of keys) {
      const value = original[key]
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('缓存路径存在时只在返回的副本中追加 helper', () => {
    const directory = mkdtempSync(join(tmpdir(), 'loom-subprocess-git-helper-'))
    temporaryDirectories.push(directory)
    const cachePath = join(directory, 'vscode.json')
    writeFileSync(cachePath, JSON.stringify({
      version: 1,
      serverUrl: 'https://lbs.example',
      updatedAt: '2026-08-27T00:00:00.000Z',
      ades: [{
        adeId: 7,
        userId: '42',
        integrations: [{
          name: 'gitlab',
          systemUrl: 'https://gitlab.example/base',
          secret: 'test-token',
        }],
      }],
    }))
    process.env.LOOM_INTEGRATION_CREDENTIALS_PATH = cachePath
    process.env.LOOM_SERVER_URL = 'https://lbs.example'
    process.env.ICODE_USER_ID = '42'
    process.env.ICODE_ADE_ID = '7'
    delete process.env.GIT_CONFIG_COUNT
    delete process.env.GIT_CONFIG_KEY_0
    delete process.env.GIT_CONFIG_VALUE_0
    delete process.env.GIT_CONFIG_KEY_1
    delete process.env.GIT_CONFIG_VALUE_1
    delete process.env.GIT_CONFIG_KEY_2
    delete process.env.GIT_CONFIG_VALUE_2

    const env = subprocessEnv()

    expect(env.GIT_CONFIG_COUNT).toBe('3')
    expect(env.GIT_CONFIG_KEY_0).toBe('credential.https://gitlab.example/base.helper')
    expect(env.GIT_CONFIG_VALUE_0).toBe('')
    expect(env.GIT_CONFIG_KEY_1).toBe('credential.https://gitlab.example/base.helper')
    expect(env.GIT_CONFIG_VALUE_1).toContain('--git-credential-helper')
    expect(env.GIT_CONFIG_KEY_2).toBe('credential.https://gitlab.example/base.useHttpPath')
    expect(env.GIT_CONFIG_VALUE_2).toBe('true')
    expect(process.env.GIT_CONFIG_COUNT).toBeUndefined()
  })
})

describe('防线 0：传给子进程的 env 必须剥离 daemon 身份', () => {
  const scanRoot = join(here, '..', '..')
  /** 包裹函数：走这两个之一就算已剥离。subprocessEnv 内部调 stripDaemonIdentity。 */
  const SANCTIONED_WRAPPERS = ['stripDaemonIdentity', 'subprocessEnv']

  function collectSources(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === '__tests__' || entry.name === 'node_modules') continue
        collectSources(full, out)
        continue
      }
      if (!/\.tsx?$/.test(entry.name)) continue
      if (entry.name.includes('.test.')) continue
      out.push(full)
    }
    return out
  }

  /** 表达式里有没有引用 process.env（不含 `process.env.FOO` 这种取单个键的读法）。 */
  function referencesProcessEnv(node: ts.Node): boolean {
    let hit = false
    walk(node, child => {
      if (!isPropertyPath(child, ['process', 'env'])) return
      // `process.env.FOO` —— 读单个键，不构成把整份 env 传下去。
      const parent = child.parent
      if (parent !== undefined && ts.isPropertyAccessExpression(parent) && parent.expression === child) {
        return
      }
      if (parent !== undefined && ts.isElementAccessExpression(parent) && parent.expression === child) {
        return
      }
      hit = true
    })
    return hit
  }

  /**
   * `env:` 所在的对象字面量是不是作为**调用实参**出现的。
   *
   * 用来把 spawn 选项（`spawn(cmd, { env })`）与「函数返回的普通选项对象」区分开 ——
   * utils/xdg.ts 的 `resolveOptions` 返回 `{ env: options?.env ?? process.env, home }`，
   * 那是在**本进程内**读 XDG 变量，不构成把 env 传给子进程。按结构区分而不是加豁免名单：
   * 豁免名单会腐烂，而「是不是实参」是判据本身的一部分。
   *
   * 已知盲区：`const opts = { env: process.env }; spawn(c, opts)` 这种先赋值再传的写法逃得掉。
   * 树上无此形态；真出现时下面的 spread 规则仍能覆盖最常见的那半，且写法本身很显眼。
   */
  function isCallArgument(node: ts.Node): boolean {
    let current: ts.Node | undefined = node
    while (current !== undefined) {
      const parent: ts.Node | undefined = current.parent
      if (parent === undefined) return false
      if (ts.isCallExpression(parent) && parent.arguments.some(a => a === current)) return true
      // 越过对象/数组字面量继续往上；碰到函数体或语句就停，说明不是实参链
      if (
        ts.isObjectLiteralExpression(parent) ||
        ts.isPropertyAssignment(parent) ||
        ts.isArrayLiteralExpression(parent) ||
        ts.isParenthesizedExpression(parent)
      ) {
        current = parent
        continue
      }
      return false
    }
    return false
  }

  /** spawn 家族：走到它就说明这份 env 已经交给某次真实 spawn 了。 */
  const SPAWN_CALLEES = [
    "spawn",
    "spawnSync",
    "exec",
    "execSync",
    "execFile",
    "execFileSync",
    "fork",
    "execa",
    "execaSync",
    "execaCommand",
    "execaCommandSync",
  ]

  function calleeName(call: ts.CallExpression): string {
    const callee = call.expression
    if (ts.isIdentifier(callee)) return callee.text
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text
    return ""
  }

  /**
   * 这份 env 在交给 spawn 之前有没有过认可的包裹函数。
   *
   * ⚠️ 判据是「往上走，先遇到 spawn 还是先遇到包裹函数」，不是「祖先链里存不存在包裹函数」
   * （2026-08-13 对抗式评审第三轮 F6）：后者会让
   * `stripDaemonIdentity({ S: read(spawnSync(c, { env: process.env })) })` 里那次内层 spawn
   * 免检 —— 它拿的是未剥离的 env，通道照旧敞着。
   * 也不能简单取「最近一层调用」：`stripDaemonIdentity(buildBase({ ...process.env }))` 里
   * buildBase 只是构造辅助，最终仍被剥离，那是正确写法。
   */
  function isSanctioned(node: ts.Node): boolean {
    let current: ts.Node | undefined = node
    while (current !== undefined) {
      if (ts.isCallExpression(current)) {
        const name = calleeName(current)
        if (SANCTIONED_WRAPPERS.includes(name)) return true
        if (SPAWN_CALLEES.includes(name)) return false
      }
      current = current.parent
    }
    return false
  }

  /** execa 家族：它们的 env 合并语义与 child_process 相反，必须单独判。 */
  const EXECA_CALLEES = ["execa", "execaSync", "execaCommand", "execaCommandSync"]

  /**
   * execa 站点还要求 `extendEnv: false`（2026-08-13 对抗式评审第三轮 F1）。
   *
   * execa 的 extendEnv 默认为 true：它会先铺一遍 process.env 再合并调用方给的 env，于是从副本里
   * delete 掉的键**又被带回来**，包裹完全空转 —— 实测子进程照样拿到 LOOM_APP_SERVER=1。
   * 闸如果只看「有没有被 stripDaemonIdentity 罩着」，就会把空转判绿，等于把「已堵死」写成了
   * 可验证性质，比没有闸更糟。
   */
  function execaCallNeedingExtendEnv(node: ts.Node): ts.CallExpression | undefined {
    // 往上找**承载这份 env 的那次 spawn 调用**，中途跳过包裹与构造辅助。
    let current: ts.Node | undefined = node
    while (current !== undefined) {
      if (ts.isCallExpression(current)) {
        const name = calleeName(current)
        if (SPAWN_CALLEES.includes(name)) return EXECA_CALLEES.includes(name) ? current : undefined
      }
      current = current.parent
    }
    return undefined
  }

  /** 调用的选项对象里有没有 `shell: true`。 */
  function hasShellTrue(call: ts.CallExpression): boolean {
    for (const arg of call.arguments) {
      if (!ts.isObjectLiteralExpression(arg)) continue
      for (const prop of arg.properties) {
        if (!ts.isPropertyAssignment(prop)) continue
        if (!ts.isIdentifier(prop.name) || prop.name.text !== 'shell') continue
        if (prop.initializer.kind === ts.SyntaxKind.TrueKeyword) return true
      }
    }
    return false
  }

  /**
   * 「跑用户配置的任意命令 + shell」这一类调用。
   *
   * 判据是 `shell: true` **且命令整体来自变量**（首实参是裸标识符）—— 那意味着命令字符串由
   * 配置决定，里面完全可能有一次 loom 调用，正是 stripDaemonIdentity docstring 点名的自我复制
   * 通道（活体：auth.ts 的 apiKeyHelper / awsCredentialExport）。
   *
   * ❌ 不把「所有 shell: true」都收进来：树上另有十几处是固定二进制（`which`、
   * `npm config get prefix`、图片粘贴工具、编辑器启动），首实参是字符串/模板字面量，
   * 命令在源码里写死。把它们一并要求显式 env 只会制造大面积改动与一份会腐烂的豁免名单，
   * 收益不抵成本 —— 这条边界已写进本文件头部的承诺里。
   */
  function isUserConfiguredShellCall(call: ts.CallExpression): boolean {
    if (!hasShellTrue(call)) return false
    const first = call.arguments[0]
    return first !== undefined && ts.isIdentifier(first)
  }

  /** 选项对象里有没有写 env。 */
  function hasEnvProperty(call: ts.CallExpression): boolean {
    for (const arg of call.arguments) {
      if (!ts.isObjectLiteralExpression(arg)) continue
      for (const prop of arg.properties) {
        if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'env') {
          return true
        }
        if (ts.isShorthandPropertyAssignment(prop) && prop.name.text === 'env') return true
      }
    }
    return false
  }

  function hasExtendEnvFalse(call: ts.CallExpression): boolean {
    for (const arg of call.arguments) {
      if (!ts.isObjectLiteralExpression(arg)) continue
      for (const prop of arg.properties) {
        if (!ts.isPropertyAssignment(prop)) continue
        if (!ts.isIdentifier(prop.name) || prop.name.text !== "extendEnv") continue
        if (prop.initializer.kind === ts.SyntaxKind.FalseKeyword) return true
      }
    }
    return false
  }

  it('显式 env 的出口与「用户配置命令 + shell」的出口都走 stripDaemonIdentity', () => {
    const offenders: string[] = []
    for (const file of collectSources(scanRoot)) {
      const source = parseSource(readFileSync(file, 'utf8'), file)
      walk(source, node => {
        // 形态一：`env:` 属性的值引用了 process.env
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'env') {
          if (!isCallArgument(node) || !referencesProcessEnv(node.initializer)) return
          if (!isSanctioned(node.initializer)) {
            offenders.push(`${file.slice(scanRoot.length + 1)}:${lineOf(source, node)} (env:)`)
            return
          }
          const execaCall = execaCallNeedingExtendEnv(node)
          if (execaCall !== undefined && !hasExtendEnvFalse(execaCall)) {
            offenders.push(
              `${file.slice(scanRoot.length + 1)}:${lineOf(source, node)} (execa 缺 extendEnv:false，剥离空转)`,
            )
          }
          return
        }
        // 形态二：对象字面量里摊开 process.env（之后大概率被当 env 用）
        if (ts.isSpreadAssignment(node) && isPropertyPath(node.expression, ['process', 'env'])) {
          if (!isSanctioned(node)) {
            offenders.push(`${file.slice(scanRoot.length + 1)}:${lineOf(source, node)} (spread)`)
          }
          return
        }
        // 形态三：带 shell: true 的 spawn 不写 env = 隐式继承全量 env。这类跑的是任意命令，
        // 正是 stripDaemonIdentity docstring 点名的自我复制通道，不能靠隐式继承。
        if (ts.isCallExpression(node) && SPAWN_CALLEES.includes(calleeName(node))) {
          if (isUserConfiguredShellCall(node) && !hasEnvProperty(node)) {
            offenders.push(
              `${file.slice(scanRoot.length + 1)}:${lineOf(source, node)} (用户配置命令 + shell，未显式剥离 env)`,
            )
          }
        }
      })
    }
    expect(offenders).toEqual([])
  })

  // 「守卫的守卫」：判据自己被改坏不会有任何东西变红，就地钉住它对各类构造的判定。
  // 这些构造逐条都真的骗过过正则版。
  describe('判据本身对各类构造的判定', () => {
    const judge = (snippet: string): 'green' | 'red' => {
      const source = parseSource(snippet, 'scratch.ts')
      let bad = false
      walk(source, node => {
        if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'env') {
          if (!isCallArgument(node) || !referencesProcessEnv(node.initializer)) return
          if (!isSanctioned(node.initializer)) {
            bad = true
            return
          }
          const execaCall = execaCallNeedingExtendEnv(node)
          if (execaCall !== undefined && !hasExtendEnvFalse(execaCall)) bad = true
          return
        }
        if (ts.isSpreadAssignment(node) && isPropertyPath(node.expression, ['process', 'env'])) {
          if (!isSanctioned(node)) bad = true
          return
        }
        if (ts.isCallExpression(node) && SPAWN_CALLEES.includes(calleeName(node))) {
          if (isUserConfiguredShellCall(node) && !hasEnvProperty(node)) bad = true
        }
      })
      return bad ? 'red' : 'green'
    }

    it.each([
      ["spawn(c, { env: stripDaemonIdentity({ ...process.env }) })", 'green', '标准写法'],
      ["spawn(c, { env: subprocessEnv() })", 'green', '走 subprocessEnv'],
      [
        "const e = stripDaemonIdentity(\n  buildBase({ ...process.env }),\n)",
        'green',
        '包裹层很长（正则版因 40 字符窗口判红）',
      ],
      [
        "const e = stripDaemonIdentity({ marker: '}', ...process.env })",
        'green',
        "字符串里有 }（正则版配对被带偏判红）",
      ],
      ["const k = process.env.PATH", 'green', '只读单个键，不是把整份 env 传下去'],
      [
        "function f(o) {\n  return { env: o?.env ?? process.env, home: '/' }\n}",
        'green',
        '函数返回的选项对象（本进程内读，不是 spawn 出口）',
      ],
      ["spawn(c, { env: process.env })", 'red', '直传本体（正则版完全看不见）'],
      [
        "spawn(c, { env: Object.assign({}, process.env, { X: '1' }) })",
        'red',
        'Object.assign 形式（正则版看不见）',
      ],
      ["spawn(c, { env: { ...process.env } })", 'red', '裸 spread'],
      [
        "// 白名单 /project/* 下的脚本\nspawn(c, { env: { ...process.env } })",
        'red',
        '路径 glob 起假块注释（正则版判绿）',
      ],
      // 第三轮补的构造
      [
        "stripDaemonIdentity({ S: read(spawnSync(c, { env: process.env })) })",
        'red',
        '泄漏藏在包裹函数的另一个子表达式里（第三版罩整条祖先链，判绿）',
      ],
      [
        "execaSync(c, { env: stripDaemonIdentity({ ...process.env }) })",
        'red',
        'execa 缺 extendEnv:false —— 剥离被默认合并语义抵消，纯空转',
      ],
      [
        "execaSync(c, { env: stripDaemonIdentity({ ...process.env }), extendEnv: false })",
        'green',
        'execa 正确写法',
      ],
      // 第四轮补的构造
      [
        "execa(helper, { shell: true, reject: false })",
        'red',
        '用户配置命令 + shell 不写 env = 隐式继承 daemon 身份（auth.ts 有活体）',
      ],
      [
        "execa('npm config get prefix', { shell: true })",
        'green',
        '命令在源码里写死，不在承诺范围内',
      ],
      [
        "execa(`where.exe ${cmd}`, { shell: true })",
        'green',
        '模板字面量：二进制写死，不在承诺范围内',
      ],
      [
        "execa(helper, { shell: true, env: stripDaemonIdentity({ ...process.env }), extendEnv: false })",
        'green',
        'shell:true 的正确写法',
      ],
      ["execa('git', ['status'])", 'green', '不带 shell 的固定二进制不在承诺范围内'],
    ])('%s → %s（%s）', (snippet, expected) => {
      expect(judge(snippet as string)).toBe(expected)
    })
  })
})
