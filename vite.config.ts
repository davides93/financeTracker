import { execFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { fileURLToPath } from 'node:url'
import { access, readFile, stat } from 'node:fs/promises'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import type { Plugin } from 'vite'

function isSameOriginRequest(req: IncomingMessage, requireOrigin: boolean): boolean {
  const host = req.headers.host
  if (!host || !/^127\.0\.0\.1:\d+$/.test(host)) return false
  const origin = req.headers.origin
  if (origin !== undefined ? origin !== `http://${host}` : requireOrigin) return false
  const fetchSite = req.headers['sec-fetch-site']
  if (fetchSite !== undefined && fetchSite !== 'same-origin') return false
  return true
}

function assertLocalPost(req: IncomingMessage, res: ServerResponse, contentType: string): boolean {
  if (
    req.method !== 'POST' ||
    !isSameOriginRequest(req, true) ||
    req.headers['content-type'] !== contentType
  ) {
    res.writeHead(403).end()
    return false
  }
  return true
}

function setNoStoreJsonHeaders(res: ServerResponse): void {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', 'application/json')
}

async function readBoundedBody(
  req: IncomingMessage,
  res: ServerResponse,
  limit: number,
): Promise<Buffer | null> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buf.length
    if (size > limit) {
      res.writeHead(413).end()
      return null
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function localPortfolio(): Plugin {
  const source = new URL('./forecasting/outputs/combined-five-year/scenarios.json', import.meta.url)
  return {
    name: 'local-portfolio',
    configureServer(server) {
      let generating = false
      const copilotBinary = fileURLToPath(
        new URL('./native/apple/.build/local-copilot', import.meta.url),
      )
      server.middlewares.use('/api/local-copilot', async (req, res) => {
        if (req.method === 'GET') {
          if (!isSameOriginRequest(req, false)) {
            res.writeHead(403).end()
            return
          }
          setNoStoreJsonHeaders(res)
          try {
            const info = await stat(copilotBinary)
            if (!info.isFile()) {
              res.writeHead(503).end(JSON.stringify({ status: 'unavailable' }))
              return
            }
            await access(copilotBinary, fsConstants.X_OK)
            res.writeHead(200).end(JSON.stringify({ status: 'ok' }))
          } catch {
            res.writeHead(503).end(JSON.stringify({ status: 'unavailable' }))
          }
          return
        }
        if (!assertLocalPost(req, res, 'application/json')) return
        if (generating) {
          res.writeHead(429).end()
          return
        }
        generating = true
        setNoStoreJsonHeaders(res)
        try {
          const body = await readBoundedBody(req, res, 32_768)
          if (body === null) return
          const data = JSON.parse(body.toString())
          if (
            typeof data.question !== 'string' ||
            data.question.length > 1000 ||
            typeof data.context !== 'string' ||
            data.context.length > 5000
          ) {
            res.writeHead(400).end()
            return
          }
          await new Promise<void>((resolve) => {
            const child = execFile(
              copilotBinary,
              { timeout: 30_000, maxBuffer: 65536 },
              (error, stdout) => {
                if (error) res.writeHead(503).end(JSON.stringify({ status: 'unavailable' }))
                else res.end(stdout)
                resolve()
              },
            )
            child.stdin?.on('error', () => {})
            child.stdin?.end(JSON.stringify({ question: data.question, context: data.context }))
          })
        } catch {
          res.writeHead(400).end()
        } finally {
          generating = false
        }
      })
      const previewImport = (route: string, module: string, contentType: string, limit: number) => {
        server.middlewares.use(route, async (req, res) => {
          if (!assertLocalPost(req, res, contentType)) return
          setNoStoreJsonHeaders(res)
          try {
            const body = await readBoundedBody(req, res, limit)
            if (body === null) return
            const python = fileURLToPath(new URL('./forecasting/.venv/bin/python', import.meta.url))
            const cwd = fileURLToPath(new URL('.', import.meta.url))
            const child = execFile(
              python,
              ['-m', module],
              { cwd, timeout: 15_000, maxBuffer: 3_000_000 },
              (error, output) => {
                if (error)
                  res.writeHead(422).end(
                    JSON.stringify({
                      error: 'Estratto non valido o motore locale non disponibile.',
                    }),
                  )
                else res.end(output)
              },
            )
            child.stdin?.on('error', () => {})
            child.stdin?.end(body)
          } catch {
            res.writeHead(400).end()
          }
        })
      }
      previewImport('/api/directa-preview', 'forecasting.directa_app', 'text/csv', 2_000_000)
      previewImport(
        '/api/revolut-preview',
        'forecasting.revolut_app',
        'application/json',
        4_000_000,
      )
      server.middlewares.use('/api/portfolio', async (req, res) => {
        if (req.method !== 'GET') {
          res.writeHead(405, { Allow: 'GET' }).end()
          return
        }
        if (!isSameOriginRequest(req, false)) {
          res.writeHead(403).end()
          return
        }
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', 'application/json')
        try {
          res.end(await readFile(source, 'utf8'))
        } catch {
          res.writeHead(503).end(JSON.stringify({ error: 'Rapporto locale non disponibile' }))
        }
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), localPortfolio()],
  server: {
    host: '127.0.0.1',
    cors: false,
    fs: {
      deny: [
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
      ],
    },
  },
})
