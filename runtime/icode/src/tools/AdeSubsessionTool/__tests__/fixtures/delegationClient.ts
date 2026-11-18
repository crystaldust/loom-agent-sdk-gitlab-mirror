import { IntegrationSubsessionInvoker } from '../../../../services/integrations/IntegrationSubsessionInvoker.js'
import { setSessionSettingsCache } from '../../../../utils/settings/settingsCache.js'
import { __setTeardownLogForTest } from '../../configuredSubsession.js'

const [endpoint, createMode, capabilityName, enabled] = process.argv.slice(2)
if (!endpoint || (createMode !== 'http' && createMode !== 'acp') || !capabilityName) {
  throw new Error('expected endpoint, create mode and capability name')
}
setSessionSettingsCache({ settings: { integrationSubsessionDelegation: enabled !== 'false' }, errors: [] })
const logs: Array<{ message: string; meta: unknown }> = []
const activities: unknown[] = []
__setTeardownLogForTest((message, meta) => { logs.push({ message, meta }) })
const invoker = new IntegrationSubsessionInvoker({
  environment: {
    endpoint: endpoint.replace(/^http/, 'ws'), createMode, serverUrl: endpoint,
    adeResourceId: '29', bearer: 'fixture-bearer',
    identity: { user_id: '100', ade_id: '200', workspace_id: 'ws-1', ade_role: 'Op', project_id: 'proj-1' },
  },
})
try {
  const result = await invoker.invoke(capabilityName, 'process-request', { task: '只读查询测试项目' }, {
    signal: AbortSignal.timeout(10_000),
    onActivity: activity => { activities.push(activity) },
  })
  process.stdout.write(JSON.stringify({ result, logs, activities }))
} finally {
  await invoker.dispose()
}
