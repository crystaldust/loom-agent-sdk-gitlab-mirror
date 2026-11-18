import type * as https from 'https'
import { Agent as HttpsAgent } from 'https'
import memoize from 'lodash-es/memoize.js'
import type * as tls from 'tls'
import type * as undici from 'undici'
import { getCACertificates } from './caCerts.js'
import { logForDebugging } from './debug.js'
import { isEnvTruthy } from './envUtils.js'
import { getFsImplementation } from './fsOperations.js'

export type MTLSConfig = {
  cert?: string
  key?: string
  passphrase?: string
}

export type TLSConfig = MTLSConfig & {
  ca?: string | string[] | Buffer
  checkServerIdentity?: (host: string, cert: tls.PeerCertificate) => Error | undefined
}

/**
 * 是否跳过 TLS hostname 校验。仅 LOOM_INSECURE_TLS_SKIP_HOSTNAME=1 时启用——宿主侧
 * (buildIcodeEnv `skipTlsHostnameCheck` / IntelliJ + VS reader) 默认中和为 ""，双层 fail-closed。
 *
 * ⚠️ 这不是关掉 rejectUnauthorized：CA chain / 证书有效期仍校验，只放宽「证书 SAN/CN 必须匹配
 * 请求 host」这一条 identity 校验。应急通道——企业私有化部署证书签给内网域名但走 IP/别名访问时用，
 * 优先运维修证书 SAN。比 loom-cli 的 LOOM_INSECURE_TLS（整关校验）安全一档，两者别混用。
 *
 * 覆盖范围（经此 helper 的 5 个 TLS 构造点）：主模型/LBS 出站（axios getMTLSAgent / undici+Bun
 * fetch getTLSFetchOptions）、MCP 数据传输 + 各 WebSocket（getWebSocketTLSOptions）、HTTPS 代理隧道
 * （createHttpsProxyAgent / getProxyAgent）。这些是 mTLS/CA 也走的同一层，与 NODE_EXTRA_CA_CERTS 对齐。
 *
 * ⚠️ 不覆盖（绕过本 helper 层、直接 bare fetch 到「非模型 API」端点的 niche 路径，且同样未注入 mTLS/CA/proxy，
 * 属 pre-existing 技术债，非本改动引入）：bridge SSE 传输（SSETransport，仅 LOOM_USE_CCR_V2 opt-in）、
 * direct-connect server 模式（createDirectConnectSession）、MCP OAuth 发现/换 token（mcp/auth.createAuthFetch）、
 * telemetry OTLP exporter（instrumentation HttpsProxyAgent，仅 LOOM_ENABLE_TELEMETRY opt-in）。
 * 这些路径连的是 bridge relay / OAuth server / collector 等「非模型 API」端点，直接套模型代理的 TLS 选项有回归风险，
 * 故未一并 wire；它们 fail-closed（开关开了也仍严格校验），需要时另起 scoped 改动逐路径接入。
 */
export const shouldSkipTlsHostnameCheck = (): boolean =>
  isEnvTruthy(process.env.LOOM_INSECURE_TLS_SKIP_HOSTNAME)

/** checkServerIdentity 实现：接受任意 hostname（CA chain 仍由 TLS 层校验）。仅在 skip 开启时挂载。 */
export const skipHostnameCheckServerIdentity = (): undefined => undefined

/**
 * Get mTLS configuration from environment variables
 */
export const getMTLSConfig = memoize((): MTLSConfig | undefined => {
  const config: MTLSConfig = {}

  // Note: NODE_EXTRA_CA_CERTS is automatically handled by Node.js at runtime
  // We don't need to manually load it - Node.js appends it to the built-in CAs automatically

  // Client certificate
  if (process.env.LOOM_CLIENT_CERT) {
    try {
      config.cert = getFsImplementation().readFileSync(
        process.env.LOOM_CLIENT_CERT,
        { encoding: 'utf8' },
      )
      logForDebugging(
        'mTLS: Loaded client certificate from LOOM_CLIENT_CERT',
      )
    } catch (error) {
      logForDebugging(`mTLS: Failed to load client certificate: ${error}`, {
        level: 'error',
      })
    }
  }

  // Client key
  if (process.env.LOOM_CLIENT_KEY) {
    try {
      config.key = getFsImplementation().readFileSync(
        process.env.LOOM_CLIENT_KEY,
        { encoding: 'utf8' },
      )
      logForDebugging('mTLS: Loaded client key from LOOM_CLIENT_KEY')
    } catch (error) {
      logForDebugging(`mTLS: Failed to load client key: ${error}`, {
        level: 'error',
      })
    }
  }

  // Key passphrase
  if (process.env.LOOM_CLIENT_KEY_PASSPHRASE) {
    config.passphrase = process.env.LOOM_CLIENT_KEY_PASSPHRASE
    logForDebugging('mTLS: Using client key passphrase')
  }

  // Only return config if at least one option is set
  if (Object.keys(config).length === 0) {
    return undefined
  }

  return config
})

/**
 * Create an HTTPS agent with mTLS configuration
 */
export const getMTLSAgent = memoize((): HttpsAgent | undefined => {
  const mtlsConfig = getMTLSConfig()
  const caCerts = getCACertificates()
  const skipHostname = shouldSkipTlsHostnameCheck()

  // skipHostname 是独立维度：即便没配 mTLS/CA，开了它也要建 agent 来挂 checkServerIdentity。
  if (!mtlsConfig && !caCerts && !skipHostname) {
    return undefined
  }

  const agentOptions: https.AgentOptions = {
    ...mtlsConfig,
    ...(caCerts && { ca: caCerts }),
    ...(skipHostname && { checkServerIdentity: skipHostnameCheckServerIdentity }),
    // Enable keep-alive for better performance
    keepAlive: true,
  }

  logForDebugging('mTLS: Creating HTTPS agent with custom certificates')
  return new HttpsAgent(agentOptions)
})

/**
 * Get TLS options for WebSocket connections
 */
export function getWebSocketTLSOptions(): tls.ConnectionOptions | undefined {
  const mtlsConfig = getMTLSConfig()
  const caCerts = getCACertificates()
  const skipHostname = shouldSkipTlsHostnameCheck()

  if (!mtlsConfig && !caCerts && !skipHostname) {
    return undefined
  }

  return {
    ...mtlsConfig,
    ...(caCerts && { ca: caCerts }),
    ...(skipHostname && { checkServerIdentity: skipHostnameCheckServerIdentity }),
  }
}

/**
 * Get fetch options with TLS configuration (mTLS + CA certs) for undici
 */
export function getTLSFetchOptions(): {
  tls?: TLSConfig
  dispatcher?: undici.Dispatcher
} {
  const mtlsConfig = getMTLSConfig()
  const caCerts = getCACertificates()
  const skipHostname = shouldSkipTlsHostnameCheck()

  if (!mtlsConfig && !caCerts && !skipHostname) {
    return {}
  }

  const tlsConfig: TLSConfig = {
    ...mtlsConfig,
    ...(caCerts && { ca: caCerts }),
    ...(skipHostname && { checkServerIdentity: skipHostnameCheckServerIdentity }),
  }

  if (typeof Bun !== 'undefined') {
    return { tls: tlsConfig }
  }
  logForDebugging('TLS: Created undici agent with custom certificates')
  // Create a custom undici Agent with TLS options. Lazy-required so that
  // the ~1.5MB undici package is only loaded when mTLS/CA certs are configured.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const undiciMod = require('undici') as typeof undici
  const agent = new undiciMod.Agent({
    connect: {
      cert: tlsConfig.cert,
      key: tlsConfig.key,
      passphrase: tlsConfig.passphrase,
      ...(tlsConfig.ca && { ca: tlsConfig.ca }),
      ...(skipHostname && { checkServerIdentity: skipHostnameCheckServerIdentity }),
    },
    pipelining: 1,
  })

  return { dispatcher: agent }
}

/**
 * Clear the mTLS configuration cache.
 */
export function clearMTLSCache(): void {
  getMTLSConfig.cache.clear?.()
  getMTLSAgent.cache.clear?.()
  logForDebugging('Cleared mTLS configuration cache')
}

/**
 * Configure global Node.js TLS settings
 */
export function configureGlobalMTLS(): void {
  const mtlsConfig = getMTLSConfig()

  if (!mtlsConfig) {
    return
  }

  // NODE_EXTRA_CA_CERTS is automatically handled by Node.js at runtime
  if (process.env.NODE_EXTRA_CA_CERTS) {
    logForDebugging(
      'NODE_EXTRA_CA_CERTS detected - Node.js will automatically append to built-in CAs',
    )
  }
}
