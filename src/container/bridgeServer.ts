import { spawn } from 'node:child_process'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { accessSync, constants, lstatSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, posix } from 'node:path'
import type { Readable, Writable } from 'node:stream'
import { z } from 'zod'
import { MAX_CONCURRENT_ATTACHMENT_READS, SDK_ATTACHMENT_CAPABILITY, type AttachmentReadReply, type AttachmentReadRequest } from '../attachmentProtocol.js'
import { AgentSdkError, errorMessage, scrubApiKey } from '../errors.js'
import { deriveSdkStoragePaths, inspectHomeDirReadOnly, realpathCanonical, validateSessionIdInput } from '../internalDeps.js'
import {
  BRIDGE_METHODS,
  BRIDGE_CAPABILITY_WEB_TOOLS,
  BRIDGE_PROTOCOL_VERSION,
  BridgeAttachmentSendParamsSchema,
  BridgeHostToContainerFrameSchema,
  BridgeInitializeParamsSchema,
  BridgeWorkspaceCheckParamsSchema,
  BridgeHistoryDeleteParamsSchema,
  BridgeHistoryListParamsSchema,
  BridgeHistoryMessagesParamsSchema,
  BridgeHistorySessionParamsSchema,
  BridgeSessionCreateParamsSchema,
  BridgeSessionResumeParamsSchema,
  DEFAULT_ARTIFACT_VERIFY_TIMEOUT_MS,
  DEFAULT_SETUP_SCRIPT_TIMEOUT_MS,
  MAX_CONCURRENT_LLM_REQUESTS,
  MAX_LLM_REQUEST_BODY_BYTES,
  type BridgeArtifactVerifyResFrame,
  type BridgeAttachmentReadResFrame,
  type BridgeLlmResChunkFrame,
  type BridgeLlmResEndFrame,
  type BridgeLlmResErrFrame,
  type BridgeLlmResHeadFrame,
  type BridgeRequestFrame,
} from '../protocol/bridgeV1.js'
import type { ArtifactVerifyCandidateFile } from '../protocol/v1.js'
import type { WebToolName, WebToolReply, WebToolRequest, WebToolsOptions } from '../webTools.js'
import { validateExecutableFile } from '../runtimeResolver.js'
import { deletePersistedSessionState, SessionOwner } from '../sessionOwner.js'
import { hasPersistedSessionState, listPersistedSessions, readPersistedSessionLogId, readSessionMessages } from '../sessionStore.js'
import { SKILL_CATALOG_WAIT_MS, scanSkillCatalog } from '../skillCatalog.js'
import { listLocalSkills, MAX_SKILLS_DIRS } from '../skillsStore.js'
import type { InteractionResponse, RunInput, SkillsStatus } from '../types.js'
import { checkWorkspacePaths } from './workspaceCheck.js'
import { SDK_VERSION } from '../version.js'
import { DEFAULT_CONTAINER_BUNDLE_MOUNT_PATH } from './mountUtils.js'
import { attachBoundedNdjsonReader, PriorityNdjsonWriter } from './priorityWriter.js'

declare const __LOOM_BRIDGE_COMPILED__: boolean | undefined

const ALLOWED_LLM_PATHS = new Set(['/v1/messages', '/v1/messages/count_tokens'])
const FORWARDED_LLM_REQUEST_HEADERS = new Set([
  'content-type',
  'accept',
  'anthropic-version',
  'anthropic-beta',
  'x-stainless-lang',
  'x-stainless-package-version',
  'x-stainless-os',
  'x-stainless-arch',
  'x-stainless-runtime',
  'x-stainless-runtime-version',
])
const MAX_SETUP_STDERR_CHARS = 2048
const HOST_ATTACHMENT_READ_TIMEOUT_MS = 30_000
const AttachmentStatusParamsSchema = z.strictObject({ runId: z.string().uuid() })

interface ActiveProxyStream {
  res: ServerResponse
  headersSent: boolean
  completed: boolean
}

function constantTimeTokenMatch(provided: string | undefined, expected: string): boolean {
  if (!provided) return false
  const candidate = provided.startsWith('Bearer ') ? provided.slice('Bearer '.length).trim() : provided.trim()
  const a = Buffer.from(candidate, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  if (a.length !== b.length) return false
  return timingSafeEqual(a, b)
}

async function sampleSetupScriptEnvironment(
  setupScript: string,
  timeoutMs = DEFAULT_SETUP_SCRIPT_TIMEOUT_MS,
): Promise<NodeJS.ProcessEnv> {
  try {
    const lst = lstatSync(setupScript)
    if (lst.isSymbolicLink()) {
      const real = realpathCanonical(setupScript)
      if (!statSync(real).isFile()) {
        throw new Error(`setupScript target is not a regular file (${setupScript})`)
      }
    } else if (!lst.isFile()) {
      throw new Error(`setupScript is not a regular file (${setupScript})`)
    }
    accessSync(setupScript, constants.R_OK)
  } catch (err) {
    throw new AgentSdkError('runtime_unavailable', `Container setupScript check failed: ${errorMessage(err)}`, err)
  }

  return new Promise<NodeJS.ProcessEnv>((resolvePromise, rejectPromise) => {
    const child = spawn(
      '/bin/bash',
      ['-c', 'set -e; source "$1" >/dev/null && env -0', '_', setupScript],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: process.env,
      },
    )

    const stdoutChunks: Buffer[] = []
    let stderrText = ''
    let timedOut = false

    const timer = setTimeout(() => {
      timedOut = true
      try { child.kill('SIGKILL') } catch { /* ignore */ }
    }, timeoutMs)
    timer.unref?.()

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutChunks.push(chunk)
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderrText = (stderrText + chunk).slice(-MAX_SETUP_STDERR_CHARS)
    })

    child.once('error', (err) => {
      clearTimeout(timer)
      rejectPromise(new AgentSdkError('runtime_unavailable', `Failed to execute setupScript "${setupScript}": ${err.message}`, err))
    })

    child.once('close', (code, signal) => {
      clearTimeout(timer)
      if (timedOut) {
        const diag = scrubApiKey(stderrText).trim()
        rejectPromise(
          new AgentSdkError(
            'runtime_unavailable',
            `Container setupScript "${setupScript}" timed out after ${timeoutMs}ms${diag ? `: ${diag}` : ''}`,
          ),
        )
        return
      }
      if (code !== 0) {
        const diag = scrubApiKey(stderrText).trim()
        rejectPromise(
          new AgentSdkError(
            'runtime_unavailable',
            `Container setupScript "${setupScript}" exited with code=${String(code)}, signal=${String(signal)}${diag ? `: ${diag}` : ''}`,
          ),
        )
        return
      }

      const combined = Buffer.concat(stdoutChunks).toString('utf8')
      const sampled: NodeJS.ProcessEnv = {}
      for (const entry of combined.split('\0')) {
        if (!entry) continue
        const eqIdx = entry.indexOf('=')
        if (eqIdx <= 0) continue
        const key = entry.slice(0, eqIdx)
        const val = entry.slice(eqIdx + 1)
        sampled[key] = val
      }
      resolvePromise(sampled)
    })
  })
}

function verifyStateHomeWritable(homeDir: string): string {
  const lstHome = (() => {
    try {
      return lstatSync(homeDir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        mkdirSync(homeDir, { recursive: true, mode: 0o700 })
        return lstatSync(homeDir)
      }
      throw err
    }
  })()

  if (lstHome.isSymbolicLink() || !lstHome.isDirectory()) {
    throw new AgentSdkError('runtime_unavailable', `Container state HOME must be a non-symlink directory: ${homeDir}`)
  }

  const loomDir = join(homeDir, '.loom')
  try {
    const lstLoom = lstatSync(loomDir)
    if (lstLoom.isSymbolicLink() || !lstLoom.isDirectory()) {
      throw new AgentSdkError('runtime_unavailable', `Container state directory must be a non-symlink directory: ${loomDir}`)
    }
  } catch (err) {
    if (err instanceof AgentSdkError) throw err
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      mkdirSync(loomDir, { recursive: true, mode: 0o700 })
    } else {
      throw new AgentSdkError('runtime_unavailable', `Cannot access container state directory "${loomDir}": ${errorMessage(err)}`, err)
    }
  }

  const probePath = join(loomDir, `.bridge-write-probe-${process.pid}-${randomUUID().slice(0, 8)}`)
  try {
    writeFileSync(probePath, 'ok', { mode: 0o600, flag: 'wx' })
    rmSync(probePath, { force: true })
  } catch (err) {
    throw new AgentSdkError(
      'runtime_unavailable',
      `Container user lacks read-write permission on state directory "${loomDir}": ${errorMessage(err)}`,
      err,
    )
  }

  return realpathCanonical(homeDir)
}

export interface BridgeServerOptions {
  input: Readable
  output: Writable
  bundleDir?: string
  homeDir?: string
  runtimePathOverride?: string
  ripgrepPathOverride?: string
  onShutdownComplete?: () => void
}

export class ContainerBridgeServer {
  private readonly writer: PriorityNdjsonWriter
  private initialized = false
  private shuttingDown = false
  private shutdownPromise: Promise<void> | null = null
  private networkMode: 'host-proxy' | 'direct' = 'host-proxy'
  private runtimeBaseEnv?: NodeJS.ProcessEnv
  private verifiedHomeDir?: string
  private runtimePath = ''
  private ripgrepPath = ''

  private session: SessionOwner | null = null
  private proxyServer: Server | null = null
  private proxyPort: number | null = null
  private readonly proxyToken = randomBytes(32).toString('hex')
  private readonly activeLlmStreams = new Map<string, ActiveProxyStream>()
  private readonly pendingWebTools = new Map<string, (result: WebToolReply) => void>()
  private readonly pendingArtifactVerifies = new Map<
    string,
    { resolve: (res: { ok: true } | { ok: false; error: string }) => void; timer: ReturnType<typeof setTimeout> }
  >()
  private readonly pendingAttachmentReads = new Map<string, (reply: AttachmentReadReply) => void>()

  constructor(private readonly opts: BridgeServerOptions) {
    this.writer = new PriorityNdjsonWriter(opts.output, () => {
      void this.shutdown()
    })
  }

  start(): void {
    attachBoundedNdjsonReader({
      stream: this.opts.input,
      onLine: (line) => {
        void this.handleLine(line)
      },
      onEnd: () => {
        void this.shutdown()
      },
      onError: () => {
        void this.shutdown()
      },
    })
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise
    this.shuttingDown = true
    this.shutdownPromise = (async () => {
      for (const settle of this.pendingWebTools.values()) settle({ status: 'cancelled' })
      for (const [reqId, pending] of this.pendingArtifactVerifies) {
        clearTimeout(pending.timer)
        this.pendingArtifactVerifies.delete(reqId)
        pending.resolve({ ok: false, error: 'Bridge shutting down' })
      }
      for (const finish of this.pendingAttachmentReads.values()) {
        finish({ ok: false, error: 'Bridge shutting down' })
      }
      for (const [reqId, active] of this.activeLlmStreams) {
        this.activeLlmStreams.delete(reqId)
        try { active.res.destroy() } catch { /* ignore */ }
      }
      if (this.proxyServer) {
        const srv = this.proxyServer
        this.proxyServer = null
        await new Promise<void>((r) => srv.close(() => r()))
      }
      if (this.session) {
        const s = this.session
        this.session = null
        await s.dispose().catch(() => {})
      }
      this.writer.close()
      this.opts.onShutdownComplete?.()
    })()
    return this.shutdownPromise
  }

  private async ensureLoopbackProxyStarted(): Promise<number> {
    if (this.proxyPort !== null) return this.proxyPort
    const srv = createServer((req, res) => {
      void this.handleLocalLlmHttpRequest(req, res)
    })
    await new Promise<void>((resolvePromise, rejectPromise) => {
      srv.once('error', rejectPromise)
      srv.listen(0, '127.0.0.1', () => {
        srv.removeListener('error', rejectPromise)
        resolvePromise()
      })
    })
    srv.unref()
    const addr = srv.address() as AddressInfo
    this.proxyServer = srv
    this.proxyPort = addr.port
    return addr.port
  }

  private async handleLocalLlmHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const providedKey =
      (typeof req.headers['x-api-key'] === 'string' ? req.headers['x-api-key'] : undefined) ??
      (typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined)

    if (!constantTimeTokenMatch(providedKey, this.proxyToken)) {
      res.writeHead(401, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'Unauthorized local proxy request' } }))
      return
    }

    const rawUrl = req.url ?? '/'
    const qIdx = rawUrl.indexOf('?')
    const pathname = posix.normalize(qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx))
    const querySuffix = qIdx === -1 ? '' : rawUrl.slice(qIdx)
    if (req.method !== 'POST' || !ALLOWED_LLM_PATHS.has(pathname)) {
      res.writeHead(403, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'permission_error', message: `Disallowed proxy endpoint: ${String(req.method)} ${pathname}` } }))
      return
    }

    if (this.activeLlmStreams.size >= MAX_CONCURRENT_LLM_REQUESTS) {
      res.writeHead(429, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ type: 'error', error: { type: 'rate_limit_error', message: 'Too many concurrent LLM tunnel requests' } }))
      return
    }

    const chunks: Buffer[] = []
    let totalBytes = 0
    try {
      for await (const chunk of req) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
        totalBytes += buf.length
        if (totalBytes > MAX_LLM_REQUEST_BODY_BYTES) {
          res.writeHead(413, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'LLM request body exceeds maximum tunnel size' } }))
          return
        }
        chunks.push(buf)
      }
    } catch {
      res.destroy()
      return
    }

    if (this.shuttingDown) {
      res.destroy()
      return
    }

    const sanitizedHeaders: Record<string, string> = {}
    for (const [k, v] of Object.entries(req.headers)) {
      const lower = k.toLowerCase()
      if (!FORWARDED_LLM_REQUEST_HEADERS.has(lower)) continue
      if (typeof v === 'string') sanitizedHeaders[lower] = v
      else if (Array.isArray(v) && v.length > 0) sanitizedHeaders[lower] = v.join(', ')
    }

    const reqId = randomUUID()
    const streamState: ActiveProxyStream = { res, headersSent: false, completed: false }
    this.activeLlmStreams.set(reqId, streamState)

    const onClientAbort = () => {
      const current = this.activeLlmStreams.get(reqId)
      if (!current || current.completed) return
      this.activeLlmStreams.delete(reqId)
      this.writer.writeControl({ kind: 'llm.abort', reqId })
    }
    req.once('aborted', onClientAbort)
    res.once('close', onClientAbort)

    this.writer.writeControl({
      kind: 'llm.req',
      reqId,
      method: 'POST',
      path: `${pathname}${querySuffix}`,
      headers: sanitizedHeaders,
      body: Buffer.concat(chunks).toString('utf8'),
    })
  }

  private handleLlmHead(frame: BridgeLlmResHeadFrame): void {
    const entry = this.activeLlmStreams.get(frame.reqId)
    if (!entry || entry.completed) return
    entry.headersSent = true
    entry.res.writeHead(frame.status, frame.headers)
  }

  private handleLlmChunk(frame: BridgeLlmResChunkFrame): void {
    const entry = this.activeLlmStreams.get(frame.reqId)
    if (!entry || entry.completed) return
    if (!entry.headersSent) {
      entry.headersSent = true
      entry.res.writeHead(200, { 'content-type': 'text/event-stream' })
    }
    const buf = frame.encoding === 'base64'
      ? Buffer.from(frame.data, 'base64')
      : Buffer.from(frame.data, 'utf8')
    entry.res.write(buf)
    ;(entry.res as ServerResponse & { flushHeaders?: () => void }).flushHeaders?.()
  }

  private handleLlmEnd(frame: BridgeLlmResEndFrame): void {
    const entry = this.activeLlmStreams.get(frame.reqId)
    if (!entry) return
    entry.completed = true
    this.activeLlmStreams.delete(frame.reqId)
    entry.res.end()
  }

  private handleLlmErr(frame: BridgeLlmResErrFrame): void {
    const entry = this.activeLlmStreams.get(frame.reqId)
    if (!entry) return
    entry.completed = true
    this.activeLlmStreams.delete(frame.reqId)
    if (!entry.headersSent) {
      entry.headersSent = true
      entry.res.writeHead(502, { 'content-type': 'application/json' })
      entry.res.end(JSON.stringify({
        type: 'error',
        error: { type: 'api_error', code: frame.code, message: frame.message },
      }))
    } else {
      entry.res.destroy(new Error(frame.message))
    }
  }

  private handleArtifactVerifyRes(frame: BridgeArtifactVerifyResFrame): void {
    const pending = this.pendingArtifactVerifies.get(frame.reqId)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pendingArtifactVerifies.delete(frame.reqId)
    if (frame.ok) {
      pending.resolve({ ok: true })
    } else {
      pending.resolve({ ok: false, error: frame.error || 'Deliverable file rejected by host mount verification' })
    }
  }

  private requestHostArtifactVerify(
    sessionId: string,
    files: ArtifactVerifyCandidateFile[],
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const reqId = randomUUID()
    return new Promise((resolvePromise) => {
      const timer = setTimeout(() => {
        this.pendingArtifactVerifies.delete(reqId)
        resolvePromise({ ok: false, error: `Host artifact verification timed out after ${DEFAULT_ARTIFACT_VERIFY_TIMEOUT_MS}ms` })
      }, DEFAULT_ARTIFACT_VERIFY_TIMEOUT_MS)
      timer.unref?.()
      this.pendingArtifactVerifies.set(reqId, { resolve: resolvePromise, timer })
      this.writer.writeControl({
        kind: 'artifact.verify.req',
        reqId,
        sessionId,
        files,
      })
    })
  }

  private requestHostAttachmentRead(
    sessionId: string,
    request: AttachmentReadRequest,
    signal: AbortSignal,
  ): Promise<AttachmentReadReply> {
    if (this.shuttingDown || signal.aborted || this.session?.sessionId !== sessionId) {
      return Promise.resolve({ ok: false, error: 'Attachment read is unavailable for this session' })
    }
    const { requestId } = request
    if (this.pendingAttachmentReads.has(requestId)) {
      return Promise.resolve({ ok: false, error: 'Attachment request is already pending' })
    }
    if (this.pendingAttachmentReads.size >= MAX_CONCURRENT_ATTACHMENT_READS) {
      return Promise.resolve({ ok: false, error: 'Too many concurrent attachment reads. Try again.' })
    }
    return new Promise((resolve) => {
      const finish = (reply: AttachmentReadReply) => {
        this.pendingAttachmentReads.delete(requestId)
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        resolve(reply)
      }
      const cancel = (error: string) => {
        finish({ ok: false, error })
        this.writer.writeControl({ kind: 'attachment.read.cancel', requestId })
      }
      const onAbort = () => cancel('Attachment read was cancelled')
      const timer = setTimeout(() => cancel('Host attachment read timed out'), HOST_ATTACHMENT_READ_TIMEOUT_MS)
      timer.unref()
      this.pendingAttachmentReads.set(requestId, finish)
      signal.addEventListener('abort', onAbort, { once: true })
      this.writer.writeControl({ kind: 'attachment.read.req', sessionId, request })
    })
  }

  private handleAttachmentReadRes(frame: BridgeAttachmentReadResFrame): void {
    this.pendingAttachmentReads.get(frame.requestId)?.(frame.reply)
  }

  private hostWebTools(names: WebToolName[]): WebToolsOptions {
    const call = (request: WebToolRequest, signal: AbortSignal): Promise<WebToolReply> => {
      const session = this.session
      const runId = session?.getState().activeRun?.runId
      if (!session || !runId) return Promise.resolve({ status: 'not_allowed' })
      if (signal.aborted) return Promise.resolve({ status: 'cancelled' })
      const reqId = randomUUID()
      return new Promise(resolve => {
        const settle = (result: WebToolReply) => {
          signal.removeEventListener('abort', onAbort)
          this.pendingWebTools.delete(reqId)
          resolve(result)
        }
        const onAbort = () => settle({ status: 'cancelled' })
        signal.addEventListener('abort', onAbort, { once: true })
        this.pendingWebTools.set(reqId, settle)
        this.writer.writeControl({ kind: 'webTool.req', reqId, sessionId: session.sessionId, runId, request })
      })
    }
    return {
      ...(names.includes('WebSearch') && { search: async (input, signal) => {
        const result = await call({ tool: 'WebSearch', input }, signal)
        return result.status !== 'ok' ? result : 'results' in result ? result.results : { status: 'unavailable' }
      } }),
      ...(names.includes('WebFetch') && { fetch: async (input, signal) => {
        const result = await call({ tool: 'WebFetch', input }, signal)
        return result.status !== 'ok' ? result : 'page' in result ? result.page : { status: 'unavailable' }
      } }),
    }
  }

  private async handleLine(line: string): Promise<void> {
    if (this.shuttingDown) return
    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(line)
    } catch {
      await this.shutdown()
      return
    }
    const parsed = BridgeHostToContainerFrameSchema.safeParse(parsedJson)
    if (!parsed.success) {
      await this.shutdown()
      return
    }

    const frame = parsed.data
    switch (frame.kind) {
      case 'req':
        await this.handleRequest(frame)
        return
      case 'webTool.res':
        this.pendingWebTools.get(frame.reqId)?.(frame.result)
        return
      case 'artifact.verify.res':
        this.handleArtifactVerifyRes(frame)
        return
      case 'attachment.read.res':
        this.handleAttachmentReadRes(frame)
        return
      case 'llm.res.head':
        this.handleLlmHead(frame)
        return
      case 'llm.res.chunk':
        this.handleLlmChunk(frame)
        return
      case 'llm.res.end':
        this.handleLlmEnd(frame)
        return
      case 'llm.res.err':
        this.handleLlmErr(frame)
        return
    }
  }

  private replyOk(id: number, result: unknown): void {
    this.writer.writeControl({ kind: 'res', id, ok: true, result })
  }

  private replyError(id: number, err: unknown, redactApiKey?: string): void {
    if (err instanceof AgentSdkError) {
      this.writer.writeControl({
        kind: 'res',
        id,
        ok: false,
        error: {
          code: err.code,
          message: scrubApiKey(err.message, redactApiKey),
          ...(err.timeout ? { timeout: err.timeout } : {}),
        },
      })
      return
    }
    this.writer.writeControl({
      kind: 'res',
      id,
      ok: false,
      error: {
        code: 'runtime_crashed',
        message: scrubApiKey(errorMessage(err), redactApiKey),
      },
    })
  }

  private async handleRequest(req: BridgeRequestFrame): Promise<void> {
    try {
      if (req.method === BRIDGE_METHODS.initialize) {
        const parsed = BridgeInitializeParamsSchema.safeParse(req.params ?? {})
        if (!parsed.success) {
          throw new AgentSdkError('protocol_mismatch', `Invalid bridge/initialize params: ${parsed.error.message}`)
        }
        if (parsed.data.sdkVersion !== SDK_VERSION) {
          throw new AgentSdkError(
            'protocol_mismatch',
            `Container loom-bridge version (${SDK_VERSION}) does not match host SDK version (${parsed.data.sdkVersion})`,
          )
        }

        const bundleDir = this.opts.bundleDir ?? process.env.LOOM_BRIDGE_BUNDLE_DIR ?? DEFAULT_CONTAINER_BUNDLE_MOUNT_PATH
        this.runtimePath = this.opts.runtimePathOverride ?? validateExecutableFile(join(bundleDir, 'loom-runtime'), 'container loom-runtime')
        this.ripgrepPath = this.opts.ripgrepPathOverride ?? validateExecutableFile(join(bundleDir, 'rg'), 'container rg')

        const configuredHome = this.opts.homeDir ?? process.env.HOME
        if (!configuredHome || !configuredHome.trim()) {
          throw new AgentSdkError('runtime_unavailable', 'Container HOME directory is not configured')
        }
        this.verifiedHomeDir = verifyStateHomeWritable(configuredHome)

        const sampledEnv = parsed.data.setupScript
          ? await sampleSetupScriptEnvironment(parsed.data.setupScript)
          : undefined
        this.runtimeBaseEnv = {
          ...process.env,
          ...sampledEnv,
          HOME: this.verifiedHomeDir,
          IS_SANDBOX: process.env.IS_SANDBOX === '1' ? '1' : '0',
        }
        this.networkMode = parsed.data.networkMode
        if (this.networkMode === 'host-proxy') {
          await this.ensureLoopbackProxyStarted()
        }
        this.initialized = true

        this.replyOk(req.id, {
          protocolVersion: BRIDGE_PROTOCOL_VERSION,
          sdkVersion: SDK_VERSION,
          capabilities: ['session-v1', 'history-v1', 'skills-v1', 'llm-tunnel-v1', 'artifact-verify-v1', SDK_ATTACHMENT_CAPABILITY, BRIDGE_CAPABILITY_WEB_TOOLS],
          platform: process.platform,
          arch: process.arch,
          ...(typeof process.getuid === 'function' ? { uid: process.getuid() } : {}),
        })
        return
      }

      if (!this.initialized) {
        throw new AgentSdkError('protocol_mismatch', 'Bridge must be initialized before invoking methods')
      }

      switch (req.method) {
        case BRIDGE_METHODS.workspaceCheck: {
          const parsed = BridgeWorkspaceCheckParamsSchema.safeParse(req.params)
          if (!parsed.success) {
            throw new AgentSdkError('protocol_mismatch', `Invalid workspace/check params: ${parsed.error.message}`)
          }
          checkWorkspacePaths(parsed.data, this.runtimePath, this.ripgrepPath)
          this.replyOk(req.id, { ok: true })
          return
        }
        case BRIDGE_METHODS.sessionCreate: {
          if (this.session) {
            throw new AgentSdkError('session_busy', 'Container bridge instance already holds an active session')
          }
          const parsed = BridgeSessionCreateParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            throw new AgentSdkError('invalid_config', `Invalid session/create params: ${parsed.error.message}`)
          }
          const p = parsed.data
          checkWorkspacePaths(p, this.runtimePath, this.ripgrepPath)
          const effectiveModel = this.networkMode === 'host-proxy'
            ? {
                ...p.model,
                baseUrl: `http://127.0.0.1:${await this.ensureLoopbackProxyStarted()}`,
                apiKey: this.proxyToken,
              }
            : p.model

          let resolvedSessionId = p.sessionId ?? ''
          const created = await SessionOwner.create(
            {
              workspaceRoot: p.workspaceRoot,
              ...(p.outputDir ? { outputDir: p.outputDir } : {}),
              model: effectiveModel,
              ...(p.instructions !== undefined ? { instructions: p.instructions } : {}),
              ...(p.domainKnowledgeDir ? { domainKnowledgeDir: p.domainKnowledgeDir } : {}),
              ...(p.domainKnowledgeMode ? { domainKnowledgeMode: p.domainKnowledgeMode } : {}),
              ...(p.skillsDirs ? { skillsDirs: p.skillsDirs } : {}),
              ...(p.webTools?.length ? { webTools: this.hostWebTools(p.webTools) } : {}),
              ...(p.sessionId ? { sessionId: p.sessionId } : {}),
              ...(p.userId !== undefined ? { userId: p.userId } : {}),
              ...(p.persistence ? { persistence: p.persistence } : {}),
              ...(p.permissionMode ? { permissionMode: p.permissionMode } : {}),
              ...(p.runtimeTimeouts ? { runtimeTimeouts: p.runtimeTimeouts } : {}),
              onStartupProgress: (progress) => {
                this.writer.writeControl({ kind: 'evt', channel: 'startup.progress', payload: progress })
              },
              onEvent: (event) => {
                this.writer.writeControl({ kind: 'evt', channel: 'agent.event', payload: event })
              },
            },
            {
              homeDir: this.verifiedHomeDir,
              runtimePath: this.runtimePath,
              ripgrepPath: this.ripgrepPath,
              ...(p.workingDirectory ? { workingDirectory: p.workingDirectory } : {}),
              baseEnv: this.runtimeBaseEnv,
              streamBashOutput: true,
              ...(p.workspaceBinding ? { workspaceBinding: p.workspaceBinding } : {}),
              verifySubmittedFiles: (files) => this.requestHostArtifactVerify(resolvedSessionId || 'pending', files),
              readAttachment: (request, signal) => this.requestHostAttachmentRead(resolvedSessionId, request, signal),
            },
          )
          resolvedSessionId = created.sessionId
          this.session = created
          const logId = created.getAttachmentLogId()
          this.replyOk(req.id, {
            sessionId: created.sessionId,
            initialState: created.getState(),
            ...(logId ? { logId } : {}),
          })
          return
        }

        case BRIDGE_METHODS.sessionResume: {
          if (this.session) {
            throw new AgentSdkError('session_busy', 'Container bridge instance already holds an active session')
          }
          const parsed = BridgeSessionResumeParamsSchema.safeParse(req.params ?? {})
          if (!parsed.success) {
            throw new AgentSdkError('invalid_config', `Invalid session/resume params: ${parsed.error.message}`)
          }
          const p = parsed.data
          checkWorkspacePaths(p, this.runtimePath, this.ripgrepPath)
          const effectiveModel = this.networkMode === 'host-proxy'
            ? {
                ...p.model,
                baseUrl: `http://127.0.0.1:${await this.ensureLoopbackProxyStarted()}`,
                apiKey: this.proxyToken,
              }
            : p.model

          const resumed = await SessionOwner.resume(
            {
              workspaceRoot: p.workspaceRoot,
              ...(p.outputDir ? { outputDir: p.outputDir } : {}),
              model: effectiveModel,
              ...(p.instructions !== undefined ? { instructions: p.instructions } : {}),
              ...(p.domainKnowledgeDir ? { domainKnowledgeDir: p.domainKnowledgeDir } : {}),
              ...(p.domainKnowledgeMode ? { domainKnowledgeMode: p.domainKnowledgeMode } : {}),
              ...(p.skillsDirs ? { skillsDirs: p.skillsDirs } : {}),
              ...(p.webTools?.length ? { webTools: this.hostWebTools(p.webTools) } : {}),
              sessionId: p.sessionId,
              ...(p.userId !== undefined ? { userId: p.userId } : {}),
              ...(p.permissionMode ? { permissionMode: p.permissionMode } : {}),
              ...(p.runtimeTimeouts ? { runtimeTimeouts: p.runtimeTimeouts } : {}),
              ...(p.historyLimitTurns !== undefined ? { historyLimitTurns: p.historyLimitTurns } : {}),
              onStartupProgress: (progress) => {
                this.writer.writeControl({ kind: 'evt', channel: 'startup.progress', payload: progress })
              },
              onEvent: (event) => {
                this.writer.writeControl({ kind: 'evt', channel: 'agent.event', payload: event })
              },
            },
            {
              homeDir: this.verifiedHomeDir,
              runtimePath: this.runtimePath,
              ripgrepPath: this.ripgrepPath,
              ...(p.workingDirectory ? { workingDirectory: p.workingDirectory } : {}),
              baseEnv: this.runtimeBaseEnv,
              streamBashOutput: true,
              workspaceBinding: p.workspaceBinding,
              verifySubmittedFiles: (files) => this.requestHostArtifactVerify(p.sessionId, files),
              readAttachment: (request, signal) => this.requestHostAttachmentRead(p.sessionId, request, signal),
            },
          )
          this.session = resumed.session
          const logId = resumed.session.getAttachmentLogId()
          this.replyOk(req.id, {
            sessionId: resumed.session.sessionId,
            initialState: resumed.session.getState(),
            turns: resumed.turns,
            nextCursor: resumed.nextCursor,
            ...(logId ? { logId } : {}),
          })
          return
        }

        case BRIDGE_METHODS.sessionSend: {
          if (!this.session) throw new AgentSdkError('session_closed', 'No active session in bridge')
          if (req.params && ('runId' in req.params || 'attachments' in req.params)) {
            const parsed = BridgeAttachmentSendParamsSchema.safeParse(req.params)
            if (!parsed.success) throw new AgentSdkError('protocol_mismatch', 'Invalid attachment send params')
            const { runId, attachments, ...input } = parsed.data
            this.replyOk(req.id, await this.session.sendWithAttachmentDescriptors(input, runId, attachments))
            return
          }
          const out = await this.session.send(req.params as unknown as RunInput)
          this.replyOk(req.id, out)
          return
        }

        case BRIDGE_METHODS.attachmentStatus: {
          if (!this.session) throw new AgentSdkError('session_closed', 'No active session in bridge')
          const parsed = AttachmentStatusParamsSchema.safeParse(req.params)
          if (!parsed.success) throw new AgentSdkError('protocol_mismatch', 'Invalid attachment status params')
          this.replyOk(req.id, this.session.getAttachmentRunStatus(parsed.data.runId))
          return
        }

        case BRIDGE_METHODS.sessionRespond: {
          if (!this.session) throw new AgentSdkError('session_closed', 'No active session in bridge')
          const receipt = await this.session.respond(req.params as unknown as InteractionResponse)
          this.replyOk(req.id, receipt)
          return
        }

        case BRIDGE_METHODS.sessionCancel: {
          if (!this.session) throw new AgentSdkError('session_closed', 'No active session in bridge')
          const cancelled = await this.session.cancel()
          this.replyOk(req.id, cancelled)
          return
        }

        case BRIDGE_METHODS.sessionGetState: {
          if (!this.session) throw new AgentSdkError('session_closed', 'No active session in bridge')
          this.replyOk(req.id, this.session.getState())
          return
        }

        case BRIDGE_METHODS.sessionDispose: {
          if (this.session) {
            const s = this.session
            this.session = null
            await s.dispose()
          }
          this.replyOk(req.id, { ok: true })
          setImmediate(() => {
            void this.shutdown()
          })
          return
        }

        case BRIDGE_METHODS.historyList: {
          const { workspaceBinding, ...p } = BridgeHistoryListParamsSchema.parse(req.params)
          const listed = await listPersistedSessions(p, { homeDir: this.verifiedHomeDir, historyWorkspaceBinding: workspaceBinding })
          this.replyOk(req.id, listed)
          return
        }

        case BRIDGE_METHODS.historyMessages: {
          const { workspaceBinding, ...p } = BridgeHistoryMessagesParamsSchema.parse(req.params)
          const messages = await readSessionMessages(p, { homeDir: this.verifiedHomeDir, historyWorkspaceBinding: workspaceBinding })
          this.replyOk(req.id, messages)
          return
        }

        case BRIDGE_METHODS.historyHas: {
          const { workspaceBinding, ...p } = BridgeHistorySessionParamsSchema.parse(req.params)
          const exists = await hasPersistedSessionState(p, { homeDir: this.verifiedHomeDir, historyWorkspaceBinding: workspaceBinding })
          this.replyOk(req.id, { exists })
          return
        }

        case BRIDGE_METHODS.historyAttachmentIdentity: {
          const { workspaceBinding, sessionId: rawSessionId, userId } = BridgeHistorySessionParamsSchema.parse(req.params)
          const sessionId = validateSessionIdInput(rawSessionId)
          const home = inspectHomeDirReadOnly(this.verifiedHomeDir, true, 'session_recovery_failed')
          const paths = home ? deriveSdkStoragePaths(home, userId) : null
          const existing = paths ? readPersistedSessionLogId(paths, sessionId) : undefined
          const logId = paths && existing ? readPersistedSessionLogId(paths, sessionId, workspaceBinding) : undefined
          const inScope = !existing || logId === existing
          this.replyOk(req.id, { logId: inScope ? (logId ?? null) : null, inScope })
          return
        }

        case BRIDGE_METHODS.historyDelete: {
          const { workspaceBinding, expectedLogId, ...p } = BridgeHistoryDeleteParamsSchema.parse(req.params)
          const deleted = await deletePersistedSessionState(p, {
            homeDir: this.verifiedHomeDir,
            runtimePath: this.runtimePath,
            ripgrepPath: this.ripgrepPath,
            historyWorkspaceBinding: workspaceBinding,
            expectedLogId,
          })
          this.replyOk(req.id, { deleted })
          return
        }

        case BRIDGE_METHODS.skillsList: {
          const p = (req.params ?? {}) as { skillsDirs: string[] }
          const catalog = await this.scanContainerSkillsAbortable(p.skillsDirs)
          this.replyOk(req.id, catalog)
          return
        }

        default:
          throw new AgentSdkError('protocol_mismatch', `Unknown bridge method: ${req.method}`)
      }
    } catch (err) {
      const maybeKey = typeof (req.params as { model?: { apiKey?: unknown } } | undefined)?.model?.apiKey === 'string'
        ? (req.params as { model: { apiKey: string } }).model.apiKey
        : undefined
      this.replyError(req.id, err, maybeKey)
    }
  }

  private async scanContainerSkillsAbortable(skillsDirs: string[]): Promise<SkillsStatus> {
    if (
      !Array.isArray(skillsDirs) ||
      skillsDirs.length < 1 ||
      skillsDirs.length > MAX_SKILLS_DIRS ||
      skillsDirs.some((d) => typeof d !== 'string' || !d.trim())
    ) {
      throw new AgentSdkError('invalid_config', `listSkills.skillsDirs must have 1 to ${MAX_SKILLS_DIRS} non-empty paths`)
    }
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), SKILL_CATALOG_WAIT_MS)
      timer.unref?.()
      try {
        return await scanSkillCatalog({ skillsDirs, signal: controller.signal })
      } finally {
        clearTimeout(timer)
      }
    } catch (err) {
      if (
        err instanceof AgentSdkError &&
        (err.code === 'invalid_config' || err.message.includes('timed out') || err.message.includes('cancelled'))
      ) {
        throw err
      }
      return this.spawnInternalSkillScanSubprocess(skillsDirs)
    }
  }

  private spawnInternalSkillScanSubprocess(skillsDirs: string[]): Promise<SkillsStatus> {
    if (typeof __LOOM_BRIDGE_COMPILED__ !== 'boolean' || !__LOOM_BRIDGE_COMPILED__) {
      return listLocalSkills({ skillsDirs }, this.verifiedHomeDir)
    }
    return new Promise((resolvePromise, rejectPromise) => {
      let child
      try {
        child = spawn(
          process.execPath,
          ['--internal-scan-skills'],
          { stdio: ['pipe', 'pipe', 'pipe'], env: process.env },
        )
      } catch {
        listLocalSkills({ skillsDirs }, this.verifiedHomeDir).then(
          resolvePromise,
          rejectPromise,
        )
        return
      }
      let stdout = ''
      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        try { child.kill('SIGKILL') } catch { /* ignore */ }
      }, SKILL_CATALOG_WAIT_MS)
      timer.unref?.()

      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk
      })
      child.once('error', () => {
        clearTimeout(timer)
        listLocalSkills({ skillsDirs }, this.verifiedHomeDir).then(
          resolvePromise,
          rejectPromise,
        )
      })
      child.once('close', () => {
        clearTimeout(timer)
        if (timedOut) {
          rejectPromise(new AgentSdkError('skills_unavailable', `Skill catalog scan timed out after ${SKILL_CATALOG_WAIT_MS}ms`))
          return
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as { ok: boolean; status?: SkillsStatus; message?: string }
          if (parsed.ok && parsed.status) {
            resolvePromise(parsed.status)
          } else {
            rejectPromise(new AgentSdkError('skills_unavailable', parsed.message ?? 'Skill catalog scan failed'))
          }
        } catch {
          listLocalSkills({ skillsDirs }, this.verifiedHomeDir).then(
            resolvePromise,
            rejectPromise,
          )
        }
      })
      child.stdin.end(JSON.stringify({ skillsDirs, homeDir: this.verifiedHomeDir }))
    })
  }
}
