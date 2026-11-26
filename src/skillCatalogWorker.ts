import { parentPort, workerData } from 'node:worker_threads'
import { AgentSdkError, errorMessage } from './errors.js'
import { listLocalSkills } from './skillsStore.js'

if (parentPort) {
  const port = parentPort
  void listLocalSkills(workerData, undefined, workerData.absoluteDirectories).then(
    status => port.postMessage({ status }),
    error => port.postMessage({
      code: error instanceof AgentSdkError ? error.code : 'skills_unavailable',
      message: errorMessage(error),
    }),
  )
}
