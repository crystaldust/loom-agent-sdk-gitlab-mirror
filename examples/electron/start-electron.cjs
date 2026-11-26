const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { mkdtemp, rm } = require('node:fs/promises')
const { constants, tmpdir } = require('node:os')
const { join } = require('node:path')
const electron = require('electron')

const args = process.argv.slice(2)
const smokeMode = args.includes('--smoke') || args.includes('--smoke-diagram') || process.env.LOOM_ELECTRON_SMOKE === '1'

async function startElectron() {
  const smokeDirectory = smokeMode ? await mkdtemp(join(tmpdir(), 'loom-electron-smoke-')) : undefined
  try {
    const child = spawn(electron, [join(__dirname, 'dist', 'main.js'), ...args], {
      stdio: 'inherit',
      env: smokeDirectory ? { ...process.env, LOOM_ELECTRON_SMOKE_DIR: smokeDirectory } : process.env,
    })
    const interrupt = () => child.kill('SIGINT')
    const terminate = () => child.kill('SIGTERM')
    process.on('SIGINT', interrupt)
    process.on('SIGTERM', terminate)
    try {
      const [code, signal] = await once(child, 'close')
      process.exitCode = code ?? (signal ? 128 + constants.signals[signal] : 1)
    } finally {
      process.removeListener('SIGINT', interrupt)
      process.removeListener('SIGTERM', terminate)
    }
  } finally {
    // Chromium can hold profile files until it and its helpers have exited.
    if (smokeDirectory) {
      try {
        await rm(smokeDirectory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 })
      } catch (err) {
        console.error('ELECTRON_CLEANUP_FAILED:', err)
        process.exitCode ||= 1
      }
    }
  }
}

startElectron().catch((err) => {
  console.error('ELECTRON_START_FAILED:', err)
  process.exitCode = 1
})
