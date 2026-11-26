import { loadSkillBodySafe, scanSkillsDirectories } from '../../../../src/skillsStore.js'
import { isProtectedSdkPath } from './directProviderState.js'
import { scanAndPrepareDomainKnowledge } from './domainKnowledge.js'
import type { ResourceScanReply, ResourceScanRequest } from './sdkResourceScan.js'

self.onmessage = (event: MessageEvent<ResourceScanRequest>) => {
  const request = event.data
  const isProtectedPath = (path: string) => isProtectedSdkPath(path, request.protection)
  try {
    const reply = { ok: true, value: runScan(request, isProtectedPath) } satisfies ResourceScanReply
    postMessage(reply)
  } catch (error) {
    const reply = { ok: false, message: error instanceof Error ? error.message : String(error) } satisfies ResourceScanReply
    postMessage(reply)
  }
}

function runScan(request: ResourceScanRequest, isProtectedPath: (path: string) => boolean) {
  switch (request.stage) {
    case 'domain_knowledge':
      return scanAndPrepareDomainKnowledge(request.input.directory, request.input.expectedRealRoot, request.protection)
    case 'skills_catalog':
      return scanSkillsDirectories({ ...request.input, isProtectedPath })
    case 'skill_body':
      return loadSkillBodySafe(request.input.entry, { args: request.input.args, isProtectedPath })
  }
}
