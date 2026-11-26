import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { readDockerProfile } from '../../examples/electron/docker-profile.js'

const require = createRequire(import.meta.url)
const exampleDir = join(process.cwd(), 'examples', 'electron')
const dockerTools = join(exampleDir, 'docker-tools.cjs')
const root = mkdtempSync(join(tmpdir(), 'loom-electron-profile-'))
const profile = {
  workspaceRoot: '/ros2_ws',
  outputDir: '/ros2_ws/delivery',
  executionTarget: {
    kind: 'docker',
    containerId: 'tb3-demo',
    hostStateDir: './state',
    workingDirectory: '/ros2_ws/src/tb3_qywx',
    setupScript: '/opt/ros/jazzy/setup.bash',
    mounts: [{ hostPath: './workspace', containerPath: '/ros2_ws' }],
    env: { ROS_LOG_DIR: '/ros2_ws/log/ros' },
  },
}

function read(value: unknown) {
  const path = join(root, 'tb3.json')
  writeFileSync(path, JSON.stringify(value))
  return readDockerProfile(['--docker', path])
}

afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('Electron Docker profile', () => {
  it('leaves the default launch in host mode and fails on ambiguous Docker arguments', () => {
    expect(readDockerProfile([])).toBeUndefined()
    expect(() => readDockerProfile(['--docker'])).toThrow(/--docker/)
    expect(() => readDockerProfile(['--docker', 'a.json', '--docker', 'b.json'])).toThrow(/--docker/)
  })

  it('resolves host paths from the profile location and uses the host model proxy', () => {
    expect(read(profile)?.executionTarget).toMatchObject({
      kind: 'docker',
      containerId: 'tb3-demo',
      hostStateDir: join(root, 'state'),
      mounts: [{ hostPath: join(root, 'workspace'), containerPath: '/ros2_ws' }],
      networkMode: 'host-proxy',
      env: { ROS_LOG_DIR: '/ros2_ws/log/ros' },
    })
  })

  it('rejects invalid paths and profiles that try to configure the model', () => {
    expect(() => read({ ...profile, workspaceRoot: './workspace' })).toThrow(/workspaceRoot/)
    expect(() => read({ ...profile, model: { apiKey: 'secret' } })).toThrow(/Invalid Docker profile/)
    expect(() => read({
      ...profile,
      executionTarget: { ...profile.executionTarget, env: { ROS_LOG_DIR: '/ros2_ws/../tmp/ros' } },
    })).toThrow(/ROS_LOG_DIR/)
  })

  it('accepts an optional execution budget within the timer range', () => {
    expect(read(profile)?.runTimeoutMs).toBeUndefined()
    expect(read(profile)?.executionTarget.workspaceId).toBeUndefined()
    expect(read({ ...profile, runTimeoutMs: 420_000 })?.runTimeoutMs).toBe(420_000)
    expect(read({ ...profile, runTimeoutMs: 2_147_483_647 })?.runTimeoutMs).toBe(2_147_483_647)
    for (const runTimeoutMs of [0, -1, 1.5, '420000', 2_147_483_648]) {
      expect(() => read({ ...profile, runTimeoutMs })).toThrow(/runTimeoutMs/)
    }
  })
})

describe('Electron Docker commands', () => {
  it('creates a new profile with a unique workspace ID and refuses to overwrite it', () => {
    const firstPath = join(root, 'init-first', 'profile.json')
    const secondPath = join(root, 'init-second', 'profile.json')
    const init = (path: string) => spawnSync(process.execPath, [dockerTools, 'init', path], { encoding: 'utf8' })
    expect(init(firstPath).status).toBe(0)
    expect(init(secondPath).status).toBe(0)
    const firstContents = readFileSync(firstPath, 'utf8')
    const first = readDockerProfile(['--docker', firstPath])
    const second = readDockerProfile(['--docker', secondPath])
    expect(first?.executionTarget.workspaceId).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
    expect(first?.executionTarget.workspaceId).not.toBe(second?.executionTarget.workspaceId)
    expect(first?.executionTarget.containerId).toBe('tb3-demo')
    const overwrite = init(firstPath)
    expect(overwrite.status).toBe(1)
    expect(overwrite.stderr).toMatch(/EEXIST/)
    expect(readFileSync(firstPath, 'utf8')).toBe(firstContents)
  })

  it('checks the parsed workspace and writes SDK diagnostics as command output', async () => {
    const profilePath = join(root, 'check.json')
    writeFileSync(profilePath, JSON.stringify({ ...profile, runTimeoutMs: 420_000 }))
    const checkDockerWorkspace = vi.fn(async () => ({ containerId: 'fixture-container', sdkVersion: 'fixture-sdk' }))
    const commandProcess = Object.assign(new EventEmitter(), {
      argv: ['node', dockerTools, 'check', profilePath],
      exitCode: undefined,
    })
    const stdout = vi.fn()
    const stderr = vi.fn()
    await runInNewContext(readFileSync(dockerTools, 'utf8'), {
      require: (name: string) => name === '@loom/agent-sdk' ? { checkDockerWorkspace }
        : name === './dist/docker-profile.js' ? { readDockerProfile }
        : require(name),
      process: commandProcess, __dirname: exampleDir, console: { log: stdout, error: stderr }, AbortController, Error,
    }, { filename: dockerTools })
    const parsed = readDockerProfile(['--docker', profilePath])
    expect(checkDockerWorkspace).toHaveBeenCalledExactlyOnceWith({
      executionTarget: parsed?.executionTarget,
      workspaceRoot: '/ros2_ws',
      outputDir: '/ros2_ws/delivery',
      signal: expect.any(AbortSignal),
    })
    expect(stdout).toHaveBeenCalledWith('{"containerId":"fixture-container","sdkVersion":"fixture-sdk"}')
    expect(stderr).not.toHaveBeenCalled()
    expect(commandProcess.exitCode).toBeUndefined()
  })
})
