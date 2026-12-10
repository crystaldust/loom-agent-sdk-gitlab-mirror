import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { expect, it } from 'vitest'
import { readDocxImage, readDocxText } from '../../runtime/icode/src/utils/docxText.js'

const fixture = new URL('../../examples/electron/tests/fixtures/到货验收（签章样本）.docx', import.meta.url)
const source = readFileSync(fixture)
const png = Buffer.from(unzipSync(source)['word/media/image1.png']!)
const jpeg = readFileSync(new URL('../fixtures/embedded-image.jpg', import.meta.url))
const signal = new AbortController().signal

async function withPicture(format: 'png' | 'jpeg', bytes: Buffer, check: (path: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'loom-docx-media-'))
  try {
    const parts = unzipSync(source)
    const filename = 'word/media/image1.png'
    // An OOXML content type override can declare JPEG for a part of any name.
    parts[filename] = bytes
    const types = '[Content_Types].xml'
    parts[types] = strToU8(strFromU8(parts[types]!).replace('</Types>',
      '<Override PartName="/' + filename + '" ContentType="image/' + format + '"/></Types>'))
    const path = join(dir, 'test.docx')
    writeFileSync(path, zipSync(parts))
    await check(path)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

it.each([['png', png], ['jpeg', jpeg]] as const)('preserves an intact %s and rejects a truncated copy only upon picture read', async (format, bytes) => {
  await withPicture(format, bytes, async path => {
    expect(await readDocxImage(path, 1, signal)).toEqual(bytes)
  })
  // Leave dimensions and the complete ZIP entry intact. Lose only the image terminator.
  await withPicture(format, bytes.subarray(0, bytes.length - (format === 'png' ? 12 : 2)), async path => {
    expect((await readDocxText(path, 1, 10, 4096, signal)).content).toContain('docx_image=1')
    await expect(readDocxImage(path, 1, signal)).rejects.toThrow(/damaged|incomplete/i)
  })
})

it('rejects a damaged PNG chunk even when the container CRC is valid', async () => {
  const damaged = Buffer.from(png)
  const data = damaged.indexOf('IDAT') + 4
  expect(data).toBeGreaterThan(4)
  damaged[data] ^= 1
  await withPicture('png', damaged, async path => {
    await expect(readDocxImage(path, 1, signal)).rejects.toThrow(/damaged/i)
  })
})

it('ignores a thumbnail end marker inside JPEG metadata when checking the main scan', async () => {
  const app = Buffer.from([0xff, 0xe1, 0, 4, 0xff, 0xd9])
  const intact = Buffer.concat([jpeg.subarray(0, 2), app, jpeg.subarray(2)])
  await withPicture('jpeg', intact, async path => {
    expect(await readDocxImage(path, 1, signal)).toEqual(intact)
  })
  await withPicture('jpeg', intact.subarray(0, -2), async path => {
    await expect(readDocxImage(path, 1, signal)).rejects.toThrow(/damaged|incomplete/i)
  })
})

it('preserves a multi-scan progressive JPEG', async () => {
  const progressive = Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcp' +
    'LDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIy' +
    'MjIyMjIyMjIyMjIyMjL/wgARCAAPABQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAVAQEBAAAAAAAAAAAA' +
    'AAAAAAAABf/aAAwDAQACEAMQAAABgJscD//EABQQAQAAAAAAAAAAAAAAAAAAACD/2gAIAQEAAQUCX//EABQRAQAAAAAAAAAA' +
    'AAAAAAAAABD/2gAIAQMBAT8BP//EABQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQIBAT8BP//EABQQAQAAAAAAAAAAAAAAAAAA' +
    'ACD/2gAIAQEABj8CX//EABQQAQAAAAAAAAAAAAAAAAAAACD/2gAIAQEAAT8hX//aAAwDAQACAAMAAAAQ/wD/AP/EABQRAQAA' +
    'AAAAAAAAAAAAAAAAABD/2gAIAQMBAT8QP//EABQRAQAAAAAAAAAAAAAAAAAAABD/2gAIAQIBAT8QP//EABQQAQAAAAAAAAAA' +
    'AAAAAAAAACD/2gAIAQEAAT8QX//Z', 'base64')
  await withPicture('jpeg', progressive, async path => {
    expect(await readDocxImage(path, 1, signal)).toEqual(progressive)
  })
})
