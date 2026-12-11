import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync, strFromU8, strToU8, zipSync } from 'fflate'
import { afterEach, expect, it } from 'vitest'
import { readDocxImage, readDocxText } from '../../runtime/icode/src/utils/docxText.js'

const sample = readFileSync(new URL('../../examples/electron/tests/fixtures/到货验收（签章样本）.docx', import.meta.url))
const png = Buffer.from(unzipSync(sample)['word/media/image1.png']!)
const folders: string[] = []
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true })
})
function withDrawing(replace: (drawing: string) => string) {
  const parts = unzipSync(sample)
  const xml = 'word/document.xml'
  parts[xml] = strToU8(strFromU8(parts[xml]!).replace(/<w:drawing>[\s\S]*?<\/w:drawing>/, replace))
  const dir = mkdtempSync(join(tmpdir(), 'loom-docx-drawing-'))
  folders.push(dir)
  const path = join(dir, 'stamp.docx')
  writeFileSync(path, zipSync(parts))
  return path
}
const signal = () => new AbortController().signal
const finalLine = async (path: string) => (await readDocxText(path, 7, 1, 1024, signal())).content
const marker = '[内嵌图片，未读取：docx_image=1]'
const fallback = '<mc:Fallback><w:t>兼容说明</w:t></mc:Fallback>'

it.each(['transitional', 'strict'])('selects a supported %s DrawingML picture before the compatibility fallback', async variant => {
  const base = variant === 'strict' ? 'http://purl.oclc.org/ooxml/drawingml/' : 'http://schemas.openxmlformats.org/drawingml/2006/'
  const path = withDrawing(drawing => {
    const image = drawing.replaceAll('http://schemas.openxmlformats.org/drawingml/2006/', base)
    return '<mc:AlternateContent xmlns:image="' + base + 'picture" xmlns:art="' + base + 'main" xmlns:wp="' + base + 'wordprocessingDrawing">' +
      '<mc:Choice Requires="image art wp">' + image + '</mc:Choice>' + fallback + '</mc:AlternateContent>'
  })
  expect(await finalLine(path)).toBe('验收签章：' + marker)
  await expect(readDocxImage(path, 1, signal())).resolves.toEqual(png)
  await expect(readDocxImage(path, 2, signal())).rejects.toThrow('No such DOCX image')
})

it('selects a VML picture choice and ignores an unsupported choice with an additional namespace', async () => {
  const vmlPicture = '<w:pict><v:shape id="seal"><v:imagedata r:id="rId9"/></v:shape></w:pict>'
  const path = withDrawing(() => '<mc:AlternateContent xmlns:other="urn:unsupported">' +
    '<mc:Choice Requires="v other"><w:t>未支持的选择</w:t></mc:Choice>' +
    '<mc:Choice Requires="v">' + vmlPicture + '</mc:Choice>' + fallback + '</mc:AlternateContent>')
  expect(await finalLine(path)).toBe('验收签章：' + marker)
  await expect(readDocxImage(path, 1, signal())).resolves.toEqual(png)
})

it.each(['wp:docPr', 'pic:cNvPr'])('excludes a drawing explicitly hidden by %s from visible image numbering', async element => {
  const path = withDrawing(drawing => drawing.replace('<' + element + ' ', '<' + element + ' hidden="1" ') +
    '<w:t>可见签章</w:t>' + drawing)
  expect(await finalLine(path)).toBe('验收签章：可见签章' + marker)
  await expect(readDocxImage(path, 2, signal())).rejects.toThrow('No such DOCX image')
})

it('excludes pictures inside an explicitly hidden VML group and resumes after the group', async () => {
  const picture = '<v:shape><v:imagedata r:id="rId9"/></v:shape>'
  const path = withDrawing(() => '<w:pict><v:group style="position:absolute; visibility: hidden">' + picture +
    '</v:group></w:pict><w:t>可见签章</w:t><w:pict>' + picture + '</w:pict>')
  expect(await finalLine(path)).toBe('验收签章：可见签章' + marker)
  await expect(readDocxImage(path, 2, signal())).rejects.toThrow('No such DOCX image')
})

it('never selects a hidden run picture, and numbers the next visible run from one', async () => {
  const hide = (drawing: string) => '<w:rPr><w:vanish/></w:rPr><w:t>内部签章</w:t>' + drawing
  const hiddenOnly = withDrawing(hide)
  await expect(readDocxImage(hiddenOnly, 1, signal())).rejects.toThrow('No such DOCX image')
  const mixed = withDrawing(drawing => hide(drawing) + '</w:r><w:r><w:t>公开签章</w:t>' + drawing)
  expect(await finalLine(mixed)).toBe('验收签章：公开签章' + marker)
  await expect(readDocxImage(mixed, 1, signal())).resolves.toEqual(png)
  await expect(readDocxImage(mixed, 2, signal())).rejects.toThrow('No such DOCX image')
})
