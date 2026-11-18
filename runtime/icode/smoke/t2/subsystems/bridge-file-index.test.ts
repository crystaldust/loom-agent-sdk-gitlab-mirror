// T2 subsystems/bridge-file-index
// 验证：bridge 使用的 FileIndex（native-ts/file-index）模块能正确构建索引并搜索。
//
// FileIndex 是纯 TypeScript 模块（nucleo fuzzy 搜索的 TS 移植版），用于 @file 补全。
// 此 smoke 以 module-level 方式直接 import 并调用，无需启动 CLI 子进程。
//
// 验证内容：
//   1. loadFromFileList() 正确建立索引（dedupe）
//   2. search() 返回预期文件（visible.ts 能被搜索到）
//   3. 当 query 为空时返回 top-level 条目（空查询返回目录或首级路径）
//   4. 精确匹配场景：needle 全包含时 score 最优
import { join } from 'node:path'
import type { T2Case, T2Context } from '../runner.ts'

const testCase: T2Case = {
  name: 'subsystems/bridge-file-index',
  async run(ctx: T2Context) {
    // 动态 import FileIndex（避免顶层模块解析失败影响其他 case）
    const { FileIndex } = (await import(
      join(ctx.icodeDir, 'src/native-ts/file-index/index.ts')
    )) as { FileIndex: typeof import('../../../../../../src/native-ts/file-index/index.js').FileIndex }

    // 1. 构造文件列表（模拟 git ls-files 输出）
    const fileList = [
      'src/components/ChatView.tsx',
      'src/components/MarkdownBlock.tsx',
      'src/utils/debounce.ts',
      'src/utils/format.ts',
      'tests/unit/debounce.test.ts',
      'package.json',
      'README.md',
    ]

    const index = new FileIndex()
    index.loadFromFileList(fileList)

    // 2. 空查询：应返回 top-level 条目（src, tests, package.json, README.md 等）
    const topLevel = index.search('', 10)
    if (!Array.isArray(topLevel) || topLevel.length === 0) {
      throw new Error(
        `空查询应返回 top-level 条目，实际返回: ${JSON.stringify(topLevel)}`,
      )
    }

    // 3. 精确 token 查询：搜索 "debounce" 应命中 debounce.ts 和 debounce.test.ts
    const debounceResults = index.search('debounce', 10)
    if (!Array.isArray(debounceResults) || debounceResults.length === 0) {
      throw new Error(
        `搜索 "debounce" 应有结果，实际: ${JSON.stringify(debounceResults)}`,
      )
    }
    const debounceHit = debounceResults.find(r => r.path.includes('debounce'))
    if (!debounceHit) {
      throw new Error(
        `搜索 "debounce" 未命中含 debounce 的路径。结果: ${JSON.stringify(debounceResults)}`,
      )
    }

    // 4. 精确文件名查询：搜索 "ChatView" 应命中 ChatView.tsx
    const chatViewResults = index.search('ChatView', 5)
    if (!Array.isArray(chatViewResults) || chatViewResults.length === 0) {
      throw new Error(
        `搜索 "ChatView" 应有结果，实际: ${JSON.stringify(chatViewResults)}`,
      )
    }
    if (!chatViewResults[0]!.path.includes('ChatView')) {
      throw new Error(
        `搜索 "ChatView" 最优结果应含 ChatView，实际: ${JSON.stringify(chatViewResults[0])}`,
      )
    }

    // 5. 验证 dedupe：重复路径只出现一次
    const dupList = [
      'src/utils/format.ts',
      'src/utils/format.ts', // 重复
      'src/utils/debounce.ts',
    ]
    const dedupIndex = new FileIndex()
    dedupIndex.loadFromFileList(dupList)
    const allResults = dedupIndex.search('format', 10)
    const formatPaths = allResults.map(r => r.path).filter(p => p === 'src/utils/format.ts')
    if (formatPaths.length !== 1) {
      throw new Error(
        `dedupe 失败：format.ts 应只出现 1 次，实际出现 ${formatPaths.length} 次。results=${JSON.stringify(allResults)}`,
      )
    }

    // 6. loadFromFileListAsync 正确工作（返回 { queryable, done }）
    const asyncIndex = new FileIndex()
    const { queryable, done } = asyncIndex.loadFromFileListAsync(fileList)
    if (typeof queryable?.then !== 'function' || typeof done?.then !== 'function') {
      throw new Error(
        'loadFromFileListAsync 返回的对象缺少 queryable 或 done promise',
      )
    }
    await done
    const asyncResults = asyncIndex.search('debounce', 5)
    if (!Array.isArray(asyncResults) || asyncResults.length === 0) {
      throw new Error(
        `async 构建后搜索 "debounce" 应有结果，实际: ${JSON.stringify(asyncResults)}`,
      )
    }
  },
}

export default testCase
