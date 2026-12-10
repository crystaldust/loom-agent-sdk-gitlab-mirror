import { dialog, nativeImage, type BrowserWindow } from 'electron'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const samples = ['文字 样本.pdf', '扫描 样本.pdf'] as const
const prompt = '请核对本次上传的 PDF 样本'
const answer = (index: number) => '已核对附件内容 ' + (index + 1)

type Block = {
  type?: string; text?: string; content?: unknown; tool_use_id?: string; is_error?: boolean
  source?: { type?: string; media_type?: string; data?: string }
}
export function pdfSmokeReply(messages: { role: string; content: unknown }[]) {
  const last = messages.at(-1)
  if (last?.role !== 'user' || !Array.isArray(last.content)) return
  const blocks: Block[] = last.content
  const result = blocks.find(b => b.type === 'tool_result' && b.tool_use_id?.startsWith('smoke_pdf_'))
  if (result) {
    const scan = result.tool_use_id === 'smoke_pdf_1'
    const images = blocks.filter(b => b.type === 'image')
    const image = images[0]?.source
    const size = image?.type === 'base64' && image.media_type === 'image/jpeg' && image.data
      ? nativeImage.createFromBuffer(Buffer.from(image.data, 'base64')).getSize() : undefined
    const valid = scan ? images.length === 1 && size && size.width > 0 && size.height === 2 * size.width
      : JSON.stringify(result.content ?? '').includes('NATIVE-PDF-7319 page 1')
    return { text: valid && !result.is_error ? answer(scan ? 1 : 0) : 'PDF 读取结果与样本不符' }
  }
  const texts = blocks.filter(b => b.type === 'text').map(b => b.text ?? '').join('\n')
  if (!texts.includes(prompt)) return
  const path = texts.match(/Referenced PDF: (.*?) \(/)?.[1]
  const index = samples.findIndex(name => path?.endsWith(name))
  if (!path || index < 0 || !texts.includes('@"./pdf-attachment-') || blocks.some(b => b.type === 'document')) {
    return { text: '附件缺少工作区引用或误发了原始文档' }
  }
  return { id: 'smoke_pdf_' + index, input: { file_path: path, ...(index === 1 ? { pages: '2', pdf_mode: 'image' } : {}) } }
}

export async function checkPdfUpload(window: BrowserWindow, wait: (condition: string, label: string) => Promise<void>) {
  const run = (code: string) => window.webContents.executeJavaScript(code)
  await wait('!connectBtn.disabled && workspaceInput.value.length > 0', 'PDF session settings')
  await run('ephemeralCheckbox.checked = true; connectBtn.click()')
  await wait('!attachPdfBtn.disabled', 'PDF upload button')
  const original = dialog.showOpenDialog
  try {
    for (const [index, name] of samples.entries()) {
      if (index === 1 && (spawnSync('pdftoppm', ['-v']).error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
        console.log('ELECTRON_PDF_SCAN_SKIPPED: pdftoppm unavailable')
        continue
      }
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [join(__dirname, '..', 'tests', 'fixtures', name)] })
      await run('attachPdfBtn.click()')
      await wait('!pdfDraft.hidden && pdfName.textContent === ' + JSON.stringify(name), 'selected ' + name)
      await run(`promptInput.value = ${JSON.stringify(prompt)}; sendBtn.click()`)
      await wait(`pdfDraft.hidden && !sendBtn.disabled && [...document.querySelectorAll('#messages .msg.assistant')]
        .some(node => node.textContent.includes(${JSON.stringify(answer(index))}))`, 'model received ' + name)
      console.log('ELECTRON_PDF_UPLOAD_OK:', name)
    }
  } finally {
    dialog.showOpenDialog = original
  }
}
