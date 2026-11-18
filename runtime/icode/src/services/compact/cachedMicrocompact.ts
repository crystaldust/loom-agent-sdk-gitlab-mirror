// bun compile stub: 原 cachedMicrocompact 模块物理缺失（ANT-only CACHED_MICROCOMPACT feature）
// Loom 构建下 feature('CACHED_MICROCOMPACT') 恒为 false，运行时永不可达
// 本文件只为满足 bun compile 和 tsc 的静态解析，函数实现都 throw

export type CachedMCState = {
  pinnedEdits: PinnedCacheEdits[]
}

export type CacheEditsBlock = unknown
export type PinnedCacheEdits = { userMessageIndex: number; block: CacheEditsBlock }

const STUB_MESSAGE = 'cachedMicrocompact stub — this path should be unreachable under feature(\'CACHED_MICROCOMPACT\')=false'

export function createCachedMCState(): CachedMCState {
  throw new Error(STUB_MESSAGE)
}

export function markToolsSentToAPI(_state: CachedMCState): void {
  throw new Error(STUB_MESSAGE)
}

export function resetCachedMCState(_state: CachedMCState): void {
  throw new Error(STUB_MESSAGE)
}

export function getCachedMCConfig(): unknown {
  throw new Error(STUB_MESSAGE)
}

export function createCacheEditsBlock(
  _state: CachedMCState,
  _toolsToDelete: unknown,
): CacheEditsBlock {
  throw new Error(STUB_MESSAGE)
}
