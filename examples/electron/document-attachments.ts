import { randomUUID } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { basename, extname } from 'node:path'

export type DocumentParsing = 'text_recognition' | 'rich_layout_recognition'
export type DocumentSelection = { id: string; name: string }

export function isDocumentParsing(value: unknown): value is DocumentParsing {
  return value === 'text_recognition' || value === 'rich_layout_recognition'
}

export const documentExtensions = ['pdf', 'doc', 'docx']
const maxDocuments = 20
const maxFileBytes = 100 * 1024 * 1024
const retentionSeconds = 30 * 24 * 60 * 60
const uploadTimeoutMs = 245_000
const fileIdPattern = /^file-api-[A-Za-z0-9_-]{1,128}$/

type UploadedDocument = { fileId: string; expiresAt: number }

type DraftFile = DocumentSelection & {
  path: string
  stat: BigIntStats
  uploaded?: UploadedDocument & { parsing: DocumentParsing }
}

function checkDocument(stat: BigIntStats, expected?: BigIntStats): void {
  if (!stat.isFile() || stat.size === 0n || stat.size > maxFileBytes) {
    throw new Error('请选择不超过 100 MiB 的非空普通文件')
  }
  if (expected && (stat.dev !== expected.dev || stat.ino !== expected.ino || stat.size !== expected.size ||
    stat.ctimeNs !== expected.ctimeNs || stat.mtimeNs !== expected.mtimeNs)) {
    throw new Error('文件已变化，请重新选择')
  }
}

async function readDocument(path: string, signal: AbortSignal, expected?: BigIntStats): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted()
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await file.stat({ bigint: true })
    checkDocument(stat, expected)
    const buffer = new Uint8Array(Number(stat.size))
    let offset = 0
    while (offset < buffer.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
      if (!bytesRead) throw new Error('文件已变化，请重新选择')
      offset += bytesRead
    }
    checkDocument(await file.stat({ bigint: true }), stat)
    return buffer
  } finally {
    await file.close()
  }
}

export function supportsDocumentAttachments(baseUrl: string, model: string): boolean {
  return baseUrl.trim().replace(/\/+$/, '') === 'https://api.deepseek.com/anthropic' && model.trim() === 'deepseek-flash'
}

export async function uploadDeepSeekDocument(
  path: string,
  apiKey: string,
  parsing: DocumentParsing,
  signal: AbortSignal,
  request: typeof fetch = fetch,
  expected?: BigIntStats,
): Promise<UploadedDocument> {
  const bytes = await readDocument(path, signal, expected)
  signal.throwIfAborted()
  const uploadStartedAt = Date.now()
  const form = new FormData()
  form.append('purpose', parsing)
  form.append('expires_after[anchor]', 'created_at')
  form.append('expires_after[seconds]', String(retentionSeconds))
  form.append('file', new Blob([bytes]), basename(path))
  const uploadSignal = AbortSignal.any([signal, AbortSignal.timeout(uploadTimeoutMs)])
  let response: Response
  try {
    response = await request('https://api.deepseek.com/files', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      redirect: 'error',
      signal: uploadSignal,
    })
  } catch {
    signal.throwIfAborted()
    throw new Error(uploadSignal.aborted ? '等待 DeepSeek 解析超时' : '无法连接 DeepSeek Files API')
  }
  if (!response.ok) {
    await response.body?.cancel()
    if (response.status === 400) throw new Error('DeepSeek 无法解析此文件，请检查文件格式、页数和密码保护')
    if (response.status === 413) throw new Error('文件超过 DeepSeek 的大小限制')
    if (response.status === 429) throw new Error('DeepSeek 文件上传限流，请稍后重试')
    throw new Error(`DeepSeek 文件上传失败（HTTP ${response.status}）`)
  }
  let result: { id?: unknown; expires_at?: unknown } | null
  try {
    result = await response.json() as typeof result
  } catch {
    signal.throwIfAborted()
    throw new Error(uploadSignal.aborted ? '等待 DeepSeek 解析超时' : 'DeepSeek 未返回有效的文件响应')
  }
  signal.throwIfAborted()
  if (typeof result?.id !== 'string' || !fileIdPattern.test(result.id)) {
    throw new Error('DeepSeek 未返回有效的文件 ID')
  }
  const expiresAt = typeof result.expires_at === 'number' ? result.expires_at * 1000 : NaN
  return {
    fileId: result.id,
    expiresAt: Number.isSafeInteger(expiresAt) && expiresAt > 0 ? expiresAt : uploadStartedAt + retentionSeconds * 1000,
  }
}

export class DocumentDraft {
  private files: DraftFile[] = []
  private controller?: AbortController
  private selectedParsing?: DocumentParsing

  constructor(private readonly apiKey: string, private readonly request: typeof fetch = fetch) {}

  get uploading(): boolean {
    return this.controller !== undefined
  }

  get selection(): DocumentSelection[] {
    return this.files.map(({ id, name }) => ({ id, name }))
  }

  get parsingMode(): DocumentParsing | undefined {
    return this.selectedParsing
  }

  async select(paths: string[]): Promise<DocumentSelection[]> {
    if (this.uploading) throw new Error('正在上传文档')
    if (paths.length > maxDocuments) throw new Error(`每轮最多附加 ${maxDocuments} 份文档`)
    if (paths.some(path => !documentExtensions.includes(extname(path).slice(1).toLowerCase()))) {
      throw new Error('请选择 PDF、DOC 或 DOCX 文件')
    }
    const files = await Promise.all(paths.map(async path => {
      const name = basename(path)
      const stat = await lstat(path, { bigint: true }).catch(() => {
        throw new Error(`${name}：无法读取文件`)
      })
      checkDocument(stat)
      return { id: randomUUID(), path, name, stat }
    }))
    if (this.uploading) throw new Error('正在上传文档')
    this.files = files
    return this.selection
  }

  clear(ids: string[]): boolean {
    if (this.uploading || !this.matches(ids)) return false
    this.files = []
    return true
  }

  private matches(ids: string[]): boolean {
    return ids.length === this.files.length && ids.every((id, index) => id === this.files[index]?.id)
  }

  setParsingMode(ids: string[], parsing: DocumentParsing): void {
    if (this.uploading) throw new Error('正在上传文档')
    if (!this.matches(ids)) {
      throw new Error('附件已失效，请重新选择')
    }
    this.selectedParsing = parsing
  }

  async upload(ids: string[], parsing: DocumentParsing): Promise<UploadedDocument[]> {
    this.setParsingMode(ids, parsing)
    const files = this.files
    const controller = new AbortController()
    this.controller = controller
    try {
      const documents: UploadedDocument[] = []
      for (const file of files) {
        try {
          if (file.uploaded?.parsing !== parsing || file.uploaded.expiresAt <= Date.now()) {
            const uploaded = await uploadDeepSeekDocument(
              file.path, this.apiKey, parsing, controller.signal, this.request, file.stat,
            )
            file.uploaded = { ...uploaded, parsing }
          }
          documents.push(file.uploaded)
        } catch (error) {
          controller.signal.throwIfAborted()
          const message = error instanceof Error && !('code' in error) ? error.message : '无法读取文件'
          throw new Error(`${file.name}：${message}`)
        }
      }
      controller.signal.throwIfAborted()
      return documents
    } finally {
      this.controller = undefined
    }
  }

  cancel(): void {
    this.controller?.abort(new Error('文档上传已取消'))
  }
}
