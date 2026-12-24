import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_COPILOT_CONTEXT_CHARS,
  formatLedgerCopilotScope,
  formatPortfolioCopilotScope,
  prepareCopilotContext,
  probeLocalCopilotAvailability,
} from '../src/localCopilotModel.ts'

test('probeLocalCopilotAvailability skips fetch when nativeStorage is true', async () => {
  let called = false
  const fetchStub = (async () => {
    called = true
    return new Response(JSON.stringify({ status: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch

  const available = await probeLocalCopilotAvailability({
    nativeStorage: true,
    fetchImpl: fetchStub,
  })
  assert.equal(available, false)
  assert.equal(called, false)
})

test('probeLocalCopilotAvailability returns true only on HTTP 200 JSON { status: "ok" }', async () => {
  const okFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.equal(input, '/api/local-copilot')
    assert.equal(init?.method, 'GET')
    assert.equal(init?.cache, 'no-store')
    assert.ok(init?.signal instanceof AbortSignal)
    return new Response(JSON.stringify({ status: 'ok' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }) as unknown as typeof fetch

  assert.equal(
    await probeLocalCopilotAvailability({ nativeStorage: false, fetchImpl: okFetch }),
    true,
  )

  const failingResponses = [
    new Response(JSON.stringify({ status: 'unavailable' }), {
      status: 503,
      headers: { 'content-type': 'application/json' },
    }),
    new Response('<!doctype html><html></html>', {
      status: 200,
      headers: { 'content-type': 'text/html' },
    }),
    new Response(JSON.stringify({ status: 'error' }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
    new Response('not-json', {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  ]

  for (const response of failingResponses) {
    const fetchStub = (async () => response) as unknown as typeof fetch
    assert.equal(
      await probeLocalCopilotAvailability({ nativeStorage: false, fetchImpl: fetchStub }),
      false,
    )
  }

  const networkErrorFetch = (async () => {
    throw new Error('ECONNREFUSED')
  }) as unknown as typeof fetch
  assert.equal(
    await probeLocalCopilotAvailability({ nativeStorage: false, fetchImpl: networkErrorFetch }),
    false,
  )
})

test('probeLocalCopilotAvailability fails closed when request exceeds timeout', async () => {
  const hangingFetch = ((_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => {
        reject(new DOMException('Aborted', 'AbortError'))
      })
    })) as unknown as typeof fetch

  const start = Date.now()
  const available = await probeLocalCopilotAvailability({
    nativeStorage: false,
    fetchImpl: hangingFetch,
    timeoutMs: 40,
  })
  const elapsed = Date.now() - start
  assert.equal(available, false)
  assert.ok(elapsed < 500, `Expected probe to abort promptly, took ${elapsed}ms`)
})

test('scope formatters and prepareCopilotContext report included item counts and 5,000-char limit', () => {
  assert.equal(
    formatLedgerCopilotScope({ page: 'Spese', totalMovements: 0, accountCount: 0, spaceCount: 0 }),
    'Contesto: ultimi 12 movimenti',
  )
  assert.equal(
    formatLedgerCopilotScope({ page: 'Spese', totalMovements: 5, accountCount: 2, spaceCount: 0 }),
    'Contesto: 5 movimenti (fino a 12)',
  )
  assert.equal(
    formatLedgerCopilotScope({
      page: 'Panoramica',
      totalMovements: 42,
      accountCount: 2,
      spaceCount: 1,
    }),
    'Contesto: ultimi 12 movimenti (su 42)',
  )
  assert.equal(
    formatLedgerCopilotScope({ page: 'Conti', totalMovements: 42, accountCount: 1, spaceCount: 0 }),
    'Contesto: 1 conto',
  )
  assert.equal(
    formatLedgerCopilotScope({
      page: 'Condivisi',
      totalMovements: 0,
      accountCount: 0,
      spaceCount: 2,
    }),
    'Contesto: 2 spazi condivisi',
  )
  assert.equal(
    formatPortfolioCopilotScope({
      showForecast: false,
      accountCount: 2,
      scenarioLabel: 'Esempio',
      hasReport: true,
    }),
    'Contesto: 2 conti investimento e scenario Esempio',
  )
  assert.equal(
    formatPortfolioCopilotScope({
      showForecast: true,
      accountCount: 2,
      scenarioLabel: 'Avverso',
      hasReport: true,
    }),
    'Contesto: scenario Avverso',
  )
  assert.equal(
    formatPortfolioCopilotScope({ showForecast: false, accountCount: 0, hasReport: false }),
    'Contesto: nessun rapporto caricato',
  )

  const shortPrepared = prepareCopilotContext('{"ok":true}', 'Contesto: ultimi 12 movimenti')
  assert.equal(shortPrepared.truncated, false)
  assert.equal(shortPrepared.context, '{"ok":true}')
  assert.equal(shortPrepared.scopeNotice, 'Contesto: ultimi 12 movimenti · limite 5.000 caratteri')

  const oversized = 'x'.repeat(MAX_COPILOT_CONTEXT_CHARS + 250)
  const longPrepared = prepareCopilotContext(oversized, 'Contesto: ultimi 12 movimenti (su 42)')
  assert.equal(longPrepared.truncated, true)
  assert.equal(longPrepared.context.length, MAX_COPILOT_CONTEXT_CHARS)
  assert.equal(
    longPrepared.scopeNotice,
    'Contesto: ultimi 12 movimenti (su 42) · testo ridotto a 5.000 caratteri',
  )
})
