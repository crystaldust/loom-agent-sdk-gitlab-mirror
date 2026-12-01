import { lstatSync, statSync } from 'node:fs'
import { basename, isAbsolute, resolve } from 'node:path'
import { z } from 'zod/v4'
import { currentThreadId } from '../../bootstrap/threadContext.js'
import {
  getDirectProviderThreadState,
  isPathInsideRealRoot,
  isProtectedSdkPath,
  requestDirectProviderArtifactVerification,
  requestDirectProviderSubmittedResultValidation,
  safeRealpath,
  validateDirectProviderWindowsPath,
} from '../../cli/directProviderState.js'
import { buildTool, type ToolDef } from '../../Tool.js'
import { lazySchema } from '../../utils/lazySchema.js'

export const SUBMIT_RESULT_TOOL_NAME = 'submit_result'

const fileRefSchema = lazySchema(() =>
  z.object({
    path: z.string().min(1).describe('Local file path (absolute or relative to workspaceRoot)'),
    name: z.string().optional().describe('Display file name; defaults to basename'),
    mimeType: z.string().optional().describe('Optional MIME type'),
  }),
)

const inputSchema = lazySchema(() =>
  z.object({
    data: z.unknown().optional().describe('Optional serializable business JSON payload'),
    files: z.array(fileRefSchema()).optional().describe('Optional local artifact files created in workspaceRoot or outputDir'),
  }),
)

const outputSchema = lazySchema(() =>
  z.object({
    ok: z.boolean(),
    error: z.string().optional(),
    filesCount: z.number(),
  }),
)

type Input = z.infer<ReturnType<typeof inputSchema>>
type Output = z.infer<ReturnType<typeof outputSchema>>

export const SubmitResultTool = buildTool({
  name: SUBMIT_RESULT_TOOL_NAME,
  searchHint: 'Submit final structured JSON data and local artifact file references for the current run',
  maxResultSizeChars: 4096,
  async description() {
    return 'Submit structured JSON output and/or verified local artifact file paths produced during this run.'
  },
  async prompt() {
    return [
      'Use `submit_result` ONLY when the task expects structured JSON `data` or explicit output `files` deliverables.',
      'For ordinary text replies or regular code edits without explicit deliverable registration, you do not need to call this tool.',
      'All `files[].path` entries must exist as regular files inside the allowed workspaceRoot or outputDir.',
    ].join('\n')
  },
  get inputSchema() {
    return inputSchema()
  },
  get outputSchema() {
    return outputSchema()
  },
  isConcurrencySafe() {
    return false
  },
  isReadOnly() {
    return true
  },
  async checkPermissions(input) {
    return { behavior: 'allow', updatedInput: input }
  },
  async call(input: Input, context) {
    const threadId = currentThreadId()
    const threadState = getDirectProviderThreadState(threadId)

    // 1. Validate data serializability
    if (input.data !== undefined) {
      try {
        const serialized = JSON.stringify(input.data)
        if (serialized === undefined) {
          throw new Error('data is not JSON-serializable')
        }
      } catch (err) {
        const reason = `Invalid submit_result data: ${err instanceof Error ? err.message : String(err)}`
        if (threadState) threadState.unresolvedSubmitError = reason
        threadState?.emit?.({ type: 'submit_result_failed', reason })
        return { data: { ok: false, error: reason, filesCount: 0 } }
      }
    }

    // 2. Validate artifact files
    const normalizedFiles: Array<{ path: string; name: string; mimeType?: string }> = []
    const verificationCandidates: Array<{
      path: string
      realPath: string
      name: string
      mimeType?: string
      size: number
    }> = []
    const filesInput = input.files ?? []

    for (const fileItem of filesInput) {
      const baseDir = threadState?.workspaceRoot ?? process.cwd()
      const absPath = isAbsolute(fileItem.path) ? resolve(fileItem.path) : resolve(baseDir, fileItem.path)

      const pathIssue = validateDirectProviderWindowsPath(fileItem.path, absPath)
      if (pathIssue?.result === false) {
        const reason = `submit_result requires a local file path: ${pathIssue.message}`
        if (threadState) threadState.unresolvedSubmitError = reason
        threadState?.emit?.({ type: 'submit_result_failed', reason })
        return { data: { ok: false, error: reason, filesCount: 0 } }
      }

      let fileSize = 0
      try {
        lstatSync(absPath)
        const st = statSync(absPath)
        if (!st.isFile()) {
          const reason = `submit_result file is not a regular file: ${absPath}`
          if (threadState) threadState.unresolvedSubmitError = reason
          threadState?.emit?.({ type: 'submit_result_failed', reason })
          return { data: { ok: false, error: reason, filesCount: 0 } }
        }
        fileSize = st.size
      } catch {
        const reason = `submit_result file does not exist or is unreadable: ${absPath}`
        if (threadState) threadState.unresolvedSubmitError = reason
        threadState?.emit?.({ type: 'submit_result_failed', reason })
        return { data: { ok: false, error: reason, filesCount: 0 } }
      }

      const realPath = safeRealpath(absPath)
      if (threadState) {
        const inWorkspace =
          isPathInsideRealRoot(absPath, threadState.workspaceRoot) &&
          isPathInsideRealRoot(realPath, threadState.realWorkspaceRoot)
        const inOutput =
          threadState.outputDir !== undefined &&
          threadState.realOutputDir !== undefined &&
          isPathInsideRealRoot(absPath, threadState.outputDir) &&
          isPathInsideRealRoot(realPath, threadState.realOutputDir)

        if (!inWorkspace && !inOutput) {
          const reason = `submit_result file escapes allowed workspaceRoot/outputDir: ${absPath}`
          threadState.unresolvedSubmitError = reason
          threadState.emit?.({ type: 'submit_result_failed', reason })
          return { data: { ok: false, error: reason, filesCount: 0 } }
        }

        if (isProtectedSdkPath(absPath, threadState) || isProtectedSdkPath(realPath, threadState)) {
          const reason = `submit_result cannot include protected SDK storage path: ${absPath}`
          threadState.unresolvedSubmitError = reason
          threadState.emit?.({ type: 'submit_result_failed', reason })
          return { data: { ok: false, error: reason, filesCount: 0 } }
        }
      }

      const displayName = fileItem.name?.trim() || basename(absPath)
      normalizedFiles.push({
        path: absPath,
        name: displayName,
        ...(fileItem.mimeType ? { mimeType: fileItem.mimeType } : {}),
      })
      verificationCandidates.push({
        path: absPath,
        realPath,
        name: displayName,
        ...(fileItem.mimeType ? { mimeType: fileItem.mimeType } : {}),
        size: fileSize,
      })
    }

    if (threadState?.verifySubmittedFilesEnabled && verificationCandidates.length > 0) {
      const hostVerified = await requestDirectProviderArtifactVerification(threadState, verificationCandidates)
      if (!hostVerified.ok) {
        threadState.unresolvedSubmitError = hostVerified.error
        threadState.emit?.({ type: 'submit_result_failed', reason: hostVerified.error })
        return { data: { ok: false, error: hostVerified.error, filesCount: 0 } }
      }
    }

    if (threadState?.validateSubmittedResultEnabled) {
      // 业务拒绝只反馈本次工具调用，Agent 可修复、提问或结束变更。
      const checked = await requestDirectProviderSubmittedResultValidation(
        threadState, input.data, normalizedFiles.length, context.abortController.signal,
      )
      if (!checked.ok) return { data: { ok: false, error: checked.error, filesCount: 0 } }
    }

    if (threadState) threadState.unresolvedSubmitError = undefined
    threadState?.emit?.({
      type: 'submit_result_candidate',
      ...(input.data !== undefined ? { data: input.data } : {}),
      files: normalizedFiles,
    })

    return {
      data: {
        ok: true,
        filesCount: normalizedFiles.length,
      },
    }
  },
  mapToolResultToToolResultBlockParam(output: Output, toolUseID: string) {
    if (!output.ok) {
      return {
        tool_use_id: toolUseID,
        type: 'tool_result' as const,
        is_error: true,
        content: output.error ?? 'submit_result validation failed',
      }
    }
    return {
      tool_use_id: toolUseID,
      type: 'tool_result' as const,
      content: JSON.stringify({ ok: true, filesCount: output.filesCount }),
    }
  },
} satisfies ToolDef<ReturnType<typeof inputSchema>, Output>)
