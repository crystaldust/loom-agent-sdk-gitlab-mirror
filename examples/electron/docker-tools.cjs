const { randomUUID } = require('node:crypto')
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const { dirname, join, resolve } = require('node:path')

async function main() {
  const [command, path, ...remaining] = process.argv.slice(2)
  if ((command !== 'init' && command !== 'check') || !path?.trim() || path.startsWith('-') || remaining.length > 0) {
    throw new Error('Usage: npm run docker:init -- <profile.json> or npm run docker:check -- <profile.json>')
  }
  const profilePath = resolve(path)

  if (command === 'init') {
    const template = JSON.parse(readFileSync(join(__dirname, 'docker-profile.example.json'), 'utf8'))
    template.executionTarget.workspaceId = randomUUID()
    mkdirSync(dirname(profilePath), { recursive: true })
    writeFileSync(profilePath, JSON.stringify(template, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    console.log(`Created Docker profile: ${profilePath}`)
    return
  }

  const { readDockerProfile } = require('./dist/docker-profile.js')
  const { executionTarget, outputDir, workspaceRoot } = readDockerProfile(['--docker', profilePath])
  const { checkDockerWorkspace } = require('@loom/agent-sdk')
  const controller = new AbortController()
  const interrupt = () => { process.exitCode = 130; controller.abort() }
  const terminate = () => { process.exitCode = 143; controller.abort() }
  process.once('SIGINT', interrupt)
  process.once('SIGTERM', terminate)
  try {
    const { containerId, sdkVersion } = await checkDockerWorkspace({
      executionTarget, outputDir, workspaceRoot, signal: controller.signal,
    })
    console.log(JSON.stringify({ containerId, sdkVersion }))
  } finally {
    process.removeListener('SIGINT', interrupt)
    process.removeListener('SIGTERM', terminate)
  }
}

main().catch(error => {
  const code = typeof error?.code === 'string' ? ` [${error.code}]` : ''
  const message = error instanceof Error ? error.message : 'Unknown Docker command error'
  console.error(`DOCKER_COMMAND_FAILED${code}:`, message)
  process.exitCode ||= 1
})
