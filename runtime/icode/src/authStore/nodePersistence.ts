import { randomUUID } from 'node:crypto'
import { link, open, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'

// macOS and isolated filesystem fixtures. Windows uses the native commit API.
export async function commitNodeAuthFile(path: string, serialized: Buffer, create: boolean): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  let ownsTemporary = false
  try {
    const file = await open(temporary, 'wx', 0o600)
    ownsTemporary = true
    try { await file.writeFile(serialized); await file.sync() } finally { await file.close() }
    if (create) await link(temporary, path)
    else await rename(temporary, path)
    const directory = await open(dirname(path), 'r')
    try { await directory.sync() } finally { await directory.close() }
  } finally {
    if (ownsTemporary) {
      try { await unlink(temporary) } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
      }
    }
  }
}
