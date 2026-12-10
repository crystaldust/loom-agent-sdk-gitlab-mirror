import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { DocumentDraft, uploadDeepSeekDocument } from '../../examples/electron/document-attachments.js'

describe('Electron DeepSeek document uploads', () => {
  it.each([
    ['manual.pdf', 'text_recognition'],
    ['manual.doc', 'text_recognition'],
    ['manual.docx', 'rich_layout_recognition'],
  ] as const)('uploads %s with the selected parsing purpose before the file', async (name, purpose) => {
    const directory = mkdtempSync(join(tmpdir(), 'loom-document-upload-'))
    const path = join(directory, name)
    const data = 'example fixture bytes'
    writeFileSync(path, data)
    const request = vi.fn<typeof fetch>(async (url, options) => {
      expect(url).toBe('https://api.deepseek.com/files')
      expect(options).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer fixture-key' } })
      const form = options?.body as FormData
      expect(Array.from(form.keys())).toEqual(['purpose', 'expires_after[anchor]', 'expires_after[seconds]', 'file'])
      expect(form.get('purpose')).toBe(purpose)
      expect(form.get('expires_after[seconds]')).toBe('2592000')
      const file = form.get('file') as File
      expect(file.name).toBe(name)
      expect(await file.text()).toBe(data)
      return Response.json({ id: 'file-api-uploaded', expires_at: 2_000_000_000 })
    })
    try {
      await expect(uploadDeepSeekDocument(path, 'fixture-key', purpose, new AbortController().signal, request))
        .resolves.toEqual({ fileId: 'file-api-uploaded', expiresAt: 2_000_000_000_000 })
      expect(request).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(directory, { recursive: true })
    }
  })

  it('rejects a file replaced after selection before uploading any bytes', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'loom-document-replaced-'))
    const path = join(directory, 'manual.pdf')
    writeFileSync(path, 'original')
    const request = vi.fn<typeof fetch>(async () => Response.json({ id: 'file-api-uploaded' }))
    try {
      const draft = new DocumentDraft('fixture-key', request)
      const [selected] = await draft.select([path])
      renameSync(path, join(directory, 'old.pdf'))
      writeFileSync(path, 'changed')
      await expect(draft.upload([selected!.id], 'text_recognition')).rejects.toThrow('文件已变化')
      expect(request).not.toHaveBeenCalled()
    } finally {
      rmSync(directory, { recursive: true })
    }
  })

  it('reports an unreadable upload response without forwarding its contents', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'loom-document-response-'))
    const path = join(directory, 'manual.pdf')
    writeFileSync(path, 'example fixture bytes')
    const request = vi.fn<typeof fetch>(async () => new Response('unexpected proxy response'))
    try {
      await expect(uploadDeepSeekDocument(path, 'fixture-key', 'text_recognition', new AbortController().signal, request))
        .rejects.toThrow('DeepSeek 未返回有效的文件响应')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('rejects selections from another draft and revokes cleared selections', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'loom-document-draft-'))
    const path = join(directory, 'manual.pdf')
    writeFileSync(path, 'text')
    try {
      const first = new DocumentDraft('fixture-key')
      const other = new DocumentDraft('fixture-key')
      const [a] = await first.select([path])
      const [b] = await other.select([path])
      await expect(first.upload([b!.id], 'text_recognition')).rejects.toThrow('附件已失效')
      first.clear([a!.id])
      await expect(first.upload([a!.id], 'text_recognition')).rejects.toThrow('附件已失效')
      await expect(first.select(['/example/manual.png'])).rejects.toThrow('请选择 PDF、DOC 或 DOCX 文件')
    } finally {
      rmSync(directory, { recursive: true })
    }
  })
})
