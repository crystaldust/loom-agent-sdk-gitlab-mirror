import { expect, it } from 'bun:test'
import { quoteWindowsArgument, startDetachedWindowsProcess } from '../windowsProcess.js'

it('quotes executable arguments without shell expansion and preserves trailing slashes', () => {
  expect(quoteWindowsArgument('')).toBe('""')
  expect(quoteWindowsArgument('C:\\中文 & 100%\\')).toBe('"C:\\中文 & 100%\\\\"')
  expect(quoteWindowsArgument('a\\"b')).toBe('"a\\\\\\"b"')
  expect(() => quoteWindowsArgument('a\0b')).toThrow('NUL')
})

it.skipIf(process.platform === 'win32')('refuses to launch on unsupported hosts', async () => {
  await expect(startDetachedWindowsProcess({ executable: '/bin/sh', args: [], cwd: '/tmp', logPath: '/tmp/unused' })).rejects.toThrow('Windows x64')
})
