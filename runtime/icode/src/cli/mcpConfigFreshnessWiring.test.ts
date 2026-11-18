import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 守护（2026-08-13）：legacy subprocess 控制面里，两个「宿主说磁盘已变」的 handler 必须
 * 先同步一次 globalConfig 的 freshness，再去读配置。
 *
 * user scope MCP 配置读的是 getGlobalConfig() 的**内存缓存**，外部进程的写入常态靠 1s 轮询
 * 的 freshness watcher 回填（utils/config.ts 的 CONFIG_FRESHNESS_POLL_MS）。宿主「写完配置
 * 立刻请求重读/重连」正好落在这个窗口里：
 *  - reload_plugins：applyPluginMcpDiff → getAllMcpConfigs 读到写入前的快照，新增的 server
 *    静默不出现，用户看到的与「保存没生效」一样
 *  - mcp_reconnect：getMcpConfigByName 找不到刚写入的 server，宿主拿到 `Server not found`，
 *    看起来像配置写坏了
 *
 * daemon 路径（appServerTurnRunner.loadDaemonMcpResources）早就这么做了，legacy 这条漏了 ——
 * 走 legacy 的 GUI 宿主（loomx）因此一直有这个窗口。
 *
 * 为什么用源码形状而不是驱动 handler：控制面 handler 关在 print.ts 的巨型闭包里，依赖面
 * （AppState / mcpClients / sdkClients / dynamicMcpState）在单测里 mock 成本远超收益；
 * 而 refreshGlobalConfigFromDiskIfChanged 自身在 NODE_ENV=test 下是 no-op，行为测试也验不到
 * 真实效果。这里只钉接线，函数自身的行为由 utils/config 那侧覆盖。
 */

const CLI_DIR = import.meta.dir

/** 切出一个 control handler 分支：从它的 subtype 判定起，到下一个 else if 之前。 */
function handlerBranch(src: string, subtype: string): string {
  const start = src.indexOf(`message.request.subtype === '${subtype}'`)
  expect(start).toBeGreaterThan(-1)
  const next = src.indexOf('} else if (message.request.subtype ===', start + 1)
  return next === -1 ? src.slice(start) : src.slice(start, next)
}

describe('globalConfig freshness 接线（print.ts 控制面）', () => {
  const src = readFileSync(join(CLI_DIR, 'print.ts'), 'utf-8')

  it('从 utils/config 引入同步 freshness 检查', () => {
    expect(src).toContain(
      "import { refreshGlobalConfigFromDiskIfChanged } from '../utils/config.js'",
    )
  })

  it('reload_plugins 在读配置之前先同步 freshness', () => {
    const branch = handlerBranch(src, 'reload_plugins')
    const refreshIdx = branch.indexOf('refreshGlobalConfigFromDiskIfChanged()')
    expect(refreshIdx).toBeGreaterThan(-1)
    // 必须排在真正读配置的两处之前，否则等于没同步
    expect(refreshIdx).toBeLessThan(branch.indexOf('refreshActivePlugins('))
    expect(refreshIdx).toBeLessThan(branch.indexOf('applyPluginMcpDiff('))
  })

  it('mcp_reconnect 在查 server 配置之前先同步 freshness', () => {
    const branch = handlerBranch(src, 'mcp_reconnect')
    const refreshIdx = branch.indexOf('refreshGlobalConfigFromDiskIfChanged()')
    expect(refreshIdx).toBeGreaterThan(-1)
    expect(refreshIdx).toBeLessThan(branch.indexOf('getMcpConfigByName('))
  })
})
