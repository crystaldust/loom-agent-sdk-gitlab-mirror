import { accessSync, constants, lstatSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { AgentSdkError, errorMessage } from '../errors.js'
import { realpathCanonical } from '../internalDeps.js'
import type { BridgeWorkspaceCheckParams } from '../protocol/bridgeV1.js'
import { isPosixPathInside, normalizePosixPath } from './mountUtils.js'

function checkDirectory(path: string, flags: number, label: string): string {
  try {
    if (!statSync(path).isDirectory()) throw new Error('Expected a directory')
    accessSync(path, flags)
    return realpathCanonical(path)
  } catch (err) {
    throw new AgentSdkError(
      'runtime_unavailable',
      `Container user cannot access ${label} "${path}": ${errorMessage(err)}`,
      err,
    )
  }
}

function checkOutputPath(path: string): void {
  let parent = path
  try {
    while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent)
  } catch (err) {
    throw new AgentSdkError('runtime_unavailable', `Cannot inspect outputDir "${path}": ${errorMessage(err)}`, err)
  }
  const flags = constants.W_OK | constants.X_OK | (parent === path ? constants.R_OK : 0)
  const existingDir = checkDirectory(parent, flags, 'outputDir or its nearest existing parent')
  if (existingDir !== parent) {
    throw new AgentSdkError('runtime_unavailable', `outputDir "${path}" resolves through a symbolic link: "${parent}"`)
  }
}

function checkBundleReadExecute(path: string, label: string): void {
  try {
    accessSync(path, constants.R_OK | constants.X_OK)
  } catch (err) {
    throw new AgentSdkError('runtime_unavailable', `Container user cannot read or execute ${label} "${path}": ${errorMessage(err)}`, err)
  }
}

export function checkWorkspacePaths(params: BridgeWorkspaceCheckParams, runtimePath: string, ripgrepPath: string): void {
  checkBundleReadExecute(runtimePath, 'loom-runtime')
  checkBundleReadExecute(ripgrepPath, 'rg')

  const workspaceRoot = normalizePosixPath(params.workspaceRoot, 'workspaceRoot')
  const originalRoot = checkDirectory(workspaceRoot, constants.R_OK | constants.W_OK | constants.X_OK, 'workspaceRoot')
  if (originalRoot !== workspaceRoot) {
    throw new AgentSdkError('runtime_unavailable', `workspaceRoot "${workspaceRoot}" resolves to a different path than the verified Docker path: "${originalRoot}"`)
  }

  if (params.workingDirectory !== undefined) {
    const workingDirectory = checkDirectory(params.workingDirectory, constants.R_OK | constants.X_OK, 'workingDirectory')
    if (!isPosixPathInside(workingDirectory, workspaceRoot)) {
      throw new AgentSdkError('runtime_unavailable', `workingDirectory "${params.workingDirectory}" resolves outside workspaceRoot "${workspaceRoot}"`)
    }
  }
  if (params.outputDir !== undefined) checkOutputPath(normalizePosixPath(params.outputDir, 'outputDir'))
}
