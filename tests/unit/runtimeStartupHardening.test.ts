import { spawn, type ChildProcess } from 'node:child_process'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const activeChildren = new Set<ChildProcess>()

afterEach(() => {
  for (const child of activeChildren) {
    try {
      child.kill('SIGKILL')
    } catch {
      // ignore already exited child
    }
  }
  activeChildren.clear()
})

function runBunEval(
  code: string,
  options?: {
    earlyStdinChunks?: Array<string | Buffer>
    endStdinOnStdout?: string
    env?: NodeJS.ProcessEnv
    timeoutMs?: number
  },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('bun', ['--no-env-file', '-e', code], {
      cwd: resolve(process.cwd(), 'runtime', 'icode'),
      env: { ...process.env, ...options?.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    activeChildren.add(child)
    let stdout = ''
    let stderr = ''
    let stdinEnded = false
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore
      }
      activeChildren.delete(child)
      rejectPromise(new Error(`runBunEval timed out after ${options?.timeoutMs ?? 10000}ms (stderr=${stderr})`))
    }, options?.timeoutMs ?? 10000)
    timer.unref?.()

    child.stdin.on('error', () => {})
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (options?.endStdinOnStdout && !stdinEnded && stdout.includes(options.endStdinOnStdout)) {
        stdinEnded = true
        child.stdin.end()
      }
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    child.on('error', (err) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      activeChildren.delete(child)
      rejectPromise(err)
    })
    child.on('close', (exitCode) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      activeChildren.delete(child)
      resolvePromise({ code: exitCode, stdout, stderr })
    })

    if (options?.earlyStdinChunks && options.earlyStdinChunks.length > 0) {
      for (const chunk of options.earlyStdinChunks) {
        child.stdin.write(chunk)
      }
      if (!options.endStdinOnStdout) {
        child.stdin.end()
      }
    } else {
      child.stdin.end()
    }
  })
}

describe('Runtime Windows/Bun startup hardening', () => {
  it('skips shell subprocess probing on win32 direct-provider startup and skips PowerShell on POSIX', async () => {
    const res = await runBunEval(`
      import {
        initializeDirectProviderShellCapabilities,
        resetShellCapabilitiesForTests,
      } from './src/utils/shell/shellCapabilities.ts'

      let winDetectBashCalled = 0
      resetShellCapabilitiesForTests()
      const winSnap = await initializeDirectProviderShellCapabilities({
        platform: 'win32',
        detectBash: async () => {
          winDetectBashCalled++
          return { candidate: { provider: 'bash', path: 'C:\\\\Git\\\\bin\\\\bash.exe', source: 'standard-git' }, gitBashOverride: 'unset' }
        },
        env: {},
      })

      resetShellCapabilitiesForTests()
      let posixDetectBashCalled = 0
      const linuxSnap = await initializeDirectProviderShellCapabilities({
        platform: 'linux',
        detectBash: async () => {
          posixDetectBashCalled++
          return { candidate: { provider: 'bash', path: '/bin/bash', source: 'posix-default' }, gitBashOverride: 'unset' }
        },
        env: {},
      })

      console.log(JSON.stringify({ winDetectBashCalled, winSnap, posixDetectBashCalled, linuxSnap }))
    `)

    expect(res.code, res.stderr).toBe(0)
    const parsed = JSON.parse(res.stdout.trim())
    expect(parsed.winDetectBashCalled).toBe(0)
    expect(parsed.winSnap).toMatchObject({
      platform: 'win32',
      primary: null,
      powershell: { available: false, toolEnabled: false },
      bash: { available: false },
      inputDefault: { available: false, requested: null, source: 'auto' },
    })
    expect(parsed.posixDetectBashCalled).toBe(1)
    expect(parsed.linuxSnap).toMatchObject({
      platform: 'linux',
      primary: 'bash',
      powershell: { available: false, toolEnabled: false },
      bash: { available: true, path: '/bin/bash', source: 'posix-default' },
    })
  })

  it('passes -InputFormat None to PowerShell probe, aborts hanging runner on hard timeout, and stops remaining candidates', async () => {
    const res = await runBunEval(`
      import { firstUsableShellCandidate } from './src/utils/shell/shellProbe.ts'

      const seenArgs = []
      let abortedCount = 0
      const startedAt = Date.now()
      const hangingResult = await firstUsableShellCandidate(
        [
          { provider: 'powershell', path: 'powershell.exe', source: 'known-location', edition: 'desktop' },
          { provider: 'powershell', path: 'pwsh.exe', source: 'path', edition: 'core' },
        ],
        startedAt + 120,
        {
          now: () => Date.now(),
          run: (_file, args, _timeoutMs, signal) => {
            seenArgs.push(args)
            signal?.addEventListener('abort', () => { abortedCount++ }, { once: true })
            return new Promise(() => {})
          },
        },
      )
      const probeElapsedMs = Date.now() - startedAt
      console.log(JSON.stringify({ hangingResult, seenArgs, abortedCount, probeElapsedMs }))
    `)

    expect(res.code, res.stderr).toBe(0)
    const parsed = JSON.parse(res.stdout.trim())
    expect(parsed.hangingResult).toBeNull()
    expect(parsed.seenArgs).toHaveLength(1)
    expect(parsed.abortedCount).toBe(1)
    expect(parsed.probeElapsedMs).toBeLessThan(1500)
    expect(parsed.seenArgs[0]).toContain('-InputFormat')
    expect(parsed.seenArgs[0]).toContain('None')
    expect(parsed.seenArgs[0]).toContain('-NonInteractive')
  })

  it('reads early-written split-UTF-8 and CRLF JSON-RPC frames via Bun.stdin.stream() and flushes trailing EOF frame', async () => {
    const firstFrame = Buffer.from(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: 'v1',
          clientInfo: { name: '测试宿主', version: '0.4.0', host: 'electron' },
          capabilities: ['thread-api'],
        },
      }) + '\r\n',
      'utf8',
    )
    // Split inside a 3-byte UTF-8 character ("测") to verify streaming TextDecoder assembly.
    const splitAt = firstFrame.indexOf(Buffer.from('测试', 'utf8')) + 1
    const trailingNoNewlineFrame = Buffer.from(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'thread/stop',
        params: { threadId: 't1' },
      }),
      'utf8',
    )

    const res = await runBunEval(
      `
      import { createStdioDaemonIO } from './src/cli/appServerDaemonIO.ts'
      const io = createStdioDaemonIO()
      const received = []
      for await (const req of io.read()) {
        received.push(req)
        io.write({ id: req.id, result: { method: req.method, name: req.params?.clientInfo?.name } })
      }
      process.stdout.write('DRAINED:' + received.length + '\\n')
      `,
      {
        earlyStdinChunks: [
          firstFrame.subarray(0, splitAt),
          firstFrame.subarray(splitAt),
          trailingNoNewlineFrame,
        ],
        env: { LOOM_DIRECT_PROVIDER: '1' },
      },
    )

    expect(res.code, res.stderr).toBe(0)
    expect(res.stdout).toContain('"name":"测试宿主"')
    expect(res.stdout).toContain('"method":"thread/stop"')
    expect(res.stdout).toContain('DRAINED:2')
  })
})
