import { test } from 'node:test'
import assert from 'node:assert/strict'
import { access, chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { PassThrough, Readable } from 'node:stream'
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import type { Plugin, ViteDevServer } from 'vite'
import config from '../vite.config.ts'

type Middleware = (req: IncomingMessage, res: ServerResponse) => Promise<void> | void

function getLocalPortfolioMiddlewares(): Map<string, Middleware> {
  const plugins = ((config.plugins ?? []) as unknown[]).flat(Infinity) as Plugin[]
  const plugin = plugins.find((p) => p && typeof p === 'object' && p.name === 'local-portfolio')
  assert.ok(plugin, 'local-portfolio plugin should be registered')
  assert.equal(typeof plugin.configureServer, 'function')

  const middlewares = new Map<string, Middleware>()
  const server = {
    middlewares: {
      use(route: string, handler: Middleware) {
        middlewares.set(route, handler)
      },
    },
  } as unknown as ViteDevServer

  const configure = plugin.configureServer as unknown as (server: ViteDevServer) => void
  configure.call({}, server)
  return middlewares
}

function createMockReq(options: {
  method?: string
  headers?: IncomingHttpHeaders
  body?: Buffer | string | null
  stream?: Readable
}): IncomingMessage {
  const stream =
    options.stream ??
    (options.body == null ? Readable.from([]) : Readable.from([Buffer.from(options.body)]))
  const req = stream as unknown as IncomingMessage
  req.method = options.method ?? 'POST'
  req.headers = options.headers ?? {
    host: '127.0.0.1:5173',
    origin: 'http://127.0.0.1:5173',
    'content-type': 'application/json',
  }
  return req
}

function createMockRes() {
  const headers = new Map<string, string | number | readonly string[]>()
  let statusCode = 200
  let ended = false
  let body = ''
  const res = {
    setHeader(name: string, value: string | number | readonly string[]) {
      headers.set(name.toLowerCase(), value)
      return res
    },
    writeHead(code: number, extraHeaders?: Record<string, string>) {
      statusCode = code
      if (extraHeaders) {
        for (const [k, v] of Object.entries(extraHeaders)) {
          headers.set(k.toLowerCase(), v)
        }
      }
      return res
    },
    end(chunk?: string | Buffer) {
      if (chunk !== undefined) body += chunk.toString()
      ended = true
      return res
    },
  }
  return {
    res: res as unknown as ServerResponse,
    get statusCode() {
      return statusCode
    },
    get ended() {
      return ended
    },
    get body() {
      return body
    },
    getHeader(name: string) {
      return headers.get(name.toLowerCase())
    },
  }
}

test('POST endpoints return 403 on invalid method, host, origin, or content-type', async () => {
  const middlewares = getLocalPortfolioMiddlewares()
  const cases: Array<[string, string]> = [
    ['/api/local-copilot', 'application/json'],
    ['/api/directa-preview', 'text/csv'],
    ['/api/revolut-preview', 'application/json'],
  ]

  for (const [route, contentType] of cases) {
    const handler = middlewares.get(route)
    assert.ok(handler, `handler for ${route} should exist`)

    const invalidMethod = route === '/api/local-copilot' ? 'PUT' : 'GET'
    const invalidRequests = [
      createMockReq({
        method: invalidMethod,
        headers: {
          host: '127.0.0.1:5173',
          origin: 'http://127.0.0.1:5173',
          'content-type': contentType,
        },
      }),
      createMockReq({
        headers: {
          host: 'localhost:5173',
          origin: 'http://localhost:5173',
          'content-type': contentType,
        },
      }),
      createMockReq({
        headers: {
          host: '127.0.0.1:5173',
          origin: 'http://evil.example',
          'content-type': contentType,
        },
      }),
      createMockReq({
        headers: {
          host: '127.0.0.1:5173',
          origin: 'http://127.0.0.1:5173',
          'content-type': 'text/plain',
        },
      }),
    ]

    for (const req of invalidRequests) {
      const mockRes = createMockRes()
      await handler(req, mockRes.res)
      assert.equal(mockRes.statusCode, 403, `${route} should reject invalid POST with 403`)
      assert.equal(mockRes.ended, true)
    }
  }
})

test('/api/local-copilot enforces 429 concurrency without blocking 403 validation', async () => {
  const middlewares = getLocalPortfolioMiddlewares()
  const handler = middlewares.get('/api/local-copilot')
  assert.ok(handler)

  const inFlightStream = new PassThrough()
  const firstRes = createMockRes()
  const firstPromise = handler(createMockReq({ stream: inFlightStream }), firstRes.res)

  // Invalid POST while a valid request is in-flight must still return 403, not 429.
  const invalidRes = createMockRes()
  await handler(
    createMockReq({
      headers: {
        host: '127.0.0.1:5173',
        origin: 'http://other',
        'content-type': 'application/json',
      },
    }),
    invalidRes.res,
  )
  assert.equal(invalidRes.statusCode, 403)

  // Second valid POST while in-flight must return 429.
  const concurrentRes = createMockRes()
  await handler(createMockReq({ body: '{}' }), concurrentRes.res)
  assert.equal(concurrentRes.statusCode, 429)

  // Finish the in-flight request with invalid payload (400) so generating resets.
  inFlightStream.end('{}')
  await firstPromise
  assert.equal(firstRes.statusCode, 400)

  // Subsequent valid POST is no longer rejected with 429.
  const afterRes = createMockRes()
  await handler(createMockReq({ body: '{}' }), afterRes.res)
  assert.equal(afterRes.statusCode, 400)
})

test('oversized bodies return 413 with no-store JSON headers and reset generating on /api/local-copilot', async () => {
  const middlewares = getLocalPortfolioMiddlewares()

  const endpoints: Array<[string, string, number]> = [
    ['/api/local-copilot', 'application/json', 32_768],
    ['/api/directa-preview', 'text/csv', 2_000_000],
    ['/api/revolut-preview', 'application/json', 4_000_000],
  ]

  for (const [route, contentType, limit] of endpoints) {
    const handler = middlewares.get(route)
    assert.ok(handler)

    const oversized = Buffer.alloc(limit + 1, 0x61)
    const mockRes = createMockRes()
    await handler(
      createMockReq({
        headers: {
          host: '127.0.0.1:5173',
          origin: 'http://127.0.0.1:5173',
          'content-type': contentType,
        },
        body: oversized,
      }),
      mockRes.res,
    )
    assert.equal(
      mockRes.statusCode,
      413,
      `${route} should reject body over ${limit} bytes with 413`,
    )
    assert.equal(mockRes.ended, true)
    assert.equal(mockRes.getHeader('cache-control'), 'no-store')
    assert.equal(mockRes.getHeader('content-type'), 'application/json')
  }

  // Confirm generating was reset in finally after 413 on /api/local-copilot.
  const copilotHandler = middlewares.get('/api/local-copilot')
  assert.ok(copilotHandler)
  const followUpRes = createMockRes()
  await copilotHandler(createMockReq({ body: 'not-json' }), followUpRes.res)
  assert.equal(followUpRes.statusCode, 400)
})

test('stream errors and invalid payloads return 400 across POST endpoints', async () => {
  const middlewares = getLocalPortfolioMiddlewares()

  const endpoints: Array<[string, string]> = [
    ['/api/local-copilot', 'application/json'],
    ['/api/directa-preview', 'text/csv'],
    ['/api/revolut-preview', 'application/json'],
  ]

  for (const [route, contentType] of endpoints) {
    const handler = middlewares.get(route)
    assert.ok(handler)

    const brokenStream = new Readable({
      read() {
        this.destroy(new Error('simulated stream failure'))
      },
    })
    const mockRes = createMockRes()
    await handler(
      createMockReq({
        headers: {
          host: '127.0.0.1:5173',
          origin: 'http://127.0.0.1:5173',
          'content-type': contentType,
        },
        stream: brokenStream,
      }),
      mockRes.res,
    )
    assert.equal(mockRes.statusCode, 400, `${route} should return 400 on stream error`)
    assert.equal(mockRes.ended, true)
  }

  // Invalid JSON and invalid field types on /api/local-copilot return 400 and keep generating clear.
  const copilotHandler = middlewares.get('/api/local-copilot')
  assert.ok(copilotHandler)

  for (const body of [
    '{bad json',
    JSON.stringify({ question: 123, context: '' }),
    JSON.stringify({ question: 'q'.repeat(1001), context: '' }),
  ]) {
    const mockRes = createMockRes()
    await copilotHandler(createMockReq({ body }), mockRes.res)
    assert.equal(mockRes.statusCode, 400)
    assert.equal(mockRes.ended, true)
  }
})

test('GET /api/local-copilot health probe validates same-origin 127.0.0.1 and binary executability', async () => {
  const middlewares = getLocalPortfolioMiddlewares()
  const handler = middlewares.get('/api/local-copilot')
  assert.ok(handler)

  // Rejects non-loopback host, cross-origin Origin, and non-same-origin Sec-Fetch-Site.
  const blockedHeaders: IncomingHttpHeaders[] = [
    { host: 'localhost:5173' },
    { host: '127.0.0.1:5173', origin: 'http://evil.example' },
    { host: '127.0.0.1:5173', 'sec-fetch-site': 'cross-site' },
  ]
  for (const headers of blockedHeaders) {
    const mockRes = createMockRes()
    await handler(createMockReq({ method: 'GET', headers }), mockRes.res)
    assert.equal(mockRes.statusCode, 403)
    assert.equal(mockRes.ended, true)
  }

  const buildDir = fileURLToPath(new URL('../native/apple/.build', import.meta.url))
  const binaryPath = fileURLToPath(new URL('../native/apple/.build/local-copilot', import.meta.url))
  const existedBefore = await access(binaryPath).then(
    () => true,
    () => false,
  )
  if (existedBefore) return

  const validGetReq = () =>
    createMockReq({
      method: 'GET',
      headers: { host: '127.0.0.1:5173', 'sec-fetch-site': 'same-origin' },
    })

  try {
    // Missing binary returns 503 with no-store JSON.
    const missingRes = createMockRes()
    await handler(validGetReq(), missingRes.res)
    assert.equal(missingRes.statusCode, 503)
    assert.equal(missingRes.getHeader('cache-control'), 'no-store')
    assert.equal(missingRes.getHeader('content-type'), 'application/json')
    assert.deepEqual(JSON.parse(missingRes.body), { status: 'unavailable' })

    // Non-executable file returns 503.
    await mkdir(buildDir, { recursive: true })
    await writeFile(binaryPath, '#!/bin/sh\necho "{}"\n', { mode: 0o644 })
    await chmod(binaryPath, 0o644)
    const nonExecRes = createMockRes()
    await handler(validGetReq(), nonExecRes.res)
    assert.equal(nonExecRes.statusCode, 503)
    assert.deepEqual(JSON.parse(nonExecRes.body), { status: 'unavailable' })

    // Executable regular file returns 200.
    await chmod(binaryPath, 0o755)
    const okRes = createMockRes()
    await handler(validGetReq(), okRes.res)
    assert.equal(okRes.statusCode, 200)
    assert.equal(okRes.getHeader('cache-control'), 'no-store')
    assert.equal(okRes.getHeader('content-type'), 'application/json')
    assert.deepEqual(JSON.parse(okRes.body), { status: 'ok' })
  } finally {
    await rm(binaryPath, { force: true })
  }
})
