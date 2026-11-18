import { serve } from 'bun'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const FIXTURES_DIR = join(import.meta.dir, 'fixtures')
const PORT = Number(process.env.MOCK_API_PORT ?? 18080)
const TLS_PORT = Number(process.env.MOCK_TLS_PORT ?? 18443)

// Self-signed certificate for 127.0.0.1 (valid 10 years, smoke-test only)
const TLS_KEY = `-----BEGIN PRIVATE KEY-----
MIIEwAIBADANBgkqhkiG9w0BAQEFAASCBKowggSmAgEAAoIBAQC+TD0f8zU6hLMI
eec+VFUdxkOGfM/LhgLgsWHRDqBUqgAy46FAuG3AgzfhGsgbBxiEzM3Nm8wvudyl
Q3BsMc0saPolaY6mD96yeS9hvlhYIrkQV5W1+yPR301a/o2ovsS4R8yF/IoNIBef
stYjphFaUbkS72ELzkO14BmTone2tcTgS4X7qG22VxPBslNEyjy3hv2bbtCe6CXq
5tGE4LNHalhmswrPKv5MJHfnSmWOymHOY5hYMH1gHRSTtp3cs06azZHPY/3efxnD
8vSWJYHKRyfQ8BLTlxJ1TFhTy/1L5Bdb+Lw1Jx+5MfU+gl69A0JKRijiQkVkH7GT
7WPQve39AgMBAAECggEBAJ6zN/qwOkDeL+yutTHe5Mka8m9zIVxLG5VFeRz+xKk2
yUmnWnB+HlGBXRWm3yDjLwh5QFzrREK9DwzoDBa/Bau2tH6E5IkLDR7sP56VPlnq
Q0oksN7+XWYGgx2S0pLa3XYNsrw+2uaNUAZH/5vlP+2B4AWxis5sqz0/cjUUNiAx
UJePHhn2Iqw0HivEs8+XCc1te5TPfj3LFWrkUgTxTzATc5SYIXOWpIdRlBxuHKBF
2VjyAXIHks3eHl8iaC6wNkecW7XSxdxnyJA3GKC5N+u9IrSzJRWN7GYQo1JR8qer
nDQg0lUttR3XfYr8FlwBUoj3GMRws5mzpMh7IoJYuMECgYEA4IT2s9Bk1BV2p23W
/Pxh7w7jDh2/UueYKIwLjY4wGOoPsDBEFg/NLyymy2e/lGHOWDnPgOzy/R938hSu
Nt4F3FTn12MfpfX3cuPPSHmZ7AyD+g96Bl64vfZIfM8I9v8tWJiGMtifZFL5tsUW
3UEq6uqufgGqyakjPM7tc1eag80CgYEA2Prnmk7hKOTjZBkzWGYLGJelUALhyW4u
SIA2Q+WWWVX+ILJySAsI6sNWvmLWjlDIE2KCpY6i9wjqgw8RvGRIumIGqzQ4tcJi
uoZNoIFtqmlgZIQpzM7cWCPqzlj8DTEGooLhHgKybeflY2U9F1YQ5uDRq3g7Ta9+
zrp65HiBQvECgYEAyzbN7Nb0TBnZOZXrfzQYmD3LOV2nbCx+xkRruIY39nT0Gi61
kZpfxxENLxIKjw0vrR82N6VAEedHs28QeEzg1RpsdcEcRiSpAe48EYcu0D5Lviv/
8IAPirC9z2m83YL90jDLVn5HVpDbwJgHJ9/yLoqXwSlVIg3a/RD2Tu29xwkCgYEA
qibv8jkDJq9/hiKg+iRjdTCOSZVI/E3z65TneQ0UfxAJThjBt683men/HyOg/09n
5pOswil9sF2EkawCi4rU4Zw3gJBeHGLIS19AhqqYljc2iPx/TwW1E0VvP8vWNH4K
puwdnwwcYkWkw/JDGwa6EGOi6GVLlBsYRQNFld7N9vECgYEAr334Ez1appq6MLun
TM+ZDPTetJcUPn8pIpyEK4b9LmmfvQS9pmPIQ+o3RyrTRLYrlk4h2GR53+JaQ4dx
apbbDFtA9jhd8/JnerPtDFreS8sWdytdNJRtTrAWc9bIYW1VxIUZF0QtudyG6zxj
v+WEt+mIMlCbiThKJ3RmC2tlL6k=
-----END PRIVATE KEY-----`

const TLS_CERT = `-----BEGIN CERTIFICATE-----
MIICvjCCAaagAwIBAgIJAOlo2ENZ3LuIMA0GCSqGSIb3DQEBCwUAMBQxEjAQBgNV
BAMMCTEyNy4wLjAuMTAeFw0yNjA0MTcxNDMwMzJaFw0zNjA0MTQxNDMwMzJaMBQx
EjAQBgNVBAMMCTEyNy4wLjAuMTCCASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoC
ggEBAL5MPR/zNTqEswh55z5UVR3GQ4Z8z8uGAuCxYdEOoFSqADLjoUC4bcCDN+Ea
yBsHGITMzc2bzC+53KVDcGwxzSxo+iVpjqYP3rJ5L2G+WFgiuRBXlbX7I9HfTVr+
jai+xLhHzIX8ig0gF5+y1iOmEVpRuRLvYQvOQ7XgGZOid7a1xOBLhfuobbZXE8Gy
U0TKPLeG/Ztu0J7oJerm0YTgs0dqWGazCs8q/kwkd+dKZY7KYc5jmFgwfWAdFJO2
ndyzTprNkc9j/d5/GcPy9JYlgcpHJ9DwEtOXEnVMWFPL/UvkF1v4vDUnH7kx9T6C
Xr0DQkpGKOJCRWQfsZPtY9C97f0CAwEAAaMTMBEwDwYDVR0RBAgwBocEfwAAATAN
BgkqhkiG9w0BAQsFAAOCAQEAuxO6hER3zSbDOxASMNBmxP5e4WYJCx1zTQwRDCLP
xz3AaYdDdmsvNIxKujTLmJDCcBQT0WdEDtmlhkCdgRmIAnHjF8kyzhymCqfQqoAE
1gTn2PmXZAfCxOy+6czOxjmJXLCFSmDu119A2Lx2WElrwMMAmhsaAZZYMswQSo18
g4ZUhVrVtHK+zRSO0MN5hEe94Q/RIR81dUNXVPpnV4LWVpGV08CU+2Z18BXfp2rQ
bndZJIu5InAhLaXMPhdqat68bmqZ48qpRvPK9qAIXd5g83pUedmYK/8W9lXtVYFA
Wq3MpdHkQp8wOPRojVLGoitFMXUEWSxfKPagUtXgP5pg7g==
-----END CERTIFICATE-----`

type Fixture = {
  match: { model?: string; systemContains?: string; lastUserContains?: string }
  response: {
    type: 'message' | 'sse'
    // type=message: 一次性 JSON
    content?: unknown
    // type=sse: 流式事件数组，每项 { event: string, data: unknown, delayMs?: number }
    events?: Array<{ event: string; data: unknown; delayMs?: number }>
  }
}

const fixtures: Array<{ name: string; fixture: Fixture }> = readdirSync(FIXTURES_DIR)
  .filter(f => f.endsWith('.json'))
  .map(f => {
    try {
      return {
        name: f,
        fixture: JSON.parse(readFileSync(join(FIXTURES_DIR, f), 'utf-8')) as Fixture,
      }
    } catch (e) {
      console.error(`[mock-api] failed to parse fixture ${f}:`, e)
      process.exit(1)
    }
  })

function pickFixture(body: {
  model?: string
  system?: string | Array<{ text: string }>
  messages: Array<{ role: string; content: unknown }>
}): Fixture | null {
  const lastUser = [...body.messages].reverse().find(m => m.role === 'user')
  const lastUserText = typeof lastUser?.content === 'string'
    ? lastUser.content
    : JSON.stringify(lastUser?.content ?? '')
  const systemText = Array.isArray(body.system)
    ? body.system.map(s => s.text).join('\n')
    : (body.system ?? '')

  for (const { fixture } of fixtures) {
    const m = fixture.match
    if (m.model && body.model !== m.model) continue
    if (m.systemContains && !systemText.includes(m.systemContains)) continue
    if (m.lastUserContains && !lastUserText.includes(m.lastUserContains)) continue
    return fixture
  }
  return null
}

function streamSSE(events: Array<{ event: string; data: unknown; delayMs?: number }>) {
  const encoder = new TextEncoder()
  return new ReadableStream({
    async start(controller) {
      for (const e of events) {
        if (e.delayMs) await new Promise(r => setTimeout(r, e.delayMs))
        controller.enqueue(encoder.encode(`event: ${e.event}\n`))
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(e.data)}\n\n`))
      }
      controller.close()
    },
  })
}

const server = serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url)

    // /v1/messages - Anthropic Messages API
    if (url.pathname === '/v1/messages' && req.method === 'POST') {
      const body = (await req.json()) as Parameters<typeof pickFixture>[0]
      const fixture = pickFixture(body)
      if (!fixture) {
        return new Response(JSON.stringify({
          type: 'error',
          error: { type: 'not_found', message: 'no fixture matched' },
        }), { status: 404, headers: { 'content-type': 'application/json' } })
      }

      if (fixture.response.type === 'sse') {
        if (!fixture.response.events?.length) {
          return new Response(JSON.stringify({
            type: 'error',
            error: { type: 'invalid_fixture', message: 'sse fixture missing events' },
          }), { status: 500, headers: { 'content-type': 'application/json' } })
        }
        return new Response(streamSSE(fixture.response.events), {
          headers: {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          },
        })
      }
      return new Response(JSON.stringify(fixture.response.content), {
        headers: { 'content-type': 'application/json' },
      })
    }

    // /health
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({
        ok: true,
        fixtures: fixtures.length,
      }), { headers: { 'content-type': 'application/json' } })
    }

    return new Response('not found', { status: 404 })
  },
})

// HTTPS server for WebFetch smoke test (self-signed cert, smoke only)
// WebFetchTool upgrades http:// → https://, so we serve the fetch target over TLS.
const tlsServer = serve({
  port: TLS_PORT,
  tls: {
    key: TLS_KEY,
    cert: TLS_CERT,
  },
  fetch(req) {
    const url = new URL(req.url)
    // Smoke fetch target — returns text/markdown with a known marker
    if (url.pathname === '/smoke-fetch-target') {
      return new Response('smoke-fetch-marker\n\nThis is the smoke fetch content.', {
        headers: { 'content-type': 'text/markdown; charset=utf-8' },
      })
    }
    // Smoke fetch target (HTML) — exercises the turndown HTML→markdown path.
    // The marker is HTML-entity-encoded (&#x6d; = 'm'), so the literal
    // "smoke-fetch-marker" only materializes AFTER turndown decodes the entity
    // during HTML→markdown conversion. That makes the downstream haiku fixture
    // (match: smoke-fetch-marker) reachable ONLY when turndown actually ran:
    // if turndown is missing/broken and the WebFetch tool degrades to raw HTML,
    // the body still reads "smoke-fetch-&#x6d;arker", the chain never matches,
    // and tools/web-fetch-html fails — so the test genuinely guards turndown.
    if (url.pathname === '/smoke-fetch-html') {
      return new Response(
        '<html><body><h1>smoke-fetch-&#x6d;arker</h1><p>This is the smoke fetch content.</p></body></html>',
        { headers: { 'content-type': 'text/html; charset=utf-8' } },
      )
    }
    // Health check for TLS server
    if (url.pathname === '/health') {
      return new Response(JSON.stringify({ ok: true, tls: true }), {
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('not found', { status: 404 })
  },
})

console.log(`[mock-api] listening on http://127.0.0.1:${server.port}`)
console.log(`[mock-api] listening on https://127.0.0.1:${tlsServer.port} (TLS)`)
console.log(`[mock-api] loaded ${fixtures.length} fixtures`)
