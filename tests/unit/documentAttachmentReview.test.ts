import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { prepareDocumentReference, selectDocument } from '../../examples/electron/document-attachment.js'

it('aborts an in-flight local DOCX copy and removes the partial copy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loom-docx-cancel-'))
  const workspace = join(root, 'workspace')
  mkdirSync(workspace)
  const source = join(root, '签章.docx')
  cpSync(new URL('../../examples/electron/tests/fixtures/到货验收（签章样本）.docx', import.meta.url), source)
  const handle = await open(source, 'r')
  const prototype = Object.getPrototypeOf(handle) as Pick<typeof handle, 'createReadStream'>
  await handle.close()
  const controller = new AbortController()
  const original = prototype.createReadStream
  const reads = vi.spyOn(prototype, 'createReadStream').mockImplementationOnce(function (this: typeof handle, options) {
    const stream = original.call(this, options)
    stream.once('data', () => controller.abort())
    return stream
  })
  try {
    const selected = await selectDocument(source)
    await expect(prepareDocumentReference(selected, workspace, undefined, controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(reads).toHaveBeenCalledOnce()
    expect(readdirSync(workspace)).toEqual([])
  } finally {
    reads.mockRestore()
    rmSync(root, { recursive: true, force: true })
  }
})
