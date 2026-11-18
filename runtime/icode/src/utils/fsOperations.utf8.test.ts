import { afterEach, describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { readFileRange, tailFile } from './fsOperations.js'

const directories: string[] = []
async function fixture(content: string | Buffer) {
  const dir = await mkdtemp(join(tmpdir(), 'loom-output-utf8-'))
  directories.push(dir)
  const path = join(dir, 'command.output')
  await writeFile(path, content)
  return path
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('Shell output UTF-8 byte boundaries', () => {
  test('range limit preserves Chinese bytes for the next delta', async () => {
    const path = await fixture('A中文Z')
    const first = await readFileRange(path, 0, 3)
    expect(first).toEqual({ content: 'A', bytesRead: 1, bytesTotal: 8 })
    const second = await readFileRange(path, first!.bytesRead, 4)
    expect(second).toEqual({ content: '中', bytesRead: 3, bytesTotal: 8 })
    const last = await readFileRange(path, 4, 4)
    expect(first!.content + second!.content + last!.content).toBe('A中文Z')
    expect(await readFile(path)).toEqual(Buffer.from('A中文Z'))
  })

  test('range does not replace an emoji split by the byte limit', async () => {
    const path = await fixture('A😀B')
    expect(await readFileRange(path, 0, 4)).toEqual({ content: 'A', bytesRead: 1, bytesTotal: 6 })
    expect((await readFileRange(path, 1, 5))!.content).toBe('😀B')
  })

  test('tail starts at a complete character, for every cut into Chinese and emoji', async () => {
    const path = await fixture('中文😀Z')
    for (const maxBytes of [2, 3, 4]) {
      expect((await tailFile(path, maxBytes)).content).toBe('Z')
    }
    expect((await tailFile(path, 5)).content).toBe('😀Z')
    for (const maxBytes of [6, 7]) {
      expect((await tailFile(path, maxBytes)).content).toBe('😀Z')
    }
  })

  test('progress does not render a character while its last byte is still being written', async () => {
    const path = await fixture(Buffer.from([0x41, 0xe4, 0xb8]))
    expect((await tailFile(path, 4096, { streaming: true })).content).toBe('A')
    await writeFile(path, 'A中')
    expect((await tailFile(path, 4096, { streaming: true })).content).toBe('A中')
  })

  test('final tails expose unfinished EOF bytes after the writer has exited', async () => {
    for (const [bytes, expected] of [
      [[0x41, 0xe4, 0xb8], 'A�'],
      [[0xe9], '�'],
    ] as const) {
      const path = await fixture(Buffer.from(bytes))
      expect((await tailFile(path, 4096)).content).toBe(expected)
    }
  })

  test('live delta waits for the final byte, while final reads expose malformed EOF', async () => {
    const path = await fixture(Buffer.from([0x41, 0xe4, 0xb8]))
    expect(await readFileRange(path, 0, 4096, { streaming: true })).toEqual({
      content: 'A', bytesRead: 1, bytesTotal: 3,
    })
    expect((await readFileRange(path, 0, 4096))!.content).toBe('A�')
    await writeFile(path, 'A中')
    expect(await readFileRange(path, 1, 4096, { streaming: true })).toEqual({
      content: '中', bytesRead: 3, bytesTotal: 4,
    })
  })

  test('empty and ASCII output keep their byte offsets; malformed internal bytes remain visible', async () => {
    const path = await fixture('')
    expect(await readFileRange(path, 0, 4)).toBeNull()
    expect(await tailFile(path, 4)).toEqual({ content: '', bytesRead: 0, bytesTotal: 0 })
    await writeFile(path, Buffer.from([0x41, 0xff, 0x42]))
    expect((await readFileRange(path, 0, 4))!.content).toBe('A�B')
    await writeFile(path, 'ABC')
    expect(await readFileRange(path, 1, 1)).toEqual({ content: 'B', bytesRead: 1, bytesTotal: 3 })
    expect(await readFileRange(path, 3, 1)).toBeNull()
  })
})
