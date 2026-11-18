import { z } from "zod"
import {
  OpenFileDataSchema,
  OpenFileDiffDataSchema,
  OpenTempFileDataSchema,
  OpenExternalDataSchema,
  ListFilesDataSchema,
  SelectWorkspaceDataSchema,
  FileListDataSchema,
  CwdDataSchema,
  WorkspaceFoldersDataSchema,
} from "../data/files.js"
export type {
  OpenFileData,
  OpenFileDiffData,
  OpenTempFileData,
  OpenExternalData,
  ListFilesData,
  SelectWorkspaceData,
  FileListData,
  CwdData,
  WorkspaceFoldersData,
} from "../data/files.js"
export {
  OpenFileDataSchema,
  OpenFileDiffDataSchema,
  OpenTempFileDataSchema,
  OpenExternalDataSchema,
  ListFilesDataSchema,
  SelectWorkspaceDataSchema,
  FileListDataSchema,
  CwdDataSchema,
  WorkspaceFoldersDataSchema,
}

// ===== Webview → Host =====
export const OpenFileSchema = OpenFileDataSchema.extend({
  type: z.literal("openFile"),
})
export type OpenFile = z.infer<typeof OpenFileSchema>

export const OpenFileDiffSchema = OpenFileDiffDataSchema.extend({
  type: z.literal("openFileDiff"),
})
export type OpenFileDiff = z.infer<typeof OpenFileDiffSchema>

export const OpenTempFileSchema = OpenTempFileDataSchema.extend({
  type: z.literal("openTempFile"),
})
export type OpenTempFile = z.infer<typeof OpenTempFileSchema>

export const OpenExternalSchema = OpenExternalDataSchema.extend({
  type: z.literal("openExternal"),
})
export type OpenExternal = z.infer<typeof OpenExternalSchema>

export const ListFilesSchema = ListFilesDataSchema.extend({
  type: z.literal("listFiles"),
})
export type ListFiles = z.infer<typeof ListFilesSchema>

export const SelectWorkspaceSchema = SelectWorkspaceDataSchema.extend({
  type: z.literal("selectWorkspace"),
})
export type SelectWorkspace = z.infer<typeof SelectWorkspaceSchema>

// ===== Host → Webview =====
export const FileListSchema = FileListDataSchema.extend({
  type: z.literal("fileList"),
})
export type FileList = z.infer<typeof FileListSchema>

export const CwdSchema = CwdDataSchema.extend({
  type: z.literal("cwd"),
})
export type Cwd = z.infer<typeof CwdSchema>

export const WorkspaceFoldersSchema = WorkspaceFoldersDataSchema.extend({
  type: z.literal("workspaceFolders"),
})
export type WorkspaceFolders = z.infer<typeof WorkspaceFoldersSchema>

// ===== 域级 union =====
export const FilesFromWebviewSchema = z.discriminatedUnion("type", [
  OpenFileSchema,
  OpenFileDiffSchema,
  OpenTempFileSchema,
  OpenExternalSchema,
  ListFilesSchema,
  SelectWorkspaceSchema,
])
export type FilesFromWebview = z.infer<typeof FilesFromWebviewSchema>

export const FilesFromExtensionSchema = z.discriminatedUnion("type", [
  FileListSchema,
  CwdSchema,
  WorkspaceFoldersSchema,
])
export type FilesFromExtension = z.infer<typeof FilesFromExtensionSchema>
