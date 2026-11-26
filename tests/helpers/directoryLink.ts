import { symlinkSync } from 'node:fs'

export function createDirectoryLink(target: string, path: string): void {
  symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir')
}
