import { app, dialog, nativeImage, type BrowserWindow } from 'electron'
import { spawnSync } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const samples = ['文字 样本.pdf', '扫描 样本.pdf', '到货 验收.docx'] as const
const promptFor = (name: string) => `请核对本次上传的文档样本 ${name}`
const answer = (index: number) => '已核对附件内容 ' + (index + 1)
const smokePng = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGNQKdn8//9/BiAGsgA64AiRFxni0QAAAABJRU5ErkJggg=='

type Block = {
  type?: string; text?: string; content?: unknown; tool_use_id?: string; is_error?: boolean
  source?: { type?: string; media_type?: string; data?: string }
}

function hasImage(blocks: Block[]): boolean {
  return blocks.some(block => block.type === 'image' && block.source?.type === 'base64' &&
    block.source.media_type === 'image/png' && block.source.data === smokePng)
}

export function documentSmokeReply(messages: { role: string; content: unknown }[]) {
  const last = messages.at(-1)
  if (last?.role !== 'user' || !Array.isArray(last.content)) return
  const blocks: Block[] = last.content
  const latestBlocks = [...blocks].reverse()
  const currentText = latestBlocks.find(block => block.type === 'text' && samples.some(name => block.text?.includes(promptFor(name))))?.text
  const currentIndex = samples.findIndex(name => currentText?.includes(promptFor(name)))
  const result = latestBlocks.find(block => block.type === 'tool_result' &&
    (currentIndex < 0 ? block.tool_use_id?.startsWith('smoke_document_') : block.tool_use_id === 'smoke_document_' + currentIndex))
  if (result) {
    const index = samples.findIndex((_, i) => result.tool_use_id === 'smoke_document_' + i)
    const text = JSON.stringify(result.content ?? '')
    const resultBlocks: Block[] = Array.isArray(result.content) ? result.content : []
    const images = [...blocks, ...resultBlocks].filter(b => b.type === 'image')
    const image = images[0]?.source
    const size = image?.type === 'base64' && image.media_type === 'image/jpeg' && image.data
      ? nativeImage.createFromBuffer(Buffer.from(image.data, 'base64')).getSize() : undefined
    const valid = index === 1 ? images.length === 1 && size && size.width > 0 && size.height === 2 * size.width
      : index === 2 ? ['青松仓库', '蓝色阀门', '十七件', '铜制接头', '三十二件'].every(value => text.includes(value))
      : index === 0 && text.includes('NATIVE-PDF-7319 page 1')
    return { text: valid && !result.is_error ? answer(index) : '文档读取结果与样本不符' }
  }
  if (!currentText) return
  const metadata = currentText.match(/SDK attachments: ([^\r\n]+)/)?.[1]
  const attachments: Array<{ id: string; name: string }> = metadata ? JSON.parse(metadata) : []
  const document = attachments.find(attachment => samples.some(name => attachment.name === name))
  const index = samples.findIndex(name => document?.name === name)
  if (!document || index !== currentIndex || !document.id || currentText.includes('@"') ||
      /青松仓库|蓝色阀门|NATIVE-PDF-7319/.test(currentText) || blocks.some(b => b.type === 'document') ||
      (index === 2 && !hasImage(blocks))) {
    return { text: '附件缺少 SDK 引用、图片或错误发送了原始文档' }
  }
  return {
    id: 'smoke_document_' + index,
    input: { attachment_id: document.id, ...(index === 1 ? { pages: '2', pdf_mode: 'image' } : {}) },
  }
}

export async function checkDocumentUpload(window: BrowserWindow, wait: (condition: string, label: string) => Promise<void>) {
  const run = (code: string) => window.webContents.executeJavaScript(code)
  await wait('!connectBtn.disabled && workspaceInput.value.length > 0', 'document session settings')
  await run('ephemeralCheckbox.checked = true; imageInputCheckbox.checked = true; connectBtn.click()')
  await wait('!attachBtn.disabled', 'attach files button')
  const imagePath = join(app.getPath('userData'), '附件测试.png')
  await writeFile(imagePath, Buffer.from(smokePng, 'base64'))
  const original = dialog.showOpenDialog
  try {
    for (const [index, name] of samples.entries()) {
      if (index === 1 && (spawnSync('pdftoppm', ['-v']).error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        console.log('ELECTRON_PDF_SCAN_SKIPPED: pdftoppm unavailable')
        continue
      }
      const filePaths = [join(__dirname, '..', 'tests', 'fixtures', name), ...(index === 2 ? [imagePath] : [])]
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths })
      await run('attachBtn.click()')
      await wait(`!attachmentDraft.hidden && attachmentDraft.children.length === ${filePaths.length}
        && attachmentDraft.textContent.includes(${JSON.stringify(name)})`, 'selected ' + name)
      await run(`promptInput.value = ${JSON.stringify(promptFor(name))}; sendBtn.click()`)
      try {
        await wait(`attachmentDraft.hidden && !sendBtn.disabled && [...document.querySelectorAll('#messages .msg.assistant')]
          .some(node => node.textContent.includes(${JSON.stringify(answer(index))}))`, 'model received ' + name)
      } catch (error) {
        const lastMessages = await run(`[...document.querySelectorAll('#messages .msg')].slice(-3).map(node => node.textContent.slice(0, 500))`)
        throw new Error(`未收到附件 ${name} 的验证回复：${JSON.stringify(lastMessages)}`, { cause: error })
      }
      await wait(`[...document.querySelectorAll('#messages .msg.user .attachment-list')]
        .some(node => node.textContent.includes(${JSON.stringify(name)})
          && node.children.length === ${filePaths.length})`, 'attachment history shows ' + name)
      console.log(index === 2 ? 'ELECTRON_DOCX_UPLOAD_OK:' : 'ELECTRON_PDF_UPLOAD_OK:', name)
    }
  } finally {
    dialog.showOpenDialog = original
  }
}
