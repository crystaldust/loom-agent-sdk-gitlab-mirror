// bun compile stub: 原 Ant 品牌 completion handler 物理缺失
// main.tsx 里 /completion 命令走到这个 handler 时会提前 process.exit(1)
// 本文件只为满足静态路径解析

import type { Command } from '@commander-js/extra-typings'

export async function completionHandler(
  _shell: string,
  _opts: { output?: string },
  _program: Command,
): Promise<void> {
  throw new Error('completion handler stub — ant.ts is not available in this build')
}
