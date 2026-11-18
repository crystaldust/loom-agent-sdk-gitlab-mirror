import { describe, expect, it } from 'bun:test'
import { LOOM_PRODUCT_NAME } from '../../constants/product.js'
import {
  findSuitablePosixShell,
  type PosixShellDetectionDeps,
} from './posixShellDetection.js'
import { findSuitableShell } from '../Shell.js'

function makeDeps(
  overrides: Partial<PosixShellDetectionDeps> = {},
): PosixShellDetectionDeps {
  return {
    env: {},
    which: async () => null,
    isExecutable: () => false,
    ...overrides,
  }
}

describe('findSuitablePosixShell', () => {
  it('keeps the Shell.ts compatibility export bound to the POSIX detector', () => {
    expect(findSuitableShell).toBe(findSuitablePosixShell)
  })

  it('uses a valid LOOM_SHELL bash override before every other candidate', async () => {
    const shellPath = await findSuitablePosixShell(
      makeDeps({
        env: {
          LOOM_SHELL: '/custom/bash',
          SHELL: '/bin/zsh',
        },
        which: async shell => (shell === 'zsh' ? '/which/zsh' : '/which/bash'),
        isExecutable: path =>
          ['/custom/bash', '/bin/zsh', '/which/zsh', '/which/bash'].includes(path),
      }),
    )

    expect(shellPath).toBe('/custom/bash')
  })

  it('uses a valid supported SHELL value before discovered or fallback paths', async () => {
    const shellPath = await findSuitablePosixShell(
      makeDeps({
        env: { SHELL: '/custom/zsh' },
        which: async shell => (shell === 'zsh' ? '/which/zsh' : '/which/bash'),
        isExecutable: path =>
          ['/custom/zsh', '/which/zsh', '/which/bash'].includes(path),
      }),
    )

    expect(shellPath).toBe('/custom/zsh')
  })

  it('prefers discovered bash over zsh when SHELL requests bash but is unusable', async () => {
    const shellPath = await findSuitablePosixShell(
      makeDeps({
        env: { SHELL: '/missing/bash' },
        which: async shell => (shell === 'bash' ? '/which/bash' : '/which/zsh'),
        isExecutable: path => ['/which/bash', '/which/zsh'].includes(path),
      }),
    )

    expect(shellPath).toBe('/which/bash')
  })

  it('prefers zsh fallback paths when no supported shell preference exists', async () => {
    const shellPath = await findSuitablePosixShell(
      makeDeps({
        isExecutable: path => path === '/bin/zsh',
      }),
    )

    expect(shellPath).toBe('/bin/zsh')
  })

  it('rejects unsupported overrides and reports the existing no-shell error', async () => {
    await expect(
      findSuitablePosixShell(
        makeDeps({
          env: { LOOM_SHELL: '/custom/fish', SHELL: '/missing/fish' },
        }),
      ),
    ).rejects.toThrow(
      `No suitable shell found. ${LOOM_PRODUCT_NAME} CLI requires a Posix shell environment. Please ensure you have a valid shell installed and the SHELL environment variable set.`,
    )
  })
})
