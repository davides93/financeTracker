import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RevolutSnapshot } from '../src/RevolutInvestments.tsx'
import type { Report } from '../src/portfolioReport.ts'
import {
  applyValuation,
  buildQuoteTemplate,
  createSavedValuation,
  formatScenarioYears,
  getPreviousInitialEur,
  normalizeSavedValuation,
  parsePositiveNumber,
  parseQuotes,
  recalculateScenarios,
  scenarioYears,
  validateHttpsSource,
  validateQuote,
  valueRevolut,
  type QuoteFile,
  type SavedValuation,
} from '../src/revolutPricing.ts'
import { initializeStorage } from '../src/vaultStorage.ts'
import { emptyLedger, encryptedBackup, unlockVault, type Ledger } from '../src/ledgerVault.ts'
const snapshot = {
  first_transaction: '2026-11-01',
  last_transaction: '2026-11-05',
  transaction_count: 1,
  realized_pnl_lots: 0,
  positions: [{ broker_ticker: 'DEMO', quantity: '2.5', currency: 'EUR', open: true }],
  cash: { EUR: '100' },
  warnings: [],
  movements: [],
}
const quotes = {
  as_of: '2026-11-06',
  quotes: [
    {
      broker_ticker: 'DEMO',
      isin: 'IE0000000000',
      ticker: 'DEMO',
      market: 'XETR',
      currency: 'EUR',
      price: 40,
      source: 'https://example.com/synthetic',
    },
  ],
}
const report = {
  config: {
    accounts: {
      revolut: { initial_eur: 50, as_of: '2026-11-01', weekly_eur: 50 },
      directa: { initial_eur: 10000, as_of: '2026-11-01', monthly_eur: 200 },
    },
  },
  results: {
    invariato: {
      rates: { revolut: 0, directa: 0 },
      path: [],
      final: { total_eur: 0, date: '', capital_without_returns_eur: 0 },
    },
  },
  audit: { snapshot_cash_difference_eur: null },
}
test('fractional positions, cash and five-year PAC; preserve source report', () => {
  const value = valueRevolut(
    snapshot,
    parseQuotes(JSON.stringify(quotes), '2026-11-06'),
    '2026-11-06',
  )
  assert.equal(value.total_eur, 200)
  const result = applyValuation(report, value)
  assert.equal(result.results.invariato.final.total_eur, 35200)
  assert.equal(result.results.invariato.final.date, '2031-11-06')
  assert.equal(report.config.accounts.revolut.initial_eur, 50)
})
test('missing, stale, currency and corporate actions block updates', () => {
  const cases: [RevolutSnapshot, QuoteFile, string][] = [
    [snapshot, { ...quotes, quotes: [] }, '2026-11-06'],
    [snapshot, quotes, '2026-11-14'],
    [{ ...snapshot, cash: { USD: '1' } }, quotes, '2026-11-06'],
    [{ ...snapshot, warnings: [{ kind: 'split' }] }, quotes, '2026-11-06'],
    [{ ...snapshot, last_transaction: '2026-11-07' }, quotes, '2026-11-07'],
  ]
  for (const [s, q, today] of cases) {
    assert.throws(() => applyValuation(report, valueRevolut(s, q, today)))
  }
})
test('reject future dates, duplicate mappings, bad prices and unsafe sources', () => {
  for (const q of [
    { ...quotes, as_of: '2026-11-07' },
    { ...quotes, quotes: [...quotes.quotes, ...quotes.quotes] },
    ...[0, -2, null].map((price) => ({ ...quotes, quotes: [{ ...quotes.quotes[0], price }] })),
    { ...quotes, quotes: [{ ...quotes.quotes[0], source: 'javascript:alert(1)' }] },
  ])
    assert.throws(() => parseQuotes(JSON.stringify(q), '2026-11-06'))
})
test('growth uses ACT/365.25 and rejects missing rates', () => {
  const value = valueRevolut(snapshot, quotes, '2026-11-06')
  const single = {
    ...report,
    config: { accounts: { revolut: { initial_eur: 0, as_of: '2026-11-01' } } },
    results: { growth: { ...report.results.invariato, rates: { revolut: 0.1 } } },
  }
  const result = applyValuation(single, value).results.growth
  const years = (Date.parse('2031-11-06') - Date.parse('2026-11-06')) / 86400000 / 365.25
  assert.ok(Math.abs(result.final.total_eur - 200 * 1.1 ** years) < 1e-8)
  assert.throws(() =>
    applyValuation(
      { ...single, results: { growth: { ...single.results.growth, rates: {} } } },
      value,
    ),
  )
})
test('matches the Python engine with growth and end-of-month contributions', async () => {
  const { execFileSync } = await import('node:child_process')
  const value = { ...valueRevolut(snapshot, quotes, '2026-11-06'), as_of: '2028-01-31' }
  const base = {
    ...report,
    results: { esempio: { ...report.results.invariato, rates: { directa: 0.04, revolut: -0.02 } } },
  }
  const result = applyValuation(base, value)
  const config = { start_date: value.as_of, years: 5, accounts: result.config.accounts }
  const python = JSON.parse(
    execFileSync(
      'python3',
      [
        '-c',
        'import json,sys; from forecasting.scenarios import project; x=json.load(sys.stdin); print(json.dumps(project(x["config"],x["rates"])))',
      ],
      { input: JSON.stringify({ config, rates: base.results.esempio.rates }), encoding: 'utf8' },
    ),
  )
  assert.equal(result.results.esempio.path.length, python.path.length)
  result.results.esempio.path.forEach((point, i) => {
    assert.equal(point.date, python.path[i].date)
    assert.ok(Math.abs(point.total_eur - python.path[i].total_eur) < 1e-7)
    assert.equal(point.capital_without_returns_eur, python.path[i].capital_without_returns_eur)
  })
})

test('createSavedValuation stores scalar previousInitialEur and compact snapshotSummary without full duplicates', () => {
  const value = valueRevolut(snapshot, quotes, '2026-11-06')
  const saved = createSavedValuation(value, report, snapshot, '2026-11-06T12:00:00.000Z')
  assert.deepEqual(saved, {
    value,
    previousInitialEur: 50,
    snapshotSummary: {
      first_transaction: '2026-11-01',
      last_transaction: '2026-11-05',
      transaction_count: 1,
    },
    confirmedAt: '2026-11-06T12:00:00.000Z',
  })
  assert.equal('previousReport' in saved, false)
  assert.equal('snapshot' in saved, false)

  const reportWithoutRevolut: Report = {
    ...report,
    config: { accounts: { directa: report.config.accounts.directa } },
  }
  const withoutRevolut = createSavedValuation(
    value,
    reportWithoutRevolut,
    snapshot,
    '2026-11-06T12:00:00.000Z',
  )
  assert.equal(withoutRevolut.previousInitialEur, 0)
})

test('getPreviousInitialEur and normalizeSavedValuation preserve legacy values and strip bloated fields', () => {
  const value = valueRevolut(snapshot, quotes, '2026-11-06')
  assert.equal(getPreviousInitialEur({ previousInitialEur: 0, previousReport: report }), 0)
  assert.equal(getPreviousInitialEur({ previousReport: report }), 50)
  assert.equal(
    getPreviousInitialEur({
      previousReport: {
        ...report,
        config: { accounts: { directa: report.config.accounts.directa } },
      },
    }),
    0,
  )
  assert.equal(getPreviousInitialEur({}), 0)

  const legacySaved = {
    value,
    previousReport: report,
    snapshot,
    confirmedAt: '2026-11-06T12:00:00.000Z',
  } as unknown as SavedValuation
  const normalized = normalizeSavedValuation(legacySaved)
  assert.deepEqual(normalized, {
    value,
    previousInitialEur: 50,
    snapshotSummary: {
      first_transaction: '2026-11-01',
      last_transaction: '2026-11-05',
      transaction_count: 1,
    },
    confirmedAt: '2026-11-06T12:00:00.000Z',
  })
  assert.equal('previousReport' in normalized, false)
  assert.equal('snapshot' in normalized, false)
})

test('unlockVault and save prune legacy previousReport and snapshot while preserving concurrency identity', async () => {
  const store = new Map<string, string>()
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value))
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => {
        store.clear()
      },
      key: (index: number) => [...store.keys()][index] ?? null,
      get length() {
        return store.size
      },
    },
    configurable: true,
  })
  try {
    await initializeStorage()
    const passphrase = 'passphrase-valutazione-compatta'
    const value = valueRevolut(snapshot, quotes, '2026-11-06')
    const heavyReport: Report = {
      ...report,
      results: {
        invariato: {
          ...report.results.invariato,
          path: Array.from({ length: 1000 }, (_, i) => ({
            date: `2026-11-${String((i % 28) + 1).padStart(2, '0')}`,
            total_eur: 10050 + i,
            capital_without_returns_eur: 10050 + i,
          })),
        },
      },
    }
    const heavySnapshot: RevolutSnapshot = {
      ...snapshot,
      transaction_count: 500,
      movements: Array.from({ length: 500 }, (_, i) => ({
        date: '2026-11-05',
        type: 'BUY',
        ticker: 'DEMO',
        amount: String(10 + i),
        currency: 'EUR',
      })),
    }
    const legacySaved = {
      value,
      previousReport: heavyReport,
      snapshot: heavySnapshot,
      confirmedAt: '2026-11-06T12:00:00.000Z',
    } as unknown as SavedValuation

    // Build a legacy encrypted backup directly so previousReport and snapshot are stored inside it.
    const legacyLedger: Ledger = {
      ...emptyLedger,
      portfolio: heavyReport,
      revolutInvestments: heavySnapshot,
      revolutValuation: legacySaved,
    }
    const encoder = new TextEncoder()
    const salt = crypto.getRandomValues(new Uint8Array(16))
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const material = await crypto.subtle.importKey(
      'raw',
      encoder.encode(passphrase),
      'PBKDF2',
      false,
      ['deriveKey'],
    )
    const key = await crypto.subtle.deriveKey(
      { name: 'PBKDF2', salt, iterations: 600_000, hash: 'SHA-256' },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt'],
    )
    const encryptedLegacy = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      key,
      encoder.encode(JSON.stringify(legacyLedger)),
    )
    const legacyBackup = JSON.stringify({
      salt: [...salt],
      iv: [...iv],
      data: [...new Uint8Array(encryptedLegacy)],
    })

    // Unlocking the legacy backup strips previousReport & snapshot in memory and persists the pruned v2 vault.
    const restored = await unlockVault(passphrase, legacyBackup)
    assert.ok(restored.ledger.revolutValuation)
    assert.equal(restored.ledger.revolutValuation.previousInitialEur, 50)
    assert.deepEqual(restored.ledger.revolutValuation.snapshotSummary, {
      first_transaction: '2026-11-01',
      last_transaction: '2026-11-05',
      transaction_count: 500,
    })
    assert.equal('previousReport' in restored.ledger.revolutValuation, false)
    assert.equal('snapshot' in restored.ledger.revolutValuation, false)

    // Saving a ledger that still carries legacy fields prunes the persisted payload
    // while keeping `currentLedger === next` so subsequent saves with `previous = next` succeed.
    const nextWithLegacy: Ledger = {
      ...restored.ledger,
      revolutValuation: legacySaved,
    }
    await restored.save(nextWithLegacy, restored.ledger)
    const prunedEncrypted = encryptedBackup()
    assert.ok(prunedEncrypted)

    // Follow-up save using `nextWithLegacy` as `previous` must not trigger a false concurrency error.
    const followUp: Ledger = {
      ...nextWithLegacy,
      accounts: [{ id: 'a1', name: 'Conto', provider: 'ING', opening: 1000 }],
    }
    await restored.save(followUp, nextWithLegacy)

    // Re-unlocking verifies persisted payload has no legacy duplicate fields and stays compact.
    const reopened = await unlockVault(passphrase)
    assert.equal(reopened.ledger.accounts.length, 1)
    assert.ok(reopened.ledger.revolutValuation)
    assert.equal(reopened.ledger.revolutValuation.previousInitialEur, 50)
    assert.equal('previousReport' in reopened.ledger.revolutValuation, false)
    assert.equal('snapshot' in reopened.ledger.revolutValuation, false)

    // Compare against plaintext size of unpruned legacy ledger to verify substantial size reduction.
    const legacyPlaintextSize = JSON.stringify(legacyLedger).length
    const prunedPlaintextSize = JSON.stringify(reopened.ledger).length
    assert.ok(
      prunedPlaintextSize < legacyPlaintextSize * 0.6,
      `expected pruned ledger (${prunedPlaintextSize}) to be <60% of legacy (${legacyPlaintextSize})`,
    )
  } finally {
    if (originalLocalStorage)
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})
test('parses multi-currency quotes and fx_rates while rejecting invalid currencies or rates', () => {
  const usdQuotes = {
    as_of: '2026-11-06',
    fx_rates: { USD: 0.92, GBP: 1.18 },
    quotes: [
      {
        broker_ticker: 'USDM',
        isin: 'US0000000000',
        ticker: 'USDM',
        market: 'XNAS',
        currency: 'USD',
        price: 100,
        source: 'https://example.com/usd',
      },
    ],
  }
  const parsed = parseQuotes(JSON.stringify(usdQuotes), '2026-11-06')
  assert.equal(parsed.quotes[0].currency, 'USD')
  assert.deepEqual(parsed.fx_rates, { USD: 0.92, GBP: 1.18 })

  const invalidCases = [
    { ...usdQuotes, quotes: [{ ...usdQuotes.quotes[0], currency: 'US' }] },
    { ...usdQuotes, quotes: [{ ...usdQuotes.quotes[0], currency: 'usd' }] },
    { ...usdQuotes, fx_rates: { USD: 0 } },
    { ...usdQuotes, fx_rates: { USD: -0.9 } },
    { ...usdQuotes, fx_rates: { USD: null } },
    { ...usdQuotes, fx_rates: { US: 0.9 } },
    { ...usdQuotes, fx_rates: { EUR: 1.1 } },
    { ...usdQuotes, fx_rates: ['USD'] },
  ]
  for (const invalid of invalidCases) {
    assert.throws(() => parseQuotes(JSON.stringify(invalid), '2026-11-06'))
  }
})

test('converts USD positions and non-EUR cash into EUR using fx_rates', () => {
  const multiSnapshot: RevolutSnapshot = {
    ...snapshot,
    positions: [
      { broker_ticker: 'DEMO', quantity: '2.5', currency: 'EUR', open: true },
      { broker_ticker: 'USDM', quantity: '4', currency: 'USD', open: true },
    ],
    cash: { EUR: '100', USD: '50' },
  }
  const multiQuotes = parseQuotes(
    JSON.stringify({
      as_of: '2026-11-06',
      fx_rates: { USD: 0.9 },
      quotes: [
        ...quotes.quotes,
        {
          broker_ticker: 'USDM',
          isin: 'US0000000000',
          ticker: 'USDM',
          market: 'XNAS',
          currency: 'USD',
          price: 25,
          source: 'https://example.com/usdm',
        },
      ],
    }),
    '2026-11-06',
  )

  const value = valueRevolut(multiSnapshot, multiQuotes, '2026-11-06')
  assert.deepEqual(value.blockers, [])
  assert.deepEqual(value.missing_fx, [])
  assert.equal(value.cash_eur, 145)
  assert.equal(value.total_eur, 335)
  const usdRow = value.rows.find((r) => r.broker_ticker === 'USDM')
  assert.ok(usdRow)
  assert.equal(usdRow.value_native, 100)
  assert.equal(usdRow.fx_rate, 0.9)
  assert.equal(usdRow.value_eur, 90)

  const applied = applyValuation(report, value)
  assert.equal(applied.config.accounts.revolut.initial_eur, 335)
})

test('missing FX rates block both foreign positions and foreign cash even with acknowledgments', () => {
  const usdPosSnapshot: RevolutSnapshot = {
    ...snapshot,
    positions: [{ broker_ticker: 'USDM', quantity: '2', currency: 'USD', open: true }],
    cash: { EUR: '0' },
  }
  const usdOnlyQuote: QuoteFile = {
    as_of: '2026-11-06',
    quotes: [
      {
        broker_ticker: 'USDM',
        isin: 'US0000000000',
        ticker: 'USDM',
        market: 'XNAS',
        currency: 'USD',
        price: 50,
        source: 'https://example.com/usdm',
      },
    ],
  }
  const posVal = valueRevolut(usdPosSnapshot, usdOnlyQuote, '2026-11-06')
  assert.deepEqual(posVal.missing_fx, ['USD'])
  assert.ok(posVal.blockers.some((b) => b.includes('USD/EUR')))
  assert.equal(posVal.rows[0].value_native, 100)
  assert.equal(posVal.rows[0].value_eur, null)
  assert.throws(() =>
    applyValuation(report, posVal, { stale_quotes: true, snapshot_warnings: true }),
  )

  const gbpCashSnapshot: RevolutSnapshot = {
    ...snapshot,
    cash: { EUR: '100', GBP: '25' },
  }
  const cashVal = valueRevolut(gbpCashSnapshot, quotes, '2026-11-06')
  assert.deepEqual(cashVal.missing_fx, ['GBP'])
  assert.ok(cashVal.blockers.some((b) => b.includes('GBP/EUR')))
  assert.throws(() =>
    applyValuation(report, cashVal, { stale_quotes: true, snapshot_warnings: true }),
  )
})

test('separates soft warnings from blockers and requires explicit acknowledgments in applyValuation', () => {
  const warnSnapshot: RevolutSnapshot = {
    ...snapshot,
    warnings: [
      {
        kind: 'large_trade_price_change',
        ticker: 'DEMO',
        date: '2026-11-03',
        previous_price: '120',
        new_price: '30',
      },
    ],
  }
  const bothSoft = valueRevolut(warnSnapshot, quotes, '2026-11-20')
  assert.deepEqual(bothSoft.blockers, [])
  assert.equal(bothSoft.stale_quotes, true)
  assert.equal(bothSoft.snapshot_warnings, true)

  assert.throws(() => applyValuation(report, bothSoft))
  assert.throws(() => applyValuation(report, bothSoft, { stale_quotes: true }))
  assert.throws(() => applyValuation(report, bothSoft, { snapshot_warnings: true }))

  const confirmed = applyValuation(report, bothSoft, {
    stale_quotes: true,
    snapshot_warnings: true,
  })
  assert.equal(confirmed.config.accounts.revolut.initial_eur, 200)

  const predatesSnapshot: RevolutSnapshot = { ...warnSnapshot, last_transaction: '2026-11-07' }
  const hardBlocked = valueRevolut(predatesSnapshot, quotes, '2026-11-20')
  assert.ok(hardBlocked.blockers.length > 0)
  assert.throws(() =>
    applyValuation(report, hardBlocked, { stale_quotes: true, snapshot_warnings: true }),
  )
})

test('inline quote and FX validation helpers reject non-positive numbers and unsafe sources', () => {
  assert.equal(parsePositiveNumber('0.92'), 0.92)
  assert.equal(parsePositiveNumber('1,05'), 1.05)
  assert.ok(Number.isNaN(parsePositiveNumber('0')))
  assert.ok(Number.isNaN(parsePositiveNumber('-1.2')))
  assert.ok(Number.isNaN(parsePositiveNumber('NaN')))
  assert.ok(Number.isNaN(parsePositiveNumber('Infinity')))

  assert.equal(validateHttpsSource('https://example.com/quote'), null)
  assert.ok(validateHttpsSource('http://example.com/quote'))
  assert.ok(validateHttpsSource('javascript:alert(1)'))
  assert.ok(validateHttpsSource('https://user:pass@example.com/quote'))

  assert.equal(
    validateQuote({
      broker_ticker: 'USDM',
      isin: 'US0000000000',
      ticker: 'USDM',
      market: 'XNAS',
      currency: 'USD',
      price: 12.5,
      source: 'https://example.com/usdm',
    }),
    null,
  )
  assert.ok(
    validateQuote({
      broker_ticker: 'USDM',
      isin: 'US0000000000',
      ticker: 'USDM',
      market: 'XNAS',
      currency: 'USD',
      price: 0,
      source: 'https://example.com/usdm',
    }),
  )
})

test('buildQuoteTemplate generates starter JSON for open positions only with safe placeholders', () => {
  const mixedSnapshot: RevolutSnapshot = {
    ...snapshot,
    positions: [
      { broker_ticker: 'VWCE', quantity: '3.5', currency: 'EUR', open: true },
      { broker_ticker: 'CLOSED', quantity: '0', currency: 'EUR', open: false },
      { broker_ticker: 'SXR8', quantity: '1.2', currency: 'EUR', open: true },
    ],
  }
  const template = buildQuoteTemplate(mixedSnapshot, '2026-11-06')
  assert.equal(template.as_of, '2026-11-06')
  assert.equal(template.quotes.length, 2)
  assert.deepEqual(
    template.quotes.map((q) => ({ broker_ticker: q.broker_ticker, currency: q.currency })),
    [
      { broker_ticker: 'VWCE', currency: 'EUR' },
      { broker_ticker: 'SXR8', currency: 'EUR' },
    ],
  )
  for (const entry of template.quotes) {
    assert.ok(entry.isin.length > 0 && entry.ticker.length > 0 && entry.market.length > 0)
    assert.equal(entry.price, 0)
    assert.ok(entry.source.startsWith('https://'))
  }
  // Unedited placeholders must remain rejected by strict parseQuotes validation.
  assert.throws(() => parseQuotes(JSON.stringify(template), '2026-11-06'))
  // Filling placeholders produces a valid QuoteFile accepted by parseQuotes.
  const filled: QuoteFile = {
    ...template,
    quotes: template.quotes.map((entry, idx) => ({
      ...entry,
      isin: `IE000000000${idx}`,
      ticker: entry.broker_ticker,
      market: 'XETR',
      price: 100 + idx * 10,
      source: 'https://example.com/synthetic-quote',
    })),
  }
  const parsed = parseQuotes(JSON.stringify(filled), '2026-11-06')
  assert.equal(parsed.quotes.length, 2)
})
test('bootstraps a standalone Report with default five-year scenarios when no prior report exists', () => {
  const value = valueRevolut(
    snapshot,
    parseQuotes(JSON.stringify(quotes), '2026-11-06'),
    '2026-11-06',
  )
  const bootstrapped = applyValuation(undefined, value)
  assert.equal(bootstrapped.config.accounts.revolut.initial_eur, 200)
  assert.equal(bootstrapped.config.accounts.revolut.as_of, '2026-11-06')
  assert.ok(bootstrapped.results.avverso)
  assert.ok(bootstrapped.results.invariato)
  assert.ok(bootstrapped.results.esempio)
  assert.ok(bootstrapped.results.favorevole)
  assert.equal(bootstrapped.results.invariato.final.total_eur, 200)
  assert.equal(bootstrapped.results.invariato.final.date, '2031-11-06')
  assert.ok(bootstrapped.results.esempio.final.total_eur > 200)
  assert.ok(bootstrapped.results.avverso.final.total_eur < 200)
})
test('computes cost basis, unrealized gain, and return percentage on Revolut valuation rows and account', () => {
  const quotesWithCost = {
    as_of: '2026-11-06',
    quotes: [{ ...quotes.quotes[0], cost_basis_eur: 80 }],
  }
  const value = valueRevolut(
    snapshot,
    parseQuotes(JSON.stringify(quotesWithCost), '2026-11-06'),
    '2026-11-06',
  )
  assert.equal(value.rows[0].value_eur, 100)
  assert.equal(value.rows[0].cost_basis_eur, 80)
  assert.equal(value.rows[0].unrealized_gain_eur, 20)
  assert.equal(value.rows[0].return_pct, 0.25)
  assert.equal(value.cost_basis_eur, 180)
  assert.equal(value.unrealized_gain_eur, 20)
  assert.ok(value.return_pct !== undefined && Math.abs(value.return_pct - 20 / 180) < 1e-12)

  const bootstrapped = applyValuation(undefined, value)
  assert.equal(bootstrapped.config.accounts.revolut.cost_basis_eur, 180)
  assert.equal(bootstrapped.config.accounts.revolut.unrealized_gain_eur, 20)

  // Reject negative cost_basis_eur in quote JSON
  assert.throws(() =>
    parseQuotes(
      JSON.stringify({
        as_of: '2026-11-06',
        quotes: [{ ...quotes.quotes[0], cost_basis_eur: -1 }],
      }),
      '2026-11-06',
    ),
  )
})
test('parseQuotes reports clean JSON syntax and field-specific errors with 1-based index and ticker', () => {
  const baseQuote = quotes.quotes[0]
  assert.throws(() => parseQuotes('{invalid json', '2026-11-06'), /sintassi JSON non corretta/)
  assert.throws(
    () =>
      parseQuotes(
        JSON.stringify({ as_of: '2026-11-06', quotes: [{ ...baseQuote, broker_ticker: '   ' }] }),
        '2026-11-06',
      ),
    /Quotazione #1: ticker broker/,
  )
  assert.throws(
    () =>
      parseQuotes(
        JSON.stringify({
          as_of: '2026-11-06',
          quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', isin: 'BAD' }],
        }),
        '2026-11-06',
      ),
    /Quotazione #2 \(VWCE\): codice ISIN non valido/,
  )
  assert.throws(
    () =>
      parseQuotes(
        JSON.stringify({
          as_of: '2026-11-06',
          quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', ticker: '' }],
        }),
        '2026-11-06',
      ),
    /Quotazione #2 \(VWCE\): ticker mancante/,
  )
  assert.throws(
    () =>
      parseQuotes(
        JSON.stringify({
          as_of: '2026-11-06',
          quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', market: 'MIL' }],
        }),
        '2026-11-06',
      ),
    /Quotazione #2 \(VWCE\): codice di borsa non valido \(atteso codice a 4 caratteri, es\. XMIL\)/,
  )
  assert.throws(
    () =>
      parseQuotes(
        JSON.stringify({
          as_of: '2026-11-06',
          quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', currency: 'US' }],
        }),
        '2026-11-06',
      ),
    /Quotazione #2 \(VWCE\): valuta non valida/,
  )
  assert.throws(
    () =>
      parseQuotes(
        JSON.stringify({
          as_of: '2026-11-06',
          quotes: [baseQuote, { ...baseQuote, broker_ticker: 'VWCE', price: 0 }],
        }),
        '2026-11-06',
      ),
    /Quotazione #2 \(VWCE\): prezzo non valido/,
  )
  assert.throws(
    () =>
      parseQuotes(
        JSON.stringify({
          as_of: '2026-11-06',
          quotes: [
            baseQuote,
            { ...baseQuote, broker_ticker: 'VWCE', source: 'http://example.com' },
          ],
        }),
        '2026-11-06',
      ),
    /Quotazione #2 \(VWCE\): fonte non valida \(indica un indirizzo HTTPS verificabile\)/,
  )
  assert.throws(
    () =>
      parseQuotes(
        JSON.stringify({
          as_of: '2026-11-06',
          quotes: [
            baseQuote,
            { ...baseQuote, broker_ticker: 'VWCE', source: 'https://user:pass@example.com/q' },
          ],
        }),
        '2026-11-06',
      ),
    /Quotazione #2 \(VWCE\): la fonte HTTPS non deve contenere credenziali/,
  )
  assert.throws(
    () =>
      parseQuotes(
        JSON.stringify({ as_of: '2026-11-06', quotes: [baseQuote, { ...baseQuote }] }),
        '2026-11-06',
      ),
    /Quotazione #2 \(DEMO\): quotazione duplicata per ticker DEMO e valuta EUR/,
  )
})

test('applyValuation explains corporate events in plain Italian when warnings exist', () => {
  const value = valueRevolut({ ...snapshot, warnings: [{ kind: 'split' }] }, quotes, '2026-11-06')
  assert.equal(value.snapshot_warnings, true)
  assert.ok(value.blockers.every((b) => !/corporate action/i.test(b)))
  assert.throws(
    () => applyValuation(report, value),
    /eventi societari \(come frazionamenti o dividendi\)/i,
  )
})

test('a ten-year report keeps its length after a valuation', () => {
  const tenYears = recalculateScenarios(
    {
      revolut: { initial_eur: 0, as_of: '2026-11-01' },
      directa: { initial_eur: 1000, as_of: '2026-11-01', monthly_eur: 10 },
    },
    '2026-11-01',
    { invariato: { ...report.results.invariato, path: scenarioPath('2026-11-01', '2036-11-01') } },
  )
  assert.equal(tenYears.invariato.final.date, '2036-11-01')
  assert.equal(tenYears.invariato.final.total_eur, 1000 + 120 * 10)
  assert.equal(scenarioYears(tenYears), 10)

  const valued = applyValuation(
    { ...report, results: tenYears },
    valueRevolut(snapshot, quotes, '2026-11-06'),
  )
  assert.equal(valued.results.invariato.final.date, '2036-11-06')
  assert.equal(scenarioYears(valued.results), 10)
})

test('scenario length is in whole years, five by default and never over fifty', () => {
  const years = (from: string, to: string) =>
    scenarioYears({ invariato: { ...report.results.invariato, path: scenarioPath(from, to) } })
  assert.equal(scenarioYears(undefined), 5)
  assert.equal(scenarioYears(report.results), 5)
  assert.equal(years('2026-11-01', '2026-12-01'), 5)
  assert.equal(years('2026-11-01', '2027-11-01'), 1)
  assert.equal(years('2028-02-29', '2031-02-28'), 3)
  assert.equal(years('2026-11-01', '2126-11-01'), 50)
  assert.deepEqual([1, 5, 10].map(formatScenarioYears), ['un anno', 'cinque anni', '10 anni'])
})

function scenarioPath(from: string, to: string) {
  return [from, to].map((date) => ({ date, total_eur: 0, capital_without_returns_eur: 0 }))
}
