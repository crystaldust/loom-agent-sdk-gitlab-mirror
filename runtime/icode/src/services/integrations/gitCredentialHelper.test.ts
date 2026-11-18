import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  appendIntegrationGitConfig,
  handleGitCredentialRequest,
} from './gitCredentialHelper.js'

const TEST_TOKEN = 'fake-gitlab-token'

describe('ADE integration Git credential helper', () => {
  let root: string
  let cachePath: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'loom-git-credential-'))
    cachePath = join(root, 'credentials.json')
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  function writeCache(overrides: Record<string, unknown> = {}): void {
    writeFileSync(cachePath, JSON.stringify({
      version: 1,
      serverUrl: 'https://lbs.example/base',
      updatedAt: '2026-08-27T00:00:00.000Z',
      ades: [{
        adeId: 7,
        userId: '42',
        integrations: [{
          name: 'gitlab',
          systemUrl: 'https://gitlab.example:8443/base',
          username: '',
          secret: TEST_TOKEN,
        }],
      }],
      ...overrides,
    }))
  }

  function matchingEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
    return {
      LOOM_INTEGRATION_CREDENTIALS_PATH: cachePath,
      LOOM_SERVER_URL: 'https://lbs.example/base/',
      ICODE_USER_ID: '42',
      ICODE_ADE_ID: '7',
      ...overrides,
    }
  }

  const matchingRequest = [
    'protocol=https',
    'host=gitlab.example:8443',
    'path=base/team/repo.git',
    '',
  ].join('\n')

  test('get 全量匹配时返回显式用户名或 oauth2 与 secret', async () => {
    writeCache()
    await expect(handleGitCredentialRequest('get', matchingRequest, matchingEnv())).resolves.toBe(
      `username=oauth2\npassword=${TEST_TOKEN}\n\n`,
    )

    writeCache({
      ades: [{
        adeId: 7,
        userId: '42',
        integrations: [{
          name: 'gitlab',
          systemUrl: 'https://gitlab.example:8443/base',
          username: 'git-bot',
          secret: TEST_TOKEN,
        }],
      }],
    })
    await expect(handleGitCredentialRequest('get', matchingRequest, matchingEnv())).resolves.toBe(
      `username=git-bot\npassword=${TEST_TOKEN}\n\n`,
    )
  })

  test('systemType=gitlab 时允许业务别名作为 integration name', async () => {
    writeCache({
      ades: [{
        adeId: 7,
        userId: '42',
        integrations: [{
          name: 'corp-gitlab',
          systemType: 'gitlab',
          systemUrl: 'https://gitlab.example:8443/base',
          secret: TEST_TOKEN,
        }],
      }],
    })

    await expect(handleGitCredentialRequest('get', matchingRequest, matchingEnv())).resolves.toBe(
      `username=oauth2\npassword=${TEST_TOKEN}\n\n`,
    )
  })

  test('server、user、ADE 或 Git URL 任一不匹配都无输出', async () => {
    writeCache()
    const cases: Array<[string, string, NodeJS.ProcessEnv]> = [
      ['server', matchingRequest, matchingEnv({ LOOM_SERVER_URL: 'https://other.example' })],
      ['user', matchingRequest, matchingEnv({ ICODE_USER_ID: '99' })],
      ['ADE', matchingRequest, matchingEnv({ ICODE_ADE_ID: '8' })],
      ['protocol', matchingRequest.replace('protocol=https', 'protocol=http'), matchingEnv()],
      ['host/port', matchingRequest.replace('host=gitlab.example:8443', 'host=gitlab.example'), matchingEnv()],
      ['base path', matchingRequest.replace('path=base/team/repo.git', 'path=base-other/repo.git'), matchingEnv()],
    ]

    for (const [label, request, env] of cases) {
      expect(await handleGitCredentialRequest('get', request, env), label).toBe('')
    }
  })

  test('缺失、畸形、超大缓存与空 secret 均 fail-closed', async () => {
    expect(await handleGitCredentialRequest('get', matchingRequest, matchingEnv()), 'missing').toBe('')

    writeFileSync(cachePath, '{not-json')
    expect(await handleGitCredentialRequest('get', matchingRequest, matchingEnv()), 'malformed').toBe('')

    writeFileSync(cachePath, 'x'.repeat(1024 * 1024 + 1))
    expect(await handleGitCredentialRequest('get', matchingRequest, matchingEnv()), 'oversized').toBe('')

    writeCache({
      ades: [{
        adeId: 7,
        userId: '42',
        integrations: [{
          name: 'gitlab',
          systemUrl: 'https://gitlab.example:8443/base',
          secret: '   ',
        }],
      }],
    })
    expect(await handleGitCredentialRequest('get', matchingRequest, matchingEnv()), 'empty secret').toBe('')
  })

  test('username 或 secret 含 credential 协议控制字符时无输出', async () => {
    for (const integration of [
      {
        name: 'gitlab',
        systemUrl: 'https://gitlab.example:8443/base',
        username: 'git-bot\npassword=forged',
        secret: TEST_TOKEN,
      },
      {
        name: 'gitlab',
        systemUrl: 'https://gitlab.example:8443/base',
        username: 'git-bot',
        secret: `${TEST_TOKEN}\nusername=forged`,
      },
    ]) {
      writeCache({ ades: [{ adeId: 7, userId: '42', integrations: [integration] }] })
      expect(await handleGitCredentialRequest('get', matchingRequest, matchingEnv())).toBe('')
    }
  })

  test('store、erase 与未知 operation 不读写凭证', async () => {
    writeCache()
    for (const operation of ['store', 'erase', 'unknown']) {
      expect(await handleGitCredentialRequest(operation, matchingRequest, matchingEnv())).toBe('')
    }
  })

  test('隐藏 CLI 快速入口直接执行 helper，不启动普通 CLI', async () => {
    writeCache()
    const bootstrap = join(import.meta.dir, '..', '..', 'bootstrap-entry.ts')
    const child = Bun.spawn(
      [process.execPath, 'run', bootstrap, '--git-credential-helper', 'get'],
      {
        cwd: join(import.meta.dir, '..', '..', '..'),
        env: { ...process.env, ...matchingEnv() },
        stdin: 'pipe',
        stdout: 'pipe',
        stderr: 'pipe',
      },
    )
    child.stdin.write(matchingRequest)
    child.stdin.end()

    const [exitCode, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ])
    expect(exitCode).toBe(0)
    expect(stdout).toBe(`username=oauth2\npassword=${TEST_TOKEN}\n\n`)
    expect(stderr).toBe('')
  })

  test('在既有 Git config 后追加 helper，不覆盖用户条目', () => {
    writeCache()
    const env: NodeJS.ProcessEnv = {
      LOOM_INTEGRATION_CREDENTIALS_PATH: cachePath,
      LOOM_SERVER_URL: 'https://lbs.example/base',
      ICODE_USER_ID: '42',
      ICODE_ADE_ID: '7',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'core.askPass',
      GIT_CONFIG_VALUE_0: 'false',
      GIT_CONFIG_KEY_1: 'http.sslVerify',
      GIT_CONFIG_VALUE_1: 'true',
    }

    appendIntegrationGitConfig(env, "/Applications/Agent Bundle/agent'cli")

    expect(env.GIT_CONFIG_COUNT).toBe('5')
    expect(env.GIT_CONFIG_KEY_0).toBe('core.askPass')
    expect(env.GIT_CONFIG_VALUE_0).toBe('false')
    expect(env.GIT_CONFIG_KEY_1).toBe('http.sslVerify')
    expect(env.GIT_CONFIG_VALUE_1).toBe('true')
    expect(env.GIT_CONFIG_KEY_2).toBe('credential.https://gitlab.example:8443/base.helper')
    expect(env.GIT_CONFIG_VALUE_2).toBe('')
    expect(env.GIT_CONFIG_KEY_3).toBe('credential.https://gitlab.example:8443/base.helper')
    expect(env.GIT_CONFIG_VALUE_3).toBe("!'/Applications/Agent Bundle/agent'\\''cli' --git-credential-helper")
    expect(env.GIT_CONFIG_KEY_4).toBe('credential.https://gitlab.example:8443/base.useHttpPath')
    expect(env.GIT_CONFIG_VALUE_4).toBe('true')
  })

  test('匹配 URL 时 ADE helper 先于既有 helper，其他 URL 仍沿用用户 helper', () => {
    if (process.platform === 'win32') return
    writeCache()
    const helperPath = join(root, 'loom-test-helper.sh')
    writeFileSync(helperPath, '#!/bin/sh\nprintf "username=ade\\npassword=ade-pass\\n\\n"\n')
    chmodSync(helperPath, 0o700)
    const env = matchingEnv({
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'credential.helper',
      GIT_CONFIG_VALUE_0: '!f() { printf "username=old\\npassword=old-pass\\n\\n"; }; f',
      GIT_TERMINAL_PROMPT: '0',
    })
    appendIntegrationGitConfig(env, helperPath)

    const matched = spawnSync('git', ['credential', 'fill'], {
      env: { ...process.env, ...env },
      input: matchingRequest,
      encoding: 'utf8',
    })
    expect(matched.status).toBe(0)
    expect(matched.stdout).toContain('password=ade-pass')
    expect(matched.stdout).not.toContain('old-pass')

    const unrelated = spawnSync('git', ['credential', 'fill'], {
      env: { ...process.env, ...env },
      input: matchingRequest
        .replace('host=gitlab.example:8443', 'host=github.example')
        .replace('path=base/team/repo.git', 'path=team/repo.git'),
      encoding: 'utf8',
    })
    expect(unrelated.status).toBe(0)
    expect(unrelated.stdout).toContain('password=old-pass')
  })

  test('无缓存路径或非法既有 count 时不修改 Git 环境', () => {
    const withoutPath: NodeJS.ProcessEnv = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'x', GIT_CONFIG_VALUE_0: 'y' }
    const withoutPathBefore = { ...withoutPath }
    appendIntegrationGitConfig(withoutPath, '/opt/loom')
    expect(withoutPath).toEqual(withoutPathBefore)

    const invalidCount: NodeJS.ProcessEnv = {
      LOOM_INTEGRATION_CREDENTIALS_PATH: cachePath,
      GIT_CONFIG_COUNT: 'not-a-number',
    }
    const invalidCountBefore = { ...invalidCount }
    appendIntegrationGitConfig(invalidCount, '/opt/loom')
    expect(invalidCount).toEqual(invalidCountBefore)
  })
})
