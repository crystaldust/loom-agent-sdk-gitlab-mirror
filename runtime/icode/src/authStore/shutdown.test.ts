import { expect, test } from 'bun:test'
import { confirmAuthRevocationCleanup } from './shutdown'

test('authentication shutdown confirms actual child exit before reporting clean', async () => {
  const child = Bun.spawn([process.execPath, '-e', 'setInterval(() => {}, 1000)'], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
  const result = await confirmAuthRevocationCleanup({ cleanup: async () => { child.kill('SIGTERM'); await child.exited } })
  expect(result).toBe('confirmed')
  expect(() => process.kill(child.pid, 0)).toThrow()
})

test('cleanup failures and timeouts do not authorize leader exit', async () => {
  expect(await confirmAuthRevocationCleanup({ cleanup: async () => { throw new Error('Synthetic child still alive') } })).toBe('failed')
  expect(await confirmAuthRevocationCleanup({ cleanup: () => new Promise(() => {}), deadlineMs: 10 })).toBe('failed')
})
