import { join } from 'node:path'
import { connectRunnerEndpoint, resolveRunnerEndpoint } from './runnerEndpoint.js'

export async function runRunnerAttach(opts: {
  rootDir: string
  accountKey: string
}): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(opts.accountKey)) {
    throw new Error(`Invalid accountKey: ${opts.accountKey}`)
  }
  const endpoint = await resolveRunnerEndpoint(join(opts.rootDir, opts.accountKey))
  const sock = await connectRunnerEndpoint(endpoint)

  await new Promise<void>((resolve) => {
    const end = () => sock.end()
    const cleanup = () => {
      process.stdin.unpipe(sock)
      process.stdin.removeListener('end', end)
      resolve()
    }
    sock.once('error', cleanup)
    sock.once('close', cleanup)
    process.stdin.once('end', end)
    process.stdin.pipe(sock)
    sock.pipe(process.stdout)
    if (process.stdin.readableEnded) end()
    if (sock.destroyed) cleanup()
  })
}
