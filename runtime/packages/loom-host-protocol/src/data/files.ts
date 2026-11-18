import { z } from "zod"

export const OpenFileDataSchema = z.object({
  filePath: z.string(),
  line: z.number().optional(),
  /**
   * webview 用会话内出现过的路径为 filePath 的简写形态给出的候选完整路径
   * （utils/sessionFileIndex.ts）。是**提示不是决定**：宿主仍先按 filePath 自己解析，
   * 只有 filePath 落不到实际文件时才用它 —— 否则 monorepo 里 AI 提过
   * `webview-ui/package.json` 后，点根目录的 `package.json` 会被带偏。
   */
  sessionPathHint: z.string().optional(),
})
export type OpenFileData = z.infer<typeof OpenFileDataSchema>

export const OpenFileDiffDataSchema = z.object({
  filePath: z.string(),
})
export type OpenFileDiffData = z.infer<typeof OpenFileDiffDataSchema>

export const OpenTempFileDataSchema = z.object({
  content: z.string(),
  language: z.string().optional(),
  title: z.string().optional(),
})
export type OpenTempFileData = z.infer<typeof OpenTempFileDataSchema>

export const OpenExternalDataSchema = z.object({
  url: z.string(),
})
export type OpenExternalData = z.infer<typeof OpenExternalDataSchema>

export const ListFilesDataSchema = z.object({
  query: z.string(),
})
export type ListFilesData = z.infer<typeof ListFilesDataSchema>

export const SelectWorkspaceDataSchema = z.object({
  folderPath: z.string(),
})
export type SelectWorkspaceData = z.infer<typeof SelectWorkspaceDataSchema>

export const FileListDataSchema = z.object({
  data: z.array(z.string()),
})
export type FileListData = z.infer<typeof FileListDataSchema>

export const CwdDataSchema = z.object({
  data: z.string(),
})
export type CwdData = z.infer<typeof CwdDataSchema>

export const WorkspaceFoldersDataSchema = z.object({
  data: z.array(z.object({ path: z.string(), name: z.string() })),
})
export type WorkspaceFoldersData = z.infer<typeof WorkspaceFoldersDataSchema>
