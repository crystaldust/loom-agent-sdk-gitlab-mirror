import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { dockerAttachmentWorkspace, pinDockerTarget } from '../../examples/electron/docker-attachment.js'
import { prepareDocumentReference, selectDocument } from '../../examples/electron/document-attachment.js'

// Opt in with an already-local Linux image containing sh and coreutils (no pull).
const image = process.env.LOOM_TEST_PDF_DOCKER_IMAGE
it.skipIf(!image)('preserves selected document bytes and enforces private copies for the runtime UID', async () => {
  const root = realpathSync(mkdtempSync(join(process.cwd(), 'dist', 'pdf-uid-')))
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  chmodSync(workspace, 0o777)
  const docker = (...args: string[]) => execFileSync('docker', args)
  let id: string | undefined
  try {
    const file = join(process.cwd(), 'examples/electron/tests/fixtures/文字 样本.pdf')
    const secondFixture = join(process.cwd(), 'examples/electron/tests/fixtures/扫描 样本.pdf')
    const nested = join(workspace, 'receipts')
    const secondDirectory = join(root, 'other-receipts')
    mkdirSync(nested)
    mkdirSync(secondDirectory)
    copyFileSync(secondFixture, join(secondDirectory, 'selected.pdf'))
    copyFileSync(file, join(nested, 'selected.pdf'))
    copyFileSync(file, join(workspace, 'selected.pdf'))
    id = docker('run', '-d', '--pull=never', '--network=none', '--cap-drop=ALL', '--user', '31001:31001',
      '--tmpfs', '/native:mode=1777', '--mount', 'type=bind,source=' + workspace + ',target=/workspace',
      '--mount', 'type=bind,source=' + secondDirectory + ',target=/workspace/receipts,readonly', '--', image!, 'sleep', '120').toString().trim()
    const mounts = [{ hostPath: workspace, containerPath: '/workspace', readOnly: false }]
    const user = '31002:31002'
    const target = await pinDockerTarget({ kind: 'docker', mounts, containerId: id.slice(0, 12), user })
    expect(target.containerId).toBe(id)
    const run = (...args: string[]) => docker('exec', '--user', user, '--', id!, ...args)
    const ordinary = await prepareDocumentReference(await selectDocument(join(workspace, 'selected.pdf')), '/workspace', target)
    try {
      copyFileSync(secondFixture, join(workspace, 'selected.pdf'))
      expect(ordinary.mention).toMatch(/^@"\/workspace\/pdf-attachment-[^/]+\/selected\.pdf"$/)
      expect(run('cat', ordinary.mention.slice(2, -1))).toEqual(readFileSync(file))
    } finally {
      await ordinary.discard?.()
    }
    // Check the test mount without exposing the other document to the attachment reader.
    const otherSize = readFileSync(secondFixture).length
    expect(otherSize).not.toBe(readFileSync(file).length)
    expect(run('stat', '-c', '%s', '/workspace/receipts/selected.pdf').toString().trim()).toBe(String(otherSize))
    const staged = await prepareDocumentReference(await selectDocument(join(nested, 'selected.pdf')), '/workspace', target)
    try {
      expect(staged.mention).toMatch(/^@"\/workspace\/pdf-attachment-[^/]+\/selected\.pdf"$/)
      expect(run('cat', staged.mention.slice(2, -1))).toEqual(readFileSync(file))
    } finally {
      await staged.discard?.()
    }
    // Container-native tmpfs avoids any UID translation by the desktop VM.
    // Same private modes as the former host writer, same two numeric UIDs.
    docker('exec', '--', id, 'sh', '-ec', 'umask 077; mkdir /native/control; printf content > /native/control/other.pdf; mkdir /native/shared; chmod 2777 /native/shared')
    expect(() => run('cat', '/native/control/other.pdf')).toThrow(/Permission denied/)
    const fd = await open(file, 'r')
    try {
      const size = (await fd.stat()).size
      const discard = await dockerAttachmentWorkspace(target, '/native/shared').copy('pdf-attachment-native', 'same.pdf', fd, size)
      expect(run('cat', '/native/shared/pdf-attachment-native/same.pdf')).toEqual(readFileSync(file))
      docker('exec', '--', id, 'test', '!', '-r', '/native/shared/pdf-attachment-native/same.pdf')
      expect(run('stat', '-c', '%a', '/native/shared/pdf-attachment-native').toString().trim()).toBe('700')
      await discard()
      // A create error after mkdir (Linux NAME_MAX) must not leave an empty directory.
      await expect(dockerAttachmentWorkspace(target, '/native/shared').copy('pdf-attachment-failed', 'a'.repeat(256), fd, size)).rejects.toThrow()
      run('test', '!', '-e', '/native/shared/pdf-attachment-failed')
    } finally {
      await fd.close()
    }
    // Simulate a longer source at copy time. Only bytes from the selected size
    // may reach the destination while prepareDocumentReference verifies the source again.
    const grown = await open(file, 'r')
    try {
      const discard = await dockerAttachmentWorkspace(target, '/native/shared').copy('pdf-attachment-grown', 'grown.pdf', grown, 5)
      expect(run('cat', '/native/shared/pdf-attachment-grown/grown.pdf').toString()).toBe('%PDF-')
      await discard()
    } finally {
      await grown.close()
    }
    // Exercise the real external selection + bind-mount handoff as well.
    for (const source of [file, join(process.cwd(), 'examples/electron/tests/fixtures/到货 验收.docx')]) {
      const prepared = await prepareDocumentReference(await selectDocument(source), '/workspace', target)
      const path = prepared.mention.slice(2, -1)
      const directory = path.slice(0, path.lastIndexOf('/'))
      expect(run('cat', path)).toEqual(readFileSync(source))
      expect(run('stat', '-c', '%u:%a', path).toString().trim()).toBe('31002:600')
      expect(run('stat', '-c', '%u:%a', directory).toString().trim()).toBe('31002:700')
      docker('exec', '--', id, 'test', '!', '-r', path)
      await prepared.discard?.()
      run('test', '!', '-e', directory)
    }
  } finally {
    if (id) docker('rm', '-f', id)
    rmSync(root, { recursive: true, force: true })
  }
}, 30_000)
