import { join } from 'node:path'

export const HOST_RUNTIME_BINARY = process.platform === 'win32' ? 'loom-runtime.exe' : 'loom-runtime'
export const HOST_RUNTIME = join(process.cwd(), 'dist', 'runtime', `${process.platform}-${process.arch}`, HOST_RUNTIME_BINARY)
