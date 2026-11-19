import type { ContentBlockParam } from '@anthropic-ai/sdk/resources/messages.mjs'
import type { z } from 'zod/v4'
import type { AnyObject, Tool, ToolUseContext } from '../Tool.js'
import type { AssistantMessage } from './message.js'
import type { PermissionDecision, PermissionUpdate } from '../utils/permissions/PermissionResult.js'

export type CanUseToolFn<
  Input extends Record<string, unknown> = Record<string, unknown>,
> = (
  tool: Tool,
  input: Input,
  toolUseContext: ToolUseContext,
  assistantMessage: AssistantMessage,
  toolUseID: string,
  forceDecision?: PermissionDecision<Input>,
) => Promise<PermissionDecision<Input>>

export type SpinnerMode =
  | 'requesting'
  | 'responding'
  | 'tool-input'
  | 'tool-use'
  | 'thinking'

export type IDESelection = {
  lineCount: number
  lineStart?: number
  text?: string
  filePath?: string
}

export type AgentMcpServerInfo = Record<string, unknown>

export type ToolUseConfirm<Input extends AnyObject = AnyObject> = {
  assistantMessage: AssistantMessage
  tool: Tool<Input>
  description: string
  input: z.infer<Input>
  toolUseContext: ToolUseContext
  toolUseID: string
  permissionResult: PermissionDecision
  permissionPromptStartTimeMs: number
  classifierCheckInProgress?: boolean
  classifierAutoApproved?: boolean
  classifierMatchedRule?: string
  onUserInteraction(): void
  onAbort(): void
  onDismissCheckmark?(): void
  onAllow(
    updatedInput: z.infer<Input>,
    permissionUpdates: PermissionUpdate[],
    feedback?: string,
    contentBlocks?: ContentBlockParam[],
  ): void
  onReject(feedback?: string, contentBlocks?: ContentBlockParam[]): void
  recheckPermission(): Promise<void>
}
