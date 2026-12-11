import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, expect, it, vi } from 'vitest'
import { readDocxText, readDocxImage } from '../../runtime/icode/src/utils/docxText.js'
import { ZipFile } from '../../runtime/icode/node_modules/yauzl'

const sample = fileURLToPath(new URL('../../examples/electron/tests/fixtures/到货 验收.docx', import.meta.url))
const temp: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of temp.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const word = 'http://purl.oclc.org/ooxml/wordprocessingml/main'
const mime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
const paragraph = (text: string) => '<x:p><x:r><x:t>' + text + '</x:t></x:r></x:p>'
function docx(body: string, opts: { mime?: string; external?: boolean; doctype?: boolean; utf16?: boolean; styles?: string } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'docx-read-'))
  temp.push(dir)
  const path = join(dir, 'article.docx')
  const main = (opts.doctype ? '<!DOCTYPE document>' : '') + '<x:document xmlns:x="' + word + '"><x:body>' + body + '</x:body></x:document>'
  writeFileSync(path, zipSync({
    '_rels/.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument" Target="parts/article.xml" ' + (opts.external ? 'TargetMode="External"' : '') + '/></Relationships>'),
    '[Content_Types].xml': strToU8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/parts/article.xml" ContentType="' + (opts.mime ?? mime) + '"/>' +
      (opts.styles ? '<Override PartName="/parts/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' : '') + '</Types>'),
    'parts/article.xml': opts.utf16 ? Buffer.from('\uFEFF' + main, 'utf16le') : strToU8(main),
    'word/header1.xml': strToU8(paragraph('不得包含的页眉')),
    ...(opts.styles ? {
      'parts/_rels/article.xml.rels': strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s1" Type="http://purl.oclc.org/ooxml/officeDocument/relationships/styles" Target="styles.xml"/></Relationships>'),
      'parts/styles.xml': strToU8('<x:styles xmlns:x="' + word + '">' + opts.styles + '</x:styles>'),
    } : {}),
  }))
  return path
}
const read = (path: string, offset = 1, limit?: number, budget = 256 * 1024, signal = new AbortController().signal) =>
  readDocxText(path, offset, limit, budget, signal)

it('preserves Chinese runs and table rows, and selects numbered logical lines', async () => {
  await expect(read(sample, 2, 4)).resolves.toEqual({
    startLine: 2, numLines: 4, totalLines: 6,
    content: '本次验收地点为青松仓库。\n物料\t到货数量\n蓝色阀门\t十七件\n铜制接头\t三十二件',
  })
})
it('follows the internal main part with strict namespaces, UTF-16 and escaped XML text', async () => {
  const path = docx(paragraph('甲&amp;乙') + '<x:del>' + paragraph('已删除') + '</x:del>' + paragraph('尾段'), { utf16: true })
  await expect(read(path)).resolves.toMatchObject({ content: '甲&乙\n尾段' })
})
it('honors direct run vanish values and ignores historical or foreign properties', async () => {
  const run = (properties: string, content: string) =>
    '<x:r><x:rPr>' + properties + '</x:rPr>' + content + '</x:r>'
  const hidden = ['<x:vanish/>', '<x:vanish xmlns:other="urn:other" other:val="off"/>',
    ...['1', 'true', 'on'].map(v => '<x:vanish x:val="' + v + '"/>')]
  const visible = [...['0', 'false', 'off'].map(v => '<x:vanish x:val="' + v + '"/>'),
    '<x:rPrChange x:id="1" x:author="test"><x:rPr><x:vanish/></x:rPr></x:rPrChange>',
    '<other:vanish xmlns:other="urn:other"/>']
  const body = '<x:p><x:pPr><x:rPr><x:vanish/></x:rPr></x:pPr>' +
    hidden.map(prop => run(prop, '<x:t>内部备注</x:t><x:tab/><x:br/>')).join('') +
    visible.map(prop => run(prop, '<x:t>公开</x:t>')).join('') + '</x:p>'
  expect(await read(docx(body))).toMatchObject({ content: '公开'.repeat(visible.length), totalLines: 1 })
})
it('omits hidden content inherited through a DOCX character style', async () => {
  const styles = '<x:style x:type="character" x:styleId="Root"><x:rPr><x:vanish/></x:rPr></x:style>' +
    '<x:style x:type="character" x:styleId="Derived"><x:basedOn x:val="Root"/></x:style>'
  const path = docx('<x:p><x:r><x:rPr><x:rStyle x:val="Derived"/></x:rPr><x:t>隐含文字</x:t></x:r>' +
    '<x:r><x:t>可见文字</x:t></x:r></x:p>', { styles })
  await expect(read(path)).resolves.toMatchObject({ content: '可见文字' })
})
it('fails closed for an unresolved DOCX style inheritance chain', async () => {
  const styles = '<x:style x:type="character" x:styleId="Derived"><x:basedOn x:val="Missing"/></x:style>'
  const path = docx('<x:p><x:r><x:rPr><x:rStyle x:val="Derived"/></x:rPr><x:t>未知可见性</x:t></x:r></x:p>', { styles })
  await expect(read(path)).rejects.toThrow('style visibility cannot be verified')
})
it('distinguishes paragraph tab stops from tabs in visible runs', async () => {
  const p = '<x:p><x:pPr><x:tabs><x:tab x:pos="720"/></x:tabs></x:pPr><x:r><x:t>甲</x:t><x:tab/><x:t>乙</x:t></x:r></x:p>'
  await expect(read(docx(p))).resolves.toMatchObject({ content: '甲\t乙' })
})
it('selects one compatible Word representation and uses fallback text for unsupported extensions', async () => {
  const branch = (requires: string, value: string) => '<mc:Choice Requires="' + requires + '">' + paragraph(value) + '</mc:Choice>'
  const alternate = (choices: string, value: string) =>
    '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:ext="urn:unhandled">' +
      choices + '<mc:Fallback>' + paragraph(value) + '</mc:Fallback></mc:AlternateContent>'
  const xml = alternate(branch('ext', '未支持的表示'), '可读正文') +
    alternate(branch('x ext', '未满足全部条件') + branch('x', '首选正文') + branch('x', '重复正文'), '旧正文')
  await expect(read(docx(xml))).resolves.toMatchObject({ content: '可读正文\n首选正文', totalLines: 2 })
})
it('enforces the UTF-8 budget on selected lines and permits a smaller range', async () => {
  const path = docx(paragraph('采购') + paragraph('完'))
  await expect(read(path, 1, undefined, 9)).rejects.toThrow('Read budget')
  await expect(read(path, 1, undefined, 10)).resolves.toMatchObject({ content: '采购\n完' })
  await expect(read(path, 2, 1, 3)).resolves.toMatchObject({ content: '完' })
})
it('refuses an oversized main XML part before reading its text', async () => {
  const path = docx(paragraph('x'.repeat(8 * 1024 * 1024)))
  await expect(read(path, 1, 1)).rejects.toThrow('decompression limit')
})
it.each([
  [{ mime: 'application/xml' }, /DOCX main document/],
  [{ external: true }, /relationship/],
  [{ doctype: true }, /DOCTYPE/],
] as const)('rejects unsupported document packages %j', async (options, error) => {
  await expect(read(docx(paragraph('正文'), options))).rejects.toThrow(error)
})
it('stops an in-flight read and closes the archive when cancelled', async () => {
  const controller = new AbortController()
  const open = ZipFile.prototype.openReadStreamPromise
  const close = vi.spyOn(ZipFile.prototype, 'close')
  vi.spyOn(ZipFile.prototype, 'openReadStreamPromise').mockImplementation(async function (entry, options) {
    const stream = await open.call(this, entry, options)
    if (entry.fileName === 'word/document.xml') controller.abort()
    return stream
  })
  await expect(read(sample, 1, undefined, 1000, controller.signal)).rejects.toThrow(/abort/i)
  expect(close).toHaveBeenCalledTimes(1)
})

it('preserves merged and omitted table columns in the selected row', async () => {
  const rowProps = '<x:trPr><x:gridBefore x:val="1"/><x:gridAfter x:val="2"/></x:trPr>'
  const merged = '<x:tc><x:tcPr><x:gridSpan x:val="2"/></x:tcPr>' + paragraph('合计') + '</x:tc>'
  const cell = '<x:tc>' + paragraph('十七件') + '</x:tc>'
  const table = '<x:tbl><x:tr>' + rowProps + merged + cell + '</x:tr></x:tbl>'
  await expect(read(docx(table))).resolves.toMatchObject({ content: '\t合计\t\t十七件\t\t', numLines: 1 })
})

it('accounts for a table span before expanding it and skips unselected rows', async () => {
  const merged = '<x:tc><x:tcPr><x:gridSpan x:val="90"/></x:tcPr>' + paragraph('甲') + '</x:tc>'
  const path = docx('<x:tbl><x:tr>' + merged + '</x:tr></x:tbl>' + paragraph('乙'))
  await expect(read(path, 1, 1, 6)).rejects.toThrow('Read budget')
  await expect(read(path, 2, 1, 3)).resolves.toMatchObject({ content: '乙' })
})

it('isolates the widths of cells in nested tables', async () => {
  const cell = (text: string) => '<x:tc>' + paragraph(text) + '</x:tc>'
  const inner = '<x:tbl><x:tr><x:trPr><x:gridBefore x:val="1"/></x:trPr>' + cell('子') + '</x:tr></x:tbl>'
  const outer = '<x:tbl><x:tr><x:tc><x:tcPr><x:gridSpan x:val="2"/></x:tcPr>' + inner + '</x:tc>' + cell('末') + '</x:tr></x:tbl>'
  await expect(read(docx(outer))).resolves.toMatchObject({ content: ' 子\t\t末', numLines: 1 })
})

it('keeps in-cell tabs inside their cell while retaining tabs in ordinary paragraphs', async () => {
  const p = '<x:p><x:r><x:t>甲</x:t><x:tab/><x:t>乙\t丙</x:t></x:r></x:p>'
  const table = '<x:tbl><x:tr><x:tc>' + p + '</x:tc><x:tc>' + paragraph('右列') + '</x:tc></x:tr></x:tbl>'
  await expect(read(docx(p + table))).resolves.toMatchObject({ content: '甲\t乙\t丙\n甲 乙 丙\t右列', totalLines: 2 })
})

it('separates paragraphs, adjacent nested tables and their rows inside one cell', async () => {
  const row = (text: string) => '<x:tr><x:tc>' + paragraph(text) + '</x:tc></x:tr>'
  const inner = (...labels: string[]) => '<x:tbl>' + labels.map(row).join('') + '</x:tbl>'
  const body = paragraph('说明') + inner('第一行', '第二行') + inner('另一张表') + paragraph('结尾')
  const outer = '<x:tbl><x:tr><x:tc>' + body + '</x:tc><x:tc>' + paragraph('右列') + '</x:tc></x:tr></x:tbl>'
  await expect(read(docx(outer))).resolves.toMatchObject({ content: '说明 第一行 第二行 另一张表 结尾\t右列', numLines: 1 })
})

const signed = fileURLToPath(new URL('../../examples/electron/tests/fixtures/到货验收（签章样本）.docx', import.meta.url))
const signal = () => new AbortController().signal
function modifiedSigned(edit: (parts: Record<string, Uint8Array>) => void) {
  const parts = unzipSync(readFileSync(signed))
  edit(parts)
  const path = docx('')
  writeFileSync(path, zipSync(parts))
  return path
}

it('never opens image entries for body reads and opens just the selected visible picture on demand', async () => {
  const path = modifiedSigned(parts => {
    const body = strFromU8(parts['word/document.xml']!)
    const drawing = body.match(/<w:drawing>[\s\S]*?<\/w:drawing>/)![0]
    parts['word/document.xml'] = strToU8(body.replace(drawing,
      '<w:del>' + drawing + '</w:del>' + drawing + '<w:t>之间</w:t>' + drawing.replace('rId9', 'second')))
    const rels = 'word/_rels/document.xml.rels'
    parts[rels] = strToU8(strFromU8(parts[rels]!).replace('</Relationships>',
      '<Relationship Id="second" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/second.png"/></Relationships>'))
    parts['word/media/second.png'] = parts['word/media/image1.png']!
  })
  const open = vi.spyOn(ZipFile.prototype, 'openReadStreamPromise')
  const opened = () => open.mock.calls.map(([part]) => part.fileName).filter(name => name.startsWith('word/media/'))
  const { content } = await read(path, 7, 1)
  expect(content).toBe('验收签章：[内嵌图片，未读取：docx_image=1]之间[内嵌图片，未读取：docx_image=2]')
  expect(opened()).toEqual([])
  await readDocxImage(path, 2, signal())
  expect(opened()).toEqual(['word/media/second.png'])
  await expect(readDocxImage(path, 3, signal())).rejects.toThrow('No such DOCX image')
})

it.each([
  'TargetMode="External" Target="https://example.invalid/seal.png"',
  'Target="../../outside.png"',
  'Target="media/missing.png"',
  'Target="styles.xml"',
])('does not expose an unreadable image relationship: %s', async target => {
  const path = modifiedSigned(parts => {
    const name = 'word/_rels/document.xml.rels'
    parts[name] = strToU8(strFromU8(parts[name]!).replace('Target="media/image1.png"', target))
  })
  expect((await read(path)).content).toContain('[图片不可读取')
  await expect(readDocxImage(path, 1, signal())).rejects.toThrow('No such DOCX image')
})

it('rejects mislabeled and oversized media only when that image is requested', async () => {
  for (const [bytes, reason] of [[Buffer.from('not an image'), /format/], [Buffer.alloc(16 * 1024 * 1024 + 1), /limit/]] as const) {
    const path = modifiedSigned(parts => { parts['word/media/image1.png'] = bytes })
    expect((await read(path, 7, 1)).content).toContain('docx_image=1')
    await expect(readDocxImage(path, 1, signal())).rejects.toThrow(reason)
  }
})
