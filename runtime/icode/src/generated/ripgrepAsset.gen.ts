// LOOM PATCH: loom 嵌入 ripgrep 资产 shim（默认 / reset 状态，本内容入库）。
//
// native 编译（scripts/build-native.sh、scripts/vs-package.mjs）前，
// scripts/gen-ripgrep-asset.mjs <platform> 会把本文件临时改写为：
//   import rgAsset from '../../vendor/ripgrep/<arch>-<platform>/rg[.exe]' with { type: 'file' }
//   export const embeddedRgPath: string | null = rgAsset
// 使目标平台的 rg 以 Bun asset 嵌入单文件产物；编译结束必须 --reset 还原本默认内容
// （scripts/check-ripgrep-vendor.mjs 守护，忘 reset 会让其他平台嵌错二进制）。
//
// dev / bun test 走这里的 null：bun test（NODE_ENV=test）落 builtin vendor 目录分支；
// dev 非 test 源码运行 __dirname 落 src/utils、builtin 路径错位，靠系统 rg 兜底。
// 设计 spec：docs/specs/2026-07-15-icode-ripgrep-native-fix-design.md
export const embeddedRgPath: string | null = null
