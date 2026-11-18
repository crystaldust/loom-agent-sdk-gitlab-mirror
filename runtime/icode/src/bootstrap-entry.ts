import { writeSync } from 'node:fs'
import { ensureBootstrapMacro } from './bootstrapMacro.js'
import { isDirectProviderMode } from './cli/directProviderState.js'
import { isAppServerDaemon } from './utils/envUtils.js'

process.env.COREPACK_ENABLE_AUTO_PIN = '0'
// Prevent Windows from resolving executables out of the current working directory.
process.env.NoDefaultCurrentDirectoryInExePath = '1'

ensureBootstrapMacro()

function rejectDirectStart(): never {
  try {
    writeSync(
      2,
      'Error: loom-runtime only supports @loom/agent-sdk app-server mode and cannot be started directly.\n',
    )
  } catch {
    // Ignore closed stderr before exit.
  }
  // eslint-disable-next-line custom-rules/no-process-exit
  process.exit(1)
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)

  if (args.length !== 0 || !isAppServerDaemon() || !isDirectProviderMode()) {
    rejectDirectStart()
  }

  const { runAppServerDaemon } = await import('./cli/appServerDaemon.js')
  try {
    await runAppServerDaemon()
    const { gracefulShutdown } = await import('./utils/gracefulShutdown.js')
    await gracefulShutdown(0)
  } catch (err) {
    process.stderr.write(
      `[app-server] fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
    )
    const { gracefulShutdownSync } = await import('./utils/gracefulShutdown.js')
    gracefulShutdownSync(1)
  }
}

// eslint-disable-next-line custom-rules/no-top-level-side-effects
void main().catch(async (err) => {
  process.stderr.write(
    `[runtime] fatal: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  )
  try {
    const { gracefulShutdownSync } = await import('./utils/gracefulShutdown.js')
    gracefulShutdownSync(1)
  } catch {
    // eslint-disable-next-line custom-rules/no-process-exit
    process.exit(1)
  }
})
