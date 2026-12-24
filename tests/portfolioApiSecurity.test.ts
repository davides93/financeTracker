import assert from 'node:assert/strict'
import { access, mkdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import type { ViteDevServer } from 'vite'

const repoRoot = new URL('../', import.meta.url)
const configFile = fileURLToPath(new URL('./vite.config.ts', repoRoot))
const outputsDir = fileURLToPath(new URL('./forecasting/outputs', repoRoot))
const scenarioDir = fileURLToPath(new URL('./forecasting/outputs/combined-five-year', repoRoot))
const scenarioPath = fileURLToPath(
  new URL('./forecasting/outputs/combined-five-year/scenarios.json', repoRoot),
)
const canaryBody = JSON.stringify({ canary: 'portfolio-cors-regression-test' })

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

function sendRawRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk) => chunks.push(chunk))
      res.on('end', () => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

describe('Vite dev server /api/portfolio CORS and origin validation', () => {
  let server: ViteDevServer
  let port: number
  let createdCanary = false
  let createdScenarioDir = false
  let createdOutputsDir = false

  before(async () => {
    const hadScenario = await pathExists(scenarioPath)
    if (!hadScenario) {
      createdOutputsDir = !(await pathExists(outputsDir))
      createdScenarioDir = !(await pathExists(scenarioDir))
      await mkdir(scenarioDir, { recursive: true })
      await writeFile(scenarioPath, canaryBody, 'utf8')
      createdCanary = true
    }

    server = await createServer({
      configFile,
      server: { port: 0, strictPort: false },
      logLevel: 'silent',
    })
    await server.listen()
    const address = server.httpServer?.address() as AddressInfo | null
    assert.ok(
      address && typeof address.port === 'number',
      'Vite dev server should bind to a TCP port',
    )
    port = address.port
  })

  after(async () => {
    await server?.close()
    if (createdCanary) {
      await rm(scenarioPath, { force: true })
    }
    if (createdScenarioDir) {
      await rm(scenarioDir, { recursive: true, force: true })
    }
    if (createdOutputsDir) {
      await rm(outputsDir, { recursive: true, force: true })
    }
  })

  test('disables permissive CORS while preserving loopback host and fs.deny', () => {
    assert.equal(server.config.server.cors, false)
    assert.equal(server.config.server.host, '127.0.0.1')
    assert.ok(server.config.server.fs.deny.includes('**/forecasting/**'))
  })

  test('allows same-origin GET /api/portfolio with absent Origin or matching Origin and same-origin Sec-Fetch-Site', async () => {
    const allowedHeaderSets: Record<string, string>[] = [
      {},
      { 'Sec-Fetch-Site': 'same-origin' },
      { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin' },
    ]

    for (const headers of allowedHeaderSets) {
      const res = await fetch(`http://127.0.0.1:${port}/api/portfolio`, { headers })
      assert.equal(res.status, 200)
      assert.equal(res.headers.get('access-control-allow-origin'), null)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('content-type'), 'application/json')
      const body = await res.text()
      if (createdCanary) {
        assert.equal(body, canaryBody)
      } else {
        assert.doesNotThrow(() => JSON.parse(body))
      }
    }
  })

  test('blocks cross-origin GET /api/portfolio with untrusted Origin and cross-site Sec-Fetch-Site', async () => {
    const res = await fetch(`http://127.0.0.1:${port}/api/portfolio`, {
      headers: {
        Origin: 'http://untrusted.localhost:9999',
        'Sec-Fetch-Site': 'cross-site',
      },
    })
    assert.equal(res.status, 403)
    assert.equal(res.headers.get('access-control-allow-origin'), null)
    assert.equal(await res.text(), '')
  })

  test('blocks GET /api/portfolio with mismatched local port Origin or non-same-origin Sec-Fetch-Site', async () => {
    const blockedHeaderSets: Record<string, string>[] = [
      { Origin: 'http://127.0.0.1:9999' },
      { Origin: `https://127.0.0.1:${port}` },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' },
      { 'Sec-Fetch-Site': 'none' },
    ]

    for (const headers of blockedHeaderSets) {
      const res = await fetch(`http://127.0.0.1:${port}/api/portfolio`, { headers })
      assert.equal(res.status, 403)
      assert.equal(res.headers.get('access-control-allow-origin'), null)
      assert.equal(await res.text(), '')
    }
  })

  test('blocks GET /api/portfolio with non-127.0.0.1 Host header', async () => {
    const res = await sendRawRequest(port, 'GET', '/api/portfolio', {
      Host: `localhost:${port}`,
    })
    assert.equal(res.status, 403)
    assert.equal(res.headers['access-control-allow-origin'], undefined)
    assert.equal(res.body, '')
  })

  test('rejects non-GET methods on /api/portfolio without emitting CORS headers', async () => {
    for (const method of ['POST', 'OPTIONS'] as const) {
      const res = await fetch(`http://127.0.0.1:${port}/api/portfolio`, {
        method,
        headers: {
          Origin: 'http://untrusted.localhost:9999',
        },
      })
      assert.equal(res.status, 405)
      assert.equal(res.headers.get('allow'), 'GET')
      assert.equal(res.headers.get('access-control-allow-origin'), null)
    }
  })

  test('enforces same-origin validation on POST API endpoints without CORS headers', async () => {
    for (const [route, contentType] of [
      ['/api/local-copilot', 'application/json'],
      ['/api/directa-preview', 'text/csv'],
      ['/api/revolut-preview', 'application/json'],
    ] as const) {
      const crossSiteRes = await fetch(`http://127.0.0.1:${port}${route}`, {
        method: 'POST',
        headers: {
          Origin: `http://127.0.0.1:${port}`,
          'Sec-Fetch-Site': 'cross-site',
          'Content-Type': contentType,
        },
        body: '{}',
      })
      assert.equal(crossSiteRes.status, 403)
      assert.equal(crossSiteRes.headers.get('access-control-allow-origin'), null)

      const missingOriginRes = await fetch(`http://127.0.0.1:${port}${route}`, {
        method: 'POST',
        headers: {
          'Content-Type': contentType,
        },
        body: '{}',
      })
      assert.equal(missingOriginRes.status, 403)
      assert.equal(missingOriginRes.headers.get('access-control-allow-origin'), null)
    }
  })

  test('blocks private directories and sensitive files via server.fs.deny while serving app assets', async () => {
    const requiredDenyPatterns = [
      '.env',
      '.env.*',
      '*.{crt,pem}',
      '**/.git/**',
      '**/forecasting/**',
      '**/backups/**',
      '**/data/**',
      '**/outputs/**',
      '**/exports/**',
      '**/imports/**',
      '**/private/**',
      '**/secrets/**',
      '**/.agents/**',
      '**/.codex/**',
      '**/.venv/**',
      '**/__pycache__/**',
      '**/design/**',
      '*.key',
      '*.p12',
      '*.pfx',
      '*.keystore',
      '*.jks',
      'credentials*.json',
      'service-account*.json',
      '*.csv',
      '*.pdf',
      '*.ofx',
      '*.qfx',
      '*.qif',
      '*.sqlite*',
      '*.db',
      '*.db-*',
      '*.vault*',
    ]
    for (const pattern of requiredDenyPatterns) {
      assert.ok(
        server.config.server.fs.deny.includes(pattern),
        `server.fs.deny should include ${pattern}`,
      )
    }

    const canaryCases = [
      { relDir: 'backups', relFile: 'backups/canary-backup.json', marker: 'backup-fs-marker' },
      { relDir: 'secrets', relFile: 'secrets/canary-secret.txt', marker: 'secrets-fs-marker' },
      { relDir: 'data', relFile: 'data/canary-ledger.json', marker: 'data-fs-marker' },
      { relDir: null, relFile: 'credentials-canary.json', marker: 'credentials-fs-marker' },
      { relDir: null, relFile: 'canary-export.csv', marker: 'csv-fs-marker' },
      { relDir: null, relFile: 'canary-ledger.sqlite3', marker: 'sqlite-fs-marker' },
      { relDir: null, relFile: 'canary-ledger.vault.json', marker: 'vault-fs-marker' },
      { relDir: null, relFile: 'canary-cert.key', marker: 'key-fs-marker' },
    ] as const

    const createdDirs: string[] = []
    const createdFiles: string[] = []

    try {
      for (const item of canaryCases) {
        if (item.relDir) {
          const dirPath = fileURLToPath(new URL(`./${item.relDir}`, repoRoot))
          if (!(await pathExists(dirPath))) {
            await mkdir(dirPath, { recursive: true })
            createdDirs.push(dirPath)
          }
        }
        const filePath = fileURLToPath(new URL(`./${item.relFile}`, repoRoot))
        assert.equal(
          await pathExists(filePath),
          false,
          `canary path should not pre-exist: ${item.relFile}`,
        )
        await writeFile(filePath, JSON.stringify({ canary: item.marker }), 'utf8')
        createdFiles.push(filePath)
      }

      for (const item of canaryCases) {
        const res = await fetch(`http://127.0.0.1:${port}/${item.relFile}`, {
          headers: { Origin: 'http://untrusted.localhost:9999' },
        })
        assert.equal(res.status, 403, `/${item.relFile} should be denied with 403`)
        assert.equal(res.headers.get('access-control-allow-origin'), null)
        const body = await res.text()
        assert.equal(
          body.includes(item.marker),
          false,
          `/${item.relFile} response should omit canary marker`,
        )
      }
    } finally {
      for (const filePath of createdFiles) {
        await rm(filePath, { force: true })
      }
      for (const dirPath of createdDirs) {
        await rm(dirPath, { recursive: true, force: true })
      }
    }

    // Legitimate app entrypoints and static assets must still be served.
    for (const allowedPath of ['/', '/src/main.tsx', '/favicon.svg']) {
      const res = await fetch(`http://127.0.0.1:${port}${allowedPath}`)
      assert.equal(res.status, 200, `${allowedPath} should remain accessible`)
    }
  })
})
