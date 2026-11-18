import { describe, it, expect } from 'bun:test'
import { readSubsessionEnv, parseBearer, isSubsessionEndpointUsable, normalizeSubsessionCreateMode } from '../env.js'
import { withEnv as withEnvVars } from './testHelpers.js'

const BASE: Record<string, string | undefined> = {
  LOOM_ACP_SUBSESSION_ENDPOINT: 'wss://loom.example/loom/ade/29/worker/api/acp/connect',
  LOOM_SUBSESSION_CREATE_MODE: '',
  LOOM_SERVER_URL: 'https://loom.example',
  LOOM_ADE_RESOURCE_ID: '29',
  LOOM_WORKSPACE_ID: 'ws-1',
  LOOM_ADE_ROLE: 'OperationDeveloper',
  LOOM_PROJECT_ID: '25504107173632',
  ICODE_USER_ID: '100',
  ICODE_ADE_ID: '200',
  LOOM_API_CUSTOM_HEADERS: 'Authorization: Bearer tok-xyz',
}

const withEnv = (over: Record<string, string | undefined>, fn: () => void) => void withEnvVars({ ...BASE, ...over }, fn)

describe('normalizeSubsessionCreateMode', () => {
  it('只有精确 http 归一为 HTTP，其余均默认 ACP', () => {
    expect(normalizeSubsessionCreateMode('http')).toBe('http')
    expect(normalizeSubsessionCreateMode('  http  ')).toBe('http')
    for (const value of [undefined, '', 'acp', 'ACP', 'grpc']) {
      expect(normalizeSubsessionCreateMode(value)).toBe('acp')
    }
  })
})

describe('readSubsessionEnv', () => {
  it('全量 env → ok，createMode 空串归一 acp', () => {
    withEnv({}, () => {
      const r = readSubsessionEnv()
      expect(r.ok).toBe(true)
      if (r.ok) {
        expect(r.env.createMode).toBe('acp')
        expect(r.env.bearer).toBe('tok-xyz')
        expect(r.env.identity).toEqual({ user_id: '100', ade_id: '200', workspace_id: 'ws-1', ade_role: 'OperationDeveloper', project_id: '25504107173632' })
      }
    })
  })
  it('createMode=acp 透传', () => {
    withEnv({ LOOM_SUBSESSION_CREATE_MODE: 'acp' }, () => {
      const r = readSubsessionEnv()
      expect(r.ok && r.env.createMode).toBe('acp')
    })
  })
  it('createMode=http 显式保留旧服务路径', () => {
    withEnv({ LOOM_SUBSESSION_CREATE_MODE: 'http' }, () => {
      const r = readSubsessionEnv()
      expect(r.ok && r.env.createMode).toBe('http')
    })
  })
  it('LOOM_PROJECT_ID 缺省 → project_id 空串（可选字段，不参与必填校验）', () => {
    withEnv({ LOOM_PROJECT_ID: undefined }, () => {
      const r = readSubsessionEnv()
      expect(r.ok).toBe(true)
      if (r.ok) expect(r.env.identity.project_id).toBe('')
    })
  })
  it('endpoint 空 → 失败', () => {
    withEnv({ LOOM_ACP_SUBSESSION_ENDPOINT: '' }, () => {
      expect(readSubsessionEnv().ok).toBe(false)
    })
  })
  it('workspace_id 空 → 失败', () => {
    withEnv({ LOOM_WORKSPACE_ID: '' }, () => {
      expect(readSubsessionEnv().ok).toBe(false)
    })
  })
  it('endpoint 非 ws(s) → 失败', () => {
    withEnv({ LOOM_ACP_SUBSESSION_ENDPOINT: 'https://loom.example/x' }, () => {
      expect(readSubsessionEnv().ok).toBe(false)
    })
  })
})

/**
 * 工具可见性门控必须与 readSubsessionEnv 的 endpoint 判定同尺。
 * 回归：私有化 http 部署下 buildAcpSubsessionEndpoint 派生出 ws://…，旧 isEnabled 只看非空 →
 * 工具对模型可见，但每次调用恒返回 ENDPOINT_SCHEME_REASON（死工具）。
 */
describe('isSubsessionEndpointUsable', () => {
  const INSECURE = 'ws://loom.internal/loom/ade/29/worker/api/acp/connect'

  it('wss:// → 可用', () => {
    withEnv({}, () => expect(isSubsessionEndpointUsable()).toBe(true))
  })

  it('空 endpoint → 不可用', () => {
    withEnv({ LOOM_ACP_SUBSESSION_ENDPOINT: '' }, () => expect(isSubsessionEndpointUsable()).toBe(false))
  })

  it('非受控环境下的 ws:// → 不可用，且与 readSubsessionEnv 判定一致', () => {
    withEnv({ LOOM_ACP_SUBSESSION_ENDPOINT: INSECURE, NODE_ENV: 'production', LOOM_ALLOW_INSECURE_ACP: undefined }, () => {
      expect(isSubsessionEndpointUsable()).toBe(false)
      expect(readSubsessionEnv().ok).toBe(false) // 同一把尺：不可见 ⇔ 调用必失败
    })
  })

  it('ws:// + LOOM_ALLOW_INSECURE_ACP=1 → 可用（受控开发环境逃生口保留）', () => {
    withEnv({ LOOM_ACP_SUBSESSION_ENDPOINT: INSECURE, NODE_ENV: 'production', LOOM_ALLOW_INSECURE_ACP: '1' }, () => {
      expect(isSubsessionEndpointUsable()).toBe(true)
      expect(readSubsessionEnv().ok).toBe(true)
    })
  })

  it('https:// 之类非 ws scheme → 不可用', () => {
    withEnv({ LOOM_ACP_SUBSESSION_ENDPOINT: 'https://loom.example/x' }, () =>
      expect(isSubsessionEndpointUsable()).toBe(false),
    )
  })
})

/**
 * http 私有化部署的同源放行（spec 2026-08-12-acp-tunnel-http-deployment-design §5 四条不变式）。
 *
 * 每例都显式压 NODE_ENV=production + LOOM_ALLOW_INSECURE_ACP=undefined：bun test 下 NODE_ENV
 * 默认就是 test，不压的话既有的两条逃生口会让所有 ws:// 恒放行，本组用例全部退化成假阳性。
 */
describe('isEndpointAllowed：http 部署同源放行', () => {
  const PROD = { NODE_ENV: 'production', LOOM_ALLOW_INSECURE_ACP: undefined }
  const ACP = (endpoint: string) => ({ ...PROD, LOOM_ACP_SUBSESSION_ENDPOINT: endpoint })

  it('serverUrl 是 http + 同 host 同端口的 ws → 放行（本需求主场景）', () => {
    withEnv(
      { ...ACP('ws://10.0.0.5:8080/loom/ade/29/worker/api/acp/connect'), LOOM_SERVER_URL: 'http://10.0.0.5:8080' },
      () => {
        expect(isSubsessionEndpointUsable()).toBe(true)
        expect(readSubsessionEnv().ok).toBe(true) // 同一把尺：可见 ⇔ 调用可成功
      },
    )
  })

  it('serverUrl 是 https + ws endpoint → 拒绝（endpoint 被误配成 ws 不得放行）', () => {
    withEnv({ ...ACP('ws://loom.example/loom/ade/29/worker/api/acp/connect'), LOOM_SERVER_URL: 'https://loom.example' }, () =>
      expect(isSubsessionEndpointUsable()).toBe(false),
    )
  })

  it('serverUrl 是 http 但 endpoint 指向别的 host → 拒绝（同源约束）', () => {
    withEnv({ ...ACP('ws://evil.example/loom/ade/29/worker/api/acp/connect'), LOOM_SERVER_URL: 'http://10.0.0.5:8080' }, () =>
      expect(isSubsessionEndpointUsable()).toBe(false),
    )
  })

  it('同 hostname 不同端口 → 拒绝（比 host 含端口，不是 hostname）', () => {
    withEnv({ ...ACP('ws://10.0.0.5:9090/loom/ade/29/worker/api/acp/connect'), LOOM_SERVER_URL: 'http://10.0.0.5:8080' }, () =>
      expect(isSubsessionEndpointUsable()).toBe(false),
    )
  })

  it('默认端口写法与省略写法视为同源（WHATWG 两端同样剥 80）', () => {
    withEnv({ ...ACP('ws://10.0.0.5:80/loom/ade/29/worker/api/acp/connect'), LOOM_SERVER_URL: 'http://10.0.0.5' }, () =>
      expect(isSubsessionEndpointUsable()).toBe(true),
    )
  })

  it('LOOM_SERVER_URL 缺失 / 空串 → 拒绝（fail-closed）', () => {
    const endpoint = 'ws://10.0.0.5:8080/loom/ade/29/worker/api/acp/connect'
    withEnv({ ...ACP(endpoint), LOOM_SERVER_URL: undefined }, () => expect(isSubsessionEndpointUsable()).toBe(false))
    withEnv({ ...ACP(endpoint), LOOM_SERVER_URL: '' }, () => expect(isSubsessionEndpointUsable()).toBe(false))
  })

  it('LOOM_SERVER_URL 不是合法 URL → 拒绝（解析失败走保守分支）', () => {
    withEnv({ ...ACP('ws://10.0.0.5:8080/x'), LOOM_SERVER_URL: 'http://' }, () =>
      expect(isSubsessionEndpointUsable()).toBe(false),
    )
  })

  it('serverUrl 是 http 时 wss endpoint 照常放行（新分支不影响既有 wss 路径）', () => {
    withEnv({ ...ACP('wss://other.example/x'), LOOM_SERVER_URL: 'http://10.0.0.5:8080' }, () =>
      expect(isSubsessionEndpointUsable()).toBe(true),
    )
  })
})

describe('parseBearer', () => {
  it('从 Authorization: Bearer 提取 token', () => {
    expect(parseBearer('Authorization: Bearer abc')).toBe('abc')
  })
  it('无 Bearer → 空串', () => {
    expect(parseBearer('x-api-key: k')).toBe('')
  })
  it('undefined → 空串', () => {
    expect(parseBearer(undefined)).toBe('')
  })

  // header 名必须严格相等，不能子串命中：TS transport 只剔除 name 恰为 Authorization 的行，
  // Proxy-Authorization / X-Authorization 会保留且拼在 loom token 那行之前 → 子会话用错 Bearer → KB 401
  it('Proxy-Authorization 在前时不得误取其 token', () => {
    expect(parseBearer('Proxy-Authorization: Bearer proxy-tok\nAuthorization: Bearer loom-tok')).toBe('loom-tok')
  })
  it('X-Authorization 在前时不得误取其 token', () => {
    expect(parseBearer('X-Authorization: Bearer x-tok\nAuthorization: Bearer loom-tok')).toBe('loom-tok')
  })
  it('只有 *-Authorization 而无真 Authorization → 空串（宁可无 bearer，不可用错 bearer）', () => {
    expect(parseBearer('Proxy-Authorization: Bearer proxy-tok')).toBe('')
  })
  it('多条 Authorization → 取最后一条（与 client.ts getCustomHeaders 的 last-wins 同口径）', () => {
    expect(parseBearer('Authorization: Bearer stale\nAuthorization: Bearer fresh')).toBe('fresh')
  })
  it('header 名大小写不敏感 + 两侧空白 trim（与 getCustomHeaders 的 name/value trim 同口径）', () => {
    expect(parseBearer('AUTHORIZATION:   Bearer   abc')).toBe('abc')
    expect(parseBearer('  authorization :  Bearer  abc  ')).toBe('abc')
  })
  it('CRLF 分隔同样按行拆', () => {
    expect(parseBearer('x-api-key: k\r\nAuthorization: Bearer abc')).toBe('abc')
  })
})
