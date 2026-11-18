import { sanitizeErrorText } from '@loom/host-protocol'

export class DirectoryRunnerError extends Error {
  constructor(readonly code: string, message: string) {
    super(message)
    this.name = 'DirectoryRunnerError'
  }
}

export function runnerErrorMessage(error: unknown): string {
  return sanitizeErrorText(error instanceof Error ? error.message : String(error))
}
