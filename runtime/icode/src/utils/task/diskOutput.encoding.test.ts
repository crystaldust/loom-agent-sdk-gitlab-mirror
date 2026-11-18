import { expect, test } from 'bun:test'
import { randomUUID } from 'crypto'
import { appendFile, writeFile } from 'fs/promises'
import { cleanupTaskOutput, getTaskOutput, getTaskOutputDelta, initTaskOutput } from './diskOutput.js'
import { TaskOutput } from './TaskOutput.js'

test('foreground, background and delta readers preserve a Chinese character written in two parts', async () => {
  const id = `encoding-${randomUUID()}`
  const path = await initTaskOutput(id)
  const output = new TaskOutput(id, null, true)
  try {
    await writeFile(path, Buffer.from([0x41, 0xe4, 0xb8]))
    const first = await getTaskOutputDelta(id, 0)
    expect(first).toEqual({ content: 'A', newOffset: 1 })
    expect(await getTaskOutput(id, undefined, { streaming: true })).toBe('A')
    await appendFile(path, Buffer.from([0xad, 0x0a]))
    const second = await getTaskOutputDelta(id, first.newOffset)
    expect(second).toEqual({ content: '中\n', newOffset: 5 })
    expect(await getTaskOutput(id)).toBe('A中\n')
    expect(await output.getStdout()).toBe('A中\n')
    expect(output.outputFileRedundant).toBe(true)
  } finally {
    output.clear()
    await cleanupTaskOutput(id)
  }
})

test('completed foreground and background output both expose malformed EOF', async () => {
  const id = `encoding-final-${randomUUID()}`
  const path = await initTaskOutput(id)
  const output = new TaskOutput(id, null, true)
  try {
    await writeFile(path, Buffer.from([0x41, 0xe4, 0xb8]))
    expect(await output.getStdout()).toBe('A�')
    expect(await getTaskOutput(id)).toBe('A�')
  } finally {
    output.clear()
    await cleanupTaskOutput(id)
  }
})
