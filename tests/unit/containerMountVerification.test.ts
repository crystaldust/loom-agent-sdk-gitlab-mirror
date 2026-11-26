import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { realpathCanonical } from '../../src/internalDeps.js'
import { canonicalizeHostWorkspaceIdentity, type InspectedMountEntry } from '../../src/container/mountUtils.js'
import { DockerCliAdapter } from '../../src/container/runtimeAdapter.js'
import { verifyAndMapContainerArtifactOnHost, verifyDockerExecutionTarget } from '../../src/container/targetVerifier.js'

let root: string | undefined

function workspace(): string {
  root = mkdtempSync(join(tmpdir(), 'loom-mount-verification-'))
  return realpathCanonical(root)
}

function mockProjectAdapter(hostPath: string, mounts: InspectedMountEntry[] = []) {
  return {
    inspectContainer: vi.fn(async () => ({
      id: 'a'.repeat(64), imageId: 'image', platform: 'linux', running: true, paused: false, restarting: false,
      mounts: [
        { type: 'bind', source: hostPath, destination: '/workspace', rw: true },
        { type: 'bind', source: '/sdk', destination: '/opt/loom', rw: false },
        ...mounts,
      ],
    })),
    inspectImage: async () => ({ id: 'image', os: 'linux', architecture: 'amd64' }),
    spawnExec: vi.fn(),
  }
}

function dockerInspectFixture(response: object): DockerCliAdapter {
  const binary = join(workspace(), 'docker-inspect-fixture')
  writeFileSync(binary, `#!/bin/sh\ncat <<'JSON'\n${JSON.stringify([response])}\nJSON\n`, { mode: 0o755 })
  return new DockerCliAdapter(binary)
}

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = undefined
})

describe('Docker inspect mount parsing', () => {
  it.skipIf(process.platform === 'win32')('includes tmpfs from Docker --tmpfs and --mount', async () => {
    const adapter = dockerInspectFixture({
      Mounts: [{ Type: 'tmpfs', Source: '', Destination: '/workspace/output', RW: true, Propagation: '' }],
      HostConfig: { Tmpfs: { '/workspace/cache': 'ro,size=1048576' } },
    })
    await expect(adapter.inspectContainer('project')).resolves.toMatchObject({
      mounts: expect.arrayContaining([
        { type: 'tmpfs', source: '', destination: '/workspace/output', rw: true },
        { type: 'tmpfs', source: '', destination: '/workspace/cache', rw: false },
      ]),
    })
  })

  it.skipIf(process.platform === 'win32')('rejects a bind mount with missing read-only evidence', async () => {
    const adapter = dockerInspectFixture({
      Mounts: [{ Type: 'bind', Source: '/sdk', Destination: '/opt/loom' }],
      HostConfig: { Tmpfs: null },
    })
    await expect(adapter.inspectContainer('project')).rejects.toMatchObject({
      code: 'runtime_unavailable', message: expect.stringContaining('Mounts.0.RW'),
    })
  })
})

describe('Docker mount verification', () => {
  it('maps a regular artifact whose name starts with two dots', async () => {
    const hostPath = workspace()
    const artifact = join(hostPath, '..report.json')
    writeFileSync(artifact, '{}')
    const verifiedTarget = await verifyDockerExecutionTarget({
      target: { kind: 'docker', containerId: 'project', mounts: [{ hostPath, containerPath: '/workspace' }] },
      workspaceRoot: '/workspace',
      skipBundleHostSourceCheck: true,
      adapter: mockProjectAdapter(hostPath),
    })
    const containerPath = '/workspace/..report.json'
    expect(verifyAndMapContainerArtifactOnHost({ verifiedTarget, realContainerPath: containerPath, expectedSize: 2 }))
      .toEqual({ ok: true, hostPath: artifact, containerPath })
  })

  it('rejects a non-boolean configured mount access mode before inspecting Docker', async () => {
    const hostPath = workspace()
    const adapter = mockProjectAdapter(hostPath)
    await expect(verifyDockerExecutionTarget({
      target: {
        kind: 'docker', containerId: 'project',
        mounts: [{ hostPath, containerPath: '/workspace', readOnly: 'true' as unknown as boolean }],
      },
      skipBundleHostSourceCheck: true,
      adapter,
    })).rejects.toMatchObject({ code: 'invalid_config', message: expect.stringContaining('readOnly') })
    expect(adapter.inspectContainer).not.toHaveBeenCalled()
  })

  it.each([true, false])('requires the declared read-only bind access mode (actual writable: %s)', async (rw) => {
    const hostPath = workspace()
    const referencePath = join(hostPath, 'reference')
    mkdirSync(referencePath)
    const verification = verifyDockerExecutionTarget({
      target: {
        kind: 'docker', containerId: 'project',
        mounts: [
          { hostPath, containerPath: '/workspace' },
          { hostPath: referencePath, containerPath: '/reference', readOnly: true },
        ],
      },
      workspaceRoot: '/workspace',
      skipBundleHostSourceCheck: true,
      adapter: mockProjectAdapter(hostPath, [{ type: 'bind', source: referencePath, destination: '/reference', rw }]),
    })
    if (rw) {
      await expect(verification).rejects.toMatchObject({ code: 'runtime_unavailable', message: expect.stringContaining('/reference') })
    } else {
      await expect(verification).resolves.toMatchObject({ normalizedWorkspaceRoot: '/workspace' })
    }
  })

  it.skipIf(process.platform === 'win32')('resolves configured directory symlinks and rejects links to files', () => {
    const hostPath = workspace()
    const directoryLink = join(hostPath, 'directory-link')
    symlinkSync(hostPath, directoryLink, 'dir')
    expect(canonicalizeHostWorkspaceIdentity(directoryLink)).toEqual(canonicalizeHostWorkspaceIdentity(hostPath))
    const file = join(hostPath, 'config.json')
    const fileLink = join(hostPath, 'file-link')
    writeFileSync(file, '{}')
    symlinkSync(file, fileLink)
    expect(() => canonicalizeHostWorkspaceIdentity(fileLink)).toThrow('not a directory')
  })
})
