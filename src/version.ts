import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

declare const __LOOM_SDK_VERSION__: string | undefined

function readPackageVersionFallback(): string {
  try {
    const pkgPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'package.json')
    const parsed = JSON.parse(readFileSync(pkgPath, 'utf8')) as { version?: unknown }
    if (typeof parsed.version === 'string' && parsed.version.trim().length > 0) {
      return parsed.version.trim()
    }
  } catch {
    // Fall back only when invoked outside both bundled output and the source layout.
  }
  return '0.0.0'
}

export const SDK_VERSION: string =
  typeof __LOOM_SDK_VERSION__ === 'string' && __LOOM_SDK_VERSION__.length > 0
    ? __LOOM_SDK_VERSION__
    : readPackageVersionFallback()
