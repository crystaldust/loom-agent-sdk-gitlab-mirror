import { format } from 'node:util'
import { listLocalSkills } from '../skillsStore.js'
import { ContainerBridgeServer } from './bridgeServer.js'

// Redirect console output to stderr so stdout remains strictly reserved for NDJSON protocol frames.
const writeStderr = (...args: unknown[]): void => {
  try {
    process.stderr.write(`${format(...args)}\n`)
  } catch {
    // Ignore stderr write errors.
  }
}
console.log = writeStderr
console.info = writeStderr
console.warn = writeStderr
console.error = writeStderr

async function runInternalSkillScanCli(): Promise<void> {
  let raw = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    raw += chunk
  }
  const parsed = JSON.parse(raw) as { skillsDirs: string[]; homeDir?: string }
  const status = await listLocalSkills({ skillsDirs: parsed.skillsDirs }, parsed.homeDir)
  process.stdout.write(`${JSON.stringify({ ok: true, status })}\n`)
}

if (process.argv.includes('--internal-scan-skills')) {
  runInternalSkillScanCli().then(
    () => process.exit(0),
    (err) => {
      process.stdout.write(`${JSON.stringify({ ok: false, message: err instanceof Error ? err.message : String(err) })}\n`)
      process.exit(1)
    },
  )
} else {
  const server = new ContainerBridgeServer({
    input: process.stdin,
    output: process.stdout,
    onShutdownComplete: () => {
      process.exit(0)
    },
  })

  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.once(sig, () => {
      void server.shutdown()
    })
  }

  process.stdin.resume()
  server.start()
}
